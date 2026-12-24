import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
  arrayUnion,
  arrayRemove,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDemoKeySiteC4747",
  authDomain: "site-c4747.firebaseapp.com",
  projectId: "site-c4747",
  storageBucket: "site-c4747.appspot.com",
  messagingSenderId: "000000000000",
  appId: "1:000000000000:web:sitec4747",
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

const COLORS = ["#3390ec", "#5865F2", "#7c3aed", "#ec4899", "#10b981", "#f59e0b", "#ef4444"];
const STATUS_PRESETS = ["На связи", "Занят", "Не беспокоить", "В пути", "Кожу код"];
const SESSION_KEY = "glodegram_v5_user_id";
const ONLINE_THRESHOLD_MS = 45000;

const state = {
  currentUser: null,
  users: [],
  posts: [],
  groups: [],
  channels: [],
  activeFilter: "all",
  chatSearch: "",
  activeRoom: { type: "global", id: "global" },
  hasSelectedRoom: false,
  lastRoomPreviews: {},
  roomMessages: [],
  roomUnsub: null,
  repostPostId: null,
  postImageDataUrl: "",
  expandedComments: {},
  groupAvatarDataUrl: "",
  channelAvatarDataUrl: "",
  selectedColor: COLORS[0],
  presenceTimer: null,
  voiceRecorder: null,
  voiceChunks: [],
  voiceTimer: null,
  circleRecorder: null,
  circleChunks: [],
  circleStream: null,
  circleTimer: null,
  callPc: null,
};

const $ = (id) => document.getElementById(id);

function showToast(msg, type = "info") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  $("toastContainer").appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

function setLoading(v) {
  $("loadingOverlay").classList.toggle("hidden", !v);
}

async function hashPassword(password) {
  const data = new TextEncoder().encode(password);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function isDeveloper(user) {
  if (!user) return false;
  return Boolean(user.isDev || user.role === "developer" || user.nickname?.toLowerCase() === "developer");
}

function getUserById(id) {
  return state.users.find((u) => u.id === id) || null;
}

function escapeHtml(s = "") {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function escapeAttr(s = "") {
  return escapeHtml(s);
}

function getDateFromTs(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === "function") return ts.toDate();
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatTime(ts) {
  const d = getDateFromTs(ts);
  if (!d) return "";
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

/* ===== РЕАЛЬНЫЙ ОНЛАЙН-СТАТУС ===== */
function isUserOnline(user) {
  if (!user || user.offline) return false;
  const lastSeenDate = getDateFromTs(user.lastSeen);
  if (!lastSeenDate) return false;
  return Date.now() - lastSeenDate.getTime() < ONLINE_THRESHOLD_MS;
}

function getOnlineStatusText(user) {
  if (isUserOnline(user)) return "В сети";
  const lastSeenTime = formatTime(user?.lastSeen);
  return lastSeenTime ? `Был(а) в ${lastSeenTime}` : "Не в сети";
}

function renderOnlineStatusHTML(user, extraClass = "") {
  const online = isUserOnline(user);
  return `
    <span class="online-status-row ${online ? "is-online" : ""} ${extraClass}">
      <span class="online-dot"></span>
      <span>${escapeHtml(getOnlineStatusText(user))}</span>
    </span>
  `;
}

async function touchPresence(offline = false) {
  if (!state.currentUser) return;
  try {
    const payload = offline
      ? { offline: true }
      : { offline: false, lastSeen: serverTimestamp() };
    await updateDoc(doc(db, "users", state.currentUser.id), payload);
  } catch (err) {
    console.error("Presence update error:", err);
  }
}

function startPresenceLoop() {
  stopPresenceLoop();
  if (!state.currentUser) return;
  if (!document.hidden) {
    touchPresence(false);
  }
  state.presenceTimer = setInterval(() => {
    if (state.currentUser && !document.hidden) {
      touchPresence(false);
    }
  }, 25000);
}

function stopPresenceLoop() {
  if (state.presenceTimer) {
    clearInterval(state.presenceTimer);
    state.presenceTimer = null;
  }
}

document.addEventListener("visibilitychange", () => {
  if (!state.currentUser) return;
  if (document.hidden) {
    touchPresence(true);
  } else {
    touchPresence(false);
  }
});

window.addEventListener("beforeunload", () => {
  if (!state.currentUser) return;
  updateDoc(doc(db, "users", state.currentUser.id), { offline: true }).catch(() => {});
});

setInterval(() => {
  if (!state.currentUser) return;
  renderFriends();
  syncAuthUI();
  if (state.hasSelectedRoom && state.activeRoom.type === "dm") {
    const peerId = state.activeRoom.id.split("__").find((x) => x !== state.currentUser.id);
    const peer = getUserById(peerId);
    if (peer) {
      const subEl = $("activeChatSub");
      subEl.textContent = getOnlineStatusText(peer);
      subEl.classList.toggle("is-online", isUserOnline(peer));
    }
  }
}, 10000);

function renderAvatarHTML(entity, sizeClass = "avatar-md") {
  const name = entity?.nickname || entity?.name || "?";
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  const color = entity?.color || "#3390ec";
  const avatarSrc = entity?.avatar || entity?.avatarUrl || "";
  if (avatarSrc) {
    return `<span class="avatar ${sizeClass}" style="background:${color}"><img src="${escapeAttr(avatarSrc)}" alt="${escapeAttr(name)}" /></span>`;
  }
  return `<span class="avatar ${sizeClass}" style="background:${color}">${escapeHtml(initial)}</span>`;
}

function compressImageFile(file, maxSize = 256, quality = 0.82) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve("");
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let w = img.width;
        let h = img.height;
        if (w > h && w > maxSize) {
          h = Math.round((h * maxSize) / w);
          w = maxSize;
        } else if (h >= w && h > maxSize) {
          w = Math.round((w * maxSize) / h);
          h = maxSize;
        }
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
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

function renderMediaHTML(url, mediaClass = "post-media-wrap") {
  if (!url) return "";
  const clean = escapeAttr(url.trim());
  if (/\.mp4(\?|$)|\.webm(\?|$)|\.mov(\?|$)/i.test(clean)) {
    return `<div class="${mediaClass}"><video src="${clean}" controls playsinline></video></div>`;
  }
  return `<div class="${mediaClass}"><img src="${clean}" alt="Медиа" loading="lazy" /></div>`;
}

function formatMessagePreview(m) {
  if (!m) return "Нет сообщений";
  if (m.circleUrl) return "⭕ Видеокружок";
  if (m.audioUrl) return "🎤 Голосовое сообщение";
  if (m.mediaUrl) return "📷 Фото";
  return m.text || "Сообщение";
}

function syncComposerButtons() {
  const hasText = Boolean($("chatInput").value.trim());
  $("chatMediaActions").classList.toggle("hidden", hasText);
  $("chatSendBtn").classList.toggle("hidden", !hasText);
}

function setMobileChatOpen(open) {
  const panel = $("tab-chats");
  const isMobile = window.innerWidth <= 820;
  panel.classList.toggle("chat-room-open", isMobile && open && state.hasSelectedRoom);
  document.body.classList.toggle("mobile-chat-open", isMobile && open && state.hasSelectedRoom);
}

window.addEventListener("resize", () => setMobileChatOpen(state.hasSelectedRoom));

/* ===== ЦВЕТОВЫЕ ПАЛИТРЫ ===== */
function renderColorPickers() {
  const build = (containerId, onPick) => {
    const el = $(containerId);
    el.innerHTML = "";
    COLORS.forEach((c) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `color-swatch ${state.selectedColor === c ? "active" : ""}`;
      b.style.background = c;
      b.onclick = () => {
        state.selectedColor = c;
        onPick(c);
        renderColorPickers();
      };
      el.appendChild(b);
    });
  };
  build("authColorPicker", () => updateAuthPreview());
  build("settingsColorPicker", () => {});
}

function updateAuthPreview() {
  const nick = $("authNickname").value.trim() || "G";
  const prev = $("authAvatarPreview");
  prev.textContent = nick.charAt(0).toUpperCase();
  prev.style.background = state.selectedColor;
}

/* ===== АВТОРИЗАЦИЯ ===== */
$("authNickname").addEventListener("input", updateAuthPreview);

$("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nickname = $("authNickname").value.trim();
  const password = $("authPassword").value;
  if (!nickname || password.length < 4) return;

  setLoading(true);
  $("authError").classList.add("hidden");
  try {
    const userId = encodeURIComponent(nickname.toLowerCase());
    const passHash = await hashPassword(password);
    const ref = doc(db, "users", userId);
    const existing = state.users.find((u) => u.id === userId);

    if (existing) {
      if (existing.passHash && existing.passHash !== passHash) {
        $("authError").textContent = "Неверный пароль для этого никнейма.";
        $("authError").classList.remove("hidden");
        setLoading(false);
        return;
      }
      await updateDoc(ref, {
        color: state.selectedColor,
        offline: false,
        lastSeen: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        nickname,
        passHash,
        color: state.selectedColor,
        status: "",
        offline: false,
        lastSeen: serverTimestamp(),
        createdAt: serverTimestamp(),
      });
    }

    localStorage.setItem(SESSION_KEY, userId);
    showToast(`Добро пожаловать, ${nickname}!`, "success");
  } catch (err) {
    console.error(err);
    showToast("Ошибка авторизации", "error");
  } finally {
    setLoading(false);
  }
});

/* ===== ВЫПАДАЮЩЕЕ МЕНЮ GLODEGRAM ▾ ===== */
function closeAllDropdowns() {
  $("brandDropdown").classList.add("hidden");
  $("mobileBrandDropdown").classList.add("hidden");
  $("brandMenuBtn").setAttribute("aria-expanded", "false");
  $("mobileBrandMenuBtn").setAttribute("aria-expanded", "false");
}

function toggleDropdown(btnId, menuId) {
  const menu = $(menuId);
  const willOpen = menu.classList.contains("hidden");
  closeAllDropdowns();
  if (willOpen) {
    menu.classList.remove("hidden");
    $(btnId).setAttribute("aria-expanded", "true");
  }
}

$("brandMenuBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  toggleDropdown("brandMenuBtn", "brandDropdown");
});

