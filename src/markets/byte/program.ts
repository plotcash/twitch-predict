import {Buffer} from 'buffer';
import {PublicKey,SystemProgram,TransactionInstruction} from '@solana/web3.js';
import type {ManagedInstruction} from '../../plot/managed-wallet.js';
import type {PlotRequest} from '../../plot/plot-intent-client.js';

// Shared by the browser and the server: no `node:*` imports.
export const BYTE_PROVIDER_ID='byte-usdc-devnet';
export const BYTE_PROGRAM='24Vpfc8vEZtTnC9yLmbBHx13PyV8aEHVYBF5YE4BgRYK';
export const BYTE_USDC_MINT='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'; // === USDC_DEVNET
export const BYTE_TOKEN_PROGRAM='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const ATA_PROGRAM='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const BYTE_USDC_DECIMALS=6, BYTE_MIN_BET=100_000n;
export const DEVNET_GENESIS='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const PLACE_BET_TOKEN=Buffer.from('9f8dd94084a55f84','hex');
export const CLAIM_TOKEN=Buffer.from('74ce1bbfa6130049','hex');

const MAX_U64=0xffff_ffff_ffff_ffffn;
const u64le=(value:bigint)=>{
  if(value<0n||value>MAX_U64)throw new Error('u64 out of range');
  const out=Buffer.alloc(8);let rest=value;
  for(let i=0;i<8;i++){out[i]=Number(rest&0xffn);rest>>=8n;}
  return out;
};
const readU64=(data:Uint8Array,offset:number)=>{let value=0n;for(let i=7;i>=0;i--)value=(value<<8n)+BigInt(data[offset+i]);return value;};
const key=(address:string)=>new PublicKey(address);

/** findProgramAddressSync([owner,TOKEN,mint],ATA). Accepts owners off the curve (Swig wallets). */
export function associatedTokenAddress(owner:string,mint=BYTE_USDC_MINT):string{
  return PublicKey.findProgramAddressSync([key(owner).toBuffer(),key(BYTE_TOKEN_PROGRAM).toBuffer(),key(mint).toBuffer()],key(ATA_PROGRAM))[0].toBase58();
}

/** PDA ["bet",market,bettor,u64le(nonce)]. */
export function betAddress(market:string,bettor:string,nonce:bigint):string{
  return PublicKey.findProgramAddressSync([Buffer.from('bet'),key(market).toBuffer(),key(bettor).toBuffer(),u64le(nonce)],key(BYTE_PROGRAM))[0].toBase58();
}

export type PlaceBet={market:string;bettor:string;option:number;amount:bigint;nonce:bigint;minWeight:bigint};
type Account={pubkey:string;isSigner:boolean;isWritable:boolean};

const placeBetAccounts=(market:string,bettor:string,nonce:bigint):Account[]=>[
  {pubkey:market,isSigner:false,isWritable:true},
  {pubkey:BYTE_USDC_MINT,isSigner:false,isWritable:false},
  {pubkey:associatedTokenAddress(market),isSigner:false,isWritable:true},
  {pubkey:associatedTokenAddress(bettor),isSigner:false,isWritable:true},
  {pubkey:betAddress(market,bettor,nonce),isSigner:false,isWritable:true},
  {pubkey:bettor,isSigner:true,isWritable:true},
  {pubkey:bettor,isSigner:true,isWritable:true}, // payer = bettor
  {pubkey:BYTE_TOKEN_PROGRAM,isSigner:false,isWritable:false},
  {pubkey:SystemProgram.programId.toBase58(),isSigner:false,isWritable:false},
];
const instruction=(programId:string,accounts:Account[],data:Buffer)=>new TransactionInstruction({programId:key(programId),keys:accounts.map(account=>({...account,pubkey:key(account.pubkey)})),data});

/**
 * data: disc(8)+option u8+amount u64le+nonce u64le+minWeight u64le = 33 B. Accounts (9, in order):
 * market W · mint R · ATA(market) W · ATA(bettor) W · bet W · bettor S+W · payer(=bettor) S+W · Tokenkeg R · System R
 */
