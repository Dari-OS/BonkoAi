import * as React from 'react';
import { ArrowLeft, ArrowRight, Check, Microphone } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { Badge, Button, Input, Switch, cn } from '@/components/ui';
import {
  getEinzelunternehmenRules,
  type CitizenshipGroup,
  type EinzelunternehmenFacts,
  type IdAustriaStatus,
  type InvoiceCapability,
  type TradeCategory,
  type VatRegime,
  type WorkCapability,
} from '@/domain/einzelunternehmen';
import { formatCurrencyEur, type AppLocale } from '@/i18n';
import type { WorkflowI18nKey, WorkspaceI18nKey } from '@/i18n/keys';
import { useUiStore, useWorkflowStore } from '@/stores';

const TOTAL_STEPS = 5;

const ACTIVITY_OPTIONS = [
  'freies_gewerbe',
  'reglementiertes_gewerbe_standard',
  'zuverlaessigkeitsgewerbe_95',
  'neuer_selbststaendiger',
] as const;

const ID_AUSTRIA_OPTIONS: readonly Exclude<IdAustriaStatus, 'unknown'>[] = [
  'full',
  'basic',
  'none',
];

const CITIZENSHIP_OPTIONS: readonly Exclude<CitizenshipGroup, 'unknown'>[] = ['at', 'non_at'];

const VAT_OPTIONS: readonly Exclude<VatRegime, 'unknown'>[] = [
  'kleinunternehmer',
  'regelbesteuerung',
];

export interface SetupWizardProps {
  readonly onBackToLanding: () => void;
  readonly onFinishToWorkspace: () => void;
  readonly onFinishWithVoice: () => void;
  readonly className?: string;
}

function getWorkBadgeTone(capability: WorkCapability) {
  switch (capability) {
    case 'allowed':
      return 'allowed' as const;
    case 'blocked_section_95':
      return 'blocked' as const;
    case 'not_yet':
      return 'neutral' as const;
  }
}

function getWorkLabelKey(capability: WorkCapability): WorkspaceI18nKey {
  switch (capability) {
    case 'allowed':
      return 'capabilityStrip.workAllowed';
    case 'blocked_section_95':
      return 'capabilityStrip.workBlocked95';
    case 'not_yet':
      return 'capabilityStrip.workNotYet';
  }
}

function getInvoiceBadgeTone(capability: InvoiceCapability) {
  switch (capability) {
    case 'full':
      return 'allowed' as const;
    case 'limited_up_to_400':
      return 'async' as const;
    case 'not_yet':
      return 'neutral' as const;
  }
}

function getInvoiceLabelKey(capability: InvoiceCapability): WorkspaceI18nKey {
  switch (capability) {
    case 'full':
      return 'capabilityStrip.invoicesFull';
    case 'limited_up_to_400':
      return 'capabilityStrip.invoicesLimited400';
    case 'not_yet':
      return 'capabilityStrip.invoicesNotYet';
  }
}

interface SelectOptionRowProps {
  readonly title: string;
  readonly hint?: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly testId?: string;
}

function SelectOptionRow({ title, hint, selected, onSelect, testId }: SelectOptionRowProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-testid={testId}
      onClick={onSelect}
      className={cn(
        'flex min-h-[56px] w-full items-start justify-between gap-4 rounded-xl border px-4 py-3.5 text-left',
        selected
          ? 'border-accent-primary bg-surface-rail ring-1 ring-accent-primary/25'
          : 'border-border-subtle bg-surface-canvas hover:border-border-control hover:bg-surface-rail/60',
      )}
    >
      <div className="min-w-0">
        <p className="de-compound-wrap text-sm font-semibold text-text-primary sm:text-[15px]">
          {title}
        </p>
        {hint ? (
          <p className="mt-1 text-xs leading-relaxed text-text-secondary sm:text-sm">{hint}</p>
        ) : null}
      </div>

      <span
        aria-hidden="true"
        className={cn(
          'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border',
          selected
            ? 'border-accent-primary bg-accent-primary text-accent-cta-fg'
            : 'border-border-control bg-surface-canvas text-transparent',
        )}
      >
        <Check size={12} weight="bold" />
      </span>
    </button>
  );
}

