import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain JavaScript: the agents' machine runs it without a build
import {complexity,dependencies,recover,toStart} from '../scripts/factory/plan.mjs';
const issue=(number:number,labels:string[],extra={})=>({number,title:'t',body:'',author:{login:'me'},labels:labels.map(name=>({name})),...extra});
const options={owner:'me',max:2,closed:()=>true};
const numbers=(list:{number:number}[])=>list.map(item=>item.number);

test('only ready issues by the owner with exactly one complexity start, oldest first',()=>{
 const ready=['agent:ready','complexity:low'];
 assert.deepEqual(numbers(toStart([issue(9,ready),issue(3,ready),issue(1,ready,{author:{login:'stranger'}}),issue(2,['complexity:low']),issue(4,['agent:ready']),issue(5,[...ready,'complexity:high']),issue(6,[...ready,'agent:failed'])],options)),[3,9]);
});
test('running issues use up the worker limit',()=>{
 const ready=['agent:ready','complexity:high'];
 assert.deepEqual(numbers(toStart([issue(1,['agent:running']),issue(2,ready),issue(3,ready)],options)),[2]);
 assert.deepEqual(toStart([issue(1,['agent:running']),issue(2,['agent:running']),issue(4,['agent:running']),issue(3,ready)],options),[]);
});
test('an issue waits for its dependencies',()=>{
 assert.deepEqual(dependencies('Contexto #1\n**Depende de:** #12, #13\nDepends on: #14'),[12,13,14]);
 assert.deepEqual(dependencies('Depende de: ninguno'),[]);
 assert.deepEqual(dependencies(null),[]);
 const waiting=issue(5,['agent:ready','complexity:low'],{body:'Depende de: #4'});
 assert.deepEqual(toStart([waiting],{...options,closed:()=>false}),[]);
 assert.deepEqual(numbers(toStart([waiting],options)),[5]);
});
test('a stopped thread continues a few times and then fails',()=>{
 const old=60*60_000;
 assert.equal(recover('running',{retries:9,idleMs:old}),'wait');
 assert.equal(recover('waiting',{retries:0,idleMs:old}),'wait');
 assert.equal(recover('completed',{retries:0,idleMs:1000}),'wait');
 assert.equal(recover('failed',{retries:0,idleMs:old}),'continue');
 assert.equal(recover('completed',{retries:3,idleMs:old}),'fail');
 assert.equal(recover(undefined,{retries:0,idleMs:0}),'fail');
 assert.equal(complexity(issue(1,['bug'])),null);
});
