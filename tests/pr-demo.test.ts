import assert from 'node:assert/strict';
import {test} from 'node:test';
import {evaluate,hasImage} from '../scripts/pr-demo.mjs';

const src={path:'src/server.ts',status:'modified'};

test('passes with a markdown image in the body',()=>{
 assert.equal(evaluate({body:'Antes:\n![antes](https://github.com/user-attachments/assets/1.png)',files:[src]}).pass,true);
});

test('passes with an <img> in the body',()=>{
 assert.equal(evaluate({body:'<img width="360" alt="después" src="https://github.com/user-attachments/assets/2.png">',files:[src]}).pass,true);
});

test('passes when the PR adds an E2E',()=>{
 const result=evaluate({body:'Sin capturas.',files:[src,{path:'tests/market.e2e.ts',status:'added'}]});
 assert.equal(result.pass,true);
 assert.match(result.reason,/tests\/market\.e2e\.ts/);
});

test('passes when the PR modifies an E2E, also in a subfolder',()=>{
 assert.equal(evaluate({body:'',files:[src,{path:'tests/flows/payout.e2e.ts',status:'modified'}]}).pass,true);
});

test('fails without an image or an E2E, and says what is missing',()=>{
 const result=evaluate({body:'Arregla el cálculo.',files:[src,{path:'tests/market-amount.test.ts',status:'modified'}]});
 assert.equal(result.pass,false);
 assert.match(result.reason,/imágenes/);
 assert.match(result.reason,/e2e\.ts/);
 assert.match(result.reason,/no-demo/);
});

test('a removed E2E is not a demo',()=>{
 assert.equal(evaluate({body:'',files:[src,{path:'tests/old.e2e.ts',status:'removed'}]}).pass,false);
});

test('is exempt when it only touches docs and workflow config',()=>{
 const files=['docs/issue-workflow.md','.humanlayer/tasks/x/01.md','.claude/skills/a/SKILL.md','.github/workflows/ci.yml','README.md'].map(path=>({path,status:'modified'}));
 const result=evaluate({body:'',files});
 assert.equal(result.pass,true);
 assert.match(result.reason,/Exenta/);
});

test('mixed docs and src without a demo fails',()=>{
 assert.equal(evaluate({body:'',files:[{path:'docs/a.md',status:'modified'},src]}).pass,false);
});

test('the no-demo label exempts it',()=>{
 const result=evaluate({body:'',labels:['agent:review','no-demo'],files:[src]});
 assert.equal(result.pass,true);
 assert.match(result.reason,/no-demo/);
});

test('images inside comments or code do not count',()=>{
 assert.equal(hasImage('<!-- ![captura](url) -->'),false);
 assert.equal(hasImage('```md\n![captura](url)\n```'),false);
 assert.equal(hasImage('Usá `<img src="x">`.'),false);
 assert.equal(hasImage('![]()'),false);
 assert.equal(hasImage(null),false);
});
