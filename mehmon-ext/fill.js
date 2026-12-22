/* Runs inside the E-mehmon page. Finds a field by its visible caption (not by markup we cannot promise),
   puts a value in and reports what happened. Never presses «Далее», never submits, never pays. */
(() => {
  "use strict";
  if (window.__novaMehmon) return; window.__novaMehmon = true;
  const norm = (s) => String(s || "").toUpperCase().replace(/Ё/g, "Е").replace(/[^A-ZА-Я0-9]+/g, " ").trim();
  const CTRL = "input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), select, textarea";
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const after = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  // a select dressed up by a plugin is itself hidden or 1px wide: what counts is that its caption is on screen
  const usable = (el) => el.tagName === "SELECT" || visible(el);

  function caption(labels) {
    const want = labels.map(norm);
    const all = document.querySelectorAll("label, legend, span, div, p, b, strong, small, h4, h5, h6, dt, td");
    let best = null;
    for (const el of all) {
      if (el.childElementCount > 3 || el.textContent.length > 70) continue;
      const i = want.indexOf(norm(el.textContent));
      if (i < 0 || !visible(el) || el.closest("thead, th, option, .select2-container") || el.querySelector(CTRL)) continue;
      const score = (el.tagName === "LABEL" ? 0 : 1) + i * 2;
      if (!best || score < best.score || (score === best.score && best.el.contains(el))) best = { el, score };
    }
    return best && best.el;
  }
  function controls(labels) {
    const cap = caption(labels); if (!cap) return [];
    const byFor = cap.htmlFor && document.getElementById(cap.htmlFor);
    if (byFor && byFor.matches(CTRL)) return [byFor];
    for (let box = cap.parentElement, n = 0; box && box !== document.body && n < 6; box = box.parentElement, n++) {
      const list = [...box.querySelectorAll(CTRL)].filter((c) => after(cap, c) && usable(c) && !c.closest(".select2-container"));
      if (list.length) return list;
    }
    return [];
  }
  function fire(el, types) { for (const t of types) el.dispatchEvent(new Event(t, { bubbles: true })); }
  function type(el, v) {
    if (el._flatpickr) { el._flatpickr.setDate(v, true, "d/m/Y"); return; }
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
    fire(el, ["input", "change", "blur"]);
  }
  const optText = (el) => { const o = el.options[el.selectedIndex]; return o && o.value !== "" && !/НЕ ВЫБРАНО|^-*$/.test(o.text.toUpperCase().trim()) ? o.text.trim() : ""; };
  function choose(el, test) {
    const o = [...el.options].find((x) => x.value !== "" && test(norm(x.text), norm(x.value)));
    if (!o) return false;
    if (el.value !== o.value) { el.value = o.value; fire(el, ["input", "change"]); }
    return true;
  }
  const dmy = (iso) => (iso || "").split("-").reverse().join("/");
  const isoOf = (s) => { const m = /(\d{1,2})[./-](\d{1,2})[./-](\d{4})/.exec(s || ""); return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : ""; };
  function names(iso2) {
    const out = [];
    for (const l of ["ru", "en", "uz"]) try { out.push(norm(new Intl.DisplayNames([l], { type: "region" }).of(iso2))); } catch (e) { /* unknown code */ }
    return out.filter(Boolean);
  }
  // «TKM - TURKMENISTAN», «РОССИЙСКАЯ ФЕДЕРАЦИЯ»: the code first, then a name in any of three languages
  const LONG = { RUS: ["РОССИЙСКАЯ ФЕДЕРАЦИЯ", "RUSSIAN FEDERATION"], KOR: ["КОРЕЯ РЕСПУБЛИКА", "РЕСПУБЛИКА КОРЕЯ", "KOREA REPUBLIC OF", "REPUBLIC OF KOREA"], GBR: ["ВЕЛИКОБРИТАНИЯ", "UNITED KINGDOM"], USA: ["США", "СОЕДИНЕННЫЕ ШТАТЫ АМЕРИКИ", "UNITED STATES OF AMERICA"], TUR: ["ТУРЦИЯ", "TURKEY"], MDA: ["МОЛДОВА", "МОЛДАВИЯ"], BLR: ["БЕЛАРУСЬ", "БЕЛОРУССИЯ"], KGZ: ["КЫРГЫЗСТАН", "КИРГИЗИЯ"], TKM: ["ТУРКМЕНИСТАН", "ТУРКМЕНИЯ"], CZE: ["ЧЕХИЯ", "ЧЕШСКАЯ РЕСПУБЛИКА"], IRN: ["ИРАН", "ИРАН ИСЛАМСКАЯ РЕСПУБЛИКА"], CHN: ["КИТАЙ", "КНР"] };
  function chooseCountry(el, g) {
    const c3 = g.citizenship, all = [...names(g.iso2), ...(LONG[c3] || [])];
    return choose(el, (t, v) => v === c3 || t === c3 || t.startsWith(c3 + " ") || t.endsWith(" " + c3)) || choose(el, (t) => all.includes(t)) ||
      choose(el, (t) => all.some((n) => n.length > 4 && (t.startsWith(n + " ") || t.endsWith(" " + n))));
  }

  function one(f, g, again) {
    const cs = controls(f.labels); if (!cs.length) return null;
    const el = cs[0], sel = el.tagName === "SELECT", cur = sel ? optText(el) : el.value.trim();
    const res = (status, text) => ({ key: f.key + ":" + f.title, title: f.title, status, text: text || "" });
    if (el.disabled || (el.readOnly && cur)) return f.mode === "check" ? null : res("kept", cur);
    if (f.kind === "name3") {
      const three = cs.filter((c) => c.tagName === "INPUT").slice(0, 3), want = [g.surname, g.given, g.patronymic || "XXX"];
      if (!three.some((c, i) => i < 2 && c.value.trim())) { three.forEach((c, i) => type(c, want[i])); return res("ok", want.slice(0, 2).join(" ")); }
      const bad = [0, 1].some((i) => three[i] && norm(three[i].value) !== norm(want[i]));
      const shown = three.slice(0, 2).map((c) => c.value.trim()).join(" ");
      return bad ? res("warn", `в E-mehmon «${shown}», в паспорте «${want.slice(0, 2).join(" ")}»`) : res("ok", shown);
    }
    if (f.kind === "visa_until") { const u = isoOf(cur); return u && u < g.today ? res("warn", `в E-mehmon виза до ${cur} — уже закончилась, сверьте с гостем`) : null; }
    if (f.kind === "cadastre") {
      if (!sel) return res("miss", "выберите сами");
      const want = norm(g.cadastre);
      if (!want) return res(cur ? "learn" : "ask", cur);
      if (cur && norm(cur) !== want && !again) return res("wrong", `выбрана «${cur}», а гость живёт в ${g.apartment}`);
      return choose(el, (t) => t === want) ? res("ok", g.cadastre) : res("wrong", `в этом кабинете нет квартиры ${g.apartment}`);
    }
    if (f.mode === "empty" && cur) return res("kept", cur);
    if (f.kind === "option") return sel && choose(el, (t) => f.value.map(norm).includes(t)) ? res("ok", optText(el)) : res("miss", "выберите сами");
    if (f.kind === "country") return sel && chooseCountry(el, g) ? res("ok", optText(el)) : res("miss", "выберите сами");
    if (f.kind === "sex") {
      const w = g.sex === "F" ? ["ЖЕНЩИНА", "ЖЕНСКИЙ", "FEMALE", "F", "Ж"] : ["МУЖЧИНА", "МУЖСКОЙ", "MALE", "M", "М"];
      return sel && choose(el, (t) => w.includes(t)) ? res("ok", optText(el)) : res("miss", "выберите сами");
    }
    const v = f.kind === "date" ? dmy(g[f.key]) : String(g[f.key] || "");
    if (!v) return res("miss", "нет в CRM");
    type(el, v);
    const same = f.kind === "date" ? isoOf(el.value) === g[f.key] : norm(el.value) === norm(v);
    return same ? res("ok", v) : res("miss", "впишите " + v);
  }

  let plus = 0;
  function children(g) {
    const rows = [...document.querySelectorAll("input")].filter((i) => visible(i) && /ФИО РЕБЕНКА/.test(norm(i.placeholder)));
    if (!rows.length) return null;
    const kids = g.children || [], base = { key: "children", title: "Дети" };
    if (!kids.length) return Object.assign(base, { status: "kept", text: "без детей" });
    kids.forEach((k, i) => {
      if (!rows[i] || rows[i].value.trim()) return;
      type(rows[i], k.name);
      const next = [...document.querySelectorAll(CTRL)].filter((c) => after(rows[i], c) && usable(c) && (!rows[i + 1] || after(c, rows[i + 1])));
      const d = next.find((c) => c.tagName === "INPUT"), s = next.find((c) => c.tagName === "SELECT");
      if (d) type(d, dmy(k.birth));
      if (s) choose(s, (t) => (k.sex === "F" ? ["ЖЕНЩИНА", "ЖЕНСКИЙ", "FEMALE"] : ["МУЖЧИНА", "МУЖСКОЙ", "MALE"]).includes(t));
    });
    if (rows.length < kids.length) {
      const last = rows[rows.length - 1];
      const add = [...document.querySelectorAll("button, a, [role=button], [onclick]")].find((b) => visible(b) && after(last, b) && /plus|add/i.test(b.className + b.innerHTML));
      if (add && plus < kids.length) { plus++; add.click(); return Object.assign(base, { status: "ok", text: `добавляю строку…` }); }
      return Object.assign(base, { status: "miss", text: `добавьте строку кнопкой «+» (детей: ${kids.length})` });
    }
    return Object.assign(base, { status: "ok", text: kids.map((k) => k.name).join(", ") });
  }

  // whose cabinet is open: the Latin full name in the top right corner
  function account() {
    let best = null;
    for (const el of document.querySelectorAll("a, button, span, div, b, p, h6")) {
      if (el.childElementCount > 2 || !visible(el) || el.closest("table, form")) continue;
      const s = el.textContent.replace(/\s+/g, " ").trim();
      if (s.length > 60 || !/^[A-Z][A-Z'‘’ʻ`-]+( [A-Z][A-Z'‘’ʻ`-]*){1,3}$/.test(s)) continue;
      const r = el.getBoundingClientRect();
      if (r.top + scrollY > 330 || r.right < innerWidth * 0.6) continue;
      if (!best || r.right >= best.right) best = { s, right: r.right };
    }
    return best ? best.s : "";
  }
  // rows of the «Листок прибытия» table: who is registered already
  function table() {
    const out = [];
    for (const t of document.querySelectorAll("table")) {
      const head = [...t.querySelectorAll("thead th")].map((h) => norm(h.textContent)), at = (n) => head.indexOf(n);
      if (at("ПАСПОРТ") < 0 || at("ОПЛАТА") < 0) continue;
      for (const tr of t.querySelectorAll("tbody tr")) {
        const c = tr.children, get = (n) => (at(n) >= 0 && c[at(n)] ? c[at(n)].textContent.trim() : ""), pay = norm(get("ОПЛАТА"));
        if (get("ПАСПОРТ")) out.push({ id: get("ID"), passport: norm(get("ПАСПОРТ")).replace(/ /g, ""), arrived: isoOf(get("ПРИБЫЛ")), days: parseInt(get("ПРИБЫЛ НА"), 10) || 0, paid: /ОПЛАЧЕН/.test(pay) && !/НЕ ОПЛАЧЕН|НЕОПЛАЧЕН/.test(pay) });
      }
    }
    return out;
  }
  // captions and field types without any values: enough to repair the matching if E-mehmon changes the form
  function outline() {
    return [...document.querySelectorAll(CTRL)].filter((c) => usable(c)).map((c) => {
      const box = c.closest("div, td, li"), l = (c.id && document.querySelector(`label[for="${CSS.escape(c.id)}"]`)) || (box && box.querySelector("label")) || (box && box.previousElementSibling);
      return [c.tagName.toLowerCase(), c.type || "", "name=" + (c.name || ""), "id=" + (c.id || ""), "class=" + String(c.className).slice(0, 60), "ph=" + (c.placeholder || ""), "подпись=" + (l ? l.textContent.trim().slice(0, 40) : ""),
        c.tagName === "SELECT" && c.options.length && !/кадастр/i.test(l ? l.textContent : "") ? "варианты=" + [...c.options].slice(0, 4).map((o) => o.value + "|" + o.text.trim()).join("; ") : ""].filter(Boolean).join(" · ");
    }).join("\n");
  }
  document.addEventListener("nova-mehmon-ask", (e) => {
    let q = {}; try { q = JSON.parse(e.detail); } catch (x) { return; }
    const out = { n: q.n };
    try {
      if (q.outline) out.outline = outline();
      else {
        out.account = account(); out.table = table(); out.fields = [];
        if (q.guest) {
          if (q.fresh) plus = 0;
          for (const f of q.form) {
            const key = f.key + ":" + f.title;
            // what we typed once is the person's from then on: later passes only look, they do not overwrite
            const passive = (q.done || []).includes(key) && !["name3", "visa_until", "cadastre"].includes(f.kind);
            if (passive) { if (controls(f.labels).length) out.fields.push({ key, title: f.title, status: "seen" }); continue; }
            const r = one(f, q.guest, q.fresh); if (r) out.fields.push(r);
          }
          const k = children(q.guest); if (k) out.fields.push(k);
        }
      }
    } catch (x) { out.error = String(x && x.message || x); }
    document.dispatchEvent(new CustomEvent("nova-mehmon-tell", { detail: JSON.stringify(out) }));
  });
})();
