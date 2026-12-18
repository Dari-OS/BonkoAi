import * as React from 'react';
import { ChatText, ListChecks } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useTheme } from '@/app/providers/ThemeProvider';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  cn,
} from '@/components/ui';
import type { AppLocale } from '@/i18n';
import { useUiStore, useWorkflowStore } from '@/stores';
import { AudioUnlockBanner } from './AudioUnlockBanner';
import { ReturnSessionDeltaBanner } from './ReturnSessionDeltaBanner';
import {
  TopBar,
  countOpenWorkflowItems,
  type WorkspaceViewport,
} from './TopBar';

export const DESKTOP_MIN_WIDTH_PX = 1100;
export const TABLET_MIN_WIDTH_PX = 700;

export function resolveWorkspaceViewport(): WorkspaceViewport {
  if (typeof window === 'undefined') {
    return 'desktop';
  }
  if (typeof window.matchMedia === 'function') {
    if (window.matchMedia(`(min-width: ${DESKTOP_MIN_WIDTH_PX}px)`).matches) {
      return 'desktop';
    }
    if (window.matchMedia(`(min-width: ${TABLET_MIN_WIDTH_PX}px)`).matches) {
      return 'tablet';
    }
    return 'mobile';
  }
  if (window.innerWidth >= DESKTOP_MIN_WIDTH_PX) {
    return 'desktop';
  }
  if (window.innerWidth >= TABLET_MIN_WIDTH_PX) {
    return 'tablet';
  }
  return 'mobile';
}

