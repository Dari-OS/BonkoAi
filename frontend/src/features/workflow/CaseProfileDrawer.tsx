import { useEffect, useMemo, useState } from 'react';
import { CalendarPlus, Lock, LockOpen } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  Badge,
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Switch,
} from '@/components/ui';
import type {
  CitizenshipGroup,
  EinzelunternehmenFacts,
  IdAustriaStatus,
  QualificationProofStatus,
  TradeCategory,
  VatRegime,
} from '@/domain/einzelunternehmen';
import { AT_EINZELUNTERNEHMEN_2026_RULES } from '@/domain/einzelunternehmen';
import type { AppLocale } from '@/i18n';
import type { WorkspaceI18nKey } from '@/i18n/keys';
import {
  type OptimisticFactOverrideIntent,
  useWorkflowStore,
} from '@/stores/workflowStore';
import { FactDiffPreview } from './FactDiffPreview';
import { createWorkflowIcsSummaryMap, downloadIcsFile } from './download-ics';

export interface CaseProfileDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onFactOverrideCommitted?: (intent: OptimisticFactOverrideIntent) => void;
  readonly onIcsExported?: (icsContent: string) => void;
}

type BooleanTriState = 'unknown' | 'true' | 'false';

function toTriState(value: boolean | null): BooleanTriState {
  if (value === true) return 'true';
  if (value === false) return 'false';
  return 'unknown';
}

function fromTriState(value: BooleanTriState): boolean | null {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

function parseNumericInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (Number.isNaN(parsed) || parsed < 0) return null;
  return parsed;
}

