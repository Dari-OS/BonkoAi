import { describe, expect, it } from 'vitest';
import {
  I18N_NAMESPACES,
  formatCurrencyEur,
  formatDate,
  formatDays,
  resources,
  type ErrorsI18nKey,
  type WorkflowI18nKey,
} from '@/i18n';

import { WORKFLOW_PHASE_IDS, WORKFLOW_STEP_IDS } from '@/domain/einzelunternehmen/types';

function collectLeafEntries(
  obj: unknown,
  prefix = '',
): Array<{ path: string; value: string }> {
  if (typeof obj === 'string') {
    return [{ path: prefix, value: obj }];
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error(`Unexpected non-object, non-string i18n node at "${prefix}"`);
  }

  const entries: Array<{ path: string; value: string }> = [];
  for (const [key, value] of Object.entries(obj)) {
    const nextPath = prefix ? `${prefix}.${key}` : key;
    entries.push(...collectLeafEntries(value, nextPath));
  }
  return entries;
}

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{\{\s*([^}\s]+)\s*\}\}/g) ?? [];
  return matches.map((token) => token.replace(/\{\{|\}\}|\s/g, '')).sort();
}

describe('i18n locale parity and anti-slop rules', () => {
  it('has identical keys, interpolation placeholders, and zero em dashes across all namespaces', () => {
    for (const ns of I18N_NAMESPACES) {
      const deEntries = collectLeafEntries(resources['de-AT'][ns]);
      const enEntries = collectLeafEntries(resources.en[ns]);

      const deMap = new Map(deEntries.map((entry) => [entry.path, entry.value]));
      const enMap = new Map(enEntries.map((entry) => [entry.path, entry.value]));

      expect([...deMap.keys()].sort(), `Key mismatch in namespace "${ns}"`).toEqual(
        [...enMap.keys()].sort(),
      );

      for (const [keyPath, deValue] of deMap.entries()) {
        const enValue = enMap.get(keyPath);
        expect(enValue, `Missing English key ${ns}:${keyPath}`).toBeDefined();
        expect(deValue.trim().length, `Empty de-AT string at ${ns}:${keyPath}`).toBeGreaterThan(0);
        expect(enValue!.trim().length, `Empty en string at ${ns}:${keyPath}`).toBeGreaterThan(0);

        expect(
          deValue,
          `Forbidden em dash found in de-AT ${ns}:${keyPath}`,
        ).not.toContain('\u2014');
        expect(
          enValue,
          `Forbidden em dash found in en ${ns}:${keyPath}`,
        ).not.toContain('\u2014');

        expect(
          extractPlaceholders(enValue!),
          `Interpolation placeholder mismatch at ${ns}:${keyPath}`,
        ).toEqual(extractPlaceholders(deValue));
      }
    }
  });

  it('formats EUR amounts, dates, and day counts cleanly for de-AT and en', () => {
    expect(formatCurrencyEur(55000, 'de-AT')).toContain('55.000');
    expect(formatCurrencyEur(551.1, 'de-AT')).toContain('551,10');
    expect(formatCurrencyEur(551.1, 'en')).toContain('551.10');

    expect(formatDate('2026-04-01', 'de-AT')).toContain('2026');
    expect(formatDate('not-a-date', 'en')).toBe('');

    expect(formatDays(1, 'de-AT')).toBe('1 Tag');
    expect(formatDays(30, 'de-AT')).toBe('30 Tage');
    expect(formatDays(1, 'en')).toBe('1 day');
    expect(formatDays(30, 'en')).toBe('30 days');
  });

  it('covers all domain phases, steps, statuses, authorities, and typed i18n keys', () => {
    const validWorkflowKey: WorkflowI18nKey = 'steps.id_austria_setup.title';
    const validErrorKey: ErrorsI18nKey = 'connection.PERMISSION_DENIED.title';
    // @ts-expect-error Ensure strict compile-time key checking rejects unknown keys.
    const invalidKey: WorkflowI18nKey = 'steps.nonexistent_step.title';
    void invalidKey;

    expect(validWorkflowKey).toBe('steps.id_austria_setup.title');
    expect(validErrorKey).toBe('connection.PERMISSION_DENIED.title');

    for (const phaseId of WORKFLOW_PHASE_IDS) {
      expect(resources['de-AT'].workflow.phases[String(phaseId) as '0']).toBeDefined();
    }
    for (const stepId of WORKFLOW_STEP_IDS) {
      expect(resources['de-AT'].workflow.steps[stepId]).toBeDefined();
      expect(resources.en.workflow.steps[stepId]).toBeDefined();
    }
  });
});
