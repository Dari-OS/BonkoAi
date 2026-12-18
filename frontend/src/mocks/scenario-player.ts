import { PROTOCOL_VERSION } from '@/contracts';
import type {
  AppLocale,
  InterruptionReason,
  ServerControlEvent,
  ToolCallBadge,
  TranscriptWireEvent,
  WorkflowPatchPayload,
  WorkflowStepRuntimeState,
  WorkflowWireEvent,
} from '@/contracts';
import {
  buildWorkflowStepsSnapshot,
  getMockScenario,
  type MockScenarioDefinition,
  type MockScenarioId,
  type ScenarioWorkflowPatchTemplate,
} from './scenarios';

export type ScenarioSpeed = 0.5 | 1 | 2 | 3 | 'instant';
export type ScenarioPlayerStatus = 'idle' | 'playing' | 'paused' | 'completed';

export interface ScenarioPlayerTarget {
  readonly sessionId: string;
  emitTranscript(event: TranscriptWireEvent): void;
  emitWorkflow(event: WorkflowWireEvent): void;
  emitControl(event: ServerControlEvent): void;
  setAiSpeakingAudio?(speaking: boolean): void;
}

export interface ScenarioPlayerOptions {
  readonly initialSeq?: number;
  readonly initialWorkflowVersion?: number;
  readonly baseTimestampMs?: number;
  readonly initialSpeed?: ScenarioSpeed;
  readonly clearTranscriptOnPlay?: boolean;
  readonly wordsPerTokenChunk?: number;
  readonly tokenIntervalMs?: number;
}

export interface ScenarioPlayerState {
  readonly status: ScenarioPlayerStatus;
  readonly scenarioId: MockScenarioId | null;
  readonly locale: AppLocale;
  readonly speed: ScenarioSpeed;
  readonly currentStepIndex: number;
  readonly totalSteps: number;
  readonly seq: number;
  readonly workflowVersion: number;
  readonly isAiSpeaking: boolean;
}

export interface PlayScenarioOptions {
  readonly startAtStep?: number;
}

interface ActiveAssistantTurnState {
  readonly stepIndex: number;
  readonly turnId: string;
  readonly itemId: string;
  revision: number;
  accumulatedText: string;
  audioMs: number;
}

interface TimelineAction {
  readonly stepIndex: number;
  readonly delayMs: number;
  readonly kind: 'setup' | 'user' | 'assistant_turn' | 'cleanup';
  readonly execute: () => void;
}

const DEFAULT_BASE_TIMESTAMP_MS = Date.parse('2026-04-10T09:00:00.000Z');

export function tokenizeText(text: string, wordsPerChunk = 2): readonly string[] {
  if (text.length === 0) {
    return [];
  }
  const wordTokens = text.match(/\S+\s*|\s+/g);
  if (!wordTokens || wordTokens.length === 0) {
    return [text];
  }
  const size = Math.max(1, Math.floor(wordsPerChunk));
  const chunks: string[] = [];
  for (let i = 0; i < wordTokens.length; i += size) {
    chunks.push(wordTokens.slice(i, i + size).join(''));
  }
  return chunks;
}

export class ScenarioPlayer {
  private readonly target: ScenarioPlayerTarget;
  private readonly baseTimestampMs: number;
  private readonly clearTranscriptOnPlay: boolean;
  private readonly wordsPerTokenChunk: number;
  private readonly tokenIntervalMs: number;
  private readonly listeners = new Set<(state: ScenarioPlayerState) => void>();

  private status: ScenarioPlayerStatus = 'idle';
  private scenarioId: MockScenarioId | null = null;
  private locale: AppLocale = 'de-AT';
  private speed: ScenarioSpeed;
  private currentStepIndex = -1;
  private totalSteps = 0;
  private seq: number;
  private workflowVersion: number;
  private elapsedMs = 0;
  private runCounter = 0;
  private isAiSpeaking = false;

  private queue: TimelineAction[] = [];
  private cursor = 0;
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private activeAssistantTurn: ActiveAssistantTurnState | null = null;

