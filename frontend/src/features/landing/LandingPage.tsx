import { ArrowRight, Clock, Moon, SlidersHorizontal, Sun, Waveform } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/app/providers/ThemeProvider';
import { Button, cn } from '@/components/ui';
import type { AppLocale } from '@/contracts';
import { useUiStore } from '@/stores';

const ROUTE_NODE_KEYS = ['prep', 'trade', 'svs', 'tax', 'optional'] as const;

export interface LandingPageProps {
  readonly onStartSetup: () => void;
  readonly onOpenWorkspace: () => void;
  readonly onLocaleChanged?: (locale: AppLocale, syncVoice: boolean) => void;
  readonly className?: string;
}

/**
 * Clean minimalist SaaS landing page for founding an Austrian Einzelunternehmen.
 * Leads into the five-step calm setup flow or directly into the operational workspace.
 */
export function LandingPage({
  onStartSetup,
  onOpenWorkspace,
  onLocaleChanged,
  className,
}: LandingPageProps) {
  const { t, i18n } = useTranslation('landing');
  const { resolvedTheme, toggleLightDark } = useTheme();
  const locale = useUiStore((s) => s.locale);
  const setLocale = useUiStore((s) => s.setLocale);
  const syncVoiceWithUiLocale = useUiStore((s) => s.syncVoiceWithUiLocale);
  const setThemeInStore = useUiStore((s) => s.setTheme);

  const handleToggleLocale = () => {
    const nextLocale: AppLocale = locale === 'de-AT' ? 'en' : 'de-AT';
    setLocale(nextLocale);
    void i18n.changeLanguage(nextLocale);
    onLocaleChanged?.(nextLocale, syncVoiceWithUiLocale);
  };

  const handleToggleTheme = () => {
    const nextTheme = resolvedTheme === 'dark' ? 'light' : 'dark';
    toggleLightDark();
    setThemeInStore(nextTheme);
  };

  return (
    <div
      data-testid="landing-page"
      className={cn(
        'flex min-h-[100dvh] flex-col bg-surface-canvas text-text-primary',
        className,
      )}
    >
      <div className="bonko-lander-field border-b border-border-subtle">
        <header className="mx-auto flex w-full max-w-[1160px] items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <div className="flex items-center gap-2.5">
            <span
              className="inline-flex h-2.5 w-2.5 shrink-0 rounded-full bg-accent-primary"
              aria-hidden="true"
            />
            <span className="text-base font-semibold tracking-tight text-text-primary">
              {t('nav.brand')}
            </span>
          </div>

          <nav aria-label={t('nav.brand')} className="flex items-center gap-1.5 sm:gap-2">
            <Button
              type="button"
              variant="ghost"
              size="md"
              data-testid="landing-open-workspace-nav"
              onClick={onOpenWorkspace}
              className="min-h-[44px] px-3 text-sm font-medium text-text-secondary hover:text-text-primary"
            >
              {t('nav.overview')}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="md"
              data-testid="landing-locale-toggle"
              onClick={handleToggleLocale}
              aria-pressed={locale === 'en'}
              className="min-h-[44px] px-2.5 font-mono text-xs font-medium tracking-wide text-text-secondary hover:text-text-primary"
            >
              <span className="sr-only">{t('nav.toggleLocaleAria')}: </span>
              <span className={cn(locale === 'de-AT' && 'font-semibold text-text-primary')}>
                {t('nav.localeDe')}
              </span>
              <span className="text-border-control" aria-hidden="true">
                /
              </span>
              <span className={cn(locale === 'en' && 'font-semibold text-text-primary')}>
                {t('nav.localeEn')}
              </span>
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="landing-theme-toggle"
              onClick={handleToggleTheme}
              aria-label={t('nav.toggleThemeAria')}
              className="h-11 w-11 text-text-secondary hover:text-text-primary"
            >
              {resolvedTheme === 'dark' ? (
                <Sun size={18} weight="regular" aria-hidden="true" />
              ) : (
                <Moon size={18} weight="regular" aria-hidden="true" />
              )}
            </Button>
          </nav>
        </header>

        <section className="mx-auto w-full max-w-[1160px] px-5 pt-10 pb-14 sm:px-8 sm:pt-16 sm:pb-20">
          <div className="max-w-[68ch]">
            <h1 className="de-compound-wrap text-[clamp(2.25rem,5vw,3.75rem)] font-semibold leading-[1.05] tracking-[-0.03em] text-text-primary">
              {t('hero.headline')}
            </h1>

            <p className="mt-5 max-w-[56ch] text-base leading-[1.65] text-text-secondary sm:mt-6 sm:text-lg">
              {t('hero.subtitle')}
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3 sm:mt-9">
              <Button
                type="button"
                variant="primary"
                size="lg"
                data-testid="landing-start-setup-btn"
                onClick={onStartSetup}
                className="min-h-[46px] gap-2 rounded-lg px-5 text-sm font-medium sm:text-[15px]"
              >
                <span>{t('hero.primaryCta')}</span>
                <ArrowRight size={16} weight="regular" aria-hidden="true" />
              </Button>

              <Button
                type="button"
                variant="outline"
                size="lg"
                data-testid="landing-open-workspace-btn"
                onClick={onOpenWorkspace}
                className="min-h-[46px] rounded-lg border-border-subtle bg-surface-canvas/70 px-5 text-sm font-medium text-text-primary hover:border-border-control hover:bg-surface-rail sm:text-[15px]"
              >
                {t('hero.secondaryCta')}
              </Button>
            </div>
          </div>

          <div className="mt-14 border-t border-border-subtle pt-7 sm:mt-20 sm:pt-8">
            <ol
              aria-label={t('route.ariaLabel')}
              className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-5 lg:gap-6"
            >
              {ROUTE_NODE_KEYS.map((nodeKey, idx) => (
                <li
                  key={nodeKey}
                  className={cn(
                    'flex flex-col gap-1.5 border-l border-border-subtle pl-4 lg:border-l-0 lg:pl-0',
                    idx === 0 && 'border-l-accent-primary',
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'font-mono text-xs font-medium tabular-nums',
                        idx === 0 ? 'text-accent-primary' : 'text-text-secondary',
                      )}
                    >
                      {t(`route.nodes.${nodeKey}.index`)}
                    </span>
                    <span
                      className="hidden h-px flex-1 bg-border-subtle lg:block"
                      aria-hidden="true"
                    />
                  </div>
                  <p className="de-compound-wrap text-sm font-semibold text-text-primary">
                    {t(`route.nodes.${nodeKey}.title`)}
                  </p>
                  <p className="font-mono text-xs text-text-secondary">
                    {t(`route.nodes.${nodeKey}.anchor`)}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>
      </div>

      <main className="mx-auto w-full max-w-[1160px] flex-1 px-5 py-14 sm:px-8 sm:py-20">
        <section
          aria-label={t('editorial.sectionAria')}
          className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12"
        >
          <div className="lg:col-span-5">
            <h2 className="de-compound-wrap max-w-[22ch] text-2xl font-semibold leading-[1.18] tracking-[-0.02em] text-text-primary sm:text-[1.75rem]">
              {t('editorial.leadTitle')}
            </h2>
            <p className="mt-4 max-w-[44ch] text-sm leading-[1.65] text-text-secondary sm:text-base">
              {t('editorial.leadBody')}
            </p>
          </div>

          <div className="divide-y divide-border-subtle border-y border-border-subtle lg:col-span-7">
            <div className="flex items-start gap-4 py-6">
              <SlidersHorizontal
                size={20}
                weight="regular"
                className="mt-0.5 shrink-0 text-text-secondary"
                aria-hidden="true"
              />
              <div>
                <h3 className="text-base font-semibold text-text-primary">
                  {t('editorial.pillars.setup.title')}
                </h3>
                <p className="mt-1.5 max-w-[54ch] text-sm leading-[1.65] text-text-secondary">
                  {t('editorial.pillars.setup.body')}
                </p>
              </div>
            </div>

            <div className="flex items-start gap-4 py-6">
              <Waveform
                size={20}
                weight="regular"
                className="mt-0.5 shrink-0 text-text-secondary"
                aria-hidden="true"
              />
              <div>
                <h3 className="text-base font-semibold text-text-primary">
                  {t('editorial.pillars.multimodal.title')}
                </h3>
                <p className="mt-1.5 max-w-[54ch] text-sm leading-[1.65] text-text-secondary">
                  {t('editorial.pillars.multimodal.body')}
                </p>
              </div>
            </div>

            <div className="flex items-start gap-4 py-6">
              <Clock
                size={20}
                weight="regular"
                className="mt-0.5 shrink-0 text-text-secondary"
                aria-hidden="true"
              />
              <div>
                <h3 className="text-base font-semibold text-text-primary">
                  {t('editorial.pillars.waits.title')}
                </h3>
                <p className="mt-1.5 max-w-[54ch] text-sm leading-[1.65] text-text-secondary">
                  {t('editorial.pillars.waits.body')}
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-border-subtle">
        <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-2 px-5 py-6 text-xs leading-relaxed text-text-secondary sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p className="max-w-[78ch]">{t('footer.disclaimer')}</p>
          <span className="shrink-0 font-mono text-xs text-text-secondary">
            {t('nav.brand')} · AT 2026
          </span>
        </div>
      </footer>
    </div>
  );
}
