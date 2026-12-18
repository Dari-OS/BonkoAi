import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type {
  AddCompanyDocumentRequest,
  CompanyDocument,
  CompanyIdentifiers,
  CompanyRecord,
  CreateCompanyRequest,
  ImportCompanyRequest,
  ImportCompanyResponse,
  WorkflowSnapshotPayload,
} from '@/contracts';
import {
  DEFAULT_EINZELUNTERNEHMEN_FACTS,
  computeCompanyAuditSummary,
  getEinzelunternehmenRules,
  gruendungEinzelunternehmen,
  type EinzelunternehmenFacts,
  type StepOverridesMap,
  type TradeCategory,
  type WorkflowStepId,
} from '@/domain/einzelunternehmen';
import { useWorkflowStore } from './workflowStore';

export const COMPANIES_STORAGE_KEY = 'bonko-companies-v1';

interface PersistedCompaniesPayload {
  readonly schemaVersion: 1;
  readonly activeCompanyId: string | null;
  readonly companies: readonly CompanyRecord[];
}

function makeId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function cleanOptional(value: string | undefined | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function createInitialCompanyRecord(
  params?: CreateCompanyRequest,
  nowIso = new Date().toISOString(),
): CompanyRecord {
  const facts: EinzelunternehmenFacts = {
    ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
    activityDescription: params?.activityDescription ?? null,
  };
  const rules = getEinzelunternehmenRules(facts.rulesYear);
  const resolved = gruendungEinzelunternehmen(facts, undefined, { rules, nowIso });
  const identifiers: CompanyIdentifiers = {};
  const auditSummary = computeCompanyAuditSummary(facts, resolved.steps, identifiers, nowIso);

  return {
    companyId: makeId('co'),
    name: cleanOptional(params?.name) ?? 'Neues Einzelunternehmen',
    legalForm: 'einzelunternehmen',
    origin: params?.origin ?? 'agent_founding',
    createdAt: nowIso,
    updatedAt: nowIso,
    identifiers,
    facts,
    userLockedFacts: [],
    steps: resolved.steps,
    activeStepId: resolved.activeStepId,
    documents: [
      {
        id: makeId('doc'),
        title: 'Gründungs-Checkliste (AT 2026)',
        category: 'other',
        status: 'draft',
        summary:
          'Wird laufend vom KI-Assistenten gepflegt, sobald Tätigkeit, ID Austria und Steuerwahl feststehen.',
        source: 'agent_draft',
        createdAt: nowIso,
      },
    ],
    auditSummary,
  };
}

function buildImportedCompanyRecord(
  request: ImportCompanyRequest,
  nowIso = new Date().toISOString(),
): ImportCompanyResponse {
  const identifiers: CompanyIdentifiers = {
    ...(cleanOptional(request.gisaNumber) ? { gisaNumber: cleanOptional(request.gisaNumber) } : {}),
    ...(cleanOptional(request.taxNumber) ? { taxNumber: cleanOptional(request.taxNumber) } : {}),
    ...(cleanOptional(request.uidNumber)
      ? { uidNumber: cleanOptional(request.uidNumber)?.toUpperCase() }
      : {}),
    ...(cleanOptional(request.firmenbuchNumber)
      ? { firmenbuchNumber: cleanOptional(request.firmenbuchNumber) }
      : {}),
    ...(cleanOptional(request.svsAccountNumber)
      ? { svsAccountNumber: cleanOptional(request.svsAccountNumber) }
      : {}),
  };

  const tradeCategory: TradeCategory =
    request.tradeCategory && request.tradeCategory !== 'unknown'
      ? request.tradeCategory
      : identifiers.gisaNumber
        ? 'freies_gewerbe'
        : 'unknown';

  const vatRegime: EinzelunternehmenFacts['vatRegime'] =
    request.vatRegime && request.vatRegime !== 'unknown'
      ? request.vatRegime
      : request.expectedAnnualGrossRevenueEur !== undefined &&
          request.expectedAnnualGrossRevenueEur !== null
        ? request.expectedAnnualGrossRevenueEur <= 55000
          ? 'kleinunternehmer'
          : 'regelbesteuerung'
        : identifiers.uidNumber
          ? 'regelbesteuerung'
          : 'unknown';

  const facts: EinzelunternehmenFacts = {
    ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
    idAustriaStatus: 'full',
    citizenshipGroup: 'at',
    isFirstTimeFounder: false,
    useUspEgruendungBundle: true,
    activityDescription:
      cleanOptional(request.activityDescription) ?? cleanOptional(request.name) ?? null,
    tradeCategory,
    qualificationProof:
      tradeCategory === 'freies_gewerbe' || tradeCategory === 'neuer_selbststaendiger'
        ? 'not_applicable'
        : 'available',
    expectedAnnualGrossRevenueEur: request.expectedAnnualGrossRevenueEur ?? null,
    expectedAnnualProfitEur: request.expectedAnnualProfitEur ?? null,
    isAlsoEmployedAsvg: request.isAlsoEmployedAsvg ?? false,
    vatRegime,
    hasEuCrossBorderServices: request.hasEuCrossBorderServices ?? false,
    wantsFantasyName: Boolean(identifiers.firmenbuchNumber),
  };

  const overrides: StepOverridesMap = {};
  const importedCompletedStepIds: WorkflowStepId[] = [];

  const markCompleted = (stepId: WorkflowStepId, referenceNumber?: string) => {
    overrides[stepId] = {
      status: 'completed',
      referenceNumber,
      updatedAt: nowIso,
      updatedBy: 'user',
    };
    importedCompletedStepIds.push(stepId);
  };

  if (tradeCategory !== 'unknown') {
    markCompleted('activity_classification');
  }
  if (identifiers.gisaNumber) {
    markCompleted('gewerbeanmeldung_gisa', identifiers.gisaNumber);
  }
  if (identifiers.taxNumber) {
    markCompleted('finanzonline_databox_setup');
    markCompleted('finanzamt_verf24', identifiers.taxNumber);
  }
  if (identifiers.uidNumber && vatRegime === 'regelbesteuerung') {
    markCompleted('uid_and_ezustellung', identifiers.uidNumber);
  }
  if (identifiers.svsAccountNumber) {
    markCompleted('svs_registration', identifiers.svsAccountNumber);
  }
  if (identifiers.firmenbuchNumber) {
    markCompleted('firmenbuch_eu', identifiers.firmenbuchNumber);
  }

  const rules = getEinzelunternehmenRules(facts.rulesYear);
  const resolved = gruendungEinzelunternehmen(facts, overrides, { rules, nowIso });
  const auditSummary = computeCompanyAuditSummary(facts, resolved.steps, identifiers, nowIso);

  const documents: CompanyDocument[] = [];
  if (identifiers.gisaNumber) {
    documents.push({
      id: makeId('doc'),
      title: `GISA-Auszug (${identifiers.gisaNumber})`,
      category: 'trade',
      status: 'verified',
      summary: `Gewerbeberechtigung mit GISA-Zahl ${identifiers.gisaNumber} aus Unternehmensimport übernommen.`,
      source: 'imported',
      createdAt: nowIso,
    });
  }
  if (identifiers.taxNumber) {
    documents.push({
      id: makeId('doc'),
      title: `FinanzOnline Steuerakt (${identifiers.taxNumber})`,
      category: 'tax',
      status: 'verified',
      summary: `Steuernummer ${identifiers.taxNumber} im Gründungs- und Finanzcheck hinterlegt.`,
      source: 'imported',
      createdAt: nowIso,
    });
  }
  if (identifiers.uidNumber) {
    documents.push({
      id: makeId('doc'),
      title: `UID-Bescheid (${identifiers.uidNumber})`,
      category: 'tax',
      status: 'verified',
      summary: `Umsatzsteuer-Identifikationsnummer ${identifiers.uidNumber} erfasst.`,
      source: 'imported',
      createdAt: nowIso,
    });
  }
  if (identifiers.firmenbuchNumber) {
    documents.push({
      id: makeId('doc'),
      title: `Firmenbuchauszug (${identifiers.firmenbuchNumber})`,
      category: 'trade',
      status: 'verified',
      summary: `Firmenbucheintragung ${identifiers.firmenbuchNumber} als e.U. dokumentiert.`,
      source: 'imported',
      createdAt: nowIso,
    });
  }
  for (const file of request.importedFiles ?? []) {
    documents.push({
      id: makeId('doc'),
      title: file.title,
      category: 'bookkeeping',
      status: 'verified',
      fileName: file.fileName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      summary: file.summary,
      source: 'imported',
      createdAt: nowIso,
    });
  }
  if (documents.length === 0) {
    documents.push({
      id: makeId('doc'),
      title: 'Importiertes Unternehmensprofil',
      category: 'other',
      status: 'draft',
      summary: 'Stammdaten importiert; ergänze Bescheide oder prüfe offene Punkte im Finanzcheck.',
      source: 'imported',
      createdAt: nowIso,
    });
  }

  const company: CompanyRecord = {
    companyId: makeId('co'),
    name: request.name.trim(),
    legalForm: 'einzelunternehmen',
    origin: 'imported',
    createdAt: nowIso,
    updatedAt: nowIso,
    identifiers,
    facts,
    userLockedFacts: ['tradeCategory', 'vatRegime'],
    steps: resolved.steps,
    activeStepId: resolved.activeStepId,
    documents,
    auditSummary,
  };

  return { company, importedCompletedStepIds };
}

function readPersistedState(): PersistedCompaniesPayload {
  try {
    const raw = globalThis.localStorage?.getItem(COMPANIES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedCompaniesPayload>;
      if (Array.isArray(parsed.companies) && parsed.companies.length > 0) {
        const activeCompanyId =
          parsed.activeCompanyId &&
          parsed.companies.some((c) => c.companyId === parsed.activeCompanyId)
            ? parsed.activeCompanyId
            : parsed.companies[0].companyId;
        return {
          schemaVersion: 1,
          activeCompanyId,
          companies: parsed.companies,
        };
      }
    }
  } catch {
    // Ignore storage read/parse failures and seed a clean initial record.
  }

  const seeded = createInitialCompanyRecord();
  const initial: PersistedCompaniesPayload = {
    schemaVersion: 1,
    activeCompanyId: seeded.companyId,
    companies: [seeded],
  };
  writePersistedState(initial);
  return initial;
}

function writePersistedState(payload: PersistedCompaniesPayload): void {
  try {
    globalThis.localStorage?.setItem(COMPANIES_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private mode restrictions.
  }
}

let isApplyingCompanyToWorkflow = false;

function isBlankInitialWorkflow(
  wf: ReturnType<typeof useWorkflowStore.getState>,
): boolean {
  return (
    wf.version <= 1 &&
    wf.facts.tradeCategory === 'unknown' &&
    wf.facts.vatRegime === 'unknown' &&
    wf.facts.expectedAnnualGrossRevenueEur === null &&
    wf.facts.activityDescription === null &&
    wf.userLockedFacts.length === 0
  );
}

function hasPopulatedFacts(company: CompanyRecord): boolean {
  return (
    company.facts.tradeCategory !== 'unknown' ||
    company.facts.vatRegime !== 'unknown' ||
    company.facts.expectedAnnualGrossRevenueEur !== null ||
    company.facts.activityDescription !== null ||
    company.userLockedFacts.length > 0
  );
}

function applyCompanyToWorkflowStore(company: CompanyRecord): void {
  const wf = useWorkflowStore.getState();
  const snapshot: WorkflowSnapshotPayload = {
    version: Math.max(wf.version, 1),
    updatedAt: company.updatedAt,
    facts: company.facts,
    userLockedFacts: [...company.userLockedFacts],
    steps: company.steps,
    legalStatus: gruendungEinzelunternehmen(company.facts, company.steps, {
      rules: getEinzelunternehmenRules(company.facts.rulesYear),
      nowIso: company.updatedAt,
    }).legalStatus,
    activeStepId: company.activeStepId,
  };
  isApplyingCompanyToWorkflow = true;
  try {
    wf.applySnapshot(snapshot);
  } finally {
    isApplyingCompanyToWorkflow = false;
  }
}

export interface CompanyStoreState {
  readonly companies: readonly CompanyRecord[];
  readonly activeCompanyId: string | null;
  readonly hydrated: boolean;
  readonly importing: boolean;

  hydrate: () => void;
  selectCompany: (companyId: string) => void;
  createCompany: (params?: CreateCompanyRequest) => CompanyRecord;
  importCompany: (request: ImportCompanyRequest) => Promise<ImportCompanyResponse>;
  syncActiveFromWorkflow: () => void;
  addDocument: (request: AddCompanyDocumentRequest) => CompanyDocument | null;
  removeDocument: (documentId: string) => void;
  deleteCompany: (companyId: string) => void;
  resetCompaniesForTest: () => void;
}

export const useCompanyStore = create<CompanyStoreState>()(
  devtools(
    (set, get) => ({
      companies: [],
      activeCompanyId: null,
      hydrated: false,
      importing: false,

      hydrate: () => {
        const persisted = readPersistedState();
        set(
          {
            companies: persisted.companies,
            activeCompanyId: persisted.activeCompanyId,
            hydrated: true,
          },
          false,
          'company/hydrate',
        );
        const active = persisted.companies.find(
          (c) => c.companyId === persisted.activeCompanyId,
        );
        if (active) {
          applyCompanyToWorkflowStore(active);
        }
      },

      selectCompany: (companyId) => {
        const state = get();
        const target = state.companies.find((c) => c.companyId === companyId);
        if (!target) {
          return;
        }
        set({ activeCompanyId: companyId }, false, 'company/selectCompany');
        writePersistedState({
          schemaVersion: 1,
          activeCompanyId: companyId,
          companies: state.companies,
        });
        applyCompanyToWorkflowStore(target);
      },

      createCompany: (params) => {
        const state = get();
        const company = createInitialCompanyRecord(params);
        const nextCompanies = [company, ...state.companies];
        set(
          {
            companies: nextCompanies,
            activeCompanyId: company.companyId,
            hydrated: true,
          },
          false,
          'company/createCompany',
        );
        writePersistedState({
          schemaVersion: 1,
          activeCompanyId: company.companyId,
          companies: nextCompanies,
        });
        applyCompanyToWorkflowStore(company);
        return company;
      },

      importCompany: async (request) => {
        set({ importing: true }, false, 'company/importStart');
        try {
          await new Promise((resolve) => globalThis.setTimeout(resolve, 120));
          const response = buildImportedCompanyRecord(request);

          const latest = get();
          const nextCompanies = [response.company, ...latest.companies];
          set(
            {
              companies: nextCompanies,
              activeCompanyId: response.company.companyId,
              hydrated: true,
              importing: false,
            },
            false,
            'company/importSuccess',
          );
          writePersistedState({
            schemaVersion: 1,
            activeCompanyId: response.company.companyId,
            companies: nextCompanies,
          });
          applyCompanyToWorkflowStore(response.company);
          return response;
        } catch (error) {
          set({ importing: false }, false, 'company/importError');
          throw error;
        }
      },

      syncActiveFromWorkflow: () => {
        if (isApplyingCompanyToWorkflow) {
          return;
        }
        const state = get();
        if (!state.activeCompanyId) {
          return;
        }
        const existing = state.companies.find((c) => c.companyId === state.activeCompanyId);
        if (!existing) {
          return;
        }
        const wf = useWorkflowStore.getState();
        if (isBlankInitialWorkflow(wf) && hasPopulatedFacts(existing)) {
          applyCompanyToWorkflowStore(existing);
          return;
        }
        const nowIso = wf.updatedAt || new Date().toISOString();
        const auditSummary = computeCompanyAuditSummary(
          wf.facts,
          wf.steps,
          existing.identifiers,
          nowIso,
        );
        const derivedName =
          existing.origin === 'agent_founding' &&
          existing.name === 'Neues Einzelunternehmen' &&
          wf.facts.activityDescription
            ? wf.facts.activityDescription
            : existing.name;

        const updated: CompanyRecord = {
          ...existing,
          name: derivedName,
          updatedAt: nowIso,
          facts: wf.facts,
          userLockedFacts: wf.userLockedFacts,
          steps: wf.steps,
          activeStepId: wf.activeStepId,
          auditSummary,
        };

        const nextCompanies = state.companies.map((c) =>
          c.companyId === existing.companyId ? updated : c,
        );
        set({ companies: nextCompanies }, false, 'company/syncActiveFromWorkflow');
        writePersistedState({
          schemaVersion: 1,
          activeCompanyId: state.activeCompanyId,
          companies: nextCompanies,
        });
      },

      addDocument: (request) => {
        const state = get();
        const active = state.companies.find((c) => c.companyId === state.activeCompanyId);
        if (!active) {
          return null;
        }

        const nowIso = new Date().toISOString();
        const doc: CompanyDocument = {
          id: makeId('doc'),
          title: request.title.trim(),
          category: request.category,
          status: request.status ?? 'verified',
          fileName: request.fileName,
          mimeType: request.mimeType,
          sizeBytes: request.sizeBytes,
          summary: request.summary,
          source: request.source ?? 'uploaded',
          createdAt: nowIso,
        };

        const nextCompanies = state.companies.map((c) =>
          c.companyId === active.companyId
            ? { ...c, updatedAt: nowIso, documents: [doc, ...c.documents] }
            : c,
        );
        set({ companies: nextCompanies }, false, 'company/addDocument');
        writePersistedState({
          schemaVersion: 1,
          activeCompanyId: state.activeCompanyId,
          companies: nextCompanies,
        });
        return doc;
      },

      removeDocument: (documentId) => {
        const state = get();
        if (!state.activeCompanyId) {
          return;
        }
        const nowIso = new Date().toISOString();
        const nextCompanies = state.companies.map((c) =>
          c.companyId === state.activeCompanyId
            ? {
                ...c,
                updatedAt: nowIso,
                documents: c.documents.filter((d) => d.id !== documentId),
              }
            : c,
        );
        set({ companies: nextCompanies }, false, 'company/removeDocument');
        writePersistedState({
          schemaVersion: 1,
          activeCompanyId: state.activeCompanyId,
          companies: nextCompanies,
        });
      },

      deleteCompany: (companyId) => {
        const state = get();
        const remaining = state.companies.filter((c) => c.companyId !== companyId);
        const nextCompanies =
          remaining.length > 0 ? remaining : [createInitialCompanyRecord()];
        const nextActive =
          state.activeCompanyId === companyId
            ? nextCompanies[0].companyId
            : state.activeCompanyId;

        set(
          {
            companies: nextCompanies,
            activeCompanyId: nextActive,
          },
          false,
          'company/deleteCompany',
        );
        writePersistedState({
          schemaVersion: 1,
          activeCompanyId: nextActive,
          companies: nextCompanies,
        });
        const target = nextCompanies.find((c) => c.companyId === nextActive);
        if (target) {
          applyCompanyToWorkflowStore(target);
        }
      },

      resetCompaniesForTest: () => {
        try {
          globalThis.localStorage?.removeItem(COMPANIES_STORAGE_KEY);
        } catch {
          // Ignore test cleanup errors.
        }
        set(
          {
            companies: [],
            activeCompanyId: null,
            hydrated: false,
            importing: false,
          },
          false,
          'company/resetForTest',
        );
      },
    }),
    { name: 'bonko-company-store' },
  ),
);
