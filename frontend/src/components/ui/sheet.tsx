import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { cn } from './cn';

export const Sheet = DialogPrimitive.Root;
export const SheetTrigger = DialogPrimitive.Trigger;
export const SheetClose = DialogPrimitive.Close;
export const SheetPortal = DialogPrimitive.Portal;

export type SheetSide = 'left' | 'right' | 'top' | 'bottom';

const sideClasses: Record<SheetSide, string> = {
  left: 'inset-y-0 left-0 h-dvh w-[min(92vw,420px)] border-r',
  right: 'inset-y-0 right-0 h-dvh w-[min(92vw,440px)] border-l',
  top: 'inset-x-0 top-0 max-h-[85dvh] border-b',
  bottom: 'inset-x-0 bottom-0 max-h-[85dvh] border-t',
};

export interface SheetContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  readonly side?: SheetSide;
  readonly closeLabel?: string;
}

export const SheetContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  SheetContentProps
>(function SheetContent({ side = 'right', closeLabel, className, children, ...props }, ref) {
  const { t } = useTranslation('common');
  const resolvedCloseLabel = closeLabel ?? t('actions.close');

  return (
    <SheetPortal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-text-primary/45 transition-opacity duration-150" />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          'fixed z-50 flex flex-col border-border-subtle bg-surface-card p-5 text-text-primary',
          'overflow-y-auto transition-transform duration-200',
          sideClasses[side],
          className,
        )}
        {...props}
      >
        {children}
        <DialogPrimitive.Close
          aria-label={resolvedCloseLabel}
          className="absolute right-3 top-3 inline-flex min-h-11 min-w-11 md:min-h-9 md:min-w-9 items-center justify-center rounded-lg text-text-secondary transition-colors duration-150 hover:bg-surface-rail hover:text-text-primary"
        >
          <X size={18} weight="bold" aria-hidden="true" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </SheetPortal>
  );
});

export function SheetHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-1 pr-10 text-left', className)} {...props} />;
}

export const SheetTitle = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(function SheetTitle({ className, ...props }, ref) {
  return (
    <DialogPrimitive.Title
      ref={ref}
      className={cn('text-lg font-semibold leading-snug text-text-primary', className)}
      {...props}
    />
  );
});

export const SheetDescription = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(function SheetDescription({ className, ...props }, ref) {
  return (
    <DialogPrimitive.Description
      ref={ref}
      className={cn('text-sm leading-relaxed text-text-secondary', className)}
      {...props}
    />
  );
});
