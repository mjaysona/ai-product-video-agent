import React from 'react';
import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
} from '@tanstack/react-router';
import { TopNav } from '@/components/TopNav';
import { TikTokConnectDialog } from '@/components/TikTokConnectDialog';
import { BoardPage } from '@/pages/BoardPage';
import { EditorPage } from '@/pages/EditorPage';

export interface BoardSearch {
  product?: string;
  tab?: 'captions' | 'thumbnails';
}

export interface EditorSearch {
  product?: string;
  video?: string;
}

function RootLayout() {
  const isEditor = useRouterState({
    select: (s) => s.location.pathname.startsWith('/editor'),
  });

  React.useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    if (isEditor) {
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
  }, [isEditor]);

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
  }),
  component: BoardPage,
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

const routeTree = rootRoute.addChildren([boardRoute, editorRoute]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
