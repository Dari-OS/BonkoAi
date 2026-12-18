import { CheckCircle, Scales, WarningCircle, WarningOctagon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, cn } from '@/components/ui';
import type { AuditFinding, AuditSeverity } from '@/contracts';
import { formatCurrencyEur, type AppLocale } from '@/i18n';
import { useCompanyStore, useUiStore } from '@/stores';

function SeverityIcon({ severity }: { readonly severity: AuditSeverity }) {
  switch (severity) {
    case 'ok':
      return (
        <CheckCircle
          size={15}
          weight="fill"
          className="mt-0.5 shrink-0 text-status-allowed-fg"
          aria-hidden="true"
        />
      );
    case 'attention':
      return (
        <WarningCircle
          size={15}
          weight="bold"
          className="mt-0.5 shrink-0 text-status-async-wait-fg"
          aria-hidden="true"
        />
      );
    case 'critical':
      return (
        <WarningOctagon
          size={15}
          weight="fill"
          className="mt-0.5 shrink-0 text-status-blocked-fg"
          aria-hidden="true"
        />
      );
  }
}

function getBadgeVariant(severity: AuditSeverity) {
  switch (severity) {
    case 'ok':
      return 'allowed' as const;
    case 'attention':
      return 'async' as const;
    case 'critical':
      return 'blocked' as const;
  }
}

export interface FinancialAuditInlineStripProps {
  readonly onOpenAudit?: () => void;
  readonly className?: string;
}

/**
 * Restrained one-line financial audit summary sprinkled directly in the workspace rail.
 */
export function FinancialAuditInlineStrip({
  onOpenAudit,
  className,
}: FinancialAuditInlineStripProps) {
  const { t } = useTranslation('workspace');
  const locale: AppLocale = useUiStore((s) => s.locale);
  const companies = useCompanyStore((s) => s.companies);
  const activeCompanyId = useCompanyStore((s) => s.activeCompanyId);
  const activeCompany = companies.find((c) => c.companyId === activeCompanyId);

  if (!activeCompany) {
    return null;
  }

  const { readinessScore, openObligationsCount, estimatedAnnualRevenueEur, vatThresholdLimitEur } =
    activeCompany.auditSummary;

  const thresholdDisplay =
    estimatedAnnualRevenueEur !== null
      ? `${formatCurrencyEur(estimatedAnnualRevenueEur, locale)} / ${formatCurrencyEur(vatThresholdLimitEur, locale)}`
      : `${openObligationsCount} ${t('audit.openObligationsLabel')}`;

  return (
    <button
      type="button"
      data-testid="financial-audit-strip"
      onClick={onOpenAudit}
      className={cn(
        'flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-canvas px-2.5 py-1.5 text-left transition-colors duration-150 hover:border-border-control',
        className,
      )}
    >
      <span className="flex items-center gap-1.5 text-xs font-medium text-text-primary">
        <Scales size={14} weight="regular" className="text-accent-primary" aria-hidden="true" />
        <span>{t('audit.readinessLabel')}</span>
      </span>

      <span className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-text-secondary">
        <span className="truncate">{thresholdDisplay}</span>
        <span className="font-semibold text-accent-primary">{readinessScore}%</span>
      </span>
    </button>
  );
}

export interface FinancialAuditCardProps {
  readonly className?: string;
}

/**
 * Full Financial Folio audit view rendering Austrian VAT threshold headroom, open obligations,
 * and deterministic legal checks for the active company.
 */
