import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {
  collection,
  doc,
  getFirestore,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { createTimelineEditor } from '/editor.js';

// Normalize 127.0.0.1 to localhost before Firebase Auth popup flows
const standaloneUrl = new URL(window.location.href);
if (standaloneUrl.hostname === '127.0.0.1') {
  standaloneUrl.hostname = 'localhost';
  window.location.replace(standaloneUrl.toString());
}

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

let auth;
let db;
let currentUser = null;
let unsubProducts = null;
let previewCatalog = [];
let editorSlugs = new Set();
let editorCache = new Map();
let editorTargetPostId = null;
let timelineEditor = null;
let products = [];
let activeSlug = '';
let activeSubTab = 'captions'; // 'captions' | 'thumbnails' | 'editor'
let activeAccount = 'all';
let hideUsed = false;
let uploadingPostKeys = new Set();

function handleFirestoreError(error, operationType, path) {
  const u = auth?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo:
        u?.providerData?.map((p) => ({ providerId: p.providerId, email: p.email })) || [],
    },
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  showBanner('Could not sync changes. Please make sure you are signed in and try again.', false);
  throw new Error(JSON.stringify(errInfo));
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('opacity-0');
  el.classList.add('opacity-100');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('opacity-100');
    el.classList.add('opacity-0');
  }, 2000);
}

function showBanner(msg, showOpenBrowser = false) {
  const banner = document.getElementById('status-banner');
  const textEl = document.getElementById('status-banner-text');
  const linkEl = document.getElementById('open-browser-link');
  if (!msg) {
    banner.classList.add('hidden');
    return;
  }
  textEl.textContent = msg;
  banner.classList.remove('hidden');
  if (showOpenBrowser) {
    linkEl.href = standaloneUrl.toString();
    linkEl.classList.remove('hidden');
  } else {
    linkEl.classList.add('hidden');
  }
}

async function copyText(text, successMsg = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    document.body.removeChild(ta);
    showToast(ok ? successMsg : 'Select text to copy');
    return ok;
  }
}

async function ensureSignedIn() {
  if (auth.currentUser) return auth.currentUser;
  if (window.self !== window.top) {
    showBanner('Sign in opens in a browser tab when viewed inside an embedded preview.', true);
  }
  try {
    const cred = await signInWithPopup(auth, new GoogleAuthProvider());
    showBanner('');
    return cred.user;
  } catch (err) {
    const code = err?.code || '';
    if (
      [
        'auth/popup-blocked',
        'auth/popup-closed-by-user',
        'auth/cancelled-popup-request',
        'auth/unauthorized-domain',
      ].includes(code)
    ) {
      showBanner('Pop-up sign-in was blocked or cancelled. Open this page in your browser to sign in.', true);
    } else {
      showBanner(`Sign-in failed: ${err?.message || 'Please try again.'}`, true);
    }
    return null;
  }
}

function docIdFor(uid, slug) {
  return `${uid}_${slug}`;
}

async function seedMissingProducts(user, existingDocs) {
  const existingSlugs = new Set(existingDocs.map((d) => d.slug));
  const missing = previewCatalog.filter((item) => !existingSlugs.has(item.id));
  for (const item of missing) {
    const targetId = docIdFor(user.uid, item.id);
    const payload = {
      ownerId: user.uid,
      slug: item.id,
      name: item.name,
      language: item.language || 'Taglish',
      videoFolderId: item.videoFolderId || '',
      thumbFolderId: item.thumbFolderId || '',
      used: Boolean(item.used),
      posts: item.posts || [],
      thumbnails: item.thumbnails || [],
      updatedAt: new Date().toISOString(),
    };
    try {
      await setDoc(doc(db, 'products', targetId), payload);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `products/${targetId}`);
    }
  }
}

