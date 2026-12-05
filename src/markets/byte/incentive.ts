import {Buffer} from 'buffer';
import {PublicKey,TransactionInstruction} from '@solana/web3.js';
import type {ManagedInstruction} from '../../plot/managed-wallet.js';
import type {PlotRequest} from '../../plot/plot-intent-client.js';
import {BYTE_PROVIDER_ID,BYTE_TOKEN_PROGRAM,BYTE_USDC_DECIMALS,BYTE_USDC_MINT,associatedTokenAddress} from './program.js';

// Shared by the browser and the server: no `node:*` imports and no zod.
/** Byte's escrow. A constant, never read from Byte: if Byte reports another one, bounties pause. */
export const BYTE_ESCROW='BUKuDvwaLNjBSe9QhXEYvedBz9NBucvkFVwQ2GJX7cQQ';
export const BYTE_INCENTIVES_PATH=`/api/plot/v1/providers/${BYTE_PROVIDER_ID}/incentive-intents`;
/** SPL Token `TransferChecked`. */
export const TRANSFER_CHECKED=12;

type Account={pubkey:string;isSigner:boolean;isWritable:boolean};
const MAX_U64=0xffff_ffff_ffff_ffffn;

const transferAccounts=(wallet:string):Account[]=>[
  {pubkey:associatedTokenAddress(wallet),isSigner:false,isWritable:true},
  {pubkey:BYTE_USDC_MINT,isSigner:false,isWritable:false},
  {pubkey:associatedTokenAddress(BYTE_ESCROW),isSigner:false,isWritable:true},
  {pubkey:wallet,isSigner:true,isWritable:false},
];

/** Tokenkeg transferChecked: data [12, u64le(units), 6]; keys ATA(wallet) W · USDC mint R · ATA(BYTE_ESCROW) W · wallet S. */
export function buildByteIncentiveTransfer(p:{wallet:string;units:bigint}):TransactionInstruction{
  if(p.units<=0n||p.units>MAX_U64)throw new Error('units out of range');
  const data=Buffer.alloc(10);
  data[0]=TRANSFER_CHECKED;
  let rest=p.units;
  for(let i=1;i<9;i++){data[i]=Number(rest&0xffn);rest>>=8n;}
  data[9]=BYTE_USDC_DECIMALS;
  const wallet=new PublicKey(p.wallet).toBase58();
  return new TransactionInstruction({programId:new PublicKey(BYTE_TOKEN_PROGRAM),keys:transferAccounts(wallet).map(account=>({...account,pubkey:new PublicKey(account.pubkey)})),data});
}

/** Throws unless the instruction is exactly a transfer built by `buildByteIncentiveTransfer`. Writable flags are checked when given. */
export function decodeByteIncentiveTransfer(ix:{programId:string;accounts:{pubkey:string;isSigner:boolean;isWritable?:boolean}[];data:string}):{wallet:string;units:bigint}{
  const fail=(reason:string):never=>{throw new Error(`Invalid bounty transfer ${reason}.`);};
  if(ix.programId!==BYTE_TOKEN_PROGRAM)fail('program');
  if(typeof ix.data!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(ix.data))fail('data');
  const data=Buffer.from(ix.data,'base64');
  if(data.toString('base64')!==ix.data||data.length!==10||data[0]!==TRANSFER_CHECKED||data[9]!==BYTE_USDC_DECIMALS)fail('data');
  if(!Array.isArray(ix.accounts)||ix.accounts.length!==4)fail('accounts');
  const wallet=ix.accounts[3].pubkey;
  let expected:Account[]=[];
  try{expected=transferAccounts(wallet);}catch{fail('accounts');}
  if(ix.accounts.some((account,i)=>account.pubkey!==expected[i].pubkey||account.isSigner!==expected[i].isSigner
    ||(account.isWritable!==undefined&&account.isWritable!==expected[i].isWritable)))fail('accounts');
  let units=0n;
  for(let i=8;i>=1;i--)units=(units<<8n)+BigInt(data[i]);
  if(units===0n)fail('amount');
  return {wallet,units};
}

/** Client check before signing (CA-13): exact program, accounts, mint, escrow, decimals and amount of the request. */
export function validateByteIncentive(ix:ManagedInstruction,request:PlotRequest):void{
  const invalid=()=>new Error('Invalid Byte bounty.');
  let transfer:{wallet:string;units:bigint};
  try{transfer=decodeByteIncentiveTransfer(ix);}catch{throw invalid();}
  const {amount}=request.parameters;
  if(request.operation!=='add_incentive'||transfer.wallet!==request.wallet)throw invalid();
  if(typeof amount!=='string'||!/^[0-9]{1,20}$/.test(amount)||transfer.units!==BigInt(amount))throw invalid();
}
