import type { EinzelunternehmenFacts, TradeCategory } from '@/domain/einzelunternehmen/types';
import type { CompanyProfile } from './types';

export interface ProjectedPhaseInfo {
  readonly phaseIndex: number;
  readonly id: string;
  readonly title: string;
  readonly status: 'answered' | 'current' | 'pending';
  readonly value?: string;
}

export interface GraphSection {
  readonly index: number;
  readonly prefix: string;
  readonly title: string;
}

/** The founding graph's sections, used until a graph spec arrives. */
const PHASES: readonly GraphSection[] = [
  { index: 0, prefix: 's0_', title: 'Preparation & ID Austria' },
  { index: 1, prefix: 's1_', title: 'Activity & Trade Licence' },
  { index: 2, prefix: 's2_', title: 'Social Insurance (SVS)' },
  { index: 3, prefix: 's3_', title: 'Tax Office (Finanzamt)' },
  { index: 4, prefix: 's4_', title: 'Optional Modules & Checklist' },
];

const SECTION_ID = /^s(\d+)_/;

/**
 * The sections of a graph spec (`{steps: {s0_start: {title}, s1_…}}`), one per
 * `sN_` step-id prefix, titled after their `sN_start` step (the part before a
 * colon, which names the topic). Falls back to the founding graph's sections
 * when the spec has no such steps.
 */
export function graphSectionsFromSpec(spec: unknown): readonly GraphSection[] {
  const steps =
    spec && typeof spec === 'object' && 'steps' in spec
      ? (spec as { steps?: unknown }).steps
      : null;
  if (!steps || typeof steps !== 'object') {
    return PHASES;
  }
  const entries = Object.entries(steps as Record<string, { title?: unknown } | null>);
  const indexes = new Set<number>();
  for (const [id] of entries) {
    const match = SECTION_ID.exec(id);
    if (match) indexes.add(Number(match[1]));
  }
  if (indexes.size === 0) {
    return PHASES;
  }
  const byId = new Map(entries);
  return [...indexes]
    .sort((a, b) => a - b)
    .map((index) => {
      const prefix = `s${index}_`;
      const start = byId.get(`${prefix}start`) ?? entries.find(([id]) => id.startsWith(prefix))?.[1];
      const raw = typeof start?.title === 'string' ? start.title : '';
      const title = (raw.split(':')[0] ?? '').trim() || raw || `${index}`;
      return { index, prefix, title };
    });
}

export function projectStepToPhase(
  stepId: string | null | undefined,
  sections: readonly GraphSection[] = PHASES,
): number {
  if (!stepId) {
    return sections[0]?.index ?? 0;
  }
  const found = sections.find((phase) => stepId.startsWith(phase.prefix));
  return found ? found.index : (sections[0]?.index ?? 0);
}

export function projectGraphPathToPhases(
  path: readonly string[],
  currentStepId: string | null,
  currentStepTitle: string,
  done: boolean,
  sections: readonly GraphSection[] = PHASES,
): { readonly activePhase: number; readonly nodes: readonly ProjectedPhaseInfo[] } {
  const effectiveId = currentStepId ?? (path.length > 0 ? path[path.length - 1] : null);
  const activePhase = projectStepToPhase(effectiveId, sections);
  const visitedPhases = new Set(path.map((step) => projectStepToPhase(step, sections)));

  const nodes: ProjectedPhaseInfo[] = sections.map((phase) => {
    const visited = visitedPhases.has(phase.index);
    const isCurrent = phase.index === activePhase && !done;
    let status: 'answered' | 'current' | 'pending';
    if (done && (visited || phase.index <= activePhase)) {
      status = 'answered';
    } else if (isCurrent) {
      status = 'current';
    } else if (visited || phase.index < activePhase) {
      status = 'answered';
    } else {
      status = 'pending';
    }

    return {
      phaseIndex: phase.index,
      id: `phase-${phase.index}`,
      title: phase.title,
      status,
      ...(isCurrent && currentStepTitle ? { value: currentStepTitle } : {}),
    };
  });

  return { activePhase, nodes };
}

function parseTradeCategory(tradeKind: string | null): TradeCategory | undefined {
  if (!tradeKind) {
    return undefined;
  }
  const lower = tradeKind.toLowerCase();
  if (lower.includes('95') || lower.includes('zuverl')) {
    return 'zuverlaessigkeitsgewerbe_95';
  }
  if (lower.includes('reglement') || lower.includes('regulat')) {
    return 'reglementiertes_gewerbe_standard';
  }
  if (lower.includes('neue') || lower.includes('new self')) {
    return 'neuer_selbststaendiger';
  }
  if (lower.includes('kammer') || lower.includes('freier beruf') || lower.includes('chamber')) {
    return 'freier_beruf';
  }
  if (lower.includes('frei') || lower.includes('free')) {
    return 'freies_gewerbe';
  }
  return undefined;
}

