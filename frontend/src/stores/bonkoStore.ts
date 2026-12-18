import { create, type StoreApi, type UseBoundStore } from 'zustand';
import {
  BonkoApiClient,
  BonkoApiError,
  BonkoWsClient,
  companyProfileToWorkflowFacts,
  detectDocumentRequestFromQuestion,
  graphSectionsFromSpec,
  projectGraphPathToPhases,
  type GraphSection,
  workflowFactsToCompanyPatch,
  type BonkoGraphSummary,
  type BonkoServerFrame,
  type BonkoUser,
  type CompanyProfile,
  type UploadedDocument,
} from '@/adapters/bonko';
import i18n from '@/i18n';
import { DEFAULT_EINZELUNTERNEHMEN_FACTS, type EinzelunternehmenFacts } from '@/domain/einzelunternehmen';
import { useFoundingStore, type FoundingSession } from './foundingStore';
import { useUiStore } from './uiStore';
import { useWorkflowStore } from './workflowStore';

const TOKEN_STORAGE_KEY = 'bonko.session.token';

export type BonkoAuthStatus = 'unknown' | 'authenticated' | 'unauthenticated';

export interface BonkoConversationTurn {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly documents?: readonly string[];
  readonly stepTitle?: string;
}

export interface BonkoState {
  readonly serverReachable: boolean;
  readonly authStatus: BonkoAuthStatus;
  readonly authModalOpen: boolean;
  readonly authBusy: boolean;
  readonly authError: string | null;
  readonly user: BonkoUser | null;
  readonly token: string | null;
  readonly company: CompanyProfile | null;
  readonly graphs: readonly BonkoGraphSummary[];
  readonly creationGraph: string | null;
  readonly selectedGraphId: string;

  readonly directWsConnected: boolean;
  readonly running: boolean;
  readonly activeTool: string | null;
  readonly activeStepId: string | null;
  readonly activeStepTitle: string;
  readonly path: readonly string[];
  readonly streamingText: string;
  /** Sections of the open graph, for the phase rail. */
  readonly graphSections: readonly GraphSection[];
  readonly sessionError: string | null;
  readonly turns: readonly BonkoConversationTurn[];
  readonly pendingUploads: readonly UploadedDocument[];
  readonly uploadingDocument: boolean;
  readonly uploadError: string | null;

  setAuthModalOpen: (open: boolean) => void;
  clearAuthError: () => void;
  setSelectedGraphId: (graphId: string) => void;
  bootstrap: () => Promise<void>;
  login: (username: string, password: string) => Promise<boolean>;
  register: (username: string, password: string) => Promise<boolean>;
  logout: () => Promise<void>;
  applyCompanyProfile: (company: CompanyProfile) => void;
  syncCompanyPatch: (patch: Partial<CompanyProfile>) => Promise<void>;
  uploadPendingDocument: (file: File) => Promise<UploadedDocument | null>;
  removePendingDocument: (id: string) => Promise<void>;
  clearPendingUploads: () => void;
  startDirectSession: (graphId?: string, initialPrompt?: string) => Promise<void>;
  sendDirectMessage: (
    text: string,
    documentIds?: readonly string[],
    options?: { readonly silent?: boolean; readonly approve?: boolean },
  ) => Promise<void>;
  cancelDirectRun: () => void;
  disconnectDirectSession: () => void;
  reset: () => void;
}

function readStoredToken(): string | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function writeStoredToken(token: string | null): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    if (token) {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in private browsing / non-browser tests.
  }
}

const TOOL_STATUS_KEYS: Readonly<Record<string, string>> = {
  web_search: 'webSearch',
  browser: 'browser',
  run_js: 'runJs',
  read_file: 'readFile',
  update_company_profile: 'updateCompanyProfile',
  ask_user: 'askUser',
  next_step: 'nextStep',
  reenter_step: 'reenterStep',
};

function statusText(key: string, options?: Record<string, unknown>): string {
  const translate = i18n.t as unknown as (k: string, o?: Record<string, unknown>) => string;
  return translate(`workflow:advisor.status.${key}`, options);
}

