import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import { toast } from 'sonner';
import {
  clearSession,
  establishSession,
  fetchFirebaseConfig,
  useCatalogPreviewQuery,
  useTikTokStatusQuery,
  useUploadDraftMutation,
  type UploadDraftError,
} from '@/lib/api';
import { getPostDurations } from '@/lib/utils';
import type { DurationCut, PostItem, Product, TikTokStatusPayload } from '@/types/studio';

export type AccessStatus = 'loading' | 'unauthenticated' | 'denied' | 'quota_exceeded' | 'allowed';

interface BannerState {
  message: string;
  showOpenBrowser: boolean;
}

export interface DraftUploadRequest {
  product: Product;
  post: PostItem;
  selectedCut?: DurationCut | null;
}

interface StudioContextValue {
  user: User | null;
  authReady: boolean;
  accessStatus: AccessStatus;
  deniedEmail: string | null;
  userRole: string | null;
  products: Product[];
  editorSlugs: Set<string>;
  loadingCatalog: boolean;
  banner: BannerState | null;
  clearBanner: () => void;
  setBanner: (message: string, showOpenBrowser?: boolean) => void;
  ensureSignedIn: () => Promise<User | null>;
  signOutUser: () => Promise<void>;
  getIdToken: () => Promise<string | null>;
  updateProductFields: (product: Product, patch: Partial<Product>) => Promise<boolean>;
  tiktokStatus: TikTokStatusPayload | null | undefined;
  tiktokModalOpen: boolean;
  setTikTokModalOpen: (open: boolean) => void;
  openTikTokModal: () => Promise<void>;
  uploadingKeys: Set<string>;
  activeUploadKey: string | null;
  queuedUploadKeys: string[];
  triggerDirectDraftUpload: (
    product: Product,
    post: PostItem,
    selectedCut?: DurationCut | null
  ) => Promise<void>;
  enqueueBatchDraftUploads: (items: DraftUploadRequest[]) => Promise<number>;
  clearUploadQueue: () => void;
}

const StudioContext = createContext<StudioContextValue | null>(null);

function docIdFor(uid: string, slug: string) {
  return `${uid}_${slug}`;
}

