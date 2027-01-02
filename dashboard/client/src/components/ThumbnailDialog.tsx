import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  Bookmark,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Wand2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { useStudio } from '@/context/StudioContext';
import { cn } from '@/lib/utils';
import type { Product, ThumbnailItem } from '@/types/studio';

interface ThumbnailDialogProps {
  product: Product | null;
  thumb: ThumbnailItem | null;
  thumbs?: ThumbnailItem[];
  onSelectThumb?: (thumb: ThumbnailItem) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface ChannelCurves {
  r: number[];
  g: number[];
  b: number[];
}

interface ColorGrade {
  /** Per-channel tone curves (evenly spaced table points, 0..1), applied first. */
  curves?: ChannelCurves;
  /** 4x5 feColorMatrix values (20 numbers), applied after curves. */
  matrix?: number[];
}

interface FilterPreset {
  id: string;
  label: string;
  css: string;
  grade?: ColorGrade;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Build an evenly spaced curve table from a tone function. */
const curve = (fn: (x: number) => number, points = 17): number[] =>
  Array.from({ length: points }, (_, i) => +clamp01(fn(i / (points - 1))).toFixed(4));

const sCurve = (x: number, amount: number) => x + amount * Math.sin(2 * Math.PI * x) * -0.5 / Math.PI;

const FILTER_PRESETS: FilterPreset[] = [
  { id: 'original', label: 'Original', css: '' },
  {
    // Fitted against a Xiaomi "Harvest" before/after pair (mean error ~0.6%).
    id: 'harvest',
    label: 'Harvest',
    css: '',
    grade: {
      curves: {
        r: [0.073, 0.125, 0.188, 0.277, 0.388, 0.504, 0.601, 0.692, 0.783, 0.875, 0.966],
        g: [0.058, 0.106, 0.175, 0.28, 0.401, 0.514, 0.601, 0.682, 0.763, 0.845, 0.926],
        b: [0.109, 0.146, 0.197, 0.272, 0.367, 0.475, 0.597, 0.718, 0.831, 0.944, 1.0],
      },
      matrix: [
        0.75, 0.704, -0.1, 0, -0.093,
        -0.022, 0.885, 0.361, 0, -0.098,
        0.108, 0.138, 0.948, 0, -0.133,
        0, 0, 0, 1, 0,
      ],
    },
  },
  { id: 'vivid', label: 'Vivid', css: 'contrast(1.12) saturate(1.22) brightness(1.03)' },
  { id: 'warm', label: 'Warm', css: 'sepia(0.18) saturate(1.18) contrast(1.05) brightness(1.03)' },
  { id: 'cool', label: 'Cool', css: 'hue-rotate(-8deg) saturate(1.08) contrast(1.06) brightness(1.02)' },
  { id: 'crisp', label: 'Crisp', css: 'contrast(1.18) brightness(1.04) saturate(1.06)' },
  { id: 'moody', label: 'Moody', css: 'contrast(1.16) brightness(0.92) saturate(0.92) sepia(0.08)' },
  { id: 'bright', label: 'Bright', css: 'brightness(1.12) contrast(1.04) saturate(1.08)' },
  {
    id: 'teal-orange',
    label: 'Teal & Orange',
    css: 'saturate(1.1)',
    grade: {
      curves: {
        r: curve((x) => sCurve(x, 0.25) * 1.05 - 0.02),
        g: curve((x) => sCurve(x, 0.2) + 0.005),
        b: curve((x) => sCurve(x, 0.15) * 0.86 + 0.07),
      },
    },
  },
  {
    id: 'golden',
    label: 'Golden',
    css: 'contrast(1.04)',
    grade: {
      curves: {
        r: curve((x) => Math.pow(x, 0.9)),
        g: curve((x) => Math.pow(x, 0.96)),
        b: curve((x) => x * 0.86 + 0.02),
      },
    },
  },
  {
    id: 'sunset',
    label: 'Sunset',
    css: 'saturate(1.15)',
    grade: {
      curves: {
        r: curve((x) => Math.pow(x, 0.85) * 1.02),
        g: curve((x) => x * 0.97 + 0.01),
        b: curve((x) => x * 0.82 + 0.05),
      },
    },
  },
  {
    id: 'cinematic',
    label: 'Cinematic',
    css: 'saturate(0.88)',
    grade: {
      curves: {
        r: curve((x) => sCurve(x, 0.35) * 0.98 + 0.01),
        g: curve((x) => sCurve(x, 0.3) + 0.015),
        b: curve((x) => sCurve(x, 0.2) * 0.9 + 0.06),
      },
    },
  },
  {
    id: 'film',
    label: 'Film',
    css: 'saturate(0.85)',
    grade: {
      curves: {
        r: curve((x) => 0.05 + sCurve(x, 0.2) * 0.9),
        g: curve((x) => 0.05 + sCurve(x, 0.2) * 0.88),
        b: curve((x) => 0.08 + sCurve(x, 0.15) * 0.82),
      },
    },
  },
  {
    id: 'matte',
    label: 'Matte',
    css: 'saturate(0.9)',
    grade: {
      curves: {
        r: curve((x) => 0.08 + x * 0.87),
        g: curve((x) => 0.08 + x * 0.87),
        b: curve((x) => 0.09 + x * 0.85),
      },
    },
  },
  {
    id: 'vintage',
    label: 'Vintage',
    css: 'sepia(0.3) saturate(0.9)',
    grade: {
      curves: {
        r: curve((x) => 0.06 + x * 0.92),
        g: curve((x) => 0.04 + x * 0.9),
        b: curve((x) => 0.07 + x * 0.78),
      },
    },
  },
  {
    id: 'fresh',
    label: 'Fresh',
    css: 'brightness(1.05) saturate(1.08)',
    grade: {
      curves: {
        r: curve((x) => x * 0.98),
        g: curve((x) => Math.pow(x, 0.97)),
        b: curve((x) => Math.pow(x, 0.94)),
      },
    },
  },
  { id: 'bw', label: 'B&W', css: 'grayscale(1) contrast(1.15)' },
  { id: 'noir', label: 'Noir', css: 'grayscale(1) contrast(1.4) brightness(0.94)' },
];

/** Highlights tone curve: + recovers/brightens upper tones, - pulls them down. */
const highlightsCurve = (amount: number): number[] => {
  const h = amount / 100;
  return curve((x) => {
    const t = Math.max(0, (x - 0.45) / 0.55);
    return h >= 0 ? x + h * t * (1 - x) * 1.6 : x + h * t * t * 0.6;
  }, 33);
};

/** Shadows tone curve: + lifts dark tones, - deepens them. */
const shadowsCurve = (amount: number): number[] => {
  const s = amount / 100;
  return curve((x) => {
    const t = Math.max(0, 1 - x / 0.55);
    return x + s * t * t * (s >= 0 ? 0.45 : x * 1.2 + 0.15);
  }, 33);
};

/** Matches SVG feComponentTransfer type="table" linear interpolation. */
const tableLut = (table: number[]): Uint8ClampedArray => {
  const lut = new Uint8ClampedArray(256);
  const n = table.length - 1;
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    const k = Math.min(n - 1, Math.floor(c * n));
    const v = table[k] + (c * n - k) * (table[k + 1] - table[k]);
    lut[i] = Math.round(clamp01(v) * 255);
  }
  return lut;
};

interface GradeStage {
  kind: 'curves' | 'matrix';
  curves?: ChannelCurves;
  matrix?: number[];
}

/** Applies grade stages to RGBA pixels exactly like the SVG preview filter chain. */
const applyStages = (data: Uint8ClampedArray, stages: GradeStage[]) => {
  for (const stage of stages) {
    if (stage.kind === 'curves' && stage.curves) {
      const lr = tableLut(stage.curves.r);
      const lg = tableLut(stage.curves.g);
      const lb = tableLut(stage.curves.b);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = lr[data[i]];
        data[i + 1] = lg[data[i + 1]];
        data[i + 2] = lb[data[i + 2]];
      }
    } else if (stage.kind === 'matrix' && stage.matrix) {
      const m = stage.matrix;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i] / 255;
        const g = data[i + 1] / 255;
        const b = data[i + 2] / 255;
        data[i] = Math.round(clamp01(m[0] * r + m[1] * g + m[2] * b + m[4]) * 255);
        data[i + 1] = Math.round(clamp01(m[5] * r + m[6] * g + m[7] * b + m[9]) * 255);
        data[i + 2] = Math.round(clamp01(m[10] * r + m[11] * g + m[12] * b + m[14]) * 255);
      }
    }
  }
};

