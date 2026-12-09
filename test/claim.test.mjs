import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ANDROID,
  ANDROID_TABLET_DESKTOP_SITE,
  CHROMEBOOK,
  IPAD_DESKTOP_SITE,
  IPHONE,
  LINUX,
  MAC,
  browserWindow,
  loadPage,
  read
} from './browser.mjs';

const page = read('claim.html');
const CLAIM_BASE = 'https://bread.miden.xyz/claim';
const tag = '<script src="claim.js"></script>';
const markup = loadPage(page.replace(tag, ''), CLAIM_BASE, MAC, browserWindow(CLAIM_BASE));
const APP_STORE = markup.get('app-store')?.href;
const PLAY_STORE = markup.get('play-store')?.href;

function buildTestFragment({
  mode = 'group',
  network = 1,
  slotCount = 5,
  equalSplit = true,
  feeDustPerSlot = 300n,
  amounts = [1_000_000n],
  symbol = 'USDCx',
  decimals = 6,
  memo = 'Lunar Gift'
} = {}) {
  const chunks = [];
  const pushU8 = v => chunks.push(Uint8Array.of(v));
  const pushU32 = v => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, false);
    chunks.push(b);
  };
  const pushU64 = v => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, v, false);
    chunks.push(b);
  };
  const symBytes = new TextEncoder().encode(symbol);
  const memoBytes = new TextEncoder().encode(memo);
  const hasFeeDust = feeDustPerSlot > 0n;
  const flags =
    (mode === 'individual' ? 0x01 : 0) |
    (hasFeeDust ? 0x02 : 0) |
    (memoBytes.length > 0 ? 0x04 : 0) |
    (equalSplit ? 0x08 : 0) |
    0x10 |
    ((network << 5) & 0xe0);

  pushU8(1);
  pushU8(flags);
  pushU8(slotCount);
  pushU8(0);
  pushU32(100);
  pushU32(200);
  chunks.push(new Uint8Array(15).fill(0x11));
  chunks.push(new Uint8Array(15).fill(0x22));
  if (hasFeeDust) {
    chunks.push(new Uint8Array(15).fill(0x33));
    pushU64(feeDustPerSlot);
  }
  for (const a of amounts) pushU64(a);
  chunks.push(new Uint8Array(16).fill(0x44));
  pushU8(decimals);
  pushU8(symBytes.length);
  chunks.push(symBytes);
  if (memoBytes.length > 0) {
    pushU8(memoBytes.length);
    chunks.push(memoBytes);
  }

  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  const encoded = Buffer.from(out).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `#v=1&p=${encoded}`;
}

const load = (link, agent) => loadPage(page, link, agent, browserWindow(link));
const offers = dom => ['get', 'open', 'stores', 'copy'].filter(id => !dom.get(id).hidden);

describe('the /claim fallback page', () => {
  const fragment = buildTestFragment();
  const link = `${CLAIM_BASE}${fragment}`;

  it('decodes the Red Packet preview completely client-side and targets App Store + com.miden.wallet on iOS', () => {
    for (const agent of [IPHONE, IPAD_DESKTOP_SITE]) {
      const dom = load(link, agent);
      assert.deepEqual(offers(dom), ['get', 'open', 'copy']);
      assert.equal(dom.get('packet-badge').textContent, 'Bread Red Packet (testnet)');
      assert.equal(dom.get('packet-amount').textContent, '5 USDCx');
      assert.equal(dom.get('packet-meta').textContent, '5 slots available • Includes claim fee dust');
      assert.equal(dom.get('packet-memo').hidden, false);
      assert.equal(dom.get('packet-memo').textContent, '"Lunar Gift"');
      assert.equal(dom.get('get').href, APP_STORE);
      assert.equal(dom.get('open').href, `com.miden.wallet://claim${fragment}`);
    }
  });

  it('targets Google Play + package-pinned intent fallback on Android', () => {
    for (const agent of [ANDROID, ANDROID_TABLET_DESKTOP_SITE]) {
      const dom = load(link, agent);
      assert.deepEqual(offers(dom), ['get', 'open', 'copy']);
      assert.equal(dom.get('get').href, PLAY_STORE);
      assert.equal(
        dom.get('open').href,
        `intent://claim${fragment}#Intent;scheme=com.miden.wallet;package=com.miden.wallet;S.browser_fallback_url=${encodeURIComponent(PLAY_STORE)};end`
      );
    }
  });

  it('shows all store links on desktop', () => {
    for (const agent of [MAC, LINUX, CHROMEBOOK]) {
      const dom = load(link, agent);
      assert.deepEqual(offers(dom), ['stores', 'copy']);
      assert.equal(dom.get('packet-amount').textContent, '5 USDCx');
    }
  });

  it('rejects malformed fragments gracefully without crashing', () => {
    const dom = load(`${CLAIM_BASE}#v=1&p=AQID`, IPHONE);
    assert.deepEqual(offers(dom), ['get', 'copy']);
    assert.equal(dom.get('packet-amount').textContent, 'Invalid or corrupted link');
  });

  it('reloads on hashchange to re-decode updated fragments', () => {
    const win = browserWindow(link);
    loadPage(page, link, MAC, win);
    win.fire('hashchange');
    assert.equal(win.location.reloads, 1);
  });
});
