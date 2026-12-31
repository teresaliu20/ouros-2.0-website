// GENERATED from api/deck.js by build/make_partner_route.py (ouros-pitch-deck, branch customer-deck). 
// Since then edited here directly (sign-in page, PARTNER_NOTIFY); rerunning that script would drop those edits.
// Partner deck at ourosmaterials.com/partnerships (rewritten here by vercel.json).
// Uses PARTNER_PASSWORD if set, otherwise DECK_PASSWORD. Own cookie and own media (public/media/partnerships).
// Visitors enter their email + the shared passcode. On success they get a signed cookie
// (30 days) and the deck, decrypted server-side from api/_deck-data.js.
//
// Vercel env vars:
//   DECK_PASSWORD    the passcode investors type (required)
//   DECK_KEY         base64 AES key that decrypts the deck; also signs cookies (required)
//   DECK_WEBHOOK_URL optional: POSTs {text,email,...} on each login (Slack incoming webhook, Zapier, etc.)
//   ATTIO_API_KEY    optional: on each login, finds or creates the person in Attio and adds a note
//   RESEND_API_KEY   optional: emails DECK_NOTIFY_EMAIL when someone signs in, and when they come back
//                    (at most once per 6 hours per viewer). Skips viewers on DECK_NOTIFY_SKIP_DOMAIN.
//   DECK_NOTIFY_EMAIL     default teresa@ourosmaterials.com
//   DECK_NOTIFY_FROM      default "Ouros Deck <onboarding@resend.dev>" (works without DNS setup when the
//                         Resend account is registered to DECK_NOTIFY_EMAIL)
//   PARTNER_NOTIFY_EMAIL  also gets the /partnerships emails, as a separate send. Default neil@ourosmaterials.com
//   PARTNER_NOTIFY_FROM   default "Ouros Deck <deck@ourosmaterials.com>". Resend refuses it until ourosmaterials.com
//                         is verified there; DECK_NOTIFY_EMAIL's own email is not affected.
//   DECK_NOTIFY_SKIP_DOMAIN default ourosmaterials.com (your own team's views don't email you)
//   DECK_IMPACT_VIEWERS  optional: comma list of emails or @domains to send to /deck-impact instead (adds to
//                        the encrypted list in api/_impact-viewers.js). Those viewers are signed in to the impact
//                        deck (same passcode) and redirected there, on login and on every later visit.
import { IV, DATA } from "./_partner-data.js";
import { ASSETS } from "./_partner-assets.js";
import { IV as VIEWERS_IV, DATA as VIEWERS_DATA } from "./_impact-viewers.js";

export const config = { runtime: "edge" };

const COOKIE = "ouros_partner";
const SEEN = "ouros_partner_seen";
const SEEN_AGE = 60 * 60 * 6;
const MAX_AGE = 60 * 60 * 24 * 30;
const CONTACT = "teresa@ourosmaterials.com";
const PARTNER_NOTIFY = "neil@ourosmaterials.com";
const PARTNER_NOTIFY_SKIP = "@blocksofnobody.com"; // PARTNER_NOTIFY's own visits don't email them
const enc = new TextEncoder();

