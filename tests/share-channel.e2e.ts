import {test,expect} from '@playwright/test';


test('OBS QR points directly to the app',async({page})=>{
 await page.goto('/overlay/twitch/shared_streamer');
 const value=await page.locator('.streamer-qr canvas').evaluate((canvas:HTMLCanvasElement)=>canvas.toDataURL());
 const {PNG}=await import('pngjs');const {default:jsQR}=await import('jsqr');
 const png=PNG.sync.read(Buffer.from(value.split(',')[1],'base64'));
 expect(jsQR.default(new Uint8ClampedArray(png.data),png.width,png.height)?.data).toBe(`${new URL(page.url()).origin}/app?channel=shared_streamer#markets`);
});

