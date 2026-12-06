// Operator script: devnet evidence for the Byte USDC adapter (CA-25) and, with --incentive, for Byte bounties (#111 CA-23). Devnet only, never in CI.
// Usage: PLOT_BYTE_API_KEY=… BYTE_EVIDENCE_RPC_URL=… BYTE_EVIDENCE_WALLET=… [BYTE_EVIDENCE_KEYPAIR_FILE=…] npx tsx scripts/byte-devnet-evidence.ts [--out file]
//        PLOT_BYTE_API_KEY=… BYTE_EVIDENCE_RPC_URL=… BYTE_EVIDENCE_KEYPAIR_FILE=… [BYTE_EVIDENCE_INCENTIVE_WALLET=…] npx tsx scripts/byte-devnet-evidence.ts --incentive [--out file]
// The key is read from the environment and never printed or written.
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {Connection,Keypair,PublicKey,Transaction,TransactionMessage,VersionedTransaction,type Commitment,type TransactionInstruction,type VersionedTransactionResponse} from '@solana/web3.js';
import {BytePartnerClient,type ByteConfig,type ByteMarket} from '../src/markets/byte/partner-client.js';
import {BYTE_PROGRAM,BYTE_USDC_MINT,DEVNET_GENESIS,associatedTokenAddress,betAddress,buildClaimToken,buildPlaceBetToken} from '../src/markets/byte/program.js';
import {BYTE_ESCROW,buildByteIncentiveTransfer} from '../src/markets/byte/incentive.js';

export const DEFAULT_OUT='.humanlayer/tasks/issue-110-byte-usdc-adapter/08-evidencia-devnet.md';
export const DEFAULT_INCENTIVE_OUT='.humanlayer/tasks/issue-111-byte-incentives/08-evidencia-devnet.md';
const BET_AMOUNT=1_000_000n; // 1 USDC
const BET_ACCOUNT_SIZE=146;
const WINDOW_A=1800, WINDOW_B=600; // A leaves time for the FIAT top-up and the bet from /app.
const OPTIONS:[string,string]=['Yes','No'];

export type EvidencePartner=Pick<BytePartnerClient,'config'|'create'|'market'|'resolve'|'invalidate'|'chainSync'>;
export type EvidenceConnection={
  getGenesisHash():Promise<string>;
  getBalance(address:PublicKey,commitment?:Commitment):Promise<number>;
  getParsedTokenAccountsByOwner(owner:PublicKey,filter:{mint:PublicKey},commitment?:Commitment):Promise<{value:{account:{data:{parsed:unknown}}}[]}>;
  getAccountInfo(address:PublicKey,commitment?:Commitment):Promise<{owner:PublicKey;data:Uint8Array}|null>;
  getLatestBlockhash(commitment?:Commitment):Promise<{blockhash:string;lastValidBlockHeight:number}>;
  sendRawTransaction(raw:Buffer|Uint8Array|number[]):Promise<string>;
  confirmTransaction(strategy:{signature:string;blockhash:string;lastValidBlockHeight:number},commitment?:Commitment):Promise<{value:{err:unknown}}>;
  getTransaction(signature:string,config:{maxSupportedTransactionVersion:number;commitment?:'confirmed'|'finalized'}):Promise<VersionedTransactionResponse|null>;
  getSignaturesForAddress(address:PublicKey,options?:{limit?:number}):Promise<{signature:string;err:unknown}[]>;
  simulateTransaction(tx:VersionedTransaction,config?:{sigVerify?:boolean;replaceRecentBlockhash?:boolean}):Promise<{value:{err:unknown;logs:string[]|null}}>;
};
export type EvidenceDeps={partner:EvidencePartner;connection:EvidenceConnection;io:{prompt(q:string):Promise<string>;write(md:string):Promise<void>};wallet:string;keypair?:Keypair;now:()=>number};

type Balances={usdc:bigint;sol:bigint};
type Row={step:string;signature?:string;signer?:string;fee?:bigint;before?:Balances;after?:Balances;note:string};
type Bet={signature:string;betAccount?:string;nonce?:bigint;after:Balances};

