import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {cloudConfig} from '../src/cloud/config.js';
test('HTTP auth origin is limited to explicit test networks and loopback',()=>{
 const env={DATABASE_URL:'postgresql://localhost/test',AUTH_ORIGIN:'http://127.0.0.1:18080',PLOT_E2E_LOCAL_ORIGIN:'true',PLOT_TEST_NETWORK:'devnet'};
 assert.equal(cloudConfig(env).origin,env.AUTH_ORIGIN);
 assert.throws(()=>cloudConfig({...env,PLOT_E2E_LOCAL_ORIGIN:'false'}));
 assert.throws(()=>cloudConfig({...env,PLOT_TEST_NETWORK:'mainnet'}));
 assert.throws(()=>cloudConfig({...env,AUTH_ORIGIN:'http://example.com'}));
});
test('ALLOWED_ORIGINS validates multiple canonical HTTPS origins and DIRECT_DATABASE_URL',()=>{
 const env={
  DATABASE_URL:'postgresql://postgres.ref:secret@aws-0-sa-east-1.pooler.supabase.com:6543/postgres',
  DIRECT_DATABASE_URL:'postgresql://postgres.ref:secret@aws-0-sa-east-1.pooler.supabase.com:5432/postgres',
  AUTH_ORIGIN:'https://plot.cash',
  ALLOWED_ORIGINS:'https://plot.ram4.dev, https://plot.cash',
 };
 const cfg=cloudConfig(env);
 assert.equal(cfg.origin,'https://plot.cash');
 assert.deepEqual(cfg.origins,['https://plot.cash','https://plot.ram4.dev']);
 assert.equal(cfg.directDatabase,env.DIRECT_DATABASE_URL);
 assert.throws(()=>cloudConfig({...env,ALLOWED_ORIGINS:'http://plot.ram4.dev'}));
 assert.throws(()=>cloudConfig({...env,DIRECT_DATABASE_URL:'https://not-postgres.example'}));
});
test('TWITCH_BOT_WEBHOOK_ORIGIN is optional and must be a canonical HTTPS origin',()=>{
 const env={DATABASE_URL:'postgresql://localhost/test',AUTH_ORIGIN:'https://preview.example:8443'};
 assert.equal(cloudConfig(env).botWebhookOrigin,undefined);
 assert.equal(cloudConfig({...env,TWITCH_BOT_WEBHOOK_ORIGIN:' '}).botWebhookOrigin,undefined);
 assert.equal(cloudConfig({...env,TWITCH_BOT_WEBHOOK_ORIGIN:'https://relay.example'}).botWebhookOrigin,'https://relay.example');
 assert.throws(()=>cloudConfig({...env,TWITCH_BOT_WEBHOOK_ORIGIN:'http://relay.example'}));
 assert.throws(()=>cloudConfig({...env,TWITCH_BOT_WEBHOOK_ORIGIN:'https://relay.example/hook'}));
});
