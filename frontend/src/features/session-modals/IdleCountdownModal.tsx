import { ArrowsClockwise, Clock, SignOut, WarningCircle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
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

export interface IdleCountdownModalProps {
  readonly open: boolean;
  readonly secondsRemaining: number;
  readonly isExtending?: boolean;
  readonly extendError?: string | null;
  readonly onExtendSession: () => void;
  readonly onEndSession: () => void;
}

export function IdleCountdownModal({
  open,
  secondsRemaining,
  isExtending = false,
  extendError = null,
  onExtendSession,
  onEndSession,
}: IdleCountdownModalProps) {
  const { t } = useTranslation(['modals', 'errors', 'common']);
  const safeSeconds = Math.max(0, Math.ceil(secondsRemaining));

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isExtending) {
          onExtendSession();
        }
      }}
    >
      <DialogContent
        data-testid="idle-countdown-modal"
        showCloseButton={false}
        onPointerDownOutside={(event) => {
          event.preventDefault();
        }}
      >
        <DialogHeader className="pr-0">
          <div className="flex items-start gap-3">
            <span
              className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-status-async-wait-fg/40 bg-status-async-wait-bg text-status-async-wait-fg"
              aria-hidden="true"
            >
              <Clock size={20} weight="bold" />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <DialogTitle className="de-compound-wrap">
                {t('modals:idleWarning.title')}
              </DialogTitle>
              <DialogDescription className="de-compound-wrap">
                {t('modals:idleWarning.description', { seconds: safeSeconds })}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="mt-4 space-y-3">
          <div className="flex items-center justify-between rounded-[10px] border border-status-async-wait-fg/40 bg-status-async-wait-bg px-4 py-3 text-status-async-wait-fg">
            <span className="inline-flex items-center gap-2 text-sm font-medium de-compound-wrap">
              <Clock size={16} weight="bold" aria-hidden="true" />
              {t('common:connection.connected')}
            </span>
            <span
              className="font-mono text-2xl font-semibold tabular-nums"
              data-testid="idle-countdown-seconds"
            >
              {t('common:time.seconds', { count: safeSeconds })}
            </span>
          </div>

          {extendError ? (
            <Alert variant="blocked" role="alert" data-testid="idle-extend-error">
              <WarningCircle
                size={18}
                weight="bold"
                className="mt-0.5 shrink-0"
                aria-hidden="true"
              />
              <AlertDescription className="de-compound-wrap">
                {t('errors:connection.UNKNOWN_TRANSPORT_ERROR.recovery')}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            variant="danger"
            onClick={onEndSession}
            disabled={isExtending}
            data-testid="idle-end-btn"
          >
            <SignOut size={16} weight="bold" aria-hidden="true" />
            {t('modals:idleWarning.endNow')}
          </Button>
          <Button
            variant="primary"
            onClick={onExtendSession}
            disabled={isExtending}
            data-testid="idle-extend-btn"
          >
            <ArrowsClockwise size={16} weight="bold" aria-hidden="true" />
            {isExtending ? t('common:states.loading') : t('modals:idleWarning.extendSession')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
