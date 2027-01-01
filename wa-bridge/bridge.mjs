// Nova Home — WhatsApp bridge for the shared inbox («Чаты»).
//
// Connects to WhatsApp the same way WhatsApp Web / Wazzup do: the business
// phone scans a QR code once (WhatsApp → Связанные устройства), the session is
// kept in ./auth, and the phone keeps working as usual.
//
// Several numbers at once (v137): the first one is account "main" (./auth), every
// added one is account "2", "3", … with its session in data/wa-accounts/<id>.
// Every event to the backend carries its account; every command takes one
// (no account = main).
//
//   incoming / outgoing messages, delivery ticks  ->  POST {BACKEND}/api/inbox/hook
//   the backend sends replies                      ->  POST http://127.0.0.1:{PORT}/send
//
// Listens on 127.0.0.1 only; every request carries the shared secret
// (INBOX_SECRET, derived from BOT_TOKEN when not set — same rule as the
// Python side in backend/config.py).
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  getContentType,
  isJidGroup,
  isLidUser,
  jidNormalizedUser,
  normalizeMessageContent,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// ---- settings: the project's .env (same file the bot and server read) -------
function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (let line of fs.readFileSync(file, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const key = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.endsWith(v[0])) v = v.slice(1, -1);
    else v = v.split(/\s+#/)[0].trim();
    if (v.startsWith("#")) v = "";
    if (!(key in process.env) && !out[key]) out[key] = v;  // the first filled value wins, like the server
  }
  return out;
}
const ENV = { ...loadEnv(path.join(ROOT, ".env")), ...process.env };
const PORT = parseInt(ENV.WA_BRIDGE_PORT || "8100", 10);
const BACKEND = (ENV.INBOX_BACKEND_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
function fileSecret() {
  // the server writes an independent random secret to data/secrets.json (v74+)
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "secrets.json"), "utf8")).inbox_secret || ""; } catch (e) { return ""; }
}
const SECRET = ENV.INBOX_SECRET || fileSecret() || "dev-inbox";
if (SECRET === "dev-inbox") console.error("INBOX_SECRET missing: start the server once (it writes data/secrets.json) or set INBOX_SECRET in .env");
const MEDIA_DIR = ENV.INBOX_MEDIA_DIR || path.join(ROOT, "data", "inbox_media");
const AUTH_DIR = path.join(HERE, "auth");
const EXTRA_DIR = ENV.WA_ACCOUNTS_DIR || path.join(ROOT, "data", "wa-accounts");  // added numbers: <id>/ = one session
const PENDING_MS = 10 * 60 * 1000;  // an added number nobody scanned within 10 minutes is dropped
const MAX_MEDIA = 30 * 1024 * 1024; // larger files are announced but not downloaded
const HISTORY_DAYS = parseInt(ENV.INBOX_HISTORY_DAYS || "30", 10);

fs.mkdirSync(MEDIA_DIR, { recursive: true });
const logger = pino({ level: ENV.WA_LOG_LEVEL || "warn" });
const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace("T", " "), ...a);

// what WhatsApp answered recently: the CRM shows it under the QR code (status → events)
function note(acc, text) {
  const state = acc.state;
  text = String(text).slice(0, 300);
  const last = state.events[state.events.length - 1];
  if (last && last.text === text) { last.at = new Date().toISOString(); last.times = (last.times || 1) + 1; return; }  // a reconnect loop: one line with a count
  state.events.push({ at: new Date().toISOString(), text });
  if (state.events.length > 12) state.events.splice(0, state.events.length - 12);
}

// close codes in words (Baileys DisconnectReason)
const CODE_RU = {
  401: "WhatsApp отвязал это устройство (вышли на телефоне или привязка не прошла) — нужен новый QR",
  403: "WhatsApp запретил вход для этого номера",
  405: "WhatsApp отклонил версию клиента",
  408: "нет связи с WhatsApp (сеть сервера)",
  411: "несовпадение устройств — нужен новый QR",
  428: "WhatsApp закрыл соединение",
  440: "этот вход открыт в другом месте (работает вторая копия моста?)",
  500: "сессия повреждена — нужен новый QR",
  503: "WhatsApp временно недоступен",
  515: "перезапуск после привязки — это нормально",
};

// the session folder may be a link to the data volume (Docker): empty it, never remove it
function clearAuth(dir) {
  try {
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  } catch (e) { /* nothing saved yet */ }
}

