import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import * as Switch from '@radix-ui/react-switch';
import * as Tabs from '@radix-ui/react-tabs';
import {
  Check,
  CheckCircle2,
  Clapperboard,
  Copy,
  Image as ImageIcon,
  Loader2,
  MessageSquareText,
  Play,
  Sparkles,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { useStudio } from '@/context/StudioContext';
import { ProductCombobox } from '@/components/ui/ProductCombobox';
import { Button } from '@/components/ui/Button';
import { VideoPlayerDialog } from '@/components/VideoPlayerDialog';
import { ThumbnailDialog } from '@/components/ThumbnailDialog';
import {
  cn,
  copyToClipboard,
  getPostCopy,
  getPostDurations,
  isCutDrafted,
  isCutPosted,
  setCutPosted,
} from '@/lib/utils';
import type { PostItem, ThumbnailItem } from '@/types/studio';

export function BoardPage() {
  const {
    products,
    editorSlugs,
    loadingCatalog,
    updateProductFields,
    uploadingKeys,
    activeUploadKey,
    queuedUploadKeys,
    triggerDirectDraftUpload,
  } = useStudio();

  const search = useSearch({ from: '/' });
  const navigate = useNavigate();

  const [hideUsed, setHideUsed] = useState(false);
  const [activeAccount, setActiveAccount] = useState<string>(search.account || 'all');
  const [selectedCutByPost, setSelectedCutByPost] = useState<
    Record<string, 'short' | 'normal' | 'long'>
  >({});
  const [playingPost, setPlayingPost] = useState<PostItem | null>(null);
  const [activeThumb, setActiveThumb] = useState<ThumbnailItem | null>(null);
  const [uploadingThumb, setUploadingThumb] = useState(false);
  const thumbFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setActiveAccount(search.account || 'all');
  }, [search.account]);

  const activeTab = search.tab === 'thumbnails' ? 'thumbnails' : 'captions';

  const activeProduct = useMemo(() => {
    const visible = hideUsed ? products.filter((p) => !p.used) : products;
    if (search.product) {
      const exact = visible.find((p) => p.slug === search.product);
      if (exact) return exact;
    }
    return visible[0] || products[0] || null;
  }, [hideUsed, products, search.product]);

  const handleSelectProduct = (slug: string) => {
    setActiveAccount('all');
    navigate({
      to: '/',
      search: { product: slug, tab: activeTab, account: undefined },
      replace: true,
    });
  };

  const handleTabChange = (nextTab: string) => {
    navigate({
      to: '/',
      search: {
        product: activeProduct?.slug,
        tab: nextTab === 'thumbnails' ? 'thumbnails' : 'captions',
        account: activeAccount !== 'all' ? activeAccount : undefined,
      },
      replace: true,
    });
  };

  const handleUploadThumbnails = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeProduct) return;
    setUploadingThumb(true);
    try {
      const existing = activeProduct.thumbnails || [];
      let nextIndex =
        existing.reduce((max, t) => Math.max(max, Number(t.index) || 0), 0) + 1;
      const added: ThumbnailItem[] = [];

      for (const file of Array.from(files)) {
        if (!/^image\/(jpeg|jpg|png|webp)$/i.test(file.type)) {
          toast.error(`Skipped "${file.name}" (only JPG, PNG, WebP supported)`);
          continue;
        }
        if (file.size > 10 * 1024 * 1024) {
          toast.error(`Skipped "${file.name}" (must be under 10 MB)`);
          continue;
        }
        const dataBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
          reader.readAsDataURL(file);
        });
        const resp = await fetch(`/api/thumbnails/${activeProduct.slug}/upload`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: file.name,
            mimeType: file.type,
            dataBase64,
          }),
        });
        const payload = (await resp.json().catch(() => ({}))) as {
          filename?: string;
          imageUrl?: string;
          downloadUrl?: string;
          error?: string;
        };
        if (!resp.ok || !payload.imageUrl || !payload.filename) {
          throw new Error(payload.error || `Failed to upload ${file.name}`);
        }
        added.push({
          id: `uploaded_${Date.now()}_${nextIndex}`,
          index: nextIndex,
          account: 'Custom',
          displayName: 'Uploaded',
          filename: payload.filename,
          imageUrl: payload.imageUrl,
          downloadUrl: payload.downloadUrl || payload.imageUrl,
          used: false,
        });
        nextIndex += 1;
      }

      if (added.length > 0) {
        const saved = await updateProductFields(activeProduct, {
          thumbnails: [...existing, ...added],
        });
        if (saved) {
          toast.success(
            added.length === 1
              ? `Uploaded thumbnail #${added[0].index}`
              : `Uploaded ${added.length} thumbnails`
          );
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to upload thumbnail');
    } finally {
      setUploadingThumb(false);
      if (thumbFileInputRef.current) {
        thumbFileInputRef.current.value = '';
      }
    }
  };

  const accounts = useMemo(() => {
    if (!activeProduct) return ['all'];
    const names = Array.from(
      new Set((activeProduct.posts || []).map((p) => p.displayName).filter(Boolean))
    );
    return ['all', ...names];
  }, [activeProduct]);

  const groupedPosts = useMemo(() => {
    if (!activeProduct) return [] as Array<{ label: string; posts: PostItem[] }>;
    const filtered = (activeProduct.posts || []).filter(
      (p) => activeAccount === 'all' || p.displayName === activeAccount
    );
    const map = new Map<string, PostItem[]>();
    filtered.forEach((p) => {
      const label = `Account ${p.account} · ${p.displayName}`;
      const list = map.get(label) || [];
      list.push(p);
      map.set(label, list);
    });
    return Array.from(map.entries()).map(([label, posts]) => ({ label, posts }));
  }, [activeAccount, activeProduct]);

  if (loadingCatalog && !activeProduct) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10">
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-8 text-center text-sm text-zinc-400">
          Loading products...
        </div>
      </div>
    );
  }

  const postedCount = (activeProduct?.posts || []).filter((p) => p.posted).length;
  const draftedCount = (activeProduct?.posts || []).filter(
    (p) => p.draftStatus === 'SEND_TO_USER_INBOX' || p.draftStatus === 'PUBLISH_COMPLETE'
  ).length;
  const usedThumbsCount = (activeProduct?.thumbnails || []).filter((t) => t.used).length;

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-5 space-y-4">
      {/* Searchable Product Selector Row */}
      <section className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Product
          </span>
          <label className="flex items-center gap-2 text-xs text-zinc-400 select-none cursor-pointer">
            <Switch.Root
              checked={hideUsed}
              onCheckedChange={setHideUsed}
              className="w-8 h-4.5 rounded-full bg-zinc-800 border border-zinc-700 data-[state=checked]:bg-amber-400 data-[state=checked]:border-amber-400 transition-colors relative"
            >
              <Switch.Thumb className="block w-3.5 h-3.5 rounded-full bg-white shadow transition-transform translate-x-0.5 data-[state=checked]:translate-x-[15px] data-[state=checked]:bg-zinc-950" />
            </Switch.Root>
            <span>Hide used</span>
          </label>
        </div>

        <ProductCombobox
          products={products}
          selectedSlug={activeProduct?.slug || ''}
          onSelect={handleSelectProduct}
          editorSlugs={editorSlugs}
          showEditorBadge
          hideUsed={hideUsed}
        />
      </section>

      {activeProduct && (
        <main className="space-y-4 min-w-0">
          {/* Product Header Card */}
          <div className="rounded-2xl border border-zinc-800/90 bg-zinc-900/65 p-4 sm:p-5 space-y-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg sm:text-xl font-bold tracking-tight text-zinc-100">
                    {activeProduct.name}
                  </h2>
                  {activeProduct.used && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      Used ✓
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-400">
                  {activeProduct.language || 'Taglish'} · {draftedCount}/{activeProduct.posts.length}{' '}
                  in drafts · {postedCount}/{activeProduct.posts.length} posted · {usedThumbsCount}/
                  {activeProduct.thumbnails.length} thumbnails used
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant={activeProduct.used ? 'emerald' : 'secondary'}
                  size="sm"
                  onClick={async () => {
                    const nextUsed = !activeProduct.used;
                    const ok = await updateProductFields(activeProduct, { used: nextUsed });
                    if (ok) {
                      toast.success(
                        nextUsed
                          ? `${activeProduct.name} marked as used`
                          : `${activeProduct.name} unmarked`
                      );
                    }
                  }}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{activeProduct.used ? 'Unmark Used' : 'Mark Product Used'}</span>
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    const ok = await copyToClipboard(
                      `Upload all 9 original ${activeProduct.name} videos to TikTok drafts across Armando, Jayson, and Mary Jane.`
                    );
                    toast.success(
                      ok ? `Copied upload prompt for ${activeProduct.name}` : 'Select text to copy'
                    );
                  }}
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Upload Prompt</span>
                </Button>
              </div>
            </div>

            {/* 2 Clean Tabs (Captions & Videos | Thumbnails) + Account Filter Pills */}
            <Tabs.Root value={activeTab} onValueChange={handleTabChange}>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-zinc-800/90">
                <Tabs.List className="inline-flex p-1 rounded-xl bg-zinc-950 border border-zinc-800">
                  <Tabs.Trigger
                    value="captions"
                    className={cn(
                      'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors',
                      activeTab === 'captions'
                        ? 'bg-amber-400 text-zinc-950'
                        : 'text-zinc-400 hover:text-zinc-100'
                    )}
                  >
                    <MessageSquareText className="w-3.5 h-3.5" />
                    <span>Captions &amp; Videos</span>
                  </Tabs.Trigger>
                  <Tabs.Trigger
                    value="thumbnails"
                    className={cn(
                      'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors',
                      activeTab === 'thumbnails'
                        ? 'bg-amber-400 text-zinc-950'
                        : 'text-zinc-400 hover:text-zinc-100'
                    )}
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>Thumbnails</span>
                  </Tabs.Trigger>
                </Tabs.List>

                {activeTab === 'captions' && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {accounts.map((acc) => (
                      <button
                        key={acc}
                        type="button"
                        onClick={() => setActiveAccount(acc)}
                        className={cn(
                          'px-3 py-1 rounded-full text-xs transition-colors',
                          activeAccount === acc
                            ? 'font-semibold bg-zinc-100 text-zinc-950'
                            : 'font-medium text-zinc-400 hover:text-zinc-100 bg-zinc-900 border border-zinc-800'
                        )}
                      >
                        {acc === 'all' ? 'All Accounts' : acc}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </Tabs.Root>
          </div>

          {/* Tab Content */}
          {activeTab === 'captions' ? (
            <div className="space-y-6">
              {groupedPosts.map(({ label, posts }) => (
                <section key={label} className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      {label}
                    </h3>
                    <button
                      type="button"
                      onClick={async () => {
                        const nums = posts.map((x) => `#${x.index}`).join(', ');
                        const ok = await copyToClipboard(
                          `Upload ${activeProduct.name} videos ${nums} to ${posts[0].displayName}'s TikTok drafts.`
                        );
                        toast.success(
                          ok
                            ? `Copied ${posts[0].displayName} upload prompt`
                            : 'Select text to copy'
                        );
                      }}
                      className="text-[11px] px-2.5 py-1 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 transition-colors"
                    >
                      Copy upload prompt ({posts[0].displayName})
                    </button>
                  </div>

                  <div className="space-y-3">
                    {posts.map((post) => {
                      const postUploadKey = `${activeProduct.slug}::${post.id}`;
                      const isActiveUpload = activeUploadKey === postUploadKey;
                      const queuePosition = queuedUploadKeys.indexOf(postUploadKey);
                      const isQueuedUpload = queuePosition >= 0;
                      const isUploading = uploadingKeys.has(postUploadKey);
                      const matchingThumb =
                        activeProduct.thumbnails.find((t) => t.index === post.index) ||
                        activeProduct.thumbnails.find((t) => t.displayName === post.displayName) ||
                        null;
                      const postCuts = getPostDurations(post);
                      const preferredCutKey = selectedCutByPost[postUploadKey];
                      const selectedCut =
                        (preferredCutKey && postCuts.find((c) => c.key === preferredCutKey)) ||
                        postCuts.find((c) => c.key === 'normal') ||
                        postCuts[0] ||
                        null;
                      const activeCutKey = selectedCut?.key || 'normal';
                      const activeCutLabel = selectedCut?.label || 'Normal';
                      const isDrafted = isCutDrafted(post, activeCutKey);
                      const isPosted = isCutPosted(post, activeCutKey);
                      const activeCopy = getPostCopy(post, activeCutKey);
                      const hasEditorPlan = editorSlugs.has(activeProduct.slug);

                      return (
                        <article
                          key={post.id}
                          className={cn(
                            'rounded-2xl border border-zinc-800/90 bg-zinc-900/60 p-3.5 sm:p-4 space-y-3 transition-opacity',
                            isPosted && 'opacity-60'
                          )}
                        >
                          {/* Top Row: Posted Checkbox + Filename + Draft Badge */}
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="flex items-center gap-2.5 cursor-pointer min-w-0">
                              <input
                                type="checkbox"
                                checked={isPosted}
                                onChange={async (e) => {
                                  const checked = e.target.checked;
                                  const nextPosts = activeProduct.posts.map((x) =>
                                    x.id === post.id ? setCutPosted(x, activeCutKey, checked) : x
                                  );
                                  const ok = await updateProductFields(activeProduct, {
                                    posts: nextPosts,
                                  });
                                  if (ok) {
                                    toast.success(
                                      checked
                                        ? `Marked #${post.index} (${activeCutLabel}) posted`
                                        : `Unmarked #${post.index} (${activeCutLabel})`
                                    );
                                  }
                                }}
                                className="accent-amber-400 w-4 h-4 rounded cursor-pointer shrink-0"
                              />
                              <span
                                className={cn(
                                  'text-xs font-mono truncate',
                                  isPosted ? 'line-through text-zinc-500' : 'text-zinc-200'
                                )}
                              >
                                #{post.index} · {post.videoFilename}
                              </span>
                            </label>

                            <span
                              className={cn(
                                'px-2.5 py-0.5 rounded-full text-[11px] font-semibold border',
                                isActiveUpload
                                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                  : isQueuedUpload
                                  ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                  : isPosted
                                  ? 'bg-violet-500/15 text-violet-300 border-violet-500/30'
                                  : isDrafted
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                  : 'bg-zinc-800/90 text-zinc-400 border-zinc-700'
                              )}
                            >
                              {isActiveUpload
                                ? 'Uploading...'
                                : isQueuedUpload
                                ? `Queued #${queuePosition + 1}`
                                : isPosted
                                ? `${activeCutLabel} Posted ✓`
                                : isDrafted
                                ? `${activeCutLabel} In Drafts ✓`
                                : `${activeCutLabel} Not Uploaded`}
                            </span>
                          </div>

                          {/* Body Row: 9:16 Video Thumbnail + Edit Button | Caption & Actions */}
                          <div className="flex items-start gap-3">
                            {postCuts.length > 0 && (
                              <div className="w-20 sm:w-24 shrink-0 space-y-1.5">
                                <button
                                  type="button"
                                  aria-label={`Play ${post.videoFilename}`}
                                  onClick={() => setPlayingPost(post)}
                                  style={{ aspectRatio: '9 / 16' }}
                                  className="relative w-full rounded-xl border border-zinc-800 bg-zinc-950 overflow-hidden group focus:outline-none focus:ring-2 focus:ring-amber-400"
                                >
                                  {matchingThumb?.imageUrl && (
                                    <img
                                      src={matchingThumb.imageUrl}
                                      alt={post.videoFilename}
                                      loading="lazy"
                                      className="w-full h-full object-cover group-hover:scale-105 transition duration-200 brightness-90 group-hover:brightness-100"
                                    />
                                  )}
                                  <div className="absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/15 transition">
                                    <span className="w-9 h-9 rounded-full bg-black/70 border border-white/30 backdrop-blur-sm flex items-center justify-center text-white shadow-lg group-hover:scale-110 transition">
                                      <Play className="w-4 h-4 fill-white ml-0.5" />
                                    </span>
                                  </div>
                                  {postCuts.length > 1 && (
                                    <span className="absolute bottom-1 left-1 right-1 text-center px-1 py-0.5 rounded bg-black/75 text-[9px] font-semibold text-amber-300 backdrop-blur-sm">
                                      {postCuts.length} durations
                                    </span>
                                  )}
                                </button>

                                {/* Dedicated "Edit" button directly under the video thumbnail -> routes to /editor */}
                                <Link
                                  to="/editor"
                                  search={{ product: activeProduct.slug, video: post.id }}
                                  className={cn(
                                    'w-full h-7 rounded-lg border text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-colors',
                                    post.editorDirty
                                      ? 'border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-sky-200'
                                      : hasEditorPlan
                                      ? 'border-zinc-700 bg-zinc-800/90 hover:bg-zinc-700 text-zinc-100'
                                      : 'border-zinc-800 bg-zinc-950/90 hover:bg-zinc-900 text-zinc-400'
                                  )}
                                >
                                  <Clapperboard className="w-3 h-3" />
                                  <span>{post.editorDirty ? 'Edit · Saved' : 'Edit'}</span>
                                </Link>
                              </div>
                            )}

                            <div className="flex-1 min-w-0 space-y-2.5">
                              {postCuts.length > 1 && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[11px] text-zinc-400">Cut:</span>
                                  {postCuts.map((cut) => {
                                    const active = selectedCut?.key === cut.key;
                                    const cutPosted = isCutPosted(post, cut.key);
                                    const cutDrafted = isCutDrafted(post, cut.key);
                                    return (
                                      <button
                                        key={cut.key}
                                        type="button"
                                        disabled={isUploading}
                                        onClick={() =>
                                          setSelectedCutByPost((prev) => ({
                                            ...prev,
                                            [postUploadKey]: cut.key,
                                          }))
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

                              <div className="rounded-xl bg-zinc-950/75 border border-zinc-800/80 p-3 space-y-1.5">
                                <p className="text-xs sm:text-sm leading-relaxed text-zinc-100">
                                  {activeCopy.caption}
                                </p>
                                <p className="text-[11px] sm:text-xs font-mono text-zinc-400 break-words">
                                  {activeCopy.hashtags}
                                </p>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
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
                                  <span>Copy Caption</span>
                                </Button>

                                {selectedCut && (
                                  <Button
                                    variant={isDrafted ? 'outline' : 'emerald'}
                                    size="sm"
                                    disabled={isUploading}
                                    onClick={() =>
                                      triggerDirectDraftUpload(activeProduct, post, selectedCut)
                                    }
                                  >
                                    <Upload className="w-3.5 h-3.5" />
                                    <span>
                                      {isActiveUpload
                                        ? 'Uploading...'
                                        : isQueuedUpload
                                        ? `Queued #${queuePosition + 1}`
                                        : isDrafted
                                        ? `Re-upload ${selectedCut.label}`
                                        : `Upload ${selectedCut.label} to Draft`}
                                    </span>
                                  </Button>
                                )}

                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={async () => {
                                    const ok = await copyToClipboard(
                                      `Upload ${activeProduct.name} #${post.index} (${post.videoFilename}) to ${post.displayName}'s TikTok draft.`
                                    );
                                    toast.success(
                                      ok
                                        ? `Copied upload prompt for #${post.index}`
                                        : 'Select text to copy'
                                    );
                                  }}
                                >
                                  <Sparkles className="w-3.5 h-3.5" />
                                  <span>Upload Prompt</span>
                                </Button>
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="space-y-4">
              <input
                ref={thumbFileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                className="hidden"
                onChange={(e) => void handleUploadThumbnails(e.target.files)}
              />
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    All Thumbnails ({(activeProduct.thumbnails || []).length})
                  </h3>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={uploadingThumb}
                    onClick={() => thumbFileInputRef.current?.click()}
                  >
                    {uploadingThumb ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>{uploadingThumb ? 'Uploading...' : 'Upload Thumbnail'}</span>
                  </Button>
                </div>

                {(activeProduct.thumbnails || []).length === 0 ? (
                  <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-6 text-center text-xs text-zinc-400">
                    No thumbnails yet. Click Upload Thumbnail to add one.
                  </div>
                ) : (
                  /* Strictly 3 thumbnails in a row on mobile and desktop */
                  <div className="grid grid-cols-3 gap-2 sm:gap-3">
                    {activeProduct.thumbnails.map((thumb) => (
                      <button
                        key={thumb.id}
                        type="button"
                        onClick={() => setActiveThumb(thumb)}
                        style={{ aspectRatio: '9 / 16' }}
                        className={cn(
                          'relative w-full rounded-xl border border-zinc-800 bg-zinc-950 overflow-hidden group focus:outline-none focus:ring-2 focus:ring-amber-400 transition',
                          thumb.used && 'opacity-60'
                        )}
                      >
                        <img
                          src={thumb.imageUrl}
                          alt={thumb.filename}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-[1.03] transition duration-200"
                        />
                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-black/65 text-zinc-100 backdrop-blur-sm">
                          #{thumb.index}
                        </span>
                        {thumb.used && (
                          <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-md bg-emerald-500 text-zinc-950 shadow flex items-center justify-center">
                            <Check className="w-3 h-3 stroke-[3]" />
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </main>
      )}

      {/* Modals */}
      <VideoPlayerDialog
        product={activeProduct}
        post={playingPost}
        open={Boolean(playingPost)}
        onOpenChange={(open) => {
          if (!open) setPlayingPost(null);
        }}
      />

      <ThumbnailDialog
        product={activeProduct}
        thumb={activeThumb}
        thumbs={activeProduct?.thumbnails || []}
        onSelectThumb={setActiveThumb}
        open={Boolean(activeThumb)}
        onOpenChange={(open) => {
          if (!open) setActiveThumb(null);
        }}
      />
    </div>
  );
}
