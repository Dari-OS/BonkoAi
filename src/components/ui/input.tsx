import * as React from 'react';
import { cn } from './cn';

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>;

export const Input = React.forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, type = 'text', ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      type={type}
      className={cn(
        'flex min-h-11 md:min-h-10 w-full rounded-lg border border-border-control bg-surface-card px-3 py-2 text-sm text-text-primary',
        'placeholder:text-text-secondary/80 transition-colors duration-150',
        'disabled:opacity-50 aria-[invalid=true]:border-status-blocked-fg',
        className,
      )}
      {...props}
    />
  );
});

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>;

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, ...props },
  ref,
) {
  return (
    <textarea
      ref={ref}
      className={cn(
        'flex min-h-11 w-full rounded-lg border border-border-control bg-surface-card px-3 py-2 text-sm text-text-primary',
        'placeholder:text-text-secondary/80 transition-colors duration-150',
        'disabled:opacity-50 aria-[invalid=true]:border-status-blocked-fg',
        className,
      )}
      {...props}
    />
  );
});
