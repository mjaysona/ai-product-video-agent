import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import {
  Clapperboard,
  Copy,
  ExternalLink,
  Maximize2,
  Pause,
  Play,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { useStudio } from '@/context/StudioContext';
import { cn, copyToClipboard, fmtTime, getPostCopy, getPostDurations } from '@/lib/utils';
import type { DurationCut, PostItem, Product } from '@/types/studio';

interface VideoPlayerDialogProps {
  product: Product | null;
  post: PostItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const PLAYBACK_SPEEDS = [1, 1.5, 2];

export function VideoPlayerDialog({
  product,
  post,
  open,
  onOpenChange,
}: VideoPlayerDialogProps) {
  const { uploadingKeys, triggerDirectDraftUpload, editorSlugs } = useStudio();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const cuts = useMemo(() => (post ? getPostDurations(post) : []), [post]);
  const [activeCutKey, setActiveCutKey] = useState<'short' | 'normal' | 'long'>('normal');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isSeeking, setIsSeeking] = useState(false);

  const activeCut: DurationCut | null = useMemo(() => {
    if (cuts.length === 0) return null;
    return cuts.find((c) => c.key === activeCutKey) || cuts.find((c) => c.key === 'normal') || cuts[0];
  }, [activeCutKey, cuts]);

  useEffect(() => {
    if (open && post) {
      const def = cuts.find((c) => c.key === 'normal') || cuts[0];
      setActiveCutKey(def?.key || 'normal');
      setSpeedIdx(0);
      setCurrentTime(0);
      setDuration(0);
      setIsPlaying(false);
    }
  }, [open, post?.id]);

  useEffect(() => {
    const v = videoRef.current;
    if (!open || !v || !activeCut?.fileId) return;
    v.pause();
    v.playbackRate = 1;
    setSpeedIdx(0);
    setCurrentTime(0);
    setDuration(0);
    v.src = `/api/videos/stream/${encodeURIComponent(activeCut.fileId)}`;
    v.load();
    v.play().catch(() => {});
  }, [open, activeCut?.fileId]);

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen && videoRef.current) {
      videoRef.current.pause();
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
    }
    onOpenChange(nextOpen);
  };

  if (!product || !post) return null;

  const uploadKey = `${product.slug}::${post.id}`;
  const isUploading = uploadingKeys.has(uploadKey);
  const canEdit = editorSlugs.has(product.slug);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused || v.ended) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  };

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setIsMuted(v.muted);
  };

  const cycleSpeed = () => {
    const v = videoRef.current;
    if (!v) return;
    const nextIdx = (speedIdx + 1) % PLAYBACK_SPEEDS.length;
    setSpeedIdx(nextIdx);
    v.playbackRate = PLAYBACK_SPEEDS[nextIdx];
  };

  const enterFullscreen = () => {
    const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!v) return;
    if (v.requestFullscreen) {
      v.requestFullscreen().catch(() => {});
    } else if (v.webkitEnterFullscreen) {
      v.webkitEnterFullscreen();
    }
  };

  const seekPercent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent
        title={`#${post.index} · ${post.videoFilename}`}
        subtitle={`${product.name} · Account ${post.account} (${post.displayName})`}
      >
        {/* Flexible 3-Tier Duration Switcher */}
        {cuts.length > 0 && activeCut && (
          <div className="px-3.5 py-2 border-b border-zinc-800 bg-zinc-900/60 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              {cuts.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setActiveCutKey(c.key)}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-[11px] transition-colors',
                    c.key === activeCut.key
                      ? 'font-semibold bg-amber-400 text-zinc-950'
                      : 'font-medium text-zinc-300 bg-zinc-800/80 hover:bg-zinc-700'
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <Button
              variant="emerald"
              size="xs"
              disabled={isUploading}
              onClick={() => triggerDirectDraftUpload(product, post, activeCut)}
            >
              <Upload className="w-3 h-3" />
              <span>{isUploading ? 'Uploading...' : `Upload ${activeCut.label}`}</span>
            </Button>
          </div>
        )}

        {/* Unobstructed Video Stage */}
        <div
          onClick={togglePlay}
          className="relative flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden cursor-pointer select-none"
        >
          <video
            ref={videoRef}
            playsInline
            preload="metadata"
            className="w-full h-full max-h-[60dvh] object-contain"
            onLoadStart={() => setIsLoading(true)}
            onCanPlay={() => setIsLoading(false)}
            onWaiting={() => setIsLoading(true)}
            onPlaying={() => {
              setIsLoading(false);
              setIsPlaying(true);
            }}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              setDuration(v.duration || 0);
              setCurrentTime(0);
            }}
            onTimeUpdate={(e) => {
              if (isSeeking) return;
              setCurrentTime(e.currentTarget.currentTime);
            }}
            onError={() => {
              setIsLoading(false);
              toast.error('Stream error — tap Drive to watch directly');
            }}
          />

          {/* Subtle Play overlay shown ONLY when paused */}
          <div
            className={cn(
              'pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-150',
              isPlaying ? 'opacity-0' : 'opacity-100'
            )}
          >
            <div className="w-12 h-12 rounded-full bg-black/55 border border-white/25 backdrop-blur-sm flex items-center justify-center text-white shadow-lg">
              <Play className="w-5 h-5 fill-white ml-0.5" />
            </div>
          </div>

          {isLoading && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40">
              <span className="px-3 py-1 rounded-full bg-zinc-900/90 border border-zinc-700 text-[11px] text-zinc-200">
                Loading video...
              </span>
            </div>
          )}
        </div>

        {/* Slim Dedicated Control Bar BELOW video (0% overlap) */}
        <div className="px-3.5 py-2.5 border-t border-zinc-800/90 bg-zinc-900/85 space-y-2 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="w-7 h-7 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 flex items-center justify-center shrink-0 transition-colors"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              step={0.1}
              value={seekPercent}
              onChange={(e) => {
                setIsSeeking(true);
                const target = (Number(e.target.value) / 100) * duration;
                setCurrentTime(target);
              }}
              onMouseUp={(e) => {
                if (videoRef.current && duration > 0) {
                  videoRef.current.currentTime = (Number(e.currentTarget.value) / 100) * duration;
                }
                setIsSeeking(false);
              }}
              onTouchEnd={(e) => {
                if (videoRef.current && duration > 0) {
                  videoRef.current.currentTime = (Number(e.currentTarget.value) / 100) * duration;
                }
                setIsSeeking(false);
              }}
              className="flex-1 h-1.5 accent-amber-400 cursor-pointer min-w-0"
            />
            <span className="text-[11px] font-mono tabular-nums text-zinc-300 shrink-0">
              {fmtTime(currentTime)} / {fmtTime(duration)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={toggleMute}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium"
              >
                {isMuted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                <span>{isMuted ? 'Muted' : 'Sound'}</span>
              </button>
              <button
                type="button"
                onClick={cycleSpeed}
                className="px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono"
              >
                {PLAYBACK_SPEEDS[speedIdx]}x
              </button>
              <button
                type="button"
                onClick={enterFullscreen}
                aria-label="Fullscreen"
                className="p-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
              >
                <Maximize2 className="w-3 h-3" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {activeCut?.fileId && (
                <a
                  href={`https://drive.google.com/file/d/${activeCut.fileId}/view`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-zinc-400 hover:text-amber-300 underline px-1"
                >
                  <span>Drive</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {canEdit && (
                <Link
                  to="/editor"
                  search={{ product: product.slug, video: post.id }}
                  onClick={() => handleClose(false)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-semibold transition-colors"
                >
                  <Clapperboard className="w-3 h-3" />
                  <span>Edit</span>
                </Link>
              )}
              <Button
                variant="primary"
                size="xs"
                onClick={async () => {
                  const copy = getPostCopy(post, activeCut?.key || 'normal');
                  const ok = await copyToClipboard(`${copy.caption}\n\n${copy.hashtags}`);
                  toast.success(
                    ok
                      ? `Copied ${activeCut?.label || 'Normal'} caption + hashtags`
                      : 'Select text to copy'
                  );
                }}
              >
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