export function FinancialAuditCard({ className }: FinancialAuditCardProps) {
  const { t } = useTranslation('workspace');
  const locale: AppLocale = useUiStore((s) => s.locale);
  const companies = useCompanyStore((s) => s.companies);
  const activeCompanyId = useCompanyStore((s) => s.activeCompanyId);
  const activeCompany = companies.find((c) => c.companyId === activeCompanyId);

  if (!activeCompany) {
    return null;
  }

  const { auditSummary, facts } = activeCompany;
  const {
    readinessScore,
    openObligationsCount,
    estimatedAnnualRevenueEur,
    vatThresholdLimitEur,
    vatThresholdRatio,
    findings,
  } = auditSummary;

  const percent = Math.min(140, Math.round(vatThresholdRatio * 100));
  const barWidth = Math.min(100, Math.round(vatThresholdRatio * 100));
  const isOverLimit =
    facts.vatRegime === 'kleinunternehmer' &&
    estimatedAnnualRevenueEur !== null &&
    estimatedAnnualRevenueEur > vatThresholdLimitEur;

  const resolveFindingCopy = (finding: AuditFinding) => {
    if (!finding.code) {
      return { title: finding.title, detail: finding.detail };
    }
    return {
      title: t(`audit.checks.${finding.code}.title`, { defaultValue: finding.title }),
      detail: t(`audit.checks.${finding.code}.detail`, { defaultValue: finding.detail }),
    };
  };

  return (
    <section
      data-testid="financial-audit-card"
      aria-label={t('audit.title')}
      className={cn('flex flex-col gap-3.5 text-text-primary', className)}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-text-primary">{t('audit.title')}</h3>
          <p className="mt-0.5 text-xs text-text-secondary">
            {t('audit.openObligationsLabel')}:{' '}
            <span className="font-mono font-medium tabular-nums text-text-primary">
              {openObligationsCount}
            </span>
          </p>
        </div>

        <div className="rounded-lg border border-border-subtle bg-surface-canvas px-2.5 py-1 text-right">
          <span className="block text-[11px] text-text-secondary">{t('audit.readinessLabel')}</span>
          <span className="font-mono text-base font-semibold tabular-nums text-accent-primary">
            {readinessScore}/100
          </span>
        </div>
      </div>

      <div className="rounded-xl border border-border-subtle bg-surface-canvas p-3">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-medium text-text-primary">
            {facts.vatRegime === 'regelbesteuerung'
              ? t('audit.thresholdRuleVatTitle')
              : t('audit.thresholdTitle')}
          </span>
          {estimatedAnnualRevenueEur !== null ? (
            <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-text-secondary">
              {t('audit.thresholdRatioLabel', { percent })}
            </span>
          ) : null}
        </div>

        {facts.vatRegime === 'regelbesteuerung' ? (
          <p className="mt-1.5 text-xs leading-relaxed text-text-secondary">
            {t('audit.thresholdRuleVatBody')}
          </p>
        ) : estimatedAnnualRevenueEur !== null ? (
          <div className="mt-2.5 space-y-1.5">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-rail">
              <div
                className={cn(
                  'h-full rounded-full transition-all duration-200',
                  isOverLimit ? 'bg-status-async-wait-fg' : 'bg-accent-primary',
                )}
                style={{ width: `${barWidth}%` }}
              />
            </div>
            <div className="flex justify-between font-mono text-[11px] tabular-nums text-text-secondary">
              <span>{formatCurrencyEur(estimatedAnnualRevenueEur, locale)}</span>
              <span>{formatCurrencyEur(vatThresholdLimitEur, locale)}</span>
            </div>
          </div>
        ) : (
          <p className="mt-1.5 text-xs leading-relaxed text-text-secondary">
            {t('audit.thresholdNoRevenue')}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-xs font-semibold text-text-secondary">
          {t('audit.findingsTitle', { count: findings.length })}
        </p>

        <ul className="flex flex-col gap-2">
          {findings.map((finding) => {
            const copy = resolveFindingCopy(finding);
            return (
              <li
                key={finding.id}
                data-testid={`audit-finding-${finding.id}`}
                className="flex flex-col gap-1.5 rounded-xl border border-border-subtle bg-surface-canvas p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <SeverityIcon severity={finding.severity} />
                    <span className="text-xs font-semibold leading-snug text-text-primary de-compound-wrap">
                      {copy.title}
                    </span>
                  </div>
                  <Badge variant={getBadgeVariant(finding.severity)} className="shrink-0">
                    {t(`audit.severities.${finding.severity}`)}
                  </Badge>
                </div>

                <p className="text-xs leading-relaxed text-text-secondary de-compound-wrap">
                  {copy.detail}
                </p>

                {finding.citation ? (
                  <p className="font-mono text-[11px] text-text-secondary">{finding.citation}</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
