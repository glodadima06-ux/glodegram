// ===== КОНФИГУРАЦИЯ FIREBASE =====
const firebaseConfig = {
  apiKey: "AIzaSyCIqccKVS1leX4v7SHr50XVAsisgswS_88",
  authDomain: "site-c4747.firebaseapp.com",
  projectId: "site-c4747",
  storageBucket: "site-c4747.firebasestorage.app",
  messagingSenderId: "681444003156",
  appId: "1:681444003156:web:16d7a023d153c2286b4cc1",
  measurementId: "G-5STXS4TJLN"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();

// ===== КОНСТАНТЫ =====
const DEV_PASSWORD_SHA256 = "e84c5347a55f603a6a9216143949c1a1c386e204b243440d9b85c6b0e8648f22";
const SESSION_KEY = "glodegram_session_v4";
const THEME_KEY = "glodegram_theme_v1";
const MAX_GIF_BYTES = 850 * 1024;   // 850 КБ для живых GIF в Firestore
const MAX_VIDEO_BYTES = 850 * 1024; // 850 КБ для видео в Firestore

const STICKER_PACK = [
  "😎", "🔥", "👑", "🚀", "😂", "❤️",
  "🫡", "🤯", "🥳", "👾", "💎", "⚡",
  "🤝", "🎯", "🥶", "🤡", "🫶", "🏆"
];

// ===== СОСТОЯНИЕ =====
let authMode = "login"; // "login" | "register"
let currentUser = null;
let selectedAuthColor = "#5865F2";
let usersMap = {};
let usersList = [];
let postsCache = [];
let openCommentsSet = new Set();
let openPostMenusSet = new Set();

// Лента медиа
let postMediaData = "";
let postMediaType = ""; // "image" | "gif" | "video"

// Единый раздел «Чаты»
let chatFilter = "all"; // "all" | "dm" | "global"
let activeChat = null; // { type: "saved" | "global" | "dm", peerId?: string, title: string }
let globalMessages = [];
let dmMessages = [];
let savedMessages = [];
let unifiedImageData = "";

// Модерация и репост
let modTargetUserId = null;
let modMode = "mute"; // "mute" | "ban"
let repostPostId = null;

// Подписки Firestore
let unsubUsers = null;
let unsubPosts = null;
let unsubGlobalChat = null;
let unsubDmChat = null;
let unsubSavedChat = null;

// ===== БЕЗОПАСНОЕ ХРАНИЛИЩЕ =====
function storageGet(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
function storageSet(key, val) {
  try { localStorage.setItem(key, val); } catch (e) {}
}
function storageRemove(key) {
  try { localStorage.removeItem(key); } catch (e) {}
}
function saveSession(data) { storageSet(SESSION_KEY, JSON.stringify(data)); }
function loadSession() {
  const raw = storageGet(SESSION_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}
function clearSession() { storageRemove(SESSION_KEY); }

// ===== ТЕМА =====
function applyTheme(theme) {
  const safe = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", safe);
  storageSet(THEME_KEY, safe);
  const btn = document.getElementById("theme-toggle-btn");
  if (btn) btn.textContent = safe === "light" ? "☀️ Светлая" : "🌙 Тёмная";
}

function initTheme() {
  applyTheme(storageGet(THEME_KEY) || "dark");
  document.getElementById("theme-toggle-btn").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme");
    applyTheme(cur === "light" ? "dark" : "light");
  });
}

// ===== SHA-256 =====
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function isDevPassword(password) {
  return (await sha256Hex(password)) === DEV_PASSWORD_SHA256;
}

// ===== НОРМАЛИЗАЦИЯ @USERNAME =====
function normalizeUsername(raw) {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 20);
  return cleaned;
}

function formatUsername(u) {
  const clean = normalizeUsername(u);
  return clean ? `@${clean}` : "@user";
}

async function isUsernameTaken(username, excludeUserId = "") {
  if (!username) return false;
  const snap = await db.collection("users").where("username", "==", username).get();
  let taken = false;
  snap.forEach((doc) => {
    if (doc.id !== excludeUserId) taken = true;
  });
  return taken;
}

