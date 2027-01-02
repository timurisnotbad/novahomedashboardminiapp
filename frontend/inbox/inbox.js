/* «Чаты» — shared WhatsApp inbox page.
   Polls /api/inbox/poll?since=<rev> and patches only what changed. */
(function () {
  "use strict";
  const API = (window.NH_API_BASE || "") + "/api/inbox";
  const tg = window.Telegram && window.Telegram.WebApp;
  const $ = (id) => document.getElementById(id);

  // ---- access: personal link key (?k=), Telegram signature, owner key -------
  function stored(name) {
    try { return localStorage.getItem(name) || ""; } catch (e) { return ""; }
  }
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
    if (changed) {
      const q = params.toString();
      history.replaceState(null, "", location.pathname + (q ? "?" + q : "") + location.hash);
    }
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
    return NH.common.request(API + path, opts);  // timeout (40 s for the long-poll), JSON, one error shape; a caller's signal is honoured
  }


  // ---- state -------------------------------------------------------------
  const S = {
    me: null, agents: [], rev: 0, chats: new Map(), only: "all", q: "",
    open: null, msgs: [], reply: null, wa: "…", loadingOlder: false, noOlder: false,
    more: false, loadingMore: false, needReply: null,  // chat list paging; «нужен ответ» = chats with unread>0 (server-wide when the poll says so)
    phone: new Map(),  // chat id → "wait" | "end": older messages asked from the phone
    cache: new Map(),  // chat id → its last loaded messages: a chat opened again shows at once, the network only adds what is new
    seen: 0, loadingChat: false, ups: [],  // files being uploaded
    trOff: new Set(),  // voice messages whose text is folded
  };

  // ---- helpers -------------------------------------------------------------
  const NH = window.NH;
  const esc = NH.common.esc;
  function linkify(s) {
    // URLs first (they may contain `_` and `*`), formatting on the rest, then the anchors back
    const urls = [];
    return esc(s).replace(/(https?:\/\/[^\s<]+)/g, (u) => { urls.push(u); return `\u0000${urls.length - 1}\u0000`; })
      .replace(/\*([^*\n]+)\*/g, "<b>$1</b>").replace(/_([^_\n]+)_/g, "<i>$1</i>")
      .replace(/\u0000(\d+)\u0000/g, (m, i) => `<a href="${urls[i]}" target="_blank" rel="noopener">${urls[i]}</a>`);
  }
  function toast(t) {
    const el = $("toast");
    el.textContent = t;
    el.classList.remove("hidden");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.add("hidden"), Math.max(3200, t.length * 55));
  }
  const pad = NH.common.pad;
  const hm = (iso) => (iso ? iso.slice(11, 16) : "");
  function shortWhen(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return hm(iso);
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return "вчера";
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}${d.getFullYear() !== now.getFullYear() ? "." + String(d.getFullYear()).slice(2) : ""}`;
  }
  const MONTHS = NH.common.MONTHS_GEN;
  function dayLabel(iso) {
    const d = new Date(iso);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return "Сегодня";
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return "Вчера";
    return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== now.getFullYear() ? " " + d.getFullYear() : ""}`;
  }
  const dm = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}` : "");
  const COLORS = ["#2563EB", "#5B8DEF", "#2EAD6B", "#D9534F", "#8E6CC6", "#E08A2B", "#2A9DA8", "#C2577F"];
  function avatar(c, sm) {
    const t = (c.title || "?").replace(/^\+/, "");
    const letters = /\d/.test(t[0]) ? "#" : t.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    const color = COLORS[(c.id || 0) % COLORS.length];
    return `<div class="ib-av ${sm ? "sm" : ""} ch-${esc(c.channel || "wa")}" style="background:${color}" title="${esc(c.channel_name || "WhatsApp")}">${esc(letters)}</div>`;
  }
  // keyed DOM patch: only the rows whose html changed are rebuilt, the rest stay as they are
  // (no flicker, images and voice messages are not reloaded, a playing audio keeps playing)
  const tplEl = document.createElement("template");
  function makeEl(it) { tplEl.innerHTML = it.h; const el = tplEl.content.firstElementChild; el.dataset.k = it.k; el._h = it.h; return el; }
  function patch(box, items) {
    const old = new Map();
    Array.from(box.children).forEach((el) => { if (el.dataset && el.dataset.k && !old.has(el.dataset.k)) old.set(el.dataset.k, el); else el.remove(); });
    let ref = box.firstElementChild;
    items.forEach((it) => {
      let el = old.get(it.k);
      if (el) {
        old.delete(it.k);
        if (el._h !== it.h) { const n = makeEl(it); if (ref === el) ref = n; el.replaceWith(n); el = n; }
      } else el = makeEl(it);
      if (el === ref) ref = ref.nextElementSibling; else box.insertBefore(el, ref);
    });
    old.forEach((el) => el.remove());
  }
  const TICK1 = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.4 4.4L19 7.3"/></svg>';
  const TICK2 = '<svg viewBox="0 0 24 24"><path d="M2 12.5l4.4 4.4L16 7.3"/><path d="M10 15l1.9 1.9L21.5 7.3"/></svg>';
  const CLOCK = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><path d="M12 8.5V12l2.3 1.4"/></svg>';
  const WARN = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v5M12 16h.01"/></svg>';
  function tick(status) {
    if (!status) return "";
    const ic = status === "pending" ? CLOCK : status === "failed" ? WARN : status === "sent" ? TICK1 : TICK2;
    return `<span class="ib-tick ${esc(status)}">${ic}</span>`;
  }
  function bookingText(b, long) {
    if (!b) return "";
    const when = b.when === "now" ? "живёт сейчас" : b.when === "next" ? "заезд" : "был";
    return long
      ? `🏠 <a href="#" data-bk-open="${b.id || ""}"><b>${esc(b.apartment)}</b> · ${esc(dm(b.begin))}–${esc(dm(b.end))}</a> · ${when}${b.guest ? " · " + esc(b.guest) : ""}${b.pinned ? "" : b.by === "name" ? ' <span class="ib-muted">· по имени, не подтверждено</span>' : ' <span class="ib-muted">· по номеру, не подтверждено</span>'}`
      : `${esc(b.apartment)}`;
  }
  // chat list: every apartment the guest holds, with the stay dates — same dates are grouped («B-008, B-110 · 22–27.10»)
  function stayTags(c) {
    const st = (c.stays && c.stays.length) ? c.stays : (c.booking ? [c.booking] : []);
    const groups = [];
    st.forEach((b) => { const k = `${b.begin}|${b.end}|${b.when}`; let g = groups.find((x) => x.k === k); if (!g) { g = { k, b, apts: [] }; groups.push(g); } if (!g.apts.includes(b.apartment)) g.apts.push(b.apartment); });
    return groups.map((g) => `<span class="ib-tag ${g.b.when === "now" ? "now" : g.b.when === "past" ? "past" : ""}">${esc(g.apts.join(", "))} · ${esc(dm(g.b.begin))}–${esc(dm(g.b.end))}</span>`).join("");
  }
  let statuses = null;
  function loadStatuses() { if (statuses) return; req("/client-statuses").then((l) => { statuses = l || []; renderHead(); }).catch(() => { statuses = []; }); }

  // ---- chat list --------------------------------------------------------------
  function visibleChats() {
    let list = Array.from(S.chats.values());
    if (S.only === "unread") list = list.filter((c) => c.unread > 0 || (S.open && c.id === S.open.id));
    if (S.only === "mine") list = list.filter((c) => c.assignee === S.me.name);
    if (S.q) {
      const q = S.q.toLowerCase();
      const qd = S.q.replace(/\D/g, "");
      list = list.filter((c) => (c.title || "").toLowerCase().includes(q)
        || (qd && (c.phone || "").includes(qd))
        || (c.booking && ((c.booking.apartment || "").toLowerCase().includes(q) || (c.booking.guest || "").toLowerCase().includes(q))));
    }
    return list.sort((a, b) => (b.last_at || "").localeCompare(a.last_at || ""));
  }

  function rowHtml(c) {
    const out = c.last_dir === "out";
    const ai = out && S.ai && c.last_author === S.ai.author;
    const who = out && c.last_author ? `<i>${ai ? "✨ ИИ" : esc(String(c.last_author).split(" ")[0])}:</i> ` : "";
    const tags = stayTags(c) + (c.assignee ? `<span class="ib-tag who">${esc(c.assignee)}</span>` : "");
    return `<div class="ib-chat ${S.open && S.open.id === c.id ? "is-on" : ""} ${c.unread ? "unread" : ""}" data-chat="${c.id}"><div class="ib-chat__in">
      ${avatar(c)}
      <div class="ib-chat__body">
        <div class="ib-chat__top"><span class="ib-chat__name">${esc(c.title)}</span><span class="ib-chat__time">${out ? tick(c.last_status) : ""}${esc(shortWhen(c.last_at))}</span></div>
        <div class="ib-chat__bot"><span class="ib-chat__last">${who}${esc(c.last_text || "")}</span>${c.unread ? `<span class="ib-badge">${c.unread}</span>` : ""}</div>
        ${tags ? `<div class="ib-chat__tags">${tags}</div>` : ""}
      </div>
      ${c.unread ? `<button class="ib-done" data-done="${c.id}" title="Отметить обработанным без ответа" aria-label="Обработано">✓</button>` : ""}
    </div></div>`;
  }
  function renderList() {
    const list = visibleChats();
    const el = $("chat-list");
    const items = list.length ? list.map((c) => ({ k: "c" + c.id, h: rowHtml(c) }))
      : [{ k: "empty", h: `<div class="ib-list__empty">${S.q ? "Ничего не найдено" : S.only !== "all" ? "Пусто" : "Чатов пока нет — они появятся, как только WhatsApp будет подключён"}</div>` }];
    if (S.more) items.push({ k: "more", h: `<button class="ib-more ib-more--chats" id="more-chats" ${S.loadingMore ? "disabled" : ""}>${S.loadingMore ? "Загружаю…" : "Показать ещё"}</button>` });
    patch(el, items);
    // «нужен ответ» = the number of chats with unread>0 (not the sum of messages)
    let local = 0, mine = 0;
    S.chats.forEach((c) => { if (c.unread > 0) { local++; if (S.me && c.assignee === S.me.name) mine++; } });
    const total = S.needReply != null ? Math.max(S.needReply, local) : local;
    $("unread-total").textContent = total ? String(total) : "";
    $("mine-total").textContent = mine ? String(mine) : "";
    $("back-badge").textContent = total ? (total > 999 ? Math.round(total / 100) / 10 + "K" : String(total)) : "";
    document.title = (total ? `(${total}) ` : "") + "Чаты · Nova Home";
  }

  // next page of the chat list: chats older than the oldest one we have
  async function loadMoreChats() {
    if (S.loadingMore || !S.more) return;
    const all = Array.from(S.chats.values()).filter((c) => c.last_at).sort((a, b) => a.last_at.localeCompare(b.last_at));
    if (!all.length) { S.more = false; renderList(); return; }
    S.loadingMore = true;
    renderList();
    try {
      const d = await req(`/chats?limit=300&before=${encodeURIComponent(all[0].last_at)}`);
      const chats = (d && d.chats) || [];
      const fresh = chats.filter((c) => !S.chats.has(c.id));
      chats.forEach((c) => S.chats.set(c.id, c));
      S.more = fresh.length > 0 && (d.more != null ? !!d.more : chats.length >= 300);
      if (!fresh.length) toast("Это все чаты");
    } catch (e) {
      toast(e.message);
    } finally {
      S.loadingMore = false;
      renderList();
    }
  }

  // «✓ обработано» in the list: the chat is handled without a reply, the badge goes away
  async function markHandled(id, btn) {
    const c = S.chats.get(id);
    if (!c || !c.unread) return;
    if (btn) btn.disabled = true;
    try {
      await req(`/chats/${id}/read`, { method: "POST" });
      const cur = S.chats.get(id);
      if (cur && cur.unread) {
        cur.unread = 0;
        if (S.needReply != null) S.needReply = Math.max(0, S.needReply - 1);
      }
      if (S.open && S.open.id === id) { S.open = cur || S.open; renderHead(); }
      renderList();
    } catch (e) {
      toast(e.message);
      if (btn) btn.disabled = false;
    }
  }

  // ---- conversation -----------------------------------------------------------
  const nowLocalIso = () => { const d = new Date(); const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  function renderDraft(c) {
    const box = $("ai-draft"); if (!box) return;
    if (!c || !c.ai_draft) {
      // only «думает…» is shown; errors (a bad key, limits) stay in the AI settings page, not in the chat
      if (c && c.ai_last_status && /думает/.test(c.ai_last_status) && !/ошибк|error/i.test(c.ai_last_status)) { box.innerHTML = `<div class="ib-draft__status">✨ ИИ ${esc(c.ai_last_status)}</div>`; box.classList.remove("hidden"); return; }
      box.classList.add("hidden"); box.innerHTML = ""; return;
    }
    box.innerHTML = `<div class="ib-draft__head"><span>✨ Черновик ИИ${c.ai_note ? " · " + esc(c.ai_note.slice(0, 80)) : ""}</span><span>${esc((c.ai_draft_at || "").slice(11, 16))}</span></div>
      <div class="ib-draft__text">${esc(c.ai_draft)}</div>${(() => { let a = []; try { a = JSON.parse(c.ai_draft_photos || "[]"); } catch (e) { a = []; } return a.length ? `<div class="ib-draft__photos">📷 вместе с ответом уйдут фото: ${esc(a.join(", "))}</div>` : ""; })()}
      <div class="ib-draft__btns"><button class="primary" data-draft="send">Отправить</button><button data-draft="edit">Вставить и править</button><button data-draft="redo">Другой вариант</button><button data-draft="drop">✕ Убрать</button></div>`;
    box.classList.remove("hidden");
  }
  async function aiDraft() {
    if (!S.open) return;
    const btn = $("ai-btn"); if (btn) btn.disabled = true;
    const c = S.chats.get(S.open.id) || S.open;
    try {
      await req(`/chats/${S.open.id}/ai/draft`, { method: "POST" });  // queued: the draft arrives through the poll
      c.ai_last_status = (new Date()).toTimeString().slice(0, 5) + " · думает…"; c.ai_draft = null; renderDraft(c);
      toast("ИИ читает переписку, черновик появится здесь через 10–40 секунд");
    } catch (e) { toast(e.message); }
    finally { if (btn) btn.disabled = false; }
  }
  function renderHead() {
    const c = S.open && S.chats.get(S.open.id) || S.open;
    if (!c) return;
    $("conv-title").textContent = c.title;
    const av = avatar(c, true);
    if ($("conv-av")._h !== av) { $("conv-av").innerHTML = av; $("conv-av")._h = av; }
    $("conv-sub").textContent = [c.channel_name || (c.channel === "wa" || !c.channel ? "WhatsApp" : ""), c.phone ? "+" + c.phone : "", c.username ? "@" + c.username : "", c.push_name && c.push_name !== c.title ? "~" + c.push_name : ""].filter(Boolean).join(" · ");
    // AI assistant: the pending draft (the per-chat mode select is gone; the mode lives in the AI settings)
    const ab = $("ai-btn"); if (ab) ab.classList.toggle("hidden", !(S.ai && S.ai.enabled));
    renderDraft(c);
    const b = $("conv-booking");
    const stay = !c.booking && c.bk_stay ? c.bk_stay : null;
    const stayDates = stay && stay.checkin && stay.checkout ? `${esc(dm(stay.checkin))}–${esc(dm(stay.checkout))}` : "";
    const roomShort = stay && stay.room ? ((stay.room.match(/[A-Za-zА-Я]{1,2}-?\d{2,4}/g) || []).join(", ") || stay.room.slice(0, 40)) : "";
    const stayText = stay ? `<span class="ib-stay">Booking.com${stayDates ? ": " + stayDates : ""}${roomShort ? " · " + esc(roomShort) : ""}</span> <span class="ib-muted">· бронь в календаре не выбрана</span>` : "";
    const bkBtn = c.channel === "bk" ? `<button class="ib-link ib-bkinfo" id="bk-info" title="Все данные гостя и брони из экстранета">ℹ️ Данные Booking</button>` : "";
    const receipt = "";  // «гость видит не прочитано» is not shown any more: the ✓✓ button in the header does the job
    const d0 = new Date(); const today = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, "0")}-${String(d0.getDate()).padStart(2, "0")}`;
    const etaChip = c.booking && c.booking.begin >= today ? `<button class="ib-eta ${c.booking.eta ? "set" : ""}" id="bk-eta" title="Во сколько гость приедет — попадёт в утренний список для горничных">🕒 ${c.booking.eta ? "приедет в " + esc(c.booking.eta) + (c.booking.eta_note ? " · " + esc(c.booking.eta_note) : "") : "время приезда?"}</button>` : "";
    const docsBtn = c.booking ? `<button class="ib-eta ib-docsbtn" id="bk-docs" title="Отправить гостю квитанцию, подтверждение или счёт одним нажатием">📄 Документы</button>` : "";
    const bindOnly = !c.booking && !stay;
    b.innerHTML = bindOnly ? `<div class="ib-booking__row ib-bindrow">${bkBtn}<button class="ib-bind" id="bk-pick"><svg viewBox="0 0 24 24"><path d="M4 11l8-6 8 6v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M10 20v-5h4v5"/></svg>Привязать бронь</button></div>` + (c.client_notes ? `<div class="ib-notes">📝 ${esc(c.client_notes)}</div>` : "") : `<div class="ib-booking__row ${bkBtn ? "two" : ""}"><span>${c.booking ? bookingText(c.booking, true) : stayText}</span><span class="ib-booking__btns">${bkBtn}${c.booking && !c.booking.pinned ? `<button class="ib-link attn" id="bk-confirm" data-bk="${c.booking.id}" title="Бронь подобрана автоматически; после подтверждения по ней пойдут автосообщения гостю">✅ Подтвердить</button>` : ""}<button class="ib-link ${stay ? "attn" : ""}" id="bk-pick">${c.booking && c.booking.pinned ? "Изменить" : c.booking ? "Другая" : stay ? "Выбрать бронь" : "Привязать бронь"}</button></span></div>` + (receipt || etaChip || docsBtn ? `<div class="ib-booking__row ib-booking__rcpt">${receipt}${etaChip}${docsBtn}</div>` : "") + (c.client_notes ? `<div class="ib-notes">📝 ${esc(c.client_notes)}</div>` : "");
    // the pinned line under the header only when there is something to show (booking, Booking.com stay, notes)
    b.classList.toggle("hidden", false);
    const mp = $("m-pick").querySelector("span"); if (mp) mp.textContent = c.booking ? (c.booking.pinned ? "Изменить бронь" : "Другая бронь") : "Привязать бронь";
    $("receipt").classList.toggle("hidden", !c.receipt_pending);
    const st = $("cl-status");
    loadStatuses();
    const stNames = (statuses || []).map((s) => s.name);
    if (c.client_status && !stNames.includes(c.client_status)) stNames.push(c.client_status);
    st.innerHTML = `<option value="">Статус</option>` + stNames.map((n) => `<option value="${esc(n)}" ${n === c.client_status ? "selected" : ""}>${esc(n)}</option>`).join("");
    const col = ((statuses || []).find((s) => s.name === c.client_status) || {}).color;
    st.classList.toggle("empty", !c.client_status); st.classList.toggle("has", !!(c.client_status && col));
    st.style.backgroundColor = col ? col + "22" : ""; st.style.color = col || "";
  }

  const ICON = {
    reply: '<svg viewBox="0 0 24 24"><path d="M10 8L4 13l6 5"/><path d="M4 13h10a6 6 0 0 1 6 6"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16z"/><path d="M12.5 7.5l4 4"/></svg>',
    del: '<svg viewBox="0 0 24 24"><path d="M5 7h14M9 7V4h6v3M8 7l1 13h6l1-13"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  };
  // our sent message that the channel lets us change / delete at the guest's side
  const canEdit = (m) => m.direction === "out" && S.open && EDITABLE[S.open.channel] && ["sent", "delivered", "read"].includes(m.status) && m.wa_id && !String(m.wa_id).startsWith("local-") && !m.deleted_at;
  function msgHtml(m, g) {
    g = g || {};
    const out = m.direction === "out";
    const d = (m.at || "").slice(0, 10);
    const isAi = out && S.ai && m.author === S.ai.author;
    const name = g.showName && m.author ? `<div class="ib-m__name ${isAi ? "ai" : ""}">${isAi ? "✨ " : ""}${esc(m.author)}</div>` : "";
    const rowCls = (extra) => `ib-row ${out ? "out" : "in"} ${g.cont ? "cont" : ""} ${g.nxt ? "nxt" : "tail"} ${extra}`;
    if (m.kind === "call") {
      return `<div class="ib-row call" data-d="${d}"><div class="ib-m" data-mid="${m.id}"><div class="ib-m__b"><div class="ib-m__t">${esc(m.text || "📞 Пропущенный звонок")}</div><div class="ib-m__meta">${esc(hm(m.at))}</div></div></div></div>`;
    }
    if (m.deleted_at) {
      return `<div class="${rowCls("deleted")}" data-d="${d}"><div class="ib-m" data-mid="${m.id}"><div class="ib-m__b">${name}<div class="ib-m__t">🚫 Сообщение удалено</div><div class="ib-m__meta">${esc(hm(m.at))}</div></div></div></div>`;
    }
    let body = "";
    if (m.quoted_wa_id) {
      const q = S.msgs.find((x) => x.wa_id === m.quoted_wa_id);
      body += `<div class="ib-m__q" ${q ? `data-goto="${q.id}"` : ""}>${esc(q ? (q.text || kindLabel(q.kind)) : "Сообщение")}</div>`;
    }
    const url = m.media_url ? esc(m.media_url) : "";
    let media = false;
    if (m.kind === "image" || m.kind === "sticker") {
      body += url ? `<img class="ib-m__img" src="${url}" loading="lazy" decoding="async" alt="" data-zoom="${url}" ${m.kind === "sticker" ? 'style="max-width:160px"' : ""}/>` : `<div class="ib-m__doc">📷 <span>Фото</span></div>`;
      media = !!url;
    } else if (m.kind === "video") {
      body += url ? `<video class="ib-m__vid" src="${url}" controls preload="metadata" playsinline></video>` : `<div class="ib-m__doc">🎬 <span>Видео</span></div>`;
      media = !!url;
    } else if (m.kind === "audio") {
      body += url ? NHvoice.html(m, url) : `<div class="ib-m__doc">🎤 <span>Голосовое</span></div>`;
      if (m.transcript && !S.trOff.has(m.id)) body += `<div class="ib-m__tr">${esc(m.transcript)}</div>`;
    } else if (m.kind === "document") {
      const nm = m.file_name || "Файл";
      body += url ? `<a class="ib-m__doc" href="${url}" download="${esc(nm)}" target="_blank">📄 <span>${esc(nm)}</span></a>` : `<div class="ib-m__doc">📄 <span>${esc(nm)}</span></div>`;
    } else if (m.kind === "location" && m.lat != null) {
      body += `<a class="ib-m__doc" href="https://maps.google.com/?q=${encodeURIComponent(m.lat + "," + m.lng)}" target="_blank" rel="noopener">📍 <span>Локация на карте</span></a>`;
    } else if (m.kind === "contact") {
      body += `<div class="ib-m__doc">👤 <span>Контакт</span></div>`;
    }
    const caption = m.kind === "document" && m.text === m.file_name ? "" : m.text;
    if (caption) { body += `<div class="ib-m__t">${linkify(caption)}</div>`; media = false; }
    if (!body) body = `<div class="ib-m__t" style="color:var(--label-2)">${esc(m.kind === "other" ? "Это сообщение можно открыть только в телефоне" : kindLabel(m.kind))}</div>`;
    const noText = !caption && !!body && !/ib-m__t/.test(body);
    if (media && (name || m.quoted_wa_id)) media = false;
    const tools = canEdit(m) ? `${["text", "image", "video", "document"].includes(m.kind) && (m.text || m.kind === "text") ? `<button data-edit="${m.id}" title="Изменить">${ICON.edit}</button>` : ""}<button data-del="${m.id}" title="Удалить у гостя">${ICON.del}</button>` : "";
    const err = m.status === "failed"
      ? `<div class="ib-m__err">Не отправлено${m.error ? ": " + esc(m.error) : ""} · <button data-retry="${m.id}">повторить</button></div>` : "";
    const meta = `<div class="ib-m__meta">${m.edited_at ? `<span class="ib-m__edited" title="Сообщение изменили ${esc(hm(m.edited_at))}">изменено</span>` : ""}${esc(hm(m.at))}${out ? tick(m.status) : ""}</div>`;
    return `<div class="${rowCls(`${m.kind === "audio" && url && !caption ? "nt vo" : media ? "media" : noText ? "nt" : ""} ${m.edited_at ? "ed" : ""} ${m.reaction ? "has-react" : ""}`)}" data-d="${d}">
      <div class="ib-m" data-mid="${m.id}"><div class="ib-m__b">${name}${body}${meta}</div>
      ${m.reaction ? `<span class="ib-m__react">${esc(m.reaction)}</span>` : ""}
      <div class="ib-m__act"><button data-reply="${m.id}" title="Ответить">${ICON.reply}</button>${tools}</div><span class="ib-swr">${ICON.reply}</span></div>${err}</div>`;
  }
  const EDITABLE = { wa: "WhatsApp", tg: "Telegram", tgbot: "Telegram-бот" };  // channels where our sent messages can be edited / deleted
  function kindLabel(k) {
    return { image: "📷 Фото", video: "🎬 Видео", audio: "🎤 Голосовое", document: "📄 Файл", sticker: "Стикер", location: "📍 Локация", contact: "👤 Контакт", call: "📞 Пропущенный звонок" }[k] || "Сообщение";
  }

  // two messages belong to one group (no gap, one tail) when they go the same way, by the same
  // person, on the same day and less than 10 minutes apart
  const sameGroup = (a, b) => !!(a && b && a.direction === b.direction && a.kind !== "call" && b.kind !== "call"
    && (a.at || "").slice(0, 10) === (b.at || "").slice(0, 10) && (a.direction === "in" || (a.author || "") === (b.author || ""))
    && Math.abs(Date.parse(b.at) - Date.parse(a.at)) < 600000);
  function renderMsgs(keepScroll) {
    const el = $("msgs");
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    const prevH = el.scrollHeight;
    const prevTop = el.scrollTop;
    const L = S.msgs;
    const items = [];
    if (!S.noOlder && L.length) items.push({ k: "older", h: `<button class="ib-more" id="older">Загрузить раньше</button>` });
    else if (L.length && S.open && S.open.channel === "wa" && !S.loadingChat) {  // ours are over: the phone may have more
      const st = S.phone.get(S.open.id);
      items.push({ k: "older", h: st === "end" ? '<span class="ib-more">Раньше на телефоне ничего нет</span>'
        : `<button class="ib-more" id="older-phone" ${st ? "disabled" : ""}>${st ? "Спрашиваю у телефона…" : "Загрузить раньше с телефона"}</button>` });
    }
    let day = "";
    L.forEach((m, i) => {
      const d = (m.at || "").slice(0, 10);
      if (d !== day) { day = d; items.push({ k: "d" + d, h: `<div class="ib-day" data-d="${d}">${esc(dayLabel(m.at))}</div>` }); }
      const p = L[i - 1];
      const showName = m.direction === "out" && !!m.author && !(p && p.direction === "out" && (p.author || "") === (m.author || "") && (p.at || "").slice(0, 10) === d);
      items.push({ k: "m" + m.id, h: msgHtml(m, { cont: sameGroup(p, m), nxt: sameGroup(m, L[i + 1]), showName }) });
    });
    if (!L.length && !S.ups.some((u) => S.open && u.chatId === S.open.id)) items.push({ k: "none", h: `<div class="ib-day">${S.loadingChat ? "Загрузка…" : "Сообщений пока нет"}</div>` });
    const ups = S.ups.filter((u) => S.open && u.chatId === S.open.id && !upStored(u));
    ups.forEach((u) => items.push({ k: "up" + u.id, h: upHtml(u) }));
    patch(el, items);
    ups.forEach(paintUp);
    NHvoice.paintAll();
    progScroll = Date.now();
    if (keepScroll === "older") el.scrollTop = el.scrollHeight - prevH + prevTop;
    else if (keepScroll === "bottom" || atBottom) el.scrollTop = el.scrollHeight;
    else el.scrollTop = prevTop;
    if (S.open && L.length) {
      S.cache.delete(S.open.id);
      S.cache.set(S.open.id, { msgs: L, noOlder: S.noOlder });
      if (S.cache.size > 40) S.cache.delete(S.cache.keys().next().value);
    }
    onMsgScroll();
  }
  // «вниз» button with the number of guest messages that came while reading older ones
  function onMsgScroll() {
    const el = $("msgs");
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const lastId = S.msgs.length ? S.msgs[S.msgs.length - 1].id : 0;
    if (dist < 120) S.seen = lastId;
    const n = S.msgs.filter((m) => m.direction === "in" && m.id > (S.seen || 0)).length;
    $("down").classList.toggle("hidden", dist < 300);
    $("down-n").textContent = n ? String(n) : "";
  }
  // the date of the messages at the top while scrolling (Telegram's floating date)
  let fdayT = null, fdayRaf = 0, progScroll = 0;  // a scroll made by the page itself (render, keyboard) shows no date
  function floatDay() {
    fdayRaf = 0;
    if (Date.now() - progScroll < 250) return;
    const el = $("msgs"), f = $("fday");
    if (el.scrollTop < 40) { f.classList.add("hidden"); return; }
    const rows = el.children, top = el.scrollTop + el.offsetTop + 10;
    let lo = 0, hi = rows.length - 1, hit = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (rows[mid].offsetTop <= top) { hit = mid; lo = mid + 1; } else hi = mid - 1; }
    let d = "";
    for (let i = hit; i >= 0 && !d; i--) d = rows[i].dataset.d || "";
    if (!d) { f.classList.add("hidden"); return; }
    f.textContent = dayLabel(d + "T12:00:00");
    f.classList.remove("hidden", "fade");
    clearTimeout(fdayT);
    fdayT = setTimeout(() => f.classList.add("fade"), 1100);
  }

  // Phones: the chat is a full screen of its own, so it gets a history entry —
  // the OS/browser Back closes it (popstate) instead of leaving the section.
  const isPhone = () => window.innerWidth <= 760;
  // inside the CRM on a phone an open conversation takes the whole screen (the shell hides its header and tab bar)
  function tellConv(open) { if (/[?&]embed=1/.test(location.search) && window.parent !== window) { try { window.parent.postMessage({ nh: "conv", open }, location.origin); } catch (e) { /* ignore */ } } }
  let histPushed = false;  // the open chat's history entry is ours: ← does history.back()

  // one request per chat at a time; a press on a row starts it before the finger is lifted
  const pref = new Map();
  function fetchChat(id) {
    const c = pref.get(id);
    if (c && Date.now() - c.t < 8000) return c.p;
    const p = req(`/chats/${id}`);
    pref.set(id, { t: Date.now(), p });
    p.catch(() => pref.delete(id));
    return p;
  }
  // the newest chats are loaded in the background after start, one by one
  function prefetchTop() {
    const ids = visibleChats().slice(0, 8).map((c) => c.id).filter((id) => !S.cache.has(id));
    const next = () => {
      const id = ids.shift();
      if (!id || document.visibilityState !== "visible") return;
      fetchChat(id).then((d) => { if (!S.cache.has(id) && !(S.open && S.open.id === id)) S.cache.set(id, { msgs: d.messages, noOlder: d.messages.length < 60 }); })
        .catch(() => {}).finally(() => setTimeout(next, 150));
    };
    next();
  }

  async function openChat(id) {
    const c = S.chats.get(id);
    const cached = S.cache.get(id);
    S.open = c || { id };
    S.msgs = cached ? cached.msgs.slice() : [];
    S.noOlder = cached ? cached.noOlder : true;
    S.loadingChat = !cached;
    S.seen = S.msgs.length ? S.msgs[S.msgs.length - 1].id : 0;
    $("tools").classList.remove("open");
    setReply(null);
    $("empty").classList.add("hidden");
    $("conv").classList.remove("hidden");
    NHvoice.place();
    $("ib").classList.add("show-conv");
    tellConv(true);
    renderHead();
    renderList();
    renderMsgs("bottom");
    if (infoOpen()) { if (window.innerWidth >= 1120) openInfo(); else closeInfo(); }
    try {
      const st = history.state;
      if (st && st.chat) {  // already on a chat entry (reload, forward, chat → chat): reuse it
        histPushed = true;
        if (st.chat !== id) history.replaceState({ chat: id }, "", "#chat=" + id);
      } else if (isPhone()) {
        history.pushState({ chat: id }, "", "#chat=" + id);
        histPushed = true;
      } else {
        histPushed = false;
        history.replaceState(null, "", "#chat=" + id);
      }
    } catch (e) { /* ignore */ }
    try {
      const d = await fetchChat(id);
      pref.delete(id);
      if (!S.open || S.open.id !== id) return;  // another chat was opened meanwhile
      S.chats.set(id, d.chat);
      S.open = d.chat;
      const fresh = d.messages || [];
      // the cached part joins the fresh page only when they overlap; otherwise the fresh page replaces it
      if (S.msgs.length && fresh.length && S.msgs.some((m) => m.id === fresh[0].id)) mergeMsgs(fresh);
      else { S.msgs = fresh.slice(); S.noOlder = fresh.length < 60; }
      S.loadingChat = false;
      renderHead();
      renderMsgs(cached ? undefined : "bottom");
      repoll();  // the waiting poll does not know about this chat yet
    } catch (e) {
      if (S.open && S.open.id === id) { S.loadingChat = false; renderMsgs(); toast(e.message); }
    }
    if (S.open && S.open.id === id && !isPhone()) $("text").focus();
  }

  // Opening a chat does NOT clear its unread badge: the badge means «needs an
  // answer» and goes away only when someone replies or presses ✓✓ («обработано»).

  async function loadOlder() {
    if (!S.open || S.loadingOlder || S.noOlder || !S.msgs.length) return;
    S.loadingOlder = true;
    const id = S.open.id;
    try {
      const d = await req(`/chats/${id}?before=${S.msgs[0].id}`);
      if (!S.open || S.open.id !== id) return;  // another chat is open now
      const have = new Set(S.msgs.map((m) => m.id));
      const older = d.messages.filter((m) => !have.has(m.id));
      S.noOlder = d.messages.length < 60;
      S.msgs = older.concat(S.msgs);
      renderMsgs("older");
    } catch (e) {
      toast(e.message);
    } finally {
      S.loadingOlder = false;
    }
  }

  async function loadFromPhone() {
    const id = S.open && S.open.id;
    if (!id || S.phone.get(id)) return;
    const again = () => { if (S.open && S.open.id === id) renderMsgs(); };
    S.phone.set(id, "wait"); again();
    try {
      const d = await req(`/chats/${id}/phone-history`, { method: "POST" });
      if (d.count || !d.answered) S.phone.delete(id); else S.phone.set(id, "end");
      if (!d.answered) toast("Телефон не ответил. Проверьте, что он включён и в сети, и попробуйте ещё раз");
      else if (d.count) toast(`Загружено: ${NH.common.plural(d.count, "сообщение", "сообщения", "сообщений")}`);  // they arrive with the next poll
    } catch (e) { S.phone.delete(id); toast(e.message); }
    again();
  }

  function closeChat(fromHistory) {
    if (!fromHistory && histPushed) {  // ← on a phone: go back; popstate finishes the close
      histPushed = false;
      try { history.back(); return; } catch (e) { /* fall through */ }
    }
    histPushed = false;
    S.open = null;
    closeInfo();
    $("tools").classList.remove("open");
    $("ib").classList.remove("show-conv");
    tellConv(false);
    $("conv").classList.add("hidden");
    NHvoice.place();
    $("empty").classList.remove("hidden");
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* ignore */ }
    renderList();
  }

  function mergeMsgs(list) {
    let changed = false;
    list.forEach((m) => {
      const i = S.msgs.findIndex((x) => x.id === m.id);
      if (i >= 0) S.msgs[i] = m;
      else S.msgs.push(m);
      changed = true;
    });
    if (changed) S.msgs.sort((a, b) => (a.at || "").localeCompare(b.at || "") || a.id - b.id);
    return changed;
  }

  // ---- sending -------------------------------------------------------------------
  function setEdit(m) {
    S.editing = m || null;
    const bar = $("reply-bar");
    if (m) {
      S.reply = null;
      bar.classList.remove("hidden");
      bar.querySelector("b").textContent = "Изменение сообщения:";
      $("reply-text").textContent = m.text || "";
      const ta = $("text"); ta.value = m.text || ""; autosize(); ta.focus();
    } else {
      bar.querySelector("b").textContent = "Ответ на:";
      bar.classList.toggle("hidden", !S.reply);
      if (!S.reply) { $("text").value = ""; autosize(); }
    }
  }
  function setReply(m) {
    if (S.editing) setEdit(null);
    S.reply = m;
    $("reply-bar").classList.toggle("hidden", !m);
    if (m) {
      $("reply-text").textContent = m.text || kindLabel(m.kind);
      $("text").focus();
    }
  }

  // template variables that stayed unfilled ({имя} when the chat has no name) and
  // [placeholders] the operator was supposed to type over — asked about before sending
  const unfilled = (text) => NH.common.unresolved(text);
  function confirmUnfilled(text) {
    const left = unfilled(text);
    return !left.length || confirm(`В тексте остались незаполненные поля: ${left.join(", ")}. Отправить как есть?`);
  }
  // the composer text (and the reply quote) back after a failed send
  function restoreDraft(text, reply, chatId) {
    const ta = $("text");
    if (!text) return;
    ta.value = ta.value.trim() ? text + "\n" + ta.value : text;
    autosize();
    if (reply && !S.reply && S.open && S.open.id === chatId) setReply(reply);
  }

  let sending = false;
  async function sendText() {
    const ta = $("text");
    const text = ta.value.trim();
    if (!text || !S.open || sending) return;
    if (!confirmUnfilled(text)) return;
    if (S.editing) {  // the same text box: save the change instead of sending a new message
      const ed = S.editing;
      if (text === (ed.text || "")) { setEdit(null); return; }
      sending = true; $("send").disabled = true;
      try { const m = await req(`/messages/${ed.id}`, { method: "PATCH", json: { text } }); setEdit(null); mergeMsgs([m]); renderMsgs(); toast("Изменено"); }
      catch (e) { toast(e.message); }
      finally { sending = false; $("send").disabled = false; }
      return;
    }
    sending = true;
    $("send").disabled = true;
    const chatId = S.open.id;
    const reply = S.reply;
    const quoted = reply && reply.wa_id && !reply.wa_id.startsWith("local-") ? reply.wa_id : null;
    ta.value = "";
    autosize();
    setReply(null);
    try {
      const m = await req(`/chats/${chatId}/send`, { method: "POST", json: { text, quoted_id: quoted } });
      if (m && S.open && S.open.id === chatId) { mergeMsgs([m]); renderMsgs("bottom"); }
    } catch (e) {
      toast(e.message);
      restoreDraft(text, reply, chatId);
      pollNow();
    } finally {
      sending = false;
      $("send").disabled = false;
    }
  }

  // ---- files: the paperclip, paste and drag & drop all go through one window «Отправить файлы» (v165)
  const FILE_MAX = 30 * 1024 * 1024, FILES_N = 10;
  let up = null;  // {chatId, title, files, caption}: what the open window will send
  const sizeOf = (n) => n >= 1048576 ? (n / 1048576).toFixed(1).replace(".", ",") + " МБ" : Math.max(1, Math.round(n / 1024)) + " КБ";
  const CROSS = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const extOf = (f) => ((f.name || "").includes(".") ? f.name.split(".").pop() : "файл").slice(0, 4).toUpperCase();
  const filesOpen = () => !!up && !$("modal").classList.contains("hidden") && !!$("up-list");
  function askFiles(list, dirs) {
    let files = Array.from(list || []);
    const big = files.filter((f) => f.size > FILE_MAX), empty = files.filter((f) => !f.size);
    files = files.filter((f) => f.size && f.size <= FILE_MAX);
    if (dirs) toast("Папку отправить нельзя, выберите файлы внутри неё");
    else if (big.length) toast(`Больше 30 МБ, не отправить: ${big.map((f) => f.name).join(", ")}`);
    else if (empty.length) toast(`Пустой файл: ${empty.map((f) => f.name).join(", ")}`);
    if (!files.length) return;
    if (filesOpen()) { up.caption = $("up-cap").value; up.files.push(...files); }
    else {
      if (!S.open) return;
      const c = S.chats.get(S.open.id) || S.open;
      up = { chatId: S.open.id, title: c.title || "", files, caption: S.editing ? "" : $("text").value.trim(), draft: S.editing ? "" : $("text").value };
    }
    if (up.files.length > FILES_N) { up.files.length = FILES_N; toast(`За один раз до ${FILES_N} файлов`); }
    drawFiles();
  }
  function drawFiles() {
    const n = up.files.length, u = up;
    $("modal").classList.remove("hidden");
    $("modal-card").innerHTML = `<div class="ib-up__h"><button class="ib-icon" data-close aria-label="Отмена">${CROSS}</button><div><b>${NH.common.plural(n, "файл", "файла", "файлов")}</b><small>${esc(u.title)}</small></div><button class="ib-icon" data-up-add aria-label="Добавить файл" title="Добавить файл"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button></div>
      <div class="ib-up ${n === 1 ? "one" : ""}" id="up-list">${u.files.map((f, i) => `<div class="ib-up__f"><span class="ib-up__pic" data-pic="${i}">${esc(extOf(f))}</span><span class="ib-up__n"><b>${esc(f.name || "Фото")}</b><small>${sizeOf(f.size)}</small></span>${n > 1 ? `<button class="ib-icon" data-up-del="${i}" aria-label="Убрать">${CROSS}</button>` : ""}</div>`).join("")}</div>
      <div class="ib-up__c"><textarea id="up-cap" rows="1" maxlength="1000" placeholder="Добавить подпись…"></textarea><button class="ib-icon ib-emobtn" id="up-emo" title="Эмодзи" aria-label="Эмодзи">${$("emo-btn").innerHTML}</button><button class="ib-send" id="up-go" aria-label="Отправить" title="Отправить"><svg viewBox="0 0 24 24"><path d="M4 12l16-8-6 16-2.5-6.5z"/></svg></button></div>`;
    u.files.forEach((f, i) => {
      if (!/^image\//.test(f.type)) return;
      const img = new Image(), url = URL.createObjectURL(f);
      img.onload = () => { URL.revokeObjectURL(url); const p = document.querySelector(`[data-pic="${i}"]`); if (p && up === u && u.files[i] === f) { p.textContent = ""; p.appendChild(img); p.classList.add("img"); } };
      img.onerror = () => URL.revokeObjectURL(url);  // HEIC on a computer: the type stays in place of the picture
      img.src = url;
    });
    const cap = $("up-cap");
    const grow = () => { cap.style.height = "auto"; cap.style.height = Math.min(cap.scrollHeight, 130) + "px"; };
    cap.value = u.caption; grow();
    cap.addEventListener("input", () => { u.caption = cap.value; grow(); });
    cap.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.innerWidth > 760) { e.preventDefault(); sendFiles(); } });
    cap.addEventListener("paste", pasteFiles);
    $("up-emo").addEventListener("click", () => NHemoji.toggle($("up-emo"), cap));
    $("up-go").addEventListener("click", sendFiles);
    $("modal-card").onclick = (e) => {
      if (e.target.closest("[data-up-add]")) { $("file").click(); return; }
      const d = e.target.closest("[data-up-del]");
      if (!d) return;
      u.files.splice(parseInt(d.dataset.upDel, 10), 1);
      if (u.files.length) drawFiles(); else closeModal();
    };
    if (!matchMedia("(pointer:coarse)").matches) { cap.focus(); cap.setSelectionRange(cap.value.length, cap.value.length); }
  }
  function pasteFiles(e) {
    const f = e.clipboardData && e.clipboardData.files;
    if (f && f.length) { e.preventDefault(); askFiles(f); }
  }
  function sendFiles() {
    if (!filesOpen()) return;
    const u = up;
    u.caption = $("up-cap").value.trim();
    if (u.caption.length > 1000) { toast("Подпись длиннее 1000 знаков. Отправьте её отдельным сообщением"); return; }
    if (!confirmUnfilled(u.caption)) return;
    up = null;
    closeModal();
    if (u.draft && S.open && S.open.id === u.chatId && $("text").value === u.draft) { $("text").value = ""; autosize(); }  // it became the caption
    u.files.forEach((f, i) => S.ups.push({ id: ++upN, chatId: u.chatId, title: u.title, file: f, name: f.name || "file", caption: i ? "" : u.caption, state: "wait", sent: 0, after: 0, url: /^image\//.test(f.type) ? URL.createObjectURL(f) : "" }));
    renderUps(u.chatId, "bottom");
    nextUp();
  }
  // ---- files on their way: a bubble at the end of the chat with percent, megabytes and «отменить»; one file at a time, in order
  let upN = 0;
  const lastId = (chatId) => S.open && S.open.id === chatId && S.msgs.length ? S.msgs[S.msgs.length - 1].id : 0;
  const renderUps = (chatId, how) => { if (S.open && S.open.id === chatId) renderMsgs(how); };
  function dropUp(u) { S.ups = S.ups.filter((x) => x !== u); if (u.url) URL.revokeObjectURL(u.url); }
  // the server stores the message before the messenger takes it: from that moment its own bubble is the one to show
  const upStored = (u) => (u.state === "guest" || u.state === "fail") && S.msgs.some((m) => m.direction === "out" && m.id > u.after && m.file_name && u.name.startsWith(m.file_name));
  function upHtml(u) {
    const bad = u.state === "fail";
    const cancel = u.state === "wait" || u.state === "up";
    return `<div class="ib-row out tail ib-upb ${esc(u.state)}" data-up="${u.id}"><div class="ib-m"><div class="ib-m__b"><div class="ib-upb__f"><span class="ib-upb__pic">${u.url ? `<img src="${u.url}" alt="" onerror="this.remove()">` : ""}<button ${cancel ? `data-up-stop="${u.id}" aria-label="Отменить отправку" title="Отменить"` : "disabled"}><svg class="ring" viewBox="0 0 44 44"><circle cx="22" cy="22" r="19"/><circle class="v" cx="22" cy="22" r="19" pathLength="100"/></svg>${cancel ? CROSS : bad ? WARN : TICK1}</button></span><span class="ib-up__n"><b>${esc(u.name)}</b><small data-up-t></small></span></div>${u.caption ? `<div class="ib-m__t">${esc(u.caption)}</div>` : ""}${bad ? `<div class="ib-upb__b"><button data-up-again="${u.id}">Повторить</button><button data-up-rm="${u.id}">Убрать</button></div>` : ""}</div></div></div>`;
  }
  function paintUp(u) {
    const el = document.querySelector(`[data-up="${u.id}"]`);
    if (!el) return;
    const pct = Math.min(100, Math.floor(u.sent / u.file.size * 100));
    el.querySelector(".v").style.strokeDashoffset = 100 - (u.state === "wait" ? 0 : Math.max(pct, 3));
    el.querySelector("[data-up-t]").textContent = u.state === "wait" ? `В очереди · ${sizeOf(u.file.size)}` : u.state === "up" ? `${pct}% · ${mb(u.sent)} из ${sizeOf(u.file.size)}`
      : u.state === "guest" ? "Загружен, отправляем гостю…" : u.err;
  }
  const mb = (n) => n ? sizeOf(n) : "0";
  function nextUp() {
    if (S.ups.some((x) => x.state === "up" || x.state === "guest")) return;
    const u = S.ups.find((x) => x.state === "wait");
    if (!u) return;
    u.state = "up"; u.sent = 0; u.after = Math.max(u.after, lastId(u.chatId));
    renderUps(u.chatId);
    const x = u.xhr = new XMLHttpRequest();
    let quiet = null;
    const alive = (ms) => { clearTimeout(quiet); quiet = setTimeout(() => { u.quiet = true; x.abort(); }, ms); };  // no limit for the whole file, only for silence
    const done = (err) => {
      clearTimeout(quiet);
      if (!S.ups.includes(u)) { nextUp(); return; }  // cancelled
      if (!err) dropUp(u);
      else if (x.status === 424) { dropUp(u); toast(`${u.title}: файл не отправлен. ${err}`); }  // stored as a failed message with its own «повторить»
      else { u.state = "fail"; u.err = err; if (!S.open || S.open.id !== u.chatId) toast(`${u.title}: ${u.name} не отправлен. ${err}`); }
      renderUps(u.chatId, err ? undefined : "bottom");
      if (err) pollNow();
      nextUp();
    };
    x.open("POST", `${API}/chats/${u.chatId}/file`);
    const h = Object.assign({}, headers(), { "Content-Type": u.file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(u.name), "X-Caption": encodeURIComponent(u.caption) });
    Object.keys(h).forEach((k) => x.setRequestHeader(k, h[k]));
    x.upload.onprogress = (e) => { u.sent = Math.min(e.loaded, u.file.size); alive(60000); paintUp(u); };
    x.upload.onload = () => { u.sent = u.file.size; u.state = "guest"; alive(240000); renderUps(u.chatId); };
    x.onload = () => {
      let d = null;
      try { d = JSON.parse(x.responseText); } catch (e) { /* a gateway page */ }
      if (x.status >= 200 && x.status < 300) {
        S.ups.forEach((o) => { if (o.chatId === u.chatId && d) o.after = Math.max(o.after, d.id || 0); });
        if (d && S.open && S.open.id === u.chatId) mergeMsgs([d]);
        done("");
      } else done((d && typeof d.detail === "string" && d.detail) || `Сервер не ответил (ошибка ${x.status}).`);
    };
    const lost = () => done(u.state === "guest" ? "Нет ответа сервера. Проверьте чат перед повтором" : u.quiet ? "Связь пропала" : "Нет связи с сервером");
    x.onerror = lost; x.onabort = lost;
    alive(60000);
    x.send(u.file);
  }
  function upClick(e) {
    const b = e.target.closest("[data-up-stop],[data-up-again],[data-up-rm]");
    if (!b) return false;
    const u = S.ups.find((q) => q.id === parseInt(b.dataset.upStop || b.dataset.upAgain || b.dataset.upRm, 10));
    if (!u) return true;
    if (b.dataset.upAgain) { u.state = "wait"; u.quiet = false; renderUps(u.chatId); nextUp(); return true; }
    if (u.state === "guest") return true;
    const live = u.state === "up";
    dropUp(u); renderUps(u.chatId);
    if (live) u.xhr.abort();
    return true;
  }
  // drag & drop from any app or folder onto the open chat
  function bindDrop() {
    let own = false, t = null;
    const hasFiles = (e) => !own && e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    const hide = () => { clearTimeout(t); $("drop").classList.add("hidden"); };
    document.addEventListener("dragstart", () => { own = true; });  // a picture of the chat itself is not a new file
    document.addEventListener("dragend", () => { own = false; });
    document.addEventListener("dragover", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();  // otherwise the browser leaves the page and opens the file
      const busy = !$("modal").classList.contains("hidden") && !filesOpen();
      const ok = !busy && (filesOpen() || (S.open && e.target.closest && e.target.closest("#conv")));
      e.dataTransfer.dropEffect = ok ? "copy" : "none";
      if (!ok) { hide(); return; }
      if (!filesOpen()) { $("drop-to").textContent = (S.chats.get(S.open.id) || S.open).title || ""; $("drop").classList.remove("hidden"); }
      clearTimeout(t); t = setTimeout(hide, 700);  // the file was carried out of the window
    });
    document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) hide(); });
    document.addEventListener("drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); hide();
      if (!filesOpen() && (!$("modal").classList.contains("hidden") || !S.open || !e.target.closest("#conv"))) return;
      const ent = Array.from(e.dataTransfer.items || []).filter((x) => x.kind === "file").map((x) => x.webkitGetAsEntry && x.webkitGetAsEntry());
      const files = Array.from(e.dataTransfer.files), dirs = ent.some((x) => x && x.isDirectory);
      window.focus();
      askFiles(ent.length === files.length ? files.filter((f, i) => !(ent[i] && ent[i].isDirectory)) : files, dirs);
    });
  }

  // ---- quick commands: «/wifi» in the composer → template with variables ----
  function fillVars(text) {
    const c = S.open && (S.chats.get(S.open.id) || S.open) || {};
    const b = c.booking || {};
    return NH.common.fillVars(text, { name: b.guest || c.title, apartment: b.apartment, checkin: b.begin, checkout: b.end, arrival_time: b.arrival_time,
      departure_time: b.departure_time, nights: b.nights, amount: b.amount, phone: c.phone, times: b.default_times });
  }

  let tpls = [];
  let cmdSel = 0;
  function loadTpls() {
    return req("/templates").then((l) => { tpls = l || []; }).catch(() => {});
  }
  function cmdMatches() {
    const v = $("text").value;
    if (!v.startsWith("/") || /\s/.test(v)) return [];
    const q = v.slice(1).toLowerCase();
    return tpls.filter((t) => (t.command && t.command.toLowerCase().startsWith(q)) || (!q && t.command)
      || (q && (t.title || "").toLowerCase().includes(q))).slice(0, 8);
  }
  function renderCmd() {
    let box = $("cmd-box");
    const list = cmdMatches();
    if (!list.length) { if (box) box.remove(); return; }
    if (!box) {
      box = document.createElement("div");
      box.id = "cmd-box";
      box.className = "ib-cmd";
      $("conv").insertBefore(box, document.querySelector(".ib-compose"));
      box.addEventListener("mousedown", (e) => {
        const it = e.target.closest("[data-cmd]");
        if (it) { e.preventDefault(); useCmd(parseInt(it.dataset.cmd, 10)); }
      });
    }
    cmdSel = Math.min(cmdSel, list.length - 1);
    box.innerHTML = list.map((t, i) => `<div class="ib-cmd__it ${i === cmdSel ? "is-on" : ""}" data-cmd="${t.id}">
      <b>${t.command ? "/" + esc(t.command) : "—"}</b><span>${esc(t.title || "")}</span><small>${esc((t.text || "").slice(0, 90))}</small></div>`).join("");
  }
  function useCmd(id) {
    const t = tpls.find((x) => x.id === id);
    if (!t) return;
    const ta = $("text");
    ta.value = fillVars(t.text);
    const box = $("cmd-box");
    if (box) box.remove();
    autosize();
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function autosize() {
    const ta = $("text");
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 160) + "px";
  }

  // ---- polling ---------------------------------------------------------------------
  let pollTimer = null;
  let polling = false;
  let pollCtl = null;  // the long-poll in flight: aborted when another chat is opened
  let lastIncoming = null;
  let stopped = false;  // 403 from the poll: the session is gone, no point retrying every 4 s
  function showDenied() {
    stopped = true;
    clearTimeout(pollTimer);
    const p = $("denied-text");
    if (p && EMBED) p.textContent = "Сессия истекла — войдите в CRM заново";
    $("denied").classList.remove("hidden");
    if (EMBED) { try { window.parent.postMessage({ nh: "denied" }, location.origin); } catch (e) { /* ignore */ } }
  }
  function repoll() { if (pollCtl) { try { pollCtl.abort(); } catch (e) { /* ignore */ } } else pollNow(); }
  async function pollNow() {
    if (polling || stopped) return;
    polling = true;
    clearTimeout(pollTimer);
    const since = S.rev, reqChat = S.open ? S.open.id : null;
    pollCtl = typeof AbortController !== "undefined" ? new AbortController() : null;
    try {
      // long-poll: the server answers at once when something changed, otherwise
      // holds the request up to 25 s — far fewer round trips over the tunnel
      // always long-poll while visible (on an empty base rev is 0 and the old «since &&» made this a 300 ms loop)
      const d = await req(`/poll?since=${since}${reqChat ? "&chat=" + reqChat : ""}${document.visibilityState === "visible" ? "&wait=25" : ""}`, pollCtl ? { signal: pollCtl.signal } : undefined);
      if (S.open && S.open.id !== reqChat && d.chats.some((c) => c.id === S.open.id)) {
        // another chat was opened while this request waited: its new messages are
        // not in this answer — keep `since` so the next poll (with the chat) brings them
        d.rev = since;
      }
      if (d.rev < S.rev) {  // DB was reset — start over
        S.rev = 0;
        S.chats.clear();
      }
      let ping = false;
      d.chats.forEach((c) => {
        const old = S.chats.get(c.id);
        if (c.last_dir === "in" && c.unread && (!old || old.last_at !== c.last_at) && S.rev) ping = true;
        S.chats.set(c.id, c);
      });
      S.rev = d.rev;
      const nrChanged = typeof d.need_reply === "number" && d.need_reply !== S.needReply;
      if (nrChanged) S.needReply = d.need_reply;
      // messages belong to the chat this request asked for — never to one opened meanwhile
      if (S.open && S.open.id === reqChat && d.messages && d.messages.length) {
        mergeMsgs(d.messages);
        renderMsgs();
      }
      if (d.chats.length || nrChanged) {
        renderList();
        if (S.open && d.chats.some((c) => c.id === S.open.id)) renderHead();
      }
      if (ping) beep();
      pollFailed = false;
    } catch (e) {
      pollFailed = !(e && e.name === "AbortError");
      if (e.status === 403) showDenied();
    } finally {
      pollCtl = null;
      polling = false;
      if (!stopped) pollTimer = setTimeout(pollNow, pollFailed ? 4000 : document.visibilityState === "visible" ? 300 : 30000);
    }
  }
  let pollFailed = false;

  const EMBED = /[?&]embed=1/.test(location.search);
  if (EMBED && NH.eye) NH.eye.start({ words: true });  // «Скрыть данные» of the CRM
  function beep() {
    if (EMBED) return; // the CRM shell plays the sound and shows the popup
    const now = Date.now();
    if (lastIncoming && now - lastIncoming < 3000) return;
    lastIncoming = now;
    try {
      const ctx = beep.ctx || (beep.ctx = new (window.AudioContext || window.webkitAudioContext)());
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
      o.connect(g).connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.4);
    } catch (e) { /* no audio */ }
  }

  function closeModal() {
    NHemoji.close();
    $("modal").classList.add("hidden");
    $("modal-card").onclick = null;
  }

  // ---- templates -------------------------------------------------------------------
  async function openTemplates() {
    $("modal").classList.remove("hidden");
    $("modal-card").innerHTML = "<p>Загрузка…</p>";
    let list = [];
    try { list = await req("/templates"); tpls = list; } catch (e) { toast(e.message); }
    $("modal-card").innerHTML = `<h3>Шаблоны ответов</h3>
      <p>Нажмите на шаблон, чтобы вставить его. В поле сообщения можно набрать «/» и начало команды. Переменные {имя} {объект} {заезд} {выезд} подставляются из брони гостя.</p>
      <div>${list.map((t) => `<div class="ib-tpl"><div class="ib-tpl__body" data-tpl-use="${t.id}"><b>${t.command ? '<i class="ib-cmdtag">/' + esc(t.command) + '</i> ' : ""}${esc(t.title)}</b><span>${esc(t.text)}</span></div>
        <button class="ib-icon" data-tpl-del="${t.id}" title="Удалить"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>`).join("") || '<p>Пока нет шаблонов.</p>'}</div>
      <h3 style="margin-top:14px;font-size:16px">Новый шаблон</h3>
      <input class="ib-field" id="tpl-cmd" placeholder="Команда, например wifi (необязательно)" maxlength="30" />
      <input class="ib-field" id="tpl-title" placeholder="Название (например: Инструкция заезда)" maxlength="60" />
      <textarea class="ib-field" id="tpl-text" placeholder="Текст сообщения"></textarea>
      <div class="ib-row"><button class="ib-btn" data-close>Закрыть</button><button class="ib-btn primary" data-tpl-add>Сохранить</button></div>`;
    $("modal-card").dataset.tpls = JSON.stringify(list);
  }

  function copyText(t) {
    const done = () => toast("Скопировано");
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, () => fallback());
    else fallback();
    function fallback() { const ta = document.createElement("textarea"); ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); done(); } catch (e) { /* ignore */ } ta.remove(); }
  }

  // ---- guest card: a panel beside the chat (a full screen on a phone), as «User Info» in Telegram -------------
  let info = null;  // {id, g: CRM fields, files, tab}
  const INFO = {
    phone: ["Телефон", "#34C759", '<path d="M7 3.5h3l1.5 4-2 1.5a12 12 0 0 0 5.5 5.5l1.5-2 4 1.5v3a2.5 2.5 0 0 1-2.7 2.5A17 17 0 0 1 4.5 6.2 2.5 2.5 0 0 1 7 3.5z"/>'],
    phone2: ["Доп. телефон", "#34C759", ""],
    telegram: ["Telegram", "#2AABEE", '<circle cx="12" cy="12" r="3.5"/><path d="M15.5 8.5v5a2.2 2.2 0 0 0 4.4 0V12a8 8 0 1 0-3 6.2"/>'],
    instagram: ["Instagram", "#E1306C", '<rect x="4.5" y="4.5" width="15" height="15" rx="4.5"/><circle cx="12" cy="12" r="3.5"/><path d="M16.3 7.7v.01"/>'],
    email: ["Почта", "#5B47E0", '<rect x="3.5" y="6" width="17" height="12.5" rx="2.5"/><path d="M4.5 8l7.5 5.5L19.5 8"/>'],
    city: ["Город, страна", "#FF9500", '<path d="M12 20.5s6.5-5.8 6.5-10.5a6.5 6.5 0 1 0-13 0c0 4.7 6.5 10.5 6.5 10.5z"/><circle cx="12" cy="10" r="2.3"/>'],
    lang: ["Язык", "#30B0C7", '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c4.5 5 4.5 11 0 16M12 4c-4.5 5-4.5 11 0 16"/>'],
    notes: ["Особенности", "#8E8E93", '<rect x="5" y="4" width="14" height="16" rx="2.5"/><path d="M8.5 9h7M8.5 12.5h7M8.5 16h4"/>'],
    status: ["Статус", "#AF52DE", '<path d="M4.5 5v6.5l8 8 7-7-8-8H5z"/><path d="M8.5 8.5v.01"/>'],
    home: ["", "#5B47E0", '<path d="M4 11l8-6 8 6v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M10 20v-5h4v5"/>'],
  };
  INFO.phone2[2] = INFO.phone[2];
  const infoIc = (k) => `<span class="ib-gi__ic" style="background:${INFO[k][1]}"><svg viewBox="0 0 24 24">${INFO[k][2]}</svg></span>`;
  const nights = (b) => Math.max(1, Math.round((new Date(b.end) - new Date(b.begin)) / 864e5));
  const infoOpen = () => !!info && !$("info").classList.contains("hidden");
  function closeInfo() { info = null; $("info").classList.add("hidden"); }
  async function openInfo(toggle) {
    if (!S.open) return;
    const id = S.open.id;
    if (toggle && infoOpen() && info.id === id) { closeInfo(); return; }
    const my = info = { id, g: null, files: null, tab: "" };
    const l = $("msgs"), end = l.scrollHeight - l.scrollTop - l.clientHeight < 80;
    $("info").classList.remove("hidden");
    if (end) l.scrollTop = l.scrollHeight;  // the thread became narrower, its last message stays in sight
    drawInfo();
    loadStatuses();
    const [g, files] = await Promise.all([req(`/chats/${id}/client`).catch((e) => { toast(e.message); return {}; }), req(`/chats/${id}/shared`).catch(() => null)]);
    if (info !== my) return;
    my.g = g; my.files = files;
    if (!my.edit) drawInfo();
  }
  const infoHead = (title, right) => `<header class="ib-gi__h"><button class="ib-icon" data-gi="close" aria-label="Закрыть">${CROSS}</button><b>${title}</b>${right}</header>`;
  function drawInfo() {
    if (!info) return;
    const c = S.chats.get(info.id) || S.open, g = info.g || {}, el = $("info"), top = el.scrollTop;
    const phone = (g.phone || c.phone || "").replace(/^\+?(?=\d)/, "+"), at = (v) => (v ? "@" + String(v).replace(/^@/, "") : "");
    const vals = { phone, phone2: g.phone2, telegram: at(g.telegram || c.username), instagram: at(g.instagram), email: g.email, city: g.city, lang: g.lang, notes: g.notes || c.client_notes };
    const rows = Object.keys(vals).filter((k) => vals[k]).map((k) => `<div class="ib-gi__r"><button data-gi-copy="${esc(vals[k])}" title="Скопировать">${infoIc(k)}<span><b>${esc(vals[k])}</b><small>${INFO[k][0]}</small></span></button>${k === "phone" || k === "phone2" ? `<a class="ib-gi__call" href="tel:${esc(vals[k].replace(/[^\d+]/g, ""))}">Позвонить</a>` : ""}</div>`).join("");
    const names = (statuses || []).map((s) => s.name); if (c.client_status && !names.includes(c.client_status)) names.push(c.client_status);
    const stays = (c.stays || []).length ? c.stays : c.booking ? [c.booking] : [], when = { now: "живёт сейчас", next: "заезд впереди", past: "уже выехал(а)" };
    const f = info.files, tabs = f ? [["media", "Фото"], ["files", "Файлы"], ["links", "Ссылки"], ["voice", "Голосовые"]].filter((t) => f[t[0]].length) : [];
    if (tabs.length && !tabs.some((t) => t[0] === info.tab)) info.tab = tabs[0][0];
    el.innerHTML = `${infoHead("Гость", `<button class="ib-icon" data-gi="edit" aria-label="Изменить" title="Изменить">${ICON.edit}</button>`)}
      <div class="ib-gi__top">${avatar(c)}<b>${esc(c.title)}</b><small>${esc(c.channel_name || "WhatsApp")}</small></div>
      <div class="ib-gi__card">${rows}<label class="ib-gi__r"><span class="ib-gi__l">${infoIc("status")}<span><select id="gi-status"><option value="">Без статуса</option>${names.map((n) => `<option ${n === c.client_status ? "selected" : ""}>${esc(n)}</option>`).join("")}</select><small>Статус</small></span></span></label></div>
      <div class="ib-gi__card">${stays.map((b) => `<div class="ib-gi__r"><button data-gi-bk="${b.id}">${infoIc("home")}<span><b>${esc(b.apartment)} · ${esc(dm(b.begin))}–${esc(dm(b.end))}</b><small>${NH.common.plural(nights(b), "ночь", "ночи", "ночей")} · ${when[b.when] || ""}</small></span></button></div>`).join("")}<div class="ib-gi__r"><button data-gi="pick" class="ib-gi__add">${stays.length ? "Изменить бронь" : "Привязать бронь"}</button></div></div>
      ${tabs.length ? `<div class="ib-gi__card ib-gi__sh"><nav>${tabs.map((t) => `<button data-gi-tab="${t[0]}" class="${t[0] === info.tab ? "is-on" : ""}">${t[1]}</button>`).join("")}</nav>${sharedHtml(f, info.tab)}</div>` : ""}`;
    el.scrollTop = top;
    NHvoice.paintAll();
  }
  function sharedHtml(f, tab) {
    const day = (m) => esc(dayLabel(m.at)), u = (m) => esc(m.media_url);
    if (tab === "media") return `<div class="ib-gi__g">${f.media.map((m) => m.kind === "video" ? `<button data-gi-go="${m.id}" data-gi-video="${u(m)}"><video src="${u(m)}#t=0.1" preload="metadata" muted playsinline></video><i>▶</i></button>` : `<button data-gi-zoom="${u(m)}"><img src="${u(m)}" loading="lazy" alt="" /></button>`).join("")}</div>`;
    if (tab === "files") return f.files.map((m) => `<a class="ib-gi__f" href="${u(m)}" target="_blank" download="${esc(m.file_name || "file")}"><span class="ib-up__pic">${esc(extOf({ name: m.file_name || "" }))}</span><span><b>${esc(m.file_name || "Файл")}</b><small>${day(m)}</small></span></a>`).join("");
    if (tab === "links") return f.links.map((l) => { let h = l.url; try { h = new URL(l.url).hostname.replace(/^www\./, ""); } catch (e) { /* as it is */ } return `<a class="ib-gi__f" href="${esc(l.url)}" target="_blank" rel="noopener"><span class="ib-up__pic">${esc(h[0].toUpperCase())}</span><span><b>${esc(h)}</b><small>${esc(l.url)}</small></span></a>`; }).join("");
    return f.voice.map((m) => `<div class="ib-gi__v">${NHvoice.html(Object.assign({}, m, { bare: true }), u(m))}<small>${m.direction === "in" ? "Гость" : esc(m.author || "Мы")} · ${day(m)}, ${esc(hm(m.at))}</small></div>`).join("");
  }
  function editInfo() {
    const my = info, g = my.g || {}, id = my.id;
    my.edit = true;
    const f = (k, label, ph, type) => `<label class="ib-gi__e"><small>${label}</small><input id="ge-${k}" type="${type || "text"}" value="${esc(g[k] || "")}" placeholder="${ph || ""}" /></label>`;
    $("info").innerHTML = `${infoHead("Изменить", '<button class="ib-gi__save" id="ge-save">Готово</button>')}
      <div class="ib-gi__card">${f("name", "Имя", "Имя Фамилия")}${f("phone", "Телефон", "+998 90 123 45 67", "tel")}${f("phone2", "Доп. телефон", "", "tel")}${f("telegram", "Telegram", "@username")}${f("instagram", "Instagram", "@username")}${f("email", "Почта", "guest@example.com", "email")}${f("city", "Город, страна", "")}${f("lang", "Язык", "RU / EN / UZ")}
      <label class="ib-gi__e"><small>Особенности</small><textarea id="ge-notes" rows="3" placeholder="Аллергии, предпочтения…">${esc(g.notes || "")}</textarea></label></div>`;
    $("info").scrollTop = 0;
    $("ge-save").addEventListener("click", async (e) => {
      e.target.disabled = true;
      const body = {};
      ["name", "phone", "phone2", "email", "instagram", "telegram", "city", "lang", "notes"].forEach((k) => { body[k] = $("ge-" + k).value.trim(); });
      try {
        const c = await req(`/chats/${id}/client`, { method: "PATCH", json: body });
        S.chats.set(c.id, c); if (S.open && S.open.id === c.id) S.open = c;
        renderHead(); renderList(); toast("Сохранено");
        if (info === my) { my.edit = false; Object.assign(my.g = g, body); drawInfo(); }
      } catch (err) { toast(err.message); e.target.disabled = false; }
    });
  }
  function infoClick(e) {
    const b = e.target.closest("[data-gi],[data-gi-copy],[data-gi-bk],[data-gi-tab],[data-gi-zoom],[data-gi-video]");
    if (!b) return;
    const d = b.dataset;
    if (d.gi === "close") { if (info && info.edit) { info.edit = false; drawInfo(); } else closeInfo(); }
    else if (d.gi === "edit") { if (info.g) editInfo(); }
    else if (d.gi === "pick") openBookingPick();
    else if (d.giCopy) copyText(d.giCopy);
    else if (d.giBk) openBooking(parseInt(d.giBk, 10));
    else if (d.giTab) { info.tab = d.giTab; drawInfo(); }
    else if (d.giZoom) openLightbox(d.giZoom, info.files.media.filter((m) => m.kind === "image").map((m) => m.media_url));
    else if (d.giVideo) window.open(d.giVideo, "_blank");
  }
  function openBooking(id) {
    if (!id) return;
    if (EMBED) { try { window.parent.postMessage({ nh: "booking", id }, location.origin); } catch (err) { /* ignore */ } }
    else window.open(`/crm/#bookings/${id}`, "_blank");
  }

  // ---- photo viewer: all photos of the chat, ← → / swipe, ✕, save ----------------------
  function openLightbox(url, list) {
    const urls = list || Array.from($("msgs").querySelectorAll("[data-zoom]")).map((i) => i.dataset.zoom);
    let i = Math.max(0, urls.indexOf(url));
    const lb = document.createElement("div");
    lb.className = "ib-lightbox";
    const draw = () => {
      lb.innerHTML = `<div class="ib-lb__bar"><button class="ib-lb__x" aria-label="Закрыть">✕ Закрыть</button><a href="${esc(urls[i])}" download target="_blank" rel="noopener">⬇ Сохранить</a></div>
        <button class="ib-lb__nav prev" ${i ? "" : "disabled"} aria-label="Предыдущее">‹</button><img src="${esc(urls[i])}" alt="" /><button class="ib-lb__nav next" ${i < urls.length - 1 ? "" : "disabled"} aria-label="Следующее">›</button>
        <div class="ib-lb__cnt">${i + 1} / ${urls.length}</div>`;
    };
    const go = (d) => { const n = i + d; if (n >= 0 && n < urls.length) { i = n; draw(); } };
    const close = () => { lb.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); if (e.key === "ArrowLeft") go(-1); if (e.key === "ArrowRight") go(1); };
    lb.addEventListener("click", (e) => {
      if (e.target.closest(".ib-lb__x") || e.target === lb) close();
      else if (e.target.closest(".prev")) go(-1);
      else if (e.target.closest(".next")) go(1);
    });
    let x0 = null;
    lb.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    lb.addEventListener("touchend", (e) => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); }, { passive: true });
    document.addEventListener("keydown", onKey);
    draw();
    document.body.appendChild(lb);
  }

  // ---- link the chat to a booking from the calendar ------------------------------
  // «📄 Документы»: pick what to send, one big button, the PDFs land in this chat
  function openDocsSheet() {
    if (!S.open || !S.open.booking) return;
    const b = S.open.booking;
    const auto = /[a-z]/i.test(S.open.title || "") && !/[а-яё]/i.test(S.open.title || "") ? "en" : "ru";
    $("modal").classList.remove("hidden");
    $("modal-card").innerHTML = `<div class="ib-docs">
      <h3>Отправить гостю</h3><p>${esc(b.apartment)} · ${esc(dm(b.begin))}–${esc(dm(b.end))}${b.guest ? " · " + esc(b.guest) : ""}${b.pinned ? "" : " · бронь будет закреплена за чатом"}</p>
      <label class="ib-docs__opt"><input type="checkbox" value="receipt" checked /><span><b>Квитанция об оплате</b><small>на сумму, которая уже оплачена</small></span></label>
      <label class="ib-docs__opt"><input type="checkbox" value="confirmation" checked /><span><b>Подтверждение брони</b><small>даты, квартира, сумма, № брони</small></span></label>
      <label class="ib-docs__opt"><input type="checkbox" value="invoice" /><span><b>Счёт на оплату</b><small>на остаток долга</small></span></label>
      <div class="ib-docs__lang"><span class="ib-muted">Язык:</span><div class="ib-seg" id="docs-lang"><button data-l="auto" class="is-on">Авто (${auto.toUpperCase()})</button><button data-l="ru">RU</button><button data-l="en">EN</button></div></div>
      <button class="ib-docs__go" id="docs-go">Отправить в чат</button>
      <button class="ib-docs__dl" id="docs-dl"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg> Скачать PDF</button>
      <button class="ib-link" data-close style="width:100%;text-align:center;margin-top:6px">Отмена</button>
    </div>`;
    let lang = "auto";
    $("docs-lang").addEventListener("click", (e) => { const t = e.target.closest("[data-l]"); if (!t) return; lang = t.dataset.l; $("docs-lang").querySelectorAll("button").forEach((x) => x.classList.toggle("is-on", x === t)); });
    $("docs-dl").addEventListener("click", async () => {
      const kinds = Array.from($("modal-card").querySelectorAll("input[type=checkbox]:checked")).map((x) => x.value);
      if (!kinds.length) { toast("Отметьте документы"); return; }
      const btn = $("docs-dl"); btn.disabled = true;
      try {
        for (const k of kinds) {
          const r = await fetch(`${API}/chats/${S.open.id}/documents/${k}.pdf?lang=${lang === "auto" ? auto : lang}`, { headers: headers(), credentials: "same-origin" });
          if (!r.ok) { let m = "PDF не скачался"; try { m = (await r.json()).detail || m; } catch (e) { /* not json */ } throw new Error(m); }
          const name = ((r.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/) || [])[1] || `${k}.pdf`;
          const url = URL.createObjectURL(await r.blob());
          const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click();
          setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 4000);
          await new Promise((res) => setTimeout(res, 500));
        }
        toast(kinds.length > 1 ? `Скачивается ${kinds.length} PDF` : "PDF скачивается");
      } catch (err) { toast(err.message); }
      btn.disabled = false;
    });
    $("docs-go").addEventListener("click", async () => {
      const kinds = Array.from($("modal-card").querySelectorAll("input[type=checkbox]:checked")).map((x) => x.value);
      if (!kinds.length) { toast("Выберите хотя бы один документ"); return; }
      const btn = $("docs-go"); btn.disabled = true; btn.textContent = "Отправляю…";
      try {
        const r = await req(`/chats/${S.open.id}/documents`, { method: "POST", json: { kinds, lang: lang === "auto" ? null : lang } });
        closeModal();
        toast(r.sent.length ? `Отправлено: ${r.sent.map((x) => x.title).join(", ")}` + (r.errors.length ? ` · не ушло: ${r.errors.join("; ")}` : "") : (r.errors.join("; ") || "Не отправлено"));
        pollNow();
      } catch (err) { btn.disabled = false; btn.textContent = "Отправить в чат"; toast(err.message); }
    });
  }
  async function openBookingPick() {
    if (!S.open) return;
    const id = S.open.id;
    $("modal").classList.remove("hidden");
    $("modal-card").innerHTML = "<p>Загрузка…</p>";
    const when = (b) => b.when === "now" ? "живёт сейчас" : b.when === "next" ? "заезд" : "прошлая";
    const row = (b, pinned) => `<div class="ib-tpl ${b.strong ? "strong" : ""}"><div class="ib-tpl__body"><b>${esc(b.apartment)} · ${esc(dm(b.checkin))}–${esc(dm(b.checkout))}</b><span>${esc(b.guest || "гость")}${b.phone ? " · +" + esc(b.phone) : ""} · ${when(b)} · ${esc(b.source || "")}</span>${b.reason ? `<span class="ib-reason">${b.strong ? "✓" : "~"} ${esc(b.reason)}</span>` : ""}</div>
      ${pinned ? `<button class="ib-btn danger" data-bk-unlink="${b.id}">Отвязать</button>` : `<button class="ib-btn primary" data-bk-link="${b.id}">Привязать</button>`}</div>`;
    let d;
    try { d = await req(`/chats/${id}/bookings`); } catch (e) { toast(e.message); closeModal(); return; }
    $("modal-card").innerHTML = `<h3>Бронь гостя</h3>
      <p>Бронь из RealtyCalendar, к которой относится этот чат. Данные брони подтягиваются из календаря и обновляются сами. В карточке брони чат появится в списке «Чаты по этой брони».</p>
      ${d.stay ? `<div class="ib-stay-box">Booking.com говорит: <b>${d.stay.checkin ? esc(dm(d.stay.checkin)) : "?"}–${d.stay.checkout ? esc(dm(d.stay.checkout)) : "?"}</b>${d.stay.room ? " · " + esc(d.stay.room) : ""}${d.stay.reservation ? " · № " + esc(d.stay.reservation) : ""}<br><span class="ib-muted">Номер и даты в Booking могут отличаться от календаря — сверьте и выберите бронь вручную.</span></div>` : ""}
      ${d.pinned.length ? `<div class="ib-sec">Привязано</div>${d.pinned.map((b) => row(b, true)).join("")}` : ""}
      ${(d.candidates || []).length ? `<div class="ib-sec">Похоже на эту бронь</div>${d.candidates.map((b) => row(b, false)).join("")}` : d.stay ? `<p class="ib-muted">В календаре нет броней с заездом ${d.stay.checkin ? esc(dm(d.stay.checkin)) : "в этот день"} — найдите вручную ниже.</p>` : ""}
      ${d.suggested.length ? `<div class="ib-sec">По номеру телефона</div>${d.suggested.map((b) => row(b, false)).join("")}` : ""}
      <div class="ib-sec">Найти в календаре</div>
      <input class="ib-field" id="bk-q" placeholder="Гость, телефон, квартира или дата (12.10)" autocomplete="off" />
      <div id="bk-res"><p class="ib-muted">Введите имя гостя, номер или квартиру</p></div>
      <div class="ib-row"><button class="ib-btn" data-close>Закрыть</button></div>`;
    let t;
    const search = async () => {
      const q = $("bk-q").value.trim();
      if (!q) { $("bk-res").innerHTML = ""; return; }
      try {
        const list = await req(`/bookings/search?q=${encodeURIComponent(q)}`);
        const ids = new Set(d.pinned.map((b) => b.id));
        $("bk-res").innerHTML = list.filter((b) => !ids.has(b.id)).map((b) => row(b, false)).join("") || "<p>Ничего не найдено</p>";
      } catch (e) { toast(e.message); }
    };
    $("bk-q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(search, 300); });
    $("bk-q").focus();
    $("modal-card").onclick = async (e) => {
      const l = e.target.closest("[data-bk-link]"), u = e.target.closest("[data-bk-unlink]");
      if (!l && !u) return;
      try {
        const c = l ? await req(`/chats/${id}/bookings`, { method: "POST", json: { booking_id: parseInt(l.dataset.bkLink, 10) } })
          : await req(`/chats/${id}/bookings/${u.dataset.bkUnlink}`, { method: "DELETE" });
        S.chats.set(c.id, c); if (S.open && S.open.id === c.id) S.open = c;
        renderHead(); renderList(); toast(l ? "Бронь привязана" : "Бронь отвязана");
        openBookingPick();
      } catch (err) { toast(err.message); }
    };
  }

  // ---- «приедет в …»: the time the guest told us, for the housekeepers' list ---------------
  function openEta() {
    const c = S.open && (S.chats.get(S.open.id) || S.open); const b = c && c.booking;
    if (!b) return;
    $("modal").classList.remove("hidden");
    const presets = ["12:00", "14:00", "15:00", "16:00", "18:00", "20:00", "22:00", "00:00"];
    $("modal-card").innerHTML = `<h3>Во сколько приедет гость</h3>
      <p class="ib-muted" style="font-size:13px">${esc(b.apartment)} · заезд ${esc(dm(b.begin))}${b.guest ? " · " + esc(b.guest) : ""}. Это пометка для утреннего списка горничным, в календарь она не пишется.</p>
      <div class="ib-presets">${presets.map((t) => `<button class="ib-btn ${b.eta === t ? "primary" : ""}" data-eta="${t}">${t}</button>`).join("")}</div>
      <div class="ib-check"><input class="ib-field" id="eta-time" type="time" value="${esc(b.eta || "")}" style="margin:0" /><span class="ib-muted small">или точное время</span></div>
      <input class="ib-field" id="eta-note" placeholder="Откуда / комментарий: поезд из Бухары, рейс в 19:40…" maxlength="120" value="${esc(b.eta_note || "")}" style="margin-top:8px" />
      <div class="ib-row"><button class="ib-btn primary" id="eta-save">Сохранить</button>${b.eta ? '<button class="ib-btn danger" id="eta-clear">Убрать</button>' : ""}<button class="ib-btn" data-close>Отмена</button></div>`;
    const save = async (eta, note) => {
      try {
        const r = await req(`/chats/${c.id}/eta`, { method: "POST", json: { eta, note } });
        S.chats.set(r.chat.id, r.chat); if (S.open && S.open.id === r.chat.id) S.open = r.chat;
        renderHead(); closeModal(); toast(eta ? `Приедет в ${eta}` : "Пометка убрана");
      } catch (err) { toast(err.message); }
    };
    $("modal-card").onclick = (e) => {
      const pr = e.target.closest("[data-eta]");
      if (pr) { $("eta-time").value = pr.dataset.eta; save(pr.dataset.eta, $("eta-note").value.trim()); }
      else if (e.target.id === "eta-save") save($("eta-time").value, $("eta-note").value.trim());
      else if (e.target.id === "eta-clear") save("", "");
    };
  }

  // ---- everything Booking.com told us about the stay --------------------------------
  async function openBookingInfo() {
    if (!S.open) return;
    const id = S.open.id;
    $("modal").classList.remove("hidden");
    $("modal-card").innerHTML = "<p>Загрузка…</p>";
    let d;
    try { d = await req(`/chats/${id}/bookings`); } catch (e) { toast(e.message); closeModal(); return; }
    const st = d.stay || {};
    const rowsDef = [["Номер брони", st.reservation], ["Гость", st.guest], ["Заезд", st.checkin ? dm(st.checkin) + "." + st.checkin.slice(0, 4) : ""], ["Выезд", st.checkout ? dm(st.checkout) + "." + st.checkout.slice(0, 4) : ""],
      ["Номер / объект", st.room], ["Гостей", st.guests], ["Сумма", st.total], ["Язык", st.lang], ["Обновлено", st.updated_at ? st.updated_at.replace("T", " ").slice(0, 16) : ""]];
    const rows = rowsDef.filter((r) => r[1]).map((r) => `<div class="ib-kv"><span>${esc(r[0])}</span><b>${esc(r[1])}</b></div>`).join("");
    $("modal-card").innerHTML = `<h3>Данные Booking.com</h3>
      <p class="ib-muted" style="font-size:13px">Что расширение прочитало в экстранете. Если чего-то не хватает или поле разобрано неверно — ниже весь текст панели брони как есть.</p>
      ${rows || '<p class="ib-muted">Расширение пока не передало данные брони — откройте этот разговор в экстранете, оно дочитает их за минуту.</p>'}
      ${st.url ? `<p style="font-size:13px"><a href="${esc(st.url)}" target="_blank" rel="noopener">Открыть в экстранете ↗</a></p>` : ""}
      ${st.raw ? `<details class="ib-raw"><summary>Весь текст панели брони</summary><pre>${esc(st.raw)}</pre></details>` : ""}
      <div class="ib-row"><button class="ib-btn primary" id="bk-info-pick">${d.pinned.length ? "Изменить бронь в календаре" : "Выбрать бронь в календаре"}</button><button class="ib-btn" data-close>Закрыть</button></div>`;
    $("bk-info-pick").onclick = () => openBookingPick();
  }

  async function openNewChat() {
    $("modal").classList.remove("hidden");
    $("modal-card").innerHTML = "<p>Загрузка…</p>";
    let chans = [];
    try { chans = await req("/new/channels"); } catch (e) { chans = [{ code: "wa", name: "WhatsApp", ready: true, check: true }]; }
    const first = (chans.find((c) => c.ready) || chans[0] || {}).code;
    $("modal-card").innerHTML = `<h3>Новый чат</h3>
      <p>Откуда написать</p>
      <div class="ib-chans">${chans.map((c) => `<label class="ib-chan-opt ${c.ready ? "" : "off"}"><input type="radio" name="nc-ch" value="${c.code}" ${c.code === first ? "checked" : ""} ${c.ready ? "" : "disabled"} /><span class="ch-dot ch-${c.code === "wz" ? "wa" : c.code.split(":")[0]}"></span><span>${esc(c.name)}${c.number ? `<small>+${esc(c.number)}</small>` : ""}</span>${c.hint ? `<small>${esc(c.hint)}</small>` : ""}</label>`).join("")}</div>
      ${EMBED && S.me && S.me.owner && chans.some((c) => c.number) ? `<button class="ib-lines" id="nc-lines">Изменить названия номеров</button>` : ""}
      <div class="ib-check"><input class="ib-field" id="nc-phone" type="tel" placeholder="+998 90 123 45 67" style="margin:0" /><button class="ib-btn" id="nc-check">Проверить</button></div>
      <div id="nc-res" class="ib-muted" style="font-size:13px;margin:4px 0 8px"></div>
      <input class="ib-field" id="nc-name" placeholder="Имя (необязательно)" maxlength="80" />
      <textarea class="ib-field" id="nc-text" placeholder="Сообщение (необязательно)"></textarea>
      <div class="ib-row"><button class="ib-btn" data-close>Отмена</button><button class="ib-btn primary" data-nc-go>Открыть чат</button></div>`;
    const check = async () => {
      const phone = $("nc-phone").value.trim(), ch = (document.querySelector("input[name=nc-ch]:checked") || {}).value;
      if (!phone) { toast("Введите номер"); return; }
      $("nc-res").textContent = "Проверяю…"; $("nc-res").className = "ib-muted";
      try {
        const r = await req(`/new/check?phone=${encodeURIComponent(phone)}&channel=${encodeURIComponent(ch)}`);
        $("nc-res").textContent = (r.exists === true ? "✅ " : r.exists === false ? "❌ " : "ℹ️ ") + r.note;
        $("nc-res").className = r.exists === true ? "ib-ok" : r.exists === false ? "ib-bad" : "ib-muted";
        if (r.name && !$("nc-name").value) $("nc-name").value = r.name;
      } catch (e) { $("nc-res").textContent = "✕ " + e.message; $("nc-res").className = "ib-bad"; }
    };
    $("nc-check").addEventListener("click", check);
    if ($("nc-lines")) $("nc-lines").addEventListener("click", () => { $("modal").classList.add("hidden"); window.parent.postMessage({ nh: "wa-lines" }, location.origin); });
    $("nc-phone").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); check(); } });
    document.querySelectorAll("input[name=nc-ch]").forEach((r) => r.addEventListener("change", () => { $("nc-res").textContent = ""; }));
    setTimeout(() => $("nc-phone").focus(), 50);
  }

  // ---- events ----------------------------------------------------------------------
  function bind() {
    $("chat-list").addEventListener("click", (e) => {
      const done = e.target.closest("[data-done]");
      if (done) { e.stopPropagation(); e.preventDefault(); markHandled(parseInt(done.dataset.done, 10), done); return; }
      if (e.target.closest("#more-chats")) { loadMoreChats(); return; }
      const it = e.target.closest("[data-chat]");
      if (it) openChat(parseInt(it.dataset.chat, 10));
    });
    // press on a row: the chat starts loading before the finger is lifted (a scroll cancels it)
    let preT = null, preXY = null;
    $("chat-list").addEventListener("pointerdown", (e) => {
      const it = e.target.closest("[data-chat]"); if (!it) return;
      const id = parseInt(it.dataset.chat, 10);
      preXY = [e.clientX, e.clientY];
      clearTimeout(preT);
      preT = setTimeout(() => { if (!S.cache.has(id) || !(S.open && S.open.id === id)) fetchChat(id); }, e.pointerType === "mouse" ? 0 : 70);
    });
    $("chat-list").addEventListener("pointermove", (e) => { if (preXY && Math.hypot(e.clientX - preXY[0], e.clientY - preXY[1]) > 8) { clearTimeout(preT); preXY = null; } });
    // phones: swipe a chat that needs a reply to the left = «обработано» (as «прочитано» in Telegram)
    let rs = null;
    $("chat-list").addEventListener("touchstart", (e) => {
      const row = e.target.closest(".ib-chat.unread");
      rs = row && e.touches.length === 1 ? { row, inner: row.firstElementChild, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, on: false } : null;
    }, { passive: true });
    $("chat-list").addEventListener("touchmove", (e) => {
      if (!rs) return;
      const t = e.touches[0], dx = t.clientX - rs.x, dy = t.clientY - rs.y;
      if (!rs.on) {
        if (Math.abs(dy) > 10) { rs = null; return; }
        if (dx < -12 && Math.abs(dx) > Math.abs(dy) * 1.5) { rs.on = true; rs.row.classList.add("sw"); } else return;
      }
      rs.dx = Math.max(-140, Math.min(0, dx));
      rs.inner.style.transform = `translateX(${rs.dx}px)`;
    }, { passive: true });
    const rowEnd = () => {
      if (!rs) return;
      const r = rs; rs = null;
      if (!r.on) return;
      r.inner.style.transition = "transform .18s"; r.inner.style.transform = "";
      setTimeout(() => { r.inner.style.transition = ""; r.row.classList.remove("sw"); }, 200);
      if (r.dx < -80) { markHandled(parseInt(r.row.dataset.chat, 10)); if (navigator.vibrate) navigator.vibrate(10); }
    };
    $("chat-list").addEventListener("touchend", rowEnd);
    $("chat-list").addEventListener("touchcancel", rowEnd);
    // phones: Back closes the open chat (its history entry is ours), forward re-opens it
    window.addEventListener("popstate", (e) => {
      const st = e.state;
      if (st && st.chat) {
        if (!S.open || S.open.id !== st.chat) openChat(st.chat);
      } else if (S.open) {
        closeChat(true);
      }
    });
    // a «#chat=N» typed into the address bar of the already open page (popstate ran first, so this is a no-op after Back)
    window.addEventListener("hashchange", () => {
      const m = /chat=(\d+)/.exec(location.hash);
      if (m && (!S.open || S.open.id !== parseInt(m[1], 10))) openChat(parseInt(m[1], 10));
    });
    $("filters").addEventListener("click", (e) => {
      const b = e.target.closest("[data-only]");
      if (!b) return;
      S.only = b.dataset.only;
      document.querySelectorAll("#filters button").forEach((x) => x.classList.toggle("is-on", x === b));
      renderList();
    });
    let qT = null;
    $("search").addEventListener("input", (e) => { S.q = e.target.value.trim(); clearTimeout(qT); qT = setTimeout(renderList, 150); });
    $("back").addEventListener("click", () => closeChat());  // not `closeChat` itself: the event would read as `fromHistory`
    $("send").addEventListener("click", sendText);
    $("text").addEventListener("input", () => { autosize(); renderCmd(); });
    $("text").addEventListener("blur", () => setTimeout(() => { const b = $("cmd-box"); if (b) b.remove(); }, 150));
    $("text").addEventListener("keydown", (e) => {
      const list = cmdMatches();
      if (list.length && $("cmd-box")) {
        if (e.key === "ArrowDown") { e.preventDefault(); cmdSel = (cmdSel + 1) % list.length; renderCmd(); return; }
        if (e.key === "ArrowUp") { e.preventDefault(); cmdSel = (cmdSel - 1 + list.length) % list.length; renderCmd(); return; }
        if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); useCmd(list[cmdSel].id); return; }
        if (e.key === "Escape") { $("cmd-box").remove(); return; }
      }
      // Enter sends on a computer; on phones Enter is a new line (send button)
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.innerWidth > 760) {
        e.preventDefault();
        sendText();
      }
      if (e.key === "Escape") setReply(null);
    });
    $("text").addEventListener("paste", pasteFiles);
    $("emo-btn").addEventListener("click", () => NHemoji.toggle($("emo-btn"), $("text")));
    bindDrop();
    const thread = (id) => (S.open && S.open.id === id ? S.msgs : (S.cache.get(id) || { msgs: [] }).msgs);
    const isVoice = (m) => m.kind === "audio" && m.media_url && !m.deleted_at;
    NHvoice.init({
      toast, msg: (id) => S.msgs.find((m) => m.id === id) || (info && info.files && info.files.voice.find((m) => m.id === id)), chat: () => S.open && S.open.id, title: (id) => (S.chats.get(id) || {}).title || "",
      canText: () => !!(S.ai && S.ai.transcribe), voices: (id) => thread(id).filter(isVoice),
      follows: (id, a, b) => { const l = thread(id), i = l.findIndex((m) => m.id === a); return i >= 0 && !!l[i + 1] && l[i + 1].id === b; },  // the next one plays by itself only when nothing stands between
      open: async (id, mid) => { if (!S.open || S.open.id !== id) await openChat(id); const r = document.querySelector(`#msgs [data-k="m${mid}"]`); if (r) r.scrollIntoView({ block: "center", behavior: "smooth" }); },
    });
    $("msgs").addEventListener("click", (e) => { if (upClick(e)) e.stopImmediatePropagation(); });
    window.addEventListener("beforeunload", (e) => { if (S.ups.some((u) => u.state !== "fail")) { e.preventDefault(); e.returnValue = ""; } });
    $("attach").addEventListener("click", () => $("file").click());
    $("file").addEventListener("change", (e) => { askFiles(e.target.files); e.target.value = ""; });
    $("tpl-btn").addEventListener("click", openTemplates);
    $("reply-cancel").addEventListener("click", () => { if (S.editing) setEdit(null); else setReply(null); });
    $("new-chat").addEventListener("click", openNewChat);
    $("ai-btn").addEventListener("click", aiDraft);
    $("ai-draft").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-draft]"); if (!b || !S.open) return;
      const c = S.chats.get(S.open.id) || S.open; const text = c.ai_draft || "";
      if (b.dataset.draft === "send") { b.disabled = true; try { await req(`/chats/${S.open.id}/ai/draft/send`, { method: "POST", json: { text } }); c.ai_draft = null; c.ai_draft_photos = null; renderDraft(c); } catch (err) { b.disabled = false; toast(err.message); } return; }
      if (b.dataset.draft === "edit") { $("text").value = text; autosize(); $("text").focus(); c.ai_draft = null; renderDraft(c); try { await req(`/chats/${S.open.id}/ai/draft`, { method: "DELETE" }); } catch (err) { /* ignore */ } return; }
      if (b.dataset.draft === "redo") { aiDraft(); return; }
      if (b.dataset.draft === "drop") { c.ai_draft = null; renderDraft(c); try { await req(`/chats/${S.open.id}/ai/draft`, { method: "DELETE" }); } catch (err) { /* ignore */ } }
    });
    async function setStatus(status) {
      if (!S.open) return;
      try {
        const c = await req(`/chats/${S.open.id}/client`, { method: "PATCH", json: { status } });
        S.chats.set(c.id, c); S.open = c; renderHead();
        if (infoOpen() && !info.edit) drawInfo();
        toast(c.client_status ? "Статус: " + c.client_status : "Статус снят");
      } catch (err) { toast(err.message); }
    }
    $("cl-status").addEventListener("change", (e) => setStatus(e.target.value));
    $("conv-booking").addEventListener("click", (e) => {
      if (e.target.id === "bk-pick") { openBookingPick(); return; }
      if (e.target.id === "bk-docs") { openDocsSheet(); return; }
      if (e.target.id === "bk-confirm") {
        const btn = e.target; btn.disabled = true;
        req(`/chats/${S.open.id}/bookings`, { method: "POST", json: { booking_id: parseInt(btn.dataset.bk, 10) } })
          .then((c) => { S.chats.set(c.id, c); if (S.open && S.open.id === c.id) S.open = c; renderHead(); renderList(); toast("Бронь подтверждена — автосообщения по ней разрешены"); })
          .catch((err) => { btn.disabled = false; toast(err.message); });
        return;
      }
      if (e.target.id === "bk-info") { openBookingInfo(); return; }
      if (e.target.closest("#bk-eta")) { openEta(); return; }
      const a = e.target.closest("[data-bk-open]");
      if (a) {
        e.preventDefault();
        openBooking(parseInt(a.dataset.bkOpen, 10));
      }
    });
    $("rename").addEventListener("click", () => { $("tools").classList.remove("open"); openInfo(); });
    $("who").addEventListener("click", () => openInfo(true));
    $("info").addEventListener("click", infoClick);
    $("info").addEventListener("change", (e) => { if (e.target.id === "gi-status") setStatus(e.target.value); });
    $("m-pick").addEventListener("click", () => { $("tools").classList.remove("open"); openBookingPick(); });
    $("menu-btn").addEventListener("click", (e) => { e.stopPropagation(); $("tools").classList.toggle("open"); });
    document.addEventListener("click", (e) => {
      const t = $("tools");
      if (t.classList.contains("open") && !e.target.closest("#tools") && !e.target.closest("#menu-btn")) t.classList.remove("open");
    });
    ["cl-status"].forEach((id) => $(id).addEventListener("change", () => $("tools").classList.remove("open")));
    $("receipt").addEventListener("click", async () => {
      if (!S.open) return;
      try {
        const r = await req(`/chats/${S.open.id}/receipt`, { method: "POST" });
        if (r.chat) { S.chats.set(r.chat.id, r.chat); S.open = r.chat; renderHead(); renderList(); }
        toast(r.sent ? "Отмечено обработанным: гость увидит «прочитано»" : r.note ? "Уже " + r.note : "Нечего отмечать: новых сообщений от гостя нет");
      } catch (err) { toast(err.message); }
    });

    const msgById = (id) => S.msgs.find((m) => m.id === parseInt(id, 10));
    async function delMsg(id, btn) {
      if (!confirm("Удалить это сообщение у гостя? В CRM останется пометка «удалено».")) return;
      if (btn) btn.disabled = true;
      try { const m = await req(`/messages/${id}`, { method: "DELETE" }); mergeMsgs([m]); renderMsgs(); toast("Удалено"); } catch (err) { if (btn) btn.disabled = false; toast(err.message); }
    }
    function closeCtx() { $("ctx").classList.add("hidden"); const b = document.querySelector(".ib-ctx-back"); if (b) b.remove(); }
    function openCtx(m, bubble, x, y) {
      const items = [["reply", "Ответить", ICON.reply]];
      if (m.text) items.push(["copy", "Копировать", ICON.copy]);
      if (canEdit(m) && (m.text || m.kind === "text") && ["text", "image", "video", "document"].includes(m.kind)) items.push(["edit", "Изменить", ICON.edit]);
      if (canEdit(m)) items.push(["del", "Удалить у гостя", ICON.del]);
      const box = $("ctx");
      box.innerHTML = items.map(([k, t, ic]) => `<button data-ctx="${k}" class="${k === "del" ? "danger" : ""}">${ic}<span>${t}</span></button>`).join("");
      box.dataset.mid = m.id;
      const back = document.createElement("div"); back.className = "ib-ctx-back";
      back.addEventListener("click", closeCtx); back.addEventListener("contextmenu", (e) => { e.preventDefault(); closeCtx(); });
      document.body.appendChild(back);
      box.classList.remove("hidden");
      const r = bubble.getBoundingClientRect(), bw = box.offsetWidth, bh = box.offsetHeight, W = window.innerWidth, H = window.innerHeight;
      let left = x != null ? x : (m.direction === "out" ? r.right - bw : r.left);
      let top = y != null ? y : (r.bottom + 6 + bh < H - 8 ? r.bottom + 6 : r.top - bh - 6);
      box.style.left = Math.max(8, Math.min(W - bw - 8, left)) + "px";
      box.style.top = Math.max(8, Math.min(H - bh - 8, top)) + "px";
    }
    $("ctx").addEventListener("click", (e) => {
      const b = e.target.closest("[data-ctx]"); if (!b) return;
      const m = msgById($("ctx").dataset.mid); closeCtx(); if (!m) return;
      if (b.dataset.ctx === "reply") setReply(m);
      else if (b.dataset.ctx === "copy") copyText(m.text || "");
      else if (b.dataset.ctx === "edit") setEdit(m);
      else if (b.dataset.ctx === "del") delMsg(m.id);
    });
    const touchUI = window.matchMedia ? window.matchMedia("(hover: none)") : { matches: false };
    $("msgs").addEventListener("contextmenu", (e) => {
      const mb = e.target.closest(".ib-m"); if (!mb || e.target.closest("a, img, video")) return;
      const m = msgById(mb.dataset.mid); if (!m || m.kind === "call") return;
      e.preventDefault();
      openCtx(m, mb.querySelector(".ib-m__b"), touchUI.matches ? null : e.clientX, touchUI.matches ? null : e.clientY);
    });
    $("msgs").addEventListener("click", async (e) => {
      if (e.target.id === "older") { loadOlder(); return; }
      if (e.target.id === "older-phone") { loadFromPhone(); return; }
      const tb = e.target.closest("[data-transcribe]");
      if (tb) {
        const m = msgById(tb.dataset.transcribe);
        if (m && m.transcript) { if (!S.trOff.delete(m.id)) S.trOff.add(m.id); renderMsgs(); return; }
        tb.disabled = true; tb.textContent = "…";
        try { const r = await req(`/messages/${tb.dataset.transcribe}/transcribe`, { method: "POST" }); if (m) { m.transcript = r.text; renderMsgs(); } }
        catch (err) { toast(err.message); }
        tb.disabled = false; tb.textContent = "→A";
        return;
      }
      const r = e.target.closest("[data-reply]");
      if (r) { setReply(msgById(r.dataset.reply)); return; }
      const ed = e.target.closest("[data-edit]");
      if (ed) { setEdit(msgById(ed.dataset.edit)); return; }
      const dl = e.target.closest("[data-del]");
      if (dl) { delMsg(dl.dataset.del, dl); return; }
      const go = e.target.closest("[data-goto]");
      if (go) {
        const row = document.querySelector(`#msgs [data-k="m${go.dataset.goto}"]`);
        if (row) { row.scrollIntoView({ block: "center", behavior: "smooth" }); row.classList.remove("flash"); void row.offsetWidth; row.classList.add("flash"); }
        return;
      }
      const rt = e.target.closest("[data-retry]");
      if (rt) {
        req(`/messages/${rt.dataset.retry}/retry`, { method: "POST" })
          .then(() => { S.msgs = S.msgs.filter((m) => m.id !== parseInt(rt.dataset.retry, 10)); pollNow(); })
          .catch((err) => { toast(err.message); pollNow(); });
        return;
      }
      const z = e.target.closest("[data-zoom]");
      if (z) { openLightbox(z.dataset.zoom); return; }
      // a tap on a message on a phone opens its menu (reply, copy, edit, delete) — as in Telegram
      if (touchUI.matches && !e.target.closest("a, button, video, input, .ib-vo__w")) {
        const mb = e.target.closest(".ib-m"); if (!mb) return;
        const m = msgById(mb.dataset.mid); if (m && m.kind !== "call") openCtx(m, mb.querySelector(".ib-m__b"));
      }
    });
    // phones: swipe a message to the left = reply to it
    let ms = null;
    $("msgs").addEventListener("touchstart", (e) => {
      const b = e.target.closest(".ib-m");
      ms = b && e.touches.length === 1 && !e.target.closest(".ib-vo__w, video") ? { b, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, on: false } : null;
    }, { passive: true });
    $("msgs").addEventListener("touchmove", (e) => {
      if (!ms) return;
      const t = e.touches[0], dx = t.clientX - ms.x, dy = t.clientY - ms.y;
      if (!ms.on) {
        if (Math.abs(dy) > 10) { ms = null; return; }
        if (dx < -12 && Math.abs(dx) > Math.abs(dy) * 1.5) { ms.on = true; ms.b.classList.add("swiping"); } else return;
      }
      ms.dx = Math.max(-80, Math.min(0, dx));
      ms.b.style.transform = `translateX(${ms.dx}px)`;
      const ic = ms.b.querySelector(".ib-swr"); if (ic) ic.style.opacity = String(Math.min(1, -ms.dx / 55));
    }, { passive: true });
    const msgEnd = () => {
      if (!ms) return;
      const s = ms; ms = null;
      if (!s.on) return;
      s.b.classList.remove("swiping"); s.b.style.transform = "";
      const ic = s.b.querySelector(".ib-swr"); if (ic) ic.style.opacity = "";
      if (s.dx < -55) { const m = msgById(s.b.dataset.mid); if (m && m.kind !== "call") { setReply(m); if (navigator.vibrate) navigator.vibrate(10); } }
    };
    $("msgs").addEventListener("touchend", msgEnd);
    $("msgs").addEventListener("touchcancel", msgEnd);
    $("down").addEventListener("click", () => { const el = $("msgs"); el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); });
    // double tap / double click on a message = reply to it (phones have no hover)
    $("msgs").addEventListener("dblclick", (e) => {
      const b = e.target.closest("[data-mid]");
      if (b) setReply(S.msgs.find((m) => m.id === parseInt(b.dataset.mid, 10)));
    });
    $("msgs").addEventListener("scroll", (e) => {
      if (e.target.scrollTop < 40) loadOlder();
      onMsgScroll();
      if (!fdayRaf) fdayRaf = requestAnimationFrame(floatDay);
    }, { passive: true });

    $("modal").addEventListener("click", async (e) => {
      if (e.target.closest("[data-close]")) { closeModal(); return; }
      const use = e.target.closest("[data-tpl-use]");
      if (use) {
        const list = JSON.parse($("modal-card").dataset.tpls || "[]");
        const t = list.find((x) => String(x.id) === use.dataset.tplUse);
        if (t) {
          const ta = $("text");
          const txt = fillVars(t.text);
          ta.value = ta.value ? ta.value + "\n" + txt : txt;
          autosize();
          closeModal();
          ta.focus();
        }
        return;
      }
      const del = e.target.closest("[data-tpl-del]");
      if (del) {
        if (!confirm("Удалить шаблон?")) return;
        try { await req(`/templates/${del.dataset.tplDel}`, { method: "DELETE" }); openTemplates(); } catch (err) { toast(err.message); }
        return;
      }
      if (e.target.closest("[data-tpl-add]")) {
        const text = $("tpl-text").value.trim();
        if (!text) { toast("Введите текст шаблона"); return; }
        try {
          await req("/templates", { method: "POST", json: { title: $("tpl-title").value.trim(), text, command: $("tpl-cmd").value.trim() } });
          openTemplates();
        } catch (err) { toast(err.message); }
        return;
      }
      if (e.target.closest("[data-nc-go]")) {
        const phone = $("nc-phone").value.trim();
        if (!phone) { toast("Введите номер"); return; }
        e.target.disabled = true;
        try {
          const channel = (document.querySelector("input[name=nc-ch]:checked") || {}).value || "wa";
          const c = await req("/new", { method: "POST", json: { phone, name: $("nc-name").value, text: $("nc-text").value, channel } });
          S.chats.set(c.id, c);
          closeModal();
          openChat(c.id);
        } catch (err) {
          toast(err.message);
          e.target.disabled = false;
        }
      }
    });

    // the CRM shell asks to open a chat (the iframe is kept alive between sections)
    window.addEventListener("message", (e) => {
      if (e.origin === location.origin && e.data && e.data.nh === "open" && e.data.chat) openChat(e.data.chat);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        pollNow();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !$("modal").classList.contains("hidden")) closeModal();
      if (e.key === "Escape" && !$("ctx").classList.contains("hidden")) { $("ctx").classList.add("hidden"); const b = document.querySelector(".ib-ctx-back"); if (b) b.remove(); }
    });
  }

  // ---- start -----------------------------------------------------------------------
  async function start() {
    try {
      if (tg) { tg.ready(); tg.expand(); if (tg.setHeaderColor) tg.setHeaderColor("#FFFFFF"); }
    } catch (e) { /* not in Telegram */ }
    bind();
    // everything the first screen needs goes out at once: over the tunnel each round trip is slow
    const chatsP = req("/chats?limit=300").catch((e) => e);
    const tplP = loadTpls().catch(() => null);
    try {
      const me = await req("/me");
      S.me = me.user;
      S.ai = me.ai || { enabled: false };
      S.agents = me.agents || [];
      $("me-name").textContent = "Вы: " + S.me.name;
    } catch (e) {
      if (e.status === 403) showDenied();
      else toast("Сервер недоступен: " + e.message);
      return;
    }
    const d = await chatsP;
    if (d instanceof Error) toast(d.message);
    else {
      d.chats.forEach((c) => S.chats.set(c.id, c));
      S.rev = d.rev;
      S.more = d.more != null ? !!d.more : d.chats.length >= 300;  // a full page: there may be older chats
    }
    renderList();
    setTimeout(prefetchTop, 1200);
    await tplP;
    const m = /chat=(\d+)/.exec(location.hash);
    if (m) openChat(parseInt(m[1], 10));
    pollTimer = setTimeout(pollNow, 2500);
  }
  // Phone keyboard: the page lives in the visible box (js/keyboard.js); inside the CRM the
  // shell sizes the frame and this page only tells it about focus and keeps the thread at the bottom
  // When the visible box changes (keyboard, rotation): the keyboard opening brings the thread to the latest
  // message; otherwise someone reading older messages keeps their place instead of being thrown to the bottom.
  let distBottom = 0, wasKb = false;
  document.addEventListener("scroll", (e) => { const m = $("msgs"); if (m && e.target === m) distBottom = m.scrollHeight - m.scrollTop - m.clientHeight; }, true);
  const keepPlace = (st) => {
    if (EMBED && st) document.body.classList.toggle("kb", !!st.kb);
    const m = $("msgs"); if (!m || !S.open) return;
    const kb = st ? !!st.kb : wasKb;
    progScroll = Date.now();
    if ((kb && !wasKb) || distBottom < 120) m.scrollTop = m.scrollHeight;
    else m.scrollTop = Math.max(0, m.scrollHeight - m.clientHeight - distBottom);
    wasKb = kb;
  };
  if (EMBED) {
    if (NH.keyboard) NH.keyboard.embed((st) => keepPlace(st));
  } else if (NH.keyboard) {
    NH.keyboard.watch({ onFit: (st) => keepPlace(st) });
    const brand = $("search-ic"); if (brand) NH.keyboard.tapToDebug(brand);
  }
  start();
})();
