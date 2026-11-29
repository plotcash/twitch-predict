import {useEffect,useRef,useState} from 'react';
import {usePollar} from '@pollar/react';
import {pollarMemoLogin} from '../plot/pollar-login.js';
import type {PollarActionClient} from '../plot/pollar-actions.js';
import {Button} from './components/button.js';

/** Must render inside the app-level PollarProvider. */
export function PollarLoginButton({onSession,busy=false}:{onSession:(session:{wallet:string;token:string;client:PollarActionClient})=>Promise<void>|void;busy?:boolean}){
 const {isAuthenticated,wallets,openLoginModal,getClient}=usePollar();
 const [working,setWorking]=useState(false);
 const [error,setError]=useState('');
 const attempted=useRef('');


 const solana=wallets.find(wallet=>wallet.chain==='SOLANA');

 async function signIn(){
  if(!isAuthenticated){openLoginModal();return;}
  if(!solana){setError('La cuenta de Pollar no tiene una wallet Solana.');return;}
  setWorking(true);setError('');
  try{
   const session=await pollarMemoLogin({client:getClient(),wallet:solana.address});
   await onSession({wallet:session.account.wallet,token:session.token,client:getClient() as unknown as PollarActionClient});
  }catch(e){
   setError(e instanceof Error?e.message:'No se pudo iniciar sesión con Pollar.');
  }finally{
   setWorking(false);
  }
 }

 useEffect(()=>{
  if(!isAuthenticated||!solana?.address||attempted.current===solana.address)return;
  attempted.current=solana.address;
  void signIn();
 }, [isAuthenticated,solana?.address]);

 return <div style={{display:'grid',gap:6}}>
  <Button type="button" variant="secondary" disabled={busy||working} onClick={()=>{void signIn();}}>
   {working?'Verificando con la wallet…':'Continuar con Google o email'}
  </Button>
  {error&&<p role="alert" style={{margin:0,fontSize:12,color:'#ff9a8a'}}>{error}</p>}
 </div>;
}
