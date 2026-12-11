// Per-viewer raise amount for the investor decks (/deck, /deck-impact, /deck-teaser, staging copies).
// Every deck is built saying $8M. Viewers whose fund was pitched $6M (the "Raise Pitched" column of the Seed
// Investor CRM sheet) get the same deck with "$8M" -> "$6M" and the use-of-funds dollar amounts scaled to $6M
// (same percentages). Anyone not on the list, or whose row was blank, sees $8M.
//
// The list is AES-GCM encrypted with DECK_KEY in api/_raise-viewers.js (this repo is public): a JSON array of
// emails or "@domain" entries. Extra entries can go in the Vercel env var DECK_RAISE_6M (comma list).
// Rebuild the file with: DECK_KEY=... node scripts/encrypt-deck.mjs <list.json> api/_raise-viewers.js
import { IV, DATA } from "./_raise-viewers.js";

const BUILT = 8; // $M the decks are built with
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

let cachedList = null;
async function sixList(keyB64) {
  if (cachedList) return cachedList;
  let list = [];
  try {
    if (IV && DATA) {
      const key = await crypto.subtle.importKey("raw", fromB64(keyB64), "AES-GCM", false, ["decrypt"]);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(IV) }, key, fromB64(DATA));
      list = JSON.parse(new TextDecoder().decode(plain));
    }
  } catch (e) {
    console.error("raise list unreadable", e);
  }
  list = list.concat((process.env.DECK_RAISE_6M || "").split(","));
  cachedList = list.map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  return cachedList;
}

// Returns the raise ($M) to show this viewer: 6 for listed funds, otherwise 8.
export async function raiseFor(email, keyB64) {
  if (!email) return BUILT;
  const e = String(email).toLowerCase();
  const hit = (await sixList(keyB64)).some((x) => (x.startsWith("@") ? e.endsWith(x) : e === x));
  return hit ? 6 : BUILT;
}

const fmt = (n) => `$${n.toFixed(1)}M`;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Scales the use-of-funds slide (the section whose title has "seed budget") to `m` $M. Line amounts come from each
// slice's percentage, rounded to $0.1M with largest remainders so they add up to exactly m.
function scaleFunds(html, m) {
  return html.replace(/<section\b[\s\S]*?<\/section>/g, (sec) => {
    if (!/seed budget/i.test(sec)) return sec;
    const items = [...sec.matchAll(/>([^<>:]+): (\$\d+(?:\.\d+)?M) \((\d+(?:\.\d+)?)%\)<\/title>/g)].map((x) => ({ label: x[1], old: x[2], pct: +x[3] }));
    if (!items.length) return sec;
    const total = items.reduce((a, b) => a + b.pct, 0);
    const tenths = Math.round(m * 10);
    const raw = items.map((it) => (it.pct / total) * tenths);
    const out = raw.map(Math.floor);
    let left = tenths - out.reduce((a, b) => a + b, 0);
    raw.map((r, i) => [r - out[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left-- > 0) out[i]++; });
    items.forEach((it, i) => {
      const nu = fmt(out[i] / 10);
      // function replacers: nu starts with "$", which a replacement string would read as a group reference
      sec = sec.replace(new RegExp(esc(`>${it.label}: ${it.old} (`), "g"), () => `>${it.label}: ${nu} (`);
      sec = sec.replace(new RegExp(`(<span>${esc(it.label)}</span>\\s*<b>)${esc(it.old)}(</b>)`, "g"), (_, a, b) => a + nu + b);
    });
    return sec;
  });
}

const cache = new Map();
// Returns the deck html for a viewer shown `m` $M (unchanged when m is the built amount).
export function applyRaise(html, m) {
  if (m === BUILT) return html;
  const k = m + ":" + html.length;
  if (cache.has(k)) return cache.get(k);
  const out = scaleFunds(html, m).split(`$${BUILT}M`).join(`$${m}M`);
  cache.set(k, out);
  return out;
}
