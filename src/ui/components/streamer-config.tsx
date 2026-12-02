import {Download,Link2,Share2} from 'lucide-react';
import {drawQr} from '../streamer-page.js';

export function StreamerChannelConfig({login}:{login:string}){
 const origin=location.origin;
 const shareUrl=`${origin}/app?channel=${encodeURIComponent(login)}#markets`;
 const copy=async(value:string,label:string)=>{try{await navigator.clipboard.writeText(value);}catch{window.prompt(`Copy ${label}:`,value);}};
 const downloadQr=async()=>{
  const canvas=document.createElement('canvas');
  await drawQr(canvas,shareUrl);
  const link=document.createElement('a');link.download=`plot-qr-${login}.png`;link.href=canvas.toDataURL('image/png');link.click();
 };
 const downloadOverlay=()=>{
  const url=new URL(`/overlay/twitch/${encodeURIComponent(login)}`,origin).href;
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Plot overlay</title><meta http-equiv="refresh" content="0; url=${url.replaceAll('&','&amp;').replaceAll('"','&quot;')}"></head><body></body></html>`;
  const objectUrl=URL.createObjectURL(new Blob([html],{type:'text/html'}));
  const link=document.createElement('a');link.download=`plot-overlay-${login}.html`;link.href=objectUrl;link.click();
  setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
 };
 return <section className="phone-share" aria-label="Share channel">
  <h2>Share channel</h2>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Share2 size={20}/></span><span className="phone-connected-label">Share link</span><small className="phone-connected-status">{shareUrl}</small><button type="button" className="phone-connected-action" onClick={()=>void copy(shareUrl,'the channel link')}>Copy</button></div>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Download size={20}/></span><span className="phone-connected-label">QR code</span><small className="phone-connected-status">To share your predictions</small><button type="button" className="phone-connected-action" onClick={()=>void downloadQr()}>Download</button></div>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Link2 size={20}/></span><span className="phone-connected-label">OBS URL</span><small className="phone-connected-status">{`${origin}/overlay/twitch/${login}`}</small><button type="button" className="phone-connected-action" onClick={()=>void copy(`${origin}/overlay/twitch/${login}`,'the OBS URL')}>Copy</button></div>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Download size={20}/></span><span className="phone-connected-label">OBS overlay</span><small className="phone-connected-status">Download the file to add it as a browser source</small><button type="button" className="phone-connected-action" onClick={downloadOverlay}>Download</button></div>
 </section>;
}
