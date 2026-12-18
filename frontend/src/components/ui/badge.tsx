import * as React from 'react';
import { cn } from './cn';

export type BadgeVariant = 'neutral' | 'allowed' | 'async' | 'blocked' | 'accent';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  readonly variant?: BadgeVariant;
}

const badgeVariants: Record<BadgeVariant, string> = {
  neutral: 'bg-surface-rail text-text-secondary border-border-subtle',
  allowed: 'bg-status-allowed-bg text-status-allowed-fg border-status-allowed-fg/35',
  async: 'bg-status-async-wait-bg text-status-async-wait-fg border-status-async-wait-fg/35',
  blocked: 'bg-status-blocked-bg text-status-blocked-fg border-status-blocked-fg/35',
  accent: 'bg-surface-card text-accent-primary border-accent-primary/40',
};

/** Rectangular 6px status stamp matching the Austrian dossier design grammar. */
export function Badge({ className, variant = 'neutral', ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-[6px] border px-2 py-0.5 text-xs font-medium leading-tight',
        badgeVariants[variant],
        className,
      )}
      {...props}
    />
  );
}
