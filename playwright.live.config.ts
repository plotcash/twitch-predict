import {defineConfig} from '@playwright/test';
// Live suite: drives real, signed-in browsers against a deployed Plot (default https://plot.cash).
// It spends devnet PLOT and sponsor rent, so it never runs in `npm run test:e2e`. See tests/live/README.md.
// actionTimeout: an action on an element that vanished (a Crossmint dialog closing) fails in 30 s instead of holding the whole test.
export default defineConfig({testDir:'tests/live',testMatch:'*.live.ts',timeout:15*60_000,workers:1,retries:0,reporter:[['list'],['json',{outputFile:'test-results/plot-live.json'}]],use:{screenshot:'off',trace:'off',actionTimeout:30_000}});
