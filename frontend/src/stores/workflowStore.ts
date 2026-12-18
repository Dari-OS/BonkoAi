import { create } from 'zustand';
import { devtools, subscribeWithSelector } from 'zustand/middleware';
import type {
  WorkflowFactProposalPayload,
  WorkflowMutationRejectedPayload,
  WorkflowPatchPayload,
  WorkflowSnapshotPayload,
  WorkflowStepRuntimeState,
} from '@/contracts/workflow';
import {
  DEFAULT_EINZELUNTERNEHMEN_FACTS,
  getEinzelunternehmenRules,
  gruendungEinzelunternehmen,
  type DerivedLegalStatus,
  type EinzelunternehmenFacts,
  type StatutoryDeadline,
  type StepOverridesMap,
  type WorkflowStepId,
  type WorkflowStepStatus,
} from '@/domain/einzelunternehmen';

export const WORKFLOW_DRAFT_STORAGE_KEY = 'bonko-workflow-draft-v1';

export interface WorkflowVersionGap {
  readonly expectedVersion: number;
  readonly receivedBaseVersion: number;
  readonly receivedNewVersion: number;
}

export interface WorkflowRollbackSnapshot {
  readonly version: number;
  readonly updatedAt: string;
  readonly facts: EinzelunternehmenFacts;
  readonly userLockedFacts: readonly (keyof EinzelunternehmenFacts)[];
  readonly steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>;
  readonly legalStatus: DerivedLegalStatus;
  readonly activeStepId: WorkflowStepId | null;
}

export interface PendingWorkflowMutation {
  readonly mutationId: string;
  readonly kind: 'fact_override' | 'step_acknowledge';
  readonly baseVersion: number;
  readonly createdAt: string;
  readonly previousSnapshot: WorkflowRollbackSnapshot;
}

export interface WorkflowMutationHistoryEntry {
  readonly mutationId: string;
  readonly source: 'optimistic' | 'server_patch';
  readonly previousSnapshot: WorkflowRollbackSnapshot;
  readonly changedFactKeys: readonly (keyof EinzelunternehmenFacts)[];
  readonly changedStepIds: readonly WorkflowStepId[];
}

export interface WorkflowStepDiff {
  readonly stepId: WorkflowStepId;
  readonly fromStatus: WorkflowStepStatus;
  readonly toStatus: WorkflowStepStatus;
}

export interface WorkflowOverrideDiffPreview {
  readonly changedFacts: readonly (keyof EinzelunternehmenFacts)[];
  readonly stepChanges: readonly WorkflowStepDiff[];
  readonly previousLegalStatus: DerivedLegalStatus;
  readonly nextLegalStatus: DerivedLegalStatus;
  readonly canWorkChanged: boolean;
  readonly canIssueInvoicesChanged: boolean;
  readonly addedDeadlines: readonly StatutoryDeadline[];
  readonly removedDeadlines: readonly StatutoryDeadline[];
  readonly addedWarnings: readonly string[];
  readonly removedWarnings: readonly string[];
  readonly nextActiveStepId: WorkflowStepId | null;
}

export interface ApplyPatchResult {
  readonly applied: boolean;
  readonly versionGap: boolean;
  readonly stale: boolean;
}

export interface OptimisticFactOverrideIntent {
  readonly mutationId: string;
  readonly baseVersion: number;
  readonly changes: Partial<EinzelunternehmenFacts>;
  readonly lockFacts: boolean;
}

export interface OptimisticStepAcknowledgeIntent {
  readonly mutationId: string;
  readonly baseVersion: number;
  readonly stepId: WorkflowStepId;
  readonly targetStatus: 'active' | 'async_waiting' | 'completed';
  readonly referenceNumber?: string;
  readonly submittedAt?: string;
}

export interface ResolveFactProposalResult {
  readonly decision: 'accept' | 'reject';
  readonly proposal: WorkflowFactProposalPayload;
  readonly overrideIntent?: OptimisticFactOverrideIntent;
}

interface PersistedWorkflowDraft {
  readonly schemaVersion: 1;
  readonly savedAt: string;
  readonly lastVisitedAt: string;
  readonly version: number;
  readonly updatedAt: string;
  readonly facts: EinzelunternehmenFacts;
  readonly userLockedFacts: readonly (keyof EinzelunternehmenFacts)[];
  readonly steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>;
  readonly activeStepId: WorkflowStepId | null;
}