const units=(value:bigint,decimals:number)=>{
  const sign=value<0n?'−':'',abs=value<0n?-value:value,scale=10n**BigInt(decimals);
  return `${sign}${abs/scale}.${(abs%scale).toString().padStart(decimals,'0')}`;
};
const usdc=(value:bigint)=>`${units(value,6)} USDC`;
const sol=(lamports:bigint)=>`${units(lamports,9)} SOL`;
const iso=(ms:number)=>new Date(ms).toISOString();
const cell=(text:string)=>text.replace(/[|\r\n]+/g,' ').trim();
const errorText=(error:unknown)=>error instanceof Error?error.message:'Unknown error';
const customCode=(err:unknown)=>{
  const inner=err&&typeof err==='object'&&'InstructionError' in err&&Array.isArray(err.InstructionError)?err.InstructionError[1]:undefined;
  return inner&&typeof inner==='object'&&'Custom' in inner&&typeof inner.Custom==='number'?inner.Custom:null;
};

class Report{
  readonly environment:[string,string][]=[];
  readonly creation:[string,string,string][]=[];
  readonly journey:Row[]=[];
  readonly refund:Row[]=[];
  readonly caps:[string,string,string,string][]=[];
  aborted?:string;
  constructor(private readonly generatedAt:string){}

  markdown():string{
    const table=(head:string[],rows:string[][])=>[`| ${head.join(' | ')} |`,`| ${head.map(()=>'---').join(' | ')} |`,...rows.map(row=>`| ${row.map(cell).join(' | ')} |`)].join('\n');
    const flows=(rows:Row[])=>table(['Step','Signature','Signer','Fee (lamports)','USDC before','USDC after','SOL before','SOL after','Note'],rows.map(row=>[
      row.step,row.signature??'—',row.signer??'—',row.fee===undefined?'—':row.fee.toString(),
      row.before?usdc(row.before.usdc):'—',row.after?usdc(row.after.usdc):'—',row.before?sol(row.before.sol):'—',row.after?sol(row.after.sol):'—',row.note,
    ]));
    return [
      '# Byte USDC devnet evidence','',
      `> Devnet evidence (Solana devnet, genesis \`${DEVNET_GENESIS}\`) generated by \`scripts/byte-devnet-evidence.ts\` at ${this.generatedAt}. Not production data. The Byte API key is not included.`,'',
      ...(this.aborted?[`**Aborted:** ${cell(this.aborted)}`,'']:[]),
      '## Environment','',table(['Item','Value'],this.environment),'',
      '## Market creation and retry','',table(['Step','Request','Response'],this.creation),'',
      '## FIAT → USDC → bet → resolution → payout','',flows(this.journey),'',
      '## Invalidation refund','',flows(this.refund),'',
      '## Caps','',table(['Check','Amount','Expected','Result'],this.caps),'',
    ].join('\n');
  }
}