function humanizeToolName(name: string): string {
  const key = TOOL_STATUS_KEYS[name];
  return key ? statusText(`tools.${key}`) : statusText('tools.other', { name });
}

function isProfileEmpty(profile: CompanyProfile | null): boolean {
  if (!profile) return true;
  return Object.values(profile).every((value) => value === null || value === undefined);
}

export function buildOpeningPrompt(
  company: CompanyProfile | null,
  facts: EinzelunternehmenFacts,
): string {
  const locale = useUiStore.getState().locale;
  const extras: string[] = [];
  if (facts.idAustriaStatus !== 'unknown') {
    extras.push(`ID Austria: ${facts.idAustriaStatus}`);
  }
  if (facts.citizenshipGroup !== 'unknown') {
    extras.push(`Citizenship group: ${facts.citizenshipGroup}`);
  }
  if (facts.expectedAnnualGrossRevenueEur !== null) {
    extras.push(`Expected annual gross revenue: EUR ${facts.expectedAnnualGrossRevenueEur}`);
  }
  if (facts.hasEuCrossBorderServices !== null) {
    extras.push(`EU cross-border services: ${facts.hasEuCrossBorderServices ? 'yes' : 'no'}`);
  }
  if (facts.isFirstTimeFounder !== null) {
    extras.push(`First-time founder (NeuFöG): ${facts.isFirstTimeFounder ? 'yes' : 'no'}`);
  }

  const base =
    locale === 'en'
      ? 'Please start the workflow and ask me only your first short question (one question at a time).'
      : 'Bitte starte den Ablauf und stelle mir zuerst nur deine erste kurze Frage (immer nur eine Frage nach der anderen).';

  if (extras.length === 0) {
    return base;
  }
  const intro =
    locale === 'en'
      ? 'Here are initial facts from onboarding'
      : 'Hier sind bereits bekannte Angaben aus dem Onboarding';
  const companyNote =
    company && company.activity ? ` (${company.activity})` : '';
  return `${base}\n\n${intro}${companyNote}: ${extras.join(', ')}.`;
}

function mergeCompanyIntoWorkflowStore(company: CompanyProfile): void {
  const workflow = useWorkflowStore.getState();
  const mapped = companyProfileToWorkflowFacts(company);
  const locked = new Set(workflow.userLockedFacts);
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(mapped)) {
    const typedKey = key as keyof EinzelunternehmenFacts;
    if (value !== undefined && !locked.has(typedKey) && workflow.facts[typedKey] !== value) {
      filtered[key] = value;
    }
  }
  if (Object.keys(filtered).length > 0) {
    workflow.applyOptimisticFactOverride({
      changes: filtered as Partial<EinzelunternehmenFacts>,
      lockFacts: false,
    });
  }
}

let activeWsClient: BonkoWsClient | null = null;
/** Where the current model turn's text starts in `streamingText`. */
let turnTextStart = 0;
/** A tool call or step change ended the last model turn's text. */
let turnBoundaryPending = false;
let turnCounter = 0;

function nextTurnId(): string {
  turnCounter += 1;
  return `bonko-turn-${Date.now()}-${turnCounter}`;
}

const apiClient: BonkoApiClient = new BonkoApiClient({
  getToken: (): string | null => useBonkoStore.getState().token,
});

