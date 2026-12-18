import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '@/app/providers/ThemeProvider';
import i18n from '@/i18n';
import { useUiStore } from '@/stores';
import { LandingPage } from '../LandingPage';

function renderLanding(props?: Partial<React.ComponentProps<typeof LandingPage>>) {
  const onOpenWorkspace = vi.fn();
  const onImportCompany = vi.fn();
  const onLocaleChanged = vi.fn();

  const view = render(
    <ThemeProvider defaultPreference="light">
      <LandingPage
        onOpenWorkspace={onOpenWorkspace}
        onImportCompany={onImportCompany}
        onLocaleChanged={onLocaleChanged}
        {...props}
      />
    </ThemeProvider>,
  );

  return { ...view, onOpenWorkspace, onImportCompany, onLocaleChanged };
}

describe('LandingPage', () => {
  beforeEach(async () => {
    useUiStore.setState({ locale: 'de-AT', theme: 'light' });
    await i18n.changeLanguage('de-AT');
  });

  it('renders Financial Folio hero, sample audit card, and triggers workspace or import navigation', () => {
    const { onOpenWorkspace, onImportCompany } = renderLanding();

    expect(screen.getByTestId('landing-page')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Dein KI-Partner für das Einzelunternehmen und den laufenden Finanzcheck.',
    );
    expect(screen.getAllByRole('listitem').length).toBeGreaterThanOrEqual(5);

    fireEvent.click(screen.getByTestId('landing-open-workspace-btn'));
    expect(onOpenWorkspace).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('landing-import-company-btn'));
    expect(onImportCompany).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('landing-open-workspace-nav'));
    expect(onOpenWorkspace).toHaveBeenCalledTimes(2);
  });

  it('toggles locale between de-AT and en cleanly', () => {
    const { onLocaleChanged } = renderLanding();

    fireEvent.click(screen.getByTestId('landing-locale-toggle'));

    expect(useUiStore.getState().locale).toBe('en');
    expect(onLocaleChanged).toHaveBeenCalledWith('en', expect.any(Boolean));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Your AI partner for Austrian sole proprietorships and ongoing financial audit.',
    );
  });
});
