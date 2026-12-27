/* «Скрыть данные» (v160, three positions since v161; Настройки → Я), so the CRM can be shown to anybody:
     part — money, phones, e-mails, passport numbers and names of guests;
     all  — also percentages and, in the places named by `full(el)`, every other figure except dates, times, apartments.
   Works on the page's text, not on the formatters, so every page, sheet and tooltip is covered, also the ones written
   later. Names of guests are learnt from the server's answers (common.js → eye.learn), names of the staff stay.
   The state is kept on this device and shared with the frames (chats, payments). */
(function () {
  "use strict";
  const KEY = "nh_eye", M = "•••", WHO = "Гость", root = document.documentElement;
  const read = () => { try { const v = localStorage.getItem(KEY); return v === "part" ? "part" : v === "all" || v === "1" ? "all" : ""; } catch (e) { return ""; } };
  const NUM = "\\d[\\d\\s\\u00a0\\u202f.,]*";
  const MONEY = new RegExp(`(?:[−-]?\\$\\s?${NUM}(?:млн|тыс\\.?)?)|(?:[−-]?\\d(?:[\\d\\s\\u00a0\\u202f.,]*\\d)?[\\s\\u00a0\\u202f]?(?:\\$|€|₽|сум(?![а-я])|so['’‘]?m\\b|UZS|USD|EUR|RUB|млн|тыс\\.?))`, "gi");
  const PERCENT = /[−-]?\d(?:[\d.,]*\d)?[\s\u00a0]?%/g;
  // a phone with «+», a bare one of 10-15 digits (a booking number has 9), a card, a passport, an e-mail
  const PRIVATE = /\+\d[\d\s()-]{7,}\d|(?<![\d-])\d{10,16}(?!\d)|(?<!\d)(?:\d{4} ){3}\d{4}(?!\d)|(?<![\p{L}\d])[A-Z]{1,2}\d{7,8}(?!\d)|[\w.+-]+@[\w-]+\.[\w.-]*\w/gu;
  // kept as they are: «1–27 дек.», «23.12», «14:00», «A-066», a year, «за 7 дн.»
  const FULL = /(\d{1,2}(?:\s?[–-]\s?\d{1,2})?[\s\u00a0](?=янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек)|(?<![\d.])\d{1,2}[.:]\d{2}(?!\d)|[A-ZА-Я]-\d+|(?<!\d)20\d\d(?!\d)|за \d+ дн)|\d(?:[\d\s\u00a0\u202f.,]*\d)?/g;
  const SKIP = "script,style,textarea,pre,code,.mono,#rep-text,.side,[data-noeye]";
  let mode = read(), full = () => false, words = false, ob = null, started = false;
  const txt = new Map(), attr = new Map(); // node → [original, masked]

  // ---- names of guests ----------------------------------------------------------------------
  const STOP = new Set("гость гости guest guests клиент client booking com airbnb ostrovok telegram instagram whatsapp facebook messenger nova home новый новая сделка сайт прямая прямой бронь без имени чат кв апартаменты".split(" "));
  const WORD = /[\p{L}\p{M}][\p{L}\p{M}'’`-]*/gu;
  const low = (s) => s.toLowerCase().replace(/ё/g, "е");
  const names = new Map(), single = new Set(), keep = new Set(), seen = new Set(); // first word → [[words…]…]; words of the names; staff
  function add(s) {
    if (typeof s !== "string" || s.length < 2 || s.length > 90 || seen.has(s)) return;
    seen.add(s);
    // a deal is called «Имя · A-066», a chat «051кв 23.12-25.12» (no name in it)
    const w = (s.split(" · ")[0].replace(/(?:^|\s)[A-ZА-Я]?-?\d+\s*кв\.?/gi, " ").match(WORD) || []).map(low).filter((x) => x !== "кв");
    if (!w.length || w.every((x) => STOP.has(x) || x.length < 2)) return;
    if (w.length === 1 && w[0].length < 3) return;
    const l = names.get(w[0]) || names.set(w[0], []).get(w[0]);
    l.push(w); l.sort((a, b) => b.length - a.length);
    if (w.length > 1) w.forEach((x) => { if (x.length > 3 && !STOP.has(x)) single.add(x); });
  }
  const GUEST = ["guest", "client_name", "push_name", "guest_name", "chat_title", "surname", "given", "first_name", "last_name"];
  function learn(d, deep) {
    if (!d || typeof d !== "object" || (deep || 0) > 8) return;
    if (Array.isArray(d)) { d.forEach((x) => learn(x, (deep || 0) + 1)); return; }
    if ("role" in d) { (String(d.name || "").match(WORD) || []).forEach((x) => keep.add(low(x))); return; }
    GUEST.forEach((k) => add(d[k]));
    ["author", "last_author", "assignee", "owner_name"].forEach((k) => { if (typeof d[k] === "string") (d[k].match(WORD) || []).forEach((x) => keep.add(low(x))); });
    if ("phone" in d || "last_at" in d || "stage_id" in d || "citizenship" in d) { add(d.name); add(d.title); } else if ("channel" in d) add(d.title);
    if (d.chat_names && typeof d.chat_names === "object") Object.values(d.chat_names).forEach((v) => add(typeof v === "string" ? v : v && (v.name || v.title)));
    for (const k in d) if (d[k] && typeof d[k] === "object") learn(d[k], (deep || 0) + 1);
  }
  function hideNames(s) {
    if (!names.size) return s;
    const t = []; let m; WORD.lastIndex = 0;
    while ((m = WORD.exec(s))) t.push([low(m[0]), m.index, m.index + m[0].length, m[0]]);
    let out = "", at = 0;
    for (let i = 0; i < t.length; i++) {
      const hit = (names.get(t[i][0]) || []).find((w) => w.every((x, j) => t[i + j] && t[i + j][0] === x && (!j || /^[\s.,\u00a0()«»"]{1,4}$/.test(s.slice(t[i + j - 1][2], t[i + j][1])))));
      const up = t[i][3][0] !== t[i][3][0].toLowerCase() || !/\p{Lu}/u.test(t[i][3][0].toUpperCase());
      const n = hit && (hit.length > 1 || (up && !keep.has(t[i][0]))) ? hit.length : words && up && single.has(t[i][0]) && !keep.has(t[i][0]) ? 1 : 0;
      if (!n) continue;
      let e = t[i + n - 1][2]; if (n > 1 && t[i + n - 1][0].length === 1 && s[e] === ".") e++;
      out += s.slice(at, t[i][1]) + WHO; at = e; i += n - 1;
    }
    return at ? out + s.slice(at) : s;
  }

  // ---- text ---------------------------------------------------------------------------------
  const dots = (m) => M + (/\s$/.test(m) ? " " : "");
  function cover(s, el) {
    let t = s;
    if (/\d|@/.test(t)) {
      t = t.replace(PRIVATE, M).replace(MONEY, dots);
      if (mode === "all") { t = t.replace(PERCENT, M); if (el && el.tagName !== "OPTION" && full(el)) t = t.replace(FULL, (m, k) => k ? m : M); }
    }
    return hideNames(t);
  }
  function node(n) {
    const el = n.parentElement;
    if (!el || n.data.length < 1 || !/[\d\p{L}]/u.test(n.data)) return;
    const was = txt.get(n);
    if (was && was[1] === n.data) return;
    if (el.closest(SKIP) || (el.tagName === "OPTION" && !el.hasAttribute("value"))) return;
    const s = n.data, t = el.closest(".avatar,.n-av,.ib-av") ? s.replace(/\p{L}+/u, "Г").replace(/\d+/, "") : cover(s, el);
    if (t !== s) { txt.set(n, [s, t]); n.data = t; }
  }
  function title(el) {
    const s = el.getAttribute("title"); if (!s) return;
    const t = cover(s, null);
    if (t !== s) { attr.set(el, s); el.setAttribute("title", t); }
  }
  const field = (el) => { if (el.type !== "search" && el.value && !el.closest(SKIP) && cover(el.value, null) !== el.value) el.classList.add("eye-dot"); };
  function walk(el) {
    if (el.nodeType === 3) { node(el); return; }
    if (el.nodeType !== 1) return;
    if (el.hasAttribute("title")) title(el);
    if (el.tagName === "INPUT") field(el);
    el.querySelectorAll("[title]").forEach(title); el.querySelectorAll("input").forEach(field);
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) node(n);
  }
  function drop() { for (const n of txt.keys()) if (!n.isConnected) txt.delete(n); for (const n of attr.keys()) if (!n.isConnected) attr.delete(n); }
  function show() {
    if (ob) { ob.takeRecords(); ob.disconnect(); }
    for (const [n, [s, t]] of txt) if (n.data === t) n.data = s;
    for (const [el, s] of attr) el.setAttribute("title", s);
    document.querySelectorAll(".eye-dot").forEach((el) => el.classList.remove("eye-dot"));
    txt.clear(); attr.clear();
  }
  function apply() {
    show();
    root.classList.toggle("eye-off", !!mode);
    document.querySelectorAll("[data-eye]").forEach((b) => b.classList.toggle("is-on", b.dataset.eye === mode));
    if (!mode) return;
    walk(document.body);
    ob = ob || new MutationObserver((list) => { // runs before the browser paints: nothing is seen for a moment
      for (const m of list) if (m.type === "characterData") node(m.target); else m.addedNodes.forEach(walk);
      if (txt.size > 3000) drop();
    });
    ob.observe(document.body, { childList: true, characterData: true, subtree: true });
  }
  function set(v, save) {
    if (save) { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch (e) { /* private window */ } }
    if (v === mode) return;
    mode = v; if (started) apply();
  }
  window.NH = window.NH || {};
  window.NH.eye = {
    get mode() { return mode; },
    // full(el): places where «Всё» hides every figure; words: a guest's first name alone is hidden too (chats)
    start(o) { full = (o && o.full) || full; words = !!(o && o.words); started = true; apply(); },
    learn(d) { if (started) try { learn(d); } catch (e) { /* an odd answer must not break the page */ } },
    set: (v) => set(v, true),
  };
  const st = document.createElement("style");
  st.textContent = ".eye-off .eye-dot:not(:focus), .eye-off input[type=tel]:not(:focus), .eye-off input[type=number]:not(:focus), .eye-off input[inputmode=decimal]:not(:focus) { -webkit-text-security:disc; }"
    + " .eye-off .ib-msgs img, .eye-off .ib-msgs video { filter:blur(16px); }";
  document.head.appendChild(st);
  window.addEventListener("storage", (e) => { if (e.key === KEY || e.key === null) set(read()); });
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-eye]"); if (b) set(b.dataset.eye, true); });
})();