function buildProjectedFoundingSession(params: {
  readonly graphId: string;
  readonly company: CompanyProfile | null;
  readonly path: readonly string[];
  readonly activeStepId: string | null;
  readonly activeStepTitle: string;
  readonly question: string | null;
  readonly confirm: boolean;
  readonly requestedDocuments: readonly string[];
  readonly done: boolean;
  readonly running: boolean;
  readonly activeTool: string | null;
  readonly lastAnswer: string | null;
}): FoundingSession {
  const { activePhase, nodes } = projectGraphPathToPhases(
    params.path,
    params.activeStepId,
    params.activeStepTitle,
    params.done,
    useBonkoStore.getState().graphSections,
  );
  const companyFacts: Record<string, unknown> = {};
  if (params.company) {
    for (const [k, v] of Object.entries(params.company)) {
      if (v !== null && v !== undefined) {
        companyFacts[k] = v;
      }
    }
  }

  return {
    session_id: `bonko-${params.graphId}`,
    engine: 'bonko',
    graph_id: params.graphId,
    done: params.done,
    facts: companyFacts,
    company: params.company ? { ...params.company } : {},
    active_phase: activePhase,
    active_step_title: params.activeStepTitle || nodes.find((n) => n.phaseIndex === activePhase)?.title || '',
    running: params.running,
    active_tool: params.activeTool,
    last_answer: params.lastAnswer,
    awaiting_auth: false,
    current: params.done
      ? null
      : {
          node_id: `phase-${activePhase}`,
          title: params.activeStepTitle || nodes.find((n) => n.phaseIndex === activePhase)?.title || statusText('advisor'),
          say: params.question ?? statusText('defaultQuestion'),
          fact: 'response',
          value_type: 'text',
          options: null,
          confirm: params.confirm,
          requested_documents: [...params.requestedDocuments],
        },
    nodes: nodes.map((node) => ({
      id: node.id,
      title: node.title,
      status: node.status,
      fact: null,
      value: node.value,
    })),
    dormant: [],
    documents:
      params.done && params.lastAnswer
        ? [
            {
              id: 'bonko-result',
              title: statusText('resultTitle'),
              summary: params.lastAnswer,
            },
          ]
        : [],
  };
}

