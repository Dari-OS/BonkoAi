import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '@/app/providers/ThemeProvider';
import i18n from '@/i18n';
import { useUiStore, useWorkflowStore } from '@/stores';
import { SetupWizard } from '../SetupWizard';

function renderSetup(props?: Partial<React.ComponentProps<typeof SetupWizard>>) {
  const onBackToLanding = vi.fn();
  const onFinishToWorkspace = vi.fn();
  const onFinishWithVoice = vi.fn();

  const view = render(
    <ThemeProvider defaultPreference="light">
      <SetupWizard
        onBackToLanding={onBackToLanding}
        onFinishToWorkspace={onFinishToWorkspace}
        onFinishWithVoice={onFinishWithVoice}
        {...props}
      />
    </ThemeProvider>,
  );

  return { ...view, onBackToLanding, onFinishToWorkspace, onFinishWithVoice };
}

describe('SetupWizard', () => {
  beforeEach(async () => {
    useWorkflowStore.getState().resetWorkflow({ clearStorage: true });
    useUiStore.setState({ locale: 'de-AT', theme: 'light' });
    await i18n.changeLanguage('de-AT');
  });

  it('walks through all five calm steps, updates workflow facts live, and finishes into workspace', () => {
    const { onFinishToWorkspace, onFinishWithVoice } = renderSetup();

    expect(screen.getByTestId('setup-wizard')).toBeInTheDocument();
    expect(screen.getByTestId('setup-step-counter')).toHaveTextContent('Schritt 1 von 5');

    fireEvent.click(screen.getByTestId('setup-option-freies_gewerbe'));
    fireEvent.change(screen.getByTestId('setup-activity-description'), {
      target: { value: 'Softwareentwicklung' },
    });
    expect(useWorkflowStore.getState().facts.tradeCategory).toBe('freies_gewerbe');
    expect(useWorkflowStore.getState().facts.activityDescription).toBe('Softwareentwicklung');

    fireEvent.click(screen.getByTestId('setup-next-btn'));
    expect(screen.getByTestId('setup-step-counter')).toHaveTextContent('Schritt 2 von 5');
    fireEvent.click(screen.getByTestId('setup-id-full'));
    fireEvent.click(screen.getByTestId('setup-citizenship-at'));
    expect(useWorkflowStore.getState().facts.idAustriaStatus).toBe('full');
    expect(useWorkflowStore.getState().facts.citizenshipGroup).toBe('at');

    fireEvent.click(screen.getByTestId('setup-next-btn'));
    expect(screen.getByTestId('setup-step-counter')).toHaveTextContent('Schritt 3 von 5');
    fireEvent.click(screen.getByTestId('setup-first-time-yes'));
    expect(useWorkflowStore.getState().facts.isFirstTimeFounder).toBe(true);

    fireEvent.click(screen.getByTestId('setup-next-btn'));
    expect(screen.getByTestId('setup-step-counter')).toHaveTextContent('Schritt 4 von 5');
    fireEvent.click(screen.getByTestId('setup-vat-kleinunternehmer'));
    fireEvent.click(screen.getByTestId('setup-eu-switch'));
    expect(useWorkflowStore.getState().facts.vatRegime).toBe('kleinunternehmer');
    expect(useWorkflowStore.getState().facts.hasEuCrossBorderServices).toBe(true);

    fireEvent.click(screen.getByTestId('setup-next-btn'));
    expect(screen.getByTestId('setup-step-counter')).toHaveTextContent('Schritt 5 von 5');
    expect(screen.getByTestId('setup-step-summary')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('setup-finish-btn'));
    expect(onFinishToWorkspace).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('setup-finish-voice-btn'));
    expect(onFinishWithVoice).toHaveBeenCalledTimes(1);
  });

  it('supports skip and back-to-landing navigation cleanly', () => {
    const { onBackToLanding, onFinishToWorkspace } = renderSetup();

    fireEvent.click(screen.getByTestId('setup-back-to-landing-btn'));
    expect(onBackToLanding).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('setup-skip-btn'));
    expect(onFinishToWorkspace).toHaveBeenCalledTimes(1);
  });
});