export function useWorkspaceViewport(
  override?: WorkspaceViewport,
): WorkspaceViewport {
  const [viewport, setViewport] = React.useState<WorkspaceViewport>(
    () => override ?? resolveWorkspaceViewport(),
  );

  React.useEffect(() => {
    if (override) {
      setViewport(override);
      return;
    }

    const update = () => {
      setViewport(resolveWorkspaceViewport());
    };

    update();
    window.addEventListener('resize', update);

    const cleanups: (() => void)[] = [];
    if (typeof window.matchMedia === 'function') {
      const desktopMq = window.matchMedia(`(min-width: ${DESKTOP_MIN_WIDTH_PX}px)`);
      const tabletMq = window.matchMedia(`(min-width: ${TABLET_MIN_WIDTH_PX}px)`);
      for (const mq of [desktopMq, tabletMq]) {
        if (typeof mq.addEventListener === 'function') {
          mq.addEventListener('change', update);
          cleanups.push(() => mq.removeEventListener('change', update));
        }
      }
    }

    return () => {
      window.removeEventListener('resize', update);
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, [override]);

  return override ?? viewport;
}

export interface WorkspaceShellProps {
  readonly trackerSlot: React.ReactNode;
  readonly transcriptSlot: React.ReactNode;
  readonly videoSlot?: React.ReactNode;
  readonly composerSlot: React.ReactNode;
  readonly modalsSlot?: React.ReactNode;
  readonly settingsSlot?: React.ReactNode;
  readonly profileDrawerSlot?: React.ReactNode;
  readonly devDrawerSlot?: React.ReactNode;
  readonly viewportOverride?: WorkspaceViewport;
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

export function WorkspaceShell({
  trackerSlot,
  transcriptSlot,
  videoSlot,
  composerSlot,
  modalsSlot,
  settingsSlot,
  profileDrawerSlot,
  devDrawerSlot,
  viewportOverride,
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
}: WorkspaceShellProps) {
  const { t: tWorkspace, i18n } = useTranslation('workspace');
  const { t: tWorkflow } = useTranslation('workflow');
  const { t: tCommon } = useTranslation('common');

  const viewport = useWorkspaceViewport(viewportOverride);
  const { setPreference } = useTheme();

  const {
    locale: uiLocale,
    theme: uiTheme,
    workflowPanelOpen,
    mobileActiveTab,
    setWorkflowPanelOpen,
    setMobileActiveTab,
  } = useUiStore(
    useShallow((state) => ({
      locale: state.locale,
      theme: state.theme,
      workflowPanelOpen: state.workflowPanelOpen,
      mobileActiveTab: state.mobileActiveTab,
      setWorkflowPanelOpen: state.setWorkflowPanelOpen,
      setMobileActiveTab: state.setMobileActiveTab,
    })),
  );

  const { steps, activeDeadlines } = useWorkflowStore(
    useShallow((state) => ({
      steps: state.steps,
      activeDeadlines: state.legalStatus.activeDeadlines,
    })),
  );

  const [tabletTrackerOpen, setTabletTrackerOpen] = React.useState(false);
  const tabletTrackerTriggerRef = React.useRef<HTMLButtonElement | null>(null);

  // Sync persisted uiStore locale into i18n on initial mount without overriding manual test changes.
  const didMountLocaleRef = React.useRef(false);
  React.useEffect(() => {
    if (!didMountLocaleRef.current) {
      didMountLocaleRef.current = true;
      if (uiLocale !== i18n.language) {
        void i18n.changeLanguage(uiLocale);
      }
      return;
    }
    if (uiLocale !== i18n.language) {
      void i18n.changeLanguage(uiLocale);
    }
  }, [uiLocale, i18n]);

  // Sync uiStore theme updates (e.g., from SettingsSheet) into ThemeProvider.
  const prevUiThemeRef = React.useRef(uiTheme);
  React.useEffect(() => {
    if (prevUiThemeRef.current !== uiTheme) {
      prevUiThemeRef.current = uiTheme;
      setPreference(uiTheme);
    }
  }, [uiTheme, setPreference]);

  // Close tablet sheet automatically if resized away from tablet.
  React.useEffect(() => {
    if (viewport !== 'tablet' && tabletTrackerOpen) {
      setTabletTrackerOpen(false);
    }
  }, [viewport, tabletTrackerOpen]);

  const handleOpenTracker = React.useCallback(() => {
    if (viewport === 'desktop') {
      setWorkflowPanelOpen(true);
    } else if (viewport === 'tablet') {
      setTabletTrackerOpen(true);
    } else {
      setMobileActiveTab('workflow');
    }
  }, [viewport, setWorkflowPanelOpen, setMobileActiveTab]);

  const openItemsCount = countOpenWorkflowItems(steps, activeDeadlines);

  const conversationStageContent = (
    <>
      {videoSlot ? <div className="shrink-0">{videoSlot}</div> : null}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{transcriptSlot}</div>
      <div className="shrink-0">{composerSlot}</div>
    </>
  );

  return (
    <div
      data-testid="workspace-shell"
      data-viewport={viewport}
      className={cn(
        'flex h-dvh w-full max-w-full flex-col overflow-hidden bg-surface-canvas text-text-primary',
        className,
      )}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-accent-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-accent-cta-fg"
      >
        {tCommon('skipToContent')}
      </a>

      <TopBar
        viewport={viewport}
        tabletTrackerOpen={tabletTrackerOpen}
        onOpenTabletTracker={() => setTabletTrackerOpen(true)}
        tabletTrackerTriggerRef={tabletTrackerTriggerRef}
        onNavigateHome={onNavigateHome}
        onStartSession={onStartSession}
        onEndSession={onEndSession}
        onOpenCaseProfile={onOpenCaseProfile}
        onOpenSettings={onOpenSettings}
        onOpenAuth={onOpenAuth}
        authUsername={authUsername}
        onLocaleChanged={onLocaleChanged}
        nowMs={nowMs}
      />

      <AudioUnlockBanner />
      <ReturnSessionDeltaBanner onOpenTracker={handleOpenTracker} />

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {viewport === 'desktop' && workflowPanelOpen ? (
          <aside
            data-testid="desktop-tracker-rail"
            aria-label={tWorkflow('tracker.title')}
            className="w-[336px] shrink-0 overflow-y-auto border-r border-border-subtle bg-surface-rail"
          >
            {trackerSlot}
          </aside>
        ) : null}

        {viewport === 'mobile' ? (
          <main
            id="main-content"
            tabIndex={-1}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-canvas"
          >
            <section
              data-testid="mobile-panel-assistant"
              aria-label={tWorkspace('mobileTabs.assistantTab')}
              hidden={mobileActiveTab !== 'assistant'}
              className={cn(
                'min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
                mobileActiveTab === 'assistant' ? 'flex' : 'hidden',
              )}
            >
              {conversationStageContent}
            </section>

            <section
              data-testid="mobile-panel-workflow"
              aria-label={tWorkflow('tracker.title')}
              hidden={mobileActiveTab !== 'workflow'}
              className={cn(
                'min-h-0 min-w-0 flex-1 overflow-y-auto bg-surface-rail',
                mobileActiveTab === 'workflow' ? 'block' : 'hidden',
              )}
            >
              {trackerSlot}
            </section>
          </main>
        ) : (
          <main
            id="main-content"
            tabIndex={-1}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-canvas"
          >
            {conversationStageContent}
          </main>
        )}
      </div>

      {viewport === 'tablet' ? (
        <Sheet open={tabletTrackerOpen} onOpenChange={setTabletTrackerOpen}>
          <SheetContent
            side="left"
            data-testid="tablet-tracker-sheet"
            className="w-[min(92vw,400px)] bg-surface-rail p-0"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              tabletTrackerTriggerRef.current?.focus();
            }}
          >
            <SheetHeader className="border-b border-border-subtle px-5 pb-3 pt-4 pr-12">
              <SheetTitle>{tWorkflow('tracker.title')}</SheetTitle>
              <SheetDescription className="sr-only">
                {tWorkflow('phases.0.summary')}
              </SheetDescription>
            </SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto">{trackerSlot}</div>
          </SheetContent>
        </Sheet>
      ) : null}

      {viewport === 'mobile' ? (
        <nav
          data-testid="mobile-bottom-nav"
          aria-label={tWorkflow('tracker.title')}
          className="shrink-0 border-t border-border-subtle bg-surface-rail px-3 pt-1.5 pb-[env(safe-area-inset-bottom)]"
        >
          <div className="grid grid-cols-2 gap-2 pb-1.5">
            <button
              type="button"
              data-testid="mobile-tab-assistant"
              aria-pressed={mobileActiveTab === 'assistant'}
              onClick={() => setMobileActiveTab('assistant')}
              className={cn(
                'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors duration-150',
                mobileActiveTab === 'assistant'
                  ? 'border-accent-primary bg-accent-primary text-accent-cta-fg'
                  : 'border-transparent bg-transparent text-text-secondary hover:bg-surface-canvas hover:text-text-primary',
              )}
            >
              <ChatText size={18} weight="regular" aria-hidden="true" />
              <span className="truncate">{tWorkspace('mobileTabs.assistantTab')}</span>
            </button>

            <button
              type="button"
              data-testid="mobile-tab-workflow"
              aria-pressed={mobileActiveTab === 'workflow'}
              onClick={() => setMobileActiveTab('workflow')}
              className={cn(
                'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors duration-150',
                mobileActiveTab === 'workflow'
                  ? 'border-accent-primary bg-accent-primary text-accent-cta-fg'
                  : 'border-transparent bg-transparent text-text-secondary hover:bg-surface-canvas hover:text-text-primary',
              )}
            >
              <ListChecks size={18} weight="regular" aria-hidden="true" />
              <span className="truncate tabular-nums">
                {tWorkspace('mobileTabs.planTab', { count: openItemsCount })}
              </span>
            </button>
          </div>
        </nav>
      ) : null}

      {modalsSlot}
      {settingsSlot}
      {profileDrawerSlot}
      {devDrawerSlot}
    </div>
  );
}
