// v168: the session ends, a notification opens a chat behind the login form, then the person logs in: the chats must open.
// Needs the local server on :8000 and KILL = a shell command that ends the sessions of admin@novahome.uz.
import { createRequire } from "module"; import { execSync } from "child_process"; const require = createRequire(import.meta.url);
const { chromium } = require("/opt/node22/lib/node_modules/playwright");
const ok = (c, t) => { console.log(c ? "ok  " : "FAIL", t); if (!c) process.exitCode = 1; };
const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })).newPage(); p.setDefaultTimeout(8000);
const B = "http://127.0.0.1:8000/crm/", f = p.frameLocator("iframe.inbox-frame");
const login = async () => { await p.fill("#auth-email", "admin@novahome.uz"); await p.fill("#auth-pass", "secret123"); await p.click("#auth-btn"); await p.waitForSelector("#app:not(.hidden)"); };
const chats = async (t) => ok(await f.locator("[data-chat]").first().waitFor().then(() => true, () => false) && !(await f.locator("#denied").isVisible()), t);
await p.goto(B); await login(); await p.evaluate(() => { location.hash = "#messages"; }); await chats("chats open");
await p.evaluate(() => { location.hash = "#home"; }); await p.waitForTimeout(500);
execSync(process.env.KILL); await p.waitForTimeout(5500);
await p.evaluate(() => { location.hash = "#bookings"; }); await p.waitForSelector("#auth:not(.hidden)"); ok(true, "login form after the session ended");
await p.evaluate(() => { location.hash = "#messages"; }); await p.waitForTimeout(1500);
ok(await p.locator("iframe.inbox-frame").count() === 0, "no chats behind the login form");
await login(); await chats("chats after the login");
// the session ends while the chats are on the screen: the login form, not a dead page
execSync(process.env.KILL); await p.waitForSelector("#auth:not(.hidden)", { timeout: 40000 }).then(() => ok(true, "login form instead of «Нет доступа»"), () => ok(false, "login form instead of «Нет доступа»"));
await login(); await chats("chats after the second login");
await b.close();
