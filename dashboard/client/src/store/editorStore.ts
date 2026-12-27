import { create } from 'zustand';
import { arrayMove } from '@dnd-kit/sortable';
import { cloneClips } from '@/lib/utils';
import type { EditorClip, TransitionKey } from '@/types/studio';

const MAX_HISTORY = 30;

interface EditorState {
  clips: EditorClip[];
  history: EditorClip[][];
  future: EditorClip[][];
  selectedClipIdx: number;
  activeTransitionIdx: number | null;
  zoomPxPerSec: number;
  isDirty: boolean;
  isMuted: boolean;

  loadClips: (clips: EditorClip[], dirty?: boolean) => void;
  setSelectedClipIdx: (idx: number) => void;
  setActiveTransitionIdx: (idx: number | null) => void;
  setZoomPxPerSec: (px: number) => void;
  setIsMuted: (muted: boolean) => void;
  reorderClipsById: (activeId: string, overId: string) => number | null;
  moveClip: (fromIdx: number, toIdx: number) => number | null;
  duplicateClip: (idx: number) => number | null;
  deleteClip: (idx: number) => number | null;
  nudgeClipTime: (idx: number, field: 'start' | 'end', delta: number) => boolean;
  snapshotForTrim: () => void;
  setClipEdgeLive: (
    idx: number,
    field: 'start' | 'end',
    nextVal: number,
    maxDuration?: number
  ) => number | null;
  setClipSpeed: (idx: number, speed: number) => void;
  setTransitionAfter: (idx: number, tr: TransitionKey) => void;
  applyTransitionToAll: (tr: TransitionKey) => void;
  undo: () => void;
  redo: () => void;
  markSaved: () => void;
}

function pushHistory(state: EditorState, nextClips: EditorClip[], nextSelectedIdx?: number) {
  const normalized = cloneClips(nextClips);
  if (normalized.length > 0) {
    normalized[normalized.length - 1].transitionAfter = 'cut';
  }
  const nextHistory = [...state.history.slice(-(MAX_HISTORY - 1)), cloneClips(state.clips)];
  const clampedIdx =
    nextSelectedIdx !== undefined
      ? Math.max(0, Math.min(nextSelectedIdx, Math.max(0, normalized.length - 1)))
      : Math.max(0, Math.min(state.selectedClipIdx, Math.max(0, normalized.length - 1)));
  return {
    clips: normalized,
    history: nextHistory,
    future: [],
    selectedClipIdx: clampedIdx,
    isDirty: true,
  };
}

