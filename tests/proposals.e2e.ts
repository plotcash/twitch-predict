import {test,expect} from '@playwright/test';

// Real mounted proposals router: an anonymous submit is rejected by the router itself, not the bridge 401.
test('anonymous submit is explicitly rejected (real mounted router, not the bridge 401)',async({request})=>{
  const response=await request.post('/api/proposals/channels/fixture_streamer',
    {data:{title:'¿Gana el equipo rojo?',options:['Sí','No'],intentId:'e2e-anon-000001'}});
  expect(response.status()).toBe(403);
  const body=await response.json();
  expect(String(body.error)).toMatch(/Iniciá sesión/i);
});