/**
 * Calm, minimalist five-step onboarding wizard collecting initial Einzelunternehmen facts
 * directly into useWorkflowStore before transitioning into the operational workspace.
 */
export function SetupWizard({
  onBackToLanding,
  onFinishToWorkspace,
  onFinishWithVoice,
  className,
}: SetupWizardProps) {
  const { t: tLanding } = useTranslation('landing');
  const { t: tWorkspace } = useTranslation('workspace');
  const { t: tWorkflow } = useTranslation('workflow');
  const locale: AppLocale = useUiStore((s) => s.locale);

  const [stepIndex, setStepIndex] = React.useState(0);

  const { facts, steps, legalStatus, applyOptimisticFactOverride } = useWorkflowStore(
    useShallow((s) => ({
      facts: s.facts,
      steps: s.steps,
      legalStatus: s.legalStatus,
      applyOptimisticFactOverride: s.applyOptimisticFactOverride,
    })),
  );

  const updateFacts = React.useCallback(
    (changes: Partial<EinzelunternehmenFacts>) => {
      applyOptimisticFactOverride({
        changes,
        lockFacts: true,
      });
    },
    [applyOptimisticFactOverride],
  );

  const handleSelectTrade = (tradeCategory: TradeCategory) => {
    const qualificationProof =
      tradeCategory === 'freies_gewerbe' ||
      tradeCategory === 'neuer_selbststaendiger' ||
      tradeCategory === 'freier_beruf'
        ? 'not_applicable'
        : facts.qualificationProof === 'not_applicable'
          ? 'unknown'
          : facts.qualificationProof;

    updateFacts({ tradeCategory, qualificationProof });
  };

  const handleSelectIdAustria = (idAustriaStatus: Exclude<IdAustriaStatus, 'unknown'>) => {
    updateFacts({
      idAustriaStatus,
      useUspEgruendungBundle: idAustriaStatus === 'full',
    });
  };

  const handleSelectVat = (vatRegime: Exclude<VatRegime, 'unknown'>) => {
    const currentRevenue = facts.expectedAnnualGrossRevenueEur;
    const nextRevenue =
      vatRegime === 'kleinunternehmer'
        ? currentRevenue !== null && currentRevenue <= 55000
          ? currentRevenue
          : 42000
        : currentRevenue !== null && currentRevenue > 55000
          ? currentRevenue
          : 72000;

    updateFacts({
      vatRegime,
      expectedAnnualGrossRevenueEur: nextRevenue,
    });
  };

  const rules = getEinzelunternehmenRules(facts.rulesYear);
  const kleinbetragAmount = formatCurrencyEur(
    rules.thresholds.kleinbetragsrechnungGrossEur,
    locale,
  );
  const ustThresholdAmount = formatCurrencyEur(
    rules.thresholds.ustKleinunternehmerGrossEur,
    locale,
  );
  const ustToleranceAmount = formatCurrencyEur(
    rules.thresholds.ustToleranceUpperGrossEur,
    locale,
  );

  const stepValues = Object.values(steps);
  const skippedStepsCount = stepValues.filter(
    (step) => step.status === 'skipped_by_branch' || step.status === 'optional_inactive',
  ).length;
  const activeStepsCount = stepValues.length - skippedStepsCount;

  const isFirstStep = stepIndex === 0;
  const isLastStep = stepIndex === TOTAL_STEPS - 1;

  return (
    <div
      data-testid="setup-wizard"
      className={cn(
        'flex min-h-[100dvh] flex-col bg-surface-canvas text-text-primary',
        className,
      )}
    >
      <header className="border-b border-border-subtle">
        <div className="mx-auto flex w-full max-w-[960px] items-center justify-between gap-3 px-4 py-3.5 sm:px-8">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="setup-back-to-landing-btn"
            onClick={onBackToLanding}
            aria-label={tLanding('setup.backToLanding')}
            className="min-h-[44px] gap-1.5 px-2.5 text-text-secondary hover:text-text-primary"
          >
            <ArrowLeft size={15} weight="regular" aria-hidden="true" />
            <span className="hidden sm:inline">{tLanding('setup.backToLanding')}</span>
          </Button>

          <div className="flex flex-col items-center gap-1.5">
            <span
              data-testid="setup-step-counter"
              className="font-mono text-xs font-medium tabular-nums text-text-secondary"
            >
              {tLanding('setup.stepCounter', {
                current: stepIndex + 1,
                total: TOTAL_STEPS,
              })}
            </span>
            <div className="flex items-center gap-1.5" aria-hidden="true">
              {Array.from({ length: TOTAL_STEPS }).map((_, idx) => (
                <span
                  key={idx}
                  className={cn(
                    'h-1 w-6 rounded-full transition-colors duration-200 sm:w-8',
                    idx <= stepIndex ? 'bg-accent-primary' : 'bg-border-subtle',
                  )}
                />
              ))}
            </div>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="setup-skip-btn"
            onClick={onFinishToWorkspace}
            className="min-h-[44px] px-2.5 text-xs font-medium text-text-secondary hover:text-text-primary sm:text-sm"
          >
            {tLanding('setup.skipToWorkspace')}
          </Button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[600px] flex-1 flex-col justify-center px-5 py-10 sm:px-8 sm:py-14">
        {stepIndex === 0 ? (
          <section data-testid="setup-step-activity" className="flex flex-col gap-6">
            <div>
              <h1 className="de-compound-wrap text-2xl font-semibold leading-tight tracking-[-0.02em] text-text-primary sm:text-3xl">
                {tLanding('setup.steps.activity.title')}
              </h1>
              <p className="mt-2.5 text-sm leading-relaxed text-text-secondary sm:text-base">
                {tLanding('setup.steps.activity.subtitle')}
              </p>
            </div>

            <div
              role="radiogroup"
              aria-label={tLanding('setup.steps.activity.title')}
              className="flex flex-col gap-2.5"
            >
              {ACTIVITY_OPTIONS.map((option) => (
                <SelectOptionRow
                  key={option}
                  testId={`setup-option-${option}`}
                  title={tLanding(`setup.steps.activity.options.${option}.title`)}
                  hint={tLanding(`setup.steps.activity.options.${option}.hint`)}
                  selected={facts.tradeCategory === option}
                  onSelect={() => handleSelectTrade(option)}
                />
              ))}
            </div>

            <div className="pt-1">
              <label
                htmlFor="setup-activity-description"
                className="mb-1.5 block text-xs font-medium text-text-secondary"
              >
                {tLanding('setup.steps.activity.descriptionLabel')}
              </label>
              <Input
                id="setup-activity-description"
                data-testid="setup-activity-description"
                value={facts.activityDescription ?? ''}
                onChange={(e) =>
                  updateFacts({
                    activityDescription: e.target.value.length > 0 ? e.target.value : null,
                  })
                }
                placeholder={tLanding('setup.steps.activity.descriptionPlaceholder')}
              />
            </div>
          </section>
        ) : null}

        {stepIndex === 1 ? (
          <section data-testid="setup-step-id-austria" className="flex flex-col gap-6">
            <div>
              <h1 className="de-compound-wrap text-2xl font-semibold leading-tight tracking-[-0.02em] text-text-primary sm:text-3xl">
                {tLanding('setup.steps.idAustria.title')}
              </h1>
              <p className="mt-2.5 text-sm leading-relaxed text-text-secondary sm:text-base">
                {tLanding('setup.steps.idAustria.subtitle')}
              </p>
            </div>

            <div
              role="radiogroup"
              aria-label={tLanding('setup.steps.idAustria.statusLabel')}
              className="flex flex-col gap-2.5"
            >
              {ID_AUSTRIA_OPTIONS.map((option) => (
                <SelectOptionRow
                  key={option}
                  testId={`setup-id-${option}`}
                  title={tLanding(`setup.steps.idAustria.options.${option}.title`)}
                  hint={tLanding(`setup.steps.idAustria.options.${option}.hint`)}
                  selected={facts.idAustriaStatus === option}
                  onSelect={() => handleSelectIdAustria(option)}
                />
              ))}
            </div>

            <div className="border-t border-border-subtle pt-5">
              <p className="mb-2.5 text-xs font-medium text-text-secondary">
                {tLanding('setup.steps.idAustria.citizenshipLabel')}
              </p>
              <div
                role="radiogroup"
                aria-label={tLanding('setup.steps.idAustria.citizenshipLabel')}
                className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              >
                {CITIZENSHIP_OPTIONS.map((option) => (
                  <SelectOptionRow
                    key={option}
                    testId={`setup-citizenship-${option}`}
                    title={tLanding(`setup.steps.idAustria.citizenship.${option}.title`)}
                    hint={tLanding(`setup.steps.idAustria.citizenship.${option}.hint`)}
                    selected={facts.citizenshipGroup === option}
                    onSelect={() => updateFacts({ citizenshipGroup: option })}
                  />
                ))}
              </div>
            </div>
          </section>
        ) : null}

        {stepIndex === 2 ? (
          <section data-testid="setup-step-founder-start" className="flex flex-col gap-6">
            <div>
              <h1 className="de-compound-wrap text-2xl font-semibold leading-tight tracking-[-0.02em] text-text-primary sm:text-3xl">
                {tLanding('setup.steps.founderStart.title')}
              </h1>
              <p className="mt-2.5 text-sm leading-relaxed text-text-secondary sm:text-base">
                {tLanding('setup.steps.founderStart.subtitle')}
              </p>
            </div>

            <div>
              <p className="mb-2.5 text-xs font-medium text-text-secondary">
                {tLanding('setup.steps.founderStart.firstTimeLabel')}
              </p>
              <div
                role="radiogroup"
                aria-label={tLanding('setup.steps.founderStart.firstTimeLabel')}
                className="flex flex-col gap-2.5"
              >
                <SelectOptionRow
                  testId="setup-first-time-yes"
                  title={tLanding('setup.steps.founderStart.firstTimeYes')}
                  selected={facts.isFirstTimeFounder === true}
                  onSelect={() => updateFacts({ isFirstTimeFounder: true })}
                />
                <SelectOptionRow
                  testId="setup-first-time-no"
                  title={tLanding('setup.steps.founderStart.firstTimeNo')}
                  selected={facts.isFirstTimeFounder === false}
                  onSelect={() => updateFacts({ isFirstTimeFounder: false })}
                />
              </div>
            </div>

            <div className="border-t border-border-subtle pt-5">
              <label
                htmlFor="setup-start-date"
                className="mb-1.5 block text-xs font-medium text-text-secondary"
              >
                {tLanding('setup.steps.founderStart.startDateLabel')}
              </label>
              <Input
                id="setup-start-date"
                type="date"
                data-testid="setup-start-date"
                value={facts.businessStartDate ?? ''}
                onChange={(e) =>
                  updateFacts({
                    businessStartDate: e.target.value.length > 0 ? e.target.value : null,
                  })
                }
              />
              <p className="mt-1.5 text-xs text-text-secondary">
                {tLanding('setup.steps.founderStart.startDateHint')}
              </p>
            </div>
          </section>
        ) : null}

        {stepIndex === 3 ? (
          <section data-testid="setup-step-revenue-tax" className="flex flex-col gap-6">
            <div>
              <h1 className="de-compound-wrap text-2xl font-semibold leading-tight tracking-[-0.02em] text-text-primary sm:text-3xl">
                {tLanding('setup.steps.revenueTax.title')}
              </h1>
              <p className="mt-2.5 text-sm leading-relaxed text-text-secondary sm:text-base">
                {tLanding('setup.steps.revenueTax.subtitle')}
              </p>
            </div>

            <div
              role="radiogroup"
              aria-label={tLanding('setup.steps.revenueTax.title')}
              className="flex flex-col gap-2.5"
            >
              {VAT_OPTIONS.map((option) => (
                <SelectOptionRow
                  key={option}
                  testId={`setup-vat-${option}`}
                  title={tLanding(`setup.steps.revenueTax.revenueOptions.${option}.title`)}
                  hint={tLanding(`setup.steps.revenueTax.revenueOptions.${option}.hint`)}
                  selected={facts.vatRegime === option}
                  onSelect={() => handleSelectVat(option)}
                />
              ))}
            </div>

            <div className="divide-y divide-border-subtle border-y border-border-subtle">
              <div className="flex min-h-[60px] items-center justify-between gap-4 py-3.5">
                <label htmlFor="setup-asvg-switch" className="min-w-0 cursor-pointer">
                  <span className="block text-sm font-medium text-text-primary">
                    {tLanding('setup.steps.revenueTax.employedAsvg.title')}
                  </span>
                  <span className="mt-0.5 block text-xs text-text-secondary">
                    {tLanding('setup.steps.revenueTax.employedAsvg.hint')}
                  </span>
                </label>
                <Switch
                  id="setup-asvg-switch"
                  data-testid="setup-asvg-switch"
                  checked={facts.isAlsoEmployedAsvg === true}
                  onCheckedChange={(checked) => updateFacts({ isAlsoEmployedAsvg: checked })}
                />
              </div>

              <div className="flex min-h-[60px] items-center justify-between gap-4 py-3.5">
                <label htmlFor="setup-eu-switch" className="min-w-0 cursor-pointer">
                  <span className="block text-sm font-medium text-text-primary">
                    {tLanding('setup.steps.revenueTax.euCrossBorder.title')}
                  </span>
                  <span className="mt-0.5 block text-xs text-text-secondary">
                    {tLanding('setup.steps.revenueTax.euCrossBorder.hint')}
                  </span>
                </label>
                <Switch
                  id="setup-eu-switch"
                  data-testid="setup-eu-switch"
                  checked={facts.hasEuCrossBorderServices === true}
                  onCheckedChange={(checked) => updateFacts({ hasEuCrossBorderServices: checked })}
                />
              </div>
            </div>
          </section>
        ) : null}

        {stepIndex === 4 ? (
          <section data-testid="setup-step-summary" className="flex flex-col gap-6">
            <div>
              <h1 className="de-compound-wrap text-2xl font-semibold leading-tight tracking-[-0.02em] text-text-primary sm:text-3xl">
                {tLanding('setup.steps.summary.title')}
              </h1>
              <p className="mt-2.5 text-sm leading-relaxed text-text-secondary sm:text-base">
                {tLanding('setup.steps.summary.subtitle')}
              </p>
            </div>

            <dl className="divide-y divide-border-subtle border-y border-border-subtle">
              <div className="flex flex-col gap-1.5 py-4 sm:flex-row sm:items-start sm:justify-between">
                <dt className="text-xs font-medium text-text-secondary">
                  {tLanding('setup.steps.summary.workLabel')}
                </dt>
                <dd className="flex flex-col items-start gap-1 sm:max-w-[340px] sm:items-end sm:text-right">
                  <Badge variant={getWorkBadgeTone(legalStatus.canWork)}>
                    {tWorkspace(getWorkLabelKey(legalStatus.canWork))}
                  </Badge>
                  <span className="text-xs leading-relaxed text-text-secondary">
                    {tWorkflow(legalStatus.canWorkReasonKey as WorkflowI18nKey)}
                  </span>
                </dd>
              </div>

              <div className="flex flex-col gap-1.5 py-4 sm:flex-row sm:items-start sm:justify-between">
                <dt className="text-xs font-medium text-text-secondary">
                  {tLanding('setup.steps.summary.invoicesLabel')}
                </dt>
                <dd className="flex flex-col items-start gap-1 sm:max-w-[340px] sm:items-end sm:text-right">
                  <Badge variant={getInvoiceBadgeTone(legalStatus.canIssueInvoices)}>
                    {tWorkspace(getInvoiceLabelKey(legalStatus.canIssueInvoices))}
                  </Badge>
                  <span className="text-xs leading-relaxed text-text-secondary">
                    {tWorkflow(legalStatus.canIssueInvoicesReasonKey as WorkflowI18nKey, {
                      limit: kleinbetragAmount,
                      threshold: ustThresholdAmount,
                      tolerance: ustToleranceAmount,
                    })}
                  </span>
                </dd>
              </div>

              <div className="flex items-center justify-between gap-4 py-3.5">
                <dt className="text-xs font-medium text-text-secondary">
                  {tLanding('setup.steps.summary.activeStepsLabel')}
                </dt>
                <dd className="font-mono text-sm font-medium tabular-nums text-text-primary">
                  {tLanding('setup.steps.summary.stepsCount', { count: activeStepsCount })}
                </dd>
              </div>

              <div className="flex items-center justify-between gap-4 py-3.5">
                <dt className="text-xs font-medium text-text-secondary">
                  {tLanding('setup.steps.summary.skippedStepsLabel')}
                </dt>
                <dd className="font-mono text-sm font-medium tabular-nums text-text-secondary">
                  {tLanding('setup.steps.summary.stepsCount', { count: skippedStepsCount })}
                </dd>
              </div>
            </dl>

            <p className="text-xs leading-relaxed text-text-secondary sm:text-sm">
              {tLanding('setup.steps.summary.readyNote')}
            </p>

            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <Button
                type="button"
                variant="primary"
                size="lg"
                data-testid="setup-finish-btn"
                onClick={onFinishToWorkspace}
                className="min-h-[46px] flex-1 justify-center gap-2 rounded-lg text-sm font-medium"
              >
                <span>{tLanding('setup.finishToOverview')}</span>
                <ArrowRight size={16} weight="regular" aria-hidden="true" />
              </Button>

              <Button
                type="button"
                variant="outline"
                size="lg"
                data-testid="setup-finish-voice-btn"
                onClick={onFinishWithVoice}
                className="min-h-[46px] justify-center gap-2 rounded-lg text-sm font-medium"
              >
                <Microphone size={16} weight="regular" aria-hidden="true" />
                <span>{tLanding('setup.finishWithVoice')}</span>
              </Button>
            </div>
          </section>
        ) : null}

        <div className="mt-8 flex items-center justify-between gap-3 border-t border-border-subtle pt-5">
          {!isFirstStep ? (
            <Button
              type="button"
              variant="ghost"
              size="md"
              data-testid="setup-prev-btn"
              onClick={() => setStepIndex((prev) => Math.max(0, prev - 1))}
              className="min-h-[44px] gap-1.5 text-text-secondary hover:text-text-primary"
            >
              <ArrowLeft size={15} weight="regular" aria-hidden="true" />
              <span>{tLanding('setup.back')}</span>
            </Button>
          ) : (
            <span />
          )}

          {!isLastStep ? (
            <Button
              type="button"
              variant="primary"
              size="md"
              data-testid="setup-next-btn"
              onClick={() => setStepIndex((prev) => Math.min(TOTAL_STEPS - 1, prev + 1))}
              className="min-h-[44px] gap-2 rounded-lg px-5"
            >
              <span>{tLanding('setup.next')}</span>
              <ArrowRight size={15} weight="regular" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </main>
    </div>
  );
}
