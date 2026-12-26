import React from 'react';
import { cn } from '@/lib/utils';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'outline'
  | 'emerald'
  | 'sky'
  | 'danger'
  | 'white';

export type ButtonSize = 'xs' | 'sm' | 'md' | 'icon';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary: 'bg-amber-400 text-zinc-950 hover:bg-amber-300 font-semibold shadow-sm',
  secondary: 'bg-zinc-800 text-zinc-100 hover:bg-zinc-700 border border-zinc-700/80 font-medium',
  outline: 'bg-zinc-950 text-zinc-200 hover:bg-zinc-800/90 border border-zinc-700/90 font-medium',
  ghost: 'bg-transparent text-zinc-300 hover:bg-zinc-800/80 hover:text-zinc-100 font-medium',
  emerald:
    'bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25 border border-emerald-500/40 font-semibold',
  sky: 'bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 border border-sky-500/40 font-semibold',
  danger:
    'bg-rose-500/15 text-rose-200 hover:bg-rose-500/25 border border-rose-500/40 font-medium',
  white: 'bg-white text-zinc-950 hover:bg-zinc-200 font-semibold shadow-sm',
};

const sizeClasses: Record<ButtonSize, string> = {
  xs: 'h-7 px-2.5 text-[11px] rounded-lg gap-1',
  sm: 'h-8 px-3 text-xs rounded-lg gap-1.5',
  md: 'h-9 px-3.5 text-xs rounded-xl gap-2',
  icon: 'h-8 w-8 rounded-lg',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'secondary', size = 'sm', type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex items-center justify-center whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 disabled:pointer-events-none disabled:opacity-45',
        variantClasses[variant],
        sizeClasses[size],
        className
      )}
      {...props}
    />
  )
);
Button.displayName = 'Button';
