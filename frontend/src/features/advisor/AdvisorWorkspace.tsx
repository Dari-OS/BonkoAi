import * as React from 'react';
import {
  ArrowClockwise,
  ChatCircle,
  GearSix,
  Moon,
  NotePencil,
  PlugsConnected,
  SidebarSimple,
  SignIn,
  Sun,
  Translate,
  UserCircle,
  X,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/app/providers/ThemeProvider';
import { Button, Sheet, SheetContent, SheetDescription, SheetTitle, cn } from '@/components/ui';
import type { AppLocale } from '@/i18n';
import { conversationTitle, useAdvisorHistoryStore } from '@/stores/advisorHistoryStore';
import { useBonkoStore } from '@/stores/bonkoStore';
import { useFoundingStore } from '@/stores/foundingStore';
import { useUiStore } from '@/stores/uiStore';
import { useAdvisorAutoStart, useAdvisorPhase, type AdvisorPhase } from './advisor-state';
import { AdvisorActivityPanel } from './AdvisorActivityPanel';
import { AdvisorComposer } from './AdvisorComposer';
import { AdvisorConversation } from './AdvisorConversation';
import { AdvisorAvatar } from './AdvisorMarkdown';

export interface AdvisorWorkspaceProps {
  readonly onNavigateHome?: () => void;
  readonly onOpenSettings?: () => void;
  readonly onLocaleChanged?: (locale: AppLocale, syncVoice: boolean) => void;
  /** Voice and camera controls, shown under the composer when the user turns voice mode on. */
  readonly voiceDock?: React.ReactNode;
  /** Shown instead of the chat when a voice-agent session (not the text advisor) is active. */
  readonly legacyPanel?: React.ReactNode;
  /** Dialogs and sheets (auth, settings, session modals). */
  readonly overlays?: React.ReactNode;
}

function useMediaQuery(query: string): boolean {
  const get = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false;
  const [matches, setMatches] = React.useState(get);
  React.useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, [query]);
  return matches;
}

function StatusPill({ phase }: { readonly phase: AdvisorPhase }) {
  const { t } = useTranslation('workspace');
  if (phase === 'signin') return null;
  const label = {
    offline: t('advisor.status.offline'),
    starting: t('advisor.status.connecting'),
    working: t('advisor.status.working'),
    approval: t('advisor.status.approval'),
    done: t('advisor.status.done'),
    waiting: t('advisor.status.waiting'),
  }[phase];
  return (
    <span
      data-testid="advisor-status"
      data-phase={phase}
      className={cn(
        'hidden shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium sm:inline-flex',
        phase === 'working' || phase === 'starting'
          ? 'bg-accent-primary/10 text-accent-primary'
          : phase === 'done'
            ? 'bg-status-allowed-bg text-status-allowed-fg'
            : phase === 'offline'
              ? 'bg-status-blocked-bg text-status-blocked-fg'
              : 'bg-status-async-wait-bg text-status-async-wait-fg',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'h-1.5 w-1.5 rounded-full bg-current',
          (phase === 'working' || phase === 'starting') && 'advisor-pulse',
        )}
      />
      {label}
    </span>
  );
}

function IconButton({
  label,
  onClick,
  children,
  pressed,
  testId,
  className,
}: {
  readonly label: string;
  readonly onClick?: () => void;
  readonly children: React.ReactNode;
  readonly pressed?: boolean;
  readonly testId?: string;
  readonly className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      data-testid={testId}
      onClick={onClick}
      className={cn(
        'inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-lg px-2 text-text-secondary transition-colors duration-150 hover:bg-surface-card hover:text-text-primary',
        pressed && 'bg-surface-card text-text-primary',
        className,
      )}
    >
      {children}
    </button>
  );
}