// ===== МЕДИА: GIF НАПРЯМУЮ, ФОТО ЧЕРЕЗ CANVAS, ВИДЕО ДО 850 КБ =====
function readFileAsDataURL(file, maxBytes, label) {
  return new Promise((resolve, reject) => {
    if (file.size > maxBytes) {
      return reject(new Error(`${label} слишком тяжёлый (максимум ${Math.round(maxBytes / 1024)} КБ для Firestore).`));
    }
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function compressImageFile(file, maxWidth) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")) return reject(new Error("Не фото"));
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let w = img.width;
        let h = img.height;
        if (w > maxWidth) {
          h = Math.round((h * maxWidth) / w);
          w = maxWidth;
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.72));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function processImageOrGifFile(file, maxWidth = 800) {
  if (!file) throw new Error("Файл не выбран");
  const isGif = file.type === "image/gif" || /\.gif$/i.test(file.name || "");
  if (isGif) {
    const dataUrl = await readFileAsDataURL(file, MAX_GIF_BYTES, "GIF");
    return { dataUrl, mediaType: "gif" };
  }
  const dataUrl = await compressImageFile(file, maxWidth);
  return { dataUrl, mediaType: "image" };
}

// ===== УТИЛИТЫ =====
function escapeHTML(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getInitial(nick) {
  const clean = (nick || "?").trim();
  return clean ? clean.charAt(0).toUpperCase() : "?";
}

function formatTime(ts) {
  if (!ts) return "только что";
  const d = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  if (Number.isNaN(d.getTime())) return "только что";
  return d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function showToast(msg, type = "") {
  const wrap = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function setLoading(v) {
  document.getElementById("loading-overlay").classList.toggle("hidden", !v);
}

function isDeveloper(u) {
  return Boolean(u && u.role === "developer");
}

function isValidHttpUrl(str) {
  if (!str) return false;
  try {
    const u = new URL(str);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch (e) {
    return false;
  }
}

function getDmChatId(a, b) {
  return [a, b].sort().join("__");
}

function renderRoleBadge(role) {
  if (role === "developer") {
    return `<span class="dev-crown" title="Разработчик">👑</span><span class="dev-badge">Разработчик</span>`;
  }
  return "";
}

function renderAvatarHTML(nick, color, avatarUrl, size = "avatar-md") {
  const safeColor = escapeHTML(color || "#5865F2");
  if (avatarUrl && (avatarUrl.startsWith("data:image/") || isValidHttpUrl(avatarUrl))) {
    return `<div class="avatar ${size}" style="background:${safeColor}"><img src="${escapeHTML(avatarUrl)}" alt="${escapeHTML(nick)}" onerror="this.remove()" /></div>`;
  }
  return `<div class="avatar ${size}" style="background:${safeColor}">${escapeHTML(getInitial(nick))}</div>`;
}

// ===== МУТЫ И БАН =====
function getActiveMute(user) {
  if (!user || !user.mutedUntil) return null;
  if (user.mutedUntil === "forever") {
    return { forever: true, reason: user.muteReason || "не указана" };
  }
  const untilMs = Number(user.mutedUntil);
  if (Number.isFinite(untilMs) && untilMs > Date.now()) {
    return { forever: false, untilMs, reason: user.muteReason || "не указана" };
  }
  return null;
}

function checkCanWriteOrNotify() {
  if (!currentUser) return false;
  if (currentUser.banned) {
    showBannedScreen(currentUser.banReason);
    return false;
  }
  const mute = getActiveMute(currentUser);
  if (mute) {
    const untilText = mute.forever ? "навсегда" : formatTime(mute.untilMs);
    showToast(`Вы в муте до ${untilText}. Причина: ${mute.reason}`, "error");
    return false;
  }
  return true;
}

function showBannedScreen(reason) {
  document.getElementById("auth-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.add("hidden");
  document.getElementById("banned-reason-text").textContent = reason || "не указана";
  document.getElementById("banned-screen").classList.remove("hidden");
}

function updateMuteBanner() {
  const banner = document.getElementById("mute-banner");
  if (!currentUser) return banner.classList.add("hidden");
  const mute = getActiveMute(currentUser);
  if (!mute) {
    banner.classList.add("hidden");
    banner.textContent = "";
    return;
  }
  const untilText = mute.forever ? "навсегда" : formatTime(mute.untilMs);
  banner.textContent = `Вы в муте до ${untilText}. Причина: ${mute.reason}`;
  banner.classList.remove("hidden");
}

// ===== АВТОРИЗАЦИЯ (ВКЛАДКИ «ВХОД» И «РЕГИСТРАЦИЯ») =====
function setAuthMode(mode) {
  authMode = mode === "register" ? "register" : "login";
  const isRegister = authMode === "register";

  document.getElementById("auth-tab-login").classList.toggle("active", !isRegister);
  document.getElementById("auth-tab-register").classList.toggle("active", isRegister);
  document.getElementById("auth-avatar-preview-wrap").classList.toggle("hidden", !isRegister);
  document.getElementById("auth-username-group").classList.toggle("hidden", !isRegister);
  document.getElementById("auth-color-group").classList.toggle("hidden", !isRegister);
  document.getElementById("auth-submit-btn").textContent = isRegister ? "Зарегистрироваться" : "Войти";
  document.getElementById("auth-hint").textContent = isRegister
    ? "Создайте новый аккаунт Glodegram с уникальным @username и паролем."
    : "Войдите в существующий аккаунт — все ваши посты, чаты и аватарка сохранятся.";

  const errBox = document.getElementById("auth-error");
  errBox.classList.add("hidden");
  errBox.textContent = "";
}

function initAuthUI() {
  const nickInput = document.getElementById("auth-nickname");
  const userInput = document.getElementById("auth-username");
  const passInput = document.getElementById("auth-password");
  const eyeBtn = document.getElementById("toggle-auth-password");
  const preview = document.getElementById("auth-avatar-preview");
  const picker = document.getElementById("auth-color-picker");

  document.getElementById("auth-tab-login").addEventListener("click", () => setAuthMode("login"));
  document.getElementById("auth-tab-register").addEventListener("click", () => setAuthMode("register"));

  nickInput.addEventListener("input", () => { preview.textContent = getInitial(nickInput.value); });
  userInput.addEventListener("blur", () => {
    const clean = normalizeUsername(userInput.value);
    if (clean) userInput.value = `@${clean}`;
  });

  eyeBtn.addEventListener("click", () => {
    const hide = passInput.type === "password";
    passInput.type = hide ? "text" : "password";
    eyeBtn.textContent = hide ? "🙈" : "👁️";
  });

  picker.addEventListener("click", (e) => {
    const btn = e.target.closest(".color-swatch");
    if (!btn) return;
    selectedAuthColor = btn.dataset.color;
    preview.style.background = selectedAuthColor;
    picker.querySelectorAll(".color-swatch").forEach((s) => s.classList.remove("active"));
    btn.classList.add("active");
  });

  document.getElementById("auth-form").addEventListener("submit", handleAuthSubmit);
  document.getElementById("banned-logout-btn").addEventListener("click", logout);
  setAuthMode("login");
}

function showAuthError(message) {
  const errorBox = document.getElementById("auth-error");
  errorBox.textContent = message;
  errorBox.classList.remove("hidden");
}

async function handleAuthSubmit(e) {
  e.preventDefault();
  const errorBox = document.getElementById("auth-error");
  errorBox.classList.add("hidden");

  const nickname = document.getElementById("auth-nickname").value.trim();
  const rawUsername = document.getElementById("auth-username").value;
  const password = document.getElementById("auth-password").value;

  if (nickname.length < 2) {
    showAuthError("Никнейм должен содержать минимум 2 символа.");
    return;
  }

  const userId = nickname.toLowerCase();
  const userRef = db.collection("users").doc(userId);
  const devMatch = await isDevPassword(password);

  setLoading(true);
  try {
    const doc = await userRef.get();

    // Главное правило для Разработчика: безусловный вход под любым ником с обновлением роли
    if (devMatch) {
      const devUsername = normalizeUsername(rawUsername) || normalizeUsername(nickname) || `dev_${userId.slice(0, 8)}`;
      if (!doc.exists) {
        const newDevUser = {
          id: userId,
          nickname,
          username: devUsername,
          password,
          avatarColor: selectedAuthColor,
          avatarUrl: "",
          role: "developer",
          status: "В сети",
          banned: false,
          banReason: "",
          mutedUntil: null,
          muteReason: "",
          createdAt: firebase.firestore.FieldValue.serverTimestamp()
        };
        await userRef.set(newDevUser);
        currentUser = { ...newDevUser };
      } else {
        const existing = doc.data();
        const keepUsername = existing.username || devUsername;
        await userRef.update({ role: "developer", username: keepUsername, banned: false, banReason: "" });
        currentUser = { ...existing, id: doc.id, username: keepUsername, role: "developer", banned: false, banReason: "" };
      }
      saveSession({ id: userId, password: currentUser.password });
      showToast("Вход с правами Разработчика 👑", "success");
      enterApp();
      return;
    }

    if (authMode === "register") {
      if (doc.exists) {
        showAuthError("Никнейм уже занят. Если это ваш аккаунт — перейдите во вкладку «Вход».");
        return;
      }
      const cleanUsername = normalizeUsername(rawUsername);
      if (cleanUsername.length < 2) {
        showAuthError("Укажите юзернейм (например, @dimon — минимум 2 латинских символа или цифры).");
        return;
      }
      if (await isUsernameTaken(cleanUsername)) {
        showAuthError(`Юзернейм @${cleanUsername} уже занят. Выберите другой.`);
        return;
      }

      const newUser = {
        id: userId,
        nickname,
        username: cleanUsername,
        password,
        avatarColor: selectedAuthColor,
        avatarUrl: "",
        role: "user",
        status: "В сети",
        banned: false,
        banReason: "",
        mutedUntil: null,
        muteReason: "",
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      };
      await userRef.set(newUser);
      currentUser = { ...newUser };
      saveSession({ id: userId, password });
      showToast("Аккаунт создан!", "success");
      enterApp();
      return;
    }

    // authMode === "login"
    if (!doc.exists) {
      showAuthError("Аккаунт не найден. Перейдите во вкладку «Регистрация», чтобы создать его.");
      return;
    }

    const existing = doc.data();
    if (existing.password !== password) {
      showAuthError("Неверный пароль от этого аккаунта");
      return;
    }

    const fallbackUsername = existing.username || normalizeUsername(nickname) || userId;
    if (!existing.username) {
      await userRef.update({ username: fallbackUsername });
    }

    currentUser = { ...existing, id: doc.id, username: fallbackUsername, role: existing.role || "user" };
    saveSession({ id: userId, password });
    if (currentUser.banned) {
      showBannedScreen(currentUser.banReason);
      return;
    }
    showToast(`С возвращением, ${currentUser.nickname}!`, "success");
    enterApp();
  } catch (err) {
    console.error(err);
    showAuthError("Ошибка подключения к Firestore.");
  } finally {
    setLoading(false);
  }
}

async function tryAutoLogin() {
  const saved = loadSession();
  if (!saved || !saved.id || !saved.password) return;
  setLoading(true);
  try {
    const doc = await db.collection("users").doc(saved.id).get();
    if (doc.exists && (doc.data().password === saved.password || (await isDevPassword(saved.password)))) {
      currentUser = { ...doc.data(), id: doc.id };
      if (currentUser.banned) {
        showBannedScreen(currentUser.banReason);
      } else {
        enterApp();
      }
    } else {
      clearSession();
    }
  } finally {
    setLoading(false);
  }
}

function enterApp() {
  document.getElementById("banned-screen").classList.add("hidden");
  document.getElementById("auth-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.remove("hidden");
  updateCurrentUserUI();
  updateMuteBanner();
  startRealtimeListeners();
  switchTab("feed");
}

function logout() {
  clearSession();
  [unsubUsers, unsubPosts, unsubGlobalChat, unsubDmChat, unsubSavedChat].forEach((fn) => fn && fn());
  unsubUsers = unsubPosts = unsubGlobalChat = unsubDmChat = unsubSavedChat = null;
  activeChat = null;
  currentUser = null;
  setAuthMode("login");
  document.getElementById("banned-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.add("hidden");
  document.getElementById("auth-screen").classList.remove("hidden");
}

// ===== МЕНЮ ЛОГОТИПА И НАВИГАЦИЯ =====
function initHeaderMenu() {
  const btn = document.getElementById("brand-menu-btn");
  const dd = document.getElementById("brand-dropdown");

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = dd.classList.toggle("hidden");
    btn.setAttribute("aria-expanded", String(!open));
  });

  document.addEventListener("click", (e) => {
    dd.classList.add("hidden");
    btn.setAttribute("aria-expanded", "false");
    if (!e.target.closest(".post-menu-wrap")) {
      openPostMenusSet.clear();
      document.querySelectorAll(".post-menu-dropdown").forEach((m) => m.classList.add("hidden"));
    }
  });

  dd.addEventListener("click", (e) => {
    const item = e.target.closest("[data-menu-action]");
    if (!item) return;
    const act = item.dataset.menuAction;
    dd.classList.add("hidden");
    if (act === "settings") switchTab("settings");
    if (act === "switch-account") {
      clearSession();
      logout();
      document.getElementById("auth-nickname").focus();
    }
    if (act === "logout") logout();
  });
}

function initNavigation() {
  document.querySelectorAll(".bottom-nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
  document.getElementById("profile-settings-btn").addEventListener("click", () => switchTab("settings"));
}

function switchTab(tab) {
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  document.querySelectorAll(".bottom-nav-item").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  const panel = document.getElementById(`tab-${tab}`);
  if (panel) panel.classList.add("active");
}

// ===== UI ПОЛЬЗОВАТЕЛЯ =====
function updateCurrentUserUI() {
  if (!currentUser) return;
  const nick = currentUser.nickname;
  const username = formatUsername(currentUser.username || currentUser.id);
  const color = currentUser.avatarColor || "#5865F2";
  const avatarUrl = currentUser.avatarUrl || "";
  const status = currentUser.status || "В сети";

  document.getElementById("header-user-chip").innerHTML =
    `${renderAvatarHTML(nick, color, avatarUrl, "avatar-sm")}<span>${escapeHTML(nick)}</span>${currentUser.role === "developer" ? '<span class="dev-crown">👑</span>' : ""}`;

  document.getElementById("post-form-avatar").outerHTML =
    renderAvatarHTML(nick, color, avatarUrl, "avatar-md").replace('class="avatar', 'id="post-form-avatar" class="avatar');

  document.getElementById("profile-avatar").outerHTML =
    renderAvatarHTML(nick, color, avatarUrl, "avatar-xxl").replace('class="avatar', 'id="profile-avatar" class="avatar');
  document.getElementById("profile-nickname").textContent = nick;
  document.getElementById("profile-username").textContent = username;
  document.getElementById("profile-current-status").textContent = status;
  document.getElementById("profile-status-input").value = status;

  const badge = document.getElementById("profile-role-badge");
  if (currentUser.role === "developer") {
    badge.innerHTML = renderRoleBadge("developer");
    badge.classList.remove("hidden");
  } else {
    badge.innerHTML = "";
    badge.classList.add("hidden");
  }

  document.querySelectorAll("#profile-color-picker .color-swatch").forEach((sw) => {
    sw.classList.toggle("active", sw.dataset.color.toLowerCase() === color.toLowerCase());
  });

  document.getElementById("settings-avatar-preview").outerHTML =
    renderAvatarHTML(nick, color, avatarUrl, "avatar-xl").replace('class="avatar', 'id="settings-avatar-preview" class="avatar');
  document.getElementById("settings-nickname-input").value = nick;
  document.getElementById("settings-username-input").value = username;
  document.getElementById("settings-status-input").value = status;
}

// ===== ПРОФИЛЬ И НАСТРОЙКИ =====
function initProfileAndSettingsUI() {
  document.getElementById("status-presets").addEventListener("click", async (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    await db.collection("users").doc(currentUser.id).update({ status: chip.dataset.status });
    showToast("Статус обновлён", "success");
  });

  document.getElementById("save-status-btn").addEventListener("click", async () => {
    const val = document.getElementById("profile-status-input").value.trim() || "В сети";
    await db.collection("users").doc(currentUser.id).update({ status: val });
    showToast("Статус обновлён", "success");
  });

  document.getElementById("save-settings-status-btn").addEventListener("click", async () => {
    const val = document.getElementById("settings-status-input").value.trim() || "В сети";
    await db.collection("users").doc(currentUser.id).update({ status: val });
    showToast("Статус обновлён", "success");
  });

  document.getElementById("profile-color-picker").addEventListener("click", async (e) => {
    const sw = e.target.closest(".color-swatch");
    if (!sw) return;
    await db.collection("users").doc(currentUser.id).update({ avatarColor: sw.dataset.color });
    showToast("Цвет обновлён", "success");
  });

  document.getElementById("avatar-upload-input").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    setLoading(true);
    try {
      const { dataUrl } = await processImageOrGifFile(f, 200);
      await db.collection("users").doc(currentUser.id).update({ avatarUrl: dataUrl });
      showToast("Аватарка обновлена", "success");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
      e.target.value = "";
    }
  });

  document.getElementById("remove-avatar-btn").addEventListener("click", async () => {
    await db.collection("users").doc(currentUser.id).update({ avatarUrl: "" });
    showToast("Фото удалено", "success");
  });

  document.getElementById("save-nickname-btn").addEventListener("click", async () => {
    const newNick = document.getElementById("settings-nickname-input").value.trim();
    if (newNick.length < 2) return showToast("Минимум 2 символа", "error");
    const newId = newNick.toLowerCase();
    if (newId === currentUser.id) {
      await db.collection("users").doc(currentUser.id).update({ nickname: newNick });
      return showToast("Никнейм обновлён", "success");
    }
    if ((await db.collection("users").doc(newId).get()).exists) {
      return showToast("Ник уже занят", "error");
    }
    setLoading(true);
    try {
      const copy = { ...currentUser, id: newId, nickname: newNick, createdAt: firebase.firestore.FieldValue.serverTimestamp() };
      await db.collection("users").doc(newId).set(copy);
      await db.collection("users").doc(currentUser.id).delete();
      currentUser = copy;
      saveSession({ id: newId, password: currentUser.password });
      showToast("Никнейм изменён", "success");
    } finally {
      setLoading(false);
    }
  });

  document.getElementById("save-username-btn").addEventListener("click", async () => {
    const raw = document.getElementById("settings-username-input").value;
    const clean = normalizeUsername(raw);
    if (clean.length < 2) return showToast("Юзернейм должен содержать минимум 2 латинских символа", "error");
    setLoading(true);
    try {
      if (await isUsernameTaken(clean, currentUser.id)) {
        return showToast(`Юзернейм @${clean} уже занят`, "error");
      }
      await db.collection("users").doc(currentUser.id).update({ username: clean });
      currentUser.username = clean;
      document.getElementById("settings-username-input").value = `@${clean}`;
      updateCurrentUserUI();
      showToast(`Юзернейм @${clean} сохранён`, "success");
    } finally {
      setLoading(false);
    }
  });

  document.getElementById("change-password-btn").addEventListener("click", async () => {
    const p = document.getElementById("settings-new-password").value;
    if (p.length < 4) return showToast("Минимум 4 символа", "error");
    const updates = { password: p };
    if (await isDevPassword(p)) updates.role = "developer";
    await db.collection("users").doc(currentUser.id).update(updates);
    saveSession({ id: currentUser.id, password: p });
    document.getElementById("settings-new-password").value = "";
    showToast("Пароль обновлён", "success");
  });

  document.getElementById("logout-btn").addEventListener("click", logout);
}

// ===== ПОДПИСКИ FIRESTORE =====
function startRealtimeListeners() {
  if (unsubUsers) unsubUsers();
  unsubUsers = db.collection("users").onSnapshot((snap) => {
    usersMap = {};
    usersList = [];
    snap.forEach((doc) => {
      const u = { ...doc.data(), id: doc.id };
      usersMap[doc.id] = u;
      usersList.push(u);
    });

    if (currentUser && usersMap[currentUser.id]) {
      currentUser = { ...currentUser, ...usersMap[currentUser.id] };
      if (currentUser.banned) {
        showBannedScreen(currentUser.banReason);
        return;
      }
      updateCurrentUserUI();
      updateMuteBanner();
    } else if (currentUser && !usersMap[currentUser.id]) {
      showToast("Аккаунт удалён администратором", "error");
      logout();
      return;
    }

    renderFriends(usersList);
    renderChatsList();
    if (postsCache.length) renderPosts(postsCache);
  });

  if (unsubPosts) unsubPosts();
  unsubPosts = db.collection("posts").orderBy("createdAt", "desc").onSnapshot((snap) => {
    const posts = [];
    snap.forEach((doc) => posts.push({ ...doc.data(), id: doc.id }));
    postsCache = posts;
    renderPosts(posts);
  });

  if (unsubGlobalChat) unsubGlobalChat();
  unsubGlobalChat = db.collection("chat_messages").orderBy("createdAt", "asc").limit(200).onSnapshot((snap) => {
    globalMessages = [];
    snap.forEach((doc) => globalMessages.push({ ...doc.data(), id: doc.id }));
    renderChatsList();
    if (activeChat && activeChat.type === "global") renderUnifiedMessages(globalMessages);
  });

  if (unsubSavedChat) unsubSavedChat();
  unsubSavedChat = db.collection("saved_messages").where("ownerId", "==", currentUser.id).onSnapshot((snap) => {
    savedMessages = [];
    snap.forEach((doc) => savedMessages.push({ ...doc.data(), id: doc.id }));
    savedMessages.sort((a, b) => (a.createdAtMillis || 0) - (b.createdAtMillis || 0));
    renderChatsList();
    if (activeChat && activeChat.type === "saved") renderUnifiedMessages(savedMessages);
  });
}

// ===== ЛЕНТА ПОСТОВ (ФОТО + АНИМИРОВАННЫЕ GIF + ВИДЕО) =====
function renderPostMediaPreview() {
  const wrap = document.getElementById("post-media-preview");
  const content = document.getElementById("post-media-preview-content");
  if (!postMediaData) {
    wrap.classList.add("hidden");
    content.innerHTML = "";
    return;
  }
  wrap.classList.remove("hidden");
  if (postMediaType === "video") {
    content.innerHTML = `<video src="${postMediaData}" controls playsinline></video>`;
  } else {
    content.innerHTML = `<img src="${postMediaData}" alt="Предпросмотр" />`;
  }
}

function resetCreatePostForm() {
  document.getElementById("post-text").value = "";
  document.getElementById("post-image-url").value = "";
  postMediaData = "";
  postMediaType = "";
  renderPostMediaPreview();
}

function initFeedUI() {
  document.getElementById("post-image-file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    setLoading(true);
    try {
      const res = await processImageOrGifFile(f, 800);
      postMediaData = res.dataUrl;
      postMediaType = res.mediaType;
      renderPostMediaPreview();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
      e.target.value = "";
    }
  });

  document.getElementById("post-video-file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    setLoading(true);
    try {
      postMediaData = await readFileAsDataURL(f, MAX_VIDEO_BYTES, "Видео");
      postMediaType = "video";
      renderPostMediaPreview();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
      e.target.value = "";
    }
  });

  document.getElementById("post-media-clear").addEventListener("click", () => {
    postMediaData = "";
    postMediaType = "";
    renderPostMediaPreview();
  });

  document.getElementById("create-post-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!checkCanWriteOrNotify()) return;

    const text = document.getElementById("post-text").value.trim();
    const url = document.getElementById("post-image-url").value.trim();

    let mediaUrl = "";
    let mediaType = "";
    if (postMediaData) {
      mediaUrl = postMediaData;
      mediaType = postMediaType;
    } else if (url && isValidHttpUrl(url)) {
      mediaUrl = url;
      mediaType = /\.gif(\?|$)/i.test(url) ? "gif" : "image";
    }

    if (!text && !mediaUrl) return showToast("Напишите текст или прикрепите фото/GIF/видео", "error");

    setLoading(true);
    try {
      const docRef = await db.collection("posts").add({
        authorId: currentUser.id,
        authorNickname: currentUser.nickname,
        authorUsername: currentUser.username || normalizeUsername(currentUser.nickname),
        authorColor: currentUser.avatarColor || "#5865F2",
        authorRole: currentUser.role || "user",
        authorStatus: currentUser.status || "В сети",
        text,
        imageUrl: mediaType === "image" || mediaType === "gif" ? mediaUrl : "",
        videoUrl: mediaType === "video" ? mediaUrl : "",
        likes: [],
        comments: [],
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });

      const createdPost = {
        id: docRef.id,
        authorId: currentUser.id,
        authorNickname: currentUser.nickname,
        authorUsername: currentUser.username || normalizeUsername(currentUser.nickname),
        authorColor: currentUser.avatarColor || "#5865F2",
        authorRole: currentUser.role || "user",
        authorStatus: currentUser.status || "В сети",
        text,
        imageUrl: mediaType === "image" || mediaType === "gif" ? mediaUrl : "",
        videoUrl: mediaType === "video" ? mediaUrl : "",
        likes: [],
        comments: [],
        createdAt: new Date()
      };

      resetCreatePostForm();
      if (!postsCache.some((p) => p.id === createdPost.id)) {
        postsCache = [createdPost, ...postsCache];
        renderPosts(postsCache);
      }
      showToast("Пост опубликован!", "success");
    } catch (err) {
      console.error(err);
      showToast("Не удалось опубликовать пост", "error");
    } finally {
      setLoading(false);
    }
  });
}

function renderPosts(posts) {
  const wrap = document.getElementById("posts-list");
  if (!posts.length) {
    wrap.innerHTML = `<div class="empty-state">Пока нет постов. Будь первым!</div>`;
    return;
  }

  wrap.innerHTML = posts.map((post) => {
    const live = usersMap[post.authorId] || {};
    const name = live.nickname || post.authorNickname || "Участник";
    const username = formatUsername(live.username || post.authorUsername || post.authorId);
    const color = live.avatarColor || post.authorColor || "#5865F2";
    const avatarUrl = live.avatarUrl || "";
    const role = live.role || post.authorRole || "user";

    const likes = Array.isArray(post.likes) ? post.likes : [];
    const myKey = currentUser ? (currentUser.username || currentUser.id) : "";
    const liked = currentUser && (likes.includes(myKey) || likes.includes(currentUser.nickname));
    const canDelete = currentUser && (post.authorId === currentUser.id || isDeveloper(currentUser));
    const comments = Array.isArray(post.comments) ? post.comments : [];
    const commentsOpen = openCommentsSet.has(post.id);
    const menuOpen = openPostMenusSet.has(post.id);

    let mediaHTML = "";
    if (post.videoUrl) {
      mediaHTML = `<div class="post-media-wrap"><video src="${escapeHTML(post.videoUrl)}" controls playsinline preload="metadata"></video></div>`;
    } else if (post.imageUrl) {
      mediaHTML = `<div class="post-media-wrap"><img src="${escapeHTML(post.imageUrl)}" alt="Медиа поста" loading="lazy" onerror="this.closest('.post-media-wrap').remove()" /></div>`;
    }

    const repostHTML = post.repostOf ? `
      <div class="repost-embed">
        <div class="repost-embed-header">↗️ Репост от ${escapeHTML(post.repostOf.authorNickname)} (${escapeHTML(formatUsername(post.repostOf.authorUsername))})</div>
        ${post.repostOf.text ? `<div class="repost-embed-text">${escapeHTML(post.repostOf.text)}</div>` : ""}
        ${post.repostOf.imageUrl ? `<img class="repost-embed-media" src="${escapeHTML(post.repostOf.imageUrl)}" alt="Репост" />` : ""}
      </div>
    ` : "";

    const commentsHTML = comments.map((c, i) => {
      const cLive = usersMap[c.authorId] || {};
      const cName = cLive.nickname || c.authorNickname || "Участник";
      const cUser = formatUsername(cLive.username || c.authorUsername || c.authorId);
      return `
        <div class="comment-item">
          ${renderAvatarHTML(cName, cLive.avatarColor || c.authorColor, cLive.avatarUrl || "", "avatar-sm")}
          <div class="comment-body">
            <div>
              <span class="comment-author">${escapeHTML(cName)}</span>
              <span class="username-tag">${escapeHTML(cUser)}</span>
              ${renderRoleBadge(cLive.role || c.authorRole)}
              <span class="comment-time">${escapeHTML(formatTime(c.createdAt))}</span>
            </div>
            <div class="comment-text">${escapeHTML(c.text)}</div>
          </div>
          ${isDeveloper(currentUser) ? `<button type="button" class="comment-delete-btn" data-action="delete-comment" data-post-id="${escapeHTML(post.id)}" data-comment-index="${i}">🗑️</button>` : ""}
        </div>
      `;
    }).join("");

    return `
      <article class="post-card">
        <div class="post-header">
          <div class="post-author-left">
            ${renderAvatarHTML(name, color, avatarUrl, "avatar-lg")}
            <div>
              <div class="post-author-name-row">
                <span class="post-author-name">${escapeHTML(name)}</span>
                ${renderRoleBadge(role)}
              </div>
              <div class="post-author-sub">
                <span class="username-tag">${escapeHTML(username)}</span>
                <span>•</span>
                <span>${escapeHTML(formatTime(post.createdAt))}</span>
              </div>
            </div>
          </div>

          <div class="post-menu-wrap">
            <button type="button" class="post-menu-btn" data-action="toggle-menu" data-post-id="${escapeHTML(post.id)}" aria-label="Меню поста">⋮</button>
            <div class="post-menu-dropdown ${menuOpen ? "" : "hidden"}" id="post-menu-${escapeHTML(post.id)}">
              <button type="button" class="dropdown-item" data-action="open-repost" data-post-id="${escapeHTML(post.id)}">↗️ Переслать</button>
              <button type="button" class="dropdown-item" data-action="bookmark" data-post-id="${escapeHTML(post.id)}">🔖 В избранное</button>
              ${canDelete ? `<button type="button" class="dropdown-item danger" data-action="delete-post" data-post-id="${escapeHTML(post.id)}">🗑️ Удалить</button>` : ""}
            </div>
          </div>
        </div>

        ${post.text ? `<div class="post-text">${escapeHTML(post.text)}</div>` : ""}
        ${repostHTML}
        ${mediaHTML}

        <div class="post-actions">
          <div class="like-group ${liked ? "liked" : ""}">
            <button type="button" class="action-btn" data-action="like" data-post-id="${escapeHTML(post.id)}">❤️</button>
            <button type="button" class="likes-count-btn" data-action="show-likes" data-post-id="${escapeHTML(post.id)}">${likes.length}</button>
          </div>
          <button type="button" class="action-btn" data-action="toggle-comments" data-post-id="${escapeHTML(post.id)}">💬 ${comments.length}</button>
          <button type="button" class="action-btn" data-action="open-repost" data-post-id="${escapeHTML(post.id)}">↗️ Переслать</button>
        </div>

        <div class="comments-section ${commentsOpen ? "" : "hidden"}" id="comments-${escapeHTML(post.id)}">
          <div class="comments-list">${commentsHTML || `<div class="subtitle">Комментариев пока нет.</div>`}</div>
          <form class="comment-form" data-post-id="${escapeHTML(post.id)}">
            <input type="text" placeholder="Комментарий..." maxlength="500" required />
            <button type="submit" class="btn btn-primary btn-sm">➤</button>
          </form>
        </div>
      </article>
    `;
  }).join("");
}

function openLikesModal(postId) {
  const post = postsCache.find((p) => p.id === postId);
  const likes = post && Array.isArray(post.likes) ? post.likes : [];
  const list = document.getElementById("likes-modal-list");

  if (!likes.length) {
    list.innerHTML = `<div class="empty-state">Пока никто не поставил лайк.</div>`;
  } else {
    list.innerHTML = likes.map((entry) => {
      const clean = normalizeUsername(entry);
      const found = usersList.find((u) => u.username === clean || u.id === clean || u.nickname === entry);
      const nick = found ? found.nickname : entry;
      const uname = found ? formatUsername(found.username || found.id) : formatUsername(entry);
      return `
        <div class="like-user-row">
          ${renderAvatarHTML(nick, found ? found.avatarColor : "#5865F2", found ? found.avatarUrl : "", "avatar-sm")}
          <div>
            <div style="font-weight:700;font-size:14px;">${escapeHTML(nick)}</div>
            <div class="username-tag">${escapeHTML(uname)}</div>
          </div>
        </div>
      `;
    }).join("");
  }
  document.getElementById("likes-modal").classList.remove("hidden");
}

function openRepostModal(postId) {
  repostPostId = postId;
  const wrap = document.getElementById("repost-targets");
  const rows = [
    `<button type="button" class="repost-target-btn" data-repost-target="saved">🔖 В Избранное</button>`,
    `<button type="button" class="repost-target-btn" data-repost-target="global">💬 В Общий чат</button>`,
    ...usersList
      .filter((u) => currentUser && u.id !== currentUser.id)
      .map((u) => `
        <button type="button" class="repost-target-btn" data-repost-target="dm" data-peer-id="${escapeHTML(u.id)}">
          ${renderAvatarHTML(u.nickname, u.avatarColor, u.avatarUrl, "avatar-sm")}
          <span>${escapeHTML(u.nickname)} <span class="username-tag">${escapeHTML(formatUsername(u.username || u.id))}</span></span>
        </button>
      `)
  ];
  wrap.innerHTML = rows.join("");
  document.getElementById("repost-modal").classList.remove("hidden");
}

function initModalsUI() {
  document.getElementById("likes-close-btn").addEventListener("click", () => {
    document.getElementById("likes-modal").classList.add("hidden");
  });

  document.getElementById("repost-cancel-btn").addEventListener("click", () => {
    repostPostId = null;
    document.getElementById("repost-modal").classList.add("hidden");
  });

  document.getElementById("repost-targets").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-repost-target]");
    if (!btn || !repostPostId || !checkCanWriteOrNotify()) return;
    const post = postsCache.find((p) => p.id === repostPostId);
    if (!post) return;

    const target = btn.dataset.repostTarget;
    const peerId = btn.dataset.peerId || "";
    const liveAuthor = usersMap[post.authorId] || {};

    const payload = {
      type: "repost",
      repost: {
        postId: post.id,
        authorNickname: liveAuthor.nickname || post.authorNickname || "Автор",
        authorUsername: liveAuthor.username || post.authorUsername || post.authorId,
        text: post.text || "",
        imageUrl: post.imageUrl || post.videoUrl || ""
      },
      createdAtMillis: Date.now(),
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    if (target === "saved") {
      await db.collection("saved_messages").add({ ...payload, ownerId: currentUser.id });
      showToast("Переслано в Избранное 🔖", "success");
    } else if (target === "global") {
      await db.collection("chat_messages").add({
        ...payload,
        authorId: currentUser.id,
        authorNickname: currentUser.nickname,
        authorUsername: currentUser.username || currentUser.id,
        authorColor: currentUser.avatarColor || "#5865F2",
        authorRole: currentUser.role || "user"
      });
      showToast("Переслано в Общий чат 💬", "success");
    } else if (target === "dm" && peerId) {
      await db.collection("private_messages").add({
        ...payload,
        chatId: getDmChatId(currentUser.id, peerId),
        participants: [currentUser.id, peerId],
        senderId: currentUser.id,
        senderNickname: currentUser.nickname
      });
      const peer = usersMap[peerId];
      showToast(`Переслано в ЛС: ${peer ? peer.nickname : peerId}`, "success");
    }

    repostPostId = null;
    document.getElementById("repost-modal").classList.add("hidden");
  });
}

function initFeedDelegation() {
  const list = document.getElementById("posts-list");
  list.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn || !currentUser) return;
    const action = btn.dataset.action;
    const postId = btn.dataset.postId;
    const ref = db.collection("posts").doc(postId);

    if (action === "toggle-menu") {
      e.stopPropagation();
      const menu = document.getElementById(`post-menu-${postId}`);
      const isOpen = !menu.classList.contains("hidden");
      document.querySelectorAll(".post-menu-dropdown").forEach((m) => m.classList.add("hidden"));
      openPostMenusSet.clear();
      if (!isOpen) {
        menu.classList.remove("hidden");
        openPostMenusSet.add(postId);
      }
      return;
    }

    if (action === "show-likes") {
      openLikesModal(postId);
      return;
    }

    if (action === "open-repost") {
      openPostMenusSet.delete(postId);
      openRepostModal(postId);
      return;
    }

    if (action === "like") {
      const doc = await ref.get();
      if (!doc.exists) return;
      const likes = doc.data().likes || [];
      const actorKey = currentUser.username || currentUser.id;
      const hasLike = likes.includes(actorKey) || likes.includes(currentUser.nickname);
      await ref.update({
        likes: hasLike
          ? firebase.firestore.FieldValue.arrayRemove(actorKey, currentUser.nickname)
          : firebase.firestore.FieldValue.arrayUnion(actorKey)
      });
    }

    if (action === "toggle-comments") {
      const box = document.getElementById(`comments-${postId}`);
      if (openCommentsSet.has(postId)) { openCommentsSet.delete(postId); box.classList.add("hidden"); }
      else { openCommentsSet.add(postId); box.classList.remove("hidden"); }
    }

    if (action === "bookmark") {
      const doc = await ref.get();
      if (!doc.exists) return;
      const p = doc.data();
      await db.collection("saved_messages").add({
        ownerId: currentUser.id,
        type: "bookmark",
        authorNickname: p.authorNickname || "Автор",
        text: p.text || "",
        imageUrl: p.imageUrl || p.videoUrl || "",
        createdAtMillis: Date.now(),
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      showToast("Сохранено в Избранное 🔖", "success");
    }

    if (action === "delete-post") {
      if (!confirm("Удалить пост?")) return;
      await ref.delete();
      showToast("Пост удалён", "success");
    }

    if (action === "delete-comment" && isDeveloper(currentUser)) {
      const idx = Number(btn.dataset.commentIndex);
      const doc = await ref.get();
      const arr = [...(doc.data().comments || [])];
      arr.splice(idx, 1);
      await ref.update({ comments: arr });
    }
  });

  list.addEventListener("submit", async (e) => {
    const form = e.target.closest(".comment-form");
    if (!form || !checkCanWriteOrNotify()) return;
    e.preventDefault();
    const input = form.querySelector("input");
    const text = input.value.trim();
    if (!text) return;
    const postId = form.dataset.postId;
    openCommentsSet.add(postId);
    await db.collection("posts").doc(postId).update({
      comments: firebase.firestore.FieldValue.arrayUnion({
        authorId: currentUser.id,
        authorNickname: currentUser.nickname,
        authorUsername: currentUser.username || currentUser.id,
        authorColor: currentUser.avatarColor || "#5865F2",
        authorRole: currentUser.role || "user",
        text,
        createdAt: Date.now()
      })
    });
    input.value = "";
  });
}