export const useEditorStore = create<EditorState>((set, get) => ({
  clips: [],
  history: [],
  future: [],
  selectedClipIdx: 0,
  activeTransitionIdx: null,
  zoomPxPerSec: 68,
  isDirty: false,
  isMuted: false,

  loadClips: (clips, dirty = false) =>
    set({
      clips: cloneClips(clips),
      history: [],
      future: [],
      selectedClipIdx: 0,
      activeTransitionIdx: null,
      isDirty: dirty,
    }),

  setSelectedClipIdx: (idx) =>
    set((s) => ({
      selectedClipIdx: Math.max(0, Math.min(idx, Math.max(0, s.clips.length - 1))),
    })),

  setActiveTransitionIdx: (idx) => set({ activeTransitionIdx: idx }),

  setZoomPxPerSec: (px) =>
    set({ zoomPxPerSec: Math.max(22, Math.min(240, Math.round(px))) }),

  setIsMuted: (muted) => set({ isMuted: muted }),

  reorderClipsById: (activeId, overId) => {
    const state = get();
    const oldIndex = state.clips.findIndex((c) => c.id === activeId);
    const newIndex = state.clips.findIndex((c) => c.id === overId);
    if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return null;
    const moved = arrayMove(state.clips, oldIndex, newIndex);
    set(pushHistory(state, moved, newIndex));
    return newIndex;
  },

  moveClip: (fromIdx, toIdx) => {
    const state = get();
    if (fromIdx === toIdx || toIdx < 0 || toIdx >= state.clips.length) return null;
    const moved = arrayMove(state.clips, fromIdx, toIdx);
    set(pushHistory(state, moved, toIdx));
    return toIdx;
  },

  duplicateClip: (idx) => {
    const state = get();
    const clip = state.clips[idx];
    if (!clip) return null;
    const next = [...state.clips];
    const copy: EditorClip = {
      ...clip,
      id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    };
    next.splice(idx + 1, 0, copy);
    set(pushHistory(state, next, idx + 1));
    return idx + 1;
  },

  deleteClip: (idx) => {
    const state = get();
    if (state.clips.length <= 1 || !state.clips[idx]) return null;
    const next = state.clips.filter((_, i) => i !== idx);
    const targetIdx = Math.max(0, Math.min(idx, next.length - 1));
    set({
      ...pushHistory(state, next, targetIdx),
      activeTransitionIdx: null,
    });
    return targetIdx;
  },

  nudgeClipTime: (idx, field, delta) => {
    const state = get();
    const clip = state.clips[idx];
    if (!clip) return false;
    const nextVal = Math.max(0, Number((clip[field] + delta).toFixed(2)));
    if (field === 'start' && nextVal >= clip.end - 0.25) return false;
    if (field === 'end' && nextVal <= clip.start + 0.25) return false;
    const next = state.clips.map((c, i) => (i === idx ? { ...c, [field]: nextVal } : c));
    set(pushHistory(state, next, idx));
    return true;
  },

  snapshotForTrim: () =>
    set((state) => ({
      history: [...state.history.slice(-(MAX_HISTORY - 1)), cloneClips(state.clips)],
      future: [],
    })),

  setClipEdgeLive: (idx, field, rawVal, maxDuration) => {
    const state = get();
    const clip = state.clips[idx];
    if (!clip) return null;
    const upperBound =
      typeof maxDuration === 'number' && Number.isFinite(maxDuration) && maxDuration > 0
        ? maxDuration
        : 600;
    const rounded = Math.round(rawVal * 20) / 20; // 0.05s precision
    let clamped = rounded;
    if (field === 'start') {
      clamped = Math.max(0, Math.min(clip.end - 0.25, rounded));
    } else {
      clamped = Math.max(clip.start + 0.25, Math.min(upperBound, rounded));
    }
    clamped = Number(clamped.toFixed(2));
    if (Math.abs(clip[field] - clamped) < 0.005) return clamped;
    const next = state.clips.map((c, i) => (i === idx ? { ...c, [field]: clamped } : c));
    set({ clips: next, isDirty: true });
    return clamped;
  },

  setClipSpeed: (idx, speed) => {
    const state = get();
    if (!state.clips[idx]) return;
    const next = state.clips.map((c, i) => (i === idx ? { ...c, speed } : c));
    set(pushHistory(state, next, idx));
  },

  setTransitionAfter: (idx, tr) => {
    const state = get();
    if (!state.clips[idx]) return;
    const next = state.clips.map((c, i) => (i === idx ? { ...c, transitionAfter: tr } : c));
    set(pushHistory(state, next, state.selectedClipIdx));
  },

  applyTransitionToAll: (tr) => {
    const state = get();
    const next = state.clips.map((c, i) =>
      i < state.clips.length - 1 ? { ...c, transitionAfter: tr } : { ...c, transitionAfter: 'cut' as TransitionKey }
    );
    set(pushHistory(state, next, state.selectedClipIdx));
  },

  undo: () =>
    set((state) => {
      if (state.history.length === 0) return state;
      const previous = state.history[state.history.length - 1];
      return {
        clips: cloneClips(previous),
        history: state.history.slice(0, -1),
        future: [cloneClips(state.clips), ...state.future].slice(0, MAX_HISTORY),
        selectedClipIdx: Math.max(0, Math.min(state.selectedClipIdx, Math.max(0, previous.length - 1))),
        activeTransitionIdx: null,
        isDirty: true,
      };
    }),

  redo: () =>
    set((state) => {
      if (state.future.length === 0) return state;
      const next = state.future[0];
      return {
        clips: cloneClips(next),
        history: [...state.history, cloneClips(state.clips)].slice(-MAX_HISTORY),
        future: state.future.slice(1),
        selectedClipIdx: Math.max(0, Math.min(state.selectedClipIdx, Math.max(0, next.length - 1))),
        activeTransitionIdx: null,
        isDirty: true,
      };
    }),

  markSaved: () => set({ isDirty: false }),
}));
