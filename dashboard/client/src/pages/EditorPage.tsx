import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  DndContext,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Copy,
  CopyPlus,
  GripVertical,
  Minus,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  SkipBack,
  SkipForward,
  Sparkles,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { toast } from 'sonner';
import { useStudio } from '@/context/StudioContext';
import { useEditorPlanQuery } from '@/lib/api';
import { useEditorStore } from '@/store/editorStore';
import { ProductCombobox } from '@/components/ui/ProductCombobox';
import { Button } from '@/components/ui/Button';
import {
  SPEEDS,
  TRANSITIONS,
  clipOutputDuration,
  cloneClips,
  cn,
  copyToClipboard,
  fmtSec,
  getTransitionMeta,
} from '@/lib/utils';
import type { EditorClip, TransitionKey } from '@/types/studio';

interface TimelineSegment {
  idx: number;
  clip: EditorClip;
  tlStart: number;
  tlEnd: number;
  dur: number;
}

function SortableClipBlock({
  seg,
  widthPx,
  isSelected,
  onSelect,
}: {
  seg: TimelineSegment;
  widthPx: number;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: seg.clip.id,
  });

  const style: React.CSSProperties = {
    width: `${widthPx}px`,
    transform: CSS.Transform.toString(transform),
    transition,
    touchAction: 'pan-x',
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-clip-idx={seg.idx}
      onClick={onSelect}
      {...attributes}
      {...listeners}
      className={cn(
        'relative h-20 rounded-xl border bg-zinc-900 overflow-hidden shrink-0 cursor-grab active:cursor-grabbing select-none transition-shadow',
        isSelected
          ? 'ring-2 ring-amber-400 border-amber-400 shadow-lg shadow-amber-500/10'
          : 'border-zinc-700/90 hover:border-zinc-500',
        isDragging && 'opacity-50 z-30 shadow-2xl'
      )}
    >
      {seg.clip.thumbUrl && (
        <img
          src={seg.clip.thumbUrl}
          alt={seg.clip.label}
          draggable={false}
          className="absolute inset-0 w-full h-full object-cover opacity-55 pointer-events-none"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-black/50 pointer-events-none" />
      <div className="relative z-10 h-full p-1.5 flex flex-col justify-between pointer-events-none">
        <div className="flex items-center justify-between gap-1">
          <span className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-black/75 text-[10px] font-bold text-zinc-100">
            <GripVertical className="w-2.5 h-2.5 text-zinc-400" />#{seg.idx + 1}
          </span>
          <span className="px-1 py-0.5 rounded bg-black/75 text-[9px] font-mono text-amber-300">
            {seg.clip.speed}x
          </span>
        </div>
        <div className="space-y-0.5">
          <p className="text-[10px] font-medium text-zinc-100 truncate leading-tight">
            {seg.clip.label}
          </p>
          <p className="text-[9px] font-mono text-zinc-300">{seg.dur.toFixed(1)}s</p>
        </div>
      </div>
    </div>
  );
}

export function EditorPage() {
  const { products, editorSlugs, loadingCatalog, updateProductFields } = useStudio();
  const search = useSearch({ from: '/editor' });
  const navigate = useNavigate();

  // Zustand timeline state
  const clips = useEditorStore((s) => s.clips);
  const history = useEditorStore((s) => s.history);
  const future = useEditorStore((s) => s.future);
  const selectedClipIdx = useEditorStore((s) => s.selectedClipIdx);
  const activeTransitionIdx = useEditorStore((s) => s.activeTransitionIdx);
  const zoomPxPerSec = useEditorStore((s) => s.zoomPxPerSec);
  const isDirty = useEditorStore((s) => s.isDirty);
  const isMuted = useEditorStore((s) => s.isMuted);

  const loadClips = useEditorStore((s) => s.loadClips);
  const setSelectedClipIdx = useEditorStore((s) => s.setSelectedClipIdx);
  const setActiveTransitionIdx = useEditorStore((s) => s.setActiveTransitionIdx);
  const setZoomPxPerSec = useEditorStore((s) => s.setZoomPxPerSec);
  const setIsMuted = useEditorStore((s) => s.setIsMuted);
  const reorderClipsById = useEditorStore((s) => s.reorderClipsById);
  const moveClip = useEditorStore((s) => s.moveClip);
  const duplicateClip = useEditorStore((s) => s.duplicateClip);
  const deleteClip = useEditorStore((s) => s.deleteClip);
  const nudgeClipTime = useEditorStore((s) => s.nudgeClipTime);
  const setClipSpeed = useEditorStore((s) => s.setClipSpeed);
  const setTransitionAfter = useEditorStore((s) => s.setTransitionAfter);
  const applyTransitionToAll = useEditorStore((s) => s.applyTransitionToAll);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const markSaved = useEditorStore((s) => s.markSaved);

  // Pick active product: URL param -> first editor-ready product -> first product
  const activeProduct = useMemo(() => {
    if (search.product) {
      const exact = products.find((p) => p.slug === search.product);
      if (exact) return exact;
    }
    const firstReady = products.find((p) => editorSlugs.has(p.slug));
    return firstReady || products[0] || null;
  }, [editorSlugs, products, search.product]);

  const hasEditorPlan = Boolean(activeProduct && editorSlugs.has(activeProduct.slug));
  const editorPlanQuery = useEditorPlanQuery(activeProduct?.slug, hasEditorPlan);
  const editorConfig = editorPlanQuery.data || null;

  const availablePosts = useMemo(() => {
    if (!activeProduct || !editorConfig) return [];
    return (activeProduct.posts || []).filter((p) => Boolean(editorConfig.plans[p.id]));
  }, [activeProduct, editorConfig]);

  const activePost = useMemo(() => {
    if (availablePosts.length === 0) return null;
    if (search.video) {
      const match = availablePosts.find((p) => p.id === search.video);
      if (match) return match;
    }
    return availablePosts[0];
  }, [availablePosts, search.video]);

  // Playback & transition refs (imperative for 60fps smooth canvas transitions & RAF playhead)
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const trBadgeRef = useRef<HTMLSpanElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimelineTime, setCurrentTimelineTime] = useState(0);
  const [saving, setSaving] = useState(false);

  const isPlayingRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);
  const seekingClipRef = useRef(false);
  const pendingTransitionRef = useRef<TransitionKey | null>(null);
  const seekFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionTokenRef = useRef(0);
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);
  const loadedPlanKeyRef = useRef<string>('');

  // Compute timeline layout from current clips
  const layout = useMemo(() => {
    let cursor = 0;
    const segments: TimelineSegment[] = clips.map((clip, idx) => {
      const dur = clipOutputDuration(clip);
      const seg = { idx, clip, tlStart: cursor, tlEnd: cursor + dur, dur };
      cursor += dur;
      return seg;
    });
    return { segments, totalDuration: cursor };
  }, [clips]);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const selectedClipIdxRef = useRef(selectedClipIdx);
  selectedClipIdxRef.current = selectedClipIdx;

  // dnd-kit sensors (Mouse drag + Mobile Touch press-and-drag)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } })
  );

  // ---- Dual-Layer Canvas Transition Helpers ----
  const clearSeekFallback = useCallback(() => {
    if (seekFallbackTimerRef.current) {
      clearTimeout(seekFallbackTimerRef.current);
      seekFallbackTimerRef.current = null;
    }
  }, []);

  const hideTransitionCanvas = useCallback(() => {
    transitionTokenRef.current += 1;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.classList.add('hidden');
    canvas.style.transition = 'none';
    canvas.style.opacity = '1';
    canvas.style.transform = 'none';
    canvas.style.clipPath = 'none';
    (canvas.style as CSSStyleDeclaration & { webkitClipPath?: string }).webkitClipPath = 'none';
  }, []);

  const resetVideoTransform = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.style.transition = 'none';
    video.style.opacity = '1';
    video.style.transform = 'none';
    video.style.clipPath = 'none';
    (video.style as CSSStyleDeclaration & { webkitClipPath?: string }).webkitClipPath = 'none';
  }, []);

  const captureOutgoingFrameToCanvas = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !video.videoWidth || !video.videoHeight) return false;
    try {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.style.transition = 'none';
      canvas.style.opacity = '1';
      canvas.style.transform = 'none';
      canvas.style.clipPath = 'none';
      (canvas.style as CSSStyleDeclaration & { webkitClipPath?: string }).webkitClipPath = 'none';
      canvas.classList.remove('hidden');
      return true;
    } catch {
      return false;
    }
  }, []);

  const showTransitionIndicator = useCallback((trKey: TransitionKey) => {
    const badge = trBadgeRef.current;
    if (!badge) return;
    if (trBadgeTimerRef.current) {
      clearTimeout(trBadgeTimerRef.current);
      trBadgeTimerRef.current = null;
    }
    if (!trKey || trKey === 'cut') {
      badge.classList.add('hidden');
      return;
    }
    const meta = getTransitionMeta(trKey);
    badge.textContent = meta.label;
    badge.classList.remove('hidden');
    trBadgeTimerRef.current = setTimeout(() => {
      if (trBadgeRef.current) trBadgeRef.current.classList.add('hidden');
      trBadgeTimerRef.current = null;
    }, 650);
  }, []);

  const runDualLayerTransition = useCallback(
    (trKey: TransitionKey) => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas) return;
      if (!trKey || trKey === 'cut') {
        hideTransitionCanvas();
        resetVideoTransform();
        return;
      }

      const myToken = ++transitionTokenRef.current;
      showTransitionIndicator(trKey);
      const durMs = trKey === 'zoom_dip' ? 340 : 380;
      const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
      const canvasStyle = canvas.style as CSSStyleDeclaration & { webkitClipPath?: string };

      video.style.transition = 'none';
      canvas.style.transition = 'none';
      canvas.style.opacity = '1';
      canvas.style.transform = 'none';
      canvas.style.clipPath = 'none';
      canvasStyle.webkitClipPath = 'none';

      if (trKey === 'fade') {
        video.style.opacity = '1';
        video.style.transform = 'none';
      } else if (trKey === 'slide_left') {
        video.style.transform = 'translateX(100%)';
        video.style.opacity = '1';
      } else if (trKey === 'slide_up') {
        video.style.transform = 'translateY(100%)';
        video.style.opacity = '1';
      } else if (trKey === 'wipe') {
        video.style.opacity = '1';
        video.style.transform = 'none';
        canvas.style.clipPath = 'inset(0 0 0 0)';
        canvasStyle.webkitClipPath = 'inset(0 0 0 0)';
      } else if (trKey === 'zoom_dip') {
        video.style.transform = 'scale(0.84)';
        video.style.opacity = '0.3';
      }

      // Force layout flush so initial CSS states register before animating
      void canvas.offsetWidth;

      requestAnimationFrame(() => {
        if (myToken !== transitionTokenRef.current || !videoRef.current || !canvasRef.current) return;
        canvas.style.transition = `transform ${durMs}ms ${ease}, opacity ${durMs}ms ${ease}, clip-path ${durMs}ms ${ease}, -webkit-clip-path ${durMs}ms ${ease}`;
        video.style.transition = `transform ${durMs}ms ${ease}, opacity ${durMs}ms ${ease}`;

        if (trKey === 'fade') {
          canvas.style.opacity = '0';
        } else if (trKey === 'slide_left') {
          canvas.style.transform = 'translateX(-100%)';
          video.style.transform = 'translateX(0)';
        } else if (trKey === 'slide_up') {
          canvas.style.transform = 'translateY(-100%)';
          video.style.transform = 'translateY(0)';
        } else if (trKey === 'wipe') {
          canvas.style.clipPath = 'inset(0 0 0 100%)';
          canvasStyle.webkitClipPath = 'inset(0 0 0 100%)';
        } else if (trKey === 'zoom_dip') {
          canvas.style.transform = 'scale(1.28)';
          canvas.style.opacity = '0';
          video.style.transform = 'scale(1)';
          video.style.opacity = '1';
        }

        setTimeout(() => {
          if (myToken !== transitionTokenRef.current) return;
          hideTransitionCanvas();
          resetVideoTransform();
        }, durMs + 35);
      });
    },
    [hideTransitionCanvas, resetVideoTransform, showTransitionIndicator]
  );

  const finishPendingSeek = useCallback(() => {
    clearSeekFallback();
    seekingClipRef.current = false;
    if (pendingTransitionRef.current) {
      const tr = pendingTransitionRef.current;
      pendingTransitionRef.current = null;
      runDualLayerTransition(tr);
    } else {
      hideTransitionCanvas();
    }
    if (isPlayingRef.current && videoRef.current && videoRef.current.paused) {
      videoRef.current.play().catch(() => {});
    }
  }, [clearSeekFallback, hideTransitionCanvas, runDualLayerTransition]);

  const performVideoSeek = useCallback(
    (targetSec: number, transitionKey: TransitionKey | null = null) => {
      const video = videoRef.current;
      if (!video) return;
      clearSeekFallback();
      const safeTarget = Math.max(0, targetSec);
      const alreadyAtTarget =
        video.readyState >= 2 && Math.abs(video.currentTime - safeTarget) < 0.015;

      if (transitionKey) {
        const captured = captureOutgoingFrameToCanvas();
        pendingTransitionRef.current = captured ? transitionKey : null;
        if (!captured) hideTransitionCanvas();
      } else {
        pendingTransitionRef.current = null;
        hideTransitionCanvas();
      }

      if (alreadyAtTarget) {
        finishPendingSeek();
        return;
      }

      seekingClipRef.current = true;
      seekFallbackTimerRef.current = setTimeout(() => {
        if (seekingClipRef.current) {
          finishPendingSeek();
        }
      }, 900);

      try {
        video.currentTime = safeTarget;
      } catch {
        clearSeekFallback();
        seekingClipRef.current = false;
        pendingTransitionRef.current = null;
        hideTransitionCanvas();
      }
    },
    [captureOutgoingFrameToCanvas, clearSeekFallback, finishPendingSeek, hideTransitionCanvas]
  );

  const updatePlayheadPosition = useCallback((clipIdx: number, tlTime: number) => {
    const trackEl = trackRef.current;
    const playheadEl = playheadRef.current;
    const seg = layoutRef.current.segments[clipIdx];
    if (!trackEl || !playheadEl || !seg) return;
    const block = trackEl.querySelector<HTMLElement>(`[data-clip-idx="${clipIdx}"]`);
    if (!block) return;
    const ratio = seg.dur > 0 ? Math.max(0, Math.min(1, (tlTime - seg.tlStart) / seg.dur)) : 0;
    const px = block.offsetLeft + ratio * block.offsetWidth;
    playheadEl.style.transform = `translateX(${px}px)`;
  }, []);

  const stopPlayback = useCallback(() => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    clearSeekFallback();
    seekingClipRef.current = false;
    pendingTransitionRef.current = null;
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
    }
    hideTransitionCanvas();
    resetVideoTransform();
  }, [clearSeekFallback, hideTransitionCanvas, resetVideoTransform]);

  const startLoop = useCallback(() => {
    if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
    const tick = () => {
      if (!isPlayingRef.current || !videoRef.current) return;
      if (seekingClipRef.current) {
        rafIdRef.current = requestAnimationFrame(tick);
        return;
      }

      const { segments } = layoutRef.current;
      const curIdx = selectedClipIdxRef.current;
      const seg = segments[curIdx];
      if (!seg) {
        stopPlayback();
        return;
      }

      const ct = videoRef.current.currentTime;
      const elapsedInSeg = Math.max(0, (ct - seg.clip.start) / (seg.clip.speed || 1.0));
      const tlTime = Math.min(seg.tlEnd, seg.tlStart + elapsedInSeg);
      setCurrentTimelineTime(tlTime);
      updatePlayheadPosition(curIdx, tlTime);

      if (ct >= seg.clip.end - 0.05) {
        const nextIdx = seg.idx + 1;
        if (nextIdx < segments.length) {
          const trKey = seg.clip.transitionAfter || 'cut';
          const nextSeg = segments[nextIdx];
          selectedClipIdxRef.current = nextIdx;
          setSelectedClipIdx(nextIdx);
          setCurrentTimelineTime(nextSeg.tlStart);
          updatePlayheadPosition(nextIdx, nextSeg.tlStart);
          videoRef.current.playbackRate = nextSeg.clip.speed || 1.0;
          performVideoSeek(nextSeg.clip.start, trKey);
        } else {
          stopPlayback();
          selectedClipIdxRef.current = 0;
          setSelectedClipIdx(0);
          setCurrentTimelineTime(0);
          updatePlayheadPosition(0, 0);
          return;
        }
      }

      rafIdRef.current = requestAnimationFrame(tick);
    };
    rafIdRef.current = requestAnimationFrame(tick);
  }, [performVideoSeek, setSelectedClipIdx, stopPlayback, updatePlayheadPosition]);

  const seekToClip = useCallback(
    (idx: number, autoPlay = false) => {
      const seg = layoutRef.current.segments[idx];
      if (!seg) return;
      selectedClipIdxRef.current = idx;
      setSelectedClipIdx(idx);
      setCurrentTimelineTime(seg.tlStart);
      updatePlayheadPosition(idx, seg.tlStart);

      if (videoRef.current) {
        videoRef.current.playbackRate = seg.clip.speed || 1.0;
        if (autoPlay) {
          isPlayingRef.current = true;
          setIsPlaying(true);
        }
        performVideoSeek(seg.clip.start, null);
        if (autoPlay) {
          videoRef.current.play().catch(() => {
            isPlayingRef.current = false;
            setIsPlaying(false);
          });
          startLoop();
        }
      }
    },
    [performVideoSeek, setSelectedClipIdx, startLoop, updatePlayheadPosition]
  );

  const syncVideoToTimelineTime = useCallback(
    (tlTime: number, autoPlay = false) => {
      const { segments, totalDuration } = layoutRef.current;
      if (segments.length === 0) return;
      const clamped = Math.max(0, Math.min(totalDuration - 0.01, tlTime));
      const seg =
        segments.find((s) => clamped >= s.tlStart && clamped < s.tlEnd) ||
        segments[segments.length - 1];
      selectedClipIdxRef.current = seg.idx;
      setSelectedClipIdx(seg.idx);
      setCurrentTimelineTime(clamped);
      updatePlayheadPosition(seg.idx, clamped);

      const offsetInSeg = (clamped - seg.tlStart) * (seg.clip.speed || 1.0);
      const srcTime = Math.min(seg.clip.end - 0.02, seg.clip.start + offsetInSeg);
      if (videoRef.current) {
        videoRef.current.playbackRate = seg.clip.speed || 1.0;
        if (autoPlay) {
          isPlayingRef.current = true;
          setIsPlaying(true);
        }
        performVideoSeek(Math.max(0, srcTime), null);
        if (autoPlay) {
          videoRef.current.play().catch(() => {
            isPlayingRef.current = false;
            setIsPlaying(false);
          });
          startLoop();
        }
      }
    },
    [performVideoSeek, setSelectedClipIdx, startLoop, updatePlayheadPosition]
  );

  const previewTransitionAtBoundary = useCallback(
    (clipIdx: number) => {
      const segA = layoutRef.current.segments[clipIdx];
      const segB = layoutRef.current.segments[clipIdx + 1];
      if (!segA || !segB || !videoRef.current) return;

      stopPlayback();
      selectedClipIdxRef.current = clipIdx;
      setSelectedClipIdx(clipIdx);
      const preRollStart = Math.max(
        segA.clip.start,
        segA.clip.end - 0.85 * (segA.clip.speed || 1.0)
      );
      const tlTime =
        segA.tlStart + Math.max(0, (preRollStart - segA.clip.start) / (segA.clip.speed || 1.0));
      setCurrentTimelineTime(tlTime);
      updatePlayheadPosition(clipIdx, tlTime);
      videoRef.current.playbackRate = segA.clip.speed || 1.0;
      isPlayingRef.current = true;
      setIsPlaying(true);
      performVideoSeek(preRollStart, null);
      videoRef.current.play().catch(() => {
        isPlayingRef.current = false;
        setIsPlaying(false);
      });
      startLoop();
    },
    [performVideoSeek, setSelectedClipIdx, startLoop, stopPlayback, updatePlayheadPosition]
  );

  // Load clips whenever product or post changes
  useEffect(() => {
    if (!activeProduct || !activePost || !editorConfig) return;
    const planKey = `${activeProduct.slug}::${activePost.id}`;
    if (loadedPlanKeyRef.current === planKey) return;
    loadedPlanKeyRef.current = planKey;

    stopPlayback();
    const basePlan = editorConfig.plans[activePost.id];
    if (Array.isArray(activePost.editorClips) && activePost.editorClips.length > 0) {
      loadClips(activePost.editorClips, false);
    } else if (basePlan?.clips) {
      loadClips(basePlan.clips, false);
    } else {
      loadClips([], false);
    }
    setCurrentTimelineTime(0);
  }, [activePost, activeProduct, editorConfig, loadClips, stopPlayback]);

  // Keep playhead synced when zoom or clip order changes while paused
  useEffect(() => {
    updatePlayheadPosition(selectedClipIdx, currentTimelineTime);
  }, [clips, currentTimelineTime, selectedClipIdx, updatePlayheadPosition, zoomPxPerSec]);

  // Clean up playback on unmount
  useEffect(() => {
    return () => {
      stopPlayback();
    };
  }, [stopPlayback]);

  // Bind seeked / error events on video element
  const proxyUrl = editorConfig?.proxyDriveFileId
    ? `/api/videos/stream/${encodeURIComponent(editorConfig.proxyDriveFileId)}`
    : '';

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !proxyUrl) return;
    video.muted = isMuted;
  }, [isMuted, proxyUrl]);

  const handleTogglePlay = () => {
    if (isPlayingRef.current) {
      stopPlayback();
    } else {
      if (layout.segments.length === 0) return;
      syncVideoToTimelineTime(currentTimelineTime, true);
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const nextIdx = reorderClipsById(String(active.id), String(over.id));
    if (nextIdx !== null) {
      setTimeout(() => seekToClip(nextIdx, false), 0);
    }
  };

  const handleSave = async () => {
    if (!activeProduct || !activePost || clips.length === 0) return;
    setSaving(true);
    try {
      const savedAt = new Date().toISOString();
      const nextPosts = activeProduct.posts.map((p) =>
        p.id === activePost.id
          ? {
              ...p,
              editorClips: cloneClips(clips),
              editorDirty: true,
              editorSavedAt: savedAt,
            }
          : p
      );
      const ok = await updateProductFields(activeProduct, { posts: nextPosts });
      if (ok) {
        markSaved();
        toast.success('Timeline order & transitions saved');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    if (!activePost || !editorConfig) return;
    const basePlan = editorConfig.plans[activePost.id];
    if (!basePlan?.clips) return;
    stopPlayback();
    loadClips(basePlan.clips, true);
    setCurrentTimelineTime(0);
    setTimeout(() => syncVideoToTimelineTime(0, false), 0);
    toast.info('Reset to original clip plan (click Save to persist)');
  };

  const handleSelectProduct = (slug: string) => {
    stopPlayback();
    loadedPlanKeyRef.current = '';
    navigate({
      to: '/editor',
      search: { product: slug, video: undefined },
      replace: true,
    });
  };

  const handleSelectVideo = (postId: string) => {
    stopPlayback();
    loadedPlanKeyRef.current = '';
    navigate({
      to: '/editor',
      search: { product: activeProduct?.slug, video: postId },
      replace: true,
    });
  };

  const selectedClip = clips[selectedClipIdx] || null;
  const activeTransitionClip =
    activeTransitionIdx !== null ? clips[activeTransitionIdx] || null : null;

  // Compute time ruler ticks
  const rulerTicks = useMemo(() => {
    const stepSec = zoomPxPerSec >= 100 ? 1 : zoomPxPerSec >= 55 ? 2 : 5;
    const ticks: number[] = [];
    for (let t = 0; t <= Math.ceil(layout.totalDuration); t += stepSec) {
      ticks.push(t);
    }
    return ticks;
  }, [layout.totalDuration, zoomPxPerSec]);

  const totalTrackPx = useMemo(() => {
    const sumClips = layout.segments.reduce(
      (acc, seg) => acc + Math.max(64, Math.round(seg.dur * zoomPxPerSec)) + 44,
      0
    );
    return Math.max(sumClips, Math.ceil(layout.totalDuration * zoomPxPerSec), 320);
  }, [layout.segments, layout.totalDuration, zoomPxPerSec]);

  if (loadingCatalog && !activeProduct) {
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10">
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-8 text-center text-sm text-zinc-400">
          Loading timeline editor...
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-6 py-4 space-y-4">
      {/* Top Studio Bar: Back to Board + Product Combobox + Video Picker + Save */}
      <div className="rounded-2xl border border-zinc-800/90 bg-zinc-900/75 p-3 sm:p-3.5 flex flex-wrap items-center justify-between gap-2.5 shadow-sm">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Link
            to="/"
            search={{ product: activeProduct?.slug, tab: 'captions' }}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border border-zinc-800 bg-zinc-950 hover:bg-zinc-800 text-xs font-medium text-zinc-300 hover:text-zinc-100 transition-colors shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Board</span>
          </Link>

          <ProductCombobox
            products={products}
            selectedSlug={activeProduct?.slug || ''}
            onSelect={handleSelectProduct}
            editorSlugs={editorSlugs}
            showEditorBadge
            compact
          />

          {availablePosts.length > 0 && activePost && (
            <select
              value={activePost.id}
              onChange={(e) => handleSelectVideo(e.target.value)}
              className="h-9 rounded-xl border border-zinc-700/90 bg-zinc-950 px-2.5 text-xs font-medium text-zinc-100 focus:outline-none focus:border-amber-400 max-w-[240px]"
            >
              {availablePosts.map((p) => (
                <option key={p.id} value={p.id}>
                  #{p.index} · {p.displayName} ({p.videoFilename.replace('.mp4', '')})
                </option>
              ))}
            </select>
          )}

          {activePost && (
            <span
              className={cn(
                'px-2.5 py-1 rounded-full text-[11px] font-semibold border',
                isDirty
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                  : activePost.editorDirty
                  ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                  : 'bg-zinc-800 text-zinc-400 border-zinc-700'
              )}
            >
              {isDirty
                ? 'Unsaved edits'
                : activePost.editorDirty
                ? 'Saved · Needs Re-render'
                : 'Original Plan'}
            </span>
          )}
        </div>

        {hasEditorPlan && activePost && (
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <Button
              variant="outline"
              size="icon"
              title="Undo"
              disabled={history.length === 0}
              onClick={undo}
            >
              <Undo2 className="w-3.5 h-3.5" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              title="Redo"
              disabled={future.length === 0}
              onClick={redo}
            >
              <Redo2 className="w-3.5 h-3.5" />
            </Button>
            <Button variant="outline" size="sm" onClick={handleReset}>
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Reset</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                if (!activeProduct || !activePost) return;
                const ok = await copyToClipboard(
                  `Re-render ${activeProduct.name} #${activePost.index} (${activePost.videoFilename}) using my saved Creator Studio Board timeline edits and upload to ${activePost.displayName}'s TikTok draft.`
                );
                toast.success(ok ? 'Copied re-render prompt' : 'Select text to copy');
              }}
            >
              <Copy className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Re-render Prompt</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={saving || clips.length === 0}
              onClick={handleSave}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : isDirty ? 'Save Changes' : 'Save'}</span>
            </Button>
          </div>
        )}
      </div>

      {/* Empty State if selected product doesn't have an editor proxy yet */}
      {!hasEditorPlan ? (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-zinc-800/80 border border-zinc-700 mx-auto flex items-center justify-center text-amber-400">
            <Clapperboard className="w-6 h-6" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <h2 className="text-base font-semibold text-zinc-100">
              Timeline proxy not generated for {activeProduct?.name || 'this product'} yet
            </h2>
            <p className="text-xs text-zinc-400">
              Pick a product marked <span className="text-amber-300 font-semibold">Editor</span> in
              the dropdown above, or copy a prompt to generate the lightweight 360p timeline proxy
              for this product.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {products
              .filter((p) => editorSlugs.has(p.slug))
              .map((p) => (
                <Button
                  key={p.slug}
                  variant="primary"
                  size="sm"
                  onClick={() => handleSelectProduct(p.slug)}
                >
                  <Clapperboard className="w-3.5 h-3.5" />
                  <span>Open {p.name}</span>
                </Button>
              ))}
            {activeProduct && (
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  const ok = await copyToClipboard(
                    `Generate the 360p timeline editor proxy and clip thumbnails for ${activeProduct.name} and add it to Creator Studio Board.`
                  );
                  toast.success(ok ? 'Copied proxy request prompt' : 'Select text to copy');
                }}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Copy Proxy Setup Prompt</span>
              </Button>
            )}
          </div>
        </div>
      ) : editorPlanQuery.isLoading ? (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-10 text-center text-xs text-zinc-400">
          Loading clip timeline &amp; proxy stream...
        </div>
      ) : (
        <div className="space-y-4">
          {/* 9:16 Video Preview Stage with Dual-Layer Canvas Transitions */}
          <div className="rounded-2xl border border-zinc-800/90 bg-zinc-950 overflow-hidden max-w-sm mx-auto shadow-2xl">
            <div
              onClick={handleTogglePlay}
              style={{ aspectRatio: '9 / 16', maxHeight: '50dvh' }}
              className="relative bg-black flex items-center justify-center overflow-hidden cursor-pointer select-none"
            >
              <video
                ref={videoRef}
                src={proxyUrl}
                playsInline
                preload="auto"
                onSeeked={finishPendingSeek}
                onError={() => {
                  clearSeekFallback();
                  seekingClipRef.current = false;
                  pendingTransitionRef.current = null;
                  hideTransitionCanvas();
                }}
                className="w-full h-full object-contain"
              />
              <canvas
                ref={canvasRef}
                className="hidden pointer-events-none absolute inset-0 w-full h-full object-contain z-10"
              />
              <span
                ref={trBadgeRef}
                className="hidden pointer-events-none absolute top-2.5 left-2.5 z-20 px-2.5 py-0.5 rounded-full bg-black/75 border border-amber-400/50 text-[10px] font-semibold text-amber-300 backdrop-blur-sm"
              />
              <div
                className={cn(
                  'pointer-events-none absolute inset-0 z-20 flex items-center justify-center transition-opacity duration-150',
                  isPlaying ? 'opacity-0' : 'opacity-100'
                )}
              >
                <div className="w-12 h-12 rounded-full bg-black/55 border border-white/25 backdrop-blur-sm flex items-center justify-center text-white shadow-lg">
                  <Play className="w-5 h-5 fill-white ml-0.5" />
                </div>
              </div>
            </div>

            {/* Playback Controls Strictly BELOW Preview */}
            <div className="px-3 py-2.5 border-t border-zinc-800 bg-zinc-900/90">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Previous clip"
                    onClick={() => seekToClip(Math.max(0, selectedClipIdx - 1), isPlaying)}
                    className="w-7 h-7 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center transition-colors"
                  >
                    <SkipBack className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    onClick={handleTogglePlay}
                    className="w-9 h-7 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 flex items-center justify-center transition-colors"
                  >
                    {isPlaying ? (
                      <Pause className="w-3.5 h-3.5 fill-zinc-950" />
                    ) : (
                      <Play className="w-3.5 h-3.5 fill-zinc-950 ml-0.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label="Next clip"
                    onClick={() =>
                      seekToClip(Math.min(clips.length - 1, selectedClipIdx + 1), isPlaying)
                    }
                    className="w-7 h-7 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center transition-colors"
                  >
                    <SkipForward className="w-3.5 h-3.5" />
                  </button>
                </div>

                <span className="text-[11px] font-mono tabular-nums text-zinc-300 truncate">
                  {selectedClip
                    ? `Clip ${selectedClipIdx + 1}/${clips.length} · ${fmtSec(
                        currentTimelineTime
                      )} / ${fmtSec(layout.totalDuration)} · ${selectedClip.speed}x`
                    : '0:00.0'}
                </span>

                <button
                  type="button"
                  onClick={() => setIsMuted(!isMuted)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 shrink-0 transition-colors"
                >
                  {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          </div>

          {/* Zoomable Timeline Card */}
          <div className="rounded-2xl border border-zinc-800/90 bg-zinc-900/70 p-3.5 space-y-3 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-zinc-200 font-semibold flex items-center gap-1.5">
                <span>Timeline</span>
                <span className="text-zinc-500 font-normal hidden sm:inline">
                  · Drag clips to reorder or tap between clips for transitions
                </span>
              </div>

              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => setZoomPxPerSec(zoomPxPerSec - 16)}
                  className="w-7 h-7 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <input
                  type="range"
                  min={22}
                  max={160}
                  value={zoomPxPerSec}
                  onChange={(e) => setZoomPxPerSec(Number(e.target.value))}
                  className="w-24 sm:w-32 accent-amber-400 cursor-pointer"
                />
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => setZoomPxPerSec(zoomPxPerSec + 16)}
                  className="w-7 h-7 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] font-mono text-zinc-400 w-10 text-right tabular-nums">
                  {Math.round((zoomPxPerSec / 58) * 100)}%
                </span>
              </div>
            </div>

            {/* Scrollable Ruler + Playhead + dnd-kit Sortable Clips & Between-Clip Transitions */}
            <div
              className="relative overflow-x-auto pb-2 pt-1 studio-scrollbar"
              onTouchStart={(e) => {
                if (e.touches.length === 2) {
                  const dx = e.touches[0].clientX - e.touches[1].clientX;
                  const dy = e.touches[0].clientY - e.touches[1].clientY;
                  pinchStartRef.current = { dist: Math.hypot(dx, dy), zoom: zoomPxPerSec };
                }
              }}
              onTouchMove={(e) => {
                if (e.touches.length === 2 && pinchStartRef.current) {
                  const dx = e.touches[0].clientX - e.touches[1].clientX;
                  const dy = e.touches[0].clientY - e.touches[1].clientY;
                  const dist = Math.hypot(dx, dy);
                  setZoomPxPerSec(pinchStartRef.current.zoom * (dist / pinchStartRef.current.dist));
                }
              }}
              onTouchEnd={() => {
                pinchStartRef.current = null;
              }}
            >
              <div className="relative min-w-max">
                {/* Clickable Time Ruler */}
                <div
                  style={{ width: `${totalTrackPx}px` }}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const x = Math.max(0, e.clientX - rect.left);
                    const targetSec =
                      layout.totalDuration > 0 ? (x / rect.width) * layout.totalDuration : 0;
                    syncVideoToTimelineTime(targetSec, false);
                  }}
                  className="relative h-5 border-b border-zinc-800 mb-2 cursor-pointer"
                >
                  {rulerTicks.map((t) => {
                    const ratio = layout.totalDuration > 0 ? t / layout.totalDuration : 0;
                    return (
                      <span
                        key={t}
                        style={{ left: `${Math.round(ratio * totalTrackPx)}px` }}
                        className="absolute top-0 text-[10px] font-mono text-zinc-500 border-l border-zinc-700 pl-1 select-none"
                      >
                        {t}s
                      </span>
                    );
                  })}
                </div>

                {/* Playhead */}
                <div
                  ref={playheadRef}
                  className="pointer-events-none absolute top-0 bottom-0 left-0 z-20 w-0.5 bg-amber-400"
                  style={{ transform: 'translateX(0px)' }}
                >
                  <div className="w-2.5 h-2.5 -ml-1 -mt-0.5 rounded-full bg-amber-400 shadow" />
                </div>

                {/* Sortable Clips + Between-Clip Transition Buttons */}
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragEnd={handleDragEnd}
                >
                  <SortableContext
                    items={clips.map((c) => c.id)}
                    strategy={horizontalListSortingStrategy}
                  >
                    <div ref={trackRef} className="flex items-center gap-1.5 py-1">
                      {layout.segments.map((seg, idx) => {
                        const widthPx = Math.max(64, Math.round(seg.dur * zoomPxPerSec));
                        const trMeta = getTransitionMeta(seg.clip.transitionAfter);

                        return (
                          <React.Fragment key={seg.clip.id}>
                            <SortableClipBlock
                              seg={seg}
                              widthPx={widthPx}
                              isSelected={idx === selectedClipIdx}
                              onSelect={() => {
                                setActiveTransitionIdx(null);
                                seekToClip(idx, false);
                              }}
                            />

                            {idx < layout.segments.length - 1 && (
                              <button
                                type="button"
                                title={`Transition after clip #${idx + 1}: ${trMeta.label}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveTransitionIdx(
                                    activeTransitionIdx === idx ? null : idx
                                  );
                                }}
                                className={cn(
                                  'shrink-0 h-11 min-w-[38px] px-1.5 rounded-lg border flex flex-col items-center justify-center gap-0.5 text-[9px] font-semibold transition-transform hover:scale-105',
                                  trMeta.badgeClass,
                                  activeTransitionIdx === idx && 'ring-2 ring-white'
                                )}
                              >
                                <Wand2 className="w-3 h-3" />
                                <span className="leading-none">{trMeta.short}</span>
                              </button>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </div>
                  </SortableContext>
                </DndContext>
              </div>
            </div>

            {/* Transition Picker Panel */}
            {activeTransitionIdx !== null && activeTransitionClip && (
              <div className="rounded-xl border border-amber-400/40 bg-zinc-950 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
                    <Wand2 className="w-3.5 h-3.5 text-amber-400" />
                    <span>
                      Transition: Clip #{activeTransitionIdx + 1} → Clip #{activeTransitionIdx + 2}
                    </span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="xs"
                      className="border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200"
                      onClick={() => previewTransitionAtBoundary(activeTransitionIdx)}
                    >
                      <Play className="w-3 h-3 fill-amber-200" />
                      <span>Preview</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => setActiveTransitionIdx(null)}
                    >
                      Done
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {TRANSITIONS.map((tr) => {
                    const isSelected = activeTransitionClip.transitionAfter === tr.key;
                    return (
                      <button
                        key={tr.key}
                        type="button"
                        onClick={() => {
                          setTransitionAfter(activeTransitionIdx, tr.key);
                          setTimeout(() => previewTransitionAtBoundary(activeTransitionIdx), 0);
                        }}
                        className={cn(
                          'px-3 py-1.5 rounded-lg text-xs transition-colors',
                          isSelected
                            ? 'font-semibold bg-amber-400 text-zinc-950'
                            : 'font-medium border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200'
                        )}
                      >
                        {tr.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const chosen = activeTransitionClip.transitionAfter;
                    applyTransitionToAll(chosen);
                    toast.success(`Applied ${getTransitionMeta(chosen).label} to all transitions`);
                  }}
                  className="text-[11px] text-amber-300 hover:text-amber-200 underline"
                >
                  Apply &ldquo;{getTransitionMeta(activeTransitionClip.transitionAfter).label}&rdquo;
                  to all clip transitions
                </button>
              </div>
            )}

            {/* Selected Clip Inspector */}
            {selectedClip && (
              <div className="rounded-xl border border-zinc-800 bg-zinc-950/85 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 text-xs">
                    <span className="font-semibold text-zinc-100">
                      Clip #{selectedClipIdx + 1}
                    </span>{' '}
                    <span className="text-zinc-400">· {selectedClip.label}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={selectedClipIdx === 0}
                      onClick={() => {
                        const next = moveClip(selectedClipIdx, selectedClipIdx - 1);
                        if (next !== null) setTimeout(() => seekToClip(next, false), 0);
                      }}
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Move Left</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={selectedClipIdx === clips.length - 1}
                      onClick={() => {
                        const next = moveClip(selectedClipIdx, selectedClipIdx + 1);
                        if (next !== null) setTimeout(() => seekToClip(next, false), 0);
                      }}
                    >
                      <span>Move Right</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        duplicateClip(selectedClipIdx);
                      }}
                    >
                      <CopyPlus className="w-3.5 h-3.5" />
                      <span>Duplicate</span>
                    </Button>
                    <Button
                      variant="danger"
                      size="xs"
                      disabled={clips.length <= 1}
                      onClick={() => {
                        const next = deleteClip(selectedClipIdx);
                        if (next !== null) setTimeout(() => seekToClip(next, false), 0);
                      }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </Button>
                  </div>
                </div>

                {/* Trim In / Out + Speed Pills */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-800/80 text-xs">
                  <div className="flex flex-wrap items-center gap-3">
                    {(['start', 'end'] as const).map((field) => (
                      <div key={field} className="flex items-center gap-1">
                        <span className="text-zinc-400 text-[11px] mr-0.5">
                          {field === 'start' ? 'In:' : 'Out:'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (nudgeClipTime(selectedClipIdx, field, -0.1)) {
                              setTimeout(() => seekToClip(selectedClipIdx, false), 0);
                            }
                          }}
                          className="w-6 h-6 rounded-md bg-zinc-800 hover:bg-zinc-700 flex items-center justify-center"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="px-1.5 font-mono tabular-nums text-zinc-100">
                          {selectedClip[field].toFixed(2)}s
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (nudgeClipTime(selectedClipIdx, field, 0.1)) {
                              setTimeout(() => seekToClip(selectedClipIdx, false), 0);
                            }
                          }}
                          className="w-6 h-6 rounded-md bg-zinc-800 hover:bg-zinc-700 flex items-center justify-center"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center gap-1 flex-wrap">
                    <span className="text-zinc-400 text-[11px] mr-1">Speed:</span>
                    {SPEEDS.map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        onClick={() => {
                          setClipSpeed(selectedClipIdx, spd);
                          if (videoRef.current) videoRef.current.playbackRate = spd;
                        }}
                        className={cn(
                          'px-2 py-0.5 rounded-md font-mono text-[11px] transition-colors',
                          Math.abs(selectedClip.speed - spd) < 0.02
                            ? 'font-semibold bg-amber-400 text-zinc-950'
                            : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300'
                        )}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
