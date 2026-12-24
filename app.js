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

const COLORS = ["#5865F2", "#7c3aed", "#ec4899", "#10b981", "#f59e0b", "#06b6d4", "#ef4444"];
const STATUS_PRESETS = ["В сети", "На связи", "Кожу код", "Не беспокоить", "В пути"];
const SESSION_KEY = "glodegram_v5_user_id";

const state = {
  currentUser: null,
  users: [],
  posts: [],
  groups: [],
  channels: [],
  globalMessages: [],
  activeFilter: "all",
  activeRoom: { type: "global", id: "global" },
  roomMessages: [],
  roomUnsub: null,
  repostPostId: null,
  groupAvatarDataUrl: "",
  channelAvatarDataUrl: "",
  selectedColor: COLORS[0],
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

function renderAvatarHTML(entity, sizeClass = "avatar-md") {
  const name = entity?.nickname || entity?.name || "?";
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  const color = entity?.color || "#5865F2";
  const avatarSrc = entity?.avatar || entity?.avatarUrl || "";
  if (avatarSrc) {
    return `<span class="avatar ${sizeClass}" style="background:${color}"><img src="${escapeAttr(avatarSrc)}" alt="${escapeAttr(name)}" /></span>`;
  }
  return `<span class="avatar ${sizeClass}" style="background:${color}">${escapeHtml(initial)}</span>`;
}

function escapeHtml(s = "") {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function escapeAttr(s = "") {
  return escapeHtml(s);
}

function formatTime(ts) {
  const d = ts?.toDate ? ts.toDate() : ts ? new Date(ts) : new Date();
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

/* Сжатие аватарки через <canvas> */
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
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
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
      await updateDoc(ref, { color: state.selectedColor, lastSeen: serverTimestamp() });
    } else {
      await setDoc(ref, {
        nickname,
        passHash,
        color: state.selectedColor,
        status: "В сети",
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

function logoutUser() {
  localStorage.removeItem(SESSION_KEY);
  state.currentUser = null;
  syncAuthUI();
  showToast("Вы вышли из аккаунта");
}

$("profileLogoutBtn").addEventListener("click", logoutUser);

/* ===== НАВИГАЦИЯ ПО ВКЛАДКАМ ===== */
function switchTab(tab) {
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tab}`));
  document.querySelectorAll(".nav-item, .bottom-nav-item").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  if (tab === "chats") subscribeActiveRoom();
}

document.querySelectorAll(".nav-item, .bottom-nav-item").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

/* ===== НАСТРОЙКИ ===== */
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
    status: $("settingsStatusInput").value.trim() || "В сети",
    color: state.selectedColor,
  });
  $("settingsModal").classList.add("hidden");
  showToast("Настройки сохранены", "success");
});

/* ===== ПРОФИЛЬ ===== */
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
      await updateDoc(doc(db, "users", state.currentUser.id), { status: st });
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
  await updateDoc(doc(db, "users", state.currentUser.id), { status });
  $("statusInput").value = "";
  showToast("Статус сохранён", "success");
});

/* ===== ЛЕНТА И РЕПОСТЫ ===== */
$("createPostForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.currentUser) return;
  const text = $("postText").value.trim();
  const imageUrl = $("postImageUrl").value.trim();
  if (!text && !imageUrl) return;

  await addDoc(collection(db, "posts"), {
    authorId: state.currentUser.id,
    text,
    imageUrl,
    likes: [],
    comments: [],
    createdAt: serverTimestamp(),
  });
  $("postText").value = "";
  $("postImageUrl").value = "";
  showToast("Пост опубликован", "success");
});

function renderPosts() {
  const list = $("postsList");
  if (!state.posts.length) {
    list.innerHTML = `<div class="empty-state">Пока нет постов. Напишите первый!</div>`;
    return;
  }

  list.innerHTML = state.posts.map((post) => {
    const author = getUserById(post.authorId) || { nickname: "Участник", color: "#5865F2" };
    const liked = state.currentUser && (post.likes || []).includes(state.currentUser.id);
    const canDelete = state.currentUser && (post.authorId === state.currentUser.id || isDeveloper(state.currentUser));
    const repostHtml = post.repostFrom
      ? `<div class="repost-box">↗️ Репост из <strong>${escapeHtml(post.repostFrom.sourceName || "канала")}</strong>: ${escapeHtml(post.repostFrom.text || "")}</div>`
      : "";

    const commentsHtml = (post.comments || []).map((c) => {
      const cAuthor = getUserById(c.authorId) || { nickname: "Участник" };
      return `<div class="comment-item"><strong>${escapeHtml(cAuthor.nickname)}</strong>${isDeveloper(cAuthor) ? ' <span class="dev-badge">👑</span>' : ''}: ${escapeHtml(c.text)}</div>`;
    }).join("");

    return `
      <article class="post-card" data-post-id="${escapeAttr(post.id)}">
        <div class="post-header">
          <div class="post-author">
            ${renderAvatarHTML(author, "avatar-md")}
            <div>
              <div class="post-author-name">${escapeHtml(author.nickname)} ${isDeveloper(author) ? '<span class="dev-badge">👑 Разработчик</span>' : ""}</div>
              <div class="post-author-sub">${formatTime(post.createdAt)}</div>
            </div>
          </div>
        </div>
        ${repostHtml}
        ${post.text ? `<div class="post-text">${escapeHtml(post.text)}</div>` : ""}
        ${renderMediaHTML(post.imageUrl)}
        <div class="post-actions">
          <button type="button" class="action-btn ${liked ? "liked" : ""}" data-post-like="${escapeAttr(post.id)}">❤️ ${(post.likes || []).length}</button>
          <button type="button" class="action-btn" data-post-repost="${escapeAttr(post.id)}">Переслать ↗️</button>
          ${canDelete ? `<button type="button" class="action-btn delete-btn" data-post-delete="${escapeAttr(post.id)}">Удалить</button>` : ""}
        </div>
        <div class="comments-section">
          <div class="comments-list">${commentsHtml}</div>
          <form class="comment-form" data-post-comment-form="${escapeAttr(post.id)}">
            <input type="text" placeholder="Комментарий..." required />
            <button type="submit" class="btn btn-secondary btn-sm">Отправить</button>
          </form>
        </div>
      </article>
    `;
  }).join("");
}

$("postsList").addEventListener("click", async (e) => {
  if (!state.currentUser) return;
  const likeId = e.target.closest("[data-post-like]")?.dataset.postLike;
  const repostId = e.target.closest("[data-post-repost]")?.dataset.postRepost;
  const delId = e.target.closest("[data-post-delete]")?.dataset.postDelete;

  if (likeId) {
    const post = state.posts.find((p) => p.id === likeId);
    if (!post) return;
    const has = (post.likes || []).includes(state.currentUser.id);
    await updateDoc(doc(db, "posts", likeId), {
      likes: has ? arrayRemove(state.currentUser.id) : arrayUnion(state.currentUser.id),
    });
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
  input.value = "";
});

/* Модалка репоста (в ленту, группы и свои каналы) */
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

/* ===== ГРУППЫ (СОЗДАНИЕ + СЖАТИЕ ЧЕРЕЗ <canvas> + УПРАВЛЕНИЕ) ===== */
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
  switchTab("chats");
  renderChatRooms();
  subscribeActiveRoom();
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
    state.activeRoom = { type: "global", id: "global" };
    renderChatRooms();
    subscribeActiveRoom();
    showToast("Группа удалена");
  });

  $("leaveGroupBtn")?.addEventListener("click", async () => {
    await updateDoc(doc(db, "groups", group.id), { members: arrayRemove(state.currentUser.id) });
    $("manageGroupModal").classList.add("hidden");
    state.activeRoom = { type: "global", id: "global" };
    renderChatRooms();
    subscribeActiveRoom();
    showToast("Вы вышли из группы");
  });

  $("manageGroupModal").classList.remove("hidden");
}

/* ===== КАНАЛЫ (СОЗДАНИЕ + СЖАТИЕ ЧЕРЕЗ <canvas> + РОЛИ) ===== */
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
  switchTab("chats");
  renderChatRooms();
  subscribeActiveRoom();
  showToast("Канал создан", "success");
});

function canPublishInChannel(channel) {
  if (!channel || !state.currentUser) return false;
  return channel.creatorId === state.currentUser.id || isDeveloper(state.currentUser);
}

/* ===== ЧАТЫ, ФИЛЬТРЫ И СООБЩЕНИЯ ===== */
$("chatFilters").addEventListener("click", (e) => {
  const chip = e.target.closest("[data-filter]");
  if (!chip) return;
  state.activeFilter = chip.dataset.filter;
  document.querySelectorAll("#chatFilters .chip").forEach((c) => c.classList.toggle("active", c === chip));
  renderChatRooms();
});

function getDmId(uidA, uidB) {
  return [uidA, uidB].sort().join("__");
}

function renderChatRooms() {
  if (!state.currentUser) return;
  const rooms = [];

  if (state.activeFilter === "all" || state.activeFilter === "global") {
    rooms.push({ type: "global", id: "global", name: "Общий чат", sub: "Все участники", entity: { nickname: "Общий чат", color: "#5865F2" } });
  }

  if (state.activeFilter === "all" || state.activeFilter === "dm") {
    state.users
      .filter((u) => u.id !== state.currentUser.id)
      .forEach((u) => {
        rooms.push({ type: "dm", id: getDmId(state.currentUser.id, u.id), peerId: u.id, name: u.nickname, sub: u.status || "Личный чат", entity: u });
      });
  }

  if (state.activeFilter === "all" || state.activeFilter === "groups") {
    state.groups
      .filter((g) => (g.members || []).includes(state.currentUser.id) || isDeveloper(state.currentUser))
      .forEach((g) => {
        rooms.push({ type: "group", id: g.id, name: g.name, sub: `Группа · ${(g.members || []).length} уч.`, entity: { name: g.name, avatar: g.avatar, color: "#7c3aed" } });
      });
  }

  if (state.activeFilter === "all" || state.activeFilter === "channels") {
    state.channels
      .filter((c) => c.isPublic || (c.subscribers || []).includes(state.currentUser.id) || c.creatorId === state.currentUser.id || isDeveloper(state.currentUser))
      .forEach((c) => {
        const subCount = (c.subscribers || []).length;
        rooms.push({ type: "channel", id: c.id, name: c.name, sub: `${c.isPublic ? "Публичный" : "Частный"} · ${subCount} подп.`, entity: { name: c.name, avatar: c.avatar, color: "#ec4899" } });
      });
  }

  $("chatRoomsList").innerHTML = rooms.map((r) => {
    const active = state.activeRoom.type === r.type && state.activeRoom.id === r.id;
    return `
      <button type="button" class="room-item ${active ? "active" : ""}" data-room-type="${r.type}" data-room-id="${escapeAttr(r.id)}">
        ${renderAvatarHTML(r.entity, "avatar-sm")}
        <div class="room-meta">
          <div class="room-name">${escapeHtml(r.name)}</div>
          <div class="room-sub">${escapeHtml(r.sub)}</div>
        </div>
      </button>
    `;
  }).join("") || `<div class="empty-state">Нет чатов по фильтру</div>`;

  $("chatRoomsList").querySelectorAll(".room-item").forEach((btn) => {
    btn.onclick = () => {
      state.activeRoom = { type: btn.dataset.roomType, id: btn.dataset.roomId };
      renderChatRooms();
      subscribeActiveRoom();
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

  const { type, id } = state.activeRoom;
  const titleEl = $("activeChatTitle");
  const subEl = $("activeChatSub");
  const actionsEl = $("activeChatActions");
  titleEl.classList.remove("clickable-title");
  titleEl.onclick = null;
  actionsEl.innerHTML = "";

  let showComposer = true;
  let channel = null;

  if (type === "global") {
    titleEl.textContent = "Общий чат";
    subEl.textContent = "Все участники Glodegram";
  } else if (type === "dm") {
    const peerId = id.split("__").find((x) => x !== state.currentUser?.id);
    const peer = getUserById(peerId);
    titleEl.textContent = peer ? `💬 ${peer.nickname}` : "Личный чат";
    subEl.textContent = peer?.status || "Диалог";
  } else if (type === "group") {
    const group = state.groups.find((g) => g.id === id);
    titleEl.textContent = `👥 ${group?.name || "Группа"}`;
    subEl.textContent = `Участников: ${(group?.members || []).length} · нажмите на название для управления`;
    titleEl.classList.add("clickable-title");
    titleEl.onclick = () => group && openManageGroupModal(group);
    actionsEl.innerHTML = group ? `<button type="button" class="btn btn-secondary btn-sm" id="manageGroupBtn">Управление</button>` : "";
    $("manageGroupBtn")?.addEventListener("click", () => openManageGroupModal(group));
  } else if (type === "channel") {
    channel = state.channels.find((c) => c.id === id);
    titleEl.textContent = `📢 ${channel?.name || "Канал"}`;
    subEl.textContent = channel?.description || "Канал";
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

  const q = query(getRoomCollectionRef(), orderBy("createdAt", "asc"));
  state.roomUnsub = onSnapshot(q, (snap) => {
    state.roomMessages = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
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
    const sender = getUserById(m.senderId) || { nickname: "Участник", color: "#5865F2" };
    return `
      <div class="chat-msg ${mine ? "mine" : "other"}">
        ${renderAvatarHTML(sender, "avatar-sm")}
        <div class="chat-bubble">
          <div class="chat-sender-row">
            <span>${escapeHtml(sender.nickname)}</span>
            ${isDeveloper(sender) ? '<span class="dev-badge">👑</span>' : ""}
            <span class="chat-time">${formatTime(m.createdAt)}</span>
          </div>
          ${m.sticker ? `<div class="chat-sticker">${escapeHtml(m.sticker)}</div>` : ""}
          ${m.text ? `<div class="chat-text">${escapeHtml(m.text)}</div>` : ""}
          ${m.mediaUrl ? `<img class="chat-media" src="${escapeAttr(m.mediaUrl)}" alt="Медиа" loading="lazy" />` : ""}
        </div>
      </div>
    `;
  }).join("");
  box.scrollTop = box.scrollHeight;
}

async function sendChatMessage({ text = "", mediaUrl = "", sticker = "" }) {
  if (!state.currentUser) return;
  if (!text && !mediaUrl && !sticker) return;
  await addDoc(getRoomCollectionRef(), {
    senderId: state.currentUser.id,
    text,
    mediaUrl,
    sticker,
    likes: [],
    comments: [],
    createdAt: serverTimestamp(),
  });
}

$("chatComposer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("chatInput").value.trim();
  const mediaUrl = $("chatMediaUrl").value.trim();
  if (!text && !mediaUrl) return;
  await sendChatMessage({ text, mediaUrl });
  $("chatInput").value = "";
  $("chatMediaUrl").value = "";
});

document.querySelectorAll(".sticker-btn").forEach((btn) => {
  btn.addEventListener("click", () => sendChatMessage({ sticker: btn.dataset.sticker }));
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
          <div class="sidebar-status">${escapeHtml(u.status || "В сети")}</div>
        </div>
      </div>
      <button type="button" class="btn btn-secondary btn-sm" data-dm-peer="${escapeAttr(u.id)}">Написать в ЛС</button>
    </div>
  `).join("") || `<div class="empty-state">Пока нет других участников</div>`;

  $("friendsGrid").querySelectorAll("[data-dm-peer]").forEach((btn) => {
    btn.onclick = () => {
      state.activeFilter = "dm";
      state.activeRoom = { type: "dm", id: getDmId(state.currentUser.id, btn.dataset.dmPeer) };
      switchTab("chats");
      renderChatRooms();
      subscribeActiveRoom();
    };
  });
}

/* ===== СИНХРОНИЗАЦИЯ UI ===== */
function syncAuthUI() {
  const loggedIn = Boolean(state.currentUser);
  $("authScreen").classList.toggle("hidden", loggedIn);
  $("appShell").classList.toggle("hidden", !loggedIn);
  $("bottomNav").classList.toggle("hidden", !loggedIn);

  if (!loggedIn) return;
  const u = state.currentUser;
  $("sidebarUserCard").innerHTML = `
    ${renderAvatarHTML(u, "avatar-md")}
    <div class="sidebar-user-info">
      <div class="sidebar-nickname">${escapeHtml(u.nickname)} ${isDeveloper(u) ? '<span class="dev-badge">👑</span>' : ""}</div>
      <div class="sidebar-status">${escapeHtml(u.status || "В сети")}</div>
    </div>
  `;
  $("mobileUserMini").innerHTML = renderAvatarHTML(u, "avatar-sm");
  $("postAuthorAvatar").outerHTML = `<div id="postAuthorAvatar">${renderAvatarHTML(u, "avatar-md")}</div>`;

  $("profileAvatar").outerHTML = `<div id="profileAvatar">${renderAvatarHTML(u, "avatar-xxl")}</div>`;
  $("profileNickname").textContent = u.nickname;
  $("profileDevBadge").classList.toggle("hidden", !isDeveloper(u));
  $("profileStatus").textContent = u.status || "В сети";
}

function startListeners() {
  onSnapshot(collection(db, "users"), (snap) => {
    state.users = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const savedId = localStorage.getItem(SESSION_KEY);
    state.currentUser = state.users.find((u) => u.id === savedId) || null;
    syncAuthUI();
    renderFriends();
    renderChatRooms();
    renderPosts();
  });

  onSnapshot(query(collection(db, "posts"), orderBy("createdAt", "desc")), (snap) => {
    state.posts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderPosts();
  });

  onSnapshot(query(collection(db, "groups"), orderBy("createdAt", "desc")), (snap) => {
    state.groups = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderChatRooms();
    if (state.activeRoom.type === "group") subscribeActiveRoom();
  });

  onSnapshot(query(collection(db, "channels"), orderBy("createdAt", "desc")), (snap) => {
    state.channels = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderChatRooms();
    if (state.activeRoom.type === "channel") subscribeActiveRoom();
  });
}

renderColorPickers();
renderStatusPresets();
updateAuthPreview();
startListeners();