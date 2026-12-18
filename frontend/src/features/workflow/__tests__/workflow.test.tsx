import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import type { WorkflowSnapshotPayload } from '@/contracts/workflow';
import {
  DEFAULT_EINZELUNTERNEHMEN_FACTS,
  gruendungEinzelunternehmen,
  type StepOverridesMap,
} from '@/domain/einzelunternehmen';
import i18n, { initI18n } from '@/i18n';
import {
  SessionMachineProvider,
  sessionSystemMachine,
  useSessionActorRef,
} from '@/machines';
import { MockRealtimeSessionAdapter, MockSessionApiClient } from '@/mocks';
import { useWorkflowStore } from '@/stores/workflowStore';
import {
  CaseProfileDrawer,
  LegalDisclaimerFooter,
  PendingAuthoritiesTray,
  PhaseAccordionList,
  ProcessTrackerRail,
  downloadIcsFile,
} from '../index';

function renderWithI18n(ui: React.ReactElement) {
  initI18n('de-AT');
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

function seedSevenStateSnapshot() {
  const facts = {
    ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
    businessStartDate: '2026-05-01',
    citizenshipGroup: 'at' as const,
    idAustriaStatus: 'full' as const, // id_austria_setup -> skipped_by_branch
    isFirstTimeFounder: true,
    tradeCategory: 'zuverlaessigkeitsgewerbe_95' as const,
    qualificationProof: 'available' as const, // qualification_proof -> completed
    vatRegime: 'regelbesteuerung' as const,
    hasEuCrossBorderServices: true,
    finanzamtRequestedClarification: null, // finanzamt_clarification -> optional_inactive
    plansEmployees: false, // oegk_elda_employees -> optional_inactive
    wantsFantasyName: false, // firmenbuch_eu -> optional_inactive
  };

  const overrides: StepOverridesMap = {
    neufog_neufoe2: { status: 'completed', updatedBy: 'user' },
    gewerbeanmeldung_gisa: {
      status: 'blocked_waiting',
      referenceNumber: 'BH-95-2026-8831',
      submittedAt: '2026-04-01T09:00:00.000Z',
      updatedBy: 'agent',
    },
    svs_registration: {
      status: 'async_waiting',
      submittedAt: '2026-04-05T09:00:00.000Z',
      updatedBy: 'agent',
    },
    finanzonline_databox_setup: {
      status: 'active',
      updatedBy: 'agent',
    },
    // finanzamt_verf24 stays action_required, uid_and_ezustellung stays action_required
  };

  const resolved = gruendungEinzelunternehmen(facts, overrides, {
    nowIso: '2026-04-10T09:00:00.000Z',
  });

  const snapshot: WorkflowSnapshotPayload = {
    version: 4,
    updatedAt: '2026-04-10T09:00:00.000Z',
    facts,
    userLockedFacts: ['tradeCategory'],
    steps: resolved.steps,
    legalStatus: resolved.legalStatus,
    activeStepId: resolved.activeStepId,
  };

  useWorkflowStore.getState().applySnapshot(snapshot);
}

describe('workflow feature UI', () => {
  beforeEach(() => {
    localStorage.clear();
    void i18n.changeLanguage('de-AT');
    useWorkflowStore.getState().resetWorkflow({
      nowIso: '2026-04-01T09:00:00.000Z',
      clearStorage: true,
    });
  });

  it('renders all 5 phases (00..04) and all 7 WorkflowStepStatus labels with glossary popovers', async () => {
    const user = userEvent.setup();
    seedSevenStateSnapshot();

    renderWithI18n(
      <PhaseAccordionList
        defaultOpenPhases={[0, 1, 2, 3, 4]}
        nowMs={Date.parse('2026-04-10T09:00:00.000Z')}
      />,
    );

    // 5 numbered phases (00..04)
    expect(screen.getByTestId('workflow-phase-0')).toHaveTextContent('00');
    expect(screen.getByTestId('workflow-phase-1')).toHaveTextContent('01');
    expect(screen.getByTestId('workflow-phase-2')).toHaveTextContent('02');
    expect(screen.getByTestId('workflow-phase-3')).toHaveTextContent('03');
    expect(screen.getByTestId('workflow-phase-4')).toHaveTextContent('04');

    // Verify all 7 statuses are present on the rendered steps
    expect(screen.getByTestId('workflow-step-id_austria_setup')).toHaveAttribute(
      'data-status',
      'skipped_by_branch',
    );
    expect(screen.getByTestId('workflow-step-neufog_neufoe2')).toHaveAttribute(
      'data-status',
      'completed',
    );
    expect(screen.getByTestId('workflow-step-gewerbeanmeldung_gisa')).toHaveAttribute(
      'data-status',
      'blocked_waiting',
    );
    expect(screen.getByTestId('workflow-step-svs_registration')).toHaveAttribute(
      'data-status',
      'async_waiting',
    );
    expect(screen.getByTestId('workflow-step-finanzonline_databox_setup')).toHaveAttribute(
      'data-status',
      'active',
    );
    expect(screen.getByTestId('workflow-step-finanzamt_verf24')).toHaveAttribute(
      'data-status',
      'action_required',
    );
    expect(screen.getByTestId('workflow-step-oegk_elda_employees')).toHaveAttribute(
      'data-status',
      'optional_inactive',
    );

    // Portal links enforce noopener noreferrer
    const stepRow = screen.getByTestId('workflow-step-gewerbeanmeldung_gisa');
    const portalLink = within(stepRow).getByRole('link');
    expect(portalLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(portalLink).toHaveAttribute('href', 'https://www.usp.gv.at');

    // Glossary term tap popover shows official + gloss + where
    const glossaryBtn = screen.getByTestId('glossary-trigger-gewerbeanmeldung_gisa-gisa');
    await user.click(glossaryBtn);
    expect(
      await screen.findByText(/Zentrales österreichisches Gewerberegister/i),
    ).toBeInTheDocument();
    expect(screen.getByText('USP / gisa.gv.at')).toBeInTheDocument();
  });

  it('distinguishes blocking WAIT_FOR from non-blocking ASYNC_WAIT, computes elapsed days, overdue tip, and triggers verify document', async () => {
    const user = userEvent.setup();
    const onVerify = vi.fn();

    const facts = {
      ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
      idAustriaStatus: 'full' as const,
      isFirstTimeFounder: true,
      tradeCategory: 'zuverlaessigkeitsgewerbe_95' as const,
      qualificationProof: 'available' as const,
      vatRegime: 'regelbesteuerung' as const,
    };

    // Start dates so GISA (max 90d) is overdue at day 95 and SVS (max 30d) is day 6
    const resolved = gruendungEinzelunternehmen(
      facts,
      {
        gewerbeanmeldung_gisa: {
          status: 'blocked_waiting',
          submittedAt: '2026-01-01T00:00:00.000Z',
          referenceNumber: 'BH-95-OVERDUE',
          updatedBy: 'agent',
        },
        svs_registration: {
          status: 'async_waiting',
          submittedAt: '2026-03-31T00:00:00.000Z',
          updatedBy: 'agent',
        },
      },
      { nowIso: '2026-04-05T00:00:00.000Z' },
    );

    useWorkflowStore.getState().applySnapshot({
      version: 2,
      updatedAt: '2026-04-05T00:00:00.000Z',
      facts,
      userLockedFacts: [],
      steps: resolved.steps,
      legalStatus: resolved.legalStatus,
      activeStepId: resolved.activeStepId,
    });

    const nowMs = Date.parse('2026-04-05T00:00:00.000Z');
    renderWithI18n(
      <PendingAuthoritiesTray
        nowMs={nowMs}
        onRequestDocumentVerify={onVerify}
      />,
    );

    const gisaCard = screen.getByTestId('pending-authority-gewerbeanmeldung_gisa');
    const svsCard = screen.getByTestId('pending-authority-svs_registration');

    expect(gisaCard).toHaveAttribute('data-wait-kind', 'wait_for');
    expect(gisaCard).toHaveTextContent('Blockierend');
    expect(gisaCard).toHaveTextContent(/§ 95 Zuverlässigkeitsgewerbe/);
    expect(gisaCard).toHaveTextContent('BH-95-OVERDUE');
    expect(gisaCard).toHaveTextContent('Tag 95');
    expect(gisaCard).toHaveTextContent('5 Tage überfällig');

    expect(svsCard).toHaveAttribute('data-wait-kind', 'async_wait');
    expect(svsCard).toHaveTextContent('Laufend (nicht blockierend)');
    expect(svsCard).toHaveTextContent('Tag 6');

    await user.click(screen.getByTestId('tray-verify-camera-gewerbeanmeldung_gisa'));
    expect(onVerify).toHaveBeenCalledWith('gewerbeanmeldung_gisa', 'camera');

    await user.click(screen.getByTestId('tray-verify-screen-svs_registration'));
    expect(onVerify).toHaveBeenCalledWith('svs_registration', 'screen');
  });

  it('acknowledges step receipt inline with reference number and dispatches workflow.step_acknowledge when connected', async () => {
    const user = userEvent.setup();
    seedSevenStateSnapshot();

    const adapter = new MockRealtimeSessionAdapter({
      latencyMs: 0,
      autoRespondToText: false,
    });
    const apiClient = new MockSessionApiClient({ latencyMs: 0 });
    const published: Array<{ type: string; payload: unknown }> = [];

    renderWithI18n(
      <SessionMachineProvider
        logic={sessionSystemMachine}
        input={{
          apiClient,
          adapter,
          sinks: {
            onClientControlPublished: (event) => {
              published.push({ type: event.type, payload: event.payload });
            },
          },
          requestMediaPermissions: async () => ({
            audioGranted: false,
            videoGranted: false,
          }),
        }}
      >
        <ProcessTrackerRail />
      </SessionMachineProvider>,
    );

    // Inline mark-received on workflow step row updates store cleanly
    await user.click(screen.getByTestId('step-mark-received-gewerbeanmeldung_gisa'));
    const refInput = screen.getByTestId('step-ref-input-gewerbeanmeldung_gisa');
    await user.clear(refInput);
    await user.type(refInput, 'GISA-2026-99881');
    await user.click(screen.getByTestId('step-confirm-received-gewerbeanmeldung_gisa'));

    const updatedStep = useWorkflowStore.getState().steps.gewerbeanmeldung_gisa;
    expect(updatedStep.status).toBe('completed');
    expect(updatedStep.updatedBy).toBe('user');
    // Offline/disconnected does not crash and keeps local state authoritative
    expect(published).toHaveLength(0);
  });

  it('dispatches workflow.step_acknowledge over SessionMachineContext when connected', async () => {
    const user = userEvent.setup();
    seedSevenStateSnapshot();

    const adapter = new MockRealtimeSessionAdapter({
      latencyMs: 0,
      autoRespondToText: false,
    });
    const apiClient = new MockSessionApiClient({ latencyMs: 0 });
    const published: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const onVerify = vi.fn();

    function ConnectTrigger() {
      const actor = useSessionActorRef();
      return (
        <button
          type="button"
          data-testid="test-connect"
          onClick={() => actor.send({ type: 'START_SESSION', requestedModalities: ['text'] })}
        >
          Connect
        </button>
      );
    }

    renderWithI18n(
      <SessionMachineProvider
        logic={sessionSystemMachine}
        input={{
          apiClient,
          adapter,
          sinks: {
            onClientControlPublished: (event) => {
              published.push({
                type: event.type,
                payload: event.payload as Record<string, unknown>,
              });
            },
          },
          requestMediaPermissions: async () => ({
            audioGranted: false,
            videoGranted: false,
          }),
        }}
      >
        <ConnectTrigger />
        <ProcessTrackerRail onRequestDocumentVerify={onVerify} />
      </SessionMachineProvider>,
    );

    await user.click(screen.getByTestId('test-connect'));
    await waitFor(() => expect(adapter.isConnected()).toBe(true));

    await user.click(screen.getByTestId('step-mark-received-svs_registration'));
    await user.click(screen.getByTestId('step-confirm-received-svs_registration'));

    expect(published).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'workflow.step_acknowledge',
          payload: expect.objectContaining({
            stepId: 'svs_registration',
            targetStatus: 'completed',
          }),
        }),
      ]),
    );

    // Verify document popover action fires callback cleanly
    await user.click(screen.getByTestId('step-verify-doc-finanzonline_databox_setup'));
    await user.click(screen.getByTestId('step-verify-screen-finanzonline_databox_setup'));
    expect(onVerify).toHaveBeenCalledWith('finanzonline_databox_setup', 'screen');
  });

  it('previews non-destructive fact override diff in CaseProfileDrawer, applies with user lock, and exports valid .ics', async () => {
    const user = userEvent.setup();
    seedSevenStateSnapshot();

    const onCommitted = vi.fn();
    const onIcsExported = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:bonko-test-ics');
    URL.revokeObjectURL = vi.fn();

    try {
      renderWithI18n(
        <CaseProfileDrawer
          open={true}
          onOpenChange={() => {}}
          onFactOverrideCommitted={onCommitted}
          onIcsExported={onIcsExported}
        />,
      );

      expect(screen.getByTestId('case-profile-drawer')).toBeInTheDocument();
      const diffPreview = screen.getByTestId('fact-diff-preview');
      expect(diffPreview).toHaveTextContent('Keine ungespeicherten Änderungen.');

      // Toggle fantasy name switch -> triggers Firmenbuch step diff without mutating store yet
      const fantasySwitch = screen.getByTestId('fact-switch-wantsFantasyName');
      await user.click(fantasySwitch);

      expect(useWorkflowStore.getState().facts.wantsFantasyName).toBe(false);
      expect(screen.getByTestId('fact-diff-step-firmenbuch_eu')).toBeInTheDocument();

      // Update gross revenue above Firmenbuch / Kleinunternehmer thresholds
      const revInput = screen.getByTestId('fact-input-expectedAnnualGrossRevenueEur');
      fireEvent.change(revInput, { target: { value: '42000' } });

      // Apply changes -> updates workflowStore and locks changed facts
      await user.click(screen.getByTestId('fact-diff-apply'));

      expect(onCommitted).toHaveBeenCalledTimes(1);
      expect(useWorkflowStore.getState().facts.wantsFantasyName).toBe(true);
      expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBe(42000);
      expect(useWorkflowStore.getState().userLockedFacts).toContain('wantsFantasyName');
      expect(useWorkflowStore.getState().steps.firmenbuch_eu.status).toBe('action_required');

      // Export .ics from drawer
      await user.click(screen.getByTestId('drawer-ics-export-btn'));
      expect(onIcsExported).toHaveBeenCalledTimes(1);
      const icsText = onIcsExported.mock.calls[0][0] as string;
      expect(icsText).toContain('BEGIN:VCALENDAR');
      expect(icsText).toContain('UID:svs_1m-20260531@bonko.at');
      expect(icsText).toContain('UID:finanzamt_verf24_1m-20260531@bonko.at');
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it('triggers .ics download from ProcessTrackerRail button and renders LegalDisclaimerFooter phishing popover', async () => {
    const user = userEvent.setup();
    seedSevenStateSnapshot();

    const onIcsExported = vi.fn();
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation((event?: unknown) => {
        void event;
      });
    // Prevent jsdom navigation on anchor click when createObjectURL is unavailable
    const anchorPrevent = (event: MouseEvent) => {
      if (event.target instanceof HTMLAnchorElement && event.target.download) {
        event.preventDefault();
      }
    };
    document.addEventListener('click', anchorPrevent);

    try {
      renderWithI18n(
        <ProcessTrackerRail
          useSessionContext={false}
          onIcsExported={onIcsExported}
        />,
      );

      await user.click(screen.getByTestId('ics-export-btn'));
      expect(onIcsExported).toHaveBeenCalledTimes(1);
      expect(onIcsExported.mock.calls[0][0]).toContain('BEGIN:VEVENT');
      expect(clickSpy).toHaveBeenCalledTimes(1);

      expect(screen.getByTestId('legal-disclaimer-footer')).toHaveTextContent('2026-04-01');
      await user.click(screen.getByTestId('legal-phishing-trigger'));
      expect(
        await screen.findByText(/finanzonline\.bmf\.gv\.at/i),
      ).toBeInTheDocument();
    } finally {
      document.removeEventListener('click', anchorPrevent);
      clickSpy.mockRestore();
    }
  });

  it('builds valid .ics file in downloadIcsFile helper and renders LegalDisclaimerFooter in en', () => {
    initI18n('en');
    void i18n.changeLanguage('en');

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:bonko-en-ics');
    URL.revokeObjectURL = vi.fn();

    try {
      const ics = downloadIcsFile({
        deadlines: [
          { id: 'svs_1m', dueDate: '2026-06-01', labelKey: 'deadlines.svs1m' },
        ],
        locale: 'en',
        calendarName: 'Founding plan',
        summaryLabels: { svs_1m: 'SVS registration deadline' },
        dtStampIso: '2026-05-01T08:00:00.000Z',
      });

      expect(ics).toContain('SUMMARY:SVS registration deadline');
      expect(ics).toContain('DTSTART;VALUE=DATE:20260601');

      render(
        <I18nextProvider i18n={i18n}>
          <LegalDisclaimerFooter />
        </I18nextProvider>,
      );
      expect(screen.getByTestId('legal-disclaimer-footer')).toHaveTextContent('2026-04-01');
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });
});
