import type { AppLocale } from '@/i18n';
import {
  AT_EINZELUNTERNEHMEN_2026_RULES,
  buildIcsCalendar,
  type EinzelunternehmenRules2026,
  type StatutoryDeadline,
} from '@/domain/einzelunternehmen';

export interface DownloadIcsParams {
  readonly deadlines: readonly StatutoryDeadline[];
  readonly locale: AppLocale;
  readonly calendarName: string;
  readonly summaryLabels: Readonly<Partial<Record<StatutoryDeadline['id'], string>>>;
  readonly descriptionLabels?: Readonly<Partial<Record<StatutoryDeadline['id'], string>>>;
  readonly alarmDescription?: string;
  readonly dtStampIso?: string;
  readonly filename?: string;
}

export function buildWorkflowIcsPayload({
  deadlines,
  calendarName,
  summaryLabels,
  descriptionLabels,
  alarmDescription,
  dtStampIso,
}: Omit<DownloadIcsParams, 'locale' | 'filename'>): string {
  return buildIcsCalendar(deadlines, summaryLabels, {
    calendarName,
    descriptionLabels,
    alarmDescription,
    dtStampIso: dtStampIso ?? new Date().toISOString(),
  });
}

export function downloadIcsFile(params: DownloadIcsParams): string {
  const icsContent = buildWorkflowIcsPayload(params);
  const filename =
    params.filename ??
    (params.locale === 'de-AT'
      ? 'bonko-gruendungsfristen-2026.ics'
      : 'bonko-founding-deadlines-2026.ics');

  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return icsContent;
  }

  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const canCreateObjectUrl = typeof URL.createObjectURL === 'function';
  const objectUrl = canCreateObjectUrl
    ? URL.createObjectURL(blob)
    : `data:text/calendar;charset=utf-8,${encodeURIComponent(icsContent)}`;

  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';

  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    document.body.removeChild(anchor);
    if (canCreateObjectUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }

  return icsContent;
}

export function createWorkflowIcsSummaryMap(
  rules: EinzelunternehmenRules2026 = AT_EINZELUNTERNEHMEN_2026_RULES,
  labels: {
    readonly svsSummary: string;
    readonly finanzamtSummary: string;
  },
): Readonly<Partial<Record<StatutoryDeadline['id'], string>>> {
  void rules;
  return {
    svs_1m: labels.svsSummary,
    finanzamt_verf24_1m: labels.finanzamtSummary,
  };
}
