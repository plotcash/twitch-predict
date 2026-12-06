/** One request launched by the entry before the app code loads; `path` includes the query. */
export type StartupRead={path:string;token:string|null;response:Promise<Response>};
export type PlotStartup={reads:StartupRead[];crossmintSession:boolean};
declare global{var plotStartup:PlotStartup|undefined;}
export {};
