import { describe, expect, it } from 'vitest';
import {
  buildIcsCalendar,
  foldIcsLine,
  type StatutoryDeadline,
} from '@/domain/einzelunternehmen';

describe('buildIcsCalendar RFC 5545 export', () => {
  it('builds a valid empty VCALENDAR with CRLF line endings when no deadlines are active', () => {
    const ics = buildIcsCalendar([], {});
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics).toContain('BEGIN:VCALENDAR\r\n');
    expect(ics).toContain('VERSION:2.0\r\n');
    expect(ics).toContain('END:VCALENDAR\r\n');
    expect(ics).not.toContain('BEGIN:VEVENT');
  });

  it('builds deterministic VEVENT blocks with all-day DATE values, VALARM, and escaped text', () => {
    const deadlines: StatutoryDeadline[] = [
      {
        id: 'svs_1m',
        dueDate: '2026-04-30',
        labelKey: 'deadlines.svs1m',
      },
      {
        id: 'finanzamt_verf24_1m',
        dueDate: '2026-05-01',
        labelKey: 'deadlines.finanzamtVerf241m',
      },
    ];

    const ics = buildIcsCalendar(
      deadlines,
      {
        svs_1m: 'SVS-Meldung; Frist, Teil \\ 1',
        finanzamt_verf24_1m: 'Finanzamt Verf 24',
      },
      {
        calendarName: 'Gründungsfristen 2026',
        dtStampIso: '2026-04-01T09:15:30.000Z',
        descriptionLabels: {
          svs_1m: 'Bitte über svs.at melden\nUnfallversicherung beachten',
        },
        alarmDescription: 'Frist in 7 Tagen',
      },
    );

    expect(ics).toContain('X-WR-CALNAME:Gründungsfristen 2026\r\n');
    expect(ics).toContain('UID:svs_1m-20260430@bonko.at\r\n');
    expect(ics).toContain('DTSTAMP:20260401T091530Z\r\n');
    expect(ics).toContain('DTSTART;VALUE=DATE:20260430\r\n');
    expect(ics).toContain('DTEND;VALUE=DATE:20260501\r\n');
    expect(ics).toContain('SUMMARY:SVS-Meldung\\; Frist\\, Teil \\\\ 1\r\n');
    expect(ics).toContain(
      'DESCRIPTION:Bitte über svs.at melden\\nUnfallversicherung beachten\r\n',
    );
    expect(ics).toContain('BEGIN:VALARM\r\nTRIGGER:-P7D\r\nACTION:DISPLAY\r\n');
    expect(ics).toContain('UID:finanzamt_verf24_1m-20260501@bonko.at\r\n');
    expect(ics).toContain('DTSTART;VALUE=DATE:20260501\r\n');
    expect(ics).toContain('DTEND;VALUE=DATE:20260502\r\n');
  });

  it('folds long UTF-8 lines with German umlauts at <= 75 octets without splitting characters', () => {
    const longLine =
      'SUMMARY:Überprüfung der Kleinunternehmerregelung und Sozialversicherungspflicht in Österreich (Gründungsakt Einzelunternehmen)';
    const folded = foldIcsLine(longLine);
    const segments = folded.split('\r\n');

    expect(segments.length).toBeGreaterThan(1);
    const encoder = new TextEncoder();
    for (const [idx, segment] of segments.entries()) {
      expect(encoder.encode(segment).length).toBeLessThanOrEqual(75);
      if (idx > 0) {
        expect(segment.startsWith(' ')).toBe(true);
      }
    }

    const unfolded = segments.map((s, idx) => (idx === 0 ? s : s.slice(1))).join('');
    expect(unfolded).toBe(longLine);
  });

  it('throws on invalid statutory deadline dates', () => {
    expect(() =>
      buildIcsCalendar(
        [{ id: 'svs_1m', dueDate: '2026-02-30', labelKey: 'deadlines.svs1m' }],
        {},
      ),
    ).toThrow(/Invalid statutory deadline ISO date/);
  });
});
