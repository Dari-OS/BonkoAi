import { addDaysToIsoDate, parseIsoCalendarDate } from './permissions';
import type { StatutoryDeadline } from './types';

export interface IcsCalendarOptions {
  readonly prodId?: string;
  readonly calendarName?: string;
  readonly dtStampIso?: string;
  readonly descriptionLabels?: Readonly<Partial<Record<StatutoryDeadline['id'], string>>>;
  readonly alarmDescription?: string;
}

const DEFAULT_PROD_ID = '-//Bonko//Einzelunternehmen AT 2026//DE';
const RFC5545_MAX_LINE_OCTETS = 75;

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function utf8ByteLength(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code <= 0x7f) return 1;
  if (code <= 0x7ff) return 2;
  if (code <= 0xffff) return 3;
  return 4;
}

export function foldIcsLine(line: string): string {
  const lines: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const char of line) {
    const charBytes = utf8ByteLength(char);
    if (currentBytes + charBytes > RFC5545_MAX_LINE_OCTETS && current.length > 0) {
      lines.push(current);
      current = ` ${char}`;
      currentBytes = 1 + charBytes;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }

  if (current.length > 0 || lines.length === 0) {
    lines.push(current);
  }

  return lines.join('\r\n');
}

function toCompactDate(isoDate: string): string {
  const parts = parseIsoCalendarDate(isoDate);
  if (!parts) {
    throw new Error(`Invalid statutory deadline ISO date: "${isoDate}"`);
  }
  return `${String(parts.year).padStart(4, '0')}${String(parts.month).padStart(2, '0')}${String(parts.day).padStart(2, '0')}`;
}

function formatUtcStamp(dtStampIso: string | undefined, fallbackCompactDate: string): string {
  if (!dtStampIso) {
    return `${fallbackCompactDate}T080000Z`;
  }
  const parsed = new Date(dtStampIso);
  if (Number.isNaN(parsed.getTime())) {
    return `${fallbackCompactDate}T080000Z`;
  }
  const y = String(parsed.getUTCFullYear()).padStart(4, '0');
  const m = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const d = String(parsed.getUTCDate()).padStart(2, '0');
  const hh = String(parsed.getUTCHours()).padStart(2, '0');
  const mm = String(parsed.getUTCMinutes()).padStart(2, '0');
  const ss = String(parsed.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

export function buildIcsCalendar(
  deadlines: readonly StatutoryDeadline[],
  summaryLabels: Readonly<Partial<Record<StatutoryDeadline['id'], string>>>,
  options?: IcsCalendarOptions,
): string {
  const prodId = options?.prodId ?? DEFAULT_PROD_ID;
  const rawLines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${escapeIcsText(prodId)}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];

  if (options?.calendarName) {
    rawLines.push(`X-WR-CALNAME:${escapeIcsText(options.calendarName)}`);
  }

  for (const deadline of deadlines) {
    const startCompact = toCompactDate(deadline.dueDate);
    const nextIso = addDaysToIsoDate(deadline.dueDate, 1);
    if (!nextIso) {
      throw new Error(`Unable to compute DTEND for deadline date "${deadline.dueDate}"`);
    }
    const endCompact = toCompactDate(nextIso);
    const dtStamp = formatUtcStamp(options?.dtStampIso, startCompact);
    const summary = summaryLabels[deadline.id] ?? deadline.labelKey;
    const description = options?.descriptionLabels?.[deadline.id];
    const alarmDesc = options?.alarmDescription ?? summary;

    rawLines.push('BEGIN:VEVENT');
    rawLines.push(`UID:${deadline.id}-${startCompact}@bonko.at`);
    rawLines.push(`DTSTAMP:${dtStamp}`);
    rawLines.push(`DTSTART;VALUE=DATE:${startCompact}`);
    rawLines.push(`DTEND;VALUE=DATE:${endCompact}`);
    rawLines.push(`SUMMARY:${escapeIcsText(summary)}`);
    if (description) {
      rawLines.push(`DESCRIPTION:${escapeIcsText(description)}`);
    }
    rawLines.push('STATUS:CONFIRMED');
    rawLines.push('TRANSP:TRANSPARENT');
    rawLines.push('BEGIN:VALARM');
    rawLines.push('TRIGGER:-P7D');
    rawLines.push('ACTION:DISPLAY');
    rawLines.push(`DESCRIPTION:${escapeIcsText(alarmDesc)}`);
    rawLines.push('END:VALARM');
    rawLines.push('END:VEVENT');
  }

  rawLines.push('END:VCALENDAR');

  return `${rawLines.map(foldIcsLine).join('\r\n')}\r\n`;
}