// ---- accounts -----------------------------------------------------------------
// one WhatsApp number = one account: its own session folder, socket and state
const accounts = new Map();

function newAccount(id, dir) {
  const acc = {
    id, dir, sock: null, reconnectTimer: null, versionTurn: 0, lastStatus: null, removed: false,
    createdAt: Date.now(), linked: false, waits: new Set(),
    state: { status: "starting", qr: null, qrAt: null, me: null, error: null, code: null, since: Date.now(), events: [] },
  };
  accounts.set(id, acc);
  return acc;
}

const numberOf = (me) => String((me && me.id) || "").split("@")[0].split(":")[0];

function summary(acc) {
  return { id: acc.id, linked: acc.linked, ...acc.state };
}

function nextId() {
  // never reuse a number of a removed account: its chats still point at it
  let last = 1;
  try { last = parseInt(fs.readFileSync(path.join(EXTRA_DIR, "last-id"), "utf8"), 10) || 1; } catch (e) { /* first one */ }
  for (const id of accounts.keys()) if (/^\d+$/.test(id)) last = Math.max(last, parseInt(id, 10));
  const id = String(last + 1);
  fs.mkdirSync(EXTRA_DIR, { recursive: true });
  fs.writeFileSync(path.join(EXTRA_DIR, "last-id"), id);
  return id;
}

// an added number goes away completely: socket closed, session folder deleted, the backend told
function dropAccount(acc, why) {
  if (acc.id === "main" || acc.removed) return;
  acc.removed = true;
  clearTimeout(acc.reconnectTimer);
  try { if (acc.sock) acc.sock.end(undefined); } catch (e) { /* already closed */ }
  acc.sock = null;
  try { fs.rmSync(acc.dir, { recursive: true, force: true }); } catch (e) { log("could not remove", acc.dir, e.message); }
  accounts.delete(acc.id);
  log(`account ${acc.id} removed: ${why}`);
  post(acc, { event: "status", status: "removed", why });
}

// ---- backend delivery (with a retry queue: the server may be restarting) ----
const queue = [];
let flushing = false;

function post(acc, payload) {
  if (payload.event === "status") {
    // only real changes: a long outage must not fill the queue with "reconnecting"
    if (payload.status === acc.lastStatus) return;
    acc.lastStatus = payload.status;
  }
  queue.push({ ...payload, account: acc.id });
  flush();
}

async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    while (queue.length) {
      const item = queue[0];
      try {
        const res = await fetch(BACKEND + "/api/inbox/hook", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Inbox-Secret": SECRET },
          body: JSON.stringify(item),
          signal: AbortSignal.timeout(15000),
        });
        if (res.status === 403) log("backend rejected the secret — INBOX_SECRET differs between .env and server?");
        if (!res.ok && res.status >= 500) throw new Error("HTTP " + res.status);
        queue.shift();
      } catch (e) {
        log("backend unreachable (" + e.message + "), retry in 10 s; queued:", queue.length);
        await new Promise((r) => setTimeout(r, 10000));
      }
    }
  } finally {
    flushing = false;
  }
}

// ---- message parsing ----------------------------------------------------------
const EXT = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a",
  "application/pdf": "pdf",
};
const KIND = {
  conversation: "text", extendedTextMessage: "text", imageMessage: "image",
  videoMessage: "video", ptvMessage: "video", audioMessage: "audio", documentMessage: "document",
  documentWithCaptionMessage: "document", stickerMessage: "sticker",
  locationMessage: "location", liveLocationMessage: "location",
  contactMessage: "contact", contactsArrayMessage: "contact",
  reactionMessage: "reaction", protocolMessage: "protocol",
};

// service traffic inside a chat: nothing a person wrote, so nothing to show
const SERVICE = new Set(["albumMessage", "pinInChatMessage", "keepInChatMessage", "pollUpdateMessage", "encReactionMessage",
  "encEventResponseMessage", "encCommentMessage", "secretEncryptedMessage", "deviceSentMessage", "messageHistoryBundle", "messageHistoryNotice"]);

