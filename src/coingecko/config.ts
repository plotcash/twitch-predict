export type CoinGeckoPlan = 'demo' | 'pro';

export type CoinGeckoConfig = {
  apiKey: string | undefined;
  plan: CoinGeckoPlan;
  baseUrl: string;
  keyHeader: 'x-cg-demo-api-key' | 'x-cg-pro-api-key';
  rpm: number;
};

export const DEFAULT_RPM = 30;

const PLANS = {
  demo: { baseUrl: 'https://api.coingecko.com/api/v3', keyHeader: 'x-cg-demo-api-key' },
  pro: { baseUrl: 'https://pro-api.coingecko.com/api/v3', keyHeader: 'x-cg-pro-api-key' },
} as const;

/** `COINGECKO_API_PLAN` is `demo` or `pro` (the Analyst key is `pro`); anything else means `demo`. */
export function coingeckoConfig(env: NodeJS.ProcessEnv): CoinGeckoConfig {
  const plan: CoinGeckoPlan = env.COINGECKO_API_PLAN?.trim().toLowerCase() === 'pro' ? 'pro' : 'demo';
  const rpm = Number(env.COINGECKO_RPM);
  return {
    apiKey: env.COINGECKO_API_KEY?.trim() || undefined,
    plan,
    ...PLANS[plan],
    rpm: Number.isInteger(rpm) && rpm > 0 ? rpm : DEFAULT_RPM,
  };
}
