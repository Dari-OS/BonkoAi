import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '@/i18n';
import { useWorkflowStore } from '@/stores/workflowStore';
import { FactProposalCard } from '../FactProposalCard';
import { ToolCallStatusRow } from '../ToolCallStatusRow';

describe('ToolCallStatusRow and FactProposalCard', () => {
  beforeEach(async () => {
    useWorkflowStore.getState().resetWorkflow({ clearStorage: true });
    await i18n.changeLanguage('de-AT');
  });

  it('renders tool call status states and reverts workflow facts via Undo while sending override when connected', async () => {
    const user = userEvent.setup();
    const onSendControl = vi.fn();

    act(() => {
      useWorkflowStore.getState().applyPatch({
        baseVersion: 0,
        newVersion: 1,
        updatedAt: '2026-04-10T09:05:00.000Z',
        lastMutationId: 'mut-fg-1',
        triggeredByToolCallId: 'tc-fg-1',
        factChanges: {
          tradeCategory: 'freies_gewerbe',
          activityDescription: 'IT-Beratung',
        },
      });
    });

    expect(useWorkflowStore.getState().facts.tradeCategory).toBe('freies_gewerbe');

    render(
      <div>
        <ToolCallStatusRow
          toolCall={{
            toolCallId: 'tc-running',
            toolName: 'lookup_gisa_trade',
            status: 'running',
            startedAtMs: 1_700_000_000_000,
            undoMutationId: 'mut-running',
          }}
        />
        <ToolCallStatusRow
          toolCall={{
            toolCallId: 'tc-fg-1',
            toolName: 'update_workflow_facts',
            status: 'succeeded',
            startedAtMs: 1_700_000_000_000,
            finishedAtMs: 1_700_000_000_500,
            affectedStepIds: ['activity_classification', 'gewerbeanmeldung_gisa'],
            undoMutationId: 'mut-fg-1',
          }}
          isConnected
          onSendControl={onSendControl}
        />
        <ToolCallStatusRow
          toolCall={{
            toolCallId: 'tc-custom-fail',
            toolName: 'custom_check',
            status: 'failed',
            startedAtMs: 1_700_000_001_000,
            errorCode: 'GISA_TIMEOUT',
          }}
        />
      </div>,
    );

    expect(screen.getByTestId('tool-call-tc-running')).toHaveTextContent('Gewerbeart geprüft');
    expect(screen.getByTestId('tool-call-tc-running')).toHaveTextContent('Läuft');
    expect(screen.queryByTestId('tool-undo-tc-running')).not.toBeInTheDocument();

    const succeededRow = screen.getByTestId('tool-call-tc-fg-1');
    expect(succeededRow).toHaveTextContent('Falldaten aktualisiert');
    expect(succeededRow).toHaveTextContent('Aktualisiert');
    expect(succeededRow).toHaveTextContent('Tätigkeit rechtlich einordnen');

    const failedRow = screen.getByTestId('tool-call-tc-custom-fail');
    expect(failedRow).toHaveTextContent('Werkzeug: custom_check');
    expect(failedRow).toHaveTextContent('Fehlgeschlagen');
    expect(failedRow).toHaveTextContent('GISA_TIMEOUT');

    const undoButton = screen.getByTestId('tool-undo-tc-fg-1');
    await user.click(undoButton);

    expect(useWorkflowStore.getState().facts.tradeCategory).toBe('unknown');
    expect(useWorkflowStore.getState().facts.activityDescription).toBeNull();
    expect(undoButton).toBeDisabled();
    expect(undoButton).toHaveTextContent('Rückgängig gemacht');

    expect(onSendControl).toHaveBeenCalledWith({
      type: 'workflow.fact_override',
      payload: expect.objectContaining({
        baseVersion: 1,
        lockFacts: false,
        changes: {
          tradeCategory: 'unknown',
          activityDescription: null,
        },
      }),
    });
  });

  it('handles FactProposalCard Keep Current (reject) without overwriting locked fact', async () => {
    const user = userEvent.setup();
    const onSendControl = vi.fn();

    act(() => {
      useWorkflowStore.getState().applyOptimisticFactOverride({
        changes: { expectedAnnualGrossRevenueEur: 40000 },
        lockFacts: true,
      });
      useWorkflowStore.getState().applyFactProposal({
        proposalId: 'prop-keep-1',
        factKey: 'expectedAnnualGrossRevenueEur',
        proposedValue: 58000,
        rationale: 'Im Gespräch wurden 58.000 EUR erwähnt.',
      });
    });

    const proposal = useWorkflowStore.getState().factProposals[0];
    render(
      <FactProposalCard
        proposal={proposal}
        isConnected
        onSendControl={onSendControl}
      />,
    );

    const card = screen.getByTestId('fact-proposal-prop-keep-1');
    expect(card).toHaveTextContent('Erwarteter Jahresumsatz brutto (EUR)');
    expect(card).toHaveTextContent('40.000');
    expect(card).toHaveTextContent('58.000');
    expect(card).toHaveTextContent('Im Gespräch wurden 58.000 EUR erwähnt.');

    await user.click(screen.getByTestId('fact-proposal-reject-prop-keep-1'));

    expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBe(40000);
    expect(useWorkflowStore.getState().factProposals).toHaveLength(0);
    expect(onSendControl).not.toHaveBeenCalled();
  });

  it('handles FactProposalCard Accept by updating workflowStore and sending locked override when connected', async () => {
    const user = userEvent.setup();
    const onSendControl = vi.fn();

    act(() => {
      useWorkflowStore.getState().applyOptimisticFactOverride({
        changes: { expectedAnnualGrossRevenueEur: 40000 },
        lockFacts: true,
      });
      useWorkflowStore.getState().applyFactProposal({
        proposalId: 'prop-accept-1',
        factKey: 'expectedAnnualGrossRevenueEur',
        proposedValue: 52000,
        rationale: 'Aktualisierte Jahresprognose aus dem Gespräch.',
      });
    });

    const proposal = useWorkflowStore.getState().factProposals[0];
    render(
      <FactProposalCard
        proposal={proposal}
        isConnected
        onSendControl={onSendControl}
      />,
    );

    await user.click(screen.getByTestId('fact-proposal-accept-prop-accept-1'));

    expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBe(52000);
    expect(useWorkflowStore.getState().userLockedFacts).toContain('expectedAnnualGrossRevenueEur');
    expect(useWorkflowStore.getState().factProposals).toHaveLength(0);
    expect(onSendControl).toHaveBeenCalledWith({
      type: 'workflow.fact_override',
      payload: expect.objectContaining({
        lockFacts: true,
        changes: { expectedAnnualGrossRevenueEur: 52000 },
      }),
    });
  });
});
