import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  orderBy,
  onSnapshot,
  arrayUnion,
  arrayRemove,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ============================================================
// FIREBASE CONFIG
// ============================================================
const firebaseConfig = {
  projectId: "site-c4747",
  authDomain: "site-c4747.firebaseapp.com",
  storageBucket: "site-c4747.firebasestorage.app",
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

// ============================================================
// CONSTANTS & STATE
// ============================================================
const SESSION_KEY = "glodegram_session_uid";
const PROFILE_CACHE_KEY = "glodegram_profile_cache";
const MAX_AVATAR_BASE64_BYTES = 500 * 1024;
const AVATAR_COLORS = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#6366f1",
  "#06b6d4",
  "#84cc16",
  "#64748b",
];
const STATUS_PRESETS = ["В сети", "Работаю", "На связи", "Не беспокоить", "В пути"];

const state = {
  currentUser: null,
  users: [],
  usersMap: new Map(),
  posts: [],
  groups: [],
  channels: [],
  activeTab: "feed",
  chatFilter: "all",
  chatSearch: "",
  activeChat: null, // { type: 'dm' | 'group' | 'channel', id: string }
  messagesUnsub: null,
  activeMessages: [],
  editingMsg: null, // { id, text }
  contextMsg: null, // message object for context menu
  authSelectedColor: AVATAR_COLORS[0],
  settingsSelectedColor: AVATAR_COLORS[0],
  postDraftImage: null,
  groupDraftAvatar: null,
  channelDraftAvatar: null,
  repostPostId: null,
  mediaRecorder: null,
  mediaStream: null,
  recordTimer: null,
  recordingType: null,
};