function ChatSidebar({
  onNewChat,
  canStartNew,
  onCollapse,
  onAfterSelect,
  onOpenSettings,
  onLocaleChanged,
  onNavigateHome,
}: {
  readonly onNewChat: () => void;
  readonly canStartNew: boolean;
  readonly onCollapse?: () => void;
  readonly onAfterSelect?: () => void;
  readonly onOpenSettings?: () => void;
  readonly onLocaleChanged?: (locale: AppLocale, syncVoice: boolean) => void;
  readonly onNavigateHome?: () => void;
}) {
  const { t, i18n } = useTranslation('workspace');
  const { resolvedTheme, toggleLightDark } = useTheme();
  const setTheme = useUiStore((s) => s.setTheme);
  const setLocale = useUiStore((s) => s.setLocale);
  const syncVoice = useUiStore((s) => s.syncVoiceWithUiLocale);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const user = useBonkoStore((s) => s.user);
  const liveTurns = useBonkoStore((s) => s.turns);
  const setAuthModalOpen = useBonkoStore((s) => s.setAuthModalOpen);
  const conversations = useAdvisorHistoryStore((s) => s.conversations);
  const viewingId = useAdvisorHistoryStore((s) => s.viewingId);
  const view = useAdvisorHistoryStore((s) => s.view);
  const remove = useAdvisorHistoryStore((s) => s.remove);

  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';
  const liveTitle = conversationTitle(liveTurns, t('advisor.newConversation'));

  const toggleLocale = () => {
    const next: AppLocale = locale === 'en' ? 'de-AT' : 'en';
    setLocale(next);
    void i18n.changeLanguage(next);
    onLocaleChanged?.(next, syncVoice);
  };

  const toggleTheme = () => {
    toggleLightDark();
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  };

  const select = (id: string | null) => {
    view(id);
    onAfterSelect?.();
  };

  const itemClass = (active: boolean) =>
    cn(
      'group flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors duration-150',
      active
        ? 'bg-surface-card font-medium text-text-primary shadow-[0_1px_2px_rgba(14,20,18,0.06)]'
        : 'text-text-secondary hover:bg-surface-card/70 hover:text-text-primary',
    );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 px-3">
        <button
          type="button"
          onClick={onNavigateHome}
          aria-label={t('advisor.controls.home')}
          className="flex min-w-0 items-center gap-2 rounded-lg px-1 py-1 text-left"
        >
          <AdvisorAvatar />
          <span className="truncate text-[15px] font-semibold text-text-primary">{t('advisor.name')}</span>
        </button>
        {onCollapse ? (
          <IconButton label={t('advisor.sidebar.collapse')} onClick={onCollapse} testId="advisor-sidebar-collapse">
            <SidebarSimple size={18} aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>

      <div className="px-2 pb-2">
        <button
          type="button"
          data-testid="advisor-new-conversation"
          disabled={!canStartNew}
          onClick={onNewChat}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-text-primary transition-colors duration-150 hover:bg-surface-card/70 disabled:opacity-40"
        >
          <NotePencil size={18} aria-hidden="true" />
          {t('advisor.newConversation')}
        </button>
      </div>

      <nav aria-label={t('advisor.sidebar.history')} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <p className="px-2.5 pb-1.5 pt-3 text-xs font-medium text-text-secondary/80">
          {t('advisor.sidebar.history')}
        </p>
        <ul className="space-y-0.5">
          <li>
            <button
              type="button"
              data-testid="advisor-chat-current"
              aria-current={viewingId === null ? 'page' : undefined}
              onClick={() => select(null)}
              className={itemClass(viewingId === null)}
            >
              <ChatCircle size={16} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{liveTitle}</span>
            </button>
          </li>
          {conversations.map((conversation) => (
            <li key={conversation.id} className="relative">
              <button
                type="button"
                aria-current={viewingId === conversation.id ? 'page' : undefined}
                onClick={() => select(conversation.id)}
                className={cn(itemClass(viewingId === conversation.id), 'pr-8')}
              >
                <ChatCircle size={16} className="shrink-0 opacity-60" aria-hidden="true" />
                <span className="truncate">{conversation.title}</span>
              </button>
              <button
                type="button"
                aria-label={t('advisor.sidebar.delete')}
                title={t('advisor.sidebar.delete')}
                onClick={() => remove(conversation.id)}
                className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-text-secondary opacity-0 transition-opacity duration-150 hover:bg-surface-rail hover:text-text-primary focus:opacity-100 [li:hover_&]:opacity-100"
              >
                <X size={13} weight="bold" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
        {conversations.length === 0 ? (
          <p className="px-2.5 pt-2 text-xs leading-relaxed text-text-secondary/75">{t('advisor.sidebar.empty')}</p>
        ) : null}
      </nav>

      <div className="border-t border-border-subtle p-2">
        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            data-testid="bonko-auth-trigger"
            onClick={() => setAuthModalOpen(true)}
            className="inline-flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-sm text-text-primary transition-colors duration-150 hover:bg-surface-card/70"
          >
            {user ? (
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-text-primary text-xs font-semibold uppercase text-surface-canvas">
                {user.username.slice(0, 1)}
              </span>
            ) : (
              <UserCircle size={22} className="shrink-0 text-text-secondary" aria-hidden="true" />
            )}
            <span className="truncate">{user ? user.username : t('advisor.controls.signIn')}</span>
          </button>
          <IconButton label={t('advisor.controls.language')} onClick={toggleLocale} testId="locale-toggle">
            <Translate size={16} aria-hidden="true" />
            <span className="font-mono text-[11px] font-semibold">{locale === 'en' ? 'EN' : 'DE'}</span>
          </IconButton>
          <IconButton label={t('advisor.controls.theme')} onClick={toggleTheme} testId="theme-toggle">
            {resolvedTheme === 'dark' ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
          </IconButton>
          <IconButton
            label={t('advisor.controls.settings')}
            onClick={() => (onOpenSettings ? onOpenSettings() : setSettingsOpen(true))}
            testId="settings-trigger"
          >
            <GearSix size={17} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

function DetailsPanel({ onClose }: { readonly onClose: () => void }) {
  const { t } = useTranslation('workspace');
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-border-subtle px-4">
        <h2 className="text-sm font-semibold text-text-primary">{t('advisor.panel.title')}</h2>
        <IconButton label={t('advisor.details.hide')} onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <AdvisorActivityPanel />
        <p className="mt-8 text-xs leading-relaxed text-text-secondary/80">{t('advisor.panel.disclaimer')}</p>
      </div>
    </div>
  );
}

function CenteredCard({
  icon,
  title,
  body,
  action,
  testId,
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly body: string;
  readonly action: React.ReactNode;
  readonly testId: string;
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-10">
      <div data-testid={testId} className="advisor-enter w-full max-w-md text-center">
        <div className="mx-auto mb-5 flex h-12 w-12 items-center justify-center">{icon}</div>
        <h1 className="text-2xl font-semibold tracking-tight text-text-primary">{title}</h1>
        <p className="mx-auto mt-2 max-w-sm text-[15px] leading-relaxed text-text-secondary">{body}</p>
        <div className="mt-6 flex justify-center">{action}</div>
      </div>
    </div>
  );
}

export function AdvisorWorkspace({
  onNavigateHome,
  onOpenSettings,
  onLocaleChanged,
  voiceDock,
  legacyPanel,
  overlays,
}: AdvisorWorkspaceProps) {
  const { t, i18n } = useTranslation('workspace');
  const phase = useAdvisorPhase();
  const { startError, restart } = useAdvisorAutoStart();
  const uiLocale = useUiStore((s) => s.locale);
  const liveTurns = useBonkoStore((s) => s.turns);
  const setAuthModalOpen = useBonkoStore((s) => s.setAuthModalOpen);
  const bootstrap = useBonkoStore((s) => s.bootstrap);
  const legacySessionActive = useFoundingStore(
    (s) => s.session !== null && s.session.engine !== 'bonko',
  );
  const archive = useAdvisorHistoryStore((s) => s.archive);
  const viewingId = useAdvisorHistoryStore((s) => s.viewingId);
  const viewedConversation = useAdvisorHistoryStore((s) =>
    s.viewingId ? (s.conversations.find((c) => c.id === s.viewingId) ?? null) : null,
  );
  const view = useAdvisorHistoryStore((s) => s.view);

  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const isWide = useMediaQuery('(min-width: 1280px)');
  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = React.useState(false);
  const [detailsOpen, setDetailsOpen] = React.useState(isWide);
  const [voiceOpen, setVoiceOpen] = React.useState(false);

  // Keep i18n in step with the persisted UI locale.
  React.useEffect(() => {
    if (uiLocale !== i18n.language) {
      void i18n.changeLanguage(uiLocale);
    }
  }, [uiLocale, i18n]);

  const signedIn = phase !== 'signin' && phase !== 'offline';
  const canStartNew = signedIn && phase !== 'starting';

  const handleNewChat = () => {
    setMobileSidebarOpen(false);
    archive(liveTurns, t('advisor.newConversation'));
    view(null);
    restart();
  };

  const sidebarProps = {
    onNewChat: handleNewChat,
    canStartNew,
    onOpenSettings,
    onLocaleChanged,
    onNavigateHome,
  };

  const title = viewedConversation
    ? viewedConversation.title
    : conversationTitle(liveTurns, t('advisor.newConversation'));

  let main: React.ReactNode;
  if (legacySessionActive && legacyPanel) {
    main = <div className="min-h-0 flex-1 overflow-y-auto">{legacyPanel}</div>;
  } else if (phase === 'offline') {
    main = (
      <CenteredCard
        testId="advisor-offline"
        icon={<PlugsConnected size={34} weight="duotone" className="text-status-blocked-fg" aria-hidden="true" />}
        title={t('advisor.offline.title')}
        body={t('advisor.offline.body')}
        action={
          <Button type="button" variant="primary" className="rounded-full px-5" onClick={() => void bootstrap()}>
            <ArrowClockwise size={16} weight="bold" aria-hidden="true" />
            {t('advisor.offline.retry')}
          </Button>
        }
      />
    );
  } else if (phase === 'signin') {
    main = (
      <CenteredCard
        testId="bonko-signin-card"
        icon={<AdvisorAvatar className="h-12 w-12 rounded-2xl text-lg" />}
        title={t('advisor.signIn.title')}
        body={t('advisor.signIn.body')}
        action={
          <Button
            type="button"
            variant="primary"
            data-testid="bonko-open-auth-btn"
            className="rounded-full px-5"
            onClick={() => setAuthModalOpen(true)}
          >
            <SignIn size={16} weight="bold" aria-hidden="true" />
            {t('advisor.signIn.action')}
          </Button>
        }
      />
    );
  } else if (viewedConversation) {
    main = (
      <>
        <AdvisorConversation startError={null} onRestart={restart} archivedTurns={viewedConversation.turns} />
        <div className="shrink-0 px-3 pb-4 sm:px-6">
          <div className="mx-auto flex w-full max-w-[48rem] flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-surface-rail px-4 py-3">
            <p className="text-sm text-text-secondary">{t('advisor.archived.banner')}</p>
            <Button type="button" size="sm" variant="primary" className="rounded-full px-4" onClick={() => view(null)}>
              {t('advisor.archived.back')}
            </Button>
          </div>
        </div>
      </>
    );
  } else {
    main = (
      <>
        <AdvisorConversation startError={startError} onRestart={restart} />
        {voiceOpen && voiceDock ? (
          <div className="shrink-0 px-3 sm:px-6">
            <div className="mx-auto w-full max-w-[48rem] overflow-hidden rounded-2xl border border-border-subtle bg-surface-rail">
              {voiceDock}
            </div>
          </div>
        ) : null}
        <AdvisorComposer
          voiceOpen={voiceOpen}
          onToggleVoice={voiceDock ? () => setVoiceOpen((open) => !open) : undefined}
        />
      </>
    );
  }

  const showSidebarToggle = !isDesktop || !sidebarOpen;

  return (
    <div
      data-testid="advisor-workspace"
      className="flex h-dvh w-full overflow-hidden bg-surface-canvas text-text-primary"
    >
      {isDesktop && sidebarOpen ? (
        <aside className="w-[264px] shrink-0 border-r border-border-subtle bg-surface-rail">
          <ChatSidebar {...sidebarProps} onCollapse={() => setSidebarOpen(false)} />
        </aside>
      ) : null}

      <main id="main-content" className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-1.5 px-3 sm:px-4">
          {showSidebarToggle ? (
            <IconButton
              label={t('advisor.sidebar.expand')}
              testId="advisor-sidebar-expand"
              onClick={() => (isDesktop ? setSidebarOpen(true) : setMobileSidebarOpen(true))}
            >
              <SidebarSimple size={18} aria-hidden="true" />
            </IconButton>
          ) : null}
          {showSidebarToggle && signedIn ? (
            <IconButton label={t('advisor.newConversation')} onClick={handleNewChat}>
              <NotePencil size={18} aria-hidden="true" />
            </IconButton>
          ) : null}
          <h2
            data-testid="advisor-chat-title"
            className="min-w-0 flex-1 truncate px-1 text-[15px] font-medium text-text-primary"
          >
            {signedIn ? title : t('advisor.name')}
          </h2>
          {viewingId === null ? <StatusPill phase={phase} /> : null}
          {signedIn ? (
            <IconButton
              label={detailsOpen ? t('advisor.details.hide') : t('advisor.details.show')}
              pressed={detailsOpen}
              onClick={() => setDetailsOpen((open) => !open)}
              testId="advisor-panel-trigger"
            >
              <SidebarSimple size={18} className="-scale-x-100" aria-hidden="true" />
            </IconButton>
          ) : null}
        </header>

        {main}
      </main>

      {signedIn && detailsOpen && isWide ? (
        <aside
          aria-label={t('advisor.panel.title')}
          className="w-[320px] shrink-0 border-l border-border-subtle bg-surface-canvas"
        >
          <DetailsPanel onClose={() => setDetailsOpen(false)} />
        </aside>
      ) : null}

      <Sheet open={!isWide && signedIn && detailsOpen} onOpenChange={setDetailsOpen}>
        <SheetContent side="right" className="w-[min(92vw,360px)] bg-surface-canvas p-0">
          <SheetTitle className="sr-only">{t('advisor.panel.title')}</SheetTitle>
          <SheetDescription className="sr-only">{t('advisor.tagline')}</SheetDescription>
          <DetailsPanel onClose={() => setDetailsOpen(false)} />
        </SheetContent>
      </Sheet>

      <Sheet open={!isDesktop && mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
        <SheetContent side="left" className="w-[min(86vw,300px)] bg-surface-rail p-0">
          <SheetTitle className="sr-only">{t('advisor.sidebar.history')}</SheetTitle>
          <SheetDescription className="sr-only">{t('advisor.tagline')}</SheetDescription>
          <ChatSidebar {...sidebarProps} onAfterSelect={() => setMobileSidebarOpen(false)} />
        </SheetContent>
      </Sheet>

      {overlays}
    </div>
  );
}
