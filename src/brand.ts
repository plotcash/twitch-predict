/** Canonical identity shared by React and static web surfaces. */
let published:Readonly<Record<string,string>>|undefined;
/** URL of a file of public/ as this page publishes it: its hashed copy when the release HTML declares it in <meta name="plot-assets">, the plain path otherwise (tests, Node, public/ served without a build). */
export function assetUrl(path:string){
 published??=typeof document==='undefined'?{}:JSON.parse(document.querySelector<HTMLMetaElement>('meta[name="plot-assets"]')?.content||'{}');
 return published![path]??path;
}
/** Widths of the wordmark WebP files: 1x, 2x and 3x of the 525 px it is shown at on a 360 px screen. */
export const wordmarkWidths=[525,1050,1575] as const;
export const wordmarkSizes='(min-width: 432px) 640px, calc(160vw - 51px)';
const wordmarkPath=(width:number)=>`/brand/plot-wordmark-${width}.webp`;
/** League of Legends client art for automatic LoL markets (from CommunityDragon). */
export const lolIconPaths={win:'/brand/lol/victory.webp',kills:'/brand/lol/kills.webp',assists:'/brand/lol/assists.webp',deaths:'/brand/lol/defeat.webp'} as const;
/** The only files the JS asks for by path: the release publishes them in the page's meta. */
export const brandAssetPaths:readonly string[]=['/brand/plot-logo.webp',...wordmarkWidths.map(wordmarkPath),'/brand/mascot-watching.webp',...Object.values(lolIconPaths)];
/** The wordmark <img> attributes. The build uses it too, so the head preload and the <img> carry the same srcset. */
export const wordmarkImage=(url:(path:string)=>string)=>({src:url(wordmarkPath(1050)),srcSet:wordmarkWidths.map(width=>`${url(wordmarkPath(width))} ${width}w`).join(', '),sizes:wordmarkSizes,width:1575,height:886}) as {src:string;srcSet:string;sizes:string;width:1575;height:886};
export const plotBrand={logo:assetUrl('/brand/plot-logo.webp'),label:'Plot!',width:480,height:212,wordmark:wordmarkImage(assetUrl)} as const;