// ============================================================
// DOM HELPERS
// ============================================================
const $ = (id) => document.getElementById(id);

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function showToast(msg, type = "info") {
  const container = $("toastContainer");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

function setLoading(flag) {
  $("loadingOverlay")?.classList.toggle("hidden", !flag);
}

function formatTime(ts) {
  if (!ts) return "";
  const d = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

function toMillis(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof ts === "number") return ts;
  if (typeof ts === "object" && typeof ts.seconds === "number") {
    return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
  }
  const parsed = new Date(ts).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

function formatLastSeen(user) {
  if (!user) return "Не в сети";
  const last = user.lastSeen;
  const d = last && typeof last.toDate === "function" ? last.toDate() : last ? new Date(last) : null;
  if (d && Date.now() - d.getTime() < 2 * 60 * 1000) {
    return "В сети";
  }
  if (!d || Number.isNaN(d.getTime())) return "Не в сети";
  return `Был(а) в ${d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
}

function isUserOnline(user) {
  return formatLastSeen(user) === "В сети";
}

function getDmId(id1, id2) {
  return [id1, id2].sort().join("_");
}

function normalizeNickname(nick) {
  return String(nick || "").trim().toLowerCase().replace(/[^a-z0-9а-яё_-]/gi, "");
}

function getEntityAvatarSrc(entity) {
  return entity?.avatar || entity?.avatarUrl || "";
}

function cacheUserProfile(user) {
  if (!user?.id) return;
  try {
    const safeCache = {
      id: user.id,
      nickname: user.nickname || "",
      username: user.username || user.id,
      avatar: user.avatar || user.avatarUrl || "",
      avatarUrl: user.avatarUrl || user.avatar || "",
      avatarColor: user.avatarColor || "#3b82f6",
      status: user.status || "",
      isAdmin: Boolean(user.isAdmin),
      blacklist: Array.isArray(user.blacklist) ? user.blacklist : [],
    };
    localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(safeCache));
  } catch (_) {}
}

function avatarHtml(entity, sizeClass = "avatar-md") {
  const name = entity?.nickname || entity?.name || "G";
  const letter = escapeHtml(name.charAt(0).toUpperCase());
  const color = entity?.avatarColor || "#3b82f6";
  const src = getEntityAvatarSrc(entity);
  if (src) {
    return `<div class="avatar ${sizeClass}" style="background:${color};"><img src="${escapeHtml(src)}" alt="${escapeHtml(name)}" /></div>`;
  }
  return `<div class="avatar ${sizeClass}" style="background:${color};">${letter}</div>`;
}

function setAvatarElement(el, entity) {
  if (!el) return;
  const name = entity?.nickname || entity?.name || "G";
  el.style.background = entity?.avatarColor || "#3b82f6";
  const src = getEntityAvatarSrc(entity);
  if (src) {
    el.innerHTML = `<img src="${escapeHtml(src)}" alt="${escapeHtml(name)}" />`;
  } else {
    el.textContent = name.charAt(0).toUpperCase();
  }
}

function estimateBase64Bytes(dataUrl) {
  const base64 = String(dataUrl || "").split(",")[1] || "";
  return Math.ceil((base64.length * 3) / 4);
}

async function compressImageFile(file, maxSide = 480, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > maxSide) {
          height = Math.round((height * maxSide) / width);
          width = maxSide;
        } else if (height > maxSide) {
          width = Math.round((width * maxSide) / height);
          height = maxSide;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);

        let currentQuality = quality;
        let currentMaxSide = maxSide;
        let dataUrl = canvas.toDataURL("image/jpeg", currentQuality);

        let guard = 0;
        while (estimateBase64Bytes(dataUrl) > MAX_AVATAR_BASE64_BYTES && guard < 8) {
          guard += 1;
          if (currentQuality > 0.45) {
            currentQuality = Math.max(0.45, Number((currentQuality - 0.12).toFixed(2)));
          } else {
            currentMaxSide = Math.max(128, Math.round(currentMaxSide * 0.75));
            const ratio = Math.min(currentMaxSide / width, currentMaxSide / height, 1);
            canvas.width = Math.max(1, Math.round(width * ratio));
            canvas.height = Math.max(1, Math.round(height * ratio));
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          }
          dataUrl = canvas.toDataURL("image/jpeg", currentQuality);
        }

        resolve(dataUrl);
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function closeModal(id) {
  $(id)?.classList.add("hidden");
}

function openModal(id) {
  $(id)?.classList.remove("hidden");
}

function closeAllDropdowns() {
  $("brandDropdown")?.classList.add("hidden");
  $("mobileBrandDropdown")?.classList.add("hidden");
  hideMsgContextMenu();
}

function hideMsgContextMenu() {
  $("msgContextMenu")?.classList.add("hidden");
  state.contextMsg = null;
}

// ============================================================
// AUTH
// ============================================================
function renderColorPicker(containerId, selectedColor, onPick) {
  const el = $(containerId);
  if (!el) return;
  el.innerHTML = AVATAR_COLORS.map(
    (c) =>
      `<button type="button" class="color-swatch ${c === selectedColor ? "active" : ""}" style="background:${c};" data-color="${c}" aria-label="Цвет ${c}"></button>`
  ).join("");
  el.querySelectorAll(".color-swatch").forEach((btn) => {
    btn.addEventListener("click", () => {
      el.querySelectorAll(".color-swatch").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      onPick(btn.dataset.color);
    });
  });
}

function updateAuthPreview() {
  const nick = $("authNickname").value.trim() || "G";
  const preview = $("authAvatarPreview");
  preview.style.background = state.authSelectedColor;
  preview.textContent = nick.charAt(0).toUpperCase();
}

async function handleAuthSubmit(e) {
  e.preventDefault();
  const nick = $("authNickname").value.trim();
  const pass = $("authPassword").value;
  const uid = normalizeNickname(nick);
  const errEl = $("authError");
  errEl.classList.add("hidden");

  if (!uid || uid.length < 2) {
    errEl.textContent = "Введите корректный никнейм (минимум 2 символа).";
    errEl.classList.remove("hidden");
    return;
  }

  setLoading(true);
  try {
    const userRef = doc(db, "users", uid);
    const snap = await getDoc(userRef);

    if (snap.exists()) {
      const data = snap.data();
      if (data.password !== pass) {
        errEl.textContent = "Неверный пароль для этого никнейма.";
        errEl.classList.remove("hidden");
        setLoading(false);
        return;
      }
      await updateDoc(userRef, { lastSeen: serverTimestamp() });
      state.currentUser = { id: uid, ...data };
    } else {
      const newUser = {
        nickname: nick,
        username: uid,
        password: pass,
        avatarColor: state.authSelectedColor,
        avatar: "",
        avatarUrl: "",
        status: "В сети",
        isAdmin: false,
        blacklist: [],
        createdAt: serverTimestamp(),
        lastSeen: serverTimestamp(),
      };
      await setDoc(userRef, newUser);
      state.currentUser = { id: uid, ...newUser };
    }

    localStorage.setItem(SESSION_KEY, uid);
    cacheUserProfile(state.currentUser);
    enterApp();
  } catch (err) {
    console.error(err);
    errEl.textContent = "Ошибка входа: " + (err.message || err);
    errEl.classList.remove("hidden");
  } finally {
    setLoading(false);
  }
}

async function restoreSession() {
  const uid = localStorage.getItem(SESSION_KEY);
  if (!uid) return;

  try {
    const cached = JSON.parse(localStorage.getItem(PROFILE_CACHE_KEY) || "null");
    if (cached && cached.id === uid) {
      state.currentUser = { ...cached };
    }
  } catch (_) {}

  setLoading(true);
  try {
    const snap = await getDoc(doc(db, "users", uid));
    if (snap.exists()) {
      state.currentUser = { id: uid, ...snap.data() };
      cacheUserProfile(state.currentUser);
      await updateDoc(doc(db, "users", uid), { lastSeen: serverTimestamp() });
      enterApp();
    } else {
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(PROFILE_CACHE_KEY);
    }
  } catch (err) {
    console.error(err);
  } finally {
    setLoading(false);
  }
}

function logout() {
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(PROFILE_CACHE_KEY);
  state.currentUser = null;
  state.activeChat = null;
  if (state.messagesUnsub) {
    state.messagesUnsub();
    state.messagesUnsub = null;
  }
  $("appShell").classList.add("hidden");
  $("bottomNav").classList.add("hidden");
  $("authScreen").classList.remove("hidden");
  closeAllDropdowns();
}

// ============================================================
// INIT & REALTIME SUBSCRIPTIONS
// ============================================================
let coreSubsStarted = false;

function enterApp() {
  $("authScreen").classList.add("hidden");
  $("appShell").classList.remove("hidden");
  $("bottomNav").classList.remove("hidden");
  renderUserUI();
  switchTab("feed");

  if (!coreSubsStarted) {
    coreSubsStarted = true;
    subscribeCoreData();
    setInterval(() => {
      if (state.currentUser) {
        updateDoc(doc(db, "users", state.currentUser.id), { lastSeen: serverTimestamp() }).catch(() => {});
      }
    }, 60 * 1000);
  }
}

function subscribeCoreData() {
  onSnapshot(collection(db, "users"), (snap) => {
    state.users = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    state.usersMap = new Map(state.users.map((u) => [u.id, u]));
    if (state.currentUser && state.usersMap.has(state.currentUser.id)) {
      const serverUser = state.usersMap.get(state.currentUser.id);
      state.currentUser = {
        ...serverUser,
        avatar: serverUser.avatar || serverUser.avatarUrl || state.currentUser.avatar || "",
        avatarUrl: serverUser.avatarUrl || serverUser.avatar || state.currentUser.avatarUrl || "",
      };
      cacheUserProfile(state.currentUser);
      renderUserUI();
    }
    renderFriends();
    renderChatRooms();
    renderPosts();
    if (state.activeChat) updateActiveChatHeader();
  });

  onSnapshot(query(collection(db, "posts"), orderBy("createdAt", "desc")), (snap) => {
    state.posts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderPosts();
  });

  onSnapshot(collection(db, "groups"), (snap) => {
    state.groups = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderChatRooms();
    if (state.activeChat?.type === "group") updateActiveChatHeader();
  });

  onSnapshot(collection(db, "channels"), (snap) => {
    state.channels = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderChatRooms();
    if (state.activeChat?.type === "channel") updateActiveChatHeader();
  });
}

function renderUserUI() {
  const me = state.currentUser;
  if (!me) return;

  $("sidebarUserCard").innerHTML = `
    ${avatarHtml(me, "avatar-sm")}
    <div class="sidebar-user-info">
      <div class="sidebar-nickname">${escapeHtml(me.nickname)}</div>
      <div class="sidebar-status">${escapeHtml(me.status || "В сети")}</div>
    </div>
  `;
  $("mobileUserMini").innerHTML = avatarHtml(me, "avatar-sm");
  setAvatarElement($("postAuthorAvatar"), me);
  setAvatarElement($("profileAvatar"), me);
  $("profileNickname").textContent = me.nickname;
  $("profileStatus").textContent = me.status || "";
  $("statusInput").value = me.status || "";
  $("profileDevBadge").classList.toggle("hidden", !me.isAdmin);
  $("profileOnlineRow").className = "online-status-row is-online";
  $("profileOnlineRow").innerHTML = `<span class="online-dot"></span><span>В сети</span>`;
}

async function saveCurrentUserAvatar(dataUrl) {
  const me = state.currentUser;
  if (!me || !dataUrl) return;
  if (estimateBase64Bytes(dataUrl) > MAX_AVATAR_BASE64_BYTES) {
    showToast("Размер аватарки превышает 500 КБ", "error");
    return;
  }

  setLoading(true);
  try {
    await updateDoc(doc(db, "users", me.id), {
      avatar: dataUrl,
      avatarUrl: dataUrl,
    });
    state.currentUser = {
      ...me,
      avatar: dataUrl,
      avatarUrl: dataUrl,
    };
    state.usersMap.set(me.id, {
      ...(state.usersMap.get(me.id) || {}),
      ...state.currentUser,
    });
    cacheUserProfile(state.currentUser);
    renderUserUI();
    renderFriends();
    renderChatRooms();
    renderPosts();
    if (state.activeChat) {
      updateActiveChatHeader();
      renderActiveMessages();
    }
    showToast("Аватарка обновлена", "success");
  } catch (err) {
    showToast("Ошибка сохранения аватарки: " + err.message, "error");
  } finally {
    setLoading(false);
  }
}

// ============================================================
// TABS
// ============================================================
function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll(".nav-item, .bottom-nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tab);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${tab}`);
  });
  if (tab !== "chats") {
    document.body.classList.remove("mobile-chat-open");
  }
  closeAllDropdowns();
}

