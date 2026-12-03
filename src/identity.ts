export type TwitchIdentity={id:string;login:string;displayName:string;linkedAt:string};
export type GoogleIdentity={id:string;email?:string;displayName:string;linkedAt:string};
export type AccountProfile={id:string;name:string;wallet:string|null;twitch:TwitchIdentity|null;google:GoogleIdentity|null;isStreamer:boolean;streamerChannels:string[];hasChannelMarketHistory?:boolean};
export class SessionError extends Error {}
export function hasIdentity(account:{wallet?:string|null;twitch?:{id:string}|null;google?:{id:string}|null}|null|undefined){return !!(account?.wallet||account?.twitch?.id||account?.google?.id);}
export interface IdentityStore {
 me(token:string):Promise<AccountProfile>;
 walletLogin(wallet:string,preferredToken?:string):Promise<{token:string;account:AccountProfile}>;
 loginWithTwitch(identity:TwitchIdentity):Promise<{token:string;account:AccountProfile;created:boolean}>;
 loginWithGoogle(identity:GoogleIdentity):Promise<{token:string;account:AccountProfile;created:boolean}>;
 linkTwitch(token:string,identity:TwitchIdentity):Promise<{twitch:TwitchIdentity;channel:string}>;
 linkGoogle(token:string,identity:GoogleIdentity):Promise<{google:GoogleIdentity}>;
}
