/**
 * TURN relay login for browsers.
 *
 * /api/ice-config is public, so any password in it can be copied. With METERED_DOMAIN and
 * METERED_SECRET_KEY set, the server creates Metered credentials that expire, so a copied one
 * stops working within hours. The secret key itself never leaves the server.
 * Metered says a new credential can take up to 2 minutes to start working, so the next one is
 * created well before the current one runs out, and pages get it only once it has warmed up.
 * Without those two settings it falls back to the fixed TURN_USERNAME / TURN_CREDENTIAL.
 */
const LIFETIME_MS = 6 * 3600_000;
const ROTATE_AFTER_MS = 4 * 3600_000; // a page that loads just before rotation still gets ≥2 h
const WARMUP_MS = 3 * 60_000;
const MARGIN_MS = 10 * 60_000; // don't hand out a credential this close to expiring

export function createTurn(env, { fetch = globalThis.fetch, now = Date.now } = {}) {
  const urls = (env.TURN_URLS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!urls.length) return { iceServer: async () => null };

  if (!env.METERED_DOMAIN || !env.METERED_SECRET_KEY) {
    const fixed = env.TURN_USERNAME ? { urls, username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL } : null;
    return { iceServer: async () => fixed };
  }

  const endpoint = `https://${env.METERED_DOMAIN}/api/v1/turn/credential?secretKey=${encodeURIComponent(env.METERED_SECRET_KEY)}`;
  let creds = []; // { username, credential, createdAt }, newest last
  let pending = null;

  async function mint() {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expiryInSeconds: LIFETIME_MS / 1000, label: 'beam' }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Metered answered ${res.status}`);
    const { username, password } = await res.json();
    if (!username || !password) throw new Error('Metered sent no credential');
    const t = now();
    creds = [...creds.filter((c) => t - c.createdAt < LIFETIME_MS), { username, credential: password, createdAt: t }].slice(-2);
  }

  function rotate() {
    pending ??= mint()
      .catch((err) => console.warn('[beam] could not create a TURN credential:', err.message))
      .finally(() => { pending = null; });
    return pending;
  }

  rotate(); // have one warming up before the first visitor

  return {
    async iceServer() {
      if (!creds.length) await rotate();
      else if (now() - creds.at(-1).createdAt > ROTATE_AFTER_MS) void rotate();
      const t = now();
      const alive = creds.filter((c) => t - c.createdAt < LIFETIME_MS - MARGIN_MS);
      // Newest that has warmed up; right after startup, the newest even if still warming.
      const pick = [...alive].reverse().find((c) => t - c.createdAt >= WARMUP_MS) ?? alive.at(-1);
      return pick ? { urls, username: pick.username, credential: pick.credential } : null;
    },
  };
}
