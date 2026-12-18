import { inviteFromHash, type Mode, type Role } from './protocol.ts';

export function mediaNeeds(mode: Mode, role: Role) {
  const camera = mode === 'video' || mode === 'guided' && role === 'camera';
  return { camera, title: camera ? 'Choose your camera and microphone' : 'Choose your microphone', description: camera ? 'Choose what to share, check your devices, or join with both off.' : 'Choose whether to use your microphone, or join with it off. Your camera stays off.' };
}

export function invitationFromLink(value: string, appUrl: string) {
  try {
    const base = new URL(appUrl), url = new URL(value.trim(), base);
    if (url.origin !== base.origin || url.pathname.replace(/\/$/, '') !== base.pathname.replace(/\/$/, '')) return null;
    return inviteFromHash(url.hash);
  } catch { return null; }
}

export function friendlyProblem(reason: string) {
  if (/older version|update Near/i.test(reason)) return { title: 'Refresh Near on both devices', detail: 'This call was started with an older version. Reload the app on both devices, then create a new call link.' };
  if (/browser.*support|secure context|https/i.test(reason)) return { title: 'Open Near in your browser', detail: 'Open this link in Safari, Chrome, or Edge using https. Camera calling may not work inside a messaging app’s built-in browser.' };
  if (/NotAllowed|permission|denied/i.test(reason)) return { title: 'Camera or microphone blocked', detail: 'Open this site’s permissions in your browser and allow the microphone and camera. Then try again.' };
  if (/NotFound|No microphone|No camera|device.*found/i.test(reason)) return { title: 'We couldn’t find your camera or microphone', detail: 'Check that your device has a microphone and camera. Close other apps that may be using them, then try again.' };
  if (/expired|handshake/i.test(reason)) return { title: 'This invitation is no longer available', detail: 'Ask the other person to start a new call and send you a fresh invitation.' };
  if (/declined/i.test(reason)) return { title: 'The call wasn’t answered', detail: 'They may not be ready yet. You can start another call when it’s a good time.' };
  if (/left the call|Call ended|media call ended/i.test(reason)) return { title: 'Your call has ended', detail: 'Your microphone, camera, and screen sharing are off. You can start another call whenever you like.' };
  return { title: 'We couldn’t keep you connected', detail: 'Check that both devices are online. Try again, or switch from Wi-Fi to mobile data. If the problem continues, ask someone to check Advanced connection settings.' };
}

// Deep link: another app (for example a workshop's service tool) can open Near ready to go with
// #start=guided|video|voice&role=guide|camera&name=Anna. Nothing here carries a secret.
export function cleanName(value: string | null | undefined, fallback = 'Someone') {
  const name = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return name || fallback;
}
export function startFromHash(hash: string): { mode: Mode; role: Role; name: string } | null {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const mode = p.get('start');
  if (mode !== 'guided' && mode !== 'video' && mode !== 'voice') return null;
  const role = p.get('role') === 'camera' ? 'camera' : 'guide';
  return { mode, role, name: cleanName(p.get('name')) };
}

// Embedding: a trusted app that shows Near in a frame (for example Maskinpark) adds embed=1 (or embed=wait for a person who is
// only waiting for a helper) and parent=<its origin> to the link. Near then sends it short status messages, addressed to that origin only.
export const EMBED_PARENTS = ['https://nomram.github.io', 'http://127.0.0.1:5173', 'http://localhost:5173'];
export function embedFromHash(hash: string): { parent: string; quiet: boolean } | null {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const parent = p.get('parent'), mode = p.get('embed');
  if (!parent || !EMBED_PARENTS.includes(parent) || (mode !== '1' && mode !== 'wait')) return null;
  return { parent, quiet: mode === 'wait' };
}
