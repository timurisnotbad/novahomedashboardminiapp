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
    const t = s.length > 10 ? `, ${pad(d.getHours())}:${pad(d.getMinutes())}` : "";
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
    modal(`<h2>Квартиры</h2>
      ${only ? "" : `<div class="apt-tiles wide">${tile("", "Все квартиры")}${blocks.length > 1 ? blocks.map((b) => tile(b, "Блок " + b)).join("") : ""}</div>`}
      ${blocks.length > 1 ? blocks.map((b) => `<div class="apt-sec">Блок ${esc(b)}</div><div class="apt-tiles">${apts.filter((a) => a.split("-")[0].toUpperCase() === b).map((a) => tile(a, a)).join("")}</div>`).join("") : `<div class="apt-tiles">${apts.map((a) => tile(a, a)).join("")}</div>`}
      <div class="row-actions"><button class="btn" data-close>Закрыть</button></div>`);
    $("modal-card").onclick = (e) => { const t = e.target.closest("[data-v]"); if (!t) return; closeModal(); onPick(t.dataset.v); };
  }
  function closeModal() { $("modal").classList.add("hidden"); $("modal-card").onclick = null; }
  function val(id) { const el = $(id); return el ? el.value.trim() : ""; }
  function userOptions(selected) {
    return S.users.filter((u) => u.active || u.id === selected).map((u) => `<option value="${u.id}" ${u.id === selected ? "selected" : ""}>${esc(u.name)}</option>`).join("");
  }
  function clientOptions(selected) {
    const list = S.cache.clients || [];
    return `<option value="">— без клиента —</option>` + list.map((c) => `<option value="${c.id}" ${c.id === selected ? "selected" : ""}>${esc(c.name)}${c.phone ? " · +" + esc(c.phone) : ""}</option>`).join("");
  }
  async function loadClients() { S.cache.clients = await get("/clients"); return S.cache.clients; }
  async function loadFields() { if (!S.fields.length) S.fields = await get("/fields"); return S.fields; }
  const fieldsFor = (entity) => S.fields.filter((f) => (f.entity || "client") === entity);
  function fieldInputs(entity, values) {
    values = values || {};
    return fieldsFor(entity).map((f) => {
      const v = values[f.id];
      let inp;
      if (f.type === "select") inp = `<select class="field" data-field="${f.id}"><option value="">—</option>${f.options.map((o) => `<option ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
      else if (f.type === "checkbox") inp = `<label><input type="checkbox" data-field="${f.id}" ${v ? "checked" : ""} /> да</label>`;
      else inp = `<input class="field" data-field="${f.id}" type="${f.type === "number" ? "number" : f.type === "date" ? "date" : "text"}" value="${esc(v || "")}" />`;
      return `<div><label class="lbl">${esc(f.name)}</label>${inp}</div>`;
    }).join("");
  }
  function readFields(root) { const out = {}; root.querySelectorAll("[data-field]").forEach((el) => { out[el.dataset.field] = el.type === "checkbox" ? el.checked : el.value; }); return out; }
  function fieldRows(entity, values) {
    values = values || {};
    return fieldsFor(entity).map((f) => `<dt>${esc(f.name)}</dt><dd>${f.type === "checkbox" ? (values[f.id] ? "да" : "нет") : esc(values[f.id] || "—")}</dd>`).join("");
  }

  // ---- auth ---------------------------------------------------------------
  let setupMode = false;
  let setupCode = false;
  function showAuth(setup) {
    setupMode = !!setup;
    if (inboxFrame) { inboxFrame.remove(); inboxFrame = null; } // no chats behind the login form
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
    if (!st.configured) { modal(`<h2>Telegram-уведомления</h2><p class="muted">Telegram-бот не настроен (BOT_TOKEN или CRM_BOT_TOKEN в .env). Без него уведомления в Telegram невозможны; включите push-уведомления на телефоне — ссылка «Уведомления на этом устройстве».</p><div class="row-actions"><button class="btn primary" data-close>Понятно</button></div>`); return; }
    const render = (code) => modal(`<h2>Telegram-уведомления</h2>
      ${st.linked ? `<p>✅ Telegram подключён: уведомления CRM приходят вам в личку от ${st.separate ? "бота уведомлений CRM" : "рабочего бота"}${st.bot ? ` <b>@${esc(st.bot)}</b>` : ""} — это замена уведомлений приложения на телефоне. Ответ на уведомление о сообщении уходит гостю.</p>${st.bot_error ? `<p class="small" style="color:var(--red)">Бот уведомлений не отвечает: ${esc(st.bot_error)}</p>` : ""}
        <div class="small muted" style="margin:10px 0 4px">Что присылать:</div>
        <div id="tg-prefs" style="display:flex;flex-direction:column;gap:6px">${(st.kinds || []).filter((k) => !k.admin || st.admin).map((k) => `<label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" data-pref="${esc(k.key)}" ${st.prefs && st.prefs[k.key] ? "checked" : ""} /><span><b>${esc(k.name)}</b> <span class="muted small">— ${esc(k.hint)}</span></span></label>`).join("")}</div>
        <div class="row-actions" style="margin-top:12px"><button class="btn" id="tg-unlink">Отключить</button><button class="btn primary" data-close>Закрыть</button></div>` :
      `<p>Чтобы получать уведомления CRM в Telegram (сообщения гостей, задачи, брони — даже когда CRM закрыта):</p>
        <ol style="margin:6px 0 10px 18px"><li>Откройте ${st.separate ? "бота уведомлений CRM" : "рабочего бота"}${st.bot ? ` <b>@${esc(st.bot)}</b>` : ""} в Telegram и нажмите /start.</li><li>Отправьте ему команду:</li></ol>
        <div class="mono" style="font-size:20px;text-align:center;padding:10px;background:var(--fill);border-radius:10px;user-select:all">/link ${esc(code)}</div>
        <p class="muted small" style="margin-top:8px">Код действует 30 минут. После этого уведомления о чатах без ответа будут приходить вам лично; ответ на уведомление в Telegram уходит гостю.</p>
        <div class="row-actions"><button class="btn" id="tg-copy">Скопировать команду</button><button class="btn primary" data-close>Готово</button></div>`}`);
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
    modal(`<h2>Сменить пароль</h2><label class="lbl">Текущий пароль</label><input class="field" id="np-cur" type="password" autocomplete="current-password" />
      <label class="lbl">Новый пароль</label><input class="field" id="np" type="password" minlength="8" autocomplete="new-password" placeholder="не короче 8 символов" />
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="np-go">Сохранить</button></div>`);
    $("np-go").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try { await post("/me/password", { current: $("np-cur").value, password: $("np").value }); closeModal(); toast("Пароль изменён"); } catch (err) { toast(err.message); e.target.disabled = false; }
    });
  });

  // ---- routing --------------------------------------------------------------
  const ROUTES = {};
  const TITLES = { home: "Nova Home", messages: "Сообщения", bookings: "Шахматка", cash: "Оплаты", clients: "Гости", deals: "Сделки", tasks: "Задачи", reg: "Регистрация", analytics: "Аналитика",
    auto: "Автосообщения", connections: "Подключения", settings: "Настройки", channels: "Каналы", integrations: "Интеграции", commands: "Быстрые команды", fields: "Поля карточек", pipelines: "Воронки", users: "Пользователи" };
  // navigate(after): «after» runs once the page has painted (and only if no newer navigation happened meanwhile)
  function navigate(after) {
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
    $("top-title").textContent = TITLES[r] || "Nova Home";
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
  // the chats iframe asks to open a booking card
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || !e.data) return;
    if (e.data.nh === "booking" && e.data.id) openBooking(parseInt(e.data.id, 10));
    if (e.data.nh === "conv") document.body.classList.toggle("conv-open", !!e.data.open && S.route === "messages");
  });
  // client statuses («Без брони», «Постоянник»…), editable in «Поля карточек»
  async function loadStatuses(force) { if (!S.statuses || force) S.statuses = (await get("/clients/statuses").catch(() => ({ items: [] }))).items || []; return S.statuses; }
  function statusTag(name, extra) { if (!name) return ""; const s = (S.statuses || []).find((x) => x.name === name); const col = s ? s.color : "#6B7280"; return `<span class="tag st" style="background:${col}22;color:${col}" ${extra || ""}>${esc(name)}</span>`; }
  function statusOptions(sel) { const names = (S.statuses || []).map((s) => s.name); if (sel && !names.includes(sel)) names.push(sel); return `<option value="">— без статуса —</option>` + names.map((n) => `<option value="${esc(n)}" ${n === sel ? "selected" : ""}>${esc(n)}</option>`).join(""); }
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
  function spark(vals, color) {
    const v = (vals || []).filter((x) => x != null);
    if (v.length < 2) return "";
    const mx = Math.max(...v), mn = Math.min(...v), W = 96, H = 34;
    const pts = vals.map((x, i) => x == null ? null : `${(i * W / (vals.length - 1)).toFixed(1)},${(H - 4 - (mx === mn ? 0.5 : (x - mn) / (mx - mn)) * (H - 8)).toFixed(1)}`).filter(Boolean).join(" ");
    return `<svg class="sp" viewBox="0 0 ${W} ${H}" aria-hidden="true"><polyline fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/></svg>`;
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
    const chats = [...(b.chats || []), ...(b.chat_candidates || []).filter((c) => !(b.chats || []).some((x) => x.id === c.id)).map((c) => Object.assign({}, c, { pinned: false }))];
    docsToChatForm(b, chats);
  }

  // «Ожидаемая выручка»: this month = fact so far + already booked; next months = booked. One row per month.
  function expectedCard(list, title) {
    if (!list || !list.length) return "";
    const MS = ["янв.", "февр.", "мар.", "апр.", "мая", "июн.", "июл.", "авг.", "сент.", "окт.", "нояб.", "дек."];
    const row = (x) => {
      const mi = parseInt(x.month.slice(5), 10) - 1;
      const f = x.expected > 0 ? Math.min(100, Math.round(100 * x.fact / x.expected)) : 0;
      const ly = x.last_year ? `<span class="ex-ly">год назад ${usd(x.last_year)}</span>` : "";
      const detail = x.current
        ? `<div class="ex-bar"><i style="width:${f}%"></i></div><div class="ex-sub"><span><b class="ex-dot f"></b>факт 1–${x.days_done} ${MS[mi]}: ${usd(x.fact)}</span><span><b class="ex-dot b"></b>ещё забронировано: ${usd(x.booked)}</span></div>`
        : `<div class="ex-sub"><span>забронировано ${plural(x.occupied, "ночь", "ночи", "ночей")} · загрузка ${x.occupancy == null ? "—" : Math.round(x.occupancy) + "%"}</span></div>`;
      return `<div class="ex-row"><div class="ex-hd"><span class="ex-m">${esc(x.label)}${x.current ? ' <em>идёт</em>' : ""}</span><b>${usd(x.expected)}</b></div>${detail}<div class="ex-foot">${ly}${x.unpriced ? `<span class="ex-warn">${plural(x.unpriced, "ночь", "ночи", "ночей")} без цены не посчитаны</span>` : ""}</div></div>`;
    };
    return `<div class="card ex-card"><div class="ch"><h3>${esc(title || "Ожидаемая выручка")}</h3><span class="muted small">по уже сделанным броням</span></div><div class="ex-list">${list.map(row).join("")}</div></div>`;
  }

  // ---- home -----------------------------------------------------------------
  const minsW = (v) => v == null ? "—" : v < 1 ? "до 1 мин" : v < 60 ? `${Math.round(v)} мин` : (() => { const h = Math.floor(Math.round(v) / 60), m = Math.round(v) % 60; return h >= 10 || !m ? `${h} ч` : `${h} ч ${m} мин`; })();
  const speedCls = (v) => v == null ? "" : v > 15 ? "bad" : v > 5 ? "warn" : "ok";
  const SPEED = [["all", "Средний ответ"], ["new", "Новый клиент"], ["return", "После тишины"]];
  // how the team talks to guests (admin): real waiting times + the last AI review in short
  function reviewCard(v, sp, admin) {
    if (!v) return "";
    const r = v.review, sc = (x) => x == null ? "" : x >= 8 ? "ok" : x >= 6 ? "warn" : "bad";
    const run = !admin ? "" : `<button class="btn sm" id="hr-run" ${v.running ? "disabled" : ""}>${v.running ? "ИИ читает переписки…" : r ? "Разобрать заново" : "Разобрать за 7 дней"}</button>`;
    const err = v.error && !v.running ? `<div class="hr-err">Последний разбор не получился: ${esc(v.error)}</div>` : "";
    const head = `<div class="ch"><h3>Качество общения</h3><a href="#analytics/review">Подробнее</a></div>`;
    const speed = sp ? `<div class="muted small">Как быстро отвечаем · 7 дней · норма до ${NORM} мин</div><div class="hr-sc c3">${SPEED.map(([k, n]) => `<div><b class="${speedCls(sp[k].avg)}">${minsW(sp[k].avg)}</b><small>${n.toLowerCase()}</small></div>`).join("")}</div>` : "";
    if (!r && !admin) return `<div class="card">${head}${speed}</div>`;
    if (!r) return `<div class="card">${head}${err}${speed}<div class="muted small">ИИ прочитает чаты за неделю: оценит вежливость, чистоту речи и продажи, покажет, что исправить и каких гостей вернуть. Оплата со счёта ИИ.</div><div class="hr-b">${run}</div></div>`;
    const s = r.scores || {}, t = (k, n) => `<div><b class="${sc(s[k])}">${s[k] == null ? "—" : s[k]}</b><small>${n}</small></div>`;
    const lost = r.lost || [];
    return `<div class="card">${head}${err}${speed}
      <div class="muted small">Оценки ИИ из 10 · ${esc(dShort(r.from))} – ${esc(dShort(r.to))} · ${plural(r.chats, "чат", "чата", "чатов")}</div>
      <div class="hr-sc">${t("politeness", "вежливость")}${t("clean", "чистота")}${t("sales", "продажи")}${t("clarity", "ясность")}</div>
      ${(r.recommendations || []).length ? `<ol class="hr-do">${r.recommendations.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>` : ""}
      <div class="hr-b">${lost.length && admin ? `<a class="btn sm primary" data-rvlost href="${lost.length === 1 && lost[0].chat_id ? "#messages/" + lost[0].chat_id : "#analytics/review"}">Вернуть ${plural(lost.length, "гостя", "гостей", "гостей")}</a>` : ""}${run}</div></div>`;
  }
  ROUTES.home = async () => {
    const seq = S.navSeq;
    const d = await get("/dashboard");
    if (stale(seq)) return;
    if (d.features) S.features = Object.assign({}, S.features, d.features);
    S.home = d;
    const n = d.numbers || {}, a = d.attention || {}, tk = d.tasks || {}, rp = d.reply || {};
    const admin = S.me.role === "admin";
    const now = new Date(), hh = now.getHours();
    const hi = hh < 5 ? "Доброй ночи" : hh < 12 ? "Доброе утро" : hh < 18 ? "Добрый день" : "Добрый вечер";
    const first = (S.me.name || "").split(/\s+/)[0];
    const WDF = ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];
    const line = `${WDF[now.getDay()]}, ${now.getDate()} ${MONTHS_FULL[now.getMonth()]} · сегодня ${plural(d.arrivals, "заезд", "заезда", "заездов")} и ${plural(d.departures, "выезд", "выезда", "выездов")}${a.waiting ? `, ${plural(a.waiting, "гость ждёт", "гостя ждут", "гостей ждут")} ответа` : ""}`;
    const unpaid = a.unpaid || [];
    const rd = rp.median != null && rp.prev != null ? Math.round(rp.median - rp.prev) : null;
    const kpis = `<div class="kpis">
      <a class="kpi k1" href="#bookings"><div class="ic"><svg><use href="#i-bed"/></svg></div><small>Загрузка сегодня</small><b>${n.occupancy == null ? "—" : Math.round(n.occupancy) + "%"}</b>${dl(n.occupancy_d, " п.")}<span class="sub">${n.available ? `${n.occupied} из ${n.available} кв.` : ""}</span>${spark(n.spark_occupancy, "#5B47E0")}</a>
      ${admin ? `<a class="kpi k2" href="#analytics"><div class="ic"><svg><use href="#i-cash"/></svg></div><small>Выручка · ${n.month_days ? `1–${n.month_days} ${esc(MONTHS[new Date().getMonth()])}` : esc((n.month_label || "").toLowerCase())}</small><b>${usd(n.revenue)}</b>${dl(n.revenue_d, "%")}<span class="sub">${esc(n.revenue_base || "")}</span>${spark(n.spark_revenue, "#1E9E63")}</a>`
        : `<a class="kpi k2" href="#bookings"><div class="ic"><svg><use href="#i-cal"/></svg></div><small>Свободно сегодня</small><b>${n.free == null ? "—" : n.free}</b><span class="sub">загрузка на неделю ${pct(n.week_ahead)}</span></a>`}
      <a class="kpi k3" href="#" data-day="1"><div class="ic"><svg><use href="#i-in"/></svg></div><small>Заезды / выезды</small><b>${d.arrivals} / ${d.departures}</b>${unpaid.length ? `<span class="dl dn">${plural(unpaid.length, "с долгом", "с долгом", "с долгом")}</span><span class="sub">${usd(a.unpaid_sum)} к получению</span>` : `<span class="dl up">${d.arrivals ? "все оплачены" : "без заездов"}</span><span class="sub">живут ${d.staying}</span>`}</a>
      <a class="kpi k4" href="#messages"><div class="ic"><svg><use href="#i-chat"/></svg></div><small>Ответ гостям</small><b>${minsH(rp.median)}</b>${rd != null ? dl(rd, " мин", "down") : ""}<span class="sub">медиана за 7 дн.${a.waiting ? ` · ${a.waiting} ждут` : ""}</span></a>
    </div>`;
    // today by the hour, with a «now» line between what is done and what is ahead
    const nowHM = `${pad(hh)}:${pad(now.getMinutes())}`;
    const events = d.events || [];
    // today, short: only what is still ahead (and the last half hour), one line each, at most 5
    const hmMin = (t) => parseInt(t, 10) * 60 + parseInt(String(t).slice(3, 5), 10);
    const nowMin = hmMin(nowHM);
    const ahead = events.filter((e) => hmMin(e.time) >= nowMin - 30);
    const nIn = events.filter((e) => e.kind === "in").length, nOut = events.length - nIn;
    const tlRow = (e) => { const debt = Number(e.debt) > 0 && e.pay !== "paid";
      return `<div class="tlc" data-bopen="${e.id}"><b class="t">${esc(e.time)}${e.time_set ? "" : "?"}</b><span class="k ${e.kind}">${e.kind === "in" ? "заезд" : "выезд"}</span><span class="a">${esc(e.apartment)}</span><span class="g">${esc(e.guest || "Гость")}</span>${debt ? `<span class="badge b-red">долг ${usd(e.debt)}</span>` : e.kind === "out" && e.tight ? `<span class="badge b-orange">впритык</span>` : ""}</div>`; };
    const tl = ahead.slice(0, 5).map(tlRow).join("") + (ahead.length > 5 ? `<a href="#" class="tlc more" data-day="1">ещё ${ahead.length - 5} — все брони дня</a>` : "");
    // attention
    const att = [];
    if (unpaid.length) att.push(`<a class="at" href="#" ${unpaid.length === 1 ? `data-bopen="${unpaid[0].id}"` : `data-go="#analytics/debts"`}><div class="n b-red">${unpaid.length}</div><div><b>Долг при заезде сегодня</b><small>${usd(a.unpaid_sum)} · ${unpaid.map((x) => esc(x.apartment)).join(", ")}</small></div></a>`);
    if (a.waiting) att.push(`<a class="at" href="#messages${a.oldest ? "/" + a.oldest.id : ""}"><div class="n b-orange">${a.waiting}</div><div><b>Гости ждут ответа</b><small>${a.oldest ? `дольше всех — ${minsH(a.oldest.wait_min)} · ${esc(a.oldest.title || "")}` : ""}</small></div></a>`);
    if ((a.nocontact || []).length) att.push(`<a class="at" href="#" data-bopen="${a.nocontact[0].id}"><div class="n b-acc">${a.nocontact.length}</div><div><b>Заезд сегодня, связи не было</b><small>${a.nocontact.map((x) => esc(x.apartment) + " · " + esc(x.guest || "Гость")).join(", ")}</small></div></a>`);
    if ((a.tight || []).length) att.push(`<a class="at" href="#" data-day="1"><div class="n b-blue">${a.tight.length}</div><div><b>Уборка впритык</b><small>${a.tight.map((x) => `${esc(x.apartment)} · ${x.gap_min >= 60 ? Math.floor(x.gap_min / 60) + " ч " : ""}${x.gap_min % 60 ? (x.gap_min % 60) + " мин" : ""}`).join(", ")} между гостями</small></div></a>`);
    if (tk.overdue) att.push(`<a class="at" href="#tasks"><div class="n b-red">${tk.overdue}</div><div><b>Просроченные задачи</b><small>за последнюю неделю</small></div></a>`);
    const attHtml = att.length ? att.join("") : `<div class="at ok">✓ Всё в порядке: долгов при заезде нет, все гости с ответом</div>`;
    // month calendar with occupancy per day
    const cal = n.calendar || [];
    let calHtml = "";
    if (cal.length) {
      const d0 = new Date(cal[0].date + "T00:00"); const lead = (d0.getDay() + 6) % 7; const t = todayIso();
      calHtml = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"].map((w) => `<div class="w">${w}</div>`).join("") + "<div></div>".repeat(lead) +
        cal.map((x) => { const day = parseInt(x.date.slice(8), 10), o = x.occupancy; const k = x.date === t ? "tod" : x.date < t ? "past" : o >= 95 ? "full" : o >= 80 ? "hi" : o != null && o < 50 ? "lo" : "";
          return `<div class="d0 ${k}" data-cal="${x.date}" title="${o == null ? "" : `загрузка ${o}% · свободно ${x.free}`}">${day}<em>${o == null ? "" : Math.round(o) + "%"}</em></div>`; }).join("");
    }
    const nb = d.new_bookings || [];
    const pushNeed = await pushNeeded();
    if (stale(seq)) return;
    $("main").innerHTML = `
      <div class="hello"><div><h1>${hi}${first ? ", " + esc(first) : ""}</h1><p>${line}</p></div></div>
      ${kpis}
      ${admin ? expectedCard(n.expected) : ""}
      <div class="home">
        <div>
          ${pushNeed ? `<div class="card push-card"><div class="small">${pushNeed === "ios" ? "Уведомления о сообщениях гостей на этот iPhone: Поделиться → «На экран “Домой”», затем откройте CRM с экрана «Домой»." : "Уведомления о сообщениях гостей на это устройство выключены."}</div><div class="btns">${pushNeed === "ios" ? "" : `<button class="btn sm primary" id="push-on">Включить</button>`}<button class="btn sm" id="push-tg">Telegram</button><button class="btn sm" id="push-x" title="Скрыть на неделю">✕</button></div></div>` : ""}
          <div class="card"><div class="ch"><h3>Быстрые действия</h3></div>
            <div class="qa"><a href="#cash"><span><svg><use href="#i-cash"/></svg></span>Записать оплату</a><button id="qa-task"><span><svg><use href="#i-plus"/></svg></span>Новая задача</button><button id="qa-report"><span><svg><use href="#i-doc"/></svg></span>Список горничным</button><a href="#bookings"><span><svg><use href="#i-cal"/></svg></span>Шахматка</a></div></div>
          <div class="card"><div class="ch"><h3>Сегодня</h3><a href="#" data-day="1">${events.length ? `заездов ${nIn} · выездов ${nOut}` : "Все брони дня"}</a></div>
            ${!events.length ? `<div class="muted">Сегодня заездов и выездов нет · живут ${d.staying}</div>` : ahead.length ? `<div class="tlist">${tl}</div>` : `<div class="muted">На сегодня всё: заезды и выезды прошли</div>`}</div>
          <div class="card"><div class="ch"><h3>Новые брони</h3><a href="#bookings">Шахматка</a></div>
            ${nb.length ? `<div class="bl">${nb.map((b) => `<div class="br" data-bopen="${b.id}"><div class="th ${aptCls(b.apartment)}">${esc(b.apartment)}</div><div><b>${esc(b.guest || "Гость")}</b><small>${b.phone ? "+" + esc(b.phone) + " · " : ""}${esc(b.source || "")}</small></div><div><b>${esc(dShort(b.checkin))} – ${esc(dShort(b.checkout))}</b><small>${plural(b.nights || 0, "ночь", "ночи", "ночей")}</small></div><div><b>${usd(b.amount)}</b><small>${esc(ago(b.created))}</small></div>${payBadge(b.pay)}</div>`).join("")}</div>` : `<div class="muted">Новых броней нет</div>`}</div>
        </div>
        <div>
          <div class="card"><div class="ch"><h3>Требует внимания</h3></div><div class="att">${attHtml}</div></div>
          ${reviewCard(d.review, d.speed, admin)}
          ${cal.length ? `<div class="card"><div class="ch"><h3>${esc(n.month_label || "")} ${now.getFullYear()}</h3>${admin ? `<a href="#analytics">Статистика</a>` : ""}</div><div class="cal">${calHtml}</div>
            <div class="note" style="margin-top:8px">Загрузка по дням из шахматки. Нажмите на день — откроется шахматка с этой даты.</div></div>` : ""}
          <div class="card"><div class="ch"><h3>Задачи</h3><a href="#tasks">Эта неделя</a></div>
            <div class="ts"><a href="#tasks" class="b-green"><b>${tk.done || 0}</b><small>сделано</small></a><a href="#tasks" class="b-orange"><b>${tk.open || 0}</b><small>в работе</small></a><a href="#tasks" class="b-red"><b>${tk.overdue || 0}</b><small>просрочено</small></a></div>
            ${tk.mine_today ? `<div class="note" style="margin-top:8px">Ваших на сегодня: ${tk.mine_today}</div>` : ""}</div>
          <div class="note" style="padding:0 4px">RealtyCalendar: ${d.last_sync ? "обновлено " + esc(dtShort(d.last_sync)) : "ещё не синхронизировано"} · WhatsApp: ${d.wa === "connected" ? "на связи" : "через Wazzup / не подключён по QR"}</div>
        </div>
      </div>`;
    const on = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
    on("qa-task", () => taskForm({ title: "" }, () => navigate()));
    on("qa-report", () => reportModal(d));
    on("push-on", (e) => busy(e.currentTarget, async () => { await enablePush(); navigate(); }));
    on("hr-run", (e) => { if (!confirm("Разбор оплачивается со счёта ИИ. Начать?")) return; busy(e.currentTarget, async () => { await post("/reviews/run"); toast("ИИ читает переписки, обычно 1–3 минуты"); navigate(); }); });
    const bl = document.querySelector("[data-rvlost]"); if (bl) bl.addEventListener("click", () => { S.cache.rv = { id: 0, days: 7 }; S.cache.rvLost = true; });
    if (admin && d.review && d.review.running) setTimeout(() => { if (!stale(seq)) navigate(); }, 10000);
    on("push-tg", () => telegramLink());
    on("push-x", () => { try { localStorage.setItem("nh_pushbar_off", String(Date.now() + 7 * 86400000)); } catch (err) { /* ignore */ } navigate(); });
    onMain((e) => {
      const w = e.target.closest("[data-write]"); if (w) { e.preventDefault(); writeTo(parseInt(w.dataset.write, 10), parseInt(w.dataset.chat, 10) || 0); return; }
      const dc = e.target.closest("[data-docs]"); if (dc) { e.preventDefault(); docsFor(parseInt(dc.dataset.docs, 10)); return; }
      const bo = e.target.closest("[data-bopen]"); if (bo) { e.preventDefault(); openBooking(parseInt(bo.dataset.bopen, 10)); return; }
      const dy = e.target.closest("[data-day]"); if (dy) { e.preventDefault(); S.cache.bk = Object.assign(S.cache.bk || {}, { view: "day", date: todayIso() }); location.hash = "#bookings"; if (S.route === "bookings") navigate(); return; }
      const cd = e.target.closest("[data-cal]"); if (cd) { const st = S.cache.bk || {}; st.view = "chess"; st.v = 2; st.span = 75; st.start = addDays(cd.dataset.cal, -14); st.sx = null; S.cache.bk = st; location.hash = "#bookings"; return; }
      const go = e.target.closest("[data-go]"); if (go) { e.preventDefault(); location.hash = go.dataset.go; }
    });
  };
  // the morning list for the housekeepers (was a card on the old home page): times, copy, send to the work chat
  function reportModal(d) {
    const r = d.report || { rows: [], departures: [] }; const last = (d.report_last_sent || "").split("|");
    modal(`<h2>Список для горничных</h2><div class="muted small" style="margin-bottom:8px">Заезды сегодня по времени. Нажмите на время, чтобы уточнить.</div>
      ${r.rows.length ? `<div class="rep">${r.rows.map((x, i) => `<div class="rep__row"><b class="rep__n">${i + 1}</b><button class="rep__t ${x.eta_src === "chat" ? "ok" : x.eta_src === "calendar" ? "" : "ask"}" data-eta-bk="${x.booking_id}" data-eta="${esc(x.eta)}" data-note="${esc(x.note)}">${esc(x.eta)}${x.eta_src === "default" ? " (не уточнено)" : ""}</button><span class="rep__apt"><b>${esc(x.apartment)}</b></span><span class="rep__g">${esc(x.guest || "Гость")}${x.note ? ` <span class="muted">· ${esc(x.note)}</span>` : ""}${x.turnover ? ` <span class="tag">уборка после выезда в ${esc(x.departure_time)}</span>` : ""}</span></div>`).join("")}</div>` : `<div class="muted">Сегодня заездов нет</div>`}
      ${r.departures.length ? `<div class="muted small" style="margin-top:8px">🚪 Выезды: ${r.departures.map((x) => `${esc(x.apartment)} до ${esc(x.time)}`).join(", ")}</div>` : ""}
      <div class="muted small" style="margin-top:6px">${last[0] === d.date ? "Сегодня отправлено в " + esc((last[1] || "").slice(11, 16)) + ". " : "Утром уходит в рабочий чат автоматически. "}Если время меняется после отправки, сообщение в чате редактируется.</div>
      <pre id="rep-text" class="rep__text">${esc(r.text || "")}</pre>
      <div class="row-actions"><button class="btn" id="rep-copy">Копировать</button><button class="btn primary" id="rep-send" ${S.features.bot === false ? `disabled title="Telegram-бот не настроен"` : ""}>Отправить в рабочий чат</button></div>`, true);
    $("rep-copy").addEventListener("click", async () => {
      const text = $("rep-text").textContent;
      try { await navigator.clipboard.writeText(text); toast("Скопировано — вставьте в WhatsApp-группу"); }
      catch (e) { try { const rg = document.createRange(); rg.selectNodeContents($("rep-text")); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(rg); } catch (e2) { /* ignore */ } toast("Выделено — скопируйте"); }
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
    $("main").innerHTML = `
      <div class="page-head"><h1>Сделки</h1><div style="display:flex;gap:8px"><button class="btn" id="deal-backfill" title="Каждый чат — лид: создать сделки для чатов без сделки и передвинуть сделки по броням">Из чатов и броней</button><button class="btn primary" id="deal-add">Новая сделка</button></div></div>
      <div class="toolbar">
        ${S.pipelines.length > 1 ? `<select class="field" id="pipe-sel" style="width:auto">${S.pipelines.map((x) => `<option value="${x.id}" ${x.id === p.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>` : ""}
        <input class="field grow" id="deal-q" placeholder="Поиск: название, клиент, объект" value="${esc(q)}" />
        <span class="muted small">${plural(deals.length, "сделка", "сделки", "сделок")}</span>
        <span class="muted small kb-hint" title="Доска листается колёсиком мыши или тачпадом, Shift не нужен">← → этапы: колёсико / тачпад</span>
      </div>
      <div class="kanban" id="kanban">${p.stages.map((s) => {
        const items = deals.filter((d) => d.stage_id === s.id);
        const sum = items.reduce((a, d) => a + (Number(d.amount) || 0), 0);
        return `<div class="kcol" data-stage="${s.id}"><div class="kcol__head" title="Этап «${esc(s.name)}» — ${KIND_NAMES[s.kind] || "в работе"}"><span><i class="kcol__dot" style="background:${esc(s.color || "#999")}"></i>${esc(s.name)}</span><small>${items.length}${sum ? " · " + money(sum) : ""}</small></div>
          ${items.map((d) => `<div class="kcard ${d.unread ? "has-unread" : ""}" draggable="true" data-deal="${d.id}"><b>${esc(d.title)}${d.unread ? ` <span class="pill">${d.unread}</span>` : ""}</b>
            <div class="muted small">${esc(d.client_name || "")}${d.apartment ? " · " + esc(d.apartment) : ""}${d.checkin ? " · " + esc(dShort(d.checkin)) + (d.checkout ? "–" + esc(dShort(d.checkout)) : "") : ""}</div>
            <div class="meta"><span>${esc(d.owner_name || "")}${d.last_msg_at ? ` · ✉ ${esc(dtShort(d.last_msg_at))}` : ""}${ageDays(d.created_at) ? ` · <span class="kcard__age" title="Сделке ${esc(ageDays(d.created_at))}, создана ${esc(dtShort(d.created_at))}">${esc(ageDays(d.created_at))}</span>` : ""}</span><span class="amt">${money(d.amount)}</span></div></div>`).join("")}</div>`;
      }).join("")}</div>`;
    keepFocus("deal-q");
    const sel = $("pipe-sel");
    if (sel) sel.addEventListener("change", () => { sessionStorage.setItem("crm_pipeline", sel.value); navigate(); });
    let t;
    $("deal-q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { S.cache.dealQ = e.target.value.trim(); navigate(); }, 300); });
    $("deal-add").addEventListener("click", () => dealForm(null, { pipeline_id: p.id }));
    $("deal-backfill").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post("/deals/backfill"); toast(`Создано сделок: ${r.created}, передвинуто: ${r.moved}`); navigate(); }));
    const kb = $("kanban");
    kb.addEventListener("click", (e) => { const c = e.target.closest("[data-deal]"); if (c) openDeal(parseInt(c.dataset.deal, 10)); });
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
  async function openDeal(id) {
    let d;
    try { d = await get(`/deals/${id}`); await loadFields(); await loadPipelines(); } catch (err) { toast(err.message); return; }
    const p = S.pipelines.find((x) => x.id === d.pipeline_id) || S.pipelines[0];
    modal(`<h2>${esc(d.title)}</h2>
      <div class="muted small" style="margin-bottom:12px">${esc(d.owner_name || "")} · создана ${esc(dtShort(d.created_at))}</div>
      <dl class="kv">
        <dt>Этап</dt><dd><select class="field" id="d-stage" style="width:auto">${p.stages.map((s) => `<option value="${s.id}" ${s.id === d.stage_id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></dd>
        <dt>Клиент</dt><dd>${d.client_id ? `<a href="#clients/${d.client_id}" data-close>${esc(d.client_name)}</a>${d.client_phone ? " · +" + esc(d.client_phone) : ""}` : "—"}</dd>
        <dt>Объект</dt><dd>${esc(d.apartment || "—")}</dd>
        <dt>Даты</dt><dd>${d.checkin ? esc(dShort(d.checkin)) + " – " + esc(dShort(d.checkout)) + (nights(d.checkin, d.checkout) ? " · " + plural(nights(d.checkin, d.checkout), "ночь", "ночи", "ночей") : "") : "—"}${d.guests ? " · гостей " + d.guests : ""}</dd>
        <dt>Сумма</dt><dd>${money(d.amount) || "—"}</dd>
        ${d.booking_id ? `<dt>Бронь</dt><dd><a href="#" data-bopen="${d.booking_id}">RealtyCalendar #${d.booking_id}</a></dd>` : ""}
        ${fieldRows("deal", d.fields)}
        ${d.notes ? `<dt>Заметки</dt><dd style="white-space:pre-wrap">${esc(d.notes)}</dd>` : ""}
        ${d.chats && d.chats.length ? `<dt>Чаты</dt><dd>${d.chats.map((c) => `<a href="#messages/${c.id}" data-close>${esc(c.channel_name)} · ${esc(c.title)}</a>`).join(" · ")}</dd>` : ""}
      </dl>
      ${d.log && d.log.length ? `<div class="muted small" style="margin-top:8px">⚡ ${d.log.map((l) => `${esc(l.rule_name)}: ${esc((l.text || "").slice(0, 50))} — <span class="${l.status === "sent" ? "ok" : l.status === "failed" ? "bad" : ""}">${l.status === "sent" ? "выполнено" : esc(l.error || l.status)}</span>`).join("<br>")}</div>` : ""}
      <div class="card" style="margin-top:14px;padding:12px 14px"><div class="card__title">Задачи</div>
        ${d.tasks.length ? d.tasks.map((t) => `<div class="small ${t.status === "done" ? "muted" : ""}">${t.status === "done" ? "✓ " : "○ "}${esc(t.title)} <span class="muted">${esc(dtShort(t.due))}</span></div>`).join("") : `<div class="muted small">Нет задач</div>`}
        <button class="btn sm" id="d-task" style="margin-top:8px">+ Задача</button></div>
      <div class="row-actions"><button class="btn danger" id="d-del">Удалить</button><span style="flex:1"></span>
        ${d.client_id ? `<button class="btn" id="d-chat">Написать в WhatsApp</button>` : ""}
        <button class="btn" id="d-edit">Изменить</button><button class="btn primary" data-close>Закрыть</button></div>`);
    $("d-stage").addEventListener("change", async (e) => { try { await patch(`/deals/${id}`, { stage_id: parseInt(e.target.value, 10) }); toast("Этап изменён"); if (S.route === "deals") navigate(); } catch (err) { toast(err.message); } });
    $("d-edit").addEventListener("click", () => dealForm(d));
    $("d-task").addEventListener("click", () => taskForm({ deal_id: d.id, client_id: d.client_id, title: "" }, () => openDeal(id)));
    $("d-del").addEventListener("click", (e) => { if (!confirm("Удалить сделку?")) return; busy(e.currentTarget, async () => { await del(`/deals/${id}`); closeModal(); navigate(); }); });
    const ch = $("d-chat");
    if (ch) ch.addEventListener("click", () => openClientChat(d.client_id));
    $("modal-card").querySelectorAll("[data-bopen]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openBooking(parseInt(a.dataset.bopen, 10)); }));
  }

  async function dealForm(d, defaults) {
    d = d || Object.assign({ title: "", amount: "", apartment: "", checkin: "", checkout: "", guests: "", notes: "", client_id: null }, defaults || {});
    try { await loadClients(); await loadFields(); await loadPipelines(); } catch (err) { toast(err.message); return; }
    const pid = d.pipeline_id || S.pipelines[0].id;
    const p = S.pipelines.find((x) => x.id === pid) || S.pipelines[0];
    modal(`<h2>${d.id ? "Сделка" : "Новая сделка"}</h2>
      <label class="lbl">Название <span class="muted">(пусто — из клиента и объекта)</span></label><input class="field" id="f-title" value="${esc(d.title)}" />
      <div class="form-row"><div><label class="lbl">Клиент</label><select class="field" id="f-client">${clientOptions(d.client_id)}</select></div>
        <div><label class="lbl">Этап</label><select class="field" id="f-stage">${p.stages.map((s) => `<option value="${s.id}" ${s.id === d.stage_id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></div></div>
      <div class="form-row c3"><div><label class="lbl">Объект</label><input class="field" id="f-apt" value="${esc(d.apartment || "")}" placeholder="A-066" /></div>
        <div><label class="lbl">Заезд</label><input class="field" id="f-in" type="date" value="${esc(d.checkin || "")}" /></div>
        <div><label class="lbl">Выезд</label><input class="field" id="f-out" type="date" value="${esc(d.checkout || "")}" /></div></div>
      <div class="form-row c3"><div><label class="lbl">Сумма, $</label><input class="field" id="f-amt" type="number" step="any" value="${esc(d.amount ?? "")}" /></div>
        <div><label class="lbl">Гостей</label><input class="field" id="f-guests" type="number" value="${esc(d.guests ?? "")}" /></div>
        <div><label class="lbl">Ответственный</label><select class="field" id="f-owner">${userOptions(d.owner_uid || S.me.id)}</select></div></div>
      ${fieldsFor("deal").length ? `<div class="form-row">${fieldInputs("deal", d.fields)}</div>` : ""}
      <label class="lbl">Заметки</label><textarea class="field" id="f-notes">${esc(d.notes || "")}</textarea>
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="f-go">Сохранить</button></div>`);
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
  ROUTES.clients = async (id) => {
    if (id) return openClient(parseInt(id, 10), true);
    const seq = S.navSeq;
    const q = S.cache.clientQ || "";
    const stf = S.cache.clientSt === undefined ? null : S.cache.clientSt;
    const [, list] = await Promise.all([loadStatuses(), get(`/clients?history=1&q=${encodeURIComponent(q)}${stf !== null ? "&status=" + encodeURIComponent(stf) : ""}`)]);
    if (stale(seq)) return;
    S.cache.clients = list;
    $("main").innerHTML = `
      <div class="page-head"><h1>Клиенты</h1><div style="display:flex;gap:8px;flex-wrap:wrap">${S.me.role === "admin" ? `<a class="btn" href="${API}/clients/export.xlsx" download>⬇ Excel</a>` : ""}${S.me.role === "admin" ? `<a class="btn" href="${API}/backup/guests.xlsx" download title="Все гости и все брони, которые CRM получала из шахматки RealtyCalendar, включая пропавшие из календаря">🛟 Резервная копия гостей</a>` : ""}<button class="btn" id="c-import" title="Создать карточки для всех, кто есть в бронях и чатах">Подтянуть из броней и чатов</button><button class="btn primary" id="c-add">Добавить</button></div></div>
      <div class="toolbar"><input class="field grow" id="c-q" placeholder="Поиск: имя, телефон, email, комментарий" value="${esc(q)}" /><span class="muted small">${plural(list.length, "клиент", "клиента", "клиентов")}</span></div>
      <div class="chips"><button class="chip ${stf === null ? "is-on" : ""}" data-st="*">Все</button>${S.statuses.map((s) => `<button class="chip ${stf === s.name ? "is-on" : ""}" data-st="${esc(s.name)}" style="--c:${s.color}"><i></i>${esc(s.name)}</button>`).join("")}<button class="chip ${stf === "" ? "is-on" : ""}" data-st="">Без статуса</button>${S.me.role === "admin" ? `<a class="chip link" href="#fields">настроить</a>` : ""}</div>
      ${list.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Имя</th><th>Статус</th><th>Телефон</th><th>Визитов</th><th>Сумма</th><th>Последний выезд</th><th>Источник</th><th>Комментарий</th></tr></thead><tbody>
        ${list.map((c) => `<tr class="click" data-id="${c.id}"><td><b>${esc(c.name)}</b></td><td>${statusTag(c.status) || '<span class="muted small">—</span>'}</td><td>${c.phone ? "+" + esc(c.phone) : "—"}</td><td>${c.visits || 0}${c.nights ? ` <span class="muted small">· ${c.nights} н.</span>` : ""}</td><td>${c.amount ? money(c.amount) : ""}</td><td class="muted small">${esc(dShort(c.last_stay))}</td><td>${esc(c.source || "")}</td><td class="muted small" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.notes || "")}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="card empty">${q ? "Ничего не найдено" : "Клиентов пока нет. Нажмите «Подтянуть из броней и чатов» — карточки создадутся по номерам телефонов."}</div>`}`;
    keepFocus("c-q");
    let t;
    $("c-q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { S.cache.clientQ = e.target.value.trim(); navigate(); }, 300); });
    $("c-add").addEventListener("click", () => clientForm(null));
    $("c-import").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post("/clients/import"); toast(`Добавлено клиентов: ${r.added}`); navigate(); }));
    onMain((e) => {
      const ch = e.target.closest("[data-st]"); if (ch) { S.cache.clientSt = ch.dataset.st === "*" ? undefined : ch.dataset.st; navigate(); return; }
      const r = e.target.closest("tr[data-id]"); if (r) openClient(parseInt(r.dataset.id, 10));
    });
  };

  async function openClient(id, asPage) {
    const seq = S.navSeq;
    let c;
    try { c = await get(`/clients/${id}`); await loadFields(); await loadStatuses(); } catch (err) { if (asPage) throw err; toast(err.message); return; }
    if (asPage && stale(seq)) return;
    const fieldRowsHtml = fieldRows("client", c.fields);
    const t = todayIso();
    const bks = c.bookings || [];
    const visits = bks.filter((b) => b.checkin <= t).length, nights = bks.reduce((n, b) => n + (b.nights || dayDiff(b.checkin, b.checkout) || 0), 0);
    const total = bks.reduce((n, b) => n + Number(b.amount || 0), 0);
    const next = bks.filter((b) => b.checkout >= t).sort((p, q) => p.checkin < q.checkin ? -1 : 1)[0];
    const initials = (c.name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
    const CHL = { wa: ["W", "#25D366"], wac: ["W", "#25D366"], wz: ["W", "#25D366"], tg: ["T", "#2AABEE"], tgbot: ["T", "#2AABEE"], wztg: ["T", "#2AABEE"], ig: ["I", "#D62976"], wzig: ["I", "#D62976"], bk: ["B", "#003580"], fb: ["f", "#0084FF"] };
    const chb = (ch) => { const x = CHL[ch] || ["•", "#8A8FA3"]; return `<span class="chb" style="background:${x[1]}">${x[0]}</span>`; };
    const sec = (title, body, extra) => `<section class="cl-sec"><div class="cl-h"><h4>${title}</h4>${extra || ""}</div>${body}</section>`;
    const empty = (t2) => `<div class="cl-empty">${t2}</div>`;
    const chatsHtml = c.chats && c.chats.length ? c.chats.map((ch) => `<a class="cl-row" href="#messages/${ch.id}" data-close>${chb(ch.channel)}<span class="t"><b>${esc(ch.channel_name)}${ch.title && ch.title !== c.name ? ` · ${esc(ch.title)}` : ""}</b><small>${esc((ch.last_text || "").slice(0, 80)) || "—"}</small></span><span class="r">${ch.unread ? `<b class="pill">${ch.unread}</b>` : ""}<small>${esc(ago(ch.last_at))}</small></span></a>`).join("") : empty("Переписки ещё не было — кнопки внизу откроют чат");
    const bkHtml = bks.length ? bks.slice(0, 8).map((b) => `<a class="cl-row" href="#" data-bk="${b.id}"><span class="th ${aptCls(b.apartment)}">${esc(b.apartment || "—")}</span><span class="t"><b>${esc(dShort(b.checkin))} – ${esc(dShort(b.checkout))}</b><small>${esc(b.source || "")} · ${b.nights || dayDiff(b.checkin, b.checkout)} н${b.checkin <= t && b.checkout >= t ? " · живёт сейчас" : b.checkin > t ? " · будущая" : ""}</small></span><span class="r"><b>${usd(b.amount)}</b>${b.checkout >= t ? payBadge(b.pay) : ""}</span></a>`).join("") : empty("Броней по телефону и имени не найдено");
    const prof = profileRows(c) + fieldRowsHtml;
    const profHtml = (prof ? `<dl class="cl-kv">${prof}</dl>` : "") + (c.notes ? `<div class="cl-notes">${esc(c.notes)}</div>` : "") || empty("Пока только имя и телефон — «Изменить» добавит email, соцсети, паспорт");
    const dealsHtml = c.deals.length ? c.deals.map((d) => `<a class="cl-row" href="#" data-deal="${d.id}"><span class="t"><b>${esc(d.title)}</b><small>${esc(d.stage_name || d.stage || "")}</small></span><span class="r"><b>${d.amount ? usd(d.amount) : ""}</b></span></a>`).join("") : empty("Нет сделок");
    const tasksHtml = c.tasks.length ? c.tasks.slice(0, 6).map((tk) => `<div class="cl-row ${tk.status === "done" ? "done" : ""}"><span class="tk">${tk.status === "done" ? "✓" : "○"}</span><span class="t"><b>${esc(tk.title)}</b><small>${esc(dtShort(tk.due)) || "без срока"}</small></span></div>`).join("") : empty("Нет задач");
    const docsHtml = c.documents && c.documents.length ? c.documents.slice(0, 6).map((d) => `<a class="cl-row" href="${d.url}" target="_blank"><span class="tk">📄</span><span class="t"><b>${esc(d.title)} ${esc(d.number)}</b><small>${esc(dShort(d.created_at))}</small></span><span class="r"><b>${usd(d.amount)}</b></span></a>`).join("") : "";
    const html = `<div class="cl">
      <div class="cl-top">
        <div class="cl-av">${esc(initials)}</div>
        <div class="cl-id"><h2>${esc(c.name)}</h2>
          <div class="cl-contacts">${c.phone ? `<a href="tel:+${esc(c.phone)}">+${esc(c.phone)}</a>` : ""}${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ""}${c.source ? `<span>${esc(c.source)}</span>` : ""}</div></div>
        <select class="field sm" id="c-status" title="Статус клиента">${statusOptions(c.status)}</select>
      </div>
      <div class="cl-kpis"><div><b>${visits}</b><small>визитов</small></div><div><b>${nights}</b><small>ночей</small></div><div><b>${usd(total)}</b><small>всего</small></div><div><b>${next ? esc(dShort(next.checkin)) : "—"}</b><small>${next && next.checkin <= t ? "живёт сейчас" : "следующий заезд"}</small></div></div>
      <div class="cl-msg"><button class="btn" id="c-chat">${chb("wa")} WhatsApp</button><button class="btn" id="c-tg">${chb("tg")} Telegram</button>${c.email ? `<button class="btn" id="c-mail" ${S.features.smtp === false ? `disabled title="SMTP не настроен — Интеграции"` : ""}>✉ Email</button>` : ""}<button class="btn" id="c-edit">Изменить</button></div>
      <div class="cl-grid">
        <div>${sec("Брони", bkHtml)}${sec("Переписки", chatsHtml)}</div>
        <div>${sec("Профиль", profHtml)}${sec("Сделки", dealsHtml)}${sec("Задачи", tasksHtml)}${docsHtml ? sec("Документы", docsHtml) : ""}</div>
      </div>
      <div class="row-actions cl-foot">${S.me.role === "admin" ? `<button class="btn ghost danger" id="c-del">Удалить</button>` : ""}<span style="flex:1"></span>
        <button class="btn" id="c-task">+ Задача</button><button class="btn" id="c-deal">+ Сделка</button>
        <button class="btn" id="c-rc" title="Отправить карточку гостя в RealtyCalendar: имя, телефон, email, доп. телефон — в гостя; язык, соцсети, особенности — в примечание брони">→ В календарь</button>
        ${asPage ? `<a class="btn primary" href="#clients">К списку</a>` : `<button class="btn primary" data-close>Закрыть</button>`}</div></div>`;
    if (asPage) { $("main").innerHTML = `<div class="card">${html}</div>`; } else modal(html, true);
    const root = asPage ? $("main") : $("modal-card");
    // the card the form was opened from comes back after saving (the list behind a modal card is refreshed too)
    const back = () => { openClient(id, asPage); if (!asPage && S.route === "clients" && !location.hash.includes("/")) navigate(); };
    root.querySelector("#c-edit").addEventListener("click", () => clientForm(c, back));
    root.querySelector("#c-status").addEventListener("change", async (e) => { try { await post(`/clients/${id}/status`, { status: e.target.value }); c.status = e.target.value; toast(c.status ? "Статус: " + c.status : "Статус снят"); } catch (err) { toast(err.message); } });
    root.querySelector("#c-task").addEventListener("click", () => taskForm({ client_id: c.id, title: "" }, () => openClient(id, asPage)));
    root.querySelector("#c-deal").addEventListener("click", () => dealForm(null, { client_id: c.id, title: "" }));
    root.querySelector("#c-chat").addEventListener("click", () => openClientChat(c.id, "wa"));
    root.querySelector("#c-tg").addEventListener("click", () => openClientChat(c.id, "tg"));
    root.querySelector("#c-rc").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post(`/clients/${id}/push`); toast(r.bookings ? `В календарь: обновлено ${r.ok} из ${r.bookings} броней${r.errors.length ? " · " + r.errors[0] : ""}` : "У гостя нет текущих или будущих броней"); }));
    const cm = root.querySelector("#c-mail"); if (cm) cm.addEventListener("click", () => emailForm({ to: c.email, client_id: c.id, subject: "", text: `${c.name ? c.name.split(" ")[0] + ", " : ""}здравствуйте!\n\n`, after: asPage ? null : () => openClient(id, false) }));
    root.querySelectorAll("[data-deal]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openDeal(parseInt(a.dataset.deal, 10)); }));
    root.querySelectorAll("[data-bk]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openBooking(parseInt(a.dataset.bk, 10)); }));
    const dl = root.querySelector("#c-del");
    if (dl) dl.addEventListener("click", (e) => { if (!confirm("Удалить клиента?")) return; busy(e.currentTarget, async () => { await del(`/clients/${id}`); closeModal(); if (location.hash === "#clients") navigate(); else location.hash = "#clients"; }); });
  }

  async function openClientChat(cid, channel) {
    try { const r = await post(`/clients/${cid}/chat`, { channel: channel || "wa" }); closeModal(); location.hash = `#messages/${r.chat_id}`; } catch (err) { toast(err.message); }
  }
  const PROFILE = [["email", "Email"], ["instagram", "Instagram"], ["telegram", "Telegram"], ["phone2", "Доп. телефон"], ["birthday", "Дата рождения"], ["passport", "Паспорт"], ["city", "Город / страна"], ["lang", "Язык общения"]];
  function profileRows(c) {
    return PROFILE.filter(([k]) => c[k]).map(([k, l]) => { let v = esc(c[k]); if (k === "instagram") v = `<a href="https://instagram.com/${esc(c[k].replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//, ""))}" target="_blank">${v}</a>`; if (k === "telegram" && /^@?[a-z0-9_]{4,}$/i.test(c[k])) v = `<a href="https://t.me/${esc(c[k].replace(/^@/, ""))}" target="_blank">${v}</a>`; if (k === "email") v = `<a href="mailto:${esc(c[k])}">${v}</a>`; if (k === "birthday") v = esc(dShort(c[k])) + (c[k].length === 10 ? ` ${c[k].slice(0, 4)}` : ""); return `<dt>${l}</dt><dd>${v}</dd>`; }).join("");
  }
  // ---- email from the CRM (SMTP in .env) -----------------------------------------
  async function emailForm(o) {
    let st = { configured: false };
    try { st = await get("/email"); } catch (e) { /* ignore */ }
    modal(`<h2>Письмо</h2>
      ${st.configured ? `<div class="muted small" style="margin-bottom:8px">От: ${esc(st.from || "")}</div>` : `<div class="warn small" style="margin-bottom:8px">Email не настроен: заполните SMTP_HOST, SMTP_USER, SMTP_PASSWORD в .env (см. Интеграции → Email) и перезапустите сервер.</div>`}
      <label class="lbl">Кому</label><input class="field" id="em-to" type="email" value="${esc(o.to || "")}" placeholder="guest@example.com" />
      <label class="lbl">Тема</label><input class="field" id="em-subj" value="${esc(o.subject || "")}" />
      <label class="lbl">Текст</label><textarea class="field" id="em-text" rows="7">${esc(o.text || "")}</textarea>
      ${o.doc ? `<div class="small" style="margin-top:6px">📎 Вложение: <b>${esc(o.doc.title)} ${esc(o.doc.number)}</b> (PDF)</div>` : ""}
      <div class="row-actions"><button class="btn" id="em-cancel">Отмена</button><button class="btn primary" id="em-go" ${st.configured ? "" : "disabled"}>Отправить</button></div>`);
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
    c = c || { name: "", phone: "", email: "", source: "", notes: "", fields: {} };
    try { await loadFields(); await loadStatuses(); } catch (err) { toast(err.message); return; }
    const fieldInputsHtml = fieldInputs("client", c.fields);
    modal(`<h2>${c.id ? "Клиент" : "Новый клиент"}</h2>
      <div class="form-row"><div><label class="lbl">Имя</label><input class="field" id="cf-name" value="${esc(c.name)}" /></div>
        <div><label class="lbl">Телефон</label><input class="field" id="cf-phone" type="tel" value="${c.phone ? "+" + esc(c.phone) : ""}" placeholder="+998 90 123 45 67" /></div></div>
      <div class="form-row"><div><label class="lbl">Email</label><input class="field" id="cf-email" value="${esc(c.email || "")}" /></div>
        <div><label class="lbl">Источник</label><input class="field" id="cf-source" value="${esc(c.source || "")}" placeholder="Booking.com, Airbnb, WhatsApp…" list="src-list" /><datalist id="src-list"><option>Booking.com</option><option>Airbnb</option><option>WhatsApp</option><option>Telegram</option><option>Instagram</option><option>Рекомендация</option></datalist></div></div>
      <label class="lbl">Статус</label><select class="field" id="cf-status">${statusOptions(c.status)}</select>
      <div class="form-row"><div><label class="lbl">Instagram</label><input class="field" id="cf-instagram" value="${esc(c.instagram || "")}" placeholder="@username" /></div>
        <div><label class="lbl">Telegram</label><input class="field" id="cf-telegram" value="${esc(c.telegram || "")}" placeholder="@username или номер" /></div></div>
      <div class="form-row c3"><div><label class="lbl">Доп. телефон</label><input class="field" id="cf-phone2" type="tel" value="${esc(c.phone2 || "")}" /></div>
        <div><label class="lbl">Дата рождения</label><input class="field" id="cf-birthday" type="date" value="${esc(c.birthday || "")}" /></div>
        <div><label class="lbl">Язык общения</label><input class="field" id="cf-lang" value="${esc(c.lang || "")}" placeholder="RU / EN / UZ" list="lang-list" /><datalist id="lang-list"><option>Русский</option><option>English</option><option>O'zbek</option></datalist></div></div>
      <div class="form-row"><div><label class="lbl">Паспорт</label><input class="field" id="cf-passport" value="${esc(c.passport || "")}" placeholder="серия, номер" /></div>
        <div><label class="lbl">Город / страна</label><input class="field" id="cf-city" value="${esc(c.city || "")}" /></div></div>
      ${fieldInputsHtml ? `<div class="form-row">${fieldInputsHtml}</div>` : ""}
      <label class="lbl">Заметки</label><textarea class="field" id="cf-notes">${esc(c.notes || "")}</textarea>
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="cf-go">Сохранить</button></div>`);
    $("cf-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { name: val("cf-name"), phone: val("cf-phone"), email: val("cf-email"), source: val("cf-source"), notes: val("cf-notes"), fields: readFields($("modal-card")), status: val("cf-status"),
        instagram: val("cf-instagram"), telegram: val("cf-telegram"), phone2: val("cf-phone2"), birthday: val("cf-birthday"), passport: val("cf-passport"), city: val("cf-city"), lang: val("cf-lang") };
      const r = c.id ? await put(`/clients/${c.id}`, body) : await post("/clients", body);
      closeModal(); toast(r.rc_push ? "Сохранено · отправляю в RealtyCalendar" : "Сохранено");
      if (after) after(r.id);
      else if (S.route === "clients" && !location.hash.includes("/")) navigate(); // the list page itself
      else openClient(r.id, S.route === "clients");
    }));
  }

  // ---- tasks ------------------------------------------------------------------
  ROUTES.tasks = async () => {
    const f = S.cache.taskF || { mine: 1, status: "open", view: "list", range: "today" };
    S.cache.taskF = f;
    if (!f.range) f.range = "today";
    const byBooking = f.view === "booking";
    const range = f.status === "open" && !byBooking ? f.range : "all";
    const seq = S.navSeq;
    const data = await get(`/tasks?mine=${f.mine}&status=${f.status}${byBooking ? "&group=booking" : ""}${range !== "all" ? `&view=${range}` : ""}`);
    if (stale(seq)) return;
    const list = byBooking ? data.flatMap((g) => g.tasks) : data;
    const now = nowLocal();
    const today = todayIso();
    const groups = [["Просрочено", (t) => t.due && t.due < now && t.status === "open"], ["Сегодня", (t) => t.due && t.due.slice(0, 10) === today && !(t.due < now)],
      ["В работе", (t) => t.status === "open" && (!t.due || t.due.slice(0, 10) > today)], ["Выполнено", (t) => t.status === "done"]];
    const row = (t) => `<div class="task ${t.status}" data-id="${t.id}"><input type="checkbox" ${t.status === "done" ? "checked" : ""} data-done="${t.id}" />
      <div class="task__body"><div class="task__title">${t.is_message ? '<span class="tag blue" title="Сообщение: CRM отправит гостю сама в назначенное время">✉ авто</span> ' : ""}${esc(t.title)}${t.is_message && t.status === "open" ? ` <button class="btn sm" data-tsend="${t.id}">Отправить сейчас</button>` : ""}</div>${t.is_message ? `<div class="task__msg">${esc(t.auto_text)}</div>` : ""}${t.auto_status && t.status === "open" ? `<div class="small bad">${esc(t.auto_status.replace(/^(skipped|failed):/, "не отправлено: "))}</div>` : ""}
        <div class="task__meta">${t.due ? `<span class="${t.status === "open" && t.due < now ? "late" : ""}">${esc(dtShort(t.due))}</span>` : ""}<span>${esc(t.assignee_name || "—")}</span>${t.client_id ? `<a href="#clients/${t.client_id}">${esc(t.client_name || "клиент")}</a>` : ""}${t.deal_id ? `<a href="#" data-deal="${t.deal_id}">сделка</a>` : ""}${t.booking_id && !byBooking ? `<a href="#" data-bopen="${t.booking_id}" title="Открыть бронь">🏠 ${esc(t.booking ? t.booking.label : "бронь #" + t.booking_id)}</a>` : ""}</div></div>
      <button class="task__del" data-edit="${t.id}" title="Изменить">✎</button><button class="task__del" data-del="${t.id}" title="Удалить">✕</button></div>`;
    $("main").innerHTML = `
      <div class="page-head"><h1>Задачи</h1></div>
      <div class="page-sub">Только то, что добавили люди и ИИ-ассистент. Автоматические шаги сценария заезда здесь не показываются: они в карточке брони и на странице «Автосообщения».</div>
      <div class="toolbar"><div class="seg"><button data-tview="list" class="${!byBooking ? "is-on" : ""}">Список</button><button data-tview="booking" class="${byBooking ? "is-on" : ""}">По броням</button></div>
        <div class="seg"><button data-mine="1" class="${f.mine ? "is-on" : ""}">Мои</button><button data-mine="0" class="${!f.mine ? "is-on" : ""}">Все</button></div>
        <div class="seg"><button data-status="open" class="${f.status === "open" ? "is-on" : ""}">Открытые</button><button data-status="done" class="${f.status === "done" ? "is-on" : ""}">Выполненные</button>${byBooking ? `<button data-status="all" class="${f.status === "all" ? "is-on" : ""}">Все</button>` : ""}</div>
        ${f.status === "open" && !byBooking ? `<div class="seg" title="Срок задачи"><button data-range="today" class="${f.range === "today" ? "is-on" : ""}">Сегодня</button><button data-range="week" class="${f.range === "week" ? "is-on" : ""}">Неделя</button><button data-range="all" class="${f.range === "all" ? "is-on" : ""}">Все</button></div>` : ""}</div>
      ${byBooking ? `<div class="page-sub">Задачи по каждой брони: чек-лист создаётся в карточке брони (кнопка «Чек-лист») или автоматически — Интеграции → Чек-лист брони.</div>` : ""}
      ${byBooking ? (data.map((g) => { const b = g.booking; const total = g.open + g.done; return `<div class="card bkt ${g.overdue ? "late" : ""}"><div class="bkt__head"><div><a href="#" data-bopen="${b.id}" class="bkt__title">${esc(b.apartment || "Бронь")} · ${esc(dShort(b.checkin))}${b.checkout ? " – " + esc(dShort(b.checkout)) : ""}</a> <span class="muted">${esc(b.guest || "")}</span></div>
          <div class="bkt__prog"><span class="${g.overdue ? "bad" : g.open ? "" : "ok"}">${g.done}/${total}</span>${g.overdue ? `<span class="tag red">просрочено ${g.overdue}</span>` : ""}<div class="prog"><i style="width:${total ? Math.round(100 * g.done / total) : 0}%"></i></div></div></div>${g.tasks.map(row).join("")}</div>`; }).join("") || `<div class="card empty">Задач по броням нет. Откройте бронь и нажмите «Чек-лист».</div>`) : ""}
      <div class="card ${byBooking ? "hidden" : ""}"><div class="card__title">Новая задача</div>
        <input class="field" id="t-title" placeholder="Новая задача, например «Отправить адрес и код домофона»" />
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><input class="field" id="t-due" type="datetime-local" style="width:auto" />
          <select class="field" id="t-who" style="width:auto">${userOptions(S.me.id)}</select><button class="btn" id="t-add">Добавить</button></div></div>
      ${byBooking ? "" : groups.map(([name, fn]) => { const items = list.filter(fn); return items.length ? `<div class="card"><div class="card__title">${name} · ${items.length}</div>${items.map(row).join("")}</div>` : ""; }).join("") || `<div class="card empty">${range === "today" ? "На сегодня задач нет — посмотрите «Неделя» или «Все»" : range === "week" ? "На неделю задач нет — посмотрите «Все»" : "Задач нет"}</div>`}`;
    onMain(async (e) => {
      const tv = e.target.closest("[data-tview]"); if (tv) { f.view = tv.dataset.tview; if (f.view !== "booking" && f.status === "all") f.status = "open"; navigate(); return; }
      const bo = e.target.closest("[data-bopen]"); if (bo) { e.preventDefault(); openBooking(parseInt(bo.dataset.bopen, 10)); return; }
      const m = e.target.closest("[data-mine]"); if (m) { f.mine = parseInt(m.dataset.mine, 10); navigate(); return; }
      const st = e.target.closest("[data-status]"); if (st) { f.status = st.dataset.status; navigate(); return; }
      const rg = e.target.closest("[data-range]"); if (rg) { f.range = rg.dataset.range; navigate(); return; }
      if (e.target.id === "t-add") { addTask(); return; }
      const ts = e.target.closest("[data-tsend]"); if (ts) { busy(ts, async () => { const r = await post(`/tasks/${ts.dataset.tsend}/send`); toast(r.status === "sent" ? `Отправлено: ${r.chat}` : `Не отправлено: ${r.error}`); }).then(navigate); return; }
      const dn = e.target.closest("[data-done]"); if (dn) { try { await patch(`/tasks/${dn.dataset.done}`, { status: dn.checked ? "done" : "open" }); navigate(); } catch (err) { toast(err.message); dn.checked = !dn.checked; } return; }
      const dl = e.target.closest("[data-del]"); if (dl) { if (confirm("Удалить задачу?")) busy(dl, async () => { await del(`/tasks/${dl.dataset.del}`); navigate(); }); return; }
      const ed = e.target.closest("[data-edit]"); if (ed) { taskForm(list.find((t) => t.id === parseInt(ed.dataset.edit, 10)), navigate); return; }
      const dd = e.target.closest("[data-deal]"); if (dd) { e.preventDefault(); openDeal(parseInt(dd.dataset.deal, 10)); }
    });
    if ($("t-title")) $("t-title").addEventListener("keydown", (e) => { if (e.key === "Enter") addTask(); });
    function addTask() {
      const title = val("t-title");
      if (!title) { toast("Введите текст задачи"); return; }
      busy($("t-add"), async () => { await post("/tasks", { title, due: val("t-due") || null, assignee_uid: parseInt(val("t-who"), 10) }); toast("Задача добавлена"); navigate(); });
    }
  };

  async function taskForm(t, after) {
    try { await loadClients(); } catch (err) { toast(err.message); return; }
    modal(`<h2>${t.id ? "Задача" : "Новая задача"}</h2>
      <label class="lbl">Текст</label><input class="field" id="tf-title" value="${esc(t.title || "")}" />
      <div class="form-row"><div><label class="lbl">Срок</label><input class="field" id="tf-due" type="datetime-local" value="${esc((t.due || "").slice(0, 16))}" /></div>
        <div><label class="lbl">Исполнитель</label><select class="field" id="tf-who">${userOptions(t.assignee_uid || S.me.id)}</select></div></div>
      <label class="lbl">Клиент</label><select class="field" id="tf-client">${clientOptions(t.client_id)}</select>
      ${t.booking_id ? `<div class="muted small" style="margin-top:8px">🏠 Бронь: ${esc(t.booking ? t.booking.label : "#" + t.booking_id)}</div>` : ""}
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="tf-go">Сохранить</button></div>`);
    $("tf-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { title: val("tf-title"), due: val("tf-due") || null, assignee_uid: parseInt(val("tf-who"), 10),
        client_id: val("tf-client") ? parseInt(val("tf-client"), 10) : null, deal_id: t.deal_id || null, booking_id: t.booking_id || null };
      if (t.id) await patch(`/tasks/${t.id}`, body); else await post("/tasks", body);
      closeModal(); toast("Сохранено"); if (after) after();
    }));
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
        <div class="seg"><button data-view="chess" class="${st.view === "chess" ? "is-on" : ""}">Шахматка</button><button data-view="day" class="${st.view === "day" ? "is-on" : ""}">День</button></div>
        ${st.view === "chess" ? `${blocks.length > 1 ? `<div class="seg"><button data-flt="" class="${!st.flt ? "is-on" : ""}">Все</button>${blocks.map((b) => `<button data-flt="${esc(b)}" class="${st.flt === b ? "is-on" : ""}">Блок ${esc(b)}</button>`).join("")}</div>` : ""}`
          : `<input class="field" type="date" id="bk-date" value="${st.date}" style="width:auto" />`}
        <span style="display:inline-flex;gap:6px">${st.view === "day" ? `<button class="btn" data-step="-1" aria-label="Назад">‹</button>` : ""}<button class="btn" id="bk-today">Сегодня</button>${st.view === "day" ? `<button class="btn" data-step="1" aria-label="Вперёд">›</button>` : ""}</span>
        <button class="btn sm" id="bk-sync" title="Обновить брони из RealtyCalendar">↻ RC</button></div>`;
    let dayData = { arrivals: [], departures: [] };
    if (st.view === "day") {
      const d = await get(`/bookings/day?date=${st.date}`);
      if (stale(seq)) return;
      dayData = d;
      const PAY = { paid: ["Оплачено", "green"], prepaid: ["Предоплата", "orange"], unpaid: ["Не оплачено", "red"], unconfirmed: ["Не подтверждена", ""] };
      const CONTACT = { contacted: ["✓ связь есть", "green"], incoming: ["✉ гость писал, без ответа", "orange"], none: ["○ связи не было", "red"] };
      const payTag = (b) => { const p = PAY[b.pay] || PAY.unpaid; const part = b.pay === "prepaid" && Number(b.amount) ? ` ${money(b.paid)} из ${money(b.amount)}` : ""; return `<span class="tag ${p[1]}">${p[0]}${part}</span>`; };
      const contactTag = (b) => { const c = CONTACT[b.contact] || CONTACT.none; return `<span class="tag ${c[1]}" style="font-weight:500">${c[0]}</span>`; };
      const taskTag = (b) => { const t = b.tasks; if (!t) return `<span class="tag" style="font-weight:500">☐ без задач</span>`; const total = t.open + t.done; return `<span class="tag ${t.overdue ? "red" : t.open ? "blue" : "green"}" style="font-weight:500" title="Задачи по брони">${t.open ? "☐" : "☑"} ${t.done}/${total}${t.overdue ? " · просрочено " + t.overdue : ""}</span>`; };
      const timeBadge = (b, kind) => { const t = kind === "in" ? b.arrival_time : b.departure_time; return `<button class="bk__time ${t ? "" : "unset"}" data-time="${b.id}" data-kind="${kind}" title="${t ? "Изменить время" : "Время не указано — нажмите, чтобы задать (уйдёт в календарь)"}">${kind === "in" ? "⏰ заезд" : "⏰ выезд"} ${esc((t || (kind === "in" ? S.times[0] : S.times[1])).slice(0, 5))}${t ? "" : "?"}</button>`; };
      const bkCard = (b, kind) => `<div class="bk pay-${esc(b.pay || "unpaid")} contact-${esc(b.contact || "none")}"><div class="bk__top"><span class="bk__apt">${esc(b.apartment)}</span>${kind ? timeBadge(b, kind) : ""}<span class="bk__amt">${money(b.amount)}</span></div>
        <div class="bk__sub">${esc(dShort(b.checkin))} – ${esc(dShort(b.checkout))} · ${plural(b.nights || nights(b.checkin, b.checkout) || 0, "ночь", "ночи", "ночей")}</div>
        <div class="bk__guest">${b.client_id ? `<a href="#clients/${b.client_id}">${esc(b.guest || "Гость")}</a>` : `<b>${esc(b.guest || "Гость")}</b>`}${b.phone ? ` · +${esc(b.phone)}` : ""} <span class="muted small">· ${esc(b.source)}</span></div>
        <div class="bk__tags">${payTag(b)}${Number(b.debt) > 0 ? `<span class="tag red">долг ${money(b.debt)}</span>` : ""}${contactTag(b)}${taskTag(b)}</div>
        ${b.notes ? `<div class="bk__notes">${esc(b.notes)}</div>` : ""}
        <div class="bk__links"><a href="#" data-bopen="${b.id}">Открыть бронь</a><a href="#" data-write="${b.id}" data-chat="${b.chat_id || ""}">Написать</a><a href="#" data-bdeal="${b.id}">${b.deal_id ? "Сделка" : "+ Сделка"}</a></div></div>`;
      const planHtml = d.plan && d.plan.length ? `<div class="card plan"><div class="card__title">План подготовки · что готовить первым</div>
        <div class="muted small" style="margin:-4px 0 8px">По времени заезда. Жёлтым — в квартире сегодня ещё выезд, уборка между гостями; красным — меньше 3 часов на уборку.</div>
        ${d.plan.map((p, i) => `<div class="plan__row ${p.turnover ? (p.tight ? "tight" : "turn") : ""}"><b class="plan__n">${i + 1}</b><b class="plan__t">${esc(p.arrival_time)}${p.time_set ? "" : "?"}</b><span class="plan__apt"><a href="#" data-bopen="${p.booking_id}">${esc(p.apartment)}</a></span><span class="muted small">${esc(p.guest || "Гость")} · ${plural(p.nights || 0, "ночь", "ночи", "ночей")}</span><span class="plan__note">${p.turnover ? `выезд в ${esc(p.departure_time)} → ${p.gap_min >= 60 ? Math.floor(p.gap_min / 60) + " ч " : ""}${p.gap_min % 60 ? (p.gap_min % 60) + " мин" : ""} на уборку` : "квартира свободна с ночи"}</span></div>`).join("")}</div>` : "";
      $("main").innerHTML = `<div class="cz-head"><div><h1>Брони дня</h1><p>${esc(dLong(st.date))} · живут ${d.staying.length}</p></div>${tools([])}</div>${planHtml}<div class="bk-cols" style="margin-top:16px">
        <div class="card"><div class="card__title">Заезды · ${d.arrivals.length}</div>${d.arrivals.map((b) => bkCard(b, "in")).join("") || `<div class="muted">Нет заездов</div>`}</div>
        <div class="card"><div class="card__title">Выезды · ${d.departures.length}</div>${d.departures.map((b) => bkCard(b, "out")).join("") || `<div class="muted">Нет выездов</div>`}</div></div>`;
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
      if (e.target.id === "bk-sync") { busy(e.target, async () => { const r = await post("/integrations/sync"); toast(`Обновлено: ${r.bookings} броней`); navigate(); }); return; }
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
      modal(`<h2>${kind === "in" ? "Время заезда" : "Время выезда"} · ${esc(b.apartment || "")}</h2>
        <p class="muted small">${esc(b.guest || "Гость")} · ${esc(dShort(b.checkin))} – ${esc(dShort(b.checkout))}. Время уйдёт в RealtyCalendar и обновит план подготовки.</p>
        <input class="field" id="qt-time" type="time" value="${esc((cur || (kind === "in" ? S.times[0] : S.times[1])).slice(0, 5))}" />
        <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="qt-go">Сохранить в календарь</button></div>`);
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
    const CONTACT = { contacted: "связь есть", incoming: "гость писал, ответа нет", none: "связи не было" };
    const n = b.nights || dayDiff(b.checkin, b.checkout);
    const debt = Number(b.debt) > 0 && b.pay !== "paid";
    const html = `<div class="hd"><div class="th ${aptCls(b.apartment)}" style="width:56px;height:36px">${esc(b.apartment)}</div><div><b>${esc(b.guest || "Гость")}</b><small>${esc(b.source || "")} · № ${b.id}</small></div>${payBadge(b.pay)}</div>
      <dl class="pkv"><dt>Даты</dt><dd>${esc(dShort(b.checkin))} – ${esc(dShort(b.checkout))} · ${plural(n, "ночь", "ночи", "ночей")}</dd>
        <dt>Сумма</dt><dd>${usd2(b.amount)}${Number(b.paid) > 0 && b.pay !== "paid" ? ` · оплачено ${usd2(b.paid)}` : ""}</dd>
        ${debt ? `<dt>Долг</dt><dd class="bad">${usd2(b.debt)}</dd>` : ""}
        <dt>Заезд / выезд</dt><dd>${esc((b.arrival_time || S.times[0]).slice(0, 5))}${b.arrival_time ? "" : "?"} / ${esc((b.departure_time || S.times[1]).slice(0, 5))}${b.departure_time ? "" : "?"}</dd>
        ${b.phone ? `<dt>Телефон</dt><dd>+${esc(b.phone)}</dd>` : ""}
        <dt>Чат</dt><dd>${CONTACT[b.contact] || "—"}</dd>
        ${b.notes ? `<dt>Заметка</dt><dd class="muted">${esc(b.notes.length > 120 ? b.notes.slice(0, 120) + "…" : b.notes)}</dd>` : ""}</dl>
      <div class="btns"><button class="btn dark" data-bopen="${b.id}">Открыть бронь</button><button class="btn" data-write="${b.id}" data-chat="${b.chat_id || ""}">Написать</button><button class="btn" data-docs="${b.id}">📄 Документы</button></div>`;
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
  ROUTES.channels = async () => {
    clearInterval(chTimer); clearInterval(qrTimer);
    const seq = S.navSeq;
    const admin = S.me.role === "admin";
    const render = async () => {
      if (!$("modal").classList.contains("hidden")) return; // don't repaint under an open dialog
      const d = await get("/channels");
      if (S.route !== "channels" || stale(seq)) { clearInterval(chTimer); return; }
      const selPrev = $("bk-sel") ? $("bk-sel").value : null; // the selectors textarea survives a repaint
      const wz = d.wazzup;
      const fb = d.facebook || { configured: false, chats: 0 };
      const w = d.whatsapp, wc = d.whatsapp_cloud, ig = d.instagram, tg = d.telegram, gb = d.telegram_guest_bot, mw = d.meta_webhook;
      const ok = w.status === "connected";
      const num = w.me ? "+" + (w.me.id || "").split("@")[0].split(":")[0] : "";
      const state = (good, text) => `<div class="small ${good === true ? "ok" : good === false ? "bad" : "muted"}">${text}</div>`;
      const waAcc = (a) => {
        const on = a.status === "connected";
        const anum = a.me ? "+" + (a.me.id || "").split("@")[0].split(":")[0] : "";
        const txt = on ? "Подключён" : a.status === "offline" ? "Мост не запущен" : a.qr && a.status === "qr" ? "Отсканируйте QR-код телефоном этого номера" : a.linked ? "Переподключается… " + esc(a.error || "") : "Готовлю QR-код…";
        return `<div style="margin-top:12px"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <div><b>${esc(a.label || "WhatsApp №" + a.id)}</b>${anum ? ` <span class="muted">${esc(anum)}</span>` : ""}${a.me && a.me.name ? ` <span class="muted">· ${esc(a.me.name)}</span>` : ""}${state(on ? true : a.linked ? false : null, txt)}${on || a.chats ? `<div class="muted small">Чатов: ${a.chats || 0}</div>` : ""}</div>
            ${admin ? `<button class="btn sm ${on ? "danger" : ""}" data-wa-off="${esc(a.id)}">${on || a.linked ? "Выйти" : "Отменить"}</button>` : ""}</div>
          ${admin && !on && !a.linked ? `<ol class="muted small" style="margin:8px 0 0 18px"><li>На телефоне с этим номером: WhatsApp → Настройки → Связанные устройства</li><li>Привязка устройства → навести камеру на код</li></ol><img class="qr" data-qr="${esc(a.id)}" data-st="${esc(a.status || "")}" src="${esc(a.qr || BLANK)}" alt="QR"${a.qr && a.status === "qr" ? "" : ' style="opacity:.25"'} />` : ""}
          ${admin && !on && a.events && a.events.length ? `<details class="small" style="margin-top:6px"${a.code && a.code !== 515 ? " open" : ""}><summary>Что отвечает WhatsApp</summary><div class="muted" data-ev="${esc(a.id)}" style="margin-top:6px">${waEvents(a)}</div></details>` : ""}</div>`;
      };
      const cfgRow = (name, hint) => `<div class="muted small">${name}: <span class="mono">${esc(hint)}</span></div>`;
      const tgForm = (a) => {
        if (a.authorized) return "";
        if (!admin) return `<div class="muted small">Вход выполняет администратор.</div>`;
        const id = esc(a.id), row = (lbl, input, btn) => `<div class="form-row" style="margin-top:10px;align-items:end"><div><label class="lbl">${lbl}</label>${input}</div><div>${btn}</div></div>`;
        if (a.password_needed) return row("Пароль двухэтапной защиты", `<input class="field" id="tg-pass-${id}" type="password" autocomplete="off" />`, `<button class="btn primary" data-tg="pass" data-acc="${id}">Войти</button>`);
        if (a.pending_phone && !tgAgain[a.id]) return row(`Код из Telegram (${esc(a.pending_phone)})`, `<input class="field" id="tg-code-${id}" inputmode="numeric" autocomplete="one-time-code" placeholder="12345" />`, `<button class="btn primary" data-tg="sign" data-acc="${id}">Войти</button> <button class="btn link" data-tg="again" data-acc="${id}">другой номер</button>`);
        return row("Номер телефона аккаунта", `<input class="field" id="tg-phone-${id}" type="tel" placeholder="+998 90 123 45 67" />`, `<button class="btn primary" data-tg="send" data-acc="${id}">Получить код</button>`);
      };
      const tgWho = (a) => a.me ? (a.me.phone ? "+" + a.me.phone : a.me.username ? "@" + a.me.username : a.me.name || "") : "";
      const tgAcc = (a) => `<div style="margin-top:12px"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <div><b>${esc(a.label)}</b>${a.me ? ` <span class="muted">${esc(tgWho(a))}</span>${a.me.name && tgWho(a) !== a.me.name ? ` <span class="muted">· ${esc(a.me.name)}</span>` : ""}` : ""}${state(a.authorized && !a.error ? true : a.error ? false : null, a.authorized ? "Подключён" + (a.error ? " · " + esc(a.error) : "") : a.error ? esc(a.error) : a.password_needed ? "Код принят, нужен пароль" : a.pending_phone && !tgAgain[a.id] ? "Код отправлен в Telegram этого аккаунта" : "Введите номер этого аккаунта — код придёт в его Telegram")}${a.authorized || a.chats ? `<div class="muted small">Чатов: ${a.chats || 0}</div>` : ""}</div>
            ${admin ? `<button class="btn sm ${a.authorized ? "danger" : ""}" data-tg="off" data-acc="${esc(a.id)}">${a.authorized ? "Выйти" : a.chats ? "Убрать" : "Отменить"}</button>` : ""}</div>${tgForm(a)}</div>`;
      const wzChan = (c) => `<span class="tag ${c.state === "active" ? "green" : "orange"}">${esc(c.transport || "")}${c.plainId ? " · " + esc(c.plainId) : ""}${c.state && c.state !== "active" ? " · " + esc(c.state_text || c.state) : ""}</span>`;
      const bk = d.booking_ext || {};
      const bkBlock = `<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div><h3>Booking.com — расширение для Chrome</h3>${state(bk.alive ? (bk.session && bk.session !== "ok" && bk.session !== "expired" ? false : true) : (bk.last_ping ? false : null), bk.alive ? (bk.session && bk.session !== "ok" ? `⚠️ ${esc(bk.session_text)}` : `Расширение на связи · версия ${esc(bk.version || "")} · непрочитанных в экстранете: ${bk.unread || 0}`) : bk.last_ping ? `Нет связи с ${esc(dtShort(bk.last_ping))} — откройте экстранет в Chrome` : "Расширение ещё не подключалось")}
            <div class="muted small">Сообщения гостей Booking.com читаются из открытой вкладки экстранета на офисном компьютере и приходят сюда как канал Booking.com. Ответы из CRM расширение отправляет в экстранете. Чатов: ${bk.chats || 0}${bk.pending ? ` · в очереди на отправку: ${bk.pending}` : ""}.</div>
            ${bk.errors && bk.errors.length ? `<div class="small bad" style="margin-top:4px">Последняя ошибка: ${esc(bk.errors[0])}</div>` : ""}</div></div>
          ${admin ? `<details class="small" style="margin-top:8px"><summary>Установка и ключ</summary><ol class="muted" style="margin:6px 0 0 18px">
            <li>В папке программы есть папка <b>booking-ext</b>. В Chrome откройте <span class="mono">chrome://extensions</span>, включите «Режим разработчика», нажмите «Загрузить распакованное расширение» и выберите папку booking-ext.</li>
            <li>Нажмите на значок расширения → «Настройки»: адрес CRM <span class="mono">${esc((bk.hook_url || "").replace(/\/api\/inbox\/ext$/, "") || location.origin)}</span>, ключ <span class="mono">${esc(bk.token || "")}</span>.</li>
            <li>Откройте в Chrome экстранет Booking.com → Сообщения и оставьте вкладку открытой. Статус выше станет зелёным в течение минуты. Пока страницей никто не пользуется, расширение само открывает неотвеченные разговоры по очереди и читает их.</li>
            <li>«Время сессии истекло» в экстранете расширение закрывает само (нажимает «Обновить страницу»), а в простое перезагружает вкладку каждые 20 минут, чтобы сессия не протухала. Если Booking выкинул на страницу входа, владельцу приходит Telegram-сообщение: войти нужно руками.</li>
            <li>После каждого обновления CRM: chrome://extensions → ⟳ на карточке расширения, иначе Chrome работает со старой версией (нужна 1.9+).</li>
            <li>Если сообщения не читаются: в меню расширения нажмите «Снимок страницы» и пришлите файл разработчику — селекторы ниже подстроятся без переустановки.</li></ol>
            ${(() => { const cu = bk.catchup, cl = bk.catchup_last; return `<div style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="btn sm" id="bk-catchup" ${cu ? "disabled" : ""}>Догрузить пропущенное</button>
              <span class="muted small">${cu ? `Идёт догрузка (${esc(cu.why || "")}): с ${esc(dtShort(cu.since))}, перечитано тредов — ${cu.found || 0}. Расширение листает весь список и открывает всё, чего нет в CRM.` : `После сбоев (истёкшая сессия, страница входа, закрытая вкладка, перезапуск CRM) расширение само перечитывает весь список и забирает пропущенные сообщения${cl ? `; последняя догрузка ${esc(dtShort(cl.finished))}: ${cl.found || 0} тредов` : ""}. Кнопка запускает то же за последние 7 дней.`}</span></div>`; })()}
            ${(() => { const im = bk.import || {}; return `<div style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="btn sm ${im.on ? "" : "primary"}" id="bk-import">${im.on ? "Остановить импорт" : "Импортировать историю переписок"}</button>
              <span class="muted small">${im.on ? `Идёт импорт: прочитано чатов — ${im.done_chats || 0}. Расширение листает весь список и каждый тред до начала, пока компьютером никто не пользуется.` : im.finished ? `Импорт завершён ${esc(dtShort(im.finished))}, прочитано чатов: ${im.done_chats || 0}.` : "Заберёт все прошлые переписки из экстранета. Старые сообщения приходят без уведомлений; треды с красной точкой (без ответа) остаются непрочитанными."}</span></div>`; })()}
            ${bk.debug ? `<details style="margin-top:8px"><summary class="muted small">Что расширение видит в открытом разговоре (разбор страницы${bk.debug_at ? ", " + esc(dtShort(bk.debug_at)) : ""})</summary><pre class="mono small" style="white-space:pre-wrap;max-height:260px;overflow:auto;background:#F3F4F6;padding:8px;border-radius:8px">${esc(bk.debug)}</pre></details>` : ""}
            <label class="lbl" style="margin-top:8px">Селекторы страницы (JSON, для настройки)</label><textarea class="field mono" id="bk-sel" rows="6">${esc(JSON.stringify(bk.selectors || {}, null, 1))}</textarea>
            <div style="margin-top:6px"><button class="btn sm" id="bk-sel-save">Сохранить селекторы</button></div></details>` : ""}</div>`;
      $("main").innerHTML = `<div class="page-head"><h1>Каналы</h1></div><div class="page-sub">Откуда приходят сообщения в «Сообщения». Все каналы попадают в один список чатов, карточка клиента создаётся сама.</div>
        ${bkBlock}
        <div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div><h3>Wazzup — WhatsApp по API</h3>${state(wz.configured ? (wz.ok && wz.webhook_ok !== false) : null, !wz.configured ? "Не настроен" : !wz.ok ? "Ошибка: " + esc(wz.error || "") : wz.webhook_ok === false ? "Ключ работает, вебхук не подключён: " + esc(wz.webhook_error || "") : wz.webhook_ok ? "Подключён · вебхук зарегистрирован" : "Подключён · проверяю вебхук…")}
            <div class="muted small">Основной канал WhatsApp: номер живёт в Wazzup, CRM получает входящие и отвечает через их API. Чатов: ${wz.chats || 0}.</div>
            ${wz.channels && wz.channels.length ? `<div style="margin-top:6px">${wz.channels.map(wzChan).join(" ")}</div>` : ""}
            ${wz.send_error ? `<div class="small" style="margin-top:6px;color:var(--red)">Последняя ошибка отправки (${esc(dtShort(wz.send_error.at))}): ${esc(wz.send_error.text)}</div>` : ""}</div>
          ${wz.configured && admin ? `<button class="btn" id="wz-hook">Подключить вебхук заново</button>` : ""}</div>
          ${wz.configured ? `<div class="muted small" style="margin-top:8px">Адрес вебхука: <span class="mono">${esc(wz.webhook_url || "")}</span></div>` : `<details class="small" style="margin-top:8px"><summary>Как подключить</summary><ol class="muted" style="margin:6px 0 0 18px"><li>Wazzup → Настройки → Интеграция с CRM → скопировать <b>Ключ API</b>.</li><li>В <code>.env</code>: <span class="mono">WAZZUP_API_KEY=…</span>, затем <code>restart_all.bat</code>.</li><li>Вебхук зарегистрируется сам (нужен https-адрес WEBAPP_URL).</li></ol></details>`}
        </div>
        <div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div><h3>WhatsApp напрямую (QR) ${num ? `<span class="muted">${esc(num)}</span>` : ""}</h3>${state(ok ? true : wz.configured && !w.direct ? null : false, ok ? (w.direct ? "Подключён · все ответы WhatsApp уходят напрямую, Wazzup не нужен" : wz.configured ? "Подключён · ответы пока идут через Wazzup" : "Подключён") : w.direct && w.status === "offline" ? "Включено, но мост не запущен (окно «Nova WhatsApp» на компьютере-сервере) — пока отвечаем через Wazzup, если он есть" : w.direct ? "Включено — отсканируйте QR-код ниже" : wz.configured ? "Не используется — WhatsApp идёт через Wazzup" : w.status === "offline" ? "Мост не запущен (окно «Nova WhatsApp»)" : w.status === "qr" || w.status === "logged_out" ? "Не привязан — отсканируйте QR-код" : "Подключение… " + esc(w.error || ""))}
            <div class="muted small">Как WhatsApp Web: бесплатно, телефон работает как обычно. Чатов: ${w.chats}</div></div>
          <div class="row-actions" style="justify-content:flex-end">${admin && wz.configured ? `<button class="btn ${w.direct ? "" : "primary"}" id="wa-direct">${w.direct ? "Вернуть ответы через Wazzup" : "Отвечать напрямую, без Wazzup"}</button>` : ""}${ok && admin ? `<button class="btn danger" id="wa-off">Выйти</button>` : ""}</div></div>
          ${w.direct && wz.configured ? `<div class="muted small" style="margin-top:8px">Компьютер-сервер с окном «Nova WhatsApp» должен быть включён. Когда ответы пошли напрямую — подписку Wazzup можно отключить.</div>` : ""}
          ${w.qr && admin && (w.direct || !wz.configured) ? `<ol class="muted small" style="margin:14px 0 0 18px"><li>WhatsApp на рабочем телефоне → Настройки → Связанные устройства</li><li>Привязка устройства → навести камеру на код</li></ol><img class="qr" id="wa-qr" data-qr="main" src="${esc(w.qr)}" alt="QR"${w.status === "qr" ? "" : ' style="opacity:.25"'} /><div class="muted small" style="text-align:center">Код обновляется сам каждые ~20 секунд — сканируйте тот, что на экране сейчас</div>` : ""}
          ${!ok && w.status !== "offline" && !admin ? `<div class="muted small" style="margin-top:10px">QR-код видит администратор.</div>` : ""}
          ${!ok && admin && w.events && w.events.length ? `<details class="small" style="margin-top:10px"${w.code && w.code !== 515 ? " open" : ""}><summary>Что отвечает WhatsApp</summary><div class="muted" id="wa-events" data-ev="main" style="margin-top:6px">${waEvents(w)}</div></details>` : ""}
          ${w.status === "offline" && !wz.configured ? `<div class="muted small" style="margin-top:10px">На компьютере с ботом запустите <b>restart_all.bat</b>. Нужен Node.js (README, раздел «Чаты»).</div>` : ""}
          ${w.multi && (admin || (w.accounts || []).length) ? `<div style="margin-top:14px;border-top:1px solid var(--line2);padding-top:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><b>Другие номера WhatsApp</b>${admin ? `<button class="btn sm primary" id="wa-add">+ Добавить номер</button>` : ""}</div>
            ${(w.accounts || []).length ? w.accounts.map(waAcc).join("") : `<div class="muted small" style="margin-top:4px">Можно подключить ещё номера WhatsApp или WhatsApp Business — каждый своим QR-кодом. Чаты всех номеров приходят сюда, ответ уходит с того номера, на который написал гость.</div>`}
          </div>` : ""}
        </div>
        <div class="card"><h3>WhatsApp Business — официальный Cloud API ${wc.phone ? `<span class="muted">${esc(wc.phone)}</span>` : ""}</h3>
          ${state(wc.configured ? wc.ok : null, !wc.configured ? "Не настроен" : wc.ok ? `Подключён${wc.name ? " · " + esc(wc.name) : ""}${wc.quality ? " · качество " + esc(wc.quality) : ""}` : "Ошибка: " + esc(wc.error || ""))}
          <div class="muted small">Официальное подключение к Meta без телефона и QR. Ответы гостю в течение 24 часов после его сообщения бесплатны; написать первым можно только шаблоном — это платно по тарифу Meta. Нужен подтверждённый аккаунт разработчика Meta, и номер переводится в API. Чатов: ${wc.chats}.</div>
          ${wc.configured ? "" : `<details class="small" style="margin-top:8px"><summary>Как подключить</summary><ol class="muted" style="margin:6px 0 0 18px"><li>developers.facebook.com → создать приложение (Business) → добавить WhatsApp.</li><li>Привязать номер (не тот, что на QR-бридже — у номера может быть только один способ).</li><li>Скопировать <b>Phone number ID</b> и постоянный токен (System User → Generate token, права whatsapp_business_messaging).</li><li>В <code>.env</code>: ${esc("WA_CLOUD_TOKEN=…, WA_CLOUD_PHONE_ID=…, META_VERIFY_TOKEN=любое слово, META_APP_SECRET=App secret")}.</li><li>Webhooks → WhatsApp → Callback URL: <span class="mono">${esc(mw.url || "")}</span>, Verify token — как в .env, подписаться на <b>messages</b>.</li><li><code>restart_all.bat</code>.</li></ol><div class="muted" style="margin-top:6px">Ограничение Meta: писать гостю первым или спустя 24 часа после его последнего сообщения можно только утверждённым шаблоном.</div></details>`}
        </div>
        <div class="card"><h3>Facebook · Messenger страницы ${fb.page ? `<span class="muted">${esc(fb.page)}</span>` : ""}</h3>
          ${state(fb.configured ? (fb.ok && fb.subscribed !== false) : null, !fb.configured ? "Не настроен" : !fb.ok ? "Ошибка: " + esc(fb.error || "") : fb.subscribed === false ? "Токен рабочий, но страница не подписана на сообщения — нажмите «Подписать страницу»" : `Подключён${fb.shared_token ? " · токен общий с Instagram" : ""}`)}
          <div class="muted small">Сообщения, которые люди пишут странице в Facebook / Messenger, попадают в «Сообщения» с синим значком, ответы уходят обратно от имени страницы. Чатов: ${fb.chats}. Ответить можно в течение 24 часов после последнего сообщения человека — это правило Meta.</div>
          ${fb.configured && fb.ok && admin ? `<div style="margin-top:8px"><button class="btn sm" id="fb-sub">${fb.subscribed ? "Подписать страницу заново" : "Подписать страницу"}</button></div>` : ""}
          ${admin ? `<div style="margin-top:8px"><button class="btn sm" data-meta>${fb.configured ? "Настроить Instagram и Facebook" : "Подключить — пошаговый мастер"}</button></div>` : ""}</div>
        <div class="card"><h3>Instagram Direct ${ig.username ? `<span class="muted">@${esc(ig.username)}</span>` : ""}</h3>
          ${state(ig.configured ? ig.ok : null, !ig.configured ? "Не настроен" : ig.ok ? `Подключён${ig.page ? " · страница " + esc(ig.page) : ""}` : "Ошибка: " + esc(ig.error || ""))}
          <div class="muted small">Сообщения из Direct бизнес-аккаунта попадают в «Сообщения», ответы уходят обратно. Чатов: ${ig.chats}.</div>
          ${admin ? `<div style="margin-top:8px"><button class="btn sm" data-meta>${ig.configured ? "Настроить Instagram и Facebook" : "Подключить — пошаговый мастер"}</button></div>` : ""}
        </div>
        <div class="card"><h3>Telegram — аккаунт компании ${tg.me ? `<span class="muted">${esc(tgWho(tg))}</span>` : ""}</h3>
          ${state(tg.configured ? (tg.authorized && !tg.error ? true : false) : null, !tg.configured ? (tg.session_saved && tg.chats ? "Отключён: сервер не видит ключи Telegram (API ID / API hash). Вход сохранён — введите ключи ниже, и Telegram подключится без кода" : "Не настроен") : tg.authorized ? "Подключён" + (tg.error ? " · " + esc(tg.error) : "") : tg.error ? esc(tg.error) : "Не выполнен вход")}
          <div class="muted small">Как в Wazzup: личные чаты аккаунта (например, рабочего номера) видны всей команде. Чатов: ${tg.chats}.</div>
          ${tg.configured ? tgForm({ ...tg, id: "main" }) : !admin ? `<div class="muted small" style="margin-top:8px">Подключает администратор.</div>` : `<ol class="muted small" style="margin:10px 0 0 18px"><li>Откройте <b>my.telegram.org</b> → войдите номером рабочего Telegram (код придёт в Telegram) → <b>API development tools</b>.</li><li>Если приложение уже есть — просто скопируйте <b>App api_id</b> и <b>App api_hash</b>. Если нет — заполните название (любое, например Nova CRM) и нажмите Create.</li><li>Вставьте их сюда и нажмите «Подключить». Править .env и перезапускать сервер не нужно.</li></ol>
          <div class="form-row" style="margin-top:10px;align-items:end"><div><label class="lbl">API ID</label><input class="field" id="tg-api-id" inputmode="numeric" autocomplete="off" placeholder="12345678" /></div><div><label class="lbl">API hash</label><input class="field mono" id="tg-api-hash" autocomplete="off" placeholder="32 знака" /></div><div><button class="btn primary" id="tg-keys">Подключить</button></div></div>`}
          ${tg.authorized && admin ? `<div class="row-actions" style="justify-content:flex-start"><button class="btn danger" data-tg="off" data-acc="main">Выйти из аккаунта</button></div>` : ""}
          ${tg.configured && (admin && tg.authorized || (tg.accounts || []).length) ? `<div style="margin-top:14px;border-top:1px solid var(--line2);padding-top:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><b>Другие аккаунты Telegram</b>${admin ? `<button class="btn sm primary" data-tg="add">+ Добавить аккаунт</button>` : ""}</div>
            ${(tg.accounts || []).length ? tg.accounts.map(tgAcc).join("") : `<div class="muted small" style="margin-top:4px">Можно подключить ещё аккаунты — каждый по своему номеру и коду. Чаты всех аккаунтов приходят сюда, ответ уходит с того, на который написал гость.</div>`}
          </div>` : ""}
        </div>
        <div class="card"><h3>Telegram-бот для гостей ${gb.me && gb.me.username ? `<span class="muted">@${esc(gb.me.username)}</span>` : ""}</h3>
          ${state(gb.configured ? gb.ok : null, !gb.configured ? "Не настроен" : gb.ok ? "Работает" : "Ошибка: " + esc(gb.error || "запуск…"))}
          <div class="muted small">Отдельный бот, которому пишут гости (ссылку можно давать в объявлениях). Чатов: ${gb.chats}.${gb.configured ? "" : " Создать в @BotFather и вписать <span class=\"mono\">TG_GUEST_BOT_TOKEN</span> в .env (не тот же токен, что у рабочего бота)."}</div></div>
        <div class="card"><h3>Рабочий Telegram-бот</h3>${state(d.telegram_bot.configured, d.telegram_bot.configured ? "Настроен" : "BOT_TOKEN не задан")}
          <div class="muted small">Уведомления о новых сообщениях из всех каналов (${d.telegram_bot.notify_targets.length ? "чатов: " + d.telegram_bot.notify_targets.length : "выключены"}); ответ на уведомление уходит гостю.</div></div>
        <div class="card"><h3>Booking.com · Airbnb</h3><div class="muted small">Брони приходят через RealtyCalendar («Интеграции»). Сообщения гостей — в приложениях площадок.</div></div>`;
      if (selPrev !== null && $("bk-sel")) $("bk-sel").value = selPrev;
      const on = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
      on("bk-catchup", (e) => busy(e.target, async () => { const r = await post("/channels/booking_ext/catchup", { days: 7 }); toast(`Догрузка запущена с ${dtShort(r.since)} — расширение начнёт в течение минуты`); navigate(); }));
      on("bk-import", async (e) => { const start = e.target.textContent.startsWith("Импорт"); if (start && !confirm("Запустить импорт всей истории Booking? Это займёт от 10 минут до часа, компьютер с экстранетом должен быть свободен.")) return; try { await post("/channels/booking_ext/import", { on: start }); toast(start ? "Импорт запущен" : "Импорт остановлен"); navigate(); } catch (err) { toast(err.message); } });
      on("bk-sel-save", async () => { try { await post("/channels/booking_ext/selectors", { text: $("bk-sel").value }); toast("Селекторы сохранены — расширение подхватит их в течение минуты"); } catch (err) { toast(err.message); } });
      on("wa-direct", (e) => busy(e.target, async () => { const r = await post("/channels/whatsapp/direct", { on: !w.direct }); toast(r.direct ? (r.status === "connected" ? "Готово: WhatsApp отвечает напрямую" : "Включено — отсканируйте QR-код телефоном") : "Ответы снова идут через Wazzup"); navigate(); }));
      on("wz-hook", async (e) => { e.target.disabled = true; try { const r = await post("/channels/wazzup/webhook"); toast("Вебхук подключён: " + r.url); render(); } catch (err) { toast(err.message); e.target.disabled = false; } });
      $("main").querySelectorAll("[data-meta]").forEach((b) => b.addEventListener("click", () => metaWizard()));
      on("fb-sub", (e) => busy(e.target, async () => { const r = await post("/channels/facebook/subscribe"); toast(r.subscribed ? "Страница подписана: сообщения Messenger будут приходить в CRM" : "Запрос отправлен, но подписка не подтверждена — проверьте права токена"); render(); }));
      on("wa-off", async () => { if (!confirm("Выйти из основного WhatsApp? Устройство пропадёт из «Связанных устройств» на телефоне, для возврата нужно снова сканировать QR. Чаты останутся.")) return; try { await post("/channels/whatsapp/logout", { account: "main" }); toast("Вышли — появится новый QR-код"); render(); } catch (err) { toast(err.message); } });
      on("wa-add", (e) => busy(e.target, async () => { const r = await post("/channels/whatsapp/accounts"); toast(r.existing ? "QR-код для нового номера уже ждёт сканирования" : "Готовлю QR-код для нового номера…"); render(); }));
      $("main").querySelectorAll("[data-wa-off]").forEach((b) => b.addEventListener("click", async () => {
        const id = b.dataset.waOff, a = (w.accounts || []).find((x) => x.id === id) || {};
        if ((a.status === "connected" || a.linked) && !confirm(`Выйти из WhatsApp №${id}? Номер отключится от CRM и пропадёт из «Связанных устройств» на телефоне. Чаты останутся, ответы в них пойдут с основного номера.`)) return;
        busy(b, async () => { await post("/channels/whatsapp/logout", { account: id }); toast(a.status === "connected" || a.linked ? `WhatsApp №${id} отключён` : "Отменено"); render(); });
      }));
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
  const ratesLine = (r) => !r ? "" : r.rows ? `Тарифы из шахматки: ${r.apartments} кв. по ${esc(dShort(r.to))} · обновлено ${r.synced ? esc(dtShort(r.synced)) : "—"} · ИИ считает стоимость по ним`
    : r.endpoint === null && r.probe && r.probe.length ? "Тарифы не загружены: календарь не отдал цены — нажмите «Загрузить тарифы», чтобы увидеть подробности" : "Тарифы ещё не загружены — ИИ не сможет называть цены";
  ROUTES.integrations = async (argTab) => {
    const seq = S.navSeq;
    const [d, company, email, push] = await Promise.all([get("/integrations"),
      get("/company").catch(() => ({ name: "", phone: "", email: "", website: "", address: "", inn: "", bank: "", note: "", currency: "USD" })),
      get("/email").catch(() => ({ configured: false, log: [] })),
      get("/push").catch(() => ({ delay: 2, escalate: 10, push: true, telegram: true, mine: 0, total: 0 }))]);  // one round trip instead of four
    d.company = company; d.email = email; d.push = push;
    if (stale(seq)) return;
    const rc = d.realtycalendar;
    $("main").innerHTML = `<div class="page-head"><h1>Интеграции</h1></div>
      <div class="seg itabs" id="itabs"><button data-itab="conn">Подключения</button><button data-itab="req">Реквизиты</button><button data-itab="flow">Сценарий заезда</button><button data-itab="notif">Уведомления</button><button data-itab="ai">ИИ-ассистент</button></div>
      <div class="itab" data-tab="ai" hidden><div id="ai-tab"><div class="card"><div class="muted">Загрузка…</div></div></div></div>
      <div class="itab" data-tab="conn" hidden>
      <div class="card"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center">
        <div><h3>RealtyCalendar</h3><div class="small ${rc.configured ? "ok" : "warn"}">${rc.configured ? "Подключён" : "RC_TOKEN не задан — демо-данные"}</div>
          <div class="muted small">Броней: ${rc.bookings} · объектов: ${rc.apartments} · каждые ${rc.interval_min} мин · последняя синхронизация: ${rc.last_sync ? esc(dtShort(rc.last_sync)) : "—"}</div>
          <div class="small ${rc.rates && rc.rates.rows ? "ok" : "warn"}" id="i-rates-line">${ratesLine(rc.rates)}</div></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="i-sync">Синхронизировать сейчас</button>${S.me.role === "admin" ? `<button class="btn" id="i-rates" title="Выгрузить цены за ночь из шахматки на 180 дней вперёд: по ним ИИ-ассистент называет стоимость">Загрузить тарифы</button><button class="btn" id="i-leads" title="Пройти по всем чатам: телефоны и @username из чатов, визиток и текста сообщений — в карточки клиентов; для Telegram заново запросить профили">Собрать контакты из переписок</button><button class="btn" id="i-probe" title="Если в шахматке CRM нет прошлых броней: перебрать статусы броней в RealtyCalendar, найти те, что API скрывает по умолчанию, и запросить их">Проверить статусы RC</button>` : ""}</div></div>
        <div class="muted small" style="margin-top:10px">Запись в календарь: из карточки брони («Изменить бронь») уходят гость, телефон, сумма, даты, время, заметка. ${rc.push_log && rc.push_log.length ? `Последние записи:` : "Записей пока не было."}</div>
        ${rc.push_log && rc.push_log.length ? `<table class="table" style="margin-top:6px"><thead><tr><th>Когда</th><th>Бронь</th><th>Что</th><th>Результат</th></tr></thead><tbody>${rc.push_log.map((l) => `<tr><td class="muted small">${esc(dtShort(l.at))}</td><td>#${l.booking_id}</td><td class="small">${esc(l.changes)}</td><td class="${l.status === "ok" ? "ok" : "bad"} small" style="cursor:pointer" title="Нажмите, чтобы показать ответ календаря целиком" onclick="this.textContent=this.dataset.full" data-full="${esc(l.response || "")}">${l.status === "ok" ? "принято" : esc((l.response || "").slice(0, 160)) + ((l.response || "").length > 160 ? "…" : "")}</td></tr>`).join("")}</tbody></table>` : ""}</div>
      <div class="card"><h3>Email из CRM</h3><div class="small ${d.email.configured ? "ok" : "warn"}">${d.email.configured ? `Настроен: ${esc(d.email.from || "")} через ${esc(d.email.host || "")}` : "Не настроен — заполните SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD в .env (для Gmail — «пароль приложения») и перезапустите сервер"}</div>
        <div class="muted small" style="margin-top:4px">Письма с PDF-счётом, квитанцией или подтверждением уходят из карточки брони и из карточки клиента.</div>
        ${d.email.configured ? `<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><input class="field" id="em-test" type="email" placeholder="Адрес для тестового письма" style="flex:1;min-width:200px" /><button class="btn" id="em-test-go">Отправить тест</button></div>` : ""}
        ${d.email.log && d.email.log.length ? `<table class="table" style="margin-top:8px"><thead><tr><th>Когда</th><th>Кому</th><th>Тема</th><th>Статус</th></tr></thead><tbody>${d.email.log.map((l) => `<tr><td class="muted small">${esc(dtShort(l.at))}</td><td class="small">${esc(l.to_addr)}</td><td class="small">${esc(l.subject || "")}</td><td class="${l.status === "sent" ? "ok" : "bad"} small">${l.status === "sent" ? "отправлено" : esc((l.error || "").slice(0, 120))}</td></tr>`).join("")}</tbody></table>` : ""}</div>
      ${S.me.role === "admin" ? `<div class="card" id="upd-card"><h3>Обновления</h3><div class="small" id="upd-body">Загрузка…</div></div>` : ""}
      ${S.me.role === "admin" ? `<div class="card" id="up-card"><h3>Работа сервера</h3><div class="muted small" id="up-body">Загрузка…</div></div>` : ""}
      <div class="card"><h3>Карточка гостя → RealtyCalendar</h3><label style="display:flex;gap:8px;align-items:center;margin-top:6px"><input type="checkbox" id="i-rcc" ${d.settings.rc_sync_clients ? "checked" : ""} ${S.me.role !== "admin" ? "disabled" : ""} /> При изменении гостя в CRM или в чате отправлять данные в его текущие и будущие брони: имя, телефон, email, доп. телефон — в поля гостя; статус, язык, Instagram, Telegram, город, особенности — блоком «--- CRM ---» в примечание к брони</label></div>
      <div class="card"><h3>Telegram Mini App</h3><div class="small ${d.telegram.configured ? "ok" : "bad"}">${d.telegram.configured ? "Бот настроен" : "BOT_TOKEN не задан"}</div><div class="muted small">${esc(d.telegram.webapp_url || "")}</div></div>
      <div class="card"><h3>Healthchecks.io</h3><div class="small ${d.healthchecks.configured ? "ok" : "muted"}">${d.healthchecks.configured ? "Подключён" : "Не настроен — уведомления о выключенном компьютере не придут"}</div></div>
      </div>
      <div class="itab" data-tab="req" hidden>
      <div class="card"><h3>Реквизиты компании (для счетов и подтверждений)</h3>
        <div class="form-row c3"><div><label class="lbl">Бренд (шапка)</label><input class="field" id="co-brand" value="${esc(d.company.brand || "")}" /></div><div><label class="lbl">Подпись под брендом</label><input class="field" id="co-tagline" value="${esc(d.company.tagline || "")}" /></div><div><label class="lbl">Цвет акцента</label><input class="field" id="co-accent" value="${esc(d.company.accent || "#8B7D5A")}" /></div></div>
        <div class="form-row"><div><label class="lbl">Название</label><input class="field" id="co-name" value="${esc(d.company.name)}" /></div><div><label class="lbl">Юр. лицо</label><input class="field" id="co-legal" value="${esc(d.company.legal || "")}" /></div></div>
        <div class="form-row c3"><div><label class="lbl">Объект (в подтверждении)</label><input class="field" id="co-property" value="${esc(d.company.property || "")}" /></div><div><label class="lbl">Подписант</label><input class="field" id="co-signer" value="${esc(d.company.signer || "")}" /></div><div><label class="lbl">Должность</label><input class="field" id="co-signer_title" value="${esc(d.company.signer_title || "")}" /></div></div>
        <div class="form-row"><div><label class="lbl">Телефон</label><input class="field" id="co-phone" value="${esc(d.company.phone)}" /></div><div></div></div>
        <div class="form-row"><div><label class="lbl">Email</label><input class="field" id="co-email" value="${esc(d.company.email)}" /></div><div><label class="lbl">Сайт</label><input class="field" id="co-website" value="${esc(d.company.website)}" /></div></div>
        <div class="form-row"><div><label class="lbl">Адрес</label><input class="field" id="co-address" value="${esc(d.company.address)}" /></div><div><label class="lbl">ИНН / регистрация</label><input class="field" id="co-inn" value="${esc(d.company.inn)}" /></div></div>
        <div class="form-row"><div><label class="lbl">Банковские реквизиты (в счёте)</label><textarea class="field" id="co-bank" rows="3">${esc(d.company.bank)}</textarea></div><div><label class="lbl">Примечание внизу документа</label><textarea class="field" id="co-note" rows="3">${esc(d.company.note)}</textarea></div></div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:8px"><select class="field" id="co-currency" style="width:auto"><option value="USD" ${d.company.currency === "USD" ? "selected" : ""}>USD $</option><option value="UZS" ${d.company.currency === "UZS" ? "selected" : ""}>UZS</option><option value="EUR" ${d.company.currency === "EUR" ? "selected" : ""}>EUR</option></select><button class="btn" id="co-save" ${S.me.role !== "admin" ? "disabled" : ""}>Сохранить реквизиты</button></div></div>
      </div>
      <div class="itab" data-tab="flow" hidden>
      <div class="card"><h3>Задачи из броней</h3><label style="display:flex;gap:8px;align-items:center;margin-top:6px"><input type="checkbox" id="i-auto" ${d.settings.auto_tasks ? "checked" : ""} ${S.me.role !== "admin" ? "disabled" : ""} /> Создавать задачи «Заезд» и «Выезд» на день заезда/выезда (выключено: список задач — только то, что добавили люди и ассистент)</label></div>
      <div class="card"><h3>Время заезда и выезда</h3><div class="muted small">Стандартное время дома. Подставляется везде, где в брони время не указано: план подготовки, чек-листы, напоминания гостю, документы.</div>
        <div style="display:flex;gap:10px;align-items:end;margin-top:8px;flex-wrap:wrap"><div><label class="lbl">Заезд с</label><input class="field" id="i-ci" type="time" value="${esc(d.settings.checkin_time || "14:00")}" ${S.me.role !== "admin" ? "disabled" : ""} /></div><div><label class="lbl">Выезд до</label><input class="field" id="i-co" type="time" value="${esc(d.settings.checkout_time || "11:00")}" ${S.me.role !== "admin" ? "disabled" : ""} /></div><button class="btn" id="i-times" ${S.me.role !== "admin" ? "disabled" : ""}>Сохранить</button></div></div>
      <div class="card"><h3>Пропущенные звонки WhatsApp</h3>
        <div class="muted small">Гость позвонил, никто не ответил — в чате появляется «📞 Пропущенный звонок», чат ждёт ответа, а гостю уходит сообщение на его языке: по-русски — русскоязычным (язык в карточке RU/UZ или номер +7, +998, +996, +992, +993, +994, +375, +374), остальным — по-английски. Не чаще раза в 2 часа на один чат. Автоответ самого приложения WhatsApp Business на телефоне лучше выключить, чтобы гость не получал два сообщения.</div>
        <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="i-mc" ${d.settings.missed_call_reply ? "checked" : ""} ${S.me.role !== "admin" ? "disabled" : ""} /> Отвечать на пропущенный звонок автоматически</label>
        <div style="margin-top:8px;display:grid;grid-template-columns:repeat(auto-fit, minmax(240px, 1fr));gap:10px"><div><label class="lbl">По-русски</label><textarea class="field" id="i-mc-ru" rows="3" ${S.me.role !== "admin" ? "disabled" : ""}>${esc(d.settings.missed_call_ru || "")}</textarea></div><div><label class="lbl">English</label><textarea class="field" id="i-mc-en" rows="3" ${S.me.role !== "admin" ? "disabled" : ""}>${esc(d.settings.missed_call_en || "")}</textarea></div></div>
        <div style="margin-top:8px"><button class="btn" id="i-mc-save" ${S.me.role !== "admin" ? "disabled" : ""}>Сохранить тексты</button></div></div>
      <div class="card"><h3>Автосообщения во все каналы гостя</h3><label style="display:flex;gap:8px;align-items:center;margin-top:6px"><input type="checkbox" id="i-allch" ${d.settings.auto_all_channels ? "checked" : ""} ${S.me.role !== "admin" ? "disabled" : ""} /> Шаблоны этапов и автосообщения уходят во все чаты гостя сразу: WhatsApp, Telegram, Instagram, Booking — все, что привязаны к брони, к его сделке или найдены по его номеру. Выключено — только в один, основной чат</label></div>
      <div class="card"><h3>Сделки из сообщений</h3><label style="display:flex;gap:8px;align-items:center;margin-top:6px"><input type="checkbox" id="i-deal" ${d.settings.auto_deal ? "checked" : ""} ${S.me.role !== "admin" ? "disabled" : ""} /> Входящее сообщение от нового контакта создаёт сделку в первом этапе воронки; сообщение по существующей сделке поднимает её наверх</label></div>
      <div class="card" id="steps-card"><h3>Сообщения и этапы по брони</h3><div class="muted small">Что CRM пишет гостю и какие задачи ставит менеджеру на каждом этапе — настраивается в разделе <a href="#auto">Автосообщения</a>.</div></div>
      <div class="card" id="apt-card"><h3>Квартиры для ассистента: фото и описание</h3>
        <div class="muted small">Ассистент отправляет гостю фото квартиры и описывает её по этому описанию.</div>
        <div class="table-wrap" style="margin-top:8px"><table class="table apt-table" id="apt-table"><thead><tr><th>Квартира</th><th>Фото</th><th>Описание для гостей</th></tr></thead><tbody><tr><td class="muted" colspan="7">Загрузка…</td></tr></tbody></table></div>
        <div style="margin-top:8px"><button class="btn" id="apt-save" ${S.me.role !== "admin" ? "disabled" : ""}>Сохранить квартиры</button></div></div>
      </div>
      <div class="itab" data-tab="notif" hidden>
      <div class="card"><h3>Уведомления о сообщениях</h3>
        <div class="muted small">Гость написал → в браузере сразу звук и всплывашка. Если через <b>N минут</b> никто не ответил, на телефоны и компьютеры ответственного (или всех, если ответственного нет) приходит push, и в Telegram владельцу уходит сообщение. Если ответа нет ещё через <b>M минут</b>, push с пометкой ⚠️ приходит всем администраторам. 0 в первом поле — слать сразу.</div>
        <div style="display:flex;gap:10px;align-items:end;margin-top:8px;flex-wrap:wrap"><div><label class="lbl">Push через, мин</label><input class="field" id="n-delay" type="number" min="0" max="120" value="${esc(d.push.delay)}" style="width:110px" ${S.me.role !== "admin" ? "disabled" : ""} /></div><div><label class="lbl">Эскалация ещё через, мин</label><input class="field" id="n-esc" type="number" min="0" max="240" value="${esc(d.push.escalate)}" style="width:110px" ${S.me.role !== "admin" ? "disabled" : ""} /></div>
          <label style="display:flex;gap:6px;align-items:center;padding-bottom:10px"><input type="checkbox" id="n-push" ${d.push.push ? "checked" : ""} ${S.me.role !== "admin" ? "disabled" : ""} /> Push на устройства</label><label style="display:flex;gap:6px;align-items:center;padding-bottom:10px"><input type="checkbox" id="n-tg" ${d.push.telegram ? "checked" : ""} ${S.me.role !== "admin" ? "disabled" : ""} /> Telegram владельцу</label><button class="btn" id="n-save" ${S.me.role !== "admin" ? "disabled" : ""}>Сохранить</button></div>
        <div class="muted small" style="margin-top:8px">Устройств с включёнными push: ${d.push.total}, из них ваших: ${d.push.mine}. Включить на этом устройстве: ссылка «Уведомления на этом устройстве» под вашим именем в меню. iPhone: сначала добавить CRM на экран «Домой» (Поделиться → На экран «Домой»), затем открыть с экрана и включить. <button class="btn sm" id="n-test">Тест на мои устройства</button></div></div>
      <div class="card"><h3>Отчёт о заездах для горничных</h3><div class="muted small">Каждое утро список «кто во сколько заезжает» (время из пометок в чатах, иначе из брони, иначе «14:00 (не уточнено)») уходит в рабочие Telegram-чаты. Изменилось время после отправки — список в чате редактируется и приходит строка «🔄 A-207: приедет в 20:30 (было 14:00)». Вечерний план на завтра (22:00) тоже показывает эти времена. Кнопка «Отправить в рабочий чат» есть на Главной.</div>
        <div style="display:flex;gap:10px;align-items:end;margin-top:8px;flex-wrap:wrap"><div><label class="lbl">Время отправки</label><input class="field" id="rp-time" type="time" value="${esc(d.settings.report_time || "09:00")}" ${S.me.role !== "admin" ? "disabled" : ""} /></div>
          <div style="flex:1;min-width:220px"><label class="lbl">ID Telegram-чатов через запятую <span class="muted">(пусто — ${esc(d.settings.report_targets_default || "чаты уведомлений бота")})</span></label><input class="field" id="rp-ids" value="${esc(d.settings.report_chat_ids || "")}" placeholder="-1001234567890, 123456789" ${S.me.role !== "admin" ? "disabled" : ""} /></div>
          <label style="display:flex;gap:6px;align-items:center;padding-bottom:10px"><input type="checkbox" id="rp-auto" ${d.settings.report_auto ? "checked" : ""} ${S.me.role !== "admin" ? "disabled" : ""} /> Слать автоматически</label><button class="btn" id="rp-save" ${S.me.role !== "admin" ? "disabled" : ""}>Сохранить</button></div>
        <div class="muted small" style="margin-top:6px">ID группы: добавьте бота в группу и напишите в ней /id, либо посмотрите в «Пользователи → Telegram». Для WhatsApp-группы используйте «Копировать» на Главной.</div></div>
      </div>`;
    // four tabs instead of one 5000-px page; the choice survives a reload within the session
    const showTab = (name) => {
      if (!$("main").querySelector(`.itab[data-tab="${name}"]`)) name = "conn";
      $("main").querySelectorAll(".itab").forEach((el) => { el.hidden = el.dataset.tab !== name; });
      $("itabs").querySelectorAll("[data-itab]").forEach((b) => b.classList.toggle("is-on", b.dataset.itab === name));
      try { sessionStorage.setItem("crm_itab", name); } catch (e) { /* ignore */ }
    };
    let tab = argTab || "conn"; if (!argTab) { try { tab = sessionStorage.getItem("crm_itab") || "conn"; } catch (e) { /* ignore */ } }
    showTab(tab);
    $("itabs").addEventListener("click", (e) => { const b = e.target.closest("[data-itab]"); if (b) showTab(b.dataset.itab); });
    const lb = $("i-leads"); if (lb) lb.addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post("/leads/backfill"); const t = r.telegram || {}; toast(`Чатов: ${r.chats}, телефонов найдено в переписках: ${r.phones_found}${t.ok ? `, Telegram-профилей обновлено: ${t.updated} из ${t.checked}` : t.error ? ` · Telegram: ${t.error}` : ""}`); }));
    $("i-sync").addEventListener("click", (e) => { const btn = e.currentTarget; busy(btn, async () => { btn.textContent = "Синхронизация…"; try { const r = await post("/integrations/sync"); toast(`Обновлено: ${r.bookings} броней`); } finally { btn.textContent = "Синхронизировать сейчас"; } navigate(); }); });
    const rb = $("i-rates"); if (rb) rb.addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const r = await post("/rc/rates/sync");
      $("i-rates-line").textContent = ratesLine(r.status); $("i-rates-line").className = "small " + (r.status && r.status.rows ? "ok" : "warn");
      if (r.ok) { toast(`Тарифы загружены: ${r.rows} цен (${r.endpoint})`); return; }
      modal(`<h2>Тарифы не загрузились</h2><p class="muted small">Ни один из известных запросов к календарю не вернул цены. Пришлите этот список разработчику: по нему он добавит нужный запрос.</p>
        <table class="table"><thead><tr><th>Запрос</th><th>Ответ</th><th>Цен</th><th>Примечание</th></tr></thead><tbody>${(r.probe || []).map((d) => `<tr><td class="mono small">${esc(d.name)}</td><td>${esc(d.status == null ? "—" : d.status)}</td><td>${d.rows}</td><td class="muted small">${esc((d.note || "").slice(0, 120))}</td></tr>`).join("")}</tbody></table>
        <div class="row-actions"><button class="btn" data-close>Закрыть</button></div>`);
    }));
    $("i-auto").addEventListener("change", async (e) => { try { await post("/integrations/settings", { auto_tasks: e.target.checked }); toast("Сохранено"); } catch (err) { toast(err.message); } });
    $("co-save").addEventListener("click", (e) => busy(e.currentTarget, async () => { await post("/company", { brand: val("co-brand"), tagline: val("co-tagline"), accent: val("co-accent"), legal: val("co-legal"), property: val("co-property"), signer: val("co-signer"), signer_title: val("co-signer_title"), name: val("co-name"), phone: val("co-phone"), email: val("co-email"), website: val("co-website"), address: val("co-address"), inn: val("co-inn"), bank: $("co-bank").value, note: $("co-note").value, currency: val("co-currency") }); toast("Реквизиты сохранены"); }));
    const et = $("em-test-go"); if (et) et.addEventListener("click", (e) => busy(e.currentTarget, async () => { await post("/email", { to: val("em-test"), subject: "Nova Home CRM — тест", text: "Письмо из CRM работает." }); toast("Тестовое письмо отправлено"); navigate(); }));
    $("n-save").addEventListener("click", (e) => busy(e.currentTarget, async () => { await post("/push/settings", { delay: parseInt(val("n-delay"), 10), escalate: parseInt(val("n-esc"), 10), push: $("n-push").checked, telegram: $("n-tg").checked }); toast("Сохранено"); }));
    $("n-test").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post("/push/test"); toast(r.sent ? `Отправлено на ${r.sent} устр.` : "У вас нет устройств с включёнными push"); }));
    $("i-times").addEventListener("click", (e) => busy(e.currentTarget, async () => { await post("/integrations/settings", { checkin_time: val("i-ci"), checkout_time: val("i-co") }); S.times = [val("i-ci"), val("i-co")]; toast("Сохранено"); }));
    $("i-rcc").addEventListener("change", async (e) => { try { await post("/integrations/settings", { rc_sync_clients: e.target.checked }); toast("Сохранено"); } catch (err) { toast(err.message); } });
    $("rp-save").addEventListener("click", (e) => busy(e.currentTarget, async () => { await post("/integrations/settings", { report_time: val("rp-time"), report_chat_ids: val("rp-ids"), report_auto: $("rp-auto").checked }); toast("Сохранено"); }));
    $("i-mc").addEventListener("change", async (e) => { try { await post("/integrations/settings", { missed_call_reply: e.target.checked }); toast(e.target.checked ? "Автоответ на звонки включён" : "Автоответ на звонки выключен"); } catch (err) { toast(err.message); } });
    $("i-mc-save").addEventListener("click", (e) => busy(e.currentTarget, async () => { await post("/integrations/settings", { missed_call_ru: $("i-mc-ru").value, missed_call_en: $("i-mc-en").value }); toast("Сохранено"); }));
    $("i-allch").addEventListener("change", async (e) => { try { await post("/integrations/settings", { auto_all_channels: e.target.checked }); toast("Сохранено"); } catch (err) { toast(err.message); } });
    const renderUpd = (u) => {
      if (!$("upd-body")) return;
      const avail = u.remote && u.remote.version;
      $("upd-body").innerHTML = u.docker
        ? `<div>Сейчас: <b>v${u.current}</b> · облачный сервер</div><div class="muted small" style="margin-top:4px">Новая версия ставится сама в течение 10 минут после выпуска; если она не запустится за 4 минуты, сервер вернёт предыдущую. Данные, .env и входы WhatsApp/Telegram не трогаются.</div>`
        : !u.configured
        ? `<div class="muted">Самообновление выключено: в <code>.env</code> нет <span class="mono">GITHUB_TOKEN</span>. Как получить: github.com › Settings › Developer settings › Personal access tokens › Fine-grained tokens › Generate new token. Repository access: «Only select repositories» › <b>${esc(u.repo)}</b>. Permissions › Repository › <b>Contents: Read-only</b>. Срок — максимальный. Скопировать токен в <code>.env</code>: <span class="mono">GITHUB_TOKEN=…</span> и запустить <code>restart_all.bat</code>.</div>`
        : `<div>Сейчас: <b>v${u.current}</b>${avail ? ` · на GitHub: <b>v${u.remote.version}</b>${u.available ? ' <span class="tag green">есть обновление</span>' : ' <span class="tag">последняя</span>'}` : ""}${u.error ? ` · <span class="bad">${esc(u.error)}</span>` : ""}</div>
          <div class="muted small" style="margin-top:4px">${!u.auto ? "Автообновление выключено (UPDATE_AUTO=0)." : u.when === "night" ? `Ночью в ${esc(u.time)} сервер сам ставит новую версию и перезапускается, вам придёт сообщение в Telegram.` : "Новая версия ставится сама в течение 10 минут после выпуска; сервер перезапускается примерно на минуту, вам придёт сообщение в Telegram. Если новая версия не запустится, через 4 минуты автоматически вернётся предыдущая."}${u.skip_version ? ` <span class="bad">v${u.skip_version} не запустилась и была откатана.</span>` : ""} Данные, .env и сессия WhatsApp не трогаются; перед заменой файлов сохраняется копия старой версии.${u.windows ? "" : " Перезапуск после обновления — вручную."}</div>
          ${u.last ? `<div class="muted small" style="margin-top:4px">Последнее: ${esc(dtShort(u.last.at))} · ${u.last.rollback ? "откат " + esc(u.last.rollback) : `v${u.last.from} → v${u.last.to}, файлов ${u.last.files}`}</div>` : ""}
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button class="btn sm" id="upd-check">Проверить</button>${u.available ? `<button class="btn primary sm" id="upd-go">Обновить до v${u.remote.version}</button>` : ""}${u.backups && u.backups.length ? `<button class="btn sm" id="upd-back" title="${esc(u.backups[0])}">Откатить на предыдущую</button>` : ""}</div>
          ${u.log && u.log.length ? `<details class="small" style="margin-top:6px"><summary class="muted">Журнал</summary><div class="muted" style="white-space:pre-wrap">${esc(u.log.slice().reverse().join("\n"))}</div></details>` : ""}`;
      const c = $("upd-check"); if (c) c.addEventListener("click", (e) => busy(e.currentTarget, async () => renderUpd(await get("/update?check=1"))));
      const g = $("upd-go"); if (g) g.addEventListener("click", (e) => { if (!confirm(`Обновить сервер до v${u.remote.version}? Он перезапустится, CRM будет недоступна около минуты.`)) return; busy(e.currentTarget, async () => { const r = await post("/update/apply", {}); toast(r.updated ? `Установлена v${r.to}. Сервер перезапускается — обновите страницу через минуту` : (r.reason || "Нечего обновлять")); }); });
      const b = $("upd-back"); if (b) b.addEventListener("click", (e) => { if (!confirm(`Вернуть предыдущую версию (${u.backups[0]})? Сервер перезапустится.`)) return; busy(e.currentTarget, async () => { await post("/update/rollback", {}); toast("Откат выполнен. Сервер перезапускается — обновите страницу через минуту"); }); });
    };
    if ($("upd-body")) get("/update?check=1").then(renderUpd).catch((err) => { if ($("upd-body")) $("upd-body").textContent = err.message; });
    if ($("up-body")) get("/uptime").then((u) => {
      if (!$("up-body")) return;
      const K = { bsod: ["синий экран", "red"], power: ["аварийное выключение", "red"], crash: ["ошибка сервера", "red"], planned: ["плановое", ""], sleep: ["сон", "orange"], unknown: ["выключен", "orange"] };
      $("up-body").innerHTML = `Работает без перерыва: <b>${esc(u.uptime)}</b> · за 30 дней перерывов: <b>${u.month.count}</b>, всего ${esc(u.month.human)} (доступность ${u.month.availability}%).${u.windows ? "" : ""}
        ${u.outages.length ? `<div class="table-wrap" style="margin-top:8px"><table class="table"><thead><tr><th>Не работал</th><th>Сколько</th><th>Что это было</th><th>Причина</th></tr></thead><tbody>${u.outages.map((o) => `<tr><td class="small">${esc(dtShort(o.down_from))} – ${esc(dtShort(o.up_at))}</td><td>${o.minutes < 60 ? o.minutes + " мин" : Math.floor(o.minutes / 60) + " ч " + (o.minutes % 60) + " мин"}</td><td><span class="tag ${(K[o.kind] || K.unknown)[1]}">${(K[o.kind] || K.unknown)[0]}</span></td><td class="small" style="white-space:normal">${esc(o.reason || "")}${o.details ? `<details><summary class="muted">журнал</summary><div class="muted" style="white-space:pre-wrap">${esc(o.details.replace(/ \| /g, "\n"))}</div></details>` : ""}</td></tr>`).join("")}</tbody></table></div>` : `<div style="margin-top:6px">Перерывов пока не зафиксировано. Учёт идёт с момента установки этой версии: при каждом запуске сервер сравнивает время с последней отметкой и записывает причину из журнала Windows.</div>`}`;
    }).catch(() => { if ($("up-body")) $("up-body").textContent = "Не удалось загрузить"; });
    const pr = $("i-probe"); if (pr) pr.addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const r = await post("/integrations/rc_probe");
      modal(`<h2>Статусы броней в RealtyCalendar</h2><p class="muted small">Запросы за ${esc(dShort(r.from))} – ${esc(dShort(r.to))}. Теперь CRM запрашивает статусы: <b>${esc((r.request || []).join(", "))}</b>. Синхронизировано броней: ${r.synced}.</p>
        <div class="table-wrap"><table class="table"><thead><tr><th>Статус в запросе</th><th>Ответ</th><th>Броней</th><th>Статусы в ответе</th></tr></thead><tbody>${r.rows.map((x) => `<tr class="${x.events ? "" : "muted"}"><td>${esc(x.status)}</td><td>${x.error ? `<span class="bad">${esc(x.error)}</span>` : x.http}</td><td>${x.events}</td><td class="small">${esc(Object.entries(x.seen || {}).map(([k, v]) => `${k}: ${v}`).join(", "))}</td></tr>`).join("")}</tbody></table></div>
        <div class="row-actions"><button class="btn primary" data-close>Закрыть</button></div>`, true);
    }));
    $("i-deal").addEventListener("change", async (e) => { try { await post("/integrations/settings", { auto_deal: e.target.checked }); toast("Сохранено"); } catch (err) { toast(err.message); } });
    renderAiTab();
    // apartments table: door codes, keys, Wi-Fi
    (async () => {
      let ai, photos = []; try { [ai, photos] = await Promise.all([get("/apartments/info"), get("/apartments/photos").catch(() => [])]); } catch (err) { if ($("apt-table")) $("apt-table").querySelector("tbody").innerHTML = `<tr><td colspan="8" class="bad">${esc(err.message)}</td></tr>`; return; }
      if (!$("apt-table")) return;
      const nPhotos = (a) => photos.filter((p) => p.apartment === a).length;
      const ro = S.me.role !== "admin";
      const F = ["descr"];
      const label = (r) => r.kind === "all" ? "<b>Все квартиры</b>" : r.kind === "block" ? `<b>Блок ${esc(r.apartment)}</b>` : esc(r.apartment);
      $("apt-table").querySelector("tbody").innerHTML = ai.items.map((r) => `<tr data-apt="${esc(r.apartment)}"><td>${label(r)}</td><td><button class="btn sm" data-photos="${esc(r.apartment)}" title="Фото квартиры: ассистент отправляет их гостю вместе с предложением">📷 ${nPhotos(r.apartment) || "добавить"}</button></td>${F.map((f) => `<td><input class="field sm" data-f="${f}" value="${esc(r[f] || "")}" placeholder="${f === "descr" ? (r.kind === "apt" ? "студия, 2 гостя, 7 этаж, вид на парк" : "общее для блока") : r.kind === "apt" ? "как у блока" : r.kind === "block" ? "как у всех" : "—"}" ${ro ? "disabled" : ""} ${f === "descr" ? 'style="min-width:180px"' : ""} /></td>`).join("")}</tr>`).join("");
      $("apt-table").addEventListener("click", (e) => { const b = e.target.closest("[data-photos]"); if (b) photosModal(b.dataset.photos, b); });
      async function photosModal(apt, btn) {
        const ro = S.me.role !== "admin";
        const render = async () => {
          const all = await get("/apartments/photos"); const mine = all.filter((p) => p.apartment === apt);
          if (btn) btn.textContent = `📷 ${mine.length || "добавить"}`;
          $("ph-list").innerHTML = mine.length ? mine.map((p) => `<div style="position:relative;display:inline-block;margin:0 8px 8px 0"><img src="${esc(p.url)}" style="height:110px;border-radius:8px;display:block" alt="" />${ro ? "" : `<button class="btn sm" data-phdel="${p.id}" style="position:absolute;top:4px;right:4px">✕</button>`}</div>`).join("") : `<div class="muted small">Фото пока нет</div>`;
        };
        modal(`<h2>Фото · ${esc(apt === "*" ? "все квартиры" : apt.length === 1 ? "блок " + apt : apt)}</h2>
          <div class="muted small">Ассистент отправляет гостю все фото квартиры (до 30) альбомом, когда предлагает её. Если у квартиры нет своих фото, берутся фото блока. JPG, PNG или WebP до 8 МБ. Порядок — как загружали.</div>
          <div id="ph-list" style="margin-top:10px"></div>
          ${ro ? "" : `<input type="file" id="ph-file" accept="image/jpeg,image/png,image/webp" multiple style="margin-top:6px" />`}
          <div class="row-actions"><button class="btn" data-close>Закрыть</button></div>`);
        await render();
        if (ro) return;
        $("ph-file").addEventListener("change", async (e) => {
          for (const f of Array.from(e.target.files || [])) {
            try { const res = await fetch(`${API}/apartments/${encodeURIComponent(apt)}/photos`, { method: "POST", body: f, headers: { "Content-Type": f.type }, credentials: "same-origin" }); if (!res.ok) { const d = await res.json().catch(() => ({})); toast(d.detail || "Ошибка " + res.status); } }
            catch (err) { toast(err.message); }
          }
          e.target.value = ""; await render();
        });
        $("ph-list").addEventListener("click", async (e) => { const d = e.target.closest("[data-phdel]"); if (!d || !confirm("Удалить фото?")) return; await del(`/apartments/photos/${d.dataset.phdel}`); await render(); });
      }
      $("apt-save").addEventListener("click", (e) => busy(e.currentTarget, async () => {
        const items = Array.from($("apt-table").querySelectorAll("tr[data-apt]")).map((tr) => { const o = { apartment: tr.dataset.apt }; F.forEach((f) => { o[f] = tr.querySelector(`[data-f="${f}"]`).value.trim(); }); return o; });
        await post("/apartments/info", { items }); toast("Квартиры сохранены");
      }));
    })();
  };

  // ---- AI assistant: settings + stats (Integrations → ИИ-ассистент) ------------------------
  async function renderAiTab() {
    const box = $("ai-tab"); if (!box) return;
    const ro = S.me.role !== "admin";
    let st, cfg;
    try { [st, cfg] = await Promise.all([get("/ai/stats"), ro ? null : get("/ai/settings")]); } catch (err) { box.innerHTML = `<div class="card"><div class="bad">${esc(err.message)}</div></div>`; return; }
    const money = (v) => "$" + Number(v || 0).toFixed(2);
    const MODE = { off: "Выключен — включается в шапке отдельного чата", draft: "Черновики во всех чатах — ИИ предлагает, отправляет менеджер", auto: "Отвечает сам во всех чатах, сложное передаёт человеку" };
    const su = st.setup || {};
    const rates = st.rates && st.rates.rows;
    const row = (ok, text, fix) => `<div class="ai-check ${ok ? "ok" : ""}"><span class="ai-check__i">${ok ? "✓" : "○"}</span><span>${text}${!ok && fix ? ` <span class="muted">— ${fix}</span>` : ""}</span></div>`;
    const checklist = `
      ${row(su.key, "Ключ API задан", "раздел «Подключение» ниже")}
      ${row(rates, rates ? `Тарифы из шахматки: ${st.rates.apartments} кв. до ${esc(dShort(st.rates.to))}` : "Тарифы из шахматки", "Подключения → RealtyCalendar → «Загрузить тарифы»; без них ИИ не называет цены")}
      ${row(su.knowledge, "База знаний заполнена", "раздел «Что он знает»: предоплата, оплата, регистрация, ЗАГС, парковка")}
      ${row(su.descr >= Math.min(3, su.apartments || 3), `Описания квартир: ${su.descr || 0} из ${su.apartments || 0}`, "Сценарий заезда → таблица квартир → «Описание для гостей»")}
      ${row(su.photos > 0, `Фото квартир: ${su.photos || 0} кв.`, "Сценарий заезда → таблица квартир → 📷")}
      ${row(su.style, "Переписки изучены", "кнопка «Изучить переписки» в разделе «Обучение»")}
      ${row(su.openai, "Голосовые расшифровываются", "ключ OpenAI в разделе «Подключение»; без него голосовые ИИ не слышит")}`;
    const sec = (id, title, sub, body, open) => `<details class="card ai-sec" id="${id}" ${open ? "open" : ""}><summary><b>${title}</b><span class="muted small"> — ${sub}</span></summary><div class="ai-sec__body">${body}</div></details>`;
    const saveBtn = `<div class="row-actions" style="position:static;margin-top:10px"><button class="btn primary" data-ai-save>Сохранить</button></div>`;
    box.innerHTML = `
      <div class="card"><h3>ИИ-ассистент</h3>
        <div class="muted small">Читает переписку, карточку гостя, брони и шахматку; простые вопросы и подбор квартиры закрывает сам, заявку передаёт менеджеру, спорное — человеку. Режим сейчас: <b>${esc(MODE[st.mode] || st.mode)}</b>. Как только в чате пишет человек, ИИ молчит ${esc(cfg ? cfg.ai_pause_hours : "2")} ч.</div>
        <div class="ai-checks">${checklist}</div>
        <div class="grid c3" style="margin-top:10px"><div class="stat" style="cursor:default"><b>${money(st.month.cost)}</b><span>в этом месяце из ${money(st.budget)} · сегодня ${money(st.today.cost)}</span></div>
          <div class="stat" style="cursor:default"><b>${st.month.sent || 0}</b><span>ответил сам · черновиков ${st.month.drafts || 0}</span></div>
          <div class="stat" style="cursor:default"><b>${st.month.handover || 0}</b><span>передал человеку · ошибок ${st.month.errors || 0}</span></div></div>
        ${st.budget_left <= 0 && st.enabled ? `<div class="bad small" style="margin-top:6px">Лимит месяца исчерпан: авто-режим работает как черновики до следующего месяца или до повышения лимита.</div>` : ""}</div>
      ${cfg ? sec("ai-s-conn", "Подключение", "ключи и проверка", `
        <div class="form-row"><div><label class="lbl">Ключ API Anthropic <span class="muted">— console.anthropic.com → API keys</span></label><input class="field" id="ai-key" type="password" placeholder="${cfg.key_set ? "ключ сохранён — вставьте новый, чтобы заменить" : "sk-ant-…"}" autocomplete="off" /></div>
          <div><label class="lbl">Ключ OpenAI для голосовых <span class="muted">— platform.openai.com; ≈0,3 ¢ за минуту речи</span></label><input class="field" id="ai-openai" type="password" placeholder="${cfg.openai_key_set ? "ключ сохранён — вставьте новый, чтобы заменить" : "sk-…"}" autocomplete="off" /></div></div>
        <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="ai-transcribe" ${cfg.ai_transcribe === "1" ? "checked" : ""} /> Расшифровывать входящие голосовые в текст (видит команда, читает ассистент)</label>
        <div class="row-actions" style="position:static;margin-top:10px"><button class="btn primary" data-ai-save>Сохранить</button><button class="btn" id="ai-test">Проверить ключ</button></div>`, !cfg.key_set) : ""}
      ${cfg ? sec("ai-s-mode", "Режим работы", "где и как отвечает", `
        <label class="lbl">Режим по умолчанию</label><select class="field" id="ai-mode">${["off", "draft", "auto"].map((m) => `<option value="${m}" ${cfg.ai_mode === m ? "selected" : ""}>${MODE[m]}</option>`).join("")}</select>
        <div class="muted small" style="margin:6px 0 10px">Для теста оставьте «Выключен» и включите ИИ в шапке одного чата. Кнопка ✨ в чате готовит черновик в любом режиме.</div>
        <div class="form-row c3"><div><label class="lbl">Дожим через, ч <span class="muted">— гость замолчал после предложения; 0 = не напоминать</span></label><input class="field" id="ai-followup" type="number" min="0" step="0.5" value="${esc(cfg.ai_followup_hours)}" /></div>
          <div><label class="lbl">Пауза после ответа человека, ч</label><input class="field" id="ai-pause" type="number" min="0" step="0.5" value="${esc(cfg.ai_pause_hours)}" /></div>
          <div><label class="lbl">Лимит расходов в месяц, $</label><input class="field" id="ai-budget" type="number" min="0" step="1" value="${esc(cfg.ai_budget)}" /></div></div>
        <div class="form-row c3"><div><label class="lbl">Каналы <span class="muted">— wa, tg, wztg, wz, ig, bk</span></label><input class="field" id="ai-channels" value="${esc(cfg.ai_channels)}" /></div>
          <div><label class="lbl">Курс доллара, сум <span class="muted">— для цен в сумах</span></label><input class="field" id="ai-usd" type="number" min="1" step="1" value="${esc(cfg.usd_rate)}" /></div>
          <div><label class="lbl">Глубина обдумывания ответа</label><select class="field" id="ai-effort">${[["low", "быстро и дёшево"], ["medium", "обычно (рекомендуется)"], ["high", "максимально вдумчиво, дороже"]].map(([k, v]) => `<option value="${k}" ${cfg.ai_effort === k ? "selected" : ""}>${v}</option>`).join("")}</select></div></div>
        ${saveBtn}`, true) : ""}
      ${cfg ? sec("ai-s-know", "Что он знает", "только отсюда и из CRM он берёт факты", `
        <label class="lbl">База знаний <span class="muted">— условия, оплата, адрес, частые вопросы</span></label><textarea class="field" id="ai-knowledge" rows="10" placeholder="Обязательно заполните (иначе ассистент передаёт такие вопросы менеджеру):\n1. Предоплата: размер, способ, условия возврата.\n2. Оплата при заселении: наличные (сумы/доллары), Uzcard/Humo, Click/Payme, Visa.\n3. Регистрация иностранцев (E-mehmon): кто оформляет, что нужно, срок, цена.\n4. ЗАГС для местных пар. 5. Парковка. 6. Дети, животные, курение.\n7. Ранний заезд / поздний выезд. 8. Скидки: за какой срок и сколько ассистент может предложить сам.\n9. Документы для командированных. 10. Отзывы, канал с фото, адрес, как добраться, трансфер.\nПример:\nПредоплата: 30% на карту, остальное при заселении.\nРанний заезд: по возможности, бесплатно с 12:00 при свободной квартире.\nТрансфер из аэропорта: 15 $.">${esc(cfg.ai_knowledge)}</textarea>
        <div class="muted small" style="margin-top:8px">Цены и свободные даты он берёт из шахматки RealtyCalendar (Подключения → «Загрузить тарифы»), описания и фото квартир — из таблицы квартир во вкладке «Сценарий заезда». Сюда их писать не нужно.</div>
        ${cfg.ai_facts ? `<label class="lbl" style="margin-top:10px">Факты из прошлых переписок <span class="muted">— что команда отвечала гостям; собрано автоматически, проверьте</span></label><textarea class="field" id="ai-facts" rows="6">${esc(cfg.ai_facts)}</textarea>
        <div class="muted small" style="margin-top:4px">Если всё верно — <a href="#" id="ai-facts-move">перенести в базу знаний</a>; ненужное просто удалите из текста.</div>` : `<textarea id="ai-facts" hidden>${esc(cfg.ai_facts || "")}</textarea>`}
        ${saveBtn}`, true) : ""}
      ${cfg ? sec("ai-s-learn", "Обучение", "переписки, стиль, уроки", `
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="btn" id="ai-learn">Изучить переписки</button><span class="muted small">Читает прошлые ответы команды: примеры «вопрос → ответ» (сейчас ${st.examples}), памятка о стиле по каждому менеджеру и факты для базы знаний. Один раз после установки и раз в месяц.</span></div>
        <label class="lbl" style="margin-top:10px">Памятка о стиле команды <span class="muted">— написана ИИ по вашим ответам, можно править</span></label><textarea class="field" id="ai-style" rows="5" placeholder="Пока пусто — нажмите «Изучить переписки»">${esc(cfg.ai_style || "")}</textarea>
        <h4 style="margin:14px 0 4px">Уроки · ${(st.lessons || []).filter((l) => l.active).length}</h4>
        <div class="muted small">Записываются сами, когда менеджер исправил черновик, ответил после ИИ иначе или поставил 👎. Активные входят в каждый запрос.</div>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><input class="field" id="ai-lesson-text" placeholder="Свой урок одной фразой: «Если гость пишет „брат“ — это обращение»" style="flex:1;min-width:240px" /><button class="btn" id="ai-lesson-add">Добавить</button></div>
        ${(st.lessons || []).length ? `<div class="table-wrap" style="margin-top:8px"><table class="table"><thead><tr><th>Урок</th><th>Откуда</th><th>Когда</th><th></th></tr></thead><tbody>${st.lessons.map((l) => `<tr class="${l.active ? "" : "muted"}"><td class="small" style="white-space:normal;min-width:260px">${esc(l.text)}</td><td class="small">${{ correction: "правка менеджера", dislike: "👎", manual: "вручную" }[l.source] || esc(l.source || "")}${l.chat_id ? ` · <a href="#messages/${l.chat_id}">чат</a>` : ""}</td><td class="muted small">${esc(dtShort(l.at))}</td><td class="small" style="white-space:nowrap"><button class="btn sm" data-lesson="${l.id}" data-act="${l.active ? "off" : "on"}">${l.active ? "Выключить" : "Включить"}</button> <button class="btn sm" data-lesson="${l.id}" data-act="del">Удалить</button></td></tr>`).join("")}</tbody></table></div>` : ""}
        ${saveBtn}`, true) : ""}
      ${cfg ? sec("ai-s-adv", "Для продвинутых", "модели, правила, методика продаж — менять не обязательно", `
        <div class="form-row c3"><div><label class="lbl">Модель ответов</label><select class="field" id="ai-model">${Object.entries(cfg.models).map(([k, v]) => `<option value="${k}" ${cfg.ai_model === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></div>
          <div><label class="lbl">Модель сортировки, памяти и уроков</label><select class="field" id="ai-model-triage">${Object.entries(cfg.models).map(([k, v]) => `<option value="${k}" ${cfg.ai_model_triage === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></div>
          <div><label class="lbl">Макс. ответов ИИ подряд без результата</label><input class="field" id="ai-turns" type="number" min="1" max="30" value="${esc(cfg.ai_max_turns)}" /></div></div>
        <label class="lbl" style="margin-top:8px">Правила <span class="muted">— кто он, язык, честность, когда звать человека</span></label><textarea class="field" id="ai-rules" rows="8">${esc(cfg.ai_rules)}</textarea>
        <label class="lbl" style="margin-top:8px">Методика продаж <span class="muted">— как вести к брони и отвечать на возражения (docs/AI-SALES-PLAYBOOK.md); <a href="#" id="ai-playbook-reset">вернуть по умолчанию</a></span></label><textarea class="field" id="ai-playbook" rows="8">${esc(cfg.ai_playbook)}</textarea>
        ${saveBtn}`, false) : ""}
      ${sec("ai-s-log", "Журнал", `последние действия ИИ · ${st.month.n || 0} за месяц`, st.recent.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Когда</th><th>Чат</th><th>Что</th><th>Результат</th><th>$</th></tr></thead><tbody>${st.recent.map((r) => `<tr><td class="muted small">${esc(dtShort(r.at))}</td><td>${r.chat_id ? `<a href="#messages/${r.chat_id}">${esc(r.chat_name || r.push_name || "#" + r.chat_id)}</a>` : "—"}</td><td class="small">${esc(r.kind)} · ${esc(r.model || "")}</td><td class="small ${r.error ? "bad" : ""}">${esc(r.decision || "")}${r.error ? " · " + esc(r.error) : ""}${r.text ? `<div class="muted" style="max-width:420px;white-space:pre-wrap">${esc(r.text.slice(0, 220))}${r.text.length > 220 ? "…" : ""}</div>` : ""}</td><td class="small">${Number(r.cost || 0).toFixed(4)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="muted">Пока ничего: задайте ключ, включите ИИ в одном чате и напишите в него.</div>`, false)}`;
    if (!cfg) return;
    const save = async () => {
      const body = { ai_mode: val("ai-mode"), ai_model: val("ai-model"), ai_model_triage: val("ai-model-triage"), ai_budget: val("ai-budget"), ai_channels: val("ai-channels"),
        ai_pause_hours: val("ai-pause"), ai_max_turns: val("ai-turns"), ai_rules: $("ai-rules").value, ai_knowledge: $("ai-knowledge").value, usd_rate: val("ai-usd"), ai_effort: val("ai-effort"),
        ai_style: $("ai-style").value, ai_transcribe: $("ai-transcribe").checked ? "1" : "0", ai_playbook: $("ai-playbook").value, ai_followup_hours: val("ai-followup"), ai_facts: $("ai-facts").value };
      if ($("ai-key").value.trim()) body.api_key = $("ai-key").value.trim();
      if ($("ai-openai").value.trim()) body.openai_key = $("ai-openai").value.trim();
      const open = Array.from(box.querySelectorAll("details.ai-sec")).filter((d) => d.open).map((d) => d.id);
      await post("/ai/settings", body); toast("Сохранено"); await renderAiTab();
      open.forEach((id) => { const d = $(id); if (d) d.open = true; });
    };
    box.querySelectorAll("[data-ai-save]").forEach((b) => b.addEventListener("click", (e) => busy(e.currentTarget, save)));
    const mv = $("ai-facts-move"); if (mv) mv.addEventListener("click", async (e) => { e.preventDefault(); const f = $("ai-facts").value.trim(); if (!f) return; $("ai-knowledge").value = ($("ai-knowledge").value.trim() + "\n\n" + f).trim(); $("ai-facts").value = ""; await save(); });
    $("ai-playbook-reset").addEventListener("click", async (e) => { e.preventDefault(); if (!confirm("Заменить текст методики на версию по умолчанию?")) return; try { await post("/ai/settings", { ai_playbook: " " }); toast("Методика по умолчанию"); renderAiTab(); } catch (err) { toast(err.message); } });
    $("ai-test").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post("/ai/test"); toast(`Ключ работает: ${r.model} ответила «${r.text}» за $${Number(r.cost).toFixed(5)}`); }));
    $("ai-learn").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post("/ai/learn"); toast(r.ok ? `Прочитано ответов: ${r.messages}, новых примеров: ${r.imported}, памятка о стиле записана${r.facts && r.facts.ok ? ", факты из переписок собраны" : ""}` : `Примеров: +${r.imported}. Памятка: ${r.error || "не составлена"}`); renderAiTab(); }));
    $("ai-lesson-add").addEventListener("click", (e) => busy(e.currentTarget, async () => { const t = val("ai-lesson-text"); if (!t) return; await post("/ai/lessons", { text: t }); toast("Урок добавлен"); renderAiTab(); }));
    box.querySelectorAll("[data-lesson]").forEach((b) => b.addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const id = b.dataset.lesson, act = b.dataset.act;
      if (act === "del" && !confirm("Удалить урок?")) return;
      await post(`/ai/lessons/${id}`, act === "del" ? { delete: true } : { active: act === "on" }); renderAiTab();
    })));
  }

  // ---- quick commands ------------------------------------------------------------
  ROUTES.commands = async () => {
    const seq = S.navSeq;
    const list = await get("/commands");
    if (stale(seq)) return;
    const q = (S.cache.cmdQ || "").toLowerCase();
    const shown = list.filter((t) => !q || (t.command || "").includes(q.replace(/^\//, "")) || (t.title || "").toLowerCase().includes(q) || (t.text || "").toLowerCase().includes(q));
    $("main").innerHTML = `<div class="page-head"><h1>Быстрые команды</h1></div>
      <div class="page-sub">В чате наберите / и начало команды — например /wifi — выберите стрелками и нажмите Enter. Готовый текст подставится в сообщение.</div>
      <div class="grid cmd-grid">
        <div><div class="toolbar"><input class="field grow" id="cmd-q" placeholder="Найти команду: /wifi, пароль, адрес…" value="${esc(S.cache.cmdQ || "")}" /><button class="btn primary" id="cmd-add">Новая команда</button></div>
          <div class="list">${shown.map((t) => `<div class="list__row"><span class="mono">${t.command ? "/" + esc(t.command) : "—"}</span><div><b>${esc(t.title)}</b><small>${esc(t.text)}</small></div><div class="actions"><button data-edit="${t.id}">Изменить</button><button data-del="${t.id}" class="muted">Удалить</button></div></div>`).join("") || `<div class="empty">Команд нет</div>`}</div></div>
        <div class="card"><div class="card__title">Переменные</div><div class="muted small">Пишите их в тексте — при вставке заменятся на данные гостя из брони:</div>
          <div style="margin-top:10px"><span class="chip">{имя}</span><div class="muted small">имя гостя</div></div>
          <div style="margin-top:8px"><span class="chip">{объект}</span><div class="muted small">квартира из текущей или ближайшей брони</div></div>
          <div style="margin-top:8px"><span class="chip">{заезд}</span><div class="muted small">дата заезда, например «20 октября»</div></div>
          <div style="margin-top:8px"><span class="chip">{выезд}</span><div class="muted small">дата выезда</div></div>
          <div style="margin-top:8px"><span class="chip">{время заезда}</span> <span class="chip">{время выезда}</span><div class="muted small">время из брони в шахматке, например «14:00» и «11:00»</div></div>
          <div style="margin-top:8px"><span class="chip">{заезд время}</span><div class="muted small">«20 октября в 14:00»</div></div>
          <div style="margin-top:8px"><span class="chip">{выезд время}</span><div class="muted small">«23 октября до 11:00»</div></div>
          <div style="margin-top:8px"><span class="chip">{ночей}</span> <span class="chip">{сумма}</span> <span class="chip">{долг}</span> <span class="chip">{оплачено}</span> <span class="chip">{телефон}</span></div>
          <div class="muted small" style="margin-top:10px">Данные берутся из брони, привязанной к чату, или из ближайшей брони по номеру телефона. Если брони нет, переменная останется в тексте — допишите вручную перед отправкой.</div></div></div>`;
    keepFocus("cmd-q");
    let tm;
    $("cmd-q").addEventListener("input", (e) => { clearTimeout(tm); tm = setTimeout(() => { S.cache.cmdQ = e.target.value.trim(); navigate(); }, 250); });
    $("cmd-add").addEventListener("click", () => cmdForm(null));
    onMain(async (e) => {
      const ed = e.target.closest("[data-edit]"); if (ed) { cmdForm(list.find((t) => t.id === parseInt(ed.dataset.edit, 10))); return; }
      const dl = e.target.closest("[data-del]"); if (dl && confirm("Удалить команду?")) busy(dl, async () => { await del(`/commands/${dl.dataset.del}`); navigate(); });
    });
  };
  function cmdForm(t) {
    t = t || { command: "", title: "", text: "" };
    modal(`<h2>${t.id ? "Команда" : "Новая команда"}</h2>
      <div class="form-row"><div><label class="lbl">Команда <span class="muted">(без /, латиница или кириллица)</span></label><input class="field" id="cm-cmd" value="${esc(t.command || "")}" placeholder="wifi" /></div>
        <div><label class="lbl">Название</label><input class="field" id="cm-title" value="${esc(t.title || "")}" placeholder="Пароль от Wi-Fi" /></div></div>
      <label class="lbl">Текст сообщения</label><textarea class="field" id="cm-text" rows="5">${esc(t.text || "")}</textarea>
      <div class="muted small" style="margin-top:6px">Переменные: {имя} {объект} {заезд} {выезд} {время заезда} {время выезда} {заезд время} {выезд время} {ночей} {сумма} {долг}</div>
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="cm-go">Сохранить</button></div>`);
    $("cm-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { command: val("cm-cmd"), title: val("cm-title"), text: $("cm-text").value.trim() };
      if (t.id) await put(`/commands/${t.id}`, body); else await post("/commands", body);
      closeModal(); navigate();
    }));
  }

  // ---- card fields ---------------------------------------------------------------
  const TYPES = { text: "Текст", number: "Число", date: "Дата", select: "Список", checkbox: "Галочка" };
  ROUTES.fields = async () => {
    const seq = S.navSeq;
    S.fields = await get("/fields");
    const st = await get("/clients/statuses"); S.statuses = st.items;
    if (stale(seq)) return;
    const group = (entity, title, hint) => `<div class="card__title" style="margin:${entity === "client" ? 0 : 18}px 0 8px">${title}</div><div class="list">${fieldsFor(entity).map((f, i) => `<div class="list__row"><span class="tag">${TYPES[f.type] || f.type}</span><div><b>${esc(f.name)}</b>${f.type === "select" ? `<small>${esc(f.options.join(", "))}</small>` : ""}</div>
        <div class="actions">${i > 0 ? `<button data-up="${f.id}">↑</button>` : ""}<button data-edit="${f.id}">Изменить</button><button data-del="${f.id}" class="muted">Удалить</button></div></div>`).join("") || `<div class="empty">${hint}</div>`}</div>`;
    $("main").innerHTML = `<div class="page-head"><h1>Поля карточек</h1><button class="btn primary" id="fl-add">Добавить поле</button></div>
      <div class="page-sub">Свои поля в карточке контакта и сделки — как в amoCRM. Стандартные (имя, телефон, источник, сумма, даты…) есть всегда.</div>
      ${group("client", "Контакт", "Полей контакта нет. Примеры: паспорт, язык, откуда узнал, предпочтения.")}
      ${group("deal", "Сделка", "Полей сделки нет. Примеры: цель поездки, количество детей, откуда запрос, депозит внесён.")}
      <div class="card" style="margin-top:18px"><div class="card__title">Статусы клиентов</div>
        <div class="muted small">Кто этот человек для вас: без брони, тёплый, постоянник… Статус ставится в чате, в карточке клиента и в списке клиентов. Одна строка — один статус: <span class="mono">Название | #цвет</span>. Новому контакту из сообщений автоматически ставится первый статус в списке.</div>
        <textarea class="field mono" id="st-text" rows="8" style="margin-top:8px">${esc(st.text)}</textarea>
        <div style="display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap"><button class="btn" id="st-save">Сохранить статусы</button><button class="btn link" id="st-reset">Вернуть стандартные</button><span class="muted small">Сейчас: ${st.items.map((s) => `${statusTag(s.name)} ${s.n}`).join(" ")}${st.none ? ` · без статуса ${st.none}` : ""}</span></div></div>`;
    $("st-save").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post("/clients/statuses", { text: $("st-text").value }); S.statuses = r.items; toast(`Сохранено: ${r.items.length} статусов`); navigate(); }));
    $("st-reset").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post("/clients/statuses", { text: st.default }); S.statuses = r.items; toast("Стандартные статусы восстановлены"); navigate(); }));
    $("fl-add").addEventListener("click", () => fieldForm(null));
    onMain(async (e) => {
      const ed = e.target.closest("[data-edit]"); if (ed) { fieldForm(S.fields.find((f) => f.id === parseInt(ed.dataset.edit, 10))); return; }
      const dl = e.target.closest("[data-del]"); if (dl && confirm("Удалить поле? Значения в карточках пропадут.")) { busy(dl, async () => { await del(`/fields/${dl.dataset.del}`); navigate(); }); return; }
      const up = e.target.closest("[data-up]");
      if (up) { const f = S.fields.find((x) => x.id === parseInt(up.dataset.up, 10)); const same = fieldsFor(f.entity || "client").map((x) => x.id); const i = same.indexOf(f.id); [same[i - 1], same[i]] = [same[i], same[i - 1]]; const other = S.fields.filter((x) => (x.entity || "client") !== (f.entity || "client")).map((x) => x.id); busy(up, async () => { await post("/fields/order", { ids: same.concat(other) }); navigate(); }); }
    });
  };
  function fieldForm(f) {
    f = f || { name: "", type: "text", options: [], entity: "client" };
    modal(`<h2>${f.id ? "Поле" : "Новое поле"}</h2>
      <div class="form-row"><div><label class="lbl">Где</label><select class="field" id="ff-entity"><option value="client" ${(f.entity || "client") === "client" ? "selected" : ""}>Контакт</option><option value="deal" ${f.entity === "deal" ? "selected" : ""}>Сделка</option></select></div>
        <div><label class="lbl">Тип</label><select class="field" id="ff-type">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${k === f.type ? "selected" : ""}>${v}</option>`).join("")}</select></div></div>
      <label class="lbl">Название</label><input class="field" id="ff-name" value="${esc(f.name)}" />
      <div id="ff-opts-row" class="${f.type === "select" ? "" : "hidden"}"><label class="lbl">Варианты (по одному в строке)</label><textarea class="field" id="ff-opts">${esc(f.options.join("\n"))}</textarea></div>
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="ff-go">Сохранить</button></div>`);
    $("ff-type").addEventListener("change", (e) => $("ff-opts-row").classList.toggle("hidden", e.target.value !== "select"));
    $("ff-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { name: val("ff-name"), type: val("ff-type"), options: $("ff-opts").value.split("\n"), entity: val("ff-entity") };
      if (f.id) await put(`/fields/${f.id}`, body); else await post("/fields", body);
      closeModal(); navigate();
    }));
  }

  // ---- pipelines -------------------------------------------------------------------
  ROUTES.pipelines = async () => {
    const seq = S.navSeq;
    S.pipelines = await get("/pipelines");
    try { S.flow = (await get("/integrations")).settings.booking_flow; } catch (e) { S.flow = true; }
    if (stale(seq)) return;
    $("main").innerHTML = `<div class="page-head"><h1>Воронки</h1><button class="btn primary" id="pp-add">Новая воронка</button></div>
      <div class="page-sub">Этапы, по которым движется сделка. Этап с типом «успех» или «отказ» закрывает сделку.</div>
      <div class="card"><div class="card__title">Сценарий брони</div>
        <div class="small">Каждый чат — лид: входящее сообщение создаёт сделку в «Новый запрос». Как только к сделке привязана бронь из календаря, она двигается сама: <b>Ожидает оплаты</b> (не оплачена) → <b>Забронировано</b> (есть предоплата или оплата) → <b>Заселён</b> (день заезда) → <b>Выехал</b> (после выезда). Отказ — «Отказ», но гость остаётся в базе: задача «вернуться к гостю» создаётся автоматически. После выезда задачи «попросить отзыв» и «повторное касание» тоже создаются сами — круг не закрывается. Что именно делать на каждом этапе (сообщение, задача, уведомление) настраивается кнопкой ⚡ в этапе.</div>
        <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="pp-flow" ${S.flow !== false ? "checked" : ""} ${S.me.role !== "admin" ? "disabled" : ""} /> Двигать сделки по броням автоматически</label></div>
      ${S.pipelines.map((p) => `<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><h3>${esc(p.name)}</h3><div><button class="btn sm" data-edit="${p.id}">Изменить</button> ${S.pipelines.length > 1 ? `<button class="btn sm danger" data-del="${p.id}">Удалить</button>` : ""}</div></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">${p.stages.map((s) => `<span class="tag" style="background:${esc(s.color || "#eee")}22;color:${esc(s.color || "#555")}">${esc(s.name)}${s.kind !== "open" ? " · " + (s.kind === "won" ? "успех" : "отказ") : ""}${(s.actions || []).length ? ` ⚡${s.actions.length}` : ""}</span>`).join("")}</div>
        <div class="muted small" style="margin-top:8px">⚡ — автодействия при переходе сделки на этап: сообщение гостю, задача ответственному, уведомление в Telegram.</div></div>`).join("")}`;
    $("pp-add").addEventListener("click", () => pipelineForm(null));
    $("pp-flow").addEventListener("change", async (e) => { try { await post("/integrations/settings", { booking_flow: e.target.checked }); S.flow = e.target.checked; toast("Сохранено"); } catch (err) { toast(err.message); } });
    onMain(async (e) => {
      const ed = e.target.closest("[data-edit]"); if (ed) { pipelineForm(S.pipelines.find((p) => p.id === parseInt(ed.dataset.edit, 10))); return; }
      const dl = e.target.closest("[data-del]"); if (dl && confirm("Удалить воронку?")) busy(dl, async () => { await del(`/pipelines/${dl.dataset.del}`); navigate(); });
    });
  };
  function pipelineForm(p) {
    p = p || { name: "", stages: [{ name: "Новый запрос", color: "#5B8DEF", kind: "open" }, { name: "В работе", color: "#E08A2B", kind: "open" }, { name: "Успех", color: "#2EAD6B", kind: "won" }, { name: "Отказ", color: "#D9534F", kind: "lost" }] };
    const KINDS = { message: "Сообщение гостю", task: "Задача ответственному", notify: "Уведомление в Telegram" };
    const actRow = (a, i, j) => `<div class="act-row" data-j="${j}"><select class="field" data-a="kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}" ${a.kind === k ? "selected" : ""}>${v}</option>`).join("")}</select>
      <input class="field" data-a="text" value="${esc(a.text || "")}" placeholder="${a.kind === "task" ? "Текст задачи, напр. «Отправить реквизиты»" : "Текст ({имя} {объект} {заезд} {выезд} {сумма})"}" />
      <span class="act-task ${a.kind === "task" ? "" : "hidden"}">через <input class="field" data-a="days" type="number" min="0" value="${a.days || 0}" style="width:60px" /> дн. в <input class="field" data-a="at_time" type="time" value="${esc(a.at_time || "10:00")}" style="width:110px" /></span>
      <button data-rma="${i}:${j}" title="Убрать">✕</button></div>`;
    const stageRow = (s, i) => `<div class="stage-row" data-i="${i}"><span class="muted">${i + 1}</span><input class="field" value="${esc(s.name)}" data-k="name" data-id="${s.id || ""}" /><select class="field" data-k="kind"><option value="open" ${s.kind === "open" ? "selected" : ""}>обычный</option><option value="won" ${s.kind === "won" ? "selected" : ""}>успех</option><option value="lost" ${s.kind === "lost" ? "selected" : ""}>отказ</option></select><input type="color" value="${esc(s.color || "#5B8DEF")}" data-k="color" /><button data-rm="${i}" title="Убрать">✕</button>
      <div class="stage-acts">${(s.actions || []).map((a, j) => actRow(a, i, j)).join("")}<button class="btn link sm" data-adda="${i}">⚡ + автодействие</button></div></div>`;
    modal(`<h2>${p.id ? "Воронка" : "Новая воронка"}</h2><label class="lbl">Название</label><input class="field" id="pp-name" value="${esc(p.name)}" />
      <label class="lbl">Этапы</label><div id="pp-stages">${p.stages.map(stageRow).join("")}</div><button class="btn sm" id="pp-more">+ Этап</button>
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="pp-go">Сохранить</button></div>`, true);
    const read = () => Array.from($("pp-stages").querySelectorAll(".stage-row")).map((r) => ({ id: r.querySelector("[data-k=name]").dataset.id ? parseInt(r.querySelector("[data-k=name]").dataset.id, 10) : null, name: r.querySelector("[data-k=name]").value, kind: r.querySelector("[data-k=kind]").value, color: r.querySelector("[data-k=color]").value,
      actions: Array.from(r.querySelectorAll(".act-row")).map((a) => ({ kind: a.querySelector("[data-a=kind]").value, text: a.querySelector("[data-a=text]").value, days: a.querySelector("[data-a=days]").value, at_time: a.querySelector("[data-a=at_time]").value })) }));
    const rerender = (st) => { $("pp-stages").innerHTML = st.map(stageRow).join(""); };
    $("pp-more").addEventListener("click", () => { const st = read(); st.push({ name: "", color: "#8E6CC6", kind: "open", actions: [] }); rerender(st); });
    $("pp-stages").addEventListener("click", (e) => {
      const rm = e.target.closest("[data-rm]"); if (rm) { const st = read(); st.splice(parseInt(rm.dataset.rm, 10), 1); rerender(st); return; }
      const ad = e.target.closest("[data-adda]"); if (ad) { const st = read(); st[parseInt(ad.dataset.adda, 10)].actions.push({ kind: "message", text: "", days: 0, at_time: "10:00" }); rerender(st); return; }
      const ra = e.target.closest("[data-rma]"); if (ra) { const [i, j] = ra.dataset.rma.split(":").map(Number); const st = read(); st[i].actions.splice(j, 1); rerender(st); }
    });
    $("pp-stages").addEventListener("change", (e) => { if (e.target.dataset.a === "kind") { const row = e.target.closest(".act-row"); row.querySelector(".act-task").classList.toggle("hidden", e.target.value !== "task"); row.querySelector("[data-a=text]").placeholder = e.target.value === "task" ? "Текст задачи, напр. «Отправить реквизиты»" : "Текст ({имя} {объект} {заезд} {выезд} {сумма})"; } });
    $("pp-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { name: val("pp-name"), stages: read() };
      if (p.id) await put(`/pipelines/${p.id}`, body); else await post("/pipelines", body);
      closeModal(); navigate();
    }));
  }

  // ---- users ------------------------------------------------------------------------
  ROUTES.users = async () => {
    const seq = S.navSeq;
    S.users = await get("/users");
    if (stale(seq)) return;
    $("main").innerHTML = `<div class="page-head"><h1>Пользователи</h1><button class="btn primary" id="u-add">Добавить</button></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Имя</th><th>Email</th><th>Роль</th><th>Статус</th><th></th></tr></thead><tbody>
      ${S.users.map((u) => `<tr><td><b>${esc(u.name)}</b></td><td>${esc(u.email)}</td><td>${u.role === "admin" ? "Администратор" : "Менеджер"}</td><td class="${u.active ? "ok" : "bad"}">${u.active ? "Активен" : "Заблокирован"}</td>
        <td class="actions"><button data-edit="${u.id}">Изменить</button>${u.id !== S.me.id ? `<button data-block="${u.id}" data-to="${u.active ? 0 : 1}">${u.active ? "Заблокировать" : "Разблокировать"}</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
    $("u-add").addEventListener("click", () => userForm(null));
    onMain(async (e) => {
      const ed = e.target.closest("[data-edit]"); if (ed) { userForm(S.users.find((u) => u.id === parseInt(ed.dataset.edit, 10))); return; }
      const bl = e.target.closest("[data-block]"); if (bl) busy(bl, async () => { await patch(`/users/${bl.dataset.block}`, { active: bl.dataset.to === "1" }); navigate(); });
    });
  };
  function userForm(u) {
    u = u || { name: "", email: "", role: "manager" };
    modal(`<h2>${u.id ? "Пользователь" : "Новый пользователь"}</h2>
      <div class="form-row"><div><label class="lbl">Имя</label><input class="field" id="uf-name" value="${esc(u.name)}" /></div><div><label class="lbl">Email</label><input class="field" id="uf-email" type="email" value="${esc(u.email)}" /></div></div>
      <div class="form-row"><div><label class="lbl">${u.id ? "Новый пароль (пусто — не менять)" : "Пароль"}</label><input class="field" id="uf-pass" type="password" autocomplete="new-password" /></div>
        <div><label class="lbl">Роль</label><select class="field" id="uf-role" ${u.id === S.me.id ? "disabled" : ""}><option value="manager" ${u.role === "manager" ? "selected" : ""}>Менеджер</option><option value="admin" ${u.role === "admin" ? "selected" : ""}>Администратор</option></select></div></div>
      <div class="muted small" style="margin-top:8px">Менеджер видит всё, кроме настроек (пользователи, воронки, поля). Администратор — всё.</div>
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="uf-go">Сохранить</button></div>`);
    $("uf-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const body = { name: val("uf-name"), email: val("uf-email"), role: val("uf-role") };
      if ($("uf-pass").value) body.password = $("uf-pass").value;
      if (u.id) await patch(`/users/${u.id}`, body); else await post("/users", body);
      closeModal(); navigate();
    }));
  }


  // ---- booking hub: contacts, linked chats, quick message -------------------------
  async function openBooking(id) {
    let b;
    try { b = await get(`/bookings/${id}/card`); await loadStatuses(); } catch (err) { toast(err.message); return; }
    if (b.features) S.features = Object.assign({}, S.features, b.features);
    b.chats = b.chats || []; b.auto_log = b.auto_log || [];
    const h = b.history;
    const cands = !b.chats.length ? (b.chat_candidates || []) : [];
    const phone = window.innerWidth <= 760;
    const chatPill = (c) => `<span class="chat-pill"><i class="ch ${esc(c.channel)}"></i><a href="#messages/${c.id}" data-close>${esc(c.title)}</a><span class="muted">${esc(c.channel_name)}${c.pinned ? "" : c.by === "name" ? " · по имени" : " · по номеру"}</span>${c.pinned ? `<button data-unlink="${c.id}" title="Отвязать">✕</button>` : `<button data-pin="${c.id}" title="Закрепить за бронью">📌</button>`}</span>`;
    const candRow = (c) => `<div class="small" style="padding:4px 0;display:flex;gap:6px;align-items:center;flex-wrap:wrap"><i class="ch chat-pill" style="padding:2px 8px;margin:0"><span class="ch ${esc(c.channel)}"></span>${esc(c.channel_name)}</i> <span>${esc(c.title)}</span> <span class="muted">${esc((c.last_text || "").slice(0, 40))}${c.last_at ? " · " + esc(dtShort(c.last_at)) : ""}</span> <button class="btn sm" data-pin="${c.id}">Закрепить</button></div>`;
    modal(`<h2>${esc(b.apartment)} · ${esc(dShort(b.checkin))} – ${esc(dShort(b.checkout))}</h2>
      <div style="margin-bottom:6px">${({ paid: '<span class="tag green">Оплачено</span>', prepaid: `<span class="tag orange">Предоплата ${money(b.paid)} из ${money(b.amount)}</span>`, unpaid: '<span class="tag red">Не оплачено</span>', unconfirmed: '<span class="tag">Не подтверждена</span>' })[b.pay] || ""} ${({ contacted: '<span class="tag green">✓ связь есть</span>', incoming: '<span class="tag orange">✉ гость писал, без ответа</span>', none: '<span class="tag red">○ связи не было</span>' })[b.contact] || ""}</div>
      <div class="muted small" style="margin-bottom:10px">${plural(b.nights || nights(b.checkin, b.checkout) || 0, "ночь", "ночи", "ночей")} · ${esc(b.source)} · ${money(b.amount)}${Number(b.debt) > 0 ? ` · <span class="bad">долг ${money(b.debt)}</span>` : ""}${b.arrival_time ? " · заезд " + esc(b.arrival_time) : ""}${b.departure_time ? " · выезд " + esc(b.departure_time) : ""}${b.notes ? `<div>${esc(b.notes)}</div>` : ""}</div>
      <div class="grid c2">
        <div>
          <div class="card__title">Гость</div>
          <div><b>${esc(b.guest || "Гость")}</b>${b.phone ? ` · <a href="tel:+${esc(b.phone)}">+${esc(b.phone)}</a>` : ""}${b.client ? ` · <a href="#clients/${b.client.id}" data-close>карточка</a> ${statusTag(b.client.status)}` : ""}</div>
          ${h ? `<div class="hist"><div><b>${h.visits}</b><span>визитов</span></div><div><b>${h.nights}</b><span>ночей</span></div><div><b>${money(h.amount)}</b><span>всего</span></div><div><b>${h.upcoming}</b><span>будущих</span></div></div><div class="muted small">Квартиры: ${esc(h.apartments.join(", "))}${h.first ? " · с " + esc(dShort(h.first)) : ""}</div>` : `<div class="muted small">Истории нет${b.phone ? "" : " — у брони нет телефона"}</div>`}
          <label class="lbl">Особенности гостя (видны в чате и в карточке)</label>
          <textarea class="field" id="bk-notes" rows="3" ${b.client ? "" : "disabled"}>${esc(b.client ? b.client.notes || "" : "")}</textarea>
          ${b.client ? "" : `<div class="muted small" style="margin-top:4px">Нет телефона — заметки доступны после привязки чата</div>`}
          <div style="margin-top:6px"><button class="btn sm" id="bk-notes-save" ${b.client ? "" : `disabled title="Нет карточки гостя — привяжите чат"`}>Сохранить</button> <button class="btn sm" id="bk-edit">Изменить бронь</button> ${b.deal ? `<button class="btn sm" data-dealopen="${b.deal.id}">Сделка: ${esc(b.deal.title)}</button>` : `<button class="btn sm" id="bk-deal">+ Сделка</button>`}</div>
          <div class="muted small" style="margin-top:4px">«Изменить бронь» — гость, телефон, сумма, даты, время, заметка уходят в RealtyCalendar. Особенности гостя и свои поля хранятся только в CRM.</div>
        </div>
        <div>
          <div class="card__title">Чаты по этой брони</div>
          <div id="bk-chats">${b.chats.length ? b.chats.map(chatPill).join("") : `<div class="muted small">Чатов нет${b.phone ? "" : " — у брони нет телефона"}</div>`}</div>
          ${cands.length ? `<div class="muted small" style="margin-top:8px;font-weight:600">Похожие чаты по имени</div>${cands.map(candRow).join("")}` : ""}
          <div style="display:flex;gap:6px;margin-top:6px"><input class="field" id="bk-find" placeholder="Привязать чат: имя или номер" /><button class="btn sm" id="bk-find-go">Найти</button></div>
          <div id="bk-found"></div>
          ${b.phone ? `<div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap"><button class="btn sm" id="bk-wa"><i class="ch wa"></i> Написать в WhatsApp</button><button class="btn sm" id="bk-tg"><i class="ch tg"></i> Написать в Telegram</button>${b.client && b.client.email ? `<button class="btn sm" id="bk-mail" ${S.features.smtp === false ? `disabled title="SMTP не настроен — Интеграции"` : ""}>✉ Email</button>` : ""}</div>` : ""}
          <div style="margin-top:10px"><button class="btn primary sm" id="bk-senddocs" ${(b.chats || []).length || cands.length ? "" : "disabled title=\"Сначала привяжите чат гостя\""}>📄 Отправить документы в чат</button> <span class="muted small">квитанция, подтверждение, счёт — PDF в WhatsApp / Telegram гостя</span></div>
          <div class="card__title" style="margin-top:14px">Написать гостю</div>
          ${b.chats.length ? `<select class="field" id="bk-to">${b.chats.map((c) => `<option value="${c.id}">${esc(c.channel_name)} · ${esc(c.title)}</option>`).join("")}</select>
          <textarea class="field" id="bk-msg" rows="3" placeholder="Текст (переменные {имя} {объект} {заезд время} {выезд время} подставятся)" style="margin-top:6px"></textarea>
          <div style="display:flex;gap:6px;margin-top:6px;align-items:center"><select class="field" id="bk-tpl" style="width:auto"><option value="">Шаблон…</option></select><span style="flex:1"></span><button class="btn primary sm" id="bk-send">Отправить</button></div>` : `<div class="muted small">Привяжите чат, чтобы написать гостю</div>`}
          ${b.auto_log.length ? `<div class="card__title" style="margin-top:14px">Автосообщения</div>${b.auto_log.map((l) => `<div class="small"><span class="${l.status === "sent" ? "ok" : l.status === "failed" ? "bad" : "muted"}">${l.status === "sent" ? "✓" : l.status === "failed" ? "✕" : "–"}</span> ${esc(l.rule_name)} · ${esc(dtShort(l.at))}${l.error ? ` <span class="muted">${esc(l.error)}</span>` : ""}</div>`).join("")}` : ""}
        </div>
      </div>
      <details class="bk-sec" ${phone ? "" : "open"}><summary>Задачи по брони</summary><div class="bk-tasks" id="bk-tasks"></div></details>
      <details class="bk-sec" ${phone ? "" : "open"}><summary>Документы</summary><div class="bk-tasks" id="bk-docs"></div></details>
      <div class="row-actions"><button class="btn primary" data-close>Закрыть</button></div>`, true);
    renderBookingTasks(b);
    renderBookingDocs(b);
    const fillVars = (t) => C.fillVars(t, { name: b.guest, apartment: b.apartment, checkin: b.checkin, checkout: b.checkout, arrival_time: b.arrival_time,
      departure_time: b.departure_time, nights: b.nights, amount: b.amount, debt: b.debt, paid: b.paid, phone: b.phone, times: S.times });
    if ($("bk-tpl")) {
      get("/commands").then((list) => { if (!$("bk-tpl")) return; $("bk-tpl").innerHTML += list.map((t) => `<option value="${t.id}">${esc(t.command ? "/" + t.command + " " : "")}${esc(t.title)}</option>`).join(""); $("bk-tpl").dataset.list = JSON.stringify(list); }).catch(() => {});
      $("bk-tpl").addEventListener("change", (e) => { const t = JSON.parse(e.target.dataset.list || "[]").find((x) => String(x.id) === e.target.value); if (t) $("bk-msg").value = fillVars(t.text); });
      $("bk-send").addEventListener("click", (e) => {
        const to = $("bk-to").value, text = $("bk-msg").value.trim();
        if (!to) { toast("Привяжите чат"); return; } if (!text) { toast("Введите текст"); return; }
        busy(e.currentTarget, async () => { await api(`/../inbox/chats/${to}/send`, { method: "POST", json: { text } }); toast("Отправлено"); $("bk-msg").value = ""; });
      });
    }
    $("bk-notes-save").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await put(`/clients/${b.client.id}`, { name: b.client.name, phone: b.client.phone, email: b.client.email, source: b.client.source, fields: b.client.fields, notes: $("bk-notes").value, booking_id: b.id }); toast(r.rc_push ? "Сохранено · уходит в примечание брони в RealtyCalendar" : "Сохранено"); }));
    $("bk-edit").addEventListener("click", () => bookingForm(b));
    const bd = $("bk-deal"); if (bd) bd.addEventListener("click", (e) => busy(e.currentTarget, async () => { await loadPipelines(); const d = await post(`/bookings/${id}/deal`); openDeal(d.id); }));
    const wa = $("bk-wa"); if (wa) wa.addEventListener("click", async () => { if (!b.client) { toast("У брони нет карточки гостя"); return; } await openClientChat(b.client.id, "wa"); });
    const tg = $("bk-tg"); if (tg) tg.addEventListener("click", async () => { if (!b.client) { toast("У брони нет карточки гостя"); return; } await openClientChat(b.client.id, "tg"); });
    const sd = $("bk-senddocs"); if (sd) sd.addEventListener("click", () => docsToChatForm(b, [...(b.chats || []), ...cands.filter((c) => !(b.chats || []).some((x) => x.id === c.id)).map((c) => Object.assign({}, c, { pinned: false }))]));
    const bm = $("bk-mail"); if (bm) bm.addEventListener("click", () => emailForm({ to: b.client.email, booking_id: b.id, client_id: b.client.id, subject: `Nova Home · ${b.apartment} · ${dShort(b.checkin)}–${dShort(b.checkout)}`, text: "", after: () => openBooking(id) }));
    const find = () => {
      const q = $("bk-find").value.trim(); if (!q) return;
      busy($("bk-find-go"), async () => {
        const list = await get(`/chats/search?q=${encodeURIComponent(q)}`);
        $("bk-found").innerHTML = list.length ? list.filter((c) => !b.chats.some((x) => x.id === c.id)).map(candRow).join("") || `<div class="muted small">Все найденные уже привязаны</div>` : `<div class="muted small">Не найдено</div>`;
      });
    };
    $("bk-find-go").addEventListener("click", find);
    $("bk-find").addEventListener("keydown", (e) => { if (e.key === "Enter") find(); });
    // one handler per open (assignment, not addEventListener): re-opening the card
    // used to stack handlers, so one click linked the chat N times and the card flickered
    $("modal-card").onclick = (e) => {
      const pin = e.target.closest("[data-pin]"); if (pin) { busy(pin, async () => { await post(`/bookings/${id}/chats`, { chat_id: parseInt(pin.dataset.pin, 10) }); toast("Чат закреплён"); openBooking(id); }); return; }
      const un = e.target.closest("[data-unlink]"); if (un) { busy(un, async () => { await del(`/bookings/${id}/chats/${un.dataset.unlink}`); openBooking(id); }); return; }
      const dl = e.target.closest("[data-dealopen]"); if (dl) openDeal(parseInt(dl.dataset.dealopen, 10));
    };
  }

  // «Отправить документы в чат»: choose the chat (pinned first), the documents and the language; PDFs go into the chat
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
  function docsToChatForm(b, chats) {
    const auto = /[a-z]/i.test(b.guest || "") && !/[а-яё]/i.test(b.guest || "") ? "en" : "ru";
    const opts = chats.map((c) => `<option value="${c.id}">${esc(c.channel_name || c.channel)} · ${esc(c.title)}${c.pinned ? "" : " (найден автоматически — будет закреплён)"}</option>`).join("");
    const DL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
    const row = (k, title, note, on) => `<div class="docrow"><label><input type="checkbox" value="${k}" ${on ? "checked" : ""} /><span><b>${title}</b>${note ? `<small>${note}</small>` : ""}</span></label><button class="btn sm" data-dl="${k}" title="Скачать PDF">${DL} PDF</button></div>`;
    modal(`<h2>Документы</h2><p class="muted small">${esc(b.apartment)} · ${esc(dShort(b.checkin))}–${esc(dShort(b.checkout))} · ${esc(b.guest || "гость")}</p>
      <div class="docrows">${row("receipt", "Квитанция об оплате", "на оплаченную сумму", true)}${row("confirmation", "Подтверждение брони", "", true)}${row("invoice", "Счёт на оплату", "на остаток", false)}</div>
      <div style="display:flex;gap:10px;align-items:center;margin-top:12px"><span class="muted small">Язык:</span><div class="seg sm" id="sd-lang"><button data-l="auto" class="is-on">Авто (${auto.toUpperCase()})</button><button data-l="ru">RU</button><button data-l="en">EN</button></div></div>
      ${chats.length ? `<label class="lbl" style="margin-top:12px">Отправить в чат</label><select class="field" id="sd-chat">${opts}</select>` : `<p class="muted small" style="margin-top:12px">Чат гостя не привязан — документы можно скачать и отправить вручную.</p>`}
      <div class="row-actions docs-actions"><button class="btn" data-close>Закрыть</button><button class="btn" id="sd-dl">${DL} Скачать PDF</button>${chats.length ? `<button class="btn primary" id="sd-go">Отправить в чат</button>` : ""}</div>`);
    let lang = "auto";
    const L = () => (lang === "auto" ? auto : lang);
    const kindsChecked = () => Array.from($("modal-card").querySelectorAll("input[type=checkbox]:checked")).map((x) => x.value);
    $("sd-lang").addEventListener("click", (e) => { const t = e.target.closest("[data-l]"); if (!t) return; lang = t.dataset.l; $("sd-lang").querySelectorAll("button").forEach((x) => x.classList.toggle("is-on", x === t)); });
    $("modal-card").querySelectorAll("[data-dl]").forEach((btn) => btn.addEventListener("click", (e) => busy(e.currentTarget, async () => { await downloadDoc(b.id, btn.dataset.dl, L()); toast("PDF скачивается"); })));
    $("sd-dl").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const kinds = kindsChecked();
      if (!kinds.length) { toast("Отметьте документы"); return; }
      for (const k of kinds) { await downloadDoc(b.id, k, L()); await new Promise((r) => setTimeout(r, 600)); }
      toast(kinds.length > 1 ? `Скачивается ${kinds.length} PDF` : "PDF скачивается");
    }));
    if ($("sd-go")) $("sd-go").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const kinds = kindsChecked();
      if (!kinds.length) { toast("Выберите хотя бы один документ"); return; }
      const r = await post(`/bookings/${b.id}/documents/send`, { chat_id: parseInt(val("sd-chat"), 10), kinds, lang: lang === "auto" ? null : lang });
      closeModal();
      toast(r.sent.length ? `Отправлено в ${r.chat}: ${r.sent.map((x) => x.title).join(", ")}` + (r.errors.length ? ` · не ушло: ${r.errors.join("; ")}` : "") : (r.errors.join("; ") || "Не отправлено"));
    }));
  }
  // «Документы»: invoice / receipt / confirmation PDFs made from the booking, sent by email
  const DOC_KINDS = [["invoice", "Счёт"], ["receipt", "Квитанция"], ["confirmation", "Подтверждение"]];
  async function renderBookingDocs(b) {
    const box = $("bk-docs"); if (!box) return;
    let list = [];
    try { list = await get(`/bookings/${b.id}/documents`); } catch (e) { list = []; }
    const lang = S.cache.docLang || (/[a-z]/i.test(b.guest || "") && !/[а-я]/i.test(b.guest || "") ? "en" : "ru");
    S.cache.docLang = lang;
    const sum = box.parentElement && box.parentElement.tagName === "DETAILS" ? box.parentElement.querySelector("summary") : null;
    const title = `Документы ${list.length ? `<span class="tag">${list.length}</span>` : ""}`;
    if (sum) sum.innerHTML = title;
    const noSmtp = S.features.smtp === false ? `disabled title="SMTP не настроен — Интеграции"` : "";
    box.innerHTML = `<div class="bk-tasks__head">${sum ? "<span></span>" : `<div class="card__title" style="margin:0">${title}</div>`}
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><div class="seg sm"><button data-dlang="ru" class="${lang === "ru" ? "is-on" : ""}">RU</button><button data-dlang="en" class="${lang === "en" ? "is-on" : ""}">EN</button></div>${DOC_KINDS.map(([k, n]) => `<button class="btn sm" data-dmake="${k}">+ ${n}</button>`).join("")}</div></div>
      ${list.length ? list.map((d) => `<div class="doc-row"><a href="${d.url}" target="_blank">📄 <b>${esc(d.title)}</b> ${esc(d.number)}</a><span class="muted small">${money(d.amount)} · ${esc(dtShort(d.created_at))} · ${esc((d.lang || "ru").toUpperCase())}</span><span style="flex:1"></span><a class="btn sm" href="${d.url}" download="${esc(d.number)}.pdf">PDF</a><button class="btn sm" data-dmail="${d.id}" ${noSmtp}>✉ Email</button><button class="task__del" data-ddel="${d.id}" title="Удалить">✕</button></div>`).join("")
        : `<div class="muted small">Счёт на оплату, квитанция об оплате или подтверждение брони — одной кнопкой, PDF с реквизитами компании (Интеграции → Реквизиты). Отправляются гостю на email прямо отсюда.</div>`}`;
    box.onclick = (e) => {
      const dl = e.target.closest("[data-dlang]"); if (dl) { S.cache.docLang = dl.dataset.dlang; renderBookingDocs(b); return; }
      const mk = e.target.closest("[data-dmake]"); if (mk) { busy(mk, async () => { const d = await post(`/bookings/${b.id}/documents`, { kind: mk.dataset.dmake, lang: S.cache.docLang }); toast(`Создан: ${d.title} ${d.number}`); window.open(d.url, "_blank"); }).then(() => renderBookingDocs(b)); return; }
      const dd = e.target.closest("[data-ddel]"); if (dd) { if (confirm("Удалить документ?")) busy(dd, async () => { await del(`/documents/${dd.dataset.ddel}`); }).then(() => renderBookingDocs(b)); return; }
      const dm = e.target.closest("[data-dmail]"); if (dm) { const d = list.find((x) => x.id === parseInt(dm.dataset.dmail, 10)); emailForm({ to: (b.client && b.client.email) || d.data.email || "", booking_id: b.id, client_id: b.client ? b.client.id : null, doc: d, subject: `${d.title} ${d.number} · Nova Home`, text: `${(b.guest || "").split(" ")[0] ? (b.guest || "").split(" ")[0] + ", " : ""}${d.lang === "en" ? "hello!\n\nPlease find attached: " : "здравствуйте!\n\nВо вложении: "}${d.title} ${d.number}.\n${b.apartment} · ${dShort(b.checkin)} – ${dShort(b.checkout)}\n\n${d.lang === "en" ? "Best regards,\nNova Home" : "С уважением,\nNova Home"}`, after: () => openBooking(b.id) }); }
    };
  }

  // ---- «приедет в …» from the dashboard / booking card ---------------------------------
  function etaModal(bid, eta, note) {
    const presets = ["12:00", "14:00", "15:00", "16:00", "18:00", "20:00", "22:00", "00:00"];
    modal(`<h3>Во сколько приедет гость</h3><div class="muted small">Пометка для утреннего списка горничным; в календарь не пишется.</div>
      <div class="presets">${presets.map((t) => `<button class="btn sm ${eta === t ? "primary" : ""}" data-eta="${t}">${t}</button>`).join("")}</div>
      <div class="form-row"><div><label class="lbl">Точное время</label><input class="field" id="eta-time" type="time" value="${esc(eta && /^\d\d:\d\d$/.test(eta) ? eta : "")}" /></div><div><label class="lbl">Комментарий</label><input class="field" id="eta-note" value="${esc(note || "")}" placeholder="поезд из Бухары, рейс 19:40…" maxlength="120" /></div></div>
      <div class="row-actions"><button class="btn primary" id="eta-save">Сохранить</button><button class="btn" id="eta-clear">Убрать</button><button class="btn link" data-close>Отмена</button></div>`);
    let saving = false; // one tap — one save, whichever of the buttons was pressed
    const save = (btn, t, n) => { if (saving) return; saving = true; busy(btn, async () => { await post(`/bookings/${bid}/eta`, { eta: t, note: n }); closeModal(); toast(t ? `Приедет в ${t}` : "Пометка убрана"); navigate(); }).then(() => { saving = false; }); };
    $("modal-card").onclick = (e) => {
      const pr = e.target.closest("[data-eta]");
      if (pr) save(pr, pr.dataset.eta, val("eta-note"));
      else if (e.target.id === "eta-save") save(e.target, val("eta-time"), val("eta-note"));
      else if (e.target.id === "eta-clear") save(e.target, "", "");
    };
  }

  // «Задачи по брони»: the island inside the booking card — checklist + own tasks
  function renderBookingTasks(b) {
    const box = $("bk-tasks"); if (!box) return;
    const list = b.tasks || [];
    const now = nowLocal();
    const open = list.filter((t) => t.status === "open"), done = list.filter((t) => t.status === "done");
    const late = open.filter((t) => t.due && t.due < now).length;
    const noChat = !(b.chats || []).length; // «Отправить сейчас» needs a chat to send to
    const row = (t) => `<div class="task ${t.status}"><input type="checkbox" ${t.status === "done" ? "checked" : ""} data-tdone="${t.id}" />
      <div class="task__body"><div class="task__title">${t.is_message ? '<span class="tag blue" title="Сообщение: CRM отправит гостю сама в назначенное время">✉ авто</span> ' : ""}${esc(t.title)}${t.is_message && t.status === "open" ? ` <button class="btn sm" data-tsend="${t.id}" ${noChat ? `disabled title="Нет чата с гостем"` : ""}>Отправить сейчас</button>` : ""}</div>${t.is_message ? `<div class="task__msg">${esc(t.auto_text)}</div>` : ""}${t.auto_status && t.status === "open" ? `<div class="small bad">${esc(t.auto_status.replace(/^(skipped|failed):/, "не отправлено: "))}</div>` : ""}<div class="task__meta">${t.due ? `<span class="${t.status === "open" && t.due < now ? "late" : ""}">${esc(dtShort(t.due))}</span>` : ""}<span>${esc(t.assignee_name || "—")}</span>${t.status === "done" && t.done_at ? `<span class="muted">✓ ${esc(dtShort(t.done_at))}</span>` : ""}</div></div>
      <button class="task__del" data-tedit="${t.id}" title="Изменить">✎</button><button class="task__del" data-tdel="${t.id}" title="Удалить">✕</button></div>`;
    const sum = box.parentElement && box.parentElement.tagName === "DETAILS" ? box.parentElement.querySelector("summary") : null;
    const title = `Задачи по брони ${list.length ? `<span class="tag ${late ? "red" : open.length ? "blue" : "green"}">${done.length}/${list.length}${late ? " · просрочено " + late : ""}</span>` : ""}`;
    if (sum) sum.innerHTML = title;
    box.innerHTML = `<div class="bk-tasks__head">${sum ? "<span></span>" : `<div class="card__title" style="margin:0">${title}</div>`}
        <div class="bk-tasks__prog"><div class="prog"><i style="width:${list.length ? Math.round(100 * done.length / list.length) : 0}%"></i></div><button class="btn sm" id="bkt-checklist" title="Создать задачи по шаблону (Интеграции → Чек-лист брони)">${b.checklist_done ? "Дополнить чек-лист" : "✚ Чек-лист"}</button></div></div>
      <div class="bk-tasks__list">${open.map(row).join("")}${done.length ? `<details ${open.length ? "" : "open"}><summary class="muted small">Выполнено · ${done.length}</summary>${done.map(row).join("")}</details>` : ""}${list.length ? "" : `<div class="muted small">Пока нет задач. Нажмите «Чек-лист», чтобы создать стандартный список по этой брони, или добавьте свою.</div>`}</div>
      <div class="bk-tasks__add"><input class="field" id="bkt-title" placeholder="Своя задача по этой брони, например «Докупить полотенца»" /><input class="field" id="bkt-due" type="datetime-local" value="${esc((b.checkin || todayIso()) + "T10:00")}" /><select class="field" id="bkt-who">${userOptions(S.me.id)}</select><button class="btn sm" id="bkt-add">Добавить</button></div>`;
    const reload = async () => { try { b.tasks = await get(`/bookings/${b.id}/tasks`); } catch (err) { toast(err.message); } renderBookingTasks(b); };
    const add = () => {
      const title = $("bkt-title").value.trim(); if (!title) { toast("Введите текст задачи"); return; }
      busy($("bkt-add"), async () => { await post("/tasks", { title, due: $("bkt-due").value || null, assignee_uid: parseInt($("bkt-who").value, 10), booking_id: b.id }); toast("Задача добавлена"); reload(); });
    };
    $("bkt-add").addEventListener("click", add);
    $("bkt-title").addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
    $("bkt-checklist").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await post(`/bookings/${b.id}/checklist`, {}); toast(r.created ? `Создано задач: ${r.created}` : "Все задачи чек-листа уже есть"); b.checklist_done = true; await reload(); }));
    box.onclick = async (e) => {
      const ts = e.target.closest("[data-tsend]"); if (ts) { busy(ts, async () => { const r = await post(`/tasks/${ts.dataset.tsend}/send`); toast(r.status === "sent" ? `Отправлено: ${r.chat}` : `Не отправлено: ${r.error}`); }).then(reload); return; }
      const dn = e.target.closest("[data-tdone]"); if (dn) { try { await patch(`/tasks/${dn.dataset.tdone}`, { status: dn.checked ? "done" : "open" }); } catch (err) { toast(err.message); } reload(); return; }
      const dl = e.target.closest("[data-tdel]"); if (dl) { if (confirm("Удалить задачу?")) busy(dl, async () => { await del(`/tasks/${dl.dataset.tdel}`); }).then(reload); return; }
      const ed = e.target.closest("[data-tedit]"); if (ed) { const t = list.find((x) => x.id === parseInt(ed.dataset.tedit, 10)); if (t) taskForm(t, () => openBooking(b.id)); }
    };
  }

  function bookingForm(b) {
    modal(`<h2>Изменить бронь · ${esc(b.apartment)}</h2>
      <p class="muted small">Изменения отправляются в RealtyCalendar и после подтверждения появляются везде: в CRM, дашборде и у горничных.</p>
      <div class="form-row"><div><label class="lbl">Гость</label><input class="field" id="be-guest" value="${esc(b.guest || "")}" /></div>
        <div><label class="lbl">Телефон</label><input class="field" id="be-phone" type="tel" value="${b.phone ? "+" + esc(b.phone) : ""}" /></div></div>
      <div class="form-row c3"><div><label class="lbl">Заезд</label><input class="field" id="be-in" type="date" value="${esc(b.checkin)}" /></div>
        <div><label class="lbl">Выезд</label><input class="field" id="be-out" type="date" value="${esc(b.checkout)}" /></div>
        <div><label class="lbl">Сумма, $</label><input class="field" id="be-amt" type="number" step="any" value="${esc(b.amount ?? "")}" /></div></div>
      <div class="form-row"><div><label class="lbl">Статус оплаты (как в календаре)</label><select class="field" id="be-status">${[["booked", "Бронь, не оплачена"], ["prepaid", "Предоплата внесена"], ["paid", "Оплачено"], ["confirmed", "Подтверждена"], ["not_confirmed", "Не подтверждена"]].map(([k, v]) => `<option value="${k}" ${b.status === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
        <div><label class="lbl">Предоплата, $</label><input class="field" id="be-prep" type="number" step="any" value="${esc(b.prepayment ?? "")}" /></div></div>
      <div class="form-row"><div><label class="lbl">Время заезда</label><input class="field" id="be-at" value="${esc(b.arrival_time || "")}" placeholder="${esc(S.times[0])}" /></div>
        <div><label class="lbl">Время выезда</label><input class="field" id="be-dt" value="${esc(b.departure_time || "")}" placeholder="${esc(S.times[1])}" /></div></div>
      <label class="lbl">Заметка брони (видна в RealtyCalendar)</label><textarea class="field" id="be-notes" rows="3">${esc(b.notes || "")}</textarea>
      <div class="row-actions"><button class="btn" data-close>Отмена</button><button class="btn primary" id="be-go">Сохранить в календарь</button></div>`);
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
    const group = (t, l) => l.length ? `<section class="rg-sec"><h2>${t}</h2><div class="rg-list">${l.map(regCard).join("")}</div></section>` : "";
    const tabs = [["", "Сегодня", chk.length + ask.length + now.length], ["soon", "Скоро", soon.length], ["done", "Готово", done.length + none.length]];
    const body = tab === "soon" ? group("Ближайшие заезды", soon) || `<div class="card empty">В ближайшие дни заездов нет.</div>`
      : tab === "done" ? group("Оформлены", done) + group("Регистрация не нужна", none) || `<div class="card empty">Пока никого.</div>`
        : group("Прислал гость, проверьте", chk) + group("Нужен паспорт", ask) + byOwner.map(([o, l]) => group(o ? `<span>Войти ключом</span> ${esc(o.name)}${regKey(o)}` : "Не указан владелец квартиры", l)).join("") || `<div class="card empty">На сегодня все гости оформлены.</div>`;
    $("main").innerHTML = `<div class="rg">
      <div class="rg-top"><h1>Регистрация</h1><button class="btn" id="rg-ext">Расширение для Chrome</button>${admin ? `<button class="btn" id="rg-setup">Квартиры и владельцы</button>` : ""}</div>
      <div class="rg-tabs">${tabs.map(([k, t, n]) => `<a href="#reg${k ? "/" + k : ""}" class="${tab === k ? "is-on" : ""}">${t}${n ? `<b>${n}</b>` : ""}</a>`).join("")}</div>
      ${admin && noOwner && !tab ? `<button class="rg-warn" id="rg-setup2">Укажите владельцев квартир <span>осталось ${noOwner}</span></button>` : ""}
      ${body}
    </div>`;
    onMain(regClick);
    $("main").querySelectorAll("[data-photo]").forEach((i) => { i.onchange = () => regPhoto(+i.dataset.photo, i); });
  };
  function regKey(o) {
    if (!o.key_until) return "";
    const n = Math.round((new Date(o.key_until + "T00:00") - new Date(todayIso() + "T00:00")) / 86400000);
    return n > 30 ? "" : `<em>${n < 0 ? "ключ просрочен" : "ключ до " + dShort(o.key_until)}</em>`;
  }
  const regCountry = (c) => { try { return new Intl.DisplayNames(["ru"], { type: "region" }).of(S.reg.iso[c]) || c; } catch (e) { return c || ""; } };
  function regCard(x) {
    const people = x.guests, over = x.over > 0, seats = x.taken + x.people;
    let st;
    if (x.stage === "none") st = `<span class="badge b-grey">не нужна</span>`;
    else if (x.short) st = `<span class="badge b-red">регистрация до ${dShort(x.reg_until)}</span>`;
    else if (x.stage === "done") st = `<span class="badge b-green">оформлен до ${dShort(x.reg_until)}</span>`;
    else if (x.stage === "check") st = `<span class="badge b-orange">не проверен</span>`;
    else if (!x.arrived) st = `<span class="badge ${x.stage === "ready" ? "b-green" : "b-grey"}">${x.stage === "ready" ? "паспорт есть" : "заезд " + dShort(x.checkin)}</span>`;
    else st = x.gap ? `<span class="badge b-red">без регистрации ${plural(x.gap, "ночь", "ночи", "ночей")}</span>` : `<span class="badge b-orange">заезд сегодня</span>`;
    const note = x.short ? "бронь продлена" : x.stage === "ready" && x.arrived ? `${x.gap ? "с сегодня " : ""}${x.days} дн.` : x.stage === "wait" && x.sent_at ? "Ссылка отправлена" : "";
    const seat = x.stage === "none" ? "" : people.length || x.taken ? `${seats} из ${x.limit} чел.` : `до ${x.limit} чел.`;
    return `<article class="rg-card ${over ? "is-over" : ""}">
      <div class="rg-h"><b>${esc(x.apartment)}</b>${st}<button class="rg-dots" data-more="${x.id}" aria-label="Действия, ${esc(x.apartment)}"><svg><use href="#i-more"/></svg></button></div>
      <div class="rg-sub"><span>${esc(x.guest)}</span><span class="${over ? "bad" : ""}">${seat}</span></div>
      <div class="rg-sub"><span>${dShort(x.checkin)} – ${dShort(x.checkout)}</span><span>${note}</span></div>
      ${over ? `<div class="rg-over">Больше ${x.limit} чел. здесь не оформить. Лишних: ${x.over}</div>` : ""}
      ${people.length ? `<div class="rg-people">${people.map((g) => `<button data-guest="${g.id}"><i class="${g.status === "done" ? "ok" : g.over ? "no" : ""}">${g.status === "done" ? "✓" : g.over ? "!" : ""}</i><b>${esc(g.name || "Гость")}</b><small>${g.kind === "child" ? "ребёнок" : esc(regCountry(g.citizenship))}</small></button>`).join("")}</div>` : ""}
      ${x.stage === "wait" ? `<div class="rg-act">${regCam(x.id, "Снять паспорт", "btn primary")}${regUp(x.id, "Загрузить паспорт", "btn")}</div>` : x.stage === "check" ? `<div class="rg-act"><button class="btn primary" data-guest="${people.find((g) => g.status === "check").id}">Проверить паспорт</button></div>` : ""}
    </article>`;
  }
  // phone: camera at once + an old photo or scan from the device; a computer has only the second one (crm.css hides .rg-cam)
  const regUp = (bid, text, cls) => `<label class="rg-up ${cls}">${text}<input type="file" accept="image/*,.heic,.heif,application/pdf" data-photo="${bid}" hidden></label>`;
  const regCam = (bid, text, cls) => `<label class="rg-cam ${cls}">${text}<input type="file" accept="image/*" capture="environment" data-photo="${bid}" hidden></label>`;
  function regClick(e) {
    const b = e.target.closest("button"); if (!b) return;
    if (b.id === "rg-setup" || b.id === "rg-setup2") return regSetup();
    if (b.id === "rg-ext") return regExt();
    if (b.dataset.guest) return busy(b, () => regGuest(+b.dataset.guest));
    if (b.dataset.more) return regMore(S.reg.items.find((x) => x.id === +b.dataset.more));
  }
  async function regAsk(bid) {
    const d = await post(`/mehmon/${bid}/invite`);
    let chat = d.chats[0] && d.chats[0].id;
    modal(`<h2>Запросить паспорт</h2><p class="muted" style="margin:4px 0 12px">Гость откроет ссылку на телефоне, сфотографирует паспорт и проверит данные.</p>
      ${d.chats.length > 1 ? `<div class="rg-chats">${d.chats.map((c, i) => `<label><input type="radio" name="rg-c" value="${c.id}" ${i ? "" : "checked"}/> ${esc(c.title || "Чат")} · ${esc(c.channel_name || c.channel)}</label>`).join("")}</div>` : d.chats.length ? `<p style="margin-bottom:8px">Чат: <b>${esc(d.chats[0].title || "Гость")}</b> · ${esc(d.chats[0].channel_name || d.chats[0].channel)}</p>` : `<div class="rg-over">К брони не привязан чат. Скопируйте текст и отправьте гостю сами.</div>`}
      <div class="rg-lang"><button data-l="ru" class="${d.lang === "ru" ? "is-on" : ""}">Русский</button><button data-l="en" class="${d.lang === "ru" ? "" : "is-on"}">English</button></div>
      <textarea class="field" id="rg-text" rows="7" aria-label="Текст сообщения">${esc(d.texts[d.lang] || d.texts.en)}</textarea>
      <div class="row-actions"><button class="btn" data-close>Закрыть</button><button class="btn ${chat ? "" : "primary"}" id="rg-copy">Скопировать</button>${chat ? `<button class="btn primary" id="rg-send">Отправить</button>` : ""}</div>`);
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
    modal(`<h2>Читаем паспорт…</h2><div class="rg-photo"><img src="${url}" alt="" id="rg-prev"></div><p class="muted" style="margin-top:12px">Обычно это несколько секунд.</p>`);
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
    modal(`<h2>Паспорт сохранён</h2><p class="muted" style="margin-top:4px">${esc(x.apartment)}: ${x.taken + x.people} из ${x.limit} чел.</p>
      ${x.over ? `<div class="rg-over">Больше ${x.limit} чел. здесь не оформить. Лишних: ${x.over}</div>` : ""}
      <div class="rg-menu">${regCam(bid, "Снять ещё один паспорт", "")}${regUp(bid, "Загрузить ещё один паспорт", "")}<button data-kid>Ребёнок без паспорта</button></div>
      <div class="row-actions"><button class="btn primary" data-close>Готово</button></div>`);
    regBind();
    $("modal-card").onclick = (e) => { if (e.target.closest("[data-kid]")) regForm(bid, { kind: "child", warn: {} }); };
  }
  function regMore(x) {
    const row = (m, t) => `<button data-m="${m}">${t}</button>`;
    modal(`<h2>${esc(x.apartment)}</h2><p class="muted">${esc(x.guest)}</p>
      <div class="rg-menu">${regCam(x.id, "Снять паспорт", "")}${regUp(x.id, "Загрузить паспорт", "")}${row("hand", "Вписать данные")}${row("child", "Ребёнок без паспорта")}${S.reg.guest_link ? row("ask", "Ссылка для гостя (тест)") : ""}</div>
      <div class="rg-menu">${row("booking", "Открыть бронь")}${x.stage === "none" ? row("need", "Регистрация нужна") : row("none", "Регистрация не нужна")}</div>
      <div class="row-actions"><button class="btn" data-close>Закрыть</button></div>`);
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
    const f = (k, t, v, extra) => g.short && !w[k] ? `<div class="rg-row"><span>${t}</span><b>${esc(v || "—")}</b><input type="hidden" id="rf-${k}" value="${esc(v || "")}"></div>` : `<div class="${w[k] ? "rg-look" : ""}"><label class="lbl" for="rf-${k}">${t}</label><input class="field" id="rf-${k}" value="${esc(v || "")}" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next" ${extra || 'inputmode="email" autocapitalize="characters"'} ${/^(birth|issued|expiry)$/.test(k) ? "data-dmy" : ""} ${ro ? "disabled" : ""}>${w[k] ? `<small>${esc(w[k])}</small>` : ""}</div>`;
    const cs = Object.keys(S.reg.iso).map((c) => [c, regCountry(c)]).sort((a, b) => a[1].localeCompare(b[1], "ru"));
    modal(`<h2>${child ? "Ребёнок" : ro ? "Гость оформлен" : g.short ? "Сверьте с паспортом" : "Паспорт гостя"}</h2>
      ${g.has_photo ? `<a class="rg-photo" href="${API}/mehmon/guests/${g.id}/photo" target="_blank" rel="noopener"><img src="${API}/mehmon/guests/${g.id}/photo" alt="Фото паспорта"></a>` : ""}
      ${g.note ? `<p class="rg-note">${esc(g.note)}</p>` : ""}
      <div class="rg-form ${g.short ? "is-short" : ""}">${f("surname", "Фамилия", g.surname)}${f("given", "Имя", g.given)}${f("birth", "Дата рождения", dmy(g.birth), 'inputmode="numeric" placeholder="ДД.ММ.ГГГГ"')}
        ${g.short && !w.sex ? f("sex", "Пол", g.sex).replace(`<b>${g.sex}</b>`, `<b>${g.sex === "M" ? "Мужской" : "Женский"}</b>`) : `<div><label class="lbl" for="rf-sex">Пол</label><select class="field" id="rf-sex" ${ro ? "disabled" : ""}><option value="">Выберите</option><option value="M" ${g.sex === "M" ? "selected" : ""}>Мужской</option><option value="F" ${g.sex === "F" ? "selected" : ""}>Женский</option></select></div>`}
        ${child ? f("patronymic", "Отчество", g.patronymic) : `${g.short && !w.citizenship ? `<div class="rg-row"><span>Гражданство</span><b>${esc(regCountry(g.citizenship))}</b><input type="hidden" id="rf-citizenship" value="${esc(g.citizenship)}"></div>` : `<div><label class="lbl" for="rf-citizenship">Гражданство</label><select class="field" id="rf-citizenship" ${ro ? "disabled" : ""}><option value="">Выберите</option>${cs.map(([c, n]) => `<option value="${c}" ${c === g.citizenship ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>`}
        ${f("number", "Серия и номер", g.number)}${f("issued", "Дата выдачи", dmy(g.issued), 'inputmode="numeric" placeholder="ДД.ММ.ГГГГ"')}${f("expiry", "Действует до", dmy(g.expiry), 'inputmode="numeric" placeholder="ДД.ММ.ГГГГ"')}${g.short ? "" : f("patronymic", "Отчество", g.patronymic)}`}</div>
      ${ro ? `<p class="muted" style="margin-top:12px">Оформлен ${g.reg_from ? "с " + dLong(g.reg_from) : ""}${g.reg_until ? " по " + dLong(g.reg_until) : ""}${g.listok ? ", листок " + esc(g.listok) : ""}. ${esc(g.done_by || "")}</p>` : ""}
      ${g.id && g.status === "ready" ? `<div class="rg-pair"><button id="rf-done">Уже оформлен</button><button class="bad" id="rf-del">Удалить</button></div>` : g.status === "check" ? `<div class="rg-pair one"><button class="bad" id="rf-del">Удалить</button></div>` : draft ? `<div class="rg-pair ${g.short ? "" : "one"}">${g.short ? `<button id="rf-edit">Исправить</button>` : ""}${regUp(bid, "Другое фото", "")}</div>` : ""}
      <div class="row-actions"><button class="btn" data-close>Закрыть</button>${ro ? `<button class="btn" id="rf-undo">Снять отметку</button>` : `<button class="btn primary" id="rf-save">${g.short || g.status === "check" ? "Всё верно" : "Сохранить"}</button>`}</div>`, true);
    const fin = () => { closeModal(); navigate(); };
    const fields = [...$("modal-card").querySelectorAll(".rg-form input.field")];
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
      modal(`<h2>Квартиры и владельцы</h2><p class="muted" style="margin:4px 0 14px">Чья ЭЦП у квартиры и сколько в ней людей. Сами ключи сюда не вносите.</p>
        <h3>Владельцы ЭЦП</h3><div class="rg-owners">${owners.map((o, i) => `<div><input class="field" data-on="${i}" placeholder="Фамилия Имя владельца" aria-label="Владелец" value="${esc(o.name)}"><label><span>Ключ до</span><input class="field" type="date" data-ok="${i}" value="${esc(o.key_until || "")}"></label><button class="btn" data-od="${i}" aria-label="Удалить владельца">✕</button></div>`).join("")}</div>
        <button class="btn sm" id="rs-add">+ Владелец</button>
        <h3 style="margin-top:20px">Квартиры</h3><div class="rg-apts">${names.map((n) => `<div><b>${esc(n)}</b><select class="field" data-ao="${esc(n)}" aria-label="Владелец ${esc(n)}"><option value="">Чья ЭЦП?</option>${owners.map((o, i) => o.name.trim() ? `<option value="${keyOf(o, i)}" ${apts[n].owner === keyOf(o, i) ? "selected" : ""}>${esc(o.name)}</option>` : "").join("")}</select><select class="field" data-al="${esc(n)}" aria-label="Лимит ${esc(n)}">${[1, 2, 3, 4, 5, 6, 8, 10].map((v) => `<option value="${v}" ${v === apts[n].limit ? "selected" : ""}>${v} чел.</option>`).join("")}</select>${apts[n].cadastre ? `<small>${esc(apts[n].cadastre)}</small>` : ""}</div>`).join("")}</div>
        <label class="rg-test"><input type="checkbox" id="rs-link" ${link ? "checked" : ""}><span>Ссылка для гостей, тест<small>Гость снимает паспорт сам, сотрудник потом проверяет.</small></span></label>
        <div class="row-actions"><button class="btn" data-close>Закрыть</button><button class="btn primary" id="rs-save">Сохранить</button></div>`, true);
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
    modal(`<h2>Расширение для Chrome</h2><p class="muted" style="margin:4px 0 12px">Ставится один раз на компьютер, где лежат ключи ЭЦП. Дальше оно само вписывает гостя в «Листок прибытия».</p>
      <a class="btn primary" href="${API}/mehmon/extension.zip" download>Скачать расширение</a>
      <ol class="rg-steps"><li>Распакуйте архив: появится папка <b>nova-emehmon</b>. Не удаляйте её.</li><li>В Chrome откройте <b>chrome://extensions</b> и включите «Режим разработчика» справа вверху.</li><li>Нажмите «Загрузить распакованное расширение» и выберите эту папку.</li><li>Войдите в E-mehmon ключом владельца. Справа внизу появится список его гостей.</li></ol>
      <p class="muted">Внутри папки ключ доступа к списку гостей: не пересылайте её посторонним.</p>
      <div class="row-actions"><button class="btn" data-close>Закрыть</button><a class="btn" href="${esc(S.reg.site)}" target="_blank" rel="noopener">Открыть E-mehmon</a></div>`);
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
    const NAME = { revenue: "Выручка", occupancy: "Загрузка", adr: "Цена ночи", bookings: "Брони", revpar: "Доход на ночь", alos: "Срок", lead: "Заранее", repeat_pct: "Повторные" };
    const WHAT = { revenue: "Сумма брони делится поровну на её ночи. Считаются ночи по сегодня.", occupancy: "Занятые ночи из всех доступных.", adr: "Средняя цена одной проданной ночи (ADR).", bookings: "Брони с заездом в этом периоде.",
      revpar: "Выручка на каждую доступную ночь, занятую или пустую (RevPAR).", alos: "Сколько ночей в среднем живёт гость.", lead: "За сколько дней до заезда бронируют.", repeat_pct: "Доля гостей, которые у нас уже были." };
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
    const los = (c.los || []).map((x) => ({ label: x.label.replace(/\s*ноч.*$/, ""), v: x.bookings, big: plural(x.bookings, "бронь", "брони", "броней"), small: x.label }));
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
      apts: () => info("Квартиры", rank(aptRows), (e) => { const b = e.target.closest("[data-info]"); if (b) open(b.dataset.info); }),
    };
    function open(k) {
      if (SHOW[k]) return SHOW[k]();
      if (k.startsWith("apt:")) { const x = apts.find((a) => a.apartment === k.slice(4)); if (!x) return;
        return info(x.apartment, `<div class="gx-big">${usd(x.revenue)} ${gchip(x.d_prev_revenue, "%")}</div>${kv([["Загрузка", pct(x.occupancy)], ["Цена ночи", usd(x.adr)], ["На одну ночь", usd(x.revpar)], ["Ночей занято", x.occupied], ["Броней", x.bookings], ["Средний срок", MET.alos.f(x.alos)], x.d_yoy_revenue != null && ["К прошлому году", gchip(x.d_yoy_revenue, "%")]])}`); }
      if (k.startsWith("ex:")) { const x = ex.find((a) => a.month === k.slice(3));
        return info(x.label, `<div class="gx-big">${usd(x.expected)}</div>${kv([x.current && ["Уже заработано", usd(x.fact)], [x.current ? "Ещё забронировано" : "Забронировано", usd(x.current ? x.booked : x.expected)], ["Загрузка", x.occupancy == null ? "—" : Math.round(x.occupancy) + "%"], x.last_year != null && ["Год назад", usd(x.last_year)], x.unpriced && ["Ночей без цены", x.unpriced, "warn"]])}`); }
      if (cmp[k]) return info(NAME[k], three(k));
    }
    onMain((e) => {
      const i = e.target.closest("[data-info]"); if (i) return open(i.dataset.info);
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
    const chat = (lbl) => map[lbl] ? `<a class="gx-chat" href="#messages/${map[lbl]}">${gi("chat")}${esc(lbl)}</a>` : `<span class="gx-chat">${esc(lbl || "")}</span>`;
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
      ${rep ? `<div class="gx-links">${sheets.map(([k, ic, c, t, n]) => `<button data-info="${k}"><span class="gx-ic ${c}">${gi(ic)}</span><b>${t}</b><em>${n}</em></button>`).join("")}</div>` : running ? "" : `<div class="card gx-none"><span class="gx-ic">${gi("spark")}</span><b>Разбора ещё нет</b>${admin ? `<button class="btn primary" data-info="set">Настроить</button>` : ""}</div>`}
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
      tips: () => info("Советы", `<p class="gx-lead">${esc(rep.summary || "")}</p><ol class="gx-ol">${(rep.recommendations || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ol>${(rep.strengths || []).length ? `<h3 class="gx-h3">Уже хорошо</h3>${rep.strengths.map((x) => `<div class="gx-note ok"><p>${esc(x)}</p></div>`).join("")}` : ""}`),
      problems: () => info("Примеры", (rep.problems || []).map((p) => `<div class="gx-ex2"><div><b>${esc(p.title)}</b>${chat(p.chat)}</div><p class="q">${esc(p.quote)}</p><p class="a">${esc(p.better)}</p><small>${esc(p.why)}</small></div>`).join("") || `<div class="empty-s">Примеров нет</div>`),
      lost: () => info("Вернуть гостей", (rep.lost || []).map((x) => `<div class="gx-note"><p><b>${esc(x.what)}</b></p><p>${esc(x.do)}</p><div>${chat(x.chat)}</div></div>`).join("") || `<div class="empty-s">Возвращать некого</div>`),
      phrases: () => info("Фразы", `<p class="gx-p">Нажмите, чтобы скопировать.</p>${(rep.phrases || []).map((x) => `<button class="rv-ph" data-copy="${esc(x.phrase)}"><small>${esc(x.situation)}</small>${esc(x.phrase)}</button>`).join("")}`, (e) => { const c = e.target.closest("[data-copy]"); if (!c) return; const t = c.dataset.copy; (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject(new Error("no clipboard"))).then(() => toast("Скопировано"), () => toast(t)); }),
      set: () => settings(),
    };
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
      const k = i.dataset.info;
      if (SHOW[k]) SHOW[k]();
      else if (k.startsWith("who:")) person(k.slice(4));
      else if (k.startsWith("cr:")) crit(k.slice(3));
      else if (k.startsWith("sp:")) { const x = R[k.slice(3)], t = { all: "Средний ответ", new: "Новому гостю", return: "После тишины" }[k.slice(3)];
        info(t, `<div class="gx-big">${DUR(x.avg)}${gword(grade(x.avg))}</div>${kv([["Норма", `до ${NORM} мин`], R.prev[k.slice(3)] != null && ["Было раньше", DUR(R.prev[k.slice(3)])], ["Половина быстрее", DUR(x.median)], ["Днём, 9–22", DUR(x.day)], ["Ночью", DUR(x.night)], ["Вопросов", x.n], k !== "sp:all" && ["Без ответа за сутки", x.missed, x.missed ? "bad" : ""]])}${who2(k.slice(3))}`); }
    });
    const pk = $("rv-pick"); if (pk) pk.addEventListener("change", () => { st.id = parseInt(pk.value, 10); navigate(); });
    if (S.cache.rvLost) { S.cache.rvLost = false; if (rep) SHOW.lost(); }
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
    modal(`<h3>Цены на сайт</h3>
      <p class="muted small" style="margin:4px 0 12px">Сайт показывает цены за ночь из Шахматки (RealtyCalendar) и какие ночи свободны. Цены меняете в Шахматке — на сайте они обновятся в течение часа. Гость выбирает даты, видит сумму и нажимает «Забронировать».</p>
      <div class="sw-rates ${r.rows ? "ok" : "warn"}"><span>${r.rows ? `Цены из Шахматки: ${r.apartments} кв. до ${esc(dShort(r.to))} · обновлены ${r.synced ? esc(dtShort(r.synced)) : "—"}` : "Цены из Шахматки ещё не загружены — сайт ничего не покажет"}</span><button class="btn sm" id="sw-sync">Обновить цены</button></div>
      <label class="sw-on"><input type="checkbox" id="sw-on" ${d.on ? "checked" : ""}/> <b>Показывать цены на сайте</b></label>
      <div class="sw-2">
        <div><label class="lbl" for="sw-mk">Наценка или скидка для сайта, %</label><input class="field" id="sw-mk" type="number" inputmode="decimal" step="1" min="-50" max="100" value="${d.markup || 0}"><div class="muted small">0 — как в Шахматке, −10 — на 10% дешевле</div></div>
        <div><label class="lbl" for="sw-book">Куда ведёт «Забронировать»</label><input class="field" id="sw-book" inputmode="url" placeholder="https://wa.me/998901234567" value="${esc(d.book_url || "")}"><div class="muted small">Ссылка WhatsApp получит готовый текст: квартира, даты, сумма</div></div>
      </div>
      <details class="sw-apts"><summary>Квартиры на сайте — ${shown} из ${d.apartments.length}</summary>
        <div class="muted small" style="margin:6px 0">Снимите галочку, чтобы спрятать квартиру. Название — как её показать гостю (по желанию).</div>
        ${d.apartments.map((a, i) => `<div class="sw-apt"><label><input type="checkbox" data-show="${i}" ${a.show ? "checked" : ""}/> ${esc(a.name)}</label><input class="field" data-title="${i}" placeholder="Название на сайте" value="${esc(a.title || "")}"></div>`).join("")}
      </details>
      <div class="sw-h">Код для сайта</div>
      <div class="muted small">Вставьте в страницу сайта блоком «HTML» / «Код». Для страницы одной квартиры добавьте <code>data-apartment="A-207"</code>, для английской версии — <code>data-lang="en"</code>, узбекской — <code>data-lang="uz"</code>.</div>
      <pre class="sw-code" id="sw-code">${esc(code)}</pre>
      <button class="btn sm" id="sw-copy">Скопировать код</button>
      <div class="sw-h">Как это выглядит${d.on ? "" : " <span class=\"muted small\">(на сайте пока выключено)</span>"}</div>
      <div class="sw-prev"><div id="sw-prev" data-nova-prices data-lang="ru" data-src="${API}/site/feed?days=180"></div></div>
      <div class="row-actions"><button class="btn" data-close>Закрыть</button><button class="btn primary" id="sw-save">Сохранить</button></div>`, true);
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
    modal(`<h3>Instagram и Facebook</h3>
      <p class="muted small" style="margin:4px 0 12px">Один токен страницы Facebook подключает сразу оба канала: Директ Instagram и сообщения странице. Сообщения появятся в «Сообщениях», ответы уйдут обратно гостю.</p>
      <ul class="mw-state">
        ${ok(fb.ok, `Страница Facebook: <b>${esc(fb.page || "")}</b>`, fb.configured ? `Страница: ${esc(fb.error || "ошибка токена")}` : "Страница Facebook не подключена")}
        ${ok(fb.ok ? fb.subscribed !== false : null, "Страница подписана на сообщения", fb.ok ? "Страница не подписана — нажмите «Проверить и подключить» ещё раз" : "Подписка на сообщения — после токена")}
        ${ok(ig.ok && ig.username ? true : ig.ok ? false : null, `Instagram: <b>@${esc(ig.username || "")}</b>`, ig.ok ? "К странице не привязан Instagram (шаг 1)" : "Instagram — после токена")}
        ${ok(d.app_secret_set || null, "App secret сохранён — сообщения от Meta проверяются", "App secret не сохранён — без него сообщения не принимаются")}
        ${ok(d.webhook_https || false, "Адрес для Meta — https", "Нет https-адреса (WEBAPP_URL) — Meta не сможет присылать сообщения")}
      </ul>
      <ol class="mw-steps">
        <li><b>Instagram</b> — профессиональный аккаунт (Бизнес или Автор), привязанный к вашей странице Facebook. В приложении Instagram: Настройки → Сообщения и ответы на истории → Инструменты для сообщений → включить <b>«Разрешить доступ к сообщениям»</b>.</li>
        <li><b>developers.facebook.com</b> → Мои приложения → Создать приложение (тип «Бизнес»). В приложение добавить продукт <b>Messenger</b> (для Директа — ещё <b>Instagram</b>, вариант «через вход Facebook»).</li>
        <li><b>Вебхуки.</b> В Messenger → Настройки API → Вебхуки (и так же в Instagram) вставить:
          ${copyRow("Callback URL", d.webhook_url, "mw-url")}
          ${copyRow("Подтверждение маркера (Verify token)", d.verify_token, "mw-vt")}
          Подписаться на поля: <b>messages</b>, <b>messaging_postbacks</b>, <b>message_echoes</b> (у Instagram — <b>messages</b>).</li>
        <li><b>Токен и секрет.</b> Messenger → Настройки API → «Создать токен» напротив вашей страницы (права pages_messaging, pages_manage_metadata, instagram_manage_messages). App secret — Настройки приложения → Основное → «Секрет приложения» → Показать.
          <label class="mw-f"><small>Токен страницы${d.token_set ? " · сохранён, вставьте новый, чтобы заменить" : ""}</small><textarea id="mw-token" rows="3" placeholder="EAAG…" autocomplete="off" autocapitalize="off" spellcheck="false" ${env.IG_PAGE_TOKEN ? "disabled" : ""}></textarea></label>
          <label class="mw-f"><small>App secret${d.app_secret_set ? " · сохранён" : ""}</small><input id="mw-secret" placeholder="32 символа" autocomplete="off" autocapitalize="off" spellcheck="false" ${env.META_APP_SECRET ? "disabled" : ""}/></label>
          ${env.IG_PAGE_TOKEN || env.META_APP_SECRET ? `<div class="muted small">Часть ключей задана в .env на сервере — они главнее и здесь не меняются.</div>` : ""}</li>
        <li><b>Для всех гостей.</b> Пока приложение в режиме разработки, писать могут только администраторы и тестировщики приложения — так удобно проверить. Чтобы писали все: Проверка приложения → запросить <b>pages_messaging</b> и <b>instagram_manage_messages</b> → переключить приложение в режим «Опубликовано» (Live).</li>
      </ol>
      <div class="btns" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px"><button class="btn primary" id="mw-save">Проверить и подключить</button>${d.token_set && !env.IG_PAGE_TOKEN ? `<button class="btn" id="mw-off">Отключить</button>` : ""}<button class="btn" id="mw-close">Закрыть</button></div>`, true);
    const card = $("modal-card");
    card.onclick = async (e) => {
      const c = e.target.closest("[data-copy]");
      if (c) { const t = $(c.dataset.copy).textContent; try { await navigator.clipboard.writeText(t); toast("Скопировано"); } catch (err) { const r = document.createRange(); r.selectNodeContents($(c.dataset.copy)); getSelection().removeAllRanges(); getSelection().addRange(r); toast("Выделено — скопируйте"); } return; }
      if (e.target.closest("#mw-close")) { closeModal(); if (location.hash.startsWith("#connections")) navigate(); return; }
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
    const site = admin ? await get("/site").catch(() => null) : null;
    if (stale(seq)) return;
    const st = (cls, text) => `<span class="dotl ${cls}">${text}</span>`;
    const card = (lg, bg, name, sub, p, state, btn) => `<div class="ig"><div class="h"><div class="lg" style="background:${bg}">${lg}</div><div><b>${name}</b><small>${sub}</small></div></div><p>${p}</p><div class="st">${state}${btn || ""}</div></div>`;
    const more = (hash, text) => `<a class="btn sm" href="${hash}">${text || "Подробнее"}</a>`;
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
    const upState = !up ? "" : up.month && up.month.count ? st(up.month.availability < 99 ? "o" : "g", `${comma(up.month.availability)}% · ${up.month.count} перерыв(а)`) : st("g", `без перерывов · ${esc(up.uptime || "")}`);
    $("main").innerHTML = `<div class="page-head"><h1>Подключения</h1>${admin ? `<a class="btn" href="#integrations">Все настройки</a>` : ""}</div>
      <div class="page-sub">Откуда CRM берёт данные и куда отправляет. Зелёное — работает, оранжевое — нужно действие, красное — сломалось, серое — не подключено. Ключи и журналы — в «Подробнее».</div>
      <div class="gh2">Брони и деньги</div>
      <div class="igrid">
        ${card("RC", "#F2C230", "RealtyCalendar", "брони и шахматка", `${(rc.bookings || 0).toLocaleString("ru-RU")} броней, ${rc.apartments || 0} квартир. Обновляется каждые ${rc.interval_min || 15} мин.`, rcState, admin ? `<button class="btn sm" id="cn-sync">Обновить</button>` : "")}
        ${card("G", "#1E9E63", "Google-таблица оплат", "лист «Операции»", "Оплаты из CRM и бота пишутся строками в таблицу. Ошибки повторяются каждые 10 минут.", cashState, more("#cash", "Оплаты"))}
        ${site ? card("⌂", "#0E8F6B", "Цены на сайт", "из шахматки", "Сайт показывает цены за ночь и свободные даты, гость сразу видит сумму. Цены меняете в Шахматке.", site.on ? (rates.rows ? st("g", `включено · ${site.apartments.filter((a) => a.show).length} кв.`) : st("o", "включено, но цены не загружены")) : st("n", "выключено"), `<button class="btn sm" id="cn-site">${site.on ? "Настроить" : "Включить"}</button>`) : ""}
        ${card("$", "#5B47E0", "Цены для ИИ", "тарифы из шахматки", rates.rows ? `ИИ называет стоимость по ценам календаря. Обновлено ${rates.synced ? esc(dtShort(rates.synced)) : "—"}.` : "Без цен ИИ не сможет называть стоимость.", ratesState, admin ? more("#integrations/ai", "Настроить") : "")}
      </div>
      <div class="gh2">Сообщения гостей</div>
      <div class="igrid">
        ${card("W", "#25D366", wa.direct ? "WhatsApp напрямую" : "WhatsApp · Wazzup", wa.direct ? "по QR, без Wazzup" : "основной номер", "Все чаты WhatsApp в «Сообщениях», ответы уходят с вашего номера.", wzState, more("#channels"))}
        ${card("B", "#003580", "Booking.com", "расширение Chrome", "Читает переписку из экстранета на офисном компьютере (вкладка должна быть открыта).", bkState, more("#channels"))}
        ${card("T", "#2AABEE", "Telegram", "аккаунт компании", "Личные сообщения аккаунту приходят в CRM.", tguState, more("#channels"))}
        ${card("I", "linear-gradient(45deg,#F77737,#D62976,#962FBF)", "Instagram Direct", "бизнес-аккаунт", "Директ в «Сообщениях», ответы уходят обратно.", igState, admin ? `<button class="btn sm" data-meta>${ig.configured ? "Настроить" : "Подключить"}</button>` : more("#channels"))}
        ${card("f", "#0084FF", "Facebook Messenger", "страница", "Сообщения странице Facebook в «Сообщениях».", fbState, admin ? `<button class="btn sm" data-meta>${fb.configured ? "Настроить" : "Подключить"}</button>` : more("#channels"))}
        ${card("✦", "#16162A", "ИИ-ассистент", "отвечает гостям", `Включается в каждом чате отдельно.${aiM.n ? ` За месяц: ${aiM.sent || 0} ответов, $${comma((aiM.cost || 0).toFixed(2))}.` : ""}`, aiOn ? st("g", "включён") : st("n", "выключен"), admin ? more("#integrations/ai", "Настроить") : "")}
        ${gb.configured ? card("🤖", "#2AABEE", "Telegram-бот для гостей", gb.me && gb.me.username ? "@" + esc(gb.me.username) : "бот", "Гости пишут боту, ответы — из CRM.", gbState, more("#channels")) : ""}
        ${wc.configured ? card("W", "#128C7E", "WhatsApp Cloud API", "официальный", "Прямое подключение к Meta.", wcState, more("#channels")) : ""}
      </div>
      <div class="gh2">Уведомления и система</div>
      <div class="igrid">
        ${card("N", "#2AABEE", "Бот NOVA CRM", "уведомления вам в Telegram", "Чаты без ответа, брони, задачи, оплаты — что присылать, выбираете сами.", tgState, `<button class="btn sm" id="cn-tg">${tg && tg.linked ? "Что присылать" : "Привязать"}</button>`)}
        ${admin ? card("↻", "#5B47E0", "Обновления", "с GitHub, сами", "Новая версия ставится в течение 10 минут после выпуска; если не запустилась — откатывается сама.", updState, upd && upd.docker ? `<button class="btn sm" id="repo-close">${closed ? "Код закрыт ✓" : "Закрыть код"}</button>` : more("#integrations/conn", "Подробнее")) : ""}
        ${admin ? card("⏻", "#6B6F85", "Работа сервера", "офисный компьютер", up ? `Без перерыва ${esc(up.uptime || "—")}. За месяц: ${up.month && up.month.count ? `${up.month.count} перерыв(а), ${esc(up.month.human)}` : "перерывов не было"}.` : "", upState, more("#integrations/conn", "История")) : ""}
      </div>`;
    const on = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
    on("cn-sync", (e) => busy(e.currentTarget, async () => { const r = await post("/integrations/sync"); toast(`Обновлено: ${r.bookings} броней`); navigate(); }));
    on("cn-tg", () => telegramLink());
    on("cn-site", () => siteWizard()); on("repo-close", () => repoWizard());
    $("main").querySelectorAll("[data-meta]").forEach((b) => b.addEventListener("click", () => metaWizard()));
  };

  // ---- «Настройки»: one list instead of eight menu items ---------------------------------
  ROUTES.settings = async () => {
    const admin = S.me.role === "admin";
    const row = (href, icon, t, s, id) => `<${id ? `button class="sl" id="${id}"` : `a href="${href}"`}><span class="si"><svg><use href="#${icon}"/></svg></span><div><b>${t}</b><small>${s}</small></div><span class="chev">›</span></${id ? "button" : "a"}>`;
    $("main").innerHTML = `<div class="page-head"><h1>Настройки</h1></div>
      <div class="gh2">Работа</div>
      <div class="slist">
        ${row("#auto", "i-auto", "Автосообщения", "что CRM пишет гостям сама и когда")}
        ${row("#commands", "i-msg", "Быстрые команды", "шаблоны ответов «/команда» в чатах")}
        ${admin ? row("#integrations/flow", "i-cal", "Сценарий заезда", "время заезда/выезда, этапы, пропущенные звонки") : ""}
        ${admin ? row("#integrations/req", "i-doc", "Реквизиты и документы", "компания, счёт, подтверждение, e-mail") : ""}
        ${admin ? row("#integrations/notif", "i-bell", "Уведомления команды", "утренний список, рабочие чаты, задержки") : ""}
      </div>
      <div class="gh2">Подключения</div>
      <div class="slist">
        ${row("#connections", "i-plug", "Подключения", "WhatsApp, Booking, RealtyCalendar, таблица оплат — статусы")}
        ${row("#channels", "i-chat", "Каналы сообщений", "ключи, QR, вход в Telegram")}
        ${admin ? row("#integrations/ai", "i-chart", "ИИ-ассистент", "режим, бюджет, методика, уроки") : ""}
      </div>
      ${admin ? `<div class="gh2">CRM</div><div class="slist">
        ${row("#users", "i-user", "Пользователи", "кто входит в CRM и с какими правами")}
        ${row("#fields", "i-task", "Поля карточек и статусы гостей", "свои поля, статусы «Постоянник»…")}
        ${row("#pipelines", "i-deal", "Воронки", "этапы сделок")}
      </div>` : ""}
      <div class="gh2">Я</div>
      <div class="slist">
        ${row("", "i-bell", "Уведомления на этом устройстве", "push на телефон или компьютер", "st-push")}
        ${row("", "i-msg", "Telegram-уведомления", "что присылать в личку", "st-tg")}
        ${row("", "i-set", "Сменить пароль", esc(S.me.email || ""), "st-pass")}
        ${row("", "i-in", "Выйти", "завершить сеанс на этом устройстве", "st-out")}
      </div>
      <div class="note" style="margin:14px 4px">Nova Home CRM · v${esc(String(window.NH_VERSION || ""))}</div>`;
    $("st-push").addEventListener("click", () => $("notif-allow").click());
    $("st-tg").addEventListener("click", () => telegramLink());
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
    const sw = (on, attrs) => `<div class="switch ${on ? "on" : ""}" ${attrs} ${admin ? "" : 'style="pointer-events:none;opacity:.6"'}></div>`;
    const stepRow = (x) => `<div class="rule ${x.enabled ? "" : "off"}">${sw(x.enabled, `data-stepon="${x.i}" data-on="${x.enabled ? 0 : 1}"`)}
        <div><b>${esc(x.title)}</b><small>${esc(whenStep(x))}${x.message_en ? " · RU + EN" : ""}</small><div class="txt">${esc(x.message.length > 220 ? x.message.slice(0, 220) + "…" : x.message)}</div></div>
        <div class="actions">${admin ? `<button data-stepedit="${x.i}">Изменить</button>` : ""}</div></div>`;
    const ruleRow = (r) => `<div class="rule ${r.enabled ? "" : "off"}">${sw(r.enabled, `data-toggle="${r.id}" data-on="${r.enabled ? 0 : 1}"`)}
        <div><b>${esc(r.name)}</b><small>${r.trigger === "off_hours" ? `вне ${esc(r.hours_from || "09:00")}–${esc(r.hours_to || "22:00")}` : r.trigger === "first_message" ? "первое сообщение нового гостя" : esc(r.trigger_name || r.trigger)} · отправлено: ${r.sent}</small><div class="txt">${esc(r.text)}</div></div>
        <div class="actions">${admin ? `<button data-edit="${r.id}">Изменить</button>` : ""}</div></div>`;
    const up = d.upcoming || [];
    const upcomingHtml = up.length ? up.map((x) => `<div class="au-up ${x.chat ? "" : "wait"}"><span class="au-up__when">${esc(dtShort(x.due))}${x.late ? " · просрочено" : ""}</span><b>${esc(x.title)}</b> <span class="muted">→ ${esc(x.guest || "гость")}${x.apartment ? " · " + esc(x.apartment) : ""}</span><div class="small ${x.chat ? "ok" : "warn"}">${x.chat ? `уйдёт в ${esc(x.channel || "чат")}: ${esc(x.chat)}` : esc(x.note || "нет чата")}${x.booking_id ? ` · <a href="#" data-bopen="${x.booking_id}">бронь</a>` : ""}${x.chat_id ? ` · <a href="#messages/${x.chat_id}">чат</a>` : ""}</div><div class="small muted" style="white-space:pre-wrap">${esc(x.text)}</div></div>`).join("") : `<div class="muted">В ближайшие 2 дня отправлять нечего.</div>`;
    const recent = d.recent || [];
    const ST = { sent: ["отправлено", "ok"], failed: ["ошибка", "bad"], skipped: ["пропущено", "muted"] };
    $("main").innerHTML = `<div class="page-head"><h1>Автосообщения</h1>${admin ? `<button class="btn primary" id="st-add">＋ Добавить сообщение</button>` : ""}</div>
      <div class="page-sub">Сообщения гостям, которые CRM отправляет сама — в чат WhatsApp / Telegram / Booking, привязанный к брони. Переменные: <span class="mono">{имя} {объект} {блок} {заезд время} {выезд время} {время заезда} {время выезда} {ночей} {сумма} {долг} {телефон компании} {ссылка на отзыв}</span>.</div>
      <div class="card au-master ${st.auto_step_messages ? "on" : ""}">
        <div class="au-master__row">${sw(st.auto_step_messages, 'id="au-on"')}<div><b>${st.auto_step_messages ? "Автоотправка включена" : "Автоотправка выключена"}</b><div class="muted small">${st.auto_step_messages ? "Сообщения ниже уходят гостям сами в назначенное время — только по брони, которую подтвердил человек." : "CRM ничего не пишет гостям сама. Сообщения ниже можно отправить вручную из карточки брони. Включите, когда тексты готовы."}</div></div></div>
        <details class="au-more"><summary>Настройки</summary>
          <label><input type="checkbox" id="au-confirm" ${st.auto_require_confirmed ? "checked" : ""} ${admin ? "" : "disabled"} /> <span>Только по подтверждённой брони <span class="muted small">— бронь, которую CRM подобрала сама (по номеру или имени), ждёт кнопки «Подтвердить» в чате</span></span></label>
          <label><input type="checkbox" id="au-bi" ${st.auto_bilingual ? "checked" : ""} ${admin ? "" : "disabled"} /> <span>На двух языках: русский, затем английский <span class="muted small">— выключено: язык по карточке гостя (RU/UZ — русский, остальные — английский)</span></span></label>
          <label><input type="checkbox" id="au-all" ${st.auto_all_channels ? "checked" : ""} ${admin ? "" : "disabled"} /> <span>Во все подтверждённые чаты гостя <span class="muted small">— выключено: только в основной</span></span></label>
          <label><input type="checkbox" id="au-cl" ${st.auto_checklist ? "checked" : ""} ${admin ? "" : "disabled"} /> <span>Создавать этапы для каждой новой брони автоматически</span></label>
          <div class="au-review"><label class="lbl">Ссылка на отзыв <span class="muted">— {ссылка на отзыв}</span></label><div class="row"><input class="field" id="au-review" value="${esc(st.review_url || "")}" placeholder="https://g.page/r/…" ${admin ? "" : "disabled"} />${admin ? `<button class="btn" id="au-review-save">Сохранить</button>` : ""}</div></div>
        </details>
      </div>
      <div class="card" style="padding:0"><div class="au-h">Сообщения по брони <span class="muted small">· ${msgSteps.length}</span></div>
        ${msgSteps.map(stepRow).join("") || `<div class="empty">Пока нет сообщений — нажмите «Добавить сообщение»</div>`}</div>
      <div class="card" style="padding:0"><div class="au-h">Ответы на входящие <span class="muted small">· когда гость пишет сам</span></div>
        ${replyRules.map(ruleRow).join("")}${["first_message", "off_hours"].filter((t) => !replyRules.some((r) => r.trigger === t)).map((t) => `<div class="rule off"><div class="switch" data-mkrule="${t}" ${admin ? "" : 'style="pointer-events:none;opacity:.6"'}></div><div><b>${t === "off_hours" ? "Ответ в нерабочее время" : "Приветствие новому гостю"}</b><small>не настроено</small></div><div class="actions">${admin ? `<button data-mkrule="${t}">Настроить</button>` : ""}</div></div>`).join("")}</div>
      <div class="card"><details ${up.some((x) => x.chat) ? "open" : ""}><summary><b>Что отправится в ближайшие 2 дня</b> <span class="muted small">· ${up.length}${st.auto_step_messages ? "" : " · автоотправка выключена — уйдёт только после включения"}</span></summary><div style="margin-top:10px">${upcomingHtml}</div></details></div>
      ${taskSteps.length ? `<div class="card"><details><summary><b>Задачи менеджеру по этапам</b> <span class="muted small">· ${taskSteps.length} без сообщения гостю</span></summary><div style="margin-top:8px">${taskSteps.map((x) => `<div class="au-task">${sw(x.enabled, `data-stepon="${x.i}" data-on="${x.enabled ? 0 : 1}"`)}<span>${esc(x.title)} <span class="muted small">· ${esc(whenStep(x))}</span></span>${admin ? `<button class="btn link sm" data-stepedit="${x.i}">Изменить</button>` : ""}</div>`).join("")}</div></details></div>` : ""}
      ${oldRules.length ? `<div class="card"><details open><summary><b>Старые правила по броням</b> <span class="muted small">· ${oldRules.length} включено — лучше перенести в «Сообщения по брони» и выключить</span></summary>${oldRules.map(ruleRow).join("")}</details></div>` : ""}
      <div class="card"><details><summary><b>Журнал</b> <span class="muted small">· последние ${recent.length}</span></summary>
        ${recent.length ? `<div class="table-wrap" style="margin-top:8px"><table class="table"><thead><tr><th>Когда</th><th>Что</th><th>Кому</th><th>Статус</th></tr></thead><tbody>${recent.map((l) => `<tr><td class="muted small">${esc(dtShort(l.at))}</td><td>${esc(l.what || "")}<div class="muted small">${esc(l.text || "")}</div></td><td>${l.chat_id ? `<a href="#messages/${l.chat_id}">${esc(l.to || "чат")}</a>` : esc(l.to || "—")}${l.booking_id ? ` <a href="#" data-bopen="${l.booking_id}" class="muted small">бронь</a>` : ""}</td><td class="${(ST[l.status] || ST.skipped)[1]}">${(ST[l.status] || ST.skipped)[0]}${l.note ? `<div class="muted small">${esc(l.note)}</div>` : ""}</td></tr>`).join("")}</tbody></table></div>` : `<div class="muted" style="margin-top:8px">Пока ничего не отправлялось</div>`}</details></div>`;
    const saveSteps = async (list) => { await post("/checklist", { steps: list }); };
    const setting = async (body) => { try { await post("/integrations/settings", body); toast("Сохранено"); } catch (err) { toast(err.message); } };
    $("au-confirm").addEventListener("change", (e) => setting({ auto_require_confirmed: e.target.checked }));
    $("au-bi").addEventListener("change", (e) => setting({ auto_bilingual: e.target.checked }));
    $("au-all").addEventListener("change", (e) => setting({ auto_all_channels: e.target.checked }));
    $("au-cl").addEventListener("change", (e) => setting({ auto_checklist: e.target.checked }));
    const rs = $("au-review-save"); if (rs) rs.addEventListener("click", (e) => busy(e.currentTarget, async () => { await post("/apartments/info", { review_url: $("au-review").value.trim() }); toast("Сохранено"); }));
    onMain(async (e) => {
      const bo = e.target.closest("[data-bopen]"); if (bo) { e.preventDefault(); openBooking(parseInt(bo.dataset.bopen, 10)); return; }
      if (!admin) return;
      if (e.target.id === "au-on") { try { await post("/integrations/settings", { auto_step_messages: !st.auto_step_messages }); navigate(); } catch (err) { toast(err.message); } return; }
      const so = e.target.closest("[data-stepon]"); if (so) { const list = steps.map((x) => Object.assign({}, x)); list[+so.dataset.stepon].enabled = so.dataset.on === "1"; try { await saveSteps(list); navigate(); } catch (err) { toast(err.message); } return; }
      const se = e.target.closest("[data-stepedit]"); if (se) { stepForm(steps, +se.dataset.stepedit, saveSteps); return; }
      if (e.target.id === "st-add") { stepForm(steps, -1, saveSteps); return; }
      const tg = e.target.closest("[data-toggle]"); if (tg) { try { await patch(`/auto/${tg.dataset.toggle}`, { enabled: tg.dataset.on === "1" }); navigate(); } catch (err) { toast(err.message); } return; }
      const ed = e.target.closest("[data-edit]"); if (ed) { replyRuleForm(d.rules.find((r) => r.id === parseInt(ed.dataset.edit, 10))); return; }
      const mk = e.target.closest("[data-mkrule]"); if (mk) { replyRuleForm({ trigger: mk.dataset.mkrule, name: mk.dataset.mkrule === "off_hours" ? "Ответ в нерабочее время" : "Приветствие новому гостю", enabled: true, channel: "auto", only_if_chat: true, hours_from: "09:00", hours_to: "22:00", text: mk.dataset.mkrule === "off_hours" ? "Здравствуйте! Мы получили ваше сообщение и ответим с 09:00. Если вопрос срочный — позвоните по номеру в профиле." : "Здравствуйте! Это Nova Home Apartments (Nest One, Ташкент). Напишите даты и число гостей — подберём квартиру и пришлём фото и цену." }); }
    });
  };
  // one step (a message to the guest, or a task for a manager when the text is empty) in a simple form
  function stepForm(steps, idx, save) {
    const x = idx >= 0 ? Object.assign({}, steps[idx]) : { title: "", anchor: "checkin", offset: 0, time: "10:00", enabled: true, message: "", message_en: "" };
    const kind = x.anchor === "now" ? "now" : `${x.anchor === "checkout" ? "checkout" : "checkin"}:${x.offset < 0 ? "before" : x.offset > 0 ? "after" : "day"}`;
    const KINDS = [["checkin:before", "за N дней до заезда"], ["checkin:day", "в день заезда"], ["checkin:after", "через N дней после заезда"], ["checkout:before", "за N дней до выезда"], ["checkout:day", "в день выезда"], ["checkout:after", "через N дней после выезда"], ["now", "сразу после создания брони"]];
    modal(`<h2>${idx >= 0 ? "Сообщение" : "Новое сообщение"}</h2>
      <label class="lbl">Название <span class="muted">— видно только вам</span></label><input class="field" id="sf-title" value="${esc(x.title)}" placeholder="Напомнить о выезде" />
      <div class="form-row c3"><div><label class="lbl">Когда</label><select class="field" id="sf-kind">${KINDS.map(([k, v]) => `<option value="${k}" ${k === kind ? "selected" : ""}>${v}</option>`).join("")}</select></div>
        <div><label class="lbl">Дней</label><input class="field" id="sf-off" type="number" min="1" max="30" value="${Math.abs(x.offset || 1)}" /></div>
        <div><label class="lbl">Время</label><input class="field" id="sf-time" type="time" value="${esc(x.time || "")}" /></div></div>
      <label class="lbl">Текст гостю (RU) <span class="muted">— пусто: только задача менеджеру</span></label><textarea class="field" id="sf-ru" rows="5">${esc(x.message || "")}</textarea>
      <details ${x.message_en ? "open" : ""}><summary class="muted small">English — для гостей с другим языком</summary><textarea class="field" id="sf-en" rows="5" style="margin-top:6px">${esc(x.message_en || "")}</textarea></details>
      <div class="small" style="margin-top:8px"><button class="btn link sm" id="sf-prev">Как это прочитает гость →</button> <span class="muted" id="sf-prev-out"></span></div>
      <label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" id="sf-on" ${x.enabled ? "checked" : ""} /> Включено</label>
      <div class="row-actions">${idx >= 0 ? `<button class="btn danger" id="sf-del">Удалить</button>` : ""}<span style="flex:1"></span><button class="btn" data-close>Отмена</button><button class="btn primary" id="sf-go">Сохранить</button></div>`, true);
    const upd = () => { const k = $("sf-kind").value; $("sf-off").disabled = !/before|after/.test(k); $("sf-time").disabled = k === "now"; };
    $("sf-kind").addEventListener("change", upd); upd();
    $("sf-prev").addEventListener("click", async () => { try { const r = await post("/checklist/preview", { text: $("sf-ru").value }); $("sf-prev-out").textContent = (r.booking ? `[${r.booking.apartment}, ${r.booking.guest}] ` : "") + r.text; } catch (err) { toast(err.message); } });
    const read = () => { const k = $("sf-kind").value; const n = Math.max(1, parseInt($("sf-off").value || "1", 10)); const [anchor, rel] = k === "now" ? ["now", "day"] : k.split(":"); return { title: val("sf-title") || ($("sf-ru").value.trim().slice(0, 40) || "Сообщение"), anchor, offset: rel === "before" ? -n : rel === "after" ? n : 0, time: k === "now" ? "" : val("sf-time"), enabled: $("sf-on").checked, message: $("sf-ru").value.trim(), message_en: $("sf-en").value.trim() }; };
    $("sf-go").addEventListener("click", (e) => busy(e.currentTarget, async () => { const list = steps.map((s) => Object.assign({}, s)); if (idx >= 0) list[idx] = read(); else list.push(read()); await save(list); closeModal(); navigate(); }));
    const dl = $("sf-del"); if (dl) dl.addEventListener("click", (e) => busy(e.currentTarget, async () => { if (!confirm("Удалить это сообщение?")) return; const list = steps.filter((_, i) => i !== idx); await save(list); closeModal(); navigate(); }));
  }
  function replyRuleForm(r) {
    const off = r.trigger === "off_hours";
    modal(`<h2>${esc(r.name || (off ? "Ответ в нерабочее время" : "Приветствие новому гостю"))}</h2>
      <p class="muted small">${off ? "Гость написал вне рабочего времени — ему сразу уходит этот текст, один раз в день на чат." : r.trigger === "first_message" ? "Первое сообщение от нового контакта — ему сразу уходит этот текст, один раз на чат." : esc(r.trigger_name || "")}</p>
      ${off ? `<div class="form-row"><div><label class="lbl">Рабочее время с</label><input class="field" id="r-from" type="time" value="${esc(r.hours_from || "09:00")}" /></div><div><label class="lbl">до</label><input class="field" id="r-to" type="time" value="${esc(r.hours_to || "22:00")}" /></div></div>` : ""}
      <label class="lbl">Текст <span class="muted">{имя}</span></label><textarea class="field" id="r-text" rows="4">${esc(r.text || "")}</textarea>
      <label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" id="r-on" ${r.enabled ? "checked" : ""} /> Включено</label>
      <div class="row-actions">${r.id ? `<button class="btn danger" id="r-del">Удалить</button>` : ""}<span style="flex:1"></span><button class="btn" data-close>Отмена</button><button class="btn primary" id="r-go">Сохранить</button></div>`, true);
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
      $("nav-tasks").textContent = d.my_open_tasks || "";
      $("nav-tasks").classList.toggle("hidden", !d.my_open_tasks);
      $("tab-unread").textContent = d.unread || ""; $("tab-unread").classList.toggle("hidden", !d.unread);
      $("tab-tasks").textContent = d.my_open_tasks || ""; $("tab-tasks").classList.toggle("hidden", !d.my_open_tasks);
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
    try { const ss = await get("/session"); if (ss && ss.times) S.times = ss.times; if (ss && ss.version) { $("me-mail").textContent = `${S.me.email} · v${ss.version}`; $("brand-sub").textContent = `CRM · v${ss.version}`; } } catch (e) { /* defaults stay */ }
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
