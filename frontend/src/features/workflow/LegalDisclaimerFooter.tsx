import { Info, ShieldWarning } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  cn,
} from '@/components/ui';
import { AT_EINZELUNTERNEHMEN_2026_RULES } from '@/domain/einzelunternehmen';

export interface LegalDisclaimerFooterProps {
  readonly className?: string;
}

export function LegalDisclaimerFooter({ className }: LegalDisclaimerFooterProps) {
  const { t } = useTranslation(['legal']);
  const rules = AT_EINZELUNTERNEHMEN_2026_RULES;

  return (
    <footer
      data-testid="legal-disclaimer-footer"
      className={cn(
        'flex flex-col gap-2 rounded-[10px] border border-border-subtle bg-surface-card p-3 text-xs leading-relaxed text-text-secondary',
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <Info size={15} weight="bold" className="mt-0.5 shrink-0 text-accent-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-text-primary de-compound-wrap">
            {t('legal:disclaimerTitle', {
              lastVerifiedDate: rules.lastVerifiedDate,
            })}
          </p>
          <p className="mt-1 de-compound-wrap">
            {t('legal:disclaimerBody', {
              lastVerifiedDate: rules.lastVerifiedDate,
              effectiveYear: rules.effectiveYear,
            })}
          </p>
          <p className="mt-1 de-compound-wrap">{t('legal:noBindingTaxLegalAdvice')}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="legal-phishing-trigger"
              className="inline-flex min-h-11 md:min-h-8 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-rail px-2.5 py-1 text-xs font-medium text-text-primary transition-colors duration-150 hover:border-border-control hover:bg-surface-card"
            >
              <ShieldWarning size={14} weight="bold" className="text-status-async-wait-fg" aria-hidden="true" />
              <span className="de-compound-wrap">{t('legal:bmfPhishingWarningTitle')}</span>
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80">
            <div className="flex flex-col gap-2 text-xs leading-relaxed">
              <div>
                <p className="font-semibold text-text-primary de-compound-wrap">
                  {t('legal:bmfPhishingWarningTitle')}
                </p>
                <p className="mt-1 text-text-secondary de-compound-wrap">
                  {t('legal:bmfPhishingWarningBody')}
                </p>
              </div>
              <div className="border-t border-border-subtle pt-2">
                <p className="font-semibold text-text-primary de-compound-wrap">
                  {t('legal:officialPortalsOnlyTitle')}
                </p>
                <p className="mt-1 text-text-secondary de-compound-wrap">
                  {t('legal:officialPortalsOnlyBody')}
                </p>
              </div>
              <p className="text-text-primary de-compound-wrap">
                {t('legal:idAustriaSecurityTip')}
              </p>
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </footer>
  );
}
