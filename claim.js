'use strict';

// Client-side-only decoder matching parseClaimLinkUrl in 0xMiden/wallet (src/lib/miden/claim-links/payload.ts).
// Everything stays in the URL #fragment and never leaves the browser.

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const MAX_PAYLOAD_BYTES = 512;
const MAX_SLOTS = 20;

const FLAG_INDIVIDUAL = 0x01;
const FLAG_HAS_FEE_DUST = 0x02;
const FLAG_HAS_MEMO = 0x04;
const FLAG_EQUAL_SPLIT = 0x08;
const FLAG_HAS_PREVIEW_META = 0x10;
const NETWORK_MASK = 0xe0;
const NETWORK_SHIFT = 5;

const NETWORKS = { 0: 'mainnet', 1: 'testnet', 2: 'devnet', 3: 'local' };

function decodeBase64Url(encoded) {
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  let b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  const out = [];
  for (let i = 0; i < b64.length; i += 4) {
    const c0 = B64_ALPHABET.indexOf(b64[i]);
    const c1 = B64_ALPHABET.indexOf(b64[i + 1]);
    const c2 = b64[i + 2] === '=' ? -1 : B64_ALPHABET.indexOf(b64[i + 2]);
    const c3 = b64[i + 3] === '=' ? -1 : B64_ALPHABET.indexOf(b64[i + 3]);
    if (c0 < 0 || c1 < 0 || (b64[i + 2] !== '=' && c2 < 0) || (b64[i + 3] !== '=' && c3 < 0)) return null;
    const triple = (c0 << 18) | (c1 << 12) | ((c2 < 0 ? 0 : c2) << 6) | (c3 < 0 ? 0 : c3);
    out.push((triple >> 16) & 0xff);
    if (c2 >= 0) out.push((triple >> 8) & 0xff);
    if (c3 >= 0) out.push(triple & 0xff);
    if (out.length > MAX_PAYLOAD_BYTES) return null;
  }
  return new Uint8Array(out);
}

function decodeUtf8Strict(bytes) {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0) {
      if (i + 1 >= bytes.length) return null;
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      if (cp < 0x80) return null;
      out += String.fromCodePoint(cp);
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0) {
      if (i + 2 >= bytes.length) return null;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) return null;
      out += String.fromCodePoint(cp);
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0) {
      if (i + 3 >= bytes.length) return null;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) return null;
      out += String.fromCodePoint(cp);
      i += 4;
    } else {
      return null;
    }
  }
  return out;
}

function decodeClaimFragment() {
  const fragment = window.location.hash;
  if (!fragment || fragment.length < 2) return null;
  const params = new URLSearchParams(fragment.slice(1));
  if (params.get('v') !== '1') return null;
  const rawPayload = params.get('p');
  const bytes = decodeBase64Url(rawPayload);
  if (!bytes || bytes.length < 44) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  const version = bytes[offset++];
  if (version !== 1) return null;
  const flags = bytes[offset++];
  const individual = (flags & FLAG_INDIVIDUAL) !== 0;
  const hasFeeDust = (flags & FLAG_HAS_FEE_DUST) !== 0;
  const hasMemo = (flags & FLAG_HAS_MEMO) !== 0;
  const equalSplit = (flags & FLAG_EQUAL_SPLIT) !== 0;
  const hasPreviewMeta = (flags & FLAG_HAS_PREVIEW_META) !== 0;
  const network = NETWORKS[(flags & NETWORK_MASK) >> NETWORK_SHIFT];
  if (!network) return null;

  const slotCount = bytes[offset++];
  const slotIndex = bytes[offset++];
  if (slotCount < 1 || slotCount > MAX_SLOTS || slotIndex >= slotCount) return null;
  if (individual && (slotCount !== 1 || slotIndex !== 0)) return null;
  if (!individual && slotIndex !== 0) return null;

  offset += 8; // createdAtBlock + reclaimHeight
  offset += 30; // senderAccountId(15) + faucetId(15)
  if (offset > bytes.length) return null;

  if (hasFeeDust) {
    offset += 15;
    if (offset + 8 > bytes.length) return null;
    if (view.getBigUint64(offset, false) < 1n) return null;
    offset += 8;
  }

  const amountCount = equalSplit ? 1 : slotCount;
  if (offset + amountCount * 8 + 16 > bytes.length) return null;
  const amounts = [];
  for (let i = 0; i < amountCount; i++) {
    const val = view.getBigUint64(offset, false);
    if (val < 1n) return null;
    amounts.push(val);
    offset += 8;
  }
  const totalAmount = equalSplit ? amounts[0] * BigInt(slotCount) : amounts.reduce((a, b) => a + b, 0n);

  offset += 16; // keyBytes

  let previewDecimals;
  let previewSymbol;
  if (hasPreviewMeta) {
    if (offset + 2 > bytes.length) return null;
    previewDecimals = bytes[offset++];
    const symbolLen = bytes[offset++];
    if (symbolLen === 0 || symbolLen > 12 || offset + symbolLen > bytes.length) return null;
    previewSymbol = decodeUtf8Strict(bytes.subarray(offset, offset + symbolLen));
    if (previewSymbol === null) return null;
    offset += symbolLen;
  }

  let memo;
  if (hasMemo) {
    if (offset + 1 > bytes.length) return null;
    const memoLen = bytes[offset++];
    if (memoLen === 0 || memoLen > 64 || offset + memoLen > bytes.length) return null;
    memo = decodeUtf8Strict(bytes.subarray(offset, offset + memoLen));
    if (memo === null) return null;
    offset += memoLen;
  }

  if (offset !== bytes.length) return null;

  return {
    fragment,
    mode: individual ? 'individual' : 'group',
    network,
    slotCount,
    totalAmount,
    hasFeeDust,
    previewSymbol,
    previewDecimals,
    memo
  };
}