function formatTradeCategory(category: TradeCategory): string | undefined {
  switch (category) {
    case 'freies_gewerbe':
      return 'Freies Gewerbe';
    case 'reglementiertes_gewerbe_standard':
      return 'Reglementiertes Gewerbe';
    case 'zuverlaessigkeitsgewerbe_95':
      return 'Reglementiertes Gewerbe (§ 95 GewO)';
    case 'neuer_selbststaendiger':
      return 'Neue Selbständige';
    case 'freier_beruf':
      return 'Freier Beruf';
    case 'unknown':
      return undefined;
  }
}

export function companyProfileToWorkflowFacts(
  company: CompanyProfile,
): Partial<EinzelunternehmenFacts> {
  const patch: Record<string, unknown> = {};

  const activity = company.activity ?? company.trade;
  if (activity !== null) {
    patch.activityDescription = activity;
  }

  const parsedTrade = parseTradeCategory(company.trade_kind);
  if (parsedTrade !== undefined) {
    patch.tradeCategory = parsedTrade;
  }

  if (company.founded_on !== null) {
    patch.businessStartDate = company.founded_on;
  }

  if (company.small_business === true) {
    patch.vatRegime = 'kleinunternehmer';
  } else if (company.small_business === false) {
    patch.vatRegime = 'regelbesteuerung';
  }

  if (typeof company.employees === 'number') {
    patch.plansEmployees = company.employees > 0;
  }

  if (
    company.name !== null &&
    (company.legal_form?.toLowerCase().includes('e.u') || Boolean(company.register_number))
  ) {
    patch.wantsFantasyName = true;
  }

  return patch as Partial<EinzelunternehmenFacts>;
}

export function workflowFactsToCompanyPatch(
  facts: Partial<EinzelunternehmenFacts>,
): Partial<CompanyProfile> {
  const patch: Record<string, unknown> = {};

  if (facts.activityDescription !== undefined) {
    patch.activity = facts.activityDescription;
  }

  if (facts.businessStartDate !== undefined) {
    patch.founded_on = facts.businessStartDate;
  }

  if (facts.tradeCategory !== undefined) {
    const tradeKind = formatTradeCategory(facts.tradeCategory);
    if (tradeKind !== undefined) {
      patch.trade_kind = tradeKind;
    }
  }

  if (facts.vatRegime === 'kleinunternehmer') {
    patch.small_business = true;
  } else if (facts.vatRegime === 'regelbesteuerung') {
    patch.small_business = false;
  }

  if (facts.plansEmployees === false) {
    patch.employees = 0;
  }

  return patch as Partial<CompanyProfile>;
}

const DOCUMENT_KEYWORDS: ReadonlyArray<{ readonly pattern: RegExp; readonly label: string }> = [
  { pattern: /\bgewerbeschein|gisa[-\s]?auszug|gewerbeberechtigung\b/i, label: 'Gewerbeschein / GISA-Auszug' },
  { pattern: /\bmeldezettel|meldebestätigung\b/i, label: 'Meldezettel' },
  { pattern: /\bkontoauszug|kontoauszüge|bankauszug|bank\s+export\b/i, label: 'Kontoauszug (CSV/PDF)' },
  { pattern: /\bbelege?\b|\brechnung(en)?\b|\bausgangsrechnung|\beingangsrechnung/i, label: 'Belege / Rechnungen (PDF/Foto)' },
  { pattern: /\bsteuerbescheid|einkommensteuerbescheid|vorjahresbescheid\b/i, label: 'Steuerbescheid' },
  { pattern: /\bbusinessplan\b/i, label: 'Businessplan' },
  { pattern: /\baufenthaltstitel\b/i, label: 'Aufenthaltstitel' },
  { pattern: /\bbefähigungsnachweis|zeugnis|diplom\b/i, label: 'Befähigungsnachweis' },
];

const UPLOAD_INTENT_RE =
  /\b(hochladen|lade[n]?\s+.*hoch|anhängen|anhang|übermitteln|upload|attach|submit.*document|file|csv|pdf|foto|unterlagen)\b/i;

export function detectDocumentRequestFromQuestion(
  question: string,
  explicitDocs?: readonly string[],
): string[] {
  if (explicitDocs && explicitDocs.length > 0) {
    return explicitDocs.map((d) => d.trim()).filter((d) => d.length > 0);
  }
  if (!question.trim() || !UPLOAD_INTENT_RE.test(question)) {
    return [];
  }
  const matched: string[] = [];
  for (const entry of DOCUMENT_KEYWORDS) {
    if (entry.pattern.test(question)) {
      matched.push(entry.label);
    }
  }
  if (matched.length > 0) {
    return matched;
  }
  return ['Angefordertes Dokument (PDF, CSV, TXT oder Bild)'];
}
