import test from 'node:test';
import assert from 'node:assert/strict';
import { validIceServers, fetchIceServers, buildIceServers, FALLBACK_ICE, createCode, redeemCode, looksLikeCode, formatCode } from '../src/network.ts';

const reply = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

test('accepts Cloudflare-shaped ICE servers and rejects junk', () => {
  const good = [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u', credential: 'c' }];
  assert.equal(validIceServers(good)?.length, 2);
  assert.equal(validIceServers([{ urls: ['http://evil'] }]), null);
  assert.equal(validIceServers([]), null);
  assert.equal(validIceServers('x'), null);
});
test('falls back when the Worker fails', async () => {
  assert.equal(await fetchIceServers('https://x', reply({}, false)), null);
  assert.equal(await fetchIceServers('https://x', (async () => { throw new Error('offline'); }) as unknown as typeof fetch), null);
  assert.deepEqual(buildIceServers(null), FALLBACK_ICE);
});
test('a custom TURN server is added after the fetched ones', () => {
  const s = buildIceServers([{ urls: 'stun:a:1' }], { turn: 'turns:t:5349', username: 'u', credential: 'c' });
  assert.equal(s.length, 2); assert.equal(s[1].urls, 'turns:t:5349');
});
test('codes round trip through the service', async () => {
  assert.deepEqual(await createCode({ peer: 'p', token: 'a'.repeat(64) }, 'https://x', reply({ code: '123456', expiresIn: 600 })), { code: '123456', expiresIn: 600 });
  assert.deepEqual(await redeemCode('123456', 'https://x', reply({ peer: 'p', token: 't' })), { peer: 'p', token: 't' });
  assert.deepEqual(await redeemCode('000000', 'https://x', reply({ error: 'That code is not valid or has expired' }, false)), { error: 'That code is not valid or has expired' });
});

test('recognises and formats codes', () => {
  assert.ok(looksLikeCode('482913')); assert.ok(looksLikeCode(' 482 913 ')); assert.ok(looksLikeCode('482-913'));
  assert.ok(!looksLikeCode('https://x/#call=a&key=b')); assert.ok(!looksLikeCode('12345')); assert.ok(!looksLikeCode('48291a'));
  assert.equal(formatCode('482913'), '482 913');
});