interface SavedLook {
  id: string;
  name: string;
  presetId: string;
  brightness: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  warmth: number;
  tint: number;
}

const SAVED_LOOKS_KEY = 'studio_saved_thumb_looks_v1';

const loadSavedLooks = (): SavedLook[] => {
  try {
    const raw = localStorage.getItem(SAVED_LOOKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const persistSavedLooks = (looks: SavedLook[]) => {
  try {
    localStorage.setItem(SAVED_LOOKS_KEY, JSON.stringify(looks));
  } catch {
    // Ignore storage quota errors
  }
};

export function ThumbnailDialog({
  product,
  thumb,
  thumbs,
  onSelectThumb,
  open,
  onOpenChange,
}: ThumbnailDialogProps) {
  const { updateProductFields } = useStudio();
  const navigate = useNavigate();

  const [presetId, setPresetId] = useState<string>('original');
  const [showAdjust, setShowAdjust] = useState<boolean>(false);
  const [brightness, setBrightness] = useState<number>(100);
  const [contrast, setContrast] = useState<number>(100);
  const [highlights, setHighlights] = useState<number>(0);
  const [shadows, setShadows] = useState<number>(0);
  const [saturation, setSaturation] = useState<number>(100);
  const [warmth, setWarmth] = useState<number>(0);
  const [tint, setTint] = useState<number>(0);
  const [exporting, setExporting] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  const [savedLooks, setSavedLooks] = useState<SavedLook[]>(() => loadSavedLooks());
  const [activeSavedId, setActiveSavedId] = useState<string | null>(null);
  const [isNamingSave, setIsNamingSave] = useState<boolean>(false);
  const [saveName, setSaveName] = useState<string>('');

  const thumbList = thumbs && thumbs.length > 0 ? thumbs : product?.thumbnails || [];
  const currentIdx = thumb ? thumbList.findIndex((t) => t.id === thumb.id) : -1;
  const canNavigate = Boolean(onSelectThumb && thumbList.length > 1 && currentIdx >= 0);

  /** Reset ONLY adjustments; keep the selected filter preset intact. */
  const resetAdjustments = () => {
    setBrightness(100);
    setContrast(100);
    setHighlights(0);
    setShadows(0);
    setSaturation(100);
    setWarmth(0);
    setTint(0);
  };

  useEffect(() => {
    if (!open) {
      setShowAdjust(false);
      setIsFullscreen(false);
      setIsNamingSave(false);
      setSaveName('');
    }
  }, [open]);

  const activePreset = useMemo(
    () => FILTER_PRESETS.find((p) => p.id === presetId) || FILTER_PRESETS[0],
    [presetId]
  );

  const activeSavedLook = useMemo(
    () => savedLooks.find((l) => l.id === activeSavedId) || null,
    [savedLooks, activeSavedId]
  );

  const isSavedDirty = useMemo(() => {
    if (!activeSavedLook) return false;
    return (
      activeSavedLook.presetId !== presetId ||
      activeSavedLook.brightness !== brightness ||
      activeSavedLook.contrast !== contrast ||
      activeSavedLook.highlights !== highlights ||
      activeSavedLook.shadows !== shadows ||
      activeSavedLook.saturation !== saturation ||
      activeSavedLook.warmth !== warmth ||
      activeSavedLook.tint !== tint
    );
  }, [
    activeSavedLook,
    presetId,
    brightness,
    contrast,
    highlights,
    shadows,
    saturation,
    warmth,
    tint,
  ]);

  const applySavedLook = (look: SavedLook) => {
    if (activeSavedId === look.id) {
      // Deselect saved setting link while retaining current filter + adjustments
      setActiveSavedId(null);
      return;
    }
    setPresetId(look.presetId);
    setBrightness(look.brightness);
    setContrast(look.contrast);
    setHighlights(look.highlights);
    setShadows(look.shadows);
    setSaturation(look.saturation);
    setWarmth(look.warmth);
    setTint(look.tint);
    setActiveSavedId(look.id);
    setIsNamingSave(false);
  };

  const handleSaveNewLook = () => {
    const trimmed = saveName.trim();
    if (!trimmed) return;
    const newLook: SavedLook = {
      id: `look_${Date.now()}`,
      name: trimmed,
      presetId,
      brightness,
      contrast,
      highlights,
      shadows,
      saturation,
      warmth,
      tint,
    };
    const next = [...savedLooks, newLook];
    setSavedLooks(next);
    persistSavedLooks(next);
    setActiveSavedId(newLook.id);
    setIsNamingSave(false);
    setSaveName('');
    toast.success(`Saved setting "${trimmed}"`);
  };

  const handleUpdateSavedLook = () => {
    if (!activeSavedLook) return;
    const next = savedLooks.map((l) =>
      l.id === activeSavedLook.id
        ? {
            ...l,
            presetId,
            brightness,
            contrast,
            highlights,
            shadows,
            saturation,
            warmth,
            tint,
          }
        : l
    );
    setSavedLooks(next);
    persistSavedLooks(next);
    toast.success(`Updated "${activeSavedLook.name}"`);
  };

  const handleDeleteSavedLook = (id: string, name: string) => {
    const next = savedLooks.filter((l) => l.id !== id);
    setSavedLooks(next);
    persistSavedLooks(next);
    if (activeSavedId === id) setActiveSavedId(null);
    toast.success(`Deleted "${name}"`);
  };

  const hasColorBalance = warmth !== 0 || tint !== 0;
  const hasCustomAdjust =
    brightness !== 100 ||
    contrast !== 100 ||
    highlights !== 0 ||
    shadows !== 0 ||
    saturation !== 100 ||
    hasColorBalance;
  const isFiltered = activePreset.id !== 'original' || hasCustomAdjust;

  const baseCssFilter = useMemo(() => {
    const parts: string[] = [];
    if (activePreset.css) parts.push(activePreset.css);
    if (brightness !== 100) parts.push(`brightness(${(brightness / 100).toFixed(2)})`);
    if (contrast !== 100) parts.push(`contrast(${(contrast / 100).toFixed(2)})`);
    if (saturation !== 100) parts.push(`saturate(${(saturation / 100).toFixed(2)})`);
    return parts.length > 0 ? parts.join(' ') : 'none';
  }, [activePreset, brightness, contrast, saturation]);

  const gradeStages = useMemo<GradeStage[]>(() => {
    const stages: GradeStage[] = [];
    if (activePreset.grade?.curves) {
      stages.push({ kind: 'curves', curves: activePreset.grade.curves });
    }
    if (activePreset.grade?.matrix) {
      stages.push({ kind: 'matrix', matrix: activePreset.grade.matrix });
    }
    if (highlights !== 0) {
      const hc = highlightsCurve(highlights);
      stages.push({ kind: 'curves', curves: { r: hc, g: hc, b: hc } });
    }
    if (shadows !== 0) {
      const sc = shadowsCurve(shadows);
      stages.push({ kind: 'curves', curves: { r: sc, g: sc, b: sc } });
    }
    if (hasColorBalance) {
      const w = warmth / 100;
      const t = tint / 100;
      const rGain = (1 + w * 0.24) * (1 + t * 0.14);
      const gGain = (1 + w * 0.05) * (1 - t * 0.2);
      const bGain = (1 - w * 0.24) * (1 + t * 0.14);
      stages.push({
        kind: 'matrix',
        matrix: [
          rGain, 0, 0, 0, 0,
          0, gGain, 0, 0, 0,
          0, 0, bGain, 0, 0,
          0, 0, 0, 1, 0,
        ],
      });
    }
    return stages;
  }, [activePreset, highlights, shadows, hasColorBalance, warmth, tint]);

  const combinedFilterCss = useMemo(() => {
    if (gradeStages.length === 0) return baseCssFilter;
    return baseCssFilter === 'none'
      ? 'url(#thumb-grade-filter)'
      : `${baseCssFilter} url(#thumb-grade-filter)`;
  }, [baseCssFilter, gradeStages.length]);

  const goPrev = () => {
    if (!canNavigate || !onSelectThumb) return;
    const prevIdx = (currentIdx - 1 + thumbList.length) % thumbList.length;
    onSelectThumb(thumbList[prevIdx]);
  };

  const goNext = () => {
    if (!canNavigate || !onSelectThumb) return;
    const nextIdx = (currentIdx + 1) % thumbList.length;
    onSelectThumb(thumbList[nextIdx]);
  };

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === 'Escape' && isFullscreen) {
        e.preventDefault();
        e.stopPropagation();
        setIsFullscreen(false);
        return;
      }
      if (!canNavigate) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, canNavigate, currentIdx, thumbList, isFullscreen]);

  if (!product || !thumb) return null;

  const toggleUsed = async () => {
    const nextThumbs = (product.thumbnails || []).map((t) =>
      t.id === thumb.id ? { ...t, used: !t.used } : t
    );
    const saved = await updateProductFields(product, { thumbnails: nextThumbs });
    if (saved) {
      onOpenChange(false);
      toast.success(thumb.used ? 'Thumbnail unmarked' : 'Thumbnail marked as used');
    }
  };

  const openAnimate = () => {
    onOpenChange(false);
    void navigate({
      to: '/animate',
      search: {
        product: product.slug,
        thumb: thumb.id,
      },
    });
  };

  const handleDownload = async () => {
    if (!isFiltered) {
      const a = document.createElement('a');
      a.href = `${thumb.downloadUrl}?download=1`;
      a.download = thumb.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }

    setExporting(true);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not load image for filtering.'));
        el.src = thumb.imageUrl;
      });

      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || 1080;
      canvas.height = img.naturalHeight || 1920;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.filter = baseCssFilter;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      if (gradeStages.length > 0) {
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        applyStages(imgData.data, gradeStages);
        ctx.putImageData(imgData, 0, 0);
      }

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.98)
      );
      if (!blob) throw new Error('Failed to export filtered JPG');

      const base = thumb.filename.replace(/\.(jpe?g|png|webp)$/i, '');
      const suffix = activePreset.id !== 'original' ? activePreset.id : 'filtered';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${base}_${suffix}.jpg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast.success(`Downloaded ${activePreset.label} filtered JPG`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not export filtered image');
    } finally {
      setExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (!next && isFullscreen) {
        setIsFullscreen(false);
        return;
      }
      onOpenChange(next);
    }}>
      <DialogContent
        title={`#${thumb.index} · ${thumb.filename}`}
        subtitle={`${product.name} · Account ${thumb.account} (${thumb.displayName})`}
      >
        <div className="relative flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden p-2">
          <button
            type="button"
            aria-label="View fullscreen"
            title="Fullscreen"
            onClick={() => setIsFullscreen(true)}
            className="absolute top-2.5 right-2.5 z-10 w-8 h-8 rounded-lg bg-black/70 hover:bg-black/90 text-zinc-100 border border-zinc-700/80 backdrop-blur-sm flex items-center justify-center shadow-lg transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          {canNavigate && (
            <button
              type="button"
              aria-label="Previous thumbnail"
              onClick={goPrev}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full bg-black/70 hover:bg-black/90 text-zinc-100 border border-zinc-700/80 backdrop-blur-sm flex items-center justify-center shadow-lg transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}
          <img
            src={thumb.imageUrl}
            alt={thumb.filename}
            onClick={() => setIsFullscreen(true)}
            style={{ filter: combinedFilterCss }}
            className="max-h-[60dvh] w-auto max-w-full rounded-lg object-contain select-none cursor-zoom-in transition-[filter] duration-150"
          />
          {canNavigate && (
            <button
              type="button"
              aria-label="Next thumbnail"
              onClick={goNext}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full bg-black/70 hover:bg-black/90 text-zinc-100 border border-zinc-700/80 backdrop-blur-sm flex items-center justify-center shadow-lg transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          )}
          {canNavigate && (
            <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-black/70 text-zinc-200 border border-zinc-700/70 backdrop-blur-sm">
              {currentIdx + 1} / {thumbList.length}
            </span>
          )}
        </div>

        {/* Fullscreen Overlay */}
        {isFullscreen && (
          <div
            className="fixed inset-0 z-[100] bg-black flex items-center justify-center p-2 sm:p-4"
            onClick={() => setIsFullscreen(false)}
          >
            <button
              type="button"
              aria-label="Exit fullscreen"
              title="Exit fullscreen"
              onClick={(e) => {
                e.stopPropagation();
                setIsFullscreen(false);
              }}
              className="absolute top-3 right-3 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900/90 hover:bg-zinc-800 text-zinc-100 border border-zinc-700 text-xs font-semibold shadow-lg"
            >
              <Minimize2 className="w-4 h-4" />
              <span>Exit</span>
            </button>

            {canNavigate && (
              <button
                type="button"
                aria-label="Previous thumbnail"
                onClick={(e) => {
                  e.stopPropagation();
                  goPrev();
                }}
                className="absolute left-3 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-black/75 hover:bg-black/95 text-zinc-100 border border-zinc-700 flex items-center justify-center shadow-lg"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            )}

            <img
              src={thumb.imageUrl}
              alt={thumb.filename}
              onClick={(e) => e.stopPropagation()}
              style={{ filter: combinedFilterCss }}
              className="max-h-[96dvh] max-w-[96vw] w-auto h-auto object-contain select-none"
            />

            {canNavigate && (
              <button
                type="button"
                aria-label="Next thumbnail"
                onClick={(e) => {
                  e.stopPropagation();
                  goNext();
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-black/75 hover:bg-black/95 text-zinc-100 border border-zinc-700 flex items-center justify-center shadow-lg"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            )}

            {canNavigate && (
              <span className="absolute bottom-4 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full text-xs font-medium bg-black/80 text-zinc-200 border border-zinc-700">
                #{thumb.index} · {currentIdx + 1} / {thumbList.length}
                {isFiltered ? ` · ${activePreset.label}` : ''}
              </span>
            )}
          </div>
        )}

        {/* Hidden SVG Filter Chain for live color-grade, highlights/shadows & RGB preview */}
        <svg className="sr-only" aria-hidden="true">
          <defs>
            <filter id="thumb-grade-filter" colorInterpolationFilters="sRGB">
              {gradeStages.map((stage, idx) =>
                stage.kind === 'curves' && stage.curves ? (
                  <feComponentTransfer key={`c-${idx}`}>
                    <feFuncR type="table" tableValues={stage.curves.r.join(' ')} />
                    <feFuncG type="table" tableValues={stage.curves.g.join(' ')} />
                    <feFuncB type="table" tableValues={stage.curves.b.join(' ')} />
                  </feComponentTransfer>
                ) : stage.kind === 'matrix' && stage.matrix ? (
                  <feColorMatrix
                    key={`m-${idx}`}
                    type="matrix"
                    values={stage.matrix.map((v) => v.toFixed(4)).join(' ')}
                  />
                ) : null
              )}
            </filter>
          </defs>
        </svg>

        {/* Filter Presets, Saved Settings & Optional Fine-Tune Sliders */}
        <div className="px-3.5 py-2 border-t border-zinc-800/90 bg-zinc-950/95 space-y-2 shrink-0">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            {FILTER_PRESETS.map((preset) => {
              const active = presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    setPresetId((prev) =>
                      preset.id === 'original' || prev === preset.id ? 'original' : preset.id
                    )
                  }
                  title={
                    active && preset.id !== 'original' ? 'Click again to deselect filter' : preset.label
                  }
                  className={cn(
                    'px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap border transition-colors shrink-0',
                    active
                      ? 'bg-amber-400 text-zinc-950 border-amber-400'
                      : 'bg-zinc-900 text-zinc-300 border-zinc-800 hover:text-zinc-100 hover:border-zinc-700'
                  )}
                >
                  {preset.label}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setShowAdjust((v) => !v)}
              className={cn(
                'ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap border transition-colors shrink-0',
                showAdjust || hasCustomAdjust
                  ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                  : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-zinc-100'
              )}
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span>Adjust</span>
            </button>

            {hasCustomAdjust && (
              <button
                type="button"
                aria-label="Reset adjustments"
                title="Reset adjustments (keeps filter)"
                onClick={resetAdjustments}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium text-zinc-400 hover:text-zinc-100 bg-zinc-900 border border-zinc-800 shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Saved Settings (Filter + Adjustment combos) */}
          {(savedLooks.length > 0 || isFiltered) && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 shrink-0 mr-0.5">
                <Bookmark className="w-3 h-3" />
                <span>Saved</span>
              </span>

              {savedLooks.map((look) => {
                const isActive = activeSavedId === look.id;
                const dirty = isActive && isSavedDirty;
                return (
                  <div
                    key={look.id}
                    className={cn(
                      'inline-flex items-center rounded-full text-[11px] font-medium border transition-colors shrink-0 overflow-hidden',
                      isActive
                        ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/50'
                        : 'bg-zinc-900 text-zinc-300 border-zinc-800 hover:border-zinc-700'
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => applySavedLook(look)}
                      title={isActive ? 'Click to unlink saved setting' : `Apply "${look.name}"`}
                      className="pl-2.5 pr-1.5 py-0.5 whitespace-nowrap flex items-center gap-1"
                    >
                      <span>{look.name}</span>
                      {dirty && (
                        <span
                          className="w-1.5 h-1.5 rounded-full bg-amber-400"
                          title="Unsaved changes"
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${look.name}`}
                      onClick={() => handleDeleteSavedLook(look.id, look.name)}
                      className="pr-1.5 pl-0.5 py-0.5 text-zinc-500 hover:text-rose-400 transition-colors"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}

              {activeSavedLook && isSavedDirty && (
                <button
                  type="button"
                  onClick={handleUpdateSavedLook}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500 text-zinc-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0"
                >
                  <Save className="w-3 h-3" />
                  <span>Update "{activeSavedLook.name}"</span>
                </button>
              )}

              {isNamingSave ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveNewLook();
                  }}
                  className="inline-flex items-center gap-1 shrink-0"
                >
                  <input
                    type="text"
                    autoFocus
                    value={saveName}
                    onChange={(e) => setSaveName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setIsNamingSave(false);
                        setSaveName('');
                      }
                    }}
                    placeholder="Setting name..."
                    className="w-28 px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-700 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400"
                  />
                  <button
                    type="submit"
                    disabled={!saveName.trim()}
                    aria-label="Confirm save"
                    className="p-1 rounded-full bg-amber-400 text-zinc-950 disabled:opacity-40"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="Cancel save"
                    onClick={() => {
                      setIsNamingSave(false);
                      setSaveName('');
                    }}
                    className="p-1 rounded-full bg-zinc-800 text-zinc-400 hover:text-zinc-100"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </form>
              ) : (
                isFiltered && (
                  <button
                    type="button"
                    onClick={() => setIsNamingSave(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-zinc-900 text-amber-300 border border-zinc-700 hover:border-amber-400/60 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Save className="w-3 h-3" />
                    <span>{activeSavedLook ? 'Save as New' : 'Save Setting'}</span>
                  </button>
                )
              )}
            </div>
          )}

          {showAdjust && (
            <div className="space-y-2 pt-1 pb-0.5 max-h-44 overflow-y-auto pr-0.5 text-[11px] text-zinc-400">
              <label className="flex items-center gap-3">
                <span className="w-20 shrink-0 text-zinc-300">Brightness</span>
                <input
                  type="range"
                  min={70}
                  max={135}
                  value={brightness}
                  onChange={(e) => setBrightness(Number(e.target.value))}
                  className="flex-1 accent-amber-400 h-1.5 cursor-pointer"
                />
                <span className="w-11 text-right font-mono text-zinc-300 shrink-0">
                  {brightness}%
                </span>
              </label>

              <label className="flex items-center gap-3">
                <span className="w-20 shrink-0 text-zinc-300">Contrast</span>
                <input
                  type="range"
                  min={50}
                  max={160}
                  value={contrast}
                  onChange={(e) => setContrast(Number(e.target.value))}
                  className="flex-1 accent-amber-400 h-1.5 cursor-pointer"
                />
                <span className="w-11 text-right font-mono text-zinc-300 shrink-0">
                  {contrast}%
                </span>
              </label>

              <label className="flex items-center gap-3">
                <span className="w-20 shrink-0 text-zinc-300">Highlights</span>
                <input
                  type="range"
                  min={-100}
                  max={100}
                  value={highlights}
                  onChange={(e) => setHighlights(Number(e.target.value))}
                  className="flex-1 accent-amber-400 h-1.5 cursor-pointer"
                />
                <span className="w-11 text-right font-mono text-zinc-300 shrink-0">
                  {highlights > 0 ? `+${highlights}` : highlights}
                </span>
              </label>

              <label className="flex items-center gap-3">
                <span className="w-20 shrink-0 text-zinc-300">Shadows</span>
                <input
                  type="range"
                  min={-100}
                  max={100}
                  value={shadows}
                  onChange={(e) => setShadows(Number(e.target.value))}
                  className="flex-1 accent-amber-400 h-1.5 cursor-pointer"
                />
                <span className="w-11 text-right font-mono text-zinc-300 shrink-0">
                  {shadows > 0 ? `+${shadows}` : shadows}
                </span>
              </label>

              <label className="flex items-center gap-3">
                <span className="w-20 shrink-0 text-zinc-300">Saturation</span>
                <input
                  type="range"
                  min={0}
                  max={150}
                  value={saturation}
                  onChange={(e) => setSaturation(Number(e.target.value))}
                  className="flex-1 accent-amber-400 h-1.5 cursor-pointer"
                />
                <span className="w-11 text-right font-mono text-zinc-300 shrink-0">
                  {saturation}%
                </span>
              </label>

              <div className="border-t border-zinc-800/80 pt-2 space-y-2">
                <label className="flex items-center gap-3">
                  <span className="w-20 shrink-0 text-amber-300 font-medium">Warm</span>
                  <input
                    type="range"
                    min={-100}
                    max={100}
                    value={warmth}
                    onChange={(e) => setWarmth(Number(e.target.value))}
                    className="flex-1 accent-amber-400 h-1.5 cursor-pointer"
                  />
                  <span className="w-11 text-right font-mono text-zinc-300 shrink-0">
                    {warmth > 0 ? `+${warmth}` : warmth}
                  </span>
                </label>

                <label className="flex items-center gap-3">
                  <span className="w-20 shrink-0 text-fuchsia-300 font-medium">Tint</span>
                  <input
                    type="range"
                    min={-100}
                    max={100}
                    value={tint}
                    onChange={(e) => setTint(Number(e.target.value))}
                    className="flex-1 accent-fuchsia-400 h-1.5 cursor-pointer"
                  />
                  <span className="w-11 text-right font-mono text-zinc-300 shrink-0">
                    {tint > 0 ? `+${tint}` : tint}
                  </span>
                </label>
              </div>
            </div>
          )}
        </div>

        <div className="px-3.5 py-2.5 border-t border-zinc-800 flex flex-wrap items-center justify-between gap-2 shrink-0 bg-zinc-950">
          <Button variant="outline" size="sm" onClick={toggleUsed}>
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{thumb.used ? 'Marked Used (Undo)' : 'Mark Used'}</span>
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="emerald" size="sm" onClick={openAnimate}>
              <Wand2 className="w-3.5 h-3.5" />
              <span>Animate</span>
            </Button>
            <Button variant="primary" size="sm" disabled={exporting} onClick={handleDownload}>
              {exporting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>{isFiltered ? 'Download Filtered JPG' : 'Download JPG'}</span>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
