// Voice messages like in Telegram: a waveform in the bubble and one player bar for the whole page.
// The page has a single <audio>, so a recording goes on when another chat is opened or the thread is painted again.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => window.NH.common.esc(s);
  const PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l11-6.8a.8.8 0 0 0 0-1.4l-11-6.8A.8.8 0 0 0 8 5.2z"/></svg>';
  const PAUSE = '<svg viewBox="0 0 24 24"><rect x="6.5" y="5" width="4" height="14" rx="1.3"/><rect x="13.5" y="5" width="4" height="14" rx="1.3"/></svg>';
  const BACK = '<svg viewBox="0 0 24 24"><path d="M12 6v12l-9-6zM21 6v12l-9-6z"/></svg>', NEXT = '<svg viewBox="0 0 24 24"><path d="M12 6v12l9-6zM3 6v12l9-6z"/></svg>';
  const VOL = '<svg viewBox="0 0 24 24"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path class="w" d="M15 9a4.2 4.2 0 0 1 0 6M17.5 6.5a7.8 7.8 0 0 1 0 11"/></svg>';
  const CROSS = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const RATES = [0.5, 0.75, 1, 1.5, 2];
  const mem = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* private window */ } return null; };
  const au = new Audio();
  au.preload = "auto";
  let api = null, cur = null, bar = null;  // cur = {m, chatId, title}
  let rate = RATES.includes(parseFloat(mem("nh_rate"))) ? parseFloat(mem("nh_rate")) : 1;
  const waves = new Map();  // message id → {d: seconds, p: heights 0..1} | "wait" | null (this browser cannot read the sound)

  const mmss = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const length = (id) => { const w = waves.get(id); return (cur && cur.m.id === id && isFinite(au.duration) && au.duration) || (w && w.d) || 0; };
  const label = (m) => (m.voice || !m.file_name || /^[0-9a-f-]{16,}/i.test(m.file_name) ? "Голосовое сообщение" : m.file_name);

  // ---- waveform: read in the browser, only for bubbles on the screen, two at a time
  const queue = []; let busy = 0;
  const seen = "IntersectionObserver" in window ? new IntersectionObserver((l) => l.forEach((e) => {
    if (!e.isIntersecting) return;
    seen.unobserve(e.target);
    const id = parseInt(e.target.dataset.voice, 10);
    if (!waves.has(id)) { waves.set(id, "wait"); queue.push({ id, url: e.target.dataset.src }); pump(); }
  })) : null;
  async function read(url) {
    const r = await fetch(url);
    if (!r.ok || parseInt(r.headers.get("content-length") || "0", 10) > 6 * 1048576) throw new Error("skip");
    const buf = await r.arrayBuffer();
    const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const snd = await new Promise((ok, no) => { const p = new Ctx(1, 1, 8000).decodeAudioData(buf, ok, no); if (p && p.catch) p.catch(no); });  // 8 kHz is enough for the picture
    const x = snd.getChannelData(0), n = Math.round(Math.max(26, Math.min(56, 24 + snd.duration * 1.6))), step = Math.max(1, Math.floor(x.length / n)), p = [];
    for (let i = 0; i < n; i++) { let s = 0; for (let k = i * step; k < (i + 1) * step && k < x.length; k++) s += x[k] * x[k]; p.push(Math.sqrt(s / step)); }
    const max = Math.max(...p, 0.002);
    return { d: snd.duration, p: p.map((v) => Math.sqrt(v / max)) };
  }
  function pump() {
    while (busy < 2 && queue.length) {
      const q = queue.shift(); busy++;
      read(q.url).catch(() => null).then((w) => { waves.set(q.id, w); busy--; document.querySelectorAll(`[data-voice="${q.id}"]`).forEach(draw); pump(); });
    }
  }
  function draw(el) {
    const id = parseInt(el.dataset.voice, 10), w = waves.get(id), p = w && w !== "wait" ? w.p : new Array(36).fill(0);
    const d = p.map((v, i) => { const h = 3 + v * 21; return `<rect x="${i * 4}" y="${((24 - h) / 2).toFixed(1)}" width="2.4" height="${h.toFixed(1)}" rx="1.2"/>`; }).join("");
    const box = el.querySelector(".ib-vo__w");
    box.style.width = p.length * 4 + "px";
    const svg = `<svg viewBox="0 0 ${p.length * 4} 24" preserveAspectRatio="none">${d}</svg>`;
    box.innerHTML = svg + `<div class="on">${svg}</div>`;
    paint(el);
  }
  function paint(el) {
    const id = parseInt(el.dataset.voice, 10), mine = !!cur && cur.m.id === id, len = length(id), on = mine && !au.paused;
    const b = el.querySelector(".ib-vo__p");
    if (b.dataset.on !== String(on)) { b.dataset.on = String(on); b.innerHTML = on ? PAUSE : PLAY; b.setAttribute("aria-label", on ? "Пауза" : "Слушать"); }
    el.querySelector(".ib-vo__d").textContent = mine ? mmss(au.currentTime) : len ? mmss(len) : "";
    const o = el.querySelector(".on");
    if (o) o.style.clipPath = `inset(0 ${mine && len ? 100 - Math.min(100, au.currentTime / len * 100) : 100}% 0 0)`;
  }
  // after every render of the thread: new bubbles get their picture, the playing one its position
  function paintAll() {
    document.querySelectorAll("[data-voice]").forEach((el) => {
      if (!el.querySelector(".ib-vo__w").firstChild) { draw(el); if (seen && !waves.has(parseInt(el.dataset.voice, 10))) seen.observe(el); }
      else paint(el);
    });
  }
  const html = (m, url) => `<div class="ib-vo" data-voice="${m.id}" data-src="${url}"><button type="button" class="ib-vo__p" data-on="false" aria-label="Слушать">${PLAY}</button><div class="ib-vo__c">${label(m) === "Голосовое сообщение" ? "" : `<b class="ib-vo__n">${esc(label(m))}</b>`}<div class="ib-vo__r"><div class="ib-vo__w"></div>${!m.bare && (m.transcript || api.canText()) ? `<button type="button" class="ib-vo__t" data-transcribe="${m.id}" title="Текст голосового" aria-label="Текст голосового">→A</button>` : ""}</div><span class="ib-vo__d"></span></div></div>`;

  // ---- playing
  function start(m, chatId) {
    if (cur && cur.m.id === m.id) { if (au.paused) go(); else au.pause(); return; }
    au.pause();
    cur = { m, chatId, title: api.title(chatId), incoming: m.direction === "in" };
    au.src = m.media_url;
    au.playbackRate = au.defaultPlaybackRate = rate;
    go();
    showBar();
  }
  function go() { const p = au.play(); if (p && p.catch) p.catch((e) => { if (e.name === "NotSupportedError") failed(); refresh(); }); }
  function failed() { if (!cur) return; stop(); api.toast("Не удалось открыть запись"); }
  function stop() { cur = null; au.pause(); au.removeAttribute("src"); au.load(); if (bar) { bar.remove(); bar = null; } paintAll(); }
  function near(step) {
    const l = api.voices(cur.chatId), i = l.findIndex((m) => m.id === cur.m.id);
    return i < 0 ? null : l[i + step] || null;
  }
  function seek(id, part) {
    if (!cur || cur.m.id !== id) return;
    const len = length(id);
    if (len) { au.currentTime = Math.max(0, Math.min(len - 0.05, len * part)); refresh(); }
  }
  function showBar() {
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "ib-pl"; bar.id = "player";
      bar.innerHTML = `<button type="button" data-pl="back" aria-label="Предыдущее">${BACK}</button><button type="button" data-pl="play"></button><button type="button" data-pl="next" aria-label="Следующее">${NEXT}</button>
        <button type="button" class="ib-pl__n" data-pl="open"><b></b><small></small></button>
        <span class="ib-pl__v"><button type="button" data-pl="mute" aria-label="Звук">${VOL}</button><span><input type="range" min="0" max="1" step="0.05" aria-label="Громкость" /></span></span>
        <span class="ib-pl__s"><button type="button" data-pl="rate" aria-label="Скорость"><i></i></button><span class="hidden">${RATES.map((r) => `<button type="button" data-rate="${r}">${String(r).replace(".", ",")}×</button>`).join("")}</span></span>
        <button type="button" data-pl="stop" aria-label="Закрыть">${CROSS}</button><div class="ib-pl__l"><i></i></div>`;
      const vol = bar.querySelector("input");
      vol.value = au.volume;
      vol.addEventListener("input", () => { au.volume = parseFloat(vol.value); au.muted = false; mem("nh_vol", vol.value); refresh(); });
      bar.addEventListener("click", (e) => {
        const r = e.target.closest("[data-rate]"), b = e.target.closest("[data-pl]"), menu = bar.querySelector(".ib-pl__s > span");
        if (e.target.closest(".ib-pl__l")) { const q = bar.querySelector(".ib-pl__l").getBoundingClientRect(); seek(cur.m.id, (e.clientX - q.left) / q.width); return; }
        if (r) { rate = parseFloat(r.dataset.rate); au.playbackRate = au.defaultPlaybackRate = rate; mem("nh_rate", rate); menu.classList.add("hidden"); refresh(); return; }
        if (!b) return;
        const a = b.dataset.pl;
        if (a === "rate") { menu.classList.toggle("hidden"); return; }
        if (a === "play") start(cur.m, cur.chatId);
        else if (a === "stop") stop();
        else if (a === "mute") { au.muted = !au.muted; refresh(); }
        else if (a === "open") api.open(cur.chatId, cur.m.id);
        else if (a === "next") { const m = near(1); if (m) start(m, cur.chatId); }
        else { const m = au.currentTime > 3 ? null : near(-1); if (m) start(m, cur.chatId); else { au.currentTime = 0; refresh(); } }
      });
    }
    place(); refresh();
  }
  // over the open chat; on the list when no chat is open
  function place() { if (!bar) return; const at = $("conv").classList.contains("hidden") ? document.querySelector(".ib-side") : $("conv"); if (bar.parentNode === at) return;
    const l = $("msgs"), end = l.scrollHeight - l.scrollTop - l.clientHeight < 80;
    at.prepend(bar);
    if (end) l.scrollTop = l.scrollHeight;  // the bar takes a part of the thread: its last message stays in sight
  }
  function refresh() {
    if (cur) document.querySelectorAll(`[data-voice="${cur.m.id}"]`).forEach(paint);
    if (!bar || !cur) return;
    const on = !au.paused, p = bar.querySelector('[data-pl="play"]'), len = length(cur.m.id);
    if (p.dataset.on !== String(on)) { p.dataset.on = String(on); p.innerHTML = on ? PAUSE : PLAY; p.setAttribute("aria-label", on ? "Пауза" : "Слушать"); }
    const name = cur.incoming ? cur.title : cur.m.author || "Вы", b = bar.querySelector("b");
    if (b.dataset.v !== name) { b.dataset.v = name; b.textContent = name; }
    const s = bar.querySelector("small"), t = label(cur.m);
    if (s.dataset.v !== t) { s.dataset.v = t; s.textContent = t; }
    bar.querySelector(".ib-pl__l i").style.width = (len ? Math.min(100, au.currentTime / len * 100) : 0) + "%";
    bar.querySelector('[data-pl="next"]').disabled = !near(1);
    bar.querySelector(".ib-pl__v").classList.toggle("off", au.muted || !au.volume);
    const i = bar.querySelector(".ib-pl__s i"), rt = String(rate).replace(".", ",") + "×";
    if (i.textContent !== rt) i.textContent = rt;
    bar.querySelectorAll("[data-rate]").forEach((x) => x.classList.toggle("is-on", parseFloat(x.dataset.rate) === rate));
  }
  function init(a) {
    api = a;
    const v = parseFloat(mem("nh_vol")); if (v >= 0 && v <= 1) au.volume = v;
    ["play", "pause", "loadedmetadata", "seeked"].forEach((n) => au.addEventListener(n, refresh));
    au.addEventListener("timeupdate", () => {
      const f = window.frameElement;  // another page of the CRM is open: there is no player on it, so pause
      if (f && !f.getClientRects().length) au.pause();
      refresh();
    });
    au.addEventListener("error", () => { if (cur && au.getAttribute("src")) failed(); });
    au.addEventListener("ended", () => { const m = near(1); if (m && api.follows(cur.chatId, cur.m.id, m.id)) start(m, cur.chatId); else stop(); });
    let smooth = 0;  // timeupdate comes four times a second, the wave should run evenly
    const tick = () => { if (!au.paused && cur) { refresh(); smooth = requestAnimationFrame(tick); } else smooth = 0; };
    au.addEventListener("playing", () => { if (!smooth) smooth = requestAnimationFrame(tick); });
    let drag = null;
    const part = (w, e) => { const r = w.getBoundingClientRect(); return (e.clientX - r.left) / r.width; };
    [$("msgs"), $("info")].forEach((box) => {
      box.addEventListener("click", (e) => {
        const el = e.target.closest("[data-voice]");
        if (!el || e.target.closest("[data-transcribe]")) return;
        if (e.target.closest(".ib-vo__p")) { const m = api.msg(parseInt(el.dataset.voice, 10)); if (m) start(m, api.chat()); }
        else if (e.target.closest(".ib-vo__w") && !(cur && cur.m.id === parseInt(el.dataset.voice, 10))) { const m = api.msg(parseInt(el.dataset.voice, 10)); if (m) start(m, api.chat()); }
      });
      box.addEventListener("pointerdown", (e) => {
        const w = e.target.closest(".ib-vo__w"), id = w && parseInt(w.closest("[data-voice]").dataset.voice, 10);
        if (!w || !cur || cur.m.id !== id || e.button) return;
        drag = { w, id }; try { w.setPointerCapture(e.pointerId); } catch (err) { /* old browser */ }
        seek(id, part(w, e));
      });
      box.addEventListener("pointermove", (e) => { if (drag) seek(drag.id, part(drag.w, e)); });
    });
    ["pointerup", "pointercancel"].forEach((n) => window.addEventListener(n, () => { drag = null; }));
    document.addEventListener("click", (e) => { if (bar && !e.target.closest(".ib-pl__s")) bar.querySelector(".ib-pl__s > span").classList.add("hidden"); });
    if ("mediaSession" in navigator) {  // the lock screen of a phone and the media keys
      const act = (n, f) => { try { navigator.mediaSession.setActionHandler(n, f); } catch (err) { /* not supported */ } };
      try { navigator.mediaSession.metadata = new MediaMetadata({ title: "Голосовое сообщение", artist: "Nova Home" }); } catch (err) { /* old browser */ }
      act("play", () => cur && go()); act("pause", () => au.pause()); act("stop", () => cur && stop());
      act("nexttrack", () => { const m = cur && near(1); if (m) start(m, cur.chatId); }); act("previoustrack", () => { const m = cur && near(-1); if (m) start(m, cur.chatId); });
    }
  }
  window.NHvoice = { init, html, paintAll, place };
})();
