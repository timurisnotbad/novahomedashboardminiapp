/* Nova Home — prices from the chessboard for any website (v143).
 *
 *   <div data-nova-prices></div>
 *   <script src="https://<crm-address>/widget/prices.js" async></script>
 *
 * Options on the <div>: data-apartment="A-207" (one apartment, calendar open), data-lang="ru|en|uz",
 * data-color="#5B47E0" (buttons), data-book="https://wa.me/998…" (overrides the CRM booking link).
 * The page's own styles cannot break it (Shadow DOM); the font is inherited from the site.
 */
(function () {
  "use strict";
  var me = document.currentScript;
  var BASE = me && me.src ? new URL(me.src, location.href).origin : "";

  var MON = {
    ru: ["янв", "февр", "мар", "апр", "мая", "июня", "июля", "авг", "сент", "окт", "нояб", "дек"],
    en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    uz: ["yan", "fev", "mar", "apr", "may", "iyun", "iyul", "avg", "sen", "okt", "noy", "dek"]
  };
  var MONTH = {
    ru: ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"],
    en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
    uz: ["Yanvar", "Fevral", "Mart", "Aprel", "May", "Iyun", "Iyul", "Avgust", "Sentabr", "Oktabr", "Noyabr", "Dekabr"]
  };
  var WD = { ru: ["пн", "вт", "ср", "чт", "пт", "сб", "вс"], en: ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"], uz: ["Du", "Se", "Ch", "Pa", "Ju", "Sh", "Ya"] };
  function ruN(n, a, b, c) { var m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; }
  var T = {
    ru: {
      ci: "Заезд", co: "Выезд", pick: "Выберите даты — покажем стоимость", clear: "Сбросить",
      from: function (p) { return "<small>от</small> " + p + " <small>/ ночь</small>"; },
      total: function (p, n) { return p + " <small>за " + n + " " + ruN(n, "ночь", "ночи", "ночей") + "</small>"; },
      nights: function (n) { return n + " " + ruN(n, "ночь", "ночи", "ночей"); },
      busy: "занято", min: function (n) { return "минимум " + n + " " + ruN(n, "ночь", "ночи", "ночей"); }, noprice: "цена по запросу",
      more: function (n) { return "Показать занятые (" + n + ")"; }, cal: "Календарь цен", hide: "Скрыть календарь", book: "Забронировать", none: "На эти даты свободных квартир нет — попробуйте другие",
      foot: "Цены в $ за ночь", upd: "обновлены", checkout: "выезд",
      msg: function (a, ci, co, n, t) { return "Здравствуйте! Хочу забронировать " + a + ": " + ci + " – " + co + " (" + n + "), " + t + " по сайту."; }
    },
    en: {
      ci: "Check-in", co: "Check-out", pick: "Pick your dates to see the total", clear: "Clear",
      from: function (p) { return "<small>from</small> " + p + " <small>/ night</small>"; },
      total: function (p, n) { return p + " <small>for " + n + (n === 1 ? " night" : " nights") + "</small>"; },
      nights: function (n) { return n + (n === 1 ? " night" : " nights"); },
      busy: "booked", min: function (n) { return "min " + n + " nights"; }, noprice: "price on request",
      more: function (n) { return "Show booked (" + n + ")"; }, cal: "Price calendar", hide: "Hide calendar", book: "Book", none: "Nothing free for these dates — try others",
      foot: "Prices in $ per night", upd: "updated", checkout: "check-out",
      msg: function (a, ci, co, n, t) { return "Hello! I'd like to book " + a + ": " + ci + " – " + co + " (" + n + "), " + t + " on the website."; }
    },
    uz: {
      ci: "Kelish", co: "Ketish", pick: "Narxni ko'rish uchun sanalarni tanlang", clear: "Tozalash",
      from: function (p) { return p + " <small>dan / kecha</small>"; },
      total: function (p, n) { return p + " <small>" + n + " kecha uchun</small>"; },
      nights: function (n) { return n + " kecha"; },
      busy: "band", min: function (n) { return "kamida " + n + " kecha"; }, noprice: "narx so'rov bo'yicha",
      more: function (n) { return "Band kvartiralar (" + n + ")"; }, cal: "Narxlar taqvimi", hide: "Taqvimni yopish", book: "Bron qilish", none: "Bu sanalarga bo'sh kvartira yo'q — boshqa sanalarni tanlang",
      foot: "Narxlar $ da, bir kecha uchun", upd: "yangilangan", checkout: "ketish",
      msg: function (a, ci, co, n, t) { return "Assalomu alaykum! " + a + " ni bron qilmoqchiman: " + ci + " – " + co + " (" + n + "), saytda " + t + "."; }
    }
  };

  var CSS = [
    ":host{display:block;font:inherit;color:#16162A;-webkit-text-size-adjust:100%}",
    "*{box-sizing:border-box}",
    ".nv{display:flex;flex-direction:column;gap:12px;font:inherit;line-height:1.4}",
    ".bar{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end}",
    ".bar label{display:flex;flex-direction:column;gap:4px;flex:1 1 140px;min-width:0;font-size:12px;color:#6B6F85}",
    ".bar input{font:inherit;font-size:16px;color:#16162A;background:#fff;border:1px solid #DCDDE6;border-radius:10px;padding:10px 12px;min-height:44px;width:100%;-webkit-appearance:none;appearance:none}",
    ".bar input:focus{outline:2px solid var(--acc);outline-offset:-1px;border-color:transparent}",
    ".clr{font:inherit;font-size:14px;background:none;border:0;color:var(--acc);padding:10px 4px;min-height:44px;cursor:pointer}",
    ".hint{font-size:14px;color:#6B6F85}",
    ".hint b{color:#16162A}",
    ".list{display:flex;flex-direction:column;gap:10px}",
    ".ap{background:#fff;border:1px solid #E7E8EF;border-radius:14px;padding:14px 16px;display:flex;flex-direction:column;gap:10px}",
    ".ap.off{opacity:.62}",
    ".ap-h{display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap}",
    ".ap-h b{font-size:16px}",
    ".ap-h .sub{display:block;font-size:12px;color:#6B6F85;font-weight:400}",
    ".pr{font-size:18px;font-weight:600;white-space:nowrap}",
    ".pr small{font-size:13px;font-weight:400;color:#6B6F85}",
    ".no{font-size:14px;font-weight:500;color:#9A9CB0}",
    ".ap-a{display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between}",
    ".lnk{font:inherit;font-size:14px;background:none;border:0;padding:6px 0;color:var(--acc);cursor:pointer}",
    ".book{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 18px;border-radius:10px;background:var(--acc);color:#fff;text-decoration:none;font-size:14px;font-weight:600}",
    ".cal{display:flex;flex-direction:column;gap:8px}",
    ".cal-h{display:flex;align-items:center;justify-content:space-between;font-weight:600}",
    ".nav{font:inherit;font-size:20px;line-height:1;width:40px;height:40px;border-radius:10px;border:1px solid #E7E8EF;background:#fff;color:#16162A;cursor:pointer}",
    ".nav:disabled{opacity:.3;cursor:default}",
    ".g{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:3px}",
    ".wd{font-size:11px;color:#9A9CB0;text-align:center;padding:2px 0}",
    ".d{font:inherit;border:0;border-radius:8px;background:#F4F4F8;color:#16162A;min-height:46px;padding:4px 2px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;cursor:pointer}",
    ".d b{font-size:14px;font-weight:600}",
    ".d i{font-style:normal;font-size:10px;color:#6B6F85}",
    ".d.x{background:transparent;cursor:default}",
    ".d.x b{color:#C9CAD6;font-weight:400}",
    ".d.bz{background:transparent}",
    ".d.bz b{color:#B7B8C7;text-decoration:line-through;font-weight:400}",
    ".d.bz i{color:#B7B8C7}",
    ".d.in{background:color-mix(in srgb,var(--acc) 14%,#fff)}",
    ".d.s,.d.e{background:var(--acc)}",
    ".d.s b,.d.e b,.d.s i,.d.e i{color:#fff;text-decoration:none}",
    ".pad{visibility:hidden}",
    ".foot{font-size:12px;color:#9A9CB0}"
  ].join("");

  function iso(d) { return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); }
  function parse(s) { var p = s.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function add(s, n) { var d = parse(s); d.setDate(d.getDate() + n); return iso(d); }
  function diff(a, b) { return Math.round((parse(b) - parse(a)) / 864e5); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  function mount(el) {
    if (el.__nova) return el.__nova;
    var lang = (el.getAttribute("data-lang") || document.documentElement.lang || "ru").slice(0, 2).toLowerCase();
    if (!T[lang]) lang = lang === "uz" ? "uz" : lang === "ru" ? "ru" : "en";
    var t = T[lang], one = el.getAttribute("data-apartment") || "";
    var root = el.shadowRoot || el.attachShadow({ mode: "open" });
    var S = { data: null, ci: "", co: "", open: one || "", month: null, all: false };
    var api = { reload: load, el: el };
    el.__nova = api;
    var money = function (v) { return (S.data && S.data.symbol || "$") + Math.round(v).toLocaleString(lang === "en" ? "en-US" : "ru-RU"); };
    var dShort = function (s) { var d = parse(s); return d.getDate() + " " + MON[lang][d.getMonth()]; };

    function cell(a, day) { var i = diff(S.data.from, day); return i >= 0 && i < a.days.length ? a.days[i] : null; }
    function quote(a) {
      var n = diff(S.ci, S.co), total = 0, need = 1;
      for (var k = 0; k < n; k++) {
        var c = cell(a, add(S.ci, k));
        if (!c) return { ok: false, why: "price" };
        if (!c[1]) return { ok: false, why: "busy" };
        if (!c[0]) return { ok: false, why: "price" };
        total += c[0];
        if (k === 0 && c[2]) need = c[2];
      }
      if (n < need) return { ok: false, why: "min", min: need };
      return { ok: true, n: n, total: total };
    }
    function bookUrl(a, q) {
      var url = el.getAttribute("data-book") || S.data.book_url || "";
      if (!url) return "";
      if (/(^https?:\/\/)?(wa\.me|api\.whatsapp\.com)\//.test(url) && url.indexOf("text=") < 0 && q) {
        var text = t.msg(a.title || a.name, dShort(S.ci), dShort(S.co), t.nights(q.n), money(q.total));
        url += (url.indexOf("?") < 0 ? "?" : "&") + "text=" + encodeURIComponent(text);
      }
      return url;
    }
    function calendar(a) {
      var first = parse(S.data.from), last = parse(add(S.data.from, S.data.days - 1));
      var m = S.month || parse(S.ci || S.data.from);
      m = new Date(m.getFullYear(), m.getMonth(), 1);
      S.month = m;
      var canPrev = m > new Date(first.getFullYear(), first.getMonth(), 1);
      var canNext = new Date(m.getFullYear(), m.getMonth() + 1, 1) <= last;
      var h = '<div class="cal"><div class="cal-h"><button class="nav" data-m="-1"' + (canPrev ? "" : " disabled") + ' aria-label="‹">‹</button><span>' +
        MONTH[lang][m.getMonth()] + " " + m.getFullYear() + '</span><button class="nav" data-m="1"' + (canNext ? "" : " disabled") + ' aria-label="›">›</button></div><div class="g">';
      h += WD[lang].map(function (w) { return '<div class="wd">' + w + "</div>"; }).join("");
      var lead = (m.getDay() + 6) % 7;
      for (var p = 0; p < lead; p++) h += '<div class="pad"></div>';
      var dim = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
      for (var d = 1; d <= dim; d++) {
        var day = iso(new Date(m.getFullYear(), m.getMonth(), d)), c = cell(a, day);
        var cls = "d", price = "";
        if (!c) cls += " x";
        else {
          if (!c[1]) cls += " bz";
          if (c[0]) price = money(c[0]);
        }
        if (S.ci && day === S.ci) cls += " s";
        else if (S.co && day === S.co) cls += " e";
        else if (S.ci && S.co && day > S.ci && day < S.co) cls += " in";
        var lbl = c && !c[1] ? t.busy : price;
        h += '<button class="' + cls + '" data-d="' + day + '"' + (c ? "" : " disabled") + "><b>" + d + "</b><i>" + (esc(lbl) || "&nbsp;") + "</i></button>";
      }
      return h + "</div></div>";
    }
    function card(a) {
      var head = "<div><b>" + esc(a.title || a.name) + "</b>" + (a.title ? '<span class="sub">' + esc(a.name) + "</span>" : "") + "</div>";
      var pr, q = null, off = false;
      if (S.ci && S.co) {
        q = quote(a);
        if (q.ok) pr = t.total(money(q.total), q.n);
        else { off = true; pr = '<span class="no">' + (q.why === "busy" ? t.busy : q.why === "min" ? t.min(q.min) : t.noprice) + "</span>"; }
      } else pr = a.from_price ? t.from(money(a.from_price)) : '<span class="no">' + t.noprice + "</span>";
      var open = S.open === a.name, url = q && q.ok ? bookUrl(a, q) : "";
      var acts = (one ? "<span></span>" : '<button class="lnk" data-cal="' + esc(a.name) + '">' + (open ? t.hide : t.cal) + "</button>") +
        (url ? '<a class="book" href="' + esc(url) + '" target="_blank" rel="noopener">' + t.book + "</a>" : "");
      return '<div class="ap' + (off ? " off" : "") + '"><div class="ap-h">' + head + '<div class="pr">' + pr + "</div></div>" +
        (open ? calendar(a) : "") + '<div class="ap-a">' + acts + "</div></div>";
    }
    function render() {
      var D = S.data;
      if (!D || !D.enabled || !D.apartments || !D.apartments.length) { root.innerHTML = ""; return; }
      var last = add(D.from, D.days - 1), aps = D.apartments.slice();
      var hint, hidden = 0;
      if (S.ci && S.co) {
        var qs = {};
        aps.forEach(function (a) { qs[a.name] = quote(a); });
        aps.sort(function (x, y) { var a = qs[x.name], b = qs[y.name]; return (b.ok - a.ok) || (a.ok ? a.total - b.total : 0); });
        var any = aps.some(function (a) { return qs[a.name].ok; });
        hint = "<b>" + dShort(S.ci) + " – " + dShort(S.co) + "</b> · " + t.nights(diff(S.ci, S.co)) + (any ? "" : "<br>" + t.none);
        if (any && !S.all && !one) {  // taken units fold away: the guest sees what can be booked
          hidden = aps.filter(function (a) { return !qs[a.name].ok; }).length;
          aps = aps.filter(function (a) { return qs[a.name].ok || a.name === S.open; });
          hidden -= aps.filter(function (a) { return !qs[a.name].ok; }).length;
        }
      } else if (S.ci) hint = "<b>" + dShort(S.ci) + "</b> → " + t.checkout + "?";
      else hint = t.pick;
      var upd = D.updated ? " · " + t.upd + " " + dShort(D.updated.slice(0, 10)) : "";
      root.innerHTML = "<style>" + CSS + ":host{--acc:" + esc(el.getAttribute("data-color") || "#5B47E0") + "}</style>" +
        '<div class="nv"><div class="bar"><label><span>' + t.ci + '</span><input type="date" data-k="ci" min="' + D.from + '" max="' + last + '" value="' + S.ci + '"></label>' +
        "<label><span>" + t.co + '</span><input type="date" data-k="co" min="' + (S.ci ? add(S.ci, 1) : add(D.from, 1)) + '" max="' + add(last, 1) + '" value="' + S.co + '"></label>' +
        (S.ci || S.co ? '<button class="clr" data-clear>' + t.clear + "</button>" : "") + "</div>" +
        '<div class="hint">' + hint + '</div><div class="list">' + aps.map(card).join("") + (hidden ? '<button class="lnk" data-all>' + t.more(hidden) + "</button>" : "") + "</div>" +
        '<div class="foot">' + t.foot + upd + "</div></div>";
    }
    function pick(day) {
      var a = S.data.apartments.filter(function (x) { return x.name === S.open; })[0];
      var c = a && cell(a, day);
      if (S.ci && !S.co && day > S.ci) { S.co = day; return render(); }  // a taken day can still be the check-out day
      if (!c || !c[1]) return;
      S.ci = day; S.co = "";
      render();
    }
    root.addEventListener("click", function (e) {
      var b = e.target.closest("button");
      if (!b) return;
      if (b.hasAttribute("data-clear")) { S.ci = S.co = ""; S.all = false; return render(); }
      if (b.hasAttribute("data-all")) { S.all = true; return render(); }
      if (b.hasAttribute("data-cal")) { var n = b.getAttribute("data-cal"); S.open = S.open === n ? "" : n; S.month = null; return render(); }
      if (b.hasAttribute("data-m")) { S.month = new Date(S.month.getFullYear(), S.month.getMonth() + (+b.getAttribute("data-m")), 1); return render(); }
      if (b.hasAttribute("data-d")) pick(b.getAttribute("data-d"));
    });
    root.addEventListener("change", function (e) {
      var k = e.target.getAttribute && e.target.getAttribute("data-k");
      if (!k) return;
      S[k] = e.target.value || "";
      S.all = false;
      if (S.ci && S.co && S.co <= S.ci) S.co = "";
      S.month = null;
      render();
    });
    function load() {
      var src = el.getAttribute("data-src") || (BASE + "/api/public/prices?days=180" + (one ? "&apartment=" + encodeURIComponent(one) : ""));
      return fetch(src, { credentials: el.getAttribute("data-src") ? "same-origin" : "omit" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { S.data = d; if (one && d && d.apartments && d.apartments[0]) S.open = d.apartments[0].name; render(); })
        .catch(function () { root.innerHTML = ""; });
    }
    load();
    return api;
  }

  function init() {
    var els = document.querySelectorAll("[data-nova-prices]");
    for (var i = 0; i < els.length; i++) mount(els[i]);
  }
  window.NovaPrices = { mount: mount, init: init };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
