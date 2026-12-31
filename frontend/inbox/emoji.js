// Emoji panel for a computer (phones have their own keyboard). The pictures come from the system font:
// Apple's on a Mac, Microsoft's on Windows; Apple's font may not be shipped with a site.
(function () {
  "use strict";
  const SETS = [
    ["😀", "Смайлы", "😀 😃 😄 😁 😆 😅 😂 🤣 🥲 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😜 🤪 🤨 🧐 🤓 😎 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 😶 😐 😑 😬 🙄 😯 😮 😲 🥱 😴 🤤 😪 😵 🤐 🥴 🤢 🤧 😷 🤒 🤕"],
    ["👋", "Жесты", "👍 👎 👌 🤝 🙏 👏 🙌 👋 🤗 💪 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🖐️ 👊 ✊ 🫶 🤲 ✍️ 💁‍♀️ 💁‍♂️ 🙋‍♀️ 🙋‍♂️ 🙆‍♀️ 🙆‍♂️ 🤷‍♀️ 🤷‍♂️ 🤦‍♀️ 🤦‍♂️ 🙇‍♀️ 🙇‍♂️ 👨‍💻 👩‍💻 👨‍👩‍👧 👨‍👩‍👧‍👦 👶 🧒 👵 👴 👀"],
    ["❤️", "Сердца", "❤️ 🧡 💛 💚 💙 💜 🤎 🖤 🤍 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 ✨ ⭐ 🌟 💫 🔥 💯 🎉 🎊 🎈 🎁 🎂 🌹 💐 🌷 🌸 🌺 🌻 🍀 🌿 🎄 ☃️ ❄️ ☀️ 🌤️ ⛅ 🌧️ ⛈️ 🌈 🌙"],
    ["🏠", "Квартира", "🏠 🏡 🏢 🏨 🔑 🗝️ 🚪 🛗 🛏️ 🛋️ 🚿 🛁 🚽 🧴 🧼 🧺 🧹 🧻 🪥 👕 📺 📶 🔌 💡 🔋 ❄️ 🌡️ 🔥 🍳 🍽️ ☕ 🧊 🛎️ 🧳 🅿️ 🚭 🔇 📷 🛠️ 🔧 🗑️ 👮‍♂️ 🐶 🐱"],
    ["✈️", "Поездка", "✈️ 🛬 🛫 🚕 🚖 🚗 🚙 🚌 🚆 🚄 🚇 🚶 🗺️ 📍 📌 🧭 🏙️ 🌃 🕌 🏛️ 🏞️ 🏔️ 🏖️ 🏊‍♂️ 🏋️ 🛍️ 🛒 🏥 💊 🏧 🍽️ 🍕 🍔 🍜 🥘 🍲 🥗 🍇 🍉 🍎 🍰 🍵 🍷 🥂"],
    ["✅", "Знаки", "✅ ☑️ ✔️ ❌ ❎ ⛔ 🚫 ⚠️ ❗ ❓ ‼️ ℹ️ 🆗 🆕 🔴 🟠 🟡 🟢 🔵 🟣 ➡️ ⬅️ ⬆️ ⬇️ 🔄 1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣ 6️⃣ 7️⃣ 8️⃣ 9️⃣ 🔟 ⏰ 🕐 ⏳ 📅 📆 💰 💵 💳 🧾 🏷️ 📄 📎 📝 🪪 🛂 📞 📱 💬 📩 ✉️ 🔗 🔒 🔓 🔔 🎥 📸"],
    ["🌍", "Флаги", "🇺🇿 🇷🇺 🇰🇿 🇰🇬 🇹🇯 🇹🇲 🇦🇿 🇦🇲 🇬🇪 🇧🇾 🇺🇦 🇹🇷 🇦🇪 🇸🇦 🇶🇦 🇰🇼 🇴🇲 🇧🇭 🇮🇷 🇮🇱 🇪🇬 🇮🇳 🇵🇰 🇨🇳 🇭🇰 🇯🇵 🇰🇷 🇹🇭 🇻🇳 🇲🇾 🇸🇬 🇮🇩 🇬🇧 🇺🇸 🇨🇦 🇦🇺 🇩🇪 🇫🇷 🇮🇹 🇪🇸 🇵🇹 🇳🇱 🇧🇪 🇨🇭 🇦🇹 🇵🇱 🇨🇿 🇸🇪 🇳🇴 🇫🇮 🇩🇰 🇱🇻 🇱🇹 🇪🇪 🇬🇷 🇧🇷"],
  ];
  const KEY = "nh_emoji";
  const recent = () => { try { return JSON.parse(localStorage.getItem(KEY) || "[]").slice(0, 27); } catch (e) { return []; } };
  const START = ["🙏", "😊", "👍", "🤍", "✅", "👋", "🔑", "🏠", "🎉"];
  let box = null, target = null, btn = null;
  const grid = (l) => `<div class="ib-emo__g">${l.map((e) => `<button type="button" data-emo="${e}">${e}</button>`).join("")}</div>`;
  function close() { if (box) { box.remove(); box = null; if (btn) btn.classList.remove("is-on"); } }
  function put(e) {
    const s = target.selectionStart, en = target.selectionEnd;
    target.focus();
    target.setRangeText(e, s, en, "end");
    target.dispatchEvent(new Event("input", { bubbles: true }));
    try { localStorage.setItem(KEY, JSON.stringify([e].concat(recent().filter((x) => x !== e)).slice(0, 27))); } catch (err) { /* private window */ }
  }
  function toggle(button, field) {
    const again = box && btn === button;
    close();
    if (again) return;
    target = field; btn = button; btn.classList.add("is-on");
    const last = recent();
    box = document.createElement("div");
    box.className = "ib-emo";
    box.innerHTML = `<div class="ib-emo__b"><h4>${last.length ? "Недавние" : "Частые"}</h4>${grid(last.length ? last : START)}${SETS.map((s, i) => `<h4 data-set="${i}">${s[1]}</h4>${grid(s[2].split(" "))}`).join("")}</div><div class="ib-emo__t">${SETS.map((s, i) => `<button type="button" data-go="${i}" title="${s[1]}" aria-label="${s[1]}">${s[0]}</button>`).join("")}</div>`;
    document.body.appendChild(box);
    const r = button.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
    box.style.left = Math.max(8, Math.min(r.right - w + 8, innerWidth - w - 8)) + "px";
    box.style.top = (r.top - h - 12 >= 8 ? r.top - h - 12 : Math.max(8, Math.min(r.bottom + 12, innerHeight - h - 8))) + "px";
    box.addEventListener("mousedown", (e) => e.preventDefault());  // the cursor stays in the text
    box.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.emo) put(b.dataset.emo);
      else { const p = box.querySelector(".ib-emo__b"); p.scrollTop = box.querySelector(`[data-set="${b.dataset.go}"]`).offsetTop - p.offsetTop; }
    });
  }
  document.addEventListener("mousedown", (e) => { if (box && !box.contains(e.target) && !btn.contains(e.target) && e.target !== target) close(); }, true);
  document.addEventListener("keydown", (e) => { if (box && (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey))) { close(); if (e.key === "Escape") e.stopImmediatePropagation(); } }, true);
  window.addEventListener("resize", close);
  window.NHemoji = { toggle, close };
})();