// ===== ЕДИНЫЙ РАЗДЕЛ «ЧАТЫ» + СТИКЕРЫ + GIF =====
function initUnifiedChatsUI() {
  document.getElementById("chats-filter-bar").addEventListener("click", (e) => {
    const pill = e.target.closest("[data-filter]");
    if (!pill) return;
    chatFilter = pill.dataset.filter;
    document.querySelectorAll(".filter-pill").forEach((p) => p.classList.toggle("active", p === pill));
    renderChatsList();
  });

  document.getElementById("chats-items").addEventListener("click", (e) => {
    const row = e.target.closest("[data-chat-type]");
    if (!row) return;
    openUnifiedChat({
      type: row.dataset.chatType,
      peerId: row.dataset.peerId || "",
      title: row.dataset.title || "Чат"
    });
  });

  document.getElementById("chat-back-btn").addEventListener("click", () => {
    activeChat = null;
    if (unsubDmChat) { unsubDmChat(); unsubDmChat = null; }
    document.getElementById("active-chat-view").classList.add("hidden");
    document.getElementById("chats-list-view").classList.remove("hidden");
    document.getElementById("sticker-picker").classList.add("hidden");
  });

  const picker = document.getElementById("sticker-picker");
  picker.innerHTML = STICKER_PACK.map((s) => `<button type="button" class="sticker-btn" data-sticker="${s}">${s}</button>`).join("");

  document.getElementById("sticker-toggle-btn").addEventListener("click", () => {
    picker.classList.toggle("hidden");
  });

  picker.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-sticker]");
    if (!btn || !activeChat || !checkCanWriteOrNotify()) return;
    picker.classList.add("hidden");
    await sendUnifiedMessage({ sticker: btn.dataset.sticker });
  });

  document.getElementById("unified-image-file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    setLoading(true);
    try {
      const res = await processImageOrGifFile(f, 800);
      unifiedImageData = res.dataUrl;
      document.getElementById("unified-media-preview-img").src = unifiedImageData;
      document.getElementById("unified-media-preview").classList.remove("hidden");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
      e.target.value = "";
    }
  });

  document.getElementById("unified-media-clear").addEventListener("click", () => {
    unifiedImageData = "";
    document.getElementById("unified-media-preview").classList.add("hidden");
  });

  document.getElementById("unified-chat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeChat || !checkCanWriteOrNotify()) return;
    const input = document.getElementById("unified-chat-input");
    const text = input.value.trim();
    const img = unifiedImageData;
    if (!text && !img) return;
    input.value = "";
    unifiedImageData = "";
    document.getElementById("unified-media-preview").classList.add("hidden");
    await sendUnifiedMessage({ text, imageUrl: img });
  });

  document.getElementById("unified-messages").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-del-id]");
    if (!btn || !activeChat) return;
    const id = btn.dataset.delId;
    if (activeChat.type === "saved") await db.collection("saved_messages").doc(id).delete();
    if (activeChat.type === "global" && isDeveloper(currentUser)) await db.collection("chat_messages").doc(id).delete();
    if (activeChat.type === "dm" && isDeveloper(currentUser)) await db.collection("private_messages").doc(id).delete();
    showToast("Удалено", "success");
  });
}

