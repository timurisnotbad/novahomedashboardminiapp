/* Talks to the CRM. The address and the key come inside the folder (config.json), written by the CRM at download. */
let conf = null;
async function cfg() {
  if (!conf) conf = await (await fetch(chrome.runtime.getURL("config.json"))).json();
  if (!conf.crm || !conf.token) throw new Error("Скачайте расширение из CRM: раздел «Регистрация»");
  return conf;
}
const PATHS = ["/queue", "/done", "/cadastre", "/login"];
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !PATHS.includes(m && m.path)) return false;
  (async () => {
    const c = await cfg();
    const r = await fetch(c.crm + "/api/mehmon-ext" + m.path, {
      method: m.body ? "POST" : "GET", cache: "no-store",
      headers: { "Content-Type": "application/json", "X-Mehmon-Token": c.token }, body: m.body ? JSON.stringify(m.body) : undefined,
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(typeof d.detail === "string" ? d.detail : "CRM ответила ошибкой " + r.status);
    return Object.assign({ crm: c.crm }, d);
  })().then((d) => reply({ ok: true, data: d }), (e) => reply({ ok: false, error: /fetch/i.test(e.message) ? "CRM не отвечает" : e.message }));
  return true;
});
