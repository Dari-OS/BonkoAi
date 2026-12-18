import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/components/ui';
import {
  CompanyDocumentsPanel,
  CompanySwitcher,
  FinancialAuditCard,
  FinancialAuditInlineStrip,
} from '@/features/companies';

export type WorkspaceRailTab = 'plan' | 'documents' | 'audit';

export interface WorkspaceSidebarRailProps {
  readonly planSlot: React.ReactNode;
  readonly onOpenImport: () => void;
  readonly onExportIcs?: () => void;
  readonly className?: string;
}

/**
 * Clean workspace left sidebar orchestrating persistent companies, subtle live audit
 * readiness, and a concise 3-view switcher between Plan, Documents Vault, and Financial Audit.
 */
export function WorkspaceSidebarRail({
  planSlot,
  onOpenImport,
  onExportIcs,
  className,
}: WorkspaceSidebarRailProps) {
  const { t } = useTranslation('workspace');
  const [activeTab, setActiveTab] = React.useState<WorkspaceRailTab>('plan');

  return (
    <div className={cn('flex flex-col gap-3 p-3.5', className)}>
      <CompanySwitcher onOpenImport={onOpenImport} />

      <FinancialAuditInlineStrip onOpenAudit={() => setActiveTab('audit')} />

      <div
        role="tablist"
        aria-label={t('railTabs.ariaLabel')}
        className="grid grid-cols-3 gap-1 rounded-xl border border-border-subtle bg-surface-canvas p-1"
      >
        {(
          [
            { id: 'plan', label: t('railTabs.plan') },
            { id: 'documents', label: t('railTabs.documents') },
            { id: 'audit', label: t('railTabs.audit') },
          ] as const
        ).map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`rail-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'min-h-10 rounded-lg px-2 py-1 text-xs font-medium transition-colors duration-150 md:min-h-8',
                selected
                  ? 'bg-surface-rail text-text-primary font-semibold'
                  : 'text-text-secondary hover:text-text-primary',
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className={activeTab === 'plan' ? 'block' : 'hidden'} hidden={activeTab !== 'plan'}>
        {planSlot}
      </div>

      {activeTab === 'documents' ? (
        <CompanyDocumentsPanel onExportIcs={onExportIcs} />
      ) : null}

      {activeTab === 'audit' ? <FinancialAuditCard /> : null}
    </div>
  );
}
