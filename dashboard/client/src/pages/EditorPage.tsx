import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Copy,
  CopyPlus,
  Maximize2,
  Minimize2,
  Minus,
  MoveHorizontal,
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

const HOLD_TO_DRAG_MS = 2000;
const HOLD_FEEDBACK_DELAY_MS = 200;

interface TimelineSegment {
  idx: number;
  clip: EditorClip;
  tlStart: number;
  tlEnd: number;
  dur: number;
  pxStart: number;
  pxEnd: number;
  widthPx: number;
}

interface RulerTick {
  key: string;
  px: number;
  label: string;
  major: boolean;
}

interface TrimDragState {
  idx: number;
  field: 'start' | 'end';
  startX: number;
  origStart: number;
  origEnd: number;
  speed: number;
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
  const moveClip = useEditorStore((s) => s.moveClip);
  const duplicateClip = useEditorStore((s) => s.duplicateClip);
  const deleteClip = useEditorStore((s) => s.deleteClip);
  const nudgeClipTime = useEditorStore((s) => s.nudgeClipTime);
  const snapshotForTrim = useEditorStore((s) => s.snapshotForTrim);
  const setClipEdgeLive = useEditorStore((s) => s.setClipEdgeLive);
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

  // Refs for preview stage & timeline
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const trBadgeRef = useRef<HTMLSpanElement | null>(null);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const playheadLabelRef = useRef<HTMLSpanElement | null>(null);

  // Row 1 Preview Fill / Pinch-Zoom-Out state
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [videoAspect, setVideoAspect] = useState(9 / 16);
  const [previewFill, setPreviewFill] = useState(1);
  const [showPinchHud, setShowPinchHud] = useState(false);

  // Timeline interaction HUDs & 2-second hold-to-drag state
  const [showTimelineZoomHud, setShowTimelineZoomHud] = useState(false);
  const [trimHudText, setTrimHudText] = useState<string | null>(null);
  const [holdingClipIdx, setHoldingClipIdx] = useState<number | null>(null);
  const [draggingClipIdx, setDraggingClipIdx] = useState<number | null>(null);

  const previewFillRef = useRef(previewFill);
  previewFillRef.current = previewFill;
  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;
  const videoAspectRef = useRef(videoAspect);
  videoAspectRef.current = videoAspect;
  const zoomPxPerSecRef = useRef(zoomPxPerSec);
  zoomPxPerSecRef.current = zoomPxPerSec;

  const previewPinchRef = useRef<{ startDist: number; startWidth: number } | null>(null);
  const ignoreNextStageTapRef = useRef(false);
  const pinchHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const timelinePinchRef = useRef<{
    startDist: number;
    startZoom: number;
    midX: number;
    anchorRatio: number;
  } | null>(null);
  const isTimelinePinchingRef = useRef(false);
  const timelineZoomHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userManualScrollUntilRef = useRef<number>(0);