export function buildPlaceBetToken(p:PlaceBet):TransactionInstruction{
  if(!Number.isInteger(p.option)||p.option<0||p.option>255)throw new Error('option out of range');
  const data=Buffer.concat([PLACE_BET_TOKEN,Buffer.from([p.option]),u64le(p.amount),u64le(p.nonce),u64le(p.minWeight)]);
  return instruction(BYTE_PROGRAM,placeBetAccounts(p.market,p.bettor,p.nonce),data);
}

/** Throws unless the instruction is exactly a PlaceBetToken built by `buildPlaceBetToken`. */
export function decodePlaceBetToken(ix:{programId:string;accounts:Account[];data:string}):PlaceBet{
  const fail=(reason:string):never=>{throw new Error(`Invalid PlaceBetToken ${reason}.`);};
  if(ix.programId!==BYTE_PROGRAM)fail('program');
  if(typeof ix.data!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(ix.data))fail('data');
  const data=Buffer.from(ix.data,'base64');
  if(data.toString('base64')!==ix.data||data.length!==33||!data.subarray(0,8).equals(PLACE_BET_TOKEN))fail('data');
  if(!Array.isArray(ix.accounts)||ix.accounts.length!==9)fail('accounts');
  const market=ix.accounts[0].pubkey,bettor=ix.accounts[5].pubkey;
  const option=data[8],amount=readU64(data,9),nonce=readU64(data,17),minWeight=readU64(data,25);
  const expected=placeBetAccounts(market,bettor,nonce);
  if(ix.accounts.some((account,i)=>account.pubkey!==expected[i].pubkey||account.isSigner!==expected[i].isSigner||account.isWritable!==expected[i].isWritable))fail('accounts');
  return {market,bettor,option,amount,nonce,minWeight};
}

/** Size of Byte's market account with the 13-character `pm_…` observed on devnet; the account grows with the id. */
export const BYTE_MARKET_SIZE=321;
/** Account discriminator observed on devnet; it tells Byte's market account apart from another layout. */
export const BYTE_MARKET_DISCRIMINATOR=Buffer.from('dbbed53700e3c69a','hex');
/** What the market account holds on-chain: `settled` once Byte resolved or voided it there; stakes in base units per option. */
export type ByteChainMarket={settled:boolean;pools:bigint[];total:bigint};

const BYTE_MARKET_PM_LENGTH_OFFSET=74,BYTE_MARKET_PM_OFFSET=78,BYTE_MARKET_TRAILING=230;
const BYTE_MARKET_STATUS_OFFSET=0,BYTE_MARKET_OPTIONS_OFFSET=1,BYTE_MARKET_POOLS_OFFSET=27,BYTE_MARKET_TOTAL_OFFSET=123;

/**
 * Byte publishes no layout for its market account. Observed on devnet (2026-12-09) and matched against Byte's API pools on 34
 * markets: discriminator 8 B at 0, u32le length of the `pm_…` at 74 followed by the id, then status u8 (0 while open),
 * option count u8, pools u64le[6] and total u64le. All fields after the id move with its length. Anything that does not fit
 * (another owner, discriminator, id, size or option count, or pools that do not add up to the total) is not read: null.
 */
