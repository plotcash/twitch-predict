/** Cache policy of the web release. deploy/Caddyfile repeats these three strings literally; tests/static-cache.test.ts checks that they match. */
export const IMMUTABLE='public, max-age=31536000, immutable';
export const REVALIDATE='public, max-age=0, must-revalidate, s-maxage=60';
/** Names that carry their content hash: chunks emitted by esbuild and files published as name.<12 hex>.ext. */
export const HASHED_ASSET_PATTERN='^/(?:chunks/.+-[A-Z0-9]{8}\\.js|.+\\.[0-9a-f]{12}\\.[a-z0-9]+)$';
export const staticCacheControl=(path:string)=>new RegExp(HASHED_ASSET_PATTERN).test(path)?IMMUTABLE:REVALIDATE;
