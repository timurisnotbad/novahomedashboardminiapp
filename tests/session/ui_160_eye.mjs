// v161: «Скрыть данные» (Настройки → Я): part = money, phones, names; all = every figure; and back without a trace.
// SP=<dir for screenshots>, NAMES="Имя Фамилия|…" = guests of the test base
import { createRequire } from "module";
const { chromium } = createRequire(import.meta.url)(process.env.PW || "playwright");
const U = "http://127.0.0.1:8000/crm/", SP = process.env.SP || ".", NAMES = (process.env.NAMES || "").split("|").filter(Boolean);
const PAGES = ["home", "messages", "bookings", "cash", "clients", "deals", "tasks", "reg", "analytics", "analytics/review", "analytics/staff", "analytics/debts", "settings"];
const MONEY = /\$[ \u00a0]?\d|\d[ \u00a0]?(?:\$|€|сум(?![а-я])|млн)|\+\d[\d ()-]{7,}\d|(?:\d{4} ){3}\d{4}|AB1234567|@example/, PCT = /\d[ \u00a0]?%/;
const b = await chromium.launch(); let bad = 0; const no = (...a) => { bad++; console.log("BAD", ...a); };
await Promise.all([["ph", { width: 393, height: 852 }], ["pc", { width: 1440, height: 900 }]].map(async ([n, viewport]) => {
  const p = await (await b.newContext({ viewport, isMobile: n === "ph", hasTouch: n === "ph", deviceScaleFactor: 2 })).newPage(); p.setDefaultTimeout(9000); p.on("pageerror", (e) => no(n, "page error", e.message));
  await p.goto(U); await p.fill("#auth-email", "admin@novahome.uz"); await p.fill("#auth-pass", "secret123"); await p.click("#auth-btn"); await p.waitForSelector("#app:not(.hidden)"); await p.waitForTimeout(1000);
  const text = () => p.evaluate(() => { const h = location.hash, f = document.querySelector(h.startsWith("#cash") ? "iframe[src*='/cash']" : h.startsWith("#messages") ? "iframe[src*='/inbox']" : "none"); return document.getElementById("main").innerText + "\n" + (f && f.contentDocument.body ? f.contentDocument.body.innerText : ""); });
  const set = async (m) => { await p.evaluate((m) => window.NH.eye.set(m), m); await p.waitForTimeout(70); };
  const check = (r, m, t) => {
    const x = t.match(MONEY) || (m === "all" && !/settings/.test(r) && t.match(PCT)); if (x) no(n, r, m, "visible:", t.slice(Math.max(0, x.index - 30), x.index + 30).replace(/\n/g, " | "));
    for (const w of NAMES) { if (t.includes(w)) no(n, r, m, "name:", w); }
  };
  const pages = [...PAGES]; const chats = await p.evaluate(() => fetch("/api/inbox/chats?limit=10", { credentials: "include" }).then((r) => r.json())); const c0 = (chats.chats || chats)[0]; if (c0) pages.splice(2, 0, "messages/" + c0.id);
  for (const r of pages) {
    await p.goto(U + "#" + r); await p.waitForTimeout(/cash|messages/.test(r) ? 1500 : 900);
    const a = await text(), out = [];
    for (const m of ["part", "all"]) {
      await set(m); const t = await text(); check(r, m, t); out.push((t.match(/•••/g) || []).length, (t.match(/Гость/g) || []).length);
      if (PCT.test(a) && m === "part" && !PCT.test(t)) no(n, r, "percentages must stay in part");
      if (r === "home" || r.startsWith("messages") || (r === "deals" && m === "part")) await p.screenshot({ path: `${SP}/eye_${n}_${r.replace(/\/\d+/, "-open").replace("/", "-")}_${m}.png` });
    }
    await set(""); if (await text() !== a) no(n, r, "text changed after showing again");
    console.log(n, r, "money:", MONEY.test(a), "part •/Гость:", out[0], out[1], "all:", out[2], out[3]);
  }
  await p.goto(U + "#settings"); await p.waitForTimeout(600); await p.locator('[data-eye="part"]').click(); await p.waitForTimeout(150); await p.locator("#eye-seg").scrollIntoViewIfNeeded(); await p.screenshot({ path: `${SP}/eye_${n}_settings.png` });
  await p.reload(); await p.waitForTimeout(1200); if (!await p.locator('[data-eye="part"].is-on').count()) no(n, "the choice is forgotten after a reload");
  for (const r of ["home", "clients", "deals"]) { await p.goto(U + "#" + r); await p.waitForTimeout(900); check(r, "fresh", await text()); }
  await p.locator("[data-deal]").first().click(); await p.waitForTimeout(700); check("deal sheet", "part", await p.evaluate(() => document.getElementById("modal-card").innerText));
}).map((x, i) => x.catch((e) => no(i ? "pc" : "ph", "stopped:", String(e.message).split("\n")[0]))));
await b.close(); console.log(bad ? "FAIL " + bad : "OK"); process.exit(bad ? 1 : 0);