export function StudioProvider({ children }: { children: React.ReactNode }) {
  // Normalize 127.0.0.1 to localhost before Firebase Auth popup flows
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.hostname === '127.0.0.1') {
      url.hostname = 'localhost';
      window.location.replace(url.toString());
    }
  }, []);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [accessStatus, setAccessStatus] = useState<AccessStatus>('loading');
  const [deniedEmail, setDeniedEmail] = useState<string | null>(null);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [firestoreProducts, setFirestoreProducts] = useState<Product[] | null>(null);
  const [banner, setBannerState] = useState<BannerState | null>(null);
  const [tiktokModalOpen, setTikTokModalOpen] = useState(false);
  const [activeUploadKey, setActiveUploadKey] = useState<string | null>(null);
  const [queuedUploadKeys, setQueuedUploadKeys] = useState<string[]>([]);
  const uploadQueueRef = useRef<
    Array<{
      key: string;
      productDocId: string;
      product: Product;
      post: PostItem;
      cut: DurationCut;
    }>
  >([]);
  const activeUploadKeyRef = useRef<string | null>(null);
  const isProcessingQueueRef = useRef(false);

  const uploadingKeys = useMemo(() => {
    const next = new Set<string>(queuedUploadKeys);
    if (activeUploadKey) next.add(activeUploadKey);
    return next;
  }, [activeUploadKey, queuedUploadKeys]);

  const isAllowed = accessStatus === 'allowed';
  const catalogQuery = useCatalogPreviewQuery(isAllowed);
  const previewCatalog = useMemo<Product[]>(
    () =>
      isAllowed
        ? (catalogQuery.data?.products || []).map((item) => ({
            ...item,
            slug: item.slug || item.id || '',
            _docId: null,
          }))
        : [],
    [catalogQuery.data, isAllowed]
  );

  const editorSlugs = useMemo(
    () => (isAllowed ? new Set<string>(catalogQuery.data?.editorSlugs || []) : new Set<string>()),
    [catalogQuery.data, isAllowed]
  );

  const authRef = useRef<Auth | null>(null);
  const appRef = useRef<FirebaseApp | null>(null);

  const setBanner = useCallback((message: string, showOpenBrowser = false) => {
    if (!message) {
      setBannerState(null);
      return;
    }
    setBannerState({ message, showOpenBrowser });
  }, []);

  const clearBanner = useCallback(() => setBannerState(null), []);

  const getIdToken = useCallback(async (): Promise<string | null> => {
    const current = authRef.current?.currentUser;
    if (!current) return null;
    return current.getIdToken();
  }, []);

  const tiktokStatusQuery = useTikTokStatusQuery(getIdToken, Boolean(user && isAllowed && userRole === 'owner'));
  const uploadDraftMutation = useUploadDraftMutation(getIdToken);

  const ensureSignedIn = useCallback(async (): Promise<User | null> => {
    const auth = authRef.current;
    if (!auth) return null;
    if (auth.currentUser) return auth.currentUser;
    if (window.self !== window.top) {
      setBanner('Sign in opens in a browser tab when viewed inside an embedded preview.', true);
    }
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const cred = await signInWithPopup(auth, provider);
      clearBanner();
      return cred.user;
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      const msg = err instanceof Error ? err.message : 'Please try again.';
      if (
        [
          'auth/popup-blocked',
          'auth/popup-closed-by-user',
          'auth/cancelled-popup-request',
          'auth/unauthorized-domain',
        ].includes(code)
      ) {
        setBanner(
          'Pop-up sign-in was blocked or cancelled. Open this page in your browser to sign in.',
          true
        );
      } else {
        setBanner(`Sign-in failed: ${msg}`, true);
      }
      return null;
    }
  }, [clearBanner, setBanner]);

  const signOutUser = useCallback(async () => {
    await clearSession();
    setFirestoreProducts(null);
    setUserRole(null);
    setDeniedEmail(null);
    setAccessStatus('unauthenticated');
    if (!authRef.current) return;
    await signOut(authRef.current);
    toast.success('Signed out');
  }, []);

  const openTikTokModal = useCallback(async () => {
    const u = await ensureSignedIn();
    if (!u) return;
    setTikTokModalOpen(true);
    tiktokStatusQuery.refetch();
  }, [ensureSignedIn, tiktokStatusQuery]);

  // Initialize Firebase Auth once & verify signed-in user against PostgreSQL allowlist
  useEffect(() => {
    let active = true;
    let unsubAuth: (() => void) | null = null;

    fetchFirebaseConfig()
      .then((cfg) => {
        if (!active) return;
        const app = initializeApp(cfg);
        const auth = getAuth(app);
        appRef.current = app;
        authRef.current = auth;

        unsubAuth = onAuthStateChanged(auth, async (nextUser) => {
          if (!active) return;
          setUser(nextUser);
          setAuthReady(true);
          if (!nextUser) {
            setFirestoreProducts(null);
            setUserRole(null);
            setDeniedEmail(null);
            setAccessStatus('unauthenticated');
            await clearSession();
            return;
          }

          setAccessStatus('loading');
          try {
            const idToken = await nextUser.getIdToken(true);
            const check = await establishSession(idToken);
            if (!active) return;
            if (check.allowed) {
              setDeniedEmail(null);
              setUserRole(check.role || 'viewer');
              setAccessStatus('allowed');
              clearBanner();
            } else if (check.quotaExceeded) {
              setFirestoreProducts(null);
              setUserRole(null);
              setDeniedEmail(check.email || nextUser.email || null);
              setAccessStatus('quota_exceeded');
            } else {
              setFirestoreProducts(null);
              setUserRole(null);
              setDeniedEmail(check.email || nextUser.email || null);
              setAccessStatus('denied');
            }
          } catch (err) {
            console.error('Allowlist verification error:', err);
            if (!active) return;
            setFirestoreProducts(null);
            setUserRole(null);
            setDeniedEmail(nextUser.email || null);
            setAccessStatus('denied');
          }
        });
      })
      .catch((err) => {
        console.error('Firebase init error:', err);
        if (!active) return;
        setAuthReady(true);
        setAccessStatus('unauthenticated');
        setBanner('Failed to initialize workspace. Please reload the page.', false);
      });

    return () => {
      active = false;
      if (unsubAuth) unsubAuth();
    };
  }, [clearBanner, setBanner]);

  const fetchProductsFromServer = useCallback(async () => {
    try {
      const resp = await fetch('/api/products', { credentials: 'same-origin' });
      if (!resp.ok) throw new Error('Failed to load products.');
      const data = (await resp.json()) as { products?: Product[] };
      if (Array.isArray(data.products) && data.products.length > 0) {
        setFirestoreProducts(data.products);
      }
    } catch (err) {
      console.error('Load products error:', err);
      setBanner('Could not sync changes. Please make sure you are signed in and try again.', false);
    }
  }, [setBanner]);

  // Load owner-scoped PostgreSQL products once allowlisted
  useEffect(() => {
    if (!user || !isAllowed) return;
    void fetchProductsFromServer();
  }, [user, isAllowed, fetchProductsFromServer]);

  const updateProductFields = useCallback(
    async (product: Product, patch: Partial<Product>): Promise<boolean> => {
      const signedUser = await ensureSignedIn();
      if (!signedUser) return false;
      const targetId = product._docId || docIdFor(signedUser.uid, product.slug);
      const token = await getIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;

      const fullPatch = {
        ...patch,
        slug: product.slug,
        updatedAt: new Date().toISOString(),
      };

      // Optimistic local state update
      setFirestoreProducts((prev) => {
        const list = prev && prev.length > 0 ? prev : previewCatalog;
        return list.map((p) =>
          p.slug === product.slug ? { ...p, ...patch, _docId: targetId } : p
        );
      });

      try {
        const resp = await fetch(`/api/products/${encodeURIComponent(targetId)}`, {
          method: 'PATCH',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify(fullPatch),
        });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const data = (await resp.json()) as { product?: Product };
        if (data.product) {
          setFirestoreProducts((prev) =>
            (prev || []).map((p) => (p.slug === product.slug ? data.product! : p))
          );
        }
        return true;
      } catch (err) {
        console.error('Product update error:', err);
        toast.error('Could not save changes. Please verify you are signed in.');
        void fetchProductsFromServer();
        return false;
      }
    },
    [ensureSignedIn, fetchProductsFromServer, getIdToken, previewCatalog]
  );

  const processUploadQueue = useCallback(async () => {
    if (isProcessingQueueRef.current) return;
    isProcessingQueueRef.current = true;
    try {
      while (uploadQueueRef.current.length > 0) {
        const next = uploadQueueRef.current.shift()!;
        activeUploadKeyRef.current = next.key;
        setActiveUploadKey(next.key);
        setQueuedUploadKeys(uploadQueueRef.current.map((item) => item.key));

        const remainingAfter = uploadQueueRef.current.length;
        const suffix = remainingAfter > 0 ? ` (${remainingAfter} more queued)` : '';
        const toastId = toast.loading(
          `Uploading #${next.post.index} (${next.cut.label}) to ${next.post.displayName}...${suffix}`
        );

        try {
          await uploadDraftMutation.mutateAsync({
            productDocId: next.productDocId,
            postId: next.post.id,
            account: next.post.account,
            driveFileId: next.cut.fileId,
            durationKey: next.cut.key,
          });
          clearBanner();
          toast.success(
            `Uploaded #${next.post.index} (${next.cut.label}) to ${next.post.displayName}'s drafts`,
            { id: toastId }
          );
          void fetchProductsFromServer();
        } catch (err) {
          const upErr = err as UploadDraftError;
          if (upErr.code === 'tiktok_not_connected') {
            toast.error(`Connect ${next.post.displayName}'s TikTok account first`, { id: toastId });
            uploadQueueRef.current = uploadQueueRef.current.filter(
              (item) => item.post.account !== next.post.account
            );
            setQueuedUploadKeys(uploadQueueRef.current.map((item) => item.key));
            void openTikTokModal();
          } else if (upErr.code === 'spam_risk_too_many_pending_share') {
            toast.error(upErr.message || 'TikTok draft inbox limit reached', { id: toastId });
            uploadQueueRef.current = uploadQueueRef.current.filter(
              (item) => item.post.account !== next.post.account
            );
            setQueuedUploadKeys(uploadQueueRef.current.map((item) => item.key));
            setBanner(upErr.message || 'TikTok draft inbox limit reached.', false);
          } else {
            toast.error(upErr.message || `Upload failed for #${next.post.index}`, { id: toastId });
            setBanner(upErr.message || 'Could not upload draft directly.', false);
          }
        } finally {
          activeUploadKeyRef.current = null;
          setActiveUploadKey(null);
        }

        if (uploadQueueRef.current.length > 0) {
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
      }
    } finally {
      isProcessingQueueRef.current = false;
      activeUploadKeyRef.current = null;
      setActiveUploadKey(null);
      setQueuedUploadKeys(uploadQueueRef.current.map((item) => item.key));
    }
  }, [clearBanner, fetchProductsFromServer, openTikTokModal, setBanner, uploadDraftMutation]);

  const enqueueBatchDraftUploads = useCallback(
    async (items: DraftUploadRequest[]): Promise<number> => {
      if (!items.length) return 0;
      const signedUser = await ensureSignedIn();
      if (!signedUser) return 0;

      const existingKeys = new Set<string>(uploadQueueRef.current.map((q) => q.key));
      if (activeUploadKeyRef.current) existingKeys.add(activeUploadKeyRef.current);

      let addedCount = 0;
      let missingFileCount = 0;

      for (const { product, post, selectedCut = null } of items) {
        const cuts = getPostDurations(post);
        const cut =
          selectedCut ||
          cuts.find((c) => c.key === 'normal') ||
          cuts[0] ||
          (post.driveFileId
            ? { key: 'normal' as const, label: 'Normal', fileId: post.driveFileId }
            : null);

        if (!cut || !cut.fileId) {
          missingFileCount += 1;
          continue;
        }

        const key = `${product.slug}::${post.id}`;
        if (existingKeys.has(key)) continue;

        existingKeys.add(key);
        uploadQueueRef.current.push({
          key,
          productDocId: product._docId || docIdFor(signedUser.uid, product.slug),
          product,
          post,
          cut,
        });
        addedCount += 1;
      }

      if (addedCount === 0) {
        if (missingFileCount > 0) {
          toast.error('No video file available for the selected item.');
        }
        return 0;
      }

      setQueuedUploadKeys(uploadQueueRef.current.map((item) => item.key));

      if (addedCount > 1) {
        toast.info(`Queued ${addedCount} videos to upload one-by-one`);
      } else if (isProcessingQueueRef.current) {
        const queuedPost = items[0]?.post;
        toast.info(
          queuedPost
            ? `Queued #${queuedPost.index} (${queuedPost.displayName}) — waiting for current upload`
            : 'Added to sequential upload queue'
        );
      }

      void processUploadQueue();
      return addedCount;
    },
    [ensureSignedIn, processUploadQueue]
  );

  const triggerDirectDraftUpload = useCallback(
    async (product: Product, post: PostItem, selectedCut: DurationCut | null = null) => {
      await enqueueBatchDraftUploads([{ product, post, selectedCut }]);
    },
    [enqueueBatchDraftUploads]
  );

  const clearUploadQueue = useCallback(() => {
    const cleared = uploadQueueRef.current.length;
    uploadQueueRef.current = [];
    setQueuedUploadKeys([]);
    if (cleared > 0) {
      toast.info(`Removed ${cleared} pending ${cleared === 1 ? 'upload' : 'uploads'} from queue`);
    }
  }, []);

  const products = isAllowed
    ? firestoreProducts && firestoreProducts.length > 0
      ? firestoreProducts
      : previewCatalog
    : [];

  const value = useMemo<StudioContextValue>(
    () => ({
      user,
      authReady,
      accessStatus,
      deniedEmail,
      userRole,
      products,
      editorSlugs,
      loadingCatalog: catalogQuery.isLoading,
      banner,
      clearBanner,
      setBanner,
      ensureSignedIn,
      signOutUser,
      getIdToken,
      updateProductFields,
      tiktokStatus: tiktokStatusQuery.data,
      tiktokModalOpen,
      setTikTokModalOpen,
      openTikTokModal,
      uploadingKeys,
      activeUploadKey,
      queuedUploadKeys,
      triggerDirectDraftUpload,
      enqueueBatchDraftUploads,
      clearUploadQueue,
    }),
    [
      accessStatus,
      activeUploadKey,
      authReady,
      banner,
      catalogQuery.isLoading,
      clearBanner,
      clearUploadQueue,
      deniedEmail,
      editorSlugs,
      enqueueBatchDraftUploads,
      ensureSignedIn,
      getIdToken,
      openTikTokModal,
      products,
      queuedUploadKeys,
      setBanner,
      signOutUser,
      tiktokModalOpen,
      tiktokStatusQuery.data,
      triggerDirectDraftUpload,
      updateProductFields,
      uploadingKeys,
      user,
      userRole,
    ]
  );

  return <StudioContext.Provider value={value}>{children}</StudioContext.Provider>;
}

export function useStudio() {
  const ctx = useContext(StudioContext);
  if (!ctx) throw new Error('useStudio must be used inside StudioProvider');
  return ctx;
}