// ============================================================
// FEED / POSTS
// ============================================================
function renderPosts() {
  const list = $("postsList");
  const me = state.currentUser;
  if (!me || !list) return;

  if (!state.posts.length) {
    list.innerHTML = `<div class="empty-state">Постов пока нет. Напишите первый!</div>`;
    return;
  }

  list.innerHTML = state.posts
    .map((p) => {
      const author = state.usersMap.get(p.authorId) || { nickname: p.authorName || "Пользователь", avatarColor: p.authorColor || "#3b82f6" };
      const likes = Array.isArray(p.likes) ? p.likes : [];
      const liked = likes.includes(me.id);
      const canDelete = p.authorId === me.id || me.isAdmin;
      const comments = Array.isArray(p.comments) ? p.comments : [];
      const imgSrc = p.imageUrl || p.mediaUrl || "";

      return `
        <article class="post-card" data-post-id="${escapeHtml(p.id)}">
          <div class="post-header">
            <div class="post-author">
              ${avatarHtml(author, "avatar-md")}
              <div class="post-author-meta">
                <div class="post-author-name-row">
                  <span class="post-author-name">${escapeHtml(author.nickname || p.authorName)}</span>
                  ${author.isAdmin ? `<span class="dev-badge">Разработчик</span>` : ""}
                </div>
                <div class="post-author-sub">${formatTime(p.createdAt)}</div>
              </div>
            </div>
          </div>

          ${imgSrc ? `<div class="post-media-wrap"><img src="${escapeHtml(imgSrc)}" alt="Фото поста" /></div>` : ""}

          ${p.text ? `<div class="post-caption"><span class="post-caption-author">${escapeHtml(author.nickname || p.authorName)}</span>${escapeHtml(p.text)}</div>` : ""}

          <div class="post-actions">
            <button type="button" class="action-btn ${liked ? "liked" : ""}" data-post-like="${escapeHtml(p.id)}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="${liked ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>
              </svg>
              <span>${likes.length}</span>
            </button>
            <button type="button" class="action-btn" data-post-repost="${escapeHtml(p.id)}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M17 2l4 4-4 4"></path>
                <path d="M3 11v-1a4 4 0 0 1 4-4h14"></path>
                <path d="M7 22l-4-4 4-4"></path>
                <path d="M21 13v1a4 4 0 0 1-4 4H3"></path>
              </svg>
              <span>Переслать</span>
            </button>
            ${
              canDelete
                ? `<button type="button" class="action-btn delete-btn" data-post-delete="${escapeHtml(p.id)}" title="Удалить пост">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <polyline points="3 6 5 6 21 6"></polyline>
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                    </svg>
                  </button>`
                : ""
            }
          </div>

          <div class="comments-section">
            ${
              comments.length
                ? `<div class="comments-list">${comments
                    .map(
                      (c) =>
                        `<div class="comment-item"><strong>${escapeHtml(c.authorName || "Пользователь")}:</strong> ${escapeHtml(c.text || "")}</div>`
                    )
                    .join("")}</div>`
                : ""
            }
            <form class="comment-form" data-comment-post="${escapeHtml(p.id)}">
              <input type="text" placeholder="Комментарий..." required />
              <button type="submit" class="comment-send-btn" aria-label="Отправить комментарий">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="22" y1="2" x2="11" y2="13"></line>
                  <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
                </svg>
              </button>
            </form>
          </div>
        </article>
      `;
    })
    .join("");

  list.querySelectorAll("[data-post-like]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.postLike;
      const post = state.posts.find((x) => x.id === id);
      if (!post) return;
      const likes = Array.isArray(post.likes) ? post.likes : [];
      await updateDoc(doc(db, "posts", id), {
        likes: likes.includes(me.id) ? arrayRemove(me.id) : arrayUnion(me.id),
      });
    });
  });

  list.querySelectorAll("[data-post-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Удалить этот пост?")) return;
      await deleteDoc(doc(db, "posts", btn.dataset.postDelete));
      showToast("Пост удалён", "success");
    });
  });

  list.querySelectorAll("[data-post-repost]").forEach((btn) => {
    btn.addEventListener("click", () => openRepostModal(btn.dataset.postRepost));
  });

  list.querySelectorAll("[data-comment-post]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = form.querySelector("input");
      const text = input.value.trim();
      if (!text) return;
      await updateDoc(doc(db, "posts", form.dataset.commentPost), {
        comments: arrayUnion({
          authorId: me.id,
          authorName: me.nickname,
          text,
          createdAt: Date.now(),
        }),
      });
      input.value = "";
    });
  });
}

async function handleCreatePost(e) {
  e.preventDefault();
  const me = state.currentUser;
  const text = $("postText").value.trim();
  if (!text && !state.postDraftImage) {
    showToast("Добавьте текст или фото", "error");
    return;
  }
  setLoading(true);
  try {
    await addDoc(collection(db, "posts"), {
      authorId: me.id,
      authorName: me.nickname,
      authorColor: me.avatarColor || "#3b82f6",
      text,
      imageUrl: state.postDraftImage || "",
      mediaUrl: state.postDraftImage || "",
      likes: [],
      comments: [],
      createdAt: serverTimestamp(),
    });
    $("postText").value = "";
    state.postDraftImage = null;
    $("postImagePreviewWrap").classList.add("hidden");
    showToast("Опубликовано", "success");
  } catch (err) {
    showToast("Ошибка публикации: " + err.message, "error");
  } finally {
    setLoading(false);
  }
}

// ============================================================
// FRIENDS / PEOPLE
// ============================================================
function renderFriends() {
  const grid = $("friendsGrid");
  const me = state.currentUser;
  if (!me || !grid) return;
  const others = state.users.filter((u) => u.id !== me.id);
  $("usersCountPill").textContent = others.length;

  if (!others.length) {
    grid.innerHTML = `<div class="empty-state">Пока никого нет</div>`;
    return;
  }

  grid.innerHTML = others
    .map((u) => {
      const online = isUserOnline(u);
      return `
        <div class="friend-card">
          <div class="friend-top">
            ${avatarHtml(u, "avatar-lg")}
            <div style="min-width:0;">
              <div class="post-author-name-row">
                <span class="post-author-name">${escapeHtml(u.nickname)}</span>
                ${u.isAdmin ? `<span class="dev-badge">Разработчик</span>` : ""}
              </div>
              <div class="online-status-row ${online ? "is-online" : ""}">
                <span class="online-dot"></span>
                <span>${escapeHtml(formatLastSeen(u))}</span>
              </div>
            </div>
          </div>
          <div class="subtitle">${escapeHtml(u.status || "")}</div>
          <button type="button" class="btn btn-secondary btn-sm" data-open-dm="${escapeHtml(u.id)}">Написать</button>
        </div>
      `;
    })
    .join("");

  grid.querySelectorAll("[data-open-dm]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchTab("chats");
      openChat("dm", btn.dataset.openDm);
    });
  });
}

// ============================================================
// CHAT ROOMS LIST
// ============================================================
function getMessagesCollectionRef(chat) {
  if (!chat || !state.currentUser) return null;
  if (chat.type === "dm") {
    const dmId = getDmId(state.currentUser.id, chat.id);
    return collection(db, "dms", dmId, "messages");
  }
  if (chat.type === "group") return collection(db, "groups", chat.id, "messages");
  if (chat.type === "channel") return collection(db, "channels", chat.id, "messages");
  return null;
}

