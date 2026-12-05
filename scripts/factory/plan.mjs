// Pure decisions of the issue dispatcher, separate from GitHub and T3 so they can be tested.
export const MODELS={
 'complexity:low':{model:'claude-sonnet-5-5',effort:'medium'},
 'complexity:medium':{model:'claude-sonnet-5-5',effort:'high'},
 'complexity:high':{model:'claude-opus-5-5',effort:'high'},
};
export const STATES=['agent:ready','agent:running','agent:question','agent:review','agent:failed'];
const names=issue=>issue.labels.map(label=>label.name);

export function complexity(issue){
 const found=names(issue).filter(name=>name in MODELS);
 return found.length===1?found[0]:null;
}

// "Depende de: #12, #13" (or "Depends on:") on a line of its own.
export function dependencies(body){
 const found=new Set();
 for(const [,list] of (body??'').matchAll(/^[ \t>*_-]*(?:depende de|depends on)[*_]*:[*_]*(.*)$/gim))for(const [,number] of list.matchAll(/#(\d+)/g))found.add(Number(number));
 return [...found];
}

// Issues to start now, oldest first. `closed` tells whether a dependency was completed.
export function toStart(issues,{owner,max,closed}){
 const active=issues.filter(issue=>names(issue).includes('agent:running')).length;
 return issues
  .filter(issue=>names(issue).includes('agent:ready')&&!STATES.slice(1).some(state=>names(issue).includes(state)))
  // The repository is public: only people with write access can set labels, and the text must be the owner's.
  .filter(issue=>issue.author.login===owner)
  .filter(issue=>complexity(issue)&&dependencies(issue.body).every(closed))
  .sort((a,b)=>a.number-b.number)
  .slice(0,Math.max(0,max-active));
}

// What to do with an issue labeled `agent:running` whose thread is in this state.
export function recover(status,{retries,idleMs},{maxRetries=3,graceMs=10*60_000}={}){
 if(!status)return 'fail';
 if(['preparing','queued','starting','running','waiting'].includes(status))return 'wait';
 // A turn that just ended may be about to change its label, or to be woken by a background task.
 if(idleMs<graceMs)return 'wait';
 return retries<maxRetries?'continue':'fail';
}
