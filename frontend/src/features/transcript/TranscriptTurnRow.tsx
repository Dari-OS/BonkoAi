import * as React from 'react';
import {
  ArrowClockwise,
  ChatText,
  Desktop,
  Microphone,
  Monitor,
  Pause,
  Robot,
  User,
} from '@phosphor-icons/react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useTranslation } from 'react-i18next';
import type { AppLocale } from '@/contracts/protocol';
import type { ToolCallBadge, TranscriptItem } from '@/contracts/transcript';
import { useTranscriptStore } from '@/stores/transcriptStore';
import { Badge, Button, cn } from '@/components/ui';
import { InterimVoiceGhostRow } from './InterimVoiceGhostRow';
import { ToolCallStatusRow, type SendTranscriptControlFn } from './ToolCallStatusRow';
import { VisualAttachmentLightbox } from './VisualAttachmentLightbox';

export interface TranscriptTurnRowProps {
  readonly itemId: string;
  readonly isConnected?: boolean;
  readonly retryDisabled?: boolean;
  readonly onRetryFailed?: (item: TranscriptItem) => void;
  readonly onSendControl?: SendTranscriptControlFn;
  readonly onUndoToolCall?: (
    toolCall: ToolCallBadge,
    mutationId: string,
    reverted: boolean,
  ) => void;
  readonly className?: string;
}

const REMARK_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  p: ({ node: _node, className, ...props }) => (
    <p className={cn('mb-2 last:mb-0 leading-relaxed de-compound-wrap', className)} {...props} />
  ),
  ul: ({ node: _node, className, ...props }) => (
    <ul className={cn('mb-2 list-disc pl-5 space-y-1 last:mb-0', className)} {...props} />
  ),
  ol: ({ node: _node, className, ...props }) => (
    <ol className={cn('mb-2 list-decimal pl-5 space-y-1 last:mb-0', className)} {...props} />
  ),
  li: ({ node: _node, className, ...props }) => (
    <li className={cn('leading-relaxed de-compound-wrap', className)} {...props} />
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
  blockquote: ({ node: _node, className, ...props }) => (
    <blockquote
      className={cn(
        'my-2 rounded-[8px] border border-border-subtle bg-surface-rail px-3 py-2 text-text-secondary de-compound-wrap',
        className,
      )}
      {...props}
    />
  ),
  code: ({ node: _node, className, children, ...props }) => {
    const isBlock = typeof className === 'string' && className.includes('language-');
    if (isBlock) {
      return (
        <code
          className={cn('font-mono text-xs leading-relaxed text-text-primary', className)}
          {...props}
        >
          {children}
        </code>
      );
    }
    return (
      <code
        className={cn(
          'rounded-[4px] border border-border-subtle bg-surface-rail px-1.5 py-0.5 font-mono text-[0.85em] text-text-primary',
          className,
        )}
        {...props}
      >
        {children}
      </code>
    );
  },
  pre: ({ node: _node, className, ...props }) => (
    <pre
      className={cn(
        'my-2 overflow-x-auto rounded-[8px] border border-border-subtle bg-surface-rail p-3 font-mono text-xs text-text-primary',
        className,
      )}
      {...props}
    />
  ),
  table: ({ node: _node, className, ...props }) => (
    <div className="my-2 overflow-x-auto rounded-[8px] border border-border-subtle">
      <table className={cn('w-full border-collapse text-left text-xs', className)} {...props} />
    </div>
  ),
  th: ({ node: _node, className, ...props }) => (
    <th
      className={cn(
        'border-b border-border-subtle bg-surface-rail px-3 py-2 font-semibold text-text-primary',
        className,
      )}
      {...props}
    />
  ),
  td: ({ node: _node, className, ...props }) => (
    <td
      className={cn('border-t border-border-subtle px-3 py-2 text-text-primary', className)}
      {...props}
    />
  ),
  h1: ({ node: _node, className, ...props }) => (
    <h3 className={cn('mb-1.5 mt-3 text-base font-semibold first:mt-0', className)} {...props} />
  ),
  h2: ({ node: _node, className, ...props }) => (
    <h4 className={cn('mb-1.5 mt-3 text-sm font-semibold first:mt-0', className)} {...props} />
  ),
  h3: ({ node: _node, className, ...props }) => (
    <h5 className={cn('mb-1 mt-2 text-sm font-semibold first:mt-0', className)} {...props} />
  ),
};

function RoleIcon({ role }: { readonly role: TranscriptItem['role'] }) {
  switch (role) {
    case 'user':
      return <User size={15} weight="bold" aria-hidden="true" />;
    case 'assistant':
      return <Robot size={15} weight="bold" aria-hidden="true" />;
    case 'system':
      return <Desktop size={15} weight="regular" aria-hidden="true" />;
  }
}

function ModalityIcon({ modality }: { readonly modality: TranscriptItem['modality'] }) {
  switch (modality) {
    case 'text':
      return <ChatText size={12} weight="regular" aria-hidden="true" />;
    case 'voice':
      return <Microphone size={12} weight="regular" aria-hidden="true" />;
    case 'multimodal':
      return <Monitor size={12} weight="regular" aria-hidden="true" />;
  }
}

