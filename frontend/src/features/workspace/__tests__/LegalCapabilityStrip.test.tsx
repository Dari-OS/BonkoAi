import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useWorkflowStore } from '@/stores';
import { LegalCapabilityStrip } from '../LegalCapabilityStrip';
import { WorkspaceTestProviders, resetWorkspaceStores } from './testHelpers';

describe('LegalCapabilityStrip', () => {
  beforeEach(() => {
    resetWorkspaceStores();
  });

  it('renders 3-state invoicing and work capability transitions with inline statutory citation popovers', async () => {
    const user = userEvent.setup();
    const fixedNowMs = Date.parse('2026-04-10T10:00:00.000Z');

    render(
      <WorkspaceTestProviders>
        <LegalCapabilityStrip nowMs={fixedNowMs} />
      </WorkspaceTestProviders>,
    );

    const workBtn = screen.getByTestId('capability-work');
    const invoicesBtn = screen.getByTestId('capability-invoices');
    expect(workBtn).toHaveTextContent('Arbeiten: Noch nicht');
    expect(invoicesBtn).toHaveTextContent('Rechnungen: Noch nicht');

    // State 2: § 95 Zuverlässigkeitsgewerbe submitted -> blocked_section_95 + invoices not_yet
    act(() => {
      useWorkflowStore.getState().applyOptimisticFactOverride({
        changes: {
          tradeCategory: 'zuverlaessigkeitsgewerbe_95',
          qualificationProof: 'available',
        },
      });
      useWorkflowStore.getState().applyOptimisticStepAcknowledge({
        stepId: 'gewerbeanmeldung_gisa',
        targetStatus: 'async_waiting',
        submittedAt: '2026-04-08T10:00:00.000Z',
      });
    });

    expect(workBtn).toHaveTextContent('Gesperrt (§ 95 GewO)');
    expect(invoicesBtn).toHaveTextContent('Noch nicht');

    await user.click(workBtn);
    const blockedPopover = screen.getByTestId('capability-popover-work');
    expect(blockedPopover).toHaveTextContent('§ 95 GewO');

    // State 3a: Freies Gewerbe filed + Regelbesteuerung without UID -> allowed + limited up to € 400 gross
    act(() => {
      useWorkflowStore.getState().applyOptimisticFactOverride({
        changes: {
          tradeCategory: 'freies_gewerbe',
          vatRegime: 'regelbesteuerung',
          businessStartDate: '2026-04-01',
        },
      });
    });

    expect(workBtn).toHaveTextContent('Arbeiten: Zulässig');
    expect(invoicesBtn).toHaveTextContent(/Bis .*400.*brutto/);

    await user.click(invoicesBtn);
    const limitedPopover = screen.getByTestId('capability-popover-invoices');
    expect(limitedPopover).toHaveTextContent('§ 11 Abs. 6 UStG');
    expect(limitedPopover).toHaveTextContent('Kleinbetragsrechnung');

    // 30-day statutory deadline badges computed from businessStartDate (2026-04-01 -> 2026-05-01 = 21 days from 2026-04-10)
    const svsDeadlineBtn = screen.getByTestId('capability-deadline-svs_1m');
    const verfDeadlineBtn = screen.getByTestId('capability-deadline-finanzamt_verf24_1m');
    expect(svsDeadlineBtn).toHaveTextContent('SVS:');
    expect(svsDeadlineBtn).toHaveTextContent('noch 21 Tage');
    expect(verfDeadlineBtn).toHaveTextContent('Verf 24:');
    expect(verfDeadlineBtn).toHaveTextContent('noch 21 Tage');

    await user.click(svsDeadlineBtn);
    const svsPopover = screen.getByTestId('capability-popover-deadline-svs_1m');
    expect(svsPopover).toHaveTextContent('GSVG');

    // State 3b: UID completed -> full invoicing capability
    act(() => {
      useWorkflowStore.getState().applyOptimisticStepAcknowledge({
        stepId: 'uid_and_ezustellung',
        targetStatus: 'completed',
        referenceNumber: 'ATU12345678',
      });
    });

    expect(invoicesBtn).toHaveTextContent('Rechnungen: Uneingeschränkt');

    // Clicking the work badge popover shows § 340 Abs. 1 GewO citation inline (not a modal dialog)
    await user.click(workBtn);
    const allowedWorkPopover = screen.getByTestId('capability-popover-work');
    expect(
      within(allowedWorkPopover).getByText(
        /§ 340 Abs\. 1 GewO \(sofortige Ausübung bei vollständiger Anmeldung\)/,
      ),
    ).toBeInTheDocument();
    expect(allowedWorkPopover).not.toHaveAttribute('aria-modal', 'true');
  });
});