export function CaseProfileDrawer({
  open,
  onOpenChange,
  onFactOverrideCommitted,
  onIcsExported,
}: CaseProfileDrawerProps) {
  const { t, i18n } = useTranslation(['workspace', 'workflow', 'common']);
  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';

  const facts = useWorkflowStore((state) => state.facts);
  const userLockedFacts = useWorkflowStore((state) => state.userLockedFacts);
  const activeDeadlines = useWorkflowStore((state) => state.legalStatus.activeDeadlines);
  const previewFactOverrideDiff = useWorkflowStore(
    (state) => state.previewFactOverrideDiff,
  );
  const applyOptimisticFactOverride = useWorkflowStore(
    (state) => state.applyOptimisticFactOverride,
  );
  const setFactLocked = useWorkflowStore((state) => state.setFactLocked);

  const [draftFacts, setDraftFacts] = useState<EinzelunternehmenFacts>(facts);

  useEffect(() => {
    if (open) {
      setDraftFacts(facts);
    }
  }, [open, facts]);

  const draftChanges = useMemo(() => {
    const changes: Record<string, unknown> = {};
    for (const key of Object.keys(draftFacts) as (keyof EinzelunternehmenFacts)[]) {
      if (draftFacts[key] !== facts[key]) {
        changes[key] = draftFacts[key];
      }
    }
    return changes as Partial<EinzelunternehmenFacts>;
  }, [draftFacts, facts]);

  const diffPreview = useMemo(
    () => previewFactOverrideDiff(draftChanges),
    [previewFactOverrideDiff, draftChanges],
  );

  const lockedSet = useMemo(() => new Set(userLockedFacts), [userLockedFacts]);

  const updateField = <K extends keyof EinzelunternehmenFacts>(
    key: K,
    value: EinzelunternehmenFacts[K],
  ) => {
    setDraftFacts((prev) => ({ ...prev, [key]: value }));
  };

  const handleApply = () => {
    if (Object.keys(draftChanges).length === 0) {
      return;
    }
    const intent = applyOptimisticFactOverride({
      changes: draftChanges,
      lockFacts: true,
    });
    onFactOverrideCommitted?.(intent);
  };

  const handleDiscard = () => {
    setDraftFacts(facts);
  };

  const handleExportIcs = () => {
    const summaryLabels = createWorkflowIcsSummaryMap(
      AT_EINZELUNTERNEHMEN_2026_RULES,
      {
        svsSummary: t('workflow:deadlines.svs1m'),
        finanzamtSummary: t('workflow:deadlines.finanzamtVerf241m'),
      },
    );
    const icsContent = downloadIcsFile({
      deadlines: activeDeadlines,
      locale,
      calendarName: t('workflow:tracker.title'),
      summaryLabels,
      alarmDescription: t('workspace:caseProfile.exportCalendarDescription'),
    });
    onIcsExported?.(icsContent);
  };

  const renderProvenanceBadge = (factKey: keyof EinzelunternehmenFacts) => {
    const isLocked = lockedSet.has(factKey);
    return (
      <button
        type="button"
        onClick={() => setFactLocked(factKey, !isLocked)}
        data-testid={`fact-lock-toggle-${factKey}`}
        aria-pressed={isLocked}
        className="inline-flex min-h-8 items-center gap-1 rounded-[6px] border border-border-subtle bg-surface-rail px-2 py-0.5 text-xs font-medium text-text-secondary transition-colors duration-150 hover:border-border-control hover:text-text-primary"
      >
        {isLocked ? (
          <Lock size={12} weight="bold" className="text-accent-primary" aria-hidden="true" />
        ) : (
          <LockOpen size={12} weight="regular" aria-hidden="true" />
        )}
        <span>
          {isLocked
            ? t('workspace:caseProfile.lockedFactBadge')
            : t('workflow:tracker.lastUpdatedBy.agent')}
        </span>
      </button>
    );
  };

  const renderLabelRow = (
    factKey: keyof EinzelunternehmenFacts,
    htmlFor?: string,
  ) => (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label
        htmlFor={htmlFor}
        className="text-xs font-semibold text-text-primary de-compound-wrap"
      >
        {t(`workspace:caseProfile.fields.${factKey}` as WorkspaceI18nKey)}
      </label>
      {renderProvenanceBadge(factKey)}
    </div>
  );

  const renderTriStateBoolean = (factKey: keyof EinzelunternehmenFacts) => {
    const current = draftFacts[factKey] as boolean | null;
    const id = `fact-input-${factKey}`;
    return (
      <div className="flex flex-col gap-1.5">
        {renderLabelRow(factKey, id)}
        <Select
          value={toTriState(current)}
          onValueChange={(value) =>
            updateField(
              factKey,
              fromTriState(value as BooleanTriState) as EinzelunternehmenFacts[typeof factKey],
            )
          }
        >
          <SelectTrigger id={id} data-testid={`fact-select-${factKey}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="unknown">{t('common:states.unknown')}</SelectItem>
            <SelectItem value="true">{t('common:states.yes')}</SelectItem>
            <SelectItem value="false">{t('common:states.no')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    );
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-testid="case-profile-drawer"
        className="w-[min(96vw,540px)] gap-5"
      >
        <SheetHeader>
          <SheetTitle className="de-compound-wrap">
            {t('workspace:caseProfile.title')}
          </SheetTitle>
          <SheetDescription className="de-compound-wrap">
            {t('workspace:caseProfile.description')}
          </SheetDescription>
        </SheetHeader>

        <FactDiffPreview
          preview={diffPreview}
          onApply={handleApply}
          onDiscard={handleDiscard}
        />

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            {renderLabelRow('businessStartDate', 'fact-input-businessStartDate')}
            <Input
              id="fact-input-businessStartDate"
              type="date"
              value={draftFacts.businessStartDate ?? ''}
              onChange={(event) =>
                updateField(
                  'businessStartDate',
                  event.target.value.trim() ? event.target.value.trim() : null,
                )
              }
              data-testid="fact-input-businessStartDate"
              className="font-mono"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            {renderLabelRow('activityDescription', 'fact-input-activityDescription')}
            <Input
              id="fact-input-activityDescription"
              value={draftFacts.activityDescription ?? ''}
              onChange={(event) =>
                updateField(
                  'activityDescription',
                  event.target.value.trim() ? event.target.value : null,
                )
              }
              data-testid="fact-input-activityDescription"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            {renderLabelRow('tradeCategory', 'fact-input-tradeCategory')}
            <Select
              value={draftFacts.tradeCategory}
              onValueChange={(value) =>
                updateField('tradeCategory', value as TradeCategory)
              }
            >
              <SelectTrigger
                id="fact-input-tradeCategory"
                data-testid="fact-select-tradeCategory"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(
                  [
                    'unknown',
                    'freies_gewerbe',
                    'reglementiertes_gewerbe_standard',
                    'zuverlaessigkeitsgewerbe_95',
                    'neuer_selbststaendiger',
                    'freier_beruf',
                  ] as const
                ).map((option) => (
                  <SelectItem key={option} value={option}>
                    {t(`workspace:caseProfile.options.tradeCategory.${option}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            {renderLabelRow('qualificationProof', 'fact-input-qualificationProof')}
            <Select
              value={draftFacts.qualificationProof}
              onValueChange={(value) =>
                updateField('qualificationProof', value as QualificationProofStatus)
              }
            >
              <SelectTrigger
                id="fact-input-qualificationProof"
                data-testid="fact-select-qualificationProof"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(
                  ['unknown', 'available', 'missing', 'not_applicable'] as const
                ).map((option) => (
                  <SelectItem key={option} value={option}>
                    {t(`workspace:caseProfile.options.qualificationProof.${option}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            {renderLabelRow('citizenshipGroup', 'fact-input-citizenshipGroup')}
            <Select
              value={draftFacts.citizenshipGroup}
              onValueChange={(value) =>
                updateField('citizenshipGroup', value as CitizenshipGroup)
              }
            >
              <SelectTrigger
                id="fact-input-citizenshipGroup"
                data-testid="fact-select-citizenshipGroup"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(['unknown', 'at', 'non_at'] as const).map((option) => (
                  <SelectItem key={option} value={option}>
                    {t(`workspace:caseProfile.options.citizenshipGroup.${option}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            {renderLabelRow('idAustriaStatus', 'fact-input-idAustriaStatus')}
            <Select
              value={draftFacts.idAustriaStatus}
              onValueChange={(value) =>
                updateField('idAustriaStatus', value as IdAustriaStatus)
              }
            >
              <SelectTrigger
                id="fact-input-idAustriaStatus"
                data-testid="fact-select-idAustriaStatus"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(['unknown', 'full', 'basic', 'none'] as const).map((option) => (
                  <SelectItem key={option} value={option}>
                    {t(`workspace:caseProfile.options.idAustriaStatus.${option}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            {renderLabelRow('vatRegime', 'fact-input-vatRegime')}
            <Select
              value={draftFacts.vatRegime}
              onValueChange={(value) => updateField('vatRegime', value as VatRegime)}
            >
              <SelectTrigger id="fact-input-vatRegime" data-testid="fact-select-vatRegime">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(['unknown', 'kleinunternehmer', 'regelbesteuerung'] as const).map(
                  (option) => (
                    <SelectItem key={option} value={option}>
                      {t(`workspace:caseProfile.options.vatRegime.${option}`)}
                    </SelectItem>
                  ),
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              {renderLabelRow(
                'expectedAnnualGrossRevenueEur',
                'fact-input-expectedAnnualGrossRevenueEur',
              )}
              <Input
                id="fact-input-expectedAnnualGrossRevenueEur"
                type="number"
                min={0}
                step={100}
                value={draftFacts.expectedAnnualGrossRevenueEur ?? ''}
                onChange={(event) =>
                  updateField(
                    'expectedAnnualGrossRevenueEur',
                    parseNumericInput(event.target.value),
                  )
                }
                data-testid="fact-input-expectedAnnualGrossRevenueEur"
                className="font-mono tabular-nums"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              {renderLabelRow(
                'expectedAnnualProfitEur',
                'fact-input-expectedAnnualProfitEur',
              )}
              <Input
                id="fact-input-expectedAnnualProfitEur"
                type="number"
                min={0}
                step={100}
                value={draftFacts.expectedAnnualProfitEur ?? ''}
                onChange={(event) =>
                  updateField(
                    'expectedAnnualProfitEur',
                    parseNumericInput(event.target.value),
                  )
                }
                data-testid="fact-input-expectedAnnualProfitEur"
                className="font-mono tabular-nums"
              />
            </div>
          </div>

          {renderTriStateBoolean('isFirstTimeFounder')}
          {renderTriStateBoolean('useUspEgruendungBundle')}
          {renderTriStateBoolean('isAlsoEmployedAsvg')}
          {renderTriStateBoolean('hasEuCrossBorderServices')}
          {renderTriStateBoolean('finanzamtRequestedClarification')}
          {renderTriStateBoolean('plansEmployees')}

          <div className="flex items-center justify-between gap-3 rounded-[10px] border border-border-subtle bg-surface-rail/60 p-3">
            <div className="flex flex-1 flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="fact-switch-wantsFantasyName"
                className="text-xs font-semibold text-text-primary de-compound-wrap"
              >
                {t('workspace:caseProfile.fields.wantsFantasyName')}
              </label>
              {renderProvenanceBadge('wantsFantasyName')}
            </div>
            <Switch
              id="fact-switch-wantsFantasyName"
              checked={draftFacts.wantsFantasyName === true}
              onCheckedChange={(checked) => updateField('wantsFantasyName', checked)}
              data-testid="fact-switch-wantsFantasyName"
            />
          </div>
        </div>

        <div className="flex flex-col gap-2.5 border-t border-border-subtle pt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-text-primary de-compound-wrap">
              {t('workspace:caseProfile.exportCalendarIcs')}
            </span>
            <Badge variant="accent" className="font-mono tabular-nums">
              {activeDeadlines.length}
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-text-secondary de-compound-wrap">
            {t('workspace:caseProfile.exportCalendarDescription')}
          </p>
          <Button
            variant="outline"
            onClick={handleExportIcs}
            data-testid="drawer-ics-export-btn"
          >
            <CalendarPlus size={16} weight="bold" aria-hidden="true" />
            {t('workspace:caseProfile.exportCalendarIcs')}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
