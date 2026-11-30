import {readFile,writeFile} from 'node:fs/promises';
import type {Documents} from '../../src/cloud/documents.js';
import type {Points} from '../../src/points.js';

export async function grantStreamer(points:Points,token:string,documents?:Documents){
 const {id}=points.me(token);
 if(documents){
  await documents.pool.query(
   'INSERT INTO plot_private.account_roles(namespace,account_id,is_streamer) VALUES($1,$2,true) ON CONFLICT(namespace,account_id) DO UPDATE SET is_streamer=true',
   [documents.namespace,id]);
 }else{
  const file=`${points.directory}/points.json`;
  const data=JSON.parse(await readFile(file,'utf8'));
  data.accounts[id].isStreamer=true;
  await writeFile(file,JSON.stringify(data));
 }
 await points.load();
}
