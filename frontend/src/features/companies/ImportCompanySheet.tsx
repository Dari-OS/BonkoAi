import * as React from 'react';
import { UploadSimple } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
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
} from '@/components/ui';
import { workflowFactsToCompanyPatch } from '@/adapters/bonko';
import type { TradeCategory, VatRegime } from '@/domain/einzelunternehmen';
import { useCompanyStore } from '@/stores';
import { useBonkoStore } from '@/stores/bonkoStore';

export interface ImportCompanySheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onImported?: () => void;
}

interface ParsedImportFile {
  readonly title: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly summary: string;
}

const TRADE_CATEGORIES: readonly Exclude<TradeCategory, 'unknown'>[] = [
  'freies_gewerbe',
  'reglementiertes_gewerbe_standard',
  'zuverlaessigkeitsgewerbe_95',
  'neuer_selbststaendiger',
  'freier_beruf',
];

const VAT_REGIMES: readonly Exclude<VatRegime, 'unknown'>[] = [
  'kleinunternehmer',
  'regelbesteuerung',
];

/**
 * Slide-over drawer for importing an existing Austrian sole proprietorship into
 * persistent workspace state with inferred completed steps and financial audit baseline.
 */
export function ImportCompanySheet({
  open,
  onOpenChange,
  onImported,
}: ImportCompanySheetProps) {
  const { t } = useTranslation(['workspace', 'common']);
  const importCompany = useCompanyStore((s) => s.importCompany);
  const importing = useCompanyStore((s) => s.importing);

  const [name, setName] = React.useState('');
  const [gisaNumber, setGisaNumber] = React.useState('');
  const [taxNumber, setTaxNumber] = React.useState('');
  const [uidNumber, setUidNumber] = React.useState('');
  const [firmenbuchNumber, setFirmenbuchNumber] = React.useState('');
  const [tradeCategory, setTradeCategory] = React.useState<TradeCategory>('freies_gewerbe');
  const [vatRegime, setVatRegime] = React.useState<VatRegime>('kleinunternehmer');
  const [revenueInput, setRevenueInput] = React.useState('');
  const [profitInput, setProfitInput] = React.useState('');
  const [attachedFile, setAttachedFile] = React.useState<ParsedImportFile | null>(null);
  const [rawFile, setRawFile] = React.useState<File | null>(null);

  const resetForm = React.useCallback(() => {
    setName('');
    setGisaNumber('');
    setTaxNumber('');
    setUidNumber('');
    setFirmenbuchNumber('');
    setTradeCategory('freies_gewerbe');
    setVatRegime('kleinunternehmer');
    setRevenueInput('');
    setProfitInput('');
    setAttachedFile(null);
    setRawFile(null);
  }, []);

  const handleLoadSample = () => {
    setName('Atelier Donau e.U.');
    setGisaNumber('34981204');
    setTaxNumber('09-123/4567');
    setUidNumber('');
    setFirmenbuchNumber('FN 581240a');
    setTradeCategory('freies_gewerbe');
    setVatRegime('kleinunternehmer');
    setRevenueInput('42000');
    setProfitInput('28500');
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    const summaryParts: string[] = [];
    try {
      const text = await file.text();
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        if (typeof parsed.name === 'string') setName(parsed.name);
        if (typeof parsed.gisaNumber === 'string') setGisaNumber(parsed.gisaNumber);
        if (typeof parsed.gisa_number === 'string') setGisaNumber(parsed.gisa_number);
        if (typeof parsed.taxNumber === 'string') setTaxNumber(parsed.taxNumber);
        if (typeof parsed.tax_number === 'string') setTaxNumber(parsed.tax_number);
        if (typeof parsed.uidNumber === 'string') setUidNumber(parsed.uidNumber);
        if (typeof parsed.vat_id === 'string') setUidNumber(parsed.vat_id);
        if (typeof parsed.firmenbuchNumber === 'string') {
          setFirmenbuchNumber(parsed.firmenbuchNumber);
        }
        if (typeof parsed.register_number === 'string') {
          setFirmenbuchNumber(parsed.register_number);
        }
        if (typeof parsed.expectedAnnualGrossRevenueEur === 'number') {
          setRevenueInput(String(parsed.expectedAnnualGrossRevenueEur));
        }
        summaryParts.push('JSON-Stammdaten ausgewertet');
      } else {
        summaryParts.push(text.slice(0, 140).trim() || file.name);
      }
    } catch {
      summaryParts.push(file.name);
    }

    setRawFile(file);
    setAttachedFile({
      title: file.name,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      summary: summaryParts.join(' '),
    });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || importing) {
      return;
    }

    const parsedRevenue = Number.parseFloat(revenueInput);
    const parsedProfit = Number.parseFloat(profitInput);
    const fileToUpload = rawFile;

    await importCompany({
      name: trimmedName,
      gisaNumber: gisaNumber.trim() || undefined,
      taxNumber: taxNumber.trim() || undefined,
      uidNumber: uidNumber.trim() || undefined,
      firmenbuchNumber: firmenbuchNumber.trim() || undefined,
      tradeCategory,
      vatRegime,
      expectedAnnualGrossRevenueEur: Number.isFinite(parsedRevenue) ? parsedRevenue : null,
      expectedAnnualProfitEur: Number.isFinite(parsedProfit) ? parsedProfit : null,
      importedFiles: attachedFile ? [attachedFile] : undefined,
    });

    const bonko = useBonkoStore.getState();
    if (bonko.authStatus === 'authenticated') {
      const workflowPatch = workflowFactsToCompanyPatch({
        ...(tradeCategory !== 'unknown' ? { tradeCategory } : {}),
        ...(vatRegime !== 'unknown' ? { vatRegime } : {}),
      });
      const notesParts: string[] = [];
      if (Number.isFinite(parsedRevenue)) {
        notesParts.push(`Expected annual gross revenue: EUR ${parsedRevenue}`);
      }
      if (Number.isFinite(parsedProfit)) {
        notesParts.push(`Expected annual profit: EUR ${parsedProfit}`);
      }
      void bonko
        .syncCompanyPatch({
          name: trimmedName,
          stage: 'active',
          legal_form: 'Einzelunternehmen',
          gisa_number: gisaNumber.trim() || null,
          tax_number: taxNumber.trim() || null,
          vat_id: uidNumber.trim() || null,
          register_number: firmenbuchNumber.trim() || null,
          ...workflowPatch,
          ...(notesParts.length > 0 ? { notes: notesParts.join(' · ') } : {}),
        })
        .catch(() => {});
      if (fileToUpload) {
        void bonko.uploadPendingDocument(fileToUpload).catch(() => {});
      }
    }

    resetForm();
    onOpenChange(false);
    onImported?.();
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-testid="import-company-sheet"
        className="w-[min(94vw,460px)] bg-surface-card"
      >
        <SheetHeader>
          <SheetTitle>{t('companies.importSheetTitle')}</SheetTitle>
          <SheetDescription>{t('companies.importSheetDescription')}</SheetDescription>
        </SheetHeader>

        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-rail/70 px-3 py-2.5">
            <label
              htmlFor="import-company-file-input"
              className="flex cursor-pointer items-center gap-2 text-xs font-medium text-text-primary"
            >
              <UploadSimple size={15} weight="regular" className="text-accent-primary" aria-hidden="true" />
              <span>{attachedFile ? attachedFile.fileName : t('companies.importFileLabel')}</span>
              <input
                id="import-company-file-input"
                data-testid="import-company-file"
                type="file"
                accept=".json,.csv,.txt,.pdf"
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="import-sample-btn"
              onClick={handleLoadSample}
              className="min-h-9 text-xs font-medium text-accent-primary hover:bg-surface-canvas"
            >
              {t('companies.importSampleButton')}
            </Button>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="import-company-name" className="text-xs font-medium text-text-secondary">
              {t('companies.fields.name')}
            </label>
            <Input
              id="import-company-name"
              data-testid="import-company-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('companies.fields.namePlaceholder')}
            />
          </div>

          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="import-gisa-number" className="text-xs font-medium text-text-secondary">
                {t('companies.fields.gisaNumber')}
              </label>
              <Input
                id="import-gisa-number"
                data-testid="import-gisa-number"
                value={gisaNumber}
                onChange={(e) => setGisaNumber(e.target.value)}
                placeholder={t('companies.fields.gisaPlaceholder')}
                className="font-mono"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="import-tax-number" className="text-xs font-medium text-text-secondary">
                {t('companies.fields.taxNumber')}
              </label>
              <Input
                id="import-tax-number"
                data-testid="import-tax-number"
                value={taxNumber}
                onChange={(e) => setTaxNumber(e.target.value)}
                placeholder={t('companies.fields.taxPlaceholder')}
                className="font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="import-uid-number" className="text-xs font-medium text-text-secondary">
                {t('companies.fields.uidNumber')}
              </label>
              <Input
                id="import-uid-number"
                data-testid="import-uid-number"
                value={uidNumber}
                onChange={(e) => setUidNumber(e.target.value)}
                placeholder={t('companies.fields.uidPlaceholder')}
                className="font-mono"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="import-firmenbuch" className="text-xs font-medium text-text-secondary">
                {t('companies.fields.firmenbuchNumber')}
              </label>
              <Input
                id="import-firmenbuch"
                data-testid="import-firmenbuch"
                value={firmenbuchNumber}
                onChange={(e) => setFirmenbuchNumber(e.target.value)}
                placeholder={t('companies.fields.firmenbuchPlaceholder')}
                className="font-mono"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="import-trade-category" className="text-xs font-medium text-text-secondary">
              {t('companies.fields.tradeCategory')}
            </label>
            <Select
              value={tradeCategory}
              onValueChange={(value) => setTradeCategory(value as TradeCategory)}
            >
              <SelectTrigger id="import-trade-category" data-testid="import-trade-category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TRADE_CATEGORIES.map((category) => (
                  <SelectItem key={category} value={category}>
                    {t(`caseProfile.options.tradeCategory.${category}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="import-vat-regime" className="text-xs font-medium text-text-secondary">
              {t('companies.fields.vatRegime')}
            </label>
            <Select value={vatRegime} onValueChange={(value) => setVatRegime(value as VatRegime)}>
              <SelectTrigger id="import-vat-regime" data-testid="import-vat-regime">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {VAT_REGIMES.map((regime) => (
                  <SelectItem key={regime} value={regime}>
                    {t(`caseProfile.options.vatRegime.${regime}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="import-revenue" className="text-xs font-medium text-text-secondary">
                {t('companies.fields.expectedRevenue')}
              </label>
              <Input
                id="import-revenue"
                data-testid="import-revenue"
                type="number"
                min={0}
                step={500}
                value={revenueInput}
                onChange={(e) => setRevenueInput(e.target.value)}
                placeholder="42000"
                className="font-mono tabular-nums"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="import-profit" className="text-xs font-medium text-text-secondary">
                {t('companies.fields.expectedProfit')}
              </label>
              <Input
                id="import-profit"
                data-testid="import-profit"
                type="number"
                min={0}
                step={500}
                value={profitInput}
                onChange={(e) => setProfitInput(e.target.value)}
                placeholder="28500"
                className="font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="mt-2 flex items-center justify-end gap-2 border-t border-border-subtle pt-4">
            <Button
              type="button"
              variant="ghost"
              size="md"
              onClick={() => onOpenChange(false)}
            >
              {t('common:actions.cancel')}
            </Button>

            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={!name.trim() || importing}
              data-testid="import-submit-btn"
            >
              {importing ? t('companies.importSubmitting') : t('companies.importSubmit')}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
