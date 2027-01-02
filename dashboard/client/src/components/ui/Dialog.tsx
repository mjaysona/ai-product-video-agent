import React, { useEffect, useRef } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

let dialogHistorySeq = 0;

export function Dialog({
  open,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  const pushedIdRef = useRef<string | null>(null);
  const closedByPopstateRef = useRef(false);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;

    const dialogId = `studio-dialog-${++dialogHistorySeq}`;
    pushedIdRef.current = dialogId;
    closedByPopstateRef.current = false;

    const prevState =
      window.history.state && typeof window.history.state === 'object'
        ? window.history.state
        : {};
    window.history.pushState({ ...prevState, __studioDialogId: dialogId }, '', window.location.href);

    const handlePopState = () => {
      if (pushedIdRef.current === dialogId && window.history.state?.__studioDialogId !== dialogId) {
        closedByPopstateRef.current = true;
        pushedIdRef.current = null;
        onOpenChangeRef.current?.(false);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (
        !closedByPopstateRef.current &&
        pushedIdRef.current === dialogId &&
        window.history.state?.__studioDialogId === dialogId
      ) {
        pushedIdRef.current = null;
        window.history.back();
      } else {
        pushedIdRef.current = null;
      }
    };
  }, [open]);

  return <DialogPrimitive.Root open={open} onOpenChange={onOpenChange} {...props} />;
}

export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export function DialogContent({
  className,
  children,
  title,
  subtitle,
  hideHeader = false,
}: {
  className?: string;
  children: React.ReactNode;
  title?: string;
  subtitle?: string;
  hideHeader?: boolean;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out" />
      <DialogPrimitive.Content
        aria-describedby={undefined}
        className={cn(
          'fixed left-1/2 top-1/2 z-50 w-[calc(100vw-1rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl overflow-hidden flex flex-col max-h-[94dvh] focus:outline-none',
          className
        )}
      >
        {!hideHeader && (
          <div className="px-4 py-3 border-b border-zinc-800/90 flex items-center justify-between gap-2 shrink-0 bg-zinc-950">
            <div className="min-w-0">
              <DialogPrimitive.Title className="text-xs sm:text-sm font-semibold text-zinc-100 truncate">
                {title}
              </DialogPrimitive.Title>
              {subtitle && (
                <p className="text-[11px] text-zinc-400 truncate mt-0.5">{subtitle}</p>
              )}
            </div>
            <DialogPrimitive.Close
              aria-label="Close"
              className="w-7 h-7 rounded-lg bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 hover:text-zinc-100 flex items-center justify-center shrink-0 transition-colors"
            >
              <X className="w-4 h-4" />
            </DialogPrimitive.Close>
          </div>
        )}
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