// the words of the message kinds the chat has no bubble for (business templates with buttons, lists, polls, orders…)
function wordsOf(type, b) {
  const lines = (...a) => a.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()).join("\n");
  if (/^pollCreationMessage/.test(type)) return lines("📊 " + (b.name || "Опрос"), ...(b.options || []).map((o) => "• " + (o.optionName || "")));
  if (type === "templateMessage") {
    const t = b.hydratedTemplate || b.hydratedFourRowTemplate || {};
    const i = b.interactiveMessageTemplate || {};
    return lines(t.hydratedTitleText, t.hydratedContentText, t.hydratedFooterText, i.body && i.body.text);
  }
  if (type === "interactiveMessage" || type === "interactiveResponseMessage") return lines(b.header && b.header.title, b.body && b.body.text, b.footer && b.footer.text);
  if (type === "buttonsMessage") return lines(b.text, b.contentText, b.footerText);
  if (type === "listMessage") return lines(b.title, b.description, b.footerText);
  if (type === "buttonsResponseMessage" || type === "templateButtonReplyMessage") return lines(b.selectedDisplayText);
  if (type === "listResponseMessage") return lines(b.title, b.description);
  if (type === "groupInviteMessage") return lines("Приглашение в группу: " + (b.groupName || ""), b.caption);
  if (type === "eventMessage") return lines("📅 " + (b.name || "Событие"), b.description);
  if (type === "productMessage") return lines("🛍 " + ((b.product && b.product.title) || "Товар"), b.body);
  if (type === "orderMessage") return lines("🛍 " + (b.orderTitle || "Заказ"), b.message);
  return "";
}

async function phoneJid(acc, jid, alt) {
  // WhatsApp increasingly addresses people by a private "LID" instead of the
  // phone number. Prefer the phone-number jid so a chat keeps one identity
  // and can be matched with the guest's phone in the bookings.
  if (!jid) return jid;
  if (!isLidUser(jid)) return jidNormalizedUser(jid);
  if (alt && !isLidUser(alt)) return jidNormalizedUser(alt);
  try {
    const pn = await acc.sock.signalRepository.lidMapping.getPNForLID(jid);
    if (pn) return jidNormalizedUser(pn);
  } catch (e) { /* mapping unknown yet */ }
  return jidNormalizedUser(jid);
}

function tsOf(m) {
  const t = m.messageTimestamp;
  const n = typeof t === "number" ? t : t && typeof t.toNumber === "function" ? t.toNumber() : Number(t || 0);
  return n ? new Date(n * 1000).toISOString() : new Date().toISOString();
}

async function parse(acc, m, { download }) {
  const key = m.key || {};
  const remote = key.remoteJid || "";
  if (!remote || remote === "status@broadcast" || remote.endsWith("@newsletter") || isJidGroup(remote)) return null;
  const content = normalizeMessageContent(m.message);
  if (!content) return null;
  const type = getContentType(content);
  if (!type || SERVICE.has(type)) return null;
  let kind = KIND[type] || "other";
  if (type === "senderKeyDistributionMessage") return null;
  if (kind === "protocol" && type !== "protocolMessage") return null;
  const body = content[type] || {};
  const words = kind === "other" ? wordsOf(type, body) : "";
  if (words) kind = "text";
  else if (kind === "other") log("message kind without a text:", type);  // the kind only, never the content
  if (type === "protocolMessage") {
    // an edit: the new text travels inside editedMessage with the key of the original
    const ed = body.editedMessage && normalizeMessageContent(body.editedMessage);
    const target = body.key && body.key.id;
    if (ed && target) {
      const et = getContentType(ed);
      const eb = ed[et] || {};
      const text = et === "conversation" ? ed.conversation || "" : eb.text || eb.caption || "";
      return { edit: true, id: target, text };
    }
    return null;
  }
  const jid = await phoneJid(acc, remote, key.remoteJidAlt);
  const out = {
    id: key.id,
    jid,
    lid: isLidUser(remote) ? jidNormalizedUser(remote) : null,
    from_me: !!key.fromMe,
    push_name: key.fromMe ? null : m.pushName || null,
    at: tsOf(m),
    kind,
    text: "",
  };
  if (kind === "reaction") {
    out.text = body.text || "";
    out.reaction_to = body.key && body.key.id;
    return out;
  }
  if (words) out.text = words;
  else if (type === "conversation") out.text = content.conversation || "";
  else if (type === "extendedTextMessage") out.text = body.text || "";
  else if (kind === "location") {
    out.text = body.name || body.address || "";
    out.lat = body.degreesLatitude;
    out.lng = body.degreesLongitude;
  } else if (kind === "contact") {
    out.text = body.displayName || (body.contacts || []).map((c) => c.displayName).join(", ");
    out.vcard = body.vcard || null;
  } else out.text = body.caption || "";
  const ctx = body.contextInfo;
  if (ctx && ctx.stanzaId) out.quoted_id = ctx.stanzaId;

  if (["image", "video", "audio", "document", "sticker"].includes(kind)) {
    const mime = (body.mimetype || "").split(";")[0];
    out.mime = mime || null;
    out.file_name = body.fileName || null;
    out.voice = !!body.ptt;
    const size = Number(body.fileLength || 0);
    if (download && size <= MAX_MEDIA) {
      try {
        const buf = await downloadMediaMessage(m, "buffer", {}, { logger, reuploadRequest: acc.sock.updateMediaMessage });
        const ext = EXT[mime] || (body.fileName && path.extname(body.fileName).slice(1)) || "bin";
        const name = `${key.id.replace(/[^A-Za-z0-9]/g, "")}.${ext.replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "bin"}`;
        fs.writeFileSync(path.join(MEDIA_DIR, name), buf);
        out.media = name;
      } catch (e) {
        log("media download failed", key.id, e.message);
      }
    }
  }
  return out;
}

