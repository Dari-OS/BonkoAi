import * as React from 'react';
import { cn } from './cn';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly asChild?: boolean;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'bg-accent-primary text-accent-cta-fg border border-accent-primary hover:bg-accent-primary-hover active:opacity-95',
  secondary:
    'bg-surface-rail text-text-primary border border-border-control hover:bg-border-subtle/50 active:bg-border-subtle',
  outline:
    'bg-surface-card text-text-primary border border-border-control hover:bg-surface-rail active:bg-border-subtle',
  ghost:
    'bg-transparent text-text-primary border border-transparent hover:bg-surface-rail active:bg-border-subtle',
  danger:
    'bg-status-blocked-bg text-status-blocked-fg border border-status-blocked-fg/50 hover:bg-status-blocked-fg/10',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'min-h-11 md:min-h-8 px-3 py-1.5 text-sm gap-1.5 rounded-lg',
  md: 'min-h-11 md:min-h-10 px-4 py-2 text-sm gap-2 rounded-lg',
  lg: 'min-h-12 px-5 py-2.5 text-base gap-2 rounded-lg',
  icon: 'min-h-11 min-w-11 md:min-h-10 md:min-w-10 p-2 rounded-lg',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className,
    variant = 'secondary',
    size = 'md',
    type = 'button',
    asChild = false,
    children,
    ...props
  },
  ref,
) {
  const classes = cn(
    'inline-flex items-center justify-center font-medium transition-colors duration-150 select-none',
    'disabled:opacity-50 disabled:pointer-events-none',
    variantClasses[variant],
    sizeClasses[size],
    className,
  );

  if (asChild && React.isValidElement<{ className?: string }>(children)) {
    return React.cloneElement(children, {
      className: cn(classes, children.props.className),
    });
  }

  return (
    <button ref={ref} type={type} className={classes} {...props}>
      {children}
    </button>
  );
});