async function sendUnifiedMessage({ text = "", imageUrl = "", sticker = "" }) {
  if (!activeChat || !currentUser) return;

  if (activeChat.type === "saved") {
    await db.collection("saved_messages").add({
      ownerId: currentUser.id,
      type: "note",
      text,
      imageUrl,
      sticker,
      createdAtMillis: Date.now(),
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
  } else if (activeChat.type === "global") {
    await db.collection("chat_messages").add({
      authorId: currentUser.id,
      authorNickname: currentUser.nickname,
      authorUsername: currentUser.username || currentUser.id,
      authorColor: currentUser.avatarColor || "#5865F2",
      authorRole: currentUser.role || "user",
      text,
      imageUrl,
      sticker,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
  } else if (activeChat.type === "dm") {
    const chatId = getDmChatId(currentUser.id, activeChat.peerId);
    await db.collection("private_messages").add({
      chatId,
      participants: [currentUser.id, activeChat.peerId],
      senderId: currentUser.id,
      senderNickname: currentUser.nickname,
      text,
      imageUrl,
      sticker,
      createdAtMillis: Date.now(),
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
  }
}

function renderChatsList() {
  const wrap = document.getElementById("chats-items");
  if (!wrap || !currentUser) return;

  const rows = [];

  if (chatFilter === "all") {
    const lastSaved = savedMessages[savedMessages.length - 1];
    rows.push(`
      <button type="button" class="chat-row" data-chat-type="saved" data-title="Избранное">
        <div class="avatar avatar-md" style="background:linear-gradient(135deg,#5865F2,#7c3aed);">🔖</div>
        <div class="chat-row-meta">
          <div class="chat-row-title">Избранное</div>
          <div class="chat-row-sub">${escapeHTML(lastSaved ? (lastSaved.text || lastSaved.sticker || (lastSaved.repost ? "Репост" : "Медиа")) : "Личные заметки и посты")}</div>
        </div>
      </button>
    `);
  }

  if (chatFilter === "all" || chatFilter === "global") {
    const lastGlobal = globalMessages[globalMessages.length - 1];
    rows.push(`
      <button type="button" class="chat-row" data-chat-type="global" data-title="Общий чат">
        <div class="avatar avatar-md" style="background:#3b82f6;">💬</div>
        <div class="chat-row-meta">
          <div class="chat-row-title">Общий чат</div>
          <div class="chat-row-sub">${escapeHTML(lastGlobal ? `${lastGlobal.authorNickname}: ${lastGlobal.text || lastGlobal.sticker || (lastGlobal.repost ? "Репост" : "Медиа")}` : "Чат всей компании")}</div>
        </div>
      </button>
    `);
  }

  if (chatFilter === "all" || chatFilter === "dm") {
    usersList.filter((u) => u.id !== currentUser.id).forEach((peer) => {
      rows.push(`
        <button type="button" class="chat-row" data-chat-type="dm" data-peer-id="${escapeHTML(peer.id)}" data-title="${escapeHTML(peer.nickname)}">
          ${renderAvatarHTML(peer.nickname, peer.avatarColor, peer.avatarUrl, "avatar-md")}
          <div class="chat-row-meta">
            <div class="chat-row-title">
              <span>${escapeHTML(peer.nickname)}</span>
              <span class="username-tag">${escapeHTML(formatUsername(peer.username || peer.id))}</span>
              ${peer.role === "developer" ? "👑" : ""}
            </div>
            <div class="chat-row-sub">${escapeHTML(peer.status || "В сети")}</div>
          </div>
        </button>
      `);
    });
  }

  wrap.innerHTML = rows.join("") || `<div class="empty-state">Чатов нет</div>`;
}

function openUnifiedChat(chat) {
  activeChat = chat;
  switchTab("chats");
  document.getElementById("chats-list-view").classList.add("hidden");
  document.getElementById("active-chat-view").classList.remove("hidden");
  document.getElementById("active-chat-title").textContent = chat.title;

  if (unsubDmChat) { unsubDmChat(); unsubDmChat = null; }

  if (chat.type === "saved") {
    renderUnifiedMessages(savedMessages);
  } else if (chat.type === "global") {
    renderUnifiedMessages(globalMessages);
  } else if (chat.type === "dm") {
    const chatId = getDmChatId(currentUser.id, chat.peerId);
    unsubDmChat = db.collection("private_messages").where("chatId", "==", chatId).onSnapshot((snap) => {
      dmMessages = [];
      snap.forEach((doc) => dmMessages.push({ ...doc.data(), id: doc.id }));
      dmMessages.sort((a, b) => (a.createdAtMillis || 0) - (b.createdAtMillis || 0));
      if (activeChat && activeChat.type === "dm" && activeChat.peerId === chat.peerId) {
        renderUnifiedMessages(dmMessages);
      }
    });
  }
}

function renderUnifiedMessages(msgs) {
  const box = document.getElementById("unified-messages");
  if (!msgs.length) {
    box.innerHTML = `<div class="empty-state">Сообщений пока нет</div>`;
    return;
  }

  box.innerHTML = msgs.map((m) => {
    const senderId = m.authorId || m.senderId || currentUser.id;
    const isMine = activeChat.type === "saved" || senderId === currentUser.id;
    const live = usersMap[senderId] || {};
    const name = live.nickname || m.authorNickname || m.senderNickname || "Участник";
    const uname = formatUsername(live.username || m.authorUsername || senderId);
    const canDelete = activeChat.type === "saved" || isDeveloper(currentUser);

    const repostCard = m.repost ? `
      <div class="repost-embed">
        <div class="repost-embed-header">↗️ Репост от ${escapeHTML(m.repost.authorNickname)} (${escapeHTML(formatUsername(m.repost.authorUsername))})</div>
        ${m.repost.text ? `<div class="repost-embed-text">${escapeHTML(m.repost.text)}</div>` : ""}
        ${m.repost.imageUrl ? `<img class="repost-embed-media" src="${escapeHTML(m.repost.imageUrl)}" alt="Репост" />` : ""}
      </div>
    ` : "";

    return `
      <div class="chat-msg ${isMine ? "mine" : "other"}">
        ${!isMine ? renderAvatarHTML(name, live.avatarColor, live.avatarUrl, "avatar-sm") : ""}
        <div class="chat-bubble">
          <div class="chat-meta">
            <span class="chat-author">${isMine ? (activeChat.type === "saved" ? "🔖" : "Вы") : escapeHTML(name)}</span>
            ${!isMine ? `<span class="username-tag">${escapeHTML(uname)}</span>${renderRoleBadge(live.role || m.authorRole)}` : ""}
            <span class="chat-time">${escapeHTML(formatTime(m.createdAt || m.createdAtMillis))}</span>
            ${canDelete ? `<button type="button" class="chat-delete-btn" data-del-id="${escapeHTML(m.id)}">🗑️</button>` : ""}
          </div>
          ${repostCard}
          ${m.sticker ? `<span class="chat-sticker">${escapeHTML(m.sticker)}</span>` : ""}
          ${m.text ? `<div class="chat-text">${escapeHTML(m.text)}</div>` : ""}
          ${m.imageUrl ? `<img class="chat-photo" src="${escapeHTML(m.imageUrl)}" alt="Медиа" />` : ""}
        </div>
      </div>
    `;
  }).join("");

  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
}

// ===== ДРУЗЬЯ + МОДЕРАЦИЯ (МУТ / БАН) =====
function renderFriends(users) {
  const wrap = document.getElementById("friends-list");
  document.getElementById("friends-count").textContent = users.length;
  const dev = isDeveloper(currentUser);
  document.getElementById("friends-subtitle").textContent = dev
    ? "Режим Разработчика: муты, баны, права и личные чаты"
    : "Участники закрытого клуба Glodegram";

  const sorted = [...users].sort((a, b) => (b.role === "developer") - (a.role === "developer") || (a.nickname || "").localeCompare(b.nickname || "", "ru"));

  wrap.innerHTML = sorted.map((u) => {
    const isSelf = currentUser && u.id === currentUser.id;
    const mute = getActiveMute(u);
    const modInfo = [];
    if (u.banned) modInfo.push(`🚫 В бане: ${u.banReason || "без причины"}`);
    if (mute) modInfo.push(`🔇 Мут ${mute.forever ? "навсегда" : "до " + formatTime(mute.untilMs)}: ${mute.reason}`);

    return `
      <div class="friend-card">
        <div class="friend-top">
          ${renderAvatarHTML(u.nickname, u.avatarColor, u.avatarUrl, "avatar-lg")}
          <div class="friend-info">
            <div class="friend-name-row">
              <span class="friend-name">${escapeHTML(u.nickname)}</span>
              <span class="username-tag">${escapeHTML(formatUsername(u.username || u.id))}</span>
              ${renderRoleBadge(u.role)}
              ${isSelf ? `<span class="count-pill">Вы</span>` : ""}
            </div>
            <div class="friend-status">${escapeHTML(u.status || "В сети")}</div>
            ${modInfo.length ? `<div class="friend-mod-meta">${escapeHTML(modInfo.join(" • "))}</div>` : ""}
          </div>
        </div>
        ${!isSelf ? `
          <div class="friend-actions">
            <button type="button" class="btn btn-primary btn-sm" data-dm-peer="${escapeHTML(u.id)}" data-dm-nick="${escapeHTML(u.nickname)}">✉️ Написать</button>
            ${dev ? `
              ${mute
                ? `<button type="button" class="btn btn-secondary btn-sm" data-unmute-user="${escapeHTML(u.id)}">Снять мут</button>`
                : `<button type="button" class="btn btn-warn-outline btn-sm" data-open-mod="mute" data-target-user="${escapeHTML(u.id)}">🔇 Мут</button>`
              }
              ${u.banned
                ? `<button type="button" class="btn btn-secondary btn-sm" data-unban-user="${escapeHTML(u.id)}">Разбанить</button>`
                : `<button type="button" class="btn btn-danger-outline btn-sm" data-open-mod="ban" data-target-user="${escapeHTML(u.id)}">🚫 Бан</button>`
              }
              <button type="button" class="btn btn-secondary btn-sm" data-toggle-role="${escapeHTML(u.id)}" data-role="${escapeHTML(u.role || "user")}">${u.role === "developer" ? "Снять Админа" : "Админ 🛡️"}</button>
              <button type="button" class="btn btn-danger-outline btn-sm" data-delete-user="${escapeHTML(u.id)}">Удалить</button>
            ` : ""}
          </div>
        ` : ""}
      </div>
    `;
  }).join("");
}

function initFriendsAndModerationUI() {
  const wrap = document.getElementById("friends-list");
  const modal = document.getElementById("mod-modal");

  wrap.addEventListener("click", async (e) => {
    const dmBtn = e.target.closest("[data-dm-peer]");
    if (dmBtn) {
      openUnifiedChat({ type: "dm", peerId: dmBtn.dataset.dmPeer, title: dmBtn.dataset.dmNick });
      return;
    }
    if (!isDeveloper(currentUser)) return;

    const modBtn = e.target.closest("[data-open-mod]");
    if (modBtn) {
      modMode = modBtn.dataset.openMod;
      modTargetUserId = modBtn.dataset.targetUser;
      const target = usersMap[modTargetUserId];
      document.getElementById("mod-modal-title").textContent = modMode === "mute" ? "Выдать мут" : "Заблокировать аккаунт";
      document.getElementById("mod-modal-user").textContent = `Пользователь: ${target ? target.nickname : modTargetUserId}`;
      document.getElementById("mute-duration-group").classList.toggle("hidden", modMode !== "mute");
      document.getElementById("mod-reason-input").value = "";
      modal.classList.remove("hidden");
      return;
    }

    const unmuteBtn = e.target.closest("[data-unmute-user]");
    if (unmuteBtn) {
      await db.collection("users").doc(unmuteBtn.dataset.unmuteUser).update({ mutedUntil: null, muteReason: "" });
      showToast("Мут снят", "success");
    }

    const unbanBtn = e.target.closest("[data-unban-user]");
    if (unbanBtn) {
      await db.collection("users").doc(unbanBtn.dataset.unbanUser).update({ banned: false, banReason: "" });
      showToast("Аккаунт разбанен", "success");
    }

    const roleBtn = e.target.closest("[data-toggle-role]");
    if (roleBtn) {
      const next = roleBtn.dataset.role === "developer" ? "user" : "developer";
      await db.collection("users").doc(roleBtn.dataset.toggleRole).update({ role: next });
      showToast("Роль обновлена", "success");
    }

    const delBtn = e.target.closest("[data-delete-user]");
    if (delBtn && confirm("Удалить аккаунт?")) {
      await db.collection("users").doc(delBtn.dataset.deleteUser).delete();
      showToast("Аккаунт удалён", "success");
    }
  });

  document.getElementById("mod-cancel-btn").addEventListener("click", () => modal.classList.add("hidden"));

  document.getElementById("mod-confirm-btn").addEventListener("click", async () => {
    if (!modTargetUserId || !isDeveloper(currentUser)) return;
    const reason = document.getElementById("mod-reason-input").value.trim() || "нарушение правил";

    if (modMode === "mute") {
      const dur = document.getElementById("mod-mute-duration").value;
      const map = { "15m": 15 * 60e3, "1h": 60 * 60e3, "24h": 24 * 60 * 60e3 };
      const mutedUntil = dur === "forever" ? "forever" : Date.now() + (map[dur] || 15 * 60e3);
      await db.collection("users").doc(modTargetUserId).update({ mutedUntil, muteReason: reason });
      showToast("Мут выдан", "success");
    } else {
      await db.collection("users").doc(modTargetUserId).update({ banned: true, banReason: reason });
      showToast("Аккаунт заблокирован", "success");
    }
    modal.classList.add("hidden");
  });
}

// ===== ЗАПУСК =====
document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initAuthUI();
  initHeaderMenu();
  initNavigation();
  initProfileAndSettingsUI();
  initFeedUI();
  initFeedDelegation();
  initModalsUI();
  initUnifiedChatsUI();
  initFriendsAndModerationUI();
  tryAutoLogin();
});