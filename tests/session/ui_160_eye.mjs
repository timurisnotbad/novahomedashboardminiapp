// v160: the switch «Скрыть цифры» in Настройки hides figures on every page and gives them back unchanged. SP=<dir for screenshots>
import { createRequire } from "module";
const { chromium } = createRequire(import.meta.url)(process.env.PW || "playwright");
const U = "http://127.0.0.1:8000/crm/", SP = process.env.SP || ".";
const PAGES = ["home", "bookings", "cash", "clients", "deals", "tasks", "analytics", "analytics/review", "analytics/staff", "analytics/debts", "settings"];
const LEFT = /\$[ \u00a0]?\d|\d[ \u00a0]?(?:\$|%|€|сум(?![а-я])|млн)|\+\d[\d\s()-]{7,}\d/;
const b = await chromium.launch(); let bad = 0; const mark = (n, e) => { bad++; console.log(n, "stopped:", String(e.message).split("\n")[0]); };
await Promise.all([["ph", { width: 393, height: 852 }], ["pc", { width: 1440, height: 900 }]].map(async ([n, viewport]) => {
  const p = await (await b.newContext({ viewport, isMobile: n === "ph", hasTouch: n === "ph", deviceScaleFactor: 2 })).newPage(); p.setDefaultTimeout(9000); p.on("pageerror", (e) => { bad++; console.log(n, "page error", e.message); });
  await p.goto(U); await p.fill("#auth-email", "admin@novahome.uz"); await p.fill("#auth-pass", "secret123"); await p.click("#auth-btn"); await p.waitForSelector("#app:not(.hidden)"); await p.waitForTimeout(1200);
  const text = () => p.evaluate(() => { const f = document.querySelector("iframe[src*='/cash']"); return document.getElementById("main").innerText + "\n" + (location.hash === "#cash" && f ? f.contentDocument.body.innerText : ""); });
  for (const r of PAGES) {
    await p.goto(U + "#" + r); await p.waitForTimeout(r === "cash" ? 1500 : 1000);
    const a = await text(); await p.evaluate(() => window.NH.eye.toggle()); await p.waitForTimeout(60); const h = await text();
    if (["home", "cash", "analytics"].includes(r) || (n === "ph" && r === "analytics/review")) await p.screenshot({ path: `${SP}/eye_${n}_${r.replace("/", "-")}.png` });
    const m = h.match(LEFT); if (m) { bad++; console.log(n, r, "still visible:", h.slice(Math.max(0, m.index - 30), m.index + 30).replace(/\n/g, " | ")); }
    if (LEFT.test(a) && !h.includes("•••")) { bad++; console.log(n, r, "nothing hidden"); }
    await p.evaluate(() => window.NH.eye.toggle()); await p.waitForTimeout(60);
    if (await text() !== a) { bad++; console.log(n, r, "text changed after showing again"); }
    console.log(n, r, "had figures:", LEFT.test(a), "masks:", (h.match(/•••/g) || []).length);
  }
  await p.goto(U + "#settings"); await p.waitForTimeout(600); await p.locator("input[data-eye]").click(); await p.screenshot({ path: `${SP}/eye_${n}_settings.png` });
  if (!await p.evaluate(() => window.NH.eye.hidden)) { bad++; console.log(n, "the switch does not work"); }
  await p.goto(U + "#deals"); await p.waitForTimeout(700); await p.locator("[data-deal]").first().click(); await p.waitForTimeout(700);
  if (/\$\s?\d/.test(await p.evaluate(() => document.getElementById("modal-card").innerText))) { bad++; console.log(n, "a sheet shows money"); }
  await p.reload(); await p.waitForTimeout(1500); if (LEFT.test(await text())) { bad++; console.log(n, "shown after reload"); }
  await p.goto(U + "#settings"); await p.waitForTimeout(600); if (!await p.locator("input[data-eye]").isChecked()) { bad++; console.log(n, "the switch forgot its state"); }
  await p.locator("label.n-op", { hasText: "Скрыть цифры" }).click(); if (await p.evaluate(() => window.NH.eye.hidden)) { bad++; console.log(n, "the row does not switch off"); }
}).map((x, i) => x.catch((e) => mark(i ? "pc" : "ph", e))));
await b.close(); console.log(bad ? "FAIL " + bad : "OK"); process.exit(bad ? 1 : 0);