$("mobileBrandMenuBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  toggleDropdown("mobileBrandMenuBtn", "mobileBrandDropdown");
});

document.addEventListener("click", (e) => {
  if (!e.target.closest(".brand-menu-wrap")) closeAllDropdowns();
  if (e.target.classList.contains("modal-backdrop")) e.target.classList.add("hidden");
});

document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", () => $(btn.dataset.closeModal).classList.add("hidden"));
});

document.querySelectorAll(".dropdown-item[data-action]").forEach((item) => {
  item.addEventListener("click", () => {
    closeAllDropdowns();
    const action = item.dataset.action;
    if (action === "create-group") openCreateGroupModal();
    if (action === "create-channel") openCreateChannelModal();
    if (action === "open-settings") openSettingsModal();
    if (action === "switch-account") {
      touchPresence(true);
      stopPresenceLoop();
      localStorage.removeItem(SESSION_KEY);
      state.currentUser = null;
      syncAuthUI();
      $("authNickname").value = "";
      $("authPassword").value = "";
      $("authNickname").focus();
    }
    if (action === "logout") logoutUser();
  });
});

async function logoutUser() {
  await touchPresence(true);
  stopPresenceLoop();
  localStorage.removeItem(SESSION_KEY);
  state.currentUser = null;
  state.hasSelectedRoom = false;
  setMobileChatOpen(false);
  syncAuthUI();
  showToast("Вы вышли из аккаунта");
}

$("profileLogoutBtn").addEventListener("click", logoutUser);

