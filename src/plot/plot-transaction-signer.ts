import { Buffer } from 'buffer';
import { PublicKey, Transaction } from '@solana/web3.js';
import { validatePlotTransaction, type PlotSigningPolicy } from './plot-transaction-policy.js';
import type { PlotRequest, PlotTransactionSigner } from './plot-intent-client.js';
export interface PlotWalletPort { connect(): Promise<{ publicKey: PublicKey }>; signTransaction(tx: Transaction): Promise<Transaction> }
/** Checks the wallet and exact message independently of the fee payer. */
export class PlotWalletSigner implements PlotTransactionSigner {
  constructor(private readonly wallet: PlotWalletPort, private readonly policy?: PlotSigningPolicy) {}
  async sign(encoded: string, expectedWallet: string, request?: PlotRequest): Promise<string> {
    if (encoded.length > 2000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Invalid transaction.');
    const tx = Transaction.from(Buffer.from(encoded, 'base64'));
    const expected = new PublicKey(expectedWallet);
    if (this.policy) { if (!request || request.wallet !== expectedWallet) throw new Error('Missing the verified PLOT request.'); validatePlotTransaction(tx, request, this.policy); }
    const account = await this.wallet.connect();
    if (!account.publicKey.equals(expected)) throw new Error(`Switch your wallet to ${expectedWallet.slice(0,4)}…${expectedWallet.slice(-4)}, the one you signed in with, and try again.`);
    const message = Buffer.from(tx.serializeMessage());
    const required = tx.compileMessage().accountKeys.slice(0, tx.compileMessage().header.numRequiredSignatures);
    if (!required.some(key => key.equals(expected))) throw new Error('La wallet no es firmante requerida.');
    const signed = await this.wallet.signTransaction(tx);
    if (!Buffer.from(signed.serializeMessage()).equals(message) || !signed.signatures.some(entry => entry.publicKey.equals(expected) && entry.signature) || !signed.verifySignatures(false)) throw new Error('The signature or message does not match.');
    return Buffer.from(signed.serialize({ requireAllSignatures: false, verifySignatures: true })).toString('base64');
  }
}
