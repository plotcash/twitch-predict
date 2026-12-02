import {useState} from 'react';
import {Button} from './components/button.js';
export function MarketComposer({onSubmit,channelLabel,defaultDuration=120}:{mode:'create';onSubmit:(input:{title:string;options:string[];durationSeconds:number})=>Promise<{id?:string;shortId?:string}>;channelLabel:string;defaultDuration?:number}){
  const [title,setTitle]=useState('');const [options,setOptions]=useState(['','']);const [duration,setDuration]=useState(String(defaultDuration));
  const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');const [ok,setOk]=useState('');
  const setOption=(i:number,v:string)=>setOptions(current=>current.map((o,j)=>j===i?v:o));
  const submit=async()=>{
    setMessage('');setOk('');
    const cleaned=options.map(o=>o.trim()).filter(Boolean);
    if(!title.trim()||cleaned.length<2)return setMessage('Fill in the question and at least two options.');
    if(new Set(cleaned.map(o=>o.toLocaleLowerCase())).size!==cleaned.length)return setMessage('Options must be different from each other.');
    if(!Number.isInteger(Number(duration))||Number(duration)<30||Number(duration)>1800)return setMessage('Use a duration between 30 and 1800 seconds.');
    setBusy(true);
    try{await onSubmit({title:title.trim(),options:cleaned,durationSeconds:Number(duration)||defaultDuration});
      setOk('Market published.');
      setTitle('');setOptions(['','']);}
    catch(e){setMessage((e as Error).message);}finally{setBusy(false);}
  };
  return <form className="market-composer" aria-label={'Create market'} onSubmit={e=>{e.preventDefault();void submit();}}>
    <label>Question<input value={title} onChange={e=>setTitle(e.target.value)} maxLength={140} placeholder="Does the red team win?"/></label>
    <fieldset><legend>Options (2 to 6)</legend>
      {options.map((o,i)=><label key={i} className="composer-option"><span className="fine">{i+1}</span>
        <input value={o} maxLength={60} aria-label={`Option ${i+1}`} onChange={e=>setOption(i,e.target.value)}/>
        {options.length>2&&i>=2&&<Button type="button" variant="ghost" aria-label={`Remove option ${i+1}`} onClick={()=>setOptions(c=>c.filter((_,j)=>j!==i))}>×</Button>}</label>)}
      {options.length<6&&<Button type="button" variant="ghost" onClick={()=>setOptions(c=>[...c,''])}>Add option</Button>}
    </fieldset>
    <label>Betting window (seconds)<input type="number" min={30} max={1800} value={duration} onChange={e=>setDuration(e.target.value)}/></label>
    <p className="fine">Channel: {channelLabel} · {'Published according to your role in the channel.'}</p>
    {message&&<p role="alert">{message}</p>}
    {ok&&<p role="status">{ok}</p>}
    <Button type="submit" className="console-primary" disabled={busy}>{busy?'Sending…':'Create market'}</Button>
  </form>;
}
