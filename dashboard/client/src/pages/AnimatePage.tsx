import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileText,
  History,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Wand2,
  ZoomIn,
} from 'lucide-react';
import { toast } from 'sonner';
import { useStudio } from '@/context/StudioContext';
import {
  useAdjustStoryboardMutation,
  useCreateSavedSceneMutation,
  useDeleteSavedSceneMutation,
  useDeleteStoryboardJobMutation,
  useGenerateStoryboardMutation,
  useSavedScenesQuery,
  useStoryboardJobsQuery,
} from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { cn } from '@/lib/utils';
import type {
  SavedSceneItem,
  SavedStoryboardReference,
  StoryboardJob,
  StoryboardReferencePayload,
  StoryboardSettingKey,
  ThumbnailItem,
} from '@/types/studio';

interface UploadedRef {
  id: string;
  filename: string;
  mimeType: string;
  dataUrl: string;
  base64: string;
}

type SelectedRefItem =
  | {
      key: string;
      kind: 'thumbnail';
      slug: string;
      thumb: ThumbnailItem;
    }
  | {
      key: string;
      kind: 'upload';
      upload: UploadedRef;
    }
  | {
      key: string;
      kind: 'saved_ref';
      jobId: string;
      ref: SavedStoryboardReference;
    };

const SCENE_OPTIONS = [
  { value: 1, label: '1 scene (Single hero shot)' },
  { value: 2, label: '2 scenes (Clean 2-beat cut)' },
  { value: 3, label: '3 scenes (Recommended for 8s)' },
  { value: 4, label: '4 scenes (2×2 grid)' },
  { value: 6, label: '6 scenes (2×3 grid · best for 10–15s)' },
];

const DURATION_OPTIONS = [
  { value: 4, label: '4 seconds' },
  { value: 6, label: '6 seconds' },
  { value: 8, label: '8 seconds (Recommended)' },
  { value: 10, label: '10 seconds' },
  { value: 15, label: '15 seconds' },
];

const SETTING_OPTIONS: { value: StoryboardSettingKey; label: string }[] = [
  { value: 'cozy_desk', label: 'Cozy Warm Tech Desk (Default)' },
  { value: 'sunlit_cafe', label: 'Sunlit Morning Café Table' },
  { value: 'minimalist_counter', label: 'Bright Minimalist Daylight Counter' },
  { value: 'match_thumbnail', label: 'Match Thumbnail Setting' },
];

function triggerDataUrlDownload(dataUrl: string, filename: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function triggerTextDownload(text: string, filename: string) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function appendDownloadParam(url: string): string {
  return url.includes('?') ? `${url}&download=1` : `${url}?download=1`;
}

function safeSlugName(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'product'
  );
}

function formatShortTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function readFileAsImage(file: File): Promise<UploadedRef> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const comma = dataUrl.indexOf(',');
      const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
      const mimeType =
        file.type === 'image/png' || file.type === 'image/webp' ? file.type : 'image/jpeg';
      resolve({
        id: `up_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        filename: file.name || 'reference.jpg',
        mimeType,
        dataUrl,
        base64,
      });
    };
    reader.onerror = () => reject(new Error('Could not read uploaded image.'));
    reader.readAsDataURL(file);
  });
}

export function AnimatePage() {
  const { products, loadingCatalog, getIdToken } = useStudio();
  const search = useSearch({ from: '/animate' });
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sceneFileInputRef = useRef<HTMLInputElement | null>(null);
  const lastRouteKeyRef = useRef<string>('');

  const [selectedSlug, setSelectedSlug] = useState<string>(search.product || '');
  const [customProductName, setCustomProductName] = useState<string>('');
  const [selectedRefs, setSelectedRefs] = useState<SelectedRefItem[]>([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState<boolean>(false);
  const [sceneCount, setSceneCount] = useState<number>(3);
  const [durationSec, setDurationSec] = useState<number>(8);
  const [setting, setSetting] = useState<StoryboardSettingKey>('cozy_desk');
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  const generateCleanHero = true;
  const [notes, setNotes] = useState<string>('');
  const [adjustmentText, setAdjustmentText] = useState<string>('');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [isNewProjectMode, setIsNewProjectMode] = useState<boolean>(!search.product && !search.thumb);
  const [deleteTargetJob, setDeleteTargetJob] = useState<StoryboardJob | null>(null);
  const [copiedFlow, setCopiedFlow] = useState<boolean>(false);
  const [copiedBoardPrompt, setCopiedBoardPrompt] = useState<boolean>(false);
  const [zoomTarget, setZoomTarget] = useState<'storyboard' | 'hero' | 'scene' | null>(null);

  // Only resolve a catalog product when one is explicitly selected (never auto-pick products[0])
  const activeProduct = useMemo(() => {
    if (!selectedSlug || !products.length) return null;
    return products.find((p) => p.slug === selectedSlug) || null;
  }, [products, selectedSlug]);

  // Show saved projects for the active product, or all recent saved projects when opened directly
  const jobsQuery = useStoryboardJobsQuery(activeProduct ? activeProduct.slug : undefined, true);
  const savedJobs = jobsQuery.data?.jobs || [];
  const scenesQuery = useSavedScenesQuery(true);
  const savedScenes: SavedSceneItem[] = scenesQuery.data?.scenes || [];
  const generateMutation = useGenerateStoryboardMutation(getIdToken);
  const adjustMutation = useAdjustStoryboardMutation(getIdToken);
  const deleteMutation = useDeleteStoryboardJobMutation(getIdToken);
  const createSceneMutation = useCreateSavedSceneMutation(getIdToken);
  const deleteSceneMutation = useDeleteSavedSceneMutation(getIdToken);

  const selectedScene = useMemo(
    () => (selectedSceneId ? savedScenes.find((s) => s.sceneId === selectedSceneId) || null : null),
    [savedScenes, selectedSceneId]
  );

  // Automatically refresh projects when user switches back from another app on mobile
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void jobsQuery.refetch();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [jobsQuery]);

  // Sync ONLY from explicit URL params (?product=...&thumb=...); direct /animate visits stay blank
  useEffect(() => {
    const routeKey = `${search.product || ''}:${search.thumb || ''}`;

    // Transitioned back to direct /animate (e.g., clicked "Animate" in TopNav) -> reset to blank New Project mode
    if (!search.product && !search.thumb) {
      if (lastRouteKeyRef.current && lastRouteKeyRef.current !== ':') {
        setSelectedSlug('');
        setSelectedRefs([]);
        setSelectedJobId(null);
        setIsNewProjectMode(true);
        setCustomProductName('');
        setNotes('');
      }
      lastRouteKeyRef.current = ':';
      return;
    }

    if (!products.length) return;
    if (lastRouteKeyRef.current === routeKey) return;

    const prod = search.product ? products.find((p) => p.slug === search.product) : null;
    if (!prod) {
      lastRouteKeyRef.current = routeKey;
      return;
    }

    setSelectedSlug(prod.slug);
    setSelectedJobId(null);
    setIsNewProjectMode(false);

    // Only pre-fill a thumbnail when the user arrived by clicking a thumbnail -> "Animate"
    if (search.thumb) {
      const clicked = (prod.thumbnails || []).find((t) => t.id === search.thumb);
      if (clicked) {
        const targetKey = `thumb:${prod.slug}:${clicked.id}`;
        setSelectedRefs([{ key: targetKey, kind: 'thumbnail', slug: prod.slug, thumb: clicked }]);
      }
    }

    lastRouteKeyRef.current = routeKey;
  }, [products, search.product, search.thumb]);

  const runningJob = useMemo(
    () => savedJobs.find((j) => j.status === 'generating') || null,
    [savedJobs]
  );

  // Active project: explicit selection, or running background job, or latest job (unless in blank New Project mode)
  const activeJob: StoryboardJob | null = useMemo(() => {
    if (!savedJobs.length) return null;
    if (selectedJobId) {
      const found = savedJobs.find((j) => j.jobId === selectedJobId);
      if (found) return found;
    }
    if (runningJob) return runningJob;
    if (isNewProjectMode) return null;
    return savedJobs[0];
  }, [savedJobs, selectedJobId, runningJob, isNewProjectMode]);

  const isBusy = generateMutation.isPending || adjustMutation.isPending || Boolean(runningJob);

  const openSavedProject = (job: StoryboardJob) => {
    setSelectedJobId(job.jobId);
    setIsNewProjectMode(false);
    setSceneCount(job.sceneCount || 3);
    setDurationSec(job.durationSec || 8);
    setSetting(job.setting || 'cozy_desk');
    setSelectedSceneId(job.sceneId && savedScenes.some((s) => s.sceneId === job.sceneId) ? job.sceneId : null);
    setNotes(job.notes || '');
    setAdjustmentText('');
    if (!activeProduct) {
      setCustomProductName(job.productName && job.productName !== 'Custom Product' ? job.productName : '');
    }
    if (job.references && job.references.length > 0) {
      setSelectedRefs(
        job.references.slice(0, 3).map((ref) => ({
          key: `saved:${job.jobId}:${ref.index}`,
          kind: 'saved_ref' as const,
          jobId: job.jobId,
          ref,
        }))
      );
    }
  };

  const startNewProject = () => {
    setSelectedJobId(null);
    setIsNewProjectMode(true);
    setSelectedRefs([]);
    setCustomProductName('');
    setNotes('');
    setAdjustmentText('');
  };

  const handleUploadScene = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Please upload a JPG, PNG, or WebP scene image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error(`${file.name} is over 5 MB. Please choose a smaller scene image.`);
      return;
    }
    try {
      const loaded = await readFileAsImage(file);
      const saved = await createSceneMutation.mutateAsync({
        base64: loaded.base64,
        mimeType: loaded.mimeType,
        filename: loaded.filename,
      });
      setSelectedSceneId(saved.sceneId);
      if (saved.warning) {
        toast.warning(saved.warning);
      } else {
        toast.success(`Clean 9:16 scene "${saved.name}" saved & selected!`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save scene.');
    }
  };

  const handleDeleteScene = async (sceneId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await deleteSceneMutation.mutateAsync(sceneId);
      if (selectedSceneId === sceneId) {
        setSelectedSceneId(null);
      }
      toast.success('Deleted saved scene.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete scene.');
    }
  };

  const toggleThumbnailRef = (thumb: ThumbnailItem) => {
    if (!activeProduct) return;
    const key = `thumb:${activeProduct.slug}:${thumb.id}`;
    setSelectedRefs((prev) => {
      const exists = prev.some((r) => r.key === key);
      if (exists) {
        return prev.filter((r) => r.key !== key);
      }
      if (prev.length >= 3) {
        toast.info('Maximum 3 reference images allowed. Remove one first.');
        return prev;
      }
      return [...prev, { key, kind: 'thumbnail', slug: activeProduct.slug, thumb }];
    });
  };

  const processImageFiles = async (files: File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith('image/'));
    if (!imageFiles.length) {
      toast.error('Please choose JPG, PNG, or WebP image files.');
      return;
    }

    const remaining = Math.max(0, 3 - selectedRefs.length);
    if (remaining === 0) {
      toast.info('Maximum 3 reference images reached. Remove one first.');
      return;
    }

    const toProcess = imageFiles.slice(0, remaining);
    try {
      const loaded = await Promise.all(
        toProcess.map(async (f) => {
          if (f.size > 5 * 1024 * 1024) {
            throw new Error(`${f.name} is over 5 MB. Please choose a smaller photo.`);
          }
          return readFileAsImage(f);
        })
      );
      setSelectedRefs((prev) => [
        ...prev,
        ...loaded.map((upload) => ({
          key: `upload:${upload.id}`,
          kind: 'upload' as const,
          upload,
        })),
      ]);
      toast.success(`Added ${loaded.length} image${loaded.length > 1 ? 's' : ''}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load image.');
    }
  };

  const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    await processImageFiles(files);
  };

  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;
    await processImageFiles(files);
  };

  const removeRef = (key: string) => {
    setSelectedRefs((prev) => prev.filter((r) => r.key !== key));
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRefs.length) {
      toast.error('Please upload at least 1 product image or select a thumbnail.');
      return;
    }
    const payloadRefs: StoryboardReferencePayload[] = selectedRefs.map((item) => {
      if (item.kind === 'thumbnail') {
        return {
          kind: 'thumbnail',
          slug: item.slug,
          filename: item.thumb.filename,
          label: item.thumb.filename,
        };
      }
      if (item.kind === 'saved_ref') {
        return {
          kind: 'saved_ref',
          jobId: item.jobId,
          refIndex: item.ref.index,
          filename: item.ref.filename,
          mimeType: item.ref.mimeType,
        };
      }
      return {
        kind: 'upload',
        mimeType: item.upload.mimeType,
        base64: item.upload.base64,
        filename: item.upload.filename,
      };
    });

    const overrideJobId = !isNewProjectMode && activeJob ? activeJob.jobId : undefined;
    setSelectedJobId(overrideJobId || null);
    setIsNewProjectMode(false);
    try {
      const data = await generateMutation.mutateAsync({
        jobId: overrideJobId,
        productSlug: activeProduct?.slug || (overrideJobId && activeJob?.productSlug ? activeJob.productSlug : 'custom'),
        productName: activeProduct?.name || customProductName.trim() || undefined,
        sceneCount,
        durationSec,
        setting,
        sceneId: selectedSceneId || undefined,
        generateCleanHero,
        notes: notes.trim() || undefined,
        references: payloadRefs,
      });
      setSelectedJobId(data.jobId);
      if (data.references && data.references.length > 0) {
        setSelectedRefs(
          data.references.slice(0, 3).map((ref) => ({
            key: `saved:${data.jobId}:${ref.index}`,
            kind: 'saved_ref' as const,
            jobId: data.jobId,
            ref,
          }))
        );
      }
      if (data.warning) {
        toast.warning(data.warning);
      } else {
        toast.success(
          overrideJobId
            ? `Updated ${data.sceneCount}-scene project in place!`
            : `Saved ${data.sceneCount}-scene project & reference images!`
        );
      }
    } catch (err) {
      // If user switched apps on mobile and the browser paused the fetch, check server job status instead of scaring them
      const refreshed = await jobsQuery.refetch();
      const latest = refreshed.data?.jobs?.[0];
      if (latest && (latest.status === 'generating' || latest.status === 'completed')) {
        setSelectedJobId(latest.jobId);
        setIsNewProjectMode(false);
        if (latest.status === 'generating') {
          toast.info('Still generating on the server — synced live progress.');
        } else {
          toast.success('Your project finished in the background!');
        }
        return;
      }
      toast.error(err instanceof Error ? err.message : 'Storyboard generation failed.');
    }
  };

  const handleAdjustProject = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!activeJob) return;
    const trimmed = adjustmentText.trim();
    if (!trimmed) {
      toast.error('Please describe what you want to adjust first.');
      return;
    }
    const targetJobId = activeJob.jobId;
    setSelectedJobId(targetJobId);
    setIsNewProjectMode(false);
    try {
      const updated = await adjustMutation.mutateAsync({
        jobId: targetJobId,
        adjustment: trimmed,
      });
      setSelectedJobId(updated.jobId);
      setAdjustmentText('');
      if (updated.warning) {
        toast.warning(updated.warning);
      } else {
        toast.success(updated.adjustmentSummary || 'Updated project with your adjustments!');
      }
    } catch (err) {
      const refreshed = await jobsQuery.refetch();
      const matched = refreshed.data?.jobs?.find((j) => j.jobId === targetJobId);
      if (matched && matched.status === 'generating') {
        setSelectedJobId(matched.jobId);
        toast.info('Still applying your adjustment on the server — synced live progress.');
        return;
      }
      toast.error(err instanceof Error ? err.message : 'Could not apply adjustment.');
    }
  };

  const requestDeleteJob = (job: StoryboardJob, e: React.MouseEvent) => {
    e.stopPropagation();
    setDeleteTargetJob(job);
  };

  const handleConfirmDeleteJob = async () => {
    if (!deleteTargetJob) return;
    const jobId = deleteTargetJob.jobId;
    try {
      await deleteMutation.mutateAsync(jobId);
      setSelectedRefs((prev) => prev.filter((r) => !(r.kind === 'saved_ref' && r.jobId === jobId)));
      if (selectedJobId === jobId || activeJob?.jobId === jobId) {
        setSelectedJobId(null);
        setIsNewProjectMode(true);
      }
      setDeleteTargetJob(null);
      toast.success('Project and all uploaded images deleted.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete project.');
    }
  };

  const copyText = async (text: string, which: 'flow' | 'storyboard') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'flow') {
        setCopiedFlow(true);
        setTimeout(() => setCopiedFlow(false), 1800);
      } else {
        setCopiedBoardPrompt(true);
        setTimeout(() => setCopiedBoardPrompt(false), 1800);
      }
      toast.success(which === 'flow' ? 'Google Flow prompt copied!' : 'Storyboard prompt copied!');
    } catch {
      toast.error('Clipboard copy failed.');
    }
  };

  const downloadRef = (item: SelectedRefItem) => {
    if (item.kind === 'thumbnail') {
      const a = document.createElement('a');
      a.href = appendDownloadParam(item.thumb.downloadUrl);
      a.download = item.thumb.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } else if (item.kind === 'saved_ref') {
      const a = document.createElement('a');
      a.href = appendDownloadParam(item.ref.imageUrl);
      a.download = item.ref.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } else {
      triggerDataUrlDownload(item.upload.dataUrl, item.upload.filename);
    }
  };

  const primaryRef = selectedRefs[0] || null;
  const perSceneSec = (durationSec / sceneCount).toFixed(1);
  const slugBase = safeSlugName(
    activeJob?.productName || activeProduct?.name || customProductName || 'product'
  );

  if (loadingCatalog && !products.length && Boolean(search.product)) {
    return (
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-12 flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-zinc-400">
          <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
          <span>Loading workspace catalog...</span>
        </div>
      </main>
    );
  }

  return (
    <main className="max-w-7xl mx-auto px-3 sm:px-6 pt-4 sm:pt-6 space-y-5">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              void navigate({
                to: '/',
                search: { product: activeProduct?.slug, tab: 'thumbnails' },
              })
            }
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Thumbnails</span>
          </Button>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-semibold text-zinc-50 flex items-center gap-2 truncate">
              <Wand2 className="w-4 h-4 text-amber-400 shrink-0" />
              <span>Storyboard &amp; Google Flow Studio</span>
            </h2>
            <p className="text-xs text-zinc-400 truncate">
              Background-safe generation · Auto-saved to your workspace
            </p>
          </div>
        </div>

        {activeProduct && (
          <span className="inline-flex items-center px-2.5 py-1 rounded-lg border border-zinc-800 bg-zinc-900 text-xs font-medium text-zinc-200">
            {activeProduct.name}
          </span>
        )}
      </div>

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Column: Reference Picker & Controls */}
        <form
          onSubmit={handleGenerate}
          className="lg:col-span-5 rounded-2xl border border-zinc-800/90 bg-zinc-900/60 p-4 sm:p-5 space-y-5"
        >
          {/* Selected References */}
          <div
            className="space-y-2.5"
            onDragOver={(e) => {
              e.preventDefault();
              if (selectedRefs.length < 3) setIsDraggingFiles(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setIsDraggingFiles(false);
              }
            }}
            onDrop={handleDropFiles}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                  Reference Images ({selectedRefs.length}/3)
                </h3>
                <p className="text-[11px] text-zinc-400">
                  Final 9:16 thumbnail stays hands-free; worn/in-use angles can appear in the storyboard.
                </p>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                className="hidden"
                onChange={handleUploadFiles}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={selectedRefs.length >= 3}
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus className="w-3.5 h-3.5" />
                <span>Add Image</span>
              </Button>
            </div>

            {selectedRefs.length === 0 ? (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={cn(
                  'w-full rounded-xl border-2 border-dashed p-7 text-center transition-colors flex flex-col items-center justify-center gap-2 focus:outline-none focus:ring-2 focus:ring-amber-400/50',
                  isDraggingFiles
                    ? 'border-amber-400 bg-amber-400/10 text-amber-200'
                    : 'border-zinc-700 bg-zinc-950/60 hover:border-amber-400/60 hover:bg-zinc-950 text-zinc-300'
                )}
              >
                <div className="w-10 h-10 rounded-xl bg-amber-400/10 border border-amber-400/25 flex items-center justify-center">
                  <ImagePlus className="w-5 h-5 text-amber-400" />
                </div>
                <div className="space-y-0.5">
                  <p className="text-xs font-semibold text-zinc-100">
                    Tap to upload thumbnails or product images
                  </p>
                  <p className="text-[11px] text-zinc-400">
                    Drag &amp; drop or choose up to 3 images (JPG, PNG, WebP · max 5 MB each)
                  </p>
                </div>
              </button>
            ) : (
              <div className="grid grid-cols-3 gap-2.5">
                {selectedRefs.map((item, idx) => {
                  const src =
                    item.kind === 'thumbnail'
                      ? item.thumb.imageUrl
                      : item.kind === 'saved_ref'
                        ? item.ref.imageUrl
                        : item.upload.dataUrl;
                  const name =
                    item.kind === 'thumbnail'
                      ? item.thumb.filename
                      : item.kind === 'saved_ref'
                        ? item.ref.filename
                        : item.upload.filename;
                  return (
                    <div
                      key={item.key}
                      className="group relative rounded-xl overflow-hidden border border-amber-400/50 bg-zinc-950 aspect-[9/16]"
                    >
                      <img src={src} alt={name} className="w-full h-full object-cover" />
                      <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-zinc-950/85 border border-zinc-700/80 text-[10px] font-semibold text-amber-300">
                        {idx === 0 ? 'Ref #1' : `Ref #${idx + 1}`}
                      </div>
                      <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => downloadRef(item)}
                          title="Download reference image"
                          className="w-6 h-6 rounded-md bg-zinc-950/85 hover:bg-amber-400 hover:text-zinc-950 text-zinc-200 flex items-center justify-center transition-colors"
                        >
                          <Download className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeRef(item.key)}
                          title="Remove reference"
                          className="w-6 h-6 rounded-md bg-zinc-950/85 hover:bg-red-500 text-zinc-200 flex items-center justify-center transition-colors"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-1.5 py-1">
                        <p className="text-[10px] text-zinc-200 truncate">{name}</p>
                      </div>
                    </div>
                  );
                })}

                {selectedRefs.length < 3 && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className={cn(
                      'rounded-xl border-2 border-dashed aspect-[9/16] flex flex-col items-center justify-center gap-1.5 px-2 text-center transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400/50',
                      isDraggingFiles
                        ? 'border-amber-400 bg-amber-400/10 text-amber-200'
                        : 'border-zinc-700/90 bg-zinc-950/50 hover:border-amber-400/60 hover:bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                    )}
                  >
                    <ImagePlus className="w-5 h-5 text-amber-400" />
                    <span className="text-[11px] font-medium leading-tight">Add Image</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Optional Custom Product Name (when uploading without a catalog product) */}
          {!activeProduct && (
            <div className="space-y-1.5">
              <label htmlFor="custom-product-name" className="block text-xs font-medium text-zinc-200">
                Product Name <span className="text-zinc-500 font-normal">(optional · auto-detected)</span>
              </label>
              <input
                id="custom-product-name"
                type="text"
                value={customProductName}
                onChange={(e) => setCustomProductName(e.target.value)}
                placeholder="e.g. Matte Green Tumbler or Brown Leather Sling Bag"
                maxLength={100}
                className="w-full h-9 rounded-lg border border-zinc-700 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-400/50"
              />
            </div>
          )}

          {/* Product Thumbnails Strip (ONLY shown when a product is loaded, e.g. via Thumbnail -> Animate) */}
          {activeProduct && activeProduct.thumbnails?.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Add from {activeProduct.name} Thumbnails
                </span>
                <span className="text-[11px] text-zinc-500">Tap to add/remove</span>
              </div>
              <div className="grid grid-cols-5 sm:grid-cols-6 lg:grid-cols-5 gap-1.5 max-h-44 overflow-y-auto pr-1">
                {activeProduct.thumbnails.map((t) => {
                  const key = `thumb:${activeProduct.slug}:${t.id}`;
                  const selIdx = selectedRefs.findIndex((r) => r.key === key);
                  const isSelected = selIdx >= 0;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => toggleThumbnailRef(t)}
                      className={cn(
                        'relative aspect-[9/16] rounded-lg overflow-hidden border transition-all focus:outline-none',
                        isSelected
                          ? 'border-amber-400 ring-2 ring-amber-400/40'
                          : 'border-zinc-800 hover:border-zinc-600 opacity-80 hover:opacity-100'
                      )}
                      title={`#${t.index} · ${t.filename}`}
                    >
                      <img src={t.imageUrl} alt={t.filename} className="w-full h-full object-cover" />
                      {isSelected && (
                        <div className="absolute inset-0 bg-amber-400/15 flex items-start justify-end p-1">
                          <span className="w-4 h-4 rounded-full bg-amber-400 text-zinc-950 text-[10px] font-bold flex items-center justify-center shadow">
                            {selIdx + 1}
                          </span>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Required Select Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-zinc-800/80">
            <div className="space-y-1.5">
              <label htmlFor="scene-count-select" className="block text-xs font-medium text-zinc-200">
                Number of Scenes <span className="text-amber-400">*</span>
              </label>
              <select
                id="scene-count-select"
                required
                value={sceneCount}
                onChange={(e) => setSceneCount(Number(e.target.value))}
                className="w-full h-9 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 text-xs text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-400/50"
              >
                {SCENE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="duration-select" className="block text-xs font-medium text-zinc-200">
                Video Duration <span className="text-amber-400">*</span>
              </label>
              <select
                id="duration-select"
                required
                value={durationSec}
                onChange={(e) => setDurationSec(Number(e.target.value))}
                className="w-full h-9 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 text-xs text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-400/50"
              >
                {DURATION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Background Scene Picker (Upload once -> Clean 9:16 cached & reusable) */}
          <div className="space-y-2.5 pt-1 border-t border-zinc-800/80">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200 flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5 text-amber-400" />
                  <span>Scene / Background</span>
                </h3>
                <p className="text-[11px] text-zinc-400">
                  Upload a scene once — cleaned to 9:16 &amp; saved for reuse as your 3rd Flow image.
                </p>
              </div>
              <input
                ref={sceneFileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={handleUploadScene}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={createSceneMutation.isPending}
                onClick={() => sceneFileInputRef.current?.click()}
              >
                {createSceneMutation.isPending ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                    <span>Cleaning...</span>
                  </>
                ) : (
                  <>
                    <ImagePlus className="w-3.5 h-3.5" />
                    <span>Add Scene</span>
                  </>
                )}
              </Button>
            </div>

            {createSceneMutation.isPending && (
              <div className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>Generating clean 9:16 background scene &amp; saving to your workspace...</span>
              </div>
            )}

            {savedScenes.length > 0 && (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {/* Preset Fallback Card */}
                <button
                  type="button"
                  onClick={() => setSelectedSceneId(null)}
                  className={cn(
                    'shrink-0 w-20 rounded-xl border p-1.5 text-left transition-all flex flex-col justify-between gap-1.5 focus:outline-none',
                    !selectedSceneId
                      ? 'border-amber-400 bg-amber-400/10 ring-1 ring-amber-400/40'
                      : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-600'
                  )}
                >
                  <div className="aspect-[9/16] w-full rounded-lg bg-zinc-900 border border-dashed border-zinc-700 flex flex-col items-center justify-center gap-1 text-zinc-400">
                    <Sparkles className="w-4 h-4 text-amber-400/80" />
                    <span className="text-[9px] font-medium">Preset</span>
                  </div>
                  <p className="text-[10px] font-medium text-zinc-200 truncate text-center">
                    Text Style
                  </p>
                </button>

                {savedScenes.map((sc) => {
                  const isActive = selectedSceneId === sc.sceneId;
                  return (
                    <div
                      key={sc.sceneId}
                      onClick={() => setSelectedSceneId(sc.sceneId)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') setSelectedSceneId(sc.sceneId);
                      }}
                      className={cn(
                        'group relative shrink-0 w-20 rounded-xl border p-1.5 cursor-pointer transition-all flex flex-col justify-between gap-1.5',
                        isActive
                          ? 'border-amber-400 bg-amber-400/10 ring-1 ring-amber-400/40'
                          : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-600'
                      )}
                      title={sc.summary || sc.name}
                    >
                      <div className="relative aspect-[9/16] w-full rounded-lg overflow-hidden bg-zinc-900">
                        <img
                          src={sc.cleanImageUrl}
                          alt={sc.name}
                          className="w-full h-full object-cover"
                        />
                        {isActive && (
                          <div className="absolute top-1 left-1 w-4 h-4 rounded-full bg-amber-400 text-zinc-950 flex items-center justify-center shadow">
                            <Check className="w-2.5 h-2.5 stroke-[3]" />
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={(e) => void handleDeleteScene(sc.sceneId, e)}
                          title="Delete saved scene"
                          className="absolute top-1 right-1 w-5 h-5 rounded-md bg-zinc-950/85 hover:bg-red-500 text-zinc-200 flex items-center justify-center opacity-80 group-hover:opacity-100 transition-colors"
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                        </button>
                      </div>
                      <p className="text-[10px] font-medium text-zinc-200 truncate text-center">
                        {sc.name}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}

            {selectedScene ? (
              <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-amber-200 truncate">
                  Using clean 9:16 scene: <strong>{selectedScene.name}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedSceneId(null)}
                  className="text-zinc-400 hover:text-zinc-200 underline shrink-0"
                >
                  Use preset instead
                </button>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor="setting-select" className="block text-[11px] font-medium text-zinc-400">
                  Or pick a text preset
                </label>
                <select
                  id="setting-select"
                  value={setting}
                  onChange={(e) => setSetting(e.target.value as StoryboardSettingKey)}
                  className="w-full h-9 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 text-xs text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-400/50"
                >
                  {SETTING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Optional Direction */}
          <div className="space-y-1.5">
            <label htmlFor="storyboard-notes" className="block text-xs font-medium text-zinc-200">
              Extra Shot Notes <span className="text-zinc-500 font-normal">(optional)</span>
            </label>
            <textarea
              id="storyboard-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Highlight leather grain, D-ring hardware, front zipper pocket..."
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-400/50 resize-none"
            />
          </div>

          {/* Active Rule Summary Pill */}
          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-[11px] text-emerald-200/90 flex flex-wrap items-center gap-x-2 gap-y-1">
            <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>
              <strong>{sceneCount}</strong> scene{sceneCount === 1 ? '' : 's'} × ~<strong>{perSceneSec}s</strong>
            </span>
            <span className="text-emerald-500/60">·</span>
            <span>Hands-Free Hero</span>
            <span className="text-emerald-500/60">·</span>
            <span>3-Axis Gimbal</span>
            <span className="text-emerald-500/60">·</span>
            <span>Auto-Saved</span>
          </div>

          <Button
            type="submit"
            variant="primary"
            disabled={isBusy || selectedRefs.length === 0}
            className="w-full h-10 justify-center text-xs sm:text-sm font-semibold"
          >
            {isBusy ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{runningJob?.stepMessage || 'Generating & saving to workspace...'}</span>
              </>
            ) : (
              <>
                <Wand2 className="w-4 h-4" />
                <span>
                  {!isNewProjectMode && activeJob
                    ? 'Update Project (Thumbnail, Storyboard & Prompt)'
                    : 'Generate Thumbnail, Storyboard & Prompt'}
                </span>
              </>
            )}
          </Button>
        </form>

        {/* Right Column: Saved History + Active Output */}
        <div className="lg:col-span-7 space-y-4">
          {/* Saved Projects History Strip */}
          {savedJobs.length > 0 && (
            <div className="rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-amber-400" />
                  <span>
                    {activeProduct ? `Saved Projects · ${activeProduct.name}` : 'Saved Projects'} ({savedJobs.length})
                  </span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={startNewProject}
                    className={cn(
                      'text-[11px] font-semibold inline-flex items-center gap-1 px-2 py-1 rounded-md border transition-colors',
                      isNewProjectMode && !activeJob
                        ? 'border-amber-400/60 bg-amber-400/15 text-amber-300'
                        : 'border-zinc-700 bg-zinc-950/80 text-zinc-200 hover:border-amber-400/50 hover:text-amber-300'
                    )}
                  >
                    <Plus className="w-3 h-3" />
                    <span>New Project</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void jobsQuery.refetch()}
                    className="text-[11px] text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1"
                  >
                    <RefreshCw className={cn('w-3 h-3', jobsQuery.isFetching && 'animate-spin')} />
                    <span>Sync</span>
                  </button>
                </div>
              </div>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {savedJobs.map((job) => {
                  const isActive = activeJob?.jobId === job.jobId;
                  const refCount = job.references?.length || 0;
                  return (
                    <div
                      key={job.jobId}
                      onClick={() => openSavedProject(job)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') openSavedProject(job);
                      }}
                      className={cn(
                        'shrink-0 rounded-xl border px-2.5 py-2 flex items-center gap-2.5 cursor-pointer transition-colors max-w-[270px]',
                        isActive
                          ? 'border-amber-400/70 bg-amber-400/10 text-zinc-100'
                          : 'border-zinc-800 bg-zinc-950/70 text-zinc-300 hover:border-zinc-700'
                      )}
                    >
                      {job.status === 'generating' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
                      ) : job.status === 'failed' ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        {!activeProduct && (
                          <p className="text-[11px] font-semibold truncate text-zinc-100">
                            {job.productName}
                          </p>
                        )}
                        <p className={cn('truncate', !activeProduct ? 'text-[10px] text-zinc-400' : 'text-[11px] font-semibold')}>
                          {job.sceneCount} scenes · {job.durationSec}s
                          {refCount > 0 ? ` · ${refCount} img${refCount > 1 ? 's' : ''}` : ''}
                        </p>
                        <p className="text-[10px] text-zinc-400 truncate flex items-center gap-1">
                          <Clock className="w-2.5 h-2.5 shrink-0" />
                          <span>{formatShortTime(job.createdAt)}</span>
                        </p>
                      </div>
                      {job.status !== 'generating' && (
                        <button
                          type="button"
                          onClick={(e) => requestDeleteJob(job, e)}
                          title="Delete project and uploaded images"
                          className="p-1 rounded-md text-zinc-500 hover:text-red-400 hover:bg-zinc-900 transition-colors"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Empty State */}
          {!activeJob && !isBusy && (
            <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 p-8 sm:p-12 text-center space-y-3">
              <div className="mx-auto w-12 h-12 rounded-2xl bg-amber-400/10 border border-amber-400/25 flex items-center justify-center">
                <Wand2 className="w-5 h-5 text-amber-400" />
              </div>
              <div className="space-y-1 max-w-md mx-auto">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Ready to Build Your Flow-Safe Storyboard Pack
                </h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Upload 1–3 product photos or thumbnails on the left, pick scenes (default 3) and
                  duration (default 8s), and click <strong>Generate</strong>. Your uploaded images
                  and outputs stay saved inside the project until you delete it.
                </p>
              </div>
            </div>
          )}

          {/* Active Generating State (from live Firestore job OR local mutation) */}
          {(activeJob?.status === 'generating' || (!activeJob && generateMutation.isPending)) && (
            <div className="rounded-2xl border border-amber-400/30 bg-zinc-900/70 p-8 text-center space-y-3">
              <Loader2 className="w-8 h-8 animate-spin text-amber-400 mx-auto" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-zinc-100">
                  {activeJob?.stepMessage ||
                    (generateCleanHero
                      ? `Creating Hands-Free 9:16 Thumbnail & ${sceneCount}-Scene Storyboard...`
                      : `Generating ${sceneCount}-Scene Storyboard & Flow Prompt...`)}
                </p>
                <p className="text-xs text-zinc-400 max-w-md mx-auto">
                  Saved automatically in your workspace — you can switch apps or lock your screen and
                  come back here to download your finished files.
                </p>
              </div>
              {activeJob?.cleanHeroImageUrl && (
                <div className="pt-2 flex flex-col items-center gap-2">
                  <span className="text-[11px] text-emerald-300 font-medium">
                    ✓ Clean 9:16 Thumbnail ready — rendering storyboard now...
                  </span>
                  <img
                    src={activeJob.cleanHeroImageUrl}
                    alt="Clean Hands-Free Thumbnail Preview"
                    className="w-36 rounded-xl border border-zinc-700"
                  />
                </div>
              )}
            </div>
          )}

          {/* Failed State */}
          {activeJob?.status === 'failed' && (
            <div className="rounded-2xl border border-red-500/35 bg-red-500/10 p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-red-200">
                  <AlertTriangle className="w-4 h-4 text-red-400" />
                  <span>Generation Failed</span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={(e) => requestDeleteJob(activeJob, e)}
                  className="border-red-500/40 text-red-200 hover:bg-red-500/20"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Project</span>
                </Button>
              </div>
              <p className="text-xs text-red-200/80">
                {activeJob.error || 'Something went wrong while generating this storyboard.'}
              </p>
            </div>
          )}

          {/* Completed Output */}
          {activeJob?.status === 'completed' && (
            <div className="space-y-4">
              {activeJob.warning && (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>{activeJob.warning}</span>
                </div>
              )}

              {!activeJob.cleanHeroImageUrl && !activeJob.warning && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    This older project was generated before the Clean 9:16 Thumbnail was always enabled. Click{' '}
                    <strong>Update Project</strong> on the left to generate the final 9:16 thumbnail in place (no duplicate created).
                  </span>
                </div>
              )}

              {/* One-Click Downloads & Delete Project Bar */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 text-xs text-zinc-300">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>
                    <strong className="text-zinc-100">{activeJob.productName}</strong> ·{' '}
                    <strong>{activeJob.sceneCount} scenes</strong> ·{' '}
                    <strong>{activeJob.durationSec}s</strong>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {activeJob.cleanHeroImageUrl ? (
                    <a
                      href={appendDownloadParam(activeJob.cleanHeroImageUrl)}
                      download={`${slugBase}_clean_hero_9x16.jpg`}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-100 text-xs font-semibold transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Clean Thumbnail</span>
                    </a>
                  ) : primaryRef ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => downloadRef(primaryRef)}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Thumbnail</span>
                    </Button>
                  ) : null}

                  {activeJob.cleanSceneImageUrl && (
                    <a
                      href={appendDownloadParam(activeJob.cleanSceneImageUrl)}
                      download={`${slugBase}_clean_scene_9x16.jpg`}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-100 text-xs font-semibold transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Clean Scene</span>
                    </a>
                  )}

                  {activeJob.storyboardImageUrl && (
                    <a
                      href={appendDownloadParam(activeJob.storyboardImageUrl)}
                      download={`${slugBase}_storyboard_${activeJob.sceneCount}scenes_${activeJob.durationSec}s.jpg`}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Storyboard</span>
                    </a>
                  )}

                  <Button
                    type="button"
                    variant="emerald"
                    size="sm"
                    onClick={() =>
                      triggerTextDownload(
                        `${activeJob.flowPrompt}\n`,
                        `${slugBase}_flow_prompt_${activeJob.sceneCount}scenes_${activeJob.durationSec}s.txt`
                      )
                    }
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Download Prompt</span>
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={(e) => requestDeleteJob(activeJob, e)}
                    className="border-red-500/30 text-red-300 hover:bg-red-500/15 hover:border-red-500/50"
                    title="Delete project and all uploaded images"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </Button>
                </div>
              </div>

              {/* Generated Visuals: Clean Thumbnail + Clean Background Scene + Storyboard */}
              {(activeJob.cleanHeroImageUrl || activeJob.cleanSceneImageUrl || activeJob.storyboardImageUrl) && (
                <div className="space-y-4">
                  {/* Top Row: 9:16 Images (Hero + Clean Scene when both exist; or Hero + Storyboard side-by-side when no custom scene) */}
                  {activeJob.cleanSceneImageUrl ? (
                    <>
                      <div
                        className={cn(
                          'grid gap-4',
                          activeJob.cleanHeroImageUrl ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'
                        )}
                      >
                        {activeJob.cleanHeroImageUrl && (
                          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 overflow-hidden flex flex-col">
                            <div className="px-3.5 py-2.5 border-b border-zinc-800 flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-zinc-200 truncate">
                                1. Clean Hands-Free Thumbnail (9:16)
                              </span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => setZoomTarget('hero')}
                              >
                                <ZoomIn className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                            <div className="p-3 bg-zinc-950/70 flex-1 flex items-center justify-center">
                              <button
                                type="button"
                                onClick={() => setZoomTarget('hero')}
                                className="group relative rounded-xl overflow-hidden border border-zinc-800 max-w-[230px] w-full focus:outline-none"
                              >
                                <img
                                  src={activeJob.cleanHeroImageUrl}
                                  alt={`${activeJob.productName} Clean Hands-Free Hero`}
                                  className="w-full h-auto object-contain"
                                />
                                <div className="absolute bottom-2 right-2 px-2 py-1 rounded-md bg-zinc-950/80 border border-zinc-700 text-[10px] text-zinc-200 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                                  <ZoomIn className="w-3 h-3" />
                                  <span>Zoom</span>
                                </div>
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 overflow-hidden flex flex-col">
                          <div className="px-3.5 py-2.5 border-b border-zinc-800 flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-zinc-200 truncate">
                              {activeJob.cleanHeroImageUrl ? '2. ' : '1. '}Clean Background Scene (9:16)
                              {activeJob.sceneName ? ` · ${activeJob.sceneName}` : ''}
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setZoomTarget('scene')}
                            >
                              <ZoomIn className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                          <div className="p-3 bg-zinc-950/70 flex-1 flex items-center justify-center">
                            <button
                              type="button"
                              onClick={() => setZoomTarget('scene')}
                              className="group relative rounded-xl overflow-hidden border border-zinc-800 max-w-[230px] w-full focus:outline-none"
                            >
                              <img
                                src={activeJob.cleanSceneImageUrl}
                                alt={`${activeJob.sceneName || 'Clean Background Scene'}`}
                                className="w-full h-auto object-contain"
                              />
                              <div className="absolute bottom-2 right-2 px-2 py-1 rounded-md bg-zinc-950/80 border border-zinc-700 text-[10px] text-zinc-200 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                                <ZoomIn className="w-3 h-3" />
                                <span>Zoom</span>
                              </div>
                            </button>
                          </div>
                        </div>
                      </div>

                      {activeJob.storyboardImageUrl && (
                        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 overflow-hidden flex flex-col">
                          <div className="px-3.5 py-2.5 border-b border-zinc-800 flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-zinc-200 truncate">
                              {activeJob.cleanHeroImageUrl ? '3. ' : '2. '}Product Storyboard ({activeJob.sceneCount} Scenes · {activeJob.durationSec}s)
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setZoomTarget('storyboard')}
                            >
                              <ZoomIn className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                          <div className="p-3 bg-zinc-950/70 flex-1 flex items-center justify-center">
                            <button
                              type="button"
                              onClick={() => setZoomTarget('storyboard')}
                              className="group relative rounded-xl overflow-hidden border border-zinc-800 max-w-md w-full focus:outline-none"
                            >
                              <img
                                src={activeJob.storyboardImageUrl}
                                alt={`${activeJob.productName} Storyboard`}
                                className="w-full h-auto object-contain"
                              />
                              <div className="absolute bottom-2 right-2 px-2 py-1 rounded-md bg-zinc-950/80 border border-zinc-700 text-[10px] text-zinc-200 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                                <ZoomIn className="w-3 h-3" />
                                <span>Zoom</span>
                              </div>
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div
                      className={cn(
                        'grid gap-4',
                        activeJob.cleanHeroImageUrl && activeJob.storyboardImageUrl
                          ? 'grid-cols-1 sm:grid-cols-12'
                          : 'grid-cols-1'
                      )}
                    >
                      {activeJob.cleanHeroImageUrl && (
                        <div
                          className={cn(
                            'rounded-2xl border border-zinc-800 bg-zinc-900/60 overflow-hidden flex flex-col',
                            activeJob.storyboardImageUrl ? 'sm:col-span-5' : ''
                          )}
                        >
                          <div className="px-3.5 py-2.5 border-b border-zinc-800 flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-zinc-200 truncate">
                              1. Clean Hands-Free Thumbnail (9:16)
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setZoomTarget('hero')}
                            >
                              <ZoomIn className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                          <div className="p-3 bg-zinc-950/70 flex-1 flex items-center justify-center">
                            <button
                              type="button"
                              onClick={() => setZoomTarget('hero')}
                              className="group relative rounded-xl overflow-hidden border border-zinc-800 max-w-[260px] w-full focus:outline-none"
                            >
                              <img
                                src={activeJob.cleanHeroImageUrl}
                                alt={`${activeJob.productName} Clean Hands-Free Hero`}
                                className="w-full h-auto object-contain"
                              />
                              <div className="absolute bottom-2 right-2 px-2 py-1 rounded-md bg-zinc-950/80 border border-zinc-700 text-[10px] text-zinc-200 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                                <ZoomIn className="w-3 h-3" />
                                <span>Zoom</span>
                              </div>
                            </button>
                          </div>
                        </div>
                      )}

                      {activeJob.storyboardImageUrl && (
                        <div
                          className={cn(
                            'rounded-2xl border border-zinc-800 bg-zinc-900/60 overflow-hidden flex flex-col',
                            activeJob.cleanHeroImageUrl ? 'sm:col-span-7' : ''
                          )}
                        >
                          <div className="px-3.5 py-2.5 border-b border-zinc-800 flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-zinc-200 truncate">
                              2. Product Storyboard ({activeJob.sceneCount} Scenes · {activeJob.durationSec}s)
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setZoomTarget('storyboard')}
                            >
                              <ZoomIn className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                          <div className="p-3 bg-zinc-950/70 flex-1 flex items-center justify-center">
                            <button
                              type="button"
                              onClick={() => setZoomTarget('storyboard')}
                              className="group relative rounded-xl overflow-hidden border border-zinc-800 max-w-md w-full focus:outline-none"
                            >
                              <img
                                src={activeJob.storyboardImageUrl}
                                alt={`${activeJob.productName} Storyboard`}
                                className="w-full h-auto object-contain"
                              />
                              <div className="absolute bottom-2 right-2 px-2 py-1 rounded-md bg-zinc-950/80 border border-zinc-700 text-[10px] text-zinc-200 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                                <ZoomIn className="w-3 h-3" />
                                <span>Zoom</span>
                              </div>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Ready-to-Paste Google Flow Prompt */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-zinc-100">
                      Google Flow Prompt (Ingredients to Video · 9:16 · {activeJob.durationSec}s)
                    </h3>
                    <p className="text-[11px] text-zinc-400">
                      {activeJob.cleanSceneImageUrl ? (
                        <>
                          Attach <strong>3 images</strong> in Flow:{' '}
                          {activeJob.cleanHeroImageUrl ? 'Clean Hands-Free Thumbnail' : 'Primary Thumbnail'} +{' '}
                          <strong>Clean Background Scene</strong> + Storyboard. Turn ON{' '}
                          <strong>Return silent videos</strong> in Flow settings.
                        </>
                      ) : (
                        <>
                          Attach <strong>ONLY 2 images</strong> in Flow:{' '}
                          {activeJob.cleanHeroImageUrl ? 'Clean Hands-Free Thumbnail' : 'Primary Thumbnail'} +{' '}
                          Storyboard. Turn ON <strong>Return silent videos</strong> in Flow settings.
                        </>
                      )}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void copyText(activeJob.flowPrompt, 'flow')}
                  >
                    {copiedFlow ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy Prompt</span>
                      </>
                    )}
                  </Button>
                </div>
                <pre className="p-4 text-xs text-zinc-200 font-mono whitespace-pre-wrap leading-relaxed bg-zinc-950/80 overflow-x-auto">
                  {activeJob.flowPrompt}
                </pre>
              </div>

              {/* Adjust / Refine Generated Project */}
              <form
                onSubmit={(e) => void handleAdjustProject(e)}
                className="rounded-2xl border border-amber-400/25 bg-zinc-900/70 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
                      <Wand2 className="w-3.5 h-3.5 text-amber-400" />
                      <span>Adjust This Project</span>
                    </h3>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Describe any tweak to a specific scene, zoom distance, angle, thumbnail, or prompt — updates this project in place with no duplicates.
                    </p>
                  </div>
                </div>

                {activeJob.adjustmentSummary && (
                  <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200 flex items-start gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    <span>
                      <strong className="text-emerald-100">Last adjustment:</strong> {activeJob.adjustmentSummary}
                    </span>
                  </div>
                )}

                <textarea
                  value={adjustmentText}
                  onChange={(e) => setAdjustmentText(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && adjustmentText.trim() && !isBusy) {
                      e.preventDefault();
                      void handleAdjustProject();
                    }
                  }}
                  rows={3}
                  maxLength={600}
                  disabled={isBusy}
                  placeholder='e.g. "Scene 3 in the storyboard is too zoomed in — move the camera farther away to show more of the table" or "Zoom out the Clean Thumbnail slightly"'
                  className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400 resize-y disabled:opacity-60"
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] text-zinc-500">
                    Tip: Only touched visuals regenerate — e.g. tweaking Scene 3 keeps your Clean Thumbnail intact.
                  </span>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={isBusy || !adjustmentText.trim()}
                    className="gap-1.5"
                  >
                    {adjustMutation.isPending ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Updating Project...</span>
                      </>
                    ) : (
                      <>
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Update Project with Adjustments</span>
                      </>
                    )}
                  </Button>
                </div>
              </form>

              {/* Scene Breakdown Cards */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                    Scene Breakdown ({activeJob.scenes.length})
                  </h3>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void copyText(activeJob.storyboardPrompt, 'storyboard')}
                  >
                    {copiedBoardPrompt ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Storyboard Prompt Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy Storyboard Image Prompt</span>
                      </>
                    )}
                  </Button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {activeJob.scenes.map((scene) => (
                    <div
                      key={scene.number}
                      className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-amber-300">
                          {scene.number} · {scene.title}
                        </span>
                        <span className="text-[10px] font-mono text-zinc-400 bg-zinc-900 px-1.5 py-0.5 rounded border border-zinc-800">
                          {scene.timestamp}
                        </span>
                      </div>
                      <p className="text-[11px] text-zinc-300 leading-relaxed">
                        {scene.flowScenePrompt}
                      </p>
                      <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-zinc-500 pt-0.5">
                        <span>SHOT: {scene.shot}</span>
                        <span>·</span>
                        <span>ANGLE: {scene.angle}</span>
                        <span>·</span>
                        <span>{scene.transition}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Fullscreen Zoom Modal (Clean Hero, Clean Scene, or Storyboard) */}
      <Dialog open={zoomTarget !== null} onOpenChange={(open) => !open && setZoomTarget(null)}>
        <DialogContent
          title={
            zoomTarget === 'hero'
              ? `${activeJob?.productTitle || activeProduct?.name || 'Product'} · Clean Hands-Free Thumbnail`
              : zoomTarget === 'scene'
                ? `${activeJob?.sceneName || 'Clean Background Scene'} · 9:16 Scene`
                : `${activeJob?.productTitle || activeProduct?.name || 'Product'} · Product Storyboard`
          }
          subtitle={
            zoomTarget === 'hero'
              ? '9:16 Hands-Free Product Lock for Google Flow'
              : zoomTarget === 'scene'
                ? '9:16 Empty Background Scene Lock for Google Flow'
                : `${activeJob?.sceneCount || sceneCount} scenes · ${activeJob?.durationSec || durationSec}s · 9:16 Google Flow`
          }
        >
          <div className="flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden p-2">
            {zoomTarget === 'hero' && activeJob?.cleanHeroImageUrl && (
              <img
                src={activeJob.cleanHeroImageUrl}
                alt="Generated Clean Hands-Free Thumbnail"
                className="max-h-[75dvh] w-auto max-w-full rounded-lg object-contain"
              />
            )}
            {zoomTarget === 'scene' && activeJob?.cleanSceneImageUrl && (
              <img
                src={activeJob.cleanSceneImageUrl}
                alt="Generated Clean Background Scene"
                className="max-h-[75dvh] w-auto max-w-full rounded-lg object-contain"
              />
            )}
            {zoomTarget === 'storyboard' && activeJob?.storyboardImageUrl && (
              <img
                src={activeJob.storyboardImageUrl}
                alt="Generated Product Storyboard"
                className="max-h-[75dvh] w-auto max-w-full rounded-lg object-contain"
              />
            )}
          </div>
          <div className="px-3.5 py-2.5 border-t border-zinc-800 flex items-center justify-end gap-2 shrink-0 bg-zinc-950">
            {zoomTarget === 'hero' && activeJob?.cleanHeroImageUrl && (
              <a
                href={appendDownloadParam(activeJob.cleanHeroImageUrl)}
                download={`${slugBase}_clean_hero_9x16.jpg`}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Clean Thumbnail JPG</span>
              </a>
            )}
            {zoomTarget === 'scene' && activeJob?.cleanSceneImageUrl && (
              <a
                href={appendDownloadParam(activeJob.cleanSceneImageUrl)}
                download={`${slugBase}_clean_scene_9x16.jpg`}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Clean Scene JPG</span>
              </a>
            )}
            {zoomTarget === 'storyboard' && activeJob?.storyboardImageUrl && (
              <a
                href={appendDownloadParam(activeJob.storyboardImageUrl)}
                download={`${slugBase}_storyboard_${activeJob.sceneCount}scenes_${activeJob.durationSec}s.jpg`}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Storyboard JPG</span>
              </a>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Project Confirmation Dialog */}
      <Dialog
        open={deleteTargetJob !== null}
        onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) setDeleteTargetJob(null);
        }}
      >
        <DialogContent
          title="Delete Animated Project?"
          subtitle={
            deleteTargetJob
              ? `${deleteTargetJob.productName} · ${deleteTargetJob.sceneCount} scenes · ${deleteTargetJob.durationSec}s`
              : undefined
          }
          className="max-w-md"
        >
          <div className="p-4 sm:p-5 space-y-3 text-xs text-zinc-300 leading-relaxed">
            <p>
              This will permanently delete this project, its generated clean thumbnail, storyboard,
              Flow prompt, and{' '}
              <strong className="text-zinc-100">
                all {deleteTargetJob?.references?.length || 0} uploaded/attached reference image
                {(deleteTargetJob?.references?.length || 0) === 1 ? '' : 's'}
              </strong>
              .
            </p>
            <p className="text-zinc-400">This action cannot be undone.</p>
          </div>
          <div className="px-4 py-3 border-t border-zinc-800 flex items-center justify-end gap-2 bg-zinc-950">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={deleteMutation.isPending}
              onClick={() => setDeleteTargetJob(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={deleteMutation.isPending}
              onClick={() => void handleConfirmDeleteJob()}
              className="border-red-500/50 bg-red-500/20 text-red-100 hover:bg-red-500/30"
            >
              {deleteMutation.isPending ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Deleting...</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Project &amp; Images</span>
                </>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}
