import React, { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import {
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Image as ImageIcon,
  Inbox,
  Layers,
  Loader2,
  Play,
  Send,
  Upload,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useStudio } from '@/context/StudioContext';
import { VideoPlayerDialog } from '@/components/VideoPlayerDialog';
import { Button } from '@/components/ui/Button';
import {
  cn,
  copyToClipboard,
  getPostCopy,
  getPostDurations,
  isCutDrafted,
  isCutPosted,
  setCutPosted,
} from '@/lib/utils';
import type { DurationCut, PostItem, Product } from '@/types/studio';

type DraftFilter = 'ready' | 'in_draft' | 'posted';

interface DraftEntry {
  key: string;
  product: Product;
  post: PostItem;
  cuts: DurationCut[];
  readyCuts: DurationCut[];
  inDraftCuts: DurationCut[];
  postedCuts: DurationCut[];
  thumbUrl: string | null;
}

export function DraftsPage() {
  const {
    products,
    loadingCatalog,
    updateProductFields,
    uploadingKeys,
    activeUploadKey,
    queuedUploadKeys,
    triggerDirectDraftUpload,
    enqueueBatchDraftUploads,
    clearUploadQueue,
  } = useStudio();

  const [statusFilter, setStatusFilter] = useState<DraftFilter>('ready');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [productFilter, setProductFilter] = useState<string>('all');
  const [selectedCutByKey, setSelectedCutByKey] = useState<Record<string, 'short' | 'normal' | 'long'>>({});
  const [playingEntry, setPlayingEntry] = useState<{ product: Product; post: PostItem } | null>(null);

  // Flatten all posts across all products with per-duration status buckets
  const allEntries = useMemo<DraftEntry[]>(() => {
    const list: DraftEntry[] = [];
    for (const product of products) {
      for (const post of product.posts || []) {
        const rawCuts = getPostDurations(post);
        const cuts: DurationCut[] =
          rawCuts.length > 0
            ? rawCuts
            : post.driveFileId
            ? [{ key: 'normal', label: 'Normal', fileId: post.driveFileId }]
            : [];
        if (cuts.length === 0) continue;
        const matchingThumb =
          (product.thumbnails || []).find((t) => t.index === post.index) ||
          (product.thumbnails || []).find((t) => t.displayName === post.displayName) ||
          null;
        const postedCuts = cuts.filter((c) => isCutPosted(post, c.key));
        const inDraftCuts = cuts.filter(
          (c) => !isCutPosted(post, c.key) && isCutDrafted(post, c.key)
        );
        const readyCuts = cuts.filter(
          (c) => !isCutPosted(post, c.key) && !isCutDrafted(post, c.key)
        );
        list.push({
          key: `${product.slug}::${post.id}`,
          product,
          post,
          cuts,
          readyCuts,
          inDraftCuts,
          postedCuts,
          thumbUrl: matchingThumb?.imageUrl || null,
        });
      }
    }
    return list;
  }, [products]);

  const accounts = useMemo(() => {
    const seen = new Set<string>();
    for (const entry of allEntries) {
      if (entry.post.displayName) seen.add(entry.post.displayName);
    }
    return ['all', ...Array.from(seen)];
  }, [allEntries]);

  const productOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of allEntries) {
      map.set(entry.product.slug, entry.product.name);
    }
    return Array.from(map.entries()).map(([slug, name]) => ({ slug, name }));
  }, [allEntries]);

  const baseFiltered = useMemo(() => {
    return allEntries.filter((entry) => {
      if (accountFilter !== 'all' && entry.post.displayName !== accountFilter) return false;
      if (productFilter !== 'all' && entry.product.slug !== productFilter) return false;
      return true;
    });
  }, [accountFilter, allEntries, productFilter]);

  const readyEntries = useMemo(
    () => baseFiltered.filter((entry) => entry.readyCuts.length > 0),
    [baseFiltered]
  );

  const inDraftEntries = useMemo(
    () => baseFiltered.filter((entry) => entry.inDraftCuts.length > 0),
    [baseFiltered]
  );

  const postedEntries = useMemo(
    () => baseFiltered.filter((entry) => entry.postedCuts.length > 0),
    [baseFiltered]
  );

  const getSelectedCut = (entry: DraftEntry): DurationCut | null => {
    const preferredKey = selectedCutByKey[entry.key];
    if (preferredKey) {
      const found = entry.cuts.find((c) => c.key === preferredKey);
      if (found) return found;
    }
    // Auto-select a cut matching the active tab (preferring Normal when available in that bucket)
    const bucket =
      statusFilter === 'ready'
        ? entry.readyCuts
        : statusFilter === 'in_draft'
        ? entry.inDraftCuts
        : entry.postedCuts;
    return (
      bucket.find((c) => c.key === 'normal') ||
      bucket[0] ||
      entry.cuts.find((c) => c.key === 'normal') ||
      entry.cuts[0] ||
      null
    );
  };

  const handleQueueAllReady = async () => {
    const items = readyEntries
      .filter((entry) => !uploadingKeys.has(entry.key))
      .map((entry) => {
        const chosen = getSelectedCut(entry);
        const cutToUpload =
          chosen && !isCutDrafted(entry.post, chosen.key) && !isCutPosted(entry.post, chosen.key)
            ? chosen
            : entry.readyCuts.find((c) => c.key === 'normal') || entry.readyCuts[0] || null;
        return {
          product: entry.product,
          post: entry.post,
          selectedCut: cutToUpload,
        };
      })
      .filter((item) => Boolean(item.selectedCut));
    if (items.length === 0) {
      toast.info('All visible ready videos are already queued or uploading.');
      return;
    }
    await enqueueBatchDraftUploads(items);
  };

  const handleSetPosted = async (
    entry: DraftEntry,
    cut: DurationCut,
    nextPosted: boolean
  ) => {
    const nextPosts = entry.product.posts.map((x) =>
      x.id === entry.post.id ? setCutPosted(x, cut.key, nextPosted) : x
    );
    const ok = await updateProductFields(entry.product, { posts: nextPosts });
    if (ok) {
      toast.success(
        nextPosted
          ? `Marked #${entry.post.index} (${entry.post.displayName} · ${cut.label}) as posted`
          : `Unmarked #${entry.post.index} (${entry.post.displayName} · ${cut.label})`
      );
    }
  };

  const isQueueActive = Boolean(activeUploadKey) || queuedUploadKeys.length > 0;
  const activeEntry = activeUploadKey
    ? allEntries.find((e) => e.key === activeUploadKey) || null
    : null;

  const showReadySection = statusFilter === 'ready';
  const showInDraftSection = statusFilter === 'in_draft';
  const showPostedSection = statusFilter === 'posted';

  const renderCard = (entry: DraftEntry) => {
    const isActive = activeUploadKey === entry.key;
    const queueIdx = queuedUploadKeys.indexOf(entry.key);
    const isQueued = queueIdx >= 0;
    const isBusy = isActive || isQueued;
    const selectedCut = getSelectedCut(entry);
    const cutKey = selectedCut?.key || 'normal';
    const cutLabel = selectedCut?.label || 'Normal';
    const isSelectedDrafted = isCutDrafted(entry.post, cutKey);
    const isSelectedPosted = isCutPosted(entry.post, cutKey);
    const activeCopy = getPostCopy(entry.post, cutKey);

    return (
      <article
        key={entry.key}
        className="rounded-2xl border border-zinc-800/90 bg-zinc-900/60 p-3.5 sm:p-4 space-y-3"
      >
        {/* Top Row: Product + Account + Status */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-zinc-800 text-zinc-200 border border-zinc-700/80">
              {entry.product.name}
            </span>
            <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-400/15 text-amber-300 border border-amber-400/25">
              {entry.post.displayName}
            </span>
            <span className="text-xs font-mono text-zinc-300 truncate">
              #{entry.post.index} · {entry.post.videoFilename}
            </span>
          </div>

          <span
            className={cn(
              'px-2.5 py-0.5 rounded-full text-[11px] font-semibold border shrink-0',
              isActive
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                : isQueued
                ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                : isSelectedPosted
                ? 'bg-violet-500/15 text-violet-300 border-violet-500/35'
                : isSelectedDrafted
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                : 'bg-zinc-800/90 text-zinc-300 border-zinc-700'
            )}
          >
            {isActive
              ? 'Uploading...'
              : isQueued
              ? `Queued #${queueIdx + 1}`
              : isSelectedPosted
              ? `${cutLabel} Posted ✓`
              : isSelectedDrafted
              ? `${cutLabel} In Draft ✓`
              : `${cutLabel} Ready`}
          </span>
        </div>

        {/* Body Row */}
        <div className="flex items-start gap-3">
          {/* Thumbnail Preview Button */}
          <button
            type="button"
            aria-label={`Preview ${entry.post.videoFilename}`}
            onClick={() => setPlayingEntry({ product: entry.product, post: entry.post })}
            style={{ aspectRatio: '9 / 16' }}
            className="relative w-16 sm:w-20 shrink-0 rounded-xl border border-zinc-800 bg-zinc-950 overflow-hidden group focus:outline-none focus:ring-2 focus:ring-amber-400"
          >
            {entry.thumbUrl && (
              <img
                src={entry.thumbUrl}
                alt={entry.post.videoFilename}
                loading="lazy"
                className="w-full h-full object-cover group-hover:scale-105 transition duration-200 brightness-90 group-hover:brightness-100"
              />
            )}
            <div className="absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/15 transition">
              <span className="w-8 h-8 rounded-full bg-black/70 border border-white/30 backdrop-blur-sm flex items-center justify-center text-white shadow">
                <Play className="w-3.5 h-3.5 fill-white ml-0.5" />
              </span>
            </div>
          </button>

          {/* Details & Actions */}
          <div className="flex-1 min-w-0 space-y-2.5">
            {/* Duration Cut Selector (when > 1 cut exists) */}
            {entry.cuts.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-zinc-400">Cut:</span>
                {entry.cuts.map((cut) => {
                  const active = selectedCut?.key === cut.key;
                  const cutPosted = isCutPosted(entry.post, cut.key);
                  const cutDrafted = isCutDrafted(entry.post, cut.key);
                  return (
                    <button
                      key={cut.key}
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        setSelectedCutByKey((prev) => ({ ...prev, [entry.key]: cut.key }))
                      }
                      className={cn(
                        'px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors',
                        active
                          ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                          : cutPosted
                          ? 'bg-violet-500/10 text-violet-300 border-violet-500/30 hover:border-violet-400'
                          : cutDrafted
                          ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30 hover:border-emerald-400'
                          : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                      )}
                    >
                      {cut.label}
                      {cutPosted ? ' ✓' : cutDrafted ? ' · Draft' : ''}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Caption Box */}
            <div className="rounded-xl bg-zinc-950/75 border border-zinc-800/80 p-2.5 space-y-1">
              <p
                className={cn(
                  'text-xs leading-relaxed text-zinc-100',
                  !isSelectedDrafted && 'line-clamp-2'
                )}
              >
                {activeCopy.caption}
              </p>
              <p className="text-[11px] font-mono text-zinc-400 break-words">
                {activeCopy.hashtags}
              </p>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              {!isSelectedDrafted && !isSelectedPosted ? (
                <>
                  {selectedCut && (
                    <Button
                      variant="emerald"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        triggerDirectDraftUpload(entry.product, entry.post, selectedCut)
                      }
                    >
                      {isActive ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : isQueued ? (
                        <Clock className="w-3.5 h-3.5" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {isActive
                          ? 'Uploading...'
                          : isQueued
                          ? `Queued #${queueIdx + 1}`
                          : `Upload ${selectedCut.label} to Draft`}
                      </span>
                    </Button>
                  )}

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      const ok = await copyToClipboard(
                        `${activeCopy.caption}\n\n${activeCopy.hashtags}`
                      );
                      toast.success(
                        ok
                          ? `Copied ${selectedCut?.label || 'Normal'} caption + hashtags`
                          : 'Select text to copy'
                      );
                    }}
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Caption</span>
                  </Button>

                  <Link
                    to="/"
                    search={{
                      product: entry.product.slug,
                      tab: 'thumbnails',
                    }}
                    className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-xl text-xs font-semibold border border-zinc-700/80 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 transition-colors"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>Thumbnails</span>
                  </Link>
                </>
              ) : (
                <>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={async () => {
                      const ok = await copyToClipboard(
                        `${activeCopy.caption}\n\n${activeCopy.hashtags}`
                      );
                      toast.success(
                        ok
                          ? `Copied ${selectedCut?.label || 'Normal'} caption + hashtags`
                          : 'Select text to copy'
                      );
                    }}
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Caption + Tags</span>
                  </Button>

                  <Link
                    to="/"
                    search={{
                      product: entry.product.slug,
                      tab: 'thumbnails',
                    }}
                    className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-xl text-xs font-semibold border border-zinc-700/80 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 transition-colors"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>Thumbnails</span>
                  </Link>

                  {selectedCut &&
                    (isSelectedPosted ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleSetPosted(entry, selectedCut, false)}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Unmark {selectedCut.label} Posted</span>
                      </Button>
                    ) : (
                      <Button
                        variant="emerald"
                        size="sm"
                        onClick={() => handleSetPosted(entry, selectedCut, true)}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Mark {selectedCut.label} Posted</span>
                      </Button>
                    ))}

                  {selectedCut && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        triggerDirectDraftUpload(entry.product, entry.post, selectedCut)
                      }
                    >
                      {isActive ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {isActive
                          ? 'Uploading...'
                          : isQueued
                          ? `Queued #${queueIdx + 1}`
                          : isSelectedDrafted
                          ? `Re-upload ${selectedCut.label}`
                          : `Upload ${selectedCut.label} to Draft`}
                      </span>
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="max-w-5xl mx-auto px-3 sm:px-6 pt-5 space-y-5">
      {/* Header & Summary Card */}
      <div className="rounded-2xl border border-zinc-800/90 bg-zinc-900/70 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Inbox className="w-5 h-5 text-amber-400" />
              <h2 className="text-lg sm:text-xl font-bold tracking-tight text-zinc-50">
                TikTok Drafts
              </h2>
            </div>
            <p className="text-xs text-zinc-400">
              {readyEntries.length} ready to upload · {inDraftEntries.length} in TikTok drafts ·{' '}
              {postedEntries.length} posted (uploads run sequentially one-by-one)
            </p>
          </div>

          {readyEntries.length > 0 && statusFilter !== 'posted' && (
            <Button
              variant="emerald"
              size="sm"
              onClick={handleQueueAllReady}
              disabled={readyEntries.every((e) => uploadingKeys.has(e.key))}
            >
              <Send className="w-3.5 h-3.5" />
              <span>Upload All Ready ({readyEntries.length})</span>
            </Button>
          )}
        </div>

        {/* Status Filter + Account / Product Filters */}
        <div className="pt-3 border-t border-zinc-800/90 space-y-2.5">
          {/* Mobile / lower-resolution dropdowns (< 768px) */}
          <div className="grid grid-cols-2 gap-2 md:hidden">
            <div className="relative">
              <select
                aria-label="Filter by draft status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as DraftFilter)}
                className="appearance-none w-full h-9 pl-3 pr-8 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-semibold text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-400/50 cursor-pointer"
              >
                <option value="ready">Ready to Upload ({readyEntries.length})</option>
                <option value="in_draft">In Drafts ({inDraftEntries.length})</option>
                <option value="posted">Posted ({postedEntries.length})</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-400" />
            </div>

            <div className="relative">
              <select
                aria-label="Filter by account"
                value={accountFilter}
                onChange={(e) => setAccountFilter(e.target.value)}
                className="appearance-none w-full h-9 pl-3 pr-8 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-semibold text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-400/50 cursor-pointer"
              >
                {accounts.map((acc) => (
                  <option key={acc} value={acc}>
                    {acc === 'all' ? 'All Accounts' : acc}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-400" />
            </div>

            {productOptions.length > 1 && (
              <div className="relative col-span-2">
                <select
                  aria-label="Filter by product"
                  value={productFilter}
                  onChange={(e) => setProductFilter(e.target.value)}
                  className="appearance-none w-full h-9 pl-3 pr-8 rounded-xl bg-zinc-950 border border-zinc-800 text-xs font-semibold text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-400/50 cursor-pointer"
                >
                  <option value="all">All Products</option>
                  {productOptions.map((p) => (
                    <option key={p.slug} value={p.slug}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-400" />
              </div>
            )}
          </div>

          {/* Desktop / tablet segmented tabs + account pills (>= 768px) */}
          <div className="hidden md:flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex flex-wrap p-1 rounded-xl bg-zinc-950 border border-zinc-800">
              {(
                [
                  { key: 'ready', label: `Ready to Upload (${readyEntries.length})` },
                  { key: 'in_draft', label: `In Drafts (${inDraftEntries.length})` },
                  { key: 'posted', label: `Posted (${postedEntries.length})` },
                ] as Array<{ key: DraftFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setStatusFilter(tab.key)}
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap',
                    statusFilter === tab.key
                      ? 'bg-amber-400 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-100'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {accounts.map((acc) => (
                <button
                  key={acc}
                  type="button"
                  onClick={() => setAccountFilter(acc)}
                  className={cn(
                    'px-3 py-1 rounded-full text-xs transition-colors',
                    accountFilter === acc
                      ? 'font-semibold bg-zinc-100 text-zinc-950'
                      : 'font-medium text-zinc-400 hover:text-zinc-100 bg-zinc-900 border border-zinc-800'
                  )}
                >
                  {acc === 'all' ? 'All Accounts' : acc}
                </button>
              ))}

              {productOptions.length > 1 && (
                <select
                  aria-label="Filter by product"
                  value={productFilter}
                  onChange={(e) => setProductFilter(e.target.value)}
                  className="h-7 px-2.5 rounded-full bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:ring-2 focus:ring-amber-400/50"
                >
                  <option value="all">All Products</option>
                  {productOptions.map((p) => (
                    <option key={p.slug} value={p.slug}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Live Sequential Queue Status Banner */}
      {isQueueActive && (
        <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs sm:text-sm text-amber-200">
            <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
            <span>
              {activeEntry
                ? `Uploading #${activeEntry.post.index} (${activeEntry.post.displayName} · ${activeEntry.product.name})`
                : 'Uploading draft...'}
              {queuedUploadKeys.length > 0 && (
                <span className="text-amber-300/90">
                  {' '}
                  · {queuedUploadKeys.length} more queued sequentially
                </span>
              )}
            </span>
          </div>

          {queuedUploadKeys.length > 0 && (
            <Button variant="outline" size="sm" onClick={clearUploadQueue}>
              <X className="w-3.5 h-3.5" />
              <span>Clear Queued ({queuedUploadKeys.length})</span>
            </Button>
          )}
        </div>
      )}

      {/* Content */}
      {loadingCatalog ? (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-10 text-center text-xs text-zinc-400">
          Loading videos...
        </div>
      ) : statusFilter !== 'posted' && readyEntries.length === 0 && inDraftEntries.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-10 text-center space-y-2">
          <Layers className="w-7 h-7 text-zinc-600 mx-auto" />
          <p className="text-sm font-semibold text-zinc-200">All caught up!</p>
          <p className="text-xs text-zinc-400">
            No unposted videos match this filter.
            {postedEntries.length > 0 && ' Check the Posted tab to view or unmark posted videos.'}
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Ready to Upload Section */}
          {showReadySection && readyEntries.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Ready to Upload as Draft ({readyEntries.length})
                </h3>
              </div>
              <div className="space-y-3">
                {readyEntries.map(renderCard)}
              </div>
            </section>
          )}

          {/* Already In TikTok Drafts Section */}
          {showInDraftSection && inDraftEntries.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-emerald-400/90">
                  In TikTok Drafts — Ready to Post ({inDraftEntries.length})
                </h3>
              </div>
              <div className="space-y-3">
                {inDraftEntries.map(renderCard)}
              </div>
            </section>
          )}

          {/* Posted Videos Section */}
          {showPostedSection && postedEntries.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-violet-300/90">
                  Posted Videos ({postedEntries.length})
                </h3>
              </div>
              <div className="space-y-3">
                {postedEntries.map(renderCard)}
              </div>
            </section>
          )}

          {/* Filtered empty state when only one tab is chosen */}
          {statusFilter === 'ready' && readyEntries.length === 0 && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-8 text-center text-xs text-zinc-400">
              All visible videos have already been uploaded to TikTok drafts!
            </div>
          )}
          {statusFilter === 'in_draft' && inDraftEntries.length === 0 && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-8 text-center text-xs text-zinc-400">
              No videos are currently waiting in TikTok drafts for this filter.
            </div>
          )}
          {statusFilter === 'posted' && postedEntries.length === 0 && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-8 text-center text-xs text-zinc-400">
              No videos have been marked as posted yet for this filter.
            </div>
          )}
        </div>
      )}

      {/* Video Preview Dialog */}
      <VideoPlayerDialog
        product={playingEntry?.product || null}
        post={playingEntry?.post || null}
        open={Boolean(playingEntry)}
        onOpenChange={(open) => {
          if (!open) setPlayingEntry(null);
        }}
      />
    </div>
  );
}
