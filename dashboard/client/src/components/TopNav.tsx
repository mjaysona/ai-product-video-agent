import React from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { Clapperboard, ExternalLink, LayoutGrid, LogIn, LogOut, Sparkles, Wand2 } from 'lucide-react';
import { useStudio } from '@/context/StudioContext';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';

export function TopNav() {
  const { user, banner, ensureSignedIn, signOutUser, tiktokStatus, openTikTokModal } = useStudio();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  const isBoard = pathname === '/' || pathname === '';
  const isEditor = pathname.startsWith('/editor');
  const isAnimate = pathname.startsWith('/animate');

  const connectedCount = tiktokStatus?.connectedCount || 0;
  const totalAccounts = tiktokStatus?.totalAccounts || 3;
  const allReady = Boolean(tiktokStatus?.hasClientCredentials && connectedCount > 0);

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-2 sm:gap-3">
          {/* Brand + Route Nav */}
          <div className="flex items-center gap-2.5 sm:gap-5 min-w-0">
            <Link to="/" className="flex items-center gap-2.5 min-w-0 group">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-amber-400 to-orange-500 flex items-center justify-center text-zinc-950 font-bold text-xs shadow-sm shrink-0 group-hover:scale-105 transition-transform">
                CS
              </div>
              <div className="min-w-0 hidden sm:block">
                <h1 className="text-sm font-semibold tracking-tight text-zinc-100 truncate">
                  Creator Studio
                </h1>
                <p className="text-[10px] text-zinc-400 leading-none">
                  Board · Editor · Storyboard
                </p>
              </div>
            </Link>

            <nav className="inline-flex items-center p-1 rounded-xl bg-zinc-900/90 border border-zinc-800/90">
              <Link
                to="/"
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-lg text-xs font-semibold transition-colors',
                  isBoard
                    ? 'bg-amber-400 text-zinc-950 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-100'
                )}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Board</span>
              </Link>
              <Link
                to="/editor"
                search={{ product: undefined, video: undefined }}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-lg text-xs font-semibold transition-colors',
                  isEditor
                    ? 'bg-amber-400 text-zinc-950 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-100'
                )}
              >
                <Clapperboard className="w-3.5 h-3.5" />
                <span>Editor</span>
              </Link>
              <Link
                to="/animate"
                search={{ product: undefined, thumb: undefined }}
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-lg text-xs font-semibold transition-colors',
                  isAnimate
                    ? 'bg-amber-400 text-zinc-950 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-100'
                )}
              >
                <Wand2 className="w-3.5 h-3.5" />
                <span>Animate</span>
              </Link>
            </nav>
          </div>

          {/* Right Auth & TikTok Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {user ? (
              <>
                <Button
                  variant={allReady ? 'emerald' : 'outline'}
                  size="sm"
                  onClick={openTikTokModal}
                  className={cn(
                    !allReady &&
                      'border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200'
                  )}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span className="hidden xs:inline sm:inline">
                    {allReady ? `TikTok ${connectedCount}/${totalAccounts}` : 'Connect TikTok'}
                  </span>
                  <span className="sm:hidden xs:hidden">
                    {allReady ? `${connectedCount}/${totalAccounts}` : 'TikTok'}
                  </span>
                </Button>

                <span className="hidden lg:inline-block max-w-[155px] truncate text-xs text-zinc-400 px-1">
                  {user.email || user.displayName}
                </span>

                <Button variant="outline" size="sm" onClick={signOutUser}>
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Sign out</span>
                </Button>
              </>
            ) : (
              <Button variant="white" size="sm" onClick={ensureSignedIn}>
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign in</span>
              </Button>
            )}
          </div>
        </div>
      </header>

      {banner && (
        <div className="border-b border-amber-500/30 bg-amber-500/10 text-amber-200 text-xs">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2">
            <span>{banner.message}</span>
            {banner.showOpenBrowser && (
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline font-semibold text-amber-100"
              >
                <span>Open in Browser</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        </div>
      )}
    </>
  );
}
