import {useEffect,useRef,useState} from 'react';
import {usePollar} from '@pollar/react';
import {pollarMemoLogin} from '../plot/pollar-login.js';
import type {PollarActionClient} from '../plot/pollar-actions.js';
import {Button} from './components/button.js';

/** Must render inside the app-level PollarProvider. */
export function PollarLoginButton({onSession,busy=false}:{onSession:(session:{wallet:string;token:string;client:PollarActionClient})=>Promise<void>|void;busy?:boolean}){
 const {isAuthenticated,verified,wallets,openLoginModal,getClient,createWallet}=usePollar();
 const [working,setWorking]=useState(false);
 const [error,setError]=useState('');
 const attempted=useRef('');
 const userInitiated=useRef(false);


 const solana=wallets.find(wallet=>wallet.chain==='SOLANA');

 async function signIn(){
  userInitiated.current=true;
  if(!isAuthenticated){openLoginModal();return;}
  attempted.current=solana?.address??'creating';
  setWorking(true);setError('');
  try{
   if(!verified)throw new Error('Esperá a que se confirme tu sesión y volvé a intentar.');
   const wallet=solana??await createWallet();
   if(wallet.chain!=='SOLANA')throw new Error('No se pudo crear una wallet Solana.');
   const session=await pollarMemoLogin({client:getClient(),wallet:wallet.address});
   await onSession({wallet:session.account.wallet,token:session.token,client:getClient() as unknown as PollarActionClient});
  }catch(e){
   setError(e instanceof Error?e.message:'No se pudo iniciar sesión con Pollar.');
  }finally{
   setWorking(false);
  }
 }

 useEffect(()=>{
  if(!userInitiated.current||!isAuthenticated||!verified||attempted.current)return;
  attempted.current=solana?.address??'creating';
  void signIn();
 }, [isAuthenticated,verified,solana?.address]);

 return <div style={{display:'grid',gap:6}}>
  <Button type="button" variant="secondary" disabled={busy||working} onClick={()=>{void signIn();}}>
   {working?'Verifying wallet…':'Continue with Google or email'}
  </Button>
  {error&&<p role="alert" style={{margin:0,fontSize:12,color:'#ff9a8a'}}>{error}</p>}
 </div>;
}
