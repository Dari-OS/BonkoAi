import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gruendungEinzelunternehmen, DEFAULT_EINZELUNTERNEHMEN_FACTS } from '@/domain/einzelunternehmen';
import { WORKFLOW_DRAFT_STORAGE_KEY, useWorkflowStore } from '@/stores';
import { ReturnSessionDeltaBanner } from '../ReturnSessionDeltaBanner';
import { WorkspaceTestProviders, resetWorkspaceStores } from './testHelpers';

describe('ReturnSessionDeltaBanner', () => {
  beforeEach(() => {
    resetWorkspaceStores();
  });

  it('stays hidden when elapsed time is under 24 hours', () => {
    const baseFacts = {
      ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
      tradeCategory: 'freies_gewerbe' as const,
    };
    const resolved = gruendungEinzelunternehmen(
      baseFacts,
      {
        gewerbeanmeldung_gisa: {
          status: 'async_waiting',
          submittedAt: '2026-04-09T12:00:00.000Z',
          updatedBy: 'user',
        },
      },
      { nowIso: '2026-04-09T12:00:00.000Z' },
    );

    window.localStorage.setItem(
      WORKFLOW_DRAFT_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: '2026-04-09T12:00:00.000Z',
        lastVisitedAt: '2026-04-09T12:00:00.000Z',
        version: 1,
        updatedAt: '2026-04-09T12:00:00.000Z',
        facts: baseFacts,
        userLockedFacts: [],
        steps: resolved.steps,
        activeStepId: resolved.activeStepId,
      }),
    );

    useWorkflowStore.getState().hydrateDraft('2026-04-10T06:00:00.000Z'); // 18h later

    render(
      <WorkspaceTestProviders>
        <ReturnSessionDeltaBanner />
      </WorkspaceTestProviders>,
    );

    expect(screen.queryByTestId('return-delta-banner')).not.toBeInTheDocument();
  });

  it('renders elapsed days vs expected range for waiting steps after >= 24h and dismisses cleanly', async () => {
    const user = userEvent.setup();
    const onOpenTracker = vi.fn();
    const baseFacts = {
      ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
      tradeCategory: 'zuverlaessigkeitsgewerbe_95' as const,
      qualificationProof: 'available' as const,
      vatRegime: 'kleinunternehmer' as const,
    };

    const resolved = gruendungEinzelunternehmen(
      baseFacts,
      {
        gewerbeanmeldung_gisa: {
          status: 'blocked_waiting',
          submittedAt: '2026-04-01T10:00:00.000Z',
          updatedAt: '2026-04-01T10:00:00.000Z',
          updatedBy: 'user',
        },
        svs_registration: {
          status: 'async_waiting',
          submittedAt: '2026-04-02T10:00:00.000Z',
          updatedAt: '2026-04-02T10:00:00.000Z',
          updatedBy: 'user',
        },
      },
      { nowIso: '2026-04-02T10:00:00.000Z' },
    );

    window.localStorage.setItem(
      WORKFLOW_DRAFT_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: '2026-04-05T10:00:00.000Z',
        lastVisitedAt: '2026-04-05T10:00:00.000Z',
        version: 2,
        updatedAt: '2026-04-05T10:00:00.000Z',
        facts: baseFacts,
        userLockedFacts: [],
        steps: resolved.steps,
        activeStepId: resolved.activeStepId,
      }),
    );

    useWorkflowStore.getState().hydrateDraft('2026-04-12T10:00:00.000Z'); // 7 days later

    render(
      <WorkspaceTestProviders>
        <ReturnSessionDeltaBanner onOpenTracker={onOpenTracker} />
      </WorkspaceTestProviders>,
    );

    const banner = screen.getByTestId('return-delta-banner');
    expect(banner).toHaveTextContent('Willkommen zurück im Gründungsakt');
    expect(banner).toHaveTextContent('Es warten 2 offene Behördenrückmeldungen');

    const gisaItem = screen.getByTestId('return-delta-item-gewerbeanmeldung_gisa');
    expect(gisaItem).toHaveTextContent('Tag 11 (üblich 14 bis 90 Tage)');
    expect(gisaItem).toHaveTextContent('Gesperrt (Bescheid)');

    const svsItem = screen.getByTestId('return-delta-item-svs_registration');
    expect(svsItem).toHaveTextContent('Tag 10 (üblich 7 bis 30 Tage)');
    expect(svsItem).toHaveTextContent('Behörde läuft');

    await user.click(screen.getByTestId('return-delta-open-tracker'));
    expect(onOpenTracker).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('return-delta-dismiss'));
    expect(screen.queryByTestId('return-delta-banner')).not.toBeInTheDocument();
  });
});
