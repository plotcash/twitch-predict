import {createContext,type ReactNode} from 'react';
import type {ManagedWalletClient} from '../plot/managed-wallet.js';

export type OnrampOrder={orderId:string;clientSecret:string;amountUsd:string;/** USDC the top-up delivers. */amountUsdc:string};
export type ManagedWalletState={
  enabled:boolean;
  status:'disabled'|'loading'|'logged-out'|'logging-in'|'creating-wallet'|'ready'|'error';
  address?:string;
  /** Login email when the provider knows it; used only as the card receipt address. */
  email?:string;
  jwt?:string;
  client:ManagedWalletClient|null;
  error?:string;
  login():void;
  logout():Promise<void>;
  /** Renders the provider's card checkout for an on-ramp order. */
  checkout?(order:OnrampOrder):ReactNode;
};
export const disabledManagedWallet:ManagedWalletState={enabled:false,status:'disabled',client:null,login:()=>{},logout:async()=>{}};
export const ManagedWalletContext=createContext<ManagedWalletState>(disabledManagedWallet);
