import"./chunks/chunk-B7R4VJTM.js";import{a as Wt,b as y}from"./chunks/chunk-3VSZ7OCX.js";import{a as Nt}from"./chunks/chunk-FDIDF4DP.js";import{a as z}from"./chunks/chunk-XXX3WDXO.js";import"./chunks/chunk-HRZ3BZ6T.js";import"./chunks/chunk-YAHJB6HV.js";import{d as Vt,g as I}from"./chunks/chunk-QAXSWP5E.js";var ia=Vt(Xe=>{"use strict";var da=Wt();Xe.createRoot=da.createRoot,Xe.hydrateRoot=da.hydrateRoot;var Lr});var Gt=I(ia(),1);var me=I(z(),1);var Ue=I(z(),1);var na=e=>e?.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase();function fa(e,a,t=[]){if(a==null)throw new Error("[lucide]: iconNode is required when icon name is used");return{name:na(e),size:24,node:a,...t.length>0?{aliases:t}:{}}}var ca=e=>{let a="",t=!1;for(let o of e){if(o==="-"||o==="_"||o<=" "){t=a.length>0;continue}a.length===0?a+=o.toLowerCase():a+=t?o.toUpperCase():o,t=!1}return a};var pa=e=>{let a=ca(e);return a.charAt(0).toUpperCase()+a.slice(1)};var Pe=I(z(),1);var ve=(...e)=>e.filter((a,t,o)=>!!a&&a.trim()!==""&&o.indexOf(a)===t).join(" ").trim();var ae={xmlns:"http://www.w3.org/2000/svg",width:24,height:24,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":2,"stroke-linecap":"round","stroke-linejoin":"round"};function Ke(e){return e!=null}function ma(e,a={}){let t=a.attributeNames??{},o=p=>t[p]??p,s=e.size??e.width??ae.width,l=e.size??e.height??ae.height,r=e.aliases?.filter(p=>typeof p=="string"&&p.trim()!=="").map(p=>`lucide-${p}`)??[],u=[...e.name?[`lucide-${e.name}`]:[],...r],i=a.className?.split(" ").filter(Boolean)??[],d=a.includeDefaultClasses===!1?ve(...i):ve("lucide",...u,...i),n=a.absoluteStrokeWidth?Number(a.strokeWidth??ae["stroke-width"])*Number(e.size??e.width??ae.width)/Number(a.size??a.width??ae.width):a.strokeWidth??ae["stroke-width"];return["svg",{...Object.entries(ae).reduce((p,[S,w])=>(p[o(S)]=w,p),{}),..."color"in a&&a.color&&{[o("stroke")]:a.color},..."size"in a&&Ke(a.size)&&{[o("width")]:a.size,[o("height")]:a.size},..."width"in a&&Ke(a.width)&&{[o("width")]:a.width},..."height"in a&&Ke(a.height)&&{[o("height")]:a.height},[o("stroke-width")]:n,...d&&{[o("class")]:d},[o("viewBox")]:`0 0 ${s} ${l}`,...a.hasA11yProp===!1?{[o("aria-hidden")]:"true"}:{},..."attributes"in a&&a.attributes},e.node.map(p=>{let[S,w,b]=p,g=a.nonScalingStroke?{[o("vector-effect")]:"non-scaling-stroke",...w}:w;return b?[S,g,b]:[S,g]})]}function ha(e,a={}){return ma(e,{...a,attributeNames:{...a.attributeNames,class:"className","stroke-width":"strokeWidth","stroke-linecap":"strokeLinecap","stroke-linejoin":"strokeLinejoin","vector-effect":"vectorEffect"}})}var La=e=>{for(let a in e)if(a.startsWith("aria-")||a==="role"||a==="title")return!0;return!1};var Ce=I(z(),1);var Xt=(0,Ce.createContext)({});var xa=()=>(0,Ce.useContext)(Xt);var ga=(0,Pe.forwardRef)(({color:e,size:a,width:t,height:o,strokeWidth:s,absoluteStrokeWidth:l,nonScalingStroke:r,className:u="",children:i,iconNode:d=[],icon:n={node:d,aliases:[],size:24},...h},p)=>{let{size:S=24,strokeWidth:w=2,absoluteStrokeWidth:b=!1,nonScalingStroke:g=!1,color:A="currentColor",className:C=""}=xa()??{},O=!!i||La(h),[x,T,D=[]]=ha(n,{color:e??A,width:t??a??S,height:o??a??S,strokeWidth:s??w,absoluteStrokeWidth:l??b,nonScalingStroke:r??g,className:ve(C,u),hasA11yProp:O,attributes:h});return(0,Pe.createElement)(x,{ref:p,...T},[...D.map(([F,f])=>(0,Pe.createElement)(F,f)),...Array.isArray(i)?i:[i]])});function V(e,a=[],t=[]){let o=typeof e=="string"?fa(e,a,t):e,s=(0,Ue.forwardRef)(({className:l,...r},u)=>(0,Ue.createElement)(ga,{ref:u,icon:o,className:l,...r}));return o.name&&(s.displayName=pa(o.name)),s}var Ia={name:"arrow-up-right",size:24,node:[["path",{d:"M7 7h10v10",key:"1tivn9"}],["path",{d:"M7 17 17 7",key:"1vkiza"}]]};Ia.node;var ye=V(Ia);var Ca={name:"check",size:24,node:[["path",{d:"M20 6 9 17l-5-5",key:"1gmf2c"}]]};Ca.node;var ie=V(Ca);var Sa={name:"chevron-down",size:24,node:[["path",{d:"m6 9 6 6 6-6",key:"qrunsl"}]]};Sa.node;var Ae=V(Sa);var ba={name:"clock-3",size:24,node:[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"M12 6v6h4",key:"135r8i"}]]};ba.node;var Me=V(ba);var wa={name:"radio",size:24,node:[["path",{d:"M16.247 7.761a6 6 0 0 1 0 8.478",key:"1fwjs5"}],["path",{d:"M19.075 4.933a10 10 0 0 1 0 14.134",key:"ehdyv1"}],["path",{d:"M4.925 19.067a10 10 0 0 1 0-14.134",key:"1q22gi"}],["path",{d:"M7.753 16.239a6 6 0 0 1 0-8.478",key:"r2q7qm"}],["circle",{cx:"12",cy:"12",r:"2",key:"1c9p78"}]]};wa.node;var Re=V(wa);var ka={name:"rotate-ccw",size:24,node:[["path",{d:"M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8",key:"1357e3"}],["path",{d:"M3 3v5h5",key:"1xhq8a"}]]};ka.node;var Be=V(ka);var va={name:"x",size:24,node:[["path",{d:"M18 6 6 18",key:"1bl5f8"}],["path",{d:"m6 6 12 12",key:"d8bk6v"}]]};va.node;var Se=V(va);var $t=I(Nt(),1);var Pa=I(y(),1);var $e=I(y(),1);var la=I(z(),1);var sa=I(z(),1);var gt=I(z(),1);function ya(e){var a,t,o="";if(typeof e=="string"||typeof e=="number")o+=e;else if(typeof e=="object")if(Array.isArray(e)){var s=e.length;for(a=0;a<s;a++)e[a]&&(t=ya(e[a]))&&(o&&(o+=" "),o+=t)}else for(t in e)e[t]&&(o&&(o+=" "),o+=t);return o}function qe(){for(var e,a,t=0,o="",s=arguments.length;t<s;t++)(e=arguments[t])&&(a=ya(e))&&(o&&(o+=" "),o+=a);return o}var Aa=e=>typeof e=="boolean"?`${e}`:e===0?"0":e,Ma=qe,Ra=(e,a)=>t=>{var o;if(a?.variants==null)return Ma(e,t?.class,t?.className);let{variants:s,defaultVariants:l}=a,r=Object.keys(s).map(d=>{let n=t?.[d],h=l?.[d];if(n===null)return null;let p=Aa(n)||Aa(h);return s[d][p]}),u=t&&Object.entries(t).reduce((d,n)=>{let[h,p]=n;return p===void 0||(d[h]=p),d},{}),i=a==null||(o=a.compoundVariants)===null||o===void 0?void 0:o.reduce((d,n)=>{let{class:h,className:p,...S}=n;return Object.entries(S).every(w=>{let[b,g]=w;return Array.isArray(g)?g.includes({...l,...u}[b]):{...l,...u}[b]===g})?[...d,h,p]:d},[]);return Ma(e,r,i,t?.class,t?.className)};var jt=(e,a)=>{let t=new Array(e.length+a.length);for(let o=0;o<e.length;o++)t[o]=e[o];for(let o=0;o<a.length;o++)t[e.length+o]=a[o];return t},Jt=(e,a)=>({classGroupId:e,validator:a}),qa=(e=new Map,a=null,t)=>({nextPart:e,validators:a,classGroupId:t});var Ba=[],Qt="arbitrary..",Yt=e=>{let a=ao(e),{conflictingClassGroups:t,conflictingClassGroupModifiers:o}=e;return{getClassGroupId:r=>{if(r.startsWith("[")&&r.endsWith("]"))return eo(r);let u=r.split("-"),i=u[0]===""&&u.length>1?1:0;return Oa(u,i,a)},getConflictingClassGroupIds:(r,u)=>{if(u){let i=o[r],d=t[r];return i?d?jt(d,i):i:d||Ba}return t[r]||Ba}}},Oa=(e,a,t)=>{if(e.length-a===0)return t.classGroupId;let s=e[a],l=t.nextPart.get(s);if(l){let d=Oa(e,a+1,l);if(d)return d}let r=t.validators;if(r===null)return;let u=a===0?e.join("-"):e.slice(a).join("-"),i=r.length;for(let d=0;d<i;d++){let n=r[d];if(n.validator(u))return n.classGroupId}},eo=e=>e.slice(1,-1).indexOf(":")===-1?void 0:(()=>{let a=e.slice(1,-1),t=a.indexOf(":"),o=a.slice(0,t);return o?Qt+o:void 0})(),ao=e=>{let{theme:a,classGroups:t}=e;return to(t,a)},to=(e,a)=>{let t=qa();for(let o in e){let s=e[o];je(s,t,o,a)}return t},je=(e,a,t,o)=>{let s=e.length;for(let l=0;l<s;l++){let r=e[l];oo(r,a,t,o)}},oo=(e,a,t,o)=>{if(typeof e=="string"){ro(e,a,t);return}if(typeof e=="function"){so(e,a,t,o);return}lo(e,a,t,o)},ro=(e,a,t)=>{let o=e===""?a:Ea(a,e);o.classGroupId=t},so=(e,a,t,o)=>{if(uo(e)){je(e(o),a,t,o);return}a.validators===null&&(a.validators=[]),a.validators.push(Jt(t,e))},lo=(e,a,t,o)=>{let s=Object.entries(e),l=s.length;for(let r=0;r<l;r++){let[u,i]=s[r];je(i,Ea(a,u),t,o)}},Ea=(e,a)=>{let t=e,o=a.split("-"),s=o.length;for(let l=0;l<s;l++){let r=o[l],u=t.nextPart.get(r);u||(u=qa(),t.nextPart.set(r,u)),t=u}return t},uo=e=>"isThemeGetter"in e&&e.isThemeGetter===!0,io=e=>{if(e<1)return{get:()=>{},set:()=>{}};let a=0,t=Object.create(null),o=Object.create(null),s=(l,r)=>{t[l]=r,a++,a>e&&(a=0,o=t,t=Object.create(null))};return{get(l){let r=t[l];if(r!==void 0)return r;if((r=o[l])!==void 0)return s(l,r),r},set(l,r){l in t?t[l]=r:s(l,r)}}};var no=[],Ta=(e,a,t,o,s)=>({modifiers:e,hasImportantModifier:a,baseClassName:t,maybePostfixModifierPosition:o,isExternal:s}),fo=e=>{let{prefix:a,experimentalParseClassName:t}=e,o=s=>{let l=[],r=0,u=0,i=0,d,n=s.length;for(let b=0;b<n;b++){let g=s[b];if(r===0&&u===0){if(g===":"){l.push(s.slice(i,b)),i=b+1;continue}if(g==="/"){d=b;continue}}g==="["?r++:g==="]"?r--:g==="("?u++:g===")"&&u--}let h=l.length===0?s:s.slice(i),p=h,S=!1;h.endsWith("!")?(p=h.slice(0,-1),S=!0):h.startsWith("!")&&(p=h.slice(1),S=!0);let w=d&&d>i?d-i:void 0;return Ta(l,S,p,w)};if(a){let s=a+":",l=o;o=r=>r.startsWith(s)?l(r.slice(s.length)):Ta(no,!1,r,void 0,!0)}if(t){let s=o;o=l=>t({className:l,parseClassName:s})}return o},co=e=>{let a=new Map;return e.orderSensitiveModifiers.forEach((t,o)=>{a.set(t,1e6+o)}),t=>{let o=[],s=[];for(let l=0;l<t.length;l++){let r=t[l],u=r[0]==="[",i=a.has(r);u||i?(s.length>0&&(s.sort(),o.push(...s),s=[]),o.push(r)):s.push(r)}return s.length>0&&(s.sort(),o.push(...s)),o}},po=e=>({cache:io(e.cacheSize),parseClassName:fo(e),sortModifiers:co(e),postfixLookupClassGroupIds:mo(e),...Yt(e)}),mo=e=>{let a=Object.create(null),t=e.postfixLookupClassGroups;if(t)for(let o=0;o<t.length;o++)a[t[o]]=!0;return a},ho=/\s+/,Lo=(e,a)=>{let{parseClassName:t,getClassGroupId:o,getConflictingClassGroupIds:s,sortModifiers:l,postfixLookupClassGroupIds:r}=a,u=[],i=e.trim().split(ho),d="";for(let n=i.length-1;n>=0;n-=1){let h=i[n],{isExternal:p,modifiers:S,hasImportantModifier:w,baseClassName:b,maybePostfixModifierPosition:g}=t(h);if(p){d=h+(d.length>0?" "+d:d);continue}let A=!!g,C;if(A){let F=b.substring(0,g);C=o(F);let f=C&&r[C]?o(b):void 0;f&&f!==C&&(C=f,A=!1)}else C=o(b);if(!C){if(!A){d=h+(d.length>0?" "+d:d);continue}if(C=o(b),!C){d=h+(d.length>0?" "+d:d);continue}A=!1}let O=S.length===0?"":S.length===1?S[0]:l(S).join(":"),x=w?O+"!":O,T=x+C;if(u.indexOf(T)>-1)continue;u.push(T);let D=s(C,A);for(let F=0;F<D.length;++F){let f=D[F];u.push(x+f)}d=h+(d.length>0?" "+d:d)}return d},xo=(...e)=>{let a=0,t,o,s="";for(;a<e.length;)(t=e[a++])&&(o=Ha(t))&&(s&&(s+=" "),s+=o);return s},Ha=e=>{if(typeof e=="string")return e;let a,t="";for(let o=0;o<e.length;o++)e[o]&&(a=Ha(e[o]))&&(t&&(t+=" "),t+=a);return t},go=(e,...a)=>{let t,o,s,l,r=i=>{let d=a.reduce((n,h)=>h(n),e());return t=po(d),o=t.cache.get,s=t.cache.set,l=u,u(i)},u=i=>{let d=o(i);if(d)return d;let n=Lo(i,t);return s(i,n),n};return l=r,(...i)=>l(xo(...i))},Io=[],q=e=>{let a=t=>t[e]||Io;return a.isThemeGetter=!0,a.themeKey=e,a},_a=/^\[(?:(\w[\w-]*):)?(.+)\]$/i,Ga=/^\((?:(\w[\w-]*):)?(.+)\)$/i,Co=/^\d+(?:\.\d+)?\/\d+(?:\.\d+)?$/,So=/^(\d+(\.\d+)?)?(xs|sm|md|lg|xl)$/,bo=/\d+(%|px|r?em|[sdl]?v([hwib]|min|max)|pt|pc|in|cm|mm|cap|ch|ex|r?lh|cq(w|h|i|b|min|max))|\b(calc|min|max|clamp)\(.+\)|^0$/,wo=/^(rgba?|hsla?|hwb|(ok)?(lab|lch)|color-mix|color|light-dark)\(.+\)$/,ko=/^(inset_)?-?((\d+)?\.?(\d+)[a-z]+|0)_-?((\d+)?\.?(\d+)[a-z]+|0)/,vo=/^(url|image|image-set|cross-fade|element|(repeating-)?(linear|radial|conic)-gradient)\(.+\)$/,te=e=>Co.test(e),k=e=>!!e&&!Number.isNaN(Number(e)),$=e=>!!e&&Number.isInteger(Number(e)),Ze=e=>e.endsWith("%")&&k(e.slice(0,-1)),J=e=>So.test(e),za=()=>!0,Po=e=>bo.test(e)&&!wo.test(e),Je=()=>!1,yo=e=>ko.test(e),Ao=e=>vo.test(e),Mo=e=>!c(e)&&!m(e),Ro=e=>e.startsWith("@container")&&(e[10]==="/"&&e[11]!==void 0||e[11]==="s"&&e[16]!==void 0&&e.startsWith("-size/",10)||e[11]==="n"&&e[18]!==void 0&&e.startsWith("-normal/",10)),Bo=e=>oe(e,Na,Je),c=e=>_a.test(e),ne=e=>oe(e,Xa,Po),Da=e=>oe(e,Ho,k),To=e=>oe(e,$a,za),Do=e=>oe(e,Ka,Je),Fa=e=>oe(e,Va,Je),Fo=e=>oe(e,Wa,Ao),Oe=e=>oe(e,Za,yo),m=e=>Ga.test(e),Te=e=>fe(e,Xa),Uo=e=>fe(e,Ka),Ua=e=>fe(e,Va),qo=e=>fe(e,Na),Oo=e=>fe(e,Wa),Ee=e=>fe(e,Za,!0),Eo=e=>fe(e,$a,!0),oe=(e,a,t)=>{let o=_a.exec(e);return o?o[1]?a(o[1]):t(o[2]):!1},fe=(e,a,t=!1)=>{let o=Ga.exec(e);return o?o[1]?a(o[1]):t:!1},Va=e=>e==="position"||e==="percentage",Wa=e=>e==="image"||e==="url",Na=e=>e==="length"||e==="size"||e==="bg-size",Xa=e=>e==="length",Ho=e=>e==="number",Ka=e=>e==="family-name",$a=e=>e==="number"||e==="weight",Za=e=>e==="shadow";var _o=()=>{let e=q("color"),a=q("font"),t=q("text"),o=q("font-weight"),s=q("tracking"),l=q("leading"),r=q("breakpoint"),u=q("container"),i=q("spacing"),d=q("radius"),n=q("shadow"),h=q("inset-shadow"),p=q("text-shadow"),S=q("drop-shadow"),w=q("blur"),b=q("perspective"),g=q("aspect"),A=q("ease"),C=q("animate"),O=()=>["auto","avoid","all","avoid-page","page","left","right","column"],x=()=>["center","top","bottom","left","right","top-left","left-top","top-right","right-top","bottom-right","right-bottom","bottom-left","left-bottom"],T=()=>[...x(),m,c],D=()=>["auto","hidden","clip","visible","scroll"],F=()=>["auto","contain","none"],f=()=>[m,c,i],U=()=>[te,"full","auto",...f()],N=()=>[$,"none","subgrid",m,c],X=()=>["auto",{span:["full",$,m,c]},$,m,c],re=()=>[$,"auto",m,c],he=()=>["auto","min","max","fr",m,c],Le=()=>["start","end","center","between","around","evenly","stretch","baseline","center-safe","end-safe"],ee=()=>["start","end","center","stretch","center-safe","end-safe"],_=()=>["auto",...f()],K=()=>[te,"auto","full","dvw","dvh","lvw","lvh","svw","svh","min","max","fit",...f()],we=()=>[u,te,"screen","full","dvw","lvw","svw","min","max","fit",...f()],xe=()=>[te,"screen","full","lh","dvh","lvh","svh","min","max","fit",...f()],L=()=>[e,m,c],ge=()=>[...x(),Ua,Fa,{position:[m,c]}],se=()=>["no-repeat",{repeat:["","x","y","space","round"]}],le=()=>["auto","cover","contain",qo,Bo,{size:[m,c]}],Ie=()=>[Ze,Te,ne],E=()=>["","none","full",d,m,c],H=()=>["",k,Te,ne],B=()=>["solid","dashed","dotted","double"],ue=()=>["normal","multiply","screen","overlay","darken","lighten","color-dodge","color-burn","hard-light","soft-light","difference","exclusion","hue","saturation","color","luminosity"],P=()=>[k,Ze,Ua,Fa],ke=()=>["","none",w,m,c],de=()=>["none",k,m,c],j=()=>["none",k,m,c],Ne=()=>[k,m,c],Fe=()=>[te,"full",...f()];return{cacheSize:500,theme:{animate:["spin","ping","pulse","bounce"],aspect:["video"],blur:[J],breakpoint:[J],color:[za],container:[J],"drop-shadow":[J],ease:["in","out","in-out"],font:[Mo],"font-weight":["thin","extralight","light","normal","medium","semibold","bold","extrabold","black"],"inset-shadow":[J],leading:["none","tight","snug","normal","relaxed","loose"],perspective:["dramatic","near","normal","midrange","distant","none"],radius:[J],shadow:[J],spacing:["px",k],text:[J],"text-shadow":[J],tracking:["tighter","tight","normal","wide","wider","widest"]},classGroups:{aspect:[{aspect:["auto","square",te,c,m,g]}],container:["container"],"container-type":[{"@container":["","normal","size",m,c]}],"container-named":[Ro],columns:[{columns:[k,"auto",c,m,u]}],"break-after":[{"break-after":O()}],"break-before":[{"break-before":O()}],"break-inside":[{"break-inside":["auto","avoid","avoid-page","avoid-column"]}],"box-decoration":[{"box-decoration":["slice","clone"]}],box:[{box:["border","content"]}],display:["block","inline-block","inline","flex","inline-flex","table","inline-table","table-caption","table-cell","table-column","table-column-group","table-footer-group","table-header-group","table-row-group","table-row","flow-root","grid","inline-grid","contents","list-item","hidden"],sr:["sr-only","not-sr-only"],float:[{float:["right","left","none","start","end"]}],clear:[{clear:["left","right","both","none","start","end"]}],isolation:["isolate","isolation-auto"],"object-fit":[{object:["contain","cover","fill","none","scale-down"]}],"object-position":[{object:T()}],overflow:[{overflow:D()}],"overflow-x":[{"overflow-x":D()}],"overflow-y":[{"overflow-y":D()}],overscroll:[{overscroll:F()}],"overscroll-x":[{"overscroll-x":F()}],"overscroll-y":[{"overscroll-y":F()}],position:["static","fixed","absolute","relative","sticky"],inset:[{inset:U()}],"inset-x":[{"inset-x":U()}],"inset-y":[{"inset-y":U()}],start:[{"inset-s":U(),start:U()}],end:[{"inset-e":U(),end:U()}],"inset-bs":[{"inset-bs":U()}],"inset-be":[{"inset-be":U()}],top:[{top:U()}],right:[{right:U()}],bottom:[{bottom:U()}],left:[{left:U()}],visibility:["visible","invisible","collapse"],z:[{z:[$,"auto",m,c]}],basis:[{basis:[te,"full","auto",u,...f()]}],"flex-direction":[{flex:["row","row-reverse","col","col-reverse"]}],"flex-wrap":[{flex:["nowrap","wrap","wrap-reverse"]}],flex:[{flex:[k,te,"auto","initial","none",c]}],grow:[{grow:["",k,m,c]}],shrink:[{shrink:["",k,m,c]}],order:[{order:[$,"first","last","none",m,c]}],"grid-cols":[{"grid-cols":N()}],"col-start-end":[{col:X()}],"col-start":[{"col-start":re()}],"col-end":[{"col-end":re()}],"grid-rows":[{"grid-rows":N()}],"row-start-end":[{row:X()}],"row-start":[{"row-start":re()}],"row-end":[{"row-end":re()}],"grid-flow":[{"grid-flow":["row","col","dense","row-dense","col-dense"]}],"auto-cols":[{"auto-cols":he()}],"auto-rows":[{"auto-rows":he()}],gap:[{gap:f()}],"gap-x":[{"gap-x":f()}],"gap-y":[{"gap-y":f()}],"justify-content":[{justify:[...Le(),"normal"]}],"justify-items":[{"justify-items":[...ee(),"normal"]}],"justify-self":[{"justify-self":["auto",...ee()]}],"align-content":[{content:["normal",...Le()]}],"align-items":[{items:[...ee(),{baseline:["","last"]}]}],"align-self":[{self:["auto",...ee(),{baseline:["","last"]}]}],"place-content":[{"place-content":Le()}],"place-items":[{"place-items":[...ee(),"baseline"]}],"place-self":[{"place-self":["auto",...ee()]}],p:[{p:f()}],px:[{px:f()}],py:[{py:f()}],ps:[{ps:f()}],pe:[{pe:f()}],pbs:[{pbs:f()}],pbe:[{pbe:f()}],pt:[{pt:f()}],pr:[{pr:f()}],pb:[{pb:f()}],pl:[{pl:f()}],m:[{m:_()}],mx:[{mx:_()}],my:[{my:_()}],ms:[{ms:_()}],me:[{me:_()}],mbs:[{mbs:_()}],mbe:[{mbe:_()}],mt:[{mt:_()}],mr:[{mr:_()}],mb:[{mb:_()}],ml:[{ml:_()}],"space-x":[{"space-x":f()}],"space-x-reverse":["space-x-reverse"],"space-y":[{"space-y":f()}],"space-y-reverse":["space-y-reverse"],size:[{size:K()}],"inline-size":[{inline:["auto",...we()]}],"min-inline-size":[{"min-inline":["auto",...we()]}],"max-inline-size":[{"max-inline":["none",...we()]}],"block-size":[{block:["auto",...xe()]}],"min-block-size":[{"min-block":["auto",...xe()]}],"max-block-size":[{"max-block":["none",...xe()]}],w:[{w:[u,"screen",...K()]}],"min-w":[{"min-w":[u,"screen","none",...K()]}],"max-w":[{"max-w":[u,"screen","none","prose",{screen:[r]},...K()]}],h:[{h:["screen","lh",...K()]}],"min-h":[{"min-h":["screen","lh","none",...K()]}],"max-h":[{"max-h":["screen","lh","none",...K()]}],"font-size":[{text:["base",t,Te,ne]}],"font-smoothing":["antialiased","subpixel-antialiased"],"font-style":["italic","not-italic"],"font-weight":[{font:[o,Eo,To]}],"font-stretch":[{"font-stretch":["ultra-condensed","extra-condensed","condensed","semi-condensed","normal","semi-expanded","expanded","extra-expanded","ultra-expanded",Ze,c]}],"font-family":[{font:[Uo,Do,a]}],"font-features":[{"font-features":[c]}],"fvn-normal":["normal-nums"],"fvn-ordinal":["ordinal"],"fvn-slashed-zero":["slashed-zero"],"fvn-figure":["lining-nums","oldstyle-nums"],"fvn-spacing":["proportional-nums","tabular-nums"],"fvn-fraction":["diagonal-fractions","stacked-fractions"],tracking:[{tracking:[s,m,c]}],"line-clamp":[{"line-clamp":[k,"none",m,Da]}],leading:[{leading:["none",l,...f()]}],"list-image":[{"list-image":["none",m,c]}],"list-style-position":[{list:["inside","outside"]}],"list-style-type":[{list:["disc","decimal","none",m,c]}],"text-alignment":[{text:["left","center","right","justify","start","end"]}],"placeholder-color":[{placeholder:L()}],"text-color":[{text:L()}],"text-decoration":["underline","overline","line-through","no-underline"],"text-decoration-style":[{decoration:[...B(),"wavy"]}],"text-decoration-thickness":[{decoration:[k,"from-font","auto",m,ne]}],"text-decoration-color":[{decoration:L()}],"underline-offset":[{"underline-offset":[k,"auto",m,c]}],"text-transform":["uppercase","lowercase","capitalize","normal-case"],"text-overflow":["truncate","text-ellipsis","text-clip"],"text-wrap":[{text:["wrap","nowrap","balance","pretty"]}],indent:[{indent:f()}],"tab-size":[{tab:[$,m,c]}],"vertical-align":[{align:["baseline","top","middle","bottom","text-top","text-bottom","sub","super",m,c]}],whitespace:[{whitespace:["normal","nowrap","pre","pre-line","pre-wrap","break-spaces"]}],break:[{break:["normal","words","all","keep"]}],wrap:[{wrap:["break-word","anywhere","normal"]}],hyphens:[{hyphens:["none","manual","auto"]}],content:[{content:["none",m,c]}],"bg-attachment":[{bg:["fixed","local","scroll"]}],"bg-clip":[{"bg-clip":["border","padding","content","text"]}],"bg-origin":[{"bg-origin":["border","padding","content"]}],"bg-position":[{bg:ge()}],"bg-repeat":[{bg:se()}],"bg-size":[{bg:le()}],"bg-image":[{bg:["none",{linear:[{to:["t","tr","r","br","b","bl","l","tl"]},$,m,c],radial:["",m,c],conic:["",$,m,c]},Oo,Fo]}],"bg-color":[{bg:L()}],"gradient-from-pos":[{from:Ie()}],"gradient-via-pos":[{via:Ie()}],"gradient-to-pos":[{to:Ie()}],"gradient-from":[{from:L()}],"gradient-via":[{via:L()}],"gradient-to":[{to:L()}],rounded:[{rounded:E()}],"rounded-s":[{"rounded-s":E()}],"rounded-e":[{"rounded-e":E()}],"rounded-t":[{"rounded-t":E()}],"rounded-r":[{"rounded-r":E()}],"rounded-b":[{"rounded-b":E()}],"rounded-l":[{"rounded-l":E()}],"rounded-ss":[{"rounded-ss":E()}],"rounded-se":[{"rounded-se":E()}],"rounded-ee":[{"rounded-ee":E()}],"rounded-es":[{"rounded-es":E()}],"rounded-tl":[{"rounded-tl":E()}],"rounded-tr":[{"rounded-tr":E()}],"rounded-br":[{"rounded-br":E()}],"rounded-bl":[{"rounded-bl":E()}],"border-w":[{border:H()}],"border-w-x":[{"border-x":H()}],"border-w-y":[{"border-y":H()}],"border-w-s":[{"border-s":H()}],"border-w-e":[{"border-e":H()}],"border-w-bs":[{"border-bs":H()}],"border-w-be":[{"border-be":H()}],"border-w-t":[{"border-t":H()}],"border-w-r":[{"border-r":H()}],"border-w-b":[{"border-b":H()}],"border-w-l":[{"border-l":H()}],"divide-x":[{"divide-x":H()}],"divide-x-reverse":["divide-x-reverse"],"divide-y":[{"divide-y":H()}],"divide-y-reverse":["divide-y-reverse"],"border-style":[{border:[...B(),"hidden","none"]}],"divide-style":[{divide:[...B(),"hidden","none"]}],"border-color":[{border:L()}],"border-color-x":[{"border-x":L()}],"border-color-y":[{"border-y":L()}],"border-color-s":[{"border-s":L()}],"border-color-e":[{"border-e":L()}],"border-color-bs":[{"border-bs":L()}],"border-color-be":[{"border-be":L()}],"border-color-t":[{"border-t":L()}],"border-color-r":[{"border-r":L()}],"border-color-b":[{"border-b":L()}],"border-color-l":[{"border-l":L()}],"divide-color":[{divide:L()}],"outline-style":[{outline:[...B(),"none","hidden"]}],"outline-offset":[{"outline-offset":[k,m,c]}],"outline-w":[{outline:["",k,Te,ne]}],"outline-color":[{outline:L()}],shadow:[{shadow:["","inner","none",n,Ee,Oe]}],"shadow-color":[{shadow:L()}],"inset-shadow":[{"inset-shadow":["none",h,Ee,Oe]}],"inset-shadow-color":[{"inset-shadow":L()}],"ring-w":[{ring:H()}],"ring-w-inset":["ring-inset"],"ring-color":[{ring:L()}],"ring-offset-w":[{"ring-offset":[k,ne]}],"ring-offset-color":[{"ring-offset":L()}],"inset-ring-w":[{"inset-ring":H()}],"inset-ring-color":[{"inset-ring":L()}],"text-shadow":[{"text-shadow":["none",p,Ee,Oe]}],"text-shadow-color":[{"text-shadow":L()}],opacity:[{opacity:[k,m,c]}],"mix-blend":[{"mix-blend":[...ue(),"plus-darker","plus-lighter"]}],"bg-blend":[{"bg-blend":ue()}],"mask-clip":[{"mask-clip":["border","padding","content","fill","stroke","view"]},"mask-no-clip"],"mask-composite":[{mask:["add","subtract","intersect","exclude"]}],"mask-image-linear-pos":[{"mask-linear":[k]}],"mask-image-linear-from-pos":[{"mask-linear-from":P()}],"mask-image-linear-to-pos":[{"mask-linear-to":P()}],"mask-image-linear-from-color":[{"mask-linear-from":L()}],"mask-image-linear-to-color":[{"mask-linear-to":L()}],"mask-image-t-from-pos":[{"mask-t-from":P()}],"mask-image-t-to-pos":[{"mask-t-to":P()}],"mask-image-t-from-color":[{"mask-t-from":L()}],"mask-image-t-to-color":[{"mask-t-to":L()}],"mask-image-r-from-pos":[{"mask-r-from":P()}],"mask-image-r-to-pos":[{"mask-r-to":P()}],"mask-image-r-from-color":[{"mask-r-from":L()}],"mask-image-r-to-color":[{"mask-r-to":L()}],"mask-image-b-from-pos":[{"mask-b-from":P()}],"mask-image-b-to-pos":[{"mask-b-to":P()}],"mask-image-b-from-color":[{"mask-b-from":L()}],"mask-image-b-to-color":[{"mask-b-to":L()}],"mask-image-l-from-pos":[{"mask-l-from":P()}],"mask-image-l-to-pos":[{"mask-l-to":P()}],"mask-image-l-from-color":[{"mask-l-from":L()}],"mask-image-l-to-color":[{"mask-l-to":L()}],"mask-image-x-from-pos":[{"mask-x-from":P()}],"mask-image-x-to-pos":[{"mask-x-to":P()}],"mask-image-x-from-color":[{"mask-x-from":L()}],"mask-image-x-to-color":[{"mask-x-to":L()}],"mask-image-y-from-pos":[{"mask-y-from":P()}],"mask-image-y-to-pos":[{"mask-y-to":P()}],"mask-image-y-from-color":[{"mask-y-from":L()}],"mask-image-y-to-color":[{"mask-y-to":L()}],"mask-image-radial":[{"mask-radial":[m,c]}],"mask-image-radial-from-pos":[{"mask-radial-from":P()}],"mask-image-radial-to-pos":[{"mask-radial-to":P()}],"mask-image-radial-from-color":[{"mask-radial-from":L()}],"mask-image-radial-to-color":[{"mask-radial-to":L()}],"mask-image-radial-shape":[{"mask-radial":["circle","ellipse"]}],"mask-image-radial-size":[{"mask-radial":[{closest:["side","corner"],farthest:["side","corner"]}]}],"mask-image-radial-pos":[{"mask-radial-at":x()}],"mask-image-conic-pos":[{"mask-conic":[k]}],"mask-image-conic-from-pos":[{"mask-conic-from":P()}],"mask-image-conic-to-pos":[{"mask-conic-to":P()}],"mask-image-conic-from-color":[{"mask-conic-from":L()}],"mask-image-conic-to-color":[{"mask-conic-to":L()}],"mask-mode":[{mask:["alpha","luminance","match"]}],"mask-origin":[{"mask-origin":["border","padding","content","fill","stroke","view"]}],"mask-position":[{mask:ge()}],"mask-repeat":[{mask:se()}],"mask-size":[{mask:le()}],"mask-type":[{"mask-type":["alpha","luminance"]}],"mask-image":[{mask:["none",m,c]}],filter:[{filter:["","none",m,c]}],blur:[{blur:ke()}],brightness:[{brightness:[k,m,c]}],contrast:[{contrast:[k,m,c]}],"drop-shadow":[{"drop-shadow":["","none",S,Ee,Oe]}],"drop-shadow-color":[{"drop-shadow":L()}],grayscale:[{grayscale:["",k,m,c]}],"hue-rotate":[{"hue-rotate":[k,m,c]}],invert:[{invert:["",k,m,c]}],saturate:[{saturate:[k,m,c]}],sepia:[{sepia:["",k,m,c]}],"backdrop-filter":[{"backdrop-filter":["","none",m,c]}],"backdrop-blur":[{"backdrop-blur":ke()}],"backdrop-brightness":[{"backdrop-brightness":[k,m,c]}],"backdrop-contrast":[{"backdrop-contrast":[k,m,c]}],"backdrop-grayscale":[{"backdrop-grayscale":["",k,m,c]}],"backdrop-hue-rotate":[{"backdrop-hue-rotate":[k,m,c]}],"backdrop-invert":[{"backdrop-invert":["",k,m,c]}],"backdrop-opacity":[{"backdrop-opacity":[k,m,c]}],"backdrop-saturate":[{"backdrop-saturate":[k,m,c]}],"backdrop-sepia":[{"backdrop-sepia":["",k,m,c]}],"border-collapse":[{border:["collapse","separate"]}],"border-spacing":[{"border-spacing":f()}],"border-spacing-x":[{"border-spacing-x":f()}],"border-spacing-y":[{"border-spacing-y":f()}],"table-layout":[{table:["auto","fixed"]}],caption:[{caption:["top","bottom"]}],transition:[{transition:["","all","colors","opacity","shadow","transform","none",m,c]}],"transition-behavior":[{transition:["normal","discrete"]}],duration:[{duration:[k,"initial",m,c]}],ease:[{ease:["linear","initial",A,m,c]}],delay:[{delay:[k,m,c]}],animate:[{animate:["none",C,m,c]}],backface:[{backface:["hidden","visible"]}],perspective:[{perspective:[b,m,c]}],"perspective-origin":[{"perspective-origin":T()}],rotate:[{rotate:de()}],"rotate-x":[{"rotate-x":de()}],"rotate-y":[{"rotate-y":de()}],"rotate-z":[{"rotate-z":de()}],scale:[{scale:j()}],"scale-x":[{"scale-x":j()}],"scale-y":[{"scale-y":j()}],"scale-z":[{"scale-z":j()}],"scale-3d":["scale-3d"],skew:[{skew:Ne()}],"skew-x":[{"skew-x":Ne()}],"skew-y":[{"skew-y":Ne()}],transform:[{transform:[m,c,"","none","gpu","cpu"]}],"transform-origin":[{origin:T()}],"transform-style":[{transform:["3d","flat"]}],translate:[{translate:Fe()}],"translate-x":[{"translate-x":Fe()}],"translate-y":[{"translate-y":Fe()}],"translate-z":[{"translate-z":Fe()}],"translate-none":["translate-none"],zoom:[{zoom:[$,m,c]}],accent:[{accent:L()}],appearance:[{appearance:["none","auto"]}],"caret-color":[{caret:L()}],"color-scheme":[{scheme:["normal","dark","light","light-dark","only-dark","only-light"]}],cursor:[{cursor:["auto","default","pointer","wait","text","move","help","not-allowed","none","context-menu","progress","cell","crosshair","vertical-text","alias","copy","no-drop","grab","grabbing","all-scroll","col-resize","row-resize","n-resize","e-resize","s-resize","w-resize","ne-resize","nw-resize","se-resize","sw-resize","ew-resize","ns-resize","nesw-resize","nwse-resize","zoom-in","zoom-out",m,c]}],"field-sizing":[{"field-sizing":["fixed","content"]}],"pointer-events":[{"pointer-events":["auto","none"]}],resize:[{resize:["none","","y","x"]}],"scroll-behavior":[{scroll:["auto","smooth"]}],"scrollbar-thumb-color":[{"scrollbar-thumb":L()}],"scrollbar-track-color":[{"scrollbar-track":L()}],"scrollbar-gutter":[{"scrollbar-gutter":["auto","stable","both"]}],"scrollbar-w":[{scrollbar:["auto","thin","none"]}],"scroll-m":[{"scroll-m":f()}],"scroll-mx":[{"scroll-mx":f()}],"scroll-my":[{"scroll-my":f()}],"scroll-ms":[{"scroll-ms":f()}],"scroll-me":[{"scroll-me":f()}],"scroll-mbs":[{"scroll-mbs":f()}],"scroll-mbe":[{"scroll-mbe":f()}],"scroll-mt":[{"scroll-mt":f()}],"scroll-mr":[{"scroll-mr":f()}],"scroll-mb":[{"scroll-mb":f()}],"scroll-ml":[{"scroll-ml":f()}],"scroll-p":[{"scroll-p":f()}],"scroll-px":[{"scroll-px":f()}],"scroll-py":[{"scroll-py":f()}],"scroll-ps":[{"scroll-ps":f()}],"scroll-pe":[{"scroll-pe":f()}],"scroll-pbs":[{"scroll-pbs":f()}],"scroll-pbe":[{"scroll-pbe":f()}],"scroll-pt":[{"scroll-pt":f()}],"scroll-pr":[{"scroll-pr":f()}],"scroll-pb":[{"scroll-pb":f()}],"scroll-pl":[{"scroll-pl":f()}],"snap-align":[{snap:["start","end","center","align-none"]}],"snap-stop":[{snap:["normal","always"]}],"snap-type":[{snap:["none","x","y","both"]}],"snap-strictness":[{snap:["mandatory","proximity"]}],touch:[{touch:["auto","none","manipulation"]}],"touch-x":[{"touch-pan":["x","left","right"]}],"touch-y":[{"touch-pan":["y","up","down"]}],"touch-pz":["touch-pinch-zoom"],select:[{select:["none","text","all","auto"]}],"will-change":[{"will-change":["auto","scroll","contents","transform",m,c]}],fill:[{fill:["none",...L()]}],"stroke-w":[{stroke:[k,Te,ne,Da]}],stroke:[{stroke:["none",...L()]}],"forced-color-adjust":[{"forced-color-adjust":["auto","none"]}]},conflictingClassGroups:{"container-named":["container-type"],overflow:["overflow-x","overflow-y"],overscroll:["overscroll-x","overscroll-y"],inset:["inset-x","inset-y","inset-bs","inset-be","start","end","top","right","bottom","left"],"inset-x":["start","end","right","left"],"inset-y":["inset-bs","inset-be","top","bottom"],flex:["basis","grow","shrink"],gap:["gap-x","gap-y"],p:["px","py","ps","pe","pbs","pbe","pt","pr","pb","pl"],px:["ps","pe","pr","pl"],py:["pbs","pbe","pt","pb"],m:["mx","my","ms","me","mbs","mbe","mt","mr","mb","ml"],mx:["ms","me","mr","ml"],my:["mbs","mbe","mt","mb"],size:["w","h"],"font-size":["leading"],"fvn-normal":["fvn-ordinal","fvn-slashed-zero","fvn-figure","fvn-spacing","fvn-fraction"],"fvn-ordinal":["fvn-normal"],"fvn-slashed-zero":["fvn-normal"],"fvn-figure":["fvn-normal"],"fvn-spacing":["fvn-normal"],"fvn-fraction":["fvn-normal"],"line-clamp":["display","overflow"],rounded:["rounded-s","rounded-e","rounded-t","rounded-r","rounded-b","rounded-l","rounded-ss","rounded-se","rounded-ee","rounded-es","rounded-tl","rounded-tr","rounded-br","rounded-bl"],"rounded-s":["rounded-ss","rounded-es"],"rounded-e":["rounded-se","rounded-ee"],"rounded-t":["rounded-tl","rounded-tr"],"rounded-r":["rounded-tr","rounded-br"],"rounded-b":["rounded-br","rounded-bl"],"rounded-l":["rounded-tl","rounded-bl"],"border-spacing":["border-spacing-x","border-spacing-y"],"border-w":["border-w-x","border-w-y","border-w-s","border-w-e","border-w-bs","border-w-be","border-w-t","border-w-r","border-w-b","border-w-l"],"border-w-x":["border-w-s","border-w-e","border-w-r","border-w-l"],"border-w-y":["border-w-bs","border-w-be","border-w-t","border-w-b"],"border-color":["border-color-x","border-color-y","border-color-s","border-color-e","border-color-bs","border-color-be","border-color-t","border-color-r","border-color-b","border-color-l"],"border-color-x":["border-color-s","border-color-e","border-color-r","border-color-l"],"border-color-y":["border-color-bs","border-color-be","border-color-t","border-color-b"],translate:["translate-x","translate-y","translate-none"],"translate-none":["translate","translate-x","translate-y","translate-z"],"scroll-m":["scroll-mx","scroll-my","scroll-ms","scroll-me","scroll-mbs","scroll-mbe","scroll-mt","scroll-mr","scroll-mb","scroll-ml"],"scroll-mx":["scroll-ms","scroll-me","scroll-mr","scroll-ml"],"scroll-my":["scroll-mbs","scroll-mbe","scroll-mt","scroll-mb"],"scroll-p":["scroll-px","scroll-py","scroll-ps","scroll-pe","scroll-pbs","scroll-pbe","scroll-pt","scroll-pr","scroll-pb","scroll-pl"],"scroll-px":["scroll-ps","scroll-pe","scroll-pr","scroll-pl"],"scroll-py":["scroll-pbs","scroll-pbe","scroll-pt","scroll-pb"],touch:["touch-x","touch-y","touch-pz"],"touch-x":["touch"],"touch-y":["touch"],"touch-pz":["touch"]},conflictingClassGroupModifiers:{"font-size":["leading"]},postfixLookupClassGroups:["container-type"],orderSensitiveModifiers:["*","**","after","backdrop","before","details-content","file","first-letter","first-line","marker","placeholder","selection"]}};var ja=go(_o);function Q(...e){return ja(qe(e))}var ce=I(z(),1);var Ja=I(z(),1);var Go=I(y(),1);var Qa=`#version 300 es
precision mediump float;

layout(location = 0) in vec4 a_position;

uniform vec2 u_resolution;
uniform float u_pixelRatio;
uniform float u_imageAspectRatio;
uniform float u_originX;
uniform float u_originY;
uniform float u_worldWidth;
uniform float u_worldHeight;
uniform float u_fit;
uniform float u_scale;
uniform float u_rotation;
uniform float u_offsetX;
uniform float u_offsetY;

out vec2 v_objectUV;
out vec2 v_objectBoxSize;
out vec2 v_responsiveUV;
out vec2 v_responsiveBoxGivenSize;
out vec2 v_patternUV;
out vec2 v_patternBoxSize;
out vec2 v_imageUV;

vec3 getBoxSize(float boxRatio, vec2 givenBoxSize) {
  vec2 box = vec2(0.);
  // fit = none
  box.x = boxRatio * min(givenBoxSize.x / boxRatio, givenBoxSize.y);
  float noFitBoxWidth = box.x;
  if (u_fit == 1.) { // fit = contain
    box.x = boxRatio * min(u_resolution.x / boxRatio, u_resolution.y);
  } else if (u_fit == 2.) { // fit = cover
    box.x = boxRatio * max(u_resolution.x / boxRatio, u_resolution.y);
  }
  box.y = box.x / boxRatio;
  return vec3(box, noFitBoxWidth);
}

void main() {
  gl_Position = a_position;

  vec2 uv = gl_Position.xy * .5;
  vec2 boxOrigin = vec2(.5 - u_originX, u_originY - .5);
  vec2 givenBoxSize = vec2(u_worldWidth, u_worldHeight);
  givenBoxSize = max(givenBoxSize, vec2(1.)) * u_pixelRatio;
  float r = u_rotation * 3.14159265358979323846 / 180.;
  mat2 graphicRotation = mat2(cos(r), sin(r), -sin(r), cos(r));
  vec2 graphicOffset = vec2(-u_offsetX, u_offsetY);


  // ===================================================

  float fixedRatio = 1.;
  vec2 fixedRatioBoxGivenSize = vec2(
  (u_worldWidth == 0.) ? u_resolution.x : givenBoxSize.x,
  (u_worldHeight == 0.) ? u_resolution.y : givenBoxSize.y
  );

  v_objectBoxSize = getBoxSize(fixedRatio, fixedRatioBoxGivenSize).xy;
  vec2 objectWorldScale = u_resolution.xy / v_objectBoxSize;

  v_objectUV = uv;
  v_objectUV *= objectWorldScale;
  v_objectUV += boxOrigin * (objectWorldScale - 1.);
  v_objectUV += graphicOffset;
  v_objectUV /= u_scale;
  v_objectUV = graphicRotation * v_objectUV;

  // ===================================================

  v_responsiveBoxGivenSize = vec2(
  (u_worldWidth == 0.) ? u_resolution.x : givenBoxSize.x,
  (u_worldHeight == 0.) ? u_resolution.y : givenBoxSize.y
  );
  float responsiveRatio = v_responsiveBoxGivenSize.x / v_responsiveBoxGivenSize.y;
  vec2 responsiveBoxSize = getBoxSize(responsiveRatio, v_responsiveBoxGivenSize).xy;
  vec2 responsiveBoxScale = u_resolution.xy / responsiveBoxSize;

  #ifdef ADD_HELPERS
  v_responsiveHelperBox = uv;
  v_responsiveHelperBox *= responsiveBoxScale;
  v_responsiveHelperBox += boxOrigin * (responsiveBoxScale - 1.);
  #endif

  v_responsiveUV = uv;
  v_responsiveUV *= responsiveBoxScale;
  v_responsiveUV += boxOrigin * (responsiveBoxScale - 1.);
  v_responsiveUV += graphicOffset;
  v_responsiveUV /= u_scale;
  v_responsiveUV.x *= responsiveRatio;
  v_responsiveUV = graphicRotation * v_responsiveUV;
  v_responsiveUV.x /= responsiveRatio;

  // ===================================================

  float patternBoxRatio = givenBoxSize.x / givenBoxSize.y;
  vec2 patternBoxGivenSize = vec2(
  (u_worldWidth == 0.) ? u_resolution.x : givenBoxSize.x,
  (u_worldHeight == 0.) ? u_resolution.y : givenBoxSize.y
  );
  patternBoxRatio = patternBoxGivenSize.x / patternBoxGivenSize.y;

  vec3 boxSizeData = getBoxSize(patternBoxRatio, patternBoxGivenSize);
  v_patternBoxSize = boxSizeData.xy;
  float patternBoxNoFitBoxWidth = boxSizeData.z;
  vec2 patternBoxScale = u_resolution.xy / v_patternBoxSize;

  v_patternUV = uv;
  v_patternUV += graphicOffset / patternBoxScale;
  v_patternUV += boxOrigin;
  v_patternUV -= boxOrigin / patternBoxScale;
  v_patternUV *= u_resolution.xy;
  v_patternUV /= u_pixelRatio;
  if (u_fit > 0.) {
    v_patternUV *= (patternBoxNoFitBoxWidth / v_patternBoxSize.x);
  }
  v_patternUV /= u_scale;
  v_patternUV = graphicRotation * v_patternUV;
  v_patternUV += boxOrigin / patternBoxScale;
  v_patternUV -= boxOrigin;
  // x100 is a default multiplier between vertex and fragmant shaders
  // we use it to avoid UV presision issues
  v_patternUV *= .01;

  // ===================================================

  vec2 imageBoxSize;
  if (u_fit == 1.) { // contain
    imageBoxSize.x = min(u_resolution.x / u_imageAspectRatio, u_resolution.y) * u_imageAspectRatio;
  } else if (u_fit == 2.) { // cover
    imageBoxSize.x = max(u_resolution.x / u_imageAspectRatio, u_resolution.y) * u_imageAspectRatio;
  } else {
    imageBoxSize.x = min(10.0, 10.0 / u_imageAspectRatio * u_imageAspectRatio);
  }
  imageBoxSize.y = imageBoxSize.x / u_imageAspectRatio;
  vec2 imageBoxScale = u_resolution.xy / imageBoxSize;

  v_imageUV = uv;
  v_imageUV *= imageBoxScale;
  v_imageUV += boxOrigin * (imageBoxScale - 1.);
  v_imageUV += graphicOffset;
  v_imageUV /= u_scale;
  v_imageUV.x *= u_imageAspectRatio;
  v_imageUV = graphicRotation * v_imageUV;
  v_imageUV.x /= u_imageAspectRatio;

  v_imageUV += .5;
  v_imageUV.y = 1. - v_imageUV.y;
}`;var Ya=1920*1080*4,De=class{parentElement;canvasElement;gl;program=null;uniformLocations={};fragmentShader;rafId=null;lastRenderTime=0;currentFrame=0;speed=0;currentSpeed=0;providedUniforms;mipmaps=[];hasBeenDisposed=!1;resolutionChanged=!0;textures=new Map;minPixelRatio;maxPixelCount;isSafari=Wo();uniformCache={};textureUnitMap=new Map;ownerDocument;constructor(a,t,o,s,l=0,r=0,u=2,i=Ya,d=[]){if(a?.nodeType===1)this.parentElement=a;else throw new Error("Paper Shaders: parent element must be an HTMLElement");if(this.ownerDocument=a.ownerDocument,!this.ownerDocument.querySelector("style[data-paper-shader]")){let p=this.ownerDocument.createElement("style");p.innerHTML=Vo,p.setAttribute("data-paper-shader",""),this.ownerDocument.head.prepend(p)}let n=this.ownerDocument.createElement("canvas");this.canvasElement=n,this.parentElement.prepend(n),this.fragmentShader=t,this.providedUniforms=o,this.mipmaps=d,this.currentFrame=r,this.minPixelRatio=u,this.maxPixelCount=i;let h=n.getContext("webgl2",{antialias:!1,depth:!1,stencil:!1,...s});if(!h)throw new Error("Paper Shaders: WebGL is not supported in this browser");this.gl=h,this.initProgram(),this.setupPositionAttribute(),this.setupUniforms(),this.setUniformValues(this.providedUniforms),this.setupResizeObserver(),visualViewport?.addEventListener("resize",this.handleVisualViewportChange),this.setupIntersectionObserver(),this.setSpeed(l),this.parentElement.setAttribute("data-paper-shader",""),this.parentElement.paperShaderMount=this,this.ownerDocument.addEventListener("visibilitychange",this.handleDocumentVisibilityChange)}initProgram=()=>{let a=zo(this.gl,Qa,this.fragmentShader);a&&(this.program=a,this.gl.useProgram(a))};setupPositionAttribute=()=>{let a=this.gl.getAttribLocation(this.program,"a_position"),t=this.gl.createBuffer();this.gl.bindBuffer(this.gl.ARRAY_BUFFER,t);let o=[-1,-1,1,-1,-1,1,-1,1,1,-1,1,1];this.gl.bufferData(this.gl.ARRAY_BUFFER,new Float32Array(o),this.gl.STATIC_DRAW),this.gl.enableVertexAttribArray(a),this.gl.vertexAttribPointer(a,2,this.gl.FLOAT,!1,0,0)};setupUniforms=()=>{let a={u_time:this.gl.getUniformLocation(this.program,"u_time"),u_pixelRatio:this.gl.getUniformLocation(this.program,"u_pixelRatio"),u_resolution:this.gl.getUniformLocation(this.program,"u_resolution")};Object.entries(this.providedUniforms).forEach(([t,o])=>{if(a[t]=this.gl.getUniformLocation(this.program,t),o instanceof HTMLImageElement){let s=`${t}AspectRatio`;a[s]=this.gl.getUniformLocation(this.program,s)}}),this.uniformLocations=a};renderScale=1;parentWidth=0;parentHeight=0;parentDevicePixelWidth=0;parentDevicePixelHeight=0;devicePixelsSupported=!1;intersectionObserver=null;isInViewport=!0;resizeObserver=null;setupResizeObserver=()=>{this.resizeObserver=new ResizeObserver(([a])=>{if(a?.borderBoxSize[0]){let t=a.devicePixelContentBoxSize?.[0];t!==void 0&&(this.devicePixelsSupported=!0,this.parentDevicePixelWidth=t.inlineSize,this.parentDevicePixelHeight=t.blockSize),this.parentWidth=a.borderBoxSize[0].inlineSize,this.parentHeight=a.borderBoxSize[0].blockSize}this.handleResize()}),this.resizeObserver.observe(this.parentElement)};setupIntersectionObserver=()=>{let a=this.ownerDocument.defaultView;a?.IntersectionObserver&&(this.intersectionObserver=new a.IntersectionObserver(([t])=>{this.isInViewport=t?.isIntersecting??!0,this.updateCurrentSpeed()}),this.intersectionObserver.observe(this.parentElement))};handleVisualViewportChange=()=>{this.resizeObserver?.disconnect(),this.setupResizeObserver()};handleResize=()=>{let a=0,t=0,o=Math.max(1,window.devicePixelRatio),s=visualViewport?.scale??1;if(this.devicePixelsSupported){let n=Math.max(1,this.minPixelRatio/o);a=this.parentDevicePixelWidth*n*s,t=this.parentDevicePixelHeight*n*s}else{let n=Math.max(o,this.minPixelRatio)*s;if(this.isSafari){let h=No(this.ownerDocument);n*=Math.max(1,h)}a=Math.round(this.parentWidth)*n,t=Math.round(this.parentHeight)*n}let l=Math.sqrt(this.maxPixelCount)/Math.sqrt(a*t),r=Math.min(1,l),u=Math.round(a*r),i=Math.round(t*r),d=u/Math.round(this.parentWidth);(this.canvasElement.width!==u||this.canvasElement.height!==i||this.renderScale!==d)&&(this.renderScale=d,this.canvasElement.width=u,this.canvasElement.height=i,this.resolutionChanged=!0,this.gl.viewport(0,0,this.gl.canvas.width,this.gl.canvas.height),this.render(performance.now()))};render=a=>{if(this.hasBeenDisposed)return;if(this.program===null){console.warn("Tried to render before program or gl was initialized");return}let t=a-this.lastRenderTime;this.lastRenderTime=a,this.currentSpeed!==0&&(this.currentFrame+=t*this.currentSpeed),this.gl.clear(this.gl.COLOR_BUFFER_BIT),this.gl.uniform1f(this.uniformLocations.u_time,this.currentFrame*.001),this.resolutionChanged&&(this.gl.uniform2f(this.uniformLocations.u_resolution,this.gl.canvas.width,this.gl.canvas.height),this.gl.uniform1f(this.uniformLocations.u_pixelRatio,this.renderScale),this.resolutionChanged=!1),this.gl.drawArrays(this.gl.TRIANGLES,0,6),this.currentSpeed!==0?this.requestRender():this.rafId=null};requestRender=()=>{this.rafId!==null&&cancelAnimationFrame(this.rafId),this.rafId=requestAnimationFrame(this.render)};setTextureUniform=(a,t)=>{if(!t.complete||t.naturalWidth===0)throw new Error(`Paper Shaders: image for uniform ${a} must be fully loaded`);let o=this.textures.get(a);o&&this.gl.deleteTexture(o),this.textureUnitMap.has(a)||this.textureUnitMap.set(a,this.textureUnitMap.size);let s=this.textureUnitMap.get(a);this.gl.activeTexture(this.gl.TEXTURE0+s);let l=this.gl.createTexture();this.gl.bindTexture(this.gl.TEXTURE_2D,l),this.gl.texParameteri(this.gl.TEXTURE_2D,this.gl.TEXTURE_WRAP_S,this.gl.CLAMP_TO_EDGE),this.gl.texParameteri(this.gl.TEXTURE_2D,this.gl.TEXTURE_WRAP_T,this.gl.CLAMP_TO_EDGE),this.gl.texParameteri(this.gl.TEXTURE_2D,this.gl.TEXTURE_MIN_FILTER,this.gl.LINEAR),this.gl.texParameteri(this.gl.TEXTURE_2D,this.gl.TEXTURE_MAG_FILTER,this.gl.LINEAR),this.gl.texImage2D(this.gl.TEXTURE_2D,0,this.gl.RGBA,this.gl.RGBA,this.gl.UNSIGNED_BYTE,t),this.mipmaps.includes(a)&&(this.gl.generateMipmap(this.gl.TEXTURE_2D),this.gl.texParameteri(this.gl.TEXTURE_2D,this.gl.TEXTURE_MIN_FILTER,this.gl.LINEAR_MIPMAP_LINEAR));let r=this.gl.getError();if(r!==this.gl.NO_ERROR||l===null){console.error("Paper Shaders: WebGL error when uploading texture:",r);return}this.textures.set(a,l);let u=this.uniformLocations[a];if(u){this.gl.uniform1i(u,s);let i=`${a}AspectRatio`,d=this.uniformLocations[i];if(d){let n=t.naturalWidth/t.naturalHeight;this.gl.uniform1f(d,n)}}};areUniformValuesEqual=(a,t)=>a===t?!0:Array.isArray(a)&&Array.isArray(t)&&a.length===t.length?a.every((o,s)=>this.areUniformValuesEqual(o,t[s])):!1;setUniformValues=a=>{Object.entries(a).forEach(([t,o])=>{let s=o;if(o instanceof HTMLImageElement&&(s=`${o.src.slice(0,200)}|${o.naturalWidth}x${o.naturalHeight}`),this.areUniformValuesEqual(this.uniformCache[t],s))return;this.uniformCache[t]=s;let l=this.uniformLocations[t];if(!l){console.warn(`Uniform location for ${t} not found`);return}if(o instanceof HTMLImageElement)this.setTextureUniform(t,o);else if(Array.isArray(o)){let r=null,u=null;if(o[0]!==void 0&&Array.isArray(o[0])){let i=o[0].length;if(o.every(d=>d.length===i))r=o.flat(),u=i;else{console.warn(`All child arrays must be the same length for ${t}`);return}}else r=o,u=r.length;switch(u){case 2:this.gl.uniform2fv(l,r);break;case 3:this.gl.uniform3fv(l,r);break;case 4:this.gl.uniform4fv(l,r);break;case 9:this.gl.uniformMatrix3fv(l,!1,r);break;case 16:this.gl.uniformMatrix4fv(l,!1,r);break;default:console.warn(`Unsupported uniform array length: ${u}`)}}else typeof o=="number"?this.gl.uniform1f(l,o):typeof o=="boolean"?this.gl.uniform1i(l,o?1:0):console.warn(`Unsupported uniform type for ${t}: ${typeof o}`)})};getCurrentFrame=()=>this.currentFrame;setFrame=a=>{this.currentFrame=a,this.lastRenderTime=performance.now(),this.renderUnlessAnimating()};setSpeed=(a=1)=>{this.speed=a,this.updateCurrentSpeed()};updateCurrentSpeed=()=>{this.setCurrentSpeed(this.ownerDocument.hidden||!this.isInViewport?0:this.speed)};setCurrentSpeed=a=>{this.currentSpeed=a,this.rafId===null&&a!==0&&(this.lastRenderTime=performance.now(),this.rafId=requestAnimationFrame(this.render)),this.rafId!==null&&a===0&&(cancelAnimationFrame(this.rafId),this.rafId=null)};setMaxPixelCount=(a=Ya)=>{this.maxPixelCount=a,this.handleResize()};setMinPixelRatio=(a=2)=>{this.minPixelRatio=a,this.handleResize()};setUniforms=a=>{this.setUniformValues(a),this.providedUniforms={...this.providedUniforms,...a},this.renderUnlessAnimating()};renderUnlessAnimating=()=>{this.rafId===null&&this.render(performance.now())};handleDocumentVisibilityChange=()=>{this.updateCurrentSpeed()};dispose=()=>{this.hasBeenDisposed=!0,this.rafId!==null&&(cancelAnimationFrame(this.rafId),this.rafId=null),this.gl&&this.program&&(this.textures.forEach(a=>{this.gl.deleteTexture(a)}),this.textures.clear(),this.gl.deleteProgram(this.program),this.program=null,this.gl.bindBuffer(this.gl.ARRAY_BUFFER,null),this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER,null),this.gl.bindRenderbuffer(this.gl.RENDERBUFFER,null),this.gl.bindFramebuffer(this.gl.FRAMEBUFFER,null),this.gl.getError()),this.gl.getExtension("WEBGL_lose_context")?.loseContext(),this.resizeObserver&&(this.resizeObserver.disconnect(),this.resizeObserver=null),this.intersectionObserver&&(this.intersectionObserver.disconnect(),this.intersectionObserver=null),visualViewport?.removeEventListener("resize",this.handleVisualViewportChange),this.ownerDocument.removeEventListener("visibilitychange",this.handleDocumentVisibilityChange),this.uniformLocations={},this.canvasElement.remove(),delete this.parentElement.paperShaderMount}};function et(e,a,t){let o=e.createShader(a);return o?(e.shaderSource(o,t),e.compileShader(o),e.getShaderParameter(o,e.COMPILE_STATUS)?o:(console.error("An error occurred compiling the shaders: "+e.getShaderInfoLog(o)),e.deleteShader(o),null)):null}function zo(e,a,t){let o=e.getShaderPrecisionFormat(e.FRAGMENT_SHADER,e.MEDIUM_FLOAT),s=o?o.precision:null;s&&s<23&&(a=a.replace(/precision\s+(lowp|mediump)\s+float;/g,"precision highp float;"),t=t.replace(/precision\s+(lowp|mediump)\s+float/g,"precision highp float").replace(/\b(uniform|varying|attribute)\s+(lowp|mediump)\s+(\w+)/g,"$1 highp $3"));let l=et(e,e.VERTEX_SHADER,a),r=et(e,e.FRAGMENT_SHADER,t);if(!l||!r)return null;let u=e.createProgram();return u?(e.attachShader(u,l),e.attachShader(u,r),e.linkProgram(u),e.getProgramParameter(u,e.LINK_STATUS)?(e.detachShader(u,l),e.detachShader(u,r),e.deleteShader(l),e.deleteShader(r),u):(console.error("Unable to initialize the shader program: "+e.getProgramInfoLog(u)),e.deleteProgram(u),e.deleteShader(l),e.deleteShader(r),null)):null}var Vo=`@layer paper-shaders {
  :where([data-paper-shader]) {
    isolation: isolate;
    position: relative;

    & canvas {
      contain: strict;
      display: block;
      position: absolute;
      inset: 0;
      z-index: -1;
      width: 100%;
      height: 100%;
      border-radius: inherit;
      corner-shape: inherit;
    }
  }
}`;function Wo(){let e=navigator.userAgent.toLowerCase();return e.includes("safari")&&!e.includes("chrome")&&!e.includes("android")}function No(e){let a=visualViewport?.scale??1,t=visualViewport?.width??window.innerWidth,o=window.innerWidth-e.documentElement.clientWidth,s=a*t+o,l=outerWidth/s,r=Math.round(100*l);return r%5===0?r/100:r===33?1/3:r===67?2/3:r===133?4/3:l}var at=`
#define TWO_PI 6.28318530718
#define PI 3.14159265358979323846
`,tt=`
vec2 rotate(vec2 uv, float th) {
  return mat2(cos(th), sin(th), -sin(th), cos(th)) * uv;
}
`;var ot=`
  color += 1. / 256. * (fract(sin(dot(.014 * gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453123) - .5);
`,rt=`
vec3 permute(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439,
    -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1;
  i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0))
    + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy),
      dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}
`;var Qe=`#version 300 es
precision mediump float;

uniform sampler2D u_image;

uniform vec2 u_resolution;
uniform float u_time;

uniform vec4 u_colorBack;
uniform vec4 u_colorTint;

uniform float u_softness;
uniform float u_repetition;
uniform float u_shiftRed;
uniform float u_shiftBlue;
uniform float u_distortion;
uniform float u_contour;
uniform float u_angle;

uniform float u_shape;
uniform bool u_isImage;

in vec2 v_objectUV;
in vec2 v_responsiveUV;
in vec2 v_responsiveBoxGivenSize;
in vec2 v_imageUV;

out vec4 fragColor;

${at}
${tt}
${rt}

float getColorChanges(float c1, float c2, float stripe_p, vec3 w, float blur, float bump, float tint) {

  float ch = mix(c2, c1, smoothstep(.0, 2. * blur, stripe_p));

  float border = w[0];
  ch = mix(ch, c2, smoothstep(border, border + 2. * blur, stripe_p));

  if (u_isImage == true) {
    bump = smoothstep(.2, .8, bump);
  }
  border = w[0] + .4 * (1. - bump) * w[1];
  ch = mix(ch, c1, smoothstep(border, border + 2. * blur, stripe_p));

  border = w[0] + .5 * (1. - bump) * w[1];
  ch = mix(ch, c2, smoothstep(border, border + 2. * blur, stripe_p));

  border = w[0] + w[1];
  ch = mix(ch, c1, smoothstep(border, border + 2. * blur, stripe_p));

  float gradient_t = (stripe_p - w[0] - w[1]) / w[2];
  float gradient = mix(c1, c2, smoothstep(0., 1., gradient_t));
  ch = mix(ch, gradient, smoothstep(border, border + .5 * blur, stripe_p));

  // Tint color is applied with color burn blending
  ch = mix(ch, 1. - min(1., (1. - ch) / max(tint, 0.0001)), u_colorTint.a);
  return ch;
}

float getImgFrame(vec2 uv, float th) {
  float frame = 1.;
  frame *= smoothstep(0., th, uv.y);
  frame *= 1.0 - smoothstep(1. - th, 1., uv.y);
  frame *= smoothstep(0., th, uv.x);
  frame *= 1.0 - smoothstep(1. - th, 1., uv.x);
  return frame;
}

float blurEdge3x3(sampler2D tex, vec2 uv, vec2 dudx, vec2 dudy, float radius, float centerSample) {
  vec2 texel = 1.0 / vec2(textureSize(tex, 0));
  vec2 r = radius * texel;

  float w1 = 1.0, w2 = 2.0, w4 = 4.0;
  float norm = 16.0;
  float sum = w4 * centerSample;

  sum += w2 * textureGrad(tex, uv + vec2(0.0, -r.y), dudx, dudy).r;
  sum += w2 * textureGrad(tex, uv + vec2(0.0, r.y), dudx, dudy).r;
  sum += w2 * textureGrad(tex, uv + vec2(-r.x, 0.0), dudx, dudy).r;
  sum += w2 * textureGrad(tex, uv + vec2(r.x, 0.0), dudx, dudy).r;

  sum += w1 * textureGrad(tex, uv + vec2(-r.x, -r.y), dudx, dudy).r;
  sum += w1 * textureGrad(tex, uv + vec2(r.x, -r.y), dudx, dudy).r;
  sum += w1 * textureGrad(tex, uv + vec2(-r.x, r.y), dudx, dudy).r;
  sum += w1 * textureGrad(tex, uv + vec2(r.x, r.y), dudx, dudy).r;

  return sum / norm;
}

float lst(float edge0, float edge1, float x) {
  return clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
}

void main() {

  const float firstFrameOffset = 2.8;
  float t = .3 * (u_time + firstFrameOffset);

  vec2 uv = v_imageUV;
  vec2 dudx = dFdx(v_imageUV);
  vec2 dudy = dFdy(v_imageUV);
  vec4 img = textureGrad(u_image, uv, dudx, dudy);

  if (u_isImage == false) {
    uv = v_objectUV + .5;
    uv.y = 1. - uv.y;
  }

  float cycleWidth = u_repetition;
  float edge = 0.;
  float contOffset = 1.;

  vec2 rotatedUV = uv - vec2(.5);
  float angle = (-u_angle + 70.) * PI / 180.;
  float cosA = cos(angle);
  float sinA = sin(angle);
  rotatedUV = vec2(
  rotatedUV.x * cosA - rotatedUV.y * sinA,
  rotatedUV.x * sinA + rotatedUV.y * cosA
  ) + vec2(.5);

  // u_contour is applied in 2 separate ranges:
  // - 0 to .4 sets the edge hardness, saturated above .4 (both branches below)
  // - .5 to 1 warps the stripes direction along the edges, inactive below .5 (see u_contour range 2)
  if (u_isImage == true) {
    float edgeRaw = img.r;
    edge = blurEdge3x3(u_image, uv, dudx, dudy, 6., edgeRaw);
    edge = pow(edge, 1.6);
    edge *= mix(0.0, 1.0, smoothstep(0.0, 0.4, u_contour));
  } else {
    if (u_shape < 1.) {
      // full-fill on canvas
      vec2 borderUV = v_responsiveUV + .5;
      float ratio = v_responsiveBoxGivenSize.x / v_responsiveBoxGivenSize.y;
      vec2 mask = min(borderUV, 1. - borderUV);
      vec2 pixel_thickness = min(250. / v_responsiveBoxGivenSize, vec2(.5));
      float maskX = smoothstep(0.0, pixel_thickness.x, mask.x);
      float maskY = smoothstep(0.0, pixel_thickness.y, mask.y);
      maskX = pow(maskX, .25);
      maskY = pow(maskY, .25);
      edge = clamp(1. - maskX * maskY, 0., 1.);

      uv = v_responsiveUV;
      if (ratio > 1.) {
        uv.y /= ratio;
      } else {
        uv.x *= ratio;
      }
      uv += .5;
      uv.y = 1. - uv.y;

      cycleWidth *= 2.;
      contOffset = 1.5;

    } else if (u_shape < 2.) {
      // circle
      vec2 shapeUV = uv - .5;
      shapeUV *= .67;
      edge = pow(clamp(3. * length(shapeUV), 0., 1.), 18.);
    } else if (u_shape < 3.) {
      // daisy
      vec2 shapeUV = uv - .5;
      shapeUV *= 1.68;

      float r = length(shapeUV) * 2.;
      float a = atan(shapeUV.y, shapeUV.x) + .2;
      r *= (1. + .05 * sin(3. * a + 2. * t));
      float f = abs(cos(a * 3.));
      edge = smoothstep(f, f + .7, r);
      edge *= edge;

      uv *= .8;
      cycleWidth *= 1.6;

    } else if (u_shape < 4.) {
      // diamond
      vec2 shapeUV = uv - .5;
      shapeUV = rotate(shapeUV, .25 * PI);
      shapeUV *= 1.42;
      shapeUV += .5;
      vec2 mask = min(shapeUV, 1. - shapeUV);
      vec2 pixel_thickness = vec2(.15);
      float maskX = smoothstep(0.0, pixel_thickness.x, mask.x);
      float maskY = smoothstep(0.0, pixel_thickness.y, mask.y);
      maskX = pow(maskX, .25);
      maskY = pow(maskY, .25);
      edge = clamp(1. - maskX * maskY, 0., 1.);
    } else if (u_shape < 5.) {
      // metaballs
      vec2 shapeUV = uv - .5;
      shapeUV *= 1.3;
      edge = 0.;
      for (int i = 0; i < 5; i++) {
        float fi = float(i);
        float speed = 1.5 + 2./3. * sin(fi * 12.345);
        float angle = -fi * 1.5;
        vec2 dir1 = vec2(cos(angle), sin(angle));
        vec2 dir2 = vec2(cos(angle + 1.57), sin(angle + 1.));
        vec2 traj = .4 * (dir1 * sin(t * speed + fi * 1.23) + dir2 * cos(t * (speed * 0.7) + fi * 2.17));
        float d = length(shapeUV + traj);
        edge += pow(1.0 - clamp(d, 0.0, 1.0), 4.0);
      }
      edge = 1. - smoothstep(.65, .9, edge);
      edge = pow(edge, 4.);
    }

    edge = mix(smoothstep(.9 - 2. * fwidth(edge), .9, edge), edge, smoothstep(0.0, 0.4, u_contour));

  }

  float opacity = 0.;
  if (u_isImage == true) {
    opacity = img.g;
    float frame = getImgFrame(v_imageUV, 0.);
    opacity *= frame;
  } else {
    opacity = 1. - smoothstep(.9 - 2. * fwidth(edge), .9, edge);
    if (u_shape < 2.) {
      edge = 1.2 * edge;
    } else if (u_shape < 5.) {
      edge = 1.8 * pow(edge, 1.5);
    }
  }

  float diagBLtoTR = rotatedUV.x - rotatedUV.y;
  float diagTLtoBR = rotatedUV.x + rotatedUV.y;

  vec3 color = vec3(0.);
  vec3 color1 = vec3(.98, 0.98, 1.);
  vec3 color2 = vec3(.1, .1, .1 + .1 * smoothstep(.7, 1.3, diagTLtoBR));

  vec2 grad_uv = uv - .5;

  float dist = length(grad_uv + vec2(0., .2 * diagBLtoTR));
  grad_uv = rotate(grad_uv, (.25 - .2 * diagBLtoTR) * PI);
  float direction = grad_uv.x;

  float bump = pow(1.8 * dist, 1.2);
  bump = 1. - bump;
  bump *= pow(uv.y, .3);


  float thin_strip_1_ratio = .12 / cycleWidth * (1. - .4 * bump);
  float thin_strip_2_ratio = .07 / cycleWidth * (1. + .4 * bump);
  float wide_strip_ratio = (1. - thin_strip_1_ratio - thin_strip_2_ratio);

  float thin_strip_1_width = cycleWidth * thin_strip_1_ratio;
  float thin_strip_2_width = cycleWidth * thin_strip_2_ratio;

  float noise = snoise(uv - t);

  edge += (1. - edge) * u_distortion * noise;

  direction += diagBLtoTR;
  float contour = 0.;
  direction -= 2. * noise * diagBLtoTR * (smoothstep(0., 1., edge) * (1.0 - smoothstep(0., 1., edge)));
  // u_contour range 2
  direction *= mix(1., 1. - edge, smoothstep(.5, 1., u_contour));
  direction -= 1.7 * edge * smoothstep(.5, 1., u_contour);
  direction += .2 * pow(u_contour, 4.) * (1.0 - smoothstep(0., 1., edge));

  bump *= clamp(pow(uv.y, .1), .3, 1.);
  direction *= (.1 + (1.1 - edge) * bump);

  direction *= (.4 + .6 * (1.0 - smoothstep(.5, 1., edge)));
  direction += .18 * (smoothstep(.1, .2, uv.y) * (1.0 - smoothstep(.2, .4, uv.y)));
  direction += .03 * (smoothstep(.1, .2, 1. - uv.y) * (1.0 - smoothstep(.2, .4, 1. - uv.y)));

  direction *= (.5 + .5 * pow(uv.y, 2.));
  direction *= cycleWidth;
  direction -= t;


  float colorDispersion = (1. - bump);
  colorDispersion = clamp(colorDispersion, 0., 1.);
  float dispersionRed = colorDispersion;
  dispersionRed += .03 * bump * noise;
  dispersionRed += 5. * (smoothstep(-.1, .2, uv.y) * (1.0 - smoothstep(.1, .5, uv.y))) * (smoothstep(.4, .6, bump) * (1.0 - smoothstep(.4, 1., bump)));
  dispersionRed -= diagBLtoTR;

  float dispersionBlue = colorDispersion;
  dispersionBlue *= 1.3;
  dispersionBlue += (smoothstep(0., .4, uv.y) * (1.0 - smoothstep(.1, .8, uv.y))) * (smoothstep(.4, .6, bump) * (1.0 - smoothstep(.4, .8, bump)));
  dispersionBlue -= .2 * edge;

  dispersionRed *= (u_shiftRed / 20.);
  dispersionBlue *= (u_shiftBlue / 20.);

  float blur = 0.;
  float rExtraBlur = 0.;
  float gExtraBlur = 0.;
  if (u_isImage == true) {
    float softness = 0.05 * u_softness;
    blur = softness + .5 * smoothstep(1., 10., u_repetition) * smoothstep(.0, 1., edge);
    float smallCanvasT = 1.0 - smoothstep(100., 500., min(u_resolution.x, u_resolution.y));
    blur += smallCanvasT * smoothstep(.0, 1., edge);
    rExtraBlur = softness * (0.05 + .1 * (u_shiftRed / 20.) * bump);
    gExtraBlur = softness * 0.05 / max(0.001, abs(1. - diagBLtoTR));
  } else {
    blur = u_softness / 15. + .3 * contour;
  }

  vec3 w = vec3(thin_strip_1_width, thin_strip_2_width, wide_strip_ratio);
  w[1] -= .02 * smoothstep(.0, 1., edge + bump);
  float stripe_r = fract(direction + dispersionRed);
  float r = getColorChanges(color1.r, color2.r, stripe_r, w, blur + fwidth(stripe_r) + rExtraBlur, bump, u_colorTint.r);
  float stripe_g = fract(direction);
  float g = getColorChanges(color1.g, color2.g, stripe_g, w, blur + fwidth(stripe_g) + gExtraBlur, bump, u_colorTint.g);
  float stripe_b = fract(direction - dispersionBlue);
  float b = getColorChanges(color1.b, color2.b, stripe_b, w, blur + fwidth(stripe_b), bump, u_colorTint.b);

  color = vec3(r, g, b);
  color *= opacity;

  vec3 bgColor = u_colorBack.rgb * u_colorBack.a;
  color = color + bgColor * (1. - opacity);
  opacity = opacity + u_colorBack.a * (1. - opacity);

  ${ot}

  fragColor = vec4(color, opacity);
}
`;var st=I(y(),1);function Xo(){let[e,a]=(0,ce.useState)(()=>typeof matchMedia<"u"&&matchMedia("(prefers-reduced-motion: reduce)").matches);return(0,ce.useEffect)(()=>{let t=matchMedia("(prefers-reduced-motion: reduce)"),o=()=>a(t.matches);return t.addEventListener("change",o),()=>t.removeEventListener("change",o)},[]),e}var Ko={u_originX:.5,u_originY:.5,u_worldWidth:0,u_worldHeight:0,u_fit:2,u_scale:1,u_rotation:0,u_offsetX:0,u_offsetY:0};function He({active:e,tone:a="neutral"}){let t=(0,ce.useRef)(null),o=Xo();return(0,ce.useEffect)(()=>{if(!e||o||!t.current)return;let s,l=a==="positive"?[.12,.8,.42,.8]:a==="negative"?[1,.18,.25,.8]:[.8,.8,.8,.08];try{s=new De(t.current,Qe,{...Ko,u_colorBack:[.025,.025,.025,1],u_colorTint:l,u_repetition:4,u_softness:.5,u_shiftRed:.3,u_shiftBlue:.3,u_distortion:.12,u_contour:0,u_angle:45,u_scale:8,u_shape:0,u_isImage:!1},void 0,.6,0,1,6e4)}catch{t.current.dataset.fallback="true"}return()=>s?.dispose()},[e,o,a]),(0,st.jsx)("span",{ref:t,className:"liquid-metal-surface","data-tone":a,"aria-hidden":"true"})}var G=I(z(),1);var lt=I(z(),1),$o=Object.defineProperty,ea=(e,a)=>$o(e,"name",{value:a,configurable:!0});function Ye(e,a){if(typeof e=="function")return e(a);e!=null&&(e.current=a)}ea(Ye,"setRef");function ut(...e){return a=>{let t=!1,o=e.map(s=>{let l=Ye(s,a);return!t&&typeof l=="function"&&(t=!0),l});if(t)return()=>{for(let s=0;s<o.length;s++){let l=o[s];typeof l=="function"?l():Ye(e[s],null)}}}}ea(ut,"composeRefs");function aa(...e){return lt.useCallback(ut(...e),e)}ea(aa,"useComposedRefs");var Zo=Object.defineProperty,W=(e,a)=>Zo(e,"name",{value:a,configurable:!0});function dt(e){let a=G.forwardRef((t,o)=>{let{children:s,...l}=t,r=null,u=!1,i=[];s=Lt(s),G.Children.forEach(s,p=>{if(mt(p)){u=!0;let S=p,w="child"in S.props?S.props.child:S.props.children;for(;ta(w)&&typeof _e=="function";)w=_e(w._payload);r=jo(S,w),i.push(r?.props?.children)}else i.push(p)}),r?r=G.cloneElement(r,void 0,i):!u&&G.Children.count(s)===1&&G.isValidElement(s)&&(r=s);let d=r?pt(r):void 0,n=aa(o,d);if(!r){if(s||s===0)throw new Error(u?Yo(e):Qo(e));return s}let h=ct(l,r.props??{});return r.type!==G.Fragment&&(h.ref=o?n:d),G.cloneElement(r,h)});return a.displayName=`${e}.Slot`,a}W(dt,"createSlot");var Ge=dt("Slot"),it=Symbol.for("radix.slottable");function nt(e){let a=W(t=>"child"in t?t.children(t.child):t.children,"Slottable");return a.displayName=`${e}.Slottable`,a.__radixId=it,a}W(nt,"createSlottable");var ft=nt("Slottable"),jo=W((e,a)=>"child"in e.props?G.isValidElement(a)?G.cloneElement(a,void 0,e.props.children(a.props.children)):null:G.isValidElement(a)?a:null,"getSlottableElementFromSlottable");function ct(e,a){let t={...a};for(let o in a){let s=e[o],l=a[o];/^on[A-Z]/.test(o)?s&&l?t[o]=(...u)=>{let i=l(...u);return s(...u),i}:s&&(t[o]=s):o==="style"?t[o]={...s,...l}:o==="className"?t[o]=[s,l].filter(Boolean).join(" "):o==="aria-describedby"&&(t[o]=xt(l,s))}return{...e,...t}}W(ct,"mergeProps");function pt(e){let a=Object.getOwnPropertyDescriptor(e.props,"ref")?.get,t=a&&"isReactWarning"in a&&a.isReactWarning;return t?e.ref:(a=Object.getOwnPropertyDescriptor(e,"ref")?.get,t=a&&"isReactWarning"in a&&a.isReactWarning,t?e.props.ref:e.props.ref||e.ref)}W(pt,"getElementRef");function mt(e){return G.isValidElement(e)&&typeof e.type=="function"&&"__radixId"in e.type&&e.type.__radixId===it}W(mt,"isSlottable");var Jo=Symbol.for("react.lazy");function ta(e){return e!=null&&typeof e=="object"&&"$$typeof"in e&&e.$$typeof===Jo&&"_payload"in e&&ht(e._payload)}W(ta,"isLazyComponent");function ht(e){return typeof e=="object"&&e!==null&&"then"in e}W(ht,"isPromiseLike");function Lt(e){let a=e;for(;ta(a)&&typeof _e=="function";)a=_e(a._payload);return a}W(Lt,"useUnwrappedLazy");function xt(...e){let a=new Set;for(let t of e)if(typeof t=="string")for(let o of String(t).trim().split(/\s+/))o&&a.add(o);return a.size>0?Array.from(a).join(" "):void 0}W(xt,"concatAriaDescribedby");var Qo=W(e=>`${e} failed to slot onto its children. Expected a single React element child or \`Slottable\`.`,"createSlotError"),Yo=W(e=>`${e} failed to slot onto its \`Slottable\`. Expected \`Slottable\` to receive a single React element child.`,"createSlottableError"),_e=G[" use ".trim().toString()];var Y=I(y(),1),ar=Ra("plot-button",{variants:{variant:{default:"button-primary",destructive:"button-destructive",outline:"button-outline",secondary:"button-secondary",ghost:"button-ghost",link:"button-link"},size:{default:"button-md",xs:"button-xs",sm:"button-sm",lg:"button-lg",icon:"button-icon","icon-xs":"button-icon button-xs","icon-sm":"button-icon button-sm","icon-lg":"button-icon button-lg"}},defaultVariants:{variant:"default",size:"default"}});function oa({className:e,variant:a="default",size:t="default",asChild:o=!1,loading:s=!1,materialWhenDisabled:l=!1,tone:r="neutral",disabled:u,children:i,onPointerEnter:d,onPointerLeave:n,onFocus:h,onBlur:p,...S}){let w=o?Ge:"button",[b,g]=gt.useState(!1),A=a==="default"&&!o&&(!u||l)&&!s;return(0,Y.jsx)(w,{"data-slot":"button","data-variant":a,"data-size":t,"data-tone":r,className:Q(ar({variant:a,size:t,className:e})),...S,onPointerEnter:C=>{g(!0),d?.(C)},onPointerLeave:C=>{g(!1),n?.(C)},onFocus:C=>{g(!0),h?.(C)},onBlur:C=>{g(!1),p?.(C)},disabled:u||s,"aria-busy":s||void 0,children:o?i:(0,Y.jsxs)(Y.Fragment,{children:[A&&(0,Y.jsx)(He,{active:!u&&b,tone:r}),(0,Y.jsxs)("span",{className:"plot-button-content",children:[s&&(0,Y.jsx)("span",{className:"plot-spinner","aria-hidden":"true"}),i]})]})})}var ra=I(z(),1);var or=I(y(),1);var It=null;function tr(){return It??=fetch("/api/managed-wallet/config",{headers:{accept:"application/json"}}).then(async e=>e.ok?await e.json():null).then(e=>typeof e?.clientApiKey=="string"&&e.clientApiKey.startsWith("ck_")?{clientApiKey:e.clientApiKey}:null).catch(()=>null).then(async e=>{if(!e)return{config:null,Runtime:null};let a=await Promise.race([import("./chunks/crossmint-runtime-HMIQVCMN.js").then(t=>t.default),new Promise(t=>setTimeout(()=>t(null),8e3))]).catch(()=>null);return{config:a?e:null,Runtime:a}}),It}typeof window<"u"&&!document.body?.dataset.mode&&tr();var Ct=I(y(),1);var rr=I(z(),1);var St=I(y(),1);var bt=I(y(),1);var Z=I(y(),1);function wt({market:e,selected:a}){let t=e.phase==="open",o=e.phase==="resolved",s=e.phase==="void",l=e.source!=="plot",r=o?e.outcomes.find(p=>p.id===e.winnerId):!t&&!s&&!l?e.outcomes.find(p=>p.id===a):void 0,u=o&&r?e.outcomes.filter(p=>p.id!==r.id):[],i=s?"void":o?"resolved":t?"open":l?"waiting":r?"selected":"locked",d=s?"Market voided":o?r?`${r.title} won`:"Result unavailable":t?"Bets open":l?"Awaiting result":r?.title??"Pick the winner",n=s?"No winner. No fee.":o?"Result confirmed.":l?"Twitch will confirm the result.":t?"Close bets when the round ends.":r?"Pending confirmation.":"Select one of the options below.";return(0,Z.jsxs)("section",{className:t?"manager-market-state":"manager-market-state liquid-metal-frame","data-tone":o||r?"positive":"neutral","data-state":i,role:"status","aria-label":"Market status",children:[!t&&(0,Z.jsx)(He,{active:!1,tone:o||r?"positive":"neutral"}),(0,Z.jsxs)("p",{className:"manager-state-label",children:[(0,Z.jsx)(s?Be:o||r?ie:t?Re:Me,{size:16,"aria-hidden":"true"}),o?"Market result":s?"Prediction voided":r?"Winner selected":"Market status"]}),(0,Z.jsx)("strong",{className:"manager-state-title",children:d}),u.length>0&&(0,Z.jsxs)("p",{className:"manager-state-loser",children:[(0,Z.jsx)(Se,{size:16,"aria-hidden":"true"}),"Lost: ",u.map(p=>p.title).join(", ")]}),(0,Z.jsx)("p",{className:"manager-state-caption",children:n})]})}function kt(e){let a=new URL(location.href);return a.searchParams.set("market",e),a.href}function vt(e,a){e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||(e.preventDefault(),a())}var R=I(z(),1);var Pt=new Map,yt=new Map,ze=e=>Math.pow(1-Math.pow(1-e,4),.25),sr=e=>e*e*e*(e*(e*6-15)+10),Mt={circle:e=>Math.sqrt(1-(1-e)**2),squircle:ze,concave:e=>1-ze(e),lip:e=>{let a=sr(e);return ze(e)*(1-a)+(1-ze(e))*a}};function lr(e,a,t){let o=a/t*Math.sin(e);return Math.abs(o)>1?null:Math.asin(o)}function Rt(e,a){let t=Mt[e],o=1e-4,s=Math.max(0,a-o),l=Math.min(1,a+o);return(t(l)-t(s))/(l-s)}function ur({surface:e="squircle",ior:a=1.5,thickness:t,bezel:o,samples:s=128}){let l=Math.max(1,o),r=Math.max(0,t??l*1.4),u=Math.max(1,a),i=Mt[e],d=new Float32Array(s),n=0;for(let h=0;h<s;h++){let p=Math.max(h/(s-1),.001),S=Rt(e,p)*r/l,w=Math.atan(Math.abs(S)),b=lr(w,1,u)??w,g=r*i(p)*Math.tan(w-b)*Math.sign(S);d[h]=g,n=Math.max(n,Math.abs(g))}return{values:d,max:n}}function dr(e,a){let t=Math.min(1,Math.max(0,a))*(e.length-1),o=Math.floor(t),s=Math.min(e.length-1,o+1);return e[o]+(e[s]-e[o])*(t-o)}function Bt({width:e,height:a,radius:t},o){let s=Math.max(1,Math.round(e)),l=Math.max(1,Math.round(a)),r=Math.min(1,480/Math.max(s,l)),u=Math.max(1,Math.round(s*r)),i=Math.max(1,Math.round(l*r)),d=Math.min(t,s/2,l/2)*r,n=document.createElement("canvas");n.width=u,n.height=i;let h=n.getContext("2d");if(!h)return null;let p=h.createImageData(u,i),S=p.data,w=u/2,b=i/2;for(let g=0;g<i;g++)for(let A=0;A<u;A++){let C=A+.5-w,O=g+.5-b,x=Math.abs(C)-(w-d),T=Math.abs(O)-(b-d),D,F=0,f=0;if(x>0&&T>0){let U=Math.hypot(x,T);D=d-U,F=x/U*Math.sign(C),f=T/U*Math.sign(O)}else x>T?(D=d-x,F=Math.sign(C)):(D=d-T,f=Math.sign(O));o(D/r,F,f,S,(g*u+A)*4)}return h.putImageData(p,0,0),n.toDataURL()}function Tt(e,a,t){return e.size>64&&e.delete(e.keys().next().value),e.set(a,t),t}function Dt(e){let{width:a,height:t,radius:o,bezel:s}=e,l=Math.max(1,Math.min(s,a/2,t/2)),{values:r,max:u}=ur({...e,bezel:l}),i=[Math.round(a),Math.round(t),Math.round(o),Math.round(l),e.surface??"squircle",(e.ior??1.5).toFixed(3),Math.round(e.thickness??-1)].join(":"),d=Pt.get(i);if(d)return d;let n=Bt({width:a,height:t,radius:o},(h,p,S,w,b)=>{let g=0,A=0;if(u>0&&h>0&&h<l){let C=dr(r,h/l)/u;g=-p*C,A=-S*C}w[b]=128+g*127,w[b+1]=128+A*127,w[b+2]=128,w[b+3]=255});return n?Tt(Pt,i,{url:n,scale:u*2}):{url:"",scale:0}}function Ft(e){let{width:a,height:t,radius:o,bezel:s,surface:l="squircle",angle:r=-60}=e,u=Math.max(1,Math.min(s,a/2,t/2)),i=[Math.round(a),Math.round(t),Math.round(o),Math.round(u),l,r].join(":"),d=yt.get(i);if(d)return d;let n=Math.cos(r*Math.PI/180),h=Math.sin(r*Math.PI/180),p=Bt({width:a,height:t,radius:o},(S,w,b,g,A)=>{let C=0;if(S>0&&S<u){let O=Math.abs(Rt(l,Math.max(S/u,.001))),x=O/Math.hypot(1,O),T=Math.abs(w*n+b*h);C=Math.pow(T,3)*Math.pow(x,.6)}g[A]=255,g[A+1]=255,g[A+2]=255,g[A+3]=C*255});return p?Tt(yt,i,p):""}var At=new Set;function We(e){if(At.has(e))return Promise.resolve();let a=new Image;return a.src=e,a.decode().catch(()=>{}).then(()=>new Promise(t=>requestAnimationFrame(()=>requestAnimationFrame(()=>t())))).then(()=>{At.add(e)})}var Ve;function Ut(){if(Ve!==void 0)return Ve;if(typeof navigator>"u")return!1;let e=navigator.userAgent,a=/Chrome\/|Chromium\//.test(e)&&!/CriOS|FxiOS|EdgiOS/.test(e),t=typeof window<"u"&&window.matchMedia?.("(prefers-reduced-transparency: reduce)").matches;return Ve=a&&!t,Ve}var M=I(y(),1),fr=R.createContext({});function cr(e){return Object.fromEntries(Object.entries(e).filter(([,a])=>a!==void 0))}function pr(){return R.useContext(fr)}function mr(e){let[a,t]=R.useState({width:0,height:0,radius:0});return R.useLayoutEffect(()=>{let o=e.current;if(!o)return;let s=()=>{let r=o.offsetWidth,u=o.offsetHeight,i=Math.min(parseFloat(getComputedStyle(o).borderTopLeftRadius)||0,r/2,u/2);t(d=>d.width===r&&d.height===u&&d.radius===i?d:{width:r,height:u,radius:i})};s();let l=new ResizeObserver(s);return l.observe(o),()=>l.disconnect()},[e]),a}function hr({id:e,map:a,width:t,height:o,blur:s,scale:l,dispersion:r,saturation:u,specularMap:i,specular:d}){let n=(h,p)=>(0,M.jsx)("feDisplacementMap",{in:"blur",in2:"map",scale:l*h,xChannelSelector:"R",yChannelSelector:"G",result:p});return(0,M.jsxs)("filter",{id:e,x:"0",y:"0",width:t,height:o,filterUnits:"userSpaceOnUse",colorInterpolationFilters:"sRGB",children:[(0,M.jsx)("feGaussianBlur",{in:"SourceGraphic",stdDeviation:s,result:"blur"}),(0,M.jsx)("feImage",{href:a,x:"0",y:"0",width:t,height:o,preserveAspectRatio:"none",result:"map"}),r>0?(0,M.jsxs)(M.Fragment,{children:[n(1,"dr"),(0,M.jsx)("feColorMatrix",{in:"dr",type:"matrix",values:"1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0",result:"r"}),n(1-r,"dg"),(0,M.jsx)("feColorMatrix",{in:"dg",type:"matrix",values:"0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0",result:"g"}),n(1-r*2,"db"),(0,M.jsx)("feColorMatrix",{in:"db",type:"matrix",values:"0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0",result:"b"}),(0,M.jsx)("feBlend",{in:"r",in2:"g",mode:"screen",result:"rg"}),(0,M.jsx)("feBlend",{in:"rg",in2:"b",mode:"screen",result:"refracted"})]}):n(1,"refracted"),(0,M.jsx)("feColorMatrix",{in:"refracted",type:"saturate",values:String(u),result:"saturated"}),d>0&&i?(0,M.jsxs)(M.Fragment,{children:[(0,M.jsx)("feImage",{href:i,x:"0",y:"0",width:t,height:o,preserveAspectRatio:"none",result:"specularMap"}),(0,M.jsx)("feComponentTransfer",{in:"specularMap",result:"specular",children:(0,M.jsx)("feFuncA",{type:"linear",slope:d})}),(0,M.jsx)("feComposite",{in:"specular",in2:"saturated",operator:"over"})]}):null]})}var ua=R.forwardRef(({className:e,style:a,children:t,asChild:o=!1,...s},l)=>{let r=pr(),{ior:u=1.5,surface:i="squircle",thickness:d,refraction:n,bezel:h,blur:p,saturation:S=1.6,dispersion:w=.12,specular:b=.2,lightAngle:g=-60,tint:A,variant:C="clear",shadow:O=!0,...x}={...r,...cr(s)},T=o?Ge:"div",D=R.useRef(null);R.useImperativeHandle(l,()=>D.current);let F="lg"+R.useId().replace(/[^a-zA-Z0-9_-]/g,""),[f,U]=R.useState(!1);R.useLayoutEffect(()=>U(n!==0&&Ut()),[n]);let{width:N,height:X,radius:re}=mr(D),he=h??Math.max(6,Math.min(Math.min(N,X)*.4,40)),Le=he*(d??1.4),ee=p??(C==="frosted"?2:.5),[_,K]=R.useState(null),[we,xe]=R.useState(null),L=R.useRef(0),ge=R.useRef(""),se=_!==null,le=R.useCallback(()=>{let B={width:N,height:X,radius:re,bezel:he},ue=Dt({...B,surface:i,ior:u,thickness:Le});if(!ue.url)return null;let P=b>0?Ft({...B,surface:i,angle:g}):"";return{...ue,specular:P}},[N,X,re,he,i,u,Le,b>0,g]);R.useLayoutEffect(()=>{if(se||!f||N===0||X===0)return;let B=le();B&&(ge.current=B.url+B.specular,K({...B,key:++L.current}),We(B.url))},[f,N,X,se,le]),R.useEffect(()=>{if(!se||!f||N===0||X===0)return;let B=!1,ue=setTimeout(()=>{let P=le();if(!P)return;let ke=P.url+P.specular;if(ke===ge.current){K(j=>j&&j.scale!==P.scale?{...j,scale:P.scale}:j);return}let de={...P,key:++L.current};xe(de),Promise.all([We(P.url),P.specular?We(P.specular):null]).then(()=>{B||(ge.current=ke,K(de),xe(null))})},140);return()=>{B=!0,clearTimeout(ue)}},[f,N,X,se,le]);let Ie=B=>`${F}-${B.key}`,E=_?`url(#${Ie(_)})`:`blur(${p??(C==="frosted"?10:5)}px) saturate(${S+.2}) brightness(1.04)`,H=[_,we].filter(B=>B!==null);return(0,M.jsxs)(T,{ref:D,"data-slot":"liquid-glass","data-refracting":_?"":void 0,className:Q("relative isolate",e),style:a,...x,children:[(0,M.jsx)("span",{"aria-hidden":!0,"data-slot":"liquid-glass-backdrop",className:"pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]",style:{backdropFilter:E,WebkitBackdropFilter:E}}),(0,M.jsx)("span",{"aria-hidden":!0,"data-slot":"liquid-glass-tint",className:Q("pointer-events-none absolute inset-0 -z-10 rounded-[inherit]",C==="frosted"?"bg-(--glass-tint-frosted)":"bg-(--glass-tint)"),style:A?{background:A}:void 0}),(0,M.jsx)("span",{"aria-hidden":!0,"data-slot":"liquid-glass-rim",className:Q("pointer-events-none absolute inset-0 -z-10 rounded-[inherit] shadow-(--glass-rim)",O&&"[box-shadow:var(--glass-rim),var(--glass-shadow)]")}),H.length?(0,M.jsx)("svg",{"aria-hidden":!0,width:"0",height:"0",className:"pointer-events-none absolute size-0",children:H.map(B=>(0,M.jsx)(hr,{id:Ie(B),map:B.url,width:N,height:X,blur:ee,scale:n??B.scale,dispersion:w,saturation:S,specularMap:B.specular,specular:b},B.key))}):null,(0,M.jsx)(ft,{children:t})]})});ua.displayName="LiquidGlass";var Ot=I(y(),1);function qt({className:e="",...a}){return(0,Ot.jsx)(ua,{...a,refraction:0,blur:8,tint:"var(--surface)",shadow:!1,className:`phone-glass ${e}`})}var pe=e=>new Intl.NumberFormat("en-US").format(e??0);var v=I(y(),1);function Et({market:e,theme:a,chosenOutcome:t,chosenStake:o=0,onChoose:s,onDetail:l,management:r=!1,children:u}){let i=r?e.phase!=="locked"||e.source!=="plot":!e.canBet,[d,n]=(0,me.useState)(!1),[h,p]=(0,me.useState)(),[S,w]=(0,me.useState)(),b=h??S??t,g=e.outcomes.findIndex(x=>x.id===b),A=r?e.phase==="open"||t?"positive":"neutral":g<0?"neutral":g===0?"positive":"negative",C=e.outcomes.reduce((x,T)=>x+T.points,0),O=x=>new Intl.NumberFormat("en-US",{maximumFractionDigits:1}).format(C?x/C*100:0);return(0,v.jsxs)(qt,{"data-key":e.key,"data-management":r?!0:void 0,"data-market-phase":r?e.phase:void 0,"data-choice-tone":A,"data-chosen-outcome":t,className:`phone-market phone-card-clickable phone-market-${a}`,children:[(0,v.jsxs)("div",{className:"phone-market-top",children:[(0,v.jsxs)("span",{className:"phone-channel",children:[(0,v.jsx)("span",{className:"streamer-avatar",children:e.prediction.channel.slice(0,1).toUpperCase()}),"@",e.prediction.channel]}),e.source==="plot"&&e.shortId&&(0,v.jsxs)("span",{className:"phone-market-code",title:`Chat code: !plot apostar ${e.shortId}, 1`,children:["#",e.shortId]}),(0,v.jsx)("span",{className:"phone-status",children:r?{open:"Bets open",locked:"Awaiting result",resolved:"Resolved",void:"Refunded"}[e.phase]:i?"Closed":(0,v.jsxs)(v.Fragment,{children:[(0,v.jsx)("span",{}),"Open"]})})]}),(0,v.jsx)("h2",{children:r?e.prediction.title:(0,v.jsx)("a",{className:"phone-card-link",href:kt(e.key),onClick:x=>vt(x,l),"aria-label":`Ver detalle: ${e.prediction.title}`,children:e.prediction.title})}),r&&["open","locked"].includes(e.phase)&&(0,v.jsx)(wt,{market:e,selected:t}),a==="ember"&&(0,v.jsxs)("div",{className:"phone-market-meta",children:[(0,v.jsxs)("span",{children:[pe(e.totalPoints)," ",(0,v.jsx)("small",{children:"pts at stake"})]}),(0,v.jsxs)("span",{children:[pe(e.participants)," personas"]})]}),a==="ember"&&(0,v.jsx)("div",{className:"phone-pool-split",role:"img","aria-label":C?`Points distribution: ${e.outcomes.map(x=>`${x.title} ${O(x.points)}%`).join(", ")}`:`No bets: ${e.outcomes.map(x=>x.title).join(" / ")}`,"data-empty":C===0?"true":void 0,children:e.outcomes.map((x,T)=>(0,v.jsx)("span",{className:`phone-pool-share ${T===0?"phone-pool-first":"phone-pool-second"}`,style:{width:`${C?x.points/C*100:0}%`}},x.id))}),a==="jade"&&(0,v.jsx)("div",{className:"phone-jade-odds","aria-hidden":"true",children:e.outcomes.map(x=>(0,v.jsxs)("span",{children:[(0,v.jsxs)("strong",{children:[Math.round(x.share),(0,v.jsx)("small",{children:"%"})]}),x.title]},x.id))}),(0,v.jsx)("div",{className:"phone-outcomes",children:e.outcomes.map((x,T)=>{let D=t===x.id;return(0,v.jsxs)(oa,{className:`phone-outcome${D?" phone-outcome-chosen":""}`,"data-chosen":D?"true":void 0,"aria-label":r&&e.phase==="resolved"?`${e.winnerId===x.id?"Ganadora":"Perdedora"}: ${x.title}`:`${r?"Pick winner:":"Bet on"} ${x.title}`,variant:a==="jade"?"outline":"default",tone:a==="ember"?T===0?"positive":"negative":"neutral",disabled:i,materialWhenDisabled:r&&a==="ember","aria-pressed":t===x.id,onPointerEnter:F=>{F.pointerType==="mouse"&&p(x.id)},onPointerLeave:()=>p(void 0),onFocus:()=>w(x.id),onBlur:()=>w(void 0),onClick:()=>s({market:e,outcome:x.id}),children:[(0,v.jsxs)("span",{className:"phone-outcome-name",children:[x.title,r&&e.phase==="resolved"&&e.winnerId===x.id&&(0,v.jsx)(ie,{size:14,"aria-hidden":"true",style:{display:"inline",marginInlineStart:6}}),D&&o>0&&(0,v.jsxs)("small",{className:"phone-outcome-stake",children:["apostaste ",pe(o)," pts"]})]}),!r&&a!=="jade"&&(0,v.jsxs)("span",{className:"phone-percentage",children:[Math.round(x.share),"%"]}),!r&&a==="jade"&&(0,v.jsx)(ye,{size:16})]},x.id)})}),u,a==="pearl"&&(0,v.jsxs)("button",{className:"phone-market-detail","aria-expanded":d,onClick:()=>n(!d),children:[pe(e.totalPoints)," pts",(0,v.jsx)(Ae,{size:14})]}),d&&(0,v.jsxs)("p",{className:"phone-card-detail",children:[pe(e.participants)," people \xB7 ",pe(e.totalBets)," apuestas"]})]})}function Ht(){let e=new Date().toISOString(),a=(s,l,r,u,i,d=["Yes","No"])=>({key:s,network:"offchain",phase:"open",demo:!0,sourceFresh:!0,canBet:!0,sourceCheckedAt:e,createdAt:e,updatedAt:e,prediction:{id:s,channel:l,title:r,status:"ACTIVE",createdAt:e,predictionWindowSeconds:3600,outcomes:[{id:"yes",title:d[0],color:"BLUE",totalPoints:0,totalUsers:0},{id:"no",title:d[1],color:"PINK",totalPoints:0,totalUsers:0}]},totalPoints:u,totalBets:24,participants:18,outcomes:[{id:"yes",title:d[0],color:"BLUE",points:u*i/100,bets:14,share:i},{id:"no",title:d[1],color:"PINK",points:u*(100-i)/100,bets:10,share:100-i}]}),t=[a("demo-1","ramitapai","Wins the next match?",3200,64),a("demo-2","juansguarnizo","Who wins the duel?",5400,42,["Vitalik","9z"]),a("demo-3","ramitapai","How does the challenge end?",1800,73,["Finishes the speedrun","Falls at the final boss"]),a("demo-4","rivers_gg","Who takes the series?",2500,55,["Team Red","Team Blue"])],o={id:"preview",name:"@plot_user",wallet:"DemoWallet11111111111111111111111111",twitch:null,google:null,balance:9750,startingPoints:1e4,claimable:0,streamerEarnings:0,streamerChannels:[],ledger:[],bets:[{id:"demo-bet",accountId:"preview",marketKey:"demo-1",outcomeId:"yes",amount:250,payout:0,claimed:!1,createdAt:e,title:t[0].prediction.title,channel:"ramitapai",outcome:"Yes",phase:"open"}]};return{markets:t,account:o,followed:["ramitapai","juansguarnizo"]}}var be=I(y(),1);function _t(){let e={...Ht().markets[0],canBet:!1};return(0,be.jsx)("main",{className:"phone-app theme-ember",children:(0,be.jsxs)("div",{className:"phone-content",children:[(0,be.jsx)("p",{children:"Ejemplo \xB7 Sin transacciones"}),(0,be.jsx)(Et,{market:e,theme:"ember",onDetail:()=>{},onChoose:()=>{}})]})})}var zt=I(y(),1);(0,Gt.createRoot)(document.getElementById("shared-market-root")).render((0,zt.jsx)(_t,{}));
/*! Bundled license information:

lucide-react/dist/esm/shared/src/utils/toKebabCase.mjs:
lucide-react/dist/esm/shared/src/utils/toLucideIconData.mjs:
lucide-react/dist/esm/shared/src/utils/toCamelCase.mjs:
lucide-react/dist/esm/shared/src/utils/toPascalCase.mjs:
lucide-react/dist/esm/shared/src/utils/mergeClasses.mjs:
lucide-react/dist/esm/shared/src/build/defaultAttributes.mjs:
lucide-react/dist/esm/shared/src/build/buildLucideIconNode.mjs:
lucide-react/dist/esm/shared/src/build/buildLucideIconForReact.mjs:
lucide-react/dist/esm/shared/src/utils/hasA11yProp.mjs:
lucide-react/dist/esm/context.mjs:
lucide-react/dist/esm/Icon.mjs:
lucide-react/dist/esm/createLucideIcon.mjs:
lucide-react/dist/esm/icons/arrow-up-right.mjs:
lucide-react/dist/esm/icons/check.mjs:
lucide-react/dist/esm/icons/chevron-down.mjs:
lucide-react/dist/esm/icons/clock-3.mjs:
lucide-react/dist/esm/icons/radio.mjs:
lucide-react/dist/esm/icons/rotate-ccw.mjs:
lucide-react/dist/esm/icons/x.mjs:
lucide-react/dist/esm/lucide-react.mjs:
  (**
   * @license lucide-react v1.61.0 - ISC
   *
   * This source code is licensed under the ISC license.
   * See the LICENSE file in the root directory of this source tree.
   *)
*/