async function updateProductFields(product, patch) {
  const user = await ensureSignedIn();
  if (!user) return;
  const targetId = product._docId || docIdFor(user.uid, product.slug);
  const fullPatch = {
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  try {
    if (product._docId) {
      await updateDoc(doc(db, 'products', targetId), fullPatch);
    } else {
      await setDoc(doc(db, 'products', targetId), {
        ownerId: user.uid,
        slug: product.slug,
        name: product.name,
        language: product.language || 'Taglish',
        videoFolderId: product.videoFolderId || '',
        thumbFolderId: product.thumbFolderId || '',
        used: Boolean(product.used),
        posts: product.posts || [],
        thumbnails: product.thumbnails || [],
        ...fullPatch,
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `products/${targetId}`);
  }
}

function getActiveProduct() {
  const visible = hideUsed ? products.filter((p) => !p.used) : products;
  const found = visible.find((p) => p.slug === activeSlug);
  if (found) return found;
  if (visible.length > 0) {
    activeSlug = visible[0].slug;
    return visible[0];
  }
  return products[0] || null;
}

let tiktokStatus = null;

async function fetchTikTokStatus() {
  if (!auth?.currentUser) {
    tiktokStatus = null;
    renderAuthControls();
    return;
  }
  try {
    const idToken = await auth.currentUser.getIdToken();
    const resp = await fetch('/api/tiktok/status', {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (resp.ok) {
      tiktokStatus = await resp.json();
    } else {
      tiktokStatus = null;
    }
  } catch {
    tiktokStatus = null;
  }
  renderAuthControls();
  renderTikTokModal();
}

function renderTikTokModal() {
  const credsBadge = document.getElementById('tiktok-app-creds-badge');
  const listEl = document.getElementById('tiktok-accounts-list');
  if (!credsBadge || !listEl) return;

  if (!tiktokStatus) {
    credsBadge.textContent = 'Not synced';
    credsBadge.className = 'px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-800 text-zinc-400';
    listEl.innerHTML = '';
    return;
  }

  credsBadge.textContent = tiktokStatus.hasClientCredentials ? 'App Key Ready ✓' : 'App Key Missing';
  credsBadge.className = tiktokStatus.hasClientCredentials
    ? 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
    : 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30';

  listEl.innerHTML = '';
  (tiktokStatus.accounts || []).forEach((acc) => {
    const card = document.createElement('div');
    card.className = 'rounded-xl border border-zinc-800 bg-zinc-900/60 p-2.5 space-y-1';
    const top = document.createElement('div');
    top.className = 'flex items-center justify-between gap-1';
    const nameEl = document.createElement('span');
    nameEl.className = 'font-semibold text-zinc-100 truncate';
    nameEl.textContent = `${acc.account}. ${acc.displayName}`;
    const dot = document.createElement('span');
    dot.className = acc.connected
      ? 'px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 shrink-0'
      : 'px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-800 text-zinc-400 shrink-0';
    dot.textContent = acc.connected ? 'Connected' : 'Not set';
    top.appendChild(nameEl);
    top.appendChild(dot);

    const sub = document.createElement('p');
    sub.className = 'text-[10px] text-zinc-400';
    sub.textContent = acc.connected
      ? acc.hasRefreshToken
        ? 'Auto-refresh ready'
        : 'Access token only'
      : 'Paste tokens below';

    card.appendChild(top);
    card.appendChild(sub);
    listEl.appendChild(card);
  });
}

async function openTikTokModal() {
  const user = await ensureSignedIn();
  if (!user) return;
  const modal = document.getElementById('tiktok-modal');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  await fetchTikTokStatus();
}

function closeTikTokModal() {
  const modal = document.getElementById('tiktok-modal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

function renderAuthControls() {
  const wrap = document.getElementById('auth-controls');
  wrap.innerHTML = '';
  if (currentUser) {
    const ttBtn = document.createElement('button');
    ttBtn.type = 'button';
    const connected = tiktokStatus?.connectedCount || 0;
    const total = tiktokStatus?.totalAccounts || 3;
    const allReady = tiktokStatus?.hasClientCredentials && connected > 0;
    ttBtn.className = allReady
      ? 'px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 transition'
      : 'px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 transition';
    ttBtn.textContent = allReady ? `TikTok ${connected}/${total} ✓` : 'Connect TikTok';
    ttBtn.onclick = () => openTikTokModal();
    wrap.appendChild(ttBtn);

    const info = document.createElement('div');
    info.className = 'hidden md:flex items-center gap-2 text-xs text-zinc-300';
    const label = document.createElement('span');
    label.className = 'max-w-[160px] truncate';
    label.textContent = currentUser.email || currentUser.displayName || 'Signed in';
    info.appendChild(label);

    const outBtn = document.createElement('button');
    outBtn.type = 'button';
    outBtn.className =
      'px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 transition';
    outBtn.textContent = 'Sign out';
    outBtn.onclick = async () => {
      await signOut(auth);
      showToast('Signed out');
    };
    wrap.appendChild(info);
    wrap.appendChild(outBtn);
  } else {
    const inBtn = document.createElement('button');
    inBtn.type = 'button';
    inBtn.className =
      'px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-white text-zinc-950 hover:bg-zinc-200 transition';
    inBtn.textContent = 'Sign in with Google';
    inBtn.onclick = () => ensureSignedIn();
    wrap.appendChild(inBtn);
  }
}

let productDropdownOpen = false;
let productSearchQuery = '';

function setProductDropdownOpen(open) {
  productDropdownOpen = open;
  const panel = document.getElementById('product-dropdown-panel');
  const trigger = document.getElementById('product-dropdown-trigger');
  const chevron = document.getElementById('dropdown-chevron');
  const searchInput = document.getElementById('product-search-input');
  panel.classList.toggle('hidden', !open);
  trigger.setAttribute('aria-expanded', String(open));
  chevron.classList.toggle('rotate-180', open);
  if (open) {
    renderProductDropdownOptions();
    setTimeout(() => searchInput.focus(), 10);
  }
}

function renderProductDropdownOptions() {
  const listEl = document.getElementById('product-dropdown-list');
  listEl.innerHTML = '';
  const q = productSearchQuery.trim().toLowerCase();
  const base = hideUsed ? products.filter((p) => !p.used) : products;
  const filtered = q ? base.filter((p) => p.name.toLowerCase().includes(q)) : base;

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'text-xs text-zinc-500 p-4 text-center';
    empty.textContent = q
      ? `No products matching "${productSearchQuery}".`
      : 'All products are marked as used.';
    listEl.appendChild(empty);
    return;
  }

  filtered.forEach((p) => {
    const isActive = p.slug === activeSlug;
    const postedCount = (p.posts || []).filter((x) => x.posted).length;
    const usedThumbs = (p.thumbnails || []).filter((x) => x.used).length;

    const opt = document.createElement('button');
    opt.type = 'button';
    opt.setAttribute('role', 'option');
    opt.setAttribute('aria-selected', String(isActive));
    opt.className = `w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-3 transition ${
      isActive ? 'bg-amber-400/12 text-zinc-100' : 'hover:bg-zinc-900 text-zinc-200'
    }`;

    const leftCol = document.createElement('div');
    leftCol.className = 'min-w-0 space-y-0.5';

    const titleRow = document.createElement('div');
    titleRow.className = 'flex items-center gap-2 min-w-0';
    const nameEl = document.createElement('span');
    nameEl.className = `text-xs sm:text-sm font-semibold truncate ${
      p.used ? 'line-through text-zinc-400' : ''
    }`;
    nameEl.textContent = p.name;
    titleRow.appendChild(nameEl);

    if (p.used) {
      const badge = document.createElement('span');
      badge.className =
        'px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0';
      badge.textContent = 'Used ✓';
      titleRow.appendChild(badge);
    }

    const stats = document.createElement('div');
    stats.className = 'text-[11px] text-zinc-400';
    stats.textContent = `${postedCount}/${(p.posts || []).length} posted · ${usedThumbs}/${(p.thumbnails || []).length} thumbs`;

    leftCol.appendChild(titleRow);
    leftCol.appendChild(stats);

    const rightMark = document.createElement('span');
    rightMark.className = isActive
      ? 'text-amber-400 text-xs font-bold shrink-0'
      : 'text-transparent text-xs shrink-0';
    rightMark.textContent = '✓';

    opt.appendChild(leftCol);
    opt.appendChild(rightMark);
    opt.onclick = () => {
      activeSlug = p.slug;
      activeAccount = 'all';
      productSearchQuery = '';
      document.getElementById('product-search-input').value = '';
      setProductDropdownOpen(false);
      render();
    };
    listEl.appendChild(opt);
  });
}

function renderSidebar() {
  const active = getActiveProduct();
  const nameEl = document.getElementById('dropdown-selected-name');
  const usedBadge = document.getElementById('dropdown-selected-used-badge');
  if (active) {
    nameEl.textContent = active.name;
    usedBadge.classList.toggle('hidden', !active.used);
  } else {
    nameEl.textContent = 'No products available';
    usedBadge.classList.add('hidden');
  }
  renderProductDropdownOptions();
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

let videoControlsBound = false;
function bindVideoControlsOnce() {
  if (videoControlsBound) return;
  videoControlsBound = true;

  const video = document.getElementById('video-player');
  const stage = document.getElementById('video-stage');
  const pausedOverlay = document.getElementById('video-paused-overlay');
  const loadingBadge = document.getElementById('video-loading-badge');
  const playBtn = document.getElementById('vp-play-btn');
  const seekEl = document.getElementById('vp-seek');
  const timeEl = document.getElementById('vp-time');
  const muteBtn = document.getElementById('vp-mute-btn');
  const speedBtn = document.getElementById('vp-speed-btn');
  const fsBtn = document.getElementById('vp-fs-btn');

  const SPEEDS = [1, 1.5, 2];
  let isSeeking = false;

  const syncPlayUI = () => {
    const paused = video.paused || video.ended;
    playBtn.innerHTML = paused ? '&#9654;' : '&#10074;&#10074;';
    pausedOverlay.classList.toggle('opacity-0', !paused);
    pausedOverlay.classList.toggle('opacity-100', paused);
  };

  const syncMuteUI = () => {
    muteBtn.textContent = video.muted ? 'Muted' : 'Sound On';
  };

  const togglePlay = () => {
    if (video.paused || video.ended) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  stage.onclick = togglePlay;
  playBtn.onclick = togglePlay;

  muteBtn.onclick = () => {
    video.muted = !video.muted;
    syncMuteUI();
  };

  speedBtn.onclick = () => {
    const idx = SPEEDS.indexOf(video.playbackRate);
    const next = SPEEDS[(idx + 1) % SPEEDS.length];
    video.playbackRate = next;
    speedBtn.textContent = `${next}x`;
  };

  fsBtn.onclick = () => {
    if (video.requestFullscreen) {
      video.requestFullscreen().catch(() => {});
    } else if (video.webkitEnterFullscreen) {
      video.webkitEnterFullscreen();
    }
  };

  seekEl.addEventListener('input', () => {
    isSeeking = true;
    const dur = video.duration || 0;
    const target = (Number(seekEl.value) / 100) * dur;
    timeEl.textContent = `${fmtTime(target)} / ${fmtTime(dur)}`;
  });

  seekEl.addEventListener('change', () => {
    const dur = video.duration || 0;
    if (dur > 0) {
      video.currentTime = (Number(seekEl.value) / 100) * dur;
    }
    isSeeking = false;
  });

  video.addEventListener('loadstart', () => loadingBadge.classList.remove('hidden'));
  video.addEventListener('canplay', () => loadingBadge.classList.add('hidden'));
  video.addEventListener('waiting', () => loadingBadge.classList.remove('hidden'));
  video.addEventListener('playing', () => {
    loadingBadge.classList.add('hidden');
    syncPlayUI();
  });
  video.addEventListener('pause', syncPlayUI);
  video.addEventListener('ended', syncPlayUI);
  video.addEventListener('loadedmetadata', () => {
    timeEl.textContent = `${fmtTime(0)} / ${fmtTime(video.duration)}`;
    seekEl.value = '0';
  });
  video.addEventListener('timeupdate', () => {
    if (isSeeking) return;
    const dur = video.duration || 0;
    if (dur > 0) {
      seekEl.value = String((video.currentTime / dur) * 100);
    }
    timeEl.textContent = `${fmtTime(video.currentTime)} / ${fmtTime(dur)}`;
  });
  video.addEventListener('error', () => {
    loadingBadge.classList.add('hidden');
    showToast('Stream error — tap Drive ↗ to watch directly');
  });

  syncPlayUI();
  syncMuteUI();
}

function getPostDurations(post) {
  const cuts = [];
  const hasExplicitTiers = Boolean(post.normalDriveFileId || post.longDriveFileId);
  if (hasExplicitTiers) {
    if (post.shortDriveFileId) {
      cuts.push({ key: 'short', label: 'Short', fileId: post.shortDriveFileId });
    }
    if (post.normalDriveFileId) {
      cuts.push({ key: 'normal', label: 'Normal', fileId: post.normalDriveFileId });
    }
    if (post.longDriveFileId) {
      cuts.push({ key: 'long', label: 'Long', fileId: post.longDriveFileId });
    }
  } else if (post.driveFileId && post.shortDriveFileId) {
    // Legacy >45s cut + <=45s companion
    cuts.push({ key: 'normal', label: 'Normal', fileId: post.shortDriveFileId });
    cuts.push({ key: 'long', label: 'Long', fileId: post.driveFileId });
  } else if (post.driveFileId) {
    cuts.push({ key: 'normal', label: 'Normal', fileId: post.driveFileId });
  }
  return cuts;
}

function openVideoModal(product, post) {
  bindVideoControlsOnce();
  const modal = document.getElementById('video-modal');
  const titleEl = document.getElementById('video-modal-title');
  const subEl = document.getElementById('video-modal-sub');
  const video = document.getElementById('video-player');
  const openLink = document.getElementById('video-drive-open');
  const durationBar = document.getElementById('video-modal-duration-bar');
  const pillsWrap = document.getElementById('video-modal-duration-pills');
  const modalUploadBtn = document.getElementById('video-modal-upload-btn');
  const copyBtn = document.getElementById('video-modal-copy-btn');
  const speedBtn = document.getElementById('vp-speed-btn');

  titleEl.textContent = `#${post.index} · ${post.videoFilename}`;
  subEl.textContent = `${product.name} · Account ${post.account} (${post.displayName})`;

  const cuts = getPostDurations(post);
  let activeCut = cuts.find((c) => c.key === 'normal') || cuts[0] || { key: 'normal', label: 'Normal', fileId: post.driveFileId };

  const loadCut = (cut) => {
    activeCut = cut;
    video.pause();
    video.playbackRate = 1;
    speedBtn.textContent = '1x';
    video.src = cut.fileId ? `/api/videos/stream/${encodeURIComponent(cut.fileId)}` : '';
    video.load();
    video.play().catch(() => {});
    openLink.href = cut.fileId ? `https://drive.google.com/file/d/${cut.fileId}/view` : '#';

    pillsWrap.innerHTML = '';
    cuts.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = c.label;
      btn.className =
        c.key === activeCut.key
          ? 'px-2.5 py-1 rounded-md font-semibold bg-amber-400 text-zinc-950 transition'
          : 'px-2.5 py-1 rounded-md font-medium text-zinc-300 bg-zinc-800/80 hover:bg-zinc-700 transition';
      btn.onclick = () => loadCut(c);
      pillsWrap.appendChild(btn);
    });

    const uploadKey = `${product.slug}::${post.id}`;
    const isUploading = uploadingPostKeys.has(uploadKey);
    modalUploadBtn.disabled = isUploading;
    modalUploadBtn.textContent = isUploading
      ? 'Uploading...'
      : `Upload ${activeCut.label} to Draft`;
    modalUploadBtn.onclick = async () => {
      modalUploadBtn.disabled = true;
      modalUploadBtn.textContent = 'Uploading...';
      await triggerDirectDraftUpload(product, post, activeCut);
      modalUploadBtn.disabled = false;
      modalUploadBtn.textContent = `Upload ${activeCut.label} to Draft`;
    };
  };

  if (cuts.length > 0) {
    durationBar.classList.remove('hidden');
    loadCut(activeCut);
  } else {
    durationBar.classList.add('hidden');
  }

  copyBtn.onclick = () => copyText(`${post.caption}\n\n${post.hashtags}`, 'Copied caption + hashtags');

  modal.classList.remove('hidden');
  modal.classList.add('flex');
}

function closeVideoModal() {
  const modal = document.getElementById('video-modal');
  const video = document.getElementById('video-player');
  video.pause();
  video.removeAttribute('src');
  video.load();
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

function openThumbModal(product, thumb) {
  const modal = document.getElementById('thumb-modal');
  document.getElementById('thumb-modal-title').textContent = `#${thumb.index} · ${thumb.filename}`;
  document.getElementById('thumb-modal-sub').textContent = `${product.name} · Account ${thumb.account} (${thumb.displayName})`;
  document.getElementById('thumb-modal-img').src = thumb.imageUrl;
  const dlLink = document.getElementById('thumb-modal-download');
  dlLink.href = `${thumb.downloadUrl}?download=1`;
  dlLink.setAttribute('download', thumb.filename);

  const usedBtn = document.getElementById('thumb-modal-used-btn');
  usedBtn.textContent = thumb.used ? 'Marked Used ✓ (Undo)' : 'Mark Thumbnail Used';
  usedBtn.onclick = async () => {
    const nextThumbs = (product.thumbnails || []).map((t) =>
      t.id === thumb.id ? { ...t, used: !t.used } : t
    );
    await updateProductFields(product, { thumbnails: nextThumbs });
    closeThumbModal();
    showToast(thumb.used ? 'Thumbnail unmarked' : 'Thumbnail marked as used');
  };

  modal.classList.remove('hidden');
  modal.classList.add('flex');
}

function closeThumbModal() {
  const modal = document.getElementById('thumb-modal');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

async function triggerDirectDraftUpload(product, post, selectedCut = null) {
  const user = await ensureSignedIn();
  if (!user) return;
  const cuts = getPostDurations(post);
  const cut =
    selectedCut ||
    cuts.find((c) => c.key === 'normal') ||
    cuts[0] || { key: 'normal', label: 'Normal', fileId: post.driveFileId };

  if (!cut.fileId) {
    showToast('No video file available for this item');
    return;
  }

  const key = `${product.slug}::${post.id}`;
  if (uploadingPostKeys.has(key)) return;
  uploadingPostKeys.add(key);
  render();
  showToast(`Uploading #${post.index} (${cut.label}) to ${post.displayName}...`);

  try {
    const idToken = await user.getIdToken();
    const productDocId = product._docId || docIdFor(user.uid, product.slug);
    const resp = await fetch('/api/tiktok/upload-draft', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        productDocId,
        postId: post.id,
        account: post.account,
        driveFileId: cut.fileId,
        durationKey: cut.key,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      if (data.code === 'tiktok_not_connected') {
        showToast('Connect your TikTok accounts first');
        await openTikTokModal();
      } else {
        showToast(data.error || 'Upload failed');
        showBanner(data.error || 'Could not upload draft directly.', false);
      }
    } else {
      showBanner('');
      showToast(`Uploaded #${post.index} (${cut.label}) to ${post.displayName}'s drafts ✓`);
    }
  } catch (err) {
    showToast('Upload request failed');
    showBanner(err instanceof Error ? err.message : 'Upload request failed.', false);
  } finally {
    uploadingPostKeys.delete(key);
    render();
  }
}

function renderCaptionsTab(product, container) {
  const posts = (product.posts || []).filter(
    (p) => activeAccount === 'all' || p.displayName === activeAccount
  );
  const groups = new Map();
  posts.forEach((p) => {
    const label = `Account ${p.account} · ${p.displayName}`;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(p);
  });

  groups.forEach((groupPosts, label) => {
    const section = document.createElement('section');
    section.className = 'space-y-3';

    const hdr = document.createElement('div');
    hdr.className = 'flex items-center justify-between gap-2';
    const h3 = document.createElement('h3');
    h3.className = 'text-xs font-semibold uppercase tracking-wider text-zinc-400';
    h3.textContent = label;
    hdr.appendChild(h3);

    const copyAcctPrompt = document.createElement('button');
    copyAcctPrompt.type = 'button';
    copyAcctPrompt.className =
      'text-[11px] px-2.5 py-1 rounded-md border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 transition';
    copyAcctPrompt.textContent = `Copy upload prompt (${groupPosts[0].displayName})`;
    copyAcctPrompt.onclick = () => {
      const nums = groupPosts.map((x) => `#${x.index}`).join(', ');
      copyText(
        `Upload ${product.name} videos ${nums} to ${groupPosts[0].displayName}'s TikTok drafts.`,
        `Copied ${groupPosts[0].displayName} upload prompt`
      );
    };
    hdr.appendChild(copyAcctPrompt);
    section.appendChild(hdr);

    groupPosts.forEach((post) => {
      const isUploading = uploadingPostKeys.has(`${product.slug}::${post.id}`);
      const isDrafted = post.draftStatus === 'SEND_TO_USER_INBOX' || post.draftStatus === 'PUBLISH_COMPLETE';
      const matchingThumb =
        (product.thumbnails || []).find((t) => t.index === post.index) ||
        (product.thumbnails || []).find((t) => t.displayName === post.displayName) ||
        null;

      const card = document.createElement('div');
      card.className = `rounded-2xl border border-zinc-800 bg-zinc-900/60 p-3.5 sm:p-4 space-y-3 transition ${
        post.posted ? 'opacity-60' : ''
      }`;

      // Top bar: Checkbox + filename + draft badge
      const topRow = document.createElement('div');
      topRow.className = 'flex flex-wrap items-center justify-between gap-2';

      const left = document.createElement('label');
      left.className = 'flex items-center gap-2.5 cursor-pointer min-w-0';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(post.posted);
      cb.className = 'accent-amber-400 w-4 h-4 rounded cursor-pointer shrink-0';
      cb.onchange = async () => {
        const nextPosts = (product.posts || []).map((x) =>
          x.id === post.id ? { ...x, posted: cb.checked } : x
        );
        await updateProductFields(product, { posts: nextPosts });
        showToast(cb.checked ? `Marked #${post.index} posted ✓` : `Unmarked #${post.index}`);
      };
      const fileSpan = document.createElement('span');
      fileSpan.className = `text-xs font-mono truncate ${
        post.posted ? 'line-through text-zinc-500' : 'text-zinc-300'
      }`;
      fileSpan.textContent = `#${post.index} · ${post.videoFilename}`;
      left.appendChild(cb);
      left.appendChild(fileSpan);

      const statusBadge = document.createElement('span');
      statusBadge.className = isUploading
        ? 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30'
        : isDrafted
        ? 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
        : 'px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-800 text-zinc-400 border border-zinc-700';
      statusBadge.textContent = isUploading
        ? 'Uploading...'
        : isDrafted
        ? 'In Drafts ✓'
        : 'Not Uploaded';

      topRow.appendChild(left);
      topRow.appendChild(statusBadge);

      // Middle Row: Video Thumbnail Preview (centered Play ▶) + Caption & Actions
      const bodyRow = document.createElement('div');
      bodyRow.className = 'flex items-start gap-3';
      const postCuts = getPostDurations(post);

      if (postCuts.length > 0) {
        const thumbBtn = document.createElement('button');
        thumbBtn.type = 'button';
        thumbBtn.setAttribute('aria-label', `Play ${post.videoFilename}`);
        thumbBtn.className =
          'relative w-20 sm:w-24 rounded-xl border border-zinc-800 bg-zinc-950 overflow-hidden shrink-0 group focus:outline-none focus:ring-2 focus:ring-amber-400';
        thumbBtn.style.aspectRatio = '9 / 16';
        thumbBtn.onclick = () => openVideoModal(product, post);

        if (matchingThumb && matchingThumb.imageUrl) {
          const thumbImg = document.createElement('img');
          thumbImg.src = matchingThumb.imageUrl;
          thumbImg.alt = post.videoFilename;
          thumbImg.loading = 'lazy';
          thumbImg.className =
            'w-full h-full object-cover group-hover:scale-105 transition duration-200 brightness-90 group-hover:brightness-100';
          thumbBtn.appendChild(thumbImg);
        }

        // Centered Play button overlay
        const playOverlay = document.createElement('div');
        playOverlay.className = 'absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/15 transition';
        const playCircle = document.createElement('span');
        playCircle.className =
          'w-9 h-9 rounded-full bg-black/70 border border-white/30 backdrop-blur-sm flex items-center justify-center text-white text-sm pl-0.5 shadow-lg group-hover:scale-110 transition';
        playCircle.innerHTML = '&#9654;';
        playOverlay.appendChild(playCircle);
        thumbBtn.appendChild(playOverlay);

        if (postCuts.length > 1) {
          const cutsPill = document.createElement('span');
          cutsPill.className =
            'absolute bottom-1 left-1 right-1 text-center px-1 py-0.5 rounded bg-black/75 text-[9px] font-semibold text-amber-300 backdrop-blur-sm';
          cutsPill.textContent = `${postCuts.length} durations`;
          thumbBtn.appendChild(cutsPill);
        }

        bodyRow.appendChild(thumbBtn);
      }

      const rightCol = document.createElement('div');
      rightCol.className = 'flex-1 min-w-0 space-y-2.5';

      // Caption & Hashtags
      const copyBox = document.createElement('div');
      copyBox.className = 'rounded-xl bg-zinc-950/70 border border-zinc-800/80 p-3 space-y-1.5';
      const capEl = document.createElement('p');
      capEl.className = 'text-xs sm:text-sm leading-relaxed text-zinc-100';
      capEl.textContent = post.caption;
      const tagsEl = document.createElement('p');
      tagsEl.className = 'text-[11px] sm:text-xs font-mono text-zinc-400 break-words';
      tagsEl.textContent = post.hashtags;
      copyBox.appendChild(capEl);
      copyBox.appendChild(tagsEl);

      // Action buttons (Play Video button removed — thumbnail triggers player)
      const actions = document.createElement('div');
      actions.className = 'flex flex-wrap items-center gap-2';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className =
        'px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-400 text-zinc-950 hover:bg-amber-300 transition';
      copyBtn.textContent = 'Copy Caption';
      copyBtn.onclick = () => copyText(`${post.caption}\n\n${post.hashtags}`, 'Copied caption + hashtags');
      actions.appendChild(copyBtn);

      if (postCuts.length > 0) {
        const defaultCut = postCuts.find((c) => c.key === 'normal') || postCuts[0];
        const uploadBtn = document.createElement('button');
        uploadBtn.type = 'button';
        uploadBtn.disabled = isUploading;
        uploadBtn.className =
          'px-3 py-1.5 rounded-lg text-xs font-semibold border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 transition disabled:opacity-50';
        uploadBtn.textContent = isUploading
          ? 'Uploading...'
          : isDrafted
          ? 'Re-upload Draft'
          : 'Upload to Draft';
        uploadBtn.onclick = () => triggerDirectDraftUpload(product, post, defaultCut);
        actions.appendChild(uploadBtn);
      }

      if (editorSlugs.has(product.slug)) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = post.editorDirty
          ? 'px-3 py-1.5 rounded-lg text-xs font-semibold border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 transition'
          : 'px-3 py-1.5 rounded-lg text-xs font-semibold border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 transition';
        editBtn.textContent = post.editorDirty ? 'Edit Timeline (Saved)' : 'Edit Timeline';
        editBtn.onclick = () => {
          editorTargetPostId = post.id;
          activeSubTab = 'editor';
          render();
        };
        actions.appendChild(editBtn);
      }

      const promptBtn = document.createElement('button');
      promptBtn.type = 'button';
      promptBtn.className =
        'px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-800 bg-zinc-950 hover:bg-zinc-800 text-zinc-300 transition';
      promptBtn.textContent = 'Copy Upload Prompt';
      promptBtn.onclick = () =>
        copyText(
          `Upload ${product.name} #${post.index} (${post.videoFilename}) to ${post.displayName}'s TikTok draft.`,
          `Copied upload prompt for #${post.index}`
        );
      actions.appendChild(promptBtn);

      rightCol.appendChild(copyBox);
      rightCol.appendChild(actions);
      bodyRow.appendChild(rightCol);

      card.appendChild(topRow);
      card.appendChild(bodyRow);
      section.appendChild(card);
    });

    container.appendChild(section);
  });
}

function renderThumbnailsTab(product, container) {
  const thumbs = (product.thumbnails || []).filter(
    (t) => activeAccount === 'all' || t.displayName === activeAccount
  );

  if (thumbs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'rounded-2xl border border-zinc-800 bg-zinc-900/50 p-6 text-center text-xs text-zinc-400';
    empty.textContent = 'No thumbnails generated for this filter yet.';
    container.appendChild(empty);
    return;
  }

  const groups = new Map();
  thumbs.forEach((t) => {
    const label = `Account ${t.account} · ${t.displayName}`;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(t);
  });

  groups.forEach((groupThumbs, label) => {
    const section = document.createElement('section');
    section.className = 'space-y-2';

    const h3 = document.createElement('h3');
    h3.className = 'text-xs font-semibold uppercase tracking-wider text-zinc-400';
    h3.textContent = label;
    section.appendChild(h3);

    // Strictly 3 thumbnails in a row on all screens (mobile + desktop)
    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-3 gap-2 sm:gap-3';

    groupThumbs.forEach((thumb) => {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = `relative w-full rounded-xl border border-zinc-800 bg-zinc-950 overflow-hidden group focus:outline-none focus:ring-2 focus:ring-amber-400 transition ${
        thumb.used ? 'opacity-60' : ''
      }`;
      tile.style.aspectRatio = '9 / 16';
      tile.onclick = () => openThumbModal(product, thumb);

      const img = document.createElement('img');
      img.src = thumb.imageUrl;
      img.alt = thumb.filename;
      img.loading = 'lazy';
      img.className = 'w-full h-full object-cover group-hover:scale-[1.03] transition duration-200';
      tile.appendChild(img);

      // Minimal corner index pill
      const numTag = document.createElement('span');
      numTag.className =
        'absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-black/65 text-zinc-100 backdrop-blur-sm';
      numTag.textContent = `#${thumb.index}`;
      tile.appendChild(numTag);

      // Subtle Used checkmark badge
      if (thumb.used) {
        const usedTag = document.createElement('span');
        usedTag.className =
          'absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500 text-zinc-950 shadow';
        usedTag.textContent = '✓';
        tile.appendChild(usedTag);
      }

      grid.appendChild(tile);
    });

    section.appendChild(grid);
    container.appendChild(section);
  });
}

function render() {
  renderAuthControls();
  renderSidebar();

  const product = getActiveProduct();
  const contentArea = document.getElementById('content-area');
  if (!product) {
    document.getElementById('active-product-title').textContent = 'No products yet';
    document.getElementById('active-product-meta').textContent = '';
    contentArea.innerHTML = '';
    return;
  }

  document.getElementById('active-product-title').textContent = product.name;
  const usedBadge = document.getElementById('active-product-used-badge');
  usedBadge.classList.toggle('hidden', !product.used);

  const postedCount = (product.posts || []).filter((p) => p.posted).length;
  const draftedCount = (product.posts || []).filter(
    (p) => p.draftStatus === 'SEND_TO_USER_INBOX' || p.draftStatus === 'PUBLISH_COMPLETE'
  ).length;
  const usedThumbsCount = (product.thumbnails || []).filter((t) => t.used).length;
  document.getElementById('active-product-meta').textContent =
    `${product.language || 'Taglish'} · ${draftedCount}/${(product.posts || []).length} in drafts · ${postedCount}/${(product.posts || []).length} posted · ${usedThumbsCount}/${(product.thumbnails || []).length} thumbnails used`;

  const usedBtn = document.getElementById('toggle-product-used-btn');
  usedBtn.textContent = product.used ? 'Unmark Product Used' : 'Mark Product Used ✓';
  usedBtn.onclick = async () => {
    await updateProductFields(product, { used: !product.used });
    showToast(product.used ? `${product.name} unmarked` : `${product.name} marked as used ✓`);
  };

  document.getElementById('copy-product-upload-btn').onclick = () =>
    copyText(
      `Upload all 9 original ${product.name} videos to TikTok drafts across Armando, Jayson, and Mary Jane.`,
      `Copied upload prompt for ${product.name}`
    );

  // Subtabs
  const capTab = document.getElementById('subtab-captions');
  const thumbTab = document.getElementById('subtab-thumbnails');
  const editTab = document.getElementById('subtab-editor');
  const activeTabCls = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-amber-400 text-zinc-950 transition';
  const idleTabCls = 'px-3.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 transition';
  capTab.className = activeSubTab === 'captions' ? activeTabCls : idleTabCls;
  thumbTab.className = activeSubTab === 'thumbnails' ? activeTabCls : idleTabCls;
  editTab.className = activeSubTab === 'editor' ? activeTabCls : idleTabCls;

  capTab.onclick = () => {
    timelineEditor?.stopPlayback();
    activeSubTab = 'captions';
    render();
  };
  thumbTab.onclick = () => {
    timelineEditor?.stopPlayback();
    activeSubTab = 'thumbnails';
    render();
  };
  editTab.onclick = () => {
    activeSubTab = 'editor';
    render();
  };

  // Account filter pills (hidden on Editor tab)
  const filterWrap = document.getElementById('account-filters');
  filterWrap.innerHTML = '';
  if (activeSubTab !== 'editor') {
    const accounts = [
      'all',
      ...Array.from(new Set((product.posts || []).map((p) => p.displayName).filter(Boolean))),
    ];
    accounts.forEach((acc) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = acc === 'all' ? 'All Accounts' : acc;
      btn.className =
        activeAccount === acc
          ? 'px-3 py-1 rounded-full text-xs font-semibold bg-zinc-100 text-zinc-950 transition'
          : 'px-3 py-1 rounded-full text-xs font-medium text-zinc-400 hover:text-zinc-100 bg-zinc-900 border border-zinc-800 transition';
      btn.onclick = () => {
        activeAccount = acc;
        render();
      };
      filterWrap.appendChild(btn);
    });
  }

  contentArea.innerHTML = '';
  if (activeSubTab === 'captions') {
    renderCaptionsTab(product, contentArea);
  } else if (activeSubTab === 'thumbnails') {
    renderThumbnailsTab(product, contentArea);
  } else {
    renderEditorTab(product, contentArea);
  }
}

async function renderEditorTab(product, container) {
  if (!timelineEditor) {
    timelineEditor = createTimelineEditor({
      updateProductFields,
      showToast,
      copyText,
    });
  }

  if (!editorSlugs.has(product.slug)) {
    timelineEditor.mount(container, product, null, null);
    return;
  }

  if (!editorCache.has(product.slug)) {
    container.innerHTML =
      '<div class="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-6 text-center text-xs text-zinc-400">Loading timeline editor...</div>';
    try {
      const resp = await fetch(`/api/editor/plans/${encodeURIComponent(product.slug)}`);
      if (resp.ok) {
        editorCache.set(product.slug, await resp.json());
      } else {
        editorCache.set(product.slug, null);
      }
    } catch {
      editorCache.set(product.slug, null);
    }
  }

  if (activeSubTab !== 'editor' || activeSlug !== product.slug) return;
  const targetPost = editorTargetPostId;
  editorTargetPostId = null;
  timelineEditor.mount(container, product, editorCache.get(product.slug), targetPost);
}

async function boot() {
  document.getElementById('product-dropdown-trigger').onclick = () => {
    setProductDropdownOpen(!productDropdownOpen);
  };
  document.getElementById('product-search-input').addEventListener('input', (e) => {
    productSearchQuery = e.target.value;
    renderProductDropdownOptions();
  });
  document.addEventListener('click', (e) => {
    const root = document.getElementById('product-dropdown-root');
    if (productDropdownOpen && root && !root.contains(e.target)) {
      setProductDropdownOpen(false);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (productDropdownOpen) setProductDropdownOpen(false);
      closeVideoModal();
      closeThumbModal();
      closeTikTokModal();
    }
  });

  document.getElementById('close-video-modal').onclick = closeVideoModal;
  document.getElementById('video-modal').onclick = (e) => {
    if (e.target.id === 'video-modal') closeVideoModal();
  };
  document.getElementById('close-thumb-modal').onclick = closeThumbModal;
  document.getElementById('thumb-modal').onclick = (e) => {
    if (e.target.id === 'thumb-modal') closeThumbModal();
  };
  document.getElementById('close-tiktok-modal').onclick = closeTikTokModal;
  document.getElementById('tiktok-modal').onclick = (e) => {
    if (e.target.id === 'tiktok-modal') closeTikTokModal();
  };

  document.getElementById('tiktok-import-btn').onclick = async () => {
    const user = await ensureSignedIn();
    if (!user) return;
    const ta = document.getElementById('tiktok-env-textarea');
    const btn = document.getElementById('tiktok-import-btn');
    const rawEnvText = ta.value.trim();
    if (!rawEnvText) {
      showToast('Paste your TIKTOK_* lines first');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      const idToken = await user.getIdToken();
      const resp = await fetch('/api/tiktok/import-env', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ rawEnvText }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        showToast(data.error || 'Failed to save credentials');
      } else {
        ta.value = '';
        tiktokStatus = data;
        renderAuthControls();
        renderTikTokModal();
        showToast(`Synced ${data.connectedCount}/${data.totalAccounts} TikTok accounts ✓`);
      }
    } catch {
      showToast('Network error saving credentials');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save & Sync Accounts';
    }
  };

  document.getElementById('tiktok-connect-code-btn').onclick = async () => {
    const user = await ensureSignedIn();
    if (!user) return;
    const account = document.getElementById('tiktok-code-account').value;
    const codeInput = document.getElementById('tiktok-code-input');
    const btn = document.getElementById('tiktok-connect-code-btn');
    const authCode = codeInput.value.trim();
    if (!authCode) {
      showToast('Paste an authorization code first');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Connecting...';
    try {
      const idToken = await user.getIdToken();
      const resp = await fetch('/api/tiktok/connect-code', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ account, authCode }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        showToast(data.error || 'Code exchange failed');
      } else {
        codeInput.value = '';
        tiktokStatus = data;
        renderAuthControls();
        renderTikTokModal();
        showToast(`Connected Account ${account} ✓`);
      }
    } catch {
      showToast('Network error connecting account');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Exchange & Connect';
    }
  };

  document.getElementById('hide-used-toggle').onchange = (e) => {
    hideUsed = e.target.checked;
    render();
  };

  const [cfgResp, catResp] = await Promise.all([
    fetch('/firebase-applet-config.json'),
    fetch('/api/catalog/preview'),
  ]);
  const firebaseConfig = await cfgResp.json();
  const catData = await catResp.json();
  previewCatalog = catData.products || [];
  editorSlugs = new Set(catData.editorSlugs || []);

  // Initial read-only preview before sign-in
  products = previewCatalog.map((item) => ({
    ...item,
    slug: item.id,
    _docId: null,
  }));
  if (products.length > 0) activeSlug = products[0].slug;
  render();

  const fbApp = initializeApp(firebaseConfig);
  auth = getAuth(fbApp);
  db = getFirestore(fbApp, firebaseConfig.firestoreDatabaseId);

  onAuthStateChanged(auth, (user) => {
    currentUser = user;
    if (unsubProducts) {
      unsubProducts();
      unsubProducts = null;
    }

    if (!user) {
      tiktokStatus = null;
      products = previewCatalog.map((item) => ({
        ...item,
        slug: item.id,
        _docId: null,
      }));
      showBanner('Sign in with Google to save your checks, used flags, and upload TikTok drafts.', false);
      render();
      return;
    }

    showBanner('');
    fetchTikTokStatus();
    const q = query(collection(db, 'products'), where('ownerId', '==', user.uid));
    let seededOnce = false;
    unsubProducts = onSnapshot(
      q,
      async (snapshot) => {
        const docs = snapshot.docs.map((d) => ({
          ...d.data(),
          _docId: d.id,
        }));
        if (!seededOnce) {
          seededOnce = true;
          await seedMissingProducts(user, docs);
        }
        if (docs.length > 0) {
          const orderMap = new Map(previewCatalog.map((c, idx) => [c.id, idx]));
          docs.sort((a, b) => {
            const ia = orderMap.has(a.slug) ? orderMap.get(a.slug) : 999;
            const ib = orderMap.has(b.slug) ? orderMap.get(b.slug) : 999;
            return ia - ib || a.name.localeCompare(b.name);
          });
          products = docs;
          if (!products.some((p) => p.slug === activeSlug)) {
            activeSlug = products[0].slug;
          }
          render();
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'products')
    );
  });
}

boot().catch((err) => {
  console.error('Boot error:', err);
  showBanner('Failed to initialize the board. Please reload the page.', false);
});
