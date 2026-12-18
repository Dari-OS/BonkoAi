import * as React from 'react';
import { cn } from './cn';

export type AlertVariant = 'neutral' | 'allowed' | 'async' | 'blocked' | 'accent';

export interface AlertProps extends React.HTMLAttributes<HTMLDivElement> {
  readonly variant?: AlertVariant;
}

const alertVariants: Record<AlertVariant, string> = {
  neutral: 'bg-surface-rail text-text-primary border-border-control/45',
  allowed: 'bg-status-allowed-bg text-status-allowed-fg border-status-allowed-fg/40',
  async: 'bg-status-async-wait-bg text-status-async-wait-fg border-status-async-wait-fg/40',
  blocked: 'bg-status-blocked-bg text-status-blocked-fg border-status-blocked-fg/45',
  accent: 'bg-surface-card text-text-primary border-accent-primary/50',
};

/** Full-border tinted alert without decorative left vertical stripes. */
export const Alert = React.forwardRef<HTMLDivElement, AlertProps>(function Alert(
  { className, variant = 'neutral', role = 'status', ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      role={role}
      className={cn(
        'flex items-start gap-3 rounded-[10px] border px-3.5 py-3 text-sm leading-relaxed',
        alertVariants[variant],
        className,
      )}
      {...props}
    />
  );
});

export const AlertTitle = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(function AlertTitle({ className, ...props }, ref) {
  return <p ref={ref} className={cn('font-semibold leading-snug', className)} {...props} />;
});

export const AlertDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(function AlertDescription({ className, ...props }, ref) {
  return <p ref={ref} className={cn('text-sm leading-relaxed', className)} {...props} />;
});
