import {useEffect} from 'react';

export function resolveDomAssetPrefix():string {
 const raw=process.env.EXPO_BASE_URL;
 if(!raw)return './';
 return raw.endsWith('/')?raw:`${raw}/`;
}

/** Ensures Expo DOM loads the exact canonical web fonts (Inter, Fraunces, Space Grotesk) in dev and release APKs. */
export function DomFonts(){
 const prefix=resolveDomAssetPrefix();
 useEffect(()=>{
  if(typeof FontFace==='undefined'||!document.fonts)return;
  const specs:[string,string,FontFaceDescriptors][]=[
   ['Inter',`${prefix}fonts/inter.ttf`,{style:'normal',weight:'100 900',display:'swap'}],
   ['Fraunces',`${prefix}fonts/fraunces.ttf`,{style:'normal',weight:'100 900',display:'swap'}],
   ['Space Grotesk',`${prefix}fonts/space-grotesk.ttf`,{style:'normal',weight:'300 700',display:'swap'}],
  ];
  for(const [family,url,desc] of specs){
   const face=new FontFace(family,`url("${url}") format("truetype"), url("./fonts/${url.split('/').pop()}") format("truetype")`,desc);
   void face.load().then(loaded=>{(document.fonts as unknown as {add:(f:FontFace)=>void}).add(loaded);}).catch(()=>{});
  }
 },[prefix]);

 return <style>{`
@font-face{font-family:Inter;src:url("${prefix}fonts/inter.ttf") format("truetype"),url("./fonts/inter.ttf") format("truetype");font-style:normal;font-weight:100 900;font-display:swap}
@font-face{font-family:Fraunces;src:url("${prefix}fonts/fraunces.ttf") format("truetype"),url("./fonts/fraunces.ttf") format("truetype");font-style:normal;font-weight:100 900;font-display:swap}
@font-face{font-family:"Space Grotesk";src:url("${prefix}fonts/space-grotesk.ttf") format("truetype"),url("./fonts/space-grotesk.ttf") format("truetype");font-style:normal;font-weight:300 700;font-display:swap}
`}</style>;
}
