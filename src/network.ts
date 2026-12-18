// Connection helpers: where Near gets its STUN/TURN servers, and short call codes.
export const CONNECT_URL = 'https://near-connect.near-connect-worker.workers.dev';
export const FALLBACK_ICE: RTCIceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];
export const ICE_REFRESH_MS = 12 * 3600_000;   // the Worker issues credentials valid for 24 h

type Fetch = typeof fetch;

export function validIceServers(value: unknown): RTCIceServer[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 8) return null;
  const out: RTCIceServer[] = [];
  for (const s of value) {
    const urls = Array.isArray(s?.urls) ? s.urls : typeof s?.urls === 'string' ? [s.urls] : null;
    if (!urls || !urls.length || urls.length > 12 || !urls.every((u: unknown) => typeof u === 'string' && /^(stun|turn|turns):[^\s]{1,200}$/.test(u))) return null;
    const server: RTCIceServer = { urls: urls.length === 1 ? urls[0] : urls };
    if (typeof s.username === 'string' && typeof s.credential === 'string' && s.username.length < 300 && s.credential.length < 300) { server.username = s.username; server.credential = s.credential; }
    out.push(server);
  }
  return out;
}

export async function fetchIceServers(base = CONNECT_URL, doFetch: Fetch = fetch, timeoutMs = 2500): Promise<RTCIceServer[] | null> {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await doFetch(`${base}/ice`, { signal: controller.signal, cache: 'no-store' });
    if (!r.ok) return null;
    return validIceServers((await r.json())?.iceServers);
  } catch { return null; } finally { clearTimeout(timer); }
}

export function buildIceServers(fetched: RTCIceServer[] | null, custom?: { turn?: string; username?: string; credential?: string }): RTCIceServer[] {
  const servers = [...(fetched || FALLBACK_ICE)];
  if (custom?.turn) servers.push({ urls: custom.turn, username: custom.username, credential: custom.credential });
  return servers;
}

// Short six-digit call codes: the Worker maps a code to the same peer id and secret an invitation link carries.
export async function createCode(invite: { peer: string; token: string }, base = CONNECT_URL, doFetch: Fetch = fetch): Promise<{ code: string; expiresIn: number } | null> {
  try {
    const r = await doFetch(`${base}/codes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(invite) });
    const j = await r.json();
    return r.ok && /^\d{6}$/.test(j.code) ? { code: j.code, expiresIn: Number(j.expiresIn) || 600 } : null;
  } catch { return null; }
}
export async function redeemCode(code: string, base = CONNECT_URL, doFetch: Fetch = fetch): Promise<{ peer: string; token: string } | { error: string }> {
  try {
    const r = await doFetch(`${base}/codes/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    const j = await r.json();
    return r.ok && j.peer && j.token ? { peer: j.peer, token: j.token } : { error: j.error || 'That code did not work' };
  } catch { return { error: 'Could not reach the code service. Check your connection.' }; }
}

export function looksLikeCode(value: string): boolean { return /^\s*\d{3}[\s-]?\d{3}\s*$/.test(value); }
export function formatCode(code: string): string { return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code; }
