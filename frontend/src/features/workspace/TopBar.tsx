import * as React from 'react';
import {
  GearSix,
  IdentificationCard,
  ListChecks,
  Moon,
  Play,
  Power,
  SidebarSimple,
  Sun,
  Translate,
  UserCircle,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useTheme } from '@/app/providers/ThemeProvider';
import { Button, cn } from '@/components/ui';
import type { WorkflowStepRuntimeState } from '@/contracts';
import {
  WORKFLOW_STEP_DEFINITIONS,
  type StatutoryDeadline,
  type WorkflowPhaseId,
  type WorkflowStepId,
} from '@/domain/einzelunternehmen';
import type { AppLocale } from '@/i18n';
import {
  useConnectionContext,
  useConnectionStatus,
  useSessionActorRef,
} from '@/machines';
import { useCompanyStore, useUiStore, useWorkflowStore } from '@/stores';
import { ConnectionStatusPill } from './ConnectionStatusPill';
import { LegalCapabilityStrip } from './LegalCapabilityStrip';

export type WorkspaceViewport = 'mobile' | 'tablet' | 'desktop';

export function countOpenWorkflowItems(
  steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>,
  activeDeadlines: readonly StatutoryDeadline[],
): number {
  let pendingAuthorities = 0;
  for (const step of Object.values(steps)) {
    if (step.status === 'async_waiting' || step.status === 'blocked_waiting') {
      pendingAuthorities += 1;
    }
  }
  return pendingAuthorities + activeDeadlines.length;
}

export interface TopBarProps {
  readonly viewport?: WorkspaceViewport;
  readonly tabletTrackerOpen?: boolean;
  readonly onOpenTabletTracker?: () => void;
  readonly tabletTrackerTriggerRef?: React.RefObject<HTMLButtonElement | null>;
  readonly onNavigateHome?: () => void;
  readonly onStartSession?: () => void;
  readonly onEndSession?: () => void;
  readonly onOpenCaseProfile?: () => void;
  readonly onOpenSettings?: () => void;
  readonly onOpenAuth?: () => void;
  readonly authUsername?: string | null;
  readonly onLocaleChanged?: (locale: AppLocale, syncVoice: boolean) => void;
  readonly nowMs?: number;
  readonly className?: string;
}