function renderChatRooms() {
  const list = $("chatRoomsList");
  const me = state.currentUser;
  if (!me || !list) return;

  const q = state.chatSearch.trim().toLowerCase();
  const rooms = [];

  // Личные чаты (исключаем самого себя)
  state.users
    .filter((u) => u.id !== me.id)
    .forEach((u) => {
      rooms.push({
        type: "dm",
        id: u.id,
        name: u.nickname,
        sub: formatLastSeen(u),
        entity: u,
      });
    });

  // Группы
  state.groups.forEach((g) => {
    const members = Array.isArray(g.members) ? g.members : [];
    const banned = Array.isArray(g.bannedUsers) ? g.bannedUsers : [];
    if (banned.includes(me.id) && !me.isAdmin) return;
    if (members.includes(me.id) || g.creatorId === me.id || me.isAdmin) {
      rooms.push({
        type: "group",
        id: g.id,
        name: g.name || "Группа",
        sub: `${members.length} уч.`,
        entity: g,
      });
    }
  });

  // Каналы
  state.channels.forEach((c) => {
    const subs = Array.isArray(c.subscribers) ? c.subscribers : [];
    const banned = Array.isArray(c.bannedUsers) ? c.bannedUsers : [];
    if (banned.includes(me.id) && !me.isAdmin) return;
    if (c.type !== "private" || subs.includes(me.id) || c.creatorId === me.id || me.isAdmin) {
      rooms.push({
        type: "channel",
        id: c.id,
        name: c.name || "Канал",
        sub: `${subs.length} подп.`,
        entity: c,
      });
    }
  });

  const filtered = rooms.filter((r) => {
    if (state.chatFilter === "dm" && r.type !== "dm") return false;
    if (state.chatFilter === "groups" && r.type !== "group") return false;
    if (state.chatFilter === "channels" && r.type !== "channel") return false;
    if (q && !r.name.toLowerCase().includes(q)) return false;
    return true;
  });

  if (!filtered.length) {
    list.innerHTML = `<div class="empty-state">Чаты не найдены</div>`;
    return;
  }

  list.innerHTML = filtered
    .map((r) => {
      const active = state.activeChat?.type === r.type && state.activeChat?.id === r.id;
      return `
        <button type="button" class="room-item ${active ? "active" : ""}" data-room-type="${r.type}" data-room-id="${escapeHtml(r.id)}">
          ${avatarHtml(r.entity, "avatar-md")}
          <div class="room-meta">
            <div class="room-top-row">
              <span class="room-name">${escapeHtml(r.name)}</span>
            </div>
            <div class="room-sub">${escapeHtml(r.sub)}</div>
          </div>
        </button>
      `;
    })
    .join("");

  list.querySelectorAll(".room-item").forEach((btn) => {
    btn.addEventListener("click", () => openChat(btn.dataset.roomType, btn.dataset.roomId));
  });
}

function openChat(type, id) {
  if (!state.currentUser) return;
  if (type === "dm" && id === state.currentUser.id) return;

  cancelEditMessage();
  hideMsgContextMenu();
  state.activeChat = { type, id };
  $("chatEmptyPlaceholder").classList.add("hidden");
  $("chatActiveView").classList.remove("hidden");
  $("tab-chats").classList.add("chat-room-open");
  document.body.classList.add("mobile-chat-open");

  updateActiveChatHeader();
  renderChatRooms();

  if (state.messagesUnsub) state.messagesUnsub();
  const colRef = getMessagesCollectionRef(state.activeChat);
  if (!colRef) return;

  // Подписываемся напрямую без where/orderBy, сортируем в JS
  state.messagesUnsub = onSnapshot(colRef, (snap) => {
    const messages = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    messages.sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt));
    state.activeMessages = messages;
    renderActiveMessages();
  });
}

function updateActiveChatHeader() {
  const chat = state.activeChat;
  const me = state.currentUser;
  if (!chat || !me) return;

  const titleEl = $("activeChatTitle");
  const subEl = $("activeChatSub");
  const avatarEl = $("activeChatAvatar");
  const composer = $("chatComposer");
  const subBar = $("channelSubscriberBar");
  const oldBanner = $("chatBlockedBanner");
  if (oldBanner) oldBanner.remove();

  subEl.classList.remove("is-online");
  composer.classList.remove("hidden");
  subBar.classList.add("hidden");

  if (chat.type === "dm") {
    const peer = state.usersMap.get(chat.id);
    if (!peer) return;
    titleEl.textContent = peer.nickname;
    const online = isUserOnline(peer);
    subEl.textContent = formatLastSeen(peer);
    if (online) subEl.classList.add("is-online");
    setAvatarElement(avatarEl, peer);

    const peerBlockedMe = Array.isArray(peer.blacklist) && peer.blacklist.includes(me.id);
    const iBlockedPeer = Array.isArray(me.blacklist) && me.blacklist.includes(peer.id);
    if (peerBlockedMe || iBlockedPeer) {
      composer.classList.add("hidden");
      const banner = document.createElement("div");
      banner.id = "chatBlockedBanner";
      banner.className = "blocked-banner";
      banner.textContent = iBlockedPeer
        ? "Вы заблокировали этого пользователя. Разблокируйте его в информации о чате."
        : "Вы в чёрном списке у этого пользователя.";
      $("chatActiveView").appendChild(banner);
    }
    return;
  }

  if (chat.type === "group") {
    const g = state.groups.find((x) => x.id === chat.id);
    if (!g) return;
    titleEl.textContent = g.name || "Группа";
    subEl.textContent = `${(g.members || []).length} участников`;
    setAvatarElement(avatarEl, g);
    return;
  }

  if (chat.type === "channel") {
    const c = state.channels.find((x) => x.id === chat.id);
    if (!c) return;
    const subs = Array.isArray(c.subscribers) ? c.subscribers : [];
    titleEl.textContent = c.name || "Канал";
    subEl.textContent = `${subs.length} подписчиков`;
    setAvatarElement(avatarEl, c);

    const canPost = c.creatorId === me.id || me.isAdmin;
    if (!canPost) {
      composer.classList.add("hidden");
      subBar.classList.remove("hidden");
      const isSub = subs.includes(me.id);
      const subBtn = $("channelSubscribeBtn");
      subBtn.textContent = isSub ? "Отписаться" : "Подписаться";
      subBtn.className = isSub ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm";
      subBtn.onclick = async () => {
        await updateDoc(doc(db, "channels", c.id), {
          subscribers: isSub ? arrayRemove(me.id) : arrayUnion(me.id),
        });
      };
    }
  }
}

// ============================================================
// MESSAGES RENDER + CONTEXT MENU + EDIT / DELETE
// ============================================================
function canDeleteMessage(msg) {
  const me = state.currentUser;
  const chat = state.activeChat;
  if (!me || !chat || !msg) return false;
  if (msg.senderId === me.id || me.isAdmin) return true;
  if (chat.type === "group") {
    const g = state.groups.find((x) => x.id === chat.id);
    return g?.creatorId === me.id;
  }
  if (chat.type === "channel") {
    const c = state.channels.find((x) => x.id === chat.id);
    return c?.creatorId === me.id;
  }
  return false;
}