  // 2-Second Hold-to-Drag refs (100% isolated from 2-finger pinch!)
  const holdFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdActivateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdSessionRef = useRef<{
    pointerId: number;
    idx: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const draggingClipIdxRef = useRef<number | null>(null);
  const ignoreNextClipClickRef = useRef(false);

  // Edge trim refs
  const trimDragRef = useRef<TrimDragState | null>(null);
  const lastTrimScrubTsRef = useRef<number>(0);

  // Playback state & refs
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
  const loadedPlanKeyRef = useRef<string>('');

  // Row 1 preview box width (height always 100% of Row 1)
  const fitWidth = useMemo(() => {
    if (stageSize.w <= 0 || stageSize.h <= 0) return 0;
    return Math.min(stageSize.w, Math.round(stageSize.h * videoAspect));
  }, [stageSize.h, stageSize.w, videoAspect]);

  const previewBoxWidth = useMemo(() => {
    if (stageSize.w <= 0 || stageSize.h <= 0) return undefined;
    if (stageSize.w <= fitWidth) return stageSize.w;
    return Math.round(fitWidth + (stageSize.w - fitWidth) * previewFill);
  }, [fitWidth, previewFill, stageSize.h, stageSize.w]);

  const flashPinchHud = useCallback(() => {
    setShowPinchHud(true);
    if (pinchHudTimerRef.current) clearTimeout(pinchHudTimerRef.current);
    pinchHudTimerRef.current = setTimeout(() => setShowPinchHud(false), 900);
  }, []);

  const flashTimelineZoomHud = useCallback(() => {
    setShowTimelineZoomHud(true);
    if (timelineZoomHudTimerRef.current) clearTimeout(timelineZoomHudTimerRef.current);
    timelineZoomHudTimerRef.current = setTimeout(() => setShowTimelineZoomHud(false), 900);
  }, []);

  // Cancel any pending 2s hold or active drag mode (called immediately when 2nd finger lands!)
  const cancelHoldAndDrag = useCallback(() => {
    if (holdFeedbackTimerRef.current) {
      clearTimeout(holdFeedbackTimerRef.current);
      holdFeedbackTimerRef.current = null;
    }
    if (holdActivateTimerRef.current) {
      clearTimeout(holdActivateTimerRef.current);
      holdActivateTimerRef.current = null;
    }
    holdSessionRef.current = null;
    draggingClipIdxRef.current = null;
    setHoldingClipIdx(null);
    setDraggingClipIdx(null);
  }, []);

  // 100% Linear continuous time layout (clips sit flush, floating transitions use 0px!)
  const layout = useMemo(() => {
    let timeCursor = 0;
    const segments: TimelineSegment[] = clips.map((clip, idx) => {
      const dur = clipOutputDuration(clip);
      const tlStart = timeCursor;
      const tlEnd = timeCursor + dur;
      const pxStart = Math.round(tlStart * zoomPxPerSec);
      const pxEnd = Math.round(tlEnd * zoomPxPerSec);
      const widthPx = Math.max(10, pxEnd - pxStart);
      timeCursor = tlEnd;
      return { idx, clip, tlStart, tlEnd, dur, pxStart, pxEnd, widthPx };
    });
    const totalTrackPx = Math.max(Math.ceil(timeCursor * zoomPxPerSec), 320);
    return { segments, totalDuration: timeCursor, totalTrackPx };
  }, [clips, zoomPxPerSec]);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const selectedClipIdxRef = useRef(selectedClipIdx);
  selectedClipIdxRef.current = selectedClipIdx;

  // Continuous Every-Second Ruler across the entire timeline!
  const rulerTicks = useMemo<RulerTick[]>(() => {
    const total = layout.totalDuration;
    if (total <= 0) return [];
    const ticks: RulerTick[] = [];

    if (zoomPxPerSec >= 130) {
      // Deep zoom: label every 0.5s, sub-ticks every 0.1s
      const steps = Math.ceil(total * 10);
      for (let i = 0; i <= steps; i += 1) {
        const t = i / 10;
        const isHalfSec = i % 5 === 0;
        ticks.push({
          key: `t-${i}`,
          px: Math.round(t * zoomPxPerSec),
          label: isHalfSec ? `${t.toFixed(1)}s` : '',
          major: isHalfSec,
        });
      }
    } else if (zoomPxPerSec >= 38) {
      // Standard zoom: label EVERY SINGLE SECOND (0s, 1s, 2s, 3s, 4s...) + 0.5s sub-ticks
      const steps = Math.ceil(total * 2);
      for (let i = 0; i <= steps; i += 1) {
        const t = i / 2;
        const isWhole = i % 2 === 0;
        ticks.push({
          key: `t-${i}`,
          px: Math.round(t * zoomPxPerSec),
          label: isWhole ? `${Math.round(t)}s` : '',
          major: isWhole,
        });
      }
    } else {
      // Zoomed far out: tick every 1s, label every 2s (prevents overlapping digits)
      const maxSec = Math.ceil(total);
      for (let s = 0; s <= maxSec; s += 1) {
        const isEven = s % 2 === 0;
        ticks.push({
          key: `t-${s}`,
          px: Math.round(s * zoomPxPerSec),
          label: isEven ? `${s}s` : '',
          major: isEven,
        });
      }
    }
    return ticks;
  }, [layout.totalDuration, zoomPxPerSec]);

  // Measure Row 1 stage reactively
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => setStageSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasEditorPlan, editorPlanQuery.isLoading]);

  // Non-passive 2-finger pinch + trackpad pinch on Row 1 preview stage
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const getBounds = () => {
      const { w, h } = stageSizeRef.current;
      const fitW = h > 0 ? Math.min(w, h * videoAspectRef.current) : w;
      const curW = w > fitW ? fitW + (w - fitW) * previewFillRef.current : w;
      return { w, fitW, curW };
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const { curW } = getBounds();
        previewPinchRef.current = { startDist: Math.max(10, Math.hypot(dx, dy)), startWidth: curW };
        ignoreNextStageTapRef.current = true;
        flashPinchHud();
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && previewPinchRef.current) {
        e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        const { w, fitW } = getBounds();
        if (w <= fitW + 1) return;
        const ratio = dist / previewPinchRef.current.startDist;
        const nextW = Math.max(fitW, Math.min(w, previewPinchRef.current.startWidth * ratio));
        setPreviewFill(Math.max(0, Math.min(1, (nextW - fitW) / (w - fitW))));
        flashPinchHud();
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2 && previewPinchRef.current) {
        previewPinchRef.current = null;
        setTimeout(() => {
          ignoreNextStageTapRef.current = false;
        }, 250);
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setPreviewFill((prev) => Math.max(0, Math.min(1, prev - e.deltaY * 0.008)));
      flashPinchHud();
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('wheel', onWheel);
    };
  }, [flashPinchHud, hasEditorPlan, editorPlanQuery.isLoading]);

  const dragReorderAtClientX = useCallback(
    (clientX: number) => {
      const sc = timelineScrollRef.current;
      const curIdx = draggingClipIdxRef.current;
      if (!sc || curIdx === null) return;
      const rect = sc.getBoundingClientRect();

      // Gentle edge auto-scroll when dragging near left/right edge of screen
      if (clientX < rect.left + 44) {
        sc.scrollLeft = Math.max(0, sc.scrollLeft - 10);
      } else if (clientX > rect.right - 44) {
        sc.scrollLeft = Math.min(sc.scrollWidth - sc.clientWidth, sc.scrollLeft + 10);
      }

      const contentX = clientX - rect.left + sc.scrollLeft - 12;
      const segs = layoutRef.current.segments;
      if (curIdx > 0) {
        const prevSeg = segs[curIdx - 1];
        if (contentX < prevSeg.pxStart + prevSeg.widthPx * 0.55) {
          const movedTo = moveClip(curIdx, curIdx - 1);
          if (movedTo !== null) {
            draggingClipIdxRef.current = movedTo;
            setDraggingClipIdx(movedTo);
            return;
          }
        }
      }
      if (curIdx < segs.length - 1) {
        const nextSeg = segs[curIdx + 1];
        if (contentX > nextSeg.pxStart + nextSeg.widthPx * 0.45) {
          const movedTo = moveClip(curIdx, curIdx + 1);
          if (movedTo !== null) {
            draggingClipIdxRef.current = movedTo;
            setDraggingClipIdx(movedTo);
          }
        }
      }
    },
    [moveClip]
  );

  // Non-passive 2-finger pinch on Row 2 Timeline (cancels any clip hold/drag immediately!)
  useEffect(() => {
    const el = timelineScrollRef.current;
    if (!el) return;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        // Pinch takes 100% priority over clip holding/dragging!
        isTimelinePinchingRef.current = true;
        cancelHoldAndDrag();

        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const rect = el.getBoundingClientRect();
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
        const anchorRatio = (el.scrollLeft + midX) / Math.max(1, el.scrollWidth);
        timelinePinchRef.current = {
          startDist: Math.max(10, Math.hypot(dx, dy)),
          startZoom: zoomPxPerSecRef.current,
          midX,
          anchorRatio,
        };
        userManualScrollUntilRef.current = Date.now() + 1400;
        flashTimelineZoomHud();
      } else if (e.touches.length === 1) {
        userManualScrollUntilRef.current = Date.now() + 1000;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length >= 2 && timelinePinchRef.current) {
        e.preventDefault();
        cancelHoldAndDrag();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        const { startDist, startZoom, midX, anchorRatio } = timelinePinchRef.current;
        const nextZoom = Math.max(22, Math.min(240, Math.round(startZoom * (dist / startDist))));
        if (nextZoom !== zoomPxPerSecRef.current) {
          setZoomPxPerSec(nextZoom);
          requestAnimationFrame(() => {
            if (!timelineScrollRef.current) return;
            const sc = timelineScrollRef.current;
            sc.scrollLeft = Math.max(0, anchorRatio * sc.scrollWidth - midX);
          });
        }
        userManualScrollUntilRef.current = Date.now() + 1400;
        flashTimelineZoomHud();
      } else if (draggingClipIdxRef.current !== null && e.touches.length === 1) {
        // In 2s-hold Drag Mode on mobile: lock scroll and slide clip straight left/right!
        e.preventDefault();
        dragReorderAtClientX(e.touches[0].clientX);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        timelinePinchRef.current = null;
        if (e.touches.length === 0) {
          if (draggingClipIdxRef.current !== null) {
            const droppedIdx = draggingClipIdxRef.current;
            cancelHoldAndDrag();
            setTimeout(() => {
              ignoreNextClipClickRef.current = false;
              setSelectedClipIdx(droppedIdx);
            }, 30);
          }
          setTimeout(() => {
            isTimelinePinchingRef.current = false;
          }, 120);
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const midX = e.clientX - rect.left;
        const anchorRatio = (el.scrollLeft + midX) / Math.max(1, el.scrollWidth);
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        const nextZoom = Math.max(22, Math.min(240, Math.round(zoomPxPerSecRef.current * factor)));
        setZoomPxPerSec(nextZoom);
        requestAnimationFrame(() => {
          if (!timelineScrollRef.current) return;
          const sc = timelineScrollRef.current;
          sc.scrollLeft = Math.max(0, anchorRatio * sc.scrollWidth - midX);
        });
        userManualScrollUntilRef.current = Date.now() + 1400;
        flashTimelineZoomHud();
      } else if (Math.abs(e.deltaX) > 2) {
        userManualScrollUntilRef.current = Date.now() + 1000;
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('wheel', onWheel);
    };
  }, [
    cancelHoldAndDrag,
    dragReorderAtClientX,
    flashTimelineZoomHud,
    hasEditorPlan,
    editorPlanQuery.isLoading,
    setSelectedClipIdx,
    setZoomPxPerSec,
  ]);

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

  // Move linear playhead + exact second chip + smooth auto-scroll during playback
  const updatePlayheadPosition = useCallback((tlTime: number, autoFollow = false) => {
    const playheadEl = playheadRef.current;
    if (!playheadEl) return;

    const px = Math.max(0, tlTime * zoomPxPerSecRef.current);
    playheadEl.style.transform = `translateX(${px}px)`;

    if (playheadLabelRef.current) {
      playheadLabelRef.current.textContent = `${tlTime.toFixed(1)}s`;
    }

    if (autoFollow && timelineScrollRef.current && Date.now() > userManualScrollUntilRef.current) {
      const sc = timelineScrollRef.current;
      const vw = sc.clientWidth;
      const maxScroll = Math.max(0, sc.scrollWidth - vw);
      if (maxScroll > 0) {
        const targetScroll = Math.max(0, Math.min(maxScroll, px - vw * 0.38));
        const diff = targetScroll - sc.scrollLeft;
        if (Math.abs(diff) > 120) {
          sc.scrollLeft = targetScroll;
        } else if (Math.abs(diff) > 1) {
          sc.scrollLeft += diff * 0.22;
        }
      }
    }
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
      updatePlayheadPosition(tlTime, true);

      if (ct >= seg.clip.end - 0.05) {
        const nextIdx = seg.idx + 1;
        if (nextIdx < segments.length) {
          const trKey = seg.clip.transitionAfter || 'cut';
          const nextSeg = segments[nextIdx];
          selectedClipIdxRef.current = nextIdx;
          setSelectedClipIdx(nextIdx);
          setCurrentTimelineTime(nextSeg.tlStart);
          updatePlayheadPosition(nextSeg.tlStart, true);
          videoRef.current.playbackRate = nextSeg.clip.speed || 1.0;
          performVideoSeek(nextSeg.clip.start, trKey);
        } else {
          stopPlayback();
          selectedClipIdxRef.current = 0;
          setSelectedClipIdx(0);
          setCurrentTimelineTime(0);
          updatePlayheadPosition(0, true);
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
      updatePlayheadPosition(seg.tlStart, true);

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
      updatePlayheadPosition(clamped, autoPlay);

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
      updatePlayheadPosition(tlTime, true);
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

  // ---- 2-Second Hold-to-Drag Mode (Zero conflict with 2-finger pinch or horizontal scroll!) ----
  const handleClipPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, idx: number) => {
      if (e.button !== 0 || isTimelinePinchingRef.current || trimDragRef.current) return;
      cancelHoldAndDrag();

      const pointerId = e.pointerId;
      holdSessionRef.current = {
        pointerId,
        idx,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
      };

      // Subtle progress indicator starts after 200ms so quick taps never flash
      holdFeedbackTimerRef.current = setTimeout(() => {
        if (
          holdSessionRef.current?.pointerId === pointerId &&
          !holdSessionRef.current.moved &&
          !isTimelinePinchingRef.current
        ) {
          setHoldingClipIdx(idx);
        }
      }, HOLD_FEEDBACK_DELAY_MS);

      // Automatically enter Drag Mode after holding still for 2.0 seconds!
      holdActivateTimerRef.current = setTimeout(() => {
        if (
          holdSessionRef.current?.pointerId === pointerId &&
          !holdSessionRef.current.moved &&
          !isTimelinePinchingRef.current
        ) {
          stopPlayback();
          setHoldingClipIdx(null);
          draggingClipIdxRef.current = idx;
          setDraggingClipIdx(idx);
          selectedClipIdxRef.current = idx;
          setSelectedClipIdx(idx);
          ignoreNextClipClickRef.current = true;
          if (typeof navigator !== 'undefined' && navigator.vibrate) {
            navigator.vibrate(35);
          }
        }
      }, HOLD_TO_DRAG_MS);

      const onWindowMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        if (isTimelinePinchingRef.current) {
          cleanup();
          return;
        }
        const session = holdSessionRef.current;
        if (!session) return;

        // If STILL waiting for the 2-second hold: any movement > 10px cancels hold -> clean horizontal scroll!
        if (draggingClipIdxRef.current === null) {
          if (Math.hypot(ev.clientX - session.startX, ev.clientY - session.startY) > 10) {
            session.moved = true;
            cancelHoldAndDrag();
          }
          return;
        }

        // In Drag Mode: slide straight LEFT or RIGHT to reorder live!
        dragReorderAtClientX(ev.clientX);
      };

      const cleanup = () => {
        const droppedIdx = draggingClipIdxRef.current;
        cancelHoldAndDrag();
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowUp);
        window.removeEventListener('pointercancel', onWindowUp);
        if (droppedIdx !== null) {
          setTimeout(() => {
            seekToClip(droppedIdx, false);
            ignoreNextClipClickRef.current = false;
          }, 30);
        }
      };

      const onWindowUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
      };

      window.addEventListener('pointermove', onWindowMove);
      window.addEventListener('pointerup', onWindowUp);
      window.addEventListener('pointercancel', onWindowUp);
    },
    [cancelHoldAndDrag, dragReorderAtClientX, seekToClip, setSelectedClipIdx, stopPlayback]
  );

  // ---- Draggable Left/Right Clip Edge Trim Handles (live ripple!) ----
  const handleStartTrim = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, idx: number, field: 'start' | 'end') => {
      e.stopPropagation();
      e.preventDefault();
      cancelHoldAndDrag();
      const seg = layoutRef.current.segments[idx];
      if (!seg) return;

      stopPlayback();
      snapshotForTrim();
      trimDragRef.current = {
        idx,
        field,
        startX: e.clientX,
        origStart: seg.clip.start,
        origEnd: seg.clip.end,
        speed: seg.clip.speed || 1.0,
      };
      setTrimHudText(
        `${field === 'start' ? 'In' : 'Out'} ${seg.clip[field].toFixed(2)}s · ${seg.dur.toFixed(1)}s`
      );

      const onMove = (ev: PointerEvent) => {
        const drag = trimDragRef.current;
        if (!drag) return;
        const dx = ev.clientX - drag.startX;
        const dtOut = dx / zoomPxPerSecRef.current;
        const dtSrc = dtOut * drag.speed;
        const rawTarget = drag.field === 'start' ? drag.origStart + dtSrc : drag.origEnd + dtSrc;
        const maxDur =
          (videoRef.current?.duration && Number.isFinite(videoRef.current.duration)
            ? videoRef.current.duration
            : editorConfig?.proxyDuration) || 600;

        const nextVal = setClipEdgeLive(drag.idx, drag.field, rawTarget, maxDur);
        if (nextVal !== null) {
          const curClip = useEditorStore.getState().clips[drag.idx];
          if (curClip) {
            const outDur = clipOutputDuration(curClip);
            setTrimHudText(
              `${drag.field === 'start' ? 'In' : 'Out'} ${nextVal.toFixed(2)}s · ${outDur.toFixed(
                1
              )}s`
            );
            const now = Date.now();
            if (now - lastTrimScrubTsRef.current > 55 && videoRef.current) {
              lastTrimScrubTsRef.current = now;
              try {
                videoRef.current.currentTime =
                  drag.field === 'start'
                    ? curClip.start
                    : Math.max(curClip.start, curClip.end - 0.04);
              } catch {}
            }
          }
        }
      };

      const onUp = () => {
        trimDragRef.current = null;
        setTrimHudText(null);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [cancelHoldAndDrag, editorConfig?.proxyDuration, setClipEdgeLive, snapshotForTrim, stopPlayback]
  );

  // Linear ruler click: x -> exact second
  const handleRulerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    const targetSec = x / zoomPxPerSecRef.current;
    syncVideoToTimelineTime(targetSec, false);
  };

  // Load clips whenever product or post changes
  useEffect(() => {
    if (!activeProduct || !activePost || !editorConfig) return;
    const planKey = `${activeProduct.slug}::${activePost.id}`;
    if (loadedPlanKeyRef.current === planKey) return;
    loadedPlanKeyRef.current = planKey;

    stopPlayback();
    cancelHoldAndDrag();
    const basePlan = editorConfig.plans[activePost.id];
    if (Array.isArray(activePost.editorClips) && activePost.editorClips.length > 0) {
      loadClips(activePost.editorClips, false);
    } else if (basePlan?.clips) {
      loadClips(basePlan.clips, false);
    } else {
      loadClips([], false);
    }
    setCurrentTimelineTime(0);
  }, [activePost, activeProduct, cancelHoldAndDrag, editorConfig, loadClips, stopPlayback]);

  // Keep playhead synced when zoom or clip widths change
  useEffect(() => {
    updatePlayheadPosition(currentTimelineTime, false);
  }, [clips, currentTimelineTime, updatePlayheadPosition, zoomPxPerSec]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      stopPlayback();
      cancelHoldAndDrag();
      if (pinchHudTimerRef.current) clearTimeout(pinchHudTimerRef.current);
      if (timelineZoomHudTimerRef.current) clearTimeout(timelineZoomHudTimerRef.current);
    };
  }, [cancelHoldAndDrag, stopPlayback]);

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
      userManualScrollUntilRef.current = 0;
      syncVideoToTimelineTime(currentTimelineTime, true);
    }
  };

  const handleStageClick = () => {
    if (ignoreNextStageTapRef.current) return;
    handleTogglePlay();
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

  if (loadingCatalog && !activeProduct) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-xs text-zinc-400">
        Loading timeline editor...
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 w-full flex flex-col overflow-hidden bg-zinc-950">
      {/* Compact Single-Row Studio Bar */}
      <div className="shrink-0 h-11 px-2 sm:px-3 border-b border-zinc-800/90 bg-zinc-950 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <Link
            to="/"
            search={{ product: activeProduct?.slug, tab: 'captions' }}
            title="Back to Board"
            className="inline-flex items-center justify-center h-8 w-8 sm:w-auto sm:px-2.5 gap-1 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-300 hover:text-zinc-100 transition-colors shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Board</span>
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
              className="h-8 rounded-lg border border-zinc-700/90 bg-zinc-900 px-2 text-[11px] font-medium text-zinc-100 focus:outline-none focus:border-amber-400 max-w-[130px] sm:max-w-[210px] truncate"
            >
              {availablePosts.map((p) => (
                <option key={p.id} value={p.id}>
                  #{p.index} · {p.displayName}
                </option>
              ))}
            </select>
          )}
        </div>

        {hasEditorPlan && activePost && (
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-7 sm:w-8"
              title="Undo"
              disabled={history.length === 0}
              onClick={undo}
            >
              <Undo2 className="w-3.5 h-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-7 sm:w-8"
              title="Redo"
              disabled={future.length === 0}
              onClick={redo}
            >
              <Redo2 className="w-3.5 h-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="hidden sm:inline-flex h-8 w-8"
              title="Reset to Original Plan"
              onClick={handleReset}
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="hidden md:inline-flex h-8 w-8"
              title="Copy Re-render Prompt"
              onClick={async () => {
                if (!activeProduct || !activePost) return;
                const ok = await copyToClipboard(
                  `Re-render ${activeProduct.name} #${activePost.index} (${activePost.videoFilename}) using my saved Creator Studio Board timeline edits and upload to ${activePost.displayName}'s TikTok draft.`
                );
                toast.success(ok ? 'Copied re-render prompt' : 'Select text to copy');
              }}
            >
              <Copy className="w-3.5 h-3.5" />
            </Button>
            <Button
              variant="primary"
              size="xs"
              className="h-8 px-2.5 sm:px-3"
              disabled={saving || clips.length === 0}
              onClick={handleSave}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving' : isDirty ? 'Save*' : 'Save'}</span>
            </Button>
          </div>
        )}
      </div>

      {/* Empty State if product has no timeline proxy yet */}
      {!hasEditorPlan ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-zinc-800/80 border border-zinc-700 mx-auto flex items-center justify-center text-amber-400">
              <Clapperboard className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-zinc-100">
                Timeline proxy not generated for {activeProduct?.name || 'this product'} yet
              </h2>
              <p className="text-xs text-zinc-400">
                Pick a product marked <span className="text-amber-300 font-semibold">Editor</span>{' '}
                above, or copy a prompt to generate the timeline proxy for this product.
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
                  <span>Copy Proxy Prompt</span>
                </Button>
              )}
            </div>
          </div>
        </div>
      ) : editorPlanQuery.isLoading ? (
        <div className="flex-1 flex items-center justify-center p-6 text-xs text-zinc-400">
          Loading clip timeline &amp; proxy stream...
        </div>
      ) : (
        <>
          {/* ================= ROW 1: FULL-BLEED PLAYBACK PREVIEW ================= */}
          <div
            ref={stageRef}
            onClick={handleStageClick}
            className="flex-1 min-h-0 w-full relative bg-black flex items-center justify-center overflow-hidden cursor-pointer select-none touch-none"
          >
            <div
              style={{
                width: previewBoxWidth ? `${previewBoxWidth}px` : '100%',
                height: '100%',
              }}
              className="relative h-full overflow-hidden bg-black"
            >
              <video
                ref={videoRef}
                src={proxyUrl}
                playsInline
                preload="auto"
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (v.videoWidth > 0 && v.videoHeight > 0) {
                    setVideoAspect(v.videoWidth / v.videoHeight);
                  }
                }}
                onSeeked={finishPendingSeek}
                onError={() => {
                  clearSeekFallback();
                  seekingClipRef.current = false;
                  pendingTransitionRef.current = null;
                  hideTransitionCanvas();
                }}
                className="w-full h-full object-cover"
              />
              <canvas
                ref={canvasRef}
                className="hidden pointer-events-none absolute inset-0 w-full h-full object-cover z-10"
              />
              <span
                ref={trBadgeRef}
                className="hidden pointer-events-none absolute top-2.5 left-2.5 z-20 px-2.5 py-0.5 rounded-full bg-black/75 border border-amber-400/50 text-[10px] font-semibold text-amber-300 backdrop-blur-sm"
              />
            </div>

            {/* Live Edge-Trim or Drag-Mode HUD Pill */}
            {(trimHudText || draggingClipIdx !== null) && (
              <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 z-30 px-3 py-1 rounded-full bg-amber-400 text-zinc-950 text-[11px] font-mono font-bold shadow-lg inline-flex items-center gap-1.5 whitespace-nowrap">
                {draggingClipIdx !== null ? (
                  <>
                    <MoveHorizontal className="w-3.5 h-3.5" />
                    <span>Drag Mode · Slide left or right</span>
                  </>
                ) : (
                  trimHudText
                )}
              </div>
            )}

            {/* Preview Pinch Zoom HUD */}
            {showPinchHud && (
              <div className="pointer-events-none absolute top-2.5 right-2.5 z-30 px-2.5 py-1 rounded-full bg-black/75 border border-zinc-700 text-[10px] font-mono text-zinc-200 backdrop-blur-sm">
                {previewFill >= 0.98
                  ? 'Fill (Cover)'
                  : previewFill <= 0.02
                  ? 'Fit (Centered)'
                  : `${Math.round(previewFill * 100)}% Fill`}
              </div>
            )}

            {/* Subtle Play badge shown ONLY while paused & not trimming/dragging */}
            <div
              className={cn(
                'pointer-events-none absolute inset-0 z-20 flex items-center justify-center transition-opacity duration-150',
                isPlaying || trimHudText || draggingClipIdx !== null ? 'opacity-0' : 'opacity-100'
              )}
            >
              <div className="w-14 h-14 rounded-full bg-black/50 border border-white/25 backdrop-blur-sm flex items-center justify-center text-white shadow-xl">
                <Play className="w-6 h-6 fill-white ml-0.5" />
              </div>
            </div>
          </div>

          {/* ================= ROW 2: FLUSH FIXED-HEIGHT TIMELINE DOCK (Zero bottom space) ================= */}
          <div className="shrink-0 border-t border-zinc-800/90 bg-zinc-950 flex flex-col">
            {/* Strip 1: Transport + Fit/Fill Toggle + Timeline Zoom */}
            <div className="h-9 px-2.5 sm:px-4 border-b border-zinc-800/80 bg-zinc-900/85 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <button
                  type="button"
                  aria-label="Previous clip"
                  onClick={() => seekToClip(Math.max(0, selectedClipIdx - 1), isPlaying)}
                  className="w-7 h-6.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center shrink-0 transition-colors"
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                  onClick={handleTogglePlay}
                  className="w-8 h-6.5 rounded-md bg-amber-400 hover:bg-amber-300 text-zinc-950 flex items-center justify-center shrink-0 transition-colors"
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
                  className="w-7 h-6.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center shrink-0 transition-colors"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>

                <span className="text-[11px] font-mono tabular-nums text-zinc-200 truncate pl-1">
                  {fmtSec(currentTimelineTime)} / {fmtSec(layout.totalDuration)}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  title={previewFill > 0.5 ? 'Zoom out preview to Fit' : 'Fill preview row (Cover)'}
                  onClick={() => {
                    setPreviewFill((prev) => (prev > 0.5 ? 0 : 1));
                    flashPinchHud();
                  }}
                  className="inline-flex items-center gap-1 h-6.5 px-2 rounded-md bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 transition-colors"
                >
                  {previewFill > 0.5 ? (
                    <>
                      <Minimize2 className="w-3 h-3" />
                      <span className="hidden sm:inline">Fit</span>
                    </>
                  ) : (
                    <>
                      <Maximize2 className="w-3 h-3" />
                      <span className="hidden sm:inline">Fill</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  aria-label={isMuted ? 'Unmute' : 'Mute'}
                  onClick={() => setIsMuted(!isMuted)}
                  className="w-7 h-6.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center transition-colors"
                >
                  {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                </button>

                <div className="h-4 w-px bg-zinc-800 mx-0.5 hidden sm:block" />

                <button
                  type="button"
                  aria-label="Zoom out timeline"
                  onClick={() => {
                    setZoomPxPerSec(zoomPxPerSec - 20);
                    flashTimelineZoomHud();
                  }}
                  className="w-7 h-6.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <input
                  type="range"
                  min={22}
                  max={240}
                  value={zoomPxPerSec}
                  onChange={(e) => {
                    setZoomPxPerSec(Number(e.target.value));
                    flashTimelineZoomHud();
                  }}
                  className="hidden sm:block w-20 md:w-28 accent-amber-400 cursor-pointer"
                />
                <button
                  type="button"
                  aria-label="Zoom in timeline"
                  onClick={() => {
                    setZoomPxPerSec(zoomPxPerSec + 20);
                    flashTimelineZoomHud();
                  }}
                  className="w-7 h-6.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Strip 2: Continuous Every-Second Ruler + Playhead + Flush Clips + Floating Seam Transitions */}
            <div className="relative">
              {showTimelineZoomHud && (
                <div className="pointer-events-none absolute top-1 right-3 z-40 px-2 py-0.5 rounded-full bg-black/85 border border-zinc-700 text-[10px] font-mono text-amber-300 backdrop-blur-sm">
                  Zoom {Math.round((zoomPxPerSec / 68) * 100)}%
                </div>
              )}

              <div
                ref={timelineScrollRef}
                className="relative overflow-x-auto overflow-y-hidden px-3 py-1.5 no-scrollbar"
                style={{
                  touchAction: draggingClipIdx !== null ? 'none' : 'pan-x',
                }}
              >
                <div
                  className="relative min-w-max pr-8"
                  style={{ width: `${layout.totalTrackPx + 32}px` }}
                >
                  {/* Continuous Linear Every-Second Ruler */}
                  <div
                    style={{ width: `${layout.totalTrackPx}px` }}
                    onClick={handleRulerClick}
                    className="relative h-5 border-b border-zinc-800 mb-1.5 cursor-pointer select-none"
                  >
                    {rulerTicks.map((tick) => (
                      <div
                        key={tick.key}
                        style={{ left: `${tick.px}px` }}
                        className="absolute top-0 bottom-0 flex flex-col justify-end pointer-events-none"
                      >
                        {tick.label && (
                          <span className="text-[9px] font-mono text-zinc-400 leading-none pl-1 whitespace-nowrap">
                            {tick.label}
                          </span>
                        )}
                        <span
                          className={cn(
                            'w-px mt-0.5',
                            tick.major ? 'h-2 bg-zinc-500' : 'h-1 bg-zinc-700'
                          )}
                        />
                      </div>
                    ))}
                  </div>

                  {/* Linear Playhead with Live Timestamp Chip */}
                  <div
                    ref={playheadRef}
                    className="pointer-events-none absolute top-0 bottom-0 left-0 z-40 w-0.5 bg-amber-400"
                    style={{ transform: 'translateX(0px)' }}
                  >
                    <span
                      ref={playheadLabelRef}
                      className="absolute -top-0.5 -translate-x-1/2 px-1 py-0.5 rounded bg-amber-400 text-zinc-950 text-[8px] font-mono font-bold leading-none shadow whitespace-nowrap"
                    >
                      0.0s
                    </span>
                  </div>

                  {/* Flush Clip Track + Floating Transition Buttons Positioned Right on the Seams */}
                  <div
                    className="relative h-[74px] flex items-center"
                    style={{ width: `${layout.totalTrackPx}px` }}
                  >
                    {layout.segments.map((seg, idx) => {
                      const isSelected = idx === selectedClipIdx;
                      const isDragging = idx === draggingClipIdx;
                      const isHolding = idx === holdingClipIdx;

                      return (
                        <div
                          key={seg.clip.id}
                          style={{
                            width: `${seg.widthPx}px`,
                            WebkitTouchCallout: 'none',
                            WebkitUserSelect: 'none',
                          }}
                          onContextMenu={(e) => e.preventDefault()}
                          onPointerDown={(e) => handleClipPointerDown(e, idx)}
                          onClick={() => {
                            if (ignoreNextClipClickRef.current) return;
                            setActiveTransitionIdx(null);
                            seekToClip(idx, false);
                          }}
                          className={cn(
                            'relative h-full bg-zinc-900 overflow-hidden shrink-0 select-none border-y border-r border-zinc-950 first:border-l first:rounded-l-xl last:rounded-r-xl transition-transform',
                            isDragging
                              ? 'z-30 scale-[1.05] rounded-xl ring-2 ring-white border-amber-400 shadow-2xl cursor-grabbing'
                              : isSelected
                              ? 'z-10 ring-2 ring-amber-400 border-amber-400 rounded-lg'
                              : 'hover:brightness-110 cursor-pointer'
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
                          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-black/45 pointer-events-none" />

                          {/* 2-Second Hold-to-Drag Progress Bar */}
                          {isHolding && (
                            <div className="absolute top-0 left-0 right-0 h-1 bg-black/50 z-30 pointer-events-none">
                              <div className="h-full bg-amber-400 animate-hold-drag" />
                            </div>
                          )}

                          {/* Clip Info */}
                          <div
                            className={cn(
                              'relative z-10 h-full py-1.5 flex flex-col justify-between pointer-events-none',
                              isSelected ? 'px-4' : 'px-1.5'
                            )}
                          >
                            <div className="flex items-center justify-between gap-1">
                              {seg.widthPx >= 42 && (
                                <span className="px-1 py-0.5 rounded bg-black/70 text-[9px] font-bold text-zinc-100 leading-none">
                                  #{idx + 1}
                                </span>
                              )}
                              {seg.widthPx >= 58 && (
                                <span className="px-1 py-0.5 rounded bg-black/70 text-[9px] font-mono text-amber-300 leading-none">
                                  {seg.clip.speed}x
                                </span>
                              )}
                            </div>

                            {seg.widthPx >= 46 && (
                              <div className="space-y-0.5">
                                <p className="text-[10px] font-medium text-zinc-100 truncate leading-tight">
                                  {seg.clip.label}
                                </p>
                                <p className="text-[9px] font-mono text-zinc-300 leading-none truncate">
                                  {seg.dur.toFixed(1)}s
                                </p>
                              </div>
                            )}
                          </div>

                          {/* Draggable Left & Right Edge Trim Handles on Selected Clip */}
                          {isSelected && !isDragging && (
                            <>
                              <div
                                role="slider"
                                aria-label={`Trim clip #${idx + 1} start`}
                                title="Drag to trim clip start"
                                onPointerDown={(e) => handleStartTrim(e, idx, 'start')}
                                onTouchStart={(e) => e.stopPropagation()}
                                onClick={(e) => e.stopPropagation()}
                                style={{ touchAction: 'none' }}
                                className="absolute left-0 top-0 bottom-0 w-3.5 z-20 bg-amber-400 hover:bg-amber-300 cursor-ew-resize flex items-center justify-center"
                              >
                                <span className="w-0.5 h-5 rounded-full bg-zinc-950/80" />
                              </div>
                              <div
                                role="slider"
                                aria-label={`Trim clip #${idx + 1} end`}
                                title="Drag to trim clip end"
                                onPointerDown={(e) => handleStartTrim(e, idx, 'end')}
                                onTouchStart={(e) => e.stopPropagation()}
                                onClick={(e) => e.stopPropagation()}
                                style={{ touchAction: 'none' }}
                                className="absolute right-0 top-0 bottom-0 w-3.5 z-20 bg-amber-400 hover:bg-amber-300 cursor-ew-resize flex items-center justify-center"
                              >
                                <span className="w-0.5 h-5 rounded-full bg-zinc-950/80" />
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}

                    {/* Floating Compact Transition Buttons Anchored Directly on Each Seam (0px layout space!) */}
                    {draggingClipIdx === null &&
                      layout.segments.slice(0, -1).map((seg, idx) => {
                        const trMeta = getTransitionMeta(seg.clip.transitionAfter);
                        const isCustom = seg.clip.transitionAfter !== 'cut';
                        const isOpen = activeTransitionIdx === idx;
                        return (
                          <button
                            key={`tr-${seg.clip.id}`}
                            type="button"
                            title={`Transition #${idx + 1} → #${idx + 2}: ${trMeta.label}`}
                            style={{ left: `${seg.pxEnd}px` }}
                            onPointerDown={(e) => e.stopPropagation()}
                            onTouchStart={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveTransitionIdx(isOpen ? null : idx);
                            }}
                            className={cn(
                              'absolute top-1/2 -translate-x-1/2 -translate-y-1/2 z-30 w-[22px] h-[22px] rounded-md border flex items-center justify-center shadow-md transition-transform hover:scale-110',
                              isCustom
                                ? trMeta.badgeClass
                                : 'bg-zinc-950/90 border-zinc-600 text-zinc-300 hover:border-amber-400 hover:text-amber-300',
                              isOpen && 'ring-2 ring-white scale-110'
                            )}
                          >
                            {isCustom ? (
                              <Wand2 className="w-3 h-3" />
                            ) : (
                              <span className="w-2 h-0.5 rounded-full bg-current" />
                            )}
                          </button>
                        );
                      })}
                  </div>
                </div>
              </div>
            </div>

            {/* Strip 3: Flush Bottom Contextual Tool Bar (No Clip # label, zero extra space below) */}
            <div className="h-11 px-2.5 sm:px-4 border-t border-zinc-800/80 bg-zinc-900/80 flex items-center overflow-x-auto no-scrollbar">
              {activeTransitionIdx !== null && activeTransitionClip ? (
                <div className="flex items-center gap-1.5 min-w-max">
                  <Button
                    variant="outline"
                    size="xs"
                    className="border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 shrink-0"
                    onClick={() => previewTransitionAtBoundary(activeTransitionIdx)}
                  >
                    <Play className="w-3 h-3 fill-amber-200" />
                    <span>Preview</span>
                  </Button>

                  <div className="h-4 w-px bg-zinc-800 mx-0.5" />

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
                          'h-7 px-2.5 rounded-lg text-[11px] shrink-0 transition-colors',
                          isSelected
                            ? 'font-semibold bg-amber-400 text-zinc-950'
                            : 'font-medium border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-zinc-200'
                        )}
                      >
                        {tr.label}
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => {
                      const chosen = activeTransitionClip.transitionAfter;
                      applyTransitionToAll(chosen);
                      toast.success(`Applied ${getTransitionMeta(chosen).label} to all`);
                    }}
                    className="h-7 px-2.5 rounded-lg text-[11px] font-medium text-amber-300 hover:bg-amber-400/10 shrink-0 transition-colors"
                  >
                    Apply All
                  </button>

                  <Button
                    variant="secondary"
                    size="xs"
                    className="shrink-0"
                    onClick={() => setActiveTransitionIdx(null)}
                  >
                    Done
                  </Button>
                </div>
              ) : selectedClip ? (
                <div className="flex items-center gap-2 min-w-max">
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="secondary"
                      size="xs"
                      className="px-2"
                      title="Move Left"
                      disabled={selectedClipIdx === 0}
                      onClick={() => {
                        const next = moveClip(selectedClipIdx, selectedClipIdx - 1);
                        if (next !== null) setTimeout(() => seekToClip(next, false), 0);
                      }}
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Left</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      className="px-2"
                      title="Move Right"
                      disabled={selectedClipIdx === clips.length - 1}
                      onClick={() => {
                        const next = moveClip(selectedClipIdx, selectedClipIdx + 1);
                        if (next !== null) setTimeout(() => seekToClip(next, false), 0);
                      }}
                    >
                      <span className="hidden sm:inline">Right</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </Button>
                  </div>

                  <div className="h-4 w-px bg-zinc-800" />

                  {/* Trim In / Out fine nudge */}
                  {(['start', 'end'] as const).map((field) => (
                    <div key={field} className="flex items-center gap-1 shrink-0 text-[11px]">
                      <span className="text-zinc-400">{field === 'start' ? 'In' : 'Out'}</span>
                      <button
                        type="button"
                        onClick={() => {
                          if (nudgeClipTime(selectedClipIdx, field, -0.1)) {
                            setTimeout(() => seekToClip(selectedClipIdx, false), 0);
                          }
                        }}
                        className="w-6 h-6 rounded bg-zinc-800 hover:bg-zinc-700 flex items-center justify-center"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="font-mono tabular-nums text-zinc-100 w-10 text-center">
                        {selectedClip[field].toFixed(1)}s
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (nudgeClipTime(selectedClipIdx, field, 0.1)) {
                            setTimeout(() => seekToClip(selectedClipIdx, false), 0);
                          }
                        }}
                        className="w-6 h-6 rounded bg-zinc-800 hover:bg-zinc-700 flex items-center justify-center"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  ))}

                  <div className="h-4 w-px bg-zinc-800" />

                  {/* Speed Pills */}
                  <div className="flex items-center gap-1 shrink-0">
                    {SPEEDS.map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        onClick={() => {
                          setClipSpeed(selectedClipIdx, spd);
                          if (videoRef.current) videoRef.current.playbackRate = spd;
                        }}
                        className={cn(
                          'px-1.5 py-1 rounded text-[10px] font-mono transition-colors',
                          Math.abs(selectedClip.speed - spd) < 0.02
                            ? 'font-semibold bg-amber-400 text-zinc-950'
                            : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300'
                        )}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>

                  <div className="h-4 w-px bg-zinc-800" />

                  <Button
                    variant="secondary"
                    size="xs"
                    className="shrink-0"
                    onClick={() => duplicateClip(selectedClipIdx)}
                  >
                    <CopyPlus className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Dup</span>
                  </Button>
                  <Button
                    variant="danger"
                    size="xs"
                    className="shrink-0"
                    disabled={clips.length <= 1}
                    onClick={() => {
                      const next = deleteClip(selectedClipIdx);
                      if (next !== null) setTimeout(() => seekToClip(next, false), 0);
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              ) : (
                <span className="text-[11px] text-zinc-500">Tap a clip or transition to edit</span>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
