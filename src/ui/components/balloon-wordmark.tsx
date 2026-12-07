import {useEffect,useRef,useState} from 'react';
import {plotBrand} from '../../brand.js';
import {animateBalloonWordmark} from './balloon-renderer.js';

export function BalloonWordmark({paused=false}:{paused?:boolean}){
 const root=useRef<HTMLDivElement>(null),canvas=useRef<HTMLCanvasElement>(null),image=useRef<HTMLImageElement>(null),[ready,setReady]=useState(false);
 useEffect(()=>{
  if(!root.current||!canvas.current||!image.current)return;
  setReady(false);
  return animateBalloonWordmark(root.current,canvas.current,image.current,paused,setReady);
 },[paused]);
 const {src,srcSet,sizes,width,height}=plotBrand.wordmark;
 return <div ref={root} className="plot-image-wordmark plot-balloon-wordmark" role="img" aria-label="Plot!" data-renderer={ready?'balloon':'image'}>
  <img ref={image} src={src} srcSet={srcSet} sizes={sizes} alt="" width={width} height={height} decoding="async" fetchPriority="high" draggable={false}/>
  <canvas ref={canvas} aria-hidden="true"/>
 </div>;
}
