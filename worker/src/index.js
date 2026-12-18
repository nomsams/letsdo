// Near connect Worker: hands out short-lived Cloudflare TURN credentials and short, single-use call codes.
// It never sees call media, and a code only maps to the same peer id + secret that an invitation link carries.

const TTL_ICE = 86400;            // seconds a TURN credential lives (Cloudflare allows up to about 48 h)
const TTL_CODE_MS = 10 * 60_000;  // a call code is valid for ten minutes and works once
const MAX_BODY = 1024;

export function isInvite(v) {
  return !!v && typeof v === 'object'
    && typeof v.peer === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(v.peer)
    && typeof v.token === 'string' && /^[a-f0-9]{64}$/.test(v.token);
}
export function normalizeCode(v) {
  const s = String(v ?? '').replace(/[\s-]/g, '');
  return /^\d{6}$/.test(s) ? s : null;
}
export function allowedOrigin(origin, list) {
  if (!origin) return null;
  return String(list || '').split(',').map(s => s.trim()).filter(Boolean).includes(origin) ? origin : null;
}

function cors(origin) {
  return origin ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } : { Vary: 'Origin' };
}
function json(data, status, origin) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...cors(origin) } });
}

async function iceServers(env) {
  if (!env.TURN_KEY_ID || !env.TURN_API_TOKEN) throw new Error('TURN is not configured');
  const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: TTL_ICE })
  });
  if (!r.ok) throw new Error(`Cloudflare answered ${r.status}`);
  const body = await r.json();
  if (!Array.isArray(body.iceServers)) throw new Error('Unexpected answer from Cloudflare');
  return body.iceServers;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = allowedOrigin(request.headers.get('Origin'), env.ALLOWED_ORIGINS);
    if (request.method === 'OPTIONS') return new Response(null, { status: origin ? 204 : 403, headers: cors(origin) });
    if (url.pathname === '/') return new Response('Near connect: TURN credentials and call codes.\n', { headers: { 'Content-Type': 'text/plain' } });
    // Browsers always send Origin on cross-origin fetches; refuse the ones we do not know.
    if (!origin) return json({ error: 'Origin not allowed' }, 403, null);

    try {
      if (url.pathname === '/ice' && request.method === 'GET') return json({ iceServers: await iceServers(env), ttl: TTL_ICE }, 200, origin);

      if (url.pathname === '/codes' || url.pathname === '/codes/redeem') {
        if (request.method !== 'POST') return json({ error: 'Use POST' }, 405, origin);
        const text = await request.text();
        if (text.length > MAX_BODY) return json({ error: 'Too large' }, 413, origin);
        let body; try { body = JSON.parse(text); } catch { return json({ error: 'Invalid JSON' }, 400, origin); }
        const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
        const stub = env.CODES.get(env.CODES.idFromName('global'));
        const res = await stub.fetch('https://codes/' + (url.pathname === '/codes' ? 'create' : 'redeem'), { method: 'POST', body: JSON.stringify({ ...body, ip }) });
        return json(await res.json(), res.status, origin);
      }
      return json({ error: 'Not found' }, 404, origin);
    } catch (e) {
      return json({ error: 'Service unavailable' }, 502, origin);
    }
  }
};

// One Durable Object holds every active code, so a code made in one place can be redeemed anywhere at once.
export class Codes {
  constructor(state) { this.state = state; this.hits = new Map(); }

  limited(ip, kind, max, windowMs) {
    const now = Date.now(), key = kind + ':' + ip;
    const list = (this.hits.get(key) || []).filter(t => now - t < windowMs);
    if (list.length >= max) { this.hits.set(key, list); return true; }
    list.push(now); this.hits.set(key, list);
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (!v.some(t => now - t < windowMs)) this.hits.delete(k);
    return false;
  }

  async fetch(request) {
    const action = new URL(request.url).pathname.slice(1);
    const body = await request.json();
    const ip = String(body.ip || 'unknown');
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

    if (action === 'create') {
      if (!isInvite(body)) return reply({ error: 'Invalid invitation' }, 400);
      if (this.limited(ip, 'create', 20, 10 * 60_000)) return reply({ error: 'Too many codes, try again later' }, 429);
      for (let i = 0; i < 8; i++) {
        const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
        const existing = await this.state.storage.get(code);
        if (existing && existing.expires > Date.now()) continue;
        const expires = Date.now() + TTL_CODE_MS;
        await this.state.storage.put(code, { peer: body.peer, token: body.token, expires });
        await this.state.storage.setAlarm(Date.now() + TTL_CODE_MS + 1000);
        return reply({ code, expiresIn: TTL_CODE_MS / 1000 });
      }
      return reply({ error: 'Try again' }, 503);
    }

    if (action === 'redeem') {
      const code = normalizeCode(body.code);
      if (!code) return reply({ error: 'Enter the six-digit code' }, 400);
      // Guessing is the only attack on a six-digit code: a few tries per address per minute, and a global brake.
      if (this.limited(ip, 'redeem', 6, 60_000) || this.limited('all', 'redeem', 120, 60_000)) return reply({ error: 'Too many attempts, wait a minute' }, 429);
      const found = await this.state.storage.get(code);
      if (!found || found.expires <= Date.now()) return reply({ error: 'That code is not valid or has expired' }, 404);
      await this.state.storage.delete(code);   // single use
      return reply({ peer: found.peer, token: found.token });
    }
    return reply({ error: 'Not found' }, 404);
  }

  async alarm() {
    const now = Date.now(); let next = 0;
    for (const [k, v] of await this.state.storage.list()) {
      if (v.expires <= now) await this.state.storage.delete(k); else next = Math.max(next, v.expires);
    }
    if (next) await this.state.storage.setAlarm(next + 1000);
  }
}
