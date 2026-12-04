import {randomUUID} from 'node:crypto';
import {z} from 'zod';

const answer=z.object({
 name:z.string().trim().min(3).max(40).nullable(),
 surface:z.enum(['profile','local_account','health_bar','unknown']),
 chat:z.string().trim().min(1).max(220).nullish(),
 evidence:z.string().trim().min(1).max(220).nullable(),
});
const prompt='Leé el nombre de la cuenta local de League of Legends. Puede estar en el perfil, menú de cuenta o sobre la barra de vida del campeón que controla el jugador. Para atribuir un nombre sobre la barra, cruzá el personaje con el retrato, habilidades, nivel y colores del HUD inferior; ignorá aliados y rivales. Si en el chat NATIVO del juego aparece el mismo nombre seguido de su campeón (por ejemplo un ping), devolvé ese texto en chat; ignorá el chat de Twitch y overlays. El chat solo no identifica al jugador local. No hace falta el #TAG. Si no se puede atribuir un nombre, name y evidence deben ser null y surface "unknown". Respondé solo JSON conciso con name, surface ("profile", "local_account", "health_bar" o "unknown"), evidence (qué texto y dónde) y chat (texto o null).';

export class RiotNameVision {
 constructor(private readonly apiKey:string,private readonly transport:typeof fetch=fetch){}
 async read(imageDataUrl:string,signal?:AbortSignal):Promise<{name:string;evidence:string;chat?:string}|null>{
  const jpeg=imageDataUrl.match(/^data:image\/jpeg;base64,([a-zA-Z0-9+/=]+)$/)?.[1];
  if(!jpeg)return null;
  const timeout=AbortSignal.timeout(12_000);
  const response=await this.transport('https://opencode.ai/inference/go/anthropic/v1/messages',{
   method:'POST',
   headers:{authorization:`Bearer ${this.apiKey}`,'content-type':'application/json','anthropic-version':'2023-06-01',
    'user-agent':'plot-codex-vision-eval/1.0','x-opencode-session':`plot-vision-eval-${randomUUID()}`},
   body:JSON.stringify({model:'qwen3.8-flash',max_tokens:850,thinking:{type:'disabled'},messages:[{role:'user',content:[
    {type:'text',text:prompt},{type:'image',source:{type:'base64',media_type:'image/jpeg',data:jpeg}},
   ]}]}),
   signal:signal?AbortSignal.any([signal,timeout]):timeout,
  });
  if(!response.ok)throw new Error('El lector de nombres no está disponible.');
  const message=await response.json() as {content?:{type:string;text?:string}[]};
  const text=message.content?.filter(part=>part.type==='text').map(part=>part.text??'').join('').trim();
  try{
   const value=answer.parse(JSON.parse(text?.replace(/^```(?:json)?\s*|\s*```$/gi,'')??'null'));
   if(value.surface==='unknown'||!value.name||!value.evidence)return null;
   const name=value.name.split('#',1)[0].trim();
   const surfaceEvidence={
    health_bar:'Sobre la barra de vida del jugador.',
    profile:'En la tarjeta de perfil.',
    local_account:'En el menú de la cuenta.',
   }[value.surface];
   return name.length>=3?{
    name,evidence:surfaceEvidence,
    ...(value.chat&&value.chat.toLowerCase().includes(name.toLowerCase())?{chat:value.chat}:{}),
   }:null;
  }catch{return null;}
 }
}
