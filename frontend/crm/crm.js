/* Nova Home CRM — single-page office app. Hash routing, cookie session. */
(function () {
  "use strict";
  const API = (window.NH_API_BASE || "") + "/api/crm";
  const $ = (id) => document.getElementById(id);
  // features: what the server can do (SMTP, work bot); «true» until /home or a booking card says otherwise, so nothing is hidden before the data arrives
  const S = { times: ["14:00", "11:00"], me: null, users: [], pipelines: [], fields: [], route: "home", cache: {}, navSeq: 0, dragging: false, features: { smtp: true, bot: true } };

  // ---- helpers --------------------------------------------------------------
  // shared with the chats page: /js/common.js
  const C = window.NH.common;
  const { esc, pad, iso, todayIso, nowLocal, plural, WD } = C;
  const MONTHS = C.MONTHS, MONTHS_FULL = C.MONTHS_GEN, MONTHS_NOM = C.MONTHS_NOM;
  function dShort(s) { if (!s) return ""; const d = new Date(s.slice(0, 10) + "T00:00"); return `${d.getDate()} ${MONTHS[d.getMonth()]}`; }
  function dLong(s) { if (!s) return ""; const d = new Date(s.slice(0, 10) + "T00:00"); return `${d.getDate()} ${MONTHS_FULL[d.getMonth()]} ${d.getFullYear()}, ${WD[d.getDay()]}`; }
  function dtShort(s) {
    if (!s) return "";
    const d = new Date(s);
    const t = s.length > 10 && s.slice(11, 16) !== "23:59" ? `, ${pad(d.getHours())}:${pad(d.getMinutes())}` : "";
    return `${d.getDate()} ${MONTHS[d.getMonth()]}${t}`;
  }
  function money(v) { if (v == null || v === "") return ""; return Number(v).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " $"; }
  function toast(t) { const el = $("toast"); el.textContent = t; el.classList.remove("hidden"); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.add("hidden"), 3200); }
  function nights(a, b) { if (!a || !b) return ""; return Math.round((new Date(b) - new Date(a)) / 86400000); }
  const ageDays = (s) => { if (!s) return ""; const n = Math.floor((Date.now() - new Date(s)) / 86400000); return n < 0 ? "" : n + " дн."; };
  // one click — one request: the button is disabled while fn() runs, re-enabled afterwards; errors go to a toast
  async function busy(btn, fn) {
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    try { return await fn(); } catch (err) { toast(err.message); } finally { if (btn) btn.disabled = false; }
  }
  // a page that awaited before painting must not overwrite the page the user has moved to since
  const stale = (seq) => seq !== S.navSeq;
  // hidden figures (switch in Настройки): on analytics and in the tiles every figure is hidden, elsewhere money and phones
  window.NH.eye.start({ full: (el) => !el.closest(".gx-nav,.gx-axis,.side") && !!(S.route === "analytics" ? el.closest("#main,#modal,#sheet") : el.closest(".gx-tile,.n-mk,.n-ah,.gx-gauge,.gx-donut,.gx-read")) });

  async function api(path, opts) {
    opts = Object.assign({ credentials: "same-origin" }, opts || {});
    const url = path.startsWith("/../") ? (window.NH_API_BASE || "") + "/api" + path.slice(3) : API + path;
    try {
      return await C.request(url, opts);  // timeout, JSON, one error shape — in common.js
    } catch (err) {
      if (err.status === 401 && S.me) { S.me = null; showAuth(false); }
      throw err;
    }
  }
  const get = (p) => api(p);
  const post = (p, json) => api(p, { method: "POST", json });
  const put = (p, json) => api(p, { method: "PUT", json });
  const patch = (p, json) => api(p, { method: "PATCH", json });
  const del = (p) => api(p, { method: "DELETE" });

  // one click handler per rendered page (the <main> element itself survives renders)
  function onMain(fn) { $("main").onclick = fn; }
  function keepFocus(id) { const el = $(id); if (el && el.value) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
  const SRCH = { seq: 0, t: 0 }; // global search: debounce timer + request counter
  function modal(html, wide) {
    closeSheet(); closePop(); $("side").classList.remove("open");
    $("modal-card").onclick = null;
    $("modal-card").innerHTML = html;
    $("modal-card").classList.toggle("wide", !!wide);
    $("modal").classList.remove("hidden");
    // a phone keyboard popping up on its own would cover half the window: focus only with a real mouse/keyboard
    const f = $("modal-card").querySelector("input, textarea, select");
    if (f && matchMedia("(hover: hover) and (pointer: fine)").matches) setTimeout(() => f.focus(), 50);
  }
  // «Все квартиры ▾»: one tap opens tiles — all, each block, each apartment; one more tap picks
  function aptPicker(apts, cur, onPick, only) {  // only = apartments alone, no «Все квартиры» / «Блок A»
    const blocks = [...new Set(apts.map((a) => a.split("-")[0].toUpperCase()))].filter((b) => /^[A-ZА-Я]$/.test(b));
    const tile = (v, t) => `<button class="apt-tile ${v === cur ? "is-on" : ""}" data-v="${esc(v)}">${esc(t)}</button>`;
    openSheet("Квартиры", "", `
      ${only ? "" : `<div class="apt-tiles wide">${tile("", "Все квартиры")}${blocks.length > 1 ? blocks.map((b) => tile(b, "Блок " + b)).join("") : ""}</div>`}
      ${blocks.length > 1 ? blocks.map((b) => `<div class="apt-sec">Блок ${esc(b)}</div><div class="apt-tiles">${apts.filter((a) => a.split("-")[0].toUpperCase() === b).map((a) => tile(a, a)).join("")}</div>`).join("") : `<div class="apt-tiles">${apts.map((a) => tile(a, a)).join("")}</div>`}`);
    $("modal-card").onclick = (e) => { const t = e.target.closest("[data-v]"); if (!t) return; closeModal(); onPick(t.dataset.v); };
  }
  function closeModal() { $("modal").classList.add("hidden"); $("modal-card").onclick = null; }
  function val(id) { const el = $(id); return el ? el.value.trim() : ""; }
  function userOptions(selected) {
    return S.users.filter((u) => u.active || u.id === selected).map((u) => `<option value="${u.id}" ${u.id === selected ? "selected" : ""}>${esc(u.name)}</option>`).join("");
  }
  function clientOptions(selected) {
    const list = S.cache.clients || [];
    return `<option value="">не выбран</option>` + list.map((c) => `<option value="${c.id}" ${c.id === selected ? "selected" : ""}>${esc(c.name)}${c.phone ? " · +" + esc(c.phone) : ""}</option>`).join("");
  }
  async function loadClients() { S.cache.clients = await get("/clients"); return S.cache.clients; }
  async function loadFields() { if (!S.fields.length) S.fields = await get("/fields"); return S.fields; }
  const fieldsFor = (entity) => S.fields.filter((f) => (f.entity || "client") === entity);
  function fieldInputs(entity, values) {
    values = values || {};
    return fieldsFor(entity).map((f) => {
      const v = values[f.id];
      if (f.type === "checkbox") return nLine(esc(f.name), "", nSw(v, `data-field="${f.id}"`));
      return nFl(esc(f.name), f.type === "select" ? `<select data-field="${f.id}"><option value="">—</option>${f.options.map((o) => `<option ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`
        : `<input data-field="${f.id}" type="${f.type === "number" ? "number" : f.type === "date" ? "date" : "text"}" value="${esc(v || "")}" />`);
    }).join("");
  }
  function readFields(root) { const out = {}; root.querySelectorAll("[data-field]").forEach((el) => { out[el.dataset.field] = el.type === "checkbox" ? el.checked : el.value; }); return out; }

  // ---- auth ---------------------------------------------------------------
  function dropFrames() {
    if (inboxFrame) { inboxFrame.remove(); inboxFrame = null; }
    if (cashFrame) { cashFrame.remove(); cashFrame = null; }
  }
  // the chats or payments page was refused: either the session is over (login form) or the page is older than the
  // present session (it is opened again)
  let deniedAt = 0;
  window.addEventListener("message", async (e) => {
    if (e.origin !== location.origin || !e.data || e.data.nh !== "denied" || !S.me) return;
    if (![inboxFrame, cashFrame].some((f) => f && f.contentWindow === e.source) || Date.now() - deniedAt < 15000) return;
    deniedAt = Date.now();
    let s; try { s = await get("/session"); } catch (err) { return; }
    if (!S.me) return;
    if (!s.user) { S.me = null; showAuth(false); return; }
    dropFrames();
    if (S.route === "messages" || S.route === "cash") navigate();
  });
  let setupMode = false;
  let setupCode = false;
  function showAuth(setup) {
    setupMode = !!setup;
    dropFrames(); // no chats and no payments behind the login form
    $("tabbar").classList.add("hidden");
    $("app").classList.add("hidden");
    $("auth").classList.remove("hidden");
    $("auth-sub").textContent = setup ? "Первый запуск: создайте администратора" : "Войдите, чтобы продолжить";
    $("auth-name-row").classList.toggle("hidden", !setup);
    $("auth-code-row").classList.toggle("hidden", !(setup && setupCode));
    $("auth-btn").textContent = setup ? "Создать и войти" : "Войти";
    $("auth-pass").autocomplete = setup ? "new-password" : "current-password";
    $("auth-err").classList.add("hidden");
  }
  $("auth-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("auth-btn").disabled = true;
    try {
      const body = { email: val("auth-email"), password: $("auth-pass").value };
      if (setupMode) { body.name = val("auth-name"); body.token = val("auth-code"); }
      const d = await post(setupMode ? "/setup" : "/login", body);
      S.me = d.user;
      await boot();
    } catch (err) {
      $("auth-err").textContent = err.message;
      $("auth-err").classList.remove("hidden");
    } finally { $("auth-btn").disabled = false; }
  });
  $("logout").addEventListener("click", async (e) => { e.preventDefault(); try { await post("/logout"); } catch (err) { /* the session is dropped locally anyway */ } S.me = null; showAuth(false); });
  // personal Telegram for guest-message alerts: a code → «/link КОД» to the work bot
  async function telegramLink() {
    let st; try { st = await get("/me/telegram"); } catch (err) { toast(err.message); return; }
    if (!st.configured) { openSheet("Telegram", "", `<div class="n-note">Бот не настроен: на сервере нет CRM_BOT_TOKEN. Пока включите уведомления на самом устройстве.</div>${nBt("Понятно", "data-close")}`); return; }
    const render = (code) => st.linked ? openSheet("Что присылать", `в Telegram${st.bot ? `, бот @${esc(st.bot)}` : ""}`, `${st.bot_error ? `<div class="gx-note tip">Бот не отвечает: ${esc(st.bot_error)}</div>` : ""}
        <div id="tg-prefs">${(st.kinds || []).filter((k) => !k.admin || st.admin).map((k) => nLine(esc(k.name), esc(k.hint), nSw(st.prefs && st.prefs[k.key], `data-pref="${esc(k.key)}"`))).join("")}</div>
        <button class="n-lnk" style="color:var(--red)" id="tg-unlink">Отключить Telegram</button>`)
      : openSheet("Уведомления в Telegram", "сообщения гостей, брони, задачи", `<ol class="rp-steps"><li><i>1</i><div><b>Откройте бота${st.bot ? ` @${esc(st.bot)}` : ""}</b>${st.bot ? `<p><a class="n-lnk" href="https://t.me/${esc(st.bot)}" target="_blank" rel="noopener">Открыть в Telegram</a></p>` : ""}</div></li><li><i>2</i><div><b>Отправьте ему команду</b><p>Действует 30 минут.</p></div></li></ol>
        <div class="n-text mono" style="font-size:20px;text-align:center;user-select:all">/link ${esc(code)}</div>${nBts(nBt("Скопировать", `id="tg-copy"`), nBt("Готово", "data-close", "g"))}`);
    if (st.linked) {
      render("");
      const un = $("tg-unlink"); if (un) un.addEventListener("click", (e) => busy(e.currentTarget, async () => { await post("/me/telegram/unlink"); closeModal(); toast("Telegram отключён"); }));
      $("tg-prefs").addEventListener("change", async () => { const data = {}; $("tg-prefs").querySelectorAll("[data-pref]").forEach((i) => { data[i.dataset.pref] = i.checked; }); try { await post("/me/telegram/prefs", data); toast("Сохранено"); } catch (err) { toast(err.message); } });
      return;
    }
    let code = ""; try { code = (await post("/me/telegram/code")).code; } catch (err) { toast(err.message); return; }
    render(code);
    $("tg-copy").addEventListener("click", async () => { try { await navigator.clipboard.writeText("/link " + code); toast("Скопировано — вставьте боту"); } catch (e) { toast("Выделите команду и скопируйте"); } });
  }
  $("me-tg").addEventListener("click", (e) => { e.preventDefault(); telegramLink(); });
  $("me-pass").addEventListener("click", (e) => {
    e.preventDefault();
    openSheet("Сменить пароль", "", nFs(nFl("Текущий пароль", `<input id="np-cur" type="password" autocomplete="current-password" />`), nFl("Новый пароль, от 8 символов", `<input id="np" type="password" minlength="8" autocomplete="new-password" />`)) + nBt("Сохранить", `id="np-go"`));
    $("np-go").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try { await post("/me/password", { current: $("np-cur").value, password: $("np").value }); closeModal(); toast("Пароль изменён"); } catch (err) { toast(err.message); e.target.disabled = false; }
    });
  });

  // ---- routing --------------------------------------------------------------
  const ROUTES = {};
  const TITLES = { home: "Nova Home", messages: "Сообщения", bookings: "Шахматка", cash: "Оплаты", clients: "Гости", deals: "Сделки", tasks: "Задачи", reg: "Регистрация", analytics: "Аналитика",
    auto: "Автосообщения", connections: "Подключения", settings: "Настройки", channels: "Каналы", integrations: "Интеграции", commands: "Быстрые команды", fields: "Поля и статусы", pipelines: "Этапы сделок", users: "Сотрудники" };
  const SUBT = { "integrations/ai": "ИИ-ассистент", "integrations/req": "Реквизиты", "integrations/flow": "Сценарий заезда", "integrations/notif": "Уведомления", "integrations/rc": "RealtyCalendar", "integrations/mail": "Почта", "integrations/server": "Сервер", "channels/wa": "WhatsApp", "channels/tg": "Telegram", "channels/bk": "Booking.com", "channels/meta": "Instagram и Facebook", "channels/bots": "Боты", "channels/cloud": "WhatsApp Cloud API" };
  // navigate(after): «after» runs once the page has painted (and only if no newer navigation happened meanwhile)
  function navigate(after) {
    if (!S.me) return;  // the login form is on the screen (a tapped notification changes the address): boot() opens the page after the login
    const h = (location.hash || "#home").slice(1);
    const [name, arg] = h.split("/");
    if (!ROUTES[name]) { toast("Раздел не найден"); location.hash = "#home"; return; } // the hashchange re-enters navigate()
    const r = name;
    S.route = r;
    const seq = ++S.navSeq;
    const TAB4 = ["home", "messages", "bookings", "cash"];
    const navR = ({ revenue: "analytics", debts: "analytics", staff: "analytics", auto: "settings", connections: "settings", channels: "settings", integrations: "settings", commands: "settings", fields: "settings", pipelines: "settings", users: "settings" })[r] || r;
    document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("is-on", a.dataset.r === navR));
    document.querySelectorAll("#tabbar a").forEach((a) => a.classList.toggle("is-on", a.dataset.r === (TAB4.includes(r) ? r : "more")));
    $("side").classList.remove("open");
    closeSheet(); closePop();
    SRCH.seq++; $("search-res").classList.add("hidden");
    document.body.classList.toggle("frame-route", r === "messages" || r === "cash");
    document.body.classList.toggle("msg-route", r === "messages");
    if (r !== "messages") document.body.classList.remove("conv-open");
    $("top-title").textContent = SUBT[h] || TITLES[r] || "Nova Home";
    const main = $("main");
    main.classList.remove("hidden", "fill");
    if (inboxFrame && r !== "messages") inboxFrame.classList.add("hidden");
    if (cashFrame && r !== "cash") cashFrame.classList.add("hidden");
    main.onclick = null;
    main.innerHTML = `<div class="empty">Загрузка…</div>`;
    Promise.resolve(ROUTES[r](arg)).then(() => { if (!stale(seq) && typeof after === "function") after(); }, (err) => {
      if (stale(seq)) return;
      main.innerHTML = `<div class="empty">${esc(err.message)}<div style="margin-top:12px"><button class="btn" id="nav-retry">Повторить</button></div></div>`;
      $("nav-retry").addEventListener("click", () => navigate());
    });
  }
  window.addEventListener("hashchange", navigate);
  // a file dropped past the chat must not replace the CRM page with itself
  ["dragover", "drop"].forEach((n) => window.addEventListener(n, (e) => {
    if (e.defaultPrevented || !e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files") || e.target.closest("input[type=file]")) return;
    e.preventDefault(); e.dataTransfer.dropEffect = "none";
  }));
  // the chats iframe asks to open a booking card
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || !e.data) return;
    if (e.data.nh === "wa-lines") location.hash = "#channels/wa";
    if (e.data.nh === "booking" && e.data.id) openBooking(parseInt(e.data.id, 10));
    if (e.data.nh === "conv") document.body.classList.toggle("conv-open", !!e.data.open && S.route === "messages");
  });
  // client statuses («Без брони», «Постоянник»…), editable in «Поля карточек»
  async function loadStatuses(force) { if (!S.statuses || force) S.statuses = (await get("/clients/statuses").catch(() => ({ items: [] }))).items || []; return S.statuses; }
  function statusTag(name, extra) { if (!name) return ""; const s = (S.statuses || []).find((x) => x.name === name); const col = s ? s.color : "#6B7280"; return `<span class="tag st" style="background:${col}22;color:${col}" ${extra || ""}>${esc(name)}</span>`; }
  function statusOptions(sel) { const names = (S.statuses || []).map((s) => s.name); if (sel && !names.includes(sel)) names.push(sel); return `<option value="">без статуса</option>` + names.map((n) => `<option value="${esc(n)}" ${n === sel ? "selected" : ""}>${esc(n)}</option>`).join(""); }
  // phones: «Ещё» opens the menu as a sheet over the tab bar; one floating thing at a time
  $("tab-more").addEventListener("click", (e) => { e.preventDefault(); closeSheet(); $("side").classList.toggle("open"); });
  $("side-back").addEventListener("click", () => $("side").classList.remove("open"));
  $("side").addEventListener("click", (e) => { if (e.target.closest("#nav a")) $("side").classList.remove("open"); });
  function sheet(html, top) { $("side").classList.remove("open"); const s = $("sheet"); $("sheet-card").onclick = null; $("sheet-card").innerHTML = html; s.classList.toggle("top", !!top); s.classList.remove("hidden"); }
  function closeSheet() { const s = $("sheet"); if (s.classList.contains("hidden")) return; s.classList.add("hidden"); $("sheet-card").innerHTML = ""; $("sheet-card").onclick = null; closePop(); }
  $("sheet").addEventListener("click", (e) => { if (e.target.closest("[data-sclose]")) closeSheet(); });
  $("modal").addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeModal(); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("modal").classList.contains("hidden")) closeModal(); else if (!$("sheet").classList.contains("hidden")) closeSheet(); else { closePop(); $("side").classList.remove("open"); }
  });

  // ---- shared bits of the v117 pages ------------------------------------------
  const aptCls = (a) => /^A/i.test(a || "") ? "A" : /^B/i.test(a || "") ? "B" : "X";
  const PAYB = { paid: ["оплачено", "b-green"], prepaid: ["предоплата", "b-orange"], unpaid: ["не оплачено", "b-red"], unconfirmed: ["не подтверждена", "b-grey"] };
  const payBadge = (p) => { const x = PAYB[p] || PAYB.unpaid; return `<span class="badge ${x[1]}">${x[0]}</span>`; };
  const usd = (v) => v == null || v === "" ? "—" : (Number(v) < 0 ? "−$" : "$") + Math.round(Math.abs(Number(v))).toLocaleString("ru-RU");
  const usd2 = (v) => v == null || v === "" ? "—" : "$" + Number(v).toLocaleString("ru-RU", { maximumFractionDigits: 2 });
  const comma = (v) => String(v).replace(".", ",");
  const pct = (v) => v == null ? "—" : comma(v) + "%";
  const minsH = (v) => v == null ? "—" : v < 60 ? `${Math.round(v)} мин` : v < 1440 ? `${comma((v / 60).toFixed(1))} ч` : `${comma((v / 1440).toFixed(1))} дн`;
  const SRC1 = (s) => s === "Booking.com" ? "B" : s === "Airbnb" ? "A" : s === "Прямое" || s === "Сайт" || s === "Прямая" ? "D" : "O";
  // ▲ 6% / ▼ 2 п. — `good` = which direction is good («down» for response time)
  function dl(v, unit, good) {
    if (v == null) return "";
    const better = good === "down" ? v < 0 : v > 0;
    return `<span class="dl ${v === 0 ? "flat" : better ? "up" : "dn"}">${v > 0 ? "▲" : v < 0 ? "▼" : "•"} ${comma(Math.abs(v))}${unit}</span>`;
  }
  // the small graph of a home tile: line, soft fill, dot at today
  function sparkLine(vals, color) {
    const v = (vals || []).map((x) => (typeof x === "object" && x ? x.v : x)).filter((x) => x != null).map(Number);
    if (v.length < 3 || v.every((x) => x === v[0])) return "";
    const lo = Math.min(...v), hi = Math.max(...v), W = 100, H = 36, X = (i) => 3 + (W - 7) * i / (v.length - 1), Y = (x) => hi === lo ? H / 2 : 4 + (H - 8) * (1 - (x - lo) / (hi - lo));
    const pts = v.map((x, i) => `${X(i).toFixed(1)} ${Y(x).toFixed(1)}`).join(" L");
    return `<svg class="n-spark" viewBox="0 0 ${W} ${H}" style="color:${color}" aria-hidden="true"><path class="f" d="M${pts} L${X(v.length - 1).toFixed(1)} ${H} L3 ${H}z"/><path class="l" d="M${pts}"/><circle cx="${X(v.length - 1).toFixed(1)}" cy="${Y(v[v.length - 1]).toFixed(1)}" r="2.8"/></svg>`;
  }
  const ago = (s) => {
    if (!s) return "";
    const m = Math.round((Date.now() - new Date(s.length > 10 ? s : s + "T12:00")) / 60000);
    if (m < 60) return m <= 1 ? "только что" : `${m} мин назад`;
    if (m < 1440) return `${Math.round(m / 60)} ч назад`;
    const d = Math.round(m / 1440); return d === 1 ? "вчера" : `${d} дн. назад`;
  };
  // «Написать» / «Документы» from the home timeline and the chessboard: the guest's chat if we know it, else the booking card
  async function writeTo(bid, chatId) {
    if (chatId) { location.hash = `#messages/${chatId}`; return; }
    try { const b = await get(`/bookings/${bid}/card`); const c = (b.chats || [])[0]; if (c) { location.hash = `#messages/${c.id}`; return; } } catch (err) { toast(err.message); return; }
    toast("Чат гостя не найден — привяжите его в карточке брони"); openBooking(bid);
  }
  async function docsFor(bid) {
    let b; try { b = await get(`/bookings/${bid}/card`); } catch (err) { toast(err.message); return; }
    bookingDocs(b);
  }

  // ---- home -----------------------------------------------------------------
  const minsW = (v) => v == null ? "—" : v < 1 ? "до 1 мин" : v < 60 ? `${Math.round(v)} мин` : (() => { const h = Math.floor(Math.round(v) / 60), m = Math.round(v) % 60; return h >= 10 || !m ? `${h} ч` : `${h} ч ${m} мин`; })();
  const speedCls = (v) => v == null ? "" : v > 15 ? "bad" : v > 5 ? "warn" : "ok";
  // how the team talks to guests: three numbers of the last 7 days, everything else is one tap away
  function reviewCard(v, sp, admin) {
    if (!v && !sp) return "";
    const r = v && v.review, s = (r && r.scores) || {};
    const mark = (x) => x == null ? "—" : x, c = (x) => x == null || x >= 6 ? "" : "bad", at = (k) => `href="#analytics/review" data-rvopen="${k}"`;
    const lost = (r && r.lost) || [];
    // only the marks (owner): the explanation opens on a tap
    const ring = (v, t, k, ic, pc, cls) => `<a class="n-mk ${cls || ""}" ${at(k)}><span><svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="28"/>${pc ? `<circle class="v" cx="32" cy="32" r="28" pathLength="100" stroke-dasharray="${pc} 100"/>` : ""}</svg><b>${v}</b></span><small>${t}</small></a>`;
    const m10 = (k, t, cl) => ring(mark(s[k]), t, "cr:" + k, "", s[k] == null ? 0 : s[k] * 10, c(s[k]) || cl), a5 = sp && sp.all.avg;
    return gCard("Качество общения", `<div class="n-mks">${ring(a5 == null ? "—" : `${a5 < 100 ? Math.round(a5) : "99+"}<i>мин</i>`, "В среднем", "sp:all", "", a5 == null ? 0 : Math.max(8, Math.min(100, Math.round(500 / Math.max(5, a5)))), a5 != null && speedCls(a5) === "bad" ? "bad" : "")}${m10("politeness", "Вежливость", "")}${m10("clean", "Чистота речи", "sky")}${m10("sales", "Продажи", "or")}${m10("clarity", "Ясность", "gr")}${ring(lost.length, "Вернуть", "lost", "", lost.length ? 100 : 0, lost.length ? "bad" : "")}</div>`, nLnk("Разбор", `href="#analytics/review"`));
  }
  // money ahead: earned so far + already booked, one bar per month on one scale
  function aheadCard(list) {
    if (!list || !list.length) return "";
    const mx = Math.max(1, ...list.map((x) => x.expected || 0));
    return gCard("Впереди", list.map((x) => { const f = x.current ? x.fact || 0 : 0, b = Math.max(0, (x.expected || 0) - f);
      return `<a class="n-ah" href="#analytics"><div>${esc(x.label)}<b>${usd(x.expected)}</b></div><span class="gx-line"><i style="width:${(100 * f / mx).toFixed(1)}%"></i>${b ? `<i class="s" style="width:${(100 * b / mx).toFixed(1)}%"></i>` : ""}</span></a>`; }).join(""), `<span class="gx-lg"><i></i>есть <i class="s"></i>забронировано</span>`);
  }
  ROUTES.home = async () => {
    const seq = S.navSeq;
    const d = await get("/dashboard");
    if (stale(seq)) return;
    if (d.features) S.features = Object.assign({}, S.features, d.features);
    S.home = d;
    const n = d.numbers || {}, a = d.attention || {}, tk = d.tasks || {}, rp = d.reply || {};
    const admin = S.me.role === "admin";
    const now = new Date();
    const unpaid = a.unpaid || [];
    const rd = rp.median != null && rp.prev != null ? Math.round(rp.median - rp.prev) : null;
    const tiles = nTiles(
      admin ? nTile({ ic: "money", hero: 1, v: usd(n.revenue), t: `Выручка с 1 ${MONTHS_FULL[now.getMonth()]}`, chip: gchip(n.revenue_d, "%"), sub: esc(n.revenue_base || ""), line: sparkLine(n.spark_revenue, "#fff"), href: "#analytics" })
        : nTile({ ic: "key", hero: 1, v: n.free == null ? "—" : n.free, t: "Свободно сегодня", chip: n.week_ahead == null ? "" : nChip(`неделя ${pct(n.week_ahead)}`), href: "#bookings" }),
      nTile({ ic: "bed", c: "sky", v: n.occupancy == null ? "—" : Math.round(n.occupancy) + "%", t: "Загрузка сегодня", chip: gchip(n.occupancy_d, " п."), sub: n.available ? `${n.occupied} из ${n.available} кв.` : "", line: sparkLine(n.spark_occupancy, "#1E88E5"), href: "#bookings" }),
      nTile({ ic: "in", c: "gr", v: `${d.arrivals} / ${d.departures}`, t: "Заезды / выезды", chip: unpaid.length ? nChip(`${unpaid.length} с долгом`, "dn") : (() => { const ins = (d.events || []).filter((e) => e.kind === "in"), all = ins.length && ins.every((e) => e.pay === "paid"); return nChip(all ? "все оплачены" : `живут ${d.staying}`, all ? "up" : ""); })(), sub: unpaid.length && a.unpaid_sum ? `${usd(a.unpaid_sum)} к получению` : "", at: `data-day="1"` }),
      nTile({ ic: "chat", c: "or", v: minsW(rp.median), t: "Ответ гостям", chip: rd != null ? gchip(rd, " мин", "down") : "", sub: "обычно за 7 дн.", href: "#analytics/review" }));
    const acts = nActs([["cash", "Оплата", `href="#cash"`], ["task", "Задача", `id="qa-task"`], ["doc", "Горничным", `id="qa-report"`], ["user", "Гость", `id="qa-guest"`]]);
    // attention: only what needs a hand today
    const att = [];
    if (a.waiting) att.push(nRow(nIc("chat", "re"), `${plural(a.waiting, "чат", "чата", "чатов")} без ответа`, a.oldest ? `дольше всех ждут ${minsW(a.oldest.wait_min)}` : "", chev, `href="#messages${a.oldest ? "/" + a.oldest.id : ""}"`));
    if (tk.overdue) att.push(nRow(nIc("late", "or"), plural(tk.overdue, "просроченная задача", "просроченные задачи", "просроченных задач"), "", chev, `data-tasks="late"`));
    if (unpaid.length) att.push(nRow(nIc("money", "or"), `Долг ${usd(a.unpaid_sum)}`, `${unpaid.map((x) => esc(x.apartment)).join(", ")} · заезд сегодня`, chev, unpaid.length === 1 ? `data-bopen="${unpaid[0].id}"` : `data-go="#analytics/debts"`));
    (a.nocontact || []).slice(0, 3).forEach((x) => att.push(nRow(nAp(x.apartment), esc(x.guest || "Гость"), "заезд сегодня, связи не было", chev, `data-bopen="${x.id}"`)));
    if ((a.tight || []).length) att.push(nRow(nIc("broom", "sky"), "Срочная уборка", a.tight.map((x) => `${esc(x.apartment)} · ${minsW(x.gap_min)}`).join(", "), chev, `data-day="1"`));
    if (d.last_sync && Date.now() - new Date(d.last_sync) > 6 * 3600000) att.push(nRow(nIc("sync", "re"), "Календарь не обновляется", `последний раз ${esc(ago(d.last_sync))}`, chev, `href="#connections"`));
    // today: what is still ahead (and the last half hour), at most 6 lines
    const hmMin = (t) => parseInt(t, 10) * 60 + parseInt(String(t).slice(3, 5), 10);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const events = d.events || [], ahead = events.filter((e) => hmMin(e.time) >= nowMin - 30);
    const evRow = (e) => { const debt = Number(e.debt) > 0 && e.pay !== "paid";
      return nRow(`<span class="n-tm ${e.time_set ? "" : "q"}">${esc(e.time)}</span>`, esc(e.apartment), esc(e.guest || "Гость"), debt ? nChip(`${e.kind === "in" ? "заезд" : "выезд"} · долг ${usd(e.debt)}`, "dn") : nChip(e.kind === "in" ? "заезд" : "выезд", e.kind === "in" ? "up" : ""), `data-bopen="${e.id}"`); };
    const today = nCard("Сегодня", ahead.length ? ahead.slice(0, 6).map(evRow).join("") : nEmpty(events.length ? "На сегодня всё" : `Заездов и выездов нет · живут ${d.staying}`), nLnk(ahead.length > 6 ? `Ещё ${ahead.length - 6}` : "Весь день", `data-day="1"`));
    // month calendar with occupancy per day (the owner asked to keep it exactly as it was)
    const cal = n.calendar || [];
    let calHtml = "";
    if (cal.length) {
      const d0 = new Date(cal[0].date + "T00:00"); const lead = (d0.getDay() + 6) % 7; const t = todayIso();
      calHtml = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"].map((w) => `<div class="w">${w}</div>`).join("") + "<div></div>".repeat(lead) +
        cal.map((x) => { const day = parseInt(x.date.slice(8), 10), o = x.occupancy; const k = x.date === t ? "tod" : x.date < t ? "past" : o >= 95 ? "full" : o >= 80 ? "hi" : o != null && o < 50 ? "lo" : "";
          return `<div class="d0 ${k}" data-cal="${x.date}" title="${o == null ? "" : `загрузка ${o}% · свободно ${x.free}`}">${day}<em>${o == null ? "" : Math.round(o) + "%"}</em></div>`; }).join("");
    }
    const calCard = cal.length ? `<div class="card"><div class="ch"><h3>${esc(n.month_label || "")} ${now.getFullYear()}</h3>${admin ? `<a href="#analytics">Статистика</a>` : ""}</div><div class="cal">${calHtml}</div>
            <div class="note" style="margin-top:8px">Загрузка по дням из шахматки. Нажмите на день — откроется шахматка с этой даты.</div></div>` : "";
    const nb = d.new_bookings || [];
    const news = nb.length ? nCard("Новые брони", nb.slice(0, 5).map((b) => nRow(nAp(b.apartment), esc(b.guest || "Гость"), `${dRange(b.checkin, b.checkout)}${b.source ? " · " + esc(b.source) : ""}`, `<b>${usd(b.amount)}</b><small>${esc(ago(b.created))}</small>`, `data-bopen="${b.id}"`)).join("")) : "";
    const tasks = gCard("Мои задачи", tk.overdue || tk.mine_today || tk.done ? `<div class="n-t3">${nT3([[tk.overdue || 0, "просрочены", `data-tasks="mine"`, tk.overdue ? "bad" : ""], [tk.mine_today || 0, "сегодня", `data-tasks="mine"`], [tk.done || 0, "готово", `data-tasks="done"`]])}</div>` : `<div class="n-note">Задач нет</div>`, nLnk("+ Задача", `data-qa="qa-task"`));
    const pushNeed = await pushNeeded();
    if (stale(seq)) return;
    const push = pushNeed ? nCard("", `<div class="n-row">${nIc("bell", "or")}<span class="m wrap"><b>${pushNeed === "ios" ? "Уведомления на iPhone" : "Уведомления выключены"}</b><small>${pushNeed === "ios" ? "Поделиться → «На экран “Домой”»" : "Гость напишет — телефон промолчит"}</small></span>${nRb("push-x", "no", "Скрыть на неделю", "f")}</div><div class="n-bts" style="margin-bottom:12px">${pushNeed === "ios" ? "" : nBt("Включить", `id="push-on"`)}${nBt("В Telegram", `id="push-tg"`, "g")}</div>`) : "";
    $("main").innerHTML = nx(tiles, `<div class="n-hidepc">${acts}</div>`, push, `<div class="n-d2"><div>${att.length ? nCard("Требует внимания", att.join("")) : ""}${today}${admin ? aheadCard(n.expected) : ""}${news}</div><div><div class="n-hideph">${acts.replace(/id="qa-/g, `data-qa="qa-`)}</div><div class="n-qual">${reviewCard(d.review, d.speed, admin)}</div>${calCard}${tasks}</div></div>`);
    const on = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
    on("push-on", (e) => busy(e.currentTarget, async () => { await enablePush(); navigate(); }));
document.querySelectorAll("[data-rvopen]").forEach((b) => b.addEventListener("click", () => { S.cache.rv = { id: 0, days: 7 }; S.cache.rvOpen = b.dataset.rvopen; }));
    on("push-tg", () => telegramLink());
    on("push-x", () => { try { localStorage.setItem("nh_pushbar_off", String(Date.now() + 7 * 86400000)); } catch (err) { /* ignore */ } navigate(); });
    const QA = { "qa-task": () => taskForm({ title: "" }, () => navigate()), "qa-report": () => reportModal(d), "qa-guest": () => clientForm({}) };
    onMain((e) => {
      const q = e.target.closest("[data-qa], [id^=qa-]"); if (q) { QA[q.dataset.qa || q.id](); return; }
      const bo = e.target.closest("[data-bopen]"); if (bo) { e.preventDefault(); openBooking(parseInt(bo.dataset.bopen, 10)); return; }
      const dy = e.target.closest("[data-day]"); if (dy) { e.preventDefault(); S.cache.bk = Object.assign(S.cache.bk || {}, { view: "day", date: todayIso() }); location.hash = "#bookings"; if (S.route === "bookings") navigate(); return; }
      const cd = e.target.closest("[data-cal]"); if (cd) { const st = S.cache.bk || {}; st.view = "chess"; st.v = 2; st.span = 75; st.start = addDays(cd.dataset.cal, -14); st.sx = null; S.cache.bk = st; location.hash = "#bookings"; return; }
      const ts = e.target.closest("[data-tasks]"); if (ts) { S.cache.taskFilter = { tab: ts.dataset.tasks }; location.hash = "#tasks"; return; }
      const go = e.target.closest("[data-go]"); if (go) { e.preventDefault(); location.hash = go.dataset.go; }
    });
  };
  // the morning list for the housekeepers: times, copy, send to the work chat
  function reportModal(d) {
    const r = d.report || { rows: [], departures: [] }; const last = (d.report_last_sent || "").split("|");
    openSheet("Список горничным", last[0] === d.date ? `отправлен в ${esc((last[1] || "").slice(11, 16))}` : "утром уйдёт в рабочий чат сам",
      `${r.rows.length ? `<div>${r.rows.map((x) => nRow(`<button class="n-tm ${x.eta_src === "chat" || x.eta_src === "calendar" ? "" : "q"}" data-eta-bk="${x.booking_id}" data-eta="${esc(x.eta)}" data-note="${esc(x.note)}" title="Уточнить время">${esc(x.eta)}</button>`, `${esc(x.apartment)} · ${esc(x.guest || "Гость")}`, [x.note ? esc(x.note) : "", x.turnover ? `уборка после выезда в ${esc(x.departure_time)}` : "", x.eta_src === "default" ? "время не уточнено" : ""].filter(Boolean).join(" · "), `<button class="n-rb f" data-eta-bk="${x.booking_id}" data-eta="${esc(x.eta)}" data-note="${esc(x.note)}" aria-label="Уточнить время">${gi("clock")}</button>`)).join("")}</div>` : nEmpty("Сегодня заездов нет")}
      ${r.departures.length ? kv([["Выезды", r.departures.map((x) => `${esc(x.apartment)} до ${esc(x.time)}`).join(", ")]]) : ""}
      <details><summary>Текст сообщения</summary><pre id="rep-text" class="rep__text">${esc(r.text || "")}</pre></details>
      ${nBts(nBt("В рабочий чат", `id="rep-send" ${S.features.bot === false ? `disabled title="Telegram-бот не настроен"` : ""}`), nBt("Скопировать", `id="rep-copy"`, "g"))}`);
    $("rep-copy").addEventListener("click", async () => {
      const text = $("rep-text").textContent;
      try { await navigator.clipboard.writeText(text); toast("Скопировано — вставьте в WhatsApp-группу"); }
      catch (e) { $("rep-text").closest("details").open = true; try { const rg = document.createRange(); rg.selectNodeContents($("rep-text")); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(rg); } catch (e2) { /* ignore */ } toast("Выделено — скопируйте"); }
    });
    $("rep-send").addEventListener("click", (e) => busy(e.currentTarget, async () => { const res = await post("/report/arrivals/send", { date: d.date }); toast(`Отправлено в ${res.chats} чат(а)`); closeModal(); }));
    $("modal-card").querySelectorAll("[data-eta-bk]").forEach((btn) => btn.addEventListener("click", () => etaModal(parseInt(btn.dataset.etaBk, 10), btn.dataset.eta, btn.dataset.note)));
  }
  // ---- messages (embedded inbox) ----------------------------------------
  // the chats iframe is created once and kept alive (no reload, no lost
  // draft when switching sections); other screens render into #main
  let inboxFrame = null;
  ROUTES.messages = (chatId) => {
    if (!inboxFrame) {
      inboxFrame = document.createElement("iframe");
      inboxFrame.className = "inbox-frame";
      inboxFrame.title = "Чаты";
      inboxFrame.src = "/inbox/?v=" + (window.NH_VERSION || "0") + "&embed=1" + (chatId ? "#chat=" + chatId : "");
      $("col").appendChild(inboxFrame);
    } else if (chatId) {
      try { inboxFrame.contentWindow.postMessage({ nh: "open", chat: parseInt(chatId, 10) }, location.origin); } catch (e) { /* ignore */ }
    }
    $("main").innerHTML = "";
    $("main").classList.add("hidden");
    inboxFrame.classList.remove("hidden");
  };

  // ---- cash («Оплаты», embedded page) -----------------------------------
  let cashFrame = null;
  ROUTES.cash = (sub) => {
    if (!cashFrame) {
      cashFrame = document.createElement("iframe");
      cashFrame.className = "inbox-frame";
      cashFrame.title = "Оплаты";
      cashFrame.src = "/cash/?v=" + (window.NH_VERSION || "0") + "&embed=1" + (sub ? "#" + sub : "");
      $("col").appendChild(cashFrame);
    }
    $("main").innerHTML = "";
    $("main").classList.add("hidden");
    cashFrame.classList.remove("hidden");
  };

  // ---- deals ------------------------------------------------------------------
  const KIND_NAMES = { open: "в работе", won: "успешно", lost: "потеряно" };
  ROUTES.deals = async () => {
    const seq = S.navSeq;
    const q = S.cache.dealQ || "";
    const want = sessionStorage.getItem("crm_pipeline");
    // pipelines and the board load together; the board is refetched only if the remembered pipeline is gone
    const [pipes, firstDeals] = await Promise.all([get("/pipelines"), want ? get(`/deals?pipeline=${want}&q=${encodeURIComponent(q)}`).catch(() => null) : null]);
    S.pipelines = pipes;
    const pid = parseInt(want || S.pipelines[0].id, 10);
    const p = S.pipelines.find((x) => x.id === pid) || S.pipelines[0];
    sessionStorage.setItem("crm_pipeline", p.id);
    const deals = firstDeals && p.id === pid ? firstDeals : await get(`/deals?pipeline=${p.id}&q=${encodeURIComponent(q)}`);
    if (stale(seq)) return;
    const phone = matchMedia("(max-width: 760px)").matches;
    const of = (s) => deals.filter((d) => d.stage_id === s.id), sumOf = (l) => l.reduce((a, d) => a + (Number(d.amount) || 0), 0);
    const line = (d) => [d.apartment ? esc(d.apartment) : "", d.checkin ? dRange(d.checkin, d.checkout) : ""].filter(Boolean).join(" · ") || "Квартира не выбрана";
    const bar = `<div class="n-bar">${nQ("deal-q", "Гость, квартира", q)}<span class="grow n-hideph"></span>${nRb("deal-menu", "more", "Ещё")}${nRb("deal-add", "plus", "Новая сделка", "p")}</div>`;
    let body;
    if (phone) {
      if (!p.stages.some((s) => s.id === S.cache.dealStage)) S.cache.dealStage = (p.stages.find((s) => of(s).length) || p.stages[0]).id;
      const st = p.stages.find((s) => s.id === S.cache.dealStage), items = of(st), sum = sumOf(items), max = S.cache.dealMax || 60;
      body = `${nPills(p.stages.map((s) => [s.id, s.name, of(s).length]), st.id, "stg")}
        <div class="n-hd"><span>${plural(items.length, "сделка", "сделки", "сделок")}</span><span>${sum ? usd(sum) : ""}</span></div>
        ${items.length ? nCard("", items.slice(0, max).map((d) => nRow(nAv(d.client_name || d.title), `${esc(d.title)}${d.unread ? ` <i class="pill">${d.unread}</i>` : ""}`, line(d), `${d.amount ? `<b>${usd(d.amount)}</b>` : ""}${d.last_msg_at ? `<small>${esc(ago(d.last_msg_at))}</small>` : ""}`, `data-deal="${d.id}"`)).join("") + (items.length > max ? `<button class="n-more" data-dmore>Показать ещё</button>` : "")) : `<div class="card">${nEmpty(q ? "Ничего не найдено" : "На этом этапе сделок нет")}</div>`}`;
    } else {
      body = `<div class="kanban" id="kanban">${p.stages.map((s) => { const items = of(s), sum = sumOf(items);
        return `<div class="kcol" data-stage="${s.id}"><div class="kcol__head" title="${KIND_NAMES[s.kind] || "в работе"}"><span><i class="kcol__dot" style="background:${esc(s.color || "#999")}"></i>${esc(s.name)} <em>${items.length || ""}</em></span><small>${sum ? usd(sum) : ""}</small></div>
          ${items.map((d) => `<div class="kcard ${d.unread ? "has-unread" : ""}" draggable="true" data-deal="${d.id}" title="${esc(d.owner_name || "")}${ageDays(d.created_at) ? ` · сделке ${esc(ageDays(d.created_at))}` : ""}"><b>${esc(d.title)}${d.unread ? ` <span class="pill">${d.unread}</span>` : ""}</b>
            <div class="muted small">${line(d)}</div><div class="meta"><span class="amt">${d.amount ? usd(d.amount) : "—"}</span><span>${d.last_msg_at ? esc(ago(d.last_msg_at)) : ""}</span></div></div>`).join("")}</div>`; }).join("")}</div>`;
    }
    $("main").innerHTML = nx(bar, body);
    keepFocus("deal-q");
    let t;
    $("deal-q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { S.cache.dealQ = e.target.value.trim(); navigate(); }, 400); });
    $("deal-add").addEventListener("click", () => dealForm(null, { pipeline_id: p.id }));
    $("deal-menu").addEventListener("click", () => menu("Сделки", S.pipelines.length > 1 ? esc(p.name) : "", [
      ...S.pipelines.filter((x) => x.id !== p.id).map((x) => ({ ic: "deal", t: esc(x.name), s: "другая воронка", fn: () => { sessionStorage.setItem("crm_pipeline", x.id); navigate(); } })),
      { ic: "sync", t: "Обновить из чатов и броней", s: "новые чаты станут сделками", fn: async () => { try { const r = await post("/deals/backfill"); toast(`Создано: ${r.created}, передвинуто: ${r.moved}`); navigate(); } catch (err) { toast(err.message); } } },
      S.me.role === "admin" && { ic: "gear", c: "or", t: "Настроить этапы", href: "#pipelines" }]));
    onMain((e) => {
      const sg = e.target.closest("[data-stg]"); if (sg) { S.cache.dealStage = parseInt(sg.dataset.stg, 10); S.cache.dealMax = 0; navigate(); return; }
      if (e.target.closest("[data-dmore]")) { S.cache.dealMax = (S.cache.dealMax || 60) + 60; navigate(); return; }
      const c = e.target.closest("[data-deal]"); if (c) openDeal(parseInt(c.dataset.deal, 10));
    });
    const on = document.querySelector(".n-pills .is-on"); if (on) on.scrollIntoView({ block: "nearest", inline: "center" });
    const kb = $("kanban");
    if (!kb) return;
    // a vertical wheel over a column that has nothing (more) to scroll moves the board sideways — no Shift needed
    kb.addEventListener("wheel", (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || e.ctrlKey) return;
      const col = e.target.closest(".kcol");
      const canScroll = col && col.scrollHeight > col.clientHeight + 1 && (e.deltaY < 0 ? col.scrollTop > 0 : col.scrollTop + col.clientHeight < col.scrollHeight - 1);
      if (canScroll) return;
      kb.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
    let dragId = null;
    kb.addEventListener("dragstart", (e) => { const c = e.target.closest("[data-deal]"); if (c) { dragId = c.dataset.deal; S.dragging = true; e.dataTransfer.effectAllowed = "move"; } });
    kb.addEventListener("dragend", () => { S.dragging = false; kb.querySelectorAll(".kcol.over").forEach((c) => c.classList.remove("over")); });
    kb.addEventListener("dragover", (e) => { const col = e.target.closest(".kcol"); if (col && dragId) { e.preventDefault(); col.classList.add("over"); } });
    kb.addEventListener("dragleave", (e) => { const col = e.target.closest(".kcol"); if (col) col.classList.remove("over"); });
    kb.addEventListener("drop", async (e) => {
      const col = e.target.closest(".kcol");
      if (!col || !dragId) return;
      e.preventDefault();
      col.classList.remove("over");
      const id = dragId; dragId = null; S.dragging = false;
      try { await patch(`/deals/${id}`, { stage_id: parseInt(col.dataset.stage, 10) }); navigate(); } catch (err) { toast(err.message); }
    });
  };

  async function loadPipelines() { if (!S.pipelines.length) S.pipelines = await get("/pipelines"); return S.pipelines; }
  // pick one of several from a sheet: list = [[value, caption, colour]]
  function pick(title, list, cur, fn) {
    openSheet(title, "", `<div>${list.map(([v, t, c]) => nRow(c ? `<span class="n-dot b" style="background:${esc(c)}"></span>` : "", esc(t), "", `<span class="n-ck ${String(v) === String(cur) ? "on" : ""}">${gi("ok")}</span>`, `data-pk="${esc(v)}"`)).join("")}</div>`);
    $("modal-card").onclick = (e) => { const b = e.target.closest("[data-pk]"); if (!b) return; closeModal(); fn(b.dataset.pk); };
  }
  async function openDeal(id) {
    let d;
    try { d = await get(`/deals/${id}`); await loadFields(); await loadPipelines(); } catch (err) { toast(err.message); return; }
    const p = S.pipelines.find((x) => x.id === d.pipeline_id) || S.pipelines[0];
    const si = p.stages.findIndex((s) => s.id === d.stage_id), st = p.stages[si] || p.stages[0];
    const n = d.checkin && d.checkout ? nights(d.checkin, d.checkout) : 0, open = d.tasks.filter((t) => t.status !== "done");
    const own = fieldsFor("deal").map((f) => { const v = (d.fields || {})[f.id]; return v ? [esc(f.name), f.type === "checkbox" ? "да" : esc(v)] : null; }).filter(Boolean);
    openSheet(esc(d.title), [d.apartment ? esc(d.apartment) : "", d.checkin ? dRange(d.checkin, d.checkout) : "", n ? plural(n, "ночь", "ночи", "ночей") : ""].filter(Boolean).join(" · ") || "Квартира не выбрана", `
      ${d.amount ? `<div class="gx-big">${usd(d.amount)}</div>` : ""}
      <div class="n-stage" aria-hidden="true">${p.stages.filter((s) => s.kind !== "lost").map((s) => `<i class="${p.stages.indexOf(s) <= si && st.kind !== "lost" ? "on" : ""}"></i>`).join("")}</div>
      <div>${nOp("flag", "", esc(st.name), d.auto_why ? esc(`само: ${d.auto_why}`) : "этап сделки", `id="d-stage"`, `<span class="n-lnk">Изменить</span>`)}
        ${d.client_id ? nOp("user", "sky", esc(d.client_name || "Карточка гостя"), d.client_phone ? "+" + esc(d.client_phone) : "", `id="d-client"`) : ""}
        ${d.booking_id ? nOp("cal", "gr", "Бронь", "", `data-bopen="${d.booking_id}"`) : ""}
        ${(d.chats || []).map((c) => nOp("chat", "gr", esc(c.channel_name), c.title && c.title !== d.title ? esc(c.title) : "", `data-chat="${c.id}"`)).join("")}
        ${nOp("task", "or", "Задачи", open.length ? `${esc(open[0].title)}${open[0].due ? " · " + esc(dtShort(open[0].due)) : ""}` : "нет", `id="d-task"`, `${open.length > 1 ? `<b>${open.length}</b>` : ""}<span class="n-lnk">+ Задача</span>`)}</div>
      ${d.guests || own.length || d.owner_name ? kv([d.guests ? ["Гостей", d.guests] : null, ...own, d.owner_name ? ["Ведёт", esc(d.owner_name)] : null]) : ""}
      ${d.notes ? `<div class="n-text">${esc(d.notes)}</div>` : ""}
      ${d.tasks.length > 1 || (d.log && d.log.length) ? `<details><summary>История</summary><div style="padding-top:8px">${d.tasks.map((t) => nRow("", esc(t.title), esc(dtShort(t.due)), t.status === "done" ? nChip("готово", "up") : "", "", t.status === "done" ? "done" : "")).join("")}${(d.log || []).map((l) => nRow("", esc(l.rule_name), esc((l.text || "").slice(0, 60)), l.status === "sent" ? nChip("выполнено", "up") : nChip("ошибка", "dn"))).join("")}</div></details>` : ""}
      ${nBts(d.client_id ? nBt("Написать", `id="d-chat"`) : "", nBt("Изменить", `id="d-edit"`, "g"))}
      <button class="n-lnk" style="color:var(--red)" id="d-del">Удалить сделку</button>`, nAv(d.client_name || d.title));
    $("d-stage").addEventListener("click", () => pick("Этап сделки", p.stages.map((s) => [s.id, s.name, s.color || "#999"]), d.stage_id, async (v) => { try { await patch(`/deals/${id}`, { stage_id: parseInt(v, 10) }); toast("Этап изменён"); if (S.route === "deals") navigate(); openDeal(id); } catch (err) { toast(err.message); } }));
    $("d-edit").addEventListener("click", () => dealForm(d));
    $("d-task").addEventListener("click", () => taskForm({ deal_id: d.id, client_id: d.client_id, title: "" }, () => openDeal(id)));
    $("d-del").addEventListener("click", (e) => { if (!confirm("Удалить сделку?")) return; busy(e.currentTarget, async () => { await del(`/deals/${id}`); closeModal(); navigate(); }); });
    if ($("d-client")) $("d-client").addEventListener("click", () => { closeModal(); location.hash = `#clients/${d.client_id}`; });
    if ($("d-chat")) $("d-chat").addEventListener("click", () => { if ((d.chats || []).length) { closeModal(); location.hash = `#messages/${d.chats[0].id}`; } else openClientChat(d.client_id); });
    $("modal-card").querySelectorAll("[data-chat]").forEach((a) => a.addEventListener("click", () => { closeModal(); location.hash = `#messages/${a.dataset.chat}`; }));
    $("modal-card").querySelectorAll("[data-bopen]").forEach((a) => a.addEventListener("click", () => openBooking(parseInt(a.dataset.bopen, 10))));
  }

  async function dealForm(d, defaults) {
    d = d || Object.assign({ title: "", amount: "", apartment: "", checkin: "", checkout: "", guests: "", notes: "", client_id: null }, defaults || {});
    try { await loadClients(); await loadFields(); await loadPipelines(); } catch (err) { toast(err.message); return; }
    const pid = d.pipeline_id || S.pipelines[0].id;
    const p = S.pipelines.find((x) => x.id === pid) || S.pipelines[0];
    openSheet(d.id ? "Изменить сделку" : "Новая сделка", "", nFs(
      nSel("Гость", "f-client", clientOptions(d.client_id)),
      nF2(nIn("Квартира", "f-apt", d.apartment, `placeholder="A-066"`), nIn("Сумма, $", "f-amt", d.amount, `type="number" step="any" inputmode="decimal"`)),
      nF2(nFl("Заезд", `<input id="f-in" type="date" value="${esc(d.checkin || "")}" />`), nFl("Выезд", `<input id="f-out" type="date" value="${esc(d.checkout || "")}" />`)),
      nSel("Этап", "f-stage", p.stages.map((s) => `<option value="${s.id}" ${s.id === d.stage_id ? "selected" : ""}>${esc(s.name)}</option>`).join("")),
      `<details ${d.id && (d.notes || d.guests) ? "open" : ""}><summary>Ещё</summary><div class="n-fs" style="padding-top:8px">${nIn("Название", "f-title", d.title, `placeholder="по гостю и квартире"`)}${nF2(nIn("Гостей", "f-guests", d.guests, `type="number" inputmode="numeric"`), nSel("Кто ведёт", "f-owner", userOptions(d.owner_uid || S.me.id)))}${fieldInputs("deal", d.fields)}${nTa("Заметки", "f-notes", d.notes)}</div></details>`)
      + nBt("Сохранить", `id="f-go"`));
    $("f-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { title: val("f-title"), client_id: val("f-client") ? parseInt(val("f-client"), 10) : null, pipeline_id: p.id,
        stage_id: parseInt(val("f-stage"), 10), apartment: val("f-apt"), checkin: val("f-in"), checkout: val("f-out"),
        amount: val("f-amt"), guests: val("f-guests"), owner_uid: parseInt(val("f-owner"), 10), notes: val("f-notes"), fields: readFields($("modal-card")) };
      const r = d.id ? await patch(`/deals/${d.id}`, body) : await post("/deals", body);
      closeModal(); toast("Сохранено");
      if (S.route === "deals") navigate(); else openDeal(r.id);
    }));
  }
  // ---- clients ----------------------------------------------------------------
  // where the guest is now: one grey line under the name
  const guestLine = (c) => c.now ? `Живёт · ${esc(c.now)}` : c.next_stay ? `Заезд ${esc(dShort(c.next_stay))}` : c.last_stay ? `Выезд ${esc(dShort(c.last_stay))}${c.last_stay.slice(0, 4) !== todayIso().slice(0, 4) ? " " + c.last_stay.slice(0, 4) : ""}` : c.phone ? "+" + esc(c.phone) : esc(c.source || "Без брони");
  ROUTES.clients = async (id) => {
    if (id) return openClient(parseInt(id, 10), true);
    const seq = S.navSeq, admin = S.me.role === "admin";
    const load = () => { const q = S.cache.clientQ || "", st = S.cache.clientSt; return get(`/clients?history=1&q=${encodeURIComponent(q)}${st !== undefined ? "&status=" + encodeURIComponent(st) : ""}`); };
    const [, first] = await Promise.all([loadStatuses(true), load()]);
    if (stale(seq)) return;
    // who lives here now, then who arrives next, then who left last
    const rank = (l) => l.slice().sort((a, b) => (b.now ? 1 : 0) - (a.now ? 1 : 0) || (a.next_stay || "9") .localeCompare(b.next_stay || "9") || (b.last_stay || "").localeCompare(a.last_stay || ""));
    let list = rank(first), max = 60, turn = 0;
    const paint = () => {
      S.cache.clients = list;
      $("c-list").innerHTML = list.length ? nCard("", list.slice(0, max).map((c) => nRow(nAv(c.name), esc(c.name), guestLine(c), c.amount || c.visits ? `<b>${c.amount ? usd(c.amount) : "—"}</b><small>${c.visits ? plural(c.visits, "визит", "визита", "визитов") : "ещё не жил"}</small>` : "", `data-id="${c.id}"`)).join("") + (list.length > max ? `<button class="n-more" data-cmore>Показать ещё · ${list.length - max}</button>` : ""))
        : `<div class="card">${nEmpty(S.cache.clientQ ? "Ничего не найдено" : "Гостей пока нет")}${S.cache.clientQ || S.cache.clientSt !== undefined ? "" : nBt("Собрать из броней и чатов", `data-import`)}</div>`;
      $("c-q").placeholder = plural(list.length, "гость", "гостя", "гостей");
    };
    const pills = () => nPills([["*", "Все"], ...S.statuses.map((s) => [s.name, s.name, s.n]), ["", "Без статуса"]], S.cache.clientSt === undefined ? "*" : S.cache.clientSt, "st");
    $("main").innerHTML = nx(`<div class="n-bar">${nQ("c-q", "Имя, телефон", S.cache.clientQ)}<div class="n-hideph" id="c-st2" style="flex:1;min-width:0">${pills()}</div>${nRb("c-menu", "more", "Ещё")}${nRb("c-add", "plus", "Новый гость", "p")}</div>`, `<div class="n-hidepc" id="c-st">${pills()}</div>`, `<div id="c-list"></div>`);
    paint();
    const reload = async () => { const my = ++turn; try { const l = await load(); if (my !== turn || stale(seq)) return; list = rank(l); max = 60; paint(); } catch (err) { toast(err.message); } };
    const doImport = async () => { toast("Собираю гостей из броней и чатов…"); try { const r = await post("/clients/import"); toast(`Добавлено гостей: ${r.added}`); if (!stale(seq)) reload(); } catch (err) { toast(err.message); } };
    let t;
    $("c-q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { S.cache.clientQ = e.target.value.trim(); reload(); }, 250); });
    $("c-add").addEventListener("click", () => clientForm(null));
    $("c-menu").addEventListener("click", () => menu("Гости", "", [
      { ic: "sync", t: "Обновить из броней и чатов", fn: doImport },
      admin && { ic: "down", c: "sky", t: "Скачать в Excel", href: `${API}/clients/export.xlsx`, dl: 1 },
      admin && { ic: "ok", c: "gr", t: "Резервная копия", s: "все гости и все брони", href: `${API}/backup/guests.xlsx`, dl: 1 },
      admin && { ic: "tag", c: "or", t: "Настроить статусы", href: "#fields" }]));
    onMain((e) => {
      const ch = e.target.closest("[data-st]"); if (ch) { S.cache.clientSt = ch.dataset.st === "*" ? undefined : ch.dataset.st; document.querySelectorAll("#main [data-st]").forEach((b) => b.classList.toggle("is-on", b.dataset.st === ch.dataset.st)); reload(); return; }
      if (e.target.closest("[data-cmore]")) { max += 100; paint(); return; }
      if (e.target.closest("[data-import]")) { doImport(); return; }
      const r = e.target.closest("[data-id]"); if (r) location.hash = `#clients/${r.dataset.id}`;
    });
  };

  async function openClient(id, asPage) {
    const seq = S.navSeq;
    let c;
    try { c = await get(`/clients/${id}`); await loadFields(); await loadStatuses(); } catch (err) { if (asPage) throw err; toast(err.message); return; }
    if (asPage && stale(seq)) return;
    const t = todayIso();
    const bks = c.bookings || [];
    const visits = bks.filter((b) => b.checkin <= t).length, nts = bks.reduce((n, b) => n + (b.nights || dayDiff(b.checkin, b.checkout) || 0), 0);
    const total = bks.reduce((n, b) => n + Number(b.amount || 0), 0);
    const st = (S.statuses || []).find((x) => x.name === c.status);
    const chats = c.chats || [], open = c.tasks.filter((x) => x.status !== "done");
    const bkRow = (b) => nRow(nAp(b.apartment), dRange(b.checkin, b.checkout), b.checkin <= t && b.checkout >= t ? "живёт сейчас" : b.checkin > t ? "будет" : esc(b.source || ""), `<b>${usd(b.amount)}</b>${b.checkout >= t && b.pay !== "paid" ? payChip(b.pay) : ""}`, `data-bk="${b.id}"`);
    const prof = [...PROFILE.map(([k, l]) => c[k] ? [l, profileVal(c, k)] : null), ...fieldsFor("client").map((f) => { const v = (c.fields || {})[f.id]; return v ? [esc(f.name), f.type === "checkbox" ? "да" : esc(v)] : null; })].filter(Boolean);
    const acts = nActs([["chat", "Чат", `id="c-chat"`], ["phone", "Звонок", c.phone ? `href="tel:+${esc(c.phone)}"` : `id="c-nophone"`, !c.phone], ["doc", "Документ", `id="c-doc"`, !bks.length], ["task", "Задача", `id="c-task"`]]);
    const profSub = [c.phone ? "+" + esc(c.phone) : "", c.email ? esc(c.email) : ""].filter(Boolean).join(" · ") || "язык, почта, особенности";
    const body = nx(
      `<div class="n-bar">${asPage ? nBack("#clients") : `<button class="n-rb back" data-close aria-label="Закрыть">‹</button>`}<span style="flex:1"></span>${nRb("c-more", "more", "Ещё")}</div>`,
      `<div class="n-person">${nAv(c.name, "xl")}<h2>${esc(c.name)}</h2><button id="c-status">${c.status ? `<span class="gx-chip" style="background:${esc((st && st.color) || "#6B7280")}22;color:${esc((st && st.color) || "#6B7280")}">${esc(c.status)}</span>` : nChip("+ статус")}</button></div>`,
      acts, `<div class="card n-t3">${nT3([[visits, plural(visits, "визит", "визита", "визитов").replace(/^\S+\s/, "")], [nts, plural(nts, "ночь", "ночи", "ночей").replace(/^\S+\s/, "")], [usd(total), "всего"]])}</div>`,
      nCard("Брони", bks.length ? bks.slice(0, 4).map(bkRow).join("") + (bks.length > 4 ? `<div class="hidden" id="c-bks">${bks.slice(4).map(bkRow).join("")}</div><button class="n-more" id="c-allbk">Все ${bks.length}</button>` : "") : nEmpty("Броней нет")),
      nCard("", nOp("user", "", "Профиль", profSub, `id="c-prof"`) + (c.notes ? nOp("quote", "gr", "Заметка", esc(c.notes.slice(0, 90)), `id="c-note"`) : "") + nOp("chat", "gr", "Переписки", chats.length ? esc([...new Set(chats.map((x) => x.channel_name))].join(", ")) : "ещё не было", `id="c-chats"`, `<b>${chats.length || ""}</b>${chev}`) + nOp("deal", "sky", "Сделки", "", `id="c-deals"`, `<b>${c.deals.length || ""}</b>${chev}`) + nOp("task", "or", "Задачи", open.length ? esc(open[0].title) : "", `id="c-tasks"`, `<b>${open.length || ""}</b>${chev}`) + ((c.documents || []).length ? nOp("doc", "re", "Документы", "", `id="c-docs"`, `<b>${c.documents.length}</b>${chev}`) : "")));
    if (asPage) { $("main").innerHTML = body.replace('class="gx nx"', 'class="gx nx narrow"'); $("main").scrollTop = 0; } else modal(body, true);
    const root = asPage ? $("main") : $("modal-card");
    const again = () => openClient(id, asPage);
    // the card the form was opened from comes back after saving
    const back = () => { again(); if (!asPage && S.route === "clients" && !location.hash.includes("/")) navigate(); };
    const on = (sel, fn) => { const el = root.querySelector(sel); if (el) el.addEventListener("click", fn); };
    const sheetOn = (attr, fn) => $("modal-card").querySelectorAll(`[${attr}]`).forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); fn(a.getAttribute(attr)); }));
    const newChat = () => menu("Написать гостю", "", [{ ic: "chat", c: "gr", t: "WhatsApp", s: c.phone ? "+" + esc(c.phone) : "нет номера", fn: () => openClientChat(c.id, "wa") }, { ic: "chat", c: "sky", t: "Telegram", s: c.telegram ? esc(c.telegram) : "по номеру", fn: () => openClientChat(c.id, "tg") },
      c.email && { ic: "mail", c: "or", t: "Письмо", s: S.features.smtp === false ? "почта не подключена" : esc(c.email), fn: () => emailForm({ to: c.email, client_id: c.id, subject: "", text: `${c.name ? c.name.split(" ")[0] + ", " : ""}здравствуйте!\n\n`, after: asPage ? null : again }) }]);
    const chatList = () => {
      openSheet("Переписки", "", `<div>${chats.map((ch) => nRow(nLogo(ch.channel), esc(ch.channel_name), esc((ch.last_text || "").slice(0, 80)), `${ch.unread ? `<b class="pill">${ch.unread}</b>` : ""}<small>${esc(ago(ch.last_at))}</small>`, `data-go="${ch.id}"`)).join("")}</div>${nBt("Написать в другом канале", `id="c-newchat"`, "g")}`);
      sheetOn("data-go", (x) => { closeModal(); location.hash = `#messages/${x}`; }); $("c-newchat").addEventListener("click", newChat);
    };
    on("#c-chat", () => { if (chats.length === 1) { closeModal(); location.hash = `#messages/${chats[0].id}`; } else if (chats.length) chatList(); else newChat(); });
    on("#c-chats", () => chats.length ? chatList() : newChat());
    on("#c-nophone", () => toast("Номера нет — добавьте в профиле"));
    on("#c-doc", () => { const b = bks.filter((x) => x.checkout >= t).sort((x, y) => x.checkin < y.checkin ? -1 : 1)[0] || bks[0]; if (b) openBooking(b.id, "docs"); else toast("Документы делаются по брони, а броней нет"); });
    on("#c-status", () => pick("Статус гостя", [["", "Без статуса"], ...S.statuses.map((s) => [s.name, s.name, s.color])], c.status || "", async (v) => { try { await post(`/clients/${id}/status`, { status: v }); toast(v ? "Статус: " + v : "Статус снят"); again(); } catch (err) { toast(err.message); } }));
    on("#c-task", () => taskForm({ client_id: c.id, title: "" }, again));
    on("#c-allbk", (e) => { root.querySelector("#c-bks").classList.remove("hidden"); e.currentTarget.remove(); });
    const profile = () => { openSheet("Профиль", esc(c.name), (prof.length || c.phone ? kv([c.phone ? ["Телефон", `<a href="tel:+${esc(c.phone)}">+${esc(c.phone)}</a>`] : null, c.source ? ["Источник", esc(c.source)] : null, ...prof]) : nEmpty("Пока только имя")) + (c.notes ? `<div class="n-text">${esc(c.notes)}</div>` : "") + nBt("Изменить", `id="c-edit"`)); $("c-edit").addEventListener("click", () => clientForm(c, back)); };
    on("#c-prof", profile); on("#c-note", profile);
    on("#c-deals", () => { openSheet("Сделки", esc(c.name), `<div>${c.deals.map((d) => nRow("", esc(d.title), esc(d.stage_name || d.stage || ""), `<b>${d.amount ? usd(d.amount) : ""}</b>`, `data-deal="${d.id}"`)).join("") || nEmpty("Сделок нет")}</div>${nBt("+ Сделка", `id="c-deal"`)}`); sheetOn("data-deal", (x) => openDeal(parseInt(x, 10))); $("c-deal").addEventListener("click", () => dealForm(null, { client_id: c.id, title: "" })); });
    on("#c-tasks", () => { openSheet("Задачи", esc(c.name), `<div>${c.tasks.slice(0, 30).map((x) => nRow(`<button class="n-ck ${x.status === "done" ? "on" : ""}" data-tk="${x.id}" aria-label="Готово">${gi("ok")}</button>`, esc(x.title), esc(dtShort(x.due)) || "без срока", "", "", x.status === "done" ? "done" : "")).join("") || nEmpty("Задач нет")}</div>${nBt("+ Задача", `id="c-newtask"`)}`);
      sheetOn("data-tk", async (x) => { const tk = c.tasks.find((y) => y.id === parseInt(x, 10)); try { await patch(`/tasks/${x}`, { status: tk.status === "done" ? "open" : "done" }); closeModal(); again(); } catch (err) { toast(err.message); } }); $("c-newtask").addEventListener("click", () => taskForm({ client_id: c.id, title: "" }, again)); });
    on("#c-docs", () => openSheet("Документы", esc(c.name), `<div>${c.documents.map((d) => nRow(nIc("doc", "sky"), `${esc(d.title)} ${esc(d.number)}`, esc(dShort(d.created_at)), `<b>${usd(d.amount)}</b>`, `href="${d.url}" target="_blank"`)).join("")}</div>`));
    on("#c-more", () => menu(esc(c.name), "", [
      { ic: "pen", t: "Изменить", fn: () => clientForm(c, back) }, { ic: "deal", c: "sky", t: "Новая сделка", fn: () => dealForm(null, { client_id: c.id, title: "" }) },
      { ic: "cal", c: "gr", t: "Отправить в RealtyCalendar", s: "имя, телефон, почта — в его брони", fn: async () => { try { const r = await post(`/clients/${id}/push`); toast(r.bookings ? `Обновлено ${r.ok} из ${r.bookings} броней${r.errors.length ? " · " + r.errors[0] : ""}` : "У гостя нет текущих или будущих броней"); } catch (err) { toast(err.message); } } },
      S.me.role === "admin" && { ic: "trash", red: 1, t: "Удалить гостя", r: "", fn: async () => { if (!confirm("Удалить гостя?")) return; try { await del(`/clients/${id}`); if (location.hash === "#clients") navigate(); else location.hash = "#clients"; } catch (err) { toast(err.message); } } }]));
    root.querySelectorAll("[data-bk]").forEach((a) => a.addEventListener("click", () => openBooking(parseInt(a.dataset.bk, 10))));
  }

  async function openClientChat(cid, channel) {
    try { const r = await post(`/clients/${cid}/chat`, { channel: channel || "wa" }); closeModal(); location.hash = `#messages/${r.chat_id}`; } catch (err) { toast(err.message); }
  }
  const CHL = { wa: ["W", "#25D366"], wac: ["W", "#25D366"], wz: ["W", "#25D366"], tg: ["T", "#2AABEE"], tgbot: ["T", "#2AABEE"], wztg: ["T", "#2AABEE"], ig: ["I", "#D62976"], wzig: ["I", "#D62976"], bk: ["B", "#003580"], fb: ["f", "#0084FF"] };
  const nLogo = (ch) => { const x = CHL[ch] || ["•", "#8A8FA3"]; return `<span class="n-lg" style="background:${x[1]}">${x[0]}</span>`; };
  const PROFILE = [["email", "Email"], ["instagram", "Instagram"], ["telegram", "Telegram"], ["phone2", "Доп. телефон"], ["birthday", "Дата рождения"], ["passport", "Паспорт"], ["city", "Город / страна"], ["lang", "Язык общения"]];
  function profileVal(c, k) {
    const v = esc(c[k]);
    if (k === "instagram") return `<a href="https://instagram.com/${esc(c[k].replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//, ""))}" target="_blank">${v}</a>`;
    if (k === "telegram" && /^@?[a-z0-9_]{4,}$/i.test(c[k])) return `<a href="https://t.me/${esc(c[k].replace(/^@/, ""))}" target="_blank">${v}</a>`;
    if (k === "email") return `<a href="mailto:${v}">${v}</a>`;
    if (k === "birthday") return esc(dShort(c[k])) + (c[k].length === 10 ? ` ${c[k].slice(0, 4)}` : "");
    return v;
  }
  // ---- email from the CRM (SMTP in .env) -----------------------------------------
  async function emailForm(o) {
    let st = { configured: false };
    try { st = await get("/email"); } catch (e) { /* ignore */ }
    openSheet("Письмо", st.configured ? `от ${esc(st.from || "")}` : "почта не подключена", `
      ${st.configured ? "" : `<div class="gx-note tip">Подключить: Настройки → Подключения → Почта.</div>`}
      ${nFs(nIn("Кому", "em-to", o.to, `type="email" placeholder="guest@example.com"`), nIn("Тема", "em-subj", o.subject), nTa("Текст", "em-text", o.text, `rows="7"`))}
      ${o.doc ? nChip(`📎 ${esc(o.doc.title)} ${esc(o.doc.number)} · PDF`) : ""}
      ${nBts(nBt("Отправить", `id="em-go" ${st.configured ? "" : "disabled"}`), nBt("Отмена", `id="em-cancel"`, "g"))}`);
    // «Отмена» returns to the card the letter was started from (booking / client), not to an empty screen
    $("em-cancel").addEventListener("click", () => { closeModal(); if (o.after) o.after(); });
    $("em-go").addEventListener("click", (e) => {
      const btn = e.currentTarget;
      busy(btn, async () => {
        btn.textContent = "Отправляю…";
        try { await post("/email", { to: val("em-to"), subject: val("em-subj"), text: $("em-text").value, doc_id: o.doc ? o.doc.id : null, booking_id: o.booking_id || null, client_id: o.client_id || null }); }
        finally { btn.textContent = "Отправить"; }
        toast("Письмо отправлено"); closeModal(); if (o.after) o.after();
      });
    });
  }

  // clientForm(c, after): «after(id)» runs after saving instead of the default (refresh the list / open the card)
  async function clientForm(c, after) {
    c = Object.assign({ name: "", phone: "", email: "", source: "", notes: "", fields: {} }, c || {});
    try { await loadFields(); await loadStatuses(); } catch (err) { toast(err.message); return; }
    openSheet(c.id ? "Изменить гостя" : "Новый гость", "", nFs(
      nIn("Имя", "cf-name", c.name), nFl("Телефон", `<input id="cf-phone" type="tel" value="${c.phone ? "+" + esc(c.phone) : ""}" placeholder="+998 90 123 45 67" />`),
      nF2(nSel("Статус", "cf-status", statusOptions(c.status)), nFl("Язык", `<input id="cf-lang" value="${esc(c.lang || "")}" placeholder="RU / EN / UZ" list="lang-list" /><datalist id="lang-list"><option>Русский</option><option>English</option><option>O'zbek</option></datalist>`)),
      nTa("Заметка", "cf-notes", c.notes),
      `<details ${c.id ? "open" : ""}><summary>Почта, соцсети, паспорт</summary><div class="n-fs" style="padding-top:8px">
        ${nIn("Почта", "cf-email", c.email, `type="email"`)}${nFl("Откуда пришёл", `<input id="cf-source" value="${esc(c.source || "")}" placeholder="Booking.com, рекомендация…" list="src-list" /><datalist id="src-list"><option>Booking.com</option><option>Airbnb</option><option>WhatsApp</option><option>Telegram</option><option>Instagram</option><option>Рекомендация</option></datalist>`)}
        ${nF2(nIn("Instagram", "cf-instagram", c.instagram, `placeholder="@username"`), nIn("Telegram", "cf-telegram", c.telegram, `placeholder="@username"`))}
        ${nF2(nIn("Доп. телефон", "cf-phone2", c.phone2, `type="tel"`), nFl("День рождения", `<input id="cf-birthday" type="date" value="${esc(c.birthday || "")}" />`))}
        ${nF2(nIn("Паспорт", "cf-passport", c.passport, `placeholder="серия, номер"`), nIn("Город, страна", "cf-city", c.city))}${fieldInputs("client", c.fields)}</div></details>`)
      + nBt("Сохранить", `id="cf-go"`));
    $("cf-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { name: val("cf-name"), phone: val("cf-phone"), email: val("cf-email"), source: val("cf-source"), notes: val("cf-notes"), fields: readFields($("modal-card")), status: val("cf-status"),
        instagram: val("cf-instagram"), telegram: val("cf-telegram"), phone2: val("cf-phone2"), birthday: val("cf-birthday"), passport: val("cf-passport"), city: val("cf-city"), lang: val("cf-lang") };
      const r = c.id ? await put(`/clients/${c.id}`, body) : await post("/clients", body);
      closeModal(); toast(r.rc_push ? "Сохранено · отправляю в RealtyCalendar" : "Сохранено");
      if (after) after(r.id); else location.hash = `#clients/${r.id}`;
    }));
  }
  // ---- tasks ------------------------------------------------------------------
  ROUTES.tasks = async () => {
    const f = S.cache.taskFilter = Object.assign({ tab: "mine" }, S.cache.taskFilter || {});  // mine | all | done
    const seq = S.navSeq;
    const done = f.tab === "done", list = await get(`/tasks?mine=${f.tab === "mine" ? 1 : 0}&status=${done ? "done&limit=200" : "open&limit=2000"}`);
    if (stale(seq)) return;
    const now = nowLocal(), today = todayIso();
    const isLate = (t) => t.status === "open" && t.due && t.due < now;
    const day = (t) => (t.due || "").slice(0, 10);
    const late = list.filter(isLate).sort((a, b) => a.due < b.due ? 1 : -1), rest = list.filter((t) => t.status === "open" && !isLate(t));
    const todays = rest.filter((t) => day(t) === today), next = rest.filter((t) => t.due && day(t) > today), none = rest.filter((t) => !t.due);
    const when = (t) => { if (!t.due) return ""; const hm = t.due.length > 10 ? t.due.slice(11, 16).replace(/^(23:59|00:00)$/, "") : "", d = day(t); const s = d === today ? hm : d === addDays(today, -1) ? "вчера" : d === addDays(today, 1) ? `завтра${hm ? " " + hm : ""}` : dShort(d); return s ? nChip(esc(s), isLate(t) ? "dn" : "") : ""; };
    const row = (t) => nRow(`<button class="n-ck ${t.status === "done" ? "on" : ""}" data-done="${t.id}" aria-label="${t.status === "done" ? "Вернуть" : "Готово"}">${gi("ok")}</button>`, esc(t.title),
      [t.booking_id ? esc(t.booking ? t.booking.label : "бронь") : "", t.client_id ? esc(t.client_name || "гость") : "", t.deal_id ? "сделка" : "", f.tab !== "mine" && t.assignee_name ? esc(t.assignee_name) : ""].filter(Boolean).join(" · "), when(t), "", t.status === "done" ? "done" : "").replace('<span class="m">', `<span class="m" data-topen="${t.id}" role="button" tabindex="0">`).replace('class="m"', 'class="m wrap"');
    const max = S.cache.taskMax || 40;
    const grp = (name, l) => l.length ? nCard(name, l.slice(0, max).map(row).join("") + (l.length > max ? `<button class="n-more" data-tmore>Показать ещё · ${l.length - max}</button>` : "")) : "";
    const body = done ? grp("", list) : [grp("Просрочены", late), grp("Сегодня", todays), grp("Дальше", next), grp("Без срока", none)].join("");
    const free = `<div class="card n-list"><div class="n-empty">${done ? "Готовых пока нет" : "Задач нет"}</div>${done ? "" : `<div style="padding-bottom:14px">${nBt("Написать задачу", `data-tadd`)}</div>`}</div>`;
    $("main").innerHTML = `<div class="gx nx narrow n-has-fab">${nSeg([["mine", "Мои"], ["all", "Вся команда"], ["done", "Готовые"]], f.tab, "tab")}${body || free}</div><button class="n-fab" data-tadd aria-label="Новая задача">${uic("plus")}</button>`;
    const openTask = (t) => {
      openSheet(esc(t.title), t.due ? esc(dtShort(t.due)) : "без срока", `
        <div>${t.booking_id ? nOp("cal", "gr", "Бронь", esc(t.booking ? t.booking.label : ""), `id="tk-b"`) : ""}${t.client_id ? nOp("user", "sky", esc(t.client_name || "Гость"), "карточка гостя", `id="tk-c"`) : ""}${t.deal_id ? nOp("deal", "", "Сделка", "", `id="tk-d"`) : ""}</div>
        ${kv([["Кто", esc(t.assignee_name || "—")]])}
        ${nBt(t.status === "done" ? "Вернуть в работу" : "Готово", `id="tk-done"`, t.status === "done" ? "g" : "")}
        ${nBts(nBt("Изменить", `id="tk-edit"`, "g"), nBt("Удалить", `id="tk-del"`, "red"))}`);
      const h = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", (e) => fn(e.currentTarget)); };
      h("tk-b", () => openBooking(t.booking_id)); h("tk-c", () => { closeModal(); location.hash = `#clients/${t.client_id}`; }); h("tk-d", () => openDeal(t.deal_id));
      h("tk-done", (b) => busy(b, async () => { await patch(`/tasks/${t.id}`, { status: t.status === "done" ? "open" : "done" }); closeModal(); navigate(); }));
      h("tk-edit", () => taskForm(t, () => navigate()));
      h("tk-del", (b) => { if (confirm("Удалить задачу?")) busy(b, async () => { await del(`/tasks/${t.id}`); closeModal(); navigate(); }); });
    };
    onMain(async (e) => {
      if (e.target.closest("[data-tadd]")) { taskForm({ title: "" }, () => navigate()); return; }
      if (e.target.closest("[data-tmore]")) { S.cache.taskMax = max + 60; navigate(); return; }
      const tb = e.target.closest("[data-tab]"); if (tb) { f.tab = tb.dataset.tab; S.cache.taskMax = 0; navigate(); return; }
      const dn = e.target.closest("[data-done]"); if (dn) { const was = dn.classList.contains("on"); dn.classList.toggle("on", !was); dn.closest(".n-row").classList.toggle("done", !was); try { await patch(`/tasks/${dn.dataset.done}`, { status: was ? "open" : "done" }); if (S.badgesNow) S.badgesNow(); setTimeout(() => { if (!stale(seq)) navigate(); }, 450); } catch (err) { toast(err.message); navigate(); } return; }
      const op = e.target.closest("[data-topen]"); if (op) openTask(list.find((t) => t.id === parseInt(op.dataset.topen, 10)));
    });
  };

  async function taskForm(t, after) {
    try { await loadClients(); } catch (err) { toast(err.message); return; }
    const today = todayIso(), d0 = (t.due || "").slice(0, 10), h0 = (t.due || "").slice(11, 16).replace("23:59", "");
    let mode = t.id ? (!d0 ? "none" : d0 === today ? "today" : d0 === addDays(today, 1) ? "tomorrow" : "date") : d0 ? "date" : "today";
    openSheet(t.id ? "Задача" : "Новая задача", t.booking_id ? esc(t.booking ? t.booking.label : "к брони") : "", `
      ${nIn("Что сделать", "tf-title", t.title, `placeholder="Встретить гостя"`)}
      ${nSeg([["today", "Сегодня"], ["tomorrow", "Завтра"], ["date", "Дата"], ["none", "Без срока"]], mode, "when", 1, "tf-when")}
      <div id="tf-dbox">${nFl("Дата", `<input id="tf-date" type="date" value="${esc(d0 || today)}" />`)}</div>
      ${nF2(`<div id="tf-tbox">${nFl("Время", `<input id="tf-time" type="time" value="${esc(h0)}" />`)}</div>`, nSel("Кто", "tf-who", userOptions(t.assignee_uid || S.me.id)))}
      ${nSel("Гость", "tf-client", clientOptions(t.client_id))}
      ${nBt(t.id ? "Сохранить" : "Добавить", `id="tf-go"`)}`);
    const show = () => { $("tf-dbox").classList.toggle("hidden", mode !== "date"); $("tf-tbox").classList.toggle("hidden", mode === "none"); $("tf-when").querySelectorAll("button").forEach((b) => b.classList.toggle("is-on", b.dataset.when === mode)); };
    show();
    $("tf-when").addEventListener("click", (e) => { const b = e.target.closest("[data-when]"); if (b) { mode = b.dataset.when; show(); } });
    $("tf-go").addEventListener("click", (e) => { if (!val("tf-title")) { toast("Напишите, что сделать"); $("tf-title").focus(); return; } busy(e.currentTarget, async () => {
      const date = mode === "today" ? today : mode === "tomorrow" ? addDays(today, 1) : val("tf-date") || today;
      const body = { title: val("tf-title"), due: mode === "none" ? null : `${date}T${val("tf-time") || "23:59"}`, assignee_uid: parseInt(val("tf-who"), 10),
        client_id: val("tf-client") ? parseInt(val("tf-client"), 10) : null, deal_id: t.deal_id || null, booking_id: t.booking_id || null };
      if (t.id) await patch(`/tasks/${t.id}`, body); else await post("/tasks", body);
      closeModal(); toast("Сохранено"); if (after) after();
    }); });
  }
  // ---- bookings: chessboard (default) and the day list ---------------------------------
  const addDays = (s, n) => { const d = new Date(s + "T00:00"); d.setDate(d.getDate() + n); return iso(d); };
  const dayDiff = (a, b) => Math.round((new Date(b + "T00:00") - new Date(a + "T00:00")) / 86400000);
  ROUTES.bookings = async (id) => {
    if (id) setTimeout(() => openBooking(parseInt(id, 10)), 50);
    const seq = S.navSeq;
    const phone = window.innerWidth <= 760;
    const st = S.cache.bk || {};
    st.view = st.view || "chess"; st.date = st.date || todayIso();
    st.flt = st.flt || "";
    // the board has no period: it starts two weeks back, shows two months ahead and grows at both ends while scrolling
    if (!st.start || !st.span || st.v !== 2) { st.start = addDays(todayIso(), -14); st.span = 75; st.sx = null; st.v = 2; }
    S.cache.bk = st;
    const tools = (blocks) => `<div class="cz-tools">
        <div class="seg"><button data-view="chess" class="is-on">Шахматка</button><button data-view="day">День</button></div>
        ${blocks.length > 1 ? `<div class="seg"><button data-flt="" class="${!st.flt ? "is-on" : ""}">Все</button>${blocks.map((b) => `<button data-flt="${esc(b)}" class="${st.flt === b ? "is-on" : ""}">Блок ${esc(b)}</button>`).join("")}</div>` : ""}
        <button class="btn" id="bk-today">Сегодня</button><button class="n-rb" id="bk-sync" aria-label="Обновить" title="Обновить брони из RealtyCalendar">${uic("sync")}</button></div>`;
    let dayData = { arrivals: [], departures: [] };
    if (st.view === "day") {
      const d = await get(`/bookings/day?date=${st.date}`);
      if (stale(seq)) return;
      dayData = d;
      const tm = (b, kind) => { const t = kind === "in" ? b.arrival_time : b.departure_time; return `<button class="n-tm ${t ? "" : "q"}" data-time="${b.id}" data-kind="${kind}" title="${t ? "Изменить время" : "Обычное время, гость своё не назвал — нажмите, чтобы указать"}">${esc((t || S.times[kind === "in" ? 0 : 1]).slice(0, 5))}</button>`; };
      const row = (b, kind) => { const n = b.nights || nights(b.checkin, b.checkout) || 0, tk = b.tasks;
        return nRow(tm(b, kind) + nAp(b.apartment), esc(b.guest || "Гость"), [plural(n, "ночь", "ночи", "ночей"), b.contact === "none" ? "связи не было" : b.contact === "incoming" ? "ждёт ответа" : "", tk && tk.overdue ? "задача просрочена" : "", !(b.contact === "none" || b.contact === "incoming") ? esc(b.source || "") : ""].filter(Boolean).join(" · "), `${payChip(b.pay)}${Number(b.debt) > 0 ? `<small class="bad">долг ${usd(b.debt)}</small>` : b.amount ? `<small>${usd(b.amount)}</small>` : ""}`).replace('<span class="m">', `<span class="m wrap" role="button" tabindex="0" data-bopen="${b.id}">`); };
      const gapT = (m) => m >= 60 ? `${Math.floor(m / 60)} ч${m % 60 ? ` ${m % 60} мин` : ""}` : `${m} мин`;
      const plan = d.plan || [], isT = st.date === todayIso();
      const wd = new Date(st.date + "T00:00").toLocaleDateString("ru-RU", { weekday: "short" });
      $("main").innerHTML = `<div class="gx nx narrow"><div class="n-bar"><div style="flex:1">${nSeg([["chess", "Шахматка"], ["day", "День"]], "day", "view")}</div>${nRb("bk-sync", "sync", "Обновить брони")}</div>
        <div class="n-bar n-step"><button class="n-rb back" data-step="-1" aria-label="Назад">‹</button><label class="n-date"><b>${isT ? "Сегодня, " : ""}${esc(dLong(st.date).replace(/ \d{4}.*$/, ""))}${isT ? "" : `<small> ${esc(wd)}</small>`}</b><input type="date" id="bk-date" value="${st.date}" /></label><button class="n-rb back" data-step="1" aria-label="Вперёд">›</button></div>
        ${isT ? "" : `<div style="text-align:center">${nLnk("Вернуться к сегодня", `id="bk-today"`)}</div>`}
        <div class="card n-t3">${nT3([[d.arrivals.length, "заезды"], [d.departures.length, "выезды"], [d.staying.length, "живут"]])}</div>
        ${plan.length ? nCard("Готовить первыми", plan.map((p) => nRow(nIc("broom", p.turnover ? (p.tight ? "re" : "or") : "gr"), esc(p.apartment), p.turnover ? `выезд ${esc(p.departure_time)} → заезд ${esc(p.arrival_time)}` : "свободна с ночи", nChip(p.turnover ? gapT(p.gap_min) : `к ${esc(p.arrival_time)}`, p.turnover ? (p.tight ? "dn" : "mid") : ""), `data-bopen="${p.booking_id}"`)).join("")) : ""}
        ${nCard("Заезды", d.arrivals.map((b) => row(b, "in")).join("") || nEmpty("Заездов нет"))}${nCard("Выезды", d.departures.map((b) => row(b, "out")).join("") || nEmpty("Выездов нет"))}</div>`;
    } else {
      const g = await get(`/bookings/grid?start=${st.start}&days=${st.span}`);
      if (stale(seq)) return;
      S.grid = g;
      renderChess(g, st, tools);
    }
    onMain(async (e) => {
      const v = e.target.closest("[data-view]"); if (v) { st.view = v.dataset.view; navigate(); return; }
      const fl = e.target.closest("[data-flt]"); if (fl) { st.flt = fl.dataset.flt; st.sx = $("cz") ? $("cz").scrollLeft : null; renderChess(S.grid, st, tools); return; }
      const s = e.target.closest("[data-step]");
      if (s) { st.date = addDays(st.date, parseInt(s.dataset.step, 10)); navigate(); return; }
      if (e.target.id === "bk-today") {
        if (st.view === "day") { st.date = todayIso(); navigate(); return; }
        const cz = $("cz"), ti = dayDiff(st.start, todayIso());
        if (cz && ti >= 0 && ti < st.span) { cz.scrollTo({ left: Math.max(0, (ti - 1) * (S.czW || 46)), behavior: "smooth" }); return; }
        st.start = addDays(todayIso(), -14); st.span = 75; st.sx = null; navigate(); return;
      }
      const sy = e.target.closest("#bk-sync"); if (sy) { sy.classList.add("spin"); busy(sy, async () => { const r = await post("/integrations/sync"); toast(`Обновлено: ${r.bookings} броней`); navigate(); }).then(() => sy.classList.remove("spin")); return; }
      const w = e.target.closest("[data-write]"); if (w) { e.preventDefault(); writeTo(parseInt(w.dataset.write, 10), parseInt(w.dataset.chat, 10) || 0); return; }
      const dc = e.target.closest("[data-docs]"); if (dc) { e.preventDefault(); docsFor(parseInt(dc.dataset.docs, 10)); return; }
      const bd = e.target.closest("[data-bdeal]"); if (bd) { e.preventDefault(); try { await loadPipelines(); const d = await post(`/bookings/${bd.dataset.bdeal}/deal`); openDeal(d.id); } catch (err) { toast(err.message); } return; }
      const tm = e.target.closest("[data-time]"); if (tm) { e.preventDefault(); quickTime(parseInt(tm.dataset.time, 10), tm.dataset.kind); return; }
      const bar = e.target.closest("[data-bar]"); if (bar) { e.preventDefault(); chessPop(parseInt(bar.dataset.bar, 10), bar); return; }
      const bo = e.target.closest("[data-bopen]"); if (bo) { e.preventDefault(); closePop(); openBooking(parseInt(bo.dataset.bopen, 10)); return; }
      if (!e.target.closest(".pop")) closePop();
    });
    const bdEl = $("bk-date"); if (bdEl) bdEl.addEventListener("change", (e) => { if (e.target.value) { st.date = e.target.value; navigate(); } });
    // quick arrival / departure time → RealtyCalendar
    function quickTime(bid, kind) {
      const b = (dayData.arrivals.concat(dayData.departures)).find((x) => x.id === bid) || {};
      const cur = kind === "in" ? b.arrival_time : b.departure_time;
      openSheet(kind === "in" ? "Время заезда" : "Время выезда", `${esc(b.guest || "Гость")} · ${dRange(b.checkin, b.checkout)}`, `${nFl("Время", `<input id="qt-time" type="time" value="${esc((cur || (kind === "in" ? S.times[0] : S.times[1])).slice(0, 5))}" />`)}${nBt("Сохранить", `id="qt-go"`)}`, nAp(b.apartment));
      $("qt-go").addEventListener("click", (e) => busy(e.currentTarget, async () => { await patch(`/bookings/${bid}`, { [kind === "in" ? "arrival_time" : "departure_time"]: val("qt-time") }); toast("Время обновлено"); closeModal(); navigate(); }));
    }
  };

  function renderChess(g, st, tools) {
    const phone = window.innerWidth <= 760;
    const today = todayIso(), now = new Date();
    const nowFrac = (now.getHours() * 60 + now.getMinutes()) / 1440;
    const byApt = {}; g.bookings.forEach((b) => (byApt[b.apartment] = byApt[b.apartment] || []).push(b));
    Object.values(byApt).forEach((l) => l.sort((p, q) => p.checkin < q.checkin ? -1 : 1));
    let apts = g.apartments.slice(); Object.keys(byApt).forEach((a) => { if (!apts.includes(a)) apts.push(a); });
    const blocks = [...new Set(apts.map((a) => (/^([A-ZА-Я])[-\s]?\d/i.exec(a) || [])[1]).filter(Boolean).map((x) => x.toUpperCase()))].sort();
    if (st.flt) apts = apts.filter((a) => a.toUpperCase().startsWith(st.flt));
    const days = []; for (let i = 0; i < g.days; i++) days.push(addDays(g.start, i));
    const depMin = (() => { const [h, m] = (S.times[1] || "11:00").split(":").map(Number); return h * 60 + m; })();
    const liveNow = (b) => b.checkin <= today && (b.checkout > today || (b.checkout === today && now.getHours() * 60 + now.getMinutes() < depMin));
    const stayingTonight = (a) => (byApt[a] || []).some((b) => b.checkin <= today && b.checkout > today);
    // the banner: free tonight, one-night windows ahead (hard to sell), tight turnovers today
    const freeToday = apts.filter((a) => !stayingTonight(a));
    const oneNight = [];
    apts.forEach((a) => { const l = byApt[a] || []; for (let i = 0; i + 1 < l.length; i++) { const gap = dayDiff(l[i].checkout, l[i + 1].checkin); if (gap === 1 && l[i].checkout >= today) oneNight.push(`${a} ${dShort(l[i].checkout)}`); } });
    const tight = apts.filter((a) => { const l = byApt[a] || []; const out = l.find((b) => b.checkout === today), inn = l.find((b) => b.checkin === today); if (!out || !inn) return false;
      const t1 = (out.departure_time || S.times[1]).slice(0, 5), t2 = (inn.arrival_time || S.times[0]).slice(0, 5); const m = (s) => parseInt(s, 10) * 60 + parseInt(s.slice(3), 10); return m(t2) - m(t1) < 240; });
    const cnt = apts.length;
    const sub = `свободно сегодня ${freeToday.length} из ${cnt}${tight.length ? ` · уборка впритык: ${tight.map(esc).join(", ")}` : ""}`;
    void oneNight;
    const labW = phone ? 62 : 170, cellW = phone ? 46 : 52;
    S.czW = cellW;
    const cols = `${labW}px repeat(${g.days}, ${cellW}px)`;
    const MON = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
    const WDU = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
    let h = `<div class="cz-row hd" style="grid-template-columns:${cols}"><div class="cz-ap">${phone ? "" : "Квартира"}</div>${days.map((di) => { const d = new Date(di + "T00:00"); return `<div class="${di === today ? "tdy" : ""} ${d.getDay() === 1 ? "mon" : ""} ${d.getDate() === 1 ? "m1" : ""}">${d.getDate() === 1 || di === days[0] ? `<em>${MON[d.getMonth()]}</em>` : ""}<b>${d.getDate()}</b>${WDU[d.getDay()]}</div>`; }).join("")}</div>`;
    apts.forEach((a) => {
      const l = byApt[a] || [];
      const cur = l.find(liveNow);
      const stTxt = cur ? (cur.checkin === today ? "заезд сегодня" : cur.checkout === today ? "выезд сегодня" : cur.checkout === addDays(today, 1) ? "выезд завтра" : "занята") : (l.find((b) => b.checkin === today) ? "заезд сегодня" : "свободна");
      h += `<div class="cz-row" style="grid-template-columns:${cols}" data-apt="${esc(a)}"><div class="cz-ap"><div class="th ${aptCls(a)}">${esc(phone ? a : a.replace(/^[A-ZА-Я]-?/i, ""))}</div><div><b>${esc(a)}</b><small class="${stTxt === "свободна" ? "free" : ""}">${stTxt}</small></div></div>${days.map((di) => { const d = new Date(di + "T00:00"); return `<div class="cz-c ${d.getDay() % 6 === 0 ? "we" : ""} ${di === today ? "tdy" : ""}"></div>`; }).join("")}</div>`;
    });
    $("main").innerHTML = `<div class="cz-head"><div><h1>Шахматка</h1><p>${sub}</p></div>${tools(blocks)}</div>
      <div class="cz" id="cz"><div class="cz-in" id="cz-in">${h}</div></div>
      <div class="cz-key"><div class="cz-key__h">Как читать шахматку</div>
        <div class="cz-key__g"><span class="kb cz-b live">Гость</span><span>живёт сейчас</span></div>
        <div class="cz-key__g"><span class="kb cz-b live debt">Гость</span><span>живёт, есть долг</span></div>
        <div class="cz-key__g"><span class="kb cz-b paid">Гость</span><span>оплачено</span></div>
        <div class="cz-key__g"><span class="kb cz-b prepaid">Гость</span><span>предоплата</span></div>
        <div class="cz-key__g"><span class="kb cz-b unpaid">Гость</span><span>не оплачено</span></div>
        <div class="cz-key__g"><span class="kb cz-b past">Гость</span><span>уже выехал</span></div>
        <div class="cz-key__g"><span class="kb cz-b paid ovl">Гость</span><span>две брони на одни даты — проверьте</span></div>
        <div class="cz-key__g"><span class="kb kn">3</span><span>свободных ночей между бронями</span></div>
        <div class="cz-key__g"><span class="kb ks"><i class="src s-B">B</i><i class="src s-A">A</i><i class="src s-D">D</i></span><span>Booking · Airbnb · напрямую</span></div></div>`;
    // bars: check-in and check-out at the middle of their day cells, measured from the painted grid
    const inner = $("cz-in"), rows = inner.querySelectorAll(".cz-row:not(.hd)");
    if (!rows.length) { inner.insertAdjacentHTML("beforeend", `<div class="empty">Квартир нет</div>`); return; }
    const c0 = rows[0].children[1], W = c0.getBoundingClientRect().width, X0 = c0.offsetLeft, XN = X0 + W * g.days;
    const BH = phone ? 34 : 36, LANE = BH + 6;
    rows.forEach((row) => {
      const l = byApt[row.dataset.apt] || [];
      // bookings that share nights (a double booking) go to separate lines of the row instead of covering each other
      const lanesEnd = [], lane = {};
      l.forEach((b) => { let i = lanesEnd.findIndex((end) => end <= b.checkin); if (i < 0) { i = lanesEnd.length; lanesEnd.push(""); } lanesEnd[i] = b.checkout; lane[b.id] = i; });
      const nl = Math.max(1, lanesEnd.length);
      if (nl > 1) row.style.height = `${nl * LANE + 10}px`;
      const ovl = new Set(); if (nl > 1) l.forEach((b) => l.forEach((o) => { if (o !== b && o.checkin < b.checkout && b.checkin < o.checkout) ovl.add(b.id); }));
      l.forEach((b, k) => {
        let x1 = X0 + (dayDiff(g.start, b.checkin) + 0.5) * W, x2 = X0 + (dayDiff(g.start, b.checkout) + 0.5) * W;
        if (x2 > X0 && x1 < XN) {
          x1 = Math.max(x1, X0 + 1); x2 = Math.min(x2, XN - 1);
          const live = liveNow(b), past = !live && b.checkout <= today;
          const cls = live ? "live" + (Number(b.debt) > 0 && b.pay !== "paid" ? " debt" : "") : past ? "past" : (b.pay || "unpaid");
          const wpx = x2 - x1 - 4, n = b.nights || dayDiff(b.checkin, b.checkout);
          const top = nl > 1 ? `top:${8 + lane[b.id] * LANE}px;` : "";
          row.insertAdjacentHTML("beforeend", `<div class="cz-b ${cls}${ovl.has(b.id) ? " ovl" : ""}" style="${top}left:${x1 + 2}px;width:${Math.max(6, wpx)}px" data-bar="${b.id}" title="${esc(b.guest || "Гость")} · ${esc(dShort(b.checkin))}–${esc(dShort(b.checkout))}${ovl.has(b.id) ? " · пересекается с другой бронью" : ""}"><b>${esc(b.guest || "Гость")}</b>${wpx > 84 ? `<small>${new Date(b.checkin + "T00:00").getDate()}–${esc(dShort(b.checkout))} · ${n} н</small>` : ""}${wpx > 56 ? `<i class="src s-${SRC1(b.source)}">${SRC1(b.source)}</i>` : ""}</div>`);
        }
        const nx = l.slice(k + 1).find((o) => lane[o.id] === lane[b.id]);
        if (nx && nx.checkin > b.checkout && nl === 1) {
          const gap = dayDiff(b.checkout, nx.checkin), gx = X0 + (dayDiff(g.start, b.checkout) + gap / 2 + 0.5) * W;
          if (gx > X0 + 8 && gx < XN - 8) row.insertAdjacentHTML("beforeend", `<div class="cz-gap ${gap === 1 && b.checkout >= today ? "warn" : ""}" style="left:${gx}px">${gap} н</div>`);
        }
      });
    });
    const ti = dayDiff(g.start, today);
    if (ti >= 0 && ti < g.days) {
      inner.insertAdjacentHTML("beforeend", `<div class="cz-now" style="left:${X0 + (ti + nowFrac) * W}px;top:0"><span>${pad(now.getHours())}:${pad(now.getMinutes())}</span></div>`);
    }
    // phones: the board scrolls only sideways, a vertical swipe moves the whole page; the dates row follows the page
    if (!S.czStick) { S.czStick = true; $("main").addEventListener("scroll", czStick, { passive: true }); }
    czStick();
    // scroll: where the user was, else today near the left edge; near either end the board grows by a month
    const cz = $("cz");
    cz.scrollLeft = st.sx != null ? st.sx : Math.max(0, (ti - (phone ? 1 : 2)) * W);
    st.sx = null;
    let growing = false;
    cz.addEventListener("scroll", () => {
      if (growing || S.route !== "bookings") return;
      const left = cz.scrollLeft < 2 * W, right = cz.scrollLeft + cz.clientWidth > cz.scrollWidth - 4 * W;
      if (!left && !right) return;
      growing = true;
      const add = 30, start = left ? addDays(st.start, -add) : st.start, span = st.span + add;
      const keep = cz.scrollLeft + (left ? add * W : 0), top = cz.scrollTop, pageTop = $("main").scrollTop;
      get(`/bookings/grid?start=${start}&days=${span}`).then((g2) => {
        if (S.route !== "bookings" || !$("cz") || $("cz") !== cz) return;
        st.start = start; st.span = span; S.grid = g2; st.sx = keep;
        renderChess(g2, st, tools);
        $("cz").scrollTop = top; $("main").scrollTop = pageTop; czStick();
      }).catch(() => { growing = false; });
    }, { passive: true });
  }
  function czStick() {
    const cz = $("cz"), hd = cz && cz.querySelector(".cz-row.hd");
    if (!hd) return;
    if (!matchMedia("(max-width: 760px)").matches) { hd.style.transform = ""; return; }
    const off = $("main").getBoundingClientRect().top - cz.getBoundingClientRect().top;
    const max = cz.clientHeight - hd.offsetHeight - 52;
    hd.style.transform = off > 0 ? `translateY(${Math.round(Math.min(off, Math.max(0, max)))}px)` : "";
  }
  function closePop() { const p = document.querySelector(".pop"); if (p) p.remove(); document.querySelectorAll(".cz-b.sel").forEach((x) => x.classList.remove("sel")); }
  // one tap on a bar: the short card (desktop: a popover next to the bar; phone: a bottom sheet)
  function chessPop(bid, bar) {
    const b = ((S.grid || {}).bookings || []).find((x) => x.id === bid); if (!b) return;
    closePop(); bar.classList.add("sel");
    const n = b.nights || dayDiff(b.checkin, b.checkout);
    const debt = Number(b.debt) > 0 && b.pay !== "paid";
    const t1 = (b.arrival_time || S.times[0]).slice(0, 5), t2 = (b.departure_time || S.times[1]).slice(0, 5);
    const html = `<div class="ns" style="gap:12px"><div class="n-hh">${nAp(b.apartment)}<div class="m"><h2>${esc(b.guest || "Гость")}</h2><small>${dRange(b.checkin, b.checkout)} · ${plural(n, "ночь", "ночи", "ночей")}</small></div></div>
      <div class="n-chips">${payChip(b.pay)}${debt ? nChip("долг " + usd(b.debt), "dn") : ""}${b.contact === "none" ? nChip("связи не было", "mid") : b.contact === "incoming" ? nChip("ждёт ответа", "mid") : ""}</div>
      ${kv([["Сумма", usd2(b.amount)], ["Заезд и выезд", `${esc(t1)} / ${esc(t2)}`], ["Источник", esc(b.source || "—")], b.phone ? ["Телефон", `<a href="tel:+${esc(b.phone)}">+${esc(b.phone)}</a>`] : null])}
      ${b.notes ? `<div class="n-note">${esc(b.notes.length > 120 ? b.notes.slice(0, 120) + "…" : b.notes)}</div>` : ""}
      ${nBts(nBt("Открыть", `data-bopen="${b.id}"`), nBt("Написать", `data-write="${b.id}" data-chat="${b.chat_id || ""}"`, "g"))}${nLnk("Документы", `data-docs="${b.id}"`)}</div>`;
    if (window.innerWidth <= 760) {
      sheet(`<div class="bsheet">${html}</div>`);
      $("sheet-card").onclick = (e) => {
        const w = e.target.closest("[data-write]"); if (w) { closeSheet(); writeTo(bid, parseInt(w.dataset.chat, 10) || 0); return; }
        const dc = e.target.closest("[data-docs]"); if (dc) { closeSheet(); docsFor(bid); return; }
        if (e.target.closest("[data-bopen]")) { closeSheet(); openBooking(bid); }
      };
      return;
    }
    const inner = $("cz-in"), cz = $("cz");
    const left = Math.min(Math.max(bar.offsetLeft, cz.scrollLeft + 8), cz.scrollLeft + cz.clientWidth - 320);
    const row = bar.parentElement; let top = row.offsetTop + row.offsetHeight + 4;
    inner.insertAdjacentHTML("beforeend", `<div class="pop" style="left:${left}px;top:${top}px">${html}</div>`);
    const pop = inner.querySelector(".pop");
    // near the bottom of the board: open upwards
    if (top + pop.offsetHeight > cz.scrollTop + cz.clientHeight && row.offsetTop - pop.offsetHeight - 4 > cz.scrollTop) pop.style.top = (row.offsetTop - pop.offsetHeight - 4) + "px";
  }

  // ---- channels ---------------------------------------------------------------
  let chTimer = null, qrTimer = null;
  let tgAgain = {}; // telegram login: account id → «другой номер» was pressed (the rest of the step comes from the server)
  const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
  const waEvents = (w) => w.events && w.events.length ? w.events.slice().reverse().map((e) => `${esc(dtShort(e.at))} — ${esc(e.text)}${e.times > 1 ? ` <b>×${e.times}</b>` : ""}`).join("<br>") : "";
  ROUTES.channels = async (key) => {
    clearInterval(chTimer); clearInterval(qrTimer);
    if (!key) { location.replace("#connections"); return; }
    const seq = S.navSeq;
    const admin = S.me.role === "admin";
    const render = async () => {
      if (!$("modal").classList.contains("hidden")) return; // don't repaint under an open dialog
      const d = await get("/channels");
      if (S.route !== "channels" || stale(seq)) { clearInterval(chTimer); return; }
      const selPrev = $("bk-sel") ? $("bk-sel").value : null; // the selectors textarea survives a repaint
      const wz = d.wazzup || {}, fb = d.facebook || { configured: false, chats: 0 };
      const w = d.whatsapp, wc = d.whatsapp_cloud, ig = d.instagram, tg = d.telegram, gb = d.telegram_guest_bot, mw = d.meta_webhook;
      const ok = w.status === "connected";
      const num = (a) => a.me ? "+" + (a.me.id || "").split("@")[0].split(":")[0] : "";
      const lineOf = (n) => (w.lines || {})[String(n || "").replace(/\D/g, "")] || {};
      // a WhatsApp number: its name first, a tap opens the name and «можно писать первым»
      const waRow = (n, title, sub, r) => { const l = lineOf(n); return nRow(nLogo("wa"), l.name ? esc(l.name) : n ? esc(n) : title, [l.name && n ? esc(n) : "", sub].filter(Boolean).join(" · "), (l.write === false && r.includes("работает") ? stc(true, "только ответы") : r) + (admin && n ? `<button class="n-lnk" style="padding:0" data-line="${esc(n)}">Изменить</button>` : "")); };
      const chats = (n) => n ? plural(n, "чат", "чата", "чатов") : "";
      const stc = (g, t) => nChip(esc(t), g === true ? "up" : g === false ? "dn" : g === "o" ? "mid" : "");
      const steps = (...l) => `<ol class="n-steps">${l.map((x) => `<li>${x}</li>`).join("")}</ol>`;
      const fold = (t, body, open) => `<div class="card"><details ${open ? "open" : ""}><summary>${t}</summary><div class="n-fold">${body}</div></details></div>`;
      const errLine = (t) => t ? `<div class="gx-note tip">${esc(t)}</div>` : "";
      const qrBox = (a) => `<div class="n-qr"><img data-qr="${esc(a.id)}" data-st="${esc(a.status || "")}" ${a.id === "main" ? `id="wa-qr"` : ""} src="${esc(a.qr || BLANK)}" alt="QR-код"${a.qr && a.status === "qr" ? "" : ' style="opacity:.25"'} /></div>${steps("На телефоне: WhatsApp → Настройки → Связанные устройства", "«Привязка устройства» и навести камеру на код")}`;
      const evs = (a) => a.events && a.events.length ? `<details class="small"${a.code && a.code !== 515 ? " open" : ""}><summary>Что отвечает WhatsApp</summary><div class="muted" data-ev="${esc(a.id)}" style="padding-top:6px">${waEvents(a)}</div></details>` : "";
      let html = "";
      if (key === "wa") {
        const wzOn = wz.configured, showQr = !ok && w.qr && admin && (w.direct || !wzOn);
        const mainSt = ok ? [true, "работает"] : w.status === "offline" ? [wzOn && !w.direct ? null : false, "мост выключен"] : w.status === "qr" || w.status === "logged_out" ? ["o", "ждёт QR"] : ["o", "подключается"];
        html = nCard("Номера", waRow(num(w), "Основной номер", [ok && wzOn && !w.direct ? "ответы идут через Wazzup" : "", chats(w.chats)].filter(Boolean).join(" · "), stc(mainSt[0], mainSt[1]) )
            + (w.accounts || []).map((a) => { const on = a.status === "connected"; return waRow(num(a), esc(a.label || "WhatsApp №" + a.id), chats(a.chats), `${stc(on ? true : a.linked ? "o" : null, on ? "работает" : a.linked ? "подключается" : "ждёт QR")}${admin && !num(a) ? `<button class="n-lnk" style="color:var(--red);padding:0" data-wa-off="${esc(a.id)}">${on || a.linked ? "Отключить" : "Отменить"}</button>` : ""}`); }).join(""))
          + (showQr ? gCard("Отсканируйте код", qrBox({ ...w, id: "main" }) + evs({ ...w, id: "main" })) : !ok && admin && w.events && w.events.length ? gCard("", evs({ ...w, id: "main" })) : "")
          + (w.accounts || []).filter((a) => admin && a.status !== "connected" && !a.linked).map((a) => gCard(esc(a.label || "WhatsApp №" + a.id), qrBox(a) + evs(a))).join("")
          + (!ok && w.status === "offline" && !wzOn ? `<div class="gx-note tip">Мост WhatsApp на сервере не запущен. Обычно он поднимается сам за минуту.</div>` : "")
          + (!ok && !admin && w.status !== "offline" ? `<div class="n-note">QR-код видит администратор.</div>` : "")
          + (w.multi && admin ? nBt("+ Добавить номер", `id="wa-add"`) : "")
          + (wzOn && admin ? gCard("", `<label class="n-line"><span><b>Отвечать напрямую</b><small>без Wazzup, бесплатно</small></span><button class="n-sw ${w.direct ? "on" : ""}" id="wa-direct" role="switch" aria-checked="${!!w.direct}" aria-label="Отвечать напрямую"></button></label>`) : "")
          + (wzOn ? nCard("Wazzup", (wz.channels || []).map((c) => nRow(nDot(c.state === "active" ? "g" : "o"), esc(c.plainId || c.transport || "Канал"), esc(c.transport || ""), c.state && c.state !== "active" ? stc("o", c.state_text || c.state) : stc(true, "работает"))).join("") + `<div style="padding:8px 0 12px">${!wz.ok ? errLine("Ошибка ключа: " + (wz.error || "")) : wz.webhook_ok === false ? errLine("Входящие не приходят: " + (wz.webhook_error || "")) : ""}${wz.send_error ? errLine(`Не отправилось ${dtShort(wz.send_error.at)}: ${wz.send_error.text}`) : ""}${admin ? nLnk("Подключить входящие заново", `id="wz-hook"`) : ""}</div>`)
            : fold("Подключить через Wazzup", steps("Wazzup → Настройки → Интеграция с CRM → скопировать «Ключ API»", "На сервере в <code>.env</code>: <code>WAZZUP_API_KEY=…</code> и перезапустить")));
      } else if (key === "tg") {
        const who = (a) => a.me ? (a.me.phone ? "+" + a.me.phone : a.me.username ? "@" + a.me.username : a.me.name || "") : "";
        const form = (a) => {
          if (a.authorized) return "";
          if (!admin) return `<div class="n-note">Вход выполняет администратор.</div>`;
          const id = esc(a.id);
          if (a.password_needed) return nFs(nFl("Пароль двухэтапной защиты", `<input id="tg-pass-${id}" type="password" autocomplete="off" />`), nBt("Войти", `data-tg="pass" data-acc="${id}"`));
          if (a.pending_phone && !tgAgain[a.id]) return nFs(nFl(`Код из Telegram, ${esc(a.pending_phone)}`, `<input id="tg-code-${id}" inputmode="numeric" autocomplete="one-time-code" placeholder="12345" />`), nBts(nBt("Войти", `data-tg="sign" data-acc="${id}"`), nBt("Другой номер", `data-tg="again" data-acc="${id}"`, "g")));
          return nFs(nFl("Номер телефона", `<input id="tg-phone-${id}" type="tel" placeholder="+998 90 123 45 67" />`), nBt("Получить код", `data-tg="send" data-acc="${id}"`));
        };
        const row = (a, name) => nRow(nLogo("tg"), esc(who(a) || name), [who(a) ? esc((a.me && a.me.name) || name) : "", chats(a.chats)].filter(Boolean).join(" · "), `${a.authorized && !a.error ? stc(true, "работает") : stc("o", a.authorized ? "ошибка" : "нужен вход")}${admin && (a.authorized || a.id !== "main") ? `<button class="n-lnk" style="color:var(--red);padding:0" data-tg="off" data-acc="${esc(a.id)}">${a.authorized ? "Выйти" : a.chats ? "Убрать" : "Отменить"}</button>` : ""}`);
        const all = [{ ...tg, id: "main", label: "Основной аккаунт" }, ...(tg.accounts || [])];
        html = !tg.configured ? (tg.session_saved && tg.chats ? `<div class="gx-note tip">Вход сохранён, но сервер не видит ключи. Введите их, и Telegram подключится без кода.</div>` : "")
            + (admin ? gCard("Ключи Telegram", steps(`Откройте <a href="https://my.telegram.org" target="_blank" rel="noopener">my.telegram.org</a> и войдите рабочим номером`, "API development tools → скопируйте api_id и api_hash") + nFs(nIn("API ID", "tg-api-id", "", `inputmode="numeric" placeholder="12345678"`), nIn("API hash", "tg-api-hash", "", `placeholder="32 знака"`), nBt("Подключить", `id="tg-keys"`))) : `<div class="n-note">Подключает администратор.</div>`)
          : nCard("Аккаунты", all.map((a) => row(a, a.label)).join("")) + all.filter((a) => a.error).map((a) => errLine(a.error)).join("") + all.filter((a) => !a.authorized).map((a) => gCard(`Вход · ${esc(a.label)}`, form(a))).join("")
            + (admin && tg.authorized ? nBt("+ Добавить аккаунт", `data-tg="add"`) : "");
      } else if (key === "bk") {
        const bk = d.booking_ext || {}, cu = bk.catchup, cl = bk.catchup_last, im = bk.import || {};
        const good = bk.alive ? (bk.session && bk.session !== "ok" && bk.session !== "expired" ? "o" : true) : bk.last_ping ? false : null;
        html = nCard("", nRow(nLogo("bk"), "Chrome", bk.alive ? [`версия ${esc(bk.version || "")}`, chats(bk.chats)].filter(Boolean).join(" · ") : bk.last_ping ? `было на связи ${esc(dtShort(bk.last_ping))}` : "", stc(good, bk.alive ? (good === true ? "работает" : "нужен вход") : bk.last_ping ? "нет связи" : "не подключено"))
            + (bk.alive ? kv([["Непрочитанных", bk.unread || 0], bk.pending ? ["Ждут отправки", bk.pending] : null]) : ""))
          + (bk.alive && good === "o" ? errLine(bk.session_text) : !bk.alive && bk.last_ping ? `<div class="gx-note tip">Откройте в Chrome вкладку Booking.com → Сообщения и оставьте её открытой.</div>` : "")
          + (bk.errors && bk.errors.length ? errLine("Последняя ошибка: " + bk.errors[0]) : "")
          + (admin ? nCard("", nOp("sync", "", "Догрузить пропущенное", cu ? `идёт, перечитано ${cu.found || 0}` : cl ? `последний раз ${esc(dtShort(cl.finished))}` : "за последние 7 дней", `id="bk-catchup" ${cu ? "disabled" : ""}`) + nOp("down", "sky", im.on ? "Остановить импорт истории" : "Импортировать всю историю", im.on ? `прочитано чатов: ${im.done_chats || 0}` : im.finished ? `готово ${esc(dtShort(im.finished))}, чатов: ${im.done_chats || 0}` : "займёт от 10 минут до часа", `id="bk-import" data-on="${im.on ? 1 : ""}"`))
          + fold("Как установить", steps("В Chrome откройте <code>chrome://extensions</code> и включите «Режим разработчика»", "«Загрузить распакованное расширение» → папка <b>booking-ext</b>", `Значок расширения → Настройки. Адрес <code>${esc((bk.hook_url || "").replace(/\/api\/inbox\/ext$/, "") || location.origin)}</code>, ключ <code>${esc(bk.token || "")}</code>`, "Откройте Booking.com → Сообщения и не закрывайте вкладку", "После обновления CRM нажмите ⟳ на карточке расширения"), !bk.last_ping)
          + fold("Для разработчика", `${bk.debug ? `<pre class="mono small n-pre">${esc(bk.debug)}</pre>` : ""}${nTa("Селекторы страницы, JSON", "bk-sel", JSON.stringify(bk.selectors || {}, null, 1), `rows="6" class="mono"`)}<div style="margin-top:8px">${nBt("Сохранить селекторы", `id="bk-sel-save"`, "g")}</div>`) : "");
      } else if (key === "meta") {
        html = nCard("", nRow(nLogo("ig"), ig.username ? "@" + esc(ig.username) : "Instagram", chats(ig.chats) || "сообщения Директа", stc(ig.configured ? ig.ok : null, !ig.configured ? "не подключён" : ig.ok ? "работает" : "ошибка")) + nRow(nLogo("fb"), esc(fb.page || "Facebook"), chats(fb.chats) || "сообщения странице", stc(fb.configured ? (!fb.ok ? false : fb.subscribed === false ? "o" : true) : null, !fb.configured ? "не подключён" : !fb.ok ? "ошибка" : fb.subscribed === false ? "не подписана" : "работает")))
          + (ig.configured && !ig.ok ? errLine(ig.error) : "") + (fb.configured && !fb.ok ? errLine(fb.error) : "")
          + (admin ? nBts(nBt(fb.configured || ig.configured ? "Настроить" : "Подключить", "data-meta"), fb.configured && fb.ok ? nBt(fb.subscribed ? "Подписать заново" : "Подписать страницу", `id="fb-sub"`, "g") : "") : "")
          + `<div class="n-note">Ответить гостю можно в течение 24 часов после его сообщения. Это правило Meta.</div>`;
      } else if (key === "cloud") {
        html = nCard("", nRow(nLogo("wac"), esc(wc.phone || "WhatsApp Cloud API"), [esc(wc.name || ""), chats(wc.chats)].filter(Boolean).join(" · ") || "подключение Meta", stc(wc.configured ? wc.ok : null, !wc.configured ? "не подключён" : wc.ok ? "работает" : "ошибка"))) + (wc.configured && !wc.ok ? errLine(wc.error) : "")
          + fold("Как подключить", steps("developers.facebook.com → приложение типа Business → продукт WhatsApp", "Привязать номер, который не используется по QR", "Скопировать Phone number ID и постоянный токен", `На сервере в <code>.env</code>: <code>WA_CLOUD_TOKEN</code>, <code>WA_CLOUD_PHONE_ID</code>, <code>META_VERIFY_TOKEN</code>, <code>META_APP_SECRET</code>`, `Webhooks → WhatsApp → адрес <code>${esc(mw.url || "")}</code>, подписаться на messages`), !wc.configured)
          + `<div class="n-note">Написать первым или спустя 24 часа можно только платным шаблоном. Это правило Meta.</div>`;
      } else {
        html = nCard("", nRow(nLogo("tgbot"), gb.me && gb.me.username ? "@" + esc(gb.me.username) : "Бот для гостей", chats(gb.chats) || "отвечаете из CRM", stc(gb.configured ? gb.ok : null, !gb.configured ? "не настроен" : gb.ok ? "работает" : "ошибка")) + nRow(nLogo("tgbot"), "Рабочий бот", d.telegram_bot.notify_targets.length ? `уведомляет чатов: ${d.telegram_bot.notify_targets.length}` : "уведомления выключены", stc(d.telegram_bot.configured, d.telegram_bot.configured ? "работает" : "не настроен")))
          + (gb.configured && !gb.ok ? errLine(gb.error || "запускается") : "")
          + (gb.configured ? "" : fold("Как подключить бота для гостей", steps("Создайте бота в @BotFather", "На сервере в <code>.env</code>: <code>TG_GUEST_BOT_TOKEN=…</code>, не тот же, что у рабочего бота")));
      }
      $("main").innerHTML = `<div class="gx nx narrow"><div class="n-bar">${nBack("#connections")}<h2 class="n-hideph">${SUBT["channels/" + key] || ""}</h2></div>${html}</div>`;
      if (selPrev !== null && $("bk-sel")) $("bk-sel").value = selPrev;
      const on = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
      on("bk-catchup", (e) => busy(e.currentTarget, async () => { const r = await post("/channels/booking_ext/catchup", { days: 7 }); toast(`Догрузка запущена с ${dtShort(r.since)} — расширение начнёт в течение минуты`); navigate(); }));
      on("bk-import", async (e) => { const start = !$("bk-import").dataset.on; if (start && !confirm("Запустить импорт всей истории Booking? Это займёт от 10 минут до часа, компьютер с экстранетом должен быть свободен.")) return; try { await post("/channels/booking_ext/import", { on: start }); toast(start ? "Импорт запущен" : "Импорт остановлен"); navigate(); } catch (err) { toast(err.message); } });
      on("bk-sel-save", async () => { try { await post("/channels/booking_ext/selectors", { text: $("bk-sel").value }); toast("Селекторы сохранены — расширение подхватит их в течение минуты"); } catch (err) { toast(err.message); } });
      on("wa-direct", (e) => busy(e.currentTarget, async () => { const r = await post("/channels/whatsapp/direct", { on: !w.direct }); toast(r.direct ? (r.status === "connected" ? "Готово: WhatsApp отвечает напрямую" : "Включено — отсканируйте QR-код телефоном") : "Ответы снова идут через Wazzup"); navigate(); }));
      on("wz-hook", async (e) => { e.target.disabled = true; try { const r = await post("/channels/wazzup/webhook"); toast("Вебхук подключён: " + r.url); render(); } catch (err) { toast(err.message); e.target.disabled = false; } });
      $("main").querySelectorAll("[data-meta]").forEach((b) => b.addEventListener("click", () => metaWizard()));
      on("fb-sub", (e) => busy(e.target, async () => { const r = await post("/channels/facebook/subscribe"); toast(r.subscribed ? "Страница подписана: сообщения Messenger будут приходить в CRM" : "Запрос отправлен, но подписка не подтверждена — проверьте права токена"); render(); }));
      const offMain = async () => { if (!confirm("Выйти из основного WhatsApp? Устройство пропадёт из «Связанных устройств» на телефоне, для возврата нужно снова сканировать QR. Чаты останутся.")) return; try { await post("/channels/whatsapp/logout", { account: "main" }); toast("Вышли — появится новый QR-код"); render(); } catch (err) { toast(err.message); } };
      $("main").querySelectorAll("[data-line]").forEach((b) => b.addEventListener("click", () => {
        const n = b.dataset.line, l = lineOf(n), pick = ["Рабочий", "Личный"];
        openSheet("Номер WhatsApp", esc(n), nFs(nIn("Название", "ln-name", l.name || "", `maxlength="30" placeholder="Например, Рабочий"`), nBts(...pick.map((p) => nBt(p, `data-ln="${p}"`, "g"))),
          nLine("Можно писать первым", "Ответить гостю можно всегда", nSw(l.write !== false, `id="ln-write"`)), nBt("Сохранить", `id="ln-save"`), nBt("Отключить номер от CRM", `id="ln-off" style="color:var(--red)"`, "g")));
        $("ln-off").addEventListener("click", () => { closeModal(); const a = (w.accounts || []).find((x) => num(x) === n); if (a) offAcc(a.id); else offMain(); });
        $("modal-card").querySelectorAll("[data-ln]").forEach((x) => x.addEventListener("click", () => { $("ln-name").value = x.dataset.ln; $("ln-write").checked = x.dataset.ln !== "Личный"; }));
        $("ln-save").addEventListener("click", (e) => busy(e.currentTarget, async () => { await post("/channels/whatsapp/line", { number: n, name: val("ln-name"), write: $("ln-write").checked }); closeModal(); toast("Сохранено"); render(); }));
      }));
      on("wa-add", (e) => busy(e.target, async () => { const r = await post("/channels/whatsapp/accounts"); toast(r.existing ? "QR-код для нового номера уже ждёт сканирования" : "Готовлю QR-код для нового номера…"); render(); }));
      const offAcc = async (id) => {
        const a = (w.accounts || []).find((x) => x.id === id) || {};
        if ((a.status === "connected" || a.linked) && !confirm(`Выйти из «${a.label || "WhatsApp №" + id}»? Номер отключится от CRM и пропадёт из «Связанных устройств» на телефоне. Чаты останутся, ответы в них пойдут с основного номера.`)) return;
        try { await post("/channels/whatsapp/logout", { account: id }); toast(a.status === "connected" || a.linked ? "Номер отключён" : "Отменено"); render(); } catch (err) { toast(err.message); }
      };
      $("main").querySelectorAll("[data-wa-off]").forEach((b) => b.addEventListener("click", () => offAcc(b.dataset.waOff)));
      on("tg-keys", (e) => busy(e.target, async () => { const r = await post("/channels/telegram/keys", { api_id: val("tg-api-id"), api_hash: val("tg-api-hash") }); toast(r.authorized ? "Telegram подключён" : "Ключи сохранены — теперь войдите номером"); navigate(); }));
      $("main").querySelectorAll("[data-tg]").forEach((b) => b.addEventListener("click", () => busy(b, async () => {
        const act = b.dataset.tg, id = b.dataset.acc, account = id === "main" ? "" : id, u = "/channels/telegram/";
        if (act === "add") { const r = await post(u + "accounts"); await render(); const f = $("tg-phone-" + r.id); if (f) { f.scrollIntoView({ block: "center" }); if (!matchMedia("(pointer:coarse)").matches) f.focus(); } return; }
        if (act === "again") { tgAgain[id] = true; await render(); return; }
        if (act === "send") { await post(u + "send_code", { phone: val("tg-phone-" + id), account }); delete tgAgain[id]; toast("Код отправлен в Telegram"); }
        if (act === "sign" || act === "pass") {
          const r = await post(u + "sign_in", act === "sign" ? { code: val("tg-code-" + id), account } : { password: $("tg-pass-" + id).value, account });
          toast(r.password_needed ? "Нужен пароль двухэтапной защиты" : "Telegram подключён");
        }
        if (act === "off") {
          const a = account ? (tg.accounts || []).find((x) => x.id === id) || {} : tg;
          if (a.authorized && !confirm(account ? `Выйти из «${a.label}»? Аккаунт отключится от CRM. Чаты останутся, но ответить в них сможет только аккаунт, который знает этих гостей.` : "Выйти из Telegram-аккаунта? Чаты останутся, новые сообщения приходить перестанут.")) return;
          await post(u + "logout", { account }); toast(a.authorized ? "Вышли из аккаунта" : "Убрано");
        }
        await render();
      })));
    };
    await render();
    // the page fans out to the bridge, Wazzup, Meta and Telegram on every render: not more often
    // than every 30 s, not while the tab is hidden, and not while the user is typing or reading an opened <details>
    // the QR picture alone, every 3 s: WhatsApp refuses a code older than ~20 s («Scan the QR code again»)
    qrTimer = setInterval(async () => {
      if (S.route !== "channels" || stale(seq)) { clearInterval(qrTimer); return; }
      const imgs = [...document.querySelectorAll("img[data-qr]")];
      if (document.visibilityState !== "visible" || !imgs.length) return;
      try {
        const st = await get("/channels/whatsapp/qr");
        const accs = st.accounts || [{ ...st, id: "main" }];
        for (const img of imgs) {
          const a = accs.find((x) => x.id === img.dataset.qr);
          if (!a || a.status === "connected") { toast(a ? (a.id === "main" ? "WhatsApp подключён" : `WhatsApp №${a.id} подключён`) : "Номер убран"); render(); return; }
          if (img.dataset.st && img.dataset.st !== a.status && (a.status === "qr" || img.dataset.st === "qr")) { render(); return; }  // the words under the number follow
          if (a.qr && img.getAttribute("src") !== a.qr) img.setAttribute("src", a.qr);
          img.style.opacity = a.qr && a.status === "qr" ? "1" : "0.25";  // no fresh code right now: don't offer an old one
        }
        document.querySelectorAll("[data-ev]").forEach((ev) => { const a = accs.find((x) => x.id === ev.dataset.ev); if (a) ev.innerHTML = waEvents(a); });
      } catch (e) { /* the next tick */ }
    }, 3000);
    chTimer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const main = $("main");
      if (main.querySelector("input:focus, textarea:focus, select:focus, details[open]")) return;
      render();
    }, 30000);
  };

  // ---- integrations -------------------------------------------------------------
  const ratesLine = (r) => !r ? "" : r.rows ? `${r.apartments} кв. по ${esc(dShort(r.to))}, обновлено ${r.synced ? esc(dtShort(r.synced)) : "—"}` : "ещё не загружены, ИИ не назовёт цену";
  const INT = ["rc", "mail", "server", "req", "flow", "notif", "ai"];
  ROUTES.integrations = async (tab) => {
    if (!INT.includes(tab)) { location.replace("#connections"); return; }
    const seq = S.navSeq, admin = S.me.role === "admin", ro = admin ? "" : "disabled";
    const page = (back, ...a) => { $("main").innerHTML = `<div class="gx nx narrow"><div class="n-bar">${nBack(back)}<h2 class="n-hideph">${SUBT["integrations/" + tab]}</h2></div>${a.filter(Boolean).join("")}</div>`; };
    const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
    const saver = (id, key, okText) => on(id, "change", async (e) => { const v = e.target.checked; try { await post("/integrations/settings", { [key]: v }); toast(okText ? okText(v) : "Сохранено"); } catch (err) { e.target.checked = !v; toast(err.message); } });
    if (tab === "ai") { page("#settings", `<div id="ai-tab" class="n-stack"><div class="card">${nEmpty("Загрузка…")}</div></div>`); return renderAiTab(); }
    if (tab === "server") {
      page("#connections", `<div class="card" id="up-card"><div class="ch"><h3>Работа</h3></div><div id="up-body" class="muted">Загрузка…</div></div>`, `<div class="card" id="upd-card"><div class="ch"><h3>Обновления</h3></div><div id="upd-body" class="muted">Загрузка…</div></div>`, nCard("", nOp("lock", "", "Закрыть код CRM", "чтобы его видели только вы", `id="repo-close"`)));
      on("repo-close", "click", () => repoWizard());
    }
    if (tab === "mail") {
      const m = await get("/email").catch(() => ({ configured: false, log: [] })); if (stale(seq)) return;
      page("#connections", nCard("", nRow(nIc("mail", "or"), esc(m.from || "Почта"), m.configured ? esc(m.host || "") : "письма гостям с документами", nChip(m.configured ? "работает" : "не подключена", m.configured ? "up" : ""))),
        m.configured ? gCard("Проверка", nFs(nIn("Адрес для пробного письма", "em-test", "", `type="email"`), nBt("Отправить", `id="em-test-go"`))) : gCard("Как подключить", `<div class="n-note">На сервере в <code>.env</code> заполните SMTP_HOST, SMTP_PORT, SMTP_USER и SMTP_PASSWORD. Для Gmail нужен «пароль приложения».</div>`),
        m.log && m.log.length ? nCard("Отправленные", m.log.map((l) => nRow(nDot(l.status === "sent" ? "g" : "r"), esc(l.subject || "Без темы"), l.status === "sent" ? esc(l.to_addr) : esc((l.error || "").slice(0, 120)), `<small>${esc(dtShort(l.at))}</small>`)).join("")) : "");
      on("em-test-go", "click", (e) => busy(e.currentTarget, async () => { await post("/email", { to: val("em-test"), subject: "Nova Home CRM — тест", text: "Письмо из CRM работает." }); toast("Письмо отправлено"); navigate(); }));
      return;
    }
    if (tab === "req") {
      const c = Object.assign({ name: "", phone: "", email: "", website: "", address: "", inn: "", bank: "", note: "", currency: "USD" }, await get("/company").catch(() => ({}))); if (stale(seq)) return;
      const f = (t, k, at) => nIn(t, "co-" + k, c[k] || "", `${at || ""} ${ro}`);
      page("#settings", gCard("Компания", nFs(f("Название", "name"), f("Юридическое лицо", "legal"), f("Телефон", "phone", `type="tel"`), nF2(f("Почта", "email", `type="email"`), f("Сайт", "website")), f("ИНН, регистрация", "inn"), f("Адрес", "address"))),
        gCard("В документах", nFs(nF2(f("Бренд в шапке", "brand"), f("Подпись под ним", "tagline")), f("Объект", "property"), nF2(f("Подписант", "signer"), f("Должность", "signer_title")), nF2(nSel("Валюта", "co-currency", [["USD", "USD $"], ["UZS", "UZS"], ["EUR", "EUR"]].map(([v, t]) => `<option value="${v}" ${c.currency === v ? "selected" : ""}>${t}</option>`).join(""), ro), nFl("Цвет", `<input type="color" id="co-accent" value="${esc(/^#[0-9a-f]{6}$/i.test(c.accent || "") ? c.accent : "#8B7D5A")}" ${ro} />`)))),
        gCard("Для счёта", nFs(nTa("Банковские реквизиты", "co-bank", c.bank, `rows="4" ${ro}`), nTa("Примечание внизу", "co-note", c.note, `rows="3" ${ro}`))), admin ? nBt("Сохранить", `id="co-save"`) : "");
      on("co-save", "click", (e) => busy(e.currentTarget, async () => { const b = {}; ["brand", "tagline", "accent", "legal", "property", "signer", "signer_title", "name", "phone", "email", "website", "address", "inn", "currency", "bank", "note"].forEach((k) => { b[k] = val("co-" + k); }); await post("/company", b); toast("Реквизиты сохранены"); }));
      return;
    }
    if (tab !== "server") {
    const [d, push, tgm] = await Promise.all([get("/integrations"), tab === "notif" ? get("/push").catch(() => ({ delay: 2, escalate: 10, push: true, telegram: true, mine: 0, total: 0 })) : null, tab === "notif" ? get("/me/telegram").catch(() => null) : null]);
    if (stale(seq)) return;
    const set = d.settings || {};
    if (tab === "rc") {
      const rc = d.realtycalendar;
      page("#connections", nTiles(nTile({ ic: "cal", v: (rc.bookings || 0).toLocaleString("ru-RU"), t: "броней" }), nTile({ ic: "bed", c: "sky", v: rc.apartments || 0, t: "квартир" })),
        rc.configured ? "" : `<div class="gx-note tip">Нет RC_TOKEN на сервере: показаны демо-данные.</div>`,
        nCard("", nOp("sync", "", "Обновить брони", rc.last_sync ? `последний раз ${esc(dtShort(rc.last_sync))}, дальше сами каждые ${rc.interval_min} мин` : "", `id="i-sync"`) + (admin ? nOp("money", "gr", "Загрузить цены", `<span id="i-rates-line">${ratesLine(rc.rates)}</span>`, `id="i-rates"`) + nOp("user", "sky", "Собрать контакты из переписок", "телефоны и @username в карточки гостей", `id="i-leads"`) + nOp("search", "or", "Проверить статусы броней", "если не видно прошлых броней", `id="i-probe"`) : "")),
        gCard("", nLine("Отправлять изменения гостя", "имя, телефон и заметки уходят в его брони", nSw(set.rc_sync_clients, `id="i-rcc" ${ro}`))),
        rc.push_log && rc.push_log.length ? nCard("Последние записи в календарь", rc.push_log.map((l, i) => nRow(nDot(l.status === "ok" ? "g" : "r"), `Бронь ${l.booking_id}`, esc(l.changes), `<small>${esc(dtShort(l.at))}</small>`, `data-pl="${i}"`)).join("")) : "");
      onMain((e) => { const b = e.target.closest("[data-pl]"); if (!b) return; const l = rc.push_log[+b.dataset.pl]; openSheet(`Бронь ${l.booking_id}`, esc(dtShort(l.at)), `${nChip(l.status === "ok" ? "принято" : "ошибка", l.status === "ok" ? "up" : "dn")}<div class="n-text">${esc(l.changes)}</div>${l.response ? `<div class="n-text mono small">${esc(l.response)}</div>` : ""}`); });
      saver("i-rcc", "rc_sync_clients");
    }
    if (tab === "flow") {
      page("#settings", gCard("Обычное время", nFs(nF2(nFl("Заезд с", `<input id="i-ci" type="time" value="${esc(set.checkin_time || "14:00")}" ${ro} />`), nFl("Выезд до", `<input id="i-co" type="time" value="${esc(set.checkout_time || "11:00")}" ${ro} />`)))),
        gCard("Пропущенный звонок WhatsApp", nLine("Ответить гостю сообщением", "на его языке, не чаще раза в 2 часа", nSw(set.missed_call_reply, `id="i-mc" ${ro}`)) + `<details style="margin-top:10px" ${admin ? "" : "hidden"}><summary>Текст ответа</summary><div class="n-fs" style="padding-top:10px">${nTa("По-русски", "i-mc-ru", set.missed_call_ru, `rows="3"`)}${nTa("English", "i-mc-en", set.missed_call_en, `rows="3"`)}${nBt("Сохранить текст", `id="i-mc-save"`)}</div></details>`),
        gCard("Само", nLine("Сделка из нового чата", "первое сообщение создаёт сделку", nSw(set.auto_deal, `id="i-deal" ${ro}`)) + nLine("Писать во все чаты гостя", "выключено: только в основной", nSw(set.auto_all_channels, `id="i-allch" ${ro}`))),
        `<div id="apt-card">${nCard("Квартиры", nEmpty("Загрузка…"))}</div>`, nCard("", nOp("auto", "", "Сообщения по этапам заезда", "что и когда получает гость", `href="#auto"`)));
      const times = async () => { try { await post("/integrations/settings", { checkin_time: val("i-ci"), checkout_time: val("i-co") }); S.times = [val("i-ci"), val("i-co")]; toast("Время сохранено"); } catch (err) { toast(err.message); } };
      on("i-ci", "change", times); on("i-co", "change", times);
      saver("i-deal", "auto_deal"); saver("i-allch", "auto_all_channels"); saver("i-mc", "missed_call_reply", (v) => v ? "Автоответ включён" : "Автоответ выключен");
      on("i-mc-save", "click", (e) => busy(e.currentTarget, async () => { await post("/integrations/settings", { missed_call_ru: $("i-mc-ru").value, missed_call_en: $("i-mc-en").value }); toast("Сохранено"); }));
      aptsCard(admin);
    }
    if (tab === "notif") {
      const st = ($("notif-state").textContent || "").replace(/^·\s*/, "").replace(" ✓", "");
      page("#settings", nCard("Мне", nOp("bell", "", "Это устройство", esc(st || "выключены"), `id="n-dev"`) + nOp("chat", "sky", "Telegram", tgm && tgm.linked ? "что присылать" : "не привязан", `id="n-tgm"`, tgm && tgm.linked ? undefined : nChip("привязать", "mid") + chev)) ,
        gCard("", nLine("Звук в браузере", "", nSw($("notif-sound").checked, `id="n-sound"`))),
        admin ? gCard("Чат без ответа", nFs(nF2(nIn("Напомнить, минут", "n-delay", push.delay, `type="number" min="0" max="120" inputmode="numeric"`), nIn("Руководителю, минут", "n-esc", push.escalate, `type="number" min="0" max="240" inputmode="numeric"`))) + `<div style="margin-top:12px">${nLine("На телефоны и компьютеры", `подключено: ${push.total}`, nSw(push.push, `id="n-push"`))}${nLine("Владельцу в Telegram", "", nSw(push.telegram, `id="n-tg"`))}</div>`) : "",
        admin ? gCard("Утренний список заездов", nLine("Отправлять горничным", "кто и во сколько приезжает", nSw(set.report_auto, `id="rp-auto"`)) + `<div class="n-fs" style="margin-top:12px">${nFl("Время", `<input id="rp-time" type="time" value="${esc(set.report_time || "09:00")}" />`)}${nIn("Номера чатов Telegram", "rp-ids", set.report_chat_ids || "", `placeholder="${esc(set.report_targets_default || "чаты бота")}"`)}</div>`) : "",
        admin ? nBt("Сохранить", `id="n-save"`) : "", nBt("Проверить на моих устройствах", `id="n-test"`, "g"));
      on("n-dev", "click", () => { $("notif-allow").click(); setTimeout(() => { if (!stale(seq) && $("n-dev")) $("n-dev").querySelector("small").textContent = ($("notif-state").textContent || "").replace(/^·\s*/, "").replace(" ✓", "") || "выключены"; }, 2500); });
      on("n-tgm", "click", () => telegramLink()); on("n-sound", "change", () => $("notif-sound").click());
      on("n-save", "click", (e) => busy(e.currentTarget, async () => { await post("/push/settings", { delay: parseInt(val("n-delay"), 10), escalate: parseInt(val("n-esc"), 10), push: $("n-push").checked, telegram: $("n-tg").checked }); await post("/integrations/settings", { report_time: val("rp-time"), report_chat_ids: val("rp-ids"), report_auto: $("rp-auto").checked }); toast("Сохранено"); }));
      on("n-test", "click", (e) => busy(e.currentTarget, async () => { const r = await post("/push/test"); toast(r.sent ? `Отправлено на ${plural(r.sent, "устройство", "устройства", "устройств")}` : "У вас нет устройств с уведомлениями"); }));
    }
    on("i-leads", "click", (e) => busy(e.currentTarget, async () => { const r = await post("/leads/backfill"); const t = r.telegram || {}; toast(`Чатов: ${r.chats}, телефонов найдено: ${r.phones_found}${t.ok ? `, профилей Telegram: ${t.updated} из ${t.checked}` : t.error ? ` · Telegram: ${t.error}` : ""}`); }));
    on("i-sync", "click", (e) => busy(e.currentTarget, async () => { toast("Обновляю…"); const r = await post("/integrations/sync"); toast(`Обновлено: ${r.bookings} броней`); navigate(); }));
    on("i-rates", "click", (e) => busy(e.currentTarget, async () => {
      const r = await post("/rc/rates/sync");
      if ($("i-rates-line")) $("i-rates-line").textContent = ratesLine(r.status);
      if (r.ok) { toast(`Загружено цен: ${r.rows}`); return; }
      openSheet("Цены не загрузились", "покажите этот список разработчику", `<div>${(r.probe || []).map((x) => nRow(nDot(x.rows ? "g" : "r"), esc(x.name), esc((x.note || "").slice(0, 120)), `<small>${esc(x.status == null ? "—" : x.status)}</small>`)).join("")}</div>`);
    }));
    on("i-probe", "click", (e) => busy(e.currentTarget, async () => {
      const r = await post("/integrations/rc_probe");
      openSheet("Статусы броней", `${dShort(r.from)} – ${dShort(r.to)}, загружено ${r.synced}`, `<div class="n-note">CRM запрашивает: ${esc((r.request || []).join(", "))}</div><div>${r.rows.map((x) => nRow(nDot(x.error ? "r" : x.events ? "g" : ""), esc(x.status), x.error ? esc(x.error) : esc(Object.entries(x.seen || {}).map(([k, v]) => `${k}: ${v}`).join(", ")), `<b>${x.events}</b>`)).join("")}</div>`, "", true);
    }));
    return;
    }
    const renderUpd = (u) => {
      if (!$("upd-body")) return;
      const avail = u.remote && u.remote.version;
      $("upd-body").className = "";
      $("upd-body").innerHTML = u.docker ? kv([["Версия", `v${esc(u.current)}`], ["Новые версии", "ставятся сами"]])
        : !u.configured ? `<div class="n-note">Чтобы новые версии ставились сами, нужен GITHUB_TOKEN в <code>.env</code>: github.com → Settings → Developer settings → Fine-grained tokens, репозиторий ${esc(u.repo)}, права Contents: Read-only.</div>`
        : `${kv([["Версия", `v${esc(u.current)}`], avail ? ["На GitHub", `v${esc(u.remote.version)}`] : null, ["Новые версии", !u.auto ? "вручную" : u.when === "night" ? `ночью в ${esc(u.time)}` : "ставятся сами"], u.last ? ["Последнее", `${esc(dtShort(u.last.at))} ${u.last.rollback ? "· откат" : `· v${u.last.to}`}`] : null])}
          ${u.error ? `<div class="gx-note tip">${esc(u.error)}</div>` : ""}${u.skip_version ? `<div class="gx-note tip">v${u.skip_version} не запустилась и была откачена.</div>` : ""}
          <div style="margin-top:12px">${nBts(u.available ? nBt(`Обновить до v${u.remote.version}`, `id="upd-go"`) : nBt("Проверить", `id="upd-check"`, "g"), u.backups && u.backups.length ? nBt("Вернуть прошлую", `id="upd-back"`, "g") : "")}</div>
          ${u.log && u.log.length ? `<details class="small" style="margin-top:10px"><summary>Журнал</summary><div class="muted" style="white-space:pre-wrap;padding-top:6px">${esc(u.log.slice().reverse().join("\n"))}</div></details>` : ""}`;
      const c = $("upd-check"); if (c) c.addEventListener("click", (e) => busy(e.currentTarget, async () => renderUpd(await get("/update?check=1"))));
      const g = $("upd-go"); if (g) g.addEventListener("click", (e) => { if (!confirm(`Обновить сервер до v${u.remote.version}? Он перезапустится, CRM будет недоступна около минуты.`)) return; busy(e.currentTarget, async () => { const r = await post("/update/apply", {}); toast(r.updated ? `Установлена v${r.to}. Сервер перезапускается — обновите страницу через минуту` : (r.reason || "Нечего обновлять")); }); });
      const b = $("upd-back"); if (b) b.addEventListener("click", (e) => { if (!confirm(`Вернуть предыдущую версию (${u.backups[0]})? Сервер перезапустится.`)) return; busy(e.currentTarget, async () => { await post("/update/rollback", {}); toast("Откат выполнен. Сервер перезапускается — обновите страницу через минуту"); }); });
    };
    get("/update?check=1").then(renderUpd).catch((err) => { if ($("upd-body")) $("upd-body").textContent = err.message; });
    get("/uptime").then((u) => {
      if (!$("up-body")) return;
      const K = { bsod: ["синий экран", "r"], power: ["отключение питания", "r"], crash: ["ошибка", "r"], planned: ["плановый", ""], sleep: ["сон", "o"], unknown: ["выключен", "o"] };
      const len = (m) => m < 60 ? m + " мин" : Math.floor(m / 60) + " ч " + (m % 60) + " мин";
      $("up-body").className = "";
      $("up-body").innerHTML = `<div class="n-t3">${nT3([[comma(u.month.availability) + "%", "за 30 дней"], [u.month.count, plural(u.month.count, "перерыв", "перерыва", "перерывов").replace(/^\d+\s*/, "")], [esc(u.uptime), "без остановки"]])}</div>${u.outages.length ? `<div style="margin-top:10px">${u.outages.map((o, i) => { const k = K[o.kind] || K.unknown; return nRow(nDot(k[1]), esc(dtShort(o.down_from)), k[0], `<b>${len(o.minutes)}</b>`, `data-ou="${i}"`); }).join("")}</div>` : ""}`;
      $("up-body").onclick = (e) => { const b = e.target.closest("[data-ou]"); if (!b) return; const o = u.outages[+b.dataset.ou]; openSheet((K[o.kind] || K.unknown)[0], `${esc(dtShort(o.down_from))} – ${esc(dtShort(o.up_at))}`, `${o.reason ? `<div class="n-text">${esc(o.reason)}</div>` : ""}${o.details ? `<div class="n-text small">${esc(o.details.replace(/ \| /g, "\n"))}</div>` : ""}${!o.reason && !o.details ? nEmpty("Причина неизвестна") : ""}`); };
    }).catch(() => { if ($("up-body")) $("up-body").textContent = "Не удалось загрузить"; });
  };
  // apartments: code, Wi-Fi, description and photos the assistant and the messages use
  async function aptsCard(admin) {
    let ai, photos = [];
    try { [ai, photos] = await Promise.all([get("/apartments/info"), get("/apartments/photos").catch(() => [])]); } catch (err) { if ($("apt-card")) $("apt-card").innerHTML = nCard("Квартиры", nEmpty(esc(err.message))); return; }
    if (!$("apt-card")) return;
    const name = (r) => r.kind === "all" ? "Все квартиры" : r.kind === "block" ? `Блок ${esc(r.apartment)}` : esc(r.apartment);
    const pics = (a) => photos.filter((p) => p.apartment === a);
    const has = (r, f) => r[f] || ai.items.some((x) => x[f] && (x.kind === "all" || (x.kind === "block" && r.apartment.startsWith(x.apartment))));
    const row = (r, i) => { const n = pics(r.apartment).length, own = r.kind === "apt"; const miss = own ? [!has(r, "descr") && "описания", !n && !pics(r.apartment[0]).length && "фото"].filter(Boolean) : [];
      return nRow(own ? nAp(r.apartment) : nIc("home"), own ? (r.descr ? esc(r.descr) : "Описание и фото") : name(r), own ? (miss.length ? "нет " + miss.join(" и ") : n ? plural(n, "фото", "фото", "фото") : "фото блока") : "общее для всех", `${own ? nDot(miss.length ? "o" : "g") : ""}${chev}`, `data-ai="${i}"`); };
    $("apt-card").innerHTML = nCard("Квартиры", ai.items.map(row).join(""));
    $("apt-card").onclick = (e) => { const b = e.target.closest("[data-ai]"); if (b) open(ai.items[+b.dataset.ai]); };
    function open(r) {
      const ro = admin ? "" : "disabled";
      openSheet(name(r), r.kind === "apt" ? "" : "если у квартиры пусто, берётся отсюда", `${nFs(nTa("Описание для гостя", "ap-descr", r.descr, `rows="3" placeholder="студия, 2 гостя, 7 этаж, вид на парк" ${ro}`), nF2(nIn("Код двери", "ap-door_code", r.door_code, ro), nIn("Wi-Fi", "ap-wifi", r.wifi, ro)), nF2(nIn("Ключи при заезде", "ap-keys_in", r.keys_in, ro), nIn("Ключи при выезде", "ap-keys_out", r.keys_out, ro)), nIn("Ещё важное", "ap-note", r.note, ro))}
        <div><div class="n-hd"><span>Фото</span>${admin ? `<label class="n-lnk" style="cursor:pointer">+ Добавить<input type="file" id="ph-file" accept="image/jpeg,image/png,image/webp" multiple hidden /></label>` : ""}</div><div id="ph-list" class="n-ph"></div></div>${admin ? nBt("Сохранить", `id="ap-go"`) : ""}`);
      const paint = () => { if ($("ph-list")) $("ph-list").innerHTML = pics(r.apartment).map((p) => `<div><img src="${esc(p.url)}" alt="" loading="lazy" />${admin ? `<button data-phdel="${p.id}" aria-label="Удалить фото">${gi("no")}</button>` : ""}</div>`).join("") || `<div class="n-note">Пока нет. ИИ отправляет их гостю вместе с предложением.</div>`; };
      paint();
      if (!admin) return;
      const reload = async () => { photos = await get("/apartments/photos"); paint(); $("apt-card") && ($("apt-card").innerHTML = nCard("Квартиры", ai.items.map(row).join(""))); };
      $("ph-file").addEventListener("change", async (e) => {
        for (const f of Array.from(e.target.files || [])) {
          try { const res = await fetch(`${API}/apartments/${encodeURIComponent(r.apartment)}/photos`, { method: "POST", body: f, headers: { "Content-Type": f.type }, credentials: "same-origin" }); if (!res.ok) { const x = await res.json().catch(() => ({})); toast(x.detail || "Ошибка " + res.status); } } catch (err) { toast(err.message); }
        }
        e.target.value = ""; await reload();
      });
      $("ph-list").onclick = async (e) => { const x = e.target.closest("[data-phdel]"); if (!x || !confirm("Удалить фото?")) return; try { await del(`/apartments/photos/${x.dataset.phdel}`); await reload(); } catch (err) { toast(err.message); } };
      // the whole row goes back: the server replaces it, a field left out would be erased
      $("ap-go").addEventListener("click", (e) => busy(e.currentTarget, async () => { const row1 = { apartment: r.apartment }; ["descr", "door_code", "wifi", "keys_in", "keys_out", "note"].forEach((k) => { row1[k] = val("ap-" + k); }); ai = await post("/apartments/info", { items: [row1] }); closeModal(); toast("Сохранено"); await reload(); }));
    }
  }

  // ---- AI assistant: settings + stats (Integrations → ИИ-ассистент) ------------------------
  async function renderAiTab() {
    const box = $("ai-tab"); if (!box) return;
    const ro = S.me.role !== "admin";
    let st, cfg;
    try { [st, cfg] = await Promise.all([get("/ai/stats"), ro ? null : get("/ai/settings")]); } catch (err) { box.innerHTML = `<div class="card">${nEmpty(esc(err.message))}</div>`; return; }
    const money = (v) => "$" + comma(Number(v || 0).toFixed(2));
    const MODE = { off: ["Выкл.", "Молчит. Включить можно в отдельном чате"], draft: ["Черновики", "Предлагает ответ, отправляет менеджер"], auto: ["Сам", "Отвечает сам, сложное передаёт человеку"] };
    const su = st.setup || {}, rates = st.rates && st.rates.rows;
    const left = (n) => `осталось ${n}`;
    // [done, name, what is missing, where to fix]
    const checks = [
      [su.key, "Ключ для ИИ", "без него не работает", "keys"], [rates, "Цены из шахматки", "без них не назовёт стоимость", "#integrations/rc"], [su.knowledge, "База знаний", "предоплата, оплата, парковка", "know"],
      [su.descr >= Math.min(3, su.apartments || 3), "Описания квартир", left(Math.max(0, (su.apartments || 0) - (su.descr || 0))), "#integrations/flow"], [su.photos > 0, "Фото квартир", "нечего отправить гостю", "#integrations/flow"],
      [su.style, "Стиль команды", "изучите переписки", "learn"], [su.openai, "Голосовые сообщения", "нужен ключ OpenAI", "keys"]];
    const done = checks.filter((c) => c[0]).length;
    box.innerHTML = `${nTiles(nTile({ hero: 1, ic: "money", v: money(st.month.cost), t: `из ${money(st.budget)} за месяц` }), nTile({ ic: "chat", c: "gr", v: st.month.sent || 0, t: "ответил сам", chip: st.month.handover ? nChip(`${st.month.handover} передал людям`) : "" }))}
      ${st.budget_left <= 0 && st.enabled ? `<div class="gx-note tip">Лимит месяца исчерпан: до следующего месяца ИИ готовит только черновики.</div>` : ""}
      ${gCard("Как работает", `${nSeg(Object.keys(MODE).map((k) => [k, MODE[k][0]]), st.mode, "aim", 1, "ai-mode")}<div class="n-note" style="margin-top:12px" id="ai-mode-note">${(MODE[st.mode] || ["", ""])[1]}</div>`)}
      ${gCard("Готовность", `<div class="n-ah" style="padding-top:0"><div>Настроено<b>${done} из ${checks.length}</b></div><span class="gx-line"><i style="width:${Math.round(100 * done / checks.length)}%"></i></span></div>${checks.filter((c) => !c[0]).map((c) => nOp("no", "re", c[1], c[2], ro ? "" : c[3][0] === "#" ? `href="${c[3]}"` : `data-ais="${c[3]}"`)).join("")}`)}
      ${cfg ? nCard("", nOp("bulb", "or", "Что он знает", "условия, оплата, частые вопросы", `data-ais="know"`) + nOp("quote", "sky", "Обучение", `уроков: ${(st.lessons || []).filter((l) => l.active).length}`, `data-ais="learn"`) + nOp("clock", "gr", "Когда отвечать", "паузы, напоминания, каналы", `data-ais="when"`) + nOp("lock", "", "Ключи и бюджет", "", `data-ais="keys"`) + nOp("gear", "", "Правила и продажи", "для опытных", `data-ais="adv"`)) : ""}
      ${nCard("", nOp("doc", "", "Журнал", `за месяц: ${st.month.n || 0}`, `data-ais="log"`))}`;
    const again = async () => { closeModal(); await renderAiTab(); };
    // a sheet saves only its own fields: data-k = the name of the setting
    const go = nBt("Сохранить", `id="ai-save"`);
    const form = (title, sub, body) => {
      openSheet(title, sub, body, "", true);
      const b = $("ai-save"); if (b) b.addEventListener("click", () => busy(b, async () => { const o = {}; $("modal-card").querySelectorAll("[data-k]").forEach((el) => { const v = el.type === "checkbox" ? (el.checked ? "1" : "0") : el.value; if (/key$/.test(el.dataset.k)) { if (v.trim()) o[el.dataset.k] = v.trim(); } else o[el.dataset.k] = v; }); await post("/ai/settings", o); toast("Сохранено"); await again(); }));
    };
    const SHEETS = {
      know: () => {
        form("Что он знает", "цены и даты берёт из шахматки сам", `${nTa("Условия и частые вопросы", "ai-knowledge", cfg.ai_knowledge, `data-k="ai_knowledge" rows="12" placeholder="Предоплата: 30% на карту, остальное при заселении.\nОплата: наличные, Uzcard, Visa.\nРегистрация иностранцев: …\nПарковка: …\nРанний заезд: …\nТрансфер из аэропорта: 15 $."`)}
          ${cfg.ai_facts ? nTa("Нашёл в переписках, проверьте", "ai-facts", cfg.ai_facts, `data-k="ai_facts" rows="6"`) + nLnk("Перенести в условия", `id="ai-facts-move"`) : ""}${go}`);
        const mv = $("ai-facts-move"); if (mv) mv.addEventListener("click", () => { const f = $("ai-facts").value.trim(); if (!f) return; $("ai-knowledge").value = ($("ai-knowledge").value.trim() + "\n\n" + f).trim(); $("ai-facts").value = ""; toast("Перенёс — нажмите «Сохранить»"); });
      },
      learn: () => {
        form("Обучение", "", `${nBt("Изучить переписки", `id="ai-learn"`, "g")}<div class="n-note">Прочитает ответы команды и запомнит стиль. Достаточно раз в месяц.</div>
          ${nTa("Стиль команды", "ai-style", cfg.ai_style || "", `data-k="ai_style" rows="5" placeholder="появится после изучения"`)}${go}
          <div><div class="n-hd"><span>Уроки</span></div><div class="n-bar" style="margin:6px 0"><div style="flex:1">${nIn("Новый урок", "ai-lesson-text", "", `placeholder="«Брат» — это обращение"`)}</div>${nRb("ai-lesson-add", "plus", "Добавить урок", "p")}</div>
          ${(st.lessons || []).map((l) => nRow("", esc(l.text), [{ correction: "правка менеджера", dislike: "не понравился ответ", manual: "добавлен вручную" }[l.source] || esc(l.source || ""), esc(dtShort(l.at))].filter(Boolean).join(" · "), `<span class="n-ch">•••</span>`, `data-lesson="${l.id}"`, l.active ? "" : "off").replace('class="m"', 'class="m wrap"')).join("") || nEmpty("Записываются сами, когда менеджер поправил ответ ИИ")}</div>`);
        $("ai-learn").addEventListener("click", (e) => busy(e.currentTarget, async () => { toast("Читаю переписки…"); const r = await post("/ai/learn"); toast(r.ok ? `Прочитано ответов: ${r.messages}, новых примеров: ${r.imported}` : `Примеров: +${r.imported}. ${r.error || ""}`); await again(); }));
        $("ai-lesson-add").addEventListener("click", (e) => busy(e.currentTarget, async () => { const t = val("ai-lesson-text"); if (!t) return; await post("/ai/lessons", { text: t }); toast("Урок добавлен"); await again(); }));
        $("modal-card").querySelectorAll("[data-lesson]").forEach((b) => b.addEventListener("click", () => {
          const l = st.lessons.find((x) => String(x.id) === b.dataset.lesson), act = (body) => async () => { try { await post(`/ai/lessons/${l.id}`, body); await renderAiTab(); } catch (err) { toast(err.message); } };
          menu("Урок", esc(l.text), [{ ic: l.active ? "no" : "ok", t: l.active ? "Выключить" : "Включить", r: "", fn: act({ active: !l.active }) }, l.chat_id && { ic: "chat", c: "gr", t: "Открыть чат", href: `#messages/${l.chat_id}` }, { ic: "trash", red: 1, t: "Удалить", r: "", fn: () => { if (confirm("Удалить урок?")) act({ delete: true })(); } }]);
        }));
      },
      when: () => form("Когда отвечать", "", nFs(nIn("Молчит после ответа человека, часов", "ai-pause", cfg.ai_pause_hours, `data-k="ai_pause_hours" type="number" min="0" step="0.5" inputmode="decimal"`), nIn("Напомнить о себе, если гость замолчал, часов", "ai-followup", cfg.ai_followup_hours, `data-k="ai_followup_hours" type="number" min="0" step="0.5" inputmode="decimal"`),
        nIn("Ответов подряд без результата, не больше", "ai-turns", cfg.ai_max_turns, `data-k="ai_max_turns" type="number" min="1" max="30" inputmode="numeric"`), nIn("Каналы", "ai-channels", cfg.ai_channels, `data-k="ai_channels" placeholder="wa, tg, wztg, wz, ig, bk"`), nIn("Курс доллара, сум", "ai-usd", cfg.usd_rate, `data-k="usd_rate" type="number" min="1" inputmode="numeric"`)) + `<div class="n-note">0 в напоминании: не напоминать.</div>` + go),
      keys: () => {
        form("Ключи и бюджет", "", nFs(nIn("Расход в месяц не больше, $", "ai-budget", cfg.ai_budget, `data-k="ai_budget" type="number" min="0" step="1" inputmode="numeric"`), nFl("Ключ Anthropic", `<input id="ai-key" data-k="api_key" type="password" autocomplete="off" placeholder="${cfg.key_set ? "сохранён, вставьте новый для замены" : "sk-ant-…"}" />`), nFl("Ключ OpenAI для голосовых", `<input id="ai-openai" data-k="openai_key" type="password" autocomplete="off" placeholder="${cfg.openai_key_set ? "сохранён, вставьте новый для замены" : "sk-…"}" />`))
          + nLine("Расшифровывать голосовые", "", nSw(cfg.ai_transcribe === "1", `id="ai-transcribe" data-k="ai_transcribe"`)) + go + nBt("Проверить ключ", `id="ai-test"`, "g"));
        $("ai-test").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post("/ai/test"); toast(`Ключ работает: ${r.model}, $${Number(r.cost).toFixed(5)}`); }));
      },
      adv: () => {
        const models = (cur) => Object.entries(cfg.models).map(([k, v]) => `<option value="${k}" ${cur === k ? "selected" : ""}>${esc(v)}</option>`).join("");
        form("Правила и продажи", "менять не обязательно", nFs(nSel("Модель ответов", "ai-model", models(cfg.ai_model), `data-k="ai_model"`), nSel("Модель для сортировки и памяти", "ai-model-triage", models(cfg.ai_model_triage), `data-k="ai_model_triage"`), nSel("Обдумывание", "ai-effort", [["low", "быстро и дёшево"], ["medium", "обычно"], ["high", "вдумчиво, дороже"]].map(([k, v]) => `<option value="${k}" ${cfg.ai_effort === k ? "selected" : ""}>${v}</option>`).join(""), `data-k="ai_effort"`),
          nTa("Правила", "ai-rules", cfg.ai_rules, `data-k="ai_rules" rows="8"`), nTa("Как продавать", "ai-playbook", cfg.ai_playbook, `data-k="ai_playbook" rows="8"`)) + go + nLnk("Вернуть обычный текст «Как продавать»", `id="ai-playbook-reset"`));
        $("ai-playbook-reset").addEventListener("click", async () => { if (!confirm("Заменить текст на обычный?")) return; try { await post("/ai/settings", { ai_playbook: " " }); toast("Готово"); await again(); } catch (err) { toast(err.message); } });
      },
      log: () => openSheet("Журнал", `ошибок за месяц: ${st.month.errors || 0}`, st.recent.length ? `<div>${st.recent.map((r) => nRow(nDot(r.error ? "r" : "g"), esc(r.chat_name || r.push_name || (r.chat_id ? "#" + r.chat_id : r.kind)), esc((r.error || r.text || r.decision || "").slice(0, 160)), `<small>${esc(dtShort(r.at))}</small><small>$${Number(r.cost || 0).toFixed(4)}</small>`, r.chat_id ? `href="#messages/${r.chat_id}"` : "").replace('class="m"', 'class="m wrap"')).join("")}</div>` : nEmpty("Пока пусто"), "", true),
    };
    box.onclick = async (e) => {
      const b = e.target.closest("[data-ais]"); if (b) { if (b.dataset.ais === "log" || cfg) SHEETS[b.dataset.ais](); return; }
      const m = e.target.closest("[data-aim]"); if (!m) return;
      if (ro) { toast("Режим меняет администратор"); return; }
      if (m.classList.contains("is-on")) return;
      if (m.dataset.aim === "auto" && !confirm("ИИ начнёт сам отвечать гостям во всех чатах. Включить?")) return;
      try { await post("/ai/settings", { ai_mode: m.dataset.aim }); toast("Сохранено"); await renderAiTab(); } catch (err) { toast(err.message); }
    };
  }

  // ---- quick commands ------------------------------------------------------------
  // variables of a template: a tap puts one where the cursor is
  const VARS = ["имя", "объект", "заезд", "выезд", "время заезда", "время выезда", "ночей", "сумма", "долг"];
  const nVars = (ta, more) => `<div class="n-vars" data-vars="${ta}">${VARS.concat(more || []).map((v) => `<button type="button" data-var="{${v}}">${v}</button>`).join("")}</div>`;
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-var]"); if (!b) return;
    const box = b.closest("[data-vars]"), ta = box && $(box.dataset.vars); if (!ta) return;
    const at = ta.selectionStart == null ? ta.value.length : ta.selectionStart, to = ta.selectionEnd == null ? at : ta.selectionEnd;
    ta.value = ta.value.slice(0, at) + b.dataset.var + ta.value.slice(to); ta.focus(); ta.setSelectionRange(at + b.dataset.var.length, at + b.dataset.var.length); ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
  ROUTES.commands = async () => {
    const seq = S.navSeq;
    const list = await get("/commands");
    if (stale(seq)) return;
    const rows = () => { const q = (S.cache.cmdQ || "").toLowerCase();
      const shown = list.filter((t) => !q || (t.command || "").includes(q.replace(/^\//, "")) || (t.title || "").toLowerCase().includes(q) || (t.text || "").toLowerCase().includes(q));
      return shown.map((t) => nRow("", esc(t.title || (t.command ? "/" + t.command : "Без названия")), esc((t.text || "").replace(/\s+/g, " ")), t.command ? nChip("/" + esc(t.command), "mid") : "", `data-edit="${t.id}"`)).join("") || nEmpty(q ? "Ничего не нашлось" : "Пока нет команд"); };
    $("main").innerHTML = `<div class="gx nx narrow"><div class="n-bar">${nBack("#settings")}${nQ("cmd-q", "Найти команду", S.cache.cmdQ || "")}${nRb("cmd-add", "plus", "Новая команда", "p")}</div>
      <div class="card n-list" id="cmd-list">${rows()}</div><div class="n-note">В чате наберите / и начало команды.</div></div>`;
    $("cmd-q").addEventListener("input", (e) => { S.cache.cmdQ = e.target.value.trim(); $("cmd-list").innerHTML = rows(); });
    $("cmd-add").addEventListener("click", () => cmdForm(null));
    onMain((e) => { const ed = e.target.closest("[data-edit]"); if (ed) cmdForm(list.find((t) => t.id === parseInt(ed.dataset.edit, 10))); });
  };
  function cmdForm(t) {
    t = t || { command: "", title: "", text: "" };
    openSheet(t.id ? "Команда" : "Новая команда", "", `${nFs(nF2(nIn("Название", "cm-title", t.title || "", `placeholder="Пароль Wi-Fi"`), nIn("Команда, без /", "cm-cmd", t.command || "", `placeholder="wifi" autocapitalize="off"`)), nTa("Сообщение", "cm-text", t.text || "", `rows="7"`))}
      <div><div class="n-note" style="margin-bottom:6px">Подставятся из брони гостя:</div>${nVars("cm-text", ["заезд время", "выезд время", "оплачено", "телефон"])}</div>
      ${nBt("Сохранить", `id="cm-go"`)}${t.id ? `<button class="n-lnk" style="color:var(--red);align-self:center" id="cm-del">Удалить</button>` : ""}`);
    $("cm-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { command: val("cm-cmd"), title: val("cm-title"), text: $("cm-text").value.trim() };
      if (t.id) await put(`/commands/${t.id}`, body); else await post("/commands", body);
      closeModal(); navigate();
    }));
    const dl = $("cm-del"); if (dl) dl.addEventListener("click", () => { if (confirm("Удалить команду?")) busy(dl, async () => { await del(`/commands/${t.id}`); closeModal(); navigate(); }); });
  }

  // ---- card fields ---------------------------------------------------------------
  const TYPES = { text: "Текст", number: "Число", date: "Дата", select: "Список", checkbox: "Галочка" };
  ROUTES.fields = async () => {
    const seq = S.navSeq;
    const [fl, st] = await Promise.all([get("/fields"), get("/clients/statuses")]);
    S.fields = fl; S.statuses = st.items;
    if (stale(seq)) return;
    const plus = (at, t) => `<button class="n-rb" ${at} aria-label="${t}">${uic("plus")}</button>`;
    const group = (entity, title) => nCard(title, fieldsFor(entity).map((f) => nRow("", esc(f.name), f.type === "select" ? esc(f.options.join(", ")) : "", `<small>${TYPES[f.type] || f.type}</small>${chev}`, `data-edit="${f.id}"`)).join("") || nEmpty("Пока нет"), plus(`data-addf="${entity}"`, "Добавить поле"));
    $("main").innerHTML = `<div class="gx nx"><div class="n-bar">${nBack("#settings")}<h2 class="n-hideph">Поля и статусы</h2></div><div class="n-set2"><div>
      ${nCard("Статусы гостей", st.items.map((s, i) => nRow(`<span class="n-dot" style="background:${esc(s.color || "#9A9FB5")}"></span>`, esc(s.name), i ? "" : "ставится новым", `<small>${s.n || ""}</small>${chev}`, `data-st="${i}"`)).join(""), plus(`id="st-add"`, "Добавить статус"))}
      <button class="n-lnk" style="align-self:center" id="st-reset">Вернуть обычные статусы</button></div><div>
      ${group("client", "Поля гостя")}${group("deal", "Поля сделки")}</div></div></div>`;
    const save = async (items) => { const r = await post("/clients/statuses", { text: items.map((s) => `${s.name.replace(/\|/g, " ").trim()} | ${s.color}`).join("\n") }); S.statuses = r.items; closeModal(); navigate(); };
    const stForm = (i) => {
      const s = i < 0 ? { name: "", color: "#5B47E0" } : st.items[i], all = () => st.items.map((x) => ({ name: x.name, color: x.color || "#9A9FB5" }));
      openSheet(i < 0 ? "Новый статус" : "Статус", i < 0 || !s.n ? "" : `гостей: ${s.n}`, `${nFs(nIn("Название", "sg-name", s.name), nFl("Цвет", `<input type="color" id="sg-color" value="${esc(/^#[0-9a-f]{6}$/i.test(s.color || "") ? s.color : "#9A9FB5")}" />`))}${nBt("Сохранить", `id="sg-go"`)}
        ${i < 0 ? "" : nBts(i ? nBt("Выше", `id="sg-up"`, "g") : "", nBt("Удалить", `id="sg-del"`, "red"))}`);
      $("sg-go").addEventListener("click", (e) => busy(e.currentTarget, async () => { const n = val("sg-name"); if (!n) throw new Error("Введите название"); const l = all(), v = { name: n, color: $("sg-color").value }; if (i < 0) l.push(v); else l[i] = v; await save(l); }));
      const up = $("sg-up"); if (up) up.addEventListener("click", () => busy(up, async () => { const l = all(); [l[i - 1], l[i]] = [l[i], l[i - 1]]; await save(l); }));
      const dl = $("sg-del"); if (dl) dl.addEventListener("click", () => { if (confirm("Удалить статус?")) busy(dl, async () => save(all().filter((_, k) => k !== i))); });
    };
    $("st-add").addEventListener("click", () => stForm(-1));
    $("st-reset").addEventListener("click", (e) => { if (confirm("Заменить список обычными статусами?")) busy(e.currentTarget, async () => { const r = await post("/clients/statuses", { text: st.default }); S.statuses = r.items; toast("Готово"); navigate(); }); });
    onMain((e) => {
      const s = e.target.closest("[data-st]"); if (s) return stForm(+s.dataset.st);
      const a = e.target.closest("[data-addf]"); if (a) return fieldForm({ name: "", type: "text", options: [], entity: a.dataset.addf });
      const ed = e.target.closest("[data-edit]"); if (ed) fieldForm(S.fields.find((f) => f.id === parseInt(ed.dataset.edit, 10)));
    });
  };
  function fieldForm(f) {
    const same = f.id ? fieldsFor(f.entity || "client").map((x) => x.id) : [], i = same.indexOf(f.id);
    openSheet(f.id ? "Поле" : "Новое поле", f.entity === "deal" ? "в карточке сделки" : "в карточке гостя", `${nFs(nIn("Название", "ff-name", f.name), nSel("Тип", "ff-type", Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${k === f.type ? "selected" : ""}>${v}</option>`).join("")),
        `<div id="ff-opts-row" class="${f.type === "select" ? "" : "hidden"}">${nTa("Варианты, по одному в строке", "ff-opts", f.options.join("\n"), `rows="5"`)}</div>`)}
      ${nBt("Сохранить", `id="ff-go"`)}${f.id ? nBts(i > 0 ? nBt("Выше", `id="ff-up"`, "g") : "", nBt("Удалить", `id="ff-del"`, "red")) : ""}`);
    $("ff-type").addEventListener("change", (e) => $("ff-opts-row").classList.toggle("hidden", e.target.value !== "select"));
    $("ff-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { name: val("ff-name"), type: val("ff-type"), options: $("ff-opts").value.split("\n"), entity: f.entity || "client" };
      if (f.id) await put(`/fields/${f.id}`, body); else await post("/fields", body);
      closeModal(); navigate();
    }));
    const up = $("ff-up"); if (up) up.addEventListener("click", () => busy(up, async () => { [same[i - 1], same[i]] = [same[i], same[i - 1]]; const other = S.fields.filter((x) => (x.entity || "client") !== (f.entity || "client")).map((x) => x.id); await post("/fields/order", { ids: same.concat(other) }); closeModal(); navigate(); }));
    const dl = $("ff-del"); if (dl) dl.addEventListener("click", () => { if (confirm("Удалить поле? Значения в карточках пропадут.")) busy(dl, async () => { await del(`/fields/${f.id}`); closeModal(); navigate(); }); });
  }

  // ---- pipelines -------------------------------------------------------------------
  const STAGE = { open: "обычный", won: "успех", lost: "отказ" }, ACT = { message: "Сообщение гостю", notify: "Уведомление в Telegram" };
  ROUTES.pipelines = async () => {
    const seq = S.navSeq;
    S.pipelines = await get("/pipelines");
    let set = {}; try { set = (await get("/integrations")).settings || {}; } catch (e) { /* a manager */ }
    S.flow = set.booking_flow !== false;
    if (stale(seq)) return;
    const ro = S.me.role === "admin" ? "" : "disabled";
    $("main").innerHTML = `<div class="gx nx narrow"><div class="n-bar">${nBack("#settings")}<h2 class="n-hideph">Этапы сделок</h2><span class="grow"></span>${nRb("pp-menu", "more", "Ещё")}</div>
      ${S.pipelines.map((p) => nCard(esc(p.name), p.stages.map((s, i) => nRow(`<span class="n-dot" style="background:${esc(s.color || "#9A9FB5")}"></span>`, esc(s.name), (s.actions || []).map((a) => ACT[a.kind] || a.kind).join(", "), `${s.kind === "open" ? "" : nChip(STAGE[s.kind], s.kind === "won" ? "up" : "dn")}${chev}`, `data-stage="${p.id}:${i}"`)).join(""), `<button class="n-rb" data-stage="${p.id}:-1" aria-label="Добавить этап">${uic("plus")}</button>`)).join("")}
      ${gCard("", nLine("Раскладывать сделки по этапам", "по броням и перепискам, сама", nSw(S.flow, `id="pp-flow" ${ro}`)) + nLine("Создавать сделку из чата", "первое сообщение гостя", nSw(set.auto_deal, `id="pp-deal" ${ro}`)))}</div>`;
    const sw = (id, key) => $(id).addEventListener("change", async (e) => { const v = e.target.checked; try { await post("/integrations/settings", { [key]: v }); toast("Сохранено"); } catch (err) { e.target.checked = !v; toast(err.message); } });
    sw("pp-flow", "booking_flow"); sw("pp-deal", "auto_deal");
    onMain((e) => {
      const b = e.target.closest("[data-stage]"); if (b) { const [pid, i] = b.dataset.stage.split(":").map(Number); return stageForm(S.pipelines.find((p) => p.id === pid), i); }
      if (e.target.closest("#pp-menu")) menu("Этапы сделок", "", S.pipelines.map((p) => ({ ic: "pen", t: S.pipelines.length > 1 ? `Изменить «${esc(p.name)}»` : "Переименовать", fn: () => pipelineForm(p) })).concat([{ ic: "plus", c: "gr", t: "Новая воронка", s: "ещё один набор этапов", fn: () => pipelineForm(null) }]));
    });
  };
  function pipelineForm(p) {
    const base = [["Новый запрос", "#5B8DEF", "open"], ["В работе", "#E08A2B", "open"], ["Успех", "#2EAD6B", "won"], ["Отказ", "#D9534F", "lost"]].map(([name, color, kind]) => ({ name, color, kind, actions: [] }));
    openSheet(p ? "Воронка" : "Новая воронка", "", nFs(nIn("Название", "pp-name", p ? p.name : "")) + nBt("Сохранить", `id="pp-go"`) + (p && S.pipelines.length > 1 ? `<button class="n-lnk" style="color:var(--red);align-self:center" id="pp-del">Удалить</button>` : ""));
    $("pp-go").addEventListener("click", (e) => busy(e.currentTarget, async () => { const body = { name: val("pp-name"), stages: p ? p.stages : base }; if (p) await put(`/pipelines/${p.id}`, body); else await post("/pipelines", body); closeModal(); navigate(); }));
    const dl = $("pp-del"); if (dl) dl.addEventListener("click", () => { if (confirm("Удалить воронку?")) busy(dl, async () => { await del(`/pipelines/${p.id}`); closeModal(); navigate(); }); });
  }
  // one stage: its name, colour, meaning and what happens when a deal comes to it
  function stageForm(p, i) {
    const s = i < 0 ? { name: "", color: "#8E6CC6", kind: "open", actions: [] } : JSON.parse(JSON.stringify(p.stages[i])); s.actions = s.actions || [];
    const opts = (o, cur) => Object.entries(o).map(([k, v]) => `<option value="${k}" ${cur === k ? "selected" : ""}>${v}</option>`).join("");
    const act = (a, j) => `<div class="n-act" data-j="${j}"><div class="n-bar" style="margin:0"><div style="flex:1">${nFl("Что сделать", `<select data-a="kind">${opts(ACT, a.kind)}</select>`)}</div><button class="n-rb" data-rma="${j}" aria-label="Убрать">${gi("trash")}</button></div>
      ${nFl("Текст", `<textarea data-a="text" rows="3">${esc(a.text || "")}</textarea>`)}</div>`;
    const read = () => { s.name = val("sg-name"); s.kind = val("sg-kind"); s.color = $("sg-color").value; s.actions = Array.from($("modal-card").querySelectorAll(".n-act")).map((r) => { const v = (k) => r.querySelector(`[data-a=${k}]`).value; return { kind: v("kind"), text: v("text") }; }); };
    const save = async (stages) => { await put(`/pipelines/${p.id}`, { name: p.name, stages }); closeModal(); navigate(); };
    const draw = () => {
      openSheet(i < 0 ? "Новый этап" : "Этап", esc(p.name), `${nFs(nIn("Название", "sg-name", s.name), nF2(nSel("Значение", "sg-kind", opts(STAGE, s.kind)), nFl("Цвет", `<input type="color" id="sg-color" value="${esc(s.color || "#8E6CC6")}" />`)))}
        <div><div class="n-hd"><span>Когда сделка сюда попала</span></div><div class="n-stack">${s.actions.map(act).join("")}${nBt("+ Действие", `id="sg-act"`, "g")}</div></div>
        ${nBt("Сохранить", `id="sg-go"`)}${i < 0 ? "" : `<button class="n-lnk" style="color:var(--red);align-self:center" id="sg-del">Удалить этап</button>`}`, "", true);
      $("sg-act").addEventListener("click", () => { read(); s.actions.push({ kind: "message", text: "" }); draw(); });
      $("modal-card").querySelectorAll("[data-rma]").forEach((b) => b.addEventListener("click", () => { read(); s.actions.splice(+b.dataset.rma, 1); draw(); }));
      $("modal-card").querySelectorAll("[data-a=kind]").forEach((x) => x.addEventListener("change", () => { read(); draw(); }));
      $("sg-go").addEventListener("click", (e) => busy(e.currentTarget, async () => { read(); if (!s.name) throw new Error("Введите название"); const l = p.stages.slice(); if (i < 0) { const at = l.findIndex((x) => x.kind !== "open"); l.splice(at < 0 ? l.length : at, 0, s); } else l[i] = s; await save(l); }));
      const dl = $("sg-del"); if (dl) dl.addEventListener("click", () => { if (confirm("Удалить этап?")) busy(dl, async () => save(p.stages.filter((_, k) => k !== i))); });
    };
    draw();
  }

  // ---- users ------------------------------------------------------------------------
  ROUTES.users = async () => {
    const seq = S.navSeq;
    S.users = await get("/users");
    if (stale(seq)) return;
    $("main").innerHTML = `<div class="gx nx narrow"><div class="n-bar">${nBack("#settings")}<h2 class="n-hideph">Сотрудники</h2></div>
      <div class="card n-list">${S.users.map((u) => nRow(nAv(u.name, "x"), esc(u.name), esc(u.email), `${u.active ? "" : nChip("закрыт", "dn")}<small>${u.role === "admin" ? "админ" : "менеджер"}</small>${chev}`, `data-edit="${u.id}"`, u.active ? "" : "off")).join("")}</div>${nBt("+ Добавить сотрудника", `id="u-add"`)}</div>`;
    $("u-add").addEventListener("click", () => userForm(null));
    onMain((e) => { const ed = e.target.closest("[data-edit]"); if (ed) userForm(S.users.find((u) => u.id === parseInt(ed.dataset.edit, 10))); });
  };
  function userForm(u) {
    u = u || { name: "", email: "", role: "manager" };
    const me = u.id === S.me.id;
    openSheet(u.id ? esc(u.name) : "Новый сотрудник", "", `${nFs(nIn("Имя", "uf-name", u.name), nIn("E-mail для входа", "uf-email", u.email, `type="email" autocapitalize="off"`), nFl(u.id ? "Новый пароль, если нужно сменить" : "Пароль", `<input id="uf-pass" type="password" autocomplete="new-password" />`),
        nSel("Доступ", "uf-role", `<option value="manager" ${u.role === "manager" ? "selected" : ""}>Менеджер, без настроек команды</option><option value="admin" ${u.role === "admin" ? "selected" : ""}>Администратор, всё</option>`, me ? "disabled" : ""))}
      ${nBt("Сохранить", `id="uf-go"`)}${u.id && !me ? nBt(u.active ? "Закрыть доступ" : "Открыть доступ", `id="uf-block"`, u.active ? "red" : "g") : ""}`, u.id ? nAv(u.name, "x") : "");
    $("uf-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { name: val("uf-name"), email: val("uf-email"), role: val("uf-role") };
      if ($("uf-pass").value) body.password = $("uf-pass").value;
      if (u.id) await patch(`/users/${u.id}`, body); else await post("/users", body);
      closeModal(); navigate();
    }));
    const bl = $("uf-block"); if (bl) bl.addEventListener("click", () => { if (u.active && !confirm(`Закрыть доступ: ${u.name}?`)) return; busy(bl, async () => { await patch(`/users/${u.id}`, { active: !u.active }); closeModal(); navigate(); }); });
  }

  // ---- booking hub: contacts, linked chats, quick message -------------------------
  async function openBooking(id, section) {
    let b;
    try { b = await get(`/bookings/${id}/card`); await loadStatuses(); } catch (err) { toast(err.message); return; }
    if (b.features) S.features = Object.assign({}, S.features, b.features);
    b.chats = b.chats || []; b.auto_log = b.auto_log || []; b.tasks = b.tasks || [];
    if (section === "docs") return bookingDocs(b);
    if (section === "tasks") return bookingTasks(b);
    if (section === "chats") return bookingChats(b);
    const n = b.nights || nights(b.checkin, b.checkout) || 0, t = todayIso(), h = b.history, cl = b.client;
    const done = b.tasks.filter((x) => x.status === "done").length, late = b.tasks.filter((x) => x.status === "open" && x.due && x.due < nowLocal()).length;
    const cands = !b.chats.length ? (b.chat_candidates || []) : [];
    const notConfirmed = b.chats.some((c) => !c.pinned);
    openSheet(esc(b.guest || "Гость"), `${dRange(b.checkin, b.checkout)} · ${plural(n, "ночь", "ночи", "ночей")}`, `
      <div class="n-chips">${payChip(b.pay)}${Number(b.debt) > 0 ? nChip("долг " + usd(b.debt), "dn") : ""}${b.checkin <= t && b.checkout > t ? nChip("живёт сейчас") : ""}${b.contact === "none" ? nChip("связи не было", "mid") : b.contact === "incoming" ? nChip("ждёт ответа", "mid") : ""}${cl && cl.status ? statusTag(cl.status) : ""}</div>
      ${nActs([["chat", "Чат", `id="bk-chat"`], ["phone", "Звонок", b.phone ? `href="tel:+${esc(b.phone)}"` : `id="bk-nophone"`, !b.phone], ["doc", "Документы", `id="bk-docs"`], ["pen", "Изменить", `id="bk-edit"`]])}
      ${kv([["Сумма", usd2(b.amount) + (b.pay === "prepaid" ? ` <small>внесено ${usd2(b.paid)}</small>` : "")], ["Заезд", esc((b.arrival_time || S.times[0]).slice(0, 5))], ["Выезд", esc((b.departure_time || S.times[1]).slice(0, 5))], ["Источник", esc(b.source || "—")], b.phone ? ["Телефон", `<a href="tel:+${esc(b.phone)}">+${esc(b.phone)}</a>`] : null])}
      ${b.notes ? `<div class="n-text">${esc(b.notes)}</div>` : ""}
      <div>${cl ? nOp("user", "", "Карточка гостя", h ? plural(h.visits, "визит", "визита", "визитов") + (h.upcoming ? ` · впереди ${h.upcoming}` : "") : "", `id="bk-client"`) : ""}
        ${cl ? nOp("quote", "gr", "Особенности гостя", cl.notes ? esc(cl.notes.slice(0, 80)) : "видны в чате и в карточке", `id="bk-notes"`) : ""}
        ${nOp("task", "or", "Задачи", b.tasks.length ? `${done} из ${b.tasks.length} сделано` : "нет", `id="bk-tasks"`, late ? nChip(`${late} просрочено`, "dn") + chev : undefined)}
        ${nOp("chat", "gr", "Привязанные чаты", b.chats.length ? esc([...new Set(b.chats.map((c) => c.channel_name))].join(", ")) : cands.length ? "есть похожие по имени" : "нет", `id="bk-chats"`, notConfirmed || cands.length ? nChip("проверьте", "mid") + chev : undefined)}
        ${nOp("deal", "sky", b.deal ? "Сделка" : "Создать сделку", b.deal ? esc(b.deal.title) : "", `id="bk-deal"`)}
        ${b.auto_log.length ? nOp("auto", "", "Автосообщения", `отправлено ${b.auto_log.filter((l) => l.status === "sent").length} из ${b.auto_log.length}`, `id="bk-auto"`) : ""}</div>`, nAp(b.apartment));
    const on = (x, fn) => { const el = $(x); if (el) el.addEventListener("click", (e) => fn(e.currentTarget)); };
    on("bk-chat", () => { if (b.chats.length) bookingWrite(b); else bookingChats(b); });
    on("bk-nophone", () => toast("У брони нет телефона — добавьте через «Изменить»"));
    on("bk-docs", () => bookingDocs(b)); on("bk-tasks", () => bookingTasks(b)); on("bk-chats", () => bookingChats(b)); on("bk-edit", () => bookingForm(b));
    on("bk-client", () => { closeModal(); location.hash = `#clients/${cl.id}`; });
    on("bk-deal", (el) => busy(el, async () => { await loadPipelines(); const d = b.deal || await post(`/bookings/${id}/deal`); openDeal(d.id); }));
    on("bk-auto", () => { subSheet(b, "Автосообщения", `<div>${b.auto_log.map((l) => nRow(nDot(l.status === "sent" ? "g" : l.status === "failed" ? "r" : ""), esc(l.rule_name), esc(l.error || "") || esc(dtShort(l.at)), l.error ? `<small>${esc(dtShort(l.at))}</small>` : "").replace('class="m"', 'class="m wrap"')).join("")}</div>`); });
    on("bk-notes", () => {
      subSheet(b, "Особенности гостя", `${nTa("Заметка", "bn-text", cl.notes || "", `rows="5" placeholder="Аллергия, поздний заезд, любит этаж повыше…"`)}<div class="n-note">Видны в чате и уходят в примечание брони в календаре.</div>${nBt("Сохранить", `id="bn-go"`)}`);
      on("bn-go", (el) => busy(el, async () => { const r = await put(`/clients/${cl.id}`, { name: cl.name, phone: cl.phone, email: cl.email, source: cl.source, fields: cl.fields, notes: $("bn-text").value, booking_id: b.id }); toast(r.rc_push ? "Сохранено · уходит в RealtyCalendar" : "Сохранено"); openBooking(id); }));
    });
  }
  // a sheet opened from the booking card: «‹» leads back to the card
  function subSheet(b, title, body) {
    openSheet(title, `${esc(b.apartment)} · ${esc(b.guest || "Гость")} · ${dRange(b.checkin, b.checkout)}`, body, `<button class="n-rb f back" id="bk-back" aria-label="Назад к брони">‹</button>`);
    $("bk-back").addEventListener("click", () => openBooking(b.id));
  }
  // write to the guest without leaving the booking: text or a template
  function bookingWrite(b) {
    subSheet(b, "Написать гостю", `${b.chats.length > 1 ? nSel("Куда", "bk-to", b.chats.map((c) => `<option value="${c.id}">${esc(c.channel_name)} · ${esc(c.title)}</option>`).join("")) : `<input type="hidden" id="bk-to" value="${b.chats[0].id}" />`}
      ${nTa("Сообщение", "bk-msg", "", `rows="5" placeholder="Текст"`)}${nSel("Готовый текст", "bk-tpl", `<option value="">не выбран</option>`)}
      ${nBts(nBt("Отправить", `id="bk-send"`), nBt("Открыть чат", `id="bk-open"`, "g"))}`);
    let list = [];
    get("/commands").then((l) => { list = l; if ($("bk-tpl")) $("bk-tpl").innerHTML += l.map((t) => `<option value="${t.id}">${esc(t.title)}</option>`).join(""); }).catch(() => {});
    $("bk-tpl").addEventListener("change", (e) => { const t = list.find((x) => String(x.id) === e.target.value); if (t) $("bk-msg").value = C.fillVars(t.text, { name: b.guest, apartment: b.apartment, checkin: b.checkin, checkout: b.checkout, arrival_time: b.arrival_time, departure_time: b.departure_time, nights: b.nights, amount: b.amount, debt: b.debt, paid: b.paid, phone: b.phone, times: S.times }); });
    $("bk-open").addEventListener("click", () => { const to = val("bk-to"); closeModal(); location.hash = `#messages/${to}`; });
    $("bk-send").addEventListener("click", (e) => { const text = $("bk-msg").value.trim(); if (!text) { toast("Введите текст"); return; } busy(e.currentTarget, async () => { await api(`/../inbox/chats/${val("bk-to")}/send`, { method: "POST", json: { text } }); toast("Отправлено"); openBooking(b.id); }); });
  }
  // chats of the booking: linked, similar by name, search, write first
  function bookingChats(b) {
    const cands = !b.chats.length ? (b.chat_candidates || []) : [], cl = b.client;
    const how = (c) => c.pinned ? "" : c.by === "name" ? "нашёлся по имени" : "нашёлся по номеру";
    const cand = (c) => nRow(nLogo(c.channel), esc(c.title), esc((c.last_text || c.channel_name || "").slice(0, 60)), `<span class="n-lnk">Привязать</span>`, `data-pin="${c.id}"`);
    subSheet(b, "Чаты гостя", `
      ${b.chats.length ? `<div>${b.chats.map((c) => `<div class="n-row">${nLogo(c.channel)}<span class="m" role="button" tabindex="0" data-chat="${c.id}"><b>${esc(c.title)}</b><small>${esc(c.channel_name)}${how(c) ? " · " + how(c) : ""}</small></span>${c.pinned ? `<button class="n-rb f" data-unlink="${c.id}" aria-label="Отвязать" title="Отвязать">${uic("no")}</button>` : `<button class="btn sm" data-pin="${c.id}">Подтвердить</button>`}</div>`).join("")}</div>` : ""}
      ${cands.length ? `<div><div class="n-hd"><span>Похожие по имени</span></div>${cands.map(cand).join("")}</div>` : ""}
      ${!b.chats.length && !cands.length ? `<div class="n-note">Чата с этим гостем пока нет.</div>` : ""}
      <div class="n-bar"><label class="n-q" style="background:#F5F5FA;max-width:none">${uic("search")}<input id="bk-find" type="search" placeholder="Найти чат: имя или номер" /></label></div><div id="bk-found"></div>
      ${b.phone ? `<div><div class="n-hd"><span>Написать первым</span></div>${nOp("chat", "gr", "WhatsApp", "+" + esc(b.phone), `data-new="wa"`)}${nOp("chat", "sky", "Telegram", "", `data-new="tg"`)}${cl && cl.email ? nOp("mail", "or", "Письмо", S.features.smtp === false ? "почта не подключена" : esc(cl.email), `data-new="mail"`) : ""}</div>` : ""}`);
    let tm, turn = 0;
    $("bk-find").addEventListener("input", (e) => { clearTimeout(tm); const q = e.target.value.trim(), my = ++turn; tm = setTimeout(async () => { if (!q) { $("bk-found").innerHTML = ""; return; } let l; try { l = await get(`/chats/search?q=${encodeURIComponent(q)}`); } catch (err) { toast(err.message); return; } if (my !== turn || !$("bk-found")) return; l = l.filter((c) => !b.chats.some((x) => x.pinned && x.id === c.id)); $("bk-found").innerHTML = l.length ? l.map(cand).join("") : nEmpty("Не найдено"); }, 300); });
    // assigned, not added: re-opening the sheet must not stack handlers
    $("modal-card").onclick = (e) => {
      const pin = e.target.closest("[data-pin]"); if (pin) { busy(pin, async () => { await post(`/bookings/${b.id}/chats`, { chat_id: parseInt(pin.dataset.pin, 10) }); toast("Чат привязан"); openBooking(b.id, "chats"); }); return; }
      const un = e.target.closest("[data-unlink]"); if (un) { busy(un, async () => { await del(`/bookings/${b.id}/chats/${un.dataset.unlink}`); openBooking(b.id, "chats"); }); return; }
      const c = e.target.closest("[data-chat]"); if (c) { closeModal(); location.hash = `#messages/${c.dataset.chat}`; return; }
      const nw = e.target.closest("[data-new]"); if (!nw) return;
      if (!cl) { toast("У брони нет карточки гостя"); return; }
      if (nw.dataset.new === "mail") emailForm({ to: cl.email, booking_id: b.id, client_id: cl.id, subject: `Nova Home · ${b.apartment} · ${dShort(b.checkin)}–${dShort(b.checkout)}`, text: "", after: () => openBooking(b.id) }); else openClientChat(cl.id, nw.dataset.new);
    };
  }

  // documents for a booking: download as PDF (one tap) or send into the guest's chat
  function downloadUrl(url, name) {
    const a = document.createElement("a"); a.href = url; a.download = name || ""; a.rel = "noopener";
    document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 1000);
  }
  async function downloadDoc(bid, kind, lang) {
    const d = await post(`/bookings/${bid}/documents/pdf`, { kind, lang });
    downloadUrl(`${d.url}?dl=1`, `${d.number}.pdf`);
    return d;
  }
  // receipt / confirmation / invoice: mark what is needed, then into the chat, as a file or by e-mail
  const DOCS = [["receipt", "Квитанция об оплате", "на оплаченную сумму"], ["confirmation", "Подтверждение брони", ""], ["invoice", "Счёт на оплату", "на остаток"]];
  async function bookingDocs(b) {
    const chats = [...(b.chats || []), ...(b.chat_candidates || []).filter((c) => !(b.chats || []).some((x) => x.id === c.id)).map((c) => Object.assign({}, c, { pinned: false }))];
    let list = [];
    try { list = await get(`/bookings/${b.id}/documents`); } catch (e) { list = []; }
    const auto = /[a-z]/i.test(b.guest || "") && !/[а-яё]/i.test(b.guest || "") ? "en" : "ru";
    const want = S.cache.docKinds || ["receipt", "confirmation"];
    let lang = S.cache.docLang && S.cache.docLangBk === b.id ? S.cache.docLang : auto;
    subSheet(b, "Документы", `
      <div>${DOCS.map(([k, t, s]) => `<label class="n-row"><input type="checkbox" class="n-ckb" value="${k}" ${want.includes(k) ? "checked" : ""} /><span class="m"><b>${t}</b>${s ? `<small>${s}</small>` : ""}</span><button type="button" class="n-rb f" data-dl="${k}" aria-label="Скачать PDF" title="Скачать PDF">${uic("down")}</button></label>`).join("")}</div>
      ${nSeg([["ru", "На русском"], ["en", "На английском"]], lang, "l", 1, "sd-lang")}
      ${chats.length ? nSel("Чат гостя", "sd-chat", chats.map((c) => `<option value="${c.id}">${esc(c.channel_name || c.channel)} · ${esc(c.title)}${c.pinned ? "" : " (найден по имени)"}</option>`).join("")) : ""}
      ${nBts(chats.length ? nBt("Отправить в чат", `id="sd-go"`) : "", nBt("Скачать", `id="sd-dl"`, chats.length ? "g" : ""))}
      ${list.length ? `<div><div class="n-hd"><span>Уже сделаны</span></div>${list.map((d) => nRow("", `${esc(d.title)} ${esc(d.number)}`, `${usd2(d.amount)} · ${esc(dtShort(d.created_at))} · ${esc((d.lang || "ru").toUpperCase())}`, `<span class="n-ch">•••</span>`, `data-doc="${d.id}"`)).join("")}</div>` : ""}`);
    const kinds = () => Array.from($("modal-card").querySelectorAll("input.n-ckb:checked")).map((x) => x.value);
    $("sd-lang").addEventListener("click", (e) => { const t = e.target.closest("[data-l]"); if (!t) return; lang = S.cache.docLang = t.dataset.l; S.cache.docLangBk = b.id; $("sd-lang").querySelectorAll("button").forEach((x) => x.classList.toggle("is-on", x === t)); });
    $("modal-card").querySelectorAll("[data-dl]").forEach((btn) => btn.addEventListener("click", (e) => { e.preventDefault(); busy(btn, async () => { await downloadDoc(b.id, btn.dataset.dl, lang); toast("PDF скачивается"); }); }));
    $("sd-dl").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const ks = kinds();
      if (!ks.length) { toast("Отметьте документы"); return; }
      for (const k of ks) { await downloadDoc(b.id, k, lang); await new Promise((r) => setTimeout(r, 600)); }
      toast(ks.length > 1 ? `Скачивается ${ks.length} PDF` : "PDF скачивается");
    }));
    if ($("sd-go")) $("sd-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const ks = kinds();
      if (!ks.length) { toast("Отметьте документы"); return; }
      const r = await post(`/bookings/${b.id}/documents/send`, { chat_id: parseInt(val("sd-chat"), 10), kinds: ks, lang });
      closeModal();
      toast(r.sent.length ? `Отправлено в ${r.chat}: ${r.sent.map((x) => x.title).join(", ")}` + (r.errors.length ? ` · не ушло: ${r.errors.join("; ")}` : "") : (r.errors.join("; ") || "Не отправлено"));
    }));
    $("modal-card").querySelectorAll("[data-doc]").forEach((x) => x.addEventListener("click", () => {
      const d = list.find((y) => y.id === parseInt(x.dataset.doc, 10)), hi = (b.guest || "").split(" ")[0];
      menu(`${esc(d.title)} ${esc(d.number)}`, esc(b.guest || ""), [
        { ic: "doc", t: "Открыть", fn: () => window.open(d.url, "_blank") }, { ic: "down", c: "sky", t: "Скачать PDF", fn: () => downloadUrl(`${d.url}?dl=1`, `${d.number}.pdf`) },
        { ic: "mail", c: "or", t: "Отправить письмом", s: S.features.smtp === false ? "почта не подключена" : "", fn: () => emailForm({ to: (b.client && b.client.email) || d.data.email || "", booking_id: b.id, client_id: b.client ? b.client.id : null, doc: d, subject: `${d.title} ${d.number} · Nova Home`, text: `${hi ? hi + ", " : ""}${d.lang === "en" ? "hello!\n\nPlease find attached: " : "здравствуйте!\n\nВо вложении: "}${d.title} ${d.number}.\n${b.apartment} · ${dShort(b.checkin)} – ${dShort(b.checkout)}\n\n${d.lang === "en" ? "Best regards,\nNova Home" : "С уважением,\nNova Home"}`, after: () => openBooking(b.id, "docs") }) },
        { ic: "trash", red: 1, t: "Удалить", r: "", fn: async () => { if (!confirm("Удалить документ?")) return; try { await del(`/documents/${d.id}`); } catch (err) { toast(err.message); } openBooking(b.id, "docs"); } }]);
    }));
  }

  // ---- «приедет в …» from the dashboard / booking card ---------------------------------
  function etaModal(bid, eta, note) {
    const presets = ["12:00", "14:00", "15:00", "16:00", "18:00", "20:00", "22:00", "00:00"];
    openSheet("Во сколько приедет", "для утреннего списка уборок", `
      <div class="n-vars" style="display:grid;grid-template-columns:repeat(4,1fr)">${presets.map((t) => `<button data-eta="${t}" class="${eta === t ? "on" : ""}" style="padding:12px 0;font-size:15px">${t}</button>`).join("")}</div>
      ${nF2(nFl("Другое время", `<input id="eta-time" type="time" value="${esc(eta && /^\d\d:\d\d$/.test(eta) ? eta : "")}" />`), nIn("Комментарий", "eta-note", note || "", `placeholder="рейс 19:40" maxlength="120"`))}
      ${nBts(nBt("Сохранить", `id="eta-save"`), eta || note ? nBt("Убрать", `id="eta-clear"`, "g") : "")}`);
    let saving = false; // one tap — one save, whichever of the buttons was pressed
    const save = (btn, t, n) => { if (saving) return; saving = true; busy(btn, async () => { await post(`/bookings/${bid}/eta`, { eta: t, note: n }); closeModal(); toast(t ? `Приедет в ${t}` : "Пометка убрана"); navigate(); }).then(() => { saving = false; }); };
    $("modal-card").onclick = (e) => {
      const pr = e.target.closest("[data-eta]");
      if (pr) save(pr, pr.dataset.eta, val("eta-note"));
      else if (e.target.id === "eta-save") save(e.target, val("eta-time"), val("eta-note"));
      else if (e.target.id === "eta-clear") save(e.target, "", "");
    };
  }

  // tasks of the booking: a list with round marks, the checklist and one's own task
  function bookingTasks(b) {
    const list = b.tasks || [], now = nowLocal();
    const open = list.filter((t) => t.status === "open"), done = list.filter((t) => t.status === "done");
    const row = (t) => nRow(`<button class="n-ck ${t.status === "done" ? "on" : ""}" data-tdone="${t.id}" aria-label="Готово">${gi("ok")}</button>`, esc(t.title), [t.is_message ? "сообщение гостю" : "", t.auto_status && t.status === "open" ? "не отправлено" : "", esc(t.assignee_name || "")].filter(Boolean).join(" · "), t.due ? nChip(esc(dtShort(t.due)), t.status === "open" && t.due < now ? "dn" : "") : "", "", t.status === "done" ? "done" : "").replace('<span class="m">', `<span class="m" role="button" tabindex="0" data-tedit="${t.id}">`);
    subSheet(b, "Задачи по брони", `${list.length ? `<div class="gx-line" style="height:10px;border-radius:6px"><i style="width:${Math.round(100 * done.length / list.length)}%"></i></div><div>${open.map(row).join("")}${done.map(row).join("")}</div>` : nEmpty("Задач пока нет")}
      ${nBts(nBt("+ Задача", `id="bkt-add"`), nBt(b.checklist_done ? "Дополнить чек-лист" : "Чек-лист", `id="bkt-checklist"`, "g"))}`);
    const again = () => openBooking(b.id, "tasks");
    $("bkt-add").addEventListener("click", () => taskForm({ title: "", booking_id: b.id, client_id: b.client ? b.client.id : null, due: b.checkin >= todayIso() ? `${b.checkin}T10:00` : null, booking: { label: `${b.apartment} · ${b.guest || "Гость"}` } }, again));
    $("bkt-checklist").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post(`/bookings/${b.id}/checklist`, {}); toast(r.created ? `Создано задач: ${r.created}` : "Все задачи чек-листа уже есть"); again(); }));
    $("modal-card").onclick = async (e) => {
      const dn = e.target.closest("[data-tdone]"); if (dn) { const was = dn.classList.contains("on"); dn.classList.toggle("on", !was); try { await patch(`/tasks/${dn.dataset.tdone}`, { status: was ? "open" : "done" }); } catch (err) { toast(err.message); } again(); return; }
      const ed = e.target.closest("[data-tedit]"); if (!ed) return;
      const t = list.find((x) => x.id === parseInt(ed.dataset.tedit, 10)), noChat = !(b.chats || []).length;
      menu(esc(t.title), t.due ? esc(dtShort(t.due)) : "", [
        t.is_message && t.status === "open" && { ic: "chat", c: "gr", t: "Отправить сейчас", s: noChat ? "сначала привяжите чат" : esc((t.auto_text || "").slice(0, 90)), fn: async () => { if (noChat) { bookingChats(b); return; } try { const r = await post(`/tasks/${t.id}/send`); toast(r.status === "sent" ? `Отправлено: ${r.chat}` : `Не отправлено: ${r.error}`); } catch (err) { toast(err.message); } again(); } },
        { ic: "pen", t: "Изменить", s: t.auto_status && t.status === "open" ? esc(t.auto_status.replace(/^(skipped|failed):/, "не отправлено: ")) : "", fn: () => taskForm(t, again) },
        { ic: "trash", red: 1, t: "Удалить", r: "", fn: async () => { if (!confirm("Удалить задачу?")) return; try { await del(`/tasks/${t.id}`); } catch (err) { toast(err.message); } again(); } }]);
    };
  }

  function bookingForm(b) {
    subSheet(b, "Изменить бронь", nFs(
      nF2(nIn("Гость", "be-guest", b.guest || ""), nFl("Телефон", `<input id="be-phone" type="tel" value="${b.phone ? "+" + esc(b.phone) : ""}" />`)),
      nF2(nFl("Заезд", `<input id="be-in" type="date" value="${esc(b.checkin)}" />`), nFl("Выезд", `<input id="be-out" type="date" value="${esc(b.checkout)}" />`)),
      nF2(nIn("Время заезда", "be-at", b.arrival_time || "", `placeholder="${esc(S.times[0])}"`), nIn("Время выезда", "be-dt", b.departure_time || "", `placeholder="${esc(S.times[1])}"`)),
      nSel("Оплата", "be-status", [["booked", "Не оплачена"], ["prepaid", "Предоплата внесена"], ["paid", "Оплачено"], ["confirmed", "Подтверждена"], ["not_confirmed", "Не подтверждена"]].map(([k, v]) => `<option value="${k}" ${b.status === k ? "selected" : ""}>${v}</option>`).join("")),
      nF2(nIn("Сумма, $", "be-amt", b.amount ?? "", `type="number" step="any" inputmode="decimal"`), nIn("Предоплата, $", "be-prep", b.prepayment ?? "", `type="number" step="any" inputmode="decimal"`)),
      nTa("Заметка", "be-notes", b.notes || "")) + nBt("Сохранить в календарь", `id="be-go"`));
    $("be-go").addEventListener("click", (e) => {
      const btn = e.currentTarget;
      const cur = { guest: b.guest || "", phone: b.phone || "", checkin: b.checkin, checkout: b.checkout, amount: b.amount == null ? "" : String(b.amount), arrival_time: b.arrival_time || "", departure_time: b.departure_time || "", notes: b.notes || "", status: b.status || "", prepayment: b.prepayment == null ? "" : String(b.prepayment) };
      const now = { guest: val("be-guest"), phone: val("be-phone").replace(/\D/g, ""), checkin: val("be-in"), checkout: val("be-out"), amount: val("be-amt"), arrival_time: val("be-at"), departure_time: val("be-dt"), notes: val("be-notes"), status: val("be-status"), prepayment: val("be-prep") };
      const changes = {};
      Object.keys(now).forEach((k) => { if (String(now[k]) !== String(cur[k])) changes[k] = now[k]; });
      if (!Object.keys(changes).length) { toast("Ничего не изменилось"); return; }
      busy(btn, async () => {
        btn.textContent = "Отправляю в RealtyCalendar…";
        try { await patch(`/bookings/${b.id}`, changes); } finally { btn.textContent = "Сохранить в календарь"; }
        toast("Календарь обновлён"); closeModal(); if (S.route === "bookings") navigate();
        openBooking(b.id); // back to the booking card the form was opened from
      });
    });
  }

  // ---- auto-message rules ------------------------------------------------------------
  const CHANNEL_NAMES = { auto: "любой доступный", wa: "WhatsApp (QR)", wac: "WhatsApp Cloud API", tg: "Telegram-аккаунт", tgbot: "Telegram-бот", ig: "Instagram", fb: "Facebook" };
  // ---- analytics: bookings & revenue (from the chessboard), managers, debts ---------------
  ROUTES.revenue = () => { location.replace("#analytics"); };
  ROUTES.debts = () => { location.replace("#analytics/debts"); };
  // ---- E-mehmon registration (v145) --------------------------------------------
  // E-mehmon does not take past dates, so everything here is about «today»; lists are grouped by the owner whose ЭЦП must be used
  ROUTES.reg = async (tab) => {
    tab = tab === "soon" || tab === "done" ? tab : "";
    const seq = S.navSeq;
    const d = await get("/mehmon");
    if (stale(seq)) return;
    S.reg = d;
    const admin = S.me.role === "admin", it = d.items, own = d.setup.owners;
    const ends = (x) => x.short && x.reg_until <= todayIso(), now = it.filter((x) => x.arrived && (x.stage === "ready" || ends(x))), ask = it.filter((x) => x.arrived && x.stage === "wait" && !x.short), chk = it.filter((x) => x.stage === "check");
    const soon = it.filter((x) => (!x.arrived && x.stage !== "none" && x.stage !== "check") || (x.short && !now.includes(x))), done = it.filter((x) => x.arrived && x.stage === "done" && !x.short), none = it.filter((x) => x.stage === "none");
    const noOwner = Object.values(d.setup.apts).filter((a) => !a.owner).length;
    // one login = one owner: whoever sits down with a key does all of that owner's guests in a row
    const byOwner = [...own.map((o) => [o, now.filter((x) => x.owner === o.id)]), [null, now.filter((x) => !x.owner)]].filter((p) => p[1].length);
    const group = (t, l) => l.length ? `${t ? `<div class="n-hd"><span>${t}</span></div>` : ""}<div class="rg-list">${l.map(regCard).join("")}</div>` : "";
    const tabs = [["", "Сегодня", chk.length + ask.length + now.length], ["soon", "Скоро", soon.length], ["done", "Готово", done.length + none.length]];
    const blank = (t) => `<div class="card">${nEmpty(t)}</div>`;
    const body = tab === "soon" ? group("", soon) || blank("В ближайшие дни заездов нет")
      : tab === "done" ? group("Оформлены", done) + group("Регистрация не нужна", none) || blank("Пока никого")
        : group("Прислал гость, проверьте", chk) + group("Нужен паспорт", ask) + byOwner.map(([o, l]) => group(o ? `Ключ: ${esc(o.name)}${regKey(o)}` : "Не указан владелец квартиры", l)).join("") || blank("На сегодня все гости оформлены");
    $("main").innerHTML = `<div class="gx nx"><div class="n-bar"><div class="n-pills eq" style="flex:1;max-width:520px">${tabs.map(([k, t, n]) => `<button data-rt="${k}" class="${tab === k ? "is-on" : ""}">${t}${n ? `<i>${n}</i>` : ""}</button>`).join("")}</div><span class="grow n-hideph"></span>${nRb("rg-menu", "more", "Ещё")}</div>
      ${admin && noOwner && !tab ? `<div class="card n-list">${nOp("lock", "or", "Укажите владельцев квартир", `осталось ${noOwner}`, `id="rg-setup2"`)}</div>` : ""}
      ${body}</div>`;
    onMain(regClick);
    $("main").querySelectorAll("[data-photo]").forEach((i) => { i.onchange = () => regPhoto(+i.dataset.photo, i); });
  };
  function regKey(o) {
    if (!o.key_until) return "";
    const n = Math.round((new Date(o.key_until + "T00:00") - new Date(todayIso() + "T00:00")) / 86400000);
    return n > 30 ? "" : ` · <em>${n < 0 ? "ключ просрочен" : "ключ до " + dShort(o.key_until)}</em>`;
  }
  const regCountry = (c) => { try { return new Intl.DisplayNames(["ru"], { type: "region" }).of(S.reg.iso[c]) || c; } catch (e) { return c || ""; } };
  function regCard(x) {
    const people = x.guests, over = x.over > 0, seats = x.taken + x.people;
    let st;
    if (x.stage === "none") st = nChip("не нужна");
    else if (x.short) st = nChip(`до ${dShort(x.reg_until)}`, "dn");
    else if (x.stage === "done") st = nChip(`до ${dShort(x.reg_until)}`, "up");
    else if (x.stage === "check") st = nChip("проверьте", "mid");
    else if (!x.arrived) st = x.stage === "ready" ? nChip("паспорт есть", "up") : nChip("заезд " + dShort(x.checkin));
    else st = x.gap ? nChip(`${plural(x.gap, "ночь", "ночи", "ночей")} без`, "dn") : nChip("заезд сегодня", "mid");
    const note = [dRange(x.checkin, x.checkout), x.short ? "бронь продлена" : x.stage === "ready" && x.arrived ? `${x.gap ? "с сегодня " : ""}${x.days} дн.` : x.stage === "wait" && x.sent_at ? "ссылка отправлена" : "", x.stage !== "none" && (people.length || x.taken) ? `${seats} из ${x.limit} чел.` : ""].filter(Boolean).join(" · ");
    return `<article class="card rg-card ${over ? "is-over" : ""}">
      <div class="rg-h">${nAp(x.apartment)}<div class="m"><b>${esc(x.guest)}</b><small class="${over ? "bad" : ""}">${note}</small></div>${st}<button class="rg-dots" data-more="${x.id}" aria-label="Ещё, ${esc(x.apartment)}">${uic("more")}</button></div>
      ${over ? `<div class="rg-over">Больше ${x.limit} чел. здесь не оформить. Лишних: ${x.over}</div>` : ""}
      ${people.length ? `<div class="rg-people">${people.map((g) => `<button data-guest="${g.id}"><i class="${g.status === "done" ? "ok" : g.over ? "no" : ""}">${g.status === "done" ? "✓" : g.over ? "!" : ""}</i><b>${esc(g.name || "Гость")}</b><small>${g.kind === "child" ? "ребёнок" : esc(regCountry(g.citizenship))}</small></button>`).join("")}</div>` : ""}
      ${x.stage === "wait" ? `<div class="rg-act">${regCam(x.id, `${gi("cam")}Снять паспорт`, "n-bt")}${regUp(x.id, `${gi("up")}<span>Загрузить паспорт</span>`, "n-bt g rg-round")}</div>` : x.stage === "check" ? `<div class="rg-act">${nBt("Проверить паспорт", `data-guest="${people.find((g) => g.status === "check").id}"`)}</div>` : ""}
    </article>`;
  }
  // phone: camera at once + an old photo or scan from the device; a computer has only the second one (crm.css hides .rg-cam)
  const regUp = (bid, text, cls) => `<label class="rg-up ${cls}" title="Загрузить паспорт">${text}<input type="file" accept="image/*,.heic,.heif,application/pdf" data-photo="${bid}" hidden></label>`;
  const regCam = (bid, text, cls) => `<label class="rg-cam ${cls}">${text}<input type="file" accept="image/*" capture="environment" data-photo="${bid}" hidden></label>`;
  function regClick(e) {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.rt != null) { location.hash = `#reg${b.dataset.rt ? "/" + b.dataset.rt : ""}`; return; }
    if (b.id === "rg-setup2") return regSetup();
    if (b.id === "rg-menu") return menu("Регистрация", "", [S.me.role === "admin" && { ic: "home", c: "or", t: "Квартиры и владельцы", s: "чья ЭЦП, сколько людей", fn: regSetup }, { ic: "plug", t: "Расширение для Chrome", s: "само заполняет E-mehmon", fn: regExt }, { ic: "go", c: "sky", t: "Открыть E-mehmon", fn: () => window.open(S.reg.site, "_blank", "noopener") }]);
    if (b.dataset.guest) return busy(b, () => regGuest(+b.dataset.guest));
    if (b.dataset.more) return regMore(S.reg.items.find((x) => x.id === +b.dataset.more));
  }
  async function regAsk(bid) {
    const d = await post(`/mehmon/${bid}/invite`);
    let chat = d.chats[0] && d.chats[0].id;
    openSheet("Запросить паспорт", "гость сфотографирует его сам", `
      ${d.chats.length > 1 ? `<div class="rg-chats">${d.chats.map((c, i) => `<label><input type="radio" name="rg-c" value="${c.id}" ${i ? "" : "checked"}/> ${esc(c.title || "Чат")} · ${esc(c.channel_name || c.channel)}</label>`).join("")}</div>` : d.chats.length ? kv([["Чат", `${esc(d.chats[0].title || "Гость")} · ${esc(d.chats[0].channel_name || d.chats[0].channel)}`]]) : `<div class="rg-over">К брони не привязан чат. Скопируйте текст и отправьте сами.</div>`}
      ${nSeg([["ru", "Русский"], ["en", "English"]], d.lang === "ru" ? "ru" : "en", "l", 1)}
      ${nTa("Сообщение", "rg-text", d.texts[d.lang] || d.texts.en, `rows="7"`)}
      ${nBts(chat ? nBt("Отправить", `id="rg-send"`) : "", nBt("Скопировать", `id="rg-copy"`, chat ? "g" : ""))}`);
    $("modal-card").onclick = async (e) => {
      if (e.target.closest("[data-close]")) return closeModal();
      const l = e.target.closest("[data-l]");
      if (l) { $("rg-text").value = d.texts[l.dataset.l]; $("modal-card").querySelectorAll("[data-l]").forEach((x) => x.classList.toggle("is-on", x === l)); return; }
      if (e.target.closest("#rg-copy")) { try { await navigator.clipboard.writeText($("rg-text").value); toast("Скопировано"); } catch (x) { $("rg-text").select(); } return; }
      const s = e.target.closest("#rg-send");
      if (s) busy(s, async () => { const r = $("modal-card").querySelector("[name=rg-c]:checked"); await post(`/mehmon/${bid}/send`, { chat_id: r ? +r.value : chat, text: $("rg-text").value }); closeModal(); toast("Отправлено"); navigate(); });
    };
  }
  async function regPhoto(bid, input) {
    const f = input.files[0]; input.value = ""; if (!f) return;
    const url = URL.createObjectURL(f);
    openSheet("Читаю паспорт…", "несколько секунд", `<div class="rg-photo"><img src="${url}" alt="" id="rg-prev"></div>`);
    $("rg-prev").onerror = (e) => { e.target.parentElement.hidden = true; }; // PDF and HEIC have no preview in the browser
    try {
      const r = await fetch(`${API}/mehmon/${bid}/photo`, { method: "POST", body: await window.NHshrink(f), credentials: "same-origin" }), d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || "Ошибка " + r.status);
      regForm(bid, Object.assign({ id: d.id, has_photo: true, warn: d.warn, kind: "adult", status: "draft", short: d.ok, note: d.ok ? d.note && `Прочитано без ИИ: ${d.note}.` : d.error === "not_document" ? "На фото не видно страницы паспорта. Снимите её целиком." : `Не прочиталось${d.note ? ": " + d.note : ""}. Снимите ровнее и ближе или впишите данные.` }, d.fields));
    } catch (err) { closeModal(); toast(err.message); } finally { URL.revokeObjectURL(url); }
  }
  const regBind = () => $("modal-card").querySelectorAll("[data-photo]").forEach((i) => { i.onchange = () => regPhoto(+i.dataset.photo, i); });
  // saved: the only question left is whether somebody else lives there
  async function regNext(bid) {
    const d = await get("/mehmon"), x = d.items.find((i) => i.id === bid); S.reg = d;
    if (!x) return closeModal();
    openSheet("Паспорт сохранён", `${esc(x.apartment)}: ${x.taken + x.people} из ${x.limit} чел.`, `${x.over ? `<div class="rg-over">Больше ${x.limit} чел. здесь не оформить. Лишних: ${x.over}</div>` : ""}
      <div>${regCam(bid, `${nIc("cam")}<span class="m">Снять ещё один паспорт</span>`, "n-op")}${regUp(bid, `${nIc("up", "sky")}<span class="m">Загрузить ещё один</span>`, "n-op")}${nOp("user", "gr", "Ребёнок без паспорта", "", "data-kid")}</div>${nBt("Готово", "data-close")}`);
    regBind();
    $("modal-card").onclick = (e) => { if (e.target.closest("[data-kid]")) regForm(bid, { kind: "child", warn: {} }); };
  }
  function regMore(x) {
    const row = (m, ic, c, t) => nOp(ic, c, t, "", `data-m="${m}"`, "");
    openSheet(esc(x.guest), dRange(x.checkin, x.checkout), `<div>${regCam(x.id, `${nIc("cam")}<span class="m">Снять паспорт</span>`, "n-op")}${regUp(x.id, `${nIc("up", "sky")}<span class="m">Загрузить паспорт</span>`, "n-op")}${row("hand", "pen", "or", "Вписать данные")}${row("child", "user", "gr", "Ребёнок без паспорта")}${S.reg.guest_link ? row("ask", "link", "", "Ссылка для гостя, тест") : ""}${row("booking", "cal", "sky", "Открыть бронь")}${x.stage === "none" ? row("need", "ok", "gr", "Регистрация нужна") : row("none", "no", "re", "Регистрация не нужна")}</div>`, nAp(x.apartment));
    regBind();
    $("modal-card").onclick = (e) => {
      if (e.target.closest("[data-close]")) return closeModal();
      const b = e.target.closest("[data-m]"); if (!b) return;
      const m = b.dataset.m;
      if (m === "hand" || m === "child") return regForm(x.id, { kind: m === "child" ? "child" : "adult", warn: {} });
      if (m === "ask") return busy(b, () => regAsk(x.id));
      if (m === "booking") { closeModal(); return openBooking(x.id); }
      busy(b, async () => { await post(`/mehmon/${x.id}/state`, { state: m === "none" ? "none" : "" }); closeModal(); navigate(); });
    };
  }
  async function regGuest(id) { const g = await get(`/mehmon/guests/${id}`); regForm(g.booking_id, g); }
  function regForm(bid, g) {
    const child = g.kind === "child", ro = g.status === "done", w = g.warn || {}, draft = g.status === "draft";
    const dmy = (s) => /^\d{4}-/.test(s || "") ? s.split("-").reverse().join(".") : s || "";
    const f = (k, t, v, extra) => g.short && !w[k] ? `<div class="rg-row"><span>${t}</span><b>${esc(v || "—")}</b><input type="hidden" id="rf-${k}" value="${esc(v || "")}"></div>` : `<div class="${w[k] ? "rg-look" : ""}"><label class="n-fl"><small>${t}</small><input id="rf-${k}" value="${esc(v || "")}" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next" ${extra || 'inputmode="email" autocapitalize="characters"'} ${/^(birth|issued|expiry)$/.test(k) ? "data-dmy" : ""} ${ro ? "disabled" : ""}></label>${w[k] ? `<small>${esc(w[k])}</small>` : ""}</div>`;
    const cs = Object.keys(S.reg.iso).map((c) => [c, regCountry(c)]).sort((a, b) => a[1].localeCompare(b[1], "ru"));
    openSheet(child ? "Ребёнок" : ro ? "Гость оформлен" : g.short ? "Сверьте с паспортом" : "Паспорт гостя", "", `
      ${g.has_photo ? `<a class="rg-photo" href="${API}/mehmon/guests/${g.id}/photo" target="_blank" rel="noopener"><img src="${API}/mehmon/guests/${g.id}/photo" alt="Фото паспорта"></a>` : ""}
      ${g.note ? `<p class="rg-note">${esc(g.note)}</p>` : ""}
      <div class="rg-form ${g.short ? "is-short" : ""}">${f("surname", "Фамилия", g.surname)}${f("given", "Имя", g.given)}${f("birth", "Дата рождения", dmy(g.birth), 'inputmode="numeric" placeholder="ДД.ММ.ГГГГ"')}
        ${g.short && !w.sex ? f("sex", "Пол", g.sex).replace(`<b>${g.sex}</b>`, `<b>${g.sex === "M" ? "Мужской" : "Женский"}</b>`) : `<div><label class="n-fl"><small>Пол</small><select id="rf-sex" ${ro ? "disabled" : ""}><option value="">Выберите</option><option value="M" ${g.sex === "M" ? "selected" : ""}>Мужской</option><option value="F" ${g.sex === "F" ? "selected" : ""}>Женский</option></select></label></div>`}
        ${child ? f("patronymic", "Отчество", g.patronymic) : `${g.short && !w.citizenship ? `<div class="rg-row"><span>Гражданство</span><b>${esc(regCountry(g.citizenship))}</b><input type="hidden" id="rf-citizenship" value="${esc(g.citizenship)}"></div>` : `<div><label class="n-fl"><small>Гражданство</small><select id="rf-citizenship" ${ro ? "disabled" : ""}><option value="">Выберите</option>${cs.map(([c, n]) => `<option value="${c}" ${c === g.citizenship ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label></div>`}
        ${f("number", "Серия и номер", g.number)}${f("issued", "Дата выдачи", dmy(g.issued), 'inputmode="numeric" placeholder="ДД.ММ.ГГГГ"')}${f("expiry", "Действует до", dmy(g.expiry), 'inputmode="numeric" placeholder="ДД.ММ.ГГГГ"')}${g.short ? "" : f("patronymic", "Отчество", g.patronymic)}`}</div>
      ${ro ? `<p class="muted" style="margin-top:12px">Оформлен ${g.reg_from ? "с " + dLong(g.reg_from) : ""}${g.reg_until ? " по " + dLong(g.reg_until) : ""}${g.listok ? ", листок " + esc(g.listok) : ""}. ${esc(g.done_by || "")}</p>` : ""}
      ${g.id && g.status === "ready" ? `<div class="rg-pair"><button id="rf-done">Уже оформлен</button><button class="bad" id="rf-del">Удалить</button></div>` : g.status === "check" ? `<div class="rg-pair one"><button class="bad" id="rf-del">Удалить</button></div>` : draft ? `<div class="rg-pair ${g.short ? "" : "one"}">${g.short ? `<button id="rf-edit">Исправить</button>` : ""}${regUp(bid, "Другое фото", "")}</div>` : ""}
      ${ro ? nBt("Снять отметку", `id="rf-undo"`, "g") : nBt(g.short || g.status === "check" ? "Всё верно" : "Сохранить", `id="rf-save"`)}`, "", true);
    const fin = () => { closeModal(); navigate(); };
    const fields = [...$("modal-card").querySelectorAll(".rg-form .n-fl > input")];
    fields.forEach((i, n) => {
      i.onkeydown = (e) => { if (e.key !== "Enter") return; e.preventDefault(); const next = fields.slice(n + 1).find((x) => !x.value); next ? next.focus() : i.blur(); };
      if ("dmy" in i.dataset) i.oninput = (e) => {  // digits only on the keyboard: the dots come by themselves
        if (e.inputType && e.inputType.startsWith("delete")) return;
        const d = i.value.replace(/\D/g, "").slice(0, 8); i.value = [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join(".") + (d.length === 2 || d.length === 4 ? "." : "");
      };
    });
    if (draft) $("modal-card").querySelector("[data-photo]").onchange = (e) => { const i = e.target; if (i.files[0]) del(`/mehmon/guests/${g.id}`).catch(() => {}); regPhoto(bid, i); };
    $("modal-card").onclick = (e) => {
      if (e.target.closest("[data-close]")) { if (draft) del(`/mehmon/guests/${g.id}`).catch(() => {}); return closeModal(); }
      const b = e.target.closest("button"); if (!b) return;
      if (b.id === "rf-edit") return regForm(bid, Object.assign({}, g, { short: false }));
      if (b.id === "rf-save") return busy(b, async () => {
        const body = { kind: g.kind || "adult" };
        ["surname", "given", "patronymic", "birth", "sex", "citizenship", "number", "issued", "expiry"].forEach((k) => { body[k] = $("rf-" + k) ? $("rf-" + k).value.trim() : ""; });
        await (g.id ? put(`/mehmon/guests/${g.id}`, body) : post(`/mehmon/${bid}/guests`, body)); if (g.id && !draft) return fin(); navigate(); await regNext(bid);
      });
      if (b.id === "rf-done" || b.id === "rf-undo") return busy(b, async () => { await post(`/mehmon/guests/${g.id}/done`, b.id === "rf-undo" ? { undo: true } : {}); fin(); });
      if (b.id === "rf-del") { if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Точно удалить?"; return; } busy(b, async () => { await del(`/mehmon/guests/${g.id}`); fin(); }); }
    };
  }
  function regSetup() {
    const st = S.reg.setup, owners = st.owners.map((o) => Object.assign({}, o)), apts = JSON.parse(JSON.stringify(st.apts)), names = Object.keys(apts);
    let link = S.reg.guest_link;
    if (!owners.length) owners.push({ id: "", name: "", key_until: "" });
    const keyOf = (o, i) => o.id || "new" + i;
    const draw = () => {
      openSheet("Квартиры и владельцы", "сами ключи ЭЦП сюда не вносите", `
        <h3>Владельцы ЭЦП</h3><div class="rg-owners">${owners.map((o, i) => `<div><input class="field" data-on="${i}" placeholder="Фамилия Имя владельца" aria-label="Владелец" value="${esc(o.name)}"><label><span>Ключ до</span><input class="field" type="date" data-ok="${i}" value="${esc(o.key_until || "")}"></label><button class="btn" data-od="${i}" aria-label="Удалить владельца">✕</button></div>`).join("")}</div>
        <button class="btn sm" id="rs-add">+ Владелец</button>
        <h3>Квартиры</h3><div class="rg-apts">${names.map((n) => `<div><b>${esc(n)}</b><select class="field" data-ao="${esc(n)}" aria-label="Владелец ${esc(n)}"><option value="">Чья ЭЦП?</option>${owners.map((o, i) => o.name.trim() ? `<option value="${keyOf(o, i)}" ${apts[n].owner === keyOf(o, i) ? "selected" : ""}>${esc(o.name)}</option>` : "").join("")}</select><select class="field" data-al="${esc(n)}" aria-label="Лимит ${esc(n)}">${[1, 2, 3, 4, 5, 6, 8, 10].map((v) => `<option value="${v}" ${v === apts[n].limit ? "selected" : ""}>${v} чел.</option>`).join("")}</select>${apts[n].cadastre ? `<small>${esc(apts[n].cadastre)}</small>` : ""}</div>`).join("")}</div>
        ${nLine("Ссылка для гостей, тест", "гость снимает паспорт сам, сотрудник проверяет", nSw(link, `id="rs-link"`))}
        ${nBt("Сохранить", `id="rs-save"`)}`, "", true);
      $("modal-card").onclick = (e) => {
        if (e.target.closest("[data-close]")) return closeModal();
        const b = e.target.closest("button"); if (!b) return;
        read();
        if (b.id === "rs-add") { owners.push({ id: "", name: "", key_until: "" }); keep(); }
        else if (b.dataset.od) { const i = +b.dataset.od, k = keyOf(owners[i], i); owners.splice(i, 1); names.forEach((n) => { const a = apts[n]; if (a.owner === k) a.owner = ""; else if (/^new\d+$/.test(a.owner) && +a.owner.slice(3) > i) a.owner = "new" + (+a.owner.slice(3) - 1); }); keep(); }
        else if (b.id === "rs-save") busy(b, async () => {
          const r1 = await post("/mehmon/setup", { owners, apts, guest_link: link }); // new owners get their ids from the server, then the apartments follow
          const named = owners.map((o, i) => [keyOf(o, i), o.name.trim()]).filter((x) => x[1]);
          if (names.some((n) => /^new\d+$/.test(apts[n].owner))) { names.forEach((n) => { const i = named.findIndex((x) => x[0] === apts[n].owner); if (i >= 0) apts[n].owner = r1.owners[i].id; }); await post("/mehmon/setup", { owners: r1.owners, apts }); }
          closeModal(); toast("Сохранено"); navigate();
        });
      };
      $("modal-card").oninput = (e) => { if (e.target.dataset.on == null) return; read(); names.forEach((n) => { const s = $("modal-card").querySelector(`[data-ao="${CSS.escape(n)}"]`); s.innerHTML = `<option value="">Чья ЭЦП?</option>` + owners.map((o, i) => o.name.trim() ? `<option value="${keyOf(o, i)}" ${apts[n].owner === keyOf(o, i) ? "selected" : ""}>${esc(o.name)}</option>` : "").join(""); }); };
    };
    const read = () => {
      const m = $("modal-card"); link = $("rs-link").checked;
      m.querySelectorAll("[data-on]").forEach((i) => { owners[+i.dataset.on].name = i.value; }); m.querySelectorAll("[data-ok]").forEach((i) => { owners[+i.dataset.ok].key_until = i.value; });
      m.querySelectorAll("[data-ao]").forEach((i) => { apts[i.dataset.ao].owner = i.value; }); m.querySelectorAll("[data-al]").forEach((i) => { apts[i.dataset.al].limit = +i.value; });
    };
    const keep = () => { const y = $("modal-card").scrollTop; draw(); $("modal-card").scrollTop = y; };
    draw();
  }
  function regExt() {
    openSheet("Расширение для Chrome", "само вписывает гостя в «Листок прибытия»", `${nBt("Скачать", `href="${API}/mehmon/extension.zip" download`)}
      <ol class="n-steps"><li>Распакуйте архив на компьютере с ключами ЭЦП. Папку <b>nova-emehmon</b> не удаляйте.</li><li>В Chrome откройте <b>chrome://extensions</b> и включите «Режим разработчика».</li><li>«Загрузить распакованное расширение» → эта папка.</li><li>Войдите в E-mehmon ключом владельца. Справа внизу появится список гостей.</li></ol>
      <div class="n-note">В папке личный ключ доступа: не пересылайте её.</div>${nBt("Открыть E-mehmon", `href="${esc(S.reg.site)}" target="_blank" rel="noopener"`, "g")}`);
    $("modal-card").onclick = (e) => { if (e.target.closest("[data-close]")) closeModal(); };
  }

  ROUTES.staff = () => { location.replace("#analytics/staff"); };  // old links and bookmarks
  ROUTES.analytics = async (tab) => {
    const admin = S.me.role === "admin";
    const open = admin || S.features.review_public !== false;  // «Общение» is open to the whole team
    if (tab === "managers") tab = "review";  // one page since v153
    tab = admin ? (tab || "stats") : tab === "review" && open ? "review" : "debts";
    const T = [admin && ["stats", "", "Доход"], open && ["review", "/review", "Общение"], admin && ["staff", "/staff", "Уборки"], ["debts", "/debts", "Долги"]].filter(Boolean);
    const tabs = `<div class="tabs2">${T.map(([k, h, n]) => `<a href="#analytics${h}" class="${tab === k ? "is-on" : ""}">${n}</a>`).join("")}</div>`;
    return { stats: statsTab, review: talkTab, staff: staffTab, debts: debtsTab }[tab](tabs);
  };

  // ---- v153: statistics as pictures. One number and one caption per tile, everything else behind a tap (`info`).
  const GIC = {
    lock: "M7.6 10.5h8.8a2.6 2.6 0 0 1 2.6 2.6v4.3a2.6 2.6 0 0 1-2.6 2.6H7.6A2.6 2.6 0 0 1 5 17.4v-4.3a2.6 2.6 0 0 1 2.6-2.6zM8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5",
    clock: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", hello: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c0-3.5 3.5-6 8-6M18 14v6M15 17h6", back: "M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4",
    miss: "M5 5l14 14M9 4.6A8.5 8.5 0 0 1 19.4 15M16 18.4A9 9 0 0 1 8 19l-4 1 1-4A8.5 8.5 0 0 1 6 7.6", bolt: "M13 3L5 13h6l-1 8 8-10h-6z", heart: "M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z",
    spark: "M12 3l2 6.5L20.5 12 14 14.500 12 21l-2-6.500L3.500 12 10 9.500z", bag: "M5 8h14l-1 12H6zM9 8a3 3 0 0 1 6 0", eye: "M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12zM12 14.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z",
    moon: "M20 14.500A8.500 8.500 0 0 1 9.500 4 8.500 8.500 0 1 0 20 14.500z", chat: "M4 5h16v11H9l-5 4z", fire: "M12 21a6 6 0 0 0 6-6c0-4-3-5-3.500-9C11 7 10 10 10 12c-1 0-1.500-1-1.500-2C7 11.500 6 13 6 15a6 6 0 0 0 6 6z", bulb: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.500 10.900V15h7v-1.100A6 6 0 0 0 12 3z",
    quote: "M5 6h14M5 11h14M5 16h8", gear: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4", money: "M12 3v18M16.500 7H10a2.800 2.800 0 0 0 0 5.600h4a2.800 2.800 0 0 1 0 5.400H7", bed: "M3 18V6M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-8v5", tag: "M4 4h8l8 8-8 8-8-8zM8.500 8.500h.01", key: "M4 11l8-6 8 6v9H4zM10 20v-5h4v5",
    broom: "M14 3l-4 9M7 12h7l2 9H5z", ok: "M5 12.500l4.500 4.500L19 7.500", late: "M12 8v5M12 16.500v.01M12 3l9.500 17h-19z", no: "M6 6l12 12M18 6L6 18", cal: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4", down: "M12 4v11M7 11l5 5 5-5M5 20h14", flag: "M6 21V4M6 5h11l-2.5 4 2.5 4H6", cup: "M8 4h8v6a4 4 0 0 1-8 0zM8 6H4.5c0 3 1.500 4.500 3.700 4.500M16 6h3.500c0 3-1.500 4.500-3.700 4.500M12 14v4M8.500 20h7", go: "M8 16l8-8M9.500 8H16v6.500", q: "M9 9.500a3 3 0 1 1 4.500 2.600c-1 .6-1.500 1.200-1.500 2.200M12 17.500v.01",
  };
  const gi = (k) => `<svg class="gi" viewBox="0 0 24 24" aria-hidden="true"><path d="${GIC[k]}"/></svg>`;
  const RING = [["speed", "Скорость", "#5B47E0"], ["politeness", "Вежливость", "#0FA37F"], ["sales", "Продажи", "#F08A24"]];
  const clamp = (v) => Math.max(0, Math.min(100, v || 0));
  // Apple-like activity rings: [{v: 0..100 | null, c}] from the outside in
  function rings(list, size, label) {
    const w = size * 0.105, gap = w * 0.28;
    return `<svg class="gx-rings" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(label || "")}">${list.map((x, i) => {
      const r = size / 2 - w / 2 - i * (w + gap), L = 2 * Math.PI * r;
      return `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${x.c}" stroke-opacity=".14" stroke-width="${w}"/>${x.v ? `<circle class="v" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${x.c}" stroke-width="${w}" stroke-linecap="round" stroke-dasharray="${(L * clamp(x.v) / 100).toFixed(1)} ${L.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>` : ""}`;
    }).join("")}</svg>`;
  }
  // half-circle of segments, 0..100
  function gauge(v, big, small) {
    const N = 23, on = v == null ? 0 : Math.round(clamp(v) / 100 * N);
    let s = "";
    for (let i = 0; i < N; i++) { const a = Math.PI * (1 - i / (N - 1)), c = Math.cos(a), n = Math.sin(a); s += `<line x1="${(120 + 82 * c).toFixed(1)}" y1="${(116 - 82 * n).toFixed(1)}" x2="${(120 + 108 * c).toFixed(1)}" y2="${(116 - 108 * n).toFixed(1)}" class="${i < on ? "on" : ""}"/>`; }
    return `<div class="gx-gauge"><svg viewBox="0 0 240 124" aria-hidden="true">${s}</svg><div><b>${big}</b><small>${small}</small></div></div>`;
  }
  const seg10 = (v) => `<span class="gx-seg" aria-hidden="true">${Array.from({ length: 10 }, (_, i) => `<i class="${v != null && i < v ? "on" : ""}"></i>`).join("")}</span>`;
  const gchip = (v, unit, good) => v == null ? "" : `<span class="gx-chip ${v === 0 ? "" : (good === "down" ? v < 0 : v > 0) ? "up" : "dn"}">${v > 0 ? "▲ " : v < 0 ? "▼ " : "= "}${v ? comma(Math.abs(v)) + unit : ""}</span>`;
  const gtile = (o) => `<${o.k ? "button" : "div"} class="gx-tile ${o.hero ? "hero" : ""}" ${o.k ? `data-info="${o.k}"` : ""}><span class="gx-ic ${o.c || ""}">${gi(o.ic)}</span>${o.k ? `<span class="gx-go">${gi("go")}</span>` : ""}<b class="${o.cls || ""}">${o.v}</b><small>${esc(o.t)}</small>${o.chip || ""}${o.extra || ""}</${o.k ? "button" : "div"}>`;
  // columns with a readout above them: the last (or current) one is chosen, hover or tap picks another
  function bars(id, list, o) {
    o = o || {};
    const mx = o.max || Math.max(1, ...list.flatMap((x) => [x.v, x.ghost]).filter((v) => v != null));
    const h = (v) => v == null ? 0 : Math.max(2, 100 * v / mx);
    return `<div class="gx-bars ${list.length > 16 ? "many" : ""}" id="${id}"><div class="gx-read"><b></b><span></span></div>
      <div class="gx-plot">${o.goal ? `<div class="gx-goal" style="bottom:${100 * o.goal / mx}%"><em>${esc(o.goalText || "цель")}</em></div>` : ""}${list.map((x, i) => `<button class="${x.soft ? "soft" : ""}" data-bi="${i}" aria-label="${esc(x.label + ": " + x.big)}">${x.ghost != null ? `<i class="g" style="height:${h(x.ghost)}%"></i>` : ""}<i class="v" style="height:${h(x.v)}%"></i></button>`).join("")}</div>
      <div class="gx-axis">${list.map((x) => `<span>${esc(x.label)}</span>`).join("")}</div></div>`;
  }
  function wireBars(id, list, cur) {
    const el = $(id); if (!el || !list.length) return;
    const pick = (i) => { const x = list[i]; if (!x) return; el.querySelectorAll(".is-on").forEach((b) => b.classList.remove("is-on")); el.querySelectorAll("[data-bi]")[i].classList.add("is-on"); el.querySelectorAll(".gx-axis span")[i].classList.add("is-on"); el.querySelector(".gx-read b").textContent = x.big; el.querySelector(".gx-read span").textContent = x.small || ""; };
    const base = cur != null && cur >= 0 ? cur : list.length - 1;
    pick(base);
    const plot = el.querySelector(".gx-plot");
    plot.addEventListener("mouseover", (e) => { const b = e.target.closest("[data-bi]"); if (b) pick(+b.dataset.bi); });
    plot.addEventListener("click", (e) => { const b = e.target.closest("[data-bi]"); if (b) pick(+b.dataset.bi); });
    plot.addEventListener("focusin", (e) => { const b = e.target.closest("[data-bi]"); if (b) pick(+b.dataset.bi); });
    if (matchMedia("(hover: hover)").matches) plot.addEventListener("mouseleave", () => pick(base));
  }
  // ranked rows with a bar: [{k, name, v, text, sub}]
  const rank = (list, o) => { const mx = Math.max(1, ...list.map((x) => x.v || 0)); return `<div class="gx-rank">${list.map((x, i) => `<button data-info="${esc(x.k)}"><em>${(o && o.from || 0) + i + 1}</em><b>${esc(x.name)}</b><span class="gx-line"><i style="width:${Math.round(100 * (x.v || 0) / mx)}%"></i></span><span class="n">${x.text}</span></button>`).join("")}</div>`; };
  function donut(list, big, small) {
    const T = list.reduce((a, x) => a + x.v, 0) || 1, R = 54, L = 2 * Math.PI * R; let off = 0;
    return `<div class="gx-donut"><div><svg viewBox="0 0 140 140" aria-hidden="true">${list.map((x) => { const l = L * x.v / T, s = `<circle cx="70" cy="70" r="${R}" fill="none" stroke="${x.c}" stroke-width="18" stroke-dasharray="${Math.max(0.5, l - (list.length > 1 ? 2.5 : 0)).toFixed(1)} ${L.toFixed(1)}" stroke-dashoffset="${(-off).toFixed(1)}" transform="rotate(-90 70 70)"/>`; off += l; return s; }).join("")}</svg><p><b>${big}</b><small>${small}</small></p></div>
      <ul>${list.map((x) => `<li><i style="background:${x.c}"></i><span>${esc(x.name)}</span><b>${Math.round(100 * x.v / T)}%</b><small>${x.text}</small></li>`).join("")}</ul></div>`;
  }
  const somS = (v) => v == null ? "—" : Math.abs(v) >= 1e6 ? `${comma(Math.round(v / 1e5) / 10)} млн` : Math.abs(v) >= 1e3 ? `${comma(Math.round(v / 100) / 10)} тыс.` : String(Math.round(v));
  const kv = (rows) => `<dl class="gx-kv">${rows.filter(Boolean).map(([k, v, c]) => `<div><dt>${k}</dt><dd class="${c || ""}">${v}</dd></div>`).join("")}</dl>`;
  function info(title, body, onclick) {
    modal(`<div class="gx-sh"><h2>${esc(title)}</h2><button class="gx-x" data-close aria-label="Закрыть">${gi("no")}</button></div><div class="gx-body">${body}</div>`);
    $("modal-card").scrollTop = 0;
    $("modal-card").onclick = onclick || ((e) => { const a = e.target.closest("a[href^='#']"); if (a) closeModal(); });
  }
  // ---- v160: the pieces every page is built from (rows, round buttons, pills, sheets) --------------------
  Object.assign(GIC, {
    cam: "M4 8h3l2-3h6l2 3h3v11H4zM15.500 13a3.500 3.500 0 1 1-7 0 3.500 3.500 0 0 1 7 0z", up: "M12 15V4M7 8.500L12 3.500l5 5M5 20h14", phone: "M6 4h3.500l1.500 4.500-2 1.500a11 11 0 0 0 5 5l1.500-2 4.500 1.500V18a2 2 0 0 1-2 2A14 14 0 0 1 4 6a2 2 0 0 1 2-2z", pen: "M4 20l1-4.500L16 4.500l3.500 3.500L8.500 19z",
    trash: "M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13", sync: "M4 12a8 8 0 0 1 14-5.300M20 12a8 8 0 0 1-14 5.300M18 3v4h-4M6 21v-4h4", link: "M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3A4 4 0 0 0 11 18.700l1-1", mail: "M4 6h16v12H4zM4 7l8 6 8-6",
  });
  const uic = (k) => GIC[k] ? gi(k) : `<svg class="gi"><use href="#i-${k}"/></svg>`;
  const nIc = (k, c) => `<span class="gx-ic ${c || ""}">${uic(k)}</span>`;
  const chev = `<span class="n-ch">›</span>`;
  const nChip = (t, c) => t === "" || t == null ? "" : `<span class="gx-chip ${c || ""}">${t}</span>`;
  const nDot = (c) => `<span class="n-dot ${c || ""}"></span>`;
  const nAp = (a) => `<span class="n-ap ${aptCls(a)}">${esc(a || "—")}</span>`;
  // initials + a colour that stays with the name
  function nAv(name, cls) {
    const w = String(name || "").replace(/[^\p{L}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
    const t = w.length > 1 ? w[0][0] + w[1][0] : (w[0] || "").slice(0, 2);
    let h = 0; for (const ch of String(name || "")) h = (h * 31 + ch.codePointAt(0)) % 997;
    return `<span class="n-av c${h % 4} ${cls || ""}">${t ? esc(t.toUpperCase()) : gi("hello")}</span>`;
  }
  // one line of a list: left piece, name, one grey line, right piece. `at` = attributes; with them the row is a button
  function nRow(l, b, s, r, at, cls) {
    const tag = !at ? "div" : /href=/.test(at) ? "a" : "button";
    return `<${tag} class="n-row ${cls || ""}" ${at || ""}>${l || ""}<span class="m"><b>${b}</b>${s ? `<small>${s}</small>` : ""}</span>${r ? `<span class="r ${/n-ch|n-dot|n-sw/.test(r) ? "h" : ""}">${r}</span>` : ""}</${tag}>`;
  }
  const nOp = (k, c, t, s, at, r, cls) => { const tag = /href=/.test(at || "") ? "a" : "button"; return `<${tag} class="n-op ${cls || ""}" ${at || ""}>${nIc(k, c)}<span class="m">${t}${s ? `<small>${s}</small>` : ""}</span>${r === undefined ? chev : r}</${tag}>`; };
  const nCard = (t, body, r) => `<div class="card n-list">${t ? `<div class="ch"><h3>${t}</h3>${r || ""}</div>` : ""}${body}</div>`;
  const gCard = (t, body, r) => `<div class="card">${t ? `<div class="ch"><h3>${t}</h3>${r || ""}</div>` : ""}${body}</div>`;
  const nLnk = (t, at) => /href=/.test(at || "") ? `<a class="n-lnk" ${at}>${t}</a>` : `<button class="n-lnk" ${at || ""}>${t}</button>`;
  const nQ = (id, ph, v) => `<label class="n-q">${uic("search")}<input id="${id}" type="search" autocomplete="off" placeholder="${esc(ph)}" value="${esc(v || "")}" /></label>`;
  const nRb = (id, k, title, cls) => `<button class="n-rb ${cls || ""}" ${id ? `id="${id}"` : ""} aria-label="${esc(title)}" title="${esc(title)}">${uic(k)}</button>`;
  const nBack = (href) => `<a class="n-rb back" href="${href}" aria-label="Назад">‹</a>`;
  // list = [[value, caption, count]]; d = the data attribute of a button
  const nPills = (list, cur, d, eq) => `<div class="n-pills ${eq ? "eq" : ""}">${list.map(([v, t, n]) => `<button data-${d}="${esc(v)}" class="${String(v) === String(cur) ? "is-on" : ""}">${esc(t)}${n ? `<i>${n}</i>` : ""}</button>`).join("")}</div>`;
  const nSeg = (list, cur, d, inn, id) => `<div class="n-seg ${inn ? "in" : ""}" ${id ? `id="${id}"` : ""}>${list.map(([v, t]) => `<button type="button" data-${d}="${esc(v)}" class="${String(v) === String(cur) ? "is-on" : ""}">${esc(t)}</button>`).join("")}</div>`;
  const nActs = (list) => `<div class="n-acts">${list.map(([k, t, at, off]) => { const tag = /href=/.test(at || "") ? "a" : "button"; return `<${tag} ${at || ""} class="${off ? "no" : ""}"><span class="o">${uic(k)}</span>${t}</${tag}>`; }).join("")}</div>`;
  const nTile = (o) => { const tag = o.href ? "a" : o.at ? "button" : "div"; return `<${tag} class="gx-tile ${o.hero ? "hero" : ""}" ${o.href ? `href="${o.href}"` : ""} ${o.at || ""}>${nIc(o.ic, o.c)}${o.line || (tag === "div" ? "" : `<span class="gx-go">${gi("go")}</span>`)}<b>${o.v}</b><small>${o.t}</small>${o.sub ? `<span class="n-tl">${o.chip || ""}<em>${o.sub}</em></span>` : o.chip || ""}</${tag}>`; };
  const nTiles = (...a) => `<div class="gx-tiles">${a.filter(Boolean).join("")}</div>`;
  const nT3 = (list) => list.map(([v, t, at, c]) => { const tag = !at ? "div" : /href=/.test(at) ? "a" : "button"; return `<${tag} ${at || ""}><b class="${c || ""}">${v}</b><small>${t}</small></${tag}>`; }).join("");
  const nBt = (t, at, c) => /href=/.test(at || "") ? `<a class="n-bt ${c || ""}" ${at}>${t}</a>` : `<button type="button" class="n-bt ${c || ""}" ${at || ""}>${t}</button>`;
  const nBts = (...a) => `<div class="n-bts">${a.filter(Boolean).join("")}</div>`;
  // a field with its caption inside; `c` is the control itself
  const nFl = (t, c) => `<label class="n-fl"><small>${t}</small>${c}</label>`;
  const nIn = (t, id, v, at) => nFl(t, `<input id="${id}" value="${esc(v == null ? "" : v)}" autocomplete="off" ${at || ""} />`);
  const nSel = (t, id, opts, at) => nFl(t, `<select id="${id}" ${at || ""}>${opts}</select>`);
  const nTa = (t, id, v, at) => nFl(t, `<textarea id="${id}" ${at || ""}>${esc(v == null ? "" : v)}</textarea>`);
  const nF2 = (...a) => `<div class="n-f2">${a.join("")}</div>`;
  const nFs = (...a) => `<div class="n-fs">${a.filter(Boolean).join("")}</div>`;
  const nSw = (on, at) => `<input type="checkbox" class="n-sw" ${on ? "checked" : ""} ${at || ""} />`;
  const nLine = (t, s, ctrl) => `<label class="n-line"><span><b>${t}</b>${s ? `<small>${s}</small>` : ""}</span>${ctrl}</label>`;
  const nEmpty = (t) => `<div class="n-empty">${t}</div>`;
  const nx = (...a) => `<div class="gx nx">${a.filter(Boolean).join("")}</div>`;
  // the inside of a sheet: name, one grey line, a cross; `l` = the piece on the left
  const nHead = (t, s, l) => `<div class="n-hh">${l || ""}<div class="m"><h2>${t}</h2>${s ? `<small>${s}</small>` : ""}</div><button class="gx-x" data-close aria-label="Закрыть">${gi("no")}</button></div>`;
  const nSheet = (t, s, body, l) => `<div class="ns">${nHead(t, s, l)}${body}</div>`;
  function openSheet(t, s, body, l, wide) { modal(nSheet(t, s, body, l), wide); $("modal-card").scrollTop = 0; }
  // a sheet of things to do: [{ic, c, t, s, fn | href, red}]
  function menu(title, sub, items) {
    items = items.filter(Boolean);
    openSheet(title, sub, `<div>${items.map((x, i) => nOp(x.ic, x.red ? "re" : x.c || "", x.t, x.s || "", x.href ? `href="${x.href}" ${x.dl ? "download" : ""} data-mi="${i}"` : `data-mi="${i}"`, x.r, x.red ? "red" : "")).join("")}</div>`);
    $("modal-card").onclick = (e) => { const b = e.target.closest("[data-mi]"); if (!b) return; const x = items[+b.dataset.mi]; closeModal(); if (x.fn) x.fn(); };
  }
  const PAYC = { paid: "up", prepaid: "mid", unpaid: "dn" };
  const payChip = (p) => nChip((PAYB[p] || PAYB.unpaid)[0], p === "unconfirmed" ? "" : PAYC[p] || "dn");
  const dRange = (a, b) => { if (!a || !b) return dShort(a || b); const x = new Date(a.slice(0, 10) + "T00:00"), y = new Date(b.slice(0, 10) + "T00:00"); return x.getMonth() === y.getMonth() && x.getFullYear() === y.getFullYear() ? `${x.getDate()} – ${dShort(b)}` : `${dShort(a)} – ${dShort(b)}`; };

  const gHead = (tabs, tools) => `<div class="page-head gx-head"><h1>Аналитика</h1></div><div class="gx-nav">${tabs}${tools ? `<div class="gx-tools">${tools}</div>` : ""}</div>`;
  const daysSeg = (cur) => `<div class="seg" id="sp-days">${[[7, "Неделя"], [30, "Месяц"], [90, "3 месяца"]].map(([n, t]) => `<button data-days="${n}" class="${cur === n ? "is-on" : ""}">${t}</button>`).join("")}</div>`;
  const how = `<button class="gx-how" data-info="how">${gi("q")}Как считаем</button>`;

  const STK = [["week", "Неделя"], ["month", "Месяц"], ["quarter", "Квартал"], ["year", "Год"], ["custom", "Период"]];
  const MET = {
    revenue: { t: "Выручка", f: usd }, occupancy: { t: "Загрузка", f: pct }, adr: { t: "ADR · средняя цена ночи", f: usd2 }, revpar: { t: "RevPAR · доход на доступную ночь", f: usd2 },
    bookings: { t: "Броней (по заезду)", f: (v) => v == null ? "—" : String(v) }, alos: { t: "Средний срок проживания", f: (v) => v == null ? "—" : comma(v) + " н" },
    lead: { t: "Бронируют заранее", f: (v) => v == null ? "—" : comma(v) + " дн" }, repeat_pct: { t: "Повторные гости", f: pct },
    occupied: { t: "Занято ночей", f: (v) => v == null ? "—" : String(v) }, avg_booking: { t: "Средний чек брони", f: usd }, free: { t: "Свободных ночей", f: (v) => v == null ? "—" : String(v) },
  };
  function shiftAnchor(st, dir) {
    const d = new Date((st.date || todayIso()) + "T00:00");
    if (st.kind === "week") d.setDate(d.getDate() + 7 * dir);
    else if (st.kind === "month") d.setMonth(d.getMonth() + dir, 1);
    else if (st.kind === "quarter") d.setMonth(d.getMonth() + 3 * dir, 1);
    else if (st.kind === "year") d.setFullYear(d.getFullYear() + dir, 0, 1);
    else if (st.start && st.end) { const len = dayDiff(st.start, st.end) + 1; st.start = addDays(st.start, len * dir); st.end = addDays(st.end, len * dir); return; }
    st.date = iso(d);
  }
  async function statsTab(tabs) {
    const seq = S.navSeq;
    const st = S.cache.st || { kind: "month", date: todayIso(), start: addDays(todayIso(), -29), end: todayIso(), apt: "", metric: "revenue" };
    S.cache.st = st;
    const qs = `period=${st.kind}&date=${st.date}&start=${st.kind === "custom" ? st.start : ""}&end=${st.kind === "custom" ? st.end : ""}&apt=${encodeURIComponent(st.apt)}`;
    const r = await get(`/stats?${qs}`);
    if (stale(seq)) return;
    const c = r.current, cmp = r.compare;
    const aptName = !st.apt ? "Все квартиры" : /^[A-ZА-Я]$/.test(st.apt) ? "Блок " + st.apt : st.apt;
    const unit = (k) => cmp[k] && cmp[k].points ? " п." : "%";
    const NAME = { revenue: "Выручка", occupancy: "Загрузка", adr: "Цена ночи", bookings: "Брони", revpar: "За сутки", alos: "Срок", lead: "Заранее", repeat_pct: "Повторные" };
    const WHAT = { revenue: "Сумма брони делится поровну на её ночи. Считаются ночи по сегодня.", occupancy: "Занятые ночи из всех доступных.", adr: "Средняя цена одной проданной ночи (ADR).", bookings: "Брони с заездом в этом периоде.",
      revpar: "Сколько в среднем приносит одна квартира за сутки вместе с пустыми ночами (RevPAR).", alos: "Сколько ночей подряд в среднем живёт гость. Продление входит в тот же срок.", lead: "За сколько дней до заезда бронируют. Продления не считаются.", repeat_pct: "Гость уже жил у нас, выехал и приехал снова. Продление и вторая квартира в тот же приезд не считаются." };
    const tile = (k, ic, col, hero) => gtile({ k, ic, c: col, hero, t: NAME[k], v: k === "adr" ? usd(cmp[k].value) : MET[k].f(cmp[k].value), chip: gchip(cmp[k].d_prev, unit(k)) });
    const metric = st.metric in { revenue: 1, occupancy: 1, adr: 1, bookings: 1 } ? st.metric : "revenue";
    const ser = r.series || [];
    const lbl = (x) => st.kind === "week" ? `${parseInt(x.from.slice(8, 10), 10)}.${x.from.slice(5, 7)}` : MONTHS[parseInt(x.from.slice(5, 7), 10) - 1].slice(0, 3);
    const list = ser.map((x) => { const y = (x.yoy || {})[metric]; return { v: x[metric], ghost: y, soft: x.future, label: lbl(x), big: MET[metric].f(x[metric]), small: `${x.label}${y != null ? ` · год назад ${MET[metric].f(y)}` : ""}` }; });
    const cur = ser.findIndex((x) => x.current);
    const by = st.by === "occupancy" ? "occupancy" : "revenue";
    const apts = (c.by_apartment || []).slice().sort((p, q) => (q[by] || 0) - (p[by] || 0));
    const aptRows = apts.map((x) => ({ k: "apt:" + x.apartment, name: x.apartment, v: x[by], text: by === "revenue" ? usd(x.revenue) : pct(x.occupancy == null ? null : Math.round(x.occupancy)) }));
    const SC = { "Прямое": "#5B47E0", "Booking.com": "#3B9DF2", "Airbnb": "#F08A24", "Сайт": "#0FA37F" };
    const srcs = (c.by_source || []).filter((x) => (x.revenue || 0) > 0);
    const known = srcs.filter((x) => SC[x.source]), rest = srcs.filter((x) => !SC[x.source]);
    const slices = known.map((x) => ({ name: x.source, v: x.revenue, c: SC[x.source], text: usd(x.revenue) }));
    if (rest.length) slices.push({ name: rest.length === 1 ? rest[0].source : "Другое", v: rest.reduce((a, x) => a + x.revenue, 0), c: "#C3C6D4", text: usd(rest.reduce((a, x) => a + x.revenue, 0)) });
    const wd = (c.by_weekday || []).map((x) => ({ label: x.day, v: x.occupancy, big: pct(x.occupancy == null ? null : Math.round(x.occupancy)), small: `${x.day} · ночь ${usd(x.adr)}` }));
    const best = (l) => l.reduce((b, x, i) => (x.v || 0) > ((l[b] || {}).v || 0) ? i : b, 0);
    const los = (c.los || []).map((x) => ({ label: x.label.replace(/\s*ноч.*$/, ""), v: x.bookings, big: plural(x.bookings, "заезд", "заезда", "заездов"), small: x.label }));
    const ex = r.expected || [], exMax = Math.max(1, ...ex.map((x) => x.expected || 0));
    const range = (r.from === r.to ? dShort(r.from) : dShort(r.from) + " – " + dShort(r.to));
    $("main").innerHTML = `<div class="gx">${gHead(tabs, `<div class="seg">${STK.map(([k, t]) => `<button data-kind="${k}" class="${st.kind === k ? "is-on" : ""}">${t}</button>`).join("")}</div>`)}
      <div class="gx-bar"><div class="gx-per"><button data-shift="-1" aria-label="Раньше">‹</button><div><b>${esc(r.label)}</b><small>${r.future ? "уже забронировано" : esc(range)}</small></div><button data-shift="1" aria-label="Позже">›</button></div>
        <button class="gx-pill" id="st-apt" aria-haspopup="dialog">${gi("key")}<span>${esc(aptName)}</span></button><a class="gx-pill ic" href="/api/crm/stats/export.xlsx?${esc(qs)}" download aria-label="Скачать Excel" title="Скачать Excel">${gi("down")}</a></div>
      ${st.kind === "custom" ? `<div class="gx-dates"><input class="field" type="date" id="st-from" value="${st.start}" /><input class="field" type="date" id="st-to" value="${st.end}" /></div>` : ""}
      <div class="gx-tiles">${tile("revenue", "money", "", true)}${tile("occupancy", "bed", "sky")}${tile("adr", "tag", "or")}${tile("bookings", "cal", "gr")}</div>
      <div class="gx-2">
        <div class="card"><div class="ch"><h3>По ${st.kind === "week" ? "неделям" : "месяцам"}</h3><span class="gx-lg"><i class="g"></i>год назад</span></div>
          <div class="gx-pills">${["revenue", "occupancy", "adr", "bookings"].map((k) => `<button data-metric="${k}" class="${metric === k ? "is-on" : ""}">${NAME[k]}</button>`).join("")}</div>${bars("st-ch", list)}</div>
        ${ex.length ? `<div class="card"><div class="ch"><h3>Впереди</h3><span class="gx-lg"><i></i>есть <i class="s"></i>забронировано</span></div><div class="gx-ex">${ex.map((x) => `<button data-info="ex:${x.month}"><span>${esc(x.label.replace(/ \d{4}$/, ""))}</span><b>${usd(x.expected)}</b><span class="gx-line"><i style="width:${100 * (x.current ? x.fact : 0) / exMax}%"></i><i class="s" style="width:${100 * (x.current ? x.booked : x.expected) / exMax}%"></i></span></button>`).join("")}</div></div>` : ""}
      </div>
      <div class="gx-2 eq">
        <div class="card"><div class="ch"><h3>Квартиры</h3><div class="seg sm"><button data-by="revenue" class="${by === "revenue" ? "is-on" : ""}">Доход</button><button data-by="occupancy" class="${by === "occupancy" ? "is-on" : ""}">Загрузка</button></div></div>
          ${aptRows.length ? rank(aptRows.slice(0, 5)) + (aptRows.length > 5 ? `<button class="gx-all" data-info="apts">Все ${aptRows.length}</button>` : "") : `<div class="empty-s">Нет данных</div>`}</div>
        <div class="card"><div class="ch"><h3>Откуда гости</h3></div>${slices.length ? donut(slices, usd(c.revenue), "выручка") : `<div class="empty-s">Броней с ценой нет</div>`}</div>
        <div class="card"><div class="ch"><h3>Загрузка по дням недели</h3></div>${bars("st-wd", wd, { max: 100 })}</div>
        <div class="card"><div class="ch"><h3>На сколько ночей</h3></div>${bars("st-los", los)}</div>
      </div>
      <div class="gx-mini">${["revpar", "alos", "lead", "repeat_pct"].map((k) => `<button data-info="${k}"><b>${k === "revpar" ? usd(cmp[k].value) : MET[k].f(cmp[k].value)}</b><small>${NAME[k]}</small></button>`).join("")}</div>
      ${how}</div>`;
    wireBars("st-ch", list, cur); wireBars("st-wd", wd, best(wd)); wireBars("st-los", los, best(los));
    const three = (k) => { const x = cmp[k], m = Math.max(1, x.value || 0, x.prev || 0, x.yoy || 0), row = (t, v, on, d) => `<div class="gx-cmp ${on ? "on" : ""}"><span>${esc(t)}</span><b>${MET[k].f(v)} ${d || ""}</b><i style="width:${100 * (v || 0) / m}%"></i></div>`;
      return `<div class="gx-big">${MET[k].f(x.value)}</div>${row(range, x.value, true)}${row(r.prev.label, x.prev, false, gchip(x.d_prev, unit(k)))}${row("Год назад", x.yoy, false, gchip(x.d_yoy, unit(k)))}<p class="gx-p">${WHAT[k]}</p>`; };
    const SHOW = {
      how: () => info("Как считаем", `<ul class="gx-ul"><li>Всё берётся из шахматки RealtyCalendar, отменённые брони не считаются.</li><li>Идущий период считается по сегодня и сравнивается с таким же числом дней раньше.</li><li>Сумма брони делится поровну на её ночи.</li><li>Квартира считается с первой брони. Удалённые из RealtyCalendar не считаются.</li>${c.unpriced_nights ? `<li>${plural(c.unpriced_nights, "ночь", "ночи", "ночей")} без цены: они есть в загрузке, но не в цене ночи.</li>` : ""}${r.last_sync ? `<li>Обновлено ${esc(dtShort(r.last_sync))}.</li>` : ""}</ul>`),
      apts: () => info("Квартиры", rank(aptRows), (e) => { const b = e.target.closest("[data-info]"); if (b) showOne(b.dataset.info); }),
    };
    function showOne(k) {
      if (SHOW[k]) return SHOW[k]();
      if (k.startsWith("apt:")) { const x = apts.find((a) => a.apartment === k.slice(4)); if (!x) return;
        return info(x.apartment, `<div class="gx-big">${usd(x.revenue)} ${gchip(x.d_prev_revenue, "%")}</div>${kv([["Загрузка", pct(x.occupancy)], ["Цена ночи", usd(x.adr)], ["На одну ночь", usd(x.revpar)], ["Ночей занято", x.occupied], ["Броней", x.bookings], ["Средний срок", MET.alos.f(x.alos)], x.d_yoy_revenue != null && ["К прошлому году", gchip(x.d_yoy_revenue, "%")]])}`); }
      if (k.startsWith("ex:")) { const x = ex.find((a) => a.month === k.slice(3));
        return info(x.label, `<div class="gx-big">${usd(x.expected)}</div>${kv([x.current && ["Уже заработано", usd(x.fact)], [x.current ? "Ещё забронировано" : "Забронировано", usd(x.current ? x.booked : x.expected)], ["Загрузка", x.occupancy == null ? "—" : Math.round(x.occupancy) + "%"], x.last_year != null && ["Год назад", usd(x.last_year)], x.unpriced && ["Ночей без цены", x.unpriced, "warn"]])}`); }
      if (k === "lead") return info(NAME.lead, three(k) + (c.lead_n ? kv([["Половина гостей бронирует", c.lead_mid ? `за ${c.lead_mid} дн и меньше` : "в день заезда"], ["Посчитано заездов", c.lead_n]]) : ""));
      if (k === "repeat_pct") { const l = c.repeat_list || [];
        return info("Повторные гости", three(k) + kv([["Приехали снова", c.repeat_n], ["Всего приездов", c.visits], ["Продления и вторые квартиры", c.continued], c.visits_unknown && ["Без имени и телефона", c.visits_unknown], r.shared_numbers && ["Общие номера за всё время", r.shared_numbers]])
          + (l.length ? `<h4 class="gx-h4">Кто приехал снова</h4>${kv(l.map((x) => [esc(`${x.guest || "Гость"} · ${x.apartment}`), `${dShort(x.begin)}, раньше ${dShort(x.before)} ${x.before.slice(0, 4)}`]))}` : "")); }
      if (cmp[k]) return info(NAME[k], three(k));
    }
    onMain((e) => {
      const i = e.target.closest("[data-info]"); if (i) return showOne(i.dataset.info);
      const k = e.target.closest("[data-kind]"); if (k) { st.kind = k.dataset.kind; if (st.kind !== "custom") st.date = todayIso(); navigate(); return; }
      const sh = e.target.closest("[data-shift]"); if (sh) { shiftAnchor(st, parseInt(sh.dataset.shift, 10)); navigate(); return; }
      const b = e.target.closest("[data-by]"); if (b) { st.by = b.dataset.by; navigate(); return; }
      const m = e.target.closest("[data-metric]"); if (m) { st.metric = m.dataset.metric; navigate(); }
    });
    $("st-apt").addEventListener("click", () => aptPicker(r.apartments || [], st.apt || "", (v) => { st.apt = v; navigate(); }));
    const f = $("st-from"), t = $("st-to");
    if (f) [f, t].forEach((el) => el.addEventListener("change", () => { if (f.value && t.value && f.value <= t.value) { st.start = f.value; st.end = t.value; navigate(); } }));
  }

  // ---- «Общение» (v153): who answers how, as a game — points, levels, rings, goals; the AI review behind taps
  const BADGE = { fast: ["bolt", "Быстрее всех"], most: ["chat", "Больше всех ответов"], night: ["moon", "Ночная смена"], polite: ["heart", "Вежливее всех"], sales: ["bag", "Лучшие продажи"] };
  const CRIT = [["politeness", "Вежливость", "heart", "gr"], ["clean", "Чистота речи", "spark", "sky"], ["sales", "Продажи", "bag", "or"], ["clarity", "Ясность", "eye", ""]];
  // v156: what a number is worth. Sources (checked 25.12.2026, quoted in «Откуда цифры»): Zendesk's story of Minor Hotels,
  // the LQA checklist of luxury hotel inspections, Guesty (1000 conversations per channel), MIT / InsideSales study of 2007.
  const NORM = 5;
  const grade = (m) => m == null ? null : m <= NORM ? ["Отлично", "up"] : m <= 15 ? ["Нормально", "mid"] : m <= 60 ? ["Долго", "dn"] : ["Очень долго", "dn"];
  const mark10 = (v) => v == null ? null : v >= 9 ? ["Отлично", "up"] : v >= 7 ? ["Хорошо", "up"] : v >= 5 ? ["Слабо", "mid"] : ["Плохо", "dn"];
  const gword = (g) => g ? `<span class="gx-chip ${g[1]}">${g[0]}</span>` : "";
  const PEERS = [[8, "8 мин", "Аренда квартир", "WhatsApp и SMS"], [3, "3 мин", "Отели люкс", "норма проверки LQA"], [50 / 60, "50 сек", "Anantara, Avani", "чат сети Minor Hotels"]];
  const WAIT = [["5 мин", 100, ""], ["10 мин", 25, "в 4 раза ниже"], ["30 мин", 4.8, "в 21 раз ниже"]];
  const HOWTO = {
    politeness: ["Обратиться по имени хотя бы раз. Тон вежливый, без сухих ответов.", "60$", "Добрый день, Анна! Студия на эти даты стоит 60 $ за ночь. Забронировать для вас?"],
    clean: ["Писать целыми словами: без сокращений, жаргона и сленга.", "здр, щас гляну скок стоит", "Здравствуйте! Сейчас проверю цену и отвечу через минуту."],
    sales: ["Назвать минимум два варианта с ценой. Если даты заняты, сразу предложить замену.", "На эти даты занято.", "С 12 по 15 января студия занята. Есть квартира просторнее за 75 $ или такая же студия с 13 января. Что вам удобнее?"],
    clarity: ["Повторить гостю детали брони, чтобы не осталось вопросов.", "Да, всё ок", "Подтверждаю: студия, 12–15 января, 2 гостя, 180 $. Заезд с 14:00, адрес пришлю утром."],
  };
  const LV = { "Платина": "pl", "Золото": "go", "Серебро": "si", "Бронза": "br" };
  const lvl = (l) => l ? `<span class="gx-lv ${LV[l.name]}">${l.name}</span>` : `<span class="gx-lv">мало ответов</span>`;
  async function talkTab(tabs) {
    const seq = S.navSeq, admin = S.me.role === "admin";
    const st = S.cache.rv || { id: 0 };
    S.cache.rv = st;
    const days = st.days || 7;
    const [L, R, A] = await Promise.all([get("/reviews"), get(`/analytics/replies?days=${days}`), admin ? get(`/analytics?days=${days}`) : null]);
    if (stale(seq)) return;
    const r = st.id ? await get(`/reviews/${st.id}`) : L.review;
    if (stale(seq)) return;
    const rep = (r && r.report) || null, map = (r && r.chat_map) || {}, s = (rep && rep.scores) || {}, ag = L.agent || {}, running = L.running;
    const hist = (L.history || []).filter((h) => h.status === "ok"), per = (x) => `${dShort(x.period_from)} – ${dShort(x.period_to)}`;
    const names = (r && r.chat_names) || {}, cname = (lbl) => names[lbl] || lbl || "";
    const chat = (lbl) => map[lbl] ? `<a class="gx-chat" href="#messages/${map[lbl]}">${gi("chat")}${esc(cname(lbl))}</a>` : `<span class="gx-chat">${esc(cname(lbl))}</span>`;
    // the review itself says «Чат 103»: people know a chat by its name
    const rt = (t) => esc(String(t || "").replace(/([Чч]ат(?:а|е|у|ом)?) (\d+)/g, (m, w, n) => names["Чат " + n] ? `${w} «${names["Чат " + n]}»` : m));
    const who = (n) => n === "Телефон" ? "С телефона" : n;
    const W = R.game || {}, T = W.team || {}, Q = W.goal || {}, last = W.last || {}, first = (n) => (n || "?").trim().charAt(0).toUpperCase();
    const league = W.league || [];
    const val = (x, k) => k === "speed" ? x.speed : x.marks && x.marks[k] != null ? x.marks[k] * 10 : null;
    const ringsOf = (x, size) => rings(RING.map(([k, , c]) => ({ v: val(x, k), c })), size, RING.map(([k, t]) => `${t} ${val(x, k) == null ? "нет данных" : Math.round(val(x, k)) + "%"}`).join(", "));
    const TO = { "Серебро": ["Серебра", "Серебро"], "Золото": ["Золота", "Золото"], "Платина": ["Платины", "Платину"] }[Q.name] || ["", ""];
    const half = (ic, c, t, v) => `<div><span class="gx-ic ${c}">${gi(ic)}</span><p><b>${v == null ? "—" : v}</b><small>${t}</small></p><span class="gx-line"><i style="width:${clamp(v)}%"></i></span></div>`;
    const DUR = (v) => minsW(v).replace(/(\d) ч (\d+) мин/, "$1 ч $2 м");
    const sp = (k, ic, c, t) => gtile({ k: "sp:" + k, ic, c, t, v: DUR(R[k].avg), chip: gword(grade(R[k].avg)), extra: `<em class="gx-was">норма ${NORM} мин${R[k].avg != null && R.prev[k] != null ? `<br>было ${DUR(R.prev[k])}` : ""}</em>` });
    const miss = (R.new.missed || 0) + (R.return.missed || 0);
    const trend = (R.trend || []).map((x) => ({ v: x.fast, label: R.trend.length > 16 ? (parseInt(x.from.slice(8), 10) % 5 === 0 ? String(parseInt(x.from.slice(8), 10)) : "") : days === 7 ? C.WD[new Date(x.from + "T00:00").getDay()] : `${parseInt(x.from.slice(8), 10)}.${x.from.slice(5, 7)}`, big: x.fast == null ? "—" : x.fast + "%", small: `${x.from === x.to ? dShort(x.from) : dShort(x.from) + " – " + dShort(x.to)} · ${plural(x.n, "вопрос", "вопроса", "вопросов")}` }));
    const B = A && A.leads ? A.leads.bands.filter((b) => b.band !== "нет ответа") : [], bk = B.some((b) => b.booked) ? "booked" : "continued";
    const SH = { "до 5 мин": "5 мин", "5–15 мин": "15 мин", "15–60 мин": "1 ч", "1–3 ч": "3 ч", "3–12 ч": "12 ч", "больше 12 ч": "дольше" };
    const conv = B.map((b) => ({ v: b.n ? b[bk] : null, label: SH[b.band] || b.band, big: b.n ? b[bk] + "%" : "—", small: `ответ ${b.band} · ${plural(b.n, "гость", "гостя", "гостей")}` }));
    const sheets = rep ? [["tips", "bulb", "", "Советы", (rep.recommendations || []).length], ["problems", "quote", "or", "Примеры", (rep.problems || []).length], ["lost", "back", "sky", "Вернуть гостей", (rep.lost || []).length], ["phrases", "chat", "gr", "Фразы", (rep.phrases || []).length]] : [];
    $("main").innerHTML = `<div class="gx">${gHead(tabs)}
      <div class="gx-2 wk">
        <div class="card gx-team">${gauge(T.points, T.points == null ? "—" : T.points, "оценка команды")}<div class="gx-lvrow">${lvl(T.level)}</div>
          <div class="gx-half">${half("bolt", "", "Скорость", T.speed)}${half("heart", "gr", "Качество", T.quality)}</div>
          <div class="gx-goalrow ${Q.done ? "done" : ""}"><span class="gx-ic ${Q.done ? "gr" : "or"}">${gi(Q.done ? "ok" : "flag")}</span><div><p><b>${Q.keep ? "Удержать " + TO[1] : "Дойти до " + TO[0]}</b><span>${Q.value == null ? "—" : Q.value} <small>из ${Q.target}</small></span></p><span class="gx-line"><i style="width:${clamp(100 * (Q.value || 0) / (Q.target || 100))}%"></i></span></div></div></div>
        <div class="card"><div class="ch"><h3>Рейтинг недели</h3><span class="gx-lg">${esc(dShort(W.from))} – ${esc(dShort(W.to))}</span></div>
          ${(last.winners || []).length ? `<div class="gx-win"><span class="gx-ic">${gi("cup")}</span><p><small>${last.winners.length > 1 ? "Победители" : "Победитель"} прошлой недели</small><b>${last.winners.map(esc).join(" и ")}</b></p><em>${last.best}</em></div>` : ""}
          <div class="gx-league">${league.map((x) => `<button data-info="who:${esc(x.name)}"><span class="gx-av">${ringsOf(x, 60)}<em>${esc(first(x.name))}</em></span><span class="m"><b>${x.place ? `<i class="gx-pl p${x.place}">${x.place}</i>` : ""}${esc(x.name)}</b><span>${lvl(x.level)}</span></span><span class="pt"><b>${x.points == null ? "—" : x.points}</b></span></button>`).join("") || `<div class="empty-s">Неделя только началась. Первые ответы откроют рейтинг.</div>`}</div>
          ${league.length ? `<div class="gx-lg rk">${RING.map(([, t, c]) => `<i style="background:${c}"></i>${t} `).join("")}</div>` : ""}</div>
      </div>
      <div class="gx-t"><h2>Скорость ответов</h2>${daysSeg(days)}</div>
      <div class="gx-tiles">${sp("all", "clock", "", "Средний ответ")}${sp("new", "hello", "gr", "Новому гостю")}${sp("return", "back", "sky", "После тишины")}${gtile({ k: "miss", ic: "miss", c: "or", t: "Без ответа", v: miss, chip: gword(miss ? ["Потеряли", "dn"] : ["Отлично", "up"]), extra: `<em class="gx-was">норма 0</em>` })}</div>
      ${R.all.avg == null ? "" : `<div class="gx-2 eq">
        <div class="card"><div class="ch"><h3>Сколько ждёт гость</h3></div><div class="gx-peers">${[[R.all.avg, DUR(R.all.avg), "Nova Home", "сейчас", 1], ...PEERS].map(([v, t, n, s, me]) => `<div class="${me ? "me " + grade(v)[1] : ""}"><p><b>${n}</b><small>${s}</small><em>${t}</em></p><span><i style="width:${Math.max(1.5, 100 * v / Math.max(R.all.avg, 8)).toFixed(1)}%"></i></span></div>`).join("")}</div></div>
        <div class="card"><div class="ch"><h3>Гость не ждёт</h3></div><p class="gx-p">Пока мы молчим, он пишет другому отелю.</p><div class="gx-wait">${WAIT.map(([t, h, s], i) => `<div><em class="${i ? "bad" : ""}">${s || "лучший шанс"}</em><i style="height:${h}%" class="${i ? "bad" : ""}"></i><b>${t}</b></div>`).join("")}</div><small class="gx-was">шанс договориться с гостем, если ответить через…</small></div>
      </div>
      <button class="gx-how" data-info="src">${gi("q")}Откуда цифры</button>`}
      <div class="${conv.some((x) => x.v != null) ? "gx-2 eq" : ""}">
        <div class="card"><div class="ch"><h3>Ответы за 15 минут</h3></div>${bars("sp-tr", trend, { max: 100, goal: 80, goalText: "цель 80%" })}</div>
        ${conv.some((x) => x.v != null) ? `<div class="card"><div class="ch"><h3>${bk === "booked" ? "Быстрее ответ — больше броней" : "Быстрее ответ — чаще пишут дальше"}</h3></div>${bars("sp-cv", conv, {})}</div>` : ""}
      </div>
      <div class="gx-t"><h2>Оценка ИИ</h2>${hist.length > 1 ? `<select class="gx-sel" id="rv-pick" aria-label="Период разбора">${hist.map((h) => `<option value="${h.id}" ${r && r.id === h.id ? "selected" : ""}>${esc(per(h))}</option>`).join("")}</select>` : r && rep ? `<span class="gx-lg">${esc(per(r))}</span>` : ""}${admin ? `<button class="gx-pill ic" data-info="set" aria-label="Настройки разбора">${gi("gear")}</button>` : ""}</div>
      ${running ? `<div class="card gx-run"><i></i>ИИ читает переписки, 1–3 минуты</div>` : L.last_error ? `<div class="card note bad">Последний разбор не получился: ${esc(L.last_error.error || "")}</div>` : ""}
      <div class="gx-tiles q">${CRIT.map(([k, t, ic, c]) => gtile({ k: "cr:" + k, ic, c, t, v: rep ? `${s[k] == null ? "—" : s[k]}<small>/10</small>` : "Как надо", chip: gword(mark10(s[k])), extra: rep ? seg10(s[k]) : "" })).join("")}</div>
      ${rep ? `<div class="gx-links">${sheets.map(([k, ic, c, t, n]) => `<button data-info="${k}"><span class="gx-ic ${c}">${gi(ic)}</span><b>${t}</b><em>${n}</em></button>`).join("")}${(rep.problems || []).length ? `<button data-info="slides" class="wide"><span class="gx-ic">${gi("eye")}</span><b>Слайды недели</b><em>›</em></button>` : ""}</div>` : running ? "" : `<div class="card gx-none"><span class="gx-ic">${gi("spark")}</span><b>Разбора ещё нет</b>${admin ? `<button class="btn primary" data-info="set">Настроить</button>` : ""}</div>`}
      ${how}</div>`;
    wireBars("sp-tr", trend, trend.reduce((a, x, i) => x.v != null ? i : a, trend.length - 1)); wireBars("sp-cv", conv, conv.findIndex((x) => x.v != null));

    const crit = (k) => { const [, t] = CRIT.find((x) => x[0] === k), [std, no, yes] = HOWTO[k], list = ((rep || {}).remarks || []).filter((x) => x.criterion === k), cn = ((rep || {}).counts || {})[k];
      info(t, `${rep ? `<div class="gx-big">${s[k] == null ? "—" : s[k]}<small>/10</small>${gword(mark10(s[k]))}</div>${seg10(s[k])}` : ""}
        <h3 class="gx-h3">Как в хорошем отеле</h3><p class="gx-p">${std}</p><div class="gx-pair"><div class="no"><small>Так не надо</small><p>${no}</p></div><div class="yes"><small>Так надо</small><p>${yes}</p></div></div>${list.length || cn ? `<h3 class="gx-h3">У нас</h3>` : ""}${cn ? `<p class="gx-p">${cn.n < 3 ? "Мало чатов, поэтому без оценки." : cn.bad ? `Замечания в ${cn.bad} из ${plural(cn.n, "чата", "чатов", "чатов")}.` : `Без замечаний, ${plural(cn.n, "чат", "чата", "чатов")}.`}</p>` : ""}${list.map((x) => `<div class="gx-note"><p>${esc(x.note)}</p><div>${chat(x.chat)}${x.manager ? `<span>${esc(who(x.manager))}</span>` : ""}</div></div>`).join("")}`); };
    const person = (n) => {
      const x = league.find((y) => y.name === n), p = R.people.find((y) => y.name === n) || {}, m = A && A.managers.find((y) => y.name === n), v = rep && (rep.managers || []).find((y) => y.name === n);
      const hrs = m ? m.hours.map((q, h) => ({ v: q, label: h % 6 === 0 ? String(h) : "", big: plural(q, "ответ", "ответа", "ответов"), small: `${h}:00–${h + 1}:00` })) : null;
      info(p.label || n, `${x ? `<div class="gx-who">${ringsOf(x, 132)}<div><b>${x.points == null ? "—" : x.points}</b><small>из 100</small>${lvl(x.level)}</div></div>
          ${x.badges.length || x.streak > 1 ? `<div class="gx-bds">${x.streak > 1 ? `<span>${gi("fire")}${plural(x.streak, "быстрый день", "быстрых дня", "быстрых дней")} подряд</span>` : ""}${x.badges.map((b) => `<span>${gi(BADGE[b][0])}${BADGE[b][1]}</span>`).join("")}</div>` : ""}
          <div class="gx-crit">${[["speed", "Скорость"], ...CRIT].map(([k, t]) => `<div><span>${t}</span>${seg10(val(x, k) == null ? null : Math.round(val(x, k) / 10))}<b>${val(x, k) == null ? "—" : k === "speed" ? x.speed + "%" : x.marks[k]}</b></div>`).join("")}</div>` : ""}
        ${x && x.spared ? `<p class="gx-p">${plural(x.spared, "вопрос ждал", "вопроса ждали", "вопросов ждали")} ещё до начала смены. В личную оценку не вошли.</p>` : ""}
        ${p.all ? `<h3 class="gx-h3">${{ 7: "За 7 дней", 30: "За 30 дней" }[days] || "За 3 месяца"}</h3>` + kv([["Средний ответ", DUR(p.all.avg)], ["Новому гостю", DUR(p.new.avg)], ["После тишины", DUR(p.return.avg)], ["Ответов на вопросы", p.all.n]]) : ""}
        ${v ? `<div class="gx-note ok"><p>${esc(v.good)}</p></div><div class="gx-note tip"><p>${esc(v.tip)}</p></div>` : ""}
        ${hrs ? `<h3 class="gx-h3">Когда отвечает</h3>${bars("wh-h", hrs)}` : ""}`);
      if (hrs) wireBars("wh-h", hrs, m.hours.indexOf(Math.max(...m.hours)));
    };
    const who2 = (k) => { const l = R.people.filter((p) => p[k].avg != null).sort((a, b) => a[k].avg - b[k].avg); return l.length ? `<h3 class="gx-h3">Кто как отвечает</h3>${kv(l.map((p) => [esc(p.label), DUR(p[k].avg), grade(p[k].avg)[1] === "dn" ? "bad" : ""]))}` : ""; };
    const CHN = { wa: "WhatsApp", wz: "WhatsApp", wac: "WhatsApp", tg: "Telegram", tgbot: "Telegram", ig: "Instagram", fb: "Facebook", bk: "Booking" };
    const SHOW = {
      how: () => info("Как считаем", `<ul class="gx-ul"><li><b>Оценка</b> от 0 до 100: половина — скорость, половина — качество. Пока разбора переписок нет, считается только скорость.</li><li><b>Скорость</b>: доля вопросов с 9 до 22, на которые ответили за 15 минут. Ночные не считаются.</li><li><b>Качество</b>: средний балл разбора переписок за вежливость, чистоту речи, продажи и ясность.</li><li><b>Неделя</b> начинается в понедельник с нуля. Победитель — у кого оценка выше.</li><li><b>Цель</b>: уровень выше, чем был у команды на прошлой неделе.</li><li><b>Чужое ожидание</b>: если вопрос пришёл до начала смены и сотрудник ответил сразу, как вышел, это снижает только оценку команды. Начало смены — первое сообщение после 3 часов тишины.</li><li><b>Уровни</b>: Серебро с 50, Золото с 70, Платина с 85.</li><li><b>Огонёк</b>: дни подряд, когда 80% ответов были быстрыми.</li><li><b>Оценка ИИ</b>: чем меньше чатов с замечаниями, тем выше балл. Правила каждую неделю одни.</li><li><b>После тишины</b>: гость молчал больше суток и написал снова.</li><li>Автоответ не считается. ИИ-ассистент и ответы с телефона в рейтинг не входят.</li></ul>`),
      miss: () => { const l = A && A.leads ? A.leads.lost : []; info("Без ответа", `<div class="gx-big">${miss}</div><p class="gx-p">Новые и вернувшиеся гости, которым не ответили за сутки.</p>${l.length ? `<h3 class="gx-h3">Пропали или ждут</h3><div class="gx-list">${l.map((x) => `<a href="#messages/${x.chat_id}"><span><b>${esc(x.name)}</b><small>${esc(CHN[x.channel] || "")} · ${esc(dtShort(x.at))}</small></span><em class="${x.waiting ? "bad" : ""}">${x.waiting ? "ждёт" : x.minutes == null ? "без ответа" : DUR(x.minutes)}</em></a>`).join("")}</div>` : ""}`); },
      src: () => info("Откуда цифры", `<div class="gx-list">${[["Minor Hotels: 50 секунд", "Сеть Anantara, Avani, NH. Среднее время ответа в чате на сайте, по рассказу Zendesk.", "https://www.zendesk.com/customer/minor-hotels/"], ["Отели люкс: 3 минуты", "Чек-лист LQA, по которому тайные гости проверяют отели люкс: ответить на сообщение за 3 минуты.", "https://public-library.safetyculture.io/products/lqa-brand-standards-2023-unniumqmxrnojsxi"], ["Аренда квартир: 8 минут", "Среднее по WhatsApp, SMS и iMessage, по 1000 переписок на канал. Данные Guesty.", "https://www.guesty.com/blog/importance-of-response-times-in-short-term-rentals/"], ["Шанс ниже в 4 и в 21 раз", "Исследование MIT и InsideSales 2007 года: 15 000 заявок с сайтов, звонки в шести компаниях. Это не отели и не чаты, поэтому смотрите на порядок, а не на точную цифру.", "https://www.mortech.com/hubfs/docs/mit_study.pdf"]].map(([h, d, u]) => `<a href="${u}" target="_blank" rel="noopener"><span><b>${h}</b><small>${d}</small></span></a>`).join("")}</div><p class="gx-p">Цифр Hilton, Marriott и Radisson в открытом доступе мы не нашли. Норму 5 минут поставили сами по этим данным.</p>`),
      tips: () => info("Советы", `<p class="gx-lead">${rt(rep.summary)}</p><ol class="gx-ol">${(rep.recommendations || []).map((x) => `<li>${rt(x)}</li>`).join("")}</ol>${(rep.strengths || []).length ? `<h3 class="gx-h3">Уже хорошо</h3>${rep.strengths.map((x) => `<div class="gx-note ok"><p>${rt(x)}</p></div>`).join("")}` : ""}`),
      problems: () => info("Примеры", (rep.problems || []).map((p) => `<div class="gx-ex2"><div><b>${rt(p.title)}</b>${chat(p.chat)}</div><p class="q">${esc(p.quote)}</p><p class="a">${esc(p.better)}</p><small>${rt(p.why)}</small></div>`).join("") || `<div class="empty-s">Примеров нет</div>`),
      lost: () => info("Вернуть гостей", (rep.lost || []).map((x) => `<div class="gx-note"><p><b>${rt(x.what)}</b></p><p>${rt(x.do)}</p><div>${chat(x.chat)}</div></div>`).join("") || `<div class="empty-s">Возвращать некого</div>`),
      phrases: () => info("Фразы", `<p class="gx-p">Нажмите, чтобы скопировать.</p>${(rep.phrases || []).map((x) => `<button class="rv-ph" data-copy="${esc(x.phrase)}"><small>${esc(x.situation)}</small>${esc(x.phrase)}</button>`).join("")}`, (e) => { const c = e.target.closest("[data-copy]"); if (!c) return; const t = c.dataset.copy; (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject(new Error("no clipboard"))).then(() => toast("Скопировано"), () => toast(t)); }),
      set: () => settings(),
      slides: () => slidesSheet(),
    };
    async function slidesSheet() {  // the review as 3-4 pictures, the same ones the bot posts to the staff group
      let d;
      try { d = await get(`/reviews/${r.id}/slides`); } catch (e) { return toast(e.message); }
      if (!d.count) return info("Слайды недели", `<p class="gx-p">В этом разборе нет примеров для слайдов.</p>`);
      const pics = Array.from({ length: d.count }, (_, i) => `<img src="${API}/reviews/${r.id}/slides/${i + 1}.png?v=${encodeURIComponent(r.created_at || "")}" alt="Слайд ${i + 1} из ${d.count}" width="1080" height="1350" />`).join("");
      const ready = d.bot && d.chat, c = (d.chats || []).find((x) => x.id === d.chat);
      info("Слайды недели", `<div class="gx-slides">${pics}</div>${!admin ? "" : `
        ${d.sent_at ? kv([["Отправлено", esc(dtShort(d.sent_at))], ["Посмотрели", d.seen.length ? esc(d.seen.map((x) => x.name).join(", ")) : "пока никто"], d.waiting.length && ["Ещё не смотрели", esc(d.waiting.join(", ")), "warn"]]) : ""}
        ${d.chats.length > 1 ? `<label class="gx-sw"><span><b>Куда</b></span><select class="field" id="sl-chat">${d.chats.map((x) => `<option value="${x.id}" ${x.id === d.chat ? "selected" : ""}>${esc(x.title)}</option>`).join("")}</select></label>` : ""}
        <label class="gx-sw"><span><b>Отправлять каждую неделю</b><small>${c ? `в «${esc(c.title)}» после разбора, с 10:07` : "рабочая группа не подключена к боту"}</small></span><input type="checkbox" id="sl-on" ${d.on ? "checked" : ""} /></label>
        <button class="btn primary" id="sl-send" ${ready ? "" : "disabled"}>${d.sent_at ? "Отправить ещё раз" : "Отправить в чат"}</button>`}`, () => {});
      if (!admin) return;
      const ch = $("sl-chat");
      if (ch) ch.addEventListener("change", async () => { try { await post("/reviews/slides", { chat: parseInt(ch.value, 10) }); slidesSheet(); } catch (e) { toast(e.message); } });
      $("sl-on").addEventListener("change", async (e) => { try { await post("/reviews/slides", { on: e.target.checked }); toast(e.target.checked ? "Слайды будут уходить каждую неделю" : "Сами больше не уходят"); } catch (err) { toast(err.message); } });
      $("sl-send").addEventListener("click", (e) => { if (!confirm(`Отправить ${plural(d.count, "слайд", "слайда", "слайдов")} в «${c ? c.title : ""}»?`)) return; busy(e.currentTarget, async () => { await post(`/reviews/${r.id}/slides/send${d.sent_at ? "?again=true" : ""}`); toast("Отправлено"); slidesSheet(); }); });
    }
    function settings() {
      info("Настройки разбора", `<label class="gx-sw"><span><b>Видно всем сотрудникам</b></span><input type="checkbox" id="rv-public" ${L.public ? "checked" : ""} /></label>
        <div class="gx-opt"><span class="gx-ic">${gi("spark")}</span><div><b>Разбор делает Claude</b><small>${ag.on ? `Напишите в чат «сделай разбор».${ag.used ? ` Заходил ${esc(dtShort(ag.used))}.` : ""}` : "Бесплатно для CRM. Нужен ключ."}</small></div><button class="btn sm ${ag.on ? "" : "primary"}" id="rv-key">${ag.on ? "Новый ключ" : "Создать ключ"}</button>${ag.on ? `<button class="btn sm" id="rv-key-off">Отключить</button>` : ""}</div>
        <div class="gx-opt"><span class="gx-ic or">${gi("bolt")}</span><div><b>Разбор делает ИИ в CRM</b><small>Платно, со счёта ИИ.</small></div><button class="btn sm" id="rv-run" ${running ? "disabled" : ""}>${running ? "Читает…" : "Запустить"}</button></div>
        <label class="gx-sw"><span><b>Каждый понедельник</b><small>платный разбор сам</small></span><input type="checkbox" id="rv-auto" ${L.auto ? "checked" : ""} /></label>
        <div class="gx-opt"><span class="gx-ic sky">${gi("down")}</span><div><b>Переписки файлом</b><small>Без телефонов и e-mail.</small></div><select class="field" id="rv-days" aria-label="Период"><option value="7">7 дней</option><option value="14">14 дней</option><option value="30">30 дней</option></select><a class="btn sm" id="rv-dl" href="${API}/reviews/export.txt?days=7" download>Скачать</a></div>`, () => {});
      $("rv-days").addEventListener("change", (e) => { $("rv-dl").href = `${API}/reviews/export.txt?days=${e.target.value}`; });
      $("rv-run").addEventListener("click", (e) => { if (!confirm("Разбор оплачивается со счёта ИИ. Начать?")) return; busy(e.currentTarget, async () => { await post("/reviews/run"); st.id = 0; closeModal(); navigate(); }); });
      $("rv-public").addEventListener("change", async (e) => { try { await post("/reviews/public", { on: e.target.checked }); L.public = e.target.checked; toast(e.target.checked ? "Раздел видят все сотрудники" : "Раздел видит только администратор"); } catch (err) { toast(err.message); } });
      $("rv-auto").addEventListener("change", async (e) => { try { await post("/reviews/auto", { on: e.target.checked }); L.auto = e.target.checked; toast(e.target.checked ? "Разбор каждый понедельник включён" : "Еженедельный разбор выключен"); } catch (err) { toast(err.message); } });
      $("rv-key").addEventListener("click", (e) => { if (ag.on && !confirm("Старый ключ перестанет работать. Создать новый?")) return; busy(e.currentTarget, async () => {
        const k = await post("/reviews/key");
        info("Ключ для Claude", `<p class="gx-p">Виден один раз. Скопируйте и вставьте в форму, которую покажет Claude. В сам чат не отправляйте.</p><input class="field mono" id="rk-v" readonly value="${esc(k.key)}" /><div class="row-actions"><button class="btn" id="rk-x">Закрыть</button><button class="btn primary" id="rk-c">Скопировать</button></div>`, () => {});
        $("rk-c").onclick = () => (navigator.clipboard ? navigator.clipboard.writeText(k.key) : Promise.reject(new Error())).then(() => toast("Ключ скопирован"), () => { $("rk-v").focus(); $("rk-v").select(); toast("Выделено — скопируйте"); });
        $("rk-x").onclick = () => closeModal();
        navigate();
      }); });
      const ko = $("rv-key-off"); if (ko) ko.addEventListener("click", () => { if (!confirm("Отключить Claude от CRM? Готовые разборы останутся.")) return; busy(ko, async () => { await del("/reviews/key"); toast("Отключено"); closeModal(); navigate(); }); });
    }
    onMain((e) => {
      const d = e.target.closest("[data-days]"); if (d) { st.days = parseInt(d.dataset.days, 10); navigate(); return; }
      const i = e.target.closest("[data-info]"); if (!i) return;
      showOne(i.dataset.info);
    });
    function showOne(k) {
      if (SHOW[k]) SHOW[k]();
      else if (k.startsWith("who:")) person(k.slice(4));
      else if (k.startsWith("cr:")) crit(k.slice(3));
      else if (k.startsWith("sp:")) { const x = R[k.slice(3)], t = { all: "Средний ответ", new: "Новому гостю", return: "После тишины" }[k.slice(3)];
        info(t, `<div class="gx-big">${DUR(x.avg)}${gword(grade(x.avg))}</div>${kv([["Норма", `до ${NORM} мин`], R.prev[k.slice(3)] != null && ["Было раньше", DUR(R.prev[k.slice(3)])], ["Половина быстрее", DUR(x.median)], ["Днём, 9–22", DUR(x.day)], ["Ночью", DUR(x.night)], ["Вопросов", x.n], k !== "sp:all" && ["Без ответа за сутки", x.missed, x.missed ? "bad" : ""]])}${who2(k.slice(3))}`); }
    }
    const pk = $("rv-pick"); if (pk) pk.addEventListener("change", () => { st.id = parseInt(pk.value, 10); navigate(); });
    if (S.cache.rvOpen) { const k = S.cache.rvOpen; S.cache.rvOpen = ""; if (rep || k.startsWith("sp:")) showOne(k); }
    if (running) setTimeout(() => { if (!stale(seq) && location.hash === "#analytics/review" && $("modal").classList.contains("hidden")) navigate(); }, 5000);
  }

  // ---- «Уборки и приходы» (v125): what the Telegram dashboard showed in «Контроль» —
  // cleanings (time per apartment / maid, walk between apartments), arrivals, shopping list.
  function ymShift(ym, n) { const [y, m] = ym.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; }
  const dur = (m) => { if (m == null) return "—"; const h = Math.floor(m / 60), r = m % 60; return h ? `${h} ч ${String(r).padStart(2, "0")} м` : `${r} мин`; };
  // exact time when the cleaner sent «до», else the estimate between her reports («≈ 48 мин», v139)
  const tm = (exact, est) => exact != null ? dur(exact) : est != null ? "≈ " + dur(est) : "—";
  const som = (v) => Math.round(Number(v) || 0).toLocaleString("ru-RU") + " сум";
  function staffOpts(names, cur) { return `<datalist id="pl-names">${(names || []).map((n) => `<option value="${esc(n)}"></option>`).join("")}</datalist>`; }
  function penaltyForm(kind, who, names) {
    modal(`<h2>${kind === "bonus" ? "Премия" : "Штраф"}</h2>
      <div class="seg" id="pf-kind" style="margin-bottom:10px"><button data-k="fine" class="${kind !== "bonus" ? "is-on" : ""}">Штраф</button><button data-k="bonus" class="${kind === "bonus" ? "is-on" : ""}">Премия</button></div>
      <label class="lbl">Сотрудник</label><input class="field" id="pf-who" list="pl-names" value="${esc(who || "")}" autocomplete="off" />${staffOpts(names)}
      <label class="lbl">Сумма, сум</label><input class="field" id="pf-sum" inputmode="numeric" placeholder="50 000" />
      <label class="lbl">Причина</label><input class="field" id="pf-why" maxlength="200" placeholder="Например: опоздание, не прислала отчёт по B-103" />
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="pf-ok">Записать</button></div>`);
    let k = kind === "bonus" ? "bonus" : "fine";
    $("pf-kind").onclick = (e) => { const b = e.target.closest("[data-k]"); if (!b) return; k = b.dataset.k; $("pf-kind").querySelectorAll("button").forEach((x) => x.classList.toggle("is-on", x === b)); $("modal-card").querySelector("h2").textContent = k === "bonus" ? "Премия" : "Штраф"; };
    $("pf-ok").onclick = (e) => busy(e.currentTarget, async () => {
      const amount = Number(val("pf-sum").replace(/[^\d.,]/g, "").replace(",", "."));
      if (!val("pf-who") || !(amount > 0)) { toast("Укажите сотрудника и сумму"); return; }
      await post("/staff/penalties", { kind: k, staff: val("pf-who"), amount, reason: val("pf-why") });
      closeModal(); toast(k === "bonus" ? "Премия записана" : "Штраф записан"); navigate();
    });
  }
  function cleanedForm(apt, day, names) {
    modal(`<h2>${esc(apt)} убрана · ${esc(dShort(day))}</h2>
      <p class="muted small">Отчёта в Telegram не было, но уборка сделана — она засчитается без времени.</p>
      <label class="lbl">Кто убирал (необязательно)</label><input class="field" id="cf-who" list="pl-names" autocomplete="off" />${staffOpts(names)}
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="cf-ok">Засчитать уборку</button></div>`);
    $("cf-ok").onclick = (e) => busy(e.currentTarget, async () => {
      await post("/staff/cleanings", { apartment: apt, date: day, staff: val("cf-who") });
      closeModal(); toast(`${apt}: уборка засчитана`); navigate();
    });
  }
  function fixCleaning(id, apt, pickApt) {
    modal(`<h2>Уборка ${esc(apt)}</h2>
      <p class="muted small">Если горничная ошиблась номером — выберите правильную квартиру. Если это не уборка — удалите.</p>
      <div class="row-actions"><button class="btn danger" id="fx-del">Удалить</button><button class="btn" data-close>Отмена</button><button class="btn primary" id="fx-apt">Другая квартира</button></div>`);
    $("fx-apt").onclick = () => pickApt(apt, async (v) => { try { await patch(`/staff/cleanings/${id}`, { apartment: v }); toast(`Перенесено на ${v}`); navigate(); } catch (err) { toast(err.message); } });
    $("fx-del").onclick = (e) => { if (!confirm("Удалить эту уборку?")) return; busy(e.currentTarget, async () => { await del(`/staff/cleanings/${id}`); closeModal(); toast("Уборка удалена"); navigate(); }); };
  }
  function payForm(who) {
    const r = ((S.cache.staffTeam || {}).people || []).find((x) => x.staff === who) || {};
    modal(`<h2>Выплата · ${esc(who)}</h2>
      <label class="lbl">Сумма, сум</label><input class="field" id="pp-sum" inputmode="numeric" value="${r.balance > 0 ? Math.round(r.balance) : ""}" />
      <label class="lbl">Комментарий</label><input class="field" id="pp-note" maxlength="200" placeholder="аванс, зарплата за ноябрь…" />
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="pp-ok">Записать выплату</button></div>`);
    $("pp-ok").onclick = (e) => busy(e.currentTarget, async () => {
      const amount = Number(val("pp-sum").replace(/[^\d.,]/g, "").replace(",", "."));
      if (!(amount > 0)) { toast("Укажите сумму"); return; }
      await post("/staff/pay", { staff: who, amount, note: val("pp-note") });
      closeModal(); toast("Выплата записана"); navigate();
    });
  }
  function termsForm(who, sal) {
    modal(`<h2>Оклад · ${esc(who)}</h2><label class="lbl">Оклад в месяц, сум</label><input class="field" id="pt-sum" inputmode="numeric" value="${Math.round(Number(sal) || 0) || ""}" />
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="pt-ok">Сохранить</button></div>`);
    $("pt-ok").onclick = (e) => busy(e.currentTarget, async () => {
      const salary = Number(val("pt-sum").replace(/[^\d.,]/g, "").replace(",", ".")) || 0;
      await post("/staff/terms", { staff: who, salary });
      closeModal(); toast("Оклад сохранён"); navigate();
    });
  }
  function byDate(rows, row, limit) {
    const days = [...new Set(rows.map((r) => r.date))];
    const shown = limit ? days.slice(0, limit) : days;
    return shown.map((d) => `<div class="pl-day"><div class="pl-dh">${esc(dShort(d))}<span>${esc(C.WD ? C.WD[new Date(d + "T00:00").getDay()] : "")}</span></div>${rows.filter((r) => r.date === d).map(row).join("")}</div>`).join("")
      + (limit && days.length > limit ? `<button class="btn ghost pl-more" data-more="1">Показать все дни (${days.length})</button>` : "");
  }
  async function staffTab(tabs) {
    const seq = S.navSeq;
    const thisYm = todayIso().slice(0, 7);
    const st = S.cache.staff || { view: "clean", ym: thisYm };
    if (st.view === "days") st.view = "clean";
    S.cache.staff = st;
    const [y, m] = st.ym.split("-").map(Number);
    const VIEWS = [["clean", "Уборки"], ["att", "Приходы"], ["team", "Команда"], ["buy", "Закупки"]];
    const nav = `<div class="gx-bar"><div class="seg" id="pl-seg">${VIEWS.map(([k, t]) => `<button data-view="${k}" class="${st.view === k ? "is-on" : ""}">${t}</button>`).join("")}</div>${st.view === "buy" ? "" : `<div class="gx-per"><button data-mon="-1" aria-label="Предыдущий месяц">‹</button><div><b>${MONTHS_NOM[m - 1]}${y === new Date().getFullYear() ? "" : " " + y}</b><small>${st.ym === thisYm ? `1–${new Date().getDate()} ${MONTHS_FULL[m - 1]}` : "весь месяц"}</small></div><button data-mon="1" aria-label="Следующий месяц" ${st.ym >= thisYm ? "disabled" : ""}>›</button></div>`}</div>`;
    const av = (n) => `<span class="gx-av sm"><em>${esc((n || "?").trim().charAt(0).toUpperCase())}</em></span>`;
    const none = (ic, t, sub) => `<div class="card gx-none"><span class="gx-ic">${gi(ic)}</span><b>${t}</b>${sub ? `<small>${sub}</small>` : ""}</div>`;
    const SHOW = {};
    let body = "", after = null;
    if (st.view === "clean") {
      const [d, w] = await Promise.all([get(`/staff/cleaning?month=${st.ym}`), get(`/staff/days?month=${st.ym}`)]);
      if (stale(seq)) return;
      S.cache.staffDays = w;
      const t = w.totals, pv = d.prev, aAvg = (a) => a.avg != null ? a.avg : a.est_med;
      const line = (mk, r, txt, cls, act) => `<div class="pl-r"><span class="pl-mk ${cls || ""}">${gi(mk)}</span><span class="pl-apt">${esc(r.apartment)}</span><span class="pl-who">${esc(r.staff || r.guest || "")}</span><span class="pl-t ${cls || ""}">${txt}</span>${act || ""}</div>`;
      const fix = (r) => r.id ? `<button class="pl-ed" data-sfix="${r.id}" data-apt="${esc(r.apartment)}" aria-label="Исправить">✎</button>` : "";
      const rNum = (r) => line("q", { apartment: "?", staff: r.staff }, `без номера · ${esc(r.time || "")}`, "warn", `<span class="pl-acts2"><a class="btn sm" href="/api/crm/staff/reports/${r.id}/media" target="_blank" rel="noopener">Смотреть</a><button class="btn sm primary" data-rep="${r.id}">Квартира?</button></span>`);
      const rMiss = (r, date) => line("no", r, `нет отчёта`, "bad", `<button class="btn sm" data-clean="${esc(r.apartment)}" data-day="${date}">Убрано</button>`);
      const dayHtml = (x) => `<div class="pl-log">${x.unnumbered.map(rNum).join("")}${x.missed.map((r) => rMiss(r, x.date)).join("")}
          ${x.waiting.map((r) => line("clock", r, `ждём${r.departure ? ` · выезд ${esc(r.departure)}` : ""}`, "warn")).join("")}
          ${x.late.map((r) => line("back", r, `на следующий день${r.end ? ` в ${esc(r.end)}` : ""}`, "warn", fix(r))).join("")}
          ${x.done.map((r) => line("ok", r, r.start ? `${esc(r.start)}–${esc(r.end || "")}` : r.end ? `в ${esc(r.end)}` : "убрано", "ok", fix(r))).join("")}
          ${x.extra.map((r) => line("broom", r, `без выезда${r.end ? ` · ${esc(r.end)}` : ""}`, "", fix(r))).join("")}</div>`;
      const byDay = Object.fromEntries(w.days.map((x) => [x.date, x]));
      const n = new Date(y, m, 0).getDate(), lead = (new Date(y, m - 1, 1).getDay() + 6) % 7, today = todayIso();
      let cal = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"].map((q) => `<small>${q}</small>`).join("") + "<i></i>".repeat(lead);
      for (let q = 1; q <= n; q++) {
        const ds = `${st.ym}-${C.pad(q)}`, x = byDay[ds];
        const k = !x ? "" : x.missed.length ? "bad" : x.unnumbered.length || x.waiting.length ? "warn" : x.late.length ? "late" : x.done.length || x.extra.length ? "ok" : "";
        cal += `<button ${x ? `data-info="day:${ds}"` : "disabled"} class="${ds === today ? "tod" : ""}" aria-label="${q}: ${{ bad: "есть пропуск", warn: "нужно проверить", late: "убрано на следующий день", ok: "всё убрано" }[k] || "уборок не было"}">${q}<em class="${k}"></em></button>`;
      }
      const todo = w.days.flatMap((x) => [...x.unnumbered.map((r) => [x.date, rNum(r)]), ...x.missed.map((r) => [x.date, rMiss(r, x.date)])]);
      const todoHtml = (l) => { let last = ""; return l.map(([ds, h]) => { const hd = ds !== last ? `<div class="pl-dh">${esc(dShort(ds))}</div>` : ""; last = ds; return hd + h; }).join(""); };
      const time = d.avg != null ? d.avg : d.est_avg, ptime = pv.avg != null ? pv.avg : pv.est_avg;
      const done = t.done + t.late, share = t.due - t.waiting > 0 ? Math.round(100 * done / (t.due - t.waiting)) : null;
      const maxC = Math.max(1, ...d.staff.map((r) => r.count));
      const apts = d.apartments.filter((a) => aAvg(a) != null).sort((a, b) => aAvg(b) - aAvg(a)).map((a) => ({ k: "ap:" + a.apartment, name: a.apartment, v: aAvg(a), text: tm(a.avg, a.est_med) }));
      if (!d.total && !w.days.length) body = none("broom", "Уборок пока нет");
      else body = `<div class="gx-hero"><div class="card gx-team">${gauge(share, share == null ? "—" : share + "%", "выездов убрано")}<div class="gx-lvrow"><span>${done} из ${t.due}</span></div></div>
          <div class="gx-tiles">${gtile({ k: "log", ic: "broom", t: "Уборок", v: d.total, chip: pv.total != null ? gchip(d.total - pv.total, "") : "" })}${gtile({ ic: "clock", c: "sky", t: "Среднее время", v: tm(d.avg, d.est_avg), chip: time != null && ptime != null ? gchip(time - ptime, " мин", "down") : "" })}${gtile({ k: t.missed ? "todo" : "", ic: "no", c: t.missed ? "re" : "gr", t: "Нет отчёта", v: t.missed })}${gtile({ k: t.unnumbered ? "todo" : "", ic: "q", c: t.unnumbered ? "or" : "gr", t: "Без номера", v: t.unnumbered || 0 })}</div></div>
        <div class="gx-2">
          <div class="card"><div class="ch"><h3>Календарь</h3><span class="gx-lg"><i class="ok"></i>убрано <i class="warn"></i>проверить <i class="bad"></i>пропуск</span></div><div class="gx-cal">${cal}</div></div>
          <div class="card"><div class="ch"><h3>Горничные</h3></div>${d.staff.length ? `<div class="gx-league">${d.staff.map((r) => `<button data-info="cl:${esc(r.staff)}">${av(r.staff)}<span class="m"><b>${esc(r.staff)}</b><span class="gx-line"><i style="width:${100 * r.count / maxC}%"></i></span></span><span class="pt"><b>${r.count}</b><small>${tm(r.avg, r.est_med)}</small></span></button>`).join("")}</div>` : `<div class="empty-s">Отчётов нет</div>`}</div>
        </div>
        ${todo.length ? `<div class="card" id="pl-todo"><div class="ch"><h3>Нужно поправить</h3><span class="gx-lg">${todo.length}</span></div><div class="pl-log">${todoHtml(todo.slice(0, 5))}</div>${todo.length > 5 ? `<button class="gx-all" data-info="todo">Все ${todo.length}</button>` : ""}</div>` : ""}
        ${apts.length ? `<div class="card"><div class="ch"><h3>Дольше всего убирают</h3></div>${rank(apts.slice(0, 5))}${apts.length > 5 ? `<button class="gx-all" data-info="apts">Все ${apts.length}</button>` : ""}</div>` : ""}`;
      const logRow = (r) => { const q = r.open ? "ещё идёт" : r.forced ? "не закрыта" : r.no_before ? (r.est_min != null ? `в ${esc(r.end)} · <b>≈ ${dur(r.est_min)}</b>` : `в ${esc(r.end)}`) : `${esc(r.start)}–${esc(r.end)} · <b>${dur(r.duration_min)}</b>`; return `<div class="pl-r"><span class="pl-apt">${esc(r.apartment)}</span><span class="pl-who">${esc(r.staff)}</span><span class="pl-t ${r.forced ? "bad" : ""}">${q}</span></div>`; };
      const log = (f) => { const l = d.log.filter(f); return l.length ? `<div class="pl-log">${byDate(l, logRow, 0)}</div>` : `<div class="empty-s">Отчётов нет</div>`; };
      SHOW.log = () => info("Журнал уборок", log(() => true), act);
      SHOW.todo = () => info("Нужно поправить", `<div class="pl-log">${todoHtml(todo)}</div>`, act);
      SHOW.apts = () => info("Время по квартирам", rank(apts), act);
      SHOW.open = (k) => {
        if (k.startsWith("day:")) { const x = byDay[k.slice(4)]; info(dShort(x.date), x.due || x.extra.length || x.unnumbered.length ? dayHtml(x) : `<div class="empty-s">Уборок не было</div>`, act); }
        if (k.startsWith("ap:")) { const a = d.apartments.find((q) => q.apartment === k.slice(3)); info(a.apartment, `<div class="gx-big">${tm(a.avg, a.est_med)}</div>${kv([["Уборок", a.count], ["Быстрее всего", tm(a.min, a.est_min)], ["Дольше всего", tm(a.max, a.est_max)]])}${log((q) => q.apartment === a.apartment)}`, act); }
        if (k.startsWith("cl:")) { const r = d.staff.find((q) => q.staff === k.slice(3)), p = pv.staff[r.staff]; info(r.staff, `<div class="gx-big">${plural(r.count, "уборка", "уборки", "уборок")} ${p ? gchip(r.count - p.count, "") : ""}</div>${kv([["Среднее время", tm(r.avg, r.est_med)], ["Быстрее всего", tm(r.min, r.est_min)], ["Дольше всего", tm(r.max, r.est_max)], r.travel_avg != null && ["Переход", dur(r.travel_avg), r.travel_avg > 60 ? "warn" : ""], r.no_before && ["Без отчёта «до»", r.no_before], r.forced && ["Не закрыто", r.forced, "bad"]])}${log((q) => q.staff === r.staff)}`, act); }
      };
      SHOW.how = () => info("Как считаем", `<ul class="gx-ul"><li>Выезды берутся из шахматки, уборки — из отчётов горничных в Telegram. Засчитывается день выезда и следующий день.</li><li>Время точное, если перед уборкой прислали «до 103».</li><li>Знак ≈ — оценка по времени между двумя отчётами одной горничной.</li><li>Стрелки сравнивают с теми же днями прошлого месяца.</li><li>Ошибку можно исправить: «Убрано», «Квартира?» или ✎.</li></ul>`);
    } else if (st.view === "att") {
      const d = await get(`/staff/attendance?month=${st.ym}`);
      if (stale(seq)) return;
      const t = d.totals, pv = d.prev;
      const row = (r) => `<div class="pl-r"><span class="pl-mk ${r.status === "absent" ? "bad" : r.status === "late" ? "warn" : "ok"}">${gi(r.status === "absent" ? "no" : r.status === "late" ? "late" : "ok")}</span><span class="pl-who">${esc(r.staff)}</span><span class="pl-t">${r.status === "absent" ? `<span class="bad">неявка</span>` : `<b>${esc(r.time || "")}</b>${r.status === "late" ? ` <span class="warn">+${dur(r.late_minutes)}</span>` : ""}`}${r.lat != null ? ` <a class="pl-loc${r.far ? " warn" : ""}" href="https://maps.google.com/?q=${r.lat},${r.lng}" target="_blank" rel="noopener" title="Открыть на карте">${r.dist_m < 1000 ? r.dist_m + " м" : (r.dist_m / 1000).toFixed(1).replace(".", ",") + " км"}</a>` : ""}</span></div>`;
      if (!d.rows.length) body = none("clock", "Отметок о приходе нет");
      else body = `<div class="gx-hero"><div class="card gx-team">${gauge(t.ok_pct, t.ok_pct == null ? "—" : t.ok_pct + "%", "пришли вовремя")}<div class="gx-lvrow"><span>${t.ok} из ${t.days}</span>${pv.ok_pct != null && t.ok_pct != null ? gchip(t.ok_pct - pv.ok_pct, " п.") : ""}</div></div>
          <div class="gx-tiles">${gtile({ k: "log", ic: "cal", t: "Выходов", v: t.days })}${gtile({ ic: "late", c: "or", t: "Опозданий", v: t.late, chip: pv.late != null ? gchip(t.late - pv.late, "", "down") : "" })}${gtile({ ic: "no", c: "re", t: "Неявок", v: t.absent, chip: pv.absent != null ? gchip(t.absent - pv.absent, "", "down") : "" })}${gtile({ ic: "clock", c: "sky", t: "Всего опоздали на", v: dur(t.late_min) })}</div></div>
        <div class="card"><div class="ch"><h3>Сотрудники</h3><span class="gx-lg"><i class="ok"></i>вовремя <i class="warn"></i>опоздали <i class="bad"></i>неявка</span></div><div class="gx-league">${d.rows.slice().sort((a, b) => b.ok / Math.max(1, b.days + b.absent) - a.ok / Math.max(1, a.days + a.absent)).map((r) => { const n = Math.max(1, r.days + r.absent), w = (v, c) => v ? `<i class="${c}" style="flex:${v}"></i>` : ""; return `<button data-info="at:${esc(r.staff)}">${av(r.staff)}<span class="m"><b>${esc(r.staff)}</b><span class="gx-stack">${w(r.ok, "ok")}${w(r.late, "warn")}${w(r.absent, "bad")}</span></span><span class="pt"><b>${Math.round(100 * r.ok / n)}%</b><small>${esc(r.avg_arrival || "")}</small></span></button>`; }).join("")}</div></div>`;
      SHOW.log = () => info("Журнал приходов", `<div class="pl-log">${byDate(d.log, row, 0)}</div>`, act);
      SHOW.open = (k) => { const r = d.rows.find((q) => q.staff === k.slice(3)); if (!r) return; info(r.staff, `${kv([["Вовремя", r.ok, "ok"], ["Опозданий", r.late + (r.late_min ? ` · ${dur(r.late_min)}` : ""), r.late ? "warn" : ""], ["Неявок", r.absent, r.absent ? "bad" : ""], ["Обычно приходит", esc(r.avg_arrival || "—")], r.far && ["Отметка не у объекта", r.far, "warn"]])}<div class="pl-log">${byDate(d.log.filter((q) => q.staff === r.staff), row, 0)}</div>`, act); };
      SHOW.how = () => info("Как считаем", `<ul class="gx-ul"><li>Сотрудники отмечаются в боте геолокацией.</li><li>Неявка — день без отметки.</li><li>Рядом со временем — расстояние от места отметки до объекта.</li><li>Стрелки сравнивают с теми же днями прошлого месяца.</li></ul>`);
    } else if (st.view === "team") {
      const d = await get(`/staff/team?month=${st.ym}`);
      if (stale(seq)) return;
      st.names = d.names; S.cache.staffTeam = d;
      const t = d.totals, KC = { presence: ["Явка", "#5B47E0"], on_time: ["Вовремя", "#0FA37F"], reports: ["Отчёты", "#F08A24"] };
      const part = (r, k) => (r.parts.find((x) => x.key === k) || {}).pct;
      const rg = (r, size) => rings(Object.keys(KC).map((k) => ({ v: part(r, k), c: KC[k][1] })), size, Object.keys(KC).map((k) => `${KC[k][0]} ${part(r, k) == null ? "нет данных" : part(r, k) + "%"}`).join(", "));
      const ppl = d.people.slice().sort((a, b) => (b.kpi == null ? -1 : b.kpi) - (a.kpi == null ? -1 : a.kpi));
      body = `<div class="gx-tiles q">${gtile({ hero: true, ic: "money", t: "Осталось выплатить", v: somS(t.balance) })}${gtile({ k: "pays", ic: "ok", c: "gr", t: "Выплачено", v: somS(t.paid) })}${gtile({ k: "pens", ic: "heart", c: "sky", t: "Премии", v: somS(t.bonuses) })}${gtile({ k: "pens", ic: "late", c: "re", t: "Штрафы", v: somS(t.fines) })}</div>
        <div class="card"><div class="ch"><h3>Рейтинг команды</h3><span class="gx-lg">${Object.values(KC).map(([n, c]) => `<i style="background:${c}"></i>${n} `).join("")}</span></div>${ppl.length ? `<div class="gx-league">${ppl.map((r, i) => `<button data-info="tm:${esc(r.staff)}"><span class="gx-av">${rg(r, 60)}<em>${esc(r.staff.trim().charAt(0).toUpperCase())}</em></span><span class="m"><b>${r.kpi != null ? `<i class="gx-pl p${i + 1}">${i + 1}</i>` : ""}${esc(r.staff)}</b><span><small>${r.due ? `к выплате ${somS(r.due)}` : ""}</small></span></span><span class="pt"><b>${r.kpi != null ? r.kpi : "—"}</b></span></button>`).join("")}</div>` : `<div class="empty-s">За этот месяц данных нет</div>`}</div>`;
      const pens = () => d.penalties.length ? d.penalties.map((x) => `<div class="pl-r"><span class="pl-mk ${x.kind === "bonus" ? "ok" : "bad"}">${gi(x.kind === "bonus" ? "heart" : "late")}</span><span class="pl-who"><b>${esc(x.staff)}</b> <span class="muted small">${esc(x.reason || "")}</span></span><span class="pl-t"><b class="${x.kind === "bonus" ? "ok" : "bad"}">${x.kind === "bonus" ? "+" : "−"}${som(x.amount)}</b> <span class="muted small">${esc(dShort(x.at))}</span></span><button class="pl-del" data-pdel="${x.id}" aria-label="Удалить">×</button></div>`).join("") : `<div class="empty-s">За месяц записей нет</div>`;
      SHOW.pens = () => info("Премии и штрафы", `<div class="pl-acts"><button class="btn" data-pen="bonus" data-who="">+ Премия</button><button class="btn" data-pen="fine" data-who="">− Штраф</button></div><div class="pl-log">${pens()}</div>`, act);
      SHOW.pays = () => info("Выплаты", `<div class="pl-log">${d.payments.length ? d.payments.map((x) => `<div class="pl-r"><span class="pl-who"><b>${esc(x.staff)}</b> <span class="muted small">${esc(x.note || "")}</span></span><span class="pl-t"><b>${som(x.amount)}</b> <span class="muted small">${esc(dShort(x.at))}</span></span><button class="pl-del" data-paydel="${x.id}" aria-label="Удалить">×</button></div>`).join("") : `<div class="empty-s">Выплат за месяц нет</div>`}</div>`, act);
      SHOW.open = (k) => { const r = d.people.find((q) => q.staff === k.slice(3)); if (!r) return;
        info(r.staff, `<div class="gx-who">${rg(r, 132)}<div><b>${r.kpi != null ? r.kpi : "—"}</b><small>из 100</small></div></div>
          <div class="gx-crit">${r.parts.map((x) => `<div><span>${esc((KC[x.key] || [x.label])[0])}</span>${seg10(Math.round((x.pct || 0) / 10))}<b>${x.pct}%</b></div>`).join("")}</div>
          ${kv([r.cleanings && ["Уборок", `${r.cleanings} · ${tm(r.avg, r.est_med)}`], r.late && ["Опозданий", r.late, "warn"], r.absent && ["Неявок", r.absent, "bad"], ["Оклад", `<button class="lnk" data-terms="${esc(r.staff)}" data-sal="${r.salary || 0}">${som(r.salary)} ✎</button>`], r.bonuses && ["Премии", "+" + som(r.bonuses), "ok"], r.fines && ["Штрафы", "−" + som(r.fines), "bad"], ["Выплачено", som(r.paid)], ["Осталось", som(r.balance), r.balance > 0 ? "warn" : ""]])}
          <div class="pl-acts"><button class="btn" data-pen="bonus" data-who="${esc(r.staff)}">+ Премия</button><button class="btn" data-pen="fine" data-who="${esc(r.staff)}">− Штраф</button><button class="btn primary" data-pay="${esc(r.staff)}">Выплата</button></div>`, act); };
      SHOW.how = () => info("Как считаем", `<ul class="gx-ul"><li><b>Оценка</b> — среднее трёх колец.</li><li><b>Явка</b>: дни с отметкой, а не неявки.</li><li><b>Вовремя</b>: приход до ${esc(d.shift_start || "начала смены")}.</li><li><b>Отчёты</b>: уборки, где прислали и «до», и «после».</li><li>Осталось = оклад + премии − штрафы − выплаты.</li></ul>`);
    } else {
      const d = await get("/staff/supplies");
      if (stale(seq)) return;
      const row = (r, bought) => `<div class="pl-r pl-buy${bought ? " done" : ""}"><button class="pl-chk" data-buy="${r.id}" data-b="${bought ? 0 : 1}" aria-label="${bought ? "Вернуть в список" : "Куплено"}">${bought ? "✓" : ""}</button>
        <span class="pl-who">${esc(r.item)}${r.qty > 1 ? ` <b>×${r.qty}</b>` : ""}</span><span class="pl-t muted small">${r.apartment ? `${esc(r.apartment)} · ` : ""}${esc(r.staff_name || "")} · ${esc(dShort(bought ? r.bought_at : r.created_at))}</span>
        <button class="pl-del" data-sdel="${r.id}" aria-label="Удалить">×</button></div>`;
      body = `<div class="card"><form id="pl-add" class="pl-form"><input id="pl-item" maxlength="80" placeholder="Что купить" autocomplete="off" /><input id="pl-qty" type="number" inputmode="numeric" min="1" placeholder="Кол-во" /><input id="pl-apt" maxlength="20" placeholder="Квартира" /><button class="btn primary">Добавить</button></form></div>
        ${d.open.length ? `<div class="card"><div class="ch"><h3>Купить</h3><span class="gx-lg">${d.open.length}</span></div><div class="pl-log">${d.open.map((r) => row(r, false)).join("")}</div></div>` : none("bag", "Список пуст")}
        ${d.bought.length ? `<details class="card pl-bought"><summary><h3>Куплено · ${d.bought.length}</h3></summary><div class="pl-log">${d.bought.map((r) => row(r, true)).join("")}</div></details>` : ""}`;
      SHOW.how = () => info("Как добавить", `<ul class="gx-ul"><li>Горничные пишут боту: «нужно 103 полотенца 2, шампунь».</li><li>Строки «купить…» и «нет…» из темы «Поломки» попадают сюда сами.</li></ul>`);
    }
    $("main").innerHTML = `<div class="gx pl-wrap">${gHead(tabs)}${nav}${body}${SHOW.how ? how : ""}</div>`;
    $("pl-seg").addEventListener("click", (e) => { const b = e.target.closest("[data-view]"); if (!b || b.dataset.view === st.view) return; st.view = b.dataset.view; navigate(); });
    const f = $("pl-add");
    if (f) f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const item = $("pl-item").value.trim();
      if (!item) { $("pl-item").focus(); return; }
      try { await post("/staff/supplies", { item, qty: parseInt($("pl-qty").value, 10) || 1, apartment: $("pl-apt").value.trim() || null }); navigate(); }
      catch (err) { toast(err.message); }
    });
    onMain(act);
    // the same buttons work on the page and inside a sheet; a finished action closes the sheet
    async function act(e) {
      const redo = () => { closeModal(); navigate(); };
      const inf = e.target.closest("[data-info]");
      if (inf) { const k = inf.dataset.info; if (SHOW[k]) SHOW[k](); else if (k && SHOW.open) SHOW.open(k); return; }
      const mon = e.target.closest("[data-mon]");
      if (mon && !mon.disabled) { st.ym = ymShift(st.ym, parseInt(mon.dataset.mon, 10)); return navigate(); }
      const dd = S.cache.staffDays || {}, aptList = (dd.apartments || []).filter((a) => /\d/.test(a));
      const pickApt = (cur, fn) => aptPicker(aptList, cur, (v) => { if (aptList.includes(v)) fn(v); }, true);
      const rp = e.target.closest("[data-rep]");
      if (rp) return pickApt("", async (apt) => { try { await post(`/staff/reports/${rp.dataset.rep}`, { apartment: apt }); toast(`Засчитано: ${apt}`); redo(); } catch (err) { toast(err.message); } });
      const cn = e.target.closest("[data-clean]");
      if (cn) return cleanedForm(cn.dataset.clean, cn.dataset.day, (S.cache.staffTeam || {}).names);
      const sf = e.target.closest("[data-sfix]");
      if (sf) return fixCleaning(sf.dataset.sfix, sf.dataset.apt, pickApt);
      const pn = e.target.closest("[data-pen]");
      if (pn) return penaltyForm(pn.dataset.pen, pn.dataset.who, st.names);
      const py = e.target.closest("[data-pay]");
      if (py) return payForm(py.dataset.pay);
      const tr = e.target.closest("[data-terms]");
      if (tr) return termsForm(tr.dataset.terms, tr.dataset.sal);
      const pd = e.target.closest("[data-pdel]");
      if (pd) { if (!confirm("Удалить эту запись?")) return; try { await del(`/staff/penalties/${pd.dataset.pdel}`); redo(); } catch (err) { toast(err.message); } return; }
      const pyd = e.target.closest("[data-paydel]");
      if (pyd) { if (!confirm("Удалить эту выплату?")) return; try { await del(`/staff/pay/${pyd.dataset.paydel}`); redo(); } catch (err) { toast(err.message); } return; }
      const bu = e.target.closest("[data-buy]");
      if (bu) { try { await patch(`/staff/supplies/${bu.dataset.buy}`, { bought: bu.dataset.b === "1" }); navigate(); } catch (err) { toast(err.message); } return; }
      const sd = e.target.closest("[data-sdel]");
      if (sd) { try { await del(`/staff/supplies/${sd.dataset.sdel}`); navigate(); } catch (err) { toast(err.message); } }
    }
  }

  async function debtsTab(tabs) {
    const seq = S.navSeq;
    const st = S.cache.debts || { past: false };
    S.cache.debts = st;
    const d = await get(`/debts${st.past ? "?past=1" : ""}`);
    if (stale(seq)) return;
    const items = (d.items || []).filter((x) => st.past ? x.when === "past" : x.when !== "past");
    const WHEN = { now: ["живёт сейчас", "b-acc"], next: ["заезд впереди", "b-blue"], past: ["выехал", "b-grey"] };
    const sum = st.past ? d.past_total : d.total;
    $("main").innerHTML = `<div class="gx">${gHead(tabs, `<div class="seg" id="db-seg"><button data-past="0" class="${st.past ? "" : "is-on"}">Сейчас и впереди</button><button data-past="1" class="${st.past ? "is-on" : ""}">Выехали</button></div>`)}
      <div class="gx-tiles two">${gtile({ hero: true, ic: "money", t: st.past ? "Не отмечено оплаченным" : "Нам должны", v: usd(sum || 0) })}${gtile({ ic: "cal", c: "sky", t: "Броней с долгом", v: items.length })}</div>
      ${items.length ? `<div class="card gx-debts">${items.map((x) => { const w = WHEN[x.when] || WHEN.next, p = x.amount ? clamp(100 * (x.paid || 0) / x.amount) : 0; return `<button data-bopen="${x.id}"><b class="a">${esc(x.apartment)}</b><span class="m"><b>${esc(x.guest || "Гость")}</b><small>${esc(dShort(x.checkin))} – ${esc(dShort(x.checkout))}</small></span><span class="badge ${w[1]}">${w[0]}</span><b class="s">${usd(x.debt)}</b><span class="gx-line"><i style="width:${p}%"></i></span><small class="p">оплачено ${usd(x.paid || 0)} из ${usd(x.amount)}</small></button>`; }).join("")}</div>`
        : `<div class="card gx-none"><span class="gx-ic gr">${gi("ok")}</span><b>Долгов нет</b></div>`}
      ${how}</div>`;
    onMain((e) => {
      const p = e.target.closest("[data-past]"); if (p) { st.past = p.dataset.past === "1"; navigate(); return; }
      if (e.target.closest("[data-info]")) return info("Как считаем", `<ul class="gx-ul"><li>Долг — сумма брони минус то, что RealtyCalendar знает об оплате.</li><li>«Выехали» — гости за последние 60 дней. Часто это оплата, которую не отметили в RealtyCalendar.</li></ul>`);
      const bo = e.target.closest("[data-bopen]"); if (bo) { e.preventDefault(); openBooking(parseInt(bo.dataset.bopen, 10)); }
    });
  }

  // ---- «Подключения»: one card per service, green works / orange needs action / grey off.
  // The technical pages (keys, QR, logs) stay behind «Подробнее» (Каналы / Интеграции).
  // ---- v127: Instagram + Facebook wizard: one Page token serves both, no .env, no restart ----------
  // ---- «Цены на сайт» (v143): prices from the chessboard on the website through one embeddable script ----
  function widgetScript() {
    if (window.NovaPrices) return Promise.resolve();
    return new Promise((ok, bad) => { const sc = document.createElement("script"); sc.src = `/widget/prices.js?v=${window.NH_VERSION || ""}`; sc.onload = ok; sc.onerror = bad; document.head.appendChild(sc); });
  }
  // v157: the source code on GitHub becomes private without cutting the server off from its updates
  async function repoWizard() {
    let a;
    try { a = (await get("/update")).access; } catch (e) { return toast(e.message); }
    const gh = `https://github.com/${(a && a.repo) || ""}/settings`;
    const ok = a && a.fresh && a.by_key, done = ok && !a.open;
    const step = (n, on, t, body) => `<li class="${on ? "ok" : ""}"><i>${on ? gi("ok") : n}</i><div><b>${t}</b>${body || ""}</div></li>`;
    info("Закрыть код CRM", !a || !a.key ? `<p class="gx-p">Сервер готовит ключ. Откройте это окно через 10–20 минут.</p>` : `
      <p class="gx-p">${done ? "Готово. Код видите только вы, обновления ставятся как раньше." : "Сейчас код CRM может прочитать любой человек. Закроем за три шага."}</p>
      <ol class="rp-steps">
        ${step(1, ok, "Дать серверу доступ", ok ? "" : `<p>Скопируйте ключ и откройте GitHub. Название любое, ключ в поле Key. Галочку «Allow write access» не ставьте.</p><input class="field mono" id="rp-key" readonly value="${esc(a.key)}" aria-label="Ключ сервера" /><div class="row-actions"><button class="btn" id="rp-copy">Скопировать</button><a class="btn primary" href="${gh}/keys/new" target="_blank" rel="noopener">Открыть GitHub</a></div>`)}
        ${step(2, ok, "Сервер подключён", ok ? "" : `<p>Проверяет сам раз в 10 минут. ${a.fresh ? "Пока доступа нет." : "Последняя проверка была давно."}</p>`)}
        ${step(3, done, "Закрыть код", done ? "" : ok ? `<p>На GitHub внизу страницы: Danger Zone → Change visibility → Make private.</p><div class="row-actions"><a class="btn primary" href="${gh}" target="_blank" rel="noopener">Открыть GitHub</a></div>` : `<p>Откроется после второго шага. Раньше закрывать нельзя: обновления остановятся.</p>`)}
      </ol>`);
    const c = $("rp-copy");
    if (c) c.onclick = () => (navigator.clipboard ? navigator.clipboard.writeText(a.key) : Promise.reject(new Error())).then(() => toast("Ключ скопирован"), () => { $("rp-key").focus(); $("rp-key").select(); toast("Выделено — скопируйте"); });
  }
  async function siteWizard() {
    let d;
    try { d = await get("/site"); } catch (e) { return toast(e.message); }
    const r = d.rates || {};
    const shown = d.apartments.filter((a) => a.show).length;
    const code = `<div data-nova-prices data-lang="ru"></div>\n<script src="${location.origin}/widget/prices.js" async></script>`;
    openSheet("Цены на сайт", r.rows ? `из шахматки, до ${esc(dShort(r.to))}` : "цены ещё не загружены", `
      ${nLine("Показывать на сайте", "гость видит цену и свободные даты", nSw(d.on, `id="sw-on"`))}
      ${nFs(nIn("Наценка для сайта, %", "sw-mk", d.markup || 0, `type="number" inputmode="decimal" step="1" min="-50" max="100"`), nIn("Куда ведёт «Забронировать»", "sw-book", d.book_url || "", `inputmode="url" placeholder="https://wa.me/998901234567"`))}
      <div class="n-note">−10 сделает цены на 10% ниже, чем в шахматке.</div>
      <div>${nOp("sync", "", "Загрузить цены заново", r.synced ? `обновлены ${esc(dtShort(r.synced))}` : "", `id="sw-sync"`)}</div>
      <details class="sw-apts"><summary>Квартиры: ${shown} из ${d.apartments.length}</summary><div style="padding-top:8px">
        ${d.apartments.map((a, i) => `<div class="n-row"><input type="checkbox" class="n-ckb" data-show="${i}" ${a.show ? "checked" : ""} aria-label="Показывать ${esc(a.name)}" />${nAp(a.name)}<span class="m">${nFl("Название на сайте", `<input data-title="${i}" value="${esc(a.title || "")}" />`)}</span></div>`).join("")}</div></details>
      <details><summary>Код для сайта</summary><div class="n-fs" style="padding-top:8px"><pre class="sw-code" id="sw-code">${esc(code)}</pre><div class="n-note">Одна квартира: <code>data-apartment="A-207"</code>. Язык: <code>data-lang="en"</code> или <code>"uz"</code>.</div>${nBt("Скопировать", `id="sw-copy"`, "g")}</div></details>
      <details><summary>Как это выглядит</summary><div class="sw-prev" style="margin-top:8px"><div id="sw-prev" data-nova-prices data-lang="ru" data-src="${API}/site/feed?days=180"></div></div></details>
      ${nBt("Сохранить", `id="sw-save"`)}`, `<span class="n-lg" style="background:#0E8F6B">${uic("home")}</span>`, true);
    widgetScript().then(() => { const el = $("sw-prev"); if (el) window.NovaPrices.mount(el); }).catch(() => {});
    $("modal-card").onclick = async (e) => {
      if (e.target.closest("[data-close]")) { closeModal(); if (location.hash.startsWith("#connections")) navigate(); return; }
      if (e.target.closest("#sw-copy")) {
        try { await navigator.clipboard.writeText(code); toast("Код скопирован"); } catch (err) { const rg = document.createRange(); rg.selectNodeContents($("sw-code")); getSelection().removeAllRanges(); getSelection().addRange(rg); toast("Выделено — скопируйте"); }
        return;
      }
      const sy = e.target.closest("#sw-sync");
      if (sy) return busy(sy, async () => { const x = await post("/rc/rates/sync"); toast(x.ok ? `Цены обновлены: ${x.rows}` : (x.error || "Цены не загрузились")); siteWizard(); });
      const sv = e.target.closest("#sw-save");
      if (sv) {
        const units = {};
        d.apartments.forEach((a, i) => { units[a.name] = { show: $("modal-card").querySelector(`[data-show="${i}"]`).checked, title: $("modal-card").querySelector(`[data-title="${i}"]`).value.trim() }; });
        return busy(sv, async () => {
          await post("/site", { on: $("sw-on").checked, markup: parseFloat(($("sw-mk").value || "0").replace(",", ".")) || 0, book_url: $("sw-book").value.trim(), units });
          toast($("sw-on").checked ? "Сохранено — цены на сайте включены" : "Сохранено — на сайте выключено");
          siteWizard();
        });
      }
    };
  }

  async function metaWizard() {
    let d;
    try { d = await get("/meta/setup"); } catch (e) { return toast(e.message); }
    const ok = (v, yes, no) => `<li class="${v ? "ok" : v === false ? "bad" : "wait"}"><i>${v ? "✓" : v === false ? "!" : "·"}</i><span>${v ? yes : no}</span></li>`;
    const ig = d.instagram || {}, fb = d.facebook || {};
    const copyRow = (label, val, id) => `<div class="mw-copy"><small>${label}</small><div><code id="${id}">${esc(val || "—")}</code><button class="btn sm" data-copy="${id}">Копировать</button></div></div>`;
    const env = d.from_env || {};
    openSheet("Instagram и Facebook", "один ключ страницы подключает оба", `
      <ul class="mw-state">
        ${ok(fb.ok, `Страница: <b>${esc(fb.page || "")}</b>`, fb.configured ? esc(fb.error || "ошибка ключа") : "Страница не подключена")}
        ${ok(fb.ok ? fb.subscribed !== false : null, "Сообщения страницы приходят", fb.ok ? "Не подписана: нажмите «Проверить и подключить»" : "Подписка на сообщения")}
        ${ok(ig.ok && ig.username ? true : ig.ok ? false : null, `Instagram: <b>@${esc(ig.username || "")}</b>`, ig.ok ? "К странице не привязан Instagram" : "Instagram")}
        ${ok(d.app_secret_set || null, "Секрет приложения сохранён", "Секрет приложения не сохранён")}
        ${d.webhook_https ? "" : ok(false, "", "Нет https-адреса сервера")}
      </ul>
      <details ${d.token_set ? "" : "open"}><summary>1. Instagram</summary><div class="n-note" style="padding-top:8px">Нужен профессиональный аккаунт, привязанный к странице Facebook. В приложении: Настройки → Сообщения → Инструменты для сообщений → «Разрешить доступ к сообщениям».</div></details>
      <details><summary>2. Приложение Meta</summary><div class="n-note" style="padding-top:8px">developers.facebook.com → Мои приложения → Создать, тип «Бизнес». Добавьте Messenger и Instagram.</div></details>
      <details><summary>3. Адрес для сообщений</summary><div style="padding-top:8px"><div class="n-note">Messenger → Настройки API → Вебхуки, то же в Instagram. Поля: <b>messages</b>, <b>messaging_postbacks</b>, <b>message_echoes</b>.</div>${copyRow("Callback URL", d.webhook_url, "mw-url")}${copyRow("Verify token", d.verify_token, "mw-vt")}</div></details>
      <details ${d.token_set ? "" : "open"}><summary>4. Ключ страницы и секрет</summary><div class="n-fs" style="padding-top:8px"><div class="n-note">Ключ: Messenger → Настройки API → «Создать токен». Права: pages_messaging, pages_manage_metadata, instagram_manage_messages. Секрет: Настройки приложения → Основное.</div>
        ${nFl("Ключ страницы", `<textarea id="mw-token" rows="3" placeholder="${d.token_set ? "сохранён, вставьте новый для замены" : "EAAG…"}" autocomplete="off" autocapitalize="off" spellcheck="false" ${env.IG_PAGE_TOKEN ? "disabled" : ""}></textarea>`)}${nFl("App secret", `<input id="mw-secret" placeholder="${d.app_secret_set ? "сохранён" : "32 символа"}" autocomplete="off" autocapitalize="off" spellcheck="false" ${env.META_APP_SECRET ? "disabled" : ""} />`)}
        ${env.IG_PAGE_TOKEN || env.META_APP_SECRET ? `<div class="n-note">Часть ключей задана на сервере в .env и здесь не меняется.</div>` : ""}</div></details>
      <details><summary>5. Открыть для всех гостей</summary><div class="n-note" style="padding-top:8px">Пока приложение в разработке, писать могут только его администраторы. Запросите pages_messaging и instagram_manage_messages в «Проверке приложения» и переключите его в Live.</div></details>
      ${nBt("Проверить и подключить", `id="mw-save"`)}${d.token_set && !env.IG_PAGE_TOKEN ? `<button class="n-lnk" style="color:var(--red)" id="mw-off">Отключить</button>` : ""}`, nLogo("ig"), true);
    const card = $("modal-card");
    card.onclick = async (e) => {
      const c = e.target.closest("[data-copy]");
      if (c) { const t = $(c.dataset.copy).textContent; try { await navigator.clipboard.writeText(t); toast("Скопировано"); } catch (err) { const r = document.createRange(); r.selectNodeContents($(c.dataset.copy)); getSelection().removeAllRanges(); getSelection().addRange(r); toast("Выделено — скопируйте"); } return; }
      if (e.target.closest("[data-close]")) { closeModal(); if (/^#(connections|channels)/.test(location.hash)) navigate(); return; }
      if (e.target.closest("#mw-off")) { try { await del("/meta/setup"); toast("Instagram и Facebook отключены"); metaWizard(); } catch (err) { toast(err.message); } return; }
      const sv = e.target.closest("#mw-save");
      if (sv) {
        const page_token = ($("mw-token").value || "").trim(), app_secret = ($("mw-secret").value || "").trim();
        if (!page_token && !app_secret && d.token_set) { sv.disabled = true; sv.textContent = "Проверяю…"; try { await post("/channels/facebook/subscribe", {}); } catch (err) { toast(err.message); } return metaWizard(); }
        if (!page_token && !app_secret) return toast("Вставьте токен страницы и App secret");
        sv.disabled = true; sv.textContent = "Проверяю…";
        try {
          const r = await post("/meta/setup", { page_token, app_secret });
          toast(r.page ? `Подключено: ${r.page}${r.username ? " · @" + r.username : ""}` : "Сохранено");
          if (r.subscribe_error) toast("Страница не подписалась: " + r.subscribe_error);
          metaWizard();
        } catch (err) { sv.disabled = false; sv.textContent = "Проверить и подключить"; toast(err.message); }
      }
    };
  }

  ROUTES.connections = async () => {
    const seq = S.navSeq;
    const admin = S.me.role === "admin";
    const [ch, it, upd, up, tg, ai] = await Promise.all([get("/channels").catch(() => ({})), get("/integrations").catch(() => ({})),
      admin ? get("/update").catch(() => null) : null, admin ? get("/uptime").catch(() => null) : null,
      get("/me/telegram").catch(() => null), get("/ai/stats").catch(() => null)]);
    const [site, mail] = await Promise.all([admin ? get("/site").catch(() => null) : null, get("/email").catch(() => ({}))]);
    if (stale(seq)) return;
    // every state = [colour, words]: g works, o needs an action, r broken, "" not connected
    const st = (cls, text) => [cls === "n" ? "" : cls, text];
    const rc = it.realtycalendar || {}, cash = it.cash || {}, rates = rc.rates || {};
    const syncAgo = rc.last_sync ? Math.round((Date.now() - new Date(rc.last_sync)) / 60000) : null;
    const rcState = !rc.configured ? st("n", "не настроен") : syncAgo == null ? st("o", "ещё не обновлялся") : syncAgo > 90 ? st("o", `давно не обновлялся · ${esc(dtShort(rc.last_sync))}`) : st("g", `работает · ${esc(dtShort(rc.last_sync))}`);
    const cashState = !cash.enabled ? st("n", "таблица не подключена") : cash.errors ? st("r", `${cash.errors} строк с ошибкой`) : cash.pending ? st("o", `${cash.pending} строк ждут отправки`) : st("g", cash.last_ok ? `записано · ${esc(dtShort(cash.last_ok))}` : "подключена");
    const ratesState = rates.rows ? st("g", `${rates.apartments} кв. · до ${esc(dShort(rates.to))}`) : st("o", "цены не загружены");
    const wz = ch.wazzup || {}, bk = ch.booking_ext || {}, tgu = ch.telegram || {}, ig = ch.instagram || {}, fb = ch.facebook || {}, gb = ch.telegram_guest_bot || {}, wa = ch.whatsapp || {}, wc = ch.whatsapp_cloud || {};
    const wzState = wa.direct ? (wa.status === "connected" ? st("g", `напрямую · ${wa.chats || 0} чатов`) : st("o", wa.status === "offline" ? "мост не запущен" : "отсканируйте QR")) : !wz.configured ? (wa.status === "connected" ? st("g", `по QR · ${wa.chats || 0} чатов`) : st("n", "не подключён")) : !wz.ok ? st("r", "ошибка ключа") : (wz.channels || []).some((c) => c.state && c.state !== "active" && /whats|wapi/.test(c.transport || "")) ? st("o", esc((wz.channels.find((c) => c.state && c.state !== "active" && /whats|wapi/.test(c.transport || "")) || {}).state_text || "канал не активен")) : wz.send_error ? st("o", "ошибка отправки") : wz.webhook_ok === false ? st("o", "вебхук не подключён") : st("g", `работает · ${wz.chats || 0} чатов`);
    const bkState = bk.alive ? (bk.session && bk.session !== "ok" ? st("o", esc(bk.session_text || "нужен вход")) : st("g", `на связи · ${bk.chats || 0} чатов`)) : bk.last_ping ? st("r", `нет связи с ${esc(dtShort(bk.last_ping))}`) : st("n", "не подключалось");
    const tguState = !tgu.configured ? (tgu.session_saved && tgu.chats ? st("r", "отключён — введите ключи") : st("n", "не настроен")) : tgu.authorized && !tgu.error ? st("g", `работает · ${tgu.chats || 0} чатов`) : st("o", tgu.authorized ? esc(tgu.error || "ошибка") : "нужен вход");
    const igState = !ig.configured ? st("n", "не подключён") : ig.ok ? st("g", `работает · ${ig.chats || 0} чатов`) : st("r", "ошибка");
    const fbState = !fb.configured ? st("n", "не подключён") : !fb.ok ? st("r", "ошибка") : fb.subscribed === false ? st("o", "страница не подписана") : st("g", `работает · ${fb.chats || 0} чатов`);
    const gbState = !gb.configured ? st("n", "не настроен") : gb.ok ? st("g", `работает · ${gb.chats || 0} чатов`) : st("r", "ошибка");
    const wcState = !wc.configured ? st("n", "не подключён") : wc.ok ? st("g", `работает · ${wc.chats || 0} чатов`) : st("r", "ошибка");
    const aiOn = ai && ai.enabled, aiM = (ai && ai.month) || {};
    const tgState = !tg ? st("n", "—") : !tg.configured ? st("n", "бот не настроен") : tg.bot_error ? st("r", "бот не отвечает") : tg.linked ? st("g", `привязан · @${esc(tg.bot || "")}`) : st("o", "вы не привязаны");
    const acc = (upd && upd.access) || null, closed = acc && acc.by_key && !acc.open;
    const updState = !upd ? "" : upd.docker ? st(acc && !acc.by_key && !acc.open ? "o" : "g", `v${esc(upd.current)} · ${closed ? "код закрыт, ставятся сами" : "ставятся сами"}`) : !upd.configured ? st("o", "нет GITHUB_TOKEN") : upd.last && upd.last.ok === false ? st("o", `v${esc(upd.current)} · последняя попытка не удалась`) : st("g", `v${esc(upd.current)} · ${upd.auto ? "ставятся сами" : "вручную"}`);
    const upState = !up ? "" : up.month && up.month.count ? st(up.month.availability < 99 ? "o" : "g", `${comma(up.month.availability)}% · ${plural(up.month.count, "перерыв", "перерыва", "перерывов")}`) : st("g", `без перерывов · ${esc(up.uptime || "")}`);
    const srv = upState ? (updState[0] && updState[0] !== "g" ? updState : upState) : null;
    const lg = (t, bg) => `<span class="n-lg" style="background:${bg}">${t}</span>`;
    const row = (l, name, x, at) => nRow(l, name, x[1], `${nDot(x[0])}${at ? chev : ""}`, at);
    const metaSt = ig.configured || fb.configured ? [igState, fbState].filter((x) => x[0] && x[0] !== "g")[0] || (igState[0] === "g" ? igState : fbState) : igState;
    const smtp = mail.configured;
    const all = [wzState, bkState, tguState, metaSt, [aiOn ? "g" : "", ""], rcState, cashState, site ? (site.on ? [rates.rows ? "g" : "o"] : [""]) : [""], tgState, srv || [""]];
    const bad = all.filter((x) => x[0] === "o" || x[0] === "r").length, good = all.filter((x) => x[0] === "g").length;
    $("main").innerHTML = `<div class="gx nx narrow"><div class="n-bar">${nBack("#settings")}<h2 class="n-hideph">Подключения</h2></div>${nTiles(nTile({ ic: "ok", c: "gr", v: good, t: "Работают" }), nTile({ ic: "late", c: bad ? "or" : "", v: bad, t: "Нужно действие" }))}
      ${nCard("Сообщения", row(nLogo("wa"), "WhatsApp", wzState, `href="#channels/wa"`) + row(nLogo("tg"), "Telegram", tguState, `href="#channels/tg"`) + row(nLogo("bk"), "Booking.com", bkState, `href="#channels/bk"`)
        + row(nLogo("ig"), "Instagram и Facebook", metaSt, `href="#channels/meta"`) + row(lg(gi("spark"), "#16162A"), "ИИ-ассистент", aiOn ? st("g", "включён") : st("n", "выключен"), `href="#integrations/ai"`)
        + (gb.configured ? row(nLogo("tgbot"), "Бот для гостей", gbState, `href="#channels/bots"`) : "") + (wc.configured ? row(nLogo("wac"), "WhatsApp Cloud API", wcState, `href="#channels/cloud"`) : ""))}
      ${nCard("Брони и деньги", row(lg("RC", "#E2AE12"), "RealtyCalendar", rcState, `href="#integrations/rc"`) + row(lg("G", "#1E9E63"), "Таблица оплат", cashState, `href="#cash"`) + (site ? row(lg(uic("home"), "#0E8F6B"), "Цены на сайт", site.on ? (rates.rows ? st("g", `включены · ${site.apartments.filter((a) => a.show).length} кв.`) : st("o", "цены не загружены")) : st("n", "выключены"), `id="cn-site"`) : ""))}
      ${nCard("Система", row(lg("N", "#5B47E0"), "Уведомления в Telegram", tgState, `id="cn-tg"`) + row(lg(uic("mail"), "#F08A24"), "Почта", smtp ? st("g", "подключена") : st("n", "не подключена"), `href="#integrations/mail"`) + (srv ? row(lg(uic("plug"), "#6B6F85"), "Сервер", srv, `href="#integrations/server"`) : ""))}
      ${admin && (!gb.configured || !wc.configured) ? nCard("Можно добавить", (gb.configured ? "" : row(nLogo("tgbot"), "Бот для гостей", ["", "отдельный бот Telegram"], `href="#channels/bots"`)) + (wc.configured ? "" : row(nLogo("wac"), "WhatsApp Cloud API", ["", "официальный, платный"], `href="#channels/cloud"`))) : ""}</div>`;
    const on = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
    on("cn-tg", () => telegramLink());
    on("cn-site", () => siteWizard());
  };

  // ---- «Настройки»: one list instead of eight menu items ---------------------------------
  ROUTES.settings = async () => {
    const admin = S.me.role === "admin";
    const r = (ic, c, t, sub, at, right) => nOp(ic, c, t, sub, at, right);
    const eyeSub = () => ({ "": "видно всё", part: "деньги, телефоны и имена гостей", all: "ещё проценты и все показатели" }[window.NH.eye.mode]);
    const eyeRow = `<div class="n-op n-eye">${nIc("eye", "sky")}<span class="m">Скрыть данные<small id="eye-sub">${eyeSub()}</small></span></div>${nSeg([["", "Нет"], ["part", "Частично"], ["all", "Всё"]], window.NH.eye.mode, "eye", 1, "eye-seg")}`;
    $("main").innerHTML = `<div class="gx nx"><div class="n-set2"><div>
      ${nCard("Работа", r("auto", "", "Автосообщения", "", `href="#auto"`) + r("quote", "sky", "Быстрые команды", "", `href="#commands"`) + r("clock", "or", "Сценарий заезда", "", `href="#integrations/flow"`) + (admin ? r("doc", "gr", "Реквизиты и документы", "", `href="#integrations/req"`) : ""))}
      ${nCard("Подключения", r("plug", "", "Подключения", "", `href="#connections"`) + (admin ? r("spark", "sky", "ИИ-ассистент", "", `href="#integrations/ai"`) : ""))}</div><div>
      ${admin ? nCard("Команда", r("user", "", "Сотрудники", "", `href="#users"`) + r("tag", "or", "Поля и статусы", "", `href="#fields"`) + r("deal", "sky", "Этапы сделок", "", `href="#pipelines"`)) : ""}
      ${nCard("Я", r("bell", "", "Уведомления", "", `href="#integrations/notif"`) + eyeRow + r("lock", "or", "Сменить пароль", esc(S.me.email || ""), `id="st-pass"`) + r("in", "re", "Выйти", "", `id="st-out"`, ""))}</div></div>
      <div class="n-note" style="text-align:center">Nova Home CRM · v${esc(String(window.NH_VERSION || ""))}</div></div>`;
    $("eye-seg").addEventListener("click", () => setTimeout(() => { if ($("eye-sub")) $("eye-sub").textContent = eyeSub(); }));
    $("st-pass").addEventListener("click", () => $("me-pass").click());
    $("st-out").addEventListener("click", () => $("logout").click());
  };

  // ---- global search (top bar; on phones a sheet from the header) ---------------------------
  function searchHtml(r) {
    const CH = { wa: "WhatsApp", wz: "WhatsApp", wac: "WhatsApp", tg: "Telegram", tgbot: "Telegram", ig: "Instagram", fb: "Facebook", bk: "Booking" };
    const out = [];
    if (r.bookings.length) out.push(`<div class="sr__h">Брони</div>` + r.bookings.map((b) => `<a class="sr" href="#" data-sbk="${b.id}"><i class="th ${aptCls(b.apartment)}" style="width:46px;height:32px;font-size:10.5px">${esc(b.apartment)}</i><div><b>${esc(b.guest || "Гость")}</b><small>${esc(dShort(b.checkin))} – ${esc(dShort(b.checkout))} · ${esc(b.source || "")} · № ${b.id}</small></div>${payBadge(b.pay)}</a>`).join(""));
    if (r.chats.length) out.push(`<div class="sr__h">Чаты</div>` + r.chats.map((c) => `<a class="sr" href="#messages/${c.id}"><i class="avatar" style="width:32px;height:32px;font-size:12px">${esc((c.title || "?").trim().slice(0, 1).toUpperCase())}</i><div><b>${esc(c.title || "Чат")}</b><small>${esc(c.channel_name || CH[c.channel] || "")}${c.last_text ? " · " + esc(c.last_text) : ""}</small></div></a>`).join(""));
    if (r.clients.length) out.push(`<div class="sr__h">Гости</div>` + r.clients.map((c) => `<a class="sr" href="#clients/${c.id}"><i class="avatar" style="width:32px;height:32px;font-size:12px;background:linear-gradient(135deg,#9FE0C4,#3FB58A)">${esc((c.name || "?").trim().slice(0, 1).toUpperCase())}</i><div><b>${esc(c.name || "Гость")}</b><small>${c.phone ? "+" + esc(c.phone) : esc(c.email || "")}</small></div></a>`).join(""));
    return out.join("") || `<div class="empty" style="padding:18px">Ничего не найдено</div>`;
  }
  function runSearch(q, box) {
    clearTimeout(SRCH.t);
    const seq = ++SRCH.seq;
    if (q.trim().length < 2) { box.innerHTML = ""; box.classList.add("hidden"); return; }
    SRCH.t = setTimeout(async () => {
      let r; try { r = await get(`/search?q=${encodeURIComponent(q.trim())}`); } catch (e) { return; }
      if (seq !== SRCH.seq || !box.isConnected) return;
      box.innerHTML = searchHtml(r); box.classList.remove("hidden");
    }, 220);
  }
  function searchClick(e, done) {
    const b = e.target.closest("[data-sbk]"); if (b) { e.preventDefault(); done(); openBooking(parseInt(b.dataset.sbk, 10)); return; }
    if (e.target.closest("a.sr")) done();
  }
  $("search-q").addEventListener("input", (e) => runSearch(e.target.value, $("search-res")));
  $("search-q").addEventListener("focus", (e) => { if (e.target.value.trim().length >= 2) runSearch(e.target.value, $("search-res")); });
  $("search-q").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.target.value = ""; $("search-res").classList.add("hidden"); e.target.blur(); } });
  $("search-res").addEventListener("click", (e) => searchClick(e, () => { $("search-res").classList.add("hidden"); $("search-q").value = ""; }));
  document.addEventListener("click", (e) => { if (!e.target.closest("#search")) $("search-res").classList.add("hidden"); });
  $("top-search").addEventListener("click", () => {
    sheet(`<div style="display:flex;gap:8px;align-items:center"><input class="field" id="m-q" type="search" autocomplete="off" placeholder="Гость, телефон, квартира, № брони" /><button class="btn" data-sclose>Отмена</button></div><div id="m-res" style="margin-top:8px"></div>`, true);
    const inp = $("m-q"); setTimeout(() => inp.focus(), 30);
    inp.addEventListener("input", () => runSearch(inp.value, $("m-res")));
    $("m-res").addEventListener("click", (e) => searchClick(e, closeSheet));
  });

  ROUTES.auto = async () => {
    const seq = S.navSeq;
    const d = await get("/auto");
    if (stale(seq)) return;
    const admin = S.me.role === "admin";
    const st = d.settings;
    const steps = d.steps || [];
    const whenStep = (x) => x.anchor === "now" ? "сразу после создания брони" : `${x.anchor === "checkin" ? (x.offset < 0 ? `за ${-x.offset} дн. до заезда` : x.offset > 0 ? `через ${x.offset} дн. после заезда` : "в день заезда") : x.anchor === "checkout" ? (x.offset < 0 ? `за ${-x.offset} дн. до выезда` : x.offset > 0 ? `через ${x.offset} дн. после выезда` : "в день выезда") : "сегодня"}${x.time ? ` в ${x.time}` : x.anchor === "now" ? "" : " · во время заезда/выезда"}`;
    const order = (x) => (x.anchor === "now" ? -100 : x.anchor === "checkin" ? 0 : 1000) + (x.offset || 0) * 10 + (x.time ? parseInt(x.time, 10) / 24 : 0);
    const msgSteps = steps.map((x, i) => ({ ...x, i })).filter((x) => x.message).sort((p, q) => order(p) - order(q));
    const taskSteps = steps.map((x, i) => ({ ...x, i })).filter((x) => !x.message);
    const replyRules = d.rules.filter((r) => r.trigger === "first_message" || r.trigger === "off_hours");
    const oldRules = d.rules.filter((r) => r.trigger !== "first_message" && r.trigger !== "off_hours" && r.enabled);
    const ro = admin ? "" : "disabled";
    const row = (t, sub, sw, edit, on) => `<div class="n-row ${on ? "" : "off"}"><span class="m" ${admin ? `role="button" tabindex="0" ${edit}` : ""}><b>${t}</b><small>${sub}</small></span>${sw}</div>`;
    const stepRow = (x) => row(esc(x.title), esc(whenStep(x)), nSw(x.enabled, `data-stepon="${x.i}" aria-label="${esc(x.title)}" ${ro}`), `data-stepedit="${x.i}"`, x.enabled);
    const ruleRow = (r) => row(esc(r.name), r.trigger === "off_hours" ? `вне ${esc(r.hours_from || "09:00")}–${esc(r.hours_to || "22:00")}` : r.trigger === "first_message" ? "первое сообщение нового гостя" : esc(r.trigger_name || r.trigger), nSw(r.enabled, `data-toggle="${r.id}" aria-label="${esc(r.name)}" ${ro}`), `data-edit="${r.id}"`, r.enabled);
    const mkRow = (t) => row(t === "off_hours" ? "Ответ в нерабочее время" : "Приветствие новому гостю", "не настроено", nSw(false, `data-mkrule="${t}" ${ro}`), `data-mkrule="${t}"`, false);
    const up = d.upcoming || [], recent = d.recent || [];
    const ST = { sent: ["отправлено", "up"], failed: ["ошибка", "dn"], skipped: ["пропущено", ""] };
    $("main").innerHTML = `<div class="gx nx narrow n-has-fab"><div class="n-bar">${nBack("#settings")}<h2 class="n-hideph">Автосообщения</h2><span class="grow"></span>${admin ? `<button class="n-bt w n-hideph" style="width:auto" data-stadd>+ Сообщение</button>` : ""}</div>
      ${gCard("", nLine(st.auto_step_messages ? "Отправка включена" : "Отправка выключена", st.auto_step_messages ? "сообщения уходят гостям сами" : "CRM гостям сама не пишет", nSw(st.auto_step_messages, `id="au-on" ${ro}`)))}
      ${nCard("Гостю по брони", msgSteps.map(stepRow).join("") || nEmpty("Пока нет сообщений"))}
      ${nCard("Когда гость пишет сам", replyRules.map(ruleRow).join("") + ["first_message", "off_hours"].filter((t) => !replyRules.some((r) => r.trigger === t)).map(mkRow).join(""))}
      ${oldRules.length ? nCard("Старые правила", oldRules.map(ruleRow).join("")) : ""}
      ${nCard("", nOp("clock", "", "Очередь", "ближайшие 2 дня", `data-au="queue"`, (up.length ? nChip(up.length, "mid") : "") + chev) + nOp("doc", "sky", "Журнал", "что уже отправлено", `data-au="log"`) + (taskSteps.length ? nOp("task", "gr", "Шаги по брони", "для менеджера, без сообщения гостю", `data-au="tasks"`) : "") + nOp("gear", "or", "Правила отправки", "язык, чаты, ссылка на отзыв", `data-au="set"`))}
      ${admin ? `<button class="n-fab" data-stadd aria-label="Новое сообщение">${uic("plus")}</button>` : ""}</div>`;
    const wrap = (h) => h.replace('class="m"', 'class="m wrap"');
    const AU = {
      queue: () => openSheet("Очередь", st.auto_step_messages ? "" : "отправка выключена, само не уйдёт", up.length ? `<div>${up.map((x, k) => nRow(nDot(x.chat ? "g" : "o"), esc(x.title), `${esc(x.guest || "гость")}${x.apartment ? " · " + esc(x.apartment) : ""}${x.chat ? "" : " · " + esc(x.note || "нет чата")}`, `<small class="${x.late ? "bad" : ""}">${esc(dtShort(x.due))}</small>`, `data-uq="${k}"`)).join("")}</div>` : nEmpty("Отправлять нечего")),
      one: (x) => openSheet(esc(x.title), `${esc(x.guest || "гость")}, ${esc(dtShort(x.due))}`, `${nChip(x.chat ? `уйдёт в ${esc(x.channel || "чат")}` : esc(x.note || "нет чата"), x.chat ? "up" : "mid")}<div class="n-text">${esc(x.text)}</div>${nBts(x.booking_id ? nBt("Бронь", `data-bopen="${x.booking_id}"`, "g") : "", x.chat_id ? nBt("Чат", `href="#messages/${x.chat_id}"`, "g") : "")}`),
      log: () => openSheet("Журнал", "", recent.length ? `<div>${recent.map((l) => { const z = ST[l.status] || ST.skipped; return wrap(nRow("", esc(l.what || "Сообщение"), `${esc(l.to || "гость")} · ${esc(dtShort(l.at))}${l.note ? " · " + esc(l.note) : ""}`, nChip(z[0], z[1]), l.chat_id ? `href="#messages/${l.chat_id}"` : l.booking_id ? `data-bopen="${l.booking_id}"` : "")); }).join("")}</div>` : nEmpty("Пока ничего не отправлялось"), "", true),
      tasks: () => openSheet("Шаги по брони", "", `<div>${taskSteps.map(stepRow).join("")}</div>`),
      set: () => {
        openSheet("Правила отправки", "", `<div>${nLine("Только подтверждённые брони", "которые человек проверил в чате", nSw(st.auto_require_confirmed, `id="au-confirm" ${ro}`))}${nLine("На двух языках", "русский и английский. Выключено: язык гостя", nSw(st.auto_bilingual, `id="au-bi" ${ro}`))}${nLine("Во все чаты гостя", "выключено: только в основной", nSw(st.auto_all_channels, `id="au-all" ${ro}`))}${nLine("Этапы для каждой новой брони", "создаются сами", nSw(st.auto_checklist, `id="au-cl" ${ro}`))}</div>
          ${nIn("Ссылка на отзыв", "au-review", st.review_url || "", `inputmode="url" placeholder="https://g.page/r/…" ${ro}`)}${admin ? nBt("Сохранить ссылку", `id="au-review-save"`) : ""}`);
        [["au-confirm", "auto_require_confirmed"], ["au-bi", "auto_bilingual"], ["au-all", "auto_all_channels"], ["au-cl", "auto_checklist"]].forEach(([id, key]) => $(id).addEventListener("change", async (e) => { const v = e.target.checked; try { await post("/integrations/settings", { [key]: v }); st[key] = v; toast("Сохранено"); } catch (err) { e.target.checked = !v; toast(err.message); } }));
        const rs = $("au-review-save"); if (rs) rs.addEventListener("click", () => busy(rs, async () => { st.review_url = val("au-review"); await post("/apartments/info", { review_url: st.review_url }); toast("Сохранено"); closeModal(); }));
      },
    };
    const saveSteps = async (list) => { await post("/checklist", { steps: list }); };
    const flip = async (el, fn) => { try { await fn(el.checked); } catch (err) { el.checked = !el.checked; toast(err.message); } };
    const mkRule = (t) => replyRuleForm({ trigger: t, name: t === "off_hours" ? "Ответ в нерабочее время" : "Приветствие новому гостю", enabled: true, channel: "auto", only_if_chat: true, hours_from: "09:00", hours_to: "22:00", text: t === "off_hours" ? "Здравствуйте! Мы получили ваше сообщение и ответим с 09:00. Если вопрос срочный — позвоните по номеру в профиле." : "Здравствуйте! Это Nova Home Apartments (Nest One, Ташкент). Напишите даты и число гостей — подберём квартиру и пришлём фото и цену." });
    const change = (e) => {
      const t = e.target;
      if (t.id === "au-on") { const ask = t.checked && !confirm("CRM начнёт сама писать гостям по этим правилам. Включить?"); if (ask) { t.checked = false; return; } flip(t, async (v) => { await post("/integrations/settings", { auto_step_messages: v }); navigate(); }); return; }
      if (t.dataset.stepon) { flip(t, async (v) => { const list = steps.map((x) => Object.assign({}, x)); list[+t.dataset.stepon].enabled = v; await saveSteps(list); steps[+t.dataset.stepon].enabled = v; t.closest(".n-row").classList.toggle("off", !v); }); return; }
      if (t.dataset.toggle) { flip(t, async (v) => { await patch(`/auto/${t.dataset.toggle}`, { enabled: v }); t.closest(".n-row").classList.toggle("off", !v); }); return; }
      if (t.dataset.mkrule) { t.checked = false; mkRule(t.dataset.mkrule); }
    };
    const click = (e) => {
      const g = (k) => e.target.closest(`[data-${k}]`);
      let b = g("bopen"); if (b) { closeModal(); openBooking(parseInt(b.dataset.bopen, 10)); return; }
      b = g("uq"); if (b) { AU.one(up[+b.dataset.uq]); bindCard(); return; }
      b = g("au"); if (b) { AU[b.dataset.au](); bindCard(); return; }
      if (!admin) return;
      if (g("stadd")) { stepForm(steps, -1, saveSteps); return; }
      b = g("stepedit"); if (b) { stepForm(steps, +b.dataset.stepedit, saveSteps); return; }
      b = g("edit"); if (b) { replyRuleForm(d.rules.find((r) => r.id === parseInt(b.dataset.edit, 10))); return; }
      b = e.target.closest(".m[data-mkrule]"); if (b) mkRule(b.dataset.mkrule);
    };
    const bindCard = () => { const c = $("modal-card").firstElementChild; if (c) { c.addEventListener("click", click); c.addEventListener("change", change); } };
    onMain(click); $("main").firstElementChild.addEventListener("change", change);
  };
  // one step (a message to the guest, or a task for a manager when the text is empty) in a simple form
  function stepForm(steps, idx, save) {
    const x = idx >= 0 ? Object.assign({}, steps[idx]) : { title: "", anchor: "checkin", offset: 0, time: "10:00", enabled: true, message: "", message_en: "" };
    const kind = x.anchor === "now" ? "now" : `${x.anchor === "checkout" ? "checkout" : "checkin"}:${x.offset < 0 ? "before" : x.offset > 0 ? "after" : "day"}`;
    const KINDS = [["checkin:before", "за N дней до заезда"], ["checkin:day", "в день заезда"], ["checkin:after", "через N дней после заезда"], ["checkout:before", "за N дней до выезда"], ["checkout:day", "в день выезда"], ["checkout:after", "через N дней после выезда"], ["now", "сразу после создания брони"]];
    openSheet(idx >= 0 ? "Сообщение" : "Новое сообщение", "", `${nFs(nIn("Название, видно только вам", "sf-title", x.title, `placeholder="Напомнить о выезде"`), nSel("Когда", "sf-kind", KINDS.map(([k, v]) => `<option value="${k}" ${k === kind ? "selected" : ""}>${v}</option>`).join("")),
        `<div class="n-f2" id="sf-when">${nFl("Дней", `<input id="sf-off" type="number" min="1" max="30" inputmode="numeric" value="${Math.abs(x.offset || 1)}" />`)}${nFl("Время", `<input id="sf-time" type="time" value="${esc(x.time || "")}" />`)}</div>`)}
      <div>${nSeg([["ru", "Русский"], ["en", "English"]], "ru", "lg", 1)}<div style="margin-top:10px" id="sf-b-ru">${nTa("Текст гостю. Пусто: шаг для менеджеру", "sf-ru", x.message || "", `rows="7"`)}</div><div style="margin-top:10px" id="sf-b-en" class="hidden">${nTa("Для гостей с другим языком", "sf-en", x.message_en || "", `rows="7"`)}</div></div>
      <div id="sf-vars">${nVars("sf-ru", ["блок", "заезд время", "выезд время", "телефон компании", "ссылка на отзыв"])}</div>
      ${nLnk("Как это прочитает гость", `id="sf-prev"`)}<div class="n-text hidden" id="sf-prev-out"></div>
      ${nLine("Включено", "", nSw(x.enabled, `id="sf-on"`))}
      ${nBt("Сохранить", `id="sf-go"`)}${idx >= 0 ? `<button class="n-lnk" style="color:var(--red);align-self:center" id="sf-del">Удалить</button>` : ""}`, "", true);
    $("modal-card").querySelectorAll("[data-lg]").forEach((b) => b.addEventListener("click", () => { $("modal-card").querySelectorAll("[data-lg]").forEach((y) => y.classList.toggle("is-on", y === b)); ["ru", "en"].forEach((l) => $("sf-b-" + l).classList.toggle("hidden", l !== b.dataset.lg)); $("sf-vars").firstElementChild.dataset.vars = "sf-" + b.dataset.lg; $("sf-prev-out").classList.add("hidden"); }));
    const upd = () => { const k = $("sf-kind").value; $("sf-off").disabled = !/before|after/.test(k); $("sf-time").disabled = k === "now"; $("sf-off").closest(".n-fl").classList.toggle("hidden", !/before|after/.test(k)); $("sf-when").classList.toggle("hidden", k === "now"); };
    $("sf-kind").addEventListener("change", upd); upd();
    $("sf-prev").addEventListener("click", async () => { try { const r = await post("/checklist/preview", { text: $($("sf-vars").firstElementChild.dataset.vars).value }); $("sf-prev-out").classList.remove("hidden"); $("sf-prev-out").textContent = (r.booking ? `[${r.booking.apartment}, ${r.booking.guest}] ` : "") + r.text; } catch (err) { toast(err.message); } });
    const read = () => { const k = $("sf-kind").value; const n = Math.max(1, parseInt($("sf-off").value || "1", 10)); const [anchor, rel] = k === "now" ? ["now", "day"] : k.split(":"); return { title: val("sf-title") || ($("sf-ru").value.trim().slice(0, 40) || "Сообщение"), anchor, offset: rel === "before" ? -n : rel === "after" ? n : 0, time: k === "now" ? "" : val("sf-time"), enabled: $("sf-on").checked, message: $("sf-ru").value.trim(), message_en: $("sf-en").value.trim() }; };
    $("sf-go").addEventListener("click", (e) => busy(e.currentTarget, async () => { const list = steps.map((s) => Object.assign({}, s)); if (idx >= 0) list[idx] = read(); else list.push(read()); await save(list); closeModal(); navigate(); }));
    const dl = $("sf-del"); if (dl) dl.addEventListener("click", (e) => busy(e.currentTarget, async () => { if (!confirm("Удалить это сообщение?")) return; const list = steps.filter((_, i) => i !== idx); await save(list); closeModal(); navigate(); }));
  }
  function replyRuleForm(r) {
    const off = r.trigger === "off_hours";
    openSheet(esc(r.name || (off ? "Ответ в нерабочее время" : "Приветствие новому гостю")), off ? "один раз в день на чат" : r.trigger === "first_message" ? "один раз на чат" : esc(r.trigger_name || ""), `
      ${off ? nF2(nFl("Работаем с", `<input id="r-from" type="time" value="${esc(r.hours_from || "09:00")}" />`), nFl("до", `<input id="r-to" type="time" value="${esc(r.hours_to || "22:00")}" />`)) : ""}
      ${nTa("Сообщение", "r-text", r.text || "", `rows="6"`)}<div class="n-vars" data-vars="r-text"><button type="button" data-var="{имя}">имя</button></div>
      ${nLine("Включено", r.sent ? `отправлено: ${r.sent}` : "", nSw(r.enabled, `id="r-on"`))}
      ${nBt("Сохранить", `id="r-go"`)}${r.id ? `<button class="n-lnk" style="color:var(--red);align-self:center" id="r-del">Удалить</button>` : ""}`);
    $("r-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { name: r.name, trigger: r.trigger, channel: r.channel || "auto", offset_days: r.offset_days || 0, at_time: r.at_time || "", sources: r.sources || "", hours_from: off ? val("r-from") : (r.hours_from || ""), hours_to: off ? val("r-to") : (r.hours_to || ""), text: $("r-text").value.trim(), only_if_chat: r.only_if_chat !== false, enabled: $("r-on").checked };
      if (r.id) await put(`/auto/${r.id}`, body); else await post("/auto", body);
      closeModal(); navigate();
    }));
    const dl = $("r-del"); if (dl) dl.addEventListener("click", (e) => busy(e.currentTarget, async () => { if (!confirm("Удалить?")) return; await del(`/auto/${r.id}`); closeModal(); navigate(); }));
  }

  // ---- notifications: sound + popup + browser notification on new incoming -----------
  let lastSeenMsg = null;
  function chime() {
    try {
      if (!$("notif-sound").checked) return;
      const ctx = chime.ctx || (chime.ctx = new (window.AudioContext || window.webkitAudioContext)());
      [[880, 0], [1174, 0.12]].forEach(([f, t]) => { const o = ctx.createOscillator(); const g = ctx.createGain(); o.frequency.value = f; g.gain.setValueAtTime(0.0001, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.4); o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.45); });
    } catch (e) { /* no audio */ }
  }
  function showPopup(m) {
    const el = $("popup");
    if ("Notification" in window && Notification.permission === "granted" && document.visibilityState !== "visible") {
      try { const n = new Notification(`${m.channel} · ${m.title}`, { body: m.text || "", tag: "nh-" + m.chat_id }); n.onclick = () => { window.focus(); location.hash = `#messages/${m.chat_id}`; n.close(); }; } catch (e) { /* ignore */ }
    }
    if (S.route === "messages" || !$("modal").classList.contains("hidden") || !$("sheet").classList.contains("hidden")) return;
    $("popup-title").textContent = `${m.channel} · ${m.title}`;
    $("popup-text").textContent = m.text || "";
    $("popup-sub").textContent = "Нажмите, чтобы открыть чат";
    el.classList.remove("hidden");
    el.onclick = (ev) => { el.classList.add("hidden"); if (ev && ev.target && ev.target.id === "popup-x") return; location.hash = `#messages/${m.chat_id}`; };
    clearTimeout(showPopup.t);
    showPopup.t = setTimeout(() => el.classList.add("hidden"), 8000);
  }
  // ---- push notifications on this device (phone or computer) ------------------------------
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  async function pushRegistration() { if (!("serviceWorker" in navigator)) return null; try { return await navigator.serviceWorker.register("/crm/sw.js", { scope: "/crm/" }); } catch (e) { return null; } }
  async function pushState() {
    const el = $("notif-state"); if (!el) return;
    if (window.NovaApp) { el.textContent = window.NovaApp.notifications() === "on" ? "· включены ✓" : "· выключены"; return; }  // the Android app (android/) has its own
    if (!("PushManager" in window) || !("serviceWorker" in navigator)) { el.textContent = isIOS && !standalone ? "· на iPhone: добавьте сайт на экран «Домой»" : "· не поддерживается"; return; }
    const reg = await pushRegistration(); const sub = reg ? await reg.pushManager.getSubscription() : null;
    el.textContent = sub ? "· включены ✓" : (Notification.permission === "denied" ? "· запрещены в браузере" : "");
  }
  async function enablePush() {
    if (isIOS && !standalone) { toast("На iPhone: Поделиться → «На экран “Домой”», откройте CRM с экрана и нажмите снова"); return; }
    if (!("PushManager" in window) || !("serviceWorker" in navigator)) { toast("Этот браузер не поддерживает push-уведомления"); return; }
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { toast("Уведомления запрещены в браузере"); return; }
    const reg = await pushRegistration(); if (!reg) { toast("Не удалось запустить service worker"); return; }
    const st = await get("/push");
    const key = Uint8Array.from(atob(st.key.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - st.key.length % 4) % 4)), (c) => c.charCodeAt(0));
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await post("/push/subscribe", { subscription: sub.toJSON() });
    toast("Уведомления на этом устройстве включены"); pushState();
    try { await post("/push/test"); } catch (e) { /* ignore */ }
  }
  async function disablePush() {
    const reg = await pushRegistration(); const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) { await post("/push/unsubscribe", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    toast("Уведомления на этом устройстве выключены"); pushState();
  }
  $("notif-allow").addEventListener("click", async (e) => {
    e.preventDefault();
    if (window.NovaApp) { window.NovaApp.setup(); if (window.NovaApp.notifications() === "on") { try { await post("/push/test"); } catch (err) { /* ignore */ } toast("Уведомления включены"); } setTimeout(pushState, 1500); return; }
    try { const reg = await pushRegistration(); const sub = reg ? await reg.pushManager.getSubscription() : null; if (sub && confirm("Выключить уведомления на этом устройстве?")) return disablePush(); await enablePush(); } catch (err) { toast(err.message); }
  });
  window.NHPush = { enable: enablePush, disable: disablePush, state: pushState };
  // the home page shows a card until notifications are on here (or dismissed for a week): "ios" | "off" | ""
  async function pushNeeded() {
    try { if (Number(localStorage.getItem("nh_pushbar_off") || 0) > Date.now()) return ""; } catch (e) { /* ignore */ }
    if (window.innerWidth > 760) return "";
    if (isIOS && !standalone) return "ios";
    try { const reg = ("PushManager" in window && "serviceWorker" in navigator) ? await pushRegistration() : null; if (reg && await reg.pushManager.getSubscription()) return ""; } catch (e) { /* ignore */ }
    return ("PushManager" in window) ? "off" : "";
  }
  try { $("notif-sound").checked = localStorage.getItem("nh_sound") !== "0"; } catch (e) { /* ignore */ }
  $("notif-sound").addEventListener("change", (e) => { try { localStorage.setItem("nh_sound", e.target.checked ? "1" : "0"); } catch (err) { /* ignore */ } });
  // ---- boot --------------------------------------------------------------------------
  async function badges() {
    try {
      // long-poll: answered at once on a new message, otherwise held ~25 s
      // the very first call answers at once (the counters must show up); after that every
      // visible-tab call waits — including on an empty base, where rev stays 0
      const first = badges.rev === undefined;
      const d = await get(`/badges?rev=${badges.rev || 0}${!first && document.visibilityState === "visible" ? "&wait=25" : ""}`);
      badges.rev = d.rev || 0;
      $("nav-unread").textContent = d.unread || "";
      $("nav-unread").classList.toggle("hidden", !d.unread);
      const cap = (n) => n > 99 ? "99+" : n || "";
      $("nav-tasks").textContent = cap(d.my_open_tasks);
      $("nav-tasks").classList.toggle("hidden", !d.my_open_tasks);
      $("tab-unread").textContent = d.unread || ""; $("tab-unread").classList.toggle("hidden", !d.unread);
      $("tab-tasks").textContent = cap(d.my_open_tasks); $("tab-tasks").classList.toggle("hidden", !d.my_open_tasks);
      $("top-dot").classList.toggle("hidden", !d.unread);
      if (d.latest) {
        if (lastSeenMsg !== null && d.latest.id > lastSeenMsg) {
          chime(); showPopup(d.latest);
          // a new message moves deals: repaint the board / home / clients if nothing is being edited or dragged,
          // and put the page (and the board) back where the eye left it
          if (["deals", "home", "clients"].includes(S.route) && !S.dragging && $("modal").classList.contains("hidden") && $("sheet").classList.contains("hidden") && !/^(deal-q|c-q|search-q)$/.test((document.activeElement || {}).id || "")) {
            const sy = window.scrollY, main = $("main"), my = main.scrollTop; // the phone shell scrolls <main>, desktop scrolls the window
            const kb = $("kanban"); const kx = kb ? kb.scrollLeft : 0; const cols = kb ? Array.from(kb.querySelectorAll(".kcol")).map((c) => c.scrollTop) : [];
            navigate(() => {
              window.scrollTo(0, sy); main.scrollTop = my;
              const kb2 = $("kanban"); if (kb2) { kb2.scrollLeft = kx; Array.from(kb2.querySelectorAll(".kcol")).forEach((c, i) => { if (cols[i]) c.scrollTop = cols[i]; }); }
            });
          }
        }
        lastSeenMsg = Math.max(lastSeenMsg || 0, d.latest.id);
      } else if (lastSeenMsg === null) lastSeenMsg = 0;
      badges.failed = false;
    } catch (e) { badges.failed = true; }
    clearTimeout(boot.t);
    boot.t = setTimeout(badges, badges.failed ? 5000 : document.visibilityState === "visible" ? 300 : 30000);
  }
  // a hidden tab polls every 30 s; the moment it is back, ask at once
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && badges.rev !== undefined) { clearTimeout(boot.t); boot.t = setTimeout(badges, 50); } });
  // iOS keyboard on the phone: Safari shrinks the visual viewport and scrolls the
  // layout viewport under it; fixed elements drift. Size <body> to the visible box
  // and shift it by the offset — the header, the chats frame and the tab bar
  // then stay exactly where the eye expects them, nothing scrolls away.
  // Phones: the shell follows the keyboard (js/keyboard.js); frames get the visible box
  if (NH.keyboard) {
    NH.keyboard.watch({ frames: () => [inboxFrame, cashFrame].filter(Boolean), onFit: (st) => { if (st.kb) showField(); } });
    // the field being typed into stays in the middle of what is left above the keyboard
    const showField = () => { const a = document.activeElement; if (a && a.closest && a.closest("#modal-card .rg-form")) a.scrollIntoView({ block: "center" }); };
    $("modal-card").addEventListener("focusin", () => { if (NH.keyboard.state.kb) requestAnimationFrame(showField); });
    NH.keyboard.tapToDebug($("top-title"));
    NH.keyboard.tapToDebug(document.querySelector(".side__brand"));
  }
  async function boot() {
    $("auth").classList.add("hidden");
    $("app").classList.remove("hidden");
    $("tabbar").classList.toggle("hidden", window.innerWidth > 760);
    window.addEventListener("resize", () => $("tabbar").classList.toggle("hidden", window.innerWidth > 760));
    document.body.classList.toggle("is-admin", S.me.role === "admin");
    $("me-name").textContent = S.me.name;
    $("me-av").textContent = (S.me.name || "?").split(/\s+/).map((w) => w[0] || "").join("").slice(0, 2).toUpperCase();
    $("me-mail").textContent = S.me.email;
    S.users = await get("/users").catch(() => []);
    try { const ss = await get("/session"); if (ss && ss.times) S.times = ss.times; if (ss && ss.version) { $("me-mail").textContent = `${S.me.email}`; $("brand-sub").textContent = `CRM · v${ss.version}`; } } catch (e) { /* defaults stay */ }
    pushState();
    navigate();
    badges();
  }
  (async () => {
    try {
      const s = await get("/session");
      setupCode = !!s.setup_code_required;
      if (s.setup_needed) return showAuth(true);
      if (!s.user) return showAuth(false);
      S.me = s.user; S.times = s.times || ["14:00", "11:00"];
      await boot();
    } catch (e) {
      $("auth").classList.remove("hidden");
      $("auth-err").textContent = "Сервер недоступен: " + e.message;
      $("auth-err").classList.remove("hidden");
    }
  })();
})();
