import React, { useMemo, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Film, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Product } from '@/types/studio';

interface ProductComboboxProps {
  products: Product[];
  selectedSlug: string;
  onSelect: (slug: string) => void;
  editorSlugs?: Set<string>;
  showEditorBadge?: boolean;
  hideUsed?: boolean;
  compact?: boolean;
  placeholder?: string;
}

export function ProductCombobox({
  products,
  selectedSlug,
  onSelect,
  editorSlugs,
  showEditorBadge = false,
  hideUsed = false,
  compact = false,
  placeholder = 'Select a product...',
}: ProductComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = useMemo(
    () => products.find((p) => p.slug === selectedSlug) || null,
    [products, selectedSlug]
  );

  const filtered = useMemo(() => {
    const base = hideUsed ? products.filter((p) => !p.used) : products;
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter((p) => p.name.toLowerCase().includes(q));
  }, [hideUsed, products, query]);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-expanded={open}
          className={cn(
            'flex items-center justify-between gap-2.5 text-left transition-colors border border-zinc-800 bg-zinc-900/90 hover:border-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70',
            compact
              ? 'h-9 px-3 rounded-xl min-w-[190px] sm:min-w-[230px] max-w-full'
              : 'w-full px-4 py-3 rounded-2xl'
          )}
        >
          <div className="min-w-0 flex items-center gap-2">
            <span
              className={cn(
                'font-semibold text-zinc-100 truncate',
                compact ? 'text-xs' : 'text-sm sm:text-base'
              )}
            >
              {selected ? selected.name : placeholder}
            </span>
            {selected?.used && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                Used ✓
              </span>
            )}
            {showEditorBadge && selected && editorSlugs?.has(selected.slug) && (
              <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-400/15 text-amber-300 border border-amber-400/30 shrink-0">
                <Film className="w-2.5 h-2.5" />
                Ready
              </span>
            )}
          </div>
          <ChevronDown
            className={cn(
              'w-4 h-4 text-zinc-400 shrink-0 transition-transform duration-150',
              open && 'rotate-180'
            )}
          />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          style={{ width: compact ? 'min(340px, calc(100vw - 1.5rem))' : 'var(--radix-popover-trigger-width)' }}
          className="z-50 rounded-2xl border border-zinc-700/90 bg-zinc-950 shadow-2xl overflow-hidden focus:outline-none"
        >
          <div className="p-2.5 border-b border-zinc-800 bg-zinc-900/60">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search products..."
                autoFocus
                className="w-full rounded-xl border border-zinc-700/90 bg-zinc-950 pl-8 pr-3 py-2 text-xs sm:text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-amber-400"
              />
            </div>
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-zinc-800/70">
            {filtered.length === 0 ? (
              <div className="text-xs text-zinc-500 p-4 text-center">
                {query.trim()
                  ? `No products matching "${query.trim()}".`
                  : 'All products are marked as used.'}
              </div>
            ) : (
              filtered.map((p) => {
                const isActive = p.slug === selectedSlug;
                const postedCount = (p.posts || []).filter((x) => x.posted).length;
                const usedThumbs = (p.thumbnails || []).filter((x) => x.used).length;
                const hasEditor = editorSlugs?.has(p.slug);

                return (
                  <button
                    key={p.slug}
                    type="button"
                    onClick={() => {
                      onSelect(p.slug);
                      setOpen(false);
                      setQuery('');
                    }}
                    className={cn(
                      'w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors',
                      isActive ? 'bg-amber-400/12 text-zinc-100' : 'hover:bg-zinc-900 text-zinc-200'
                    )}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                        <span
                          className={cn(
                            'text-xs sm:text-sm font-semibold truncate',
                            p.used && 'line-through text-zinc-400'
                          )}
                        >
                          {p.name}
                        </span>
                        {p.used && (
                          <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                            Used ✓
                          </span>
                        )}
                        {showEditorBadge && hasEditor && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-400/15 text-amber-300 border border-amber-400/30 shrink-0">
                            <Film className="w-2.5 h-2.5" />
                            Editor
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-zinc-400">
                        {postedCount}/{p.posts.length} posted · {usedThumbs}/{p.thumbnails.length} thumbs
                      </p>
                    </div>

                    <Check
                      className={cn(
                        'w-4 h-4 shrink-0',
                        isActive ? 'text-amber-400' : 'text-transparent'
                      )}
                    />
                  </button>
                );
              })
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