/* ===== НАВИГАЦИЯ ===== */
function switchTab(tab) {
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tab}`));
  document.querySelectorAll(".nav-item, .bottom-nav-item").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  touchPresence(false);
  if (tab === "chats") {
    renderChatRooms();
    $("chatEmptyPlaceholder").classList.toggle("hidden", state.hasSelectedRoom);
    $("chatActiveView").classList.toggle("hidden", !state.hasSelectedRoom);
    if (state.hasSelectedRoom) subscribeActiveRoom();
  } else {
    document.body.classList.remove("mobile-chat-open");
  }
}

document.querySelectorAll(".nav-item, .bottom-nav-item").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

/* ===== НАСТРОЙКИ И ПРОФИЛЬ ===== */
function openSettingsModal() {
  if (!state.currentUser) return;
  $("settingsStatusInput").value = state.currentUser.status || "";
  state.selectedColor = state.currentUser.color || COLORS[0];
  renderColorPickers();
  $("settingsModal").classList.remove("hidden");
}

$("settingsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.currentUser) return;
  await updateDoc(doc(db, "users", state.currentUser.id), {
    status: $("settingsStatusInput").value.trim(),
    color: state.selectedColor,
    offline: false,
    lastSeen: serverTimestamp(),
  });
  $("settingsModal").classList.add("hidden");
  showToast("Настройки сохранены", "success");
});

function renderStatusPresets() {
  const wrap = $("statusPresets");
  wrap.innerHTML = "";
  STATUS_PRESETS.forEach((st) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = st;
    b.onclick = async () => {
      if (!state.currentUser) return;
      await updateDoc(doc(db, "users", state.currentUser.id), {
        status: st,
        offline: false,
        lastSeen: serverTimestamp(),
      });
      showToast("Статус обновлён", "success");
    };
    wrap.appendChild(b);
  });
}

$("statusForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.currentUser) return;
  const status = $("statusInput").value.trim();
  if (!status) return;
  await updateDoc(doc(db, "users", state.currentUser.id), {
    status,
    offline: false,
    lastSeen: serverTimestamp(),
  });
  $("statusInput").value = "";
  showToast("Статус сохранён", "success");
});

/* Смена аватарки прямо в Профиле */
async function handleProfileAvatarChange(file) {
  if (!file || !state.currentUser) return;
  setLoading(true);
  try {
    const avatarDataUrl = await compressImageFile(file, 256, 0.82);
    await updateDoc(doc(db, "users", state.currentUser.id), {
      avatar: avatarDataUrl,
      offline: false,
      lastSeen: serverTimestamp(),
    });
    state.currentUser = { ...state.currentUser, avatar: avatarDataUrl };
    syncAuthUI();
    renderPosts();
    renderFriends();
    renderChatRooms();
    renderRoomMessages();
    showToast("Аватарка обновлена", "success");
  } catch (err) {
    console.error(err);
    showToast("Не удалось обновить аватарку", "error");
  } finally {
    setLoading(false);
    $("profileAvatarFile").value = "";
  }
}

$("profileAvatarBtn").addEventListener("click", () => $("profileAvatarFile").click());
$("profileAvatar").addEventListener("click", () => $("profileAvatarFile").click());
$("profileAvatarFile").addEventListener("change", (e) => handleProfileAvatarChange(e.target.files?.[0]));

/* ===== ЛЕНТА И РЕПОСТЫ ===== */
function clearPostDraftImage() {
  state.postImageDataUrl = "";
  $("postImageFile").value = "";
  $("postImagePreview").src = "";
  $("postImagePreviewWrap").classList.add("hidden");
}

$("postImagePickBtn").addEventListener("click", () => $("postImageFile").click());
$("postImageRemoveBtn").addEventListener("click", clearPostDraftImage);

$("postImageFile").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  setLoading(true);
  try {
    state.postImageDataUrl = await compressImageFile(file, 800, 0.82);
    $("postImagePreview").src = state.postImageDataUrl;
    $("postImagePreviewWrap").classList.remove("hidden");
  } finally {
    setLoading(false);
  }
});

$("createPostForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.currentUser) return;
  const text = $("postText").value.trim();
  const imageUrl = state.postImageDataUrl || "";
  if (!text && !imageUrl) return;

  await addDoc(collection(db, "posts"), {
    authorId: state.currentUser.id,
    text,
    imageUrl,
    likes: [],
    comments: [],
    createdAt: serverTimestamp(),
  });
  touchPresence(false);
  $("postText").value = "";
  clearPostDraftImage();
  showToast("Пост опубликован", "success");
});

function renderPosts() {
  const list = $("postsList");
  if (!state.posts.length) {
    list.innerHTML = `<div class="empty-state">Пока нет постов. Напишите первый!</div>`;
    return;
  }

  list.innerHTML = state.posts.map((post) => {
    const author = getUserById(post.authorId) || { nickname: "Участник", color: "#3390ec" };
    const handle = `@${(author.nickname || "user").toLowerCase().replace(/\s+/g, "_")}`;
    const liked = state.currentUser && (post.likes || []).includes(state.currentUser.id);
    const canDelete = state.currentUser && (post.authorId === state.currentUser.id || isDeveloper(state.currentUser));
    const allComments = post.comments || [];
    const isExpanded = Boolean(state.expandedComments[post.id]);
    const visibleComments = isExpanded ? allComments : allComments.slice(-2);

    const repostHtml = post.repostFrom
      ? `<div class="repost-box">↗️ Репост из <strong>${escapeHtml(post.repostFrom.sourceName || "канала")}</strong>: ${escapeHtml(post.repostFrom.text || "")}</div>`
      : "";

    const commentsHtml = visibleComments.map((c) => {
      const cAuthor = getUserById(c.authorId) || { nickname: "Участник" };
      return `<div class="comment-item"><strong>${escapeHtml(cAuthor.nickname)}</strong>${isDeveloper(cAuthor) ? ' <span class="dev-badge">👑</span>' : ''}: ${escapeHtml(c.text)}</div>`;
    }).join("");

    const toggleLabel = allComments.length > 2
      ? (isExpanded ? "Свернуть комментарии" : `Показать все комментарии (${allComments.length})`)
      : "";

    return `
      <article class="post-card" data-post-id="${escapeAttr(post.id)}">
        <div class="post-header">
          <div class="post-author">
            ${renderAvatarHTML(author, "avatar-md")}
            <div class="post-author-meta">
              <div class="post-author-name-row">
                <span class="post-author-name">${escapeHtml(author.nickname)}</span>
                <span class="post-author-handle">${escapeHtml(handle)}</span>
                ${isDeveloper(author) ? '<span class="dev-badge">👑 Разработчик</span>' : ""}
              </div>
              <div class="post-author-sub">${formatTime(post.createdAt)}</div>
            </div>
          </div>
        </div>
        ${repostHtml}
        ${renderMediaHTML(post.imageUrl)}
        <div class="post-actions">
          <button type="button" class="action-btn ${liked ? "liked" : ""}" data-post-like="${escapeAttr(post.id)}">❤️ ${(post.likes || []).length}</button>
          <button type="button" class="action-btn" data-post-comment-toggle="${escapeAttr(post.id)}">💬 ${allComments.length}</button>
          <button type="button" class="action-btn" data-post-repost="${escapeAttr(post.id)}">↗️ Репост</button>
          ${canDelete ? `<button type="button" class="action-btn delete-btn" data-post-delete="${escapeAttr(post.id)}">Удалить</button>` : ""}
        </div>
        ${post.text ? `<div class="post-caption"><span class="post-caption-author">${escapeHtml(author.nickname)}</span>${escapeHtml(post.text)}</div>` : ""}
        <div class="comments-section">
          ${toggleLabel ? `<div class="comments-toggle-row"><button type="button" class="comments-toggle-btn" data-post-comments-expand="${escapeAttr(post.id)}">${escapeHtml(toggleLabel)}</button></div>` : ""}
          ${commentsHtml ? `<div class="comments-list">${commentsHtml}</div>` : ""}
          <form class="comment-form ${isExpanded ? "" : "hidden"}" data-post-comment-form="${escapeAttr(post.id)}">
            <input type="text" placeholder="Комментарий..." required />
            <button type="submit" class="comment-send-btn" title="Отправить" aria-label="Отправить">➤</button>
          </form>
        </div>
      </article>
    `;
  }).join("");
}

$("postsList").addEventListener("click", async (e) => {
  if (!state.currentUser) return;
  const likeId = e.target.closest("[data-post-like]")?.dataset.postLike;
  const commentToggleId = e.target.closest("[data-post-comment-toggle]")?.dataset.postCommentToggle;
  const expandId = e.target.closest("[data-post-comments-expand]")?.dataset.postCommentsExpand;
  const repostId = e.target.closest("[data-post-repost]")?.dataset.postRepost;
  const delId = e.target.closest("[data-post-delete]")?.dataset.postDelete;

  if (likeId) {
    const post = state.posts.find((p) => p.id === likeId);
    if (!post) return;
    const has = (post.likes || []).includes(state.currentUser.id);
    await updateDoc(doc(db, "posts", likeId), {
      likes: has ? arrayRemove(state.currentUser.id) : arrayUnion(state.currentUser.id),
    });
  } else if (commentToggleId) {
    state.expandedComments[commentToggleId] = !state.expandedComments[commentToggleId];
    renderPosts();
    const form = $("postsList").querySelector(`[data-post-comment-form="${commentToggleId}"]`);
    if (form && !form.classList.contains("hidden")) {
      form.querySelector("input")?.focus();
    }
  } else if (expandId) {
    state.expandedComments[expandId] = !state.expandedComments[expandId];
    renderPosts();
  } else if (repostId) {
    openRepostModal(repostId, "post");
  } else if (delId) {
    await deleteDoc(doc(db, "posts", delId));
    showToast("Пост удалён");
  }
});

$("postsList").addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-post-comment-form]");
  if (!form || !state.currentUser) return;
  e.preventDefault();
  const input = form.querySelector("input");
  const text = input.value.trim();
  if (!text) return;
  const post = state.posts.find((p) => p.id === form.dataset.postCommentForm);
  if (!post) return;

  await updateDoc(doc(db, "posts", post.id), {
    comments: [...(post.comments || []), { authorId: state.currentUser.id, text, createdAt: Date.now() }],
  });
  touchPresence(false);
  input.value = "";
});

function openRepostModal(itemId, sourceKind) {
  state.repostPostId = { itemId, sourceKind };
  let sourceObj = null;
  if (sourceKind === "post") {
    sourceObj = state.posts.find((p) => p.id === itemId);
  } else if (sourceKind === "channel_msg") {
    sourceObj = state.roomMessages.find((m) => m.id === itemId);
  }
  if (!sourceObj) return;

  $("repostPreview").innerHTML = `<strong>${escapeHtml(sourceObj.text || "Медиа-пост")}</strong>`;

  const myGroups = state.groups.filter((g) => (g.members || []).includes(state.currentUser.id) || isDeveloper(state.currentUser));
  const myOwnedChannels = state.channels.filter((c) => c.creatorId === state.currentUser.id || isDeveloper(state.currentUser));

  const targets = [
    { label: "📰 В общую ленту", type: "feed", id: "feed" },
    ...myGroups.map((g) => ({ label: `👥 Группа: ${g.name}`, type: "group", id: g.id })),
    ...myOwnedChannels.map((c) => ({ label: `📢 Мой канал: ${c.name}`, type: "channel", id: c.id })),
  ];

  $("repostTargets").innerHTML = targets.map((t, i) => `
    <button type="button" class="btn btn-secondary btn-block" data-repost-target="${i}">${escapeHtml(t.label)}</button>
  `).join("");

  $("repostTargets").querySelectorAll("[data-repost-target]").forEach((btn) => {
    btn.onclick = async () => {
      const target = targets[Number(btn.dataset.repostTarget)];
      const sourceChannel = state.activeRoom.type === "channel" ? state.channels.find((c) => c.id === state.activeRoom.id) : null;
      const sourceName = sourceChannel ? sourceChannel.name : "Лента";

      if (target.type === "feed") {
        await addDoc(collection(db, "posts"), {
          authorId: state.currentUser.id,
          text: sourceObj.text || "",
          imageUrl: sourceObj.imageUrl || sourceObj.mediaUrl || "",
          likes: [],
          comments: [],
          repostFrom: { sourceName, text: sourceObj.text || "" },
          createdAt: serverTimestamp(),
        });
      } else if (target.type === "group") {
        await addDoc(collection(db, "groups", target.id, "messages"), {
          senderId: state.currentUser.id,
          text: `↗️ Репост из ${sourceName}: ${sourceObj.text || ""}`,
          mediaUrl: sourceObj.imageUrl || sourceObj.mediaUrl || "",
          createdAt: serverTimestamp(),
        });
      } else if (target.type === "channel") {
        await addDoc(collection(db, "channels", target.id, "messages"), {
          senderId: state.currentUser.id,
          text: sourceObj.text || "",
          mediaUrl: sourceObj.imageUrl || sourceObj.mediaUrl || "",
          repostFrom: sourceName,
          likes: [],
          comments: [],
          createdAt: serverTimestamp(),
        });
      }

      $("repostModal").classList.add("hidden");
      showToast("Переслано!", "success");
    };
  });

  $("repostModal").classList.remove("hidden");
}

/* ===== ГРУППЫ ===== */
function buildChecklist(containerId, selectedIds = []) {
  const box = $(containerId);
  box.innerHTML = state.users
    .filter((u) => u.id !== state.currentUser?.id)
    .map((u) => `
      <label class="checklist-item">
        <span style="display:flex;align-items:center;gap:8px;">
          ${renderAvatarHTML(u, "avatar-sm")}
          <span>${escapeHtml(u.nickname)}</span>
        </span>
        <input type="checkbox" value="${escapeAttr(u.id)}" ${selectedIds.includes(u.id) ? "checked" : ""} />
      </label>
    `).join("") || `<div class="empty-state">Других пользователей пока нет</div>`;
}

function openCreateGroupModal() {
  state.groupAvatarDataUrl = "";
  $("groupNameInput").value = "";
  $("groupAvatarFile").value = "";
  $("groupAvatarPreview").classList.add("hidden");
  buildChecklist("groupMembersChecklist");
  $("createGroupModal").classList.remove("hidden");
}

$("groupAvatarFile").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  state.groupAvatarDataUrl = await compressImageFile(file, 256, 0.82);
  $("groupAvatarPreview").src = state.groupAvatarDataUrl;
  $("groupAvatarPreview").classList.remove("hidden");
});

$("createGroupForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.currentUser) return;
  const name = $("groupNameInput").value.trim();
  if (!name) return;

  const checked = Array.from($("groupMembersChecklist").querySelectorAll("input:checked")).map((i) => i.value);
  const members = Array.from(new Set([state.currentUser.id, ...checked]));

  const docRef = await addDoc(collection(db, "groups"), {
    name,
    avatar: state.groupAvatarDataUrl || "",
    creatorId: state.currentUser.id,
    members,
    createdAt: serverTimestamp(),
  });

  $("createGroupModal").classList.add("hidden");
  state.activeFilter = "groups";
  state.activeRoom = { type: "group", id: docRef.id };
  state.hasSelectedRoom = true;
  switchTab("chats");
  setMobileChatOpen(true);
  showToast("Группа создана", "success");
});

function openManageGroupModal(group) {
  if (!group || !state.currentUser) return;
  const canManage = group.creatorId === state.currentUser.id || isDeveloper(state.currentUser);
  $("manageGroupTitle").textContent = `👥 ${group.name}`;

  const memberRows = (group.members || []).map((uid) => {
    const u = getUserById(uid) || { id: uid, nickname: uid };
    const isCreator = uid === group.creatorId;
    return `
      <div class="checklist-item">
        <span style="display:flex;align-items:center;gap:8px;">
          ${renderAvatarHTML(u, "avatar-sm")}
          <span>${escapeHtml(u.nickname)} ${isCreator ? "· создатель" : ""}</span>
        </span>
        ${canManage && !isCreator ? `<button type="button" class="btn btn-danger-outline btn-sm" data-kick-uid="${escapeAttr(uid)}">Исключить</button>` : ""}
      </div>
    `;
  }).join("");

  const nonMembers = state.users.filter((u) => !(group.members || []).includes(u.id));
  const addOptions = nonMembers.map((u) => `
    <div class="checklist-item">
      <span>${escapeHtml(u.nickname)}</span>
      <button type="button" class="btn btn-secondary btn-sm" data-add-uid="${escapeAttr(u.id)}">Добавить</button>
    </div>
  `).join("");

  $("manageGroupBody").innerHTML = `
    <div class="form-group">
      <label>Участники (${(group.members || []).length})</label>
      <div class="checklist-box">${memberRows}</div>
    </div>
    ${canManage && nonMembers.length ? `
      <div class="form-group">
        <label>Добавить участника</label>
        <div class="checklist-box">${addOptions}</div>
      </div>
    ` : ""}
    <div class="modal-footer">
      ${canManage
        ? `<button type="button" id="deleteGroupBtn" class="btn btn-danger-outline">Удалить группу</button>`
        : `<button type="button" id="leaveGroupBtn" class="btn btn-danger-outline">Выйти из группы</button>`}
    </div>
  `;

  $("manageGroupBody").querySelectorAll("[data-kick-uid]").forEach((btn) => {
    btn.onclick = async () => {
      await updateDoc(doc(db, "groups", group.id), { members: arrayRemove(btn.dataset.kickUid) });
      showToast("Участник исключён");
    };
  });

  $("manageGroupBody").querySelectorAll("[data-add-uid]").forEach((btn) => {
    btn.onclick = async () => {
      await updateDoc(doc(db, "groups", group.id), { members: arrayUnion(btn.dataset.addUid) });
      showToast("Участник добавлен", "success");
    };
  });

  $("deleteGroupBtn")?.addEventListener("click", async () => {
    await deleteDoc(doc(db, "groups", group.id));
    $("manageGroupModal").classList.add("hidden");
    state.hasSelectedRoom = false;
    setMobileChatOpen(false);
    $("chatEmptyPlaceholder").classList.remove("hidden");
    $("chatActiveView").classList.add("hidden");
    renderChatRooms();
    showToast("Группа удалена");
  });

  $("leaveGroupBtn")?.addEventListener("click", async () => {
    await updateDoc(doc(db, "groups", group.id), { members: arrayRemove(state.currentUser.id) });
    $("manageGroupModal").classList.add("hidden");
    state.hasSelectedRoom = false;
    setMobileChatOpen(false);
    $("chatEmptyPlaceholder").classList.remove("hidden");
    $("chatActiveView").classList.add("hidden");
    renderChatRooms();
    showToast("Вы вышли из группы");
  });

  $("manageGroupModal").classList.remove("hidden");
}

/* ===== КАНАЛЫ ===== */
function openCreateChannelModal() {
  state.channelAvatarDataUrl = "";
  $("channelNameInput").value = "";
  $("channelDescInput").value = "";
  $("channelAvatarFile").value = "";
  $("channelAvatarPreview").classList.add("hidden");
  buildChecklist("channelSubsChecklist");
  $("createChannelModal").classList.remove("hidden");
}

$("channelAvatarFile").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  state.channelAvatarDataUrl = await compressImageFile(file, 256, 0.82);
  $("channelAvatarPreview").src = state.channelAvatarDataUrl;
  $("channelAvatarPreview").classList.remove("hidden");
});

$("createChannelForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.currentUser) return;
  const name = $("channelNameInput").value.trim();
  if (!name) return;

  const isPublic = document.querySelector('input[name="channelType"]:checked')?.value === "public";
  const checked = Array.from($("channelSubsChecklist").querySelectorAll("input:checked")).map((i) => i.value);
  const subscribers = Array.from(new Set([state.currentUser.id, ...checked]));

  const docRef = await addDoc(collection(db, "channels"), {
    name,
    description: $("channelDescInput").value.trim(),
    avatar: state.channelAvatarDataUrl || "",
    creatorId: state.currentUser.id,
    isPublic,
    subscribers,
    createdAt: serverTimestamp(),
  });

  $("createChannelModal").classList.add("hidden");
  state.activeFilter = "channels";
  state.activeRoom = { type: "channel", id: docRef.id };
  state.hasSelectedRoom = true;
  switchTab("chats");
  setMobileChatOpen(true);
  showToast("Канал создан", "success");
});

function canPublishInChannel(channel) {
  if (!channel || !state.currentUser) return false;
  return channel.creatorId === state.currentUser.id || isDeveloper(state.currentUser);
}

/* ===== ЧАТЫ, ПОИСК, ФИЛЬТРЫ, ГС, КРУЖКИ, ЗВОНОК ===== */
$("chatSearchInput").addEventListener("input", (e) => {
  state.chatSearch = e.target.value.trim().toLowerCase();
  renderChatRooms();
});

$("chatFilters").addEventListener("click", (e) => {
  const chip = e.target.closest("[data-filter]");
  if (!chip) return;
  state.activeFilter = chip.dataset.filter;
  document.querySelectorAll("#chatFilters .chip").forEach((c) => c.classList.toggle("active", c === chip));
  renderChatRooms();
});

$("chatInput").addEventListener("input", syncComposerButtons);

$("chatBackBtn").addEventListener("click", () => {
  state.hasSelectedRoom = false;
  setMobileChatOpen(false);
  $("chatEmptyPlaceholder").classList.remove("hidden");
  $("chatActiveView").classList.add("hidden");
  renderChatRooms();
});

$("chatAttachBtn").addEventListener("click", () => $("chatPhotoFile").click());

$("chatPhotoFile").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  setLoading(true);
  try {
    const compressedUrl = await compressImageFile(file, 600, 0.8);
    await sendChatMessage({ mediaUrl: compressedUrl });
    showToast("Фото отправлено", "success");
  } finally {
    setLoading(false);
    e.target.value = "";
  }
});

$("chatVoiceBtn").addEventListener("click", async () => {
  if (state.voiceRecorder && state.voiceRecorder.state === "recording") {
    state.voiceRecorder.stop();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.voiceChunks = [];
    const recorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
    state.voiceRecorder = recorder;
    $("chatVoiceBtn").classList.add("recording");

    recorder.ondataavailable = (ev) => ev.data.size && state.voiceChunks.push(ev.data);
    recorder.onstop = async () => {
      clearTimeout(state.voiceTimer);
      $("chatVoiceBtn").classList.remove("recording");
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(state.voiceChunks, { type: "audio/webm" });
      if (blob.size > 0) {
        const audioUrl = await blobToDataUrl(blob);
        await sendChatMessage({ audioUrl });
      }
    };

    recorder.start();
    state.voiceTimer = setTimeout(() => recorder.state === "recording" && recorder.stop(), 15000);
    showToast("Запись ГС (до 15 сек) — нажмите ещё раз для отправки");
  } catch {
    showToast("Нет доступа к микрофону", "error");
  }
});

$("chatCircleBtn").addEventListener("click", async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: 200, height: 200 },
      audio: true,
    });
    state.circleStream = stream;
    state.circleChunks = [];

    const preview = $("circleRecordPreview");
    preview.srcObject = stream;
    preview.classList.remove("hidden");
    $("callModalTitle").textContent = "⭕ Запись видеокружка (до 6 сек)";
    $("callModalStatus").textContent = "Идёт запись...";
    $("callModal").classList.remove("hidden");

    const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
    state.circleRecorder = recorder;
    recorder.ondataavailable = (ev) => ev.data.size && state.circleChunks.push(ev.data);
    recorder.onstop = async () => {
      clearTimeout(state.circleTimer);
      stream.getTracks().forEach((t) => t.stop());
      preview.srcObject = null;
      preview.classList.add("hidden");
      $("callModal").classList.add("hidden");
      const blob = new Blob(state.circleChunks, { type: "video/webm" });
      if (blob.size > 0) {
        const circleUrl = await blobToDataUrl(blob);
        await sendChatMessage({ circleUrl });
      }
    };

    recorder.start();
    state.circleTimer = setTimeout(() => recorder.state === "recording" && recorder.stop(), 6000);
  } catch {
    showToast("Нет доступа к камере", "error");
  }
});

$("chatCallBtn").addEventListener("click", async () => {
  $("circleRecordPreview").classList.add("hidden");
  $("callModalTitle").textContent = `📞 ${$("activeChatTitle").textContent}`;
  $("callModalStatus").textContent = "Инициализация WebRTC аудиовызова...";
  $("callModal").classList.remove("hidden");

  try {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    state.callPc = pc;
    const localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
    await pc.createOffer();
    $("callModalStatus").textContent = "Линия готова (ожидание собеседника)";
  } catch {
    $("callModalStatus").textContent = "Уведомление о вызове отправлено в чат";
    await sendChatMessage({ text: "📞 Пропущенный / исходящий аудиозвонок" });
  }
});

$("callHangupBtn").addEventListener("click", () => {
  if (state.circleRecorder?.state === "recording") state.circleRecorder.stop();
  state.circleStream?.getTracks().forEach((t) => t.stop());
  state.callPc?.close();
  state.callPc = null;
  $("callModal").classList.add("hidden");
});

function getDmId(uidA, uidB) {
  return [uidA, uidB].sort().join("__");
}

function renderChatRooms() {
  if (!state.currentUser) return;
  let rooms = [];

  if (state.activeFilter === "all" || state.activeFilter === "global") {
    rooms.push({ type: "global", id: "global", name: "Общий чат", fallbackSub: "Все участники", entity: { nickname: "Общий чат", color: "#3390ec" } });
  }

  if (state.activeFilter === "all" || state.activeFilter === "dm") {
    state.users
      .filter((u) => u.id !== state.currentUser.id)
      .forEach((u) => {
        rooms.push({ type: "dm", id: getDmId(state.currentUser.id, u.id), name: u.nickname, fallbackSub: getOnlineStatusText(u), entity: u });
      });
  }

  if (state.activeFilter === "all" || state.activeFilter === "groups") {
    state.groups
      .filter((g) => (g.members || []).includes(state.currentUser.id) || isDeveloper(state.currentUser))
      .forEach((g) => {
        rooms.push({ type: "group", id: g.id, name: g.name, fallbackSub: `Группа · ${(g.members || []).length} уч.`, entity: { name: g.name, avatar: g.avatar, color: "#7c3aed" } });
      });
  }

  if (state.activeFilter === "all" || state.activeFilter === "channels") {
    state.channels
      .filter((c) => c.isPublic || (c.subscribers || []).includes(state.currentUser.id) || c.creatorId === state.currentUser.id || isDeveloper(state.currentUser))
      .forEach((c) => {
        const subCount = (c.subscribers || []).length;
        rooms.push({ type: "channel", id: c.id, name: c.name, fallbackSub: `${c.isPublic ? "Публичный" : "Частный"} · ${subCount} подп.`, entity: { name: c.name, avatar: c.avatar, color: "#ec4899" } });
      });
  }

  if (state.chatSearch) {
    rooms = rooms.filter((r) => r.name.toLowerCase().includes(state.chatSearch));
  }

  $("chatRoomsList").innerHTML = rooms.map((r) => {
    const key = `${r.type}:${r.id}`;
    const preview = state.lastRoomPreviews[key];
    const active = state.hasSelectedRoom && state.activeRoom.type === r.type && state.activeRoom.id === r.id;
    return `
      <button type="button" class="room-item ${active ? "active" : ""}" data-room-type="${r.type}" data-room-id="${escapeAttr(r.id)}">
        ${renderAvatarHTML(r.entity, "avatar-md")}
        <div class="room-meta">
          <div class="room-top-row">
            <span class="room-name">${escapeHtml(r.name)}</span>
            <span class="room-time">${escapeHtml(preview?.time || "")}</span>
          </div>
          <div class="room-sub">${escapeHtml(preview?.text || r.fallbackSub)}</div>
        </div>
      </button>
    `;
  }).join("") || `<div class="empty-state">Чаты не найдены</div>`;

  $("chatRoomsList").querySelectorAll(".room-item").forEach((btn) => {
    btn.onclick = () => {
      state.activeRoom = { type: btn.dataset.roomType, id: btn.dataset.roomId };
      state.hasSelectedRoom = true;
      renderChatRooms();
      subscribeActiveRoom();
      setMobileChatOpen(true);
    };
  });
}

function getRoomCollectionRef() {
  const { type, id } = state.activeRoom;
  if (type === "global") return collection(db, "global_messages");
  if (type === "dm") return collection(db, "dms", id, "messages");
  if (type === "group") return collection(db, "groups", id, "messages");
  if (type === "channel") return collection(db, "channels", id, "messages");
  return collection(db, "global_messages");
}

function subscribeActiveRoom() {
  if (state.roomUnsub) {
    state.roomUnsub();
    state.roomUnsub = null;
  }

  $("chatEmptyPlaceholder").classList.toggle("hidden", state.hasSelectedRoom);
  $("chatActiveView").classList.toggle("hidden", !state.hasSelectedRoom);
  if (!state.hasSelectedRoom) return;

  const { type, id } = state.activeRoom;
  const titleEl = $("activeChatTitle");
  const subEl = $("activeChatSub");
  const metaEl = $("activeChatHeaderMeta");
  const avatarEl = $("activeChatAvatar");
  const actionsEl = $("activeChatActions");
  metaEl.classList.remove("clickable-title");
  subEl.classList.remove("is-online");
  metaEl.onclick = null;
  actionsEl.innerHTML = "";

  let showComposer = true;
  let channel = null;

  if (type === "global") {
    avatarEl.outerHTML = `<div id="activeChatAvatar">${renderAvatarHTML({ nickname: "О", color: "#3390ec" }, "avatar-md")}</div>`;
    titleEl.textContent = "Общий чат";
    subEl.textContent = `${state.users.length} участников`;
  } else if (type === "dm") {
    const peerId = id.split("__").find((x) => x !== state.currentUser?.id);
    const peer = getUserById(peerId);
    avatarEl.outerHTML = `<div id="activeChatAvatar">${renderAvatarHTML(peer || { nickname: "?", color: "#3390ec" }, "avatar-md")}</div>`;
    titleEl.textContent = peer ? peer.nickname : "Личный чат";
    subEl.textContent = peer ? getOnlineStatusText(peer) : "Не в сети";
    subEl.classList.toggle("is-online", Boolean(peer && isUserOnline(peer)));
  } else if (type === "group") {
    const group = state.groups.find((g) => g.id === id);
    avatarEl.outerHTML = `<div id="activeChatAvatar">${renderAvatarHTML({ name: group?.name || "Г", avatar: group?.avatar, color: "#7c3aed" }, "avatar-md")}</div>`;
    titleEl.textContent = group?.name || "Группа";
    subEl.textContent = `${(group?.members || []).length} участников`;
    metaEl.classList.add("clickable-title");
    metaEl.onclick = () => group && openManageGroupModal(group);
    actionsEl.innerHTML = group ? `<button type="button" class="btn btn-secondary btn-sm" id="manageGroupBtn">Инфо</button>` : "";
    $("manageGroupBtn")?.addEventListener("click", () => openManageGroupModal(group));
  } else if (type === "channel") {
    channel = state.channels.find((c) => c.id === id);
    avatarEl.outerHTML = `<div id="activeChatAvatar">${renderAvatarHTML({ name: channel?.name || "К", avatar: channel?.avatar, color: "#ec4899" }, "avatar-md")}</div>`;
    titleEl.textContent = channel?.name || "Канал";
    subEl.textContent = `${(channel?.subscribers || []).length} подписчиков`;
    const isCreator = canPublishInChannel(channel);
    const isSub = state.currentUser && (channel?.subscribers || []).includes(state.currentUser.id);
    showComposer = isCreator;
    $("channelSubscriberBar").classList.toggle("hidden", isCreator);
    if (!isCreator && channel) {
      $("channelSubscribeBtn").textContent = isSub ? "Отписаться" : "Подписаться";
      $("channelSubscribeBtn").onclick = async () => {
        const ref = doc(db, "channels", channel.id);
        await updateDoc(ref, {
          subscribers: isSub ? arrayRemove(state.currentUser.id) : arrayUnion(state.currentUser.id),
        });
        showToast(isSub ? "Вы отписались" : "Вы подписались", "success");
      };
    }
  }

  if (type !== "channel") {
    $("channelSubscriberBar").classList.add("hidden");
  }
  $("chatComposer").classList.toggle("hidden", !showComposer);
  syncComposerButtons();

  const q = query(getRoomCollectionRef(), orderBy("createdAt", "asc"));
  state.roomUnsub = onSnapshot(q, (snap) => {
    state.roomMessages = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const last = state.roomMessages[state.roomMessages.length - 1];
    state.lastRoomPreviews[`${type}:${id}`] = {
      text: formatMessagePreview(last),
      time: last ? formatTime(last.createdAt) : "",
    };
    renderChatRooms();
    renderRoomMessages();
  });
}

function renderRoomMessages() {
  const box = $("chatMessages");
  const { type, id } = state.activeRoom;

  if (!state.roomMessages.length) {
    box.innerHTML = `<div class="empty-state">Сообщений пока нет</div>`;
    return;
  }

  if (type === "channel") {
    const channel = state.channels.find((c) => c.id === id);
    box.innerHTML = state.roomMessages.map((m) => {
      const sender = getUserById(m.senderId) || { nickname: "Канал", color: "#ec4899" };
      const liked = state.currentUser && (m.likes || []).includes(state.currentUser.id);
      const commentsHtml = (m.comments || []).map((c) => {
        const cu = getUserById(c.authorId) || { nickname: "Участник" };
        return `<div class="comment-item"><strong>${escapeHtml(cu.nickname)}</strong>: ${escapeHtml(c.text)}</div>`;
      }).join("");

      return `
        <article class="channel-post-card">
          <div class="chat-sender-row">
            ${renderAvatarHTML(sender, "avatar-sm")}
            <span>${escapeHtml(sender.nickname)}</span>
            ${isDeveloper(sender) ? '<span class="dev-badge">👑 Разработчик</span>' : ""}
            <span class="chat-time">${formatTime(m.createdAt)}</span>
          </div>
          ${m.repostFrom ? `<div class="repost-box">↗️ Репост из ${escapeHtml(m.repostFrom)}</div>` : ""}
          ${m.text ? `<div class="post-text">${escapeHtml(m.text)}</div>` : ""}
          ${renderMediaHTML(m.mediaUrl)}
          ${m.audioUrl ? `<audio class="chat-audio" src="${escapeAttr(m.audioUrl)}" controls></audio>` : ""}
          ${m.circleUrl ? `<video class="chat-circle-video" src="${escapeAttr(m.circleUrl)}" autoplay loop muted playsinline></video>` : ""}
          <div class="post-actions">
            <button type="button" class="action-btn ${liked ? "liked" : ""}" data-ch-like="${escapeAttr(m.id)}">❤️ ${(m.likes || []).length}</button>
            <button type="button" class="action-btn" data-ch-repost="${escapeAttr(m.id)}">Переслать ↗️</button>
          </div>
          <div class="comments-section">
            <div class="comments-list">${commentsHtml}</div>
            <form class="comment-form" data-ch-comment="${escapeAttr(m.id)}">
              <input type="text" placeholder="Комментарий к посту канала..." required />
              <button type="submit" class="btn btn-secondary btn-sm">Отправить</button>
            </form>
          </div>
        </article>
      `;
    }).join("");

    box.querySelectorAll("[data-ch-like]").forEach((btn) => {
      btn.onclick = async () => {
        if (!state.currentUser || !channel) return;
        const msg = state.roomMessages.find((x) => x.id === btn.dataset.chLike);
        if (!msg) return;
        const has = (msg.likes || []).includes(state.currentUser.id);
        await updateDoc(doc(db, "channels", channel.id, "messages", msg.id), {
          likes: has ? arrayRemove(state.currentUser.id) : arrayUnion(state.currentUser.id),
        });
      };
    });

    box.querySelectorAll("[data-ch-repost]").forEach((btn) => {
      btn.onclick = () => openRepostModal(btn.dataset.chRepost, "channel_msg");
    });

    box.querySelectorAll("[data-ch-comment]").forEach((form) => {
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (!state.currentUser || !channel) return;
        const input = form.querySelector("input");
        const text = input.value.trim();
        if (!text) return;
        const msg = state.roomMessages.find((x) => x.id === form.dataset.chComment);
        if (!msg) return;
        await updateDoc(doc(db, "channels", channel.id, "messages", msg.id), {
          comments: [...(msg.comments || []), { authorId: state.currentUser.id, text, createdAt: Date.now() }],
        });
        input.value = "";
      };
    });
    return;
  }

  box.innerHTML = state.roomMessages.map((m) => {
    const mine = m.senderId === state.currentUser?.id;
    const sender = getUserById(m.senderId) || { nickname: "Участник", color: "#3390ec" };
    return `
      <div class="chat-msg ${mine ? "mine" : "other"}">
        ${renderAvatarHTML(sender, "avatar-sm")}
        <div class="chat-bubble">
          <div class="chat-sender-row">
            <span>${escapeHtml(sender.nickname)}</span>
            ${isDeveloper(sender) ? '<span class="dev-badge">👑</span>' : ""}
            <span class="chat-time">${formatTime(m.createdAt)}</span>
          </div>
          ${m.text ? `<div class="chat-text">${escapeHtml(m.text)}</div>` : ""}
          ${m.mediaUrl ? `<img class="chat-media" src="${escapeAttr(m.mediaUrl)}" alt="Фото" loading="lazy" />` : ""}
          ${m.audioUrl ? `<audio class="chat-audio" src="${escapeAttr(m.audioUrl)}" controls></audio>` : ""}
          ${m.circleUrl ? `<video class="chat-circle-video" src="${escapeAttr(m.circleUrl)}" autoplay loop muted playsinline></video>` : ""}
        </div>
      </div>
    `;
  }).join("");
  box.scrollTop = box.scrollHeight;
}

async function sendChatMessage({ text = "", mediaUrl = "", audioUrl = "", circleUrl = "" }) {
  if (!state.currentUser) return;
  if (!text && !mediaUrl && !audioUrl && !circleUrl) return;
  await addDoc(getRoomCollectionRef(), {
    senderId: state.currentUser.id,
    text,
    mediaUrl,
    audioUrl,
    circleUrl,
    likes: [],
    comments: [],
    createdAt: serverTimestamp(),
  });
  touchPresence(false);
}

$("chatComposer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("chatInput").value.trim();
  if (!text) return;
  $("chatInput").value = "";
  syncComposerButtons();
  await sendChatMessage({ text });
});

/* ===== ЛЮДИ ===== */
function renderFriends() {
  const others = state.users.filter((u) => u.id !== state.currentUser?.id);
  $("usersCountPill").textContent = String(state.users.length);
  $("friendsGrid").innerHTML = others.map((u) => `
    <div class="friend-card">
      <div class="friend-top">
        ${renderAvatarHTML(u, "avatar-lg")}
        <div class="sidebar-user-info">
          <div class="sidebar-nickname">${escapeHtml(u.nickname)} ${isDeveloper(u) ? '<span class="dev-badge">👑</span>' : ""}</div>
          ${renderOnlineStatusHTML(u)}
          <div class="sidebar-status">${escapeHtml(u.status || "")}</div>
        </div>
      </div>
      <button type="button" class="btn btn-secondary btn-sm" data-dm-peer="${escapeAttr(u.id)}">Написать в ЛС</button>
    </div>
  `).join("") || `<div class="empty-state">Пока нет других участников</div>`;

  $("friendsGrid").querySelectorAll("[data-dm-peer]").forEach((btn) => {
    btn.onclick = () => {
      state.activeFilter = "dm";
      state.activeRoom = { type: "dm", id: getDmId(state.currentUser.id, btn.dataset.dmPeer) };
      state.hasSelectedRoom = true;
      switchTab("chats");
      setMobileChatOpen(true);
    };
  });
}

/* ===== СИНХРОНИЗАЦИЯ UI ===== */
function syncAuthUI() {
  const loggedIn = Boolean(state.currentUser);
  $("authScreen").classList.toggle("hidden", loggedIn);
  $("appShell").classList.toggle("hidden", !loggedIn);
  $("bottomNav").classList.toggle("hidden", !loggedIn);

  if (!loggedIn) {
    stopPresenceLoop();
    return;
  }

  const u = state.currentUser;
  $("sidebarUserCard").innerHTML = `
    ${renderAvatarHTML(u, "avatar-md")}
    <div class="sidebar-user-info">
      <div class="sidebar-nickname">${escapeHtml(u.nickname)} ${isDeveloper(u) ? '<span class="dev-badge">👑</span>' : ""}</div>
      <div class="sidebar-status">${escapeHtml(getOnlineStatusText(u))}</div>
    </div>
  `;
  $("mobileUserMini").innerHTML = renderAvatarHTML(u, "avatar-sm");
  $("postAuthorAvatar").outerHTML = `<div id="postAuthorAvatar">${renderAvatarHTML(u, "avatar-md")}</div>`;

  const profAv = $("profileAvatar");
  profAv.className = "avatar avatar-xxl profile-avatar-clickable";
  profAv.style.background = u.color || "#3390ec";
  if (u.avatar) {
    profAv.innerHTML = `<img src="${escapeAttr(u.avatar)}" alt="${escapeAttr(u.nickname)}" />`;
  } else {
    profAv.textContent = (u.nickname || "?").trim().charAt(0).toUpperCase();
  }

  $("profileNickname").textContent = u.nickname;
  $("profileDevBadge").classList.toggle("hidden", !isDeveloper(u));
  $("profileOnlineRow").innerHTML = renderOnlineStatusHTML(u);
  $("profileStatus").textContent = u.status || "";
}

function startListeners() {
  onSnapshot(collection(db, "users"), (snap) => {
    state.users = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const savedId = localStorage.getItem(SESSION_KEY);
    const prevId = state.currentUser?.id;
    state.currentUser = state.users.find((u) => u.id === savedId) || null;
    if (state.currentUser && state.currentUser.id !== prevId) {
      startPresenceLoop();
    }
    syncAuthUI();
    renderFriends();
    renderChatRooms();
    renderPosts();
    if (state.hasSelectedRoom && state.activeRoom.type === "dm") {
      subscribeActiveRoom();
    }
  });

  onSnapshot(query(collection(db, "posts"), orderBy("createdAt", "desc")), (snap) => {
    state.posts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderPosts();
  });

  onSnapshot(query(collection(db, "groups"), orderBy("createdAt", "desc")), (snap) => {
    state.groups = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderChatRooms();
    if (state.hasSelectedRoom && state.activeRoom.type === "group") subscribeActiveRoom();
  });

  onSnapshot(query(collection(db, "channels"), orderBy("createdAt", "desc")), (snap) => {
    state.channels = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderChatRooms();
    if (state.hasSelectedRoom && state.activeRoom.type === "channel") subscribeActiveRoom();
  });
}

renderColorPickers();
renderStatusPresets();
updateAuthPreview();
syncComposerButtons();
startListeners();