import { ed25519 } from '@noble/curves/ed25519';
import { PublicKey } from '@solana/web3.js';

/** Verify a payload followed by a single 64-byte Ed25519 signature. */
export function verifySignedMessage(message: Uint8Array, signed: Uint8Array, signer: PublicKey): Uint8Array {
  if (signed.length !== message.length + 64 || message.some((byte, i) => signed[i] !== byte)) throw new Error('The wallet modified the message.');
  const signature = signed.slice(message.length);
  if (!ed25519.verify(signature, message, signer.toBytes())) throw new Error('The wallet signature is invalid.');
  return signature;
}
