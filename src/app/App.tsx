import { Moon, Sun, Translate } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { AppLocale } from '@/i18n';
import rules2026 from '@/config/rules/at-einzelunternehmen-2026.json';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  TooltipProvider,
} from '@/components/ui';
import { ThemeProvider, useTheme } from './providers/ThemeProvider';

function FoundationShell() {
  const { t, i18n } = useTranslation(['common', 'workspace', 'legal', 'workflow']);
  const { resolvedTheme, toggleLightDark } = useTheme();
  const currentLocale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';

  const switchLocale = (nextLocale: AppLocale) => {
    void i18n.changeLanguage(nextLocale);
  };

  return (
    <div className="flex min-h-dvh flex-col bg-surface-canvas text-text-primary">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-accent-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-accent-cta-fg"
      >
        {t('common:skipToContent')}
      </a>

      <header className="border-b border-border-subtle bg-surface-rail px-4 py-3">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="text-base font-bold tracking-tight text-text-primary">
              {t('workspace:topBar.brandTitle')}
            </span>
            <span className="text-sm text-text-secondary">
              {t('workspace:topBar.brandContext')}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <div
              role="group"
              aria-label={t('workspace:topBar.localeSwitchAria')}
              className="inline-flex items-center rounded-lg border border-border-subtle bg-surface-card p-0.5"
            >
              <Button
                size="sm"
                variant={currentLocale === 'de-AT' ? 'primary' : 'ghost'}
                onClick={() => switchLocale('de-AT')}
                aria-pressed={currentLocale === 'de-AT'}
              >
                <Translate size={15} weight="regular" aria-hidden="true" />
                {t('workspace:topBar.localeDeLabel')}
              </Button>
              <Button
                size="sm"
                variant={currentLocale === 'en' ? 'primary' : 'ghost'}
                onClick={() => switchLocale('en')}
                aria-pressed={currentLocale === 'en'}
              >
                {t('workspace:topBar.localeEnLabel')}
              </Button>
            </div>

            <Button
              size="sm"
              variant="outline"
              onClick={toggleLightDark}
              aria-label={t('workspace:topBar.themeSwitchAria')}
            >
              {resolvedTheme === 'dark' ? (
                <Sun size={16} weight="bold" aria-hidden="true" />
              ) : (
                <Moon size={16} weight="bold" aria-hidden="true" />
              )}
              <span>
                {resolvedTheme === 'dark'
                  ? t('workspace:topBar.themeLightLabel')
                  : t('workspace:topBar.themeDarkLabel')}
              </span>
            </Button>
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-8">
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-text-primary">
            {t('common:appName')}
          </h1>
          <p className="max-w-[68ch] text-base leading-relaxed text-text-secondary de-compound-wrap">
            {t('workspace:transcript.emptyDescription')}
          </p>
        </div>

        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>{t('workflow:tracker.title')}</CardTitle>
              <Badge variant="accent" className="font-mono">
                {rules2026.jurisdiction} {rules2026.effectiveYear}
              </Badge>
            </div>
            <CardDescription>{t('workflow:phases.0.summary')}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Badge variant="allowed">{t('workflow:statuses.completed')}</Badge>
            <Badge variant="async">{t('workflow:statuses.async_waiting')}</Badge>
            <Badge variant="blocked">{t('workflow:statuses.blocked_waiting')}</Badge>
          </CardContent>
        </Card>

        <Alert variant="neutral">
          <div>
            <AlertTitle>
              {t('legal:disclaimerTitle', { lastVerifiedDate: rules2026.lastVerifiedDate })}
            </AlertTitle>
            <AlertDescription>
              {t('legal:disclaimerBody', {
                lastVerifiedDate: rules2026.lastVerifiedDate,
                effectiveYear: rules2026.effectiveYear,
              })}
            </AlertDescription>
          </div>
        </Alert>
      </main>
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <TooltipProvider delayDuration={250}>
        <FoundationShell />
      </TooltipProvider>
    </ThemeProvider>
  );
}

export default App;