export const TranscriptTurnRow = React.memo(function TranscriptTurnRow({
  itemId,
  isConnected = false,
  retryDisabled = false,
  onRetryFailed,
  onSendControl,
  onUndoToolCall,
  className,
}: TranscriptTurnRowProps) {
  const { t, i18n } = useTranslation(['workspace', 'common']);
  const item = useTranscriptStore((state) => state.itemsById[itemId]);

  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';

  if (!item) {
    return null;
  }

  if (item.status === 'interim') {
    return (
      <div data-testid={`transcript-item-${item.itemId}`} className={cn('w-full', className)}>
        <InterimVoiceGhostRow item={item} />
      </div>
    );
  }

  const roleLabel =
    item.role === 'user'
      ? t('workspace:transcript.roleUser')
      : item.role === 'assistant'
        ? t('workspace:transcript.roleAssistant')
        : t('workspace:transcript.roleSystem');

  const modalityLabel =
    item.modality === 'voice'
      ? t('workspace:transcript.modalityVoice')
      : item.modality === 'multimodal'
        ? t('workspace:transcript.modalityMultimodal')
        : t('workspace:transcript.modalityText');

  const formattedTime = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(item.timestampMs));

  const containerSurfaceClass =
    item.status === 'failed'
      ? 'ml-auto max-w-[min(100%,64ch)] rounded-2xl border border-status-blocked-fg/45 bg-status-blocked-bg px-4 py-3 text-status-blocked-fg'
      : item.role === 'user'
        ? 'ml-auto max-w-[min(100%,64ch)] rounded-2xl border border-border-subtle/85 bg-surface-rail px-4 py-3 text-text-primary'
        : item.role === 'system'
          ? 'mx-auto max-w-[min(100%,66ch)] rounded-xl border border-border-subtle bg-surface-rail/60 px-3.5 py-2.5 text-text-secondary'
          : 'mr-auto max-w-[min(100%,70ch)] border border-transparent bg-transparent px-1 py-2 text-text-primary';

  const statusBadge =
    item.status === 'optimistic'
      ? { variant: 'neutral' as const, label: t('workspace:transcript.statusOptimistic') }
      : item.status === 'streaming'
        ? { variant: 'accent' as const, label: t('workspace:transcript.statusStreaming') }
        : item.status === 'interrupted'
          ? { variant: 'async' as const, label: t('workspace:transcript.statusInterrupted') }
          : item.status === 'failed'
            ? { variant: 'blocked' as const, label: t('workspace:transcript.statusFailed') }
            : null;

  return (
    <article
      data-testid={`transcript-item-${item.itemId}`}
      aria-label={`${roleLabel} (${modalityLabel})`}
      className={cn('w-full', containerSurfaceClass, className)}
    >
      <header className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={cn(
            'inline-flex items-center gap-1.5 font-semibold',
            item.status === 'failed' ? 'text-status-blocked-fg' : 'text-text-primary',
          )}
        >
          <RoleIcon role={item.role} />
          <span>{roleLabel}</span>
        </span>

        <Badge variant="neutral" data-testid={`transcript-modality-${item.itemId}`}>
          <ModalityIcon modality={item.modality} />
          <span>{modalityLabel}</span>
        </Badge>

        {statusBadge ? <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge> : null}

        <time
          dateTime={new Date(item.timestampMs).toISOString()}
          className={cn(
            'ml-auto font-mono text-[11px] tabular-nums',
            item.status === 'failed' ? 'text-status-blocked-fg' : 'text-text-secondary',
          )}
        >
          {formattedTime}
        </time>
      </header>

      {item.text.length > 0 ? (
        <div
          className={cn(
            'mt-2 max-w-[70ch] text-sm leading-relaxed de-compound-wrap',
            item.status === 'failed' ? 'text-status-blocked-fg' : 'text-text-primary',
          )}
        >
          <Markdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
            {item.text}
          </Markdown>
        </div>
      ) : null}

      {item.status === 'interrupted' ? (
        <div className="mt-2">
          <span
            data-testid={`transcript-interrupted-${item.itemId}`}
            className="inline-flex items-center gap-1.5 rounded-[6px] border border-status-async-wait-fg/35 bg-status-async-wait-bg px-2 py-0.5 text-xs font-medium text-status-async-wait-fg"
          >
            <Pause size={12} weight="bold" aria-hidden="true" />
            <span>{t('workspace:transcript.interruptedMarker')}</span>
          </span>
        </div>
      ) : null}

      {item.attachments.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {item.attachments.map((attachment) => (
            <VisualAttachmentLightbox key={attachment.attachmentId} attachment={attachment} />
          ))}
        </div>
      ) : null}

      {item.toolCalls.length > 0 ? (
        <div className="mt-3 flex flex-col gap-1.5">
          {item.toolCalls.map((toolCall) => (
            <ToolCallStatusRow
              key={toolCall.toolCallId}
              toolCall={toolCall}
              isConnected={isConnected}
              onSendControl={onSendControl}
              onUndo={onUndoToolCall}
            />
          ))}
        </div>
      ) : null}

      {item.status === 'failed' ? (
        <div className="mt-3 flex justify-end">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={retryDisabled}
            data-testid={`transcript-retry-${item.itemId}`}
            onClick={() => onRetryFailed?.(item)}
          >
            <ArrowClockwise size={14} weight="bold" aria-hidden="true" />
            <span>{t('workspace:transcript.retrySend')}</span>
          </Button>
        </div>
      ) : null}
    </article>
  );
});
