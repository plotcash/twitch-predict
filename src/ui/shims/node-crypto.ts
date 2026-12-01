// Browser stand-in for Node's `crypto`. Crossmint's SDK pulls in Turnkey's Node signer and a
// tweetnacl fallback; in the browser both use WebCrypto, so the Node-only paths fail loudly.
const unavailable=(name:string)=>():never=>{throw new Error(`crypto.${name} is not available in the browser.`);};
export const webcrypto=globalThis.crypto;
export const subtle=globalThis.crypto?.subtle;
export const createPrivateKey=unavailable('createPrivateKey');
export const createSign=unavailable('createSign');
export default {webcrypto,subtle,createPrivateKey,createSign};