const STATUS = { 0: "failed", 1: "pending", 2: "sent", 3: "delivered", 4: "read", 5: "read" };

// ---- WhatsApp connection ------------------------------------------------------
// WhatsApp refuses an outdated client version with «405 Connection Failure». The current number is asked from
// the library's list first, then from WhatsApp Web itself; the built-in one is the last resort. After a 405 the
// next attempt starts from the other source. WA_VERSION=2.3000.1234567890 in .env pins a number by hand.
let versionShown = "";
const within = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
async function pickVersion(turn) {
  const pinned = String(ENV.WA_VERSION || "").trim().split(/[.,\s]+/).map(Number);
  if (pinned.length === 3 && pinned.every((n) => Number.isInteger(n) && n > 0)) return { version: pinned, from: "WA_VERSION" };
  const sources = [["library list", fetchLatestBaileysVersion], ["web.whatsapp.com", fetchLatestWaWebVersion]];
  if (turn % 2) sources.reverse();
  for (const [from, fn] of sources) {
    try {
      const r = await within(fn(), 8000);
      if (r && r.isLatest && Array.isArray(r.version) && r.version.length === 3) return { version: r.version, from };
    } catch (e) { /* offline or blocked: the next source */ }
  }
  return { version: undefined, from: "built-in (could not ask for the current one)" };
}

