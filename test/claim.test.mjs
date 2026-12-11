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
  symbolBytes,
  memoBytes,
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
  const symBuf = symbolBytes ?? (symbol ? new TextEncoder().encode(symbol) : null);
  const memoBuf = memoBytes ?? (memo ? new TextEncoder().encode(memo) : null);
  const hasFeeDust = feeDustPerSlot > 0n;
  const hasPreviewMeta = Boolean(symBuf && symBuf.length > 0 && decimals !== undefined);
  const flags =
    (mode === 'individual' ? 0x01 : 0) |
    (hasFeeDust ? 0x02 : 0) |
    (memoBuf && memoBuf.length > 0 ? 0x04 : 0) |
    (equalSplit ? 0x08 : 0) |
    (hasPreviewMeta ? 0x10 : 0) |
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
  if (hasPreviewMeta) {
    pushU8(decimals);
    pushU8(symBuf.length);
    chunks.push(symBuf);
  }
  if (memoBuf && memoBuf.length > 0) {
    pushU8(memoBuf.length);
    chunks.push(memoBuf);
  }

  let total = 0;
  for (const c of chunks) total += c.length;
  const body = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    body.set(c, offset);
    offset += c.length;
  }
  let crc = 0xffff;
  for (let i = 0; i < body.length; i++) {
    crc ^= (body[i] & 0xff) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  const out = new Uint8Array(body.length + 2);
  out.set(body, 0);
  out[body.length] = (crc >> 8) & 0xff;
  out[body.length + 1] = crc & 0xff;
  const encoded = Buffer.from(out).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `#v=1&p=${encoded}`;
}

function intentData(url) {
  const last = url.lastIndexOf('#');
  assert.ok(url.startsWith('#Intent;', last), 'the intent parameters follow the last #');
  const scheme = /;scheme=([^;]+);/.exec(url.slice(last))?.[1];
  return `${scheme}:${url.slice('intent:'.length, last)}`;
}

const load = (link, agent, html = page, win = browserWindow(link)) => loadPage(html, link, agent, win);
const withClipboard = (agent, writeText = async () => {}) => ({ ...agent, clipboard: { writeText } });
const offers = dom => ['get', 'open', 'stores', 'copy'].filter(id => !dom.get(id).hidden);

