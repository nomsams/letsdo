# near-connect Worker

A small Cloudflare Worker for Near. It does two things and never sees call media:

- `GET /ice` returns STUN and TURN servers with short-lived (24 h) Cloudflare TURN credentials, so users never paste a relay into Settings.
- `POST /codes` turns an invitation (peer id and secret) into a six-digit code that works once for ten minutes; `POST /codes/redeem` turns the code back. Guessing is rate limited.

Only the origins in `ALLOWED_ORIGINS` (`wrangler.toml`) may call it from a browser.

## Deploy

```sh
cd worker
npm install
npx wrangler login
npx wrangler secret put TURN_KEY_ID      # Cloudflare dashboard > Realtime > TURN Server
npx wrangler secret put TURN_API_TOKEN
npx wrangler deploy
```

Then set `CONNECT_URL` in `src/network.ts` to the printed address if it differs. `npm test` runs the Worker's tests.
