import type { AppLocale } from '@/contracts/protocol';

export function formatCurrencyEur(
  amount: number,
  locale: AppLocale,
  options?: {
    readonly minimumFractionDigits?: number;
    readonly maximumFractionDigits?: number;
  },
): string {
  const isWhole = Number.isInteger(amount);
  const minimumFractionDigits = options?.minimumFractionDigits ?? (isWhole ? 0 : 2);
  const maximumFractionDigits = options?.maximumFractionDigits ?? (isWhole ? 0 : 2);

  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits,
    maximumFractionDigits,
  }).format(amount);
}

export function formatDate(
  dateInput: string | number | Date,
  locale: AppLocale,
  dateStyle: 'short' | 'medium' | 'long' = 'medium',
): string {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return new Intl.DateTimeFormat(locale, {
    dateStyle,
  }).format(date);
}

export function formatDays(days: number, locale: AppLocale): string {
  const rounded = Math.round(days);
  const formattedNumber = new Intl.NumberFormat(locale).format(rounded);
  if (locale === 'de-AT') {
    return Math.abs(rounded) === 1 ? `${formattedNumber} Tag` : `${formattedNumber} Tage`;
  }
  return Math.abs(rounded) === 1 ? `${formattedNumber} day` : `${formattedNumber} days`;
}