export const useBonkoStore: UseBoundStore<StoreApi<BonkoState>> = create<BonkoState>((set, get) => ({
  serverReachable: false,
  authStatus: 'unknown',
  authModalOpen: false,
  authBusy: false,
  authError: null,
  user: null,
  token: readStoredToken(),
  company: null,
  graphs: [],
  creationGraph: null,
  selectedGraphId: 'auto',

  directWsConnected: false,
  running: false,
  activeTool: null,
  activeStepId: null,
  activeStepTitle: '',
  path: [],
  streamingText: '',
  graphSections: graphSectionsFromSpec(null),
  sessionError: null,
  turns: [],
  pendingUploads: [],
  uploadingDocument: false,
  uploadError: null,

  setAuthModalOpen: (open) => set({ authModalOpen: open, authError: null }),
  clearAuthError: () => set({ authError: null }),
  setSelectedGraphId: (graphId) => set({ selectedGraphId: graphId }),

  applyCompanyProfile: (company) => {
    set({ company });
    mergeCompanyIntoWorkflowStore(company);
    const founding = useFoundingStore.getState();
    if (founding.session?.engine === 'bonko') {
      const companyFacts: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(company)) {
        if (v !== null && v !== undefined) {
          companyFacts[k] = v;
        }
      }
      useFoundingStore.setState({
        session: {
          ...founding.session,
          company: { ...company },
          facts: companyFacts,
        },
      });
    }
  },

  bootstrap: async () => {
    const [graphsResult, meResult] = await Promise.allSettled([
      apiClient.listGraphs(),
      apiClient.getMe(),
    ]);

    const graphs = graphsResult.status === 'fulfilled' ? graphsResult.value : [];
    const reachableFromGraphs = graphsResult.status === 'fulfilled';

    if (meResult.status === 'fulfilled') {
      const me = meResult.value;
      const defaultGraph = get().selectedGraphId || 'auto';
      set({
        serverReachable: true,
        authStatus: 'authenticated',
        user: me.user,
        company: me.company,
        creationGraph: me.creation_graph,
        graphs,
        selectedGraphId: defaultGraph,
      });
      mergeCompanyIntoWorkflowStore(me.company);
      return;
    }

    const reason = meResult.reason;
    const unauthorized = reason instanceof BonkoApiError && reason.status === 401;
    if (unauthorized) {
      writeStoredToken(null);
      set({
        serverReachable: true,
        authStatus: 'unauthenticated',
        user: null,
        token: null,
        company: null,
        graphs,
        selectedGraphId: get().selectedGraphId || 'auto',
      });
      return;
    }

    const healthy = reachableFromGraphs || (await apiClient.health());
    set({
      serverReachable: healthy,
      authStatus: 'unauthenticated',
      graphs,
    });
  },

  login: async (username, password) => {
    set({ authBusy: true, authError: null });
    try {
      const resp = await apiClient.login(username.trim(), password);
      writeStoredToken(resp.token);
      set({
        serverReachable: true,
        authStatus: 'authenticated',
        user: resp.user,
        token: resp.token,
        authModalOpen: false,
        authBusy: false,
      });
      await get().bootstrap();

      const localFacts = useWorkflowStore.getState().facts;
      const hasLocalSetupFacts =
        JSON.stringify(localFacts) !== JSON.stringify(DEFAULT_EINZELUNTERNEHMEN_FACTS);
      if (hasLocalSetupFacts && isProfileEmpty(get().company)) {
        const patch = workflowFactsToCompanyPatch(localFacts);
        if (Object.keys(patch).length > 0) {
          await get().syncCompanyPatch(patch);
        }
      }

      const founding = useFoundingStore.getState();
      if (founding.sendCommand && !get().directWsConnected) {
        const opening = buildOpeningPrompt(get().company, useWorkflowStore.getState().facts);
        await founding.sendCommand({
          type: 'auth',
          token: resp.token,
          initial_prompt: opening,
        });
      }
      return true;
    } catch (error) {
      set({
        authBusy: false,
        authError: error instanceof Error ? error.message : 'Sign-in failed.',
      });
      return false;
    }
  },

  register: async (username, password) => {
    set({ authBusy: true, authError: null });
    try {
      const resp = await apiClient.register(username.trim(), password);
      writeStoredToken(resp.token);
      set({
        serverReachable: true,
        authStatus: 'authenticated',
        user: resp.user,
        token: resp.token,
        authModalOpen: false,
        authBusy: false,
      });
      await get().bootstrap();

      const localFacts = useWorkflowStore.getState().facts;
      const patch = workflowFactsToCompanyPatch(localFacts);
      if (Object.keys(patch).length > 0) {
        await get().syncCompanyPatch(patch);
      }

      const founding = useFoundingStore.getState();
      if (founding.sendCommand && !get().directWsConnected) {
        const opening = buildOpeningPrompt(get().company, useWorkflowStore.getState().facts);
        await founding.sendCommand({
          type: 'auth',
          token: resp.token,
          initial_prompt: opening,
        });
      }
      return true;
    } catch (error) {
      set({
        authBusy: false,
        authError: error instanceof Error ? error.message : 'Registration failed.',
      });
      return false;
    }
  },

  logout: async () => {
    try {
      await apiClient.logout();
    } catch {
      // Clear local auth state even if the token already expired.
    }
    get().disconnectDirectSession();
    writeStoredToken(null);
    set({
      authStatus: 'unauthenticated',
      user: null,
      token: null,
      company: null,
      turns: [],
      pendingUploads: [],
      sessionError: null,
    });
  },

  syncCompanyPatch: async (patch) => {
    if (get().authStatus !== 'authenticated' || Object.keys(patch).length === 0) {
      return;
    }
    try {
      const updated = await apiClient.patchCompany(patch);
      get().applyCompanyProfile(updated);
    } catch {
      // Non-fatal; local workflow state remains intact.
    }
  },

  uploadPendingDocument: async (file) => {
    set({ uploadingDocument: true, uploadError: null });
    try {
      const uploaded = await apiClient.uploadDocument(file, file.name);
      set((state) => ({
        uploadingDocument: false,
        pendingUploads: [...state.pendingUploads, uploaded],
      }));
      return uploaded;
    } catch (error) {
      set({
        uploadingDocument: false,
        uploadError: error instanceof Error ? error.message : 'Document upload failed.',
      });
      return null;
    }
  },

  removePendingDocument: async (id) => {
    set((state) => ({
      pendingUploads: state.pendingUploads.filter((doc) => doc.id !== id),
      uploadError: null,
    }));
    try {
      await apiClient.deleteDocument(id);
    } catch {
      // Best-effort cleanup on server.
    }
  },

  clearPendingUploads: () => set({ pendingUploads: [], uploadError: null }),

  startDirectSession: async (graphId, initialPrompt) => {
    const rawGraph = (graphId ?? 'auto').trim();
    const targetGraph = rawGraph || 'auto';
    get().disconnectDirectSession();
    set({
      selectedGraphId: targetGraph,
      sessionError: null,
      running: false,
      activeTool: null,
      activeStepId: null,
      activeStepTitle: '',
      path: [],
      streamingText: '',
      turns: [],
    });

    await new Promise<void>((resolve, reject) => {
      let opened = false;
      const client = new BonkoWsClient(apiClient.baseUrl, {
        onOpen: () => {
          try {
            client.send(
              targetGraph !== 'auto' ? { type: 'start', graph: targetGraph } : { type: 'start' },
            );
          } catch (err) {
            if (!opened) {
              opened = true;
              reject(err);
            }
          }
        },
        onFrame: (frame: BonkoServerFrame) => {
          const state = get();
          switch (frame.type) {
            case 'ready': {
              opened = true;
              const resolvedGraph = frame.graph ?? 'auto';
              set({
                directWsConnected: true,
                selectedGraphId: resolvedGraph,
                company: frame.company,
                graphSections: graphSectionsFromSpec(frame.spec),
                path: [],
                activeStepId: null,
                activeStepTitle: '',
                sessionError: null,
              });
              mergeCompanyIntoWorkflowStore(frame.company);
              useFoundingStore.setState({
                status: statusText('connected'),
                session: buildProjectedFoundingSession({
                  graphId: resolvedGraph,
                  company: frame.company,
                  path: [],
                  activeStepId: null,
                  activeStepTitle: '',
                  question: null,
                  confirm: false,
                  requestedDocuments: [],
                  done: false,
                  running: true,
                  activeTool: statusText('starting'),
                  lastAnswer: null,
                }),
                sendCommand: async (command) => {
                  if (command.type === 'message') {
                    await get().sendDirectMessage(command.text, command.documents, {
                      approve: command.approve,
                    });
                  } else if (command.type === 'answer') {
                    await get().sendDirectMessage(command.value);
                  } else if (command.type === 'cancel') {
                    get().cancelDirectRun();
                  } else if (command.type === 'start_graph') {
                    await get().startDirectSession(command.graph ?? 'auto', command.initial_prompt);
                  }
                },
              });
              const prompt =
                initialPrompt ?? buildOpeningPrompt(frame.company, useWorkflowStore.getState().facts);
              void get().sendDirectMessage(prompt, undefined, { silent: !initialPrompt });
              resolve();
              break;
            }
            case 'graph_chosen': {
              set({
                selectedGraphId: frame.graph,
                graphSections: graphSectionsFromSpec(frame.spec),
                activeStepId: null,
                activeStepTitle: frame.title,
                path: [],
              });
              const prev = useFoundingStore.getState().session;
              useFoundingStore.setState({
                status: frame.reason || frame.title || statusText('opening'),
                session: buildProjectedFoundingSession({
                  graphId: frame.graph,
                  company: get().company,
                  path: [],
                  activeStepId: null,
                  activeStepTitle: frame.title,
                  question: prev?.current?.say ?? null,
                  confirm: false,
                  requestedDocuments: prev?.current?.requested_documents ?? [],
                  done: false,
                  running: true,
                  activeTool: get().activeTool,
                  lastAnswer: null,
                }),
              });
              break;
            }
            case 'run_started': {
              turnTextStart = 0;
              turnBoundaryPending = false;
              set({ running: true, streamingText: '', sessionError: null });
              const currentSession = useFoundingStore.getState().session;
              if (currentSession) {
                useFoundingStore.setState({
                  status: statusText('thinking'),
                  session: { ...currentSession, running: true },
                });
              }
              break;
            }
            case 'step': {
              turnBoundaryPending = true;
              set({
                activeStepId: frame.id,
                activeStepTitle: frame.title,
                path: [...frame.path],
              });
              const prev = useFoundingStore.getState().session;
              useFoundingStore.setState({
                status: frame.title,
                session: buildProjectedFoundingSession({
                  graphId: get().selectedGraphId,
                  company: get().company,
                  path: frame.path,
                  activeStepId: frame.id,
                  activeStepTitle: frame.title,
                  question: prev?.current?.say ?? null,
                  confirm: false,
                  requestedDocuments: prev?.current?.requested_documents ?? [],
                  done: false,
                  running: true,
                  activeTool: get().activeTool,
                  lastAnswer: null,
                }),
              });
              break;
            }
            case 'text_delta': {
              set((s) => {
                let text = s.streamingText;
                if (turnBoundaryPending) {
                  // A new model turn: keep it apart from the last turn's text.
                  turnBoundaryPending = false;
                  turnTextStart = text.length;
                  if (text.trim()) text += '\n\n';
                }
                return { streamingText: text + frame.text };
              });
              break;
            }
            case 'retry': {
              // Only the rejected turn's text is provisional.
              set((s) => ({ streamingText: s.streamingText.slice(0, turnTextStart) }));
              turnBoundaryPending = true;
              break;
            }
            case 'tool_start': {
              turnBoundaryPending = true;
              if (
                frame.name !== 'next_step' &&
                frame.name !== 'reenter_step' &&
                frame.name !== 'ask_user'
              ) {
                const label = humanizeToolName(frame.name);
                set({ activeTool: label });
                const prev = useFoundingStore.getState().session;
                if (prev) {
                  useFoundingStore.setState({
                    status: label,
                    session: { ...prev, active_tool: label },
                  });
                }
              }
              break;
            }
            case 'tool_end': {
              set({ activeTool: null });
              const prev = useFoundingStore.getState().session;
              if (prev) {
                useFoundingStore.setState({
                  status: get().activeStepTitle || statusText('working'),
                  session: { ...prev, active_tool: null },
                });
              }
              break;
            }
            case 'company_updated': {
              get().applyCompanyProfile(frame.company);
              break;
            }
            case 'run_paused': {
              const requestedDocs = detectDocumentRequestFromQuestion(
                frame.question,
                frame.requested_documents,
              );
              const needsConfirm = Boolean(frame.confirm);
              const nextTurns: BonkoConversationTurn[] = [
                ...state.turns,
                {
                  id: nextTurnId(),
                  role: 'assistant',
                  text: frame.question,
                  stepTitle: state.activeStepTitle || undefined,
                },
              ];
              set({
                running: false,
                activeTool: null,
                streamingText: '',
                path: [...frame.path],
                turns: nextTurns,
              });
              useFoundingStore.setState({
                status: needsConfirm
                  ? statusText('waitingConfirm')
                  : requestedDocs.length > 0
                    ? statusText('waitingDocuments')
                    : statusText('waitingAnswer'),
                session: buildProjectedFoundingSession({
                  graphId: state.selectedGraphId,
                  company: get().company,
                  path: frame.path,
                  activeStepId: state.activeStepId,
                  activeStepTitle: state.activeStepTitle,
                  question: frame.question,
                  confirm: needsConfirm,
                  requestedDocuments: requestedDocs,
                  done: false,
                  running: false,
                  activeTool: null,
                  lastAnswer: null,
                }),
              });
              break;
            }
            case 'run_finished': {
              const nextTurns: BonkoConversationTurn[] = [
                ...state.turns,
                {
                  id: nextTurnId(),
                  role: 'assistant',
                  text: frame.answer,
                  stepTitle: state.activeStepTitle || undefined,
                },
              ];
              set({
                running: false,
                activeTool: null,
                streamingText: '',
                path: [...frame.path],
                turns: nextTurns,
              });
              useFoundingStore.setState({
                status: statusText('finished'),
                session: buildProjectedFoundingSession({
                  graphId: state.selectedGraphId,
                  company: get().company,
                  path: frame.path,
                  activeStepId: state.activeStepId,
                  activeStepTitle: state.activeStepTitle,
                  question: null,
                  confirm: false,
                  requestedDocuments: [],
                  done: true,
                  running: false,
                  activeTool: null,
                  lastAnswer: frame.answer,
                }),
              });
              break;
            }
            case 'run_failed': {
              set({
                running: false,
                activeTool: null,
                streamingText: '',
                sessionError:
                  frame.code === 'cancelled' ? null : frame.message,
              });
              const prev = useFoundingStore.getState().session;
              if (prev) {
                useFoundingStore.setState({
                  status:
                    frame.code === 'cancelled' ? statusText('cancelled') : frame.message,
                  session: { ...prev, running: false, active_tool: null },
                });
              }
              break;
            }
            case 'error': {
              set({
                running: false,
                activeTool: null,
                sessionError: frame.message,
              });
              if (!opened) {
                opened = true;
                reject(new Error(frame.message));
              }
              break;
            }
          }
        },
        onError: (message) => {
          set({ running: false, activeTool: null, sessionError: message });
          if (!opened) {
            opened = true;
            reject(new Error(message));
          }
        },
        onClose: () => {
          if (activeWsClient === client) {
            activeWsClient = null;
            set({
              directWsConnected: false,
              running: false,
              activeTool: null,
            });
          }
        },
      });
      activeWsClient = client;
      void client.connect().catch((err) => {
        if (!opened) {
          opened = true;
          reject(err);
        }
      });
    });
  },

  sendDirectMessage: async (text, documentIds, options) => {
    const cleaned = text.trim();
    const docs = documentIds ? [...documentIds] : get().pendingUploads.map((d) => d.id);
    if (!cleaned && docs.length === 0) {
      return;
    }
    const effectiveText = cleaned || 'Hier sind die angeforderten Unterlagen.';
    if (!activeWsClient || !activeWsClient.isOpen()) {
      await get().startDirectSession('auto', effectiveText);
      return;
    }
    const uploadNames = get()
      .pendingUploads.filter((u) => docs.includes(u.id))
      .map((u) => u.name);

    set((state) => ({
      running: true,
      sessionError: null,
      pendingUploads: [],
      turns: options?.silent
        ? state.turns
        : [
            ...state.turns,
            {
              id: nextTurnId(),
              role: 'user',
              text: effectiveText,
              documents: uploadNames,
            },
          ],
    }));
    activeWsClient.send({
      type: 'message',
      text: effectiveText,
      ...(docs.length > 0 ? { documents: docs } : {}),
      ...(options?.approve ? { approve: true } : {}),
    });
  },

  cancelDirectRun: () => {
    if (activeWsClient && activeWsClient.isOpen() && get().running) {
      activeWsClient.send({ type: 'cancel' });
    }
  },

  disconnectDirectSession: () => {
    if (activeWsClient) {
      activeWsClient.disconnect();
      activeWsClient = null;
    }
    const founding = useFoundingStore.getState();
    if (founding.session?.engine === 'bonko') {
      useFoundingStore.setState({
        session: null,
        status: null,
        sendCommand: null,
      });
    }
    set({ directWsConnected: false, running: false, activeTool: null });
  },

  reset: () => {
    get().disconnectDirectSession();
    writeStoredToken(null);
    set({
      serverReachable: false,
      authStatus: 'unknown',
      authModalOpen: false,
      authBusy: false,
      authError: null,
      user: null,
      token: null,
      company: null,
      graphs: [],
      creationGraph: null,
      selectedGraphId: 'auto',
      directWsConnected: false,
      running: false,
      activeTool: null,
      activeStepId: null,
      activeStepTitle: '',
      path: [],
      streamingText: '',
      graphSections: graphSectionsFromSpec(null),
      sessionError: null,
      turns: [],
      pendingUploads: [],
      uploadingDocument: false,
      uploadError: null,
    });
  },
}));
