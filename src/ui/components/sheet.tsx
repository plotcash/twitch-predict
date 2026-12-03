import {useEffect,useRef,type ReactNode} from 'react';

/** Bottom sheet on phones, centered dialog on wide screens. `locked` ignores Escape while something is being sent; × always works, since a wallet may never answer. */
export function Sheet({label,title,tone,className='',locked=false,onClose,children}:{label:string;title:string;tone?:string;className?:string;locked?:boolean;onClose:()=>void;children:ReactNode}){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const element=dialog.current;if(element&&!element.open)element.showModal();return()=>{if(element?.open)element.close();};},[]);
 return <dialog ref={dialog} aria-label={label} className={`phone-bet-sheet ${className}`.trim()} data-choice-tone={tone} onCancel={event=>{event.preventDefault();if(!locked)onClose();}}>
  <div className="phone-sheet-head"><h2>{title}</h2><button type="button" className="phone-icon-button" aria-label="Close" onClick={onClose}>×</button></div>
  {children}
 </dialog>;
}
