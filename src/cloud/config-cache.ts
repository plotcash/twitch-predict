import type {Response} from 'express';
/** Config that only changes with a deploy. Call only on success, after computing the body; everything else keeps the global no-store.
 *  'private' when the body depends on Origin/Host: Cloudflare ignores Vary and could serve another host's copy. */
export function cacheConfig(res:Response,scope:'public'|'private'):Response{return res.set('Cache-Control',`${scope}, max-age=300`).vary('Origin');}
