import {homedir} from 'node:os';
import {join} from 'node:path';
// Without a CDP URL each role uses its own persistent Playwright profile, which the suite signs in with the role's email (tests/live/accounts.ts).
// `counter` is a second Plot viewer account: the Byte flow's counterparty, betting on No from its own managed wallet.
export type LiveRole='streamer'|'viewer'|'counter';
export const profileDir=(role:LiveRole)=>join(process.env.PLOT_LIVE_PROFILES??join(homedir(),'.plot-live'),role);