function formatAmount(baseUnits, decimals) {
  const factor = 10n ** BigInt(decimals);
  const whole = baseUnits / factor;
  const frac = baseUnits % factor;
  if (frac === 0n) return whole.toString();
  const fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '');
  return whole.toString() + '.' + fracStr;
}

function platform() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua) || (/Linux/.test(ua) && navigator.maxTouchPoints > 1)) return 'android';
  return 'desktop';
}

function show(id, href) {
  const el = document.getElementById(id);
  if (href !== undefined) el.href = href;
  el.hidden = false;
}

const parsed = decodeClaimFragment();
const appStore = document.getElementById('app-store').href;
const playStore = document.getElementById('play-store').href;
const os = platform();

if (parsed) {
  const badge = document.getElementById('packet-badge');
  const amountEl = document.getElementById('packet-amount');
  const metaEl = document.getElementById('packet-meta');
  const memoEl = document.getElementById('packet-memo');

  badge.textContent =
    parsed.network === 'mainnet' ? 'Bread Red Packet' : 'Bread Red Packet (' + parsed.network + ')';

  if (parsed.previewSymbol !== undefined && parsed.previewDecimals !== undefined) {
    amountEl.textContent = formatAmount(parsed.totalAmount, parsed.previewDecimals) + ' ' + parsed.previewSymbol;
  } else {
    amountEl.textContent = parsed.mode === 'group' ? 'Shared Gift Packet' : 'Private Gift Link';
  }

  const slotLabel =
    parsed.mode === 'group' && parsed.slotCount > 1
      ? parsed.slotCount + ' slots available'
      : 'Single-recipient private link';
  metaEl.textContent = parsed.hasFeeDust ? slotLabel + ' • Includes claim fee dust' : slotLabel;

  if (parsed.memo) {
    memoEl.textContent = '"' + parsed.memo + '"';
    memoEl.hidden = false;
  }
} else if (window.location.hash && window.location.hash.length > 1) {
  document.getElementById('packet-amount').textContent = 'Invalid or corrupted link';
  document.getElementById('packet-meta').textContent = 'Ask the sender to share the Red Packet link again.';
}

if (os !== 'desktop') {
  document.getElementById('stores').hidden = true;
  show('get', os === 'ios' ? appStore : playStore);
  if (parsed) {
    show(
      'open',
      os === 'ios'
        ? 'com.miden.wallet://claim' + parsed.fragment
        : 'intent://claim' +
            parsed.fragment +
            '#Intent;scheme=com.miden.wallet;package=com.miden.wallet;S.browser_fallback_url=' +
            encodeURIComponent(playStore) +
            ';end'
    );
  }
}

const copyBtn = document.getElementById('copy');
if (copyBtn) {
  copyBtn.onclick = () => {
    const href = window.location.href || '';
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(href).then(() => {
        copyBtn.textContent = 'Claim Link Copied';
      });
    }
  };
}

window.addEventListener('hashchange', () => window.location.reload());
