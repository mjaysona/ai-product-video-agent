import React from 'react';
import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
} from '@tanstack/react-router';
import { AlertTriangle, Lock, LogIn, LogOut, RefreshCw, ShieldAlert, Loader2 } from 'lucide-react';
import { TopNav } from '@/components/TopNav';
import { TikTokConnectDialog } from '@/components/TikTokConnectDialog';
import { Button } from '@/components/ui/Button';
import { useStudio } from '@/context/StudioContext';
import { BoardPage } from '@/pages/BoardPage';
import { DraftsPage } from '@/pages/DraftsPage';
import { EditorPage } from '@/pages/EditorPage';
import { AnimatePage } from '@/pages/AnimatePage';

export interface BoardSearch {
  product?: string;
  tab?: 'captions' | 'thumbnails';
  account?: string;
}

export interface EditorSearch {
  product?: string;
  video?: string;
}

export interface AnimateSearch {
  product?: string;
  thumb?: string;
}

function RootLayout() {
  const { accessStatus, deniedEmail, ensureSignedIn, signOutUser, banner } = useStudio();
  const isEditor = useRouterState({
    select: (s) => s.location.pathname.startsWith('/editor'),
  });

  const lockViewport = isEditor || accessStatus !== 'allowed';

  React.useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    if (lockViewport) {
      html.style.overflow = 'hidden';
      html.style.overscrollBehavior = 'none';
      body.style.overflow = 'hidden';
      body.style.overscrollBehavior = 'none';
    } else {
      html.style.overflow = '';
      html.style.overscrollBehavior = '';
      body.style.overflow = '';
      body.style.overscrollBehavior = '';
    }
    return () => {
      html.style.overflow = '';
      html.style.overscrollBehavior = '';
      body.style.overflow = '';
      body.style.overscrollBehavior = '';
    };
  }, [lockViewport]);

  if (accessStatus === 'loading') {
    return (
      <div className="fixed inset-0 h-[100dvh] w-full overflow-hidden overscroll-none bg-zinc-950 text-zinc-100 flex flex-col items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-zinc-400">
          <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
          <p className="text-sm font-medium">Checking workspace access...</p>
        </div>
      </div>
    );
  }

  if (accessStatus === 'unauthenticated') {
    return (
      <div className="fixed inset-0 h-[100dvh] w-full overflow-hidden overscroll-none bg-zinc-950 text-zinc-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/90 p-7 shadow-2xl space-y-5 text-center">
          <div className="mx-auto w-12 h-12 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
            <Lock className="w-6 h-6 text-emerald-400" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
              Creator Studio Board
            </h1>
            <p className="text-sm text-zinc-400">
              This workspace is private. Sign in with an authorized Google account to continue.
            </p>
          </div>
          {banner?.message ? (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 text-left">
              {banner.message}
            </div>
          ) : null}
          <Button
            variant="primary"
            className="w-full justify-center py-2.5 text-sm font-medium gap-2"
            onClick={() => void ensureSignedIn()}
          >
            <LogIn className="w-4 h-4" />
            Sign in with Google
          </Button>
        </div>
      </div>
    );
  }

  if (accessStatus === 'quota_exceeded') {
    return (
      <div className="fixed inset-0 h-[100dvh] w-full overflow-hidden overscroll-none bg-zinc-950 text-zinc-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-amber-500/35 bg-zinc-900/90 p-7 shadow-2xl space-y-5 text-center">
          <div className="mx-auto w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
            <AlertTriangle className="w-6 h-6 text-amber-400" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
              Daily Free Database Quota Reached
            </h1>
            <p className="text-sm text-zinc-300 leading-relaxed">
              Your account{' '}
              {deniedEmail ? <span className="text-zinc-100 font-medium">{deniedEmail}</span> : 'is'}{' '}
              still has access — nothing was revoked. The free-tier Firestore database hit its daily
              read limit, which resets daily at midnight Pacific Time.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <Button
              variant="primary"
              className="flex-1 justify-center gap-2"
              onClick={() => window.location.reload()}
            >
              <RefreshCw className="w-4 h-4" />
              Retry
            </Button>
            <Button
              variant="secondary"
              className="flex-1 justify-center gap-2"
              onClick={() => void signOutUser()}
            >
              <LogOut className="w-4 h-4" />
              Sign out
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (accessStatus === 'denied') {
    return (
      <div className="fixed inset-0 h-[100dvh] w-full overflow-hidden overscroll-none bg-zinc-950 text-zinc-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-red-500/30 bg-zinc-900/90 p-7 shadow-2xl space-y-5 text-center">
          <div className="mx-auto w-12 h-12 rounded-xl bg-red-500/15 border border-red-500/30 flex items-center justify-center">
            <ShieldAlert className="w-6 h-6 text-red-400" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
              No Permission to Access This Page
            </h1>
            <p className="text-sm text-zinc-400">
              {deniedEmail ? (
                <>
                  The account <span className="text-zinc-200 font-medium">{deniedEmail}</span> is not on
                  the allowlist for this workspace.
                </>
              ) : (
                'Your Google account is not on the allowlist for this workspace.'
              )}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <Button
              variant="secondary"
              className="flex-1 justify-center gap-2"
              onClick={() => void signOutUser()}
            >
              <LogOut className="w-4 h-4" />
              Sign out / Switch account
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={
        isEditor
          ? 'fixed inset-0 w-full h-[100dvh] overflow-hidden overscroll-none bg-zinc-950 text-zinc-100 flex flex-col'
          : 'min-h-screen bg-zinc-950 text-zinc-100 flex flex-col'
      }
    >
      <TopNav />
      <div
        className={
          isEditor
            ? 'flex-1 min-h-0 flex flex-col overflow-hidden'
            : 'flex-1 pb-10'
        }
      >
        <Outlet />
      </div>
      <TikTokConnectDialog />
    </div>
  );
}

const rootRoute = createRootRoute({
  component: RootLayout,
});

const boardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: (search: Record<string, unknown>): BoardSearch => ({
    product: typeof search.product === 'string' && search.product ? search.product : undefined,
    tab: search.tab === 'thumbnails' ? 'thumbnails' : search.tab === 'captions' ? 'captions' : undefined,
    account: typeof search.account === 'string' && search.account ? search.account : undefined,
  }),
  component: BoardPage,
});

const draftsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/drafts',
  component: DraftsPage,
});

const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/editor',
  validateSearch: (search: Record<string, unknown>): EditorSearch => ({
    product: typeof search.product === 'string' && search.product ? search.product : undefined,
    video: typeof search.video === 'string' && search.video ? search.video : undefined,
  }),
  component: EditorPage,
});

const animateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/animate',
  validateSearch: (search: Record<string, unknown>): AnimateSearch => ({
    product: typeof search.product === 'string' && search.product ? search.product : undefined,
    thumb: typeof search.thumb === 'string' && search.thumb ? search.thumb : undefined,
  }),
  component: AnimatePage,
});

const routeTree = rootRoute.addChildren([boardRoute, draftsRoute, editorRoute, animateRoute]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
