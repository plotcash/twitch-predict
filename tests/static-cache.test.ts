import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {HASHED_ASSET_PATTERN,IMMUTABLE,REVALIDATE,staticCacheControl} from '../src/cloud/static-cache.js';

const caddyfile=await readFile(new URL('../deploy/Caddyfile',import.meta.url),'utf8');

test('staticCacheControl classifies paths',()=>{
 for(const path of ['/fonts/inter.3f2a9c0d1b4e.woff2','/points-ui.3f2a9c0d1b4e.css','/brand/plot-wordmark-525.0123456789ab.webp','/chunks/crossmint-runtime-ABCDEFGH.js','/chunks/a-b-12345678.js'])assert.equal(staticCacheControl(path),IMMUTABLE,path);
 for(const path of ['/','/app','/landing.js','/mobile-app.js','/fonts/inter.woff2','/brand/plot-logo.webp','/release.json','/privacy.html','/points-ui.css','/chunks/x.js','/chunks/x-abcdefgh.js','/chunks/x-ABCDEFG.js','/fonts/inter.3F2A9C0D1B4E.woff2','/fonts/inter.3f2a9c0d1b4.woff2','/fonts/inter.3f2a9c0d1b4e'])assert.equal(staticCacheControl(path),REVALIDATE,path);
 assert.equal(IMMUTABLE,'public, max-age=31536000, immutable');
 assert.equal(REVALIDATE,'public, max-age=0, must-revalidate, s-maxage=60');
});

test('the Caddyfile carries the same pattern and policies',()=>{
 const pattern=HASHED_ASSET_PATTERN; // the Caddyfile writes the same characters
 assert.match(caddyfile,new RegExp(`@hashed path_regexp ${pattern.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\n`));
 assert.match(caddyfile,new RegExp(`not path_regexp ${pattern.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\n`));
 assert.ok(caddyfile.includes(`Cache-Control "${IMMUTABLE}"`));
 assert.ok(caddyfile.includes(`header @revalidate Cache-Control "${REVALIDATE}"`));
 assert.ok(caddyfile.includes('match status 2xx 304'));
 assert.ok(caddyfile.includes('not path /api/* /auth/* /live /waitlist /downloads/*'));
 assert.ok(caddyfile.includes('header /downloads/* Cache-Control no-store'));
 assert.match(caddyfile,/handle_errors \{\n\s+@hashedMiss path_regexp [^\n]+\n\s+handle @hashedMiss \{\n\s+header Cache-Control no-store\n/);
 // The Caddy regexp and the JS one must classify the same way.
 assert.equal(new RegExp(pattern).test('/chunks/a-ABCDEFGH.js'),true);
});

test('security headers in the Caddyfile stay pinned and allow Twitch avatars in img-src',()=>{
 // sha256 of these lines in deploy/Caddyfile: any change to a security header has to be deliberate.
 const lines=caddyfile.split('\n').filter(line=>/X-Content-Type-Options|Referrer-Policy|Permissions-Policy|Content-Security-Policy/.test(line)).map(line=>line.trim());
 assert.equal(lines.length,6);
 assert.equal(createHash('sha256').update(lines.join('\n')+'\n').digest('hex'),'42c79a4b4a21bc64ebd8928b0bf756b6a39da92a345e3fb33b380f43dc614a6f');
 const regular=lines.find(line=>line.startsWith('header @regular Content-Security-Policy'));
 assert.ok(regular?.includes("img-src 'self' data: https://static-cdn.jtvnw.net "));
 assert.ok(!regular!.replace(/img-src [^;]+/, '').includes('static-cdn.jtvnw.net'));
});

test('the Caddyfile has no encode',()=>{
 assert.doesNotMatch(caddyfile,/^\s*encode\b/m);
});