async function connect(acc) {
  if (acc.removed) return;
  clearTimeout(acc.reconnectTimer);
  const state = acc.state;
  fs.mkdirSync(acc.dir, { recursive: true });
  const { state: auth, saveCreds } = await useMultiFileAuthState(acc.dir);
  acc.linked = !!(auth.creds && auth.creds.me);
  const picked = await pickVersion(acc.versionTurn);
  if (acc.removed) return;
  const version = picked.version;
  const shown = `${version ? version.join(".") : "default"} · ${picked.from}`;
  if (shown !== versionShown) { versionShown = shown; log("WhatsApp version", shown); }
  state.status = "connecting";
  acc.sock = makeWASocket({
    auth,
    version,
    logger,
    browser: Browsers.windows("Nova Inbox"),
    markOnlineOnConnect: false, // don't steal notifications from the phone
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
  });
  const me = acc.sock;
  const reconnect = (ms) => { if (!acc.removed) acc.reconnectTimer = setTimeout(() => connect(acc).catch((e) => failed(acc, e)), ms); };

  me.ev.on("creds.update", saveCreds);

  me.ev.on("connection.update", async (u) => {
    if (me !== acc.sock || acc.removed) return;
    if (u.qr) {
      if (acc.id !== "main" && !acc.linked && Date.now() - acc.createdAt > PENDING_MS) {
        dropAccount(acc, "QR-код не отсканировали за 10 минут");
        return;
      }
      if (state.status !== "qr") note(acc, "показан QR-код");  // once per series: the code itself refreshes every ~20 s
      state.status = "qr";
      state.qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 320 });
      state.qrAt = Date.now();
      log(`[${acc.id}] QR code ready — open CRM → Каналы and scan it with the business phone`);
    }
    if (u.isNewLogin) note(acc, "телефон привязал устройство — переподключаюсь с новым входом");
    if (u.connection === "open") {
      const who = me.user ? { id: jidNormalizedUser(me.user.id), name: me.user.name || null } : null;
      // the same phone scanned twice: every message would arrive twice, keep the older connection
      const twin = [...accounts.values()].find((a) => a !== acc && a.state.status === "connected" && numberOf(a.state.me) && numberOf(a.state.me) === numberOf(who));
      if (twin && acc.id !== "main") {
        note(acc, `номер +${numberOf(who)} уже подключён (№${twin.id === "main" ? 1 : twin.id}) — второй вход убран`);
        try { await me.logout(); } catch (e) { /* closing anyway */ }
        dropAccount(acc, `номер +${numberOf(who)} уже подключён`);
        return;
      }
      acc.linked = true;
      state.status = "connected";
      state.qr = null;
      state.error = null;
      state.since = Date.now();
      state.me = who;
      state.code = null;
      note(acc, "подключено: " + ((who && who.id) || ""));
      log(`[${acc.id}] connected as`, who && who.id);
      post(acc, { event: "status", status: "connected", me: who });
    }
    if (u.connection === "close") {
      const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output
        ? u.lastDisconnect.error.output.statusCode : 0;
      const loggedOut = code === DisconnectReason.loggedOut;
      const why = (u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.message) || "";
      state.code = code || null;
      state.error = [code ? `${code}${CODE_RU[code] ? " — " + CODE_RU[code] : ""}` : "", why].filter(Boolean).join(" · ") || null;
      note(acc, "соединение закрыто: " + (state.error || "без кода"));
      log(`[${acc.id}] connection closed, code`, code, why);
      if (loggedOut && acc.id !== "main" && acc.linked) {
        // an added number unlinked on its phone: it is gone, the owner adds it again if needed
        state.status = "logged_out";
        dropAccount(acc, "устройство отвязано на телефоне");
      } else if (loggedOut) {
        // unlinked from the phone: forget the session and show a fresh QR
        state.status = "logged_out";
        state.me = null;
        acc.linked = false;
        clearAuth(acc.dir);
        post(acc, { event: "status", status: "logged_out" });
        reconnect(2000);
      } else {
        state.status = "reconnecting";
        post(acc, { event: "status", status: "reconnecting" });
        if (code === 405) {  // the version was refused: take it from the other source, and do not hammer WhatsApp
          acc.versionTurn += 1;
          state.error = "WhatsApp отклонил версию клиента (405), пробую другую";
        }
        reconnect(code === DisconnectReason.restartRequired ? 500 : code === 405 ? 15000 : 5000);
      }
    }
  });

  // missed calls: WhatsApp reports the call's end; "timeout" = nobody answered, "reject" = declined on the phone
  const seenCalls = new Map();
  me.ev.on("call", (calls) => {
    for (const c of calls || []) {
      try {
        if (!c || !c.id || !["timeout", "reject"].includes(c.status) || c.isGroup) continue;
        if (seenCalls.has(c.id)) continue;
        seenCalls.set(c.id, Date.now());
        if (seenCalls.size > 500) for (const [k, t] of seenCalls) { if (Date.now() - t > 3600000) seenCalls.delete(k); }
        const from = c.from || c.chatId;
        if (!from) continue;
        post(acc, { event: "call", jid: jidNormalizedUser(from), id: c.id, status: c.status, video: !!c.isVideo, at: (c.date instanceof Date ? c.date : new Date()).toISOString() });
      } catch (e) { log("call event", e.message); }
    }
  });

  me.ev.on("messages.upsert", async ({ messages, type }) => {
    for (const m of messages) {
      try {
        const msg = await parse(acc, m, { download: true });
        if (msg && msg.edit) post(acc, { event: "edit", id: msg.id, text: msg.text });
        else if (msg) post(acc, { event: "message", message: msg, notify: type === "notify" });
      } catch (e) {
        log("message parse failed", e.message);
      }
    }
  });

  // the phone's recent chats on first link, so the inbox doesn't start empty
  me.ev.on("messaging-history.set", async ({ messages, contacts, syncType }) => {
    if (syncType === ON_DEMAND) { await earlier(acc, messages || []); return; }
    const cutoff = Date.now() - HISTORY_DAYS * 86400000;
    const batch = [];
    for (const m of messages || []) {
      try {
        const msg = await parse(acc, m, { download: false });
        if (msg && !msg.edit && Date.parse(msg.at) >= cutoff) batch.push(msg);
      } catch (e) { /* skip */ }
    }
    const names = [];
    for (const c of contacts || []) {
      const nm = c.name || c.notify || c.verifiedName;
      if (c.id && nm && !isJidGroup(c.id)) names.push({ jid: await phoneJid(acc, c.id, c.phoneNumber), name: nm, saved: !!c.name });
    }
    for (let i = 0; i < batch.length; i += 200) {
      post(acc, { event: "history", messages: batch.slice(i, i + 200) });
    }
    if (names.length) post(acc, { event: "contacts", contacts: names });
    if (batch.length) log(`[${acc.id}] history:`, batch.length, "messages");
  });

  me.ev.on("contacts.upsert", async (list) => {
    const names = [];
    for (const c of list || []) {
      const nm = c.name || c.notify || c.verifiedName;
      if (c.id && nm && !isJidGroup(c.id)) names.push({ jid: await phoneJid(acc, c.id, c.phoneNumber), name: nm, saved: !!c.name });
    }
    if (names.length) post(acc, { event: "contacts", contacts: names });
  });

  // ✓ / ✓✓ / blue ticks for what we sent
  me.ev.on("messages.update", (updates) => {
    for (const { key, update } of updates || []) {
      if (!key || !key.fromMe || update.status == null) continue;
      post(acc, { event: "ack", id: key.id, status: STATUS[update.status] || "sent" });
    }
  });
}

