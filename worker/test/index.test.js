import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { isInvite, normalizeCode, allowedOrigin, Codes } from '../src/index.js';

const TOKEN = 'a'.repeat(64);
const store = () => { const m = new Map(); let alarm = 0; return { get: async k => m.get(k), put: async (k, v) => void m.set(k, v), delete: async k => void m.delete(k), list: async () => m, setAlarm: async t => void (alarm = t) }; };
const call = (o, action, body) => o.fetch(new Request('https://codes/' + action, { method: 'POST', body: JSON.stringify(body) }));

test('validators', () => {
  assert.ok(isInvite({ peer: 'abc-123_X', token: TOKEN }));
  assert.ok(!isInvite({ peer: 'bad peer', token: TOKEN }));
  assert.ok(!isInvite({ peer: 'abc', token: 'short' }));
  assert.equal(normalizeCode('482 913'), '482913');
  assert.equal(normalizeCode('482-913'), '482913');
  assert.equal(normalizeCode('12345'), null);
  assert.equal(allowedOrigin('https://nomsams.github.io', 'https://a.com, https://nomsams.github.io'), 'https://nomsams.github.io');
  assert.equal(allowedOrigin('https://evil.com', 'https://a.com'), null);
  assert.equal(allowedOrigin(null, 'https://a.com'), null);
});

test('a code works once and carries the invitation', async () => {
  const o = new Codes({ storage: store() });
  const made = await (await call(o, 'create', { peer: 'p1', token: TOKEN, ip: '1.1.1.1' })).json();
  assert.match(made.code, /^\d{6}$/);
  const got = await (await call(o, 'redeem', { code: made.code.slice(0, 3) + ' ' + made.code.slice(3), ip: '2.2.2.2' })).json();
  assert.deepEqual(got, { peer: 'p1', token: TOKEN });
  const again = await call(o, 'redeem', { code: made.code, ip: '2.2.2.2' });
  assert.equal(again.status, 404);
});

test('an expired code is refused', async () => {
  const s = store(); const o = new Codes({ storage: s });
  s.put('123456', { peer: 'p', token: TOKEN, expires: Date.now() - 1 });
  assert.equal((await call(o, 'redeem', { code: '123456', ip: '3.3.3.3' })).status, 404);
});

test('guessing is rate limited', async () => {
  const o = new Codes({ storage: store() });
  let last;
  for (let i = 0; i < 8; i++) last = await call(o, 'redeem', { code: '000000', ip: '4.4.4.4' });
  assert.equal(last.status, 429);
});

test('rejects bad invitations and unknown origins', async () => {
  const o = new Codes({ storage: store() });
  assert.equal((await call(o, 'create', { peer: 'x y', token: TOKEN, ip: '5.5.5.5' })).status, 400);
  const env = { ALLOWED_ORIGINS: 'https://ok.example' };
  assert.equal((await worker.fetch(new Request('https://w/ice', { headers: { Origin: 'https://evil.example' } }), env)).status, 403);
  assert.equal((await worker.fetch(new Request('https://w/ice'), env)).status, 403);
  const pre = await worker.fetch(new Request('https://w/ice', { method: 'OPTIONS', headers: { Origin: 'https://ok.example' } }), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), 'https://ok.example');
});
