import React, { useState } from 'react';
import { CheckCircle2, KeyRound, Link2 } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { useStudio } from '@/context/StudioContext';
import { useConnectTikTokCodeMutation, useImportTikTokEnvMutation } from '@/lib/api';
import { cn } from '@/lib/utils';

export function TikTokConnectDialog() {
  const { tiktokModalOpen, setTikTokModalOpen, tiktokStatus, getIdToken, ensureSignedIn } =
    useStudio();

  const [envText, setEnvText] = useState('');
  const [slot, setSlot] = useState('1');
  const [authCode, setAuthCode] = useState('');

  const importMutation = useImportTikTokEnvMutation(getIdToken);
  const connectCodeMutation = useConnectTikTokCodeMutation(getIdToken);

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
    if (!authCode.trim()) {
      toast.error('Paste an authorization code first');
      return;
    }
    try {
      await connectCodeMutation.mutateAsync({ account: slot, authCode: authCode.trim() });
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
        subtitle="Connect once for 1-tap Upload to Draft with automatic token refresh."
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
                  className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-2.5 space-y-1"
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
                  <p className="text-[10px] text-zinc-400">
                    {acc.connected
                      ? acc.hasRefreshToken
                        ? 'Auto-refresh ready'
                        : 'Access token only'
                      : 'Paste tokens below'}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* Bulk .env Sync */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 space-y-2.5">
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
                variant="primary"
                size="sm"
                disabled={importMutation.isPending}
                onClick={handleImport}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{importMutation.isPending ? 'Saving...' : 'Save & Sync Accounts'}</span>
              </Button>
            </div>
          </div>

          {/* Single Account OAuth Code */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-2.5">
            <div>
              <h4 className="font-semibold text-zinc-100 flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-sky-400" />
                <span>Reconnect Single Account (OAuth Code)</span>
              </h4>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                Use this anytime you re-authorize one TikTok account.
              </p>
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
                placeholder="Paste authorization code..."
                className="sm:col-span-2 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-400"
              />
            </div>
            <div className="flex justify-end">
              <Button
                variant="secondary"
                size="sm"
                disabled={connectCodeMutation.isPending}
                onClick={handleConnectCode}
              >
                <span>{connectCodeMutation.isPending ? 'Connecting...' : 'Exchange & Connect'}</span>
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