function failed(acc, e) {
  acc.state.status = "error";
  acc.state.error = e.message;
  log(`[${acc.id}] connect failed:`, e.message);
  if (!acc.removed) acc.reconnectTimer = setTimeout(() => connect(acc).catch((err) => failed(acc, err)), 10000);
}

function start(acc) {
  connect(acc).catch((e) => failed(acc, e));
}

// ---- older messages of one chat, asked from the phone --------------------------------
// The phone sends only the last weeks when the number is linked. WhatsApp Web asks it for more, chat by chat:
// «N messages before this one»; the answer comes later as a history event. The phone has to be online.
const ON_DEMAND = 6;  // HistorySyncType.ON_DEMAND
async function earlier(acc, messages) {
  let n = 0;
  const files = [];
  const plain = [];
  const jids = new Set();
  for (const m of messages) {
    try {
      const msg = await parse(acc, m, { download: false });
      if (!msg || msg.edit) continue;
      jids.add(msg.jid);
      if (msg.kind !== "reaction") n += 1;
      if (["image", "video", "audio", "document", "sticker"].includes(msg.kind)) files.push(m); else plain.push(msg);
    } catch (e) { /* skip */ }
  }
  if (plain.length) post(acc, { event: "history", messages: plain });
  for (const w of [...acc.waits]) if (!jids.size || jids.has(w.jid)) w.got(n);
  // each file on its own, a few at a time: an old one may have to be uploaded by the phone again
  const next = async () => {
    for (let m = files.shift(); m; m = files.shift()) {
      let msg = null;
      try { msg = await within(parse(acc, m, { download: true }), 30000); } catch (e) { msg = await parse(acc, m, { download: false }).catch(() => null); }
      if (msg) post(acc, { event: "history", messages: [msg] });
    }
  };
  await Promise.all([next(), next(), next(), next()]);
  log(`[${acc.id}] earlier messages from the phone:`, n);
}

async function askEarlier(acc, b) {
  const jid = toJid(b.jid);
  const at = Date.parse(b.at);
  if (!b.id || !at) throw new Error("нет сообщения, от которого искать");
  let lid = b.lid || null;
  try { lid = lid || (await acc.sock.signalRepository.lidMapping.getLIDForPN(jid)); } catch (e) { /* unknown */ }
  return new Promise((resolve, reject) => {
    let timer = null;
    const w = { jid, got: (n) => { if (n) end(n); else { clearTimeout(timer); timer = setTimeout(() => end(0), 4000); } } };
    const end = (n) => { clearTimeout(timer); acc.waits.delete(w); resolve(n); };
    acc.waits.add(w);
    timer = setTimeout(() => end(null), 25000);  // null: the phone did not answer
    // the phone may keep the chat under the number or under the private LID: both are asked, the one it knows answers
    const chats = [...new Set([lid && jidNormalizedUser(lid), jid].filter(Boolean))];
    Promise.allSettled(chats.map((remoteJid) => acc.sock.fetchMessageHistory(50, { remoteJid, id: String(b.id), fromMe: !!b.from_me }, at)))
      .then((r) => { if (r.every((x) => x.status === "rejected")) { clearTimeout(timer); acc.waits.delete(w); reject(r[0].reason); } });
  });
}