export interface WorkflowState {
  readonly version: number;
  readonly updatedAt: string;
  readonly facts: EinzelunternehmenFacts;
  readonly userLockedFacts: readonly (keyof EinzelunternehmenFacts)[];
  readonly steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>;
  readonly legalStatus: DerivedLegalStatus;
  readonly activeStepId: WorkflowStepId | null;
  readonly pendingMutations: readonly PendingWorkflowMutation[];
  readonly mutationHistory: readonly WorkflowMutationHistoryEntry[];
  readonly factProposals: readonly WorkflowFactProposalPayload[];
  readonly lastConflictReason: WorkflowMutationRejectedPayload['reason'] | null;
  readonly versionGapDetected: boolean;
  readonly expectedNextVersion: number | null;
  readonly lastVisitedAt: string | null;
  readonly previousVisitAt: string | null;

  applySnapshot: (snapshot: WorkflowSnapshotPayload) => void;
  applyPatch: (
    patch: WorkflowPatchPayload,
    options?: { readonly onVersionGap?: (gap: WorkflowVersionGap) => void },
  ) => ApplyPatchResult;
  applyMutationRejected: (rejection: WorkflowMutationRejectedPayload) => void;
  applyFactProposal: (proposal: WorkflowFactProposalPayload) => void;
  resolveFactProposal: (
    proposalId: string,
    decision: 'accept' | 'reject',
    options?: { readonly nowIso?: string; readonly mutationId?: string },
  ) => ResolveFactProposalResult | null;
  previewFactOverrideDiff: (
    changes: Partial<EinzelunternehmenFacts>,
  ) => WorkflowOverrideDiffPreview;
  applyOptimisticFactOverride: (params: {
    readonly changes: Partial<EinzelunternehmenFacts>;
    readonly lockFacts?: boolean;
    readonly mutationId?: string;
    readonly nowIso?: string;
  }) => OptimisticFactOverrideIntent;
  applyOptimisticStepAcknowledge: (params: {
    readonly stepId: WorkflowStepId;
    readonly targetStatus: 'active' | 'async_waiting' | 'completed';
    readonly referenceNumber?: string;
    readonly submittedAt?: string;
    readonly mutationId?: string;
    readonly nowIso?: string;
  }) => OptimisticStepAcknowledgeIntent;
  revertByMutationId: (mutationId: string, nowIso?: string) => boolean;
  setFactLocked: (factKey: keyof EinzelunternehmenFacts, locked: boolean) => void;
  clearConflictReason: () => void;
  hydrateDraft: (nowIso?: string) => boolean;
  persistDraft: (nowIso?: string) => void;
  clearDraft: () => void;
  resetWorkflow: (options?: {
    readonly nowIso?: string;
    readonly clearStorage?: boolean;
  }) => void;
}

const MAX_MUTATION_HISTORY = 50;
let fallbackMutationCounter = 0;

function generateMutationId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  fallbackMutationCounter += 1;
  return `wf-mut-${Date.now()}-${fallbackMutationCounter}`;
}

function nowIsoString(overrideIso?: string): string {
  return overrideIso ?? new Date().toISOString();
}

function dedupeFactKeys(
  keys: readonly (keyof EinzelunternehmenFacts)[],
): (keyof EinzelunternehmenFacts)[] {
  return Array.from(new Set(keys));
}

function captureRollbackSnapshot(state: {
  readonly version: number;
  readonly updatedAt: string;
  readonly facts: EinzelunternehmenFacts;
  readonly userLockedFacts: readonly (keyof EinzelunternehmenFacts)[];
  readonly steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>;
  readonly legalStatus: DerivedLegalStatus;
  readonly activeStepId: WorkflowStepId | null;
}): WorkflowRollbackSnapshot {
  return {
    version: state.version,
    updatedAt: state.updatedAt,
    facts: { ...state.facts },
    userLockedFacts: [...state.userLockedFacts],
    steps: { ...state.steps },
    legalStatus: state.legalStatus,
    activeStepId: state.activeStepId,
  };
}

