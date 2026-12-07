// subset-font ships no types. Only the options scripts/optimize-fonts.ts uses are declared.
declare module 'subset-font'{
  type Axis=number|{min:number;max:number};
  export default function subsetFont(font:Uint8Array,text:string,options?:{
    targetFormat?:'sfnt'|'woff'|'woff2';
    keepFeatures?:string[];
    variationAxes?:Record<string,Axis>;
    noHinting?:boolean;
    preserveNameIds?:number[];
  }):Promise<Buffer>;
}