function renderActiveMessages() {
  const wrap = $("chatMessages");
  const me = state.currentUser;
  if (!me || !wrap) return;

  if (!state.activeMessages.length) {
    wrap.innerHTML = `<div class="empty-state">Сообщений пока нет</div>`;
    return;
  }

  wrap.innerHTML = state.activeMessages
    .map((m) => {
      const isMine = m.senderId === me.id;
      const sender = state.usersMap.get(m.senderId) || { nickname: m.senderName || "Пользователь", avatarColor: "#3b82f6" };
      const showMore = isMine || canDeleteMessage(m);
      const mediaSrc = m.mediaUrl || m.imageUrl || "";
      const audioSrc = m.audioUrl || "";
      const circleSrc = m.circleUrl || m.videoUrl || "";

      return `
        <div class="chat-msg ${isMine ? "mine" : "other"}" data-msg-id="${escapeHtml(m.id)}">
          ${!isMine ? avatarHtml(sender, "avatar-sm") : ""}
          <div class="chat-bubble" data-bubble-id="${escapeHtml(m.id)}">
            <div class="chat-sender-row">
              <span>${escapeHtml(sender.nickname || m.senderName)}</span>
              <span class="chat-time">${formatTime(m.createdAt)}${m.edited ? `<span class="chat-edited-tag">изменено</span>` : ""}</span>
            </div>
            ${m.text ? `<div class="chat-text">${escapeHtml(m.text)}</div>` : ""}
            ${mediaSrc ? `<img class="chat-media" src="${escapeHtml(mediaSrc)}" alt="Фото" />` : ""}
            ${audioSrc ? `<audio class="chat-audio" controls src="${escapeHtml(audioSrc)}"></audio>` : ""}
            ${circleSrc ? `<video class="chat-circle-video" controls playsinline src="${escapeHtml(circleSrc)}"></video>` : ""}
          </div>
          ${
            showMore
              ? `<button type="button" class="chat-msg-more-btn" data-more-id="${escapeHtml(m.id)}" aria-label="Действия с сообщением" title="Действия">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <circle cx="12" cy="5" r="2"></circle>
                    <circle cx="12" cy="12" r="2"></circle>
                    <circle cx="12" cy="19" r="2"></circle>
                  </svg>
                </button>`
              : ""
          }
        </div>
      `;
    })
    .join("");

  wrap.querySelectorAll("[data-more-id]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const msg = state.activeMessages.find((x) => x.id === btn.dataset.moreId);
      if (!msg) return;
      const rect = btn.getBoundingClientRect();
      openMsgContextMenu(msg, rect.left, rect.bottom + 4);
    });
  });

  wrap.querySelectorAll("[data-bubble-id]").forEach((bubble) => {
    bubble.addEventListener("contextmenu", (e) => {
      const msg = state.activeMessages.find((x) => x.id === bubble.dataset.bubbleId);
      if (!msg) return;
      e.preventDefault();
      openMsgContextMenu(msg, e.clientX, e.clientY);
    });

    let pressTimer = null;
    bubble.addEventListener("touchstart", (e) => {
      const touch = e.touches[0];
      pressTimer = setTimeout(() => {
        const msg = state.activeMessages.find((x) => x.id === bubble.dataset.bubbleId);
        if (msg) openMsgContextMenu(msg, touch.clientX, touch.clientY);
      }, 450);
    });
    bubble.addEventListener("touchend", () => clearTimeout(pressTimer));
    bubble.addEventListener("touchmove", () => clearTimeout(pressTimer));
  });

  wrap.scrollTop = wrap.scrollHeight;
}