function appendHistoryEntry(
  history: readonly WorkflowMutationHistoryEntry[],
  entry: WorkflowMutationHistoryEntry,
): WorkflowMutationHistoryEntry[] {
  const filtered = history.filter((item) => item.mutationId !== entry.mutationId);
  const next = [...filtered, entry];
  if (next.length > MAX_MUTATION_HISTORY) {
    return next.slice(next.length - MAX_MUTATION_HISTORY);
  }
  return next;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage === 'undefined') {
      return null;
    }
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function writeDraftToStorage(draft: PersistedWorkflowDraft): void {
  const storage = getSafeStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(WORKFLOW_DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Ignore storage quota or private-browsing errors cleanly.
  }
}

function readDraftFromStorage(): PersistedWorkflowDraft | null {
  const storage = getSafeStorage();
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(WORKFLOW_DRAFT_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      (parsed as Partial<PersistedWorkflowDraft>).schemaVersion !== 1
    ) {
      return null;
    }
    const candidate = parsed as Partial<PersistedWorkflowDraft>;
    if (typeof candidate.facts !== 'object' || candidate.facts === null) {
      return null;
    }
    return candidate as PersistedWorkflowDraft;
  } catch {
    return null;
  }
}

function clearDraftFromStorage(): void {
  const storage = getSafeStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(WORKFLOW_DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage access errors cleanly.
  }
}

function buildInitialState(nowIso: string) {
  const draft = readDraftFromStorage();
  if (draft) {
    const facts: EinzelunternehmenFacts = {
      ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
      ...draft.facts,
    };
    const resolved = gruendungEinzelunternehmen(
      facts,
      (draft.steps ?? {}) as StepOverridesMap,
      { nowIso },
    );
    return {
      version: typeof draft.version === 'number' ? draft.version : 0,
      updatedAt: typeof draft.updatedAt === 'string' ? draft.updatedAt : nowIso,
      facts,
      userLockedFacts: Array.isArray(draft.userLockedFacts)
        ? dedupeFactKeys(draft.userLockedFacts)
        : [],
      steps: resolved.steps,
      legalStatus: resolved.legalStatus,
      activeStepId: resolved.activeStepId,
      lastVisitedAt: nowIso,
      previousVisitAt: typeof draft.lastVisitedAt === 'string' ? draft.lastVisitedAt : null,
    };
  }

  const resolved = gruendungEinzelunternehmen(DEFAULT_EINZELUNTERNEHMEN_FACTS, {}, { nowIso });
  return {
    version: 0,
    updatedAt: nowIso,
    facts: DEFAULT_EINZELUNTERNEHMEN_FACTS,
    userLockedFacts: [] as (keyof EinzelunternehmenFacts)[],
    steps: resolved.steps,
    legalStatus: resolved.legalStatus,
    activeStepId: resolved.activeStepId,
    lastVisitedAt: nowIso,
    previousVisitAt: null as string | null,
  };
}

function persistStateSnapshot(state: WorkflowState, nowIso: string): void {
  writeDraftToStorage({
    schemaVersion: 1,
    savedAt: nowIso,
    lastVisitedAt: state.lastVisitedAt ?? nowIso,
    version: state.version,
    updatedAt: state.updatedAt,
    facts: state.facts,
    userLockedFacts: state.userLockedFacts,
    steps: state.steps,
    activeStepId: state.activeStepId,
  });
}

function upsertProposalList(
  existing: readonly WorkflowFactProposalPayload[],
  incoming: WorkflowFactProposalPayload,
): WorkflowFactProposalPayload[] {
  const withoutSame = existing.filter(
    (p) => p.proposalId !== incoming.proposalId && p.factKey !== incoming.factKey,
  );
  return [...withoutSame, incoming];
}

