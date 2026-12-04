import type {ReactNode} from 'react';
import {Loader2} from 'lucide-react';
import {PhoneGlass} from './phone-glass.js';

/** The three states of any list or screen that reads from the server. */
export function LoadingState({children='Loading…'}:{children?:ReactNode}){return <div className="phone-loading" role="status" aria-live="polite"><Loader2 size={20} className="phone-spin" aria-hidden="true"/>{children}</div>;}
/** One line of work in progress inside a screen that is already usable. */
export function BusyNote({children,className='phone-feedback'}:{children:ReactNode;className?:string}){return <p className={`${className} phone-busy`} role="status"><Loader2 size={14} className="phone-spin" aria-hidden="true"/><span>{children}</span></p>;}
/** Market cards that have not arrived yet, with the shape of the real ones so the feed does not jump. */
export function MarketSkeletons({children='Loading markets…'}:{children?:ReactNode}){return <div className="phone-feed phone-skeletons" role="status">{[0,1].map(card=><PhoneGlass key={card} data-choice-tone="neutral" className="phone-market phone-skeleton">
 <div className="phone-market-top"><i className="phone-skeleton-channel"/>{card===0&&<span className="phone-status">{children}</span>}</div>
 <i className="phone-skeleton-title"/><i className="phone-skeleton-meta"/><i className="phone-skeleton-pool"/>
 <div className="phone-outcomes"><i/><i/></div>
</PhoneGlass>)}</div>;}
export function EmptyState({children,action}:{children:ReactNode;action?:ReactNode}){return <div className="phone-empty" role="status"><span>{children}</span>{action}</div>;}
export function ErrorState({children,onRetry}:{children:ReactNode;onRetry?:()=>void}){return <div className="phone-error" role="alert"><span>{children}</span>{onRetry&&<button type="button" onClick={onRetry}>Retry</button>}</div>;}
