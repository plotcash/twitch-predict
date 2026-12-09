// Initializes the preview's own PLOT program on devnet: config, mint and authority funding. Called by bootstrap-program.sh.
// Reads keys from PLOT_PREVIEW_KEYS and prints public addresses and signatures only.
//   node bootstrap-program.mjs               initialize (idempotent)
//   node bootstrap-program.mjs --digest <id> print the SHA-256 the runtime checks (PLOT_TEST_PROGRAM_BINARY_SHA256)
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const here = dirname(fileURLToPath(import.meta.url)), repo = resolve(here, '../..');
const require = createRequire(join(repo, 'programs/plot/tests/package.json'));
const anchor = require('@coral-xyz/anchor'), web3 = require('@solana/web3.js'), spl = require('@solana/spl-token');

const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const LOADER = new web3.PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const FEES_BPS = {treasury: 200, streamer: 200};
// Lamports each authority should hold: the sponsor pays viewers' account rent, the resolver the market accounts.
const FUNDING = {sponsor: 500_000_000, resolver: 200_000_000, payment: 50_000_000};
const connection = new web3.Connection(process.env.PLOT_PREVIEW_RPC_URL || 'https://api.devnet.solana.com', 'confirmed');
const explorer = (kind, id) => `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;

async function digest(programId) {
  const program = await connection.getAccountInfo(new web3.PublicKey(programId), 'finalized');
  if (!program?.executable || !program.owner.equals(LOADER)) throw new Error('Not an upgradeable program');
  const data = await connection.getAccountInfo(new web3.PublicKey(program.data.subarray(4, 36)), 'finalized');
  return createHash('sha256').update(data.data.subarray(45)).digest('hex');
}

async function main() {
  if (process.argv[2] === '--digest') { console.log(await digest(process.argv[3])); return; }
  if (await connection.getGenesisHash() !== DEVNET_GENESIS) throw new Error('RPC is not devnet');
  const dir = process.env.PLOT_PREVIEW_KEYS;
  const key = role => web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(dir, `${role}.json`), 'utf8'))));
  const k = Object.fromEntries(['admin', 'program', 'mint', 'payment', 'resolver', 'sponsor', 'treasury'].map(role => [role, key(role)]));
  const programId = k.program.publicKey;
  const idl = JSON.parse(readFileSync(join(repo, 'programs/plot/idl/plot.json'), 'utf8'));
  idl.address = programId.toBase58();
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(k.admin), {commitment: 'confirmed'});
  const program = new anchor.Program(idl, provider);
  const pda = (...seeds) => web3.PublicKey.findProgramAddressSync(seeds, programId)[0];
  const config = pda(Buffer.from('config')), mintAuthority = pda(Buffer.from('mint_authority'));
  const [programData] = web3.PublicKey.findProgramAddressSync([programId.toBuffer()], LOADER);
  const out = {program: explorer('address', programId.toBase58()), config: config.toBase58(), mint: k.mint.publicKey.toBase58(), signatures: []};

  if (!await connection.getAccountInfo(config)) {
    const sig = await program.methods.initializeConfig(k.payment.publicKey, k.resolver.publicKey, k.treasury.publicKey, FEES_BPS.treasury, FEES_BPS.streamer)
      .accountsStrict({admin: k.admin.publicKey, program: programId, programData, config, systemProgram: web3.SystemProgram.programId}).rpc();
    out.signatures.push({stage: 'initialize-config', tx: explorer('tx', sig)});
  }
  const state = await program.account.config.fetch(config);
  if (state.mint.equals(web3.PublicKey.default)) {
    const sig = await program.methods.initializeMint(0)
      .accountsStrict({admin: k.admin.publicKey, config, mint: k.mint.publicKey, mintAuthority, tokenProgram: spl.TOKEN_2022_PROGRAM_ID, systemProgram: web3.SystemProgram.programId})
      .signers([k.mint]).rpc();
    out.signatures.push({stage: 'initialize-mint', tx: explorer('tx', sig)});
  } else if (!state.mint.equals(k.mint.publicKey)) throw new Error('Config has another mint');
  const mint = await spl.getMint(connection, k.mint.publicKey, 'confirmed', spl.TOKEN_2022_PROGRAM_ID);
  if (!spl.getNonTransferable(mint) || mint.decimals !== 0 || !mint.mintAuthority?.equals(mintAuthority)) throw new Error('Mint mismatch');
  for (const [field, role] of [['paymentAuthority', 'payment'], ['resolver', 'resolver'], ['treasury', 'treasury']])
    if (!state[field].equals(k[role].publicKey)) throw new Error(`Config ${field} mismatch`);

  // resolve_market pays the fees into existing token accounts: the treasury's must exist before any market resolves.
  const treasuryAta = spl.getAssociatedTokenAddressSync(k.mint.publicKey, k.treasury.publicKey, false, spl.TOKEN_2022_PROGRAM_ID);
  if (!await connection.getAccountInfo(treasuryAta)) {
    const tx = new web3.Transaction().add(spl.createAssociatedTokenAccountIdempotentInstruction(k.admin.publicKey, treasuryAta, k.treasury.publicKey, k.mint.publicKey, spl.TOKEN_2022_PROGRAM_ID));
    out.signatures.push({stage: 'treasury-token-account', tx: explorer('tx', await web3.sendAndConfirmTransaction(connection, tx, [k.admin]))});
  }
  for (const [role, target] of Object.entries(FUNDING)) {
    const balance = await connection.getBalance(k[role].publicKey);
    if (balance >= target / 2) continue;
    const tx = new web3.Transaction().add(web3.SystemProgram.transfer({fromPubkey: k.admin.publicKey, toPubkey: k[role].publicKey, lamports: target - balance}));
    const sig = await web3.sendAndConfirmTransaction(connection, tx, [k.admin]);
    out.signatures.push({stage: `fund-${role}`, tx: explorer('tx', sig)});
  }
  out.adminBalanceSol = await connection.getBalance(k.admin.publicKey) / web3.LAMPORTS_PER_SOL;
  console.log(JSON.stringify(out, null, 2));
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Bootstrap failed'); process.exit(1); });
