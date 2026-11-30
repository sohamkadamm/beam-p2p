import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTurn } from './turn.js';

const H = 3600_000;
const env = { TURN_URLS: 'turn:relay.example:80', METERED_DOMAIN: 'x.metered.live', METERED_SECRET_KEY: 'secret' };

function fakeMetered() {
  let n = 0;
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    n += 1;
    return { ok: true, json: async () => ({ username: `u${n}`, password: `p${n}` }) };
  };
  return { fetch, calls };
}

test('mints one expiring credential at startup and reuses it', async () => {
  let t = 0;
  const m = fakeMetered();
  const turn = createTurn(env, { fetch: m.fetch, now: () => t });
  const a = await turn.iceServer();
  t = 10 * 60_000;
  const b = await turn.iceServer();
  assert.equal(m.calls.length, 1);
  assert.equal(m.calls[0].body.expiryInSeconds, 6 * 3600);
  assert.match(m.calls[0].url, /^https:\/\/x\.metered\.live\/api\/v1\/turn\/credential\?secretKey=secret$/);
  assert.deepEqual(a, { urls: ['turn:relay.example:80'], username: 'u1', credential: 'p1' });
  assert.deepEqual(b, a);
});

test('rotates after 4 h but serves the old one until the new one warms up', async () => {
  let t = 0;
  const m = fakeMetered();
  const turn = createTurn(env, { fetch: m.fetch, now: () => t });
  await turn.iceServer();
  t = 4 * H + 1;
  assert.equal((await turn.iceServer()).username, 'u1'); // starts minting u2
  await new Promise((r) => setImmediate(r));
  assert.equal(m.calls.length, 2);
  t += 60_000; // u2 is 1 min old: still warming
  assert.equal((await turn.iceServer()).username, 'u1');
  t += 3 * 60_000; // u2 is 4 min old
  assert.equal((await turn.iceServer()).username, 'u2');
});

test('falls back to fixed credentials, or none, without Metered settings', async () => {
  const fixed = createTurn({ TURN_URLS: 'turn:a:80', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'p' });
  assert.deepEqual(await fixed.iceServer(), { urls: ['turn:a:80'], username: 'u', credential: 'p' });
  assert.equal(await createTurn({}).iceServer(), null);
});

test('a Metered failure gives no relay instead of crashing', async () => {
  const turn = createTurn(env, { fetch: async () => ({ ok: false, status: 401 }) });
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await turn.iceServer(), null);
  } finally {
    console.warn = warn;
  }
});
