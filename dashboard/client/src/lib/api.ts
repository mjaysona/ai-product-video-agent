import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CatalogPreviewResponse,
  EditorPlanConfig,
  FirebaseAppletConfig,
  SavedSceneItem,
  StoryboardAdjustRequest,
  StoryboardGenerateRequest,
  StoryboardGenerateResponse,
  TikTokStatusPayload,
} from '@/types/studio';

export interface SessionCheckResponse {
  allowed: boolean;
  quotaExceeded?: boolean;
  email?: string | null;
  role?: string | null;
  error?: string;
}

export async function establishSession(idToken: string): Promise<SessionCheckResponse> {
  const resp = await fetch('/api/auth/session', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  const data = (await resp.json().catch(() => ({}))) as SessionCheckResponse;
  if (resp.ok && data.allowed) {
    return { allowed: true, email: data.email || null, role: data.role || null };
  }
  if (resp.status === 503 || data.quotaExceeded) {
    return {
      allowed: false,
      quotaExceeded: true,
      email: data.email || null,
      error:
        data.error ||
        'Daily free-tier database read quota reached. Your email still has access — wait for the daily reset or upgrade the project.',
    };
  }
  return {
    allowed: false,
    email: data.email || null,
    error: data.error || 'You do not have permission to access this page.',
  };
}

export async function clearSession(): Promise<void> {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch {
    // Ignore network errors during logout cleanup
  }
}

export async function fetchFirebaseConfig(): Promise<FirebaseAppletConfig> {
  const resp = await fetch('/firebase-applet-config.json');
  if (!resp.ok) throw new Error('Failed to load workspace configuration.');
  return resp.json();
}

export async function fetchCatalogPreview(): Promise<CatalogPreviewResponse> {
  const resp = await fetch('/api/catalog/preview', { credentials: 'same-origin' });
  if (!resp.ok) throw new Error('Failed to load product catalog.');
  return resp.json();
}

export async function fetchEditorPlan(slug: string): Promise<EditorPlanConfig | null> {
  if (!slug) return null;
  const resp = await fetch(`/api/editor/plans/${encodeURIComponent(slug)}`, { credentials: 'same-origin' });
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error('Failed to load editor plan.');
  return resp.json();
}

export function useCatalogPreviewQuery(enabled: boolean) {
  return useQuery({
    queryKey: ['catalog-preview'],
    queryFn: fetchCatalogPreview,
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useEditorPlanQuery(slug: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['editor-plan', slug],
    queryFn: () => fetchEditorPlan(slug || ''),
    enabled: Boolean(slug && enabled),
    staleTime: 10 * 60_000,
  });
}

export function useTikTokStatusQuery(getIdToken: () => Promise<string | null>, enabled: boolean) {
  return useQuery<TikTokStatusPayload | null>({
    queryKey: ['tiktok-status'],
    queryFn: async () => {
      const token = await getIdToken();
      if (!token) return null;
      const resp = await fetch('/api/tiktok/status', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!resp.ok) return null;
      return resp.json();
    },
    enabled,
    staleTime: 60_000,
  });
}

export interface UploadDraftInput {
  productDocId: string;
  postId: string;
  account: string;
  driveFileId: string;
  durationKey: 'short' | 'normal' | 'long';
}

export interface UploadDraftError extends Error {
  code?: string;
}

export function useUploadDraftMutation(getIdToken: () => Promise<string | null>) {
  return useMutation({
    mutationFn: async (input: UploadDraftInput) => {
      const token = await getIdToken();
      if (!token) throw new Error('Please sign in with Google first.');
      const resp = await fetch('/api/tiktok/upload-draft', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(input),
      });
      const data = await resp.json();
      if (!resp.ok) {
        const err: UploadDraftError = new Error(data.error || 'Upload failed.');
        err.code = data.code;
        throw err;
      }
      return data as {
        ok: boolean;
        publishId: string;
        status: string;
        durationKey: string;
        displayName: string;
      };
    },
  });
}

export function useImportTikTokEnvMutation(getIdToken: () => Promise<string | null>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (rawEnvText: string) => {
      const token = await getIdToken();
      if (!token) throw new Error('Please sign in with Google first.');
      const resp = await fetch('/api/tiktok/import-env', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ rawEnvText }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to save credentials.');
      return data as TikTokStatusPayload & { importedAccounts: number };
    },
    onSuccess: (data) => {
      qc.setQueryData(['tiktok-status'], data);
    },
  });
}