export function decodeByteMarketAccount(account:{owner:PublicKey|string;data:Uint8Array}|null,options:number,pm:string):ByteChainMarket|null{
  if(!account)return null;
  const owner=typeof account.owner==='string'?account.owner:account.owner.toBase58(),data=account.data;
  if(owner!==BYTE_PROGRAM||options<2||options>6||data.length<BYTE_MARKET_PM_OFFSET)return null;
  if(!Buffer.from(data.subarray(0,BYTE_MARKET_DISCRIMINATOR.length)).equals(BYTE_MARKET_DISCRIMINATOR))return null;
  const length=(data[BYTE_MARKET_PM_LENGTH_OFFSET]|(data[BYTE_MARKET_PM_LENGTH_OFFSET+1]<<8)|(data[BYTE_MARKET_PM_LENGTH_OFFSET+2]<<16)|(data[BYTE_MARKET_PM_LENGTH_OFFSET+3]<<24))>>>0;
  const expected=Buffer.from(pm,'utf8'),base=BYTE_MARKET_PM_OFFSET+length;
  if(length!==expected.length||data.length!==base+BYTE_MARKET_TRAILING)return null;
  for(let i=0;i<length;i++)if(data[BYTE_MARKET_PM_OFFSET+i]!==expected[i])return null;
  if(data[base+BYTE_MARKET_OPTIONS_OFFSET]!==options)return null;
  const pools=Array.from({length:options},(_,i)=>readU64(data,base+BYTE_MARKET_POOLS_OFFSET+8*i)),total=readU64(data,base+BYTE_MARKET_TOTAL_OFFSET);
  if(pools.reduce((sum,pool)=>sum+pool,0n)!==total)return null;
  return {settled:data[base+BYTE_MARKET_STATUS_OFFSET]!==0,pools,total};
}

/**
 * Client check before signing (CA-11): exact layout, market===marketAccount, bettor===request.wallet,
 * option, amount and nonce (= sequence) equal to the request, and no other signers.
 */
export function validateBytePlaceBet(ix:ManagedInstruction,request:PlotRequest,marketAccount:string|undefined):void{
  const invalid=()=>new Error('Invalid Byte instruction.');
  let bet:PlaceBet;
  try{bet=decodePlaceBetToken(ix);}catch{throw invalid();}
  const {option,amount,sequence}=request.parameters;
  if(request.operation!=='place_prediction'||!marketAccount||bet.market!==marketAccount||bet.bettor!==request.wallet||bet.option!==option)throw invalid();
  if(typeof amount!=='string'||!/^[0-9]+$/.test(amount)||bet.amount!==BigInt(amount))throw invalid();
  if(typeof sequence!=='string'||!/^[0-9]+$/.test(sequence)||bet.nonce!==BigInt(sequence))throw invalid();
}

/** data = CLAIM_TOKEN; accounts: market W · mint R · ATA(market) W · bet W · bettor W · ATA(bettor) W · rentPayer W · Tokenkeg R. */
export function buildClaimToken(p:{market:string;bettor:string;nonce:bigint;rentPayer:string}):TransactionInstruction{
  return instruction(BYTE_PROGRAM,[
    {pubkey:p.market,isSigner:false,isWritable:true},
    {pubkey:BYTE_USDC_MINT,isSigner:false,isWritable:false},
    {pubkey:associatedTokenAddress(p.market),isSigner:false,isWritable:true},
    {pubkey:betAddress(p.market,p.bettor,p.nonce),isSigner:false,isWritable:true},
    {pubkey:p.bettor,isSigner:false,isWritable:true},
    {pubkey:associatedTokenAddress(p.bettor),isSigner:false,isWritable:true},
    {pubkey:p.rentPayer,isSigner:false,isWritable:true},
    {pubkey:BYTE_TOKEN_PROGRAM,isSigner:false,isWritable:false},
  ],Buffer.from(CLAIM_TOKEN));
}

/** Associated Token Account program CreateIdempotent (data [1]) for the USDC ATA of `owner`. */
export function createAtaIdempotent(payer:string,owner:string):TransactionInstruction{
  return instruction(ATA_PROGRAM,[
    {pubkey:payer,isSigner:true,isWritable:true},
    {pubkey:associatedTokenAddress(owner),isSigner:false,isWritable:true},
    {pubkey:owner,isSigner:false,isWritable:false},
    {pubkey:BYTE_USDC_MINT,isSigner:false,isWritable:false},
    {pubkey:SystemProgram.programId.toBase58(),isSigner:false,isWritable:false},
    {pubkey:BYTE_TOKEN_PROGRAM,isSigner:false,isWritable:false},
  ],Buffer.from([1]));
}
