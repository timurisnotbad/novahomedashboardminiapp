/* Guest page /g/<token>: photo of the passport → check what was read → done. */
(function () {
  "use strict";
  const TOKEN = location.pathname.split("/").filter(Boolean).pop();
  const API = "/api/public/checkin/" + encodeURIComponent(TOKEN);
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const T = {
    ru: { name: "RU", h: "Регистрация гостей", sub: "По закону Узбекистана иностранных гостей нужно зарегистрировать. Сфотографируйте паспорт — остальное сделаем мы.",
      shoot: "Сфотографировать паспорт", pick: "Выбрать фото", hand: "Заполнить вручную", privacy: (n) => `Данные нужны только для регистрации. Фото удалим через ${n} дней после выезда.`,
      reading: "Читаем паспорт…", readingSub: "Обычно это несколько секунд", check: "Проверьте данные", checkSub: "Сверьте с паспортом", okBtn: "Всё верно", edit: "Исправить", again: "Переснять", save: "Сохранить",
      surname: "Фамилия, как в паспорте", given: "Имя, как в паспорте", birth: "Дата рождения", sex: "Пол", M: "Мужской", F: "Женский", citizenship: "Гражданство", number: "Серия и номер паспорта", issued: "Дата выдачи", issuer: "Кем выдан", expiry: "Действует до",
      s_surname: "Фамилия", s_given: "Имя", s_number: "Паспорт", choose: "Выберите", dmy: "ДД.ММ.ГГГГ", look: "Сверьте с паспортом", none: "Не удалось прочитать — впишите", need: "Заполните это поле", badDate: "Проверьте дату",
      failed: "Не получилось прочитать фото. Переснимите при хорошем свете или впишите данные.", notdoc: "На фото не видно страницы паспорта с данными. Переснимите её или впишите данные.",
      listH: "Кто уже записан", listSub: "Добавьте всех, кто будет жить в квартире.", adult: "гость", child: "ребёнок", reg: "зарегистрирован", add: "Добавить гостя", addChild: "Добавить ребёнка без паспорта", finish: "Это все гости", remove: "Удалить", sure: "Точно?",
      childH: "Ребёнок", childSub: "Если у ребёнка свой паспорт, лучше добавить его фото.", back: "Назад", doneH: "Спасибо, всё получили", doneSub: "Регистрацию оформим сами. Если приедет кто-то ещё — откройте эту же ссылку.", more: "Добавить ещё гостя", gone: "Ссылка больше не работает", goneSub: "Напишите нам в чат — пришлём новую.", net: "Нет связи. Проверьте интернет и попробуйте ещё раз.", recheck: "Проверьте данные и попробуйте ещё раз.", retry: "Попробовать снова" },
    en: { name: "EN", h: "Guest registration", sub: "By law, foreign guests in Uzbekistan must be registered. Take a photo of your passport and we will do the rest.",
      shoot: "Take a photo of passport", pick: "Choose a photo", hand: "Fill in by hand", privacy: (n) => `Your data is used only for registration. The photo is deleted ${n} days after check-out.`,
      reading: "Reading the passport…", readingSub: "This usually takes a few seconds", check: "Check the details", checkSub: "Compare them with your passport", okBtn: "All correct", edit: "Edit", again: "Retake photo", save: "Save",
      surname: "Surname, as in passport", given: "Given names, as in passport", birth: "Date of birth", sex: "Sex", M: "Male", F: "Female", citizenship: "Citizenship", number: "Passport number", issued: "Date of issue", issuer: "Issuing authority", expiry: "Date of expiry",
      s_surname: "Surname", s_given: "Given names", s_number: "Passport", choose: "Choose", dmy: "DD.MM.YYYY", look: "Compare with your passport", none: "We could not read this — please type it in", need: "Please fill this in", badDate: "Check the date",
      failed: "We could not read the photo. Retake it in good light or type the details in.", notdoc: "The passport data page is not visible in the photo. Retake it or type the details in.",
      listH: "Guests added", listSub: "Please add everyone who will stay in the apartment.", adult: "guest", child: "child", reg: "registered", add: "Add a guest", addChild: "Add a child without a passport", finish: "That is everyone", remove: "Remove", sure: "Sure?",
      childH: "Child", childSub: "If the child has a passport, please add its photo instead.", back: "Back", doneH: "Thank you, we have everything", doneSub: "We will complete the registration. If someone else joins you, open this link again.", more: "Add another guest", gone: "This link no longer works", goneSub: "Message us and we will send a new one.", net: "No connection. Check the internet and try again.", recheck: "Check the details and try again.", retry: "Try again" },
    uz: { name: "UZ", h: "Mehmonlarni ro‘yxatga olish", sub: "O‘zbekiston qonuniga ko‘ra xorijiy mehmonlar ro‘yxatdan o‘tishi kerak. Pasportni suratga oling — qolganini o‘zimiz qilamiz.",
      shoot: "Pasportni suratga olish", pick: "Suratni tanlash", hand: "Qo‘lda to‘ldirish", privacy: (n) => `Ma’lumotlar faqat ro‘yxatga olish uchun kerak. Surat chiqib ketganingizdan ${n} kun keyin o‘chiriladi.`,
      reading: "Pasport o‘qilmoqda…", readingSub: "Odatda bir necha soniya", check: "Ma’lumotlarni tekshiring", checkSub: "Pasport bilan solishtiring", okBtn: "Hammasi to‘g‘ri", edit: "Tuzatish", again: "Qayta suratga olish", save: "Saqlash",
      surname: "Familiya, pasportdagidek", given: "Ism, pasportdagidek", birth: "Tug‘ilgan sana", sex: "Jinsi", M: "Erkak", F: "Ayol", citizenship: "Fuqaroligi", number: "Pasport raqami", issued: "Berilgan sana", issuer: "Kim tomonidan berilgan", expiry: "Amal qilish muddati",
      s_surname: "Familiya", s_given: "Ism", s_number: "Pasport", choose: "Tanlang", dmy: "KK.OO.YYYY", look: "Pasport bilan solishtiring", none: "O‘qib bo‘lmadi — yozib kiriting", need: "Bu maydonni to‘ldiring", badDate: "Sanani tekshiring",
      failed: "Suratni o‘qib bo‘lmadi. Yorug‘ joyda qayta oling yoki ma’lumotlarni yozing.", notdoc: "Suratda pasportning ma’lumotlar sahifasi ko‘rinmayapti. Qayta oling yoki yozib kiriting.",
      listH: "Qo‘shilgan mehmonlar", listSub: "Kvartirada yashaydigan hammani qo‘shing.", adult: "mehmon", child: "bola", reg: "ro‘yxatga olingan", add: "Mehmon qo‘shish", addChild: "Pasportsiz bolani qo‘shish", finish: "Hamma shu", remove: "O‘chirish", sure: "Aniqmi?",
      childH: "Bola", childSub: "Bolaning pasporti bo‘lsa, uning suratini qo‘shgan ma’qul.", back: "Orqaga", doneH: "Rahmat, hammasini oldik", doneSub: "Ro‘yxatga olishni o‘zimiz bajaramiz. Yana kimdir kelsa, shu havolani oching.", more: "Yana mehmon qo‘shish", gone: "Havola endi ishlamaydi", goneSub: "Bizga yozing — yangisini yuboramiz.", net: "Aloqa yo‘q. Internetni tekshirib, qayta urinib ko‘ring.", recheck: "Ma’lumotlarni tekshirib, qayta urinib ko‘ring.", retry: "Qayta urinish" },
    zh: { name: "中文", h: "住客登记", sub: "根据乌兹别克斯坦法律，外国住客必须登记。请拍摄护照，其余手续由我们办理。",
      shoot: "拍摄护照", pick: "选择照片", hand: "手动填写", privacy: (n) => `您的信息仅用于登记，照片将在退房 ${n} 天后删除。`,
      reading: "正在识别护照…", readingSub: "通常只需几秒", check: "请核对信息", checkSub: "请与护照对照", okBtn: "信息正确", edit: "修改", again: "重新拍摄", save: "保存",
      surname: "姓（护照拼音）", given: "名（护照拼音）", birth: "出生日期", sex: "性别", M: "男", F: "女", citizenship: "国籍", number: "护照号码", issued: "签发日期", issuer: "签发机关", expiry: "有效期至",
      s_surname: "姓", s_given: "名", s_number: "护照", choose: "请选择", dmy: "日.月.年", look: "请与护照对照", none: "未能识别，请填写", need: "请填写此项", badDate: "请检查日期",
      failed: "照片无法识别。请在光线充足处重拍，或手动填写。", notdoc: "照片中看不到护照资料页。请重拍或手动填写。",
      listH: "已添加的住客", listSub: "请添加所有入住的人。", adult: "住客", child: "儿童", reg: "已登记", add: "添加住客", addChild: "添加无护照的儿童", finish: "已全部添加", remove: "删除", sure: "确定？",
      childH: "儿童", childSub: "如果儿童有护照，建议直接拍摄护照。", back: "返回", doneH: "谢谢，已全部收到", doneSub: "我们会完成登记。如有其他人入住，请再次打开此链接。", more: "再添加一位住客", gone: "链接已失效", goneSub: "请联系我们获取新链接。", net: "网络连接失败，请检查后重试。", recheck: "请核对信息后重试。", retry: "重试" },
  };
  let lang = "";
  try { lang = localStorage.getItem("nh-lang") || ""; } catch (e) { /* private window */ }
  if (!T[lang]) { const n = (navigator.language || "ru").slice(0, 2); lang = T[n] ? n : "en"; }
  const t = (k) => T[lang][k];
  const S = { stay: null, view: "home", draft: null, url: "", child: false, editing: false, err: "", errs: {} };
  const ADULT = ["surname", "given", "birth", "sex", "citizenship", "number", "issued", "issuer"];
  const CHILD = ["surname", "given", "birth", "sex"];
  const FIRST = ["RUS", "KAZ", "KGZ", "TJK", "TKM", "CHN", "TUR", "KOR", "IND", "AZE", "BLR", "UKR", "DEU", "GBR", "USA"];

  const I = {
    cam: '<svg viewBox="0 0 24 24"><path d="M4 8h3l1.6-2.5h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.6"/></svg>',
    ck: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    guide: '<svg viewBox="0 0 270 176" aria-hidden="true"><rect x="14" y="10" width="242" height="156" rx="12" fill="#fff"/><rect x="30" y="28" width="62" height="78" rx="6" fill="#D9D4FA"/><circle cx="61" cy="57" r="13" fill="#8F7FFF"/><path d="M38 106c2-17 12-24 23-24s21 7 23 24z" fill="#8F7FFF"/><g fill="#C9CCDA"><rect x="106" y="30" width="86" height="8" rx="4"/><rect x="106" y="48" width="124" height="8" rx="4"/><rect x="106" y="66" width="70" height="8" rx="4"/><rect x="106" y="84" width="100" height="8" rx="4"/></g><g fill="#5B47E0"><rect x="30" y="124" width="210" height="8" rx="2"/><rect x="30" y="140" width="210" height="8" rx="2"/></g><g fill="none" stroke="#5B47E0" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 26V8a6 6 0 0 1 6-6h18M242 2h18a6 6 0 0 1 6 6v18M266 150v18a6 6 0 0 1-6 6h-18M28 174H10a6 6 0 0 1-6-6v-18"/></g></svg>',
  };

  async function call(path, opts) {
    let r;
    try { r = await fetch(API + path, Object.assign({ cache: "no-store" }, opts || {})); } catch (e) { const er = new Error(t("net")); er.net = true; throw er; }
    const d = await r.json().catch(() => null);
    if (!r.ok) {
      const own = lang === "ru" && d && typeof d.detail === "string" ? d.detail : t("recheck");  // the server speaks Russian
      const er = new Error(r.status >= 500 ? t("net") : own); er.status = r.status; throw er;
    }
    return d;
  }
  const names = () => { try { return new Intl.DisplayNames([lang], { type: "region" }); } catch (e) { return null; } };
  const country = (c) => { const dn = names(); try { return (dn && dn.of(S.stay.iso[c])) || c; } catch (e) { return c; } };
  const dmy = (iso) => /^\d{4}-\d\d-\d\d$/.test(iso || "") ? iso.split("-").reverse().join(".") : (iso || "");
  const toIso = (s) => {
    const m = /^(\d{1,2})[.\/ -](\d{1,2})[.\/ -](\d{4})$/.exec(String(s || "").trim()); if (!m) return "";
    const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])); return d.getUTCDate() === +m[1] && d.getUTCMonth() === +m[2] - 1 ? d.toISOString().slice(0, 10) : "";
  };
  const dHuman = (iso) => new Date(iso + "T00:00").toLocaleDateString(lang === "uz" ? "uz-Latn" : lang, { day: "numeric", month: "long" });

  function go(view, more) { Object.assign(S, { err: "", errs: {} }, more || {}, { view }); draw(); scrollTo(0, 0); }

  function draw() {
    document.documentElement.lang = lang;
    $("langs").innerHTML = Object.keys(T).map((k) => `<button data-lang="${k}" class="${k === lang ? "on" : ""}" ${k === lang ? 'aria-current="true"' : ""}>${T[k].name}</button>`).join("");
    const st = S.stay, app = $("app");
    const err = S.err ? `<div class="note bad" role="alert">${esc(S.err)}</div>` : "";
    const stay = st ? `<div class="stay"><b>${esc(st.apartment)}</b><span>${esc(dHuman(st.checkin))} – ${esc(dHuman(st.checkout))}</span></div>` : "";
    const shoot = (cls, label) => `<button class="btn ${cls}" data-a="shoot">${I.cam}${label}</button>`;
    if (S.view === "gone") app.innerHTML = `<h1>${t("gone")}</h1><p class="sub">${t("goneSub")}</p>`;
    else if (S.view === "offline") app.innerHTML = `<h1>${t("net")}</h1><div class="foot"><button class="btn main" data-a="reload">${t("retry")}</button></div>`;
    else if (S.view === "home") app.innerHTML = `${stay}<h1>${t("h")}</h1><p class="sub">${t("sub")}</p><div class="guide">${I.guide}</div>${err}
      <div class="foot">${shoot("main", t("shoot"))}<button class="btn second" data-a="pick">${t("pick")}</button><button class="btn text" data-a="hand">${t("hand")}</button><p class="privacy">${t("privacy")(st.photo_days)}</p></div>`;
    else if (S.view === "reading") app.innerHTML = `<h1>${t("reading")}</h1><p class="sub">${t("readingSub")}</p><div class="scan"><img src="${S.url}" alt="" /></div>`;
    else if (S.view === "check") app.innerHTML = check(err);
    else if (S.view === "list") app.innerHTML = `${stay}<h1>${t("listH")}</h1><p class="sub">${t("listSub")}</p>${people()}${err}
      <div class="foot"><button class="btn second" data-a="shoot">${I.cam}${t("add")}</button><button class="btn text" data-a="child">${t("addChild")}</button><button class="btn main" data-a="finish">${t("finish")}</button></div>`;
    else if (S.view === "done") app.innerHTML = `${stay}<h1>${t("doneH")}</h1><p class="sub">${t("doneSub")}</p>${people()}<div class="foot"><button class="btn second" data-a="tolist">${t("more")}</button></div>`;
  }
  const people = () => `<div class="people">${S.stay.guests.map((g) => `<div class="p"><span class="ck">${I.ck}</span><div><b>${esc(g.name)}</b><small>${g.done ? t("reg") : g.kind === "child" ? t("child") : t("adult")}</small></div>${g.done ? "" : `<button data-del="${g.id}">${t("remove")}</button>`}</div>`).join("")}</div>`;

  function show(k, v) { return k === "sex" ? (v ? t(v) : "") : k === "citizenship" ? (v ? country(v) : "") : k === "birth" || k === "issued" ? dmy(v) : v; }
  function check(err) {
    const d = S.draft, list = S.child ? CHILD : ADULT;
    // read well → a short summary and one button; only doubtful fields come as inputs
    const open = list.filter((k) => S.editing || d.warn[k] || S.errs[k] || (!d[k] && k !== "issuer"));
    const sure = list.filter((k) => !open.includes(k));
    const rows = sure.length ? `<div class="rows">${sure.map((k) => `<div class="row"><span>${t("s_" + k) || t(k)}</span><b>${esc(show(k, d[k]) || "—")}</b></div>`).join("")}</div>` : "";
    return `<h1>${S.child ? t("childH") : t("check")}</h1><p class="sub">${S.child ? t("childSub") : t("checkSub")}</p>
      ${S.url ? `<img class="photo" src="${S.url}" alt="" />` : ""}${d.note ? `<div class="note">${esc(t(d.note))}</div>` : ""}
      ${open.length ? `<div class="fields">${open.map(input).join("")}</div>` : ""}${rows}${err}
      <div class="foot"><button class="btn main" data-a="save">${open.length ? t("save") : t("okBtn")}</button>
      ${!S.editing && sure.length ? `<button class="btn text" data-a="edit">${t("edit")}</button>` : ""}${S.url ? `<button class="btn text" data-a="shoot">${t("again")}</button>` : `<button class="btn text" data-a="back">${t("back")}</button>`}</div>`;
  }
  function input(k) {
    const d = S.draft, v = d[k] || "", w = S.errs[k] || (d.warn[k] ? (v ? t("look") : t("none")) : "");
    let c;
    if (k === "sex") c = `<div class="seg" role="group" aria-label="${t("sex")}">${["M", "F"].map((x) => `<button type="button" data-sex="${x}" class="${v === x ? "on" : ""}" aria-pressed="${v === x}">${t(x)}</button>`).join("")}</div>`;
    else if (k === "citizenship") {
      const all = Object.keys(S.stay.iso).map((x) => [x, country(x)]).sort((a, b) => a[1].localeCompare(b[1], lang));
      const opt = ([x, n]) => `<option value="${x}" ${x === v ? "selected" : ""}>${esc(n)}</option>`;
      c = `<select id="f-${k}" data-k="${k}"><option value="">${t("choose")}</option>${FIRST.map((x) => opt([x, country(x)]).replace(" selected", x === v ? " selected" : "")).join("")}<option disabled>──────</option>${all.filter((x) => !FIRST.includes(x[0])).map(opt).join("")}</select>`;
    } else if (k === "birth" || k === "issued") c = `<input id="f-${k}" data-k="${k}" data-date inputmode="numeric" autocomplete="off" placeholder="${t("dmy")}" maxlength="10" value="${esc(d["_" + k] != null ? d["_" + k] : dmy(v))}" />`;
    else c = `<input id="f-${k}" data-k="${k}" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="80" value="${esc(v)}" />`;
    return `<div class="f ${w ? "look" : ""}"><label ${k === "sex" ? "" : `for="f-${k}"`}>${t(k)}</label>${c}${w ? `<div class="hint">${esc(w)}</div>` : ""}</div>`;
  }

  // phones send 5–12 MB photos: shrink before upload, the text stays readable
  async function shrink(file) {
    try {
      const url = URL.createObjectURL(file), im = new Image();
      await new Promise((ok, no) => { im.onload = ok; im.onerror = no; im.src = url; });
      const k = Math.min(1, 2000 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement("canvas");
      c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      c.getContext("2d").drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      return (await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.88))) || file;
    } catch (e) { return file; }
  }
  async function onFile(e) {
    const file = e.target.files[0]; e.target.value = ""; if (!file) return;
    const back = S.stay.guests.length ? "list" : "home", old = S.draft && S.draft.id;
    const blob = await shrink(file);
    if (S.url) URL.revokeObjectURL(S.url);
    go("reading", { url: URL.createObjectURL(blob), child: false, editing: false });
    try {
      const r = await call("/photo", { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob });
      if (old) call("/guests/" + old, { method: "DELETE" }).catch(() => {});  // the retaken photo replaces the draft
      S.draft = Object.assign({}, r.fields, { id: r.id, warn: r.warn || {}, note: r.ok ? "" : r.error === "not_document" ? "notdoc" : "failed" });
      go("check", { editing: !r.ok });
    } catch (err) { go(err.status === 404 ? "gone" : back, { err: err.message }); }
  }
  $("cam").addEventListener("change", onFile); $("pic").addEventListener("change", onFile);

  const blank = () => ({ warn: {}, note: "" });
  async function save(btn) {
    const d = S.draft, list = S.child ? CHILD : ADULT, errs = {};
    for (const k of list) {
      if ((k === "birth" || k === "issued") && d["_" + k] != null) { d[k] = toIso(d["_" + k]); if (!d[k] && d["_" + k]) errs[k] = t("badDate"); }
      if (!d[k] && !errs[k] && k !== "issuer" && !(S.child && k === "surname")) errs[k] = t("need");
    }
    if (Object.keys(errs).length) { S.errs = errs; S.err = ""; draw(); const f = document.querySelector(".f.look"); if (f) f.scrollIntoView({ block: "center" }); return; }
    btn.disabled = true;
    const body = { kind: S.child ? "child" : "adult" }; if (d.id) body.id = d.id;
    [...ADULT, "expiry"].forEach((k) => { body[k] = d[k] || ""; });
    try { S.stay = await call("/guests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); if (S.url) URL.revokeObjectURL(S.url); go("list", { draft: null, url: "", editing: false }); }
    catch (err) { S.err = err.message; S.errs = {}; draw(); const n = document.querySelector(".note.bad"); if (n) n.scrollIntoView({ block: "center" }); }
  }
  document.addEventListener("click", async (e) => {
    const l = e.target.closest("[data-lang]"); if (l) { lang = l.dataset.lang; try { localStorage.setItem("nh-lang", lang); } catch (x) { /* ignore */ } S.errs = {}; draw(); return; }
    const sx = e.target.closest("[data-sex]"); if (sx) { S.draft.sex = sx.dataset.sex; sx.parentNode.querySelectorAll("button").forEach((b) => { b.classList.toggle("on", b === sx); b.setAttribute("aria-pressed", b === sx); }); return; }
    const del = e.target.closest("[data-del]");
    if (del) {
      if (!del.classList.contains("sure")) { del.classList.add("sure"); del.textContent = t("sure"); setTimeout(() => { if (del.isConnected) { del.classList.remove("sure"); del.textContent = t("remove"); } }, 3000); return; }
      try { S.stay = await call("/guests/" + del.dataset.del, { method: "DELETE" }); go(S.stay.guests.length ? "list" : "home"); } catch (err) { S.err = err.message; draw(); }
      return;
    }
    const a = e.target.closest("[data-a]"); if (!a) return;
    const A = a.dataset.a;
    if (A === "shoot") $("cam").click(); else if (A === "pick") $("pic").click();
    else if (A === "hand") go("check", { draft: blank(), child: false, editing: true, url: "" });
    else if (A === "child") go("check", { draft: blank(), child: true, editing: true, url: "" });
    else if (A === "edit") { S.editing = true; draw(); }
    else if (A === "back") go(S.stay.guests.length ? "list" : "home", { draft: null });
    else if (A === "save") save(a); else if (A === "finish") go("done"); else if (A === "tolist") go("list"); else if (A === "reload") load();
  });
  document.addEventListener("input", (e) => {
    const k = e.target.dataset.k; if (!k || !S.draft) return;
    if (e.target.hasAttribute("data-date")) {
      const back = e.inputType && e.inputType.startsWith("delete");
      let v = e.target.value.replace(/[^\d.]/g, "");
      if (!back) { const n = v.replace(/\D/g, "").slice(0, 8); v = n.slice(0, 2) + (n.length >= 2 ? "." : "") + n.slice(2, 4) + (n.length >= 4 ? "." : "") + n.slice(4); }
      e.target.value = v; S.draft["_" + k] = v;
    } else S.draft[k] = k === "citizenship" ? e.target.value : e.target.value.toUpperCase();
  });

  async function load() {
    try { S.stay = await call(""); go(S.stay.guests.length ? "list" : "home"); }
    catch (err) { go(err.status === 404 ? "gone" : "offline"); }
  }
  load();
})();
