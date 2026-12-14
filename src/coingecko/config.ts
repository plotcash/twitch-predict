export type CoinGeckoPlan = 'demo' | 'pro' | 'public';

export type CoinGeckoConfig = {
  apiKey: string | undefined;
  plan: CoinGeckoPlan;
  baseUrl: string;
  /** The header that carries the key; `null` on the keyless public API. */
  keyHeader: 'x-cg-demo-api-key' | 'x-cg-pro-api-key' | null;
  /** Where `/onchain/...` endpoints go instead of `baseUrl` (minus the `/onchain` prefix), when set. */
  onchainBaseUrl?: string;
  rpm: number;
};

export const DEFAULT_RPM = 30;
/** The keyless public API shares its limit with every anonymous caller, so it gets a conservative default. */
export const DEFAULT_PUBLIC_RPM = 10;

const PLANS = {
  demo: { baseUrl: 'https://api.coingecko.com/api/v3', keyHeader: 'x-cg-demo-api-key' },
  pro: { baseUrl: 'https://pro-api.coingecko.com/api/v3', keyHeader: 'x-cg-pro-api-key' },
  // CoinGecko's /onchain endpoints answer 401 without a key; GeckoTerminal (CoinGecko's on-chain API) serves the same bodies keyless.
  public: { baseUrl: 'https://api.coingecko.com/api/v3', keyHeader: null, onchainBaseUrl: 'https://api.geckoterminal.com/api/v2' },
} as const;

/**
 * `COINGECKO_API_PLAN` is `demo` or `pro` (the Analyst key is `pro`), both with `COINGECKO_API_KEY`; anything
 * else means `demo`. `public` uses the keyless public API (no key header, even if a key is set) until a key
 * exists. With neither a key nor `public` every call reports `not_configured`.
 */
export function coingeckoConfig(env: NodeJS.ProcessEnv): CoinGeckoConfig {
  const name = env.COINGECKO_API_PLAN?.trim().toLowerCase();
  const plan: CoinGeckoPlan = name === 'pro' ? 'pro' : name === 'public' ? 'public' : 'demo';
  const rpm = Number(env.COINGECKO_RPM);
  return {
    apiKey: plan === 'public' ? undefined : env.COINGECKO_API_KEY?.trim() || undefined,
    plan,
    ...PLANS[plan],
    rpm: Number.isInteger(rpm) && rpm > 0 ? rpm : plan === 'public' ? DEFAULT_PUBLIC_RPM : DEFAULT_RPM,
  };
}
