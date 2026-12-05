import type {ReactNode} from 'react';
import type {OnrampOrder} from '../managed-wallet-context.js';
import {Button} from './button.js';
import {Sheet} from './sheet.js';

export type BetTopUpStage='waiting'|'arrived'|'closed'|'timeout';
const stageText:Record<BetTopUpStage,string>={
 waiting:'Waiting for your USDC…',
 arrived:'Your USDC arrived.',
 closed:'This market closed before your USDC arrived. The USDC stays in your wallet.',
 timeout:'Your USDC has not arrived yet. When it does, place the bet again.',
};

/**
 * Card top-up for one bet: the provider's checkout (`children`) while the USDC is on its way, then one
 * action to confirm the bet. Closing never cancels a paid order; the USDC stays in the wallet.
 */
export function BetTopUpSheet({order,amount,tone,stage,busy,onConfirm,onClose,children}:{order:OnrampOrder;/** Bet amount, already formatted, in USDC. */amount:string;tone?:'positive'|'negative';stage:BetTopUpStage;busy:boolean;onConfirm:()=>void;onClose:()=>void;children:ReactNode}){
 return <Sheet label="Pay by card" title={`Pay ${order.amountUsd} USD by card`} className="onramp-sheet bet-top-up-sheet" tone={tone} locked={busy} onClose={onClose}>
  <p>You need {order.amountUsdc} more USDC for this bet. Crossmint charges your card (fees included) and sends the USDC to your Plot wallet on Solana Devnet.</p>
  {stage==='waiting'&&<div className="onramp-frame">{children}</div>}
  <p role="status">{stageText[stage]}</p>
  {stage==='arrived'&&<Button type="button" className="phone-confirm" tone={tone} loading={busy} onClick={onConfirm}><span>Confirm bet {amount} USDC</span></Button>}
 </Sheet>;
}
