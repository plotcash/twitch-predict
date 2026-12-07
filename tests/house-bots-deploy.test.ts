import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const read=(path:string)=>readFileSync(join(root,path),'utf8');
const requiredVariables=['HOUSE_BOTS_API_URL','HOUSE_BOTS_RPC_URL','HOUSE_BOTS_KEYPAIR_A_FILE','HOUSE_BOTS_KEYPAIR_B_FILE'];
const optionalVariables=['HOUSE_BOTS_AMOUNT','HOUSE_BOTS_POLL_SECONDS','HOUSE_BOTS_CLOSE_MARGIN_SECONDS','HOUSE_BOTS_MIN_SOL_LAMPORTS','HOUSE_BOTS_AUTH_ORIGIN'];

test('the unit never restarts a refusal and reads its env from the user config',()=>{
 const unit=read('deploy/house-bots/plot-house-bots.service');
 const lines=unit.split('\n').map(line=>line.trim());
 for(const directive of [
  '[Unit]',
  'Description=Plot house bots (devnet)',
  '[Service]',
  'Type=simple',
  'WorkingDirectory=%h/plot-house-bots',
  'EnvironmentFile=%h/.config/plot-house-bots/env',
  'Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin',
  'ExecStart=%h/plot-house-bots/node_modules/.bin/tsx src/house-bots/main.ts',
  'Restart=on-failure',
  'RestartSec=30',
  'RestartPreventExitStatus=78',
  'TimeoutStopSec=60',
  '[Install]',
  'WantedBy=default.target',
 ])assert.ok(lines.includes(directive),directive);
 assert.doesNotMatch(unit,/tailscale/i);
 assert.doesNotMatch(unit,/^(User|Group)=/m);
});

test('the doc covers every variable of the env example and the manual steps',()=>{
 const example=read('deploy/house-bots/env.example');
 const doc=read('docs/house-bots.md');
 const entries=example.split('\n').map(line=>line.trim().match(/^(#\s*)?([A-Z][A-Z0-9_]*)=(.*)$/)).filter(match=>match!==null);
 const keys=entries.map(match=>match[2]);
 assert.deepEqual([...keys].sort(),[...requiredVariables,...optionalVariables].sort());
 for(const key of keys)assert.ok(doc.includes(key),key);
 for(const match of entries){
  const commented=match[1]!==undefined;
  assert.equal(commented,optionalVariables.includes(match[2]),`${match[2]} commented=${commented}`);
  if(!commented)assert.notEqual(match[3],'',`${match[2]} needs an example value`);
 }
 assert.doesNotMatch(example,/\[\s*\d+\s*,/);
 for(const needle of [
  'PLOT_HOUSE_BOT_WALLETS',
  'enable-linger',
  'systemctl --user enable --now plot-house-bots',
  'journalctl --user -u plot-house-bots',
  'faucet.circle.com',
 ])assert.ok(doc.includes(needle),needle);
});