export async function runByteEvidence(deps:EvidenceDeps):Promise<string>{
  const {partner,connection,io,wallet,keypair,now}=deps;
  const owner=new PublicKey(wallet);
  if(keypair&&!keypair.publicKey.equals(owner))throw new Error('The evidence keypair does not belong to the evidence wallet.');

  // 1. Devnet and pinned config, before any POST.
  if(await connection.getGenesisHash()!==DEVNET_GENESIS)throw new Error('The RPC is not Solana devnet (genesis mismatch). Aborting before any Byte request.');
  let config:ByteConfig;
  try{config=await partner.config();}
  catch(error){throw new Error(`The Byte config does not match the pinned program, mint, token program and decimals (${errorText(error)}). Aborting before creating markets.`,{cause:error});}

  const report=new Report(iso(now()));
  report.environment.push(['Genesis',`${DEVNET_GENESIS} (devnet)`],['Program',config.programId],['USDC mint',config.usdc.mint],['Token program',config.usdc.tokenProgram],
    ['Decimals',String(config.usdc.decimals)],['Max bet (usdcMaxBet)',usdc(config.maxBet)],['Max pool (usdcMaxPool)',usdc(config.maxPool)],
    ['Wallet',wallet],['Bettor',keypair?'Evidence keypair (signs in this script)':'Operator from /app (managed wallet or Phantom)']);

  const balances=async():Promise<Balances>=>{
    const {value}=await connection.getParsedTokenAccountsByOwner(owner,{mint:new PublicKey(BYTE_USDC_MINT)});
    const tokens=value.reduce((sum,entry)=>{
      const amount=(entry.account.data.parsed as {info?:{tokenAmount?:{amount?:unknown}}}|null)?.info?.tokenAmount?.amount;
      return typeof amount==='string'&&/^\d+$/.test(amount)?sum+BigInt(amount):sum;
    },0n);
    return {usdc:tokens,sol:BigInt(await connection.getBalance(owner))};
  };
  const send=async(instructions:TransactionInstruction[])=>{
    const signer=keypair!;
    const {blockhash,lastValidBlockHeight}=await connection.getLatestBlockhash('confirmed');
    const tx=new Transaction({feePayer:signer.publicKey,blockhash,lastValidBlockHeight}).add(...instructions);
    tx.sign(signer);
    const signature=await connection.sendRawTransaction(tx.serialize());
    const {value}=await connection.confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed');
    if(value.err)throw new Error(`Transaction ${signature} failed on-chain.`);
    return signature;
  };
  const transaction=async(signature:string)=>{
    const tx=await connection.getTransaction(signature,{maxSupportedTransactionVersion:0,commitment:'confirmed'});
    if(!tx?.meta)throw new Error(`Transaction ${signature} was not found.`);
    const meta=tx.meta;
    const keys=[...tx.transaction.message.staticAccountKeys,...(meta.loadedAddresses?.writable??[]),...(meta.loadedAddresses?.readonly??[])].map(key=>key.toBase58());
    const lamports=(address:string)=>{const i=keys.indexOf(address);return i<0?0n:BigInt(meta.postBalances[i]??0)-BigInt(meta.preBalances[i]??0);};
    const tokens=(list:typeof meta.preTokenBalances)=>(list??[]).filter(entry=>entry.owner===wallet&&entry.mint===BYTE_USDC_MINT).reduce((sum,entry)=>sum+BigInt(entry.uiTokenAmount.amount),0n);
    return {keys,signer:keys[0],fee:BigInt(meta.fee),solDelta:lamports(wallet),usdcDelta:tokens(meta.postTokenBalances)-tokens(meta.preTokenBalances)};
  };
  const describe=(market:ByteMarket)=>`${market.id} · market account ${market.chain.market} · market USDC ATA ${associatedTokenAddress(market.chain.market)} · currency ${market.currency} · status ${market.status} · closes ${iso(market.closeMs)}`;
  const create=async(label:string,windowSecs:number,stamp:number)=>{
    const body={title:`Plot devnet evidence ${label} ${iso(stamp)}`,options:OPTIONS,windowSecs,currency:'usdc' as const};
    const idempotencyKey=`plot-evidence-${stamp}-${label.toLowerCase()}`;
    const market=await partner.create(body,{idempotencyKey});
    report.creation.push([`Create market ${label}`,`POST /api/partner/markets ${JSON.stringify(body)} · Idempotency-Key ${idempotencyKey}`,describe(market)]);
    return {market,body,idempotencyKey};
  };
  const waitForClose=async(market:ByteMarket,label:string)=>{
    while(now()<market.closeMs)await io.prompt(`Market ${label} (${market.id}) closes at ${iso(market.closeMs)}. Press Enter after that time to continue.`);
  };
  const findBetAccount=async(keys:string[],market:string)=>{
    for(const key of keys){
      if(key===market)continue;
      const info=await connection.getAccountInfo(new PublicKey(key));
      if(info?.owner.toBase58()===BYTE_PROGRAM&&info.data.length===BET_ACCOUNT_SIZE)return key;
    }
    return undefined;
  };
  const placeBet=async(rows:Row[],market:ByteMarket,label:string,nonce:bigint):Promise<Bet>=>{
    const before=await balances();
    let signature:string,betAccount:string|undefined;
    if(keypair){
      signature=await send([buildPlaceBetToken({market:market.chain.market,bettor:wallet,option:0,amount:BET_AMOUNT,nonce,minWeight:0n})]);
      betAccount=betAddress(market.chain.market,wallet,nonce);
    }else{
      signature=(await io.prompt(`Bet on market ${label} (${market.id}), option "${market.options[0]}", from /app with wallet ${wallet}. Paste the transaction signature.`)).trim();
      if(!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature))throw new Error('That is not a transaction signature.');
    }
    await partner.chainSync(market.id,wallet);
    const details=await transaction(signature);
    betAccount??=await findBetAccount(details.keys,market.chain.market);
    const after=await balances();
    rows.push({step:`PlaceBetToken on market ${label} ("${market.options[0]}")`,signature,signer:details.signer,fee:details.fee,before,after,
      note:`USDC ${usdc(details.usdcDelta)}; bet account ${betAccount??'not found'}; ${keypair?'signed by the evidence keypair':'placed from /app'}`});
    return {signature,betAccount,nonce:keypair?nonce:undefined,after};
  };
  // Who returns the funds: Byte on its own (bet account already closed) or a ClaimToken sent here.
  const settle=async(rows:Row[],market:ByteMarket,label:string,bet:Bet,kind:'Payout'|'Refund')=>{
    await io.prompt(`Market ${label} is ${kind==='Payout'?'resolved':'void'}. If Byte pays on its own, wait until the ${kind.toLowerCase()} reaches wallet ${wallet}, then press Enter.`);
    const observe=async(signature:string,step:string,before:Balances,who:string)=>{
      const details=await transaction(signature);
      const rent=details.solDelta+(details.signer===wallet?details.fee:0n);
      rows.push({step,signature,signer:details.signer,fee:details.fee,before,after:await balances(),
        note:`${who}; USDC ${usdc(details.usdcDelta)} to the wallet; rent returned to the wallet ${rent} lamports`});
    };
    if(!bet.betAccount){rows.push({step:kind,before:bet.after,after:await balances(),note:'Bet account unknown: check the wallet history by hand.'});return;}
    const account=await connection.getAccountInfo(new PublicKey(bet.betAccount));
    if(account===null){
      const history=await connection.getSignaturesForAddress(new PublicKey(bet.betAccount),{limit:20});
      const closing=history.find(entry=>entry.signature!==bet.signature&&entry.err===null);
      if(!closing){rows.push({step:kind,before:bet.after,after:await balances(),note:'The bet account is closed but no closing transaction was found.'});return;}
      await observe(closing.signature,`${kind} (ClaimToken by Byte)`,bet.after,'Byte ran ClaimToken on its own');
      return;
    }
    if(keypair&&bet.nonce!==undefined){
      const before=await balances();
      const signature=await send([buildClaimToken({market:market.chain.market,bettor:wallet,nonce:bet.nonce,rentPayer:wallet})]);
      await observe(signature,`${kind} (ClaimToken by the wallet)`,before,'Byte did not pay on its own; the evidence wallet ran ClaimToken');
      return;
    }
    rows.push({step:kind,before:bet.after,after:await balances(),note:'Pending: the bet account still exists and Byte did not run ClaimToken.'});
  };
  const simulate=async(market:ByteMarket,amount:bigint,nonce:bigint)=>{
    const {blockhash}=await connection.getLatestBlockhash('confirmed');
    const message=new TransactionMessage({payerKey:owner,recentBlockhash:blockhash,
      instructions:[buildPlaceBetToken({market:market.chain.market,bettor:wallet,option:0,amount,nonce,minWeight:0n})]}).compileToV0Message();
    const {value}=await connection.simulateTransaction(new VersionedTransaction(message),{sigVerify:false,replaceRecentBlockhash:true});
    const code=customCode(value.err);
    return code!==null?`Custom ${code}`:value.err===null?'Succeeded (no error)':JSON.stringify(value.err);
  };

  try{
    // 2. Market A.
    const stamp=now(),nonce=BigInt(stamp);
    const a=await create('A',WINDOW_A,stamp);
    // 3. Same body and Idempotency-Key: does Byte duplicate?
    try{
      const retry=await partner.create(a.body,{idempotencyKey:a.idempotencyKey});
      if(retry.id===a.market.id)report.creation.push(['Retry market A (same body and Idempotency-Key)','Same request as above',`${retry.id}: same market returned, Byte did not duplicate it`]);
      else{
        let outcome:string;
        try{await partner.invalidate(retry.id,'Duplicate created by the devnet evidence retry');outcome='duplicate invalidated';}
        catch(error){outcome=`could not invalidate the duplicate: ${errorText(error)}`;}
        report.creation.push(['Retry market A (same body and Idempotency-Key)','Same request as above',`Byte duplicated the market: ${describe(retry)}; ${outcome}`]);
      }
    }catch(error){report.creation.push(['Retry market A (same body and Idempotency-Key)','Same request as above',`Rejected: ${errorText(error)}`]);}

    // 4–5. Balances before, FIAT top-up and bet.
    const start=await balances();
    const order=(await io.prompt(`FIAT top-up: in /app, buy USDC by card (Crossmint staging) for wallet ${wallet}. Type the order id once the USDC arrives, or "skip".`)).trim();
    report.journey.push({step:'FIAT → USDC top-up',before:start,after:await balances(),note:order&&order.toLowerCase()!=='skip'?`Crossmint order ${order}`:'Skipped by the operator'});
    // 6. Signature, fee and balances.
    const betA=await placeBet(report.journey,a.market,'A',nonce);

    // 7. Resolution and payout.
    await waitForClose(a.market,'A');
    await partner.resolve(a.market.id,0);
    const resolved=await partner.market(a.market.id);
    report.journey.push({step:'Resolve market A',note:`POST /api/partner/markets/${a.market.id}/resolve {"winner":0} → status ${resolved.status}, winner ${resolved.winner===null?'none':`"${resolved.options[resolved.winner]}"`}, settled ${resolved.chain.settled}`});
    await settle(report.journey,a.market,'A',betA,'Payout');

    // 8. Market B: bet, (9) caps while it is open, invalidate and refund.
    const b=await create('B',WINDOW_B,now());
    report.refund.push({step:'Create market B',note:describe(b.market)});
    const betB=await placeBet(report.refund,b.market,'B',nonce+1n);

    const overMax=config.maxBet+1n;
    const maxResult=await simulate(b.market,overMax,nonce+2n);
    report.caps.push(['Max bet: simulateTransaction with usdcMaxBet+1',usdc(overMax),'Custom 6015',`${maxResult} (${maxResult==='Custom 6015'?'matches':'does not match'})`]);
    const current=await partner.market(b.market.id);
    if(current.total+config.maxBet>config.maxPool){
      const poolResult=await simulate(b.market,config.maxBet,nonce+3n);
      report.caps.push(['Full pool: simulateTransaction with usdcMaxBet',usdc(config.maxBet),'Custom 6016',`${poolResult} (${poolResult==='Custom 6016'?'matches':'does not match'})`]);
    }else{
      report.caps.push(['Full pool','—','Custom 6016',`Not reproducible without ${units(config.maxPool,6).replace(/\.?0+$/,'')} USDC (pool ${usdc(current.total)} of ${usdc(config.maxPool)}, max bet ${usdc(config.maxBet)})`]);
    }

    let invalidation:string;
    try{await partner.invalidate(b.market.id,'Devnet evidence: invalidation refund');invalidation='while open';}
    catch(error){
      // Byte may refuse to void a market that still accepts bets: retry once after it closes.
      await waitForClose(b.market,'B');
      await partner.invalidate(b.market.id,'Devnet evidence: invalidation refund');
      invalidation=`after close (first attempt: ${errorText(error)})`;
    }
    const voided=await partner.market(b.market.id);
    report.refund.push({step:'Invalidate market B',note:`POST /api/partner/markets/${b.market.id}/invalidate ${invalidation} → status ${voided.status}, settled ${voided.chain.settled}`});
    await settle(report.refund,b.market,'B',betB,'Refund');
  }catch(error){
    // Markets may already exist: keep what was observed.
    report.aborted=errorText(error);
    await io.write(report.markdown());
    throw error;
  }
  const md=report.markdown();
  await io.write(md);
  return md;
}

