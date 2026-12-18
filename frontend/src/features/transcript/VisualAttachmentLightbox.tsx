import * as React from 'react';
import { Camera, FileText, MagnifyingGlassPlus, Monitor } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { VisualAttachmentRef } from '@/contracts/transcript';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  cn,
} from '@/components/ui';
import { formatDate } from '@/i18n';
import type { AppLocale } from '@/contracts/protocol';

export interface VisualAttachmentLightboxProps {
  readonly attachment: VisualAttachmentRef;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly triggerClassName?: string;
}

function SourceIcon({
  source,
  size = 16,
}: {
  readonly source: VisualAttachmentRef['source'];
  readonly size?: number;
}) {
  switch (source) {
    case 'camera':
      return <Camera size={size} weight="regular" aria-hidden="true" />;
    case 'screen':
      return <Monitor size={size} weight="regular" aria-hidden="true" />;
    case 'document':
      return <FileText size={size} weight="regular" aria-hidden="true" />;
  }
}

export function VisualAttachmentLightbox({
  attachment,
  open,
  onOpenChange,
  triggerClassName,
}: VisualAttachmentLightboxProps) {
  const { t, i18n } = useTranslation(['workspace', 'video', 'common']);
  const [internalOpen, setInternalOpen] = React.useState(false);

  const isControlled = open !== undefined;
  const resolvedOpen = isControlled ? open : internalOpen;

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) {
        setInternalOpen(nextOpen);
      }
      onOpenChange?.(nextOpen);
    },
    [isControlled, onOpenChange],
  );

  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';

  const sourceLabel = React.useMemo(() => {
    switch (attachment.source) {
      case 'camera':
        return t('video:modes.camera');
      case 'screen':
        return t('video:stage.screenPreviewAlt');
      case 'document':
        return t('video:stage.title');
    }
  }, [attachment.source, t]);

  const summaryLabel = t('workspace:transcript.attachmentLabel', {
    source: sourceLabel,
    width: attachment.width,
    height: attachment.height,
  });

  const capturedTimeLabel = React.useMemo(() => {
    const formattedDate = formatDate(attachment.capturedAtMs, locale, 'short');
    const formattedTime = new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(attachment.capturedAtMs));
    return formattedDate ? `${formattedDate} ${formattedTime}` : formattedTime;
  }, [attachment.capturedAtMs, locale]);

  const dialogTitleText = attachment.frameSeq !== undefined
    ? `${sourceLabel} #${attachment.frameSeq}`
    : sourceLabel;

  const altText = attachment.caption ? `${sourceLabel}: ${attachment.caption}` : summaryLabel;

  return (
    <Dialog open={resolvedOpen} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <button
          type="button"
          data-testid={`attachment-thumb-${attachment.attachmentId}`}
          aria-label={altText}
          className={cn(
            'group inline-flex min-h-11 items-center gap-2.5 rounded-[8px] border border-border-subtle bg-surface-rail p-1.5 pr-3 text-left text-xs text-text-primary transition-colors duration-150 hover:border-border-control hover:bg-surface-card',
            triggerClassName,
          )}
        >
          {attachment.thumbnailUrl ? (
            <img
              src={attachment.thumbnailUrl}
              alt={altText}
              width={attachment.width}
              height={attachment.height}
              className="aspect-video w-24 shrink-0 rounded-[6px] border border-border-subtle object-cover"
            />
          ) : (
            <span className="inline-flex aspect-video w-20 shrink-0 items-center justify-center rounded-[6px] border border-border-subtle bg-surface-card text-accent-primary">
              <SourceIcon source={attachment.source} size={20} />
            </span>
          )}
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate font-medium text-text-primary de-compound-wrap">
              {attachment.caption ?? sourceLabel}
            </span>
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-text-secondary">
              <MagnifyingGlassPlus size={12} weight="bold" aria-hidden="true" />
              <span>
                {attachment.width}x{attachment.height}
              </span>
              {attachment.frameSeq !== undefined ? <span>#{attachment.frameSeq}</span> : null}
            </span>
          </span>
        </button>
      </DialogTrigger>

      <DialogContent
        data-testid={`attachment-lightbox-${attachment.attachmentId}`}
        className="max-w-3xl"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SourceIcon source={attachment.source} size={20} />
            <span>{dialogTitleText}</span>
          </DialogTitle>
          <DialogDescription className="de-compound-wrap">
            {attachment.caption ?? summaryLabel}
          </DialogDescription>
        </DialogHeader>

        <div className="mt-4 flex flex-col gap-3">
          {attachment.thumbnailUrl ? (
            <div className="overflow-hidden rounded-[10px] border border-border-subtle bg-surface-rail">
              <img
                src={attachment.thumbnailUrl}
                alt={altText}
                width={attachment.width}
                height={attachment.height}
                className="aspect-video max-h-[65dvh] w-full object-contain"
              />
            </div>
          ) : (
            <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-[10px] border border-border-subtle bg-surface-rail p-6 text-center text-text-secondary">
              <SourceIcon source={attachment.source} size={32} />
              <p className="text-sm font-medium text-text-primary de-compound-wrap">
                {attachment.caption ?? sourceLabel}
              </p>
              <p className="font-mono text-xs tabular-nums text-text-secondary">
                {summaryLabel}
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
            <span className="font-mono tabular-nums">{summaryLabel}</span>
            <span className="font-mono tabular-nums">{capturedTimeLabel}</span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
