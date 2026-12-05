import {PlotLogo,PlotBrandLink} from './components/plot.js';
import {enhancePointerGlow} from '@/components/ui/spotlight-card';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {createRoot} from 'react-dom/client';
import {ArrowRight,RotateCcw,Check} from 'lucide-react';
import {BalloonWordmark} from './components/balloon-wordmark.js';
import {Button} from './components/button.js';
import {StreamerSearch} from './streamer-search.js';
import {anonymousId,track} from './lib/analytics.js';


function WaitlistForm(){
  const [email,setEmail]=useState(''),[state,setState]=useState<'idle'|'saving'|'joined'|'error'>('idle'),[error,setError]=useState('');
  const sending=useRef(false);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(sending.current)return;
    sending.current=true;setState('saving');setError('');
    try{
      const response=await fetch('/api/waitlist',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,anonymousId:anonymousId()})});
      if(!response.ok){const result=await response.json();throw new Error(result.error||'We couldn’t save your email. Please try again.');}
      setState('joined');setEmail('');
    }catch(error){setError(error instanceof Error?error.message:'We couldn’t save your email. Please try again.');setState('error');}
    finally{sending.current=false;}
  }
  return <form id="waitlist" className="waitlist-form" aria-label="Waitlist" onSubmit={event=>void submit(event)}>
    <label htmlFor="waitlist-email">Join the waitlist</label>
    {state!=='joined'&&<div className="waitlist-controls"><input id="waitlist-email" name="email" type="email" autoComplete="email" placeholder="Your email" maxLength={254} required value={email} onChange={event=>setEmail(event.target.value)} aria-describedby="waitlist-feedback" aria-invalid={state==='error'||undefined} readOnly={state==='saving'}/><Button type="submit" loading={state==='saving'} aria-label="Join the waitlist">Join <ArrowRight size={16} aria-hidden="true"/></Button></div>}
    <p id="waitlist-feedback" role={state==='error'?'alert':'status'} aria-live="polite">{state==='joined'?'You’re on the list. We’ll let you know when you can get in.':error||'We’ll email you when access opens.'}</p>
  </form>;
}

function PredictionPreview(){
  const [side,setSide]=useState<'Win'|'Lose'|null>(null);
  return <div className="prediction-preview" data-ui="" aria-label="Sample prediction">
    <div className="preview-meta"><span>Try a prediction</span><span className="example-label">Sample</span></div>
    <h2>Will they win the next game?</h2>
    <div className="preview-pool"><span>Sample pool<strong>{side?'1,250':'1,000'} <small>pts</small></strong></span><span>Your balance<strong>{side?'9,750':'10,000'} <small>pts</small></strong></span></div>
    <div className="preview-split" aria-hidden="true"><span style={{flex:side==='Win'?850:600}}/><span style={{flex:side==='Lose'?650:400}}/></div>
    <div className="preview-outcomes">{(['Win','Lose'] as const).map((outcome,index)=><div className="preview-outcome" key={outcome} data-selected={side===outcome}>
      <div><strong>{outcome}</strong><span>{side?(side==='Win'?(index===0?'68%':'32%'):(index===0?'48%':'52%')):(index===0?'60%':'40%')}</span></div>
      <p>{side===outcome?'Your play: 250 pts':'Play with 250 pts'}</p>
      <Button tone={index===0?'positive':'negative'} aria-pressed={side===outcome} onClick={()=>setSide(outcome)}>{side===outcome?<><Check size={16} aria-hidden="true"/>Your pick</>:<>Pick {outcome.toLowerCase()}</>}</Button>
    </div>)}</div>
    <div className="preview-feedback"><p role="status" aria-live="polite">{side?`You picked ${side.toLowerCase()}. This is what your play looks like.`:'Pick a side to see how it works.'}</p>{side&&<Button variant="ghost" size="icon-sm" aria-label="Reset sample" onClick={()=>setSide(null)}><RotateCcw size={16}/></Button>}</div>
    <p className="preview-disclaimer">Simulation with test points. No real bets are placed.</p>
  </div>;
}
function Landing(){useEffect(()=>track('landing_viewed',{}),[]);useEffect(()=>{const node=document.querySelector<HTMLElement>('.landing');if(node)return enhancePointerGlow(node);},[]);return <div className="landing">
  <header className="landing-header"><PlotBrandLink logoClassName="landing-brand"/><nav aria-label="Navigation"><a href="#how-it-works">How it works</a><a className="waitlist-link" href="#waitlist">Join the waitlist</a></nav></header>
  <main id="content">
    <section className="landing-hero" aria-labelledby="landing-title">
      <div className="hero-copy"><h1 id="landing-title">The stream plays.<br/>You pick.</h1><p>Twitch predictions with their own pool. Pick your side and follow the play with your community.</p><WaitlistForm/></div>
      <div className="hero-product"><div className="plot-scene landing-scene"><BalloonWordmark/></div><PredictionPreview/></div>
    </section>
    <section className="landing-how" id="how-it-works" aria-labelledby="how-title"><div className="how-heading"><h2 id="how-title">Your first play, right here.</h2><p>From the stream to your side of the pool.</p></div><div className="how-details"><article><h3>Pick your side</h3><p>Open a market and play with test points. The result follows the original Twitch prediction.</p></article><article><h3>Keep your account</h3><p>Connect Phantom to keep your balance and history on Plot.</p></article></div></section>
    <section className="landing-search" id="streamer-search" aria-labelledby="search-title"><h2 id="search-title">Find your streamer</h2><p>Find your channel’s predictions by name, @username or Twitch link.</p><StreamerSearch/></section>
  </main>
  <footer className="landing-footer"><PlotLogo className="landing-brand"/><p>The next play is about to start.</p><a className="waitlist-link" href="#waitlist">Join the waitlist</a></footer>
</div>;}
// Keep bookmarks and older links pointing at app sections working.
const legacyAppLink=location.pathname==='/'&&(['#markets','#history','#streamer','#channels'].includes(location.hash)||['twitch_ticket','twitch_error','channel','market','view'].some(key=>new URLSearchParams(location.search).has(key)));
if(legacyAppLink)location.replace(`/app${location.search}${location.hash}`);
else createRoot(document.getElementById('landing-root')!).render(<Landing/>);
