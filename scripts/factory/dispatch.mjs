#!/usr/bin/env node
// Turns GitHub issues labeled `agent:ready` into T3 Code threads on this machine. See docs/issue-workflow.md.
// Runs every minute from a systemd user timer; one pass per run. DRY_RUN=1 only prints.
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {MODELS,complexity,recover,toStart} from './plan.mjs';

// Only issues written by this person start agents: the repository is public.
const repo=process.env.FACTORY_REPO??'plotcash/twitch-predict',owner=process.env.FACTORY_OWNER??'ram4-dev';
const project=process.env.FACTORY_PROJECT??'/data/home/projects/twitch-predict';
const max=Number(process.env.FACTORY_MAX_WORKERS??2),dry=process.env.DRY_RUN==='1';
const dir=process.env.FACTORY_STATE??join(homedir(),'.local/state/issue-factory'),file=join(dir,'state.json');
mkdirSync(dir,{recursive:true});
const state=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};
const save=()=>{if(dry)return;writeFileSync(file+'.tmp',JSON.stringify(state,null,1));renameSync(file+'.tmp',file);};

const run=(command,args,options={})=>execFileSync(command,args,{encoding:'utf8',maxBuffer:64<<20,timeout:180_000,...options});
const act=(command,args,options)=>{if(dry){console.log('[dry]',command,args.join(' '));return '';}return run(command,args,options);};
const gh=(...args)=>run('gh',[...args,'-R',repo]);
const edit=(number,add,remove)=>act('gh',['issue','edit',String(number),'--add-label',add,'--remove-label',remove,'-R',repo]);
const comment=(number,body)=>act('gh',['issue','comment',String(number),'--body',body,'-R',repo]);

const issues=JSON.parse(gh('issue','list','--state','open','--limit','200','--json','number,title,body,author,labels'));
const labels=issue=>issue.labels.map(label=>label.name);
const show=id=>{try{return JSON.parse(run('t3',['thread','show',id,'--messages','1','--json'])).thread;}catch(error){if(/not.?found|no longer available/i.test(`${error.stderr??''}${error.stdout??''}`))return undefined;throw error;}};

// 1. Threads that stopped halfway (sandbox paused, provider error) go on from their artifacts.
for(const issue of issues.filter(issue=>labels(issue).includes('agent:running'))){
 const entry=state[issue.number],thread=entry&&show(entry.thread);
 const next=recover(thread?.status,{retries:entry?.retries??0,idleMs:thread?Date.now()-Date.parse(thread.updatedAt):0});
 if(next==='continue'){
  console.log(`#${issue.number}: thread is ${thread.status}, continuing`);
  entry.retries=(entry.retries??0)+1;save();
  act('t3',['thread','send',entry.thread,'-'],{input:`Tu turno terminó y el issue #${issue.number} sigue en agent:running. Retomá la skill issue-worker desde el primer paso sin terminar, según los artefactos en .humanlayer/tasks/ y el estado de git. Si ya abriste la PR, completá el cambio de labels.`});
 }
 if(next==='fail'){
  console.log(`#${issue.number}: giving up`);
  edit(issue.number,'agent:failed','agent:running');
  comment(issue.number,thread?`El thread terminó ${entry.retries} veces sin completar el flujo: ${thread.link}`:'No encuentro el thread de este issue en la máquina de los agentes. Para empezar de nuevo, sacá `agent:failed` y poné `agent:ready`.');
 }
}

// 2. Start what is ready.
const closed=number=>{const issue=JSON.parse(gh('issue','view',String(number),'--json','state,stateReason'));return issue.state==='CLOSED'&&issue.stateReason==='COMPLETED';};
const ready=toStart(issues,{owner,max,closed});
if(ready.length)act('git',['-C',project,'fetch','--quiet','origin','main']);
for(const issue of ready){
 const level=complexity(issue),{model,effort}=MODELS[level];
 const slug=issue.title.normalize('NFD').replace(/[^\w\s-]/g,'').trim().toLowerCase().replace(/[\s_-]+/g,'-').slice(0,40).replace(/-+$/,'');
 const branch=`agent/issue-${issue.number}-${slug||'task'}-${Date.now().toString(36).slice(-4)}`;
 console.log(`#${issue.number}: starting with ${model} (${level})`);
 // The label goes first: if this process dies here, the issue ends in agent:failed instead of starting twice.
 edit(issue.number,'agent:running','agent:ready');
 delete state[issue.number];save();
 try{
  const output=act('t3',['thread','start',project,'-','--title',`#${issue.number} ${issue.title}`.slice(0,120),'--provider','claudeAgent','--model',model,'--option',`effort=${effort}`,'--worktree','origin/main','--branch',branch,'--json'],
   {input:`Resolvé el issue #${issue.number} de ${repo} de punta a punta con la skill issue-worker (.claude/skills/issue-worker/SKILL.md). Complejidad: ${level}. Usá los subagentes que define esa skill y no pidas permiso para pasar de una etapa a otra.`});
  if(dry)continue;
  const started=JSON.parse(output),thread=started.threadId??started.id??started.thread?.threadId;
  if(!thread)throw new Error('t3 returned no thread id');
  state[issue.number]={thread,branch,retries:0};save();
  comment(issue.number,`Lo tomó un agente (${model}, rama \`${branch}\`): ${show(thread)?.link??thread}`);
 }catch(error){
  // Without a saved thread it is safe to try again only by hand.
  console.error(error.message);
  if(!state[issue.number]){edit(issue.number,'agent:failed','agent:running');comment(issue.number,'No se pudo crear el thread de T3 Code. Revisá `journalctl --user -u issue-factory` en instabox.');}
 }
}

// 3. Closed issues free their checkout (1.4 GB each). git refuses to remove one with uncommitted work.
const open=new Set(issues.map(issue=>issue.number));
for(const [number,entry] of Object.entries(state))if(!open.has(Number(number))){
 if(entry.kept)continue;
 const thread=show(entry.thread);
 if(thread&&recover(thread.status,{retries:0,idleMs:Date.now()-Date.parse(thread.updatedAt)})==='wait')continue;
 const listing=run('git',['-C',project,'worktree','list','--porcelain']).split('\n\n').find(block=>block.includes(`branch refs/heads/${entry.branch}\n`)||block.endsWith(`branch refs/heads/${entry.branch}`));
 const path=listing?.match(/^worktree (.+)$/m)?.[1];
 try{if(path&&path!==project)act('git',['-C',project,'worktree','remove',path]);delete state[number];save();console.log(`#${number}: closed, checkout removed`);}
 catch{console.error(`#${number}: ${path} has uncommitted work, keeping it`);entry.kept=true;save();}
}
