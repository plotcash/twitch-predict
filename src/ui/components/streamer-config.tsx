import {Download,Link2,MonitorSmartphone,Share2} from 'lucide-react';
import {drawQr} from '../streamer-page.js';

export function StreamerChannelConfig({login}:{login:string}){
 const origin=location.origin;
 const shareUrl=`${origin}/app?channel=${encodeURIComponent(login)}#markets`;
 const copy=async(value:string,label:string)=>{try{await navigator.clipboard.writeText(value);}catch{window.prompt(`Copiá ${label}:`,value);}};
 const downloadQr=async()=>{
  const canvas=document.createElement('canvas');
  await drawQr(canvas,shareUrl);
  const link=document.createElement('a');link.download=`plot-qr-${login}.png`;link.href=canvas.toDataURL('image/png');link.click();
 };
 return <section className="phone-share" aria-label="Compartir canal">
  <h2>Compartir canal</h2>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Share2 size={20}/></span><span className="phone-connected-label">Enlace para compartir</span><small className="phone-connected-status">{shareUrl}</small><button type="button" className="phone-connected-action" onClick={()=>void copy(shareUrl,'el enlace del canal')}>Copiar</button></div>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Download size={20}/></span><span className="phone-connected-label">Código QR</span><small className="phone-connected-status">Para compartir tus predicciones</small><button type="button" className="phone-connected-action" onClick={()=>void downloadQr()}>Descargar</button></div>
  <div className="phone-connected-row"><span className="phone-connected-icon"><Link2 size={20}/></span><span className="phone-connected-label">URL para OBS</span><small className="phone-connected-status">{`${origin}/overlay/twitch/${login}`}</small><button type="button" className="phone-connected-action" onClick={()=>void copy(`${origin}/overlay/twitch/${login}`,'la URL para OBS')}>Copiar</button></div>
  <div className="phone-connected-row"><span className="phone-connected-icon"><MonitorSmartphone size={20}/></span><span className="phone-connected-label">Tus predicciones</span><a className="phone-connected-action" href={`/app?channel=${encodeURIComponent(login)}#markets`}>Ver</a></div>
 </section>;
}