function openMsgContextMenu(msg, x, y) {
  const me = state.currentUser;
  const canEdit = msg.senderId === me.id && Boolean(msg.text);
  const canDel = canDeleteMessage(msg);
  if (!canEdit && !canDel) return;

  state.contextMsg = msg;
  const menu = $("msgContextMenu");
  $("msgCtxEditBtn").classList.toggle("hidden", !canEdit);
  $("msgCtxDeleteBtn").classList.toggle("hidden", !canDel);

  menu.classList.remove("hidden");
  const mw = 180;
  const mh = 90;
  const left = Math.min(Math.max(8, x), window.innerWidth - mw - 8);
  const top = Math.min(Math.max(8, y), window.innerHeight - mh - 8);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function startEditMessage(msg) {
  state.editingMsg = { id: msg.id, text: msg.text || "" };
  $("chatEditBar").classList.remove("hidden");
  $("chatEditBarPreview").textContent = msg.text || "";
  $("chatInput").value = msg.text || "";
  $("chatInput").focus();
  updateComposerButtons();
  hideMsgContextMenu();
}

function cancelEditMessage() {
  state.editingMsg = null;
  $("chatEditBar")?.classList.add("hidden");
  if ($("chatInput")) $("chatInput").value = "";
  updateComposerButtons();
}

async function deleteMessage(msg) {
  if (!msg || !state.activeChat) return;
  hideMsgContextMenu();
  if (!confirm("Удалить это сообщение?")) return;
  const colRef = getMessagesCollectionRef(state.activeChat);
  await deleteDoc(doc(colRef, msg.id));
  showToast("Сообщение удалено", "success");
}

function updateComposerButtons() {
  const hasText = $("chatInput").value.trim().length > 0;
  $("chatSendBtn").classList.toggle("hidden", !hasText);
  $("chatMediaActions").classList.toggle("hidden", hasText);
}

async function handleChatSend(e) {
  e.preventDefault();
  if (!state.activeChat || !state.currentUser) return;
  const text = $("chatInput").value.trim();
  if (!text) return;

  const colRef = getMessagesCollectionRef(state.activeChat);
  if (!colRef) return;

  if (state.editingMsg) {
    await updateDoc(doc(colRef, state.editingMsg.id), {
      text,
      edited: true,
      editedAt: serverTimestamp(),
    });
    cancelEditMessage();
    showToast("Сообщение изменено", "success");
    return;
  }

  await addDoc(colRef, {
    senderId: state.currentUser.id,
    senderName: state.currentUser.nickname,
    text,
    mediaUrl: "",
    audioUrl: "",
    circleUrl: "",
    createdAt: serverTimestamp(),
  });
  $("chatInput").value = "";
  updateComposerButtons();
}

// ============================================================
// CHAT INFO / MANAGE MODAL (ЛС / КАНАЛ / ГРУППА)
// ============================================================
async function toggleUserBlacklist(targetId) {
  const me = state.currentUser;
  if (!me || !targetId || targetId === me.id) return;
  const iBlocked = Array.isArray(me.blacklist) && me.blacklist.includes(targetId);
  await updateDoc(doc(db, "users", me.id), {
    blacklist: iBlocked ? arrayRemove(targetId) : arrayUnion(targetId),
  });
  const nextList = iBlocked
    ? (me.blacklist || []).filter((id) => id !== targetId)
    : Array.from(new Set([...(me.blacklist || []), targetId]));
  state.currentUser = { ...me, blacklist: nextList };
  cacheUserProfile(state.currentUser);
  showToast(iBlocked ? "Пользователь разблокирован" : "Добавлен в чёрный список", "success");
}

function openChatInfoModal() {
  const chat = state.activeChat;
  const me = state.currentUser;
  if (!chat || !me) return;

  const body = $("chatInfoBody");
  const titleEl = $("chatInfoTitle");

  if (chat.type === "dm") {
    const peer = state.usersMap.get(chat.id);
    if (!peer) return;
    titleEl.textContent = "Профиль собеседника";
    const isSelf = peer.id === me.id;
    const iBlocked = Array.isArray(me.blacklist) && me.blacklist.includes(peer.id);
    body.innerHTML = `
      <div class="info-hero">
        ${avatarHtml(peer, "avatar-xxl")}
        <div class="info-hero-title">${escapeHtml(peer.nickname)}</div>
        <div class="info-hero-handle">@${escapeHtml(peer.username || peer.id)}</div>
        <div class="online-status-row ${isUserOnline(peer) ? "is-online" : ""}">
          <span class="online-dot"></span>
          <span>${escapeHtml(formatLastSeen(peer))}</span>
        </div>
        ${peer.status ? `<div class="info-hero-desc">${escapeHtml(peer.status)}</div>` : ""}
      </div>
      ${
        !isSelf
          ? `<button id="toggleBlacklistBtn" type="button" class="btn ${iBlocked ? "btn-secondary" : "btn-danger-outline"} btn-block">
              ${iBlocked ? "Разблокировать пользователя" : "Добавить в чёрный список"}
            </button>`
          : ""
      }
    `;
    $("toggleBlacklistBtn")?.addEventListener("click", async () => {
      await toggleUserBlacklist(peer.id);
      closeModal("chatInfoModal");
    });
    openModal("chatInfoModal");
    return;
  }

  if (chat.type === "channel") {
    const c = state.channels.find((x) => x.id === chat.id);
    if (!c) return;
    titleEl.textContent = "О канале";
    const subs = Array.isArray(c.subscribers) ? c.subscribers : [];
    const isSub = subs.includes(me.id);
    const isManager = c.creatorId === me.id || me.isAdmin;

    body.innerHTML = `
      <div class="info-hero">
        ${avatarHtml(c, "avatar-xxl")}
        <div class="info-hero-title">${escapeHtml(c.name || "Канал")}</div>
        <div class="info-hero-handle">${subs.length} подписчиков</div>
        ${c.description ? `<div class="info-hero-desc">${escapeHtml(c.description)}</div>` : ""}
      </div>
      <button id="infoChannelSubBtn" type="button" class="btn ${isSub ? "btn-secondary" : "btn-primary"} btn-block">
        ${isSub ? "Отписаться" : "Подписаться"}
      </button>
      ${
        isManager
          ? `
        <div class="info-section">
          <div class="info-section-title">Управление каналом</div>
          <form id="editChannelForm" class="modal-body-stack">
            <div class="form-group" style="margin:0;">
              <label>Название</label>
              <input id="editChannelName" type="text" value="${escapeHtml(c.name || "")}" required />
            </div>
            <div class="form-group" style="margin:0;">
              <label>Описание</label>
              <textarea id="editChannelDesc">${escapeHtml(c.description || "")}</textarea>
            </div>
            <div class="form-group" style="margin:0;">
              <label>Новая аватарка</label>
              <input id="editChannelAvatarFile" type="file" accept="image/*" />
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Сохранить изменения</button>
          </form>
        </div>
        <div class="info-section">
          <div class="info-section-title">Подписчики (${subs.length})</div>
          <div id="channelSubsList">
            ${
              subs.length
                ? subs
                    .map((uid) => {
                      const u = state.usersMap.get(uid) || { id: uid, nickname: uid };
                      const isOwner = uid === c.creatorId;
                      return `
                        <div class="member-row">
                          <div class="member-row-left">
                            ${avatarHtml(u, "avatar-sm")}
                            <span class="member-row-name">${escapeHtml(u.nickname)}</span>
                          </div>
                          ${
                            !isOwner && uid !== me.id
                              ? `<div class="member-row-actions">
                                  <button type="button" class="btn btn-secondary btn-sm" data-ch-kick="${escapeHtml(uid)}">Исключить</button>
                                  <button type="button" class="btn btn-danger-outline btn-sm" data-ch-ban="${escapeHtml(uid)}">Бан</button>
                                </div>`
                              : `<span class="subtitle">${isOwner ? "Создатель" : ""}</span>`
                          }
                        </div>
                      `;
                    })
                    .join("")
                : `<div class="subtitle">Подписчиков пока нет</div>`
            }
          </div>
        </div>
        <button id="deleteChannelBtn" type="button" class="btn btn-danger-outline btn-block">Удалить канал</button>
      `
          : ""
      }
    `;

    $("infoChannelSubBtn").addEventListener("click", async () => {
      await updateDoc(doc(db, "channels", c.id), {
        subscribers: isSub ? arrayRemove(me.id) : arrayUnion(me.id),
      });
      openChatInfoModal();
    });

    if (isManager) {
      $("editChannelForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const updates = {
          name: $("editChannelName").value.trim(),
          description: $("editChannelDesc").value.trim(),
        };
        const file = $("editChannelAvatarFile").files?.[0];
        if (file) {
          const compressed = await compressImageFile(file, 256, 0.82);
          updates.avatar = compressed;
          updates.avatarUrl = compressed;
        }
        await updateDoc(doc(db, "channels", c.id), updates);
        showToast("Канал обновлён", "success");
        openChatInfoModal();
      });

      body.querySelectorAll("[data-ch-kick]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await updateDoc(doc(db, "channels", c.id), { subscribers: arrayRemove(btn.dataset.chKick) });
          showToast("Пользователь исключён", "success");
          openChatInfoModal();
        });
      });

      body.querySelectorAll("[data-ch-ban]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const uid = btn.dataset.chBan;
          await updateDoc(doc(db, "channels", c.id), {
            subscribers: arrayRemove(uid),
            bannedUsers: arrayUnion(uid),
          });
          showToast("Пользователь добавлен в чёрный список канала", "success");
          openChatInfoModal();
        });
      });

      $("deleteChannelBtn").addEventListener("click", async () => {
        if (!confirm("Удалить канал навсегда?")) return;
        await deleteDoc(doc(db, "channels", c.id));
        closeModal("chatInfoModal");
        $("chatActiveView").classList.add("hidden");
        $("chatEmptyPlaceholder").classList.remove("hidden");
        state.activeChat = null;
        showToast("Канал удалён", "success");
      });
    }

    openModal("chatInfoModal");
    return;
  }

  if (chat.type === "group") {
    const g = state.groups.find((x) => x.id === chat.id);
    if (!g) return;
    titleEl.textContent = "О группе";
    const members = Array.isArray(g.members) ? g.members : [];
    const isManager = g.creatorId === me.id || me.isAdmin;
    const candidates = state.users.filter((u) => !members.includes(u.id));

    body.innerHTML = `
      <div class="info-hero">
        ${avatarHtml(g, "avatar-xxl")}
        <div class="info-hero-title">${escapeHtml(g.name || "Группа")}</div>
        <div class="info-hero-handle">${members.length} участников</div>
        ${g.description ? `<div class="info-hero-desc">${escapeHtml(g.description)}</div>` : ""}
      </div>
      ${
        isManager
          ? `
        <div class="info-section">
          <div class="info-section-title">Управление группой</div>
          <form id="editGroupForm" class="modal-body-stack">
            <div class="form-group" style="margin:0;">
              <label>Название</label>
              <input id="editGroupName" type="text" value="${escapeHtml(g.name || "")}" required />
            </div>
            <div class="form-group" style="margin:0;">
              <label>Описание</label>
              <textarea id="editGroupDesc">${escapeHtml(g.description || "")}</textarea>
            </div>
            <div class="form-group" style="margin:0;">
              <label>Новая аватарка</label>
              <input id="editGroupAvatarFile" type="file" accept="image/*" />
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Сохранить изменения</button>
          </form>
        </div>
        ${
          candidates.length
            ? `
          <div class="info-section">
            <div class="info-section-title">Добавить участника</div>
            ${candidates
              .map(
                (u) => `
              <div class="member-row">
                <div class="member-row-left">
                  ${avatarHtml(u, "avatar-sm")}
                  <span class="member-row-name">${escapeHtml(u.nickname)}</span>
                </div>
                <button type="button" class="btn btn-secondary btn-sm" data-gr-add="${escapeHtml(u.id)}">Добавить</button>
              </div>
            `
              )
              .join("")}
          </div>`
            : ""
        }
      `
          : ""
      }
      <div class="info-section">
        <div class="info-section-title">Участники (${members.length})</div>
        ${members
          .map((uid) => {
            const u = state.usersMap.get(uid) || { id: uid, nickname: uid };
            const isOwner = uid === g.creatorId;
            return `
              <div class="member-row">
                <div class="member-row-left">
                  ${avatarHtml(u, "avatar-sm")}
                  <span class="member-row-name">${escapeHtml(u.nickname)}</span>
                </div>
                ${
                  isManager && !isOwner && uid !== me.id
                    ? `<div class="member-row-actions">
                        <button type="button" class="btn btn-secondary btn-sm" data-gr-kick="${escapeHtml(uid)}">Исключить</button>
                        <button type="button" class="btn btn-danger-outline btn-sm" data-gr-ban="${escapeHtml(uid)}">Бан</button>
                      </div>`
                    : `<span class="subtitle">${isOwner ? "Создатель" : ""}</span>`
                }
              </div>
            `;
          })
          .join("")}
      </div>
    `;

    if (isManager) {
      $("editGroupForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const updates = {
          name: $("editGroupName").value.trim(),
          description: $("editGroupDesc").value.trim(),
        };
        const file = $("editGroupAvatarFile").files?.[0];
        if (file) {
          const compressed = await compressImageFile(file, 256, 0.82);
          updates.avatar = compressed;
          updates.avatarUrl = compressed;
        }
        await updateDoc(doc(db, "groups", g.id), updates);
        showToast("Группа обновлена", "success");
        openChatInfoModal();
      });

      body.querySelectorAll("[data-gr-add]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await updateDoc(doc(db, "groups", g.id), {
            members: arrayUnion(btn.dataset.grAdd),
            bannedUsers: arrayRemove(btn.dataset.grAdd),
          });
          showToast("Участник добавлен", "success");
          openChatInfoModal();
        });
      });

      body.querySelectorAll("[data-gr-kick]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await updateDoc(doc(db, "groups", g.id), { members: arrayRemove(btn.dataset.grKick) });
          showToast("Участник исключён", "success");
          openChatInfoModal();
        });
      });

      body.querySelectorAll("[data-gr-ban]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const uid = btn.dataset.grBan;
          await updateDoc(doc(db, "groups", g.id), {
            members: arrayRemove(uid),
            bannedUsers: arrayUnion(uid),
          });
          showToast("Участник забанен", "success");
          openChatInfoModal();
        });
      });
    }

    openModal("chatInfoModal");
  }
}