export const useWorkflowStore = create<WorkflowState>()(
  devtools(
    subscribeWithSelector((set, get) => {
      const initial = buildInitialState(nowIsoString());

      return {
        version: initial.version,
        updatedAt: initial.updatedAt,
        facts: initial.facts,
        userLockedFacts: initial.userLockedFacts,
        steps: initial.steps,
        legalStatus: initial.legalStatus,
        activeStepId: initial.activeStepId,
        pendingMutations: [],
        mutationHistory: [],
        factProposals: [],
        lastConflictReason: null,
        versionGapDetected: false,
        expectedNextVersion: null,
        lastVisitedAt: initial.lastVisitedAt,
        previousVisitAt: initial.previousVisitAt,

        applySnapshot: (snapshot) => {
          const nowIso = nowIsoString(snapshot.updatedAt);
          const nextPending = snapshot.lastMutationId
            ? get().pendingMutations.filter(
                (m) => m.mutationId !== snapshot.lastMutationId && m.baseVersion >= snapshot.version,
              )
            : [];

          set(
            (state) => ({
              version: snapshot.version,
              updatedAt: snapshot.updatedAt,
              facts: { ...snapshot.facts },
              userLockedFacts: dedupeFactKeys(snapshot.userLockedFacts),
              steps: { ...snapshot.steps },
              legalStatus: snapshot.legalStatus,
              activeStepId: snapshot.activeStepId,
              pendingMutations: nextPending,
              factProposals: state.factProposals.filter((proposal) =>
                snapshot.userLockedFacts.includes(proposal.factKey),
              ),
              lastConflictReason: null,
              versionGapDetected: false,
              expectedNextVersion: null,
              lastVisitedAt: state.lastVisitedAt ?? nowIso,
            }),
            false,
            'workflow/applySnapshot',
          );
          persistStateSnapshot(get(), nowIso);
        },

        applyPatch: (patch, options) => {
          const state = get();
          const matchingPending = patch.lastMutationId
            ? state.pendingMutations.find((m) => m.mutationId === patch.lastMutationId)
            : undefined;

          if (patch.newVersion <= state.version) {
            if (matchingPending) {
              set(
                {
                  pendingMutations: state.pendingMutations.filter(
                    (m) => m.mutationId !== matchingPending.mutationId,
                  ),
                },
                false,
                'workflow/ackStalePatch',
              );
            }
            return { applied: false, versionGap: false, stale: true };
          }

          if (patch.baseVersion > state.version) {
            const gap: WorkflowVersionGap = {
              expectedVersion: state.version,
              receivedBaseVersion: patch.baseVersion,
              receivedNewVersion: patch.newVersion,
            };
            set(
              {
                versionGapDetected: true,
                expectedNextVersion: state.version,
              },
              false,
              'workflow/versionGapDetected',
            );
            options?.onVersionGap?.(gap);
            return { applied: false, versionGap: true, stale: false };
          }

          const previousSnapshot = captureRollbackSnapshot(state);
          const lockedSet = new Set(state.userLockedFacts);
          const isOwnAck = Boolean(matchingPending);

          const nextFacts: EinzelunternehmenFacts = { ...state.facts };
          let nextProposals = state.factProposals;
          const appliedFactKeys: (keyof EinzelunternehmenFacts)[] = [];

          if (patch.factChanges) {
            const mutableFacts = nextFacts as unknown as Record<string, unknown>;
            for (const [rawKey, rawValue] of Object.entries(patch.factChanges)) {
              const key = rawKey as keyof EinzelunternehmenFacts;
              if (rawValue === undefined) {
                continue;
              }
              if (!isOwnAck && lockedSet.has(key) && state.facts[key] !== rawValue) {
                const proposalId = patch.triggeredByToolCallId
                  ? `locked-${patch.triggeredByToolCallId}-${key}`
                  : `locked-v${patch.newVersion}-${key}`;
                nextProposals = upsertProposalList(nextProposals, {
                  proposalId,
                  factKey: key,
                  proposedValue: rawValue,
                  rationale: patch.triggeredByToolCallId
                    ? `AI tool ${patch.triggeredByToolCallId} proposed updating ${key}`
                    : `Server update proposed changing ${key}`,
                });
                continue;
              }
              mutableFacts[key] = rawValue;
              appliedFactKeys.push(key);
            }
          }

          const stepOverrides: StepOverridesMap = { ...state.steps };
          const changedStepIds: WorkflowStepId[] = [];
          if (patch.stepChanges) {
            for (const changedStep of patch.stepChanges) {
              stepOverrides[changedStep.stepId] = changedStep;
              changedStepIds.push(changedStep.stepId);
            }
          }

          const rules = getEinzelunternehmenRules(nextFacts.rulesYear);
          const resolved = gruendungEinzelunternehmen(nextFacts, stepOverrides, {
            rules,
            nowIso: patch.updatedAt,
          });

          const nextSteps = { ...resolved.steps };
          if (patch.stepChanges) {
            for (const changedStep of patch.stepChanges) {
              if (
                nextSteps[changedStep.stepId].status === changedStep.status &&
                changedStep.aiNote !== undefined
              ) {
                nextSteps[changedStep.stepId] = {
                  ...nextSteps[changedStep.stepId],
                  aiNote: changedStep.aiNote,
                };
              }
            }
          }

          const nextActiveStepId =
            patch.activeStepId !== undefined ? patch.activeStepId : resolved.activeStepId;
          const nextLegalStatus = patch.legalStatus ?? resolved.legalStatus;

          const remainingPending = patch.lastMutationId
            ? state.pendingMutations.filter((m) => m.mutationId !== patch.lastMutationId)
            : state.pendingMutations;

          const historyId = patch.lastMutationId ?? patch.triggeredByToolCallId;
          const nextHistory =
            historyId && !isOwnAck
              ? appendHistoryEntry(state.mutationHistory, {
                  mutationId: historyId,
                  source: 'server_patch',
                  previousSnapshot,
                  changedFactKeys: appliedFactKeys,
                  changedStepIds,
                })
              : state.mutationHistory;

          set(
            {
              version: patch.newVersion,
              updatedAt: patch.updatedAt,
              facts: nextFacts,
              steps: nextSteps,
              legalStatus: nextLegalStatus,
              activeStepId: nextActiveStepId,
              pendingMutations: remainingPending,
              mutationHistory: nextHistory,
              factProposals: nextProposals,
              versionGapDetected: false,
              expectedNextVersion: null,
            },
            false,
            'workflow/applyPatch',
          );
          persistStateSnapshot(get(), patch.updatedAt);

          return { applied: true, versionGap: false, stale: false };
        },

        applyMutationRejected: (rejection) => {
          const auth = rejection.authoritativeSnapshot;
          set(
            (state) => ({
              version: auth.version,
              updatedAt: auth.updatedAt,
              facts: { ...auth.facts },
              userLockedFacts: dedupeFactKeys(auth.userLockedFacts),
              steps: { ...auth.steps },
              legalStatus: auth.legalStatus,
              activeStepId: auth.activeStepId,
              pendingMutations: state.pendingMutations.filter(
                (m) => m.mutationId !== rejection.mutationId && m.baseVersion > auth.version,
              ),
              mutationHistory: state.mutationHistory.filter(
                (h) => h.mutationId !== rejection.mutationId,
              ),
              lastConflictReason: rejection.reason,
              versionGapDetected: false,
              expectedNextVersion: null,
            }),
            false,
            'workflow/applyMutationRejected',
          );
          persistStateSnapshot(get(), auth.updatedAt);
        },

        applyFactProposal: (proposal) => {
          set(
            (state) => ({
              factProposals: upsertProposalList(state.factProposals, proposal),
            }),
            false,
            'workflow/applyFactProposal',
          );
        },

        resolveFactProposal: (proposalId, decision, options) => {
          const state = get();
          const proposal = state.factProposals.find((p) => p.proposalId === proposalId);
          if (!proposal) {
            return null;
          }

          set(
            {
              factProposals: state.factProposals.filter((p) => p.proposalId !== proposalId),
            },
            false,
            'workflow/dismissFactProposal',
          );

          if (decision === 'reject') {
            return { decision: 'reject', proposal };
          }

          const changes = {
            [proposal.factKey]: proposal.proposedValue,
          } as Partial<EinzelunternehmenFacts>;

          const overrideIntent = get().applyOptimisticFactOverride({
            changes,
            lockFacts: true,
            mutationId: options?.mutationId,
            nowIso: options?.nowIso,
          });

          return {
            decision: 'accept',
            proposal,
            overrideIntent,
          };
        },

        previewFactOverrideDiff: (changes) => {
          const state = get();
          const changedFacts = (Object.keys(changes) as (keyof EinzelunternehmenFacts)[]).filter(
            (key) => changes[key] !== undefined && changes[key] !== state.facts[key],
          );

          const candidateFacts: EinzelunternehmenFacts = {
            ...state.facts,
            ...changes,
          };
          const rules = getEinzelunternehmenRules(candidateFacts.rulesYear);
          const preview = gruendungEinzelunternehmen(candidateFacts, state.steps, {
            rules,
            nowIso: state.updatedAt,
          });

          const stepChanges: WorkflowStepDiff[] = [];
          for (const stepId of Object.keys(state.steps) as WorkflowStepId[]) {
            const fromStatus = state.steps[stepId].status;
            const toStatus = preview.steps[stepId].status;
            if (fromStatus !== toStatus) {
              stepChanges.push({ stepId, fromStatus, toStatus });
            }
          }

          const prevDeadlineIds = new Set(state.legalStatus.activeDeadlines.map((d) => d.id));
          const nextDeadlineIds = new Set(preview.legalStatus.activeDeadlines.map((d) => d.id));
          const addedDeadlines = preview.legalStatus.activeDeadlines.filter(
            (d) => !prevDeadlineIds.has(d.id),
          );
          const removedDeadlines = state.legalStatus.activeDeadlines.filter(
            (d) => !nextDeadlineIds.has(d.id),
          );

          const prevWarnings = new Set(state.legalStatus.warningKeys);
          const nextWarnings = new Set(preview.legalStatus.warningKeys);
          const addedWarnings = preview.legalStatus.warningKeys.filter((w) => !prevWarnings.has(w));
          const removedWarnings = state.legalStatus.warningKeys.filter((w) => !nextWarnings.has(w));

          return {
            changedFacts,
            stepChanges,
            previousLegalStatus: state.legalStatus,
            nextLegalStatus: preview.legalStatus,
            canWorkChanged: state.legalStatus.canWork !== preview.legalStatus.canWork,
            canIssueInvoicesChanged:
              state.legalStatus.canIssueInvoices !== preview.legalStatus.canIssueInvoices,
            addedDeadlines,
            removedDeadlines,
            addedWarnings,
            removedWarnings,
            nextActiveStepId: preview.activeStepId,
          };
        },

        applyOptimisticFactOverride: ({ changes, lockFacts = true, mutationId, nowIso }) => {
          const state = get();
          const effectiveMutationId = mutationId ?? generateMutationId();
          const timestamp = nowIsoString(nowIso);
          const previousSnapshot = captureRollbackSnapshot(state);

          const changedFactKeys = (
            Object.keys(changes) as (keyof EinzelunternehmenFacts)[]
          ).filter((key) => changes[key] !== undefined);

          const nextFacts: EinzelunternehmenFacts = {
            ...state.facts,
            ...changes,
          };

          const nextLockedFacts = lockFacts
            ? dedupeFactKeys([...state.userLockedFacts, ...changedFactKeys])
            : [...state.userLockedFacts];

          const rules = getEinzelunternehmenRules(nextFacts.rulesYear);
          const resolved = gruendungEinzelunternehmen(nextFacts, state.steps, {
            rules,
            nowIso: timestamp,
          });

          const pendingMutation: PendingWorkflowMutation = {
            mutationId: effectiveMutationId,
            kind: 'fact_override',
            baseVersion: state.version,
            createdAt: timestamp,
            previousSnapshot,
          };

          set(
            {
              updatedAt: timestamp,
              facts: nextFacts,
              userLockedFacts: nextLockedFacts,
              steps: resolved.steps,
              legalStatus: resolved.legalStatus,
              activeStepId: resolved.activeStepId,
              pendingMutations: [...state.pendingMutations, pendingMutation],
              mutationHistory: appendHistoryEntry(state.mutationHistory, {
                mutationId: effectiveMutationId,
                source: 'optimistic',
                previousSnapshot,
                changedFactKeys,
                changedStepIds: [],
              }),
              lastConflictReason: null,
              lastVisitedAt: timestamp,
            },
            false,
            'workflow/applyOptimisticFactOverride',
          );
          persistStateSnapshot(get(), timestamp);

          return {
            mutationId: effectiveMutationId,
            baseVersion: state.version,
            changes,
            lockFacts,
          };
        },

        applyOptimisticStepAcknowledge: ({
          stepId,
          targetStatus,
          referenceNumber,
          submittedAt,
          mutationId,
          nowIso,
        }) => {
          const state = get();
          const effectiveMutationId = mutationId ?? generateMutationId();
          const timestamp = nowIsoString(nowIso);
          const effectiveSubmittedAt = submittedAt ?? timestamp;
          const previousSnapshot = captureRollbackSnapshot(state);

          const overrides: StepOverridesMap = {
            ...state.steps,
            [stepId]: {
              status: targetStatus,
              ...(referenceNumber !== undefined ? { referenceNumber } : {}),
              submittedAt: effectiveSubmittedAt,
              updatedAt: timestamp,
              updatedBy: 'user',
            },
          };

          const rules = getEinzelunternehmenRules(state.facts.rulesYear);
          const resolved = gruendungEinzelunternehmen(state.facts, overrides, {
            rules,
            nowIso: timestamp,
          });

          const pendingMutation: PendingWorkflowMutation = {
            mutationId: effectiveMutationId,
            kind: 'step_acknowledge',
            baseVersion: state.version,
            createdAt: timestamp,
            previousSnapshot,
          };

          set(
            {
              updatedAt: timestamp,
              steps: resolved.steps,
              legalStatus: resolved.legalStatus,
              activeStepId: resolved.activeStepId,
              pendingMutations: [...state.pendingMutations, pendingMutation],
              mutationHistory: appendHistoryEntry(state.mutationHistory, {
                mutationId: effectiveMutationId,
                source: 'optimistic',
                previousSnapshot,
                changedFactKeys: [],
                changedStepIds: [stepId],
              }),
              lastConflictReason: null,
              lastVisitedAt: timestamp,
            },
            false,
            'workflow/applyOptimisticStepAcknowledge',
          );
          persistStateSnapshot(get(), timestamp);

          return {
            mutationId: effectiveMutationId,
            baseVersion: state.version,
            stepId,
            targetStatus,
            ...(referenceNumber !== undefined ? { referenceNumber } : {}),
            submittedAt: effectiveSubmittedAt,
          };
        },

        revertByMutationId: (mutationId, nowIso) => {
          const state = get();
          const pendingIdx = state.pendingMutations.findIndex((m) => m.mutationId === mutationId);
          if (pendingIdx !== -1) {
            const target = state.pendingMutations[pendingIdx];
            const prev = target.previousSnapshot;
            const remainingPending = state.pendingMutations.slice(0, pendingIdx);
            set(
              {
                version: prev.version,
                updatedAt: prev.updatedAt,
                facts: { ...prev.facts },
                userLockedFacts: [...prev.userLockedFacts],
                steps: { ...prev.steps },
                legalStatus: prev.legalStatus,
                activeStepId: prev.activeStepId,
                pendingMutations: remainingPending,
                mutationHistory: state.mutationHistory.filter((h) => h.mutationId !== mutationId),
                lastConflictReason: null,
              },
              false,
              'workflow/revertOptimisticMutation',
            );
            persistStateSnapshot(get(), nowIsoString(nowIso));
            return true;
          }

          const historyEntry = state.mutationHistory.find((h) => h.mutationId === mutationId);
          if (!historyEntry) {
            return false;
          }

          const prev = historyEntry.previousSnapshot;
          const timestamp = nowIsoString(nowIso);
          const revertedFacts: EinzelunternehmenFacts = { ...state.facts };
          const mutableFacts = revertedFacts as unknown as Record<string, unknown>;
          for (const key of historyEntry.changedFactKeys) {
            mutableFacts[key] = prev.facts[key];
          }

          const stepOverrides: StepOverridesMap = { ...state.steps };
          for (const stepId of historyEntry.changedStepIds) {
            stepOverrides[stepId] = prev.steps[stepId];
          }

          const rules = getEinzelunternehmenRules(revertedFacts.rulesYear);
          const resolved = gruendungEinzelunternehmen(revertedFacts, stepOverrides, {
            rules,
            nowIso: timestamp,
          });

          const nextLockedFacts =
            historyEntry.source === 'optimistic'
              ? state.userLockedFacts.filter(
                  (key) =>
                    !historyEntry.changedFactKeys.includes(key) ||
                    prev.userLockedFacts.includes(key),
                )
              : state.userLockedFacts;

          set(
            {
              updatedAt: timestamp,
              facts: revertedFacts,
              userLockedFacts: nextLockedFacts,
              steps: resolved.steps,
              legalStatus: resolved.legalStatus,
              activeStepId: resolved.activeStepId,
              mutationHistory: state.mutationHistory.filter((h) => h.mutationId !== mutationId),
              lastConflictReason: null,
            },
            false,
            'workflow/revertServerMutation',
          );
          persistStateSnapshot(get(), timestamp);
          return true;
        },

        setFactLocked: (factKey, locked) => {
          set(
            (state) => ({
              userLockedFacts: locked
                ? dedupeFactKeys([...state.userLockedFacts, factKey])
                : state.userLockedFacts.filter((k) => k !== factKey),
            }),
            false,
            'workflow/setFactLocked',
          );
          persistStateSnapshot(get(), nowIsoString());
        },

        clearConflictReason: () => {
          set({ lastConflictReason: null }, false, 'workflow/clearConflictReason');
        },

        hydrateDraft: (nowIso) => {
          const timestamp = nowIsoString(nowIso);
          const draft = readDraftFromStorage();
          if (!draft) {
            return false;
          }

          const facts: EinzelunternehmenFacts = {
            ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
            ...draft.facts,
          };
          const resolved = gruendungEinzelunternehmen(
            facts,
            (draft.steps ?? {}) as StepOverridesMap,
            { nowIso: timestamp },
          );

          set(
            {
              version: typeof draft.version === 'number' ? draft.version : 0,
              updatedAt: typeof draft.updatedAt === 'string' ? draft.updatedAt : timestamp,
              facts,
              userLockedFacts: Array.isArray(draft.userLockedFacts)
                ? dedupeFactKeys(draft.userLockedFacts)
                : [],
              steps: resolved.steps,
              legalStatus: resolved.legalStatus,
              activeStepId: resolved.activeStepId,
              pendingMutations: [],
              lastConflictReason: null,
              versionGapDetected: false,
              expectedNextVersion: null,
              previousVisitAt:
                typeof draft.lastVisitedAt === 'string' ? draft.lastVisitedAt : null,
              lastVisitedAt: timestamp,
            },
            false,
            'workflow/hydrateDraft',
          );
          persistStateSnapshot(get(), timestamp);
          return true;
        },

        persistDraft: (nowIso) => {
          const timestamp = nowIsoString(nowIso);
          set({ lastVisitedAt: timestamp }, false, 'workflow/touchVisit');
          persistStateSnapshot(get(), timestamp);
        },

        clearDraft: () => {
          clearDraftFromStorage();
        },

        resetWorkflow: (options) => {
          const timestamp = nowIsoString(options?.nowIso);
          const resolved = gruendungEinzelunternehmen(
            DEFAULT_EINZELUNTERNEHMEN_FACTS,
            {},
            { nowIso: timestamp },
          );
          if (options?.clearStorage) {
            clearDraftFromStorage();
          }
          set(
            {
              version: 0,
              updatedAt: timestamp,
              facts: DEFAULT_EINZELUNTERNEHMEN_FACTS,
              userLockedFacts: [],
              steps: resolved.steps,
              legalStatus: resolved.legalStatus,
              activeStepId: resolved.activeStepId,
              pendingMutations: [],
              mutationHistory: [],
              factProposals: [],
              lastConflictReason: null,
              versionGapDetected: false,
              expectedNextVersion: null,
              lastVisitedAt: timestamp,
              previousVisitAt: null,
            },
            false,
            'workflow/resetWorkflow',
          );
        },
      };
    }),
    { name: 'bonko-workflow' },
  ),
);

export function hasPendingAuthoritiesReturnDelta(
  state: Pick<WorkflowState, 'previousVisitAt' | 'lastVisitedAt' | 'steps'>,
  minElapsedMs: number = 24 * 60 * 60 * 1000,
): boolean {
  if (!state.previousVisitAt || !state.lastVisitedAt) {
    return false;
  }
  const prevMs = Date.parse(state.previousVisitAt);
  const currMs = Date.parse(state.lastVisitedAt);
  if (Number.isNaN(prevMs) || Number.isNaN(currMs) || currMs - prevMs < minElapsedMs) {
    return false;
  }

  return Object.values(state.steps).some(
    (step) => step.status === 'async_waiting' || step.status === 'blocked_waiting',
  );
}