describe('the /claim fallback page', () => {
  const fragment = buildTestFragment();
  const link = `${CLAIM_BASE}${fragment}`;

  for (const agent of [IPHONE, IPAD_DESKTOP_SITE]) {
    it(`offers the App Store and claim link copy on ${agent.name}`, () => {
      const domNoClip = load(link, agent);
      assert.deepEqual(offers(domNoClip), ['get', 'copy']);
      assert.equal(domNoClip.get('open').hidden, true);

      const dom = load(link, withClipboard(agent));
      assert.deepEqual(offers(dom), ['get', 'copy']);
      assert.equal(dom.get('open').hidden, true);
      assert.equal(dom.get('packet-badge').textContent, 'Unverified Red Packet (testnet)');
      assert.equal(dom.get('packet-amount').textContent, '5 USDCx');
      assert.equal(dom.get('packet-meta').textContent, '5 gift slots • Includes claim fee dust');
      assert.equal(dom.get('packet-memo').hidden, false);
      assert.equal(dom.get('packet-memo').textContent, '"Lunar Gift"');
      assert.equal(dom.get('get').href, APP_STORE);
    });
  }

  for (const agent of [ANDROID, ANDROID_TABLET_DESKTOP_SITE]) {
    it(`targets Google Play + package-pinned intent fallback on ${agent.name}`, () => {
      const dom = load(link, withClipboard(agent));
      assert.deepEqual(offers(dom), ['get', 'open', 'copy']);
      assert.equal(dom.get('get').href, PLAY_STORE);
      const openHref = dom.get('open').href;
      assert.equal(
        openHref,
        `intent://claim${fragment}#Intent;scheme=com.miden.wallet;package=com.miden.wallet;S.browser_fallback_url=${encodeURIComponent(PLAY_STORE)};end`
      );
      assert.equal(intentData(openHref), `com.miden.wallet://claim${fragment}`);
    });
  }

  for (const agent of [MAC, LINUX, CHROMEBOOK]) {
    it(`shows all store links on ${agent.name}`, () => {
      const dom = load(link, withClipboard(agent));
      assert.deepEqual(offers(dom), ['stores', 'copy']);
      assert.equal(dom.get('packet-amount').textContent, '5 USDCx');
    });
  }

  it('decodes individual mode, variable splits, mainnet, no dust, and missing preview metadata', () => {
    const individualDom = load(
      `${CLAIM_BASE}${buildTestFragment({
        mode: 'individual',
        network: 0,
        slotCount: 1,
        equalSplit: true,
        feeDustPerSlot: 0n,
        amounts: [1_500_000n],
        symbol: 'MIDEN',
        decimals: 6,
        memo: '🧧 Happy Year'
      })}`,
      MAC
    );
    assert.equal(individualDom.get('packet-badge').textContent, 'Unverified Red Packet');
    assert.equal(individualDom.get('packet-amount').textContent, '1.5 MIDEN');
    assert.equal(individualDom.get('packet-meta').textContent, 'Single-recipient private link');
    assert.equal(individualDom.get('packet-memo').textContent, '"🧧 Happy Year"');

    const variableDom = load(
      `${CLAIM_BASE}${buildTestFragment({
        mode: 'group',
        network: 2,
        slotCount: 3,
        equalSplit: false,
        feeDustPerSlot: 0n,
        amounts: [100n, 250n, 650n],
        symbol: '',
        decimals: undefined,
        memo: ''
      })}`,
      MAC
    );
    assert.equal(variableDom.get('packet-badge').textContent, 'Unverified Red Packet (devnet)');
    assert.equal(variableDom.get('packet-amount').textContent, 'Shared Gift Packet');
    assert.equal(variableDom.get('packet-meta').textContent, '3 gift slots');
    assert.equal(variableDom.get('packet-memo').hidden, true);
  });

  it('copies the canonical link without fragment noise, rejects ?query= params, strips phishing memos, and survives clipboard failure', async () => {
    const copied = [];
    const noisyFragmentLink = `${CLAIM_BASE}#foo=1&${fragment.slice(1)}&extra=2`;
    const androidDom = load(noisyFragmentLink, withClipboard(ANDROID, async text => {
      copied.push(text);
    }));
    assert.equal(
      androidDom.get('open').href,
      `intent://claim${fragment}#Intent;scheme=com.miden.wallet;package=com.miden.wallet;S.browser_fallback_url=${encodeURIComponent(PLAY_STORE)};end`
    );
    await androidDom.get('copy').onclick();
    assert.deepEqual(copied, [link]);
    assert.equal(androidDom.get('copy-status').textContent, 'Claim link copied.');

    const queryInjected = load(`${CLAIM_BASE}?leak=1${fragment}`, withClipboard(ANDROID));
    assert.equal(queryInjected.get('packet-amount').textContent, 'Invalid or corrupted link');
    assert.deepEqual(offers(queryInjected), ['get']);

    const phishMemoFrag = buildTestFragment({ memo: 'Claim at https://evil.xyz <script> evil.com now' });
    const cleanDom = load(`${CLAIM_BASE}${phishMemoFrag}`, withClipboard(ANDROID));
    assert.equal(cleanDom.get('packet-memo').textContent, '"Claim at script now"');

    const corruptedFrag = `${fragment.slice(0, -1)}${fragment.endsWith('A') ? 'B' : 'A'}`;
    const corruptedDom = load(`${CLAIM_BASE}${corruptedFrag}`, withClipboard(ANDROID));
    assert.equal(corruptedDom.get('packet-amount').textContent, 'Invalid or corrupted link');

    const failDom = load(link, withClipboard(MAC, async () => {
      throw new Error('denied');
    }));
    assert.equal(failDom.get('copy-manual').hidden, true);
    await failDom.get('copy').onclick();
    assert.equal(failDom.get('copy-manual').hidden, false);
    assert.equal(failDom.get('claim-link').value, link);
    assert.equal(failDom.get('claim-link').selected, true);
    assert.match(failDom.get('copy-status').textContent, /Copy the selected link/);
  });

  for (const [name, badLink] of [
    ['short invalid payload', `${CLAIM_BASE}#v=1&p=AQID`],
    ['oversized base64url payload', `${CLAIM_BASE}#v=1&p=${'A'.repeat(685)}`],
    ['decimals > 18', `${CLAIM_BASE}${buildTestFragment({ decimals: 19 })}`],
    ['invalid display symbol', `${CLAIM_BASE}${buildTestFragment({ symbol: '    ' })}`],
    ['invalid UTF-8 memo', `${CLAIM_BASE}${buildTestFragment({ memoBytes: Uint8Array.of(0xff, 0xfe) })}`]
  ]) {
    it(`rejects ${name} gracefully without showing open or copy`, () => {
      const androidDom = load(badLink, withClipboard(ANDROID));
      assert.deepEqual(offers(androidDom), ['get']);
      assert.equal(androidDom.get('packet-amount').textContent, 'Invalid or corrupted link');

      const desktopDom = load(badLink, withClipboard(MAC));
      assert.deepEqual(offers(desktopDom), ['stores']);
    });
  }

  for (const [name, emptyLink] of [
    ['no fragment', CLAIM_BASE],
    ['empty hash', `${CLAIM_BASE}#`],
    ['fragment in query instead of hash', `${CLAIM_BASE}?${fragment.slice(1)}`]
  ]) {
    it(`falls back cleanly with sealed placeholder for ${name}`, () => {
      const mobileDom = load(emptyLink, withClipboard(ANDROID));
      assert.deepEqual(offers(mobileDom), ['get']);
      assert.equal(mobileDom.get('packet-amount').textContent, '');

      const desktopDom = load(emptyLink, withClipboard(MAC));
      assert.deepEqual(offers(desktopDom), ['stores']);
    });
  }

  it('offers manual copy when the browser has no clipboard API', async () => {
    const dom = load(link, IPHONE);
    assert.equal(dom.get('copy-manual').hidden, true);
    await dom.get('copy').onclick();
    assert.equal(dom.get('copy-manual').hidden, false);
    assert.equal(dom.get('claim-link').value, link);
  });

  it('links the store listings of Bread', () => {
    assert.equal(APP_STORE, 'https://apps.apple.com/app/id6789341854');
    assert.equal(PLAY_STORE, 'https://play.google.com/store/apps/details?id=com.miden.wallet');
  });

  it('reloads on hashchange to re-decode updated fragments', () => {
    const win = browserWindow(link);
    load(link, MAC, page, win);
    win.fire('hashchange');
    assert.equal(win.location.reloads, 1);
  });
});

describe('claim.html', () => {
  const fragment = buildTestFragment();
  const link = `${CLAIM_BASE}${fragment}`;

  it('runs nothing without the script tag', () => {
    assert.deepEqual(offers(load(link, withClipboard(ANDROID), page.replace(tag, ''))), ['stores']);
  });

  it("runs nothing when the policy blocks the page's own scripts", () => {
    assert.deepEqual(
      offers(load(link, withClipboard(ANDROID), page.replace("script-src 'self'", "script-src 'none'"))),
      ['stores']
    );
  });

  it("lets the hidden attribute win over the buttons' display", () => {
    assert.match(page, /\[hidden\] \{ display: none !important; \}/);
  });
});