// ============================================================
// CREATE GROUP / CHANNEL / REPOST
// ============================================================
function fillUsersChecklist(containerId) {
  const me = state.currentUser;
  const el = $(containerId);
  const others = state.users.filter((u) => u.id !== me.id);
  el.innerHTML = others.length
    ? others
        .map(
          (u) => `
      <label class="checklist-item">
        <span>${escapeHtml(u.nickname)}</span>
        <input type="checkbox" value="${escapeHtml(u.id)}" />
      </label>`
        )
        .join("")
    : `<div class="subtitle" style="padding:6px;">Нет других пользователей</div>`;
}

function openRepostModal(postId) {
  const post = state.posts.find((x) => x.id === postId);
  if (!post) return;
  state.repostPostId = postId;
  $("repostPreview").textContent = post.text || "Фото-пост";
  const targets = $("repostTargets");
  const groupButtons = state.groups
    .filter((g) => (g.members || []).includes(state.currentUser.id) || g.creatorId === state.currentUser.id || state.currentUser.isAdmin)
    .map((g) => `<button type="button" class="btn btn-secondary btn-block" data-repost-group="${escapeHtml(g.id)}">Группа: ${escapeHtml(g.name || "Группа")}</button>`);

  targets.innerHTML = groupButtons.length
    ? groupButtons.join("")
    : `<div class="subtitle">Нет доступных групп для пересылки</div>`;

  targets.querySelectorAll("[data-repost-group]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const gid = btn.dataset.repostGroup;
      const imgSrc = post.imageUrl || post.mediaUrl || "";
      await addDoc(collection(db, "groups", gid, "messages"), {
        senderId: state.currentUser.id,
        senderName: state.currentUser.nickname,
        text: `Пересланный пост: ${post.text || ""}`,
        mediaUrl: imgSrc,
        imageUrl: imgSrc,
        audioUrl: "",
        circleUrl: "",
        createdAt: serverTimestamp(),
      });
      closeModal("repostModal");
      showToast("Пост переслан в группу", "success");
    });
  });
  openModal("repostModal");
}

// ============================================================
// VOICE & VIDEO CIRCLE RECORDING
// ============================================================
async function toggleVoiceRecord() {
  if (state.mediaRecorder && state.recordingType === "voice") {
    state.mediaRecorder.stop();
    return;
  }
  if (!state.activeChat) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    const rec = new MediaRecorder(stream);
    state.mediaRecorder = rec;
    state.mediaStream = stream;
    state.recordingType = "voice";
    $("chatVoiceBtn").classList.add("recording");

    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = async () => {
      clearTimeout(state.recordTimer);
      stream.getTracks().forEach((t) => t.stop());
      $("chatVoiceBtn").classList.remove("recording");
      state.mediaRecorder = null;
      const blob = new Blob(chunks, { type: "audio/webm" });
      const dataUrl = await blobToDataUrl(blob);
      const colRef = getMessagesCollectionRef(state.activeChat);
      if (colRef) {
        await addDoc(colRef, {
          senderId: state.currentUser.id,
          senderName: state.currentUser.nickname,
          text: "",
          mediaUrl: "",
          audioUrl: dataUrl,
          circleUrl: "",
          createdAt: serverTimestamp(),
        });
      }
    };
    rec.start();
    state.recordTimer = setTimeout(() => {
      if (rec.state === "recording") rec.stop();
    }, 15000);
  } catch (err) {
    showToast("Нет доступа к микрофону", "error");
  }
}

async function startCircleRecord() {
  if (!state.activeChat) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    const preview = $("circleRecordPreview");
    preview.srcObject = stream;
    preview.classList.remove("hidden");
    $("callModalTitle").textContent = "Запись кружка";
    $("callModalStatus").textContent = "Запись до 6 секунд...";
    openModal("callModal");

    const chunks = [];
    const rec = new MediaRecorder(stream);
    state.mediaRecorder = rec;
    state.mediaStream = stream;
    state.recordingType = "circle";

    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = async () => {
      clearTimeout(state.recordTimer);
      stream.getTracks().forEach((t) => t.stop());
      preview.classList.add("hidden");
      closeModal("callModal");
      state.mediaRecorder = null;
      const blob = new Blob(chunks, { type: "video/webm" });
      const dataUrl = await blobToDataUrl(blob);
      const colRef = getMessagesCollectionRef(state.activeChat);
      if (colRef) {
        await addDoc(colRef, {
          senderId: state.currentUser.id,
          senderName: state.currentUser.nickname,
          text: "",
          mediaUrl: "",
          audioUrl: "",
          circleUrl: dataUrl,
          videoUrl: dataUrl,
          createdAt: serverTimestamp(),
        });
      }
    };
    rec.start();
    state.recordTimer = setTimeout(() => {
      if (rec.state === "recording") rec.stop();
    }, 6000);
  } catch (err) {
    showToast("Нет доступа к камере", "error");
  }
}