  constructor(target: ScenarioPlayerTarget, options: ScenarioPlayerOptions = {}) {
    this.target = target;
    this.seq = options.initialSeq ?? 0;
    this.workflowVersion = options.initialWorkflowVersion ?? 0;
    this.baseTimestampMs = options.baseTimestampMs ?? DEFAULT_BASE_TIMESTAMP_MS;
    this.speed = options.initialSpeed ?? 1;
    this.clearTranscriptOnPlay = options.clearTranscriptOnPlay ?? false;
    this.wordsPerTokenChunk = options.wordsPerTokenChunk ?? 2;
    this.tokenIntervalMs = options.tokenIntervalMs ?? 45;
  }

  getState(): ScenarioPlayerState {
    return {
      status: this.status,
      scenarioId: this.scenarioId,
      locale: this.locale,
      speed: this.speed,
      currentStepIndex: this.currentStepIndex,
      totalSteps: this.totalSteps,
      seq: this.seq,
      workflowVersion: this.workflowVersion,
      isAiSpeaking: this.isAiSpeaking,
    };
  }

  subscribe(listener: (state: ScenarioPlayerState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setCurrentSeq(seq: number): void {
    if (seq > this.seq) {
      this.seq = seq;
      this.notifyListeners();
    }
  }

  setWorkflowVersion(version: number): void {
    if (version > this.workflowVersion) {
      this.workflowVersion = version;
      this.notifyListeners();
    }
  }

  play(
    scenarioId: MockScenarioId,
    locale: AppLocale = 'de-AT',
    options: PlayScenarioOptions = {},
  ): void {
    this.clearTimer();
    this.stopSpeakingAudio();
    this.activeAssistantTurn = null;

    const scenario = getMockScenario(scenarioId);
    this.runCounter += 1;
    this.scenarioId = scenarioId;
    this.locale = locale;
    this.totalSteps = scenario.steps.length;
    this.currentStepIndex = -1;
    this.queue = this.compileScenario(scenario, locale, this.runCounter);
    this.cursor = 0;

    const startAtStep = options.startAtStep ?? 0;
    if (startAtStep > 0) {
      this.fastForwardBeforeStep(startAtStep);
    }

    if (this.cursor >= this.queue.length) {
      this.status = 'completed';
      this.notifyListeners();
      return;
    }

    if (this.speed === 'instant') {
      this.status = 'playing';
      this.executeRemainingSynchronously();
      return;
    }

    this.status = 'playing';
    this.notifyListeners();
    this.scheduleNext();
  }

  pause(): void {
    if (this.status !== 'playing') {
      return;
    }
    this.clearTimer();
    this.stopSpeakingAudio();
    this.status = 'paused';
    this.notifyListeners();
  }

  resume(): void {
    if (this.status !== 'paused') {
      return;
    }
    if (this.cursor >= this.queue.length) {
      this.status = 'completed';
      this.notifyListeners();
      return;
    }
    if (this.speed === 'instant') {
      this.status = 'playing';
      this.executeRemainingSynchronously();
      return;
    }
    this.status = 'playing';
    if (this.activeAssistantTurn && this.activeAssistantTurn.accumulatedText.length > 0) {
      this.startSpeakingAudio();
    }
    this.notifyListeners();
    this.scheduleNext();
  }

  stop(): void {
    this.clearTimer();
    this.stopSpeakingAudio();
    this.activeAssistantTurn = null;
    this.queue = [];
    this.cursor = 0;
    this.status = 'idle';
    this.currentStepIndex = -1;
    this.notifyListeners();
  }

  setSpeed(speed: ScenarioSpeed): void {
    this.speed = speed;
    if (this.status === 'playing') {
      this.clearTimer();
      if (speed === 'instant') {
        this.executeRemainingSynchronously();
        return;
      }
      this.notifyListeners();
      this.scheduleNext();
      return;
    }
    this.notifyListeners();
  }

  jumpToEnd(scenarioId?: MockScenarioId, locale?: AppLocale): void {
    const resolvedScenarioId = scenarioId ?? this.scenarioId;
    const resolvedLocale = locale ?? this.locale;

    if (!resolvedScenarioId) {
      return;
    }

    if (
      this.status === 'idle' ||
      (scenarioId !== undefined && scenarioId !== this.scenarioId) ||
      (locale !== undefined && locale !== this.locale)
    ) {
      const scenario = getMockScenario(resolvedScenarioId);
      this.clearTimer();
      this.stopSpeakingAudio();
      this.activeAssistantTurn = null;
      this.runCounter += 1;
      this.scenarioId = resolvedScenarioId;
      this.locale = resolvedLocale;
      this.totalSteps = scenario.steps.length;
      this.currentStepIndex = -1;
      this.queue = this.compileScenario(scenario, resolvedLocale, this.runCounter);
      this.cursor = 0;
    } else {
      this.clearTimer();
    }

    if (this.cursor >= this.queue.length) {
      this.status = 'completed';
      this.stopSpeakingAudio();
      this.notifyListeners();
      return;
    }

    this.status = 'playing';
    this.executeRemainingSynchronously();
  }

  jumpToStep(stepIndex: number): void {
    if (!this.scenarioId) {
      return;
    }
    const scenario = getMockScenario(this.scenarioId);
    if (scenario.steps.length === 0) {
      return;
    }
    const clampedStep = Math.max(0, Math.min(stepIndex, scenario.steps.length - 1));

    if (this.status === 'idle' || this.status === 'completed' || clampedStep <= this.currentStepIndex) {
      this.play(this.scenarioId, this.locale, { startAtStep: clampedStep });
      return;
    }

    this.clearTimer();
    this.stopSpeakingAudio();
    this.fastForwardBeforeStep(clampedStep);

    if (this.cursor >= this.queue.length) {
      this.status = 'completed';
      this.notifyListeners();
      return;
    }

    if (this.speed === 'instant') {
      this.status = 'playing';
      this.executeRemainingSynchronously();
      return;
    }

    this.status = 'playing';
    this.notifyListeners();
    this.scheduleNext();
  }

  interruptActiveTurn(reason: InterruptionReason = 'user_barge_in'): boolean {
    if (!this.activeAssistantTurn) {
      return false;
    }

    this.clearTimer();
    this.stopSpeakingAudio();

    const active = this.activeAssistantTurn;
    this.activeAssistantTurn = null;

    // Skip remaining assistant_turn actions for this step, preserving any post-turn cleanup
    while (this.cursor < this.queue.length) {
      const next = this.queue[this.cursor];
      if (next.stepIndex !== active.stepIndex || next.kind === 'cleanup') {
        break;
      }
      this.cursor += 1;
    }

    const nextRevision = active.revision + 1;
    this.emitTranscriptEvent('transcript.item.interrupted', {
      itemId: active.itemId,
      turnId: active.turnId,
      revision: nextRevision,
      interruptedAtChar: active.accumulatedText.length,
      interruptedAtAudioMs: active.audioMs,
      reason,
      truncatedText: active.accumulatedText,
    });

    this.emitControlEvent('agent.turn_state', {
      turnId: active.turnId,
      state: 'idle',
      activeItemId: active.itemId,
    });

    if (this.cursor >= this.queue.length) {
      this.status = 'completed';
      this.notifyListeners();
      return true;
    }

    if (this.status === 'playing') {
      if (this.speed === 'instant') {
        this.executeRemainingSynchronously();
      } else {
        this.notifyListeners();
        this.scheduleNext();
      }
    } else {
      this.notifyListeners();
    }

    return true;
  }

  private fastForwardBeforeStep(targetStepIndex: number): void {
    while (this.cursor < this.queue.length) {
      const action = this.queue[this.cursor];
      if (action.stepIndex >= targetStepIndex) {
        break;
      }
      this.executeAction(action);
      this.cursor += 1;
    }
  }

  private executeRemainingSynchronously(): void {
    while (this.cursor < this.queue.length) {
      const action = this.queue[this.cursor];
      this.executeAction(action);
      this.cursor += 1;
    }
    this.stopSpeakingAudio();
    this.activeAssistantTurn = null;
    this.status = 'completed';
    this.notifyListeners();
  }

  private scheduleNext(): void {
    if (this.status !== 'playing' || this.cursor >= this.queue.length) {
      return;
    }

    const action = this.queue[this.cursor];
    const numericSpeed = this.speed === 'instant' ? 1 : this.speed;
    const scaledDelayMs =
      action.delayMs === 0 ? 0 : Math.max(1, Math.round(action.delayMs / numericSpeed));

    this.timerId = setTimeout(() => {
      this.timerId = null;
      if (this.status !== 'playing' || this.cursor >= this.queue.length) {
        return;
      }
      const current = this.queue[this.cursor];
      this.executeAction(current);
      this.cursor += 1;

      if (this.cursor >= this.queue.length) {
        this.stopSpeakingAudio();
        this.activeAssistantTurn = null;
        this.status = 'completed';
        this.notifyListeners();
        return;
      }

      this.notifyListeners();
      this.scheduleNext();
    }, scaledDelayMs);
  }

  private executeAction(action: TimelineAction): void {
    this.elapsedMs += action.delayMs;
    if (action.stepIndex >= 0 && action.stepIndex !== this.currentStepIndex) {
      this.currentStepIndex = action.stepIndex;
    }
    action.execute();
  }

  private clearTimer(): void {
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private startSpeakingAudio(): void {
    if (!this.isAiSpeaking) {
      this.isAiSpeaking = true;
      this.target.setAiSpeakingAudio?.(true);
    }
  }

  private stopSpeakingAudio(): void {
    if (this.isAiSpeaking) {
      this.isAiSpeaking = false;
      this.target.setAiSpeakingAudio?.(false);
    }
  }

  private notifyListeners(): void {
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private currentTimestampMs(): number {
    return this.baseTimestampMs + this.elapsedMs;
  }

  private nextEnvelopeMeta() {
    this.seq += 1;
    const seq = this.seq;
    const sentAtMs = this.currentTimestampMs();
    const eventId = `evt-${this.scenarioId ?? 'mock'}-r${this.runCounter}-s${String(seq).padStart(4, '0')}`;
    return {
      protocolVersion: PROTOCOL_VERSION,
      sessionId: this.target.sessionId,
      eventId,
      seq,
      sentAtMs,
    } as const;
  }

  private emitTranscriptEvent<T extends TranscriptWireEvent['type']>(
    type: T,
    payload: Extract<TranscriptWireEvent, { readonly type: T }>['payload'],
  ): void {
    const envelope = {
      ...this.nextEnvelopeMeta(),
      type,
      payload,
    } as TranscriptWireEvent;
    this.target.emitTranscript(envelope);
  }

  private emitWorkflowEvent<T extends WorkflowWireEvent['type']>(
    type: T,
    payload: Extract<WorkflowWireEvent, { readonly type: T }>['payload'],
  ): void {
    const envelope = {
      ...this.nextEnvelopeMeta(),
      type,
      payload,
    } as WorkflowWireEvent;
    this.target.emitWorkflow(envelope);
  }

  private emitControlEvent<T extends ServerControlEvent['type']>(
    type: T,
    payload: Extract<ServerControlEvent, { readonly type: T }>['payload'],
  ): void {
    const envelope = {
      ...this.nextEnvelopeMeta(),
      type,
      payload,
    } as ServerControlEvent;
    this.target.emitControl(envelope);
  }

  private scopedId(baseId: string, run: number): string {
    return run <= 1 ? baseId : `${baseId}-r${run}`;
  }

  private buildPatchPayload(
    template: ScenarioWorkflowPatchTemplate,
    locale: AppLocale,
    run: number,
  ): WorkflowPatchPayload {
    const baseVersion = this.workflowVersion;
    const newVersion = baseVersion + 1;
    this.workflowVersion = newVersion;

    const stepChanges: WorkflowStepRuntimeState[] | undefined = template.stepChanges?.map(
      (change) => ({
        stepId: change.stepId,
        status: change.status,
        ...(change.waitMetadata ? { waitMetadata: change.waitMetadata } : {}),
        ...(change.skipReasonKey ? { skipReasonKey: change.skipReasonKey } : {}),
        ...(change.aiNote ? { aiNote: change.aiNote[locale] } : {}),
        updatedAt: change.updatedAt ?? template.updatedAt,
        updatedBy: change.updatedBy,
      }),
    );

    return {
      baseVersion,
      newVersion,
      updatedAt: template.updatedAt,
      ...(template.lastMutationId
        ? { lastMutationId: this.scopedId(template.lastMutationId, run) }
        : {}),
      ...(template.factChanges ? { factChanges: template.factChanges } : {}),
      ...(stepChanges ? { stepChanges } : {}),
      ...(template.activeStepId !== undefined ? { activeStepId: template.activeStepId } : {}),
      ...(template.legalStatus ? { legalStatus: template.legalStatus } : {}),
      ...(template.triggeredByToolCallId
        ? { triggeredByToolCallId: this.scopedId(template.triggeredByToolCallId, run) }
        : {}),
    };
  }

  private compileScenario(
    scenario: MockScenarioDefinition,
    locale: AppLocale,
    run: number,
  ): TimelineAction[] {
    const actions: TimelineAction[] = [];

    if (this.clearTranscriptOnPlay) {
      actions.push({
        stepIndex: -1,
        delayMs: 0,
        kind: 'setup',
        execute: () => {
          this.emitTranscriptEvent('transcript.snapshot', {
            items: [],
            snapshotAtSeq: this.seq + 1,
          });
        },
      });
    }

    actions.push({
      stepIndex: -1,
      delayMs: 0,
      kind: 'setup',
      execute: () => {
        const snapshotVersion = this.workflowVersion + 1;
        this.workflowVersion = snapshotVersion;
        this.emitWorkflowEvent('workflow.snapshot', {
          version: snapshotVersion,
          updatedAt: scenario.initialUpdatedAt,
          facts: scenario.initialFacts,
          userLockedFacts: [],
          steps: buildWorkflowStepsSnapshot(
            scenario.initialStepOverrides,
            scenario.initialUpdatedAt,
            locale,
          ),
          legalStatus: scenario.initialLegalStatus,
          activeStepId: scenario.initialActiveStepId,
        });
      },
    });

    scenario.steps.forEach((step, stepIndex) => {
      const userTurnId = this.scopedId(`turn-${scenario.id}-${stepIndex}-user`, run);
      const userItemId = this.scopedId(`item-${scenario.id}-${stepIndex}-user`, run);
      const assistantTurnId = this.scopedId(`turn-${scenario.id}-${stepIndex}-ai`, run);
      const assistantItemId = this.scopedId(`item-${scenario.id}-${stepIndex}-ai`, run);
      const userModality = step.userTurn.modality;
      const finalUserText = step.userTurn.finalText[locale];

      if (userModality !== 'text') {
        actions.push({
          stepIndex,
          delayMs: stepIndex === 0 ? 60 : 300,
          kind: 'user',
          execute: () => {
            this.emitControlEvent('vad.speech_started', { turnId: userTurnId });
          },
        });

        let userRev = 0;
        const interims = step.userTurn.interimTranscripts?.[locale] ?? [];
        interims.forEach((interimText, interimIdx) => {
          userRev += 1;
          const rev = userRev;
          const confidence = Number(Math.min(0.92, 0.72 + interimIdx * 0.1).toFixed(2));
          actions.push({
            stepIndex,
            delayMs: 180,
            kind: 'user',
            execute: () => {
              this.emitTranscriptEvent('transcript.item.upsert', {
                itemId: userItemId,
                turnId: userTurnId,
                revision: rev,
                timestampMs: this.currentTimestampMs(),
                role: 'user',
                modality: userModality,
                status: 'interim',
                text: interimText,
                sttConfidence: confidence,
              });
            },
          });
        });

        actions.push({
          stepIndex,
          delayMs: 180,
          kind: 'user',
          execute: () => {
            this.emitControlEvent('vad.speech_ended', {
              turnId: userTurnId,
              hasTranscript: true,
            });
          },
        });

        userRev += 1;
        const finalRev = userRev;
        actions.push({
          stepIndex,
          delayMs: 40,
          kind: 'user',
          execute: () => {
            this.emitTranscriptEvent('transcript.item.upsert', {
              itemId: userItemId,
              turnId: userTurnId,
              revision: finalRev,
              timestampMs: this.currentTimestampMs(),
              role: 'user',
              modality: userModality,
              status: 'final',
              text: finalUserText,
              sttConfidence: step.userTurn.sttConfidence ?? 0.96,
            });
          },
        });
      } else {
        actions.push({
          stepIndex,
          delayMs: stepIndex === 0 ? 60 : 250,
          kind: 'user',
          execute: () => {
            this.emitTranscriptEvent('transcript.item.upsert', {
              itemId: userItemId,
              turnId: userTurnId,
              revision: 1,
              timestampMs: this.currentTimestampMs(),
              role: 'user',
              modality: 'text',
              status: 'final',
              text: finalUserText,
            });
          },
        });
      }

      if (step.userTurn.attachment) {
        const attachment = step.userTurn.attachment;
        actions.push({
          stepIndex,
          delayMs: 60,
          kind: 'user',
          execute: () => {
            this.emitTranscriptEvent('transcript.attachment.added', {
              itemId: userItemId,
              turnId: userTurnId,
              attachment: {
                attachmentId: this.scopedId(attachment.attachmentId, run),
                source: attachment.source,
                capturedAtMs: this.currentTimestampMs(),
                ...(attachment.frameSeq !== undefined ? { frameSeq: attachment.frameSeq } : {}),
                width: attachment.width,
                height: attachment.height,
                caption: attachment.caption[locale],
              },
            });
          },
        });
      }

      if (step.userTurn.videoAttention) {
        const attention = step.userTurn.videoAttention;
        actions.push({
          stepIndex,
          delayMs: 40,
          kind: 'user',
          execute: () => {
            this.emitControlEvent('agent.video_attention', {
              observing: attention.observing,
              source: attention.source,
              ...(attention.lastProcessedFrameSeq !== undefined
                ? { lastProcessedFrameSeq: attention.lastProcessedFrameSeq }
                : {}),
            });
          },
        });
      }

      // Assistant turn
      const assistantModality = step.assistantTurn.modality ?? 'voice';
      let assistantRev = 1;

      actions.push({
        stepIndex,
        delayMs: 120,
        kind: 'assistant_turn',
        execute: () => {
          this.activeAssistantTurn = {
            stepIndex,
            turnId: assistantTurnId,
            itemId: assistantItemId,
            revision: 1,
            accumulatedText: '',
            audioMs: 0,
          };
          this.emitControlEvent('agent.turn_state', {
            turnId: assistantTurnId,
            state: 'thinking',
            activeItemId: assistantItemId,
          });
        },
      });

      actions.push({
        stepIndex,
        delayMs: 20,
        kind: 'assistant_turn',
        execute: () => {
          this.emitTranscriptEvent('transcript.item.upsert', {
            itemId: assistantItemId,
            turnId: assistantTurnId,
            revision: 1,
            timestampMs: this.currentTimestampMs(),
            role: 'assistant',
            modality: assistantModality,
            status: 'streaming',
            text: '',
          });
        },
      });

      for (const tc of step.assistantTurn.toolCalls ?? []) {
        const resolvedToolCallId = this.scopedId(tc.toolCallId, run);
        const resolvedUndoId = tc.undoMutationId
          ? this.scopedId(tc.undoMutationId, run)
          : undefined;
        let startedAtMs = this.baseTimestampMs;

        actions.push({
          stepIndex,
          delayMs: 90,
          kind: 'assistant_turn',
          execute: () => {
            startedAtMs = this.currentTimestampMs();
            const runningBadge: ToolCallBadge = {
              toolCallId: resolvedToolCallId,
              toolName: tc.toolName,
              status: 'running',
              startedAtMs,
              ...(tc.affectedStepIds ? { affectedStepIds: tc.affectedStepIds } : {}),
              ...(tc.summaryParams ? { summaryParams: tc.summaryParams } : {}),
            };
            this.emitTranscriptEvent('transcript.tool_call.upsert', {
              itemId: assistantItemId,
              turnId: assistantTurnId,
              toolCall: runningBadge,
            });
          },
        });

        if (tc.patch) {
          const patchTemplate = tc.patch;
          actions.push({
            stepIndex,
            delayMs: 160,
            kind: 'assistant_turn',
            execute: () => {
              const payload = this.buildPatchPayload(patchTemplate, locale, run);
              this.emitWorkflowEvent('workflow.patch', payload);
            },
          });
        }

        actions.push({
          stepIndex,
          delayMs: tc.patch ? 40 : 160,
          kind: 'assistant_turn',
          execute: () => {
            const finishedAtMs = this.currentTimestampMs();
            const succeededBadge: ToolCallBadge = {
              toolCallId: resolvedToolCallId,
              toolName: tc.toolName,
              status: 'succeeded',
              startedAtMs,
              finishedAtMs,
              ...(tc.affectedStepIds ? { affectedStepIds: tc.affectedStepIds } : {}),
              ...(tc.summaryParams ? { summaryParams: tc.summaryParams } : {}),
              ...(resolvedUndoId ? { undoMutationId: resolvedUndoId } : {}),
            };
            this.emitTranscriptEvent('transcript.tool_call.upsert', {
              itemId: assistantItemId,
              turnId: assistantTurnId,
              toolCall: succeededBadge,
            });
          },
        });
      }

      for (const extraPatch of step.assistantTurn.extraPatches ?? []) {
        actions.push({
          stepIndex,
          delayMs: 60,
          kind: 'assistant_turn',
          execute: () => {
            const payload = this.buildPatchPayload(extraPatch, locale, run);
            this.emitWorkflowEvent('workflow.patch', payload);
          },
        });
      }

      actions.push({
        stepIndex,
        delayMs: 90,
        kind: 'assistant_turn',
        execute: () => {
          this.startSpeakingAudio();
          this.emitControlEvent('agent.turn_state', {
            turnId: assistantTurnId,
            state: 'speaking',
            activeItemId: assistantItemId,
          });
        },
      });

      const fullAssistantText = step.assistantTurn.text[locale];
      const chunks = tokenizeText(fullAssistantText, this.wordsPerTokenChunk);
      let runningOffset = 0;

      for (const chunk of chunks) {
        const offsetChar = runningOffset;
        runningOffset += chunk.length;
        assistantRev += 1;
        const deltaRev = assistantRev;
        const audioEndMs = Math.round(
          (runningOffset / Math.max(1, fullAssistantText.length)) *
            Math.max(1200, fullAssistantText.length * 42),
        );

        actions.push({
          stepIndex,
          delayMs: this.tokenIntervalMs,
          kind: 'assistant_turn',
          execute: () => {
            if (this.activeAssistantTurn) {
              this.activeAssistantTurn.accumulatedText += chunk;
              this.activeAssistantTurn.revision = deltaRev;
              this.activeAssistantTurn.audioMs = audioEndMs;
            }
            this.emitTranscriptEvent('transcript.item.delta', {
              itemId: assistantItemId,
              turnId: assistantTurnId,
              revision: deltaRev,
              offsetChar,
              deltaText: chunk,
              audioEndMs,
            });
          },
        });
      }

      assistantRev += 1;
      const finalAssistantRev = assistantRev;
      actions.push({
        stepIndex,
        delayMs: 60,
        kind: 'assistant_turn',
        execute: () => {
          this.stopSpeakingAudio();
          this.emitTranscriptEvent('transcript.item.upsert', {
            itemId: assistantItemId,
            turnId: assistantTurnId,
            revision: finalAssistantRev,
            timestampMs: this.currentTimestampMs(),
            role: 'assistant',
            modality: assistantModality,
            status: 'final',
            text: fullAssistantText,
          });
        },
      });

      actions.push({
        stepIndex,
        delayMs: 30,
        kind: 'assistant_turn',
        execute: () => {
          this.activeAssistantTurn = null;
          this.emitControlEvent('agent.turn_state', {
            turnId: assistantTurnId,
            state: 'idle',
            activeItemId: assistantItemId,
          });
        },
      });

      if (step.assistantTurn.clearVideoAttentionOnEnd) {
        actions.push({
          stepIndex,
          delayMs: 30,
          kind: 'cleanup',
          execute: () => {
            this.emitControlEvent('agent.video_attention', {
              observing: false,
              source: 'none',
            });
          },
        });
      }
    });

    return actions;
  }
}
