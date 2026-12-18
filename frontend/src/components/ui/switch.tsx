import * as React from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from './cn';

export type SwitchProps = React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>;

export const Switch = React.forwardRef<
  React.ComponentRef<typeof SwitchPrimitive.Root>,
  SwitchProps
>(function Switch({ className, ...props }, ref) {
  return (
    <SwitchPrimitive.Root
      ref={ref}
      className={cn(
        'peer inline-flex h-7 w-12 shrink-0 items-center rounded-full border border-border-control p-0.5 transition-colors duration-150',
        'data-[state=checked]:border-accent-primary data-[state=checked]:bg-accent-primary data-[state=unchecked]:bg-surface-rail',
        'disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'pointer-events-none block h-5 w-5 rounded-full transition-transform duration-150',
          'data-[state=checked]:translate-x-5 data-[state=checked]:bg-accent-cta-fg',
          'data-[state=unchecked]:translate-x-0 data-[state=unchecked]:bg-text-primary',
        )}
      />
    </SwitchPrimitive.Root>
  );
});
