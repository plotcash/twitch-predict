// Único lugar con límites. Bajalos en la PR que mejora; subirlos requiere motivo en la PR. Ver docs/performance.md
export type AssetKind='script'|'stylesheet'|'font'|'image';
export const assetKinds:readonly AssetKind[]=['script','stylesheet','font','image'];
export type LoadBudget={requests:number;bytes:Record<AssetKind,number>};
export type Scenario='landingAnon'|'landingSession'|'appAnon'|'appSession';
const kb=(n:number)=>n*1024;
export const perfBudget={
  load:{
    landingAnon:{requests:10,bytes:{script:kb(259),stylesheet:kb(81),font:kb(43),image:kb(34)}},
    landingSession:{requests:10,bytes:{script:kb(259),stylesheet:kb(81),font:kb(43),image:kb(34)}},
    appAnon:{requests:24,bytes:{script:kb(308),stylesheet:kb(145),font:kb(43),image:kb(61)}},
    appSession:{requests:42,bytes:{script:kb(674),stylesheet:kb(145),font:kb(43),image:kb(18)}},
  } satisfies Record<Scenario,LoadBudget>,
  /** Requests a /api/** de /app con sesión en [0, 30 s) de reloj virtual (carga + polling). */
  appSessionApiFirst30s:13,
} as const;
