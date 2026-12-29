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
  triggerDirectDraftUpload: (
    product: Product,
    post: PostItem,
    selectedCut?: DurationCut | null
  ) => Promise<void>;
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
  const [uploadingKeys, setUploadingKeys] = useState<Set<string>>(() => new Set());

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

  const triggerDirectDraftUpload = useCallback(
    async (product: Product, post: PostItem, selectedCut: DurationCut | null = null) => {
      const signedUser = await ensureSignedIn();
      if (!signedUser) return;
      const cuts = getPostDurations(post);
      const cut =
        selectedCut ||
        cuts.find((c) => c.key === 'normal') ||
        cuts[0] ||
        (post.driveFileId ? { key: 'normal' as const, label: 'Normal', fileId: post.driveFileId } : null);

      if (!cut || !cut.fileId) {
        toast.error('No video file available for this item.');
        return;
      }

      const key = `${product.slug}::${post.id}`;
      setUploadingKeys((prev) => {
        if (prev.has(key)) return prev;
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      const toastId = toast.loading(`Uploading #${post.index} (${cut.label}) to ${post.displayName}...`);

      try {
        const productDocId = product._docId || docIdFor(signedUser.uid, product.slug);
        await uploadDraftMutation.mutateAsync({
          productDocId,
          postId: post.id,
          account: post.account,
          driveFileId: cut.fileId,
          durationKey: cut.key,
        });
        clearBanner();
        toast.success(`Uploaded #${post.index} (${cut.label}) to ${post.displayName}'s drafts`, {
          id: toastId,
        });
        void fetchProductsFromServer();
      } catch (err) {
        const upErr = err as UploadDraftError;
        if (upErr.code === 'tiktok_not_connected') {
          toast.error('Connect your TikTok accounts first', { id: toastId });
          await openTikTokModal();
        } else {
          toast.error(upErr.message || 'Upload failed', { id: toastId });
          setBanner(upErr.message || 'Could not upload draft directly.', false);
        }
      } finally {
        setUploadingKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [clearBanner, ensureSignedIn, fetchProductsFromServer, openTikTokModal, setBanner, uploadDraftMutation]
  );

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
      triggerDirectDraftUpload,
    }),
    [
      accessStatus,
      authReady,
      banner,
      catalogQuery.isLoading,
      clearBanner,
      deniedEmail,
      editorSlugs,
      ensureSignedIn,
      getIdToken,
      openTikTokModal,
      products,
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