// ============================================================
// EVENT LISTENERS
// ============================================================
document.addEventListener("DOMContentLoaded", () => {
  renderColorPicker("authColorPicker", state.authSelectedColor, (c) => {
    state.authSelectedColor = c;
    updateAuthPreview();
  });
  renderColorPicker("settingsColorPicker", state.settingsSelectedColor, (c) => {
    state.settingsSelectedColor = c;
  });

  $("authNickname").addEventListener("input", updateAuthPreview);
  $("authForm").addEventListener("submit", handleAuthSubmit);

  // Навигация
  document.querySelectorAll(".nav-item, .bottom-nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Выпадающее меню бренда
  const toggleBrandMenu = (ddId) => (e) => {
    e.stopPropagation();
    const dd = $(ddId);
    const wasHidden = dd.classList.contains("hidden");
    closeAllDropdowns();
    if (wasHidden) dd.classList.remove("hidden");
  };
  $("brandMenuBtn").addEventListener("click", toggleBrandMenu("brandDropdown"));
  $("mobileBrandMenuBtn").addEventListener("click", toggleBrandMenu("mobileBrandDropdown"));

  document.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.action;
      closeAllDropdowns();
      if (action === "create-group") {
        fillUsersChecklist("groupMembersChecklist");
        openModal("createGroupModal");
      } else if (action === "create-channel") {
        fillUsersChecklist("channelSubsChecklist");
        openModal("createChannelModal");
      } else if (action === "open-settings") {
        $("settingsStatusInput").value = state.currentUser?.status || "";
        state.settingsSelectedColor = state.currentUser?.avatarColor || AVATAR_COLORS[0];
        renderColorPicker("settingsColorPicker", state.settingsSelectedColor, (c) => {
          state.settingsSelectedColor = c;
        });
        openModal("settingsModal");
      } else if (action === "switch-account" || action === "logout") {
        logout();
      }
    });
  });

  document.addEventListener("click", () => closeAllDropdowns());

  // Модалки
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll(".modal-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => {
      if (e.target === bd) bd.classList.add("hidden");
    });
  });

  // Лента
  $("postImagePickBtn").addEventListener("click", () => $("postImageFile").click());
  $("postImageFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    state.postDraftImage = await compressImageFile(file, 960, 0.8);
    $("postImagePreview").src = state.postDraftImage;
    $("postImagePreviewWrap").classList.remove("hidden");
  });
  $("postImageRemoveBtn").addEventListener("click", () => {
    state.postDraftImage = null;
    $("postImageFile").value = "";
    $("postImagePreviewWrap").classList.add("hidden");
  });
  $("createPostForm").addEventListener("submit", handleCreatePost);

  // Чаты
  $("chatSearchInput").addEventListener("input", (e) => {
    state.chatSearch = e.target.value;
    renderChatRooms();
  });
  document.querySelectorAll("#chatFilters .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("#chatFilters .chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      state.chatFilter = chip.dataset.filter;
      renderChatRooms();
    });
  });
  $("chatBackBtn").addEventListener("click", () => {
    $("tab-chats").classList.remove("chat-room-open");
    document.body.classList.remove("mobile-chat-open");
  });
  $("chatHeaderTrigger").addEventListener("click", openChatInfoModal);
  $("chatInput").addEventListener("input", updateComposerButtons);
  $("chatComposer").addEventListener("submit", handleChatSend);
  $("chatEditCancelBtn").addEventListener("click", cancelEditMessage);

  $("chatAttachBtn").addEventListener("click", () => $("chatPhotoFile").click());
  $("chatPhotoFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.activeChat) return;
    const dataUrl = await compressImageFile(file, 800, 0.78);
    const colRef = getMessagesCollectionRef(state.activeChat);
    if (colRef) {
      await addDoc(colRef, {
        senderId: state.currentUser.id,
        senderName: state.currentUser.nickname,
        text: "",
        mediaUrl: dataUrl,
        imageUrl: dataUrl,
        audioUrl: "",
        circleUrl: "",
        createdAt: serverTimestamp(),
      });
    }
    e.target.value = "";
  });

  $("chatVoiceBtn").addEventListener("click", toggleVoiceRecord);
  $("chatCircleBtn").addEventListener("click", startCircleRecord);
  $("chatCallBtn").addEventListener("click", () => {
    $("callModalTitle").textContent = "Аудиозвонок";
    $("callModalStatus").textContent = "Вызов собеседника...";
    $("circleRecordPreview").classList.add("hidden");
    openModal("callModal");
  });
  $("callHangupBtn").addEventListener("click", () => {
    if (state.mediaRecorder && state.mediaRecorder.state === "recording") {
      state.mediaRecorder.stop();
    } else if (state.mediaStream) {
      state.mediaStream.getTracks().forEach((t) => t.stop());
    }
    closeModal("callModal");
  });

  // Контекстное меню сообщений
  $("msgCtxEditBtn").addEventListener("click", () => {
    if (state.contextMsg) startEditMessage(state.contextMsg);
  });
  $("msgCtxDeleteBtn").addEventListener("click", () => {
    if (state.contextMsg) deleteMessage(state.contextMsg);
  });

  // Создание группы
  $("groupAvatarFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    state.groupDraftAvatar = await compressImageFile(file, 256, 0.82);
    $("groupAvatarPreview").src = state.groupDraftAvatar;
    $("groupAvatarPreview").classList.remove("hidden");
  });
  $("createGroupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("groupNameInput").value.trim();
    const description = $("groupDescInput").value.trim();
    const checked = [...$("groupMembersChecklist").querySelectorAll("input:checked")].map((i) => i.value);
    const members = Array.from(new Set([state.currentUser.id, ...checked]));
    await addDoc(collection(db, "groups"), {
      name,
      description,
      avatar: state.groupDraftAvatar || "",
      avatarUrl: state.groupDraftAvatar || "",
      avatarColor: "#475569",
      creatorId: state.currentUser.id,
      members,
      bannedUsers: [],
      createdAt: serverTimestamp(),
    });
    state.groupDraftAvatar = null;
    $("createGroupForm").reset();
    $("groupAvatarPreview").classList.add("hidden");
    closeModal("createGroupModal");
    showToast("Группа создана", "success");
  });

  // Создание канала
  $("channelAvatarFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    state.channelDraftAvatar = await compressImageFile(file, 256, 0.82);
    $("channelAvatarPreview").src = state.channelDraftAvatar;
    $("channelAvatarPreview").classList.remove("hidden");
  });
  $("createChannelForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("channelNameInput").value.trim();
    const description = $("channelDescInput").value.trim();
    const type = document.querySelector('input[name="channelType"]:checked')?.value || "public";
    const checked = [...$("channelSubsChecklist").querySelectorAll("input:checked")].map((i) => i.value);
    const subscribers = Array.from(new Set([state.currentUser.id, ...checked]));
    await addDoc(collection(db, "channels"), {
      name,
      description,
      type,
      avatar: state.channelDraftAvatar || "",
      avatarUrl: state.channelDraftAvatar || "",
      avatarColor: "#3b82f6",
      creatorId: state.currentUser.id,
      subscribers,
      bannedUsers: [],
      createdAt: serverTimestamp(),
    });
    state.channelDraftAvatar = null;
    $("createChannelForm").reset();
    $("channelAvatarPreview").classList.add("hidden");
    closeModal("createChannelModal");
    showToast("Канал создан", "success");
  });

  // Профиль и настройки
  $("statusPresets").innerHTML = STATUS_PRESETS.map(
    (s) => `<button type="button" class="chip" data-preset="${escapeHtml(s)}">${escapeHtml(s)}</button>`
  ).join("");
  $("statusPresets").querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await updateDoc(doc(db, "users", state.currentUser.id), { status: btn.dataset.preset });
      showToast("Статус обновлён", "success");
    });
  });
  $("statusForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    await updateDoc(doc(db, "users", state.currentUser.id), { status: $("statusInput").value.trim() });
    showToast("Статус сохранён", "success");
  });
  $("profileAvatarBtn").addEventListener("click", () => $("profileAvatarFile").click());
  $("profileAvatar").addEventListener("click", () => $("profileAvatarFile").click());
  $("profileAvatarFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await compressImageFile(file, 256, 0.82);
    await saveCurrentUserAvatar(dataUrl);
    e.target.value = "";
  });
  $("settingsAvatarFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await compressImageFile(file, 256, 0.82);
    await saveCurrentUserAvatar(dataUrl);
    e.target.value = "";
  });
  $("profileLogoutBtn").addEventListener("click", logout);

  $("settingsForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    await updateDoc(doc(db, "users", state.currentUser.id), {
      status: $("settingsStatusInput").value.trim(),
      avatarColor: state.settingsSelectedColor,
    });
    closeModal("settingsModal");
    showToast("Настройки сохранены", "success");
  });

  restoreSession();
});