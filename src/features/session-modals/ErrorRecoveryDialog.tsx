import {
  ArrowCounterClockwise,
  ArrowsClockwise,
  ChatCircleText,
  Play,
  WarningCircle,
  WifiSlash,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { ConnectionErrorCode } from '@/adapters/interfaces';
import type { ApiErrorCode } from '@/contracts';
import type { ErrorsI18nKey } from '@/i18n';
import type { CategorizedConnectionError } from '@/machines';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui';

export interface ErrorRecoveryDialogProps {
  readonly open: boolean;
  readonly error: CategorizedConnectionError | null;
  readonly canContinueTextOnly?: boolean;
  readonly onRetry: () => void;
  readonly onContinueTextOnly: () => void;
  readonly onReset: () => void;
}

interface ErrorCopyKeys {
  readonly titleKey: ErrorsI18nKey;
  readonly descriptionKey: ErrorsI18nKey;
  readonly recoveryKey: ErrorsI18nKey;
}

function resolveApiErrorCopy(apiErrorCode: string | undefined): ErrorCopyKeys | null {
  switch (apiErrorCode as ApiErrorCode | undefined) {
    case 'UNAUTHORIZED':
      return {
        titleKey: 'api.UNAUTHORIZED.title',
        descriptionKey: 'api.UNAUTHORIZED.description',
        recoveryKey: 'api.UNAUTHORIZED.recovery',
      };
    case 'TOKEN_EXPIRED':
      return {
        titleKey: 'api.TOKEN_EXPIRED.title',
        descriptionKey: 'api.TOKEN_EXPIRED.description',
        recoveryKey: 'api.TOKEN_EXPIRED.recovery',
      };
    case 'SESSION_NOT_FOUND':
      return {
        titleKey: 'api.SESSION_NOT_FOUND.title',
        descriptionKey: 'api.SESSION_NOT_FOUND.description',
        recoveryKey: 'api.SESSION_NOT_FOUND.recovery',
      };
    case 'SESSION_EXPIRED':
      return {
        titleKey: 'api.SESSION_EXPIRED.title',
        descriptionKey: 'api.SESSION_EXPIRED.description',
        recoveryKey: 'api.SESSION_EXPIRED.recovery',
      };
    case 'RATE_LIMITED':
      return {
        titleKey: 'api.RATE_LIMITED.title',
        descriptionKey: 'api.RATE_LIMITED.description',
        recoveryKey: 'api.RATE_LIMITED.recovery',
      };
    case 'CAPABILITY_UNAVAILABLE':
      return {
        titleKey: 'api.CAPABILITY_UNAVAILABLE.title',
        descriptionKey: 'api.CAPABILITY_UNAVAILABLE.description',
        recoveryKey: 'api.CAPABILITY_UNAVAILABLE.recovery',
      };
    case 'INVALID_REQUEST':
      return {
        titleKey: 'api.INVALID_REQUEST.title',
        descriptionKey: 'api.INVALID_REQUEST.description',
        recoveryKey: 'api.INVALID_REQUEST.recovery',
      };
    case 'INTERNAL_ERROR':
      return {
        titleKey: 'api.INTERNAL_ERROR.title',
        descriptionKey: 'api.INTERNAL_ERROR.description',
        recoveryKey: 'api.INTERNAL_ERROR.recovery',
      };
    default:
      return null;
  }
}

export function resolveErrorCopyKeys(
  code: ConnectionErrorCode = 'UNKNOWN_TRANSPORT_ERROR',
  apiErrorCode?: string,
): ErrorCopyKeys {
  if (code === 'TOKEN_FETCH_FAILED') {
    const apiKeys = resolveApiErrorCopy(apiErrorCode);
    if (apiKeys) {
      return apiKeys;
    }
  }

  switch (code) {
    case 'PERMISSION_DENIED':
      return {
        titleKey: 'connection.PERMISSION_DENIED.title',
        descriptionKey: 'connection.PERMISSION_DENIED.description',
        recoveryKey: 'connection.PERMISSION_DENIED.recovery',
      };
    case 'PERMISSION_DISMISSED':
      return {
        titleKey: 'connection.PERMISSION_DISMISSED.title',
        descriptionKey: 'connection.PERMISSION_DISMISSED.description',
        recoveryKey: 'connection.PERMISSION_DISMISSED.recovery',
      };
    case 'PERMISSION_BLOCKED_BY_SYSTEM':
      return {
        titleKey: 'connection.PERMISSION_BLOCKED_BY_SYSTEM.title',
        descriptionKey: 'connection.PERMISSION_BLOCKED_BY_SYSTEM.description',
        recoveryKey: 'connection.PERMISSION_BLOCKED_BY_SYSTEM.recovery',
      };
    case 'DEVICE_NOT_FOUND':
      return {
        titleKey: 'connection.DEVICE_NOT_FOUND.title',
        descriptionKey: 'connection.DEVICE_NOT_FOUND.description',
        recoveryKey: 'connection.DEVICE_NOT_FOUND.recovery',
      };
    case 'DEVICE_IN_USE':
      return {
        titleKey: 'connection.DEVICE_IN_USE.title',
        descriptionKey: 'connection.DEVICE_IN_USE.description',
        recoveryKey: 'connection.DEVICE_IN_USE.recovery',
      };
    case 'TOKEN_EXPIRED':
      return {
        titleKey: 'connection.TOKEN_EXPIRED.title',
        descriptionKey: 'connection.TOKEN_EXPIRED.description',
        recoveryKey: 'connection.TOKEN_EXPIRED.recovery',
      };
    case 'TOKEN_FETCH_FAILED':
      return {
        titleKey: 'connection.TOKEN_FETCH_FAILED.title',
        descriptionKey: 'connection.TOKEN_FETCH_FAILED.description',
        recoveryKey: 'connection.TOKEN_FETCH_FAILED.recovery',
      };
    case 'NETWORK_OFFLINE':
      return {
        titleKey: 'connection.NETWORK_OFFLINE.title',
        descriptionKey: 'connection.NETWORK_OFFLINE.description',
        recoveryKey: 'connection.NETWORK_OFFLINE.recovery',
      };
    case 'WEBSOCKET_CLOSED':
      return {
        titleKey: 'connection.WEBSOCKET_CLOSED.title',
        descriptionKey: 'connection.WEBSOCKET_CLOSED.description',
        recoveryKey: 'connection.WEBSOCKET_CLOSED.recovery',
      };
    case 'ICE_CONNECTION_FAILED':
      return {
        titleKey: 'connection.ICE_CONNECTION_FAILED.title',
        descriptionKey: 'connection.ICE_CONNECTION_FAILED.description',
        recoveryKey: 'connection.ICE_CONNECTION_FAILED.recovery',
      };
    case 'ROOM_CONNECTION_TIMEOUT':
      return {
        titleKey: 'connection.ROOM_CONNECTION_TIMEOUT.title',
        descriptionKey: 'connection.ROOM_CONNECTION_TIMEOUT.description',
        recoveryKey: 'connection.ROOM_CONNECTION_TIMEOUT.recovery',
      };
    case 'SERVER_SHUTDOWN':
      return {
        titleKey: 'connection.SERVER_SHUTDOWN.title',
        descriptionKey: 'connection.SERVER_SHUTDOWN.description',
        recoveryKey: 'connection.SERVER_SHUTDOWN.recovery',
      };
    case 'SESSION_EXPIRED':
      return {
        titleKey: 'connection.SESSION_EXPIRED.title',
        descriptionKey: 'connection.SESSION_EXPIRED.description',
        recoveryKey: 'connection.SESSION_EXPIRED.recovery',
      };
    case 'AUDIO_PLAYBACK_BLOCKED':
      return {
        titleKey: 'connection.AUDIO_PLAYBACK_BLOCKED.title',
        descriptionKey: 'connection.AUDIO_PLAYBACK_BLOCKED.description',
        recoveryKey: 'connection.AUDIO_PLAYBACK_BLOCKED.recovery',
      };
    case 'SCREEN_SHARE_NOT_SUPPORTED':
      return {
        titleKey: 'connection.SCREEN_SHARE_NOT_SUPPORTED.title',
        descriptionKey: 'connection.SCREEN_SHARE_NOT_SUPPORTED.description',
        recoveryKey: 'connection.SCREEN_SHARE_NOT_SUPPORTED.recovery',
      };
    case 'SCREEN_SHARE_CANCELLED':
      return {
        titleKey: 'connection.SCREEN_SHARE_CANCELLED.title',
        descriptionKey: 'connection.SCREEN_SHARE_CANCELLED.description',
        recoveryKey: 'connection.SCREEN_SHARE_CANCELLED.recovery',
      };
    case 'UNKNOWN_TRANSPORT_ERROR':
      return {
        titleKey: 'connection.UNKNOWN_TRANSPORT_ERROR.title',
        descriptionKey: 'connection.UNKNOWN_TRANSPORT_ERROR.description',
        recoveryKey: 'connection.UNKNOWN_TRANSPORT_ERROR.recovery',
      };
  }
}

export function ErrorRecoveryDialog({
  open,
  error,
  canContinueTextOnly = error?.code !== 'SERVER_SHUTDOWN',
  onRetry,
  onContinueTextOnly,
  onReset,
}: ErrorRecoveryDialogProps) {
  const { t } = useTranslation(['modals', 'errors', 'common']);

  const code: ConnectionErrorCode = error?.code ?? 'UNKNOWN_TRANSPORT_ERROR';
  const isRecoverable = error?.recoverable ?? true;
  const copyKeys = resolveErrorCopyKeys(code, error?.apiErrorCode);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onReset();
        }
      }}
    >
      <DialogContent
        data-testid="error-recovery-dialog"
        closeLabel={t('common:actions.close')}
      >
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span
              className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-status-blocked-fg/35 bg-status-blocked-bg text-status-blocked-fg"
              aria-hidden="true"
            >
              {code === 'NETWORK_OFFLINE' ? (
                <WifiSlash size={20} weight="bold" />
              ) : (
                <WarningCircle size={20} weight="bold" />
              )}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <DialogTitle className="de-compound-wrap">
                {t(`errors:${copyKeys.titleKey}`)}
              </DialogTitle>
              <DialogDescription className="de-compound-wrap">
                {t(`errors:${copyKeys.descriptionKey}`)}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="mt-4 space-y-3">
          <Alert
            variant={isRecoverable ? 'async' : 'blocked'}
            role="alert"
            data-testid="error-recovery-alert"
          >
            <WarningCircle size={18} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <AlertTitle className="de-compound-wrap">
                {t('modals:fatalError.title')}
              </AlertTitle>
              <AlertDescription className="de-compound-wrap">
                {t(`errors:${copyKeys.recoveryKey}`)}
              </AlertDescription>
            </div>
          </Alert>

          <div className="flex items-center justify-between gap-2">
            <Badge variant="neutral" className="font-mono" data-testid="error-code-badge">
              {error?.apiErrorCode ?? code}
            </Badge>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="ghost"
            onClick={onReset}
            data-testid="error-reset-btn"
          >
            <ArrowCounterClockwise size={16} weight="bold" aria-hidden="true" />
            {t('modals:fatalError.resetSession')}
          </Button>
          {canContinueTextOnly ? (
            <Button
              variant="outline"
              onClick={onContinueTextOnly}
              data-testid="error-continue-text-btn"
            >
              <ChatCircleText size={16} weight="bold" aria-hidden="true" />
              {t('modals:fatalError.continueTextOnly')}
            </Button>
          ) : null}
          <Button
            variant="primary"
            onClick={onRetry}
            data-testid="error-retry-btn"
          >
            {isRecoverable ? (
              <ArrowsClockwise size={16} weight="bold" aria-hidden="true" />
            ) : (
              <Play size={16} weight="bold" aria-hidden="true" />
            )}
            {isRecoverable
              ? t('modals:fatalError.retry')
              : t('modals:sessionEnded.startNewSession')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
