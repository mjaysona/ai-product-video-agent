import React, { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, KeyRound, Link2, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { useStudio } from '@/context/StudioContext';
import { useConnectTikTokCodeMutation, useImportTikTokEnvMutation } from '@/lib/api';
import { cn } from '@/lib/utils';

function extractAuthCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('code=')) {
    try {
      const u = new URL(trimmed.startsWith('http') ? trimmed : `https://example.com/?${trimmed}`);
      const c = u.searchParams.get('code');
      if (c) return c.trim();
    } catch {
      const m = trimmed.match(/[?&]?code=([^&\s]+)/i);
      if (m) return decodeURIComponent(m[1]).trim();
    }
  }
  return trimmed;
}

export function TikTokConnectDialog() {
  const { tiktokModalOpen, setTikTokModalOpen, tiktokStatus, getIdToken, ensureSignedIn } =
    useStudio();

  const [envText, setEnvText] = useState('');
  const [slot, setSlot] = useState('1');
  const [authCode, setAuthCode] = useState('');

  const importMutation = useImportTikTokEnvMutation(getIdToken);
  const connectCodeMutation = useConnectTikTokCodeMutation(getIdToken);

  // Surface 1-tap TikTok OAuth callback results cleanly on return
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const connectedAcct = params.get('tiktok_connected');
    const connectedName = params.get('tiktok_name');
    const errMsg = params.get('tiktok_error');
    if (!connectedAcct && !errMsg) return;

    if (connectedAcct) {
      toast.success(
        `Connected Account ${connectedAcct}${connectedName ? ` (${connectedName})` : ''} to TikTok`
      );
    } else if (errMsg) {
      toast.error(`TikTok auth failed: ${errMsg}`);
    }
    params.delete('tiktok_connected');
    params.delete('tiktok_name');
    params.delete('tiktok_error');
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
  }, []);

  const openTikTokAuth = (accountId: string) => {
    setSlot(accountId);
    const signedUrl = tiktokStatus?.authorizeUrls?.[accountId];
    if (signedUrl) {
      window.location.href = signedUrl;
      return;
    }
    const base = tiktokStatus?.authorizeUrl;
    if (!base) {
      toast.error('TikTok App Key is not configured yet');
      return;
    }
    window.location.href = `${base}&state=account_${encodeURIComponent(accountId)}`;
  };

  const handleImport = async () => {
    const u = await ensureSignedIn();
    if (!u) return;
    if (!envText.trim()) {
      toast.error('Paste your TIKTOK_* lines first');
      return;
    }
    try {
      const data = await importMutation.mutateAsync(envText.trim());
      setEnvText('');
      toast.success(`Synced ${data.connectedCount}/${data.totalAccounts} TikTok accounts`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save credentials');
    }
  };

  const handleConnectCode = async () => {
    const u = await ensureSignedIn();
    if (!u) return;
    const cleaned = extractAuthCode(authCode);
    if (!cleaned) {
      toast.error('Paste an authorization code or redirect URL first');
      return;
    }
    try {
      await connectCodeMutation.mutateAsync({ account: slot, authCode: cleaned });
      setAuthCode('');
      toast.success(`Connected Account ${slot}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Code exchange failed');
    }
  };

  return (
    <Dialog open={tiktokModalOpen} onOpenChange={setTikTokModalOpen}>
      <DialogContent
        className="max-w-lg"
        title="TikTok Draft Accounts"
        subtitle="1-tap Authorize saves tokens automatically to PostgreSQL with auto-refresh."
      >
        <div className="p-4 space-y-4 overflow-y-auto text-xs">
          {/* Status Cards */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-300">Connected Accounts</span>
              <span
                className={cn(
                  'px-2 py-0.5 rounded-full text-[11px] font-semibold border',
                  tiktokStatus?.hasClientCredentials
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                )}
              >
                {!tiktokStatus
                  ? 'Checking...'
                  : tiktokStatus.hasClientCredentials
                  ? 'App Key Ready ✓'
                  : 'App Key Missing'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(tiktokStatus?.accounts || []).map((acc) => (
                <div
                  key={acc.account}
                  className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold text-zinc-100 truncate">
                      {acc.account}. {acc.displayName}
                    </span>
                    <span
                      className={cn(
                        'px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0',
                        acc.connected
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-zinc-800 text-zinc-400'
                      )}
                    >
                      {acc.connected ? 'Connected' : 'Not set'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    <p className="text-[10px] text-zinc-400 truncate">
                      {acc.connected
                        ? acc.hasRefreshToken
                          ? 'Auto-refresh ready'
                          : 'Access token only'
                        : 'Not authorized'}
                    </p>
                    {tiktokStatus?.authorizeUrl && (
                      <button
                        type="button"
                        onClick={() => openTikTokAuth(acc.account)}
                        className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-sky-400 hover:text-sky-300 shrink-0"
                      >
                        <span>{acc.connected ? 'Reconnect' : 'Authorize'}</span>
                        <ExternalLink className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Single Account OAuth Code */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <h4 className="font-semibold text-zinc-100 flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-sky-400" />
                  <span>1-Tap Authorize / Reconnect</span>
                </h4>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  Tap <strong>Reconnect</strong> above — TikTok redirects right back here and saves your tokens automatically. If you see <code className="text-zinc-300">non_sandbox_target</code>, tap <strong>Switch TikTok</strong> first to sign out of your browser&apos;s current TikTok session.
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <a
                  href="https://www.tiktok.com/logout"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-zinc-200 text-xs font-medium transition-colors"
                >
                  <LogOut className="w-3 h-3 text-amber-400" />
                  <span>Switch TikTok</span>
                </a>
                {tiktokStatus?.authorizeUrl && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => openTikTokAuth(slot)}
                    className="shrink-0"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>Authorize</span>
                  </Button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                value={slot}
                onChange={(e) => setSlot(e.target.value)}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 focus:outline-none focus:border-amber-400"
              >
                <option value="1">Account 1 (Armando)</option>
                <option value="2">Account 2 (Jayson)</option>
                <option value="3">Account 3 (Mary Jane)</option>
              </select>
              <input
                type="text"
                value={authCode}
                onChange={(e) => setAuthCode(e.target.value)}
                placeholder="Paste code or full redirect URL..."
                className="sm:col-span-2 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-400"
              />
            </div>
            <div className="flex justify-end">
              <Button
                variant="primary"
                size="sm"
                disabled={connectCodeMutation.isPending}
                onClick={handleConnectCode}
              >
                <span>{connectCodeMutation.isPending ? 'Connecting...' : 'Exchange & Connect'}</span>
              </Button>
            </div>
          </div>

          {/* Bulk .env Sync */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-2.5">
            <div>
              <h4 className="font-semibold text-zinc-100 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                <span>Quick Setup — Sync from .env</span>
              </h4>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                Paste your <code className="text-zinc-300">TIKTOK_*</code> lines (client key,
                secret, and account tokens). Values are stored privately and never shown back in the
                browser.
              </p>
            </div>
            <textarea
              rows={4}
              value={envText}
              onChange={(e) => setEnvText(e.target.value)}
              placeholder={`TIKTOK_CLIENT_KEY=...\nTIKTOK_CLIENT_SECRET=...\nTIKTOK_ACCESS_TOKEN_1=...\nTIKTOK_REFRESH_TOKEN_1=...`}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-400"
            />
            <div className="flex justify-end">
              <Button
                variant="secondary"
                size="sm"
                disabled={importMutation.isPending}
                onClick={handleImport}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{importMutation.isPending ? 'Saving...' : 'Save & Sync Accounts'}</span>
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