export default async function handler(request, context) {
  const DECK_PASSWORD = process.env.PARTNER_PASSWORD || process.env.DECK_PASSWORD; const { DECK_KEY } = process.env;
  if (!DECK_PASSWORD || !DECK_KEY) return new Response("The deck isn't configured yet.", { status: 503 });

  const url = new URL(request.url);
  const action = url.searchParams.get("action");

  if (action === "logout") {
    return new Response(null, { status: 303, headers: { Location: "/partnerships", "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
  }
  if (request.method === "POST") return login(request, context);

  const session = await readSession(request);
  if (!session) return gate(200);
  if (await isImpactViewer(session.e)) return toImpact(session.e);

  // Signed-in check of the email alert setup: /deck?action=test-email
  if (action === "test-email") {
    const text = (m) => new Response(m, { headers: { "content-type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    if (!process.env.RESEND_API_KEY) return text("RESEND_API_KEY is not set for this deployment. Add it in Vercel (Production) and redeploy.");
    const r = await sendEmail(visitOf(session.e, request), "tested email alerts on");
    const p = await sendPartnerEmail(visitOf(session.e, request), "tested email alerts on");
    const partner = !p ? "" : p.ok ? `\nTest email sent to ${partnerTo()}.` : `\nResend refused the email to ${partnerTo()} (HTTP ${p.status}): ${p.body}`;
    return text((r.ok ? `Test email sent to ${process.env.DECK_NOTIFY_EMAIL || CONTACT}. Check your inbox (and spam).` : `Resend refused the email (HTTP ${r.status}): ${r.body}`) + partner);
  }

  // Signed-in media: /deck?asset=<name>, decrypted from public/media/deck/*.enc
  const asset = url.searchParams.get("asset");
  if (asset) return serveAsset(asset, request, url);

  try {
    const headers = new Headers(htmlHeaders());
    const seen = (request.headers.get("cookie") || "").split(/;\s*/).some((c) => c.startsWith(SEEN + "="));
    if (!seen) {
      const n = emailNotify(visitOf(session.e, request), "came back to");
      if (context && context.waitUntil) context.waitUntil(n.catch(() => {}));
      else await n.catch(() => {});
      headers.append("Set-Cookie", `${SEEN}=1; Path=/; Max-Age=${SEEN_AGE}; HttpOnly; Secure; SameSite=Lax`);
    }
    return new Response(await deckHtml(), { headers });
  } catch (e) {
    console.error("deck decrypt failed", e);
    return new Response("The deck couldn't be opened. Please email " + CONTACT, { status: 500 });
  }
}

// ---------- login ----------
async function login(request, context) {
  const form = await request.formData();
  const email = String(form.get("email") || "").trim().toLowerCase();
  const pass = String(form.get("password") || "");

  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return gate(400, "Please enter a valid email address.", email);
  }
  if (!safeEqual(pass, process.env.PARTNER_PASSWORD || process.env.DECK_PASSWORD)) {
    console.log(JSON.stringify({ deck: "wrong_passcode", email, at: new Date().toISOString() }));
    await new Promise((r) => setTimeout(r, 700)); // slows down guessing
    return gate(401, "That passcode isn't right.", email);
  }

  const visit = visitOf(email, request);
  console.log(JSON.stringify({ deck: "login", ...visit }));
  const notify = Promise.allSettled([webhook(visit), attio(visit), emailNotify(visit, "signed in to")]);
  if (context && context.waitUntil) context.waitUntil(notify);
  else await notify;

  if (await isImpactViewer(email)) return toImpact(email);
  const token = await sign({ e: email, x: Date.now() + MAX_AGE * 1000 });
  return new Response(null, {
    status: 303,
    headers: [
      ["Location", "/partnerships"],
      ["Set-Cookie", `${COOKIE}=${token}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Lax`],
      ["Set-Cookie", `${SEEN}=1; Path=/; Max-Age=${SEEN_AGE}; HttpOnly; Secure; SameSite=Lax`],
    ],
  });
}

function visitOf(email, request) {
  return {
    email,
    at: new Date().toISOString(),
    city: decodeURIComponent(request.headers.get("x-vercel-ip-city") || ""),
    country: request.headers.get("x-vercel-ip-country") || "",
  };
}

// ---------- crypto helpers ----------
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => {
  const t = s.replace(/-/g, "+").replace(/_/g, "/");
  return fromB64(t + "=".repeat((4 - (t.length % 4)) % 4));
};

const assetCache = new Map();
async function serveAsset(name, request, url) {
  const meta = ASSETS[name];
  if (!meta) return new Response("Not found", { status: 404 });
  try {
    let buf = assetCache.get(name);
    if (!buf) {
      const r = await fetch(new URL(meta.path, url.origin));
      if (!r.ok) return new Response("Not found", { status: 404 });
      const sealed = new Uint8Array(await r.arrayBuffer());
      const key = await crypto.subtle.importKey("raw", fromB64(process.env.DECK_KEY), "AES-GCM", false, ["decrypt"]);
      buf = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, 12) }, key, sealed.slice(12)));
      assetCache.set(name, buf);
    }
    const base = { "content-type": meta.type, "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=86400", "X-Robots-Tag": "noindex" };
    const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") || "");
    if (m && (m[1] || m[2])) {
      let start = m[1] ? +m[1] : Math.max(0, buf.length - +m[2]);
      let end = m[1] && m[2] ? Math.min(+m[2], buf.length - 1) : buf.length - 1;
      if (start >= buf.length || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${buf.length}` } });
      return new Response(buf.slice(start, end + 1), { status: 206, headers: { ...base, "Content-Range": `bytes ${start}-${end}/${buf.length}`, "Content-Length": String(end - start + 1) } });
    }
    return new Response(buf, { headers: { ...base, "Content-Length": String(buf.length) } });
  } catch (e) {
    console.error("asset decrypt failed", e);
    return new Response("Unavailable", { status: 500 });
  }
}

let cachedHtml;
// ---------- impact viewers ----------
// Some investors were sent /deck but should see the impact deck. Only the full deck (cookie ouros_deck) redirects;
// the generated copies of this file (impact, staging) never do.
let cachedViewers = null;
async function impactViewers() {
  if (cachedViewers) return cachedViewers;
  let list = [];
  try {
    const key = await crypto.subtle.importKey("raw", fromB64(process.env.DECK_KEY), "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(VIEWERS_IV) }, key, fromB64(VIEWERS_DATA));
    list = JSON.parse(new TextDecoder().decode(plain));
  } catch (e) {
    console.error("impact viewer list unreadable", e);
  }
  list = list.concat((process.env.DECK_IMPACT_VIEWERS || "").split(","));
  cachedViewers = list.map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  return cachedViewers;
}

async function isImpactViewer(email) {
  if (COOKIE !== "ouros_deck" || !email) return false;
  const e = String(email).toLowerCase();
  return (await impactViewers()).some((x) => (x.startsWith("@") ? e.endsWith(x) : e === x));
}

// Signs the viewer in to /deck-impact (same signing key as long as IMPACT_PASSWORD is unset) and sends them there.
async function toImpact(email) {
  const token = await sign({ e: email, x: Date.now() + MAX_AGE * 1000 });
  return new Response(null, {
    status: 303,
    headers: [
      ["Location", "/deck-impact"],
      ["Set-Cookie", `ouros_impact=${token}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Lax`],
      ["Cache-Control", "no-store"],
    ],
  });
}

async function deckHtml() {
  if (cachedHtml) return cachedHtml;
  const key = await crypto.subtle.importKey("raw", fromB64(process.env.DECK_KEY), "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(IV) }, key, fromB64(DATA));
  cachedHtml = new TextDecoder().decode(plain);
  return cachedHtml;
}

// Cookie key mixes in the passcode, so changing DECK_PASSWORD signs everyone out.
const hmacKey = () =>
  crypto.subtle.importKey("raw", enc.encode("cookie|" + process.env.DECK_KEY + "|" + process.env.DECK_PASSWORD), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

async function sign(obj) {
  const payload = b64u(enc.encode(JSON.stringify(obj)));
  return `${payload}.${b64u(await crypto.subtle.sign("HMAC", await hmacKey(), enc.encode(payload)))}`;
}

async function readSession(request) {
  const raw = (request.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  if (!raw) return null;
  const [payload, sig] = raw.slice(COOKIE.length + 1).split(".");
  if (!payload || !sig) return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await hmacKey(), unb64u(sig), enc.encode(payload)))) return null;
    const data = JSON.parse(new TextDecoder().decode(unb64u(payload)));
    return data.x > Date.now() ? data : null;
  } catch {
    return null;
  }
}

function safeEqual(a, b) {
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

// ---------- notifications ----------
const where = (v) => [v.city, v.country].filter(Boolean).join(", ");

// Email via Resend (https://resend.com). Plain fetch, no SDK, so it runs on the edge.
async function emailNotify(v, verb) {
  if (!process.env.RESEND_API_KEY) return;
  const skip = (process.env.DECK_NOTIFY_SKIP_DOMAIN ?? "ourosmaterials.com").toLowerCase();
  if (skip && v.email.endsWith("@" + skip)) return;
  // Separate sends, so a refusal or error on one never blocks the other.
  const partner = v.email.endsWith(PARTNER_NOTIFY_SKIP) ? null : sendPartnerEmail(v, verb);
  for (const s of await Promise.allSettled([sendEmail(v, verb), partner])) {
    if (s.status === "rejected") console.error("deck email failed", s.reason);
    else if (s.value && !s.value.ok) console.error("deck email failed", s.value.status, s.value.body);
  }
}

const partnerTo = () => process.env.PARTNER_NOTIFY_EMAIL || PARTNER_NOTIFY;

// Live partner deck only; the generated staging copy of this file (cookie ouros_partner_staging) never sends it.
async function sendPartnerEmail(v, verb) {
  if (COOKIE !== "ouros_partner") return null;
  return sendEmail(v, verb, partnerTo(), process.env.PARTNER_NOTIFY_FROM || "Ouros Deck <deck@ourosmaterials.com>");
}

async function sendEmail(
  v,
  verb,
  to = process.env.DECK_NOTIFY_EMAIL || CONTACT,
  from = process.env.DECK_NOTIFY_FROM || "Ouros Deck <onboarding@resend.dev>"
) {
  const key = process.env.RESEND_API_KEY;
  const loc = where(v);
  const when = new Date(v.at).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" });
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [to],
      reply_to: v.email,
      subject: `Partner deck view: ${v.email} ${verb} the partner deck`,
      text: `${v.email} ${verb} the Ouros partner deck.\n\nWhen: ${when} PT\nWhere: ${loc || "unknown"}\n\nReply to this email to write to them directly.`,
    }),
  });
  return { ok: r.ok, status: r.status, body: r.ok ? "" : await r.text() };
}

async function webhook(v) {
  if (!process.env.DECK_WEBHOOK_URL) return;
  const r = await fetch(process.env.DECK_WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: `Partner deck opened by ${v.email}${where(v) ? ` (${where(v)})` : ""}`, ...v }),
  });
  if (!r.ok) console.error("deck webhook failed", r.status);
}

// Finds the person by email (or creates them) and adds an "Opened partner deck" note.
// Looks up before creating so existing contacts' email lists are never overwritten.
async function attio(v) {
  const key = process.env.ATTIO_API_KEY;
  if (!key) return;
  const h = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const api = "https://api.attio.com/v2";
  try {
    let id;
    const q = await fetch(`${api}/objects/people/records/query`, { method: "POST", headers: h, body: JSON.stringify({ filter: { email_addresses: v.email }, limit: 1 }) });
    if (q.ok) id = (await q.json())?.data?.[0]?.id?.record_id;
    else console.error("attio query failed", q.status, await q.text());
    if (!id) {
      const c = await fetch(`${api}/objects/people/records`, { method: "POST", headers: h, body: JSON.stringify({ data: { values: { email_addresses: [v.email] } } }) });
      if (!c.ok) return console.error("attio create failed", c.status, await c.text());
      id = (await c.json())?.data?.id?.record_id;
    }
    if (!id) return;
    const n = await fetch(`${api}/notes`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ data: { parent_object: "people", parent_record_id: id, title: "Opened partner deck", format: "plaintext", content: `Logged in to ourosmaterials.com/partnerships at ${v.at}${where(v) ? ` from ${where(v)}` : ""}.` } }),
    });
    if (!n.ok) console.error("attio note failed", n.status, await n.text());
  } catch (e) {
    console.error("attio error", e);
  }
}

// ---------- pages ----------
function htmlHeaders() {
  return { "content-type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow", "X-Frame-Options": "DENY" };
}

const esc = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function gate(status, error = "", email = "") {
  return new Response(
    `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Ouros Materials · Partner Deck</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>
@font-face{font-family:'Deck';src:url('/fonts/deck-tight.woff2') format('woff2');font-weight:100 900;font-display:swap}
*{box-sizing:border-box;margin:0;padding:0}
body{overflow-x:clip;min-height:100vh;min-height:100dvh;background:#0D0D0D;color:#fff;font-family:Deck,Inter,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;display:grid;place-items:center;padding:40px 24px}
#field{position:fixed;inset:0;width:100%;height:100%}
main{position:relative;width:100%;max-width:380px;isolation:isolate}
main:before{content:"";position:absolute;inset:-70px -110px;background:radial-gradient(closest-side,#0D0D0D 62%,transparent);z-index:-1;pointer-events:none}
.logo{display:block;width:max-content;margin:0 auto 44px}.logo img{height:50px;width:auto;display:block}
form{display:flex;flex-direction:column;gap:16px}
label{font-size:14px;letter-spacing:-.01em;color:#CFD2D5;display:block}
input{display:block;width:100%;height:50px;margin-top:8px;padding:0 16px;font:inherit;font-size:17px;color:#fff;background:rgba(38,41,44,.92);border:0;border-radius:10px;outline:0;color-scheme:dark}
input:focus{box-shadow:0 0 0 2px #B6C6D3}
button{height:52px;margin-top:8px;font:inherit;font-size:17px;font-weight:600;letter-spacing:-.02em;color:#0D0D0D;background:#fff;border:0;border-radius:10px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:9px}
button:hover{background:#B6C6D3}button:focus-visible{outline:2px solid #B6C6D3;outline-offset:3px}
button svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.err{font-size:14px;line-height:1.4;text-align:center;color:#FFB4A2}
.fine{margin-top:10px;font-size:13px;line-height:1.5;text-align:center;color:#A6A9AC}.fine a{color:inherit;text-underline-offset:2px}
@media(max-width:640px){main:before{inset:-60px -24px}}
</style></head>
<body>
<canvas id="field" aria-hidden="true"></canvas>
<main>
  <a class="logo" href="/"><img src="/brand/ouros-logo-primary-white.svg" alt="Ouros Materials"></a>
  <form method="POST" action="/partnerships" autocomplete="on">
    ${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}
    <label>Work email<input type="email" name="email" required autocomplete="email" value="${esc(email)}" ${email ? "" : "autofocus"}></label>
    <label>Passcode<input type="password" name="password" required autocomplete="current-password" ${email ? "autofocus" : ""}></label>
    <button type="submit">View partnerships deck<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
    <p class="fine">Your email is shared with Ouros Materials so we know who has the deck. Need a passcode? <a href="mailto:${CONTACT}">${CONTACT}</a></p>
  </form>
</main>
<script src="/scripts/deck-login.js" defer></script>
</body></html>`,
    { status, headers: htmlHeaders() }
  );
}
