import {z} from 'zod';

/**
 * Every product event Plot records, and every property each one may carry. Schemas are strict: an email, a wallet,
 * a token, a URL or an error text has no field to travel in. The browser imports only the types.
 */
const channel=z.string().regex(/^[a-z0-9_]{1,40}$/);
const marketId=z.string().regex(/^[\w:-]{1,260}$/);
const plotAmount=z.number().nonnegative().finite();
const loginMethod=z.enum(['phantom','crossmint','google','twitch']);
// card: USDC bought by card on its own (Byte); usdc and sol pay for PLOT packages.
const purchaseMethod=z.enum(['usdc','sol','card']);
const purchasePackage=z.enum(['plot-1000','plot-3000','plot-5000','usdc-5','usdc-10','usdc-20','usdc-50']);

/** What the viewer tried to do. Sent by the browser, so nothing here proves that money or points moved. */
export const intentSchemas={
 landing_viewed:z.object({}).strict(),
 app_opened:z.object({entry:z.enum(['shared_channel','direct']),channel:channel.optional(),signed_in:z.boolean()}).strict(),
 signed_in:z.object({method:loginMethod}).strict(),
 bet_sheet_opened:z.object({market_id:marketId,channel:channel.optional()}).strict(),
 bet_confirm_tapped:z.object({market_id:marketId,channel:channel.optional(),amount_plot:plotAmount}).strict(),
 purchase_started:z.object({package:purchasePackage,method:purchaseMethod}).strict(),
 card_checkout_opened:z.object({package:purchasePackage}).strict(),
 action_failed:z.object({
  action:z.enum(['login','bet','purchase']),
  stage:z.enum(['start','prepare','sign','confirm']),
  code:z.enum(['canceled','network','rejected','unavailable','expired','other']),
 }).strict(),
};

/** What the server verified by itself. */
type MarketFact={market_id?:string;channel?:string};
export type FactEvents={
 waitlist_joined:Record<string,never>;
 account_created:{method:z.infer<typeof loginMethod>};
 bet_placed:MarketFact&{option:number;amount_plot:number;wallet_kind:'managed'|'phantom'};
 points_purchased:{amount_plot:number;currency:'USDC'|'SOL'};
 market_created:MarketFact&{origin:'streamer'|'lol'};
 /** Byte may or may not have created the market: the operator has to resolve it. */
 market_create_ambiguous:MarketFact;
 market_settled:MarketFact&{result:'resolved'|'canceled'|'never_created'};
 /** Nothing is owed any more. `attempts` counts the earlier rounds that left something unpaid. */
 market_paid_out:MarketFact&{attempts:number};
 /** Byte did not record a verified bounty: the operator refunds it by hand. */
 incentive_rejected:MarketFact;
};

export type IntentEvent=keyof typeof intentSchemas;
export type IntentProperties<Name extends IntentEvent>=z.infer<(typeof intentSchemas)[Name]>;

/** Prefixed so that it can never be mistaken for, or merged into, an account id. */
export const anonymousIdSchema=z.string().regex(/^anon-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const envelope=z.object({anonymousId:anonymousIdSchema,event:z.enum(Object.keys(intentSchemas) as [IntentEvent,...IntentEvent[]]),properties:z.unknown()}).strict();
export function parseIntentEvent(body:unknown){
 const input=envelope.parse(body);
 return {anonymousId:input.anonymousId,event:input.event,properties:intentSchemas[input.event].parse(input.properties)};
}
