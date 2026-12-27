/* The «eye» of a banking app (v160): one tap hides the figures so the CRM can be shown to anybody.
   Works on the page's text, not on the formatters, so every page, sheet and tooltip is covered, also the ones written
   later. Money, percentages and phone numbers are hidden everywhere; in the places named by `full(el)` every figure is, except dates,
   times and apartment numbers. The state is kept on this device and shared with the frames (payments). */
(function () {
  "use strict";
  const KEY = "nh_eye", M = "•••", root = document.documentElement;
  const read = () => { try { return localStorage.getItem(KEY) === "1"; } catch (e) { return false; } };
  const NUM = "\\d[\\d\\s\\u00a0\\u202f.,]*";
  const MONEY = new RegExp(`(?:[−-]?\\$\\s?${NUM}(?:млн|тыс\\.?)?)|(?:[−-]?\\d(?:[\\d\\s\\u00a0\\u202f.,]*\\d)?[\\s\\u00a0\\u202f]?(?:\\$|%|€|₽|сум(?![а-я])|UZS|USD|EUR|RUB|млн|тыс\\.?))|(?:\\+\\d[\\d\\s()-]{7,}\\d)`, "g");
  // kept as they are: «1–27 дек.», «23.12», «14:00», «A-066», a year, «за 7 дн.»
  const FULL = /(\d{1,2}(?:\s?[–-]\s?\d{1,2})?[\s\u00a0](?=янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек)|(?<![\d.])\d{1,2}[.:]\d{2}(?!\d)|[A-ZА-Я]-\d+|(?<!\d)20\d\d(?!\d)|за \d+ дн)|\d(?:[\d\s\u00a0\u202f.,]*\d)?/g;
  const SKIP = "script,style,textarea,select,option,pre,code,.mono,#rep-text,[data-noeye]";
  let on = read(), full = () => false, ob = null;
  const txt = new Map(), attr = new Map(); // node → [original, masked]
  const cover = (s, el) => { const t = s.replace(MONEY, (m) => M + (/\s$/.test(m) ? " " : "")); return full(el) ? t.replace(FULL, (m, keep) => keep ? m : M) : t; };

  function node(n) {
    const el = n.parentElement;
    if (!el || !/\d/.test(n.data)) return;
    const was = txt.get(n);
    if (was && was[1] === n.data) return;
    if (el.closest(SKIP)) return;
    const s = n.data, t = cover(s, el);
    if (t !== s) { txt.set(n, [s, t]); n.data = t; }
  }
  function title(el) {
    const s = el.getAttribute("title"); if (!s) return;
    const t = s.replace(MONEY, M);
    if (t !== s) { attr.set(el, s); el.setAttribute("title", t); }
  }
  function walk(el) {
    if (el.nodeType === 3) { node(el); return; }
    if (el.nodeType !== 1) return;
    if (el.hasAttribute("title")) title(el);
    el.querySelectorAll("[title]").forEach(title);
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) node(n);
  }
  function drop() { for (const n of txt.keys()) if (!n.isConnected) txt.delete(n); for (const n of attr.keys()) if (!n.isConnected) attr.delete(n); }
  function apply() {
    root.classList.toggle("eye-off", on);
    document.querySelectorAll("[data-eye]").forEach((b) => { b.setAttribute("aria-pressed", on); b.setAttribute("aria-label", on ? "Показать цифры" : "Скрыть цифры"); b.title = on ? "Показать цифры" : "Скрыть цифры"; });
    if (on) {
      walk(document.body);
      ob = ob || new MutationObserver((list) => { // runs before the browser paints: a figure is never seen for a moment
        for (const m of list) if (m.type === "characterData") node(m.target); else m.addedNodes.forEach(walk);
        if (txt.size > 3000) drop();
      });
      ob.observe(document.body, { childList: true, characterData: true, subtree: true });
    } else {
      if (ob) { ob.takeRecords(); ob.disconnect(); }
      for (const [n, [s, t]] of txt) if (n.data === t) n.data = s;
      for (const [el, s] of attr) el.setAttribute("title", s);
      txt.clear(); attr.clear();
    }
  }
  const set = (v) => { if (v === on) return; on = v; apply(); };
  window.NH = window.NH || {};
  window.NH.eye = {
    get hidden() { return on; },
    start(o) { full = (o && o.full) || full; apply(); },
    toggle() { try { localStorage.setItem(KEY, on ? "0" : "1"); } catch (e) { /* private window */ } set(!on); return on; },
  };
  window.addEventListener("storage", (e) => { if (e.key === KEY) set(read()); });
  document.addEventListener("click", (e) => { if (e.target.closest("[data-eye]")) window.NH.eye.toggle(); });
})();
