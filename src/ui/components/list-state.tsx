import type {ReactNode} from 'react';
import {Loader2} from 'lucide-react';

/** The three states of any list or screen that reads from the server. */
export function LoadingState({children='Loading…'}:{children?:ReactNode}){return <div className="phone-loading" role="status" aria-live="polite"><Loader2 size={20} className="phone-spin" aria-hidden="true"/>{children}</div>;}
export function EmptyState({children,action}:{children:ReactNode;action?:ReactNode}){return <div className="phone-empty" role="status"><span>{children}</span>{action}</div>;}
export function ErrorState({children,onRetry}:{children:ReactNode;onRetry?:()=>void}){return <div className="phone-error" role="alert"><span>{children}</span>{onRetry&&<button type="button" onClick={onRetry}>Retry</button>}</div>;}
