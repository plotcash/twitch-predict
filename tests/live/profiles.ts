import {homedir} from 'node:os';
import {join} from 'node:path';
// Without a CDP URL each role uses its own persistent Playwright profile; sign in once with `npm run test:live:login`.
export const profileDir=(role:'streamer'|'viewer')=>join(process.env.PLOT_LIVE_PROFILES??join(homedir(),'.plot-live'),role);