export function TopBar({
  viewport = 'desktop',
  tabletTrackerOpen = false,
  onOpenTabletTracker,
  tabletTrackerTriggerRef,
  onNavigateHome,
  onStartSession,
  onEndSession,
  onOpenCaseProfile,
  onOpenSettings,
  onOpenAuth,
  authUsername,
  onLocaleChanged,
  nowMs,
  className,
}: TopBarProps) {
  const { t: tWorkspace, i18n } = useTranslation('workspace');
  const { t: tWorkflow } = useTranslation('workflow');
  const { t: tModals } = useTranslation('modals');
  const { t: tCommon } = useTranslation('common');

  const connectionStatus = useConnectionStatus();
  const { lastError } = useConnectionContext();
  const sessionActor = useSessionActorRef();

  const { resolvedTheme, toggleLightDark } = useTheme();

  const {
    syncVoiceWithUiLocale,
    workflowPanelOpen,
    setLocale,
    setTheme,
    toggleWorkflowPanel,
    setCaseProfileOpen,
    setSettingsOpen,
  } = useUiStore(
    useShallow((state) => ({
      syncVoiceWithUiLocale: state.syncVoiceWithUiLocale,
      workflowPanelOpen: state.workflowPanelOpen,
      setLocale: state.setLocale,
      setTheme: state.setTheme,
      toggleWorkflowPanel: state.toggleWorkflowPanel,
      setCaseProfileOpen: state.setCaseProfileOpen,
      setSettingsOpen: state.setSettingsOpen,
    })),
  );

  const { steps, activeStepId, activeDeadlines } = useWorkflowStore(
    useShallow((state) => ({
      steps: state.steps,
      activeStepId: state.activeStepId,
      activeDeadlines: state.legalStatus.activeDeadlines,
    })),
  );

  const companies = useCompanyStore((s) => s.companies);
  const activeCompanyId = useCompanyStore((s) => s.activeCompanyId);
  const activeCompany = companies.find((c) => c.companyId === activeCompanyId);

  const currentLocale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';
  const isSessionInactive =
    connectionStatus === 'disconnected' || connectionStatus === 'error';

  const activePhaseId: WorkflowPhaseId = activeStepId
    ? WORKFLOW_STEP_DEFINITIONS[activeStepId].phaseId
    : 0;
  const phaseIndex = tWorkflow(`phases.${activePhaseId}.index`);
  const phaseTitle = tWorkflow(`phases.${activePhaseId}.title`);
  const phaseLabel = `${phaseIndex} ${phaseTitle}`;
  const openItemsCount = countOpenWorkflowItems(steps, activeDeadlines);

  const handleToggleLocale = () => {
    const nextLocale: AppLocale = currentLocale === 'de-AT' ? 'en' : 'de-AT';
    setLocale(nextLocale);
    void i18n.changeLanguage(nextLocale);

    if (onLocaleChanged) {
      onLocaleChanged(nextLocale, syncVoiceWithUiLocale);
      return;
    }

    if (connectionStatus === 'connected') {
      sessionActor.send({
        type: 'SEND_CONTROL',
        control: {
          type: 'session.locale_changed',
          payload: {
            uiLocale: nextLocale,
            syncVoiceLanguage: syncVoiceWithUiLocale,
          },
        },
      });
    }
  };

  const handleToggleTheme = () => {
    const nextTheme = resolvedTheme === 'dark' ? 'light' : 'dark';
    toggleLightDark();
    setTheme(nextTheme);
  };

  const handleStartSession = () => {
    if (onStartSession) {
      onStartSession();
      return;
    }
    if (connectionStatus === 'error') {
      if (lastError?.recoverable) {
        sessionActor.send({ type: 'RETRY' });
      } else {
        sessionActor.send({ type: 'RESET' });
        sessionActor.send({
          type: 'START_SESSION',
          requestedModalities: ['text', 'voice'],
          locale: currentLocale,
        });
      }
      return;
    }
    sessionActor.send({
      type: 'START_SESSION',
      requestedModalities: ['text', 'voice'],
      locale: currentLocale,
    });
  };

  const handleEndSession = () => {
    if (onEndSession) {
      onEndSession();
      return;
    }
    sessionActor.send({ type: 'END_SESSION', reason: 'user_ended' });
  };

  const handleOpenCaseProfile = () => {
    if (onOpenCaseProfile) {
      onOpenCaseProfile();
      return;
    }
    setCaseProfileOpen(true);
  };

  const handleOpenSettings = () => {
    if (onOpenSettings) {
      onOpenSettings();
      return;
    }
    setSettingsOpen(true);
  };

  const isMobile = viewport === 'mobile';
  const isTablet = viewport === 'tablet';
  const isDesktop = viewport === 'desktop';

  return (
    <header
      data-testid="workspace-top-bar"
      className={cn(
        'shrink-0 border-b border-border-subtle bg-surface-canvas px-3 py-1.5 min-[1100px]:px-4 min-[1100px]:py-1.5',
        isMobile ? 'min-h-[52px]' : 'min-h-[56px]',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {isDesktop ? (
            <Button
              type="button"
              data-testid="desktop-tracker-toggle"
              variant="ghost"
              size="sm"
              onClick={toggleWorkflowPanel}
              aria-expanded={workflowPanelOpen}
              aria-label={
                workflowPanelOpen
                  ? `${tWorkflow('tracker.title')}: ${tCommon('actions.collapse')}`
                  : `${tWorkflow('tracker.title')}: ${tCommon('actions.expand')}`
              }
              className="min-h-11 min-[700px]:min-h-8 px-2.5 text-text-secondary hover:text-text-primary"
            >
              <SidebarSimple size={16} weight="regular" aria-hidden="true" />
              <span className="hidden min-[1520px]:inline">{tWorkflow('tracker.title')}</span>
            </Button>
          ) : null}

          <div className="flex items-center gap-2">
            {onNavigateHome ? (
              <button
                type="button"
                data-testid="topbar-brand-home-btn"
                onClick={onNavigateHome}
                className="inline-flex min-h-11 min-[700px]:min-h-8 items-center gap-2 rounded-lg px-1.5 text-left transition-colors duration-150 hover:bg-surface-rail"
              >
                <span
                  className="inline-block h-2 w-2 shrink-0 rounded-full bg-accent-primary"
                  aria-hidden="true"
                />
                <span className="text-base font-semibold tracking-tight text-text-primary">
                  {tWorkspace('topBar.brandTitle')}
                </span>
              </button>
            ) : (
              <span className="text-base font-semibold tracking-tight text-text-primary">
                {tWorkspace('topBar.brandTitle')}
              </span>
            )}
            <span className="hidden min-[1600px]:inline text-xs font-medium text-text-secondary">
              {tWorkspace('topBar.brandContext')}
            </span>
            {activeCompany ? (
              <span
                data-testid="topbar-active-company"
                className="hidden min-[900px]:inline-flex max-w-[180px] items-center truncate rounded-full border border-border-subtle bg-surface-rail px-2.5 py-0.5 text-xs font-medium text-text-primary"
              >
                {activeCompany.name}
              </span>
            ) : null}
          </div>

          {isTablet ? (
            <Button
              ref={tabletTrackerTriggerRef}
              type="button"
              data-testid="tablet-tracker-trigger"
              variant="ghost"
              size="sm"
              onClick={onOpenTabletTracker}
              aria-expanded={tabletTrackerOpen}
              className="min-h-11 min-[700px]:min-h-8 max-w-full text-text-secondary hover:text-text-primary"
            >
              <ListChecks size={16} weight="bold" className="shrink-0" aria-hidden="true" />
              <span className="truncate font-mono text-xs tabular-nums">
                {tWorkspace('mobileTabs.trackerSheetTrigger', {
                  phaseLabel,
                  count: openItemsCount,
                })}
              </span>
            </Button>
          ) : null}
        </div>

        <LegalCapabilityStrip
          nowMs={nowMs}
          className={cn(
            isDesktop
              ? 'order-2'
              : 'order-3 w-full flex-nowrap overflow-x-auto pb-0.5 pt-0.5',
          )}
        />

        <div
          className={cn(
            'flex flex-wrap items-center gap-1',
            isDesktop ? 'order-3 gap-1.5' : 'order-2',
          )}
        >
          <ConnectionStatusPill className={isMobile && isSessionInactive ? 'hidden' : undefined} />

          {isSessionInactive ? (
            <Button
              type="button"
              data-testid="start-session-btn"
              variant="primary"
              size="sm"
              onClick={handleStartSession}
              className="min-h-11 min-[700px]:min-h-8"
            >
              <Play size={15} weight="fill" aria-hidden="true" />
              <span>{tModals('sessionEnded.startNewSession')}</span>
            </Button>
          ) : (
            <Button
              type="button"
              data-testid="end-session-btn"
              variant="outline"
              size="sm"
              onClick={handleEndSession}
              className="min-h-11 min-[700px]:min-h-8 border-border-subtle bg-surface-canvas"
            >
              <Power size={15} weight="regular" aria-hidden="true" />
              <span>{tModals('idleWarning.endNow')}</span>
            </Button>
          )}

          <Button
            type="button"
            data-testid="case-profile-trigger"
            variant="ghost"
            size="sm"
            onClick={handleOpenCaseProfile}
            aria-label={tWorkspace('topBar.caseProfileButton')}
            className={cn(
              'min-h-11 min-[700px]:min-h-8 text-text-secondary hover:text-text-primary',
              isMobile && 'min-w-11 px-2',
            )}
          >
            <IdentificationCard size={16} weight="regular" aria-hidden="true" />
            <span className={isMobile ? 'sr-only' : undefined}>
              {tWorkspace('topBar.caseProfileButton')}
            </span>
          </Button>

          <Button
            type="button"
            data-testid="locale-toggle"
            variant="ghost"
            size="sm"
            onClick={handleToggleLocale}
            aria-pressed={currentLocale === 'en'}
            className="min-h-11 min-[700px]:min-h-8 px-2.5 text-text-secondary hover:text-text-primary"
          >
            <Translate size={15} weight="regular" aria-hidden="true" />
            <span className="sr-only">{tWorkspace('topBar.localeSwitchAria')}: </span>
            <span className="inline-flex items-center gap-1 font-mono text-xs">
              <span
                className={cn(
                  currentLocale === 'de-AT'
                    ? 'font-bold text-text-primary underline underline-offset-4'
                    : 'text-text-secondary',
                )}
              >
                {tWorkspace('topBar.localeDeLabel')}
              </span>
              <span className="text-text-secondary" aria-hidden="true">
                |
              </span>
              <span
                className={cn(
                  currentLocale === 'en'
                    ? 'font-bold text-text-primary underline underline-offset-4'
                    : 'text-text-secondary',
                )}
              >
                {tWorkspace('topBar.localeEnLabel')}
              </span>
            </span>
          </Button>

          <Button
            type="button"
            data-testid="theme-toggle"
            variant="ghost"
            size="sm"
            onClick={handleToggleTheme}
            aria-pressed={resolvedTheme === 'dark'}
            className={cn(
              'min-h-11 min-[700px]:min-h-8 text-text-secondary hover:text-text-primary',
              isMobile && 'min-w-11 px-2',
            )}
          >
            {resolvedTheme === 'dark' ? (
              <Sun size={16} weight="regular" aria-hidden="true" />
            ) : (
              <Moon size={16} weight="regular" aria-hidden="true" />
            )}
            <span className={isMobile ? 'sr-only' : undefined}>
              {resolvedTheme === 'dark'
                ? tWorkspace('topBar.themeLightLabel')
                : tWorkspace('topBar.themeDarkLabel')}
            </span>
            <span className="sr-only">
              {' '}
              ({tWorkspace('topBar.themeSwitchAria')})
            </span>
          </Button>

          <Button
            type="button"
            data-testid="settings-trigger"
            variant="ghost"
            size="sm"
            onClick={handleOpenSettings}
            aria-label={tWorkspace('topBar.settingsButton')}
            className="min-h-11 min-w-11 min-[700px]:min-h-8 min-[700px]:min-w-8 text-text-secondary hover:text-text-primary"
          >
            <GearSix size={16} weight="regular" aria-hidden="true" />
            <span className="hidden min-[1520px]:inline">
              {tWorkspace('topBar.settingsButton')}
            </span>
          </Button>

          {onOpenAuth ? (
            <Button
              type="button"
              data-testid="bonko-auth-trigger"
              variant="ghost"
              size="sm"
              onClick={onOpenAuth}
              className="min-h-11 min-[700px]:min-h-8 text-text-secondary hover:text-text-primary"
            >
              <UserCircle size={16} weight="regular" aria-hidden="true" />
              <span className="max-w-28 truncate">
                {authUsername ? `@${authUsername}` : 'Sign in'}
              </span>
            </Button>
          ) : null}
        </div>
      </div>
    </header>
  );
}
