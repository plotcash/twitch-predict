import {test,expect} from '@playwright/test';

test('shared PLOT market reads API without rounding u64 stakes or enabling unavailable operations',async({page})=>{
 await page.route('**/api/plot/v1/markets',route=>route.fulfill({json:{markets:[{id:'channel:prediction',broadcasterId:'channel',predictionId:'prediction',marketIdentity:'a'.repeat(64),title:'¿Gana?',options:[{id:'yes',label:'Sí',optionIndex:0,stake:'9007199254740993'},{id:'no',label:'No',optionIndex:1,stake:'7'}],twitchStatus:'open',chainStatus:'open',winnerId:null,treasuryBps:200,streamerBps:200,streamerFee:null,treasuryFee:null,closesAt:'2030-01-01T00:00:00Z',timeoutAt:'2030-01-02T00:00:00Z'}]}}));
 await page.goto('/plot-markets.html');
 const card=page.locator('.phone-market');await expect(card).toContainText('¿Gana?');await expect(card).toContainText('9.007.199.254.741.000');await expect(card).toContainText('PLOT en juego');await expect(card.getByRole('button',{name:/Sí/})).toBeDisabled();
});
