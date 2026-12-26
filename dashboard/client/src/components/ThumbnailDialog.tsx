import React from 'react';
import { CheckCircle2, Download } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { useStudio } from '@/context/StudioContext';
import type { Product, ThumbnailItem } from '@/types/studio';

interface ThumbnailDialogProps {
  product: Product | null;
  thumb: ThumbnailItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ThumbnailDialog({
  product,
  thumb,
  open,
  onOpenChange,
}: ThumbnailDialogProps) {
  const { updateProductFields } = useStudio();

  if (!product || !thumb) return null;

  const toggleUsed = async () => {
    const nextThumbs = (product.thumbnails || []).map((t) =>
      t.id === thumb.id ? { ...t, used: !t.used } : t
    );
    const saved = await updateProductFields(product, { thumbnails: nextThumbs });
    if (saved) {
      onOpenChange(false);
      toast.success(thumb.used ? 'Thumbnail unmarked' : 'Thumbnail marked as used');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`#${thumb.index} · ${thumb.filename}`}
        subtitle={`${product.name} · Account ${thumb.account} (${thumb.displayName})`}
      >
        <div className="flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden p-2">
          <img
            src={thumb.imageUrl}
            alt={thumb.filename}
            className="max-h-[72dvh] w-auto max-w-full rounded-lg object-contain"
          />
        </div>
        <div className="px-3.5 py-2.5 border-t border-zinc-800 flex items-center justify-between gap-2 shrink-0 bg-zinc-950">
          <Button variant="outline" size="sm" onClick={toggleUsed}>
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{thumb.used ? 'Marked Used (Undo)' : 'Mark Used'}</span>
          </Button>
          <a
            href={`${thumb.downloadUrl}?download=1`}
            download={thumb.filename}
            className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-amber-400 text-zinc-950 text-xs font-semibold hover:bg-amber-300 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download JPG</span>
          </a>
        </div>
      </DialogContent>
    </Dialog>
  );
}
