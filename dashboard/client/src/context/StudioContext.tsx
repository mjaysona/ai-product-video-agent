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
import {
  collection,
  doc,
  getFirestore,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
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
  const dbRef = useRef<Firestore | null>(null);
  const appRef = useRef<FirebaseApp | null>(null);
  const previewCatalogRef = useRef<Product[]>(previewCatalog);
  previewCatalogRef.current = previewCatalog;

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

  // Initialize Firebase once & verify signed-in user against allowed_users
  useEffect(() => {
    let active = true;
    let unsubAuth: (() => void) | null = null;

    fetchFirebaseConfig()
      .then((cfg) => {
        if (!active) return;
        const app = initializeApp(cfg);
        const auth = getAuth(app);
        const db = getFirestore(app, cfg.firestoreDatabaseId);
        appRef.current = app;
        authRef.current = auth;
        dbRef.current = db;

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

  // Subscribe to owner-scoped Firestore products ONLY when allowlisted & catalog is loaded
  useEffect(() => {
    if (!user || !isAllowed || !dbRef.current || previewCatalog.length === 0) return;
    const db = dbRef.current;
    const q = query(collection(db, 'products'), where('ownerId', '==', user.uid));
    let seededOnce = false;

    const unsub = onSnapshot(
      q,
      async (snapshot) => {
        const docs: Product[] = snapshot.docs.map((d) => {
          const data = d.data() as Omit<Product, '_docId'>;
          return {
            ...data,
            slug: data.slug || d.id,
            posts: data.posts || [],
            thumbnails: data.thumbnails || [],
            _docId: d.id,
          };
        });

        if (!seededOnce) {
          seededOnce = true;
          const existingSlugs = new Set(docs.map((d) => d.slug));
          const missing = previewCatalogRef.current.filter((item) => !existingSlugs.has(item.slug));
          for (const item of missing) {
            const targetId = docIdFor(user.uid, item.slug);
            try {
              await setDoc(doc(db, 'products', targetId), {
                ownerId: user.uid,
                slug: item.slug,
                name: item.name,
                language: item.language || 'Taglish',
                videoFolderId: item.videoFolderId || '',
                thumbFolderId: item.thumbFolderId || '',
                used: Boolean(item.used),
                posts: item.posts || [],
                thumbnails: item.thumbnails || [],
                updatedAt: new Date().toISOString(),
              });
            } catch (err) {
              console.error('Firestore seed error:', err);
            }
          }
        }

        if (docs.length > 0) {
          const orderMap = new Map(previewCatalogRef.current.map((c, idx) => [c.slug, idx]));
          docs.sort((a, b) => {
            const ia = orderMap.has(a.slug) ? (orderMap.get(a.slug) ?? 999) : 999;
            const ib = orderMap.has(b.slug) ? (orderMap.get(b.slug) ?? 999) : 999;
            return ia - ib || a.name.localeCompare(b.name);
          });
          setFirestoreProducts(docs);
        }
      },
      (err) => {
        console.error('Firestore listener error:', err);
        setBanner('Could not sync changes. Please make sure you are signed in and try again.', false);
      }
    );

    return () => unsub();
  }, [user, isAllowed, previewCatalog.length, setBanner]);

  const updateProductFields = useCallback(
    async (product: Product, patch: Partial<Product>): Promise<boolean> => {
      const signedUser = await ensureSignedIn();
      if (!signedUser || !dbRef.current) return false;
      const db = dbRef.current;
      const targetId = product._docId || docIdFor(signedUser.uid, product.slug);
      const fullPatch = {
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      try {
        if (product._docId) {
          await updateDoc(doc(db, 'products', targetId), fullPatch);
        } else {
          await setDoc(doc(db, 'products', targetId), {
            ownerId: signedUser.uid,
            slug: product.slug,
            name: product.name,
            language: product.language || 'Taglish',
            videoFolderId: product.videoFolderId || '',
            thumbFolderId: product.thumbFolderId || '',
            used: Boolean(product.used),
            posts: product.posts || [],
            thumbnails: product.thumbnails || [],
            ...fullPatch,
          });
        }
        return true;
      } catch (err) {
        console.error('Firestore update error:', err);
        toast.error('Could not save changes. Please verify you are signed in.');
        return false;
      }
    },
    [ensureSignedIn]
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
    [clearBanner, ensureSignedIn, openTikTokModal, setBanner, uploadDraftMutation]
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
