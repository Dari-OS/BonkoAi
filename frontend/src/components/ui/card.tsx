import * as React from 'react';
import { cn } from './cn';

export type CardSurface = 'default' | 'rail';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  readonly surface?: CardSurface;
}

/** 10px archival sheet surface; declares elevation via border without nested clutter. */
export const Card = React.forwardRef<HTMLDivElement, CardProps>(function Card(
  { className, surface = 'default', ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      className={cn(
        'rounded-[10px] border border-border-subtle text-text-primary',
        surface === 'rail' ? 'bg-surface-rail' : 'bg-surface-card',
        className,
      )}
      {...props}
    />
  );
});

export const CardHeader = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(function CardHeader({ className, ...props }, ref) {
  return <div ref={ref} className={cn('flex flex-col gap-1 p-4 pb-2', className)} {...props} />;
});

export const CardTitle = React.forwardRef<
  HTMLHeadingElement,
  React.HTMLAttributes<HTMLHeadingElement>
>(function CardTitle({ className, ...props }, ref) {
  return (
    <h3
      ref={ref}
      className={cn('text-base font-semibold leading-snug text-text-primary', className)}
      {...props}
    />
  );
});

export const CardDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(function CardDescription({ className, ...props }, ref) {
  return (
    <p
      ref={ref}
      className={cn('text-sm leading-relaxed text-text-secondary', className)}
      {...props}
    />
  );
});

export const CardContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(function CardContent({ className, ...props }, ref) {
  return <div ref={ref} className={cn('p-4 pt-2', className)} {...props} />;
});

export const CardFooter = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(function CardFooter({ className, ...props }, ref) {
  return (
    <div
      ref={ref}
      className={cn('flex items-center gap-2 px-4 pb-4 pt-1', className)}
      {...props}
    />
  );
});
