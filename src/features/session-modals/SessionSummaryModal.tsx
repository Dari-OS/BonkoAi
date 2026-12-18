import { CalendarPlus, CheckCircle, Info, Play } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { buildIcsCalendar, type StatutoryDeadline } from '@/domain/einzelunternehmen';
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui';

export type SessionSummaryReason =
  | 'user_ended'
  | 'idle_timeout'
  | 'max_duration'
  | 'server_shutdown';

export interface SessionSummaryModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly reason?: SessionSummaryReason;
  readonly completedStepsCount: number;
  readonly totalStepsCount: number;
  readonly asyncWaitCount: number;
  readonly blockedWaitCount?: number;
  readonly transcriptMessageCount: number;
  readonly activeDeadlines?: readonly StatutoryDeadline[];
  readonly onStartNewSession: () => void;
  readonly onExportPlan?: () => void;
}

function getReasonKey(reason: SessionSummaryReason) {
  switch (reason) {
    case 'idle_timeout':
      return 'modals:sessionEnded.reasonIdleTimeout' as const;
    case 'max_duration':
      return 'modals:sessionEnded.reasonMaxDuration' as const;
    case 'server_shutdown':
      return 'modals:sessionEnded.reasonServerShutdown' as const;
    case 'user_ended':
      return 'modals:sessionEnded.reasonUserEnded' as const;
  }
}

function triggerIcsDownload(
  deadlines: readonly StatutoryDeadline[],
  summaryLabels: Readonly<Partial<Record<StatutoryDeadline['id'], string>>>,
): void {
  const icsContent = buildIcsCalendar(deadlines, summaryLabels);
  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'bonko-einzelunternehmen-fristen.ics';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function SessionSummaryModal({
  open,
  onOpenChange,
  reason = 'user_ended',
  completedStepsCount,
  totalStepsCount,
  asyncWaitCount,
  blockedWaitCount = 0,
  transcriptMessageCount,
  activeDeadlines = [],
  onStartNewSession,
  onExportPlan,
}: SessionSummaryModalProps) {
  const { t } = useTranslation(['modals', 'errors', 'common', 'workflow', 'workspace']);

  const canExportPlan = Boolean(onExportPlan) || activeDeadlines.length > 0;

  const handleExportPlan = () => {
    if (onExportPlan) {
      onExportPlan();
      return;
    }
    if (activeDeadlines.length > 0) {
      triggerIcsDownload(activeDeadlines, {
        svs_1m: t('workflow:deadlines.svs1m'),
        finanzamt_verf24_1m: t('workflow:deadlines.finanzamtVerf241m'),
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="session-summary-modal"
        closeLabel={t('common:actions.close')}
      >
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span
              className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-status-allowed-fg/35 bg-status-allowed-bg text-status-allowed-fg"
              aria-hidden="true"
            >
              <CheckCircle size={20} weight="bold" />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <DialogTitle className="de-compound-wrap">
                {t('modals:sessionEnded.title')}
              </DialogTitle>
              <DialogDescription className="de-compound-wrap">
                {t(getReasonKey(reason))}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="mt-4 space-y-3">
          <dl className="divide-y divide-border-subtle border-y border-border-subtle text-sm">
            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-text-secondary de-compound-wrap">
                {t('workflow:tracker.title')}
              </dt>
              <dd
                className="font-mono font-medium tabular-nums text-text-primary"
                data-testid="summary-completed-count"
              >
                {t('workflow:tracker.phaseProgress', {
                  completed: completedStepsCount,
                  total: totalStepsCount,
                })}
              </dd>
            </div>

            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-text-secondary de-compound-wrap">
                {t('workflow:statuses.async_waiting')}
              </dt>
              <dd
                className="font-mono font-medium tabular-nums text-text-primary"
                data-testid="summary-async-wait-count"
              >
                {asyncWaitCount > 0
                  ? t('workflow:tracker.pendingAuthoritiesTitle', { count: asyncWaitCount })
                  : t('workflow:tracker.pendingAuthoritiesEmpty')}
              </dd>
            </div>

            {blockedWaitCount > 0 ? (
              <div className="flex items-center justify-between gap-4 py-2.5">
                <dt className="text-text-secondary de-compound-wrap">
                  {t('workflow:statuses.blocked_waiting')}
                </dt>
                <dd
                  className="font-mono font-medium tabular-nums text-status-blocked-fg"
                  data-testid="summary-blocked-wait-count"
                >
                  {blockedWaitCount}
                </dd>
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-text-secondary de-compound-wrap">
                {t('workspace:transcript.feedAria')}
              </dt>
              <dd
                className="font-mono font-medium tabular-nums text-text-primary"
                data-testid="summary-transcript-count"
              >
                {transcriptMessageCount}
              </dd>
            </div>
          </dl>

          <Alert variant="neutral" role="note">
            <Info
              size={18}
              weight="bold"
              className="mt-0.5 shrink-0 text-accent-primary"
              aria-hidden="true"
            />
            <AlertDescription className="de-compound-wrap">
              {t('errors:connection.SESSION_EXPIRED.recovery')}
            </AlertDescription>
          </Alert>
        </div>

        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            data-testid="summary-close-btn"
          >
            {t('common:actions.close')}
          </Button>
          {canExportPlan ? (
            <Button
              variant="outline"
              onClick={handleExportPlan}
              data-testid="summary-export-ics-btn"
            >
              <CalendarPlus size={16} weight="bold" aria-hidden="true" />
              {t('modals:sessionEnded.exportPlan')}
            </Button>
          ) : null}
          <Button
            variant="primary"
            onClick={onStartNewSession}
            data-testid="summary-new-session-btn"
          >
            <Play size={16} weight="bold" aria-hidden="true" />
            {t('modals:sessionEnded.startNewSession')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
