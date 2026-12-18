import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '@/stores';
import { WorkspaceShell } from '../WorkspaceShell';
import {
  WorkspaceTestProviders,
  resetWorkspaceStores,
  setViewportMatchMedia,
} from './testHelpers';

function StatefulDraftComposerStub() {
  const draft = useUiStore((s) => s.composerDraft);
  const setDraft = useUiStore((s) => s.setComposerDraft);
  return (
    <input
      data-testid="stub-composer-input"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
    />
  );
}

describe('WorkspaceShell responsive 3-state layout & TopBar actions', () => {
  beforeEach(() => {
    resetWorkspaceStores();
  });

  it('renders collapsible 336px left rail on desktop and toggles locale and theme', async () => {
    const user = userEvent.setup();
    setViewportMatchMedia(1440);

    render(
      <WorkspaceTestProviders>
        <WorkspaceShell
          trackerSlot={<div data-testid="tracker-slot">Tracker Content</div>}
          transcriptSlot={<div data-testid="transcript-slot">Transcript Content</div>}
          videoSlot={<div data-testid="video-slot">Video Content</div>}
          composerSlot={<StatefulDraftComposerStub />}
        />
      </WorkspaceTestProviders>,
    );

    const shell = screen.getByTestId('workspace-shell');
    expect(shell).toHaveAttribute('data-viewport', 'desktop');
    expect(screen.getByTestId('desktop-tracker-rail')).toBeInTheDocument();
    expect(screen.getByTestId('desktop-tracker-rail')).toHaveClass('w-[336px]');

    // Collapse and re-expand desktop rail
    await user.click(screen.getByTestId('desktop-tracker-toggle'));
    expect(screen.queryByTestId('desktop-tracker-rail')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('desktop-tracker-toggle'));
    expect(screen.getByTestId('desktop-tracker-rail')).toBeInTheDocument();

    // Toggle locale DE-AT <-> EN
    await user.click(screen.getByTestId('locale-toggle'));
    await waitFor(() => {
      expect(document.documentElement.lang).toBe('en');
      expect(screen.getByTestId('case-profile-trigger')).toHaveTextContent('Case profile');
    });

    // Toggle light <-> dark theme
    await user.click(screen.getByTestId('theme-toggle'));
    await waitFor(() => {
      expect(document.documentElement.classList.contains('dark')).toBe(true);
    });
  });

  it('opens tablet Sheet from labeled tablet-tracker-trigger, closes on Escape, and restores focus', async () => {
    const user = userEvent.setup();
    setViewportMatchMedia(900);

    render(
      <WorkspaceTestProviders>
        <WorkspaceShell
          trackerSlot={<div data-testid="tracker-slot">Tablet Tracker</div>}
          transcriptSlot={<div data-testid="transcript-slot">Transcript</div>}
          composerSlot={<StatefulDraftComposerStub />}
        />
      </WorkspaceTestProviders>,
    );

    expect(screen.getByTestId('workspace-shell')).toHaveAttribute('data-viewport', 'tablet');
    expect(screen.queryByTestId('desktop-tracker-rail')).not.toBeInTheDocument();

    const trigger = screen.getByTestId('tablet-tracker-trigger');
    expect(trigger).toHaveTextContent('00 Vorbereitung & Zugänge | 0 offene Fristen');

    await user.click(trigger);
    const sheet = await screen.findByTestId('tablet-tracker-sheet');
    expect(sheet).toBeInTheDocument();
    expect(screen.getByTestId('tracker-slot')).toBeVisible();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByTestId('tablet-tracker-sheet')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('switches mobile assistant and workflow tabs using h-dvh without losing composer draft or callbacks', async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    const onOpenCaseProfile = vi.fn();
    setViewportMatchMedia(390);

    render(
      <WorkspaceTestProviders>
        <WorkspaceShell
          trackerSlot={<div data-testid="tracker-slot">Mobile Tracker</div>}
          transcriptSlot={<div data-testid="transcript-slot">Mobile Transcript</div>}
          composerSlot={<StatefulDraftComposerStub />}
          onOpenSettings={onOpenSettings}
          onOpenCaseProfile={onOpenCaseProfile}
        />
      </WorkspaceTestProviders>,
    );

    const shell = screen.getByTestId('workspace-shell');
    expect(shell).toHaveAttribute('data-viewport', 'mobile');
    expect(shell).toHaveClass('h-dvh');

    const bottomNav = screen.getByTestId('mobile-bottom-nav');
    expect(bottomNav).toHaveClass('pb-[env(safe-area-inset-bottom)]');

    const assistantTab = screen.getByTestId('mobile-tab-assistant');
    const workflowTab = screen.getByTestId('mobile-tab-workflow');
    expect(assistantTab).toHaveClass('min-h-11');
    expect(workflowTab).toHaveClass('min-h-11');

    const composerInput = screen.getByTestId('stub-composer-input');
    await user.type(composerInput, 'IT-Beratung Einzelunternehmen');
    expect(composerInput).toHaveValue('IT-Beratung Einzelunternehmen');

    // Switch to workflow tab and back without losing draft
    await user.click(workflowTab);
    expect(screen.getByTestId('mobile-panel-workflow')).toBeVisible();
    expect(screen.getByTestId('mobile-panel-assistant')).not.toBeVisible();

    await user.click(assistantTab);
    expect(screen.getByTestId('mobile-panel-assistant')).toBeVisible();
    expect(screen.getByTestId('stub-composer-input')).toHaveValue('IT-Beratung Einzelunternehmen');

    // TopBar triggers
    await user.click(screen.getByTestId('case-profile-trigger'));
    await user.click(screen.getByTestId('settings-trigger'));
    expect(onOpenCaseProfile).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('toggles between start-session-btn and end-session-btn based on connection state', async () => {
    const user = userEvent.setup();
    setViewportMatchMedia(1440);

    render(
      <WorkspaceTestProviders>
        <WorkspaceShell
          trackerSlot={<div>Tracker</div>}
          transcriptSlot={<div>Transcript</div>}
          composerSlot={<div>Composer</div>}
        />
      </WorkspaceTestProviders>,
    );

    const startBtn = screen.getByTestId('start-session-btn');
    expect(startBtn).toBeInTheDocument();

    await user.click(startBtn);

    await waitFor(() => {
      expect(screen.getByTestId('connection-status-pill')).toHaveTextContent('Verbunden');
      expect(screen.getByTestId('end-session-btn')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('end-session-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('connection-status-pill')).toHaveTextContent('Nicht verbunden');
      expect(screen.getByTestId('start-session-btn')).toBeInTheDocument();
    });
  });
});
