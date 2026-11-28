import {Buffer} from 'buffer';
import {getWallets} from '@wallet-standard/app';
import type {Wallet,WalletAccount} from '@wallet-standard/base';
import type {StandardConnectFeature} from '@wallet-standard/features';
import type {SolanaSignMessageFeature,SolanaSignTransactionFeature} from '@solana/wallet-standard-features';
import {PublicKey,Transaction} from '@solana/web3.js';
import {verifySignedMessage} from '../../mobile/src/lib/message-signature.js';

export function plotBrowserWallets(){return getWallets().get().filter(w=>w.chains.includes('solana:devnet')&&'standard:connect' in w.features&&'solana:signMessage' in w.features&&'solana:signTransaction' in w.features);}
export class PlotBrowserWallet {
 private account?:WalletAccount;
 constructor(private wallet:Wallet){}
 async connect(){
  if(!this.account){const feature=(this.wallet.features as StandardConnectFeature)['standard:connect'];const response=await feature.connect();this.account=response.accounts.find(account=>account.chains.includes('solana:devnet'));}
  if(!this.account)throw new Error('La wallet no ofreció una cuenta de Devnet.');return {publicKey:new PublicKey(this.account.address)};
 }
 async signMessage(message:Uint8Array,expectedWallet:string){const {publicKey}=await this.connect();if(publicKey.toBase58()!==expectedWallet||!this.account)throw new Error('La wallet cambió.');const feature=(this.wallet.features as SolanaSignMessageFeature)['solana:signMessage'];const [result]=await feature.signMessage({account:this.account,message});if(!result||!Buffer.from(result.signedMessage).equals(Buffer.from(message)))throw new Error('La wallet modificó el mensaje.');return verifySignedMessage(message,Buffer.concat([message,result.signature]),publicKey);}
 async signTransaction(tx:Transaction){await this.connect();if(!this.account)throw new Error('Wallet no disponible.');const feature=(this.wallet.features as SolanaSignTransactionFeature)['solana:signTransaction'];if(!feature.supportedTransactionVersions.includes('legacy'))throw new Error('La wallet no admite esta transacción.');const [result]=await feature.signTransaction({account:this.account,chain:'solana:devnet',transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false})});if(!result)throw new Error('La wallet no devolvió una transacción.');return Transaction.from(result.signedTransaction);}
}
