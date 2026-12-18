import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '@/app/providers/ThemeProvider';
import i18n from '@/i18n';
import { useUiStore } from '@/stores';
import { LandingPage } from '../LandingPage';

function renderLanding(props?: Partial<React.ComponentProps<typeof LandingPage>>) {
  const onStartSetup = vi.fn();
  const onOpenWorkspace = vi.fn();
  const onLocaleChanged = vi.fn();

  const view = render(
    <ThemeProvider defaultPreference="light">
      <LandingPage
        onStartSetup={onStartSetup}
        onOpenWorkspace={onOpenWorkspace}
        onLocaleChanged={onLocaleChanged}
        {...props}
      />
    </ThemeProvider>,
  );

  return { ...view, onStartSetup, onOpenWorkspace, onLocaleChanged };
}

describe('LandingPage', () => {
  beforeEach(async () => {
    useUiStore.setState({ locale: 'de-AT', theme: 'light' });
    await i18n.changeLanguage('de-AT');
  });

  it('renders clean hero, five-node Austrian founding route, and triggers navigation actions', () => {
    const { onStartSetup, onOpenWorkspace } = renderLanding();

    expect(screen.getByTestId('landing-page')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Dein Einzelunternehmen in Österreich, Schritt für Schritt.',
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(5);

    fireEvent.click(screen.getByTestId('landing-start-setup-btn'));
    expect(onStartSetup).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('landing-open-workspace-btn'));
    expect(onOpenWorkspace).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('landing-open-workspace-nav'));
    expect(onOpenWorkspace).toHaveBeenCalledTimes(2);
  });

  it('toggles locale between de-AT and en and updates store + i18n', () => {
    const { onLocaleChanged } = renderLanding();

    fireEvent.click(screen.getByTestId('landing-locale-toggle'));

    expect(useUiStore.getState().locale).toBe('en');
    expect(onLocaleChanged).toHaveBeenCalledWith('en', expect.any(Boolean));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Found your Austrian Einzelunternehmen, step by step.',
    );
  });
});
