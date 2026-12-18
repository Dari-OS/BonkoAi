import { Buildings, Plus, Trash, UploadSimple } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { Button, cn } from '@/components/ui';
import { useCompanyStore } from '@/stores';

export interface CompanySwitcherProps {
  readonly onOpenImport: () => void;
  readonly onCompanySelected?: (companyId: string) => void;
  readonly className?: string;
}

/**
 * Persistent company selector docked at the top of the workspace rail.
 * Lets users create an agent-guided company, import an existing firm, or switch folios.
 */
export function CompanySwitcher({
  onOpenImport,
  onCompanySelected,
  className,
}: CompanySwitcherProps) {
  const { t } = useTranslation('workspace');

  const { companies, activeCompanyId, selectCompany, createCompany, deleteCompany } =
    useCompanyStore(
      useShallow((s) => ({
        companies: s.companies,
        activeCompanyId: s.activeCompanyId,
        selectCompany: s.selectCompany,
        createCompany: s.createCompany,
        deleteCompany: s.deleteCompany,
      })),
    );

  const handleSelect = (companyId: string) => {
    selectCompany(companyId);
    onCompanySelected?.(companyId);
  };

  const handleCreate = () => {
    const nextIndex = companies.filter((c) => c.origin === 'agent_founding').length + 1;
    const defaultName =
      nextIndex === 1
        ? t('companies.defaultName')
        : `${t('companies.defaultName')} ${nextIndex}`;
    const created = createCompany({ name: defaultName });
    onCompanySelected?.(created.companyId);
  };

  return (
    <section
      data-testid="company-switcher"
      aria-label={t('companies.switcherLabel')}
      className={cn('flex flex-col gap-2 border-b border-border-subtle pb-3', className)}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Buildings size={14} weight="regular" className="text-text-secondary" aria-hidden="true" />
          <h2 className="text-xs font-semibold tracking-tight text-text-secondary">
            {t('companies.switcherLabel')}
          </h2>
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="new-company-btn"
            onClick={handleCreate}
            className="min-h-8 gap-1 rounded-md px-2 text-xs font-medium text-text-secondary hover:bg-surface-canvas hover:text-text-primary"
          >
            <Plus size={13} weight="bold" aria-hidden="true" />
            <span>{t('companies.newCompany')}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="import-company-btn"
            onClick={onOpenImport}
            className="min-h-8 gap-1 rounded-md border-border-subtle bg-surface-canvas px-2 text-xs font-medium text-text-primary hover:border-border-control"
          >
            <UploadSimple size={13} weight="regular" aria-hidden="true" />
            <span>{t('companies.importCompany')}</span>
          </Button>
        </div>
      </div>

      <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto pr-0.5">
        {companies.map((company) => {
          const isActive = company.companyId === activeCompanyId;
          const originLabel =
            company.origin === 'imported'
              ? t('companies.originImported')
              : t('companies.originFounding');

          return (
            <li key={company.companyId} className="flex items-center gap-1">
              <button
                type="button"
                data-testid={`company-item-${company.companyId}`}
                aria-current={isActive ? 'true' : undefined}
                onClick={() => handleSelect(company.companyId)}
                className={cn(
                  'flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors duration-150 md:min-h-9',
                  isActive
                    ? 'border-accent-primary/45 bg-surface-canvas text-text-primary'
                    : 'border-transparent bg-transparent text-text-secondary hover:border-border-subtle hover:bg-surface-canvas/60 hover:text-text-primary',
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-2 w-2 shrink-0 rounded-full',
                      isActive ? 'bg-accent-primary' : 'bg-border-control/45',
                    )}
                  />
                  <span className="truncate text-xs font-semibold text-text-primary">
                    {company.name}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums text-text-secondary">
                  <span>{originLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={cn(
                      company.auditSummary.readinessScore >= 75
                        ? 'text-accent-primary font-medium'
                        : 'text-text-secondary',
                    )}
                  >
                    {company.auditSummary.readinessScore}%
                  </span>
                </div>
              </button>

              {companies.length > 1 ? (
                <button
                  type="button"
                  data-testid={`delete-company-${company.companyId}`}
                  aria-label={t('companies.deleteAria', { name: company.name })}
                  onClick={() => deleteCompany(company.companyId)}
                  className="inline-flex min-h-11 min-w-9 shrink-0 items-center justify-center rounded-lg text-text-secondary transition-colors duration-150 hover:bg-status-blocked-bg hover:text-status-blocked-fg md:min-h-9 md:min-w-8"
                >
                  <Trash size={14} weight="regular" aria-hidden="true" />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
