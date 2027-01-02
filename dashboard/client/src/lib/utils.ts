import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { DurationCut, EditorClip, PostItem, TransitionKey, TransitionMeta } from '@/types/studio';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const TRANSITIONS: TransitionMeta[] = [
  {
    key: 'cut',
    label: 'Cut',
    short: 'Cut',
    badgeClass: 'bg-zinc-800/90 text-zinc-400 border-zinc-700 hover:border-zinc-500',
  },
  {
    key: 'fade',
    label: 'Fade',
    short: 'Fade',
    badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40 hover:border-amber-400',
  },
  {
    key: 'slide_left',
    label: 'Slide Left',
    short: 'Slide L',
    badgeClass: 'bg-sky-500/20 text-sky-300 border-sky-500/40 hover:border-sky-400',
  },
  {
    key: 'slide_up',
    label: 'Slide Up',
    short: 'Slide U',
    badgeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40 hover:border-cyan-400',
  },
  {
    key: 'wipe',
    label: 'Wipe',
    short: 'Wipe',
    badgeClass: 'bg-violet-500/20 text-violet-300 border-violet-500/40 hover:border-violet-400',
  },
  {
    key: 'zoom_dip',
    label: 'Zoom Dip',
    short: 'Zoom',
    badgeClass: 'bg-rose-500/20 text-rose-300 border-rose-500/40 hover:border-rose-400',
  },
];

export const SPEEDS = [1.0, 1.2, 1.35, 1.5, 1.75, 2.0];

export function getTransitionMeta(key: string | undefined): TransitionMeta {
  return TRANSITIONS.find((t) => t.key === key) || TRANSITIONS[0];
}

export function clipOutputDuration(clip: EditorClip): number {
  const raw = Math.max(0.2, Number(clip.end) - Number(clip.start));
  const spd = Math.max(0.5, Number(clip.speed) || 1.0);
  return raw / spd;
}

export function cloneClips(list: Partial<EditorClip>[] | undefined): EditorClip[] {
  return (list || []).map((c, idx) => ({
    id: c.id || `c${idx + 1}`,
    start: Number(c.start ?? 0),
    end: Number(c.end ?? 1),
    speed: Number(c.speed || 1.0),
    label: String(c.label || `Clip ${idx + 1}`),
    transitionAfter: (c.transitionAfter as TransitionKey) || 'cut',
    thumbUrl: String(c.thumbUrl || ''),
  }));
}

export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function fmtSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.0';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

export function getPostDurations(post: PostItem): DurationCut[] {
  const cuts: DurationCut[] = [];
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
    cuts.push({ key: 'normal', label: 'Normal', fileId: post.shortDriveFileId });
    cuts.push({ key: 'long', label: 'Long', fileId: post.driveFileId });
  } else if (post.driveFileId) {
    cuts.push({ key: 'normal', label: 'Normal', fileId: post.driveFileId });
  }
  return cuts;
}

export function getPostCopy(
  post: PostItem,
  durationKey: 'short' | 'normal' | 'long' = 'normal'
): { caption: string; hashtags: string } {
  const entry = post.captionsByDuration?.[durationKey];
  return {
    caption: entry?.caption || post.caption,
    hashtags: entry?.hashtags || post.hashtags,
  };
}

export function isCutDrafted(
  post: PostItem,
  cutKey: 'short' | 'normal' | 'long' = 'normal'
): boolean {
  const perCut = post.draftStatuses?.[cutKey]?.status;
  if (perCut) {
    return perCut === 'SEND_TO_USER_INBOX' || perCut === 'PUBLISH_COMPLETE';
  }
  const hasAnyPerCut = Boolean(post.draftStatuses && Object.keys(post.draftStatuses).length > 0);
  if (!hasAnyPerCut && cutKey === 'normal') {
    return (
      post.draftStatus === 'SEND_TO_USER_INBOX' ||
      post.draftStatus === 'PUBLISH_COMPLETE'
    );
  }
  return false;
}

export function isCutPosted(
  post: PostItem,
  cutKey: 'short' | 'normal' | 'long' = 'normal'
): boolean {
  if (post.postedByDuration && typeof post.postedByDuration[cutKey] === 'boolean') {
    return Boolean(post.postedByDuration[cutKey]);
  }
  if (!post.postedByDuration && cutKey === 'normal') {
    return Boolean(post.posted);
  }
  return false;
}

export function setCutPosted(
  post: PostItem,
  cutKey: 'short' | 'normal' | 'long',
  nextPosted: boolean
): PostItem {
  const baseMap: Partial<Record<'short' | 'normal' | 'long', boolean>> = post.postedByDuration
    ? { ...post.postedByDuration }
    : post.posted
    ? { normal: true }
    : {};
  baseMap[cutKey] = nextPosted;
  return {
    ...post,
    postedByDuration: baseMap,
    posted: Boolean(baseMap.normal),
  };
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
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
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }
}
