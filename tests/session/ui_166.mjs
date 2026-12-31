// v166: voice player and guest panel. Local server on :8000 with three voice messages (3, 20, 5 s) in the first two chats.
import { createRequire } from "module"; const require = createRequire(import.meta.url);
const { chromium } = require("/opt/node22/lib/node_modules/playwright");
const ok = (c, t) => { if (!c) { console.log("FAIL", t); process.exitCode = 1; } };
const b = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
await Promise.all([["pc", 1470, 880, false], ["ph", 393, 852, true]].map(async ([n, w, h, touch], ix) => {
  const p = await (await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch })).newPage(); p.setDefaultTimeout(9000);
  p.on("pageerror", (e) => ok(false, n + " " + e.message));
  const base = "http://127.0.0.1:8000/crm/", shot = (k) => process.env.SHOT && p.screenshot({ path: `${process.env.SHOT}/v_${n}_${k}.png` });
  await p.goto(base); await p.fill("#auth-email", "admin@novahome.uz"); await p.fill("#auth-pass", "secret123"); await p.click("#auth-btn"); await p.waitForSelector("#app:not(.hidden)");
  await p.goto(base + "#messages"); const f = p.frameLocator("iframe.inbox-frame").first(); await f.locator("[data-chat]", { hasText: ix ? "Ольга" : "Ахмед" }).first().click(); await f.locator("#msgs [data-voice]").first().waitFor(); await p.waitForTimeout(1500);
  const v = f.locator("#msgs [data-voice]"), d = (i) => v.nth(i).locator(".ib-vo__d").innerText();
  ok(await v.count() === 3 && await d(1) === "0:20", `${n} length ${await d(1)}`); await shot("chat");
  await v.nth(1).locator(".ib-vo__p").click(); await p.waitForTimeout(2300); ok(await d(1) === "0:02" || await d(1) === "0:01", `${n} position ${await d(1)}`);
  ok(await f.locator("#player").isVisible(), "no player"); await shot("play");
  await f.locator('[data-pl="rate"]').click(); await shot("rate"); await f.locator('[data-rate="2"]').click(); ok(await f.locator(".ib-pl__s i").innerText() === "2×", "rate");
  const wb = await v.nth(1).locator(".ib-vo__w").boundingBox(); await p.mouse.click(wb.x + wb.width / 2, wb.y + 10); await p.waitForTimeout(200); const at = parseInt((await d(1)).split(":")[1], 10); ok(at >= 9 && at <= 12, `${n} seek ${at}`);
  await f.locator('[data-pl="next"]').click(); await p.waitForTimeout(400); ok(await v.nth(2).locator(".ib-vo__p").getAttribute("data-on") === "true", "next");
  await f.locator('[data-pl="play"]').click(); await p.waitForTimeout(150); ok(await v.nth(2).locator(".ib-vo__p").getAttribute("data-on") === "false", "pause");
  ok(await f.locator("#msgs .ib-m__tr").count() === 1, "text shown"); await v.nth(0).locator(".ib-vo__t").click(); ok(await f.locator("#msgs .ib-m__tr").count() === 0, "text folds"); await v.nth(0).locator(".ib-vo__t").click();
  await v.nth(0).locator(".ib-vo__p").click(); await p.waitForTimeout(2300); ok(await v.nth(1).locator(".ib-vo__p").getAttribute("data-on") === "true", "the next one plays by itself");
  await f.locator('[data-pl="rate"]').click(); await f.locator('[data-rate="1"]').click();
  if (n === "pc") { await p.goto(base + "#home"); await p.waitForTimeout(900); await p.goto(base + "#messages"); await p.waitForTimeout(400); ok(await f.locator('[data-pl="play"]').getAttribute("data-on") === "false", "pauses on another page"); await f.locator('[data-pl="play"]').click(); }
  await f.locator("#msgs").evaluate((e) => { e.scrollTop = 1e6; });
  // guest card
  await f.locator("#who").click(); await f.locator(".ib-gi__sh").waitFor(); await p.waitForTimeout(500); await shot("info");
  if (n === "pc") { const c = await f.locator("#conv").boundingBox(), i = await f.locator("#info").boundingBox(); ok(c.x + c.width <= i.x + 1, "panel covers the chat"); }
  await f.locator('[data-gi="edit"]').click(); await f.locator("#ge-city").fill("Дубай, ОАЭ"); await f.locator("#ge-email").fill("guest@example.com"); await f.locator("#ge-telegram").fill("demo_guest"); await f.locator("#ge-notes").fill("Просит поздний выезд"); await shot("edit"); await f.locator("#ge-save").click(); await f.locator(".ib-gi__top").waitFor(); await p.waitForTimeout(400);
  ok((await f.locator("#info").innerText()).includes("Дубай, ОАЭ"), "saved"); await p.waitForTimeout(3300); await shot("full");
  await f.locator('[data-gi-tab="voice"]').click(); ok(await f.locator("#info [data-voice]").count() === 3, "voices in the card"); await p.waitForTimeout(500); await f.locator("#info").evaluate((e) => { e.scrollTop = 9999; }); await shot("voices");
  await f.locator('[data-gi-tab="files"]').click(); ok((await f.locator("#info").innerText()).includes("Инструкция по заселению.pdf"), "files"); await f.locator('[data-gi-tab="media"]').click(); await f.locator("[data-gi-zoom]").first().click(); ok(await f.locator(".ib-lb__cnt").innerText() === "1 / 4", "photos"); await f.locator(".ib-lb__x").click();
  await f.locator('[data-gi="close"]').click(); ok(!(await f.locator("#info").isVisible()), "closed"); await f.locator('[data-pl="stop"]').click(); ok(await f.locator("#player").count() === 0, "player closes");
  console.log(n, "done");
}));
await b.close(); if (!process.exitCode) console.log("ui 166 OK");
