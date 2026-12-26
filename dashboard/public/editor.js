// Interactive POC Timeline Editor (CapCut-style movable clips, transitions between clips, zoomable ruler)

const TRANSITIONS = [
  { key: 'cut', label: 'Cut', short: 'Cut', icon: '·', badgeClass: 'bg-zinc-800 text-zinc-400 border-zinc-700' },
  { key: 'fade', label: 'Fade', short: 'Fade', icon: '◐', badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  { key: 'slide_left', label: 'Slide Left', short: 'Slide L', icon: '←', badgeClass: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
  { key: 'slide_up', label: 'Slide Up', short: 'Slide U', icon: '↑', badgeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40' },
  { key: 'wipe', label: 'Wipe', short: 'Wipe', icon: '◧', badgeClass: 'bg-violet-500/20 text-violet-300 border-violet-500/40' },
  { key: 'zoom_dip', label: 'Zoom Dip', short: 'Zoom', icon: '⊕', badgeClass: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
];

const SPEEDS = [1.0, 1.2, 1.35, 1.5, 1.75, 2.0];

function getTransitionMeta(key) {
  return TRANSITIONS.find((t) => t.key === key) || TRANSITIONS[0];
}

function clipOutputDuration(clip) {
  const raw = Math.max(0.2, Number(clip.end) - Number(clip.start));
  const spd = Math.max(0.5, Number(clip.speed) || 1.0);
  return raw / spd;
}

function fmtSec(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.0';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

export function createTimelineEditor(deps) {
  let state = {
    product: null,
    editorConfig: null,
    activePostId: 'v1',
    clips: [],
    selectedClipIdx: 0,
    zoomPxPerSec: 58,
    isDirty: false,
    isPlaying: false,
    isMuted: false,
    currentTimelineTime: 0,
    activeTransitionIdx: null, // clip index whose transitionAfter picker is open
    dragSourceIdx: null,
    saving: false,
    proxyLoadedUrl: '',
  };

  let videoEl = null;
  let canvasEl = null;
  let trBadgeEl = null;
  let rafId = null;
  let rootContainer = null;
  let transitionToken = 0;
  let trBadgeTimer = null;
  let seekFallbackTimer = null;
  let seekingClip = false;
  let pendingTransition = null;
  let pinchStartDist = null;
  let pinchStartZoom = 58;

  function computeLayout() {
    let cursor = 0;
    const segments = state.clips.map((clip, idx) => {
      const dur = clipOutputDuration(clip);
      const seg = { idx, clip, tlStart: cursor, tlEnd: cursor + dur, dur };
      cursor += dur;
      return seg;
    });
    return { segments, totalDuration: cursor };
  }

  function cloneClips(list) {
    return (list || []).map((c, idx) => ({
      id: c.id || `c${idx + 1}`,
      start: Number(c.start),
      end: Number(c.end),
      speed: Number(c.speed || 1.0),
      label: String(c.label || `Clip ${idx + 1}`),
      transitionAfter: String(c.transitionAfter || 'cut'),
      thumbUrl: String(c.thumbUrl || ''),
    }));
  }

  function getActivePost() {
    if (!state.product) return null;
    return (
      (state.product.posts || []).find((p) => p.id === state.activePostId) ||
      (state.product.posts || [])[0] ||
      null
    );
  }

  function loadPostClips(postId, forceOriginal = false) {
    stopPlayback();
    state.activePostId = postId;
    state.selectedClipIdx = 0;
    state.activeTransitionIdx = null;
    state.currentTimelineTime = 0;

    const post = getActivePost();
    const basePlan = state.editorConfig?.plans?.[postId];
    if (!forceOriginal && post && Array.isArray(post.editorClips) && post.editorClips.length > 0) {
      state.clips = cloneClips(post.editorClips);
      state.isDirty = false;
    } else if (basePlan && Array.isArray(basePlan.clips)) {
      state.clips = cloneClips(basePlan.clips);
      state.isDirty = Boolean(forceOriginal);
    } else {
      state.clips = [];
      state.isDirty = false;
    }
    syncVideoToTimelineTime(0, false);
  }

  function clearSeekFallback() {
    if (seekFallbackTimer) {
      clearTimeout(seekFallbackTimer);
      seekFallbackTimer = null;
    }
  }

  function captureOutgoingFrameToCanvas() {
    if (!videoEl || !canvasEl || !videoEl.videoWidth || !videoEl.videoHeight) return false;
    try {
      canvasEl.width = videoEl.videoWidth;
      canvasEl.height = videoEl.videoHeight;
      const ctx = canvasEl.getContext('2d');
      if (!ctx) return false;
      ctx.drawImage(videoEl, 0, 0, canvasEl.width, canvasEl.height);
      canvasEl.style.transition = 'none';
      canvasEl.style.opacity = '1';
      canvasEl.style.transform = 'none';
      canvasEl.style.clipPath = 'none';
      canvasEl.style.webkitClipPath = 'none';
      canvasEl.classList.remove('hidden');
      return true;
    } catch {
      return false;
    }
  }

  function hideTransitionCanvas() {
    transitionToken += 1;
    if (!canvasEl) return;
    canvasEl.classList.add('hidden');
    canvasEl.style.transition = 'none';
    canvasEl.style.opacity = '1';
    canvasEl.style.transform = 'none';
    canvasEl.style.clipPath = 'none';
    canvasEl.style.webkitClipPath = 'none';
  }

  function resetVideoTransform() {
    if (!videoEl) return;
    videoEl.style.transition = 'none';
    videoEl.style.opacity = '1';
    videoEl.style.transform = 'none';
    videoEl.style.clipPath = 'none';
    videoEl.style.webkitClipPath = 'none';
  }

  function showTransitionIndicator(trKey) {
    if (!trBadgeEl) return;
    if (trBadgeTimer) {
      clearTimeout(trBadgeTimer);
      trBadgeTimer = null;
    }
    if (!trKey || trKey === 'cut') {
      trBadgeEl.classList.add('hidden');
      return;
    }
    const meta = getTransitionMeta(trKey);
    trBadgeEl.textContent = `${meta.icon} ${meta.label}`;
    trBadgeEl.classList.remove('hidden');
    trBadgeTimer = setTimeout(() => {
      if (trBadgeEl) trBadgeEl.classList.add('hidden');
      trBadgeTimer = null;
    }, 650);
  }

  function runDualLayerTransition(trKey) {
    if (!videoEl || !canvasEl) return;
    if (!trKey || trKey === 'cut') {
      hideTransitionCanvas();
      resetVideoTransform();
      return;
    }

    const myToken = ++transitionToken;
    showTransitionIndicator(trKey);
    const durMs = trKey === 'zoom_dip' ? 340 : 380;
    const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';

    // Prepare incoming video & outgoing canvas initial states BEFORE animating
    videoEl.style.transition = 'none';
    canvasEl.style.transition = 'none';
    canvasEl.style.opacity = '1';
    canvasEl.style.transform = 'none';
    canvasEl.style.clipPath = 'none';
    canvasEl.style.webkitClipPath = 'none';

    if (trKey === 'fade') {
      videoEl.style.opacity = '1';
      videoEl.style.transform = 'none';
    } else if (trKey === 'slide_left') {
      videoEl.style.transform = 'translateX(100%)';
      videoEl.style.opacity = '1';
    } else if (trKey === 'slide_up') {
      videoEl.style.transform = 'translateY(100%)';
      videoEl.style.opacity = '1';
    } else if (trKey === 'wipe') {
      videoEl.style.opacity = '1';
      videoEl.style.transform = 'none';
      canvasEl.style.clipPath = 'inset(0 0 0 0)';
      canvasEl.style.webkitClipPath = 'inset(0 0 0 0)';
    } else if (trKey === 'zoom_dip') {
      videoEl.style.transform = 'scale(0.84)';
      videoEl.style.opacity = '0.3';
    }

    // Force layout flush so the initial transform/clip-path registers before transitioning
    void canvasEl.offsetWidth;

    requestAnimationFrame(() => {
      if (myToken !== transitionToken || !videoEl || !canvasEl) return;
      canvasEl.style.transition = `transform ${durMs}ms ${ease}, opacity ${durMs}ms ${ease}, clip-path ${durMs}ms ${ease}, -webkit-clip-path ${durMs}ms ${ease}`;
      videoEl.style.transition = `transform ${durMs}ms ${ease}, opacity ${durMs}ms ${ease}`;

      if (trKey === 'fade') {
        canvasEl.style.opacity = '0';
      } else if (trKey === 'slide_left') {
        canvasEl.style.transform = 'translateX(-100%)';
        videoEl.style.transform = 'translateX(0)';
      } else if (trKey === 'slide_up') {
        canvasEl.style.transform = 'translateY(-100%)';
        videoEl.style.transform = 'translateY(0)';
      } else if (trKey === 'wipe') {
        canvasEl.style.clipPath = 'inset(0 0 0 100%)';
        canvasEl.style.webkitClipPath = 'inset(0 0 0 100%)';
      } else if (trKey === 'zoom_dip') {
        canvasEl.style.transform = 'scale(1.28)';
        canvasEl.style.opacity = '0';
        videoEl.style.transform = 'scale(1)';
        videoEl.style.opacity = '1';
      }

      setTimeout(() => {
        if (myToken !== transitionToken) return;
        hideTransitionCanvas();
        resetVideoTransform();
      }, durMs + 35);
    });
  }

  function finishPendingSeek() {
    clearSeekFallback();
    seekingClip = false;
    if (pendingTransition) {
      const tr = pendingTransition;
      pendingTransition = null;
      runDualLayerTransition(tr);
    } else {
      hideTransitionCanvas();
    }
    if (state.isPlaying && videoEl && videoEl.paused) {
      videoEl.play().catch(() => {});
    }
  }

  function performVideoSeek(targetSec, transitionKey = null) {
    if (!videoEl) return;
    clearSeekFallback();
    const safeTarget = Math.max(0, targetSec);
    const alreadyAtTarget =
      videoEl.readyState >= 2 && Math.abs(videoEl.currentTime - safeTarget) < 0.015;

    if (transitionKey) {
      const captured = captureOutgoingFrameToCanvas();
      pendingTransition = captured ? transitionKey : null;
      if (!captured) hideTransitionCanvas();
    } else {
      pendingTransition = null;
      hideTransitionCanvas();
    }

    if (alreadyAtTarget) {
      finishPendingSeek();
      return;
    }

    seekingClip = true;
    seekFallbackTimer = setTimeout(() => {
      if (seekingClip) {
        finishPendingSeek();
      }
    }, 900);

    try {
      videoEl.currentTime = safeTarget;
    } catch {
      clearSeekFallback();
      seekingClip = false;
      pendingTransition = null;
      hideTransitionCanvas();
    }
  }

  function previewTransitionAtBoundary(clipIdx) {
    // Play last ~0.85s of Clip A right through the chosen transition into Clip B
    const { segments } = computeLayout();
    const segA = segments[clipIdx];
    const segB = segments[clipIdx + 1];
    if (!segA || !segB || !videoEl) return;

    stopPlayback();
    state.selectedClipIdx = clipIdx;
    const preRollStart = Math.max(segA.clip.start, segA.clip.end - 0.85 * (segA.clip.speed || 1.0));
    state.currentTimelineTime =
      segA.tlStart + Math.max(0, (preRollStart - segA.clip.start) / (segA.clip.speed || 1.0));
    videoEl.playbackRate = segA.clip.speed || 1.0;
    state.isPlaying = true;
    performVideoSeek(preRollStart, null);
    videoEl.play().catch(() => {
      state.isPlaying = false;
      updatePlayheadUI();
    });
    startLoop();
    highlightSelectedClipInDom();
    updatePlayheadUI();
  }

  function seekToClip(idx, autoPlay = false, transitionKey = null) {
    const { segments } = computeLayout();
    const seg = segments[idx];
    if (!seg) return;
    state.selectedClipIdx = idx;
    state.currentTimelineTime = seg.tlStart;
    if (videoEl) {
      videoEl.playbackRate = seg.clip.speed || 1.0;
      if (autoPlay) state.isPlaying = true;
      performVideoSeek(seg.clip.start, transitionKey);
      if (autoPlay) {
        videoEl.play().catch(() => {
          state.isPlaying = false;
          updatePlayheadUI();
        });
        startLoop();
      }
    }
    updatePlayheadUI();
    highlightSelectedClipInDom();
  }

  function syncVideoToTimelineTime(tlTime, autoPlay = false) {
    const { segments, totalDuration } = computeLayout();
    if (segments.length === 0) return;
    const clamped = Math.max(0, Math.min(totalDuration - 0.01, tlTime));
    const seg = segments.find((s) => clamped >= s.tlStart && clamped < s.tlEnd) || segments[segments.length - 1];
    state.selectedClipIdx = seg.idx;
    state.currentTimelineTime = clamped;
    const offsetInSeg = (clamped - seg.tlStart) * (seg.clip.speed || 1.0);
    const srcTime = Math.min(seg.clip.end - 0.02, seg.clip.start + offsetInSeg);
    if (videoEl) {
      videoEl.playbackRate = seg.clip.speed || 1.0;
      if (autoPlay) state.isPlaying = true;
      performVideoSeek(Math.max(0, srcTime), null);
      if (autoPlay) {
        videoEl.play().catch(() => {
          state.isPlaying = false;
          updatePlayheadUI();
        });
        startLoop();
      }
    }
    updatePlayheadUI();
    highlightSelectedClipInDom();
  }

  function stopPlayback() {
    state.isPlaying = false;
    clearSeekFallback();
    seekingClip = false;
    pendingTransition = null;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (videoEl) {
      videoEl.pause();
    }
    hideTransitionCanvas();
    resetVideoTransform();
    updatePlayheadUI();
  }

  function startLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    const tick = () => {
      if (!state.isPlaying || !videoEl) return;
      if (seekingClip) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const { segments } = computeLayout();
      const seg = segments[state.selectedClipIdx];
      if (!seg) {
        stopPlayback();
        return;
      }

      const ct = videoEl.currentTime;
      const elapsedInSeg = Math.max(0, (ct - seg.clip.start) / (seg.clip.speed || 1.0));
      state.currentTimelineTime = Math.min(seg.tlEnd, seg.tlStart + elapsedInSeg);

      if (ct >= seg.clip.end - 0.05) {
        const nextIdx = seg.idx + 1;
        if (nextIdx < segments.length) {
          const trKey = seg.clip.transitionAfter || 'cut';
          const nextSeg = segments[nextIdx];
          state.selectedClipIdx = nextIdx;
          state.currentTimelineTime = nextSeg.tlStart;
          videoEl.playbackRate = nextSeg.clip.speed || 1.0;
          performVideoSeek(nextSeg.clip.start, trKey);
          highlightSelectedClipInDom();
        } else {
          stopPlayback();
          state.currentTimelineTime = 0;
          state.selectedClipIdx = 0;
          updatePlayheadUI();
          return;
        }
      }

      updatePlayheadUI();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function updatePlayheadUI() {
    if (!rootContainer) return;
    const { segments, totalDuration } = computeLayout();
    const seg = segments[state.selectedClipIdx];
    const playBtn = rootContainer.querySelector('#ed-play-btn');
    const pausedBadge = rootContainer.querySelector('#ed-paused-overlay');
    const readout = rootContainer.querySelector('#ed-readout');
    const playheadEl = rootContainer.querySelector('#ed-playhead');

    if (playBtn) playBtn.innerHTML = state.isPlaying ? '&#10074;&#10074;' : '&#9654;';
    if (pausedBadge) {
      pausedBadge.classList.toggle('opacity-0', state.isPlaying);
      pausedBadge.classList.toggle('opacity-100', !state.isPlaying);
    }
    if (readout) {
      const clipNum = seg ? `${seg.idx + 1}/${segments.length}` : '0/0';
      const spd = seg ? `${seg.clip.speed}x` : '1x';
      readout.textContent = `Clip ${clipNum} · ${fmtSec(state.currentTimelineTime)} / ${fmtSec(totalDuration)} · ${spd}`;
    }
    if (playheadEl) {
      // Compute pixel X position along the track (accounting for transition pills between clips)
      const trackEl = rootContainer.querySelector('#ed-track');
      const activeBlock = trackEl?.querySelector(`[data-clip-idx="${state.selectedClipIdx}"]`);
      if (activeBlock && seg) {
        const ratio = seg.dur > 0 ? Math.max(0, Math.min(1, (state.currentTimelineTime - seg.tlStart) / seg.dur)) : 0;
        const px = activeBlock.offsetLeft + ratio * activeBlock.offsetWidth;
        playheadEl.style.transform = `translateX(${px}px)`;
      }
    }
  }

  function highlightSelectedClipInDom() {
    if (!rootContainer) return;
    rootContainer.querySelectorAll('[data-clip-idx]').forEach((el) => {
      const idx = Number(el.getAttribute('data-clip-idx'));
      el.classList.toggle('ring-2', idx === state.selectedClipIdx);
      el.classList.toggle('ring-amber-400', idx === state.selectedClipIdx);
      el.classList.toggle('border-amber-400', idx === state.selectedClipIdx);
    });
    renderInspector();
  }

  function moveClip(fromIdx, toIdx) {
    if (fromIdx === toIdx || toIdx < 0 || toIdx >= state.clips.length) return;
    const [moved] = state.clips.splice(fromIdx, 1);
    state.clips.splice(toIdx, 0, moved);
    state.clips[state.clips.length - 1].transitionAfter = 'cut';
    state.selectedClipIdx = toIdx;
    state.isDirty = true;
    renderTimelineTrack();
    renderInspector();
    renderHeaderStatus();
    seekToClip(toIdx, false);
  }

  async function saveTimeline() {
    const post = getActivePost();
    if (!post || !state.product) return;
    state.saving = true;
    renderHeaderStatus();
    try {
      const savedAt = new Date().toISOString();
      const nextPosts = (state.product.posts || []).map((p) =>
        p.id === post.id
          ? {
              ...p,
              editorClips: cloneClips(state.clips),
              editorDirty: true,
              editorSavedAt: savedAt,
            }
          : p
      );
      await deps.updateProductFields(state.product, { posts: nextPosts });
      state.isDirty = false;
      deps.showToast('Timeline order & transitions saved ✓');
    } finally {
      state.saving = false;
      renderHeaderStatus();
    }
  }

  function renderHeaderStatus() {
    if (!rootContainer) return;
    const post = getActivePost();
    const badge = rootContainer.querySelector('#ed-status-badge');
    const saveBtn = rootContainer.querySelector('#ed-save-btn');
    if (badge) {
      if (state.isDirty) {
        badge.textContent = 'Unsaved edits';
        badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40';
      } else if (post?.editorDirty) {
        badge.textContent = 'Saved · Needs Re-render';
        badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-500/20 text-sky-300 border border-sky-500/40';
      } else {
        badge.textContent = 'Original Plan';
        badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-800 text-zinc-400 border border-zinc-700';
      }
    }
    if (saveBtn) {
      saveBtn.disabled = state.saving || state.clips.length === 0;
      saveBtn.textContent = state.saving ? 'Saving...' : state.isDirty ? 'Save Changes' : 'Save';
    }
  }

  function renderTimelineTrack() {
    if (!rootContainer) return;
    const rulerEl = rootContainer.querySelector('#ed-ruler');
    const trackEl = rootContainer.querySelector('#ed-track');
    const zoomLabel = rootContainer.querySelector('#ed-zoom-label');
    const zoomSlider = rootContainer.querySelector('#ed-zoom-slider');
    if (!rulerEl || !trackEl) return;

    if (zoomLabel) zoomLabel.textContent = `${Math.round((state.zoomPxPerSec / 58) * 100)}%`;
    if (zoomSlider) zoomSlider.value = String(state.zoomPxPerSec);

    const { segments, totalDuration } = computeLayout();
    trackEl.innerHTML = '';

    segments.forEach((seg, idx) => {
      const widthPx = Math.max(58, Math.round(seg.dur * state.zoomPxPerSec));
      const clip = seg.clip;

      const block = document.createElement('div');
      block.setAttribute('data-clip-idx', String(idx));
      block.draggable = true;
      block.style.width = `${widthPx}px`;
      block.className = `relative h-20 rounded-xl border bg-zinc-900 overflow-hidden shrink-0 cursor-grab active:cursor-grabbing select-none transition ${
        idx === state.selectedClipIdx
          ? 'ring-2 ring-amber-400 border-amber-400'
          : 'border-zinc-700/90 hover:border-zinc-500'
      }`;

      if (clip.thumbUrl) {
        const bg = document.createElement('img');
        bg.src = clip.thumbUrl;
        bg.alt = clip.label;
        bg.draggable = false;
        bg.className = 'absolute inset-0 w-full h-full object-cover opacity-55 pointer-events-none';
        block.appendChild(bg);
      }

      const grad = document.createElement('div');
      grad.className = 'absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-black/50 pointer-events-none';
      block.appendChild(grad);

      const inner = document.createElement('div');
      inner.className = 'relative z-10 h-full p-1.5 flex flex-col justify-between pointer-events-none';

      const topRow = document.createElement('div');
      topRow.className = 'flex items-center justify-between gap-1';
      const idxPill = document.createElement('span');
      idxPill.className = 'px-1 py-0.5 rounded bg-black/70 text-[10px] font-bold text-zinc-100';
      idxPill.textContent = `#${idx + 1}`;
      const spdPill = document.createElement('span');
      spdPill.className = 'px-1 py-0.5 rounded bg-black/70 text-[9px] font-mono text-amber-300';
      spdPill.textContent = `${clip.speed}x`;
      topRow.appendChild(idxPill);
      topRow.appendChild(spdPill);

      const bottomRow = document.createElement('div');
      bottomRow.className = 'space-y-0.5';
      const lbl = document.createElement('p');
      lbl.className = 'text-[10px] font-medium text-zinc-100 truncate leading-tight';
      lbl.textContent = clip.label;
      const durTxt = document.createElement('p');
      durTxt.className = 'text-[9px] font-mono text-zinc-300';
      durTxt.textContent = `${seg.dur.toFixed(1)}s`;
      bottomRow.appendChild(lbl);
      bottomRow.appendChild(durTxt);

      inner.appendChild(topRow);
      inner.appendChild(bottomRow);
      block.appendChild(inner);

      block.onclick = () => {
        state.activeTransitionIdx = null;
        renderTransitionPicker();
        seekToClip(idx, false);
      };

      // Desktop HTML5 Drag & Drop reorder
      block.addEventListener('dragstart', (e) => {
        state.dragSourceIdx = idx;
        block.classList.add('opacity-40');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(idx));
      });
      block.addEventListener('dragend', () => {
        block.classList.remove('opacity-40');
        state.dragSourceIdx = null;
        trackEl.querySelectorAll('.ed-drop-target').forEach((n) => n.classList.remove('ed-drop-target', 'ring-2', 'ring-sky-400'));
      });
      block.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (state.dragSourceIdx !== null && state.dragSourceIdx !== idx) {
          block.classList.add('ed-drop-target', 'ring-2', 'ring-sky-400');
        }
      });
      block.addEventListener('dragleave', () => {
        block.classList.remove('ed-drop-target', 'ring-2', 'ring-sky-400');
      });
      block.addEventListener('drop', (e) => {
        e.preventDefault();
        block.classList.remove('ed-drop-target', 'ring-2', 'ring-sky-400');
        if (state.dragSourceIdx !== null && state.dragSourceIdx !== idx) {
          moveClip(state.dragSourceIdx, idx);
        }
      });

      trackEl.appendChild(block);

      // Clickable Transition Node positioned strictly BETWEEN clips
      if (idx < segments.length - 1) {
        const trMeta = getTransitionMeta(clip.transitionAfter);
        const trBtn = document.createElement('button');
        trBtn.type = 'button';
        trBtn.title = `Transition after clip #${idx + 1}: ${trMeta.label}`;
        trBtn.className = `shrink-0 h-11 px-1.5 rounded-lg border flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition hover:scale-105 ${trMeta.badgeClass} ${
          state.activeTransitionIdx === idx ? 'ring-2 ring-white' : ''
        }`;
        trBtn.innerHTML = `<span class="text-xs leading-none">${trMeta.icon}</span><span class="text-[8px] leading-none">${trMeta.short}</span>`;
        trBtn.onclick = (e) => {
          e.stopPropagation();
          state.activeTransitionIdx = state.activeTransitionIdx === idx ? null : idx;
          renderTimelineTrack();
          renderTransitionPicker();
        };
        trackEl.appendChild(trBtn);
      }
    });

    // Dynamic Time Ruler synced to total track width
    rulerEl.innerHTML = '';
    const totalTrackPx = Math.max(trackEl.scrollWidth, Math.ceil(totalDuration * state.zoomPxPerSec));
    rulerEl.style.width = `${totalTrackPx}px`;
    const stepSec = state.zoomPxPerSec >= 100 ? 1 : state.zoomPxPerSec >= 55 ? 2 : 5;
    for (let t = 0; t <= Math.ceil(totalDuration); t += stepSec) {
      const ratio = totalDuration > 0 ? t / totalDuration : 0;
      const tick = document.createElement('span');
      tick.style.left = `${Math.round(ratio * totalTrackPx)}px`;
      tick.className = 'absolute top-0 text-[10px] font-mono text-zinc-500 border-l border-zinc-700 pl-1 select-none';
      tick.textContent = `${t}s`;
      rulerEl.appendChild(tick);
    }

    rulerEl.onclick = (e) => {
      const rect = rulerEl.getBoundingClientRect();
      const x = Math.max(0, e.clientX - rect.left);
      const targetSec = totalDuration > 0 ? (x / rect.width) * totalDuration : 0;
      syncVideoToTimelineTime(targetSec, false);
    };

    updatePlayheadUI();
  }

  function renderTransitionPicker() {
    if (!rootContainer) return;
    const picker = rootContainer.querySelector('#ed-transition-picker');
    if (!picker) return;

    if (state.activeTransitionIdx === null || !state.clips[state.activeTransitionIdx]) {
      picker.classList.add('hidden');
      picker.innerHTML = '';
      return;
    }

    const idx = state.activeTransitionIdx;
    const clip = state.clips[idx];
    picker.classList.remove('hidden');
    picker.innerHTML = '';

    const hdr = document.createElement('div');
    hdr.className = 'flex flex-wrap items-center justify-between gap-2';
    hdr.innerHTML = `<span class="text-xs font-semibold text-zinc-100">Transition between Clip #${idx + 1} &rarr; Clip #${idx + 2}</span>`;
    const hdrActions = document.createElement('div');
    hdrActions.className = 'flex items-center gap-1.5';
    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'text-[11px] px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 font-medium';
    previewBtn.innerHTML = '&#9654; Preview';
    previewBtn.onclick = () => previewTransitionAtBoundary(idx);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'text-[11px] px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300';
    closeBtn.textContent = 'Done';
    closeBtn.onclick = () => {
      state.activeTransitionIdx = null;
      renderTimelineTrack();
      renderTransitionPicker();
    };
    hdrActions.appendChild(previewBtn);
    hdrActions.appendChild(closeBtn);
    hdr.appendChild(hdrActions);
    picker.appendChild(hdr);

    const pills = document.createElement('div');
    pills.className = 'flex flex-wrap items-center gap-1.5';
    TRANSITIONS.forEach((tr) => {
      const isSelected = clip.transitionAfter === tr.key;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isSelected
        ? 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-400 text-zinc-950 transition'
        : 'px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 transition';
      btn.textContent = `${tr.icon} ${tr.label}`;
      btn.onclick = () => {
        clip.transitionAfter = tr.key;
        state.isDirty = true;
        renderTimelineTrack();
        renderTransitionPicker();
        renderHeaderStatus();
        previewTransitionAtBoundary(idx);
      };
      pills.appendChild(btn);
    });
    picker.appendChild(pills);

    const applyAllBtn = document.createElement('button');
    applyAllBtn.type = 'button';
    applyAllBtn.className = 'text-[11px] text-amber-300 hover:text-amber-200 underline';
    applyAllBtn.textContent = `Apply "${getTransitionMeta(clip.transitionAfter).label}" to all clip transitions`;
    applyAllBtn.onclick = () => {
      const chosen = clip.transitionAfter;
      state.clips.forEach((c, i) => {
        if (i < state.clips.length - 1) c.transitionAfter = chosen;
      });
      state.isDirty = true;
      renderTimelineTrack();
      renderHeaderStatus();
      deps.showToast(`Applied ${getTransitionMeta(chosen).label} to all transitions`);
    };
    picker.appendChild(applyAllBtn);
  }

  function renderInspector() {
    if (!rootContainer) return;
    const wrap = rootContainer.querySelector('#ed-inspector');
    if (!wrap) return;
    const clip = state.clips[state.selectedClipIdx];
    if (!clip) {
      wrap.innerHTML = '<p class="text-xs text-zinc-500">Select a clip on the timeline to edit.</p>';
      return;
    }

    const idx = state.selectedClipIdx;
    wrap.innerHTML = '';

    // Row 1: Clip Title + Move Left / Move Right / Duplicate / Delete
    const row1 = document.createElement('div');
    row1.className = 'flex flex-wrap items-center justify-between gap-2';

    const title = document.createElement('div');
    title.className = 'min-w-0';
    title.innerHTML = `<span class="text-xs font-semibold text-zinc-100">Clip #${idx + 1}</span> <span class="text-xs text-zinc-400">· ${clip.label}</span>`;

    const moveBtns = document.createElement('div');
    moveBtns.className = 'flex flex-wrap items-center gap-1.5';

    const mkBtn = (text, onClick, disabled = false, danger = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.disabled = disabled;
      b.className = danger
        ? 'px-2.5 py-1 rounded-lg text-xs font-medium border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 disabled:opacity-40 transition'
        : 'px-2.5 py-1 rounded-lg text-xs font-semibold border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 disabled:opacity-40 transition';
      b.textContent = text;
      b.onclick = onClick;
      return b;
    };

    moveBtns.appendChild(mkBtn('◀ Move Left', () => moveClip(idx, idx - 1), idx === 0));
    moveBtns.appendChild(mkBtn('Move Right ▶', () => moveClip(idx, idx + 1), idx === state.clips.length - 1));
    moveBtns.appendChild(
      mkBtn('Duplicate', () => {
        const copy = { ...clip, id: `c${Date.now()}` };
        state.clips.splice(idx + 1, 0, copy);
        state.selectedClipIdx = idx + 1;
        state.isDirty = true;
        renderTimelineTrack();
        renderInspector();
        renderHeaderStatus();
      })
    );
    moveBtns.appendChild(
      mkBtn(
        'Delete',
        () => {
          if (state.clips.length <= 1) return;
          state.clips.splice(idx, 1);
          state.clips[state.clips.length - 1].transitionAfter = 'cut';
          state.selectedClipIdx = Math.max(0, Math.min(idx, state.clips.length - 1));
          state.isDirty = true;
          renderTimelineTrack();
          renderInspector();
          renderHeaderStatus();
          seekToClip(state.selectedClipIdx, false);
        },
        state.clips.length <= 1,
        true
      )
    );

    row1.appendChild(title);
    row1.appendChild(moveBtns);
    wrap.appendChild(row1);

    // Row 2: Trim Start / End + Speed Pills
    const row2 = document.createElement('div');
    row2.className = 'flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-800/80 text-xs';

    const trimWrap = document.createElement('div');
    trimWrap.className = 'flex flex-wrap items-center gap-3';

    const makeNudge = (labelText, field) => {
      const box = document.createElement('div');
      box.className = 'flex items-center gap-1';
      const lbl = document.createElement('span');
      lbl.className = 'text-zinc-400 text-[11px] mr-0.5';
      lbl.textContent = labelText;
      const minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'w-6 h-6 rounded bg-zinc-800 hover:bg-zinc-700 font-mono';
      minus.textContent = '-';
      const val = document.createElement('span');
      val.className = 'px-1.5 font-mono tabular-nums text-zinc-100';
      val.textContent = `${clip[field].toFixed(2)}s`;
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'w-6 h-6 rounded bg-zinc-800 hover:bg-zinc-700 font-mono';
      plus.textContent = '+';

      const applyDelta = (delta) => {
        const nextVal = Math.max(0, Number((clip[field] + delta).toFixed(2)));
        if (field === 'start' && nextVal < clip.end - 0.25) {
          clip.start = nextVal;
        } else if (field === 'end' && nextVal > clip.start + 0.25) {
          clip.end = nextVal;
        } else {
          return;
        }
        state.isDirty = true;
        renderTimelineTrack();
        renderInspector();
        renderHeaderStatus();
        seekToClip(idx, false);
      };
      minus.onclick = () => applyDelta(-0.1);
      plus.onclick = () => applyDelta(0.1);

      box.appendChild(lbl);
      box.appendChild(minus);
      box.appendChild(val);
      box.appendChild(plus);
      return box;
    };

    trimWrap.appendChild(makeNudge('In:', 'start'));
    trimWrap.appendChild(makeNudge('Out:', 'end'));

    const speedWrap = document.createElement('div');
    speedWrap.className = 'flex items-center gap-1 flex-wrap';
    const spdLbl = document.createElement('span');
    spdLbl.className = 'text-zinc-400 text-[11px] mr-1';
    spdLbl.textContent = 'Speed:';
    speedWrap.appendChild(spdLbl);

    SPEEDS.forEach((spd) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `${spd}x`;
      btn.className =
        Math.abs(clip.speed - spd) < 0.02
          ? 'px-2 py-0.5 rounded-md font-mono font-semibold bg-amber-400 text-zinc-950'
          : 'px-2 py-0.5 rounded-md font-mono bg-zinc-800 hover:bg-zinc-700 text-zinc-300';
      btn.onclick = () => {
        clip.speed = spd;
        state.isDirty = true;
        renderTimelineTrack();
        renderInspector();
        renderHeaderStatus();
        if (videoEl) videoEl.playbackRate = spd;
      };
      speedWrap.appendChild(btn);
    });

    row2.appendChild(trimWrap);
    row2.appendChild(speedWrap);
    wrap.appendChild(row2);
  }

  function mount(container, product, editorConfig, initialPostId = null) {
    stopPlayback();
    rootContainer = container;
    state.product = product;
    state.editorConfig = editorConfig;

    if (!editorConfig || !editorConfig.proxyDriveFileId || !editorConfig.plans) {
      container.innerHTML = `
        <div class="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 text-center space-y-2">
          <p class="text-sm font-semibold text-zinc-200">Timeline Editor POC is enabled for Brown Leather Sling Bag 01</p>
          <p class="text-xs text-zinc-400">Select <strong>Brown Leather Sling Bag 01</strong> in the product dropdown above to test the movable timeline, transitions, and zoom controls.</p>
        </div>
      `;
      return;
    }

    const posts = product.posts || [];
    const targetPostId =
      initialPostId && editorConfig.plans[initialPostId]
        ? initialPostId
        : state.activePostId && editorConfig.plans[state.activePostId]
        ? state.activePostId
        : Object.keys(editorConfig.plans)[0];

    container.innerHTML = `
      <div class="space-y-4">
        <!-- Top Editor Toolbar -->
        <div class="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3.5 flex flex-wrap items-center justify-between gap-2.5">
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <select id="ed-video-select" class="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-100 focus:outline-none focus:border-amber-400 max-w-[260px]"></select>
            <span id="ed-status-badge" class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-800 text-zinc-400">Original</span>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button id="ed-reset-btn" type="button" class="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-zinc-300 transition">Reset</button>
            <button id="ed-copy-render-btn" type="button" class="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 transition">Copy Re-render Prompt</button>
            <button id="ed-save-btn" type="button" class="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-amber-400 text-zinc-950 hover:bg-amber-300 transition disabled:opacity-50">Save</button>
          </div>
        </div>

        <!-- 9:16 Video Preview Stage -->
        <div class="rounded-2xl border border-zinc-800 bg-zinc-950 overflow-hidden max-w-sm mx-auto shadow-xl">
          <div id="ed-video-stage" class="relative bg-black flex items-center justify-center overflow-hidden cursor-pointer select-none" style="aspect-ratio: 9 / 16; max-height: 52dvh;">
            <video id="ed-video" playsinline preload="auto" class="w-full h-full object-contain"></video>
            <canvas id="ed-tr-canvas" class="hidden pointer-events-none absolute inset-0 w-full h-full object-contain z-10"></canvas>
            <span id="ed-tr-badge" class="hidden pointer-events-none absolute top-2 left-2 z-20 px-2 py-0.5 rounded-md bg-black/75 border border-amber-400/40 text-[10px] font-semibold text-amber-300 backdrop-blur-sm"></span>
            <div id="ed-paused-overlay" class="pointer-events-none absolute inset-0 z-20 flex items-center justify-center transition-opacity duration-150">
              <div class="w-12 h-12 rounded-full bg-black/55 border border-white/25 backdrop-blur-sm flex items-center justify-center text-white text-lg pl-0.5">&#9654;</div>
            </div>
          </div>

          <!-- Controls strictly BELOW preview frame -->
          <div class="px-3 py-2.5 border-t border-zinc-800 bg-zinc-900/90 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <button id="ed-prev-btn" type="button" class="px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200">&#9198;</button>
                <button id="ed-play-btn" type="button" class="w-8 h-7 rounded-md bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-bold flex items-center justify-center">&#9654;</button>
                <button id="ed-next-btn" type="button" class="px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200">&#9197;</button>
              </div>
              <span id="ed-readout" class="text-[11px] font-mono tabular-nums text-zinc-300 truncate">0:00.0</span>
              <button id="ed-mute-btn" type="button" class="px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 shrink-0">Sound</button>
            </div>
          </div>
        </div>

        <!-- Zoomable Timeline Card -->
        <div class="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3.5 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-xs text-zinc-300 font-semibold">Timeline <span class="text-zinc-500 font-normal">· Drag clips or tap &#8644; between clips</span></div>
            <div class="flex items-center gap-1.5 text-xs">
              <button id="ed-zoom-out" type="button" class="w-6 h-6 rounded-md bg-zinc-800 hover:bg-zinc-700 font-bold text-zinc-200">&minus;</button>
              <input id="ed-zoom-slider" type="range" min="22" max="160" value="58" class="w-24 sm:w-32 accent-amber-400 cursor-pointer" />
              <button id="ed-zoom-in" type="button" class="w-6 h-6 rounded-md bg-zinc-800 hover:bg-zinc-700 font-bold text-zinc-200">+</button>
              <span id="ed-zoom-label" class="text-[11px] font-mono text-zinc-400 w-9 text-right">100%</span>
            </div>
          </div>

          <!-- Horizontal Scrollable Ruler + Playhead + Clip/Transition Track -->
          <div id="ed-scroll-wrap" class="relative overflow-x-auto pb-2 pt-1">
            <div class="relative min-w-max">
              <div id="ed-ruler" class="relative h-5 border-b border-zinc-800 mb-2 cursor-pointer"></div>
              <div id="ed-playhead" class="pointer-events-none absolute top-0 bottom-0 left-0 z-20 w-0.5 bg-amber-400" style="transform: translateX(0px);">
                <div class="w-2.5 h-2.5 -ml-1 -mt-0.5 rounded-full bg-amber-400 shadow"></div>
              </div>
              <div id="ed-track" class="flex items-center gap-1.5 py-1"></div>
            </div>
          </div>

          <!-- Transition Picker (opens right under timeline when a transition node is tapped) -->
          <div id="ed-transition-picker" class="hidden rounded-xl border border-amber-400/40 bg-zinc-950 p-3 space-y-2.5"></div>

          <!-- Selected Clip Inspector (Mobile-Friendly Move Left/Right, Trim, Speed) -->
          <div id="ed-inspector" class="rounded-xl border border-zinc-800 bg-zinc-950/80 p-3 space-y-2.5"></div>
        </div>
      </div>
    `;

    // Populate video selector
    const sel = container.querySelector('#ed-video-select');
    posts.forEach((p) => {
      if (!editorConfig.plans[p.id]) return;
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `#${p.index} · ${p.displayName} (${p.videoFilename.replace('.mp4', '')})`;
      if (p.id === targetPostId) opt.selected = true;
      sel.appendChild(opt);
    });

    videoEl = container.querySelector('#ed-video');
    canvasEl = container.querySelector('#ed-tr-canvas');
    trBadgeEl = container.querySelector('#ed-tr-badge');
    videoEl.addEventListener('seeked', finishPendingSeek);
    videoEl.addEventListener('error', () => {
      clearSeekFallback();
      seekingClip = false;
      pendingTransition = null;
      hideTransitionCanvas();
    });
    const proxyUrl = `/api/videos/stream/${encodeURIComponent(editorConfig.proxyDriveFileId)}`;
    videoEl.src = proxyUrl;
    videoEl.muted = state.isMuted;
    state.proxyLoadedUrl = proxyUrl;

    const togglePlay = () => {
      if (state.isPlaying) {
        stopPlayback();
      } else {
        const { segments } = computeLayout();
        if (segments.length === 0) return;
        syncVideoToTimelineTime(state.currentTimelineTime, true);
      }
    };

    container.querySelector('#ed-video-stage').onclick = togglePlay;
    container.querySelector('#ed-play-btn').onclick = togglePlay;
    container.querySelector('#ed-prev-btn').onclick = () =>
      seekToClip(Math.max(0, state.selectedClipIdx - 1), state.isPlaying);
    container.querySelector('#ed-next-btn').onclick = () =>
      seekToClip(Math.min(state.clips.length - 1, state.selectedClipIdx + 1), state.isPlaying);

    const muteBtn = container.querySelector('#ed-mute-btn');
    muteBtn.onclick = () => {
      state.isMuted = !state.isMuted;
      if (videoEl) videoEl.muted = state.isMuted;
      muteBtn.textContent = state.isMuted ? 'Muted' : 'Sound';
    };

    sel.onchange = () => {
      loadPostClips(sel.value, false);
      renderTimelineTrack();
      renderTransitionPicker();
      renderInspector();
      renderHeaderStatus();
    };

    const setZoom = (val) => {
      state.zoomPxPerSec = Math.max(22, Math.min(160, Math.round(val)));
      renderTimelineTrack();
    };
    container.querySelector('#ed-zoom-out').onclick = () => setZoom(state.zoomPxPerSec - 16);
    container.querySelector('#ed-zoom-in').onclick = () => setZoom(state.zoomPxPerSec + 16);
    container.querySelector('#ed-zoom-slider').oninput = (e) => setZoom(Number(e.target.value));

    // Touch pinch-to-zoom on timeline scroll area
    const scrollWrap = container.querySelector('#ed-scroll-wrap');
    scrollWrap.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 2) {
          const dx = e.touches[0].clientX - e.touches[1].clientX;
          const dy = e.touches[0].clientY - e.touches[1].clientY;
          pinchStartDist = Math.hypot(dx, dy);
          pinchStartZoom = state.zoomPxPerSec;
        }
      },
      { passive: true }
    );
    scrollWrap.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length === 2 && pinchStartDist) {
          const dx = e.touches[0].clientX - e.touches[1].clientX;
          const dy = e.touches[0].clientY - e.touches[1].clientY;
          const dist = Math.hypot(dx, dy);
          setZoom(pinchStartZoom * (dist / pinchStartDist));
        }
      },
      { passive: true }
    );
    scrollWrap.addEventListener('touchend', () => {
      pinchStartDist = null;
    });

    container.querySelector('#ed-save-btn').onclick = saveTimeline;
    container.querySelector('#ed-reset-btn').onclick = () => {
      loadPostClips(state.activePostId, true);
      renderTimelineTrack();
      renderTransitionPicker();
      renderInspector();
      renderHeaderStatus();
      deps.showToast('Reset to original clip plan (click Save to persist)');
    };
    container.querySelector('#ed-copy-render-btn').onclick = () => {
      const post = getActivePost();
      if (!post) return;
      deps.copyText(
        `Re-render ${product.name} #${post.index} (${post.videoFilename}) using my saved Creator Studio Board timeline edits and upload to ${post.displayName}'s TikTok draft.`,
        'Copied re-render prompt'
      );
    };

    loadPostClips(targetPostId, false);
    renderTimelineTrack();
    renderTransitionPicker();
    renderInspector();
    renderHeaderStatus();
  }

  return {
    mount,
    stopPlayback,
  };
}