export function useConnectTikTokCodeMutation(getIdToken: () => Promise<string | null>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ account, authCode }: { account: string; authCode: string }) => {
      const token = await getIdToken();
      if (!token) throw new Error('Please sign in with Google first.');
      const resp = await fetch('/api/tiktok/connect-code', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ account, authCode }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Code exchange failed.');
      return data as TikTokStatusPayload;
    },
    onSuccess: (data) => {
      qc.setQueryData(['tiktok-status'], data);
    },
  });
}

export function useStoryboardJobsQuery(productSlug: string | undefined, enabled: boolean) {
  return useQuery<{ jobs: StoryboardGenerateResponse[] }>({
    queryKey: ['storyboard-jobs', productSlug || 'all'],
    queryFn: async () => {
      const qs = productSlug ? `?productSlug=${encodeURIComponent(productSlug)}` : '';
      const resp = await fetch(`/api/storyboard/jobs${qs}`, { credentials: 'same-origin' });
      if (!resp.ok) throw new Error('Failed to load saved storyboards.');
      return resp.json();
    },
    enabled,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: (query) => {
      const jobs = query.state.data?.jobs || [];
      return jobs.some((j) => j.status === 'generating') ? 2500 : false;
    },
  });
}

export function useGenerateStoryboardMutation(getIdToken: () => Promise<string | null>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: StoryboardGenerateRequest): Promise<StoryboardGenerateResponse> => {
      const token = await getIdToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      // Trigger a quick background refresh shortly after request starts so Firestore "generating" doc appears immediately
      const kick = setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ['storyboard-jobs'] });
      }, 900);
      try {
        const resp = await fetch('/api/storyboard/generate', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify(input),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(data.error || `Storyboard generation failed (HTTP ${resp.status}).`);
        }
        return data as StoryboardGenerateResponse;
      } finally {
        clearTimeout(kick);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['storyboard-jobs'] });
    },
  });
}

export function useAdjustStoryboardMutation(getIdToken: () => Promise<string | null>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      jobId,
      adjustment,
    }: StoryboardAdjustRequest): Promise<StoryboardGenerateResponse> => {
      const token = await getIdToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const kick = setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ['storyboard-jobs'] });
      }, 900);
      try {
        const resp = await fetch(`/api/storyboard/jobs/${encodeURIComponent(jobId)}/adjust`, {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ adjustment }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(data.error || `Project adjustment failed (HTTP ${resp.status}).`);
        }
        return data as StoryboardGenerateResponse;
      } finally {
        clearTimeout(kick);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['storyboard-jobs'] });
    },
  });
}

export function useDeleteStoryboardJobMutation(getIdToken: () => Promise<string | null>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (jobId: string) => {
      const token = await getIdToken();
      const headers: Record<string, string> = {};
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        const resp = await fetch(`/api/storyboard/jobs/${encodeURIComponent(jobId)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
          headers,
          signal: controller.signal,
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(data.error || 'Failed to delete project.');
        }
        return data as { ok: boolean; deletedId: string };
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          throw new Error('Delete timed out — the database may have hit its daily free quota. Please try again later.');
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['storyboard-jobs'] });
    },
  });
}

export function useSavedScenesQuery(enabled = true) {
  return useQuery<{ scenes: SavedSceneItem[] }>({
    queryKey: ['storyboard-scenes'],
    queryFn: async () => {
      const resp = await fetch('/api/storyboard/scenes', { credentials: 'same-origin' });
      if (!resp.ok) throw new Error('Failed to load saved scenes.');
      return resp.json();
    },
    enabled,
    refetchOnWindowFocus: true,
  });
}

export function useCreateSavedSceneMutation(getIdToken: () => Promise<string | null>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      base64: string;
      mimeType: string;
      filename: string;
      name?: string;
    }): Promise<SavedSceneItem> => {
      const token = await getIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch('/api/storyboard/scenes', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(input),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || `Failed to save scene (HTTP ${resp.status}).`);
      }
      return data as SavedSceneItem;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['storyboard-scenes'] });
    },
  });
}

export function useDeleteSavedSceneMutation(getIdToken: () => Promise<string | null>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (sceneId: string) => {
      const token = await getIdToken();
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        const resp = await fetch(`/api/storyboard/scenes/${encodeURIComponent(sceneId)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
          headers,
          signal: controller.signal,
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(data.error || 'Failed to delete saved scene.');
        }
        return data as { ok: boolean; deletedId: string };
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          throw new Error('Delete timed out — the database may have hit its daily free quota. Please try again later.');
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['storyboard-scenes'] });
    },
  });
}
