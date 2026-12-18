import {
  ArrowsClockwise,
  ChatCircleText,
  Info,
  LockKey,
  Microphone,
  ShieldWarning,
  VideoCamera,
  WarningCircle,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { ConnectionErrorCode } from '@/adapters/interfaces';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui';

export type PermissionErrorCode =
  | 'PERMISSION_DENIED'
  | 'PERMISSION_DISMISSED'
  | 'PERMISSION_BLOCKED_BY_SYSTEM'
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_IN_USE';

const PERMISSION_ERROR_CODES: ReadonlySet<ConnectionErrorCode> = new Set<PermissionErrorCode>([
  'PERMISSION_DENIED',
  'PERMISSION_DISMISSED',
  'PERMISSION_BLOCKED_BY_SYSTEM',
  'DEVICE_NOT_FOUND',
  'DEVICE_IN_USE',
]);

export function isPermissionErrorCode(
  code: ConnectionErrorCode | undefined,
): code is PermissionErrorCode {
  return code !== undefined && PERMISSION_ERROR_CODES.has(code);
}

export interface PermissionPreflightModalProps {
  readonly open: boolean;
  readonly mode: 'requesting' | 'error';
  readonly errorCode?: PermissionErrorCode;
  readonly isRetrying?: boolean;
  readonly onRetry: () => void;
  readonly onContinueTextOnly: () => void;
  readonly onDismiss: () => void;
}

function getPermissionErrorKeys(code: PermissionErrorCode) {
  switch (code) {
    case 'PERMISSION_DENIED':
      return {
        titleKey: 'errors:connection.PERMISSION_DENIED.title' as const,
        descriptionKey: 'errors:connection.PERMISSION_DENIED.description' as const,
        recoveryKey: 'errors:connection.PERMISSION_DENIED.recovery' as const,
      };
    case 'PERMISSION_DISMISSED':
      return {
        titleKey: 'errors:connection.PERMISSION_DISMISSED.title' as const,
        descriptionKey: 'errors:connection.PERMISSION_DISMISSED.description' as const,
        recoveryKey: 'errors:connection.PERMISSION_DISMISSED.recovery' as const,
      };
    case 'PERMISSION_BLOCKED_BY_SYSTEM':
      return {
        titleKey: 'errors:connection.PERMISSION_BLOCKED_BY_SYSTEM.title' as const,
        descriptionKey: 'errors:connection.PERMISSION_BLOCKED_BY_SYSTEM.description' as const,
        recoveryKey: 'errors:connection.PERMISSION_BLOCKED_BY_SYSTEM.recovery' as const,
      };
    case 'DEVICE_NOT_FOUND':
      return {
        titleKey: 'errors:connection.DEVICE_NOT_FOUND.title' as const,
        descriptionKey: 'errors:connection.DEVICE_NOT_FOUND.description' as const,
        recoveryKey: 'errors:connection.DEVICE_NOT_FOUND.recovery' as const,
      };
    case 'DEVICE_IN_USE':
      return {
        titleKey: 'errors:connection.DEVICE_IN_USE.title' as const,
        descriptionKey: 'errors:connection.DEVICE_IN_USE.description' as const,
        recoveryKey: 'errors:connection.DEVICE_IN_USE.recovery' as const,
      };
  }
}

export function PermissionPreflightModal({
  open,
  mode,
  errorCode = 'PERMISSION_DENIED',
  isRetrying = false,
  onRetry,
  onContinueTextOnly,
  onDismiss,
}: PermissionPreflightModalProps) {
  const { t } = useTranslation(['modals', 'errors', 'common']);

  const isError = mode === 'error';
  const isBlockedBySystem = isError && errorCode === 'PERMISSION_BLOCKED_BY_SYSTEM';
  const isBrowserBlocked = isError && errorCode === 'PERMISSION_DENIED';
  const errorKeys = getPermissionErrorKeys(errorCode);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onDismiss();
        }
      }}
    >
      <DialogContent
        data-testid="permission-modal"
        closeLabel={t('common:actions.close')}
      >
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span
              className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-rail text-accent-primary"
              aria-hidden="true"
            >
              {isBlockedBySystem ? (
                <ShieldWarning size={20} weight="bold" className="text-status-blocked-fg" />
              ) : isError ? (
                <WarningCircle size={20} weight="bold" className="text-status-async-wait-fg" />
              ) : (
                <Microphone size={20} weight="bold" />
              )}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <DialogTitle className="de-compound-wrap">
                {isError ? t(errorKeys.titleKey) : t('modals:permissionsPreflight.title')}
              </DialogTitle>
              <DialogDescription className="de-compound-wrap">
                {isError
                  ? t(errorKeys.descriptionKey)
                  : t('modals:permissionsPreflight.description')}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="mt-4 space-y-3">
          {isError ? (
            <>
              <Alert
                variant={isBlockedBySystem || isBrowserBlocked ? 'blocked' : 'async'}
                role="alert"
                data-testid="permission-error-alert"
              >
                <WarningCircle size={18} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
                <div className="min-w-0 space-y-1">
                  <AlertTitle className="de-compound-wrap">
                    {isBrowserBlocked
                      ? t('modals:permissionsPreflight.browserBlockedTitle')
                      : t(errorKeys.titleKey)}
                  </AlertTitle>
                  <AlertDescription className="de-compound-wrap">
                    {t(errorKeys.recoveryKey)}
                  </AlertDescription>
                </div>
              </Alert>

              {isBlockedBySystem ? (
                <Alert
                  variant="blocked"
                  role="note"
                  data-testid="os-blocked-macos-hint"
                >
                  <LockKey size={18} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
                  <AlertDescription className="de-compound-wrap font-medium">
                    {t('modals:permissionsPreflight.osBlockedMacOsHint')}
                  </AlertDescription>
                </Alert>
              ) : (
                <Alert variant="neutral" role="note">
                  <Info size={18} weight="bold" className="mt-0.5 shrink-0 text-accent-primary" aria-hidden="true" />
                  <div className="min-w-0 space-y-1.5">
                    <AlertDescription className="de-compound-wrap">
                      {t('modals:permissionsPreflight.firefoxHint')}
                    </AlertDescription>
                    {isBrowserBlocked ? (
                      <AlertDescription className="de-compound-wrap text-text-secondary">
                        {t('modals:permissionsPreflight.osBlockedMacOsHint')}
                      </AlertDescription>
                    ) : null}
                  </div>
                </Alert>
              )}
            </>
          ) : (
            <>
              <ul className="divide-y divide-border-subtle border-y border-border-subtle text-sm">
                <li className="flex items-center gap-3 py-2.5">
                  <Microphone
                    size={18}
                    weight="bold"
                    className="shrink-0 text-accent-primary"
                    aria-hidden="true"
                  />
                  <span className="de-compound-wrap text-text-primary">
                    {t('modals:permissionsPreflight.micLabel')}
                  </span>
                </li>
                <li className="flex items-center gap-3 py-2.5">
                  <VideoCamera
                    size={18}
                    weight="bold"
                    className="shrink-0 text-text-secondary"
                    aria-hidden="true"
                  />
                  <span className="de-compound-wrap text-text-secondary">
                    {t('modals:permissionsPreflight.cameraLabel')}
                  </span>
                </li>
              </ul>

              <Alert variant="neutral" role="note">
                <Info size={18} weight="bold" className="mt-0.5 shrink-0 text-accent-primary" aria-hidden="true" />
                <AlertDescription className="de-compound-wrap">
                  {t('modals:permissionsPreflight.firefoxHint')}
                </AlertDescription>
              </Alert>
            </>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="ghost"
            onClick={onDismiss}
            data-testid="permission-dismiss-btn"
          >
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="outline"
            onClick={onContinueTextOnly}
            data-testid="continue-text-only-btn"
          >
            <ChatCircleText size={16} weight="bold" aria-hidden="true" />
            {t('modals:permissionsPreflight.textOnlyOption')}
          </Button>
          {isError ? (
            <Button
              variant="primary"
              onClick={onRetry}
              disabled={isRetrying}
              data-testid="permission-retry-btn"
            >
              <ArrowsClockwise size={16} weight="bold" aria-hidden="true" />
              {t('common:actions.retry')}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled
              aria-busy="true"
              data-testid="permission-pending-btn"
            >
              {t('modals:permissionsPreflight.grantAndConnect')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
