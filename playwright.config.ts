import { defineConfig } from '@playwright/test';
const baseURL=process.env.APP_URL??'http://twitch-predict.localhost:1358';
export default defineConfig({testDir:'tests',testMatch:'*.e2e.ts',timeout:60000,workers:1,reporter:'list',use:{baseURL,screenshot:'only-on-failure'},webServer:process.env.APP_URL?undefined:{command:'tsx scripts/e2e-server.ts',url:`${baseURL}/api/health`,reuseExistingServer:false,timeout:30000,gracefulShutdown:{signal:'SIGTERM',timeout:5000}}});