// ---- HTTP API for the backend ---------------------------------------------------
function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 1e6) reject(new Error("too large"));
    });
    req.on("end", () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); }
    });
  });
}

function reply(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

function toJid(to) {
  if (!to) throw new Error("no recipient");
  if (to.includes("@")) return to;
  const digits = String(to).replace(/\D/g, "");
  if (digits.length < 7) throw new Error("bad phone number");
  return digits + "@s.whatsapp.net";
}

function pick(account) {
  const id = account == null || account === "" ? "main" : String(account);
  const acc = accounts.get(id);
  if (!acc) throw Object.assign(new Error(`WhatsApp №${id} не подключён (номер убран)`), { code: 404 });
  return acc;
}

function requireOpen(acc) {
  if (acc.state.status !== "connected" || !acc.sock) {
    throw Object.assign(new Error(acc.id === "main" ? "WhatsApp не подключён" : `WhatsApp №${acc.id} не подключён`), { code: 503 });
  }
}

const server = http.createServer(async (req, res) => {
  const secret = req.headers["x-inbox-secret"] || "";
  const ok = secret.length === SECRET.length && crypto.timingSafeEqual(Buffer.from(secret), Buffer.from(SECRET));
  if (!ok) return reply(res, 403, { error: "forbidden" });
  try {
    if (req.method === "GET" && req.url === "/status") {
      // the main account at the top level (older servers read only that), every number in accounts
      const main = accounts.get("main");
      return reply(res, 200, { ...main.state, linked: main.linked, queued: queue.length, accounts: [...accounts.values()].map(summary) });
    }
    if (req.method === "POST" && req.url === "/accounts") {
      // «Добавить номер»: a new session that shows its own QR code
      const pending = [...accounts.values()].find((a) => a.id !== "main" && !a.linked && a.state.status !== "connected");
      if (pending) return reply(res, 200, { id: pending.id, existing: true });  // one unscanned number at a time
      const id = nextId();
      const acc = newAccount(id, path.join(EXTRA_DIR, id));
      note(acc, "номер добавлен — жду QR-код");
      start(acc);
      return reply(res, 200, { id });
    }
    const b = req.method === "POST" ? await readJson(req) : {};
    const acc = pick(b.account);
    if (req.method === "POST" && req.url === "/check") {
      // does this number have WhatsApp? → its canonical jid
      requireOpen(acc);
      const digits = String(b.phone || "").replace(/\D/g, "");
      const [r] = (await acc.sock.onWhatsApp(digits)) || [];
      return reply(res, 200, r && r.exists ? { exists: true, jid: jidNormalizedUser(r.jid) } : { exists: false });
    }
    if (req.method === "POST" && req.url === "/send") {
      requireOpen(acc);
      const jid = toJid(b.jid);
      let content;
      if (b.media) {
        const file = path.join(MEDIA_DIR, path.basename(b.media));
        const buf = fs.readFileSync(file);
        const mime = b.mime || "application/octet-stream";
        if (mime.startsWith("image/") && mime !== "image/gif") content = { image: buf, caption: b.text || undefined, mimetype: mime };
        else if (mime.startsWith("video/")) content = { video: buf, caption: b.text || undefined, mimetype: mime };
        else if (mime.startsWith("audio/")) content = { audio: buf, mimetype: mime, ptt: !!b.voice };
        else content = { document: buf, mimetype: mime, fileName: b.file_name || path.basename(file), caption: b.text || undefined };
      } else {
        if (!b.text || !String(b.text).trim()) throw new Error("empty message");
        content = { text: String(b.text) };
      }
      const opts = {};
      if (b.quoted_id) {
        opts.quoted = {
          key: { remoteJid: jid, id: b.quoted_id, fromMe: !!b.quoted_from_me },
          message: { conversation: b.quoted_text || "" },
        };
      }
      const sent = await acc.sock.sendMessage(jid, content, opts);
      return reply(res, 200, { id: sent.key.id, jid: jidNormalizedUser(sent.key.remoteJid || jid), at: tsOf(sent), account: acc.id });
    }
    if (req.method === "POST" && (req.url === "/edit" || req.url === "/delete")) {
      // our own message: WhatsApp lets the sender edit for ~15 minutes and delete for everyone for ~2 days
      requireOpen(acc);
      const jid = toJid(b.jid);
      const key = { remoteJid: jid, fromMe: true, id: String(b.id) };
      if (req.url === "/edit") {
        if (!b.text || !String(b.text).trim()) throw new Error("empty message");
        await acc.sock.sendMessage(jid, { text: String(b.text), edit: key });
      } else {
        await acc.sock.sendMessage(jid, { delete: key });
      }
      return reply(res, 200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/history") {
      requireOpen(acc);
      const count = await askEarlier(acc, b);
      return reply(res, 200, { count: count || 0, answered: count != null });
    }
    if (req.method === "POST" && req.url === "/read") {
      if (acc.state.status !== "connected") return reply(res, 200, { ok: false });
      const keys = (b.ids || []).map((id) => ({ remoteJid: toJid(b.jid), id, fromMe: false }));
      if (keys.length) await acc.sock.readMessages(keys);
      return reply(res, 200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/logout") {
      // «Выйти»: the device disappears from the phone's linked devices too
      try { if (acc.sock && acc.state.status === "connected") await within(acc.sock.logout(), 10000); } catch (e) { /* already gone */ }
      if (acc.id !== "main") {
        dropAccount(acc, "вышли из CRM");
        return reply(res, 200, { ok: true, removed: true });
      }
      clearTimeout(acc.reconnectTimer);
      try { if (acc.sock) acc.sock.end(undefined); } catch (e) { /* closed */ }
      acc.sock = null;
      clearAuth(acc.dir);
      acc.linked = false;
      acc.state.status = "logged_out";
      acc.state.me = null;
      note(acc, "вышли из CRM — покажу новый QR-код");
      post(acc, { event: "status", status: "logged_out", by: "crm" });
      acc.reconnectTimer = setTimeout(() => start(acc), 1500);
      return reply(res, 200, { ok: true });
    }
    return reply(res, 404, { error: "not found" });
  } catch (e) {
    log("api error", req.url, e.message);
    return reply(res, e.code === 503 || e.code === 404 ? e.code : 400, { error: e.message });
  }
});

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    log(`port ${PORT} is busy — the bridge is already running (or set WA_BRIDGE_PORT)`);
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, "127.0.0.1", () => {
  log(`Nova WhatsApp bridge on http://127.0.0.1:${PORT} → ${BACKEND}`);
  if (!asleep()) return connectAll();
  log("Nova works on the cloud server: this bridge waits (backend/standby.py)");
  const t = setInterval(() => { if (!asleep()) { clearInterval(t); connectAll(); } }, 60000);
});

// a copy that stepped aside for the cloud server keeps its hands off WhatsApp too
function asleep() { return ENV.NOVA_DOCKER !== "1" && ENV.NOVA_STANDBY !== "0" && fs.existsSync(path.join(ROOT, "data", "standby.json")); }

function connectAll() {
  start(newAccount("main", AUTH_DIR));
  // the added numbers: one folder each
  let extra = [];
  try { extra = fs.readdirSync(EXTRA_DIR, { withFileTypes: true }).filter((d) => d.isDirectory() && /^\d+$/.test(d.name)).map((d) => d.name); } catch (e) { /* none yet */ }
  for (const id of extra.sort((a, b) => a - b)) {
    // an unscanned leftover (the bridge restarted before the scan): drop it instead of showing QR codes forever
    let linked = false;
    try { linked = !!JSON.parse(fs.readFileSync(path.join(EXTRA_DIR, id, "creds.json"), "utf8")).me; } catch (e) { /* no session */ }
    if (!linked) { try { fs.rmSync(path.join(EXTRA_DIR, id), { recursive: true, force: true }); } catch (e) { /* skip */ } continue; }
    start(newAccount(id, path.join(EXTRA_DIR, id)));
  }
  if (extra.length) log("accounts:", [...accounts.keys()].join(", "));
}

process.on("unhandledRejection", (e) => log("unhandled:", e && e.message ? e.message : e));
