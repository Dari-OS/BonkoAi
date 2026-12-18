import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '@/components/ui';

const REMARK_PLUGINS = [remarkGfm];

const COMPONENTS: Components = {
  p: ({ node: _node, className, ...props }) => (
    <p className={cn('my-2.5 first:mt-0 last:mb-0 de-compound-wrap', className)} {...props} />
  ),
  ul: ({ node: _node, className, ...props }) => (
    <ul className={cn('my-2.5 list-disc space-y-1 pl-5 marker:text-text-secondary', className)} {...props} />
  ),
  ol: ({ node: _node, className, ...props }) => (
    <ol className={cn('my-2.5 list-decimal space-y-1.5 pl-5 marker:text-text-secondary', className)} {...props} />
  ),
  li: ({ node: _node, className, ...props }) => (
    <li className={cn('pl-0.5 de-compound-wrap', className)} {...props} />
  ),
  h1: ({ node: _node, className, ...props }) => (
    <h3 className={cn('mb-2 mt-4 text-base font-semibold first:mt-0', className)} {...props} />
  ),
  h2: ({ node: _node, className, ...props }) => (
    <h3 className={cn('mb-2 mt-4 text-base font-semibold first:mt-0', className)} {...props} />
  ),
  h3: ({ node: _node, className, ...props }) => (
    <h4 className={cn('mb-1.5 mt-3 font-semibold first:mt-0', className)} {...props} />
  ),
  strong: ({ node: _node, className, ...props }) => (
    <strong className={cn('font-semibold text-text-primary', className)} {...props} />
  ),
  code: ({ node: _node, className, ...props }) => (
    <code
      className={cn('rounded bg-surface-rail px-1 py-0.5 font-mono text-[0.85em]', className)}
      {...props}
    />
  ),
  table: ({ node: _node, className, ...props }) => (
    <div className="my-3 overflow-x-auto">
      <table className={cn('w-full border-collapse text-sm', className)} {...props} />
    </div>
  ),
  th: ({ node: _node, className, ...props }) => (
    <th
      className={cn('border-b border-border-subtle px-2 py-1.5 text-left font-semibold', className)}
      {...props}
    />
  ),
  td: ({ node: _node, className, ...props }) => (
    <td className={cn('border-b border-border-subtle/70 px-2 py-1.5 align-top', className)} {...props} />
  ),
  a: ({ node: _node, className, ...props }) => (
    <a
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        'font-medium text-accent-primary underline underline-offset-2 hover:text-accent-primary-hover',
        className,
      )}
      {...props}
    />
  ),
};

export function AdvisorMarkdown({ children }: { readonly children: string }) {
  return (
    <Markdown remarkPlugins={REMARK_PLUGINS} components={COMPONENTS}>
      {children}
    </Markdown>
  );
}

export function AdvisorAvatar({ className }: { readonly className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-lg bg-accent-primary text-[13px] font-semibold text-accent-cta-fg',
        className,
      )}
    >
      B
    </span>
  );
}
