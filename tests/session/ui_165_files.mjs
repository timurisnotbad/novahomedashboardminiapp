// v165: drag & drop, paperclip and paste → one confirmation window, then a bubble with percent, megabytes and cancel.
// Local server on :8000; SHOT=<dir> keeps screenshots; BRIDGE=1 when a fake WhatsApp bridge is running.
import { createRequire } from "module"; const require = createRequire(import.meta.url);
const { chromium } = require("/opt/node22/lib/node_modules/playwright");
const ok = (c, t) => { if (!c) { console.log("FAIL", t); process.exitCode = 1; } };
const b = await chromium.launch();
await Promise.all([["pc", 1280, 860], ["ph", 393, 852]].map(async ([n, w, h], ix) => {
  const p = await (await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2 })).newPage(); p.setDefaultTimeout(9000);
  p.on("pageerror", (e) => ok(false, e.message)); p.on("dialog", (d) => { ok(false, "dialog " + d.message()); d.dismiss(); });
  const base = "http://127.0.0.1:8000/crm/", sent = []; let fail = "";
  const mock = (r) => { const q = r.request().headers(), name = decodeURIComponent(q["x-file-name"]); if (name === fail) { fail = ""; return r.abort(); } sent.push([name, decodeURIComponent(q["x-caption"])]); return r.fulfill({ json: null }); };
  const FILE = "**/api/inbox/chats/*/file"; await p.route(FILE, mock);
  await p.goto(base); await p.fill("#auth-email", "admin@novahome.uz"); await p.fill("#auth-pass", "secret123"); await p.click("#auth-btn"); await p.waitForSelector("#app:not(.hidden)");
  await p.goto(base + "#messages"); const f = p.frameLocator("iframe.inbox-frame").first(); await f.locator("[data-chat]").nth(ix).click(); await f.locator("#text").waitFor(); await p.waitForTimeout(600);
  const fr = p.frames().find((x) => x.url().includes("inbox")), closed = () => f.locator("#modal").evaluate((e) => e.classList.contains("hidden"));
  const drag = (sel, type, names) => fr.evaluate(async ([sel, type, names]) => {
    const dt = new DataTransfer(); for (const nm of names) { let blob = new Blob(["%PDF demo"], { type: "application/pdf" }); if (/png$/.test(nm)) { const c = document.createElement("canvas"); c.width = 600; c.height = 380; const x = c.getContext("2d"); x.fillStyle = "#8FB7A0"; x.fillRect(0, 0, 600, 380); x.fillStyle = "#F3E3C3"; x.fillRect(60, 150, 480, 170); blob = await new Promise((r) => c.toBlob(r)); } dt.items.add(new File([blob], nm, { type: blob.type })); }
    return !document.querySelector(sel).dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt })); }, [sel, type, names]);
  const shot = (k) => process.env.SHOT && p.screenshot({ path: `${process.env.SHOT}/f_${n}_${k}.png` });
  const pick = (name, mb) => f.locator("#file").setInputFiles([{ name, mimeType: "application/pdf", buffer: Buffer.alloc(Math.round(mb * 1048576), 7) }]);
  await f.locator("#text").fill("Инструкция по заселению");
  ok(await drag("#msgs", "dragover", ["a.pdf"]), "page would open the file"); ok(await f.locator("#drop").isVisible(), "no drop zone"); await shot("drop");
  await p.waitForTimeout(900); ok(!(await f.locator("#drop").isVisible()), "drop zone stays");
  ok(await drag("#chat-list", "drop", ["x.pdf"]), "list: file opened"); ok(await closed(), "dropped past the chat");
  await drag("#msgs", "drop", ["Заселение.pdf", "Дверь.png", "Карта.pdf"]); await f.locator("#up-list").waitFor(); await p.waitForTimeout(400);
  ok(sent.length === 0, "sent without asking"); ok(await f.locator("#up-cap").inputValue() === "Инструкция по заселению", "caption"); ok((await f.locator(".ib-up__h b").innerText()) === "3 файла", "title"); await shot("many");
  await f.locator("[data-up-del]").nth(2).click(); fail = "Дверь.png"; await f.locator("#up-go").click(); await p.waitForTimeout(900);
  ok(JSON.stringify(sent) === JSON.stringify([["Заселение.pdf", "Инструкция по заселению"]]), "first " + JSON.stringify(sent));
  ok(await closed() && await f.locator(".ib-upb.fail").count() === 1, "failed bubble"); ok(await f.locator("#text").inputValue() === "", "composer"); await shot("fail");
  await f.locator("[data-up-again]").click(); await p.waitForTimeout(500);
  ok(sent.length === 2 && sent[1][0] === "Дверь.png" && await f.locator(".ib-upb").count() === 0, "retry " + JSON.stringify(sent));
  await f.locator("#text").fill("не терять"); await pick("s.pdf", 0.1); await f.locator("#up-list").waitFor(); await f.locator(".ib-up__h [data-close]").click();
  ok(sent.length === 2 && await f.locator("#text").inputValue() === "не терять", "cancel"); await f.locator("#text").fill("");
  await pick("big.pdf", 31); await p.waitForTimeout(300); ok(sent.length === 2 && await closed(), "31 MB");
  ok(await p.evaluate(() => { const dt = new DataTransfer(); dt.items.add(new File(["x"], "a.pdf")); return !document.body.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt })); }), "CRM shell opens the file");
  await p.waitForTimeout(3300);  // the toast goes away
  // the real server over a slow line
  await p.unroute(FILE, mock);
  const cdp = await p.context().newCDPSession(p); await cdp.send("Network.enable"); await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 20, downloadThroughput: -1, uploadThroughput: 700 * 1024 });
  const rows = () => f.locator("#msgs [data-mid]").count(), t = () => f.locator("[data-up-t]").first().innerText();
  if (n === "pc") {
    await f.locator("#text").fill("Спасибо"); await f.locator("#emo-btn").click(); await f.locator('.ib-emo [data-emo="🙏"]').first().click(); await f.locator('.ib-emo [data-emo="🔑"]').first().click(); await p.waitForTimeout(300); await shot("emo");
    ok(await f.locator("#text").inputValue() === "Спасибо🙏🔑", "emoji text"); await p.keyboard.press("Escape"); ok(await f.locator(".ib-emo").count() === 0, "emoji panel closes");
    await f.locator("#text").fill("");
  }
  const had = await f.locator("#msgs .ib-row", { hasText: "Инструкция.pdf" }).count();
  await pick("Инструкция.pdf", 3); await f.locator("#up-list").waitFor(); await p.waitForTimeout(300); await shot("one"); await f.locator("#up-cap").fill("Как попасть в квартиру"); if (n === "pc") { await f.locator("#up-emo").click(); await f.locator('.ib-emo [data-emo="🏠"]').first().click(); await p.waitForTimeout(200); await shot("capemo"); ok(await f.locator("#up-cap").inputValue() === "Как попасть в квартиру🏠", "emoji caption"); } await f.locator("#up-go").click();
  await p.waitForTimeout(1900); const a = await t(); await shot("prog"); await p.waitForTimeout(1000); const c = await t();
  ok(/^\d+% · [\d,]+ (КБ|МБ) из 3,0 МБ$/.test(a) && parseInt(c) > parseInt(a), `progress «${a}» «${c}»`);
  await p.waitForFunction(() => !document.querySelector("iframe.inbox-frame").contentDocument.querySelector(".ib-upb"), null, { timeout: 12000 }).catch(() => ok(false, "bubble stays"));
  await p.waitForTimeout(500); const doc = f.locator("#msgs .ib-row", { hasText: "Инструкция.pdf" }); ok(await doc.count() === had + 1, "one message, got " + await doc.count());
  ok((await doc.last().locator(".ib-m__err").count() === 0) === !!process.env.BRIDGE, "server result"); await shot("sent");
  const k = await rows(); await pick("Отмена.pdf", 3); await f.locator("#up-go").click(); await p.waitForTimeout(900); await f.locator("[data-up-stop]").click(); await p.waitForTimeout(1500);
  ok(await rows() === k && await f.locator(".ib-upb").count() === 0, "cancelled upload is not sent");
  console.log(n, "done", a);
}));
await b.close(); if (!process.exitCode) console.log("ui 165 OK");