export type IncentiveEvidencePartner=Pick<BytePartnerClient,'config'|'create'|'market'|'resolve'|'invalidate'|'incentiveQuote'|'addIncentive'|'chainSync'>;
/** `incentiveWallet` stands for the streamer: Byte pays it the bounties of a winning backed option. */
export type IncentiveEvidenceDeps=Omit<EvidenceDeps,'partner'|'keypair'>&{partner:IncentiveEvidencePartner;keypair:Keypair;incentiveWallet:string};

const BOUNTY_AMOUNT=1_000_000n; // 1 USDC at most; Byte caps it at the volume per side.
const BOUNTY_OPTION=0; // The first option, as a streamer's market backs it by default.
// Byte takes bounties only in the first half of the window.
const BOUNTY_WINDOW=300;

/**
 * The bounty step (#111 CA-23): a USDC market, its `incentiveTotals` and `incentive-quote`, a 1 USDC transferChecked to Byte's escrow
 * signed by the evidence keypair, its registration on the partner route, the same signature sent again, the totals after, and where
 * the funds are once the market is resolved or voided. Byte's response bodies and the key are never written.
 */
export async function runByteIncentiveEvidence(deps:IncentiveEvidenceDeps):Promise<string>{
  const {partner,connection,io,wallet,keypair,now,incentiveWallet}=deps;
  const owner=new PublicKey(wallet);
  if(!keypair.publicKey.equals(owner))throw new Error('The evidence keypair does not belong to the evidence wallet.');
  if(await connection.getGenesisHash()!==DEVNET_GENESIS)throw new Error('The RPC is not Solana devnet (genesis mismatch). Aborting before any Byte request.');
  let config:ByteConfig;
  try{config=await partner.config();}
  catch(error){throw new Error(`The Byte config does not match the pinned program, mint, token program and decimals (${errorText(error)}). Aborting before creating markets.`,{cause:error});}
  if(config.escrow!==BYTE_ESCROW)throw new Error(`Byte reports escrow ${config.escrow??'none'}, not the pinned ${BYTE_ESCROW}. Aborting before creating markets.`);

  const environment:[string,string][]=[['Genesis',`${DEVNET_GENESIS} (devnet)`],['Program',config.programId],['USDC mint',config.usdc.mint],['Token program',config.usdc.tokenProgram],
    ['Escrow (pinned, matches Byte)',BYTE_ESCROW],['Escrow USDC account',associatedTokenAddress(BYTE_ESCROW)],['Wallet (bettor and backer)',wallet],['Incentive wallet (streamer)',incentiveWallet],
    ['Bet',`${usdc(BET_AMOUNT)} on option ${BOUNTY_OPTION}`],['Bounty',`up to ${usdc(BOUNTY_AMOUNT)} on option ${BOUNTY_OPTION}`]];
  const steps:[string,string,string][]=[];
  const funds:[string,string,string,string][]=[];
  let aborted:string|undefined;
  const markdown=()=>{
    const table=(head:string[],rows:string[][])=>[`| ${head.join(' | ')} |`,`| ${head.map(()=>'---').join(' | ')} |`,...rows.map(row=>`| ${row.map(cell).join(' | ')} |`)].join('\n');
    return [
      '# Byte bounties devnet evidence','',
      `> Devnet evidence (Solana devnet, genesis \`${DEVNET_GENESIS}\`) generated by \`scripts/byte-devnet-evidence.ts --incentive\` at ${iso(now())}. Not production data. The Byte API key and Byte's response bodies are not included.`,'',
      ...(aborted?[`**Aborted:** ${cell(aborted)}`,'']:[]),
      '## Environment','',table(['Item','Value'],environment),'',
      '## Bounty','',table(['Step','Request','Result'],steps),'',
      `## Funds after ${funds.some(row=>row[0].includes('void'))?'invalidation':'resolution'}`,'',table(['Account','Address','USDC before','USDC after'],funds),'',
    ].join('\n');
  };
  const tokens=async(address:string)=>{
    const {value}=await connection.getParsedTokenAccountsByOwner(new PublicKey(address),{mint:new PublicKey(BYTE_USDC_MINT)});
    return value.reduce((sum,entry)=>{
      const amount=(entry.account.data.parsed as {info?:{tokenAmount?:{amount?:unknown}}}|null)?.info?.tokenAmount?.amount;
      return typeof amount==='string'&&/^\d+$/.test(amount)?sum+BigInt(amount):sum;
    },0n);
  };
  const holdings=async()=>({wallet:await tokens(wallet),escrow:await tokens(BYTE_ESCROW),streamer:await tokens(incentiveWallet)});
  const send=async(instructions:TransactionInstruction[])=>{
    const {blockhash,lastValidBlockHeight}=await connection.getLatestBlockhash('confirmed');
    const tx=new Transaction({feePayer:owner,blockhash,lastValidBlockHeight}).add(...instructions);
    tx.sign(keypair);
    const signature=await connection.sendRawTransaction(tx.serialize());
    const {value}=await connection.confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed');
    if(value.err)throw new Error(`Transaction ${signature} failed on-chain.`);
    return signature;
  };
  const totals=async(pm:string)=>{
    const market=await partner.market(pm);
    if(!market.incentives)return {text:'not reported by Byte',values:null};
    const backers=market.incentives.backers?` · backers ${market.incentives.backers.join(' / ')}`:'';
    return {text:market.options.map((option,i)=>`${option} ${usdc(market.incentives!.totals[i])}`).join(' · ')+backers,values:market.incentives.totals.join(',')};
  };
  let bounty=BOUNTY_AMOUNT;
  const register=async(pm:string,signature:string,idempotencyKey:string)=>{
    try{await partner.addIncentive(pm,{option:BOUNTY_OPTION,tx:signature},{idempotencyKey});return 'accepted (2xx)';}
    catch(error){
      const status=error instanceof Error&&'status' in error&&typeof error.status==='number'?` (HTTP ${error.status})`:'';
      return `not accepted${status}: ${errorText(error)}`;
    }
  };

  try{
    const stamp=now();
    const body={title:`Plot devnet bounty evidence ${iso(stamp)}`,options:OPTIONS,windowSecs:BOUNTY_WINDOW,currency:'usdc' as const,incentiveWallet};
    const marketKey=`plot-evidence-${stamp}-bounty`;
    const market=await partner.create(body,{idempotencyKey:marketKey});
    const pm=market.id,request=`POST /api/partner/markets/${pm}/incentives {"option":${BOUNTY_OPTION},"tx":"<signature>"}`;
    steps.push(['Create market',`POST /api/partner/markets ${JSON.stringify(body)} · Idempotency-Key ${marketKey}`,
      `${pm} · market account ${market.chain.market} · currency ${market.currency} · status ${market.status} · closes ${iso(market.closeMs)} · incentiveWallet ${market.incentiveWallet??'none'}`]);
    if(market.incentiveWallet!==incentiveWallet)throw new Error(`Byte pays this market's bounties to ${market.incentiveWallet??'nobody'}, not ${incentiveWallet}.`);
    const before=await totals(pm);
    steps.push(['incentiveTotals before',`GET /api/partner/markets/${pm}`,before.text]);

    // Byte caps a side's bounties at the average volume per side: with nothing bet it takes none.
    const bet=await send([buildPlaceBetToken({market:market.chain.market,bettor:wallet,option:BOUNTY_OPTION,amount:BET_AMOUNT,nonce:BigInt(stamp),minWeight:0n})]);
    await partner.chainSync(pm,wallet);
    steps.push(['PlaceBetToken on the backed option',`${usdc(BET_AMOUNT)} on "${market.options[BOUNTY_OPTION]}", signed by the evidence keypair`,bet]);

    // Byte moves the window with every bet: the operator can bet against the option and read it again.
    let quote=await partner.incentiveQuote(pm,BOUNTY_OPTION);
    const fits=()=>{bounty=BOUNTY_AMOUNT<(quote.max??quote.room)?BOUNTY_AMOUNT:(quote.max??quote.room);return quote.open&&quote.min<=bounty&&bounty>0n;};
    const describeQuote=()=>`open ${quote.open} · min ${usdc(quote.min)} · room ${usdc(quote.room)} · max ${quote.max===null?'none':usdc(quote.max)} · deadline ${iso(quote.deadline)}`;
    while(!fits()){
      const answer=(await io.prompt(`The bounty window (${describeQuote()}) does not take a bounty on "${market.options[BOUNTY_OPTION]}". Bet on it from Byte, then press Enter to read it again, or type "abort".`)).trim().toLowerCase();
      if(answer==='abort'){steps.push(['incentive-quote before',`GET /api/predictions/${pm}/incentive-quote?option=${BOUNTY_OPTION}&bet=0`,describeQuote()]);throw new Error('The bounty window does not take a bounty.');}
      quote=await partner.incentiveQuote(pm,BOUNTY_OPTION);
    }
    steps.push(['incentive-quote before',`GET /api/predictions/${pm}/incentive-quote?option=${BOUNTY_OPTION}&bet=0`,describeQuote()]);

    const start=await holdings();
    const signature=await send([buildByteIncentiveTransfer({wallet,units:bounty})]);
    const sent=await holdings();
    steps.push(['transferChecked to the escrow',`${usdc(bounty)} from ${associatedTokenAddress(wallet)} to ${associatedTokenAddress(BYTE_ESCROW)}, signed by the evidence keypair`,
      `${signature} · wallet ${usdc(start.wallet)} → ${usdc(sent.wallet)} · escrow ${usdc(start.escrow)} → ${usdc(sent.escrow)}`]);

    const idempotencyKey=`plot-evidence-${stamp}-bounty-registration`;
    steps.push(['Partner registration',`${request.replace('<signature>',signature)} · Idempotency-Key ${idempotencyKey}`,await register(pm,signature,idempotencyKey)]);
    const registered=await totals(pm);
    steps.push(['incentiveTotals after registration',`GET /api/partner/markets/${pm}`,registered.text]);
    steps.push(['Resubmission (same signature and Idempotency-Key)','Same request as above',await register(pm,signature,idempotencyKey)]);
    const again=await totals(pm);
    steps.push(['incentiveTotals after resubmission',`GET /api/partner/markets/${pm}`,`${again.text} · ${again.values===null||registered.values===before.values?'the registration is not in the totals yet: check by hand':again.values===registered.values?'not duplicated':'changed: check for a duplicate'}`]);

    // Who gets the funds: resolving with the backed option winning pays the bounty out; voiding refunds it.
    const outcome=(await io.prompt(`Bounty registered on ${pm}. Press Enter to resolve with "${market.options[BOUNTY_OPTION]}" winning, or type "void" to invalidate. The market closes at ${iso(market.closeMs)}.`)).trim().toLowerCase();
    while(now()<market.closeMs)await io.prompt(`Market ${pm} closes at ${iso(market.closeMs)}. Press Enter after that time to continue.`);
    const settledBefore=await holdings();
    if(outcome==='void')await partner.invalidate(pm,'Devnet evidence: bounty refund');
    else await partner.resolve(pm,BOUNTY_OPTION);
    const settled=await partner.market(pm);
    steps.push([outcome==='void'?'Invalidate market':'Resolve market',outcome==='void'?`POST /api/partner/markets/${pm}/invalidate`:`POST /api/partner/markets/${pm}/resolve {"winner":${BOUNTY_OPTION}}`,
      `status ${settled.status} · winner ${settled.winner===null?'none':`"${settled.options[settled.winner]}"`} · settled ${settled.chain.settled}`]);
    await io.prompt(`Wait until Byte moves the bounty out of the escrow (or a few minutes), then press Enter to read the balances.`);
    const settledAfter=await holdings();
    const label=outcome==='void'?' (void)':'';
    funds.push([`Wallet USDC${label}`,associatedTokenAddress(wallet),usdc(settledBefore.wallet),usdc(settledAfter.wallet)],
      [`Escrow USDC${label}`,associatedTokenAddress(BYTE_ESCROW),usdc(settledBefore.escrow),usdc(settledAfter.escrow)],
      [`Incentive wallet (streamer) USDC${label}`,incentiveWallet,usdc(settledBefore.streamer),usdc(settledAfter.streamer)]);
  }catch(error){
    aborted=errorText(error);
    await io.write(markdown());
    throw error;
  }
  const md=markdown();
  await io.write(md);
  return md;
}

