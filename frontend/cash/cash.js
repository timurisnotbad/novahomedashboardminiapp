/* «Оплаты» — cash receipts page. Opens from the bot (/оплата, personal link),
   from Telegram (WebApp signature) and inside the CRM (iframe, cookie). */
(function () {
  "use strict";
  const API = (window.NH_API_BASE || "") + "/api/cash";
  const tg = window.Telegram && window.Telegram.WebApp;
  const $ = (id) => document.getElementById(id);
  const esc = NH.common.esc;
  const EMBED = /[?&]embed=1/.test(location.search);
  if (EMBED) NH.eye.start({ full: (el) => !!el.closest(".stat,.line__usd") });  // the CRM's «Скрыть цифры»

  // ---- access: personal link key (?k=), Telegram signature, owner key -------
  function stored(name) { try { return localStorage.getItem(name) || ""; } catch (e) { return ""; } }
  (function takeKeys() {
    const params = new URLSearchParams(location.search);
    let changed = false;
    [["k", "nh_ikey"], ["okey", "nh_okey"]].forEach(([p, ls]) => {
      const v = params.get(p);
      if (!v) return;
      try { localStorage.setItem(ls, v); } catch (e) { window["__" + ls] = v; }
      params.delete(p);
      changed = true;
    });
    if (changed) { const q = params.toString(); history.replaceState(null, "", location.pathname + (q ? "?" + q : "") + location.hash); }
  })();
  const initData = () => { try { return (tg && tg.initData) || ""; } catch (e) { return ""; } };
  const headers = () => ({
    "X-Telegram-Init-Data": initData(),
    "X-Inbox-Key": stored("nh_ikey") || window.__nh_ikey || "",
    "X-Owner-Key": stored("nh_okey") || window.__nh_okey || "",
  });
  async function req(path, opts) {
    opts = Object.assign({}, opts || {});
    opts.headers = Object.assign({}, headers(), opts.headers || {});
    try { return await NH.common.request(API + path, opts); } catch (e) { if (e.status === 403 && !S.meta) showDenied(e.message); throw e; }
  }
  const get = (p) => req(p);
  const post = (p, json) => req(p, { method: "POST", json: json || {} });
  const patch = (p, json) => req(p, { method: "PATCH", json: json || {} });
  function showDenied(msg) { if (msg) $("denied-text").textContent = msg; $("denied").classList.remove("hidden"); }

  // ---- state -----------------------------------------------------------------
  const S = { meta: null, tab: "new", form: null, editing: null, today: [], month: NH.common.todayIso().slice(0, 7), stats: null };
  const haptic = (kind) => { try { if (tg && tg.HapticFeedback) (kind === "ok" ? tg.HapticFeedback.notificationOccurred("success") : tg.HapticFeedback.impactOccurred(kind || "light")); } catch (e) { /* ignore */ } };
  let toastT = null;
  function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.remove("hidden"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add("hidden"), 2800); }

  // ---- helpers ------------------------------------------------------------------
  const SIGN = { USD: "$", UZS: "сум", EUR: "€", RUB: "₽" };
  const fmtN = (n, cur) => { n = Number(n || 0); const s = cur === "USD" || cur === "EUR" ? (Math.round(n * 100) / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) : Math.round(n).toLocaleString("ru-RU"); return s.replace(/ /g, " "); };
  const money = (n, cur) => `${fmtN(n, cur)} ${SIGN[cur] || cur}`;
  const aptNum = (name) => parseInt(String(name || "").replace(/\D/g, ""), 10) || name;
  const methodCur = (m) => { const x = (S.meta.methods || []).find((y) => y.name === m); return x ? x.currency : "USD"; };
  const toUsd = (amount, cur) => cur === "USD" ? amount : (S.meta.rates[cur] ? amount / S.meta.rates[cur] : 0);
  const parseAmt = (s) => { const v = parseFloat(String(s || "").replace(/\s| /g, "").replace(",", ".")); return isFinite(v) && v > 0 ? v : 0; };
  const groupDigits = (s) => { const [i, f] = String(s).replace(/\s| /g, "").replace(",", ".").split("."); const g = (i || "").replace(/\D/g, "").replace(/\B(?=(\d{3})+(?!\d))/g, " "); return f !== undefined ? g + "." + f.replace(/\D/g, "").slice(0, 2) : g; };
  const shortMethod = (m) => m.replace("Карта ", "").replace(" Biz", "").replace("Нал ", "Нал ");
  const timeOf = (iso) => (iso || "").slice(11, 16);
  const dateRu = (iso) => { const d = new Date(iso); return `${d.getDate()} ${NH.common.MONTHS_GEN[d.getMonth()]}`; };
  const who = (p) => p.who_name || "—";
  const sheetBadge = (p) => p.status === "cancelled" ? `<span class="badge cancelled">отменено</span>` : p.status === "review" ? `<span class="badge review">на проверке</span>` : p.sheet === "ok" ? `<span class="badge ok">записано</span>` : p.sheet === "error" ? `<span class="badge error">не записано</span>` : `<span class="badge pending">ждёт таблицу</span>`;

  // ---- tabs ------------------------------------------------------------------------
  function setTab(name) {
    S.tab = name;
    document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("is-on", b.dataset.tab === name));
    try { localStorage.setItem("nh_cash_tab", name); } catch (e) { /* ignore */ }
    ({ new: renderNew, today: renderToday, stats: renderStats }[name] || renderNew)();
  }
  $("tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { haptic("light"); setTab(b.dataset.tab); } });

  // ---- «Записать» ---------------------------------------------------------------
  function blankForm() {
    return { apartments: [], receiver: "", lines: [{ amount: "", method: S.meta.quick[0] || (S.meta.methods[0] || {}).name || "" }], stay: "", note: "", day: NH.common.todayIso(), showNote: false, showDay: false };
  }
  function renderNew() {
    const m = S.meta;
    if (!S.form) S.form = blankForm();
    const f = S.form;
    const main = $("main");
    const dayOn = f.showDay || f.day !== NH.common.todayIso();
    main.innerHTML = `<div class="view" id="v-new">
      ${S.editing ? `<div class="note-ed"><b>Исправление оплаты №${S.editing}</b><button class="link" id="edit-off">Отмена</button></div>` : ""}
      <section class="card">
        <div class="card__h"><h3>Квартира</h3><span class="muted" id="apt-hint">${f.apartments.length > 1 ? "общий платёж" : ""}</span></div>
        <div class="apts" id="apts">${m.apartments.map((a) => `<button class="apt ${f.apartments.includes(a.name) ? "is-on" : ""}" data-apt="${esc(a.name)}"><small>${esc(a.name[0])}</small>${a.label}</button>`).join("")}</div>
        <div id="receiver"></div>
      </section>
      <section class="card">
        <div class="lines" id="lines"></div>
        <button class="add-line" id="add-line">+ Ещё сумма</button>
      </section>
      <section class="card">
        <div class="two"><label class="fl" id="stay-box"><small>Проживание</small><input id="stay" inputmode="numeric" placeholder="19.10-23.10" value="${esc(f.stay)}" autocomplete="off" /></label>
          <label class="fl"><small>Дата оплаты</small><button type="button" id="day-btn" class="${dayOn ? "hidden" : ""}">сегодня</button><input class="${dayOn ? "" : "hidden"}" id="day" type="date" value="${esc(f.day)}" max="${NH.common.todayIso()}" /></label></div>
        <div class="hint" id="stay-hint"></div>
        <button class="link ${f.showNote || f.note ? "hidden" : ""}" id="note-btn">+ Комментарий</button>
        <label class="fl ${f.showNote || f.note ? "" : "hidden"}" id="note-box" style="margin-top:8px"><small>Комментарий</small><input id="note" value="${esc(f.note)}" maxlength="300" /></label>
      </section>
      <button class="go" id="go"><span id="go-text">${S.editing ? "Сохранить" : "Записать"}</span></button>
    </div>`;
    renderLines();
    renderReceiver();
    updateGo();
    $("apts").addEventListener("click", (e) => {
      const b = e.target.closest("[data-apt]");
      if (!b) return;
      const a = b.dataset.apt;
      const i = f.apartments.indexOf(a);
      if (i >= 0) f.apartments.splice(i, 1); else f.apartments.push(a);
      b.classList.toggle("is-on", i < 0);
      haptic("light");
      if (!f.apartments.includes(f.receiver)) f.receiver = f.apartments[0] || "";
      $("apt-hint").textContent = f.apartments.length > 1 ? "общий платёж" : "";
      renderReceiver(); updateGo();
    });
    $("add-line").addEventListener("click", () => { f.lines.push({ amount: "", method: S.meta.quick[1] || S.meta.quick[0] }); renderLines(); haptic("light"); const inputs = document.querySelectorAll("#lines input"); inputs[inputs.length - 1].focus(); });
    $("stay").addEventListener("input", (e) => { f.stay = e.target.value; stayHint(); updateGo(); });
    stayHint();
    $("note-btn").addEventListener("click", () => { f.showNote = true; $("note-btn").classList.add("hidden"); $("note-box").classList.remove("hidden"); $("note").focus(); });
    $("note").addEventListener("input", (e) => { f.note = e.target.value; });
    $("day-btn").addEventListener("click", () => { f.showDay = true; $("day-btn").classList.add("hidden"); $("day").classList.remove("hidden"); $("day").focus(); });
    $("day").addEventListener("change", (e) => { f.day = e.target.value || NH.common.todayIso(); });
    $("go").addEventListener("click", submit);
    if (S.editing) $("edit-off").addEventListener("click", () => { S.editing = null; S.form = null; renderNew(); });
  }
  function stayHint() {
    const v = ($("stay").value || "").trim();
    const h = $("stay-hint");
    if (!v) { h.textContent = ""; $("stay-box").classList.remove("bad"); return; }
    const ok = /^\d{1,2}([./]\d{1,2})?\s*[-–—]\s*\d{1,2}[./]\d{1,2}([./]\d{2,4})?$/.test(v);
    h.textContent = ok ? "" : "пишите так: 19.10-23.10";
    $("stay-box").classList.toggle("bad", !ok);
  }
  function renderReceiver() {
    const f = S.form;
    const box = $("receiver");
    if (f.apartments.length < 2) { box.innerHTML = ""; return; }
    box.innerHTML = `<div class="receiver"><div class="small"><b>В чьей кассе деньги?</b></div>
      <div class="chips">${f.apartments.map((a) => `<button class="chip ${a === f.receiver ? "is-on" : ""}" data-rc="${esc(a)}">${aptNum(a)}</button>`).join("")}</div></div>`;
    box.querySelectorAll("[data-rc]").forEach((b) => b.addEventListener("click", () => { f.receiver = b.dataset.rc; box.querySelectorAll(".chip").forEach((c) => c.classList.toggle("is-on", c.dataset.rc === f.receiver)); haptic("light"); }));
  }
  function renderLines() {
    const f = S.form, m = S.meta;
    const box = $("lines");
    box.innerHTML = f.lines.map((ln, i) => {
      const cur = methodCur(ln.method);
      const quick = m.quick.slice(0, 3);
      const other = !quick.includes(ln.method);
      return `<div class="line" data-i="${i}">
        <div class="line__amt"><input inputmode="decimal" placeholder="0" value="${esc(ln.amount ? groupDigits(ln.amount) : "")}" data-amt="${i}" autocomplete="off" /><span class="line__cur" data-cur="${i}">${esc(SIGN[cur] || cur)}</span>${f.lines.length > 1 ? `<button class="line__del" data-del="${i}" title="Убрать">×</button>` : ""}</div>
        <div class="methods">${quick.map((q) => `<button class="${ln.method === q ? "is-on" : ""}" data-m="${esc(q)}" data-i="${i}">${esc(shortMethod(q))}</button>`).join("")}<button class="more ${other ? "is-on" : ""}" data-more="${i}">${other ? esc(shortMethod(ln.method)) : "ещё"}</button></div>
        <div class="line__usd" data-usd="${i}"></div>
      </div>`;
    }).join("");
    f.lines.forEach((_, i) => lineUsd(i));
    box.querySelectorAll("[data-amt]").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const i = +e.target.dataset.amt;
        const caretEnd = e.target.selectionEnd === e.target.value.length;
        const v = groupDigits(e.target.value);
        f.lines[i].amount = v.replace(/\s/g, "");
        if (e.target.value !== v) { e.target.value = v; if (caretEnd) e.target.setSelectionRange(v.length, v.length); }
        lineUsd(i); updateGo();
      });
      inp.addEventListener("focus", () => { setTimeout(() => { try { inp.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) { /* ignore */ } }, 250); });
    });
    box.querySelectorAll("[data-m]").forEach((b) => b.addEventListener("click", () => { const i = +b.dataset.i; f.lines[i].method = b.dataset.m; haptic("light"); renderLines(); updateGo(); }));
    box.querySelectorAll("[data-more]").forEach((b) => b.addEventListener("click", () => pickMethod(+b.dataset.more)));
    box.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { const i = +b.dataset.del; const el = b.closest(".line"); el.classList.add("out"); setTimeout(() => { f.lines.splice(i, 1); renderLines(); updateGo(); }, 170); }));
  }
  function lineUsd(i) {
    const ln = S.form.lines[i];
    const el = document.querySelector(`[data-usd="${i}"]`);
    if (!el) return;
    const cur = methodCur(ln.method);
    const a = parseAmt(ln.amount);
    el.textContent = !a ? "" : cur === "USD" ? "" : `≈ ${fmtN(toUsd(a, cur), "USD")} $ по курсу ${fmtN(S.meta.rates[cur], cur)}`;
  }
  function pickMethod(i) {
    const f = S.form;
    openSheet(`${head("Куда пришли деньги")}<div class="opts">${S.meta.methods.map((m) => `<button class="${f.lines[i].method === m.name ? "is-on" : ""}" data-pick="${esc(m.name)}">${esc(m.name)}<span>${esc(m.currency)}</span></button>`).join("")}</div>`,
      (card) => card.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => { f.lines[i].method = b.dataset.pick; closeSheet(); renderLines(); updateGo(); haptic("light"); })));
  }
  function totalUsd() { return S.form.lines.reduce((s, ln) => s + toUsd(parseAmt(ln.amount), methodCur(ln.method)), 0); }
  function formOk() {
    const f = S.form;
    if (!f.apartments.length) return "выберите квартиру";
    if (!f.lines.some((ln) => parseAmt(ln.amount))) return "введите сумму";
    if (f.lines.some((ln) => parseAmt(ln.amount) && !ln.method)) return "выберите счёт";
    const v = (f.stay || "").trim();
    if (v && !/^\d{1,2}([./]\d{1,2})?\s*[-–—]\s*\d{1,2}[./]\d{1,2}([./]\d{2,4})?$/.test(v)) return "даты: 19.10-23.10";
    return "";
  }
  function updateGo() {
    const go = $("go"), t = $("go-text");
    if (!go) return;
    const why = formOk();
    go.disabled = !!why;
    const total = totalUsd();
    t.innerHTML = why ? `${S.editing ? "Сохранить" : "Записать"} <small>· ${esc(why)}</small>` : `${S.editing ? "Сохранить" : "Записать"} ${fmtN(total, "USD")} $`;
  }
  async function submit() {
    const f = S.form;
    if (formOk()) return;
    const go = $("go");
    go.classList.add("busy"); go.innerHTML = `<span class="spin"></span><span>${S.editing ? "Сохраняю…" : "Записываю…"}</span>`;
    const body = { apartments: f.apartments, receiver: f.receiver || f.apartments[0], lines: f.lines.filter((ln) => parseAmt(ln.amount)).map((ln) => ({ amount: parseAmt(ln.amount), method: ln.method })), stay: (f.stay || "").trim(), note: (f.note || "").trim(), day: f.day };
    try {
      const p = S.editing ? await patch(`/payments/${S.editing}`, body) : await post("/payments", body);
      haptic("ok");
      S.form = null; S.editing = null;
      showDone(p);
      refreshToday();
    } catch (e) {
      haptic("heavy");
      toast(e.message);
      go.classList.remove("busy"); go.innerHTML = `<span id="go-text"></span>`; updateGo();
    }
  }
  function showDone(p) {
    const d = $("done");
    const rows = p.lines.filter((l) => l.sheet_row && !l.void).map((l) => l.sheet_row);
    const sheetLine = p.status === "review" ? `Касса квартиры ${aptNum(p.receiver)}. Владелец проверит общий платёж.` :
      p.sheet === "ok" ? `В таблице, строк${rows.length > 1 ? "и" : "а"} ${rows.join(", ")}` : `В таблицу попадёт само через несколько минут`;
    d.innerHTML = `<svg class="done__mark" viewBox="0 0 100 100"><circle cx="50" cy="50" r="46"/><path d="M30 52 l14 14 l28 -30"/></svg>
      <h2>${p.status === "cancelled" ? "Отменено" : "Записано"}</h2>
      <p><b>кв. ${esc(p.apartments.map(aptNum).join(", "))}</b> · ${p.lines.filter((l) => !l.void).map((l) => esc(money(l.amount, l.currency)) + " <span class='muted'>" + esc(l.method) + "</span>").join(" + ")}${p.stay_label ? " · " + esc(p.stay_label) : ""}</p>
      <p>${sheetLine}</p>
      <div class="btns"><button class="btn" id="done-fix">Исправить</button><button class="btn primary" id="done-more">Ещё одна</button></div>`;
    d.classList.remove("hidden");
    $("done-more").addEventListener("click", () => { d.classList.add("hidden"); S.form = null; setTab("new"); });
    $("done-fix").addEventListener("click", () => { d.classList.add("hidden"); startEdit(p); });
  }
  function startEdit(p) {
    S.editing = p.id;
    S.form = { apartments: p.apartments.slice(), receiver: p.receiver, lines: p.lines.filter((l) => !l.void).map((l) => ({ amount: String(l.amount), method: l.method })), stay: p.stay || "", note: p.note || "", day: p.day, showNote: !!p.note, showDay: p.day !== NH.common.todayIso() };
    setTab("new");
    window.scrollTo(0, 0);
  }

  // ---- «Сегодня» --------------------------------------------------------------------
  const todaySig = (rows) => rows.map((p) => `${p.id}:${p.status}:${p.sheet}:${p.updated_at}`).join("|");
  async function refreshToday() {
    try {
      const r = await get("/payments?day=" + NH.common.todayIso());
      const changed = todaySig(r.payments) !== todaySig(S.today);
      S.today = r.payments;
      const live = S.today.filter((p) => p.status !== "cancelled").length;
      $("today-n").textContent = live; $("today-n").classList.toggle("hidden", !live);
      if (S.tab === "today" && changed) renderToday(true);  // only when something really changed: no flicker, no loop
    } catch (e) { /* shown on the tab */ }
  }
  function payRow(p, full) {
    const live = p.lines.filter((l) => !l.void);
    return `<div class="pay ${p.status}" data-open="${p.id}">
      <div class="pay__apt ${p.joint ? "joint" : /^B/i.test(p.apartments[0] || "") ? "B" : ""}">${esc(p.apartments.map(aptNum).join("+"))}</div>
      <div class="pay__body"><div class="pay__sum">${live.map((l) => esc(money(l.amount, l.currency))).join(" + ")}</div><div class="pay__sub">${[esc(String(who(p)).split(" ")[0]), live.map((l) => esc(shortMethod(l.method))).join(", "), p.stay_label ? esc(p.stay_label) : "", p.note ? esc(p.note) : ""].filter(Boolean).join(" · ")}</div></div>
      <div class="pay__right">${p.sheet === "ok" && p.status !== "cancelled" && p.status !== "review" ? `<span class="badge ok dot" title="записано в таблицу">записано</span>` : sheetBadge(p)}<span>${esc(full ? p.day.slice(8) + "." + p.day.slice(5, 7) : timeOf(p.created_at))}</span></div>
    </div>`;
  }
  function renderToday(fresh) {
    const main = $("main");
    const rows = S.today;
    const total = rows.filter((p) => p.status !== "cancelled").reduce((s, p) => s + p.total_usd, 0);
    main.innerHTML = `<div class="view">
      <div class="stats"><div class="stat hero"><i>${IC.money}</i><b>${fmtN(total, "USD")} $</b><span>Принято сегодня</span></div><div class="stat"><i>${IC.list}</i><b>${rows.filter((p) => p.status !== "cancelled").length}</b><span>Оплат</span></div></div>
      ${rows.length ? `<section class="card list">${rows.map((p) => payRow(p)).join("")}</section>` : `<section class="card"><div class="empty">Сегодня оплат ещё не было<br><button class="link" id="go-new">Записать первую</button></div></section>`}
    </div>`;
    main.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => openPayment(+el.dataset.open)));
    const gn = $("go-new"); if (gn) gn.addEventListener("click", () => setTab("new"));
    if (!fresh) refreshToday();
  }
  async function openPayment(id) {
    let p;
    try { p = await get(`/payments/${id}`); } catch (e) { toast(e.message); return; }
    const live = p.lines.filter((l) => !l.void);
    openSheet(`${head(live.map((l) => esc(money(l.amount, l.currency))).join(" + ") || "Оплата", `оплата №${p.id}`)}<div>${sheetBadge(p)}</div>
      <dl class="kv">
        <dt>Квартира</dt><dd>${esc(p.apartments.map(aptNum).join(", "))}${p.joint ? `<br><span class="muted">касса ${aptNum(p.receiver)}</span>` : ""}</dd>
        <dt>Куда</dt><dd>${live.map((l) => `${esc(l.method)}<br><span class="muted">${[l.currency !== "USD" ? "≈ " + fmtN(l.usd, "USD") + " $" : "", l.sheet_row ? "строка " + l.sheet_row : ""].filter(Boolean).join(" · ")}</span>`).join("<br>")}</dd>
        ${p.joint ? `<dt>Доли</dt><dd>${Object.entries(p.shares || {}).map(([a, v]) => `кв. ${aptNum(a)}: ${fmtN(v, "USD")} $`).join(", ")}</dd>` : ""}
        ${p.stay_label ? `<dt>Проживание</dt><dd>${esc(p.stay_label)}</dd>` : ""}
        ${p.note ? `<dt>Комментарий</dt><dd>${esc(p.note)}</dd>` : ""}
        <dt>Кто</dt><dd>${esc(who(p))} · ${esc(p.day.split("-").reverse().join("."))} ${esc(timeOf(p.created_at))}</dd>
        ${p.cancel_reason ? `<dt>Отмена</dt><dd class="bad">${esc(p.cancel_reason)}</dd>` : ""}
        ${p.sheet === "error" ? `<dt>Таблица</dt><dd class="bad">${esc((p.lines.find((l) => l.sheet_error) || {}).sheet_error || "ошибка")} <button class="btn sm" id="p-retry">Повторить</button></dd>` : ""}
      </dl>
      ${p.audit && p.audit.length > 1 ? `<details><summary>История изменений</summary><div class="audit">${p.audit.map(auditRow).join("")}</div></details>` : ""}
      ${p.status !== "cancelled" ? (p.can_edit ? `<div class="row"><button class="btn danger" id="p-cancel">Отменить</button><button class="btn primary" id="p-edit" style="flex:1">Исправить</button></div>` : `<div class="muted small">Исправить можно ${S.meta.edit_minutes} минут после записи, потом только владелец.</div>`) : ""}`,
      (card) => {
        const ed = card.querySelector("#p-edit"); if (ed) ed.addEventListener("click", () => { closeSheet(); startEdit(p); });
        const rt = card.querySelector("#p-retry"); if (rt) rt.addEventListener("click", async () => { rt.disabled = true; try { const r = await post(`/payments/${p.id}/retry`); toast(r.sheet === "ok" ? "Записано в таблицу" : "Таблица снова не ответила"); closeSheet(); refreshToday(); } catch (e) { toast(e.message); rt.disabled = false; } });
        const cn = card.querySelector("#p-cancel"); if (cn) cn.addEventListener("click", () => askCancel(p));
      });
  }
  function askCancel(p) {
    openSheet(`${head(`Отменить оплату №${p.id}?`, "в таблице сумма станет 0")}
      <label class="fl"><small>Причина</small><input id="c-reason" maxlength="300" /></label>
      <div class="row"><button class="btn" id="c-no">Назад</button><button class="btn danger" id="c-yes" style="flex:1">Отменить оплату</button></div>`,
      (card) => {
        card.querySelector("#c-no").addEventListener("click", () => openPayment(p.id));
        card.querySelector("#c-yes").addEventListener("click", async (e) => {
          const reason = card.querySelector("#c-reason").value.trim();
          if (reason.length < 3) { card.querySelector("#c-reason").parentElement.classList.add("bad"); card.querySelector("#c-reason").focus(); return; }
          e.currentTarget.disabled = true;
          try { const r = await post(`/payments/${p.id}/cancel`, { reason }); closeSheet(); haptic("ok"); toast("Отменено"); refreshToday(); if (S.tab === "stats") renderStats(); void r; } catch (err) { toast(err.message); e.currentTarget.disabled = false; }
        });
        setTimeout(() => card.querySelector("#c-reason").focus(), 250);
      });
  }
  function auditRow(a) {
    const d = a.details || {};
    const names = { add: "записал", edit: "исправил", cancel: "отменил", debt: "долг между квартирами", reviewed: "проверил" };
    let what = "";
    if (a.action === "add") what = `кв. ${(d.apartments || []).map(aptNum).join(", ")} · ${(d.lines || []).map((l) => `${fmtN(l.amount, l.currency)} ${esc(l.method)}`).join(" + ")}${d.stay ? " · " + esc(d.stay) : ""}`;
    else if (a.action === "edit") what = `было: ${(d.before && d.before.lines || []).map((l) => `${fmtN(l.amount)} ${esc(l.method)}`).join(" + ")} · кв. ${(d.before && d.before.apartments || []).map(aptNum).join(", ")}\nстало: ${(d.after && d.after.lines || []).map((l) => `${fmtN(l.amount)} ${esc(l.method)}`).join(" + ")} · кв. ${(d.after && d.after.apartments || []).map(aptNum).join(", ")}`;
    else if (a.action === "cancel") what = `причина: ${esc(d.reason || "")}`;
    else if (a.action === "debt") what = (d.rows || []).map((r) => `${r[1]} → ${r[2]}: ${fmtN(r[3], "USD")} $`).join(", ");
    return `<div class="audit__row"><div><span class="audit__act ${esc(a.action)}">${names[a.action] || esc(a.action)}</span><div class="muted">${esc(a.who_name || "")}<br>${esc((a.at || "").slice(5, 16).replace("T", " "))}</div></div><div class="audit__what">${a.payment_id ? `№${a.payment_id} · ` : ""}${what}</div></div>`;
  }

  // ---- «Итоги» (owner) ---------------------------------------------------------------
  async function renderStats() {
    const main = $("main");
    main.innerHTML = `<div class="view"><div class="empty">Загрузка…</div></div>`;
    let st, rv, au, list;
    try { [st, rv, au, list] = await Promise.all([get("/stats?month=" + S.month), get("/review"), get("/audit?limit=60"), get("/payments?month=" + S.month)]); }
    catch (e) { main.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    const [y, mo] = S.month.split("-").map(Number);
    $("review-n").textContent = rv.payments.length; $("review-n").classList.toggle("hidden", !rv.payments.length);
    const byDay = Object.entries(st.by_day || {}).sort((a, b) => b[0].localeCompare(a[0]));
    const mx = Math.max(1, ...st.by_method.map((x) => x.usd || 0)), good = list.payments.filter((p) => p.status !== "cancelled").length;
    const op = (k, ic, c, t, sub, r) => `<button class="op" data-st="${k}"><i class="${c}">${IC[ic]}</i><span class="m"><b>${t}</b>${sub ? `<small>${sub}</small>` : ""}</span>${r || ""}<em>›</em></button>`;
    main.innerHTML = `<div class="view">
      <div class="month"><button id="m-prev" aria-label="Прошлый месяц">‹</button><b>${NH.common.MONTHS_NOM[mo - 1]} ${y}</b><button id="m-next" aria-label="Следующий месяц" ${S.month >= NH.common.todayIso().slice(0, 7) ? "disabled" : ""}>›</button></div>
      <div class="stats four">
        <div class="stat hero"><i>${IC.money}</i><b>${fmtN(st.total_usd, "USD")} $</b><span>Принято</span></div>
        <div class="stat"><i>${IC.list}</i><b>${st.count}</b><span>Оплат</span></div>
        <div class="stat ${st.review ? "warn" : ""}"><i>${IC.eye}</i><b>${st.review}</b><span>На проверке</span></div>
        <div class="stat ${st.pending ? "bad" : ""}"><i>${IC.sync}</i><b>${st.pending}</b><span>Не в таблице</span></div>
      </div>
      ${rv.payments.length ? `<section class="card list"><div class="card__h"><h3>На проверку</h3><span class="badge review">${rv.payments.length}</span></div>
        ${rv.payments.slice(0, S.rvAll ? 999 : 5).map((p) => `<button class="op" data-rvo="${p.id}"><span class="pay__apt joint">${esc(p.apartments.map(aptNum).join("+"))}</span><span class="m"><b>${p.lines.filter((l) => !l.void).map((l) => esc(money(l.amount, l.currency))).join(" + ")}</b><small>касса ${aptNum(p.receiver)} · ${esc(dateRu(p.day))}</small></span><em>›</em></button>`).join("")}${rv.payments.length > 5 && !S.rvAll ? `<button class="link all" id="rv-all">Показать все · ${rv.payments.length}</button>` : ""}</section>` : ""}
      <section class="card"><div class="card__h"><h3>Куда пришло</h3></div>
        ${st.by_method.length ? st.by_method.map((m) => `<div class="hb"><div><span>${esc(m.method)}</span><b>${esc(money(m.amount, m.currency))}</b></div><u><i style="width:${Math.max(2, 100 * (m.usd || 0) / mx).toFixed(1)}%"></i></u></div>`).join("") : `<div class="empty">Пока пусто</div>`}
      </section>
      <section class="card list">${op("days", "cal", "", "По дням", byDay.length ? `дней с оплатами: ${byDay.length}` : "")}${op("all", "list", "sky", "Все оплаты", `${good}${st.cancelled ? `, отменено ${st.cancelled}` : ""}`)}${op("log", "clock", "or", "Журнал изменений", "кто и что менял")}</section>
    </div>`;
    const SH = {
      days: () => { const top = Math.max(1, ...byDay.map((x) => x[1])); openSheet(`${head("По дням", `${NH.common.MONTHS_NOM[mo - 1]} ${y}`)}<div>${byDay.map(([d, v]) => `<div class="hb"><div><span>${esc(dateRu(d))}</span><b>${fmtN(v, "USD")} $</b></div><u><i style="width:${Math.max(2, 100 * v / top).toFixed(1)}%"></i></u></div>`).join("") || `<div class="empty">Пока пусто</div>`}</div>`); },
      all: () => openSheet(`${head("Все оплаты", `${NH.common.MONTHS_NOM[mo - 1]} ${y}`)}<div>${list.payments.map((p) => payRow(p, true)).join("") || `<div class="empty">Пока пусто</div>`}</div>`, (c) => c.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => openPayment(+el.dataset.open)))),
      log: () => openSheet(`${head("Журнал изменений")}${au.audit.length ? `<div class="audit">${au.audit.map(auditRow).join("")}</div>` : `<div class="empty">Пока пусто</div>`}`),
    };
    main.querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", () => SH[b.dataset.st]()));
    if ($("rv-all")) $("rv-all").addEventListener("click", () => { S.rvAll = true; renderStats(); });
    main.querySelectorAll("[data-rvo]").forEach((b) => b.addEventListener("click", () => openReview(rv.payments.find((p) => p.id === +b.dataset.rvo))));
    $("m-prev").addEventListener("click", () => { S.month = shiftMonth(S.month, -1); renderStats(); });
    $("m-next").addEventListener("click", () => { S.month = shiftMonth(S.month, 1); renderStats(); });
  }
  // a joint payment: whose money is it in the end
  function openReview(p) {
    openSheet(`${head(p.lines.filter((l) => !l.void).map((l) => esc(money(l.amount, l.currency))).join(" + "), `квартиры ${esc(p.apartments.map(aptNum).join(", "))}`)}
      <dl class="kv"><dt>Деньги в кассе</dt><dd>${aptNum(p.receiver)}</dd>${Object.entries(p.shares || {}).map(([a, v]) => `<dt>Доля ${aptNum(a)}</dt><dd>${fmtN(v, "USD")} $</dd>`).join("")}${p.stay_label ? `<dt>Проживание</dt><dd>${esc(p.stay_label)}</dd>` : ""}<dt>Записал</dt><dd>${esc(who(p))}, ${esc(dateRu(p.day))}</dd></dl>
      <button class="btn primary wide" data-rv="${p.id}" data-debt="0">Оставить как есть</button><button class="btn wide" data-rv="${p.id}" data-debt="1">Записать долг между квартирами</button>`,
    (card) => card.querySelectorAll("[data-rv]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await post(`/payments/${b.dataset.rv}/review`, { as_debt: b.dataset.debt === "1" }); haptic("ok"); closeSheet(); toast(b.dataset.debt === "1" ? "Долг записан" : "Проверено"); renderStats(); }
      catch (e) { toast(e.message); b.disabled = false; }
    })));
  }
  const shiftMonth = (m, d) => { const [y, mo] = m.split("-").map(Number); const x = new Date(y, mo - 1 + d, 1); return `${x.getFullYear()}-${NH.common.pad(x.getMonth() + 1)}`; };

  const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const IC = { money: svg('<path d="M12 3v18M16.5 7.5c-.8-1.3-2.4-2-4.5-2-2.6 0-4.3 1.2-4.3 3 0 4.4 9 2.2 9 6.8 0 1.9-1.9 3.2-4.7 3.2-2.3 0-4-.8-4.8-2.2"/>'), list: svg('<path d="M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01"/>'), eye: svg('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'), sync: svg('<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4"/>'), cal: svg('<rect x="3.5" y="5" width="17" height="15.5" rx="2.6"/><path d="M3.5 9.5h17M8 3.5v3M16 3.5v3"/>'), clock: svg('<circle cx="12" cy="12" r="8.2"/><path d="M12 7.5V12l3 2"/>') };
  const head = (t, sub) => `<div class="sh"><div><h2>${t}</h2>${sub ? `<small>${sub}</small>` : ""}</div><button data-close aria-label="Закрыть">${svg('<path d="M6 6l12 12M18 6L6 18"/>')}</button></div>`;
  // ---- bottom sheet -----------------------------------------------------------------
  function openSheet(html, wire) {
    const s = $("sheet"), c = $("sheet-card");
    s.classList.remove("closing"); c.innerHTML = html; s.classList.remove("hidden");
    if (wire) wire(c);
  }
  function closeSheet() { const s = $("sheet"); if (s.classList.contains("hidden")) return; s.classList.add("closing"); setTimeout(() => { s.classList.add("hidden"); s.classList.remove("closing"); }, 170); }
  $("sheet").addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeSheet(); });

  // ---- boot ---------------------------------------------------------------------------
  if (EMBED && NH.keyboard) NH.keyboard.embed(() => { const a = document.activeElement; if (a && /^(INPUT|TEXTAREA)$/.test(a.tagName)) { try { a.scrollIntoView({ block: "center" }); } catch (e) { /* ignore */ } } });
  async function boot() {
    if (tg && !EMBED) { try { tg.ready(); tg.expand(); if (tg.setHeaderColor) tg.setHeaderColor("#F5F6FB"); if (tg.setBackgroundColor) tg.setBackgroundColor("#F5F6FB"); } catch (e) { /* ignore */ } }
    try { S.meta = await get("/meta"); } catch (e) { if (e.status !== 403) $("main").innerHTML = `<div class="empty">${esc(e.message)}<div style="margin-top:12px"><button class="btn" id="retry">Повторить</button></div></div>`; const r = $("retry"); if (r) r.addEventListener("click", boot); return; }
    $("me-name").textContent = S.meta.me.name || "";
    if (S.meta.me.owner) document.querySelectorAll(".owner-only").forEach((el) => el.classList.remove("hidden"));
    if (!S.meta.sheet) toast("Таблица не подключена, оплаты хранятся в CRM");
    let tab = "new";
    try { tab = localStorage.getItem("nh_cash_tab") || "new"; } catch (e) { /* ignore */ }
    if (location.hash === "#stats" && S.meta.me.owner) tab = "stats";
    if (tab === "stats" && !S.meta.me.owner) tab = "new";
    setTab(tab);
    refreshToday();
    if (S.meta.me.owner) { try { const rv = await get("/review"); $("review-n").textContent = rv.payments.length; $("review-n").classList.toggle("hidden", !rv.payments.length); } catch (e) { /* ignore */ } }
  }
  boot();
})();
