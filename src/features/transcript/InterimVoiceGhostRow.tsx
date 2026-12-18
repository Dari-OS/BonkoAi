import { Microphone } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { TranscriptItem } from '@/contracts/transcript';
import { Badge, cn } from '@/components/ui';

export interface InterimVoiceGhostRowProps {
  readonly item?: TranscriptItem;
  readonly text?: string;
  readonly sttConfidence?: number;
  readonly className?: string;
}

export function InterimVoiceGhostRow({
  item,
  text,
  sttConfidence,
  className,
}: InterimVoiceGhostRowProps) {
  const { t } = useTranslation(['workspace']);
  const displayText = item?.text ?? text ?? '';
  const confidence = item?.sttConfidence ?? sttConfidence;

  return (
    <div
      data-testid="interim-voice-ghost"
      aria-live="off"
      className={cn(
        'ml-auto max-w-[min(100%,62ch)] rounded-[10px] border border-dashed border-border-control bg-surface-rail px-4 py-3 text-text-secondary',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Microphone
          size={14}
          weight="regular"
          className="shrink-0 text-accent-primary"
          aria-hidden="true"
        />
        <span className="font-medium text-text-secondary">
          {t('workspace:transcript.interimLabel')}
        </span>
        <Badge variant="neutral">{t('workspace:transcript.statusInterim')}</Badge>
        {confidence !== undefined ? (
          <span className="ml-auto font-mono text-[11px] tabular-nums text-text-secondary">
            {Math.round(confidence * 100)}%
          </span>
        ) : null}
      </div>

      <p className="mt-1.5 max-w-[70ch] text-sm italic leading-relaxed text-text-secondary de-compound-wrap">
        {displayText}
      </p>
    </div>
  );
}
