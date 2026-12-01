import {useEffect,useRef,useState} from 'react';
import type {ManagedWalletClient} from '../plot/managed-wallet.js';
import {Button} from './components/button.js';
import {useManagedWallet} from './managed-wallet-provider.js';

export type ManagedSession={wallet:string;token:string;client:ManagedWalletClient};
type SessionResponse={token?:unknown;account?:{wallet?:unknown}};

/** Exchanges the Crossmint session for a Plot session. The server resolves the wallet from the JWT. */
export async function crossmintPlotSession(jwt:string,address:string,request:typeof fetch=fetch):Promise<{token:string;wallet:string}>{
  const response=await request('/api/auth/crossmint/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jwt}),signal:AbortSignal.timeout(20_000)});
  const body=await response.json().catch(()=>({})) as SessionResponse&{error?:unknown};
  if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'No se pudo iniciar sesión.');
  if(typeof body.token!=='string'||!/^[a-f0-9]{64}$/.test(body.token)||typeof body.account?.wallet!=='string')throw new Error('El servidor devolvió una sesión inválida.');
  if(body.account.wallet!==address)throw new Error('La wallet de tu cuenta no coincide con la de este navegador. Volvé a entrar.');
  return {token:body.token,wallet:body.account.wallet};
}

const label:Record<string,string>={loading:'Loading…','logging-in':'Signing in…','creating-wallet':'Creating your wallet…'};

/** "Continue with Google or email": Crossmint login, then one server exchange; no wallet signature. */
export function ManagedLoginButton({onSession,busy=false}:{onSession:(session:ManagedSession)=>Promise<void>|void;busy?:boolean}){
  const managed=useManagedWallet();
  const [working,setWorking]=useState(false),[error,setError]=useState('');
  const [wanted,setWanted]=useState(false),done=useRef('');
  useEffect(()=>{
    if(!wanted||managed.status!=='ready'||!managed.jwt||!managed.address||!managed.client||done.current===managed.address)return;
    done.current=managed.address;setWorking(true);setError('');
    const {jwt,address,client}=managed;
    void crossmintPlotSession(jwt,address).then(session=>onSession({...session,client})).catch(problem=>{done.current='';setError(problem instanceof Error?problem.message:'No se pudo iniciar sesión.');}).finally(()=>setWorking(false));
  },[wanted,managed.status,managed.jwt,managed.address,managed.client]);
  if(!managed.enabled)return managed.status==='loading'?null:<p role="status">Google and email sign-in is not available right now.</p>;
  const pending=working||['logging-in','creating-wallet'].includes(managed.status)&&wanted;
  return <div className="managed-login">
    <Button type="button" variant="secondary" disabled={busy||pending||managed.status==='loading'} onClick={()=>{setWanted(true);done.current='';setError('');if(managed.status==='logged-out'||managed.status==='error')managed.login();}}>
      {working?'Verifying…':pending?label[managed.status]??'Signing in…':'Continue with Google or email'}
    </Button>
    {managed.error&&wanted&&<p role="alert" className="auth-error">{managed.error}</p>}
    {error&&<p role="alert" className="auth-error">{error}</p>}
  </div>;
}