async function main(argv=process.argv.slice(2),env=process.env){
  const flag=argv.indexOf('--out'),incentive=argv.includes('--incentive');
  const out=resolve(flag>=0&&argv[flag+1]?argv[flag+1]:incentive?DEFAULT_INCENTIVE_OUT:DEFAULT_OUT);
  const key=env.PLOT_BYTE_API_KEY||env.BYTE_API_KEY;
  if(!key)throw new Error('Set PLOT_BYTE_API_KEY (or BYTE_API_KEY) in the environment.');
  const rpc=env.BYTE_EVIDENCE_RPC_URL;
  if(!rpc)throw new Error('Set BYTE_EVIDENCE_RPC_URL to a Solana devnet RPC.');
  let keypair:Keypair|undefined;
  if(env.BYTE_EVIDENCE_KEYPAIR_FILE){
    // Never echo parse errors: they could quote the secret key.
    try{keypair=Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(env.BYTE_EVIDENCE_KEYPAIR_FILE,'utf8')) as number[]));}
    catch{throw new Error('BYTE_EVIDENCE_KEYPAIR_FILE is not a readable Solana keypair JSON file.');}
  }
  const wallet=env.BYTE_EVIDENCE_WALLET||keypair?.publicKey.toBase58();
  if(!wallet)throw new Error('Set BYTE_EVIDENCE_WALLET (or BYTE_EVIDENCE_KEYPAIR_FILE).');
  const lines=createInterface({input:process.stdin,output:process.stdout});
  if(incentive){
    if(!keypair)throw new Error('--incentive signs the transfer here: set BYTE_EVIDENCE_KEYPAIR_FILE.');
    try{
      await runByteIncentiveEvidence({
        partner:new BytePartnerClient({key,base:env.BYTE_BASE_URL||undefined}),
        connection:new Connection(rpc,'confirmed'),
        io:{prompt:question=>lines.question(`${question}\n> `),write:md=>writeFile(out,md,{mode:0o600})},
        wallet,keypair,now:Date.now,
        // A fresh wallet stands for the streamer unless one is given: its USDC shows the payout alone.
        incentiveWallet:env.BYTE_EVIDENCE_INCENTIVE_WALLET||Keypair.generate().publicKey.toBase58(),
      });
      console.log(`Bounty devnet evidence written to ${out}.`);
    }finally{lines.close();}
    return;
  }
  try{
    await runByteEvidence({
      partner:new BytePartnerClient({key,base:env.BYTE_BASE_URL||undefined}),
      connection:new Connection(rpc,'confirmed'),
      io:{prompt:question=>lines.question(`${question}\n> `),write:md=>writeFile(out,md,{mode:0o600})},
      wallet,keypair,now:Date.now,
    });
    console.log(`Devnet evidence written to ${out}.`);
  }finally{lines.close();}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(error=>{console.error(errorText(error));process.exitCode=1;});
}
