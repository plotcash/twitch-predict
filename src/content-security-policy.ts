// Paper Shaders 0.0.82 injects this fixed stylesheet when mounting its first canvas.
// Keep the hash tied to the installed stylesheet; tests detect dependency drift.
const paperShaderStyle="'sha256-bcX2M6hOeEgeI9Ttj3KtXWZuoRsKenyQAlXswSnLakA='";
// Crossmint's UI uses Emotion: it mounts one empty <style> and adds rules through CSSOM
// (insertRule), which CSP does not gate. Only the empty element needs allowing (sha256 of "").
export const emotionEmptyStyle="'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='";
export const contentSecurityPolicy=`default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' ${paperShaderStyle} ${emotionEmptyStyle}; img-src 'self' data: https://static-cdn.jtvnw.net https://cdn.communitydragon.org https://*.crossmint.com https://lh3.googleusercontent.com; connect-src 'self' https://cloudflareinsights.com https://staging.crossmint.com https://www.crossmint.com https://*.crossmint.com wss://*.crossmint.com https://staging.devicekey.store https://devicekey.store; frame-src 'self' https://staging.crossmint.com https://www.crossmint.com https://*.crossmint.com https://staging.devicekey.store https://devicekey.store https://accounts.google.com; frame-ancestors 'none'`;

// public/pitch/index.html is one offline file: an inline stylesheet, style attributes,
// one inline script, and data: fonts and images. Style attributes cannot be hashed, so
// this route allows inline styles. The script stays pinned to its source hash.
const pitchScript="'sha256-b/d+Fb3QTqMPskXnVvgJl8HBOBtE4MfAobbX434T0E4='";
export const pitchContentSecurityPolicy=`default-src 'self'; script-src 'self' ${pitchScript}; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'`;

// The LoL operator page shows champion icons from OP.GG's CDN; stream previews arrive as data: URLs.
export const lolOperatorContentSecurityPolicy=contentSecurityPolicy.replace("img-src 'self' data:","img-src 'self' data: https://opgg-static.akamaized.net");

export function contentSecurityPolicyForPath(path:string){
  if(path==='/operador/lol'||path==='/operador/lol/')return lolOperatorContentSecurityPolicy;
  return path==='/pitch'||path.startsWith('/pitch/')?pitchContentSecurityPolicy:contentSecurityPolicy;
}
