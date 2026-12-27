// v162: every [data-info] in Аналитика opens a sheet. SP=<dir for screenshots>
import { createRequire } from "module";
const { chromium } = createRequire(import.meta.url)(process.env.PW || "playwright");
const U = "http://127.0.0.1:8000/crm/", SP = process.env.SP || "."; let bad = 0;
const b = await chromium.launch();
await Promise.all([["ph", 393, 852], ["pc", 1440, 900]].map(async ([n, width, height]) => {
  const c = await b.newContext({ viewport: { width, height }, deviceScaleFactor: 2 }), p = await c.newPage(); p.setDefaultTimeout(9000);
  p.on("pageerror", (e) => { bad++; console.log(n, "page error", e.message); });
  await p.goto(U); await p.fill("#auth-email", "admin@novahome.uz"); await p.fill("#auth-pass", "secret123"); await p.click("#auth-btn"); await p.waitForSelector("#app:not(.hidden)"); await p.waitForTimeout(600);
  c.on("page", (x) => { bad++; console.log(n, "a new tab opened"); x.close(); });
  for (const r of ["analytics", "analytics/review", "analytics/staff", "analytics/debts"]) {
    await p.goto(U + "#" + r); await p.waitForTimeout(1100);
    const ks = await p.evaluate(() => [...new Set([...document.querySelectorAll("#main [data-info]")].map((e) => e.dataset.info))]); let ok = 0;
    for (const k of ks.slice(0, 25)) {
      await p.evaluate((k) => [...document.querySelectorAll("#main [data-info]")].find((e) => e.dataset.info === k).click(), k); await p.waitForTimeout(60);
      if (await p.locator("#modal:not(.hidden) #modal-card").count()) ok++; else { bad++; console.log(n, r, "nothing opens:", k); }
      if (k === "repeat_pct" || k === "lead") { await p.waitForTimeout(400); await p.screenshot({ path: `${SP}/info_${n}_${k}.png` }); }
      await p.evaluate(() => { const x = document.querySelector("#modal-card [data-close]"); if (x) x.click(); }); await p.waitForTimeout(260);
    }
    console.log(n, r, ok + "/" + ks.length);
  }
}).map((x) => x.catch((e) => { bad++; console.log("stopped", String(e.message).split("\n")[0]); })));
await b.close(); console.log(bad ? "FAIL " + bad : "OK"); process.exit(bad ? 1 : 0);
