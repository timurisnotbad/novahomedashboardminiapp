/* The panel over the E-mehmon cabinet: whose guests can be registered here, one tap to fill, live check of every field. */
(() => {
  "use strict";
  if (document.getElementById("nova-mehmon")) return;
  const host = document.createElement("div"); host.id = "nova-mehmon"; document.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (s) => String(s || "").toUpperCase().replace(/[^A-ZА-Я0-9]+/g, " ").trim();
  const S = { q: null, err: "", page: {}, cur: null, done: [], res: {}, min: false, closed: [], fresh: false, msg: "", hand: "" };
  root.innerHTML = `<style>
    :host { all:initial; }
    * { box-sizing:border-box; margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
    [hidden] { display:none !important; }
    .w { position:fixed; right:18px; bottom:18px; z-index:2147483000; width:350px; max-width:calc(100vw - 24px); max-height:min(78vh,720px); display:flex; flex-direction:column; background:#fff; color:#16162A; border-radius:18px; box-shadow:0 18px 50px rgba(0,0,0,.42); font-size:14px; line-height:1.4; overflow:hidden; }
    .h { display:flex; align-items:center; gap:9px; padding:12px 8px 12px 14px; border-bottom:1px solid #ECEEF4; } .h i { width:26px; height:26px; border-radius:8px; background:#16162A; color:#fff; display:grid; place-items:center; font-style:normal; font-weight:800; font-size:13px; } .h b { flex:1; font-size:15px; }
    button { font:inherit; color:inherit; border:0; background:none; cursor:pointer; } button:focus-visible { outline:3px solid rgba(91,71,224,.45); }
    .x { width:36px; height:32px; border-radius:9px; font-size:17px; color:#62667C; } .x:hover { background:#F3F4F8; }
    .b { overflow:auto; padding:12px 14px 14px; display:flex; flex-direction:column; gap:10px; }
    .who { background:#EFEDFD; border-radius:12px; padding:9px 12px; } .who b { color:#4B37CF; }
    .g { display:flex; align-items:center; gap:10px; border:1px solid #E7E9F1; border-radius:14px; padding:10px 12px; width:100%; text-align:left; } button.g:hover { border-color:#5B47E0; background:#FBFAFF; } .g > div { flex:1; min-width:0; } .g b { display:block; font-size:14.5px; } .g small { color:#62667C; font-size:12.5px; } .g em { font-style:normal; font-weight:700; color:#fff; background:#5B47E0; border-radius:10px; padding:7px 11px; font-size:13px; }
    .g.off { background:#F6F7FB; } .g.off b { color:#62667C; } .bad { color:#B3261E !important; } .late { color:#B3261E !important; font-weight:600; }
    .sec { font-weight:700; margin-top:4px; } .m { color:#62667C; font-size:13px; }
    .n { border-radius:12px; padding:10px 12px; background:#FFF4DF; color:#6E4200; } .n.e { background:#FDECEA; color:#8E231C; } .n.k { background:#E7F6EE; color:#125C39; }
    .r { display:flex; gap:9px; padding:7px 0; border-top:1px solid #F0F1F6; } .r:first-child { border-top:0; } .r i { font-style:normal; width:18px; height:18px; border-radius:50%; display:grid; place-items:center; font-size:11px; font-weight:800; flex:none; margin-top:1px; background:#E7F6EE; color:#1E8E5A; } .r i.w1 { background:#FFF4DF; color:#9A5B00; } .r i.w2 { background:#FDECEA; color:#B3261E; } .r span { flex:1; min-width:0; overflow-wrap:anywhere; } .r span small { display:block; color:#62667C; font-size:12.5px; }
    .btn { width:100%; min-height:42px; border-radius:12px; font-weight:700; background:#5B47E0; color:#fff; } .btn:hover { background:#4B37CF; } .btn.s { background:#fff; color:#16162A; border:1px solid #DCDFEA; } .btn.t { background:none; color:#4B37CF; min-height:34px; font-weight:600; }
    .two { display:grid; grid-template-columns:1fr 1fr; gap:8px; } details { border:1px solid #E7E9F1; border-radius:12px; padding:0 12px; } summary { cursor:pointer; min-height:42px; line-height:42px; font-weight:600; color:#125C39; }
    .mini { position:fixed; right:18px; bottom:18px; z-index:2147483000; background:#5B47E0; color:#fff; border-radius:16px; padding:12px 16px; font-weight:700; font-size:14px; box-shadow:0 10px 30px rgba(0,0,0,.4); }
  </style><div id="r"></div>`;
  const box = root.getElementById("r");
  const crm = (path, body) => new Promise((ok, no) => {
    try { chrome.runtime.sendMessage({ path, body }, (r) => { const e = chrome.runtime.lastError; if (e || !r) no(new Error("Обновите страницу — расширение перезапустилось")); else if (r.ok) ok(r.data); else no(new Error(r.error)); }); }
    catch (e) { no(new Error("Обновите страницу — расширение перезапустилось")); }
  });
  box.addEventListener("toggle", (e) => { if (e.target.tagName === "DETAILS") S.more = e.target.open; }, true);
  let n = 0;
  const ask = (q) => new Promise((ok) => {
    const id = ++n, on = (e) => { let d = {}; try { d = JSON.parse(e.detail); } catch (x) { return; } if (d.n !== id) return; document.removeEventListener("nova-mehmon-tell", on); clearTimeout(tm); ok(d); };
    const tm = setTimeout(() => { document.removeEventListener("nova-mehmon-tell", on); ok({}); }, 3000);
    document.addEventListener("nova-mehmon-tell", on);
    document.dispatchEvent(new CustomEvent("nova-mehmon-ask", { detail: JSON.stringify(Object.assign({ n: id }, q)) }));
  });
  const dm = (iso) => iso ? iso.slice(8, 10) + "." + iso.slice(5, 7) : "";
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const owner = () => !S.q ? null : S.page.account ? S.q.owners.find((o) => o.login && norm(o.login) === norm(S.page.account)) : S.q.owners.find((o) => o.id === S.hand);

  function guestRow(g, lock) {
    const late = g.renew ? "продление" : g.gap ? `заезд был ${dm(g.checkin)}, оформится с сегодня` : "заезд сегодня";
    const why = !lock && g.over ? `лимит ${g.limit} чел. на квартиру уже занят` : "";
    const inner = `<div><b>${esc(g.surname)} ${esc(g.given)}</b><small>${esc(g.apartment)} · ${g.days} дн. · <span class="${g.gap && !g.renew ? "late" : ""}">${late}</span></small>${why ? `<small class="bad" style="display:block">${why}</small>` : ""}</div>`;
    return lock || g.over ? `<div class="g off">${inner}</div>` : `<button class="g" data-go="${g.id}">${inner}<em>Заполнить</em></button>`;
  }
  function draw() {
    const q = S.q, acc = S.page.account || "", own = owner();
    if (S.min) { box.innerHTML = `<button class="mini" data-a="open">Nova Home${q && q.guests.length ? " · " + q.guests.length : ""}</button>`; return; }
    const head = `<div class="h"><i>N</i><b>Регистрация гостей</b><button class="x" data-a="reload" title="Обновить" aria-label="Обновить">↻</button><button class="x" data-a="min" title="Свернуть" aria-label="Свернуть">–</button></div>`;
    let b = "";
    if (S.closed.length) b += `<div class="n k">Оплачено, отметил в CRM: ${S.closed.map((g) => esc(g.surname + " " + g.given)).join(", ")}</div>`;
    if (S.msg) b += `<div class="n e">${esc(S.msg)}</div>`;
    if (S.err) b += `<div class="n e">${esc(S.err)}</div><button class="btn s" data-a="reload">Повторить</button>`;
    else if (!q) b += `<div class="m">Загружаю гостей из CRM…</div>`;
    else if (S.cur) b += active(own);
    else if (!acc && !own) b += `<div class="n">Не вижу на странице, под чьей ЭЦП вы вошли. Откройте «Листки» или укажите сами.</div>` + q.owners.map((o) => `<button class="btn s" data-own="${esc(o.id)}">${esc(o.name)}</button>`).join("");
    else if (!own) {
      b += `<div class="who">Вы вошли как <b>${esc(acc)}</b></div>` + (q.owners.length ? `<div class="sec">Чей это кабинет?</div>${q.owners.map((o) => `<button class="btn s" data-own="${esc(o.id)}">${esc(o.name)}</button>`).join("")}<div class="m">Спрошу один раз и запомню.</div>`
        : `<div class="n">В CRM ещё не указаны владельцы квартир. Откройте «Регистрация» → «Квартиры и владельцы».</div><button class="btn s" data-a="crm">Открыть CRM</button>`);
    } else {
      const mine = q.guests.filter((g) => g.owner === own.id), other = q.guests.filter((g) => g.owner && g.owner !== own.id), lost = q.guests.filter((g) => !g.owner);
      b += `<div class="who">Кабинет: <b>${esc(own.name)}</b></div>`;
      b += mine.length ? mine.map((g) => guestRow(g)).join("") : `<div class="m">По квартирам этого владельца всё зарегистрировано.</div>`;
      if (other.length) {
        b += `<div class="sec">Нужна другая ЭЦП</div>`;
        for (const o of q.owners.filter((x) => other.some((g) => g.owner === x.id))) b += `<div class="m">Выйдите и войдите ключом: <b>${esc(o.name)}</b></div>${other.filter((g) => g.owner === o.id).map((g) => guestRow(g, true)).join("")}`;
      }
      if (lost.length) b += `<div class="sec">Не указан владелец квартиры</div>${lost.map((g) => guestRow(g, true)).join("")}<button class="btn s" data-a="crm">Указать в CRM</button>`;
    }
    const y = root.querySelector(".b"), top = y ? y.scrollTop : 0;
    box.innerHTML = `<div class="w">${head}<div class="b">${b}</div></div>`;
    root.querySelector(".b").scrollTop = top;
  }
  function active(own) {
    const g = S.cur, dup = (S.page.table || []).find((r) => r.passport === g.number && r.arrived >= g.since);
    const from = g.renew ? `<div class="n">Прежний листок закончился, а гость живёт до ${dm(g.checkout)}. Оформляем новый на ${g.days} дн.</div>` : g.gap ? `<div class="n">Гость живёт с ${dm(g.checkin)}, но задним числом E-mehmon не оформит. Ставлю ${g.days} дн. с сегодняшнего.</div>` : "";
    let h = `<div class="who"><b>${esc(g.surname)} ${esc(g.given)}</b><div class="m">${esc(g.apartment)} · ${g.days} дн. · паспорт ${esc(g.number)}</div></div>`;
    if (!own || own.id !== g.owner) return h + `<div class="n e">Открыт другой кабинет. Квартира ${esc(g.apartment)} оформлена на другого владельца: ${esc(g.owner_name)}.</div><button class="btn s" data-a="back">К списку гостей</button>`;
    if (dup && !dup.paid) h += `<div class="n">Листок ${esc(dup.id)} на этого гостя уже есть, но не оплачен. Оплатите его сегодня: завтра дата начала сдвинется. Второй создавать не нужно.</div>`;
    h += from;
    const list = Object.values(S.res);
    if (!list.length && S.began) h += `<div class="n">Осталось оплатить сбор: карта, срок, телефон и код из SMS. Карту и код вводите сами, я их не вижу и не сохраняю.</div><div class="m">Оплатите сегодня: завтра дата начала сдвинется. Когда в «Листках» появится «ОПЛАЧЕНО», отмечу гостя в CRM.</div>`;
    else if (!list.length) h += `<div class="n">Нажмите «+» над таблицей — откроется «Листок прибытия», и я его заполню.</div>`;
    else {
      const mark = { ok: ["", "✓"], kept: ["", "✓"], warn: ["w1", "!"], miss: ["w1", "!"], ask: ["w1", "!"], learn: ["w1", "?"], wrong: ["w2", "✕"] };
      const row = (f) => { const m = mark[f.status] || ["", "✓"]; return `<div class="r"><i class="${m[0]}">${m[1]}</i><span>${esc(f.title)}<small>${esc(f.status === "ask" ? "выберите квартиру " + g.apartment + " — запомню её" : f.text)}</small></span></div>`; };
      const wrong = list.some((f) => f.status === "wrong"), bad = list.filter((f) => !["ok", "kept"].includes(f.status)), learn = list.find((f) => f.status === "learn");
      if (learn) h += `<div class="n">Это квартира ${esc(g.apartment)}?<br><b>${esc(learn.text)}</b></div><button class="btn" data-a="learn">Да, запомнить</button>`;
      const good = list.filter((f) => !bad.includes(f));
      if (bad.length) h += `<div>${bad.map(row).join("")}</div>`;
      if (good.length) h += `<details ${S.more ? "open" : ""}><summary>Заполнено полей: ${good.length}</summary>${good.map(row).join("")}</details>`;
      h += wrong ? `<div class="n e">Дальше нажимать нельзя: регистрация уйдёт не на ту квартиру.</div>` : bad.length ? `<div class="n">Проверьте отмеченное и нажмите «Далее».</div>` : `<div class="n k">Шаг заполнен. Нажмите «Далее».</div>`;
    }
    return h + `<div class="two"><button class="btn s" data-a="back">К списку</button><button class="btn s" data-a="again">Заново</button></div>${list.some((f) => f.status === "miss") ? `<button class="btn t" data-a="outline">Поле не заполнилось? Скопировать для настройки</button>` : ""}`;
  }

  async function load() {
    S.err = "";
    try { S.q = await crm("/queue"); if (S.cur) S.cur = Object.assign({}, S.q.guests.find((g) => g.id === S.cur.id) || S.cur, { today: today() }); } catch (e) { S.err = e.message; }
    await look();
  }
  let busy = false, again = false;
  async function look() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      const own0 = owner(), g = S.cur && own0 && own0.id === S.cur.owner ? S.cur : null, fresh = S.fresh; S.fresh = false;
      S.page = await ask({ guest: g, form: S.q ? S.q.form : [], done: fresh ? [] : S.done, fresh });
      if (g) {
        const now = {};
        for (const f of S.page.fields || []) {
          now[f.key] = f.status === "seen" ? S.res[f.key] || Object.assign(f, { status: "ok" }) : f;
          if (f.status !== "seen" && !S.done.includes(f.key)) S.done.push(f.key);
        }
        S.res = now; if (Object.keys(now).length) S.began = true;
        // a step left behind is typed again if the person comes back to it
        S.done = S.done.filter((k) => now[k]);
      }
      await reconcile();
    } finally { busy = false; }
    draw();
    if (again) { again = false; soon(); }
  }
  // a paid row in the table closes the guest in the CRM: nobody has to tick anything
  async function reconcile() {
    if (!S.q) return;
    for (const r of S.page.table || []) {
      const g = r.paid && S.q.guests.find((x) => x.number === r.passport && r.arrived >= x.since);
      if (!g) continue;
      try { await crm("/done", { id: g.id, listok: r.id, start: r.arrived, days: r.days }); S.closed.push(g); S.q.guests = S.q.guests.filter((x) => x !== g); if (S.cur && S.cur.id === g.id) S.cur = null; S.msg = ""; } catch (e) { S.msg = e.message; return; }
    }
  }
  let tm = 0; const soon = () => { clearTimeout(tm); tm = setTimeout(look, 450); };
  new MutationObserver(soon).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
  document.addEventListener("change", soon, true);
  setInterval(() => {
    if (document.hidden) return;
    if (S.cur && S.cur.today !== today()) { S.done = []; S.fresh = true; load(); } else soon();  // midnight passed: one day fewer to register
  }, 2500);  // values set by the page's own scripts leave no trace in the DOM tree
  setInterval(() => { if (!document.hidden && !S.cur) load(); }, 60000);

  box.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.go) { S.cur = Object.assign({}, S.q.guests.find((g) => g.id === +b.dataset.go), { today: today() }); S.done = []; S.res = {}; S.began = false; S.fresh = true; S.closed = []; S.msg = ""; draw(); look(); return; }
    if (b.dataset.own && !S.page.account) { S.hand = b.dataset.own; draw(); return; }
    if (b.dataset.own) { try { await crm("/login", { owner: b.dataset.own, login: S.page.account }); await load(); } catch (x) { S.msg = x.message; draw(); } return; }
    const a = b.dataset.a;
    if (a === "min" || a === "open") { S.min = a === "min"; draw(); }
    else if (a === "reload") load();
    else if (a === "back") { S.cur = null; load(); }
    else if (a === "again") { S.done = []; S.fresh = true; look(); }
    else if (a === "crm") window.open(S.q.crm + "/crm/#reg", "_blank", "noopener");
    else if (a === "learn") {
      const f = Object.values(S.res).find((x) => x.status === "learn"); if (!f) return;
      try { await crm("/cadastre", { apartment: S.cur.apartment, text: f.text }); S.cur.cadastre = f.text; S.q.guests.forEach((g) => { if (g.apartment === S.cur.apartment) g.cadastre = f.text; }); look(); } catch (x) { S.msg = x.message; draw(); }
    } else if (a === "outline") {
      const d = await ask({ outline: true });
      try { await navigator.clipboard.writeText(d.outline || ""); b.textContent = "Скопировано — пришлите в чат"; } catch (x) { b.textContent = "Не удалось скопировать"; }
    }
  });
  draw(); load();
})();
