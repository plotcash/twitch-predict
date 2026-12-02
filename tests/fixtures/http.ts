import type {Express} from 'express';
import type {AddressInfo} from 'node:net';
export async function withServer<T>(app:Express,work:(url:string)=>Promise<T>){
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 try{return await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);}finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
