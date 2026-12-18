import { createElement } from 'react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import workflowDe from '@/i18n/resources/de-AT/workflow.json';
import workflowEn from '@/i18n/resources/en/workflow.json';
import {
  ServerControlEventSchema,
  TranscriptWireEventSchema,
  WorkflowWireEventSchema,
  type AppLocale,
  type ServerControlEvent,
  type TranscriptWireEvent,
  type WorkflowSnapshotPayload,
  type WorkflowWireEvent,
} from '@/contracts';
import {
  MockDevToolsDrawer,
  MOCK_FAULT_OPTIONS,
  type MockFaultId,
} from '../MockDevToolsDrawer';
import { ScenarioPlayer, tokenizeText, type ScenarioPlayerTarget } from '../scenario-player';
import {
  MOCK_SCENARIOS,
  MOCK_SCENARIO_SUMMARIES,
  type MockScenarioId,
} from '../scenarios';

interface CapturedRun {
  readonly transcriptEvents: TranscriptWireEvent[];
  readonly workflowEvents: WorkflowWireEvent[];
  readonly controlEvents: ServerControlEvent[];
  readonly allEvents: Array<TranscriptWireEvent | WorkflowWireEvent | ServerControlEvent>;
  readonly audioStates: boolean[];
  readonly target: ScenarioPlayerTarget;
}

function createCapturingTarget(sessionId = 'sess-test-01'): CapturedRun {
  const transcriptEvents: TranscriptWireEvent[] = [];
  const workflowEvents: WorkflowWireEvent[] = [];
  const controlEvents: ServerControlEvent[] = [];
  const allEvents: Array<TranscriptWireEvent | WorkflowWireEvent | ServerControlEvent> = [];
  const audioStates: boolean[] = [];

  const target: ScenarioPlayerTarget = {
    sessionId,
    emitTranscript(event) {
      TranscriptWireEventSchema.parse(event);
      transcriptEvents.push(event);
      allEvents.push(event);
    },
    emitWorkflow(event) {
      WorkflowWireEventSchema.parse(event);
      workflowEvents.push(event);
      allEvents.push(event);
    },
    emitControl(event) {
      ServerControlEventSchema.parse(event);
      controlEvents.push(event);
      allEvents.push(event);
    },
    setAiSpeakingAudio(speaking) {
      audioStates.push(speaking);
    },
  };

  return {
    transcriptEvents,
    workflowEvents,
    controlEvents,
    allEvents,
    audioStates,
    target,
  };
}

function collectStrings(value: unknown, path = 'root'): Array<{ path: string; text: string }> {
  if (typeof value === 'string') {
    return [{ path, text: value }];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, idx) => collectStrings(entry, `${path}[${idx}]`));
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, entry]) =>
      collectStrings(entry, `${path}.${key}`),
    );
  }
  return [];
}

function hasNestedKey(obj: unknown, dotPath: string): boolean {
  const parts = dotPath.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || typeof current !== 'object' || !(part in current)) {
      return false;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === 'string';
}

function reduceWorkflowEvents(events: readonly WorkflowWireEvent[]): WorkflowSnapshotPayload {
  let snapshot: WorkflowSnapshotPayload | null = null;

  for (const event of events) {
    if (event.type === 'workflow.snapshot') {
      snapshot = event.payload;
    } else if (event.type === 'workflow.patch') {
      if (!snapshot) {
        throw new Error('Expected workflow.snapshot before workflow.patch');
      }
      const prev: WorkflowSnapshotPayload = snapshot;
      expect(event.payload.baseVersion).toBe(prev.version);
      expect(event.payload.newVersion).toBe(prev.version + 1);

      const nextSteps = { ...prev.steps };
      for (const change of event.payload.stepChanges ?? []) {
        nextSteps[change.stepId] = change;
      }

      snapshot = {
        ...prev,
        version: event.payload.newVersion,
        updatedAt: event.payload.updatedAt,
        facts: {
          ...prev.facts,
          ...(event.payload.factChanges ?? {}),
        },
        steps: nextSteps,
        legalStatus: event.payload.legalStatus ?? prev.legalStatus,
        activeStepId:
          event.payload.activeStepId !== undefined
            ? event.payload.activeStepId
            : prev.activeStepId,
        lastMutationId: event.payload.lastMutationId ?? prev.lastMutationId,
      };
    }
  }

  expect(snapshot).not.toBeNull();
  return snapshot!;
}

describe('ScenarioPlayer & Austrian legal scenarios', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tokenizes text cleanly with exact character preservation', () => {
    const samples = [
      'Sehr gut. IT-Beratung fällt unter das freie Gewerbe.',
      'Kleinbetragsrechnungen bis 400 EUR brutto sind zulässig!',
      '  Leading and trailing spaces \n and line breaks.',
      '',
    ];

    for (const sample of samples) {
      const tokens = tokenizeText(sample, 2);
      expect(tokens.join('')).toBe(sample);
      for (const token of tokens) {
        expect(token.length).toBeGreaterThan(0);
      }
    }
  });

  it('contains zero em dashes and references only valid workflow i18n keys across all 4 scenarios', () => {
    for (const scenario of MOCK_SCENARIOS) {
      const allStrings = collectStrings(scenario, scenario.id);
      for (const { path, text } of allStrings) {
        expect(text, `Unexpected em dash in ${path}`).not.toContain('\u2014');
      }

      const keyRefs: string[] = [
        scenario.initialLegalStatus.canWorkReasonKey,
        scenario.initialLegalStatus.canIssueInvoicesReasonKey,
        ...scenario.initialLegalStatus.warningKeys,
        ...scenario.initialLegalStatus.activeDeadlines.map((d) => d.labelKey),
      ];

      for (const override of Object.values(scenario.initialStepOverrides ?? {})) {
        if (override?.skipReasonKey) keyRefs.push(override.skipReasonKey);
        if (override?.waitMetadata?.documentExpectedKey) {
          keyRefs.push(override.waitMetadata.documentExpectedKey);
        }
        if (override?.waitMetadata?.blocksScopeKey) {
          keyRefs.push(override.waitMetadata.blocksScopeKey);
        }
      }

      for (const step of scenario.steps) {
        const patches = [
          ...(step.assistantTurn.toolCalls?.flatMap((tc) => (tc.patch ? [tc.patch] : [])) ?? []),
          ...(step.assistantTurn.extraPatches ?? []),
        ];
        for (const patch of patches) {
          if (patch.legalStatus) {
            keyRefs.push(patch.legalStatus.canWorkReasonKey);
            keyRefs.push(patch.legalStatus.canIssueInvoicesReasonKey);
            keyRefs.push(...patch.legalStatus.warningKeys);
            keyRefs.push(...patch.legalStatus.activeDeadlines.map((d) => d.labelKey));
          }
          for (const change of patch.stepChanges ?? []) {
            if (change.skipReasonKey) keyRefs.push(change.skipReasonKey);
            if (change.waitMetadata?.documentExpectedKey) {
              keyRefs.push(change.waitMetadata.documentExpectedKey);
            }
            if (change.waitMetadata?.blocksScopeKey) {
              keyRefs.push(change.waitMetadata.blocksScopeKey);
            }
          }
        }
      }

      for (const keyRef of keyRefs) {
        expect(hasNestedKey(workflowDe, keyRef), `Missing de-AT workflow key: ${keyRef}`).toBe(
          true,
        );
        expect(hasNestedKey(workflowEn, keyRef), `Missing en workflow key: ${keyRef}`).toBe(true);
      }
    }
  });

  const scenarioCases: ReadonlyArray<{ id: MockScenarioId; locale: AppLocale }> = MOCK_SCENARIOS.flatMap(
    (scenario) => [
      { id: scenario.id, locale: 'de-AT' as const },
      { id: scenario.id, locale: 'en' as const },
    ],
  );

  it.each(scenarioCases)(
    'emits valid monotonic seq, unique eventIds, revision, and exact offsetChar for $id ($locale)',
    ({ id, locale }) => {
      const captured = createCapturingTarget();
      const player = new ScenarioPlayer(captured.target, { initialSpeed: 'instant' });

      player.play(id, locale);
      expect(player.getState().status).toBe('completed');
      expect(captured.allEvents.length).toBeGreaterThan(20);

      // Strictly monotonic seq, unique eventIds, monotonic sentAtMs
      const seenEventIds = new Set<string>();
      let prevSeq = 0;
      let prevSentAtMs = 0;

      for (const event of captured.allEvents) {
        expect(event.seq).toBe(prevSeq + 1);
        prevSeq = event.seq;
        expect(seenEventIds.has(event.eventId)).toBe(false);
        seenEventIds.add(event.eventId);
        expect(event.sentAtMs).toBeGreaterThanOrEqual(prevSentAtMs);
        prevSentAtMs = event.sentAtMs;
      }

      // Transcript revision and offsetChar integrity
      const itemTextById = new Map<string, string>();
      const itemRevById = new Map<string, number>();

      for (const event of captured.transcriptEvents) {
        if (event.type === 'transcript.item.upsert') {
          const prevRev = itemRevById.get(event.payload.itemId) ?? -1;
          expect(event.payload.revision).toBeGreaterThan(prevRev);
          itemRevById.set(event.payload.itemId, event.payload.revision);

          if (event.payload.status === 'streaming') {
            itemTextById.set(event.payload.itemId, event.payload.text);
          } else if (event.payload.status === 'final') {
            const accumulated = itemTextById.get(event.payload.itemId);
            if (accumulated !== undefined && event.payload.role === 'assistant') {
              expect(accumulated).toBe(event.payload.text);
            }
            itemTextById.set(event.payload.itemId, event.payload.text);
          }
        } else if (event.type === 'transcript.item.delta') {
          const prevRev = itemRevById.get(event.payload.itemId) ?? -1;
          expect(event.payload.revision).toBeGreaterThan(prevRev);
          itemRevById.set(event.payload.itemId, event.payload.revision);

          const current = itemTextById.get(event.payload.itemId) ?? '';
          expect(event.payload.offsetChar).toBe(current.length);
          itemTextById.set(event.payload.itemId, current + event.payload.deltaText);
        }
      }

      // Audio speaking state starts false or toggles cleanly back to false at completion
      expect(captured.audioStates.at(-1)).toBe(false);
    },
  );

  it('produces accurate final Austrian legal states for all 4 scenarios', () => {
    // 1. Freies Gewerbe + Kleinunternehmer
    {
      const captured = createCapturingTarget();
      const player = new ScenarioPlayer(captured.target);
      player.jumpToEnd('freies-gewerbe-ku', 'de-AT');
      const finalState = reduceWorkflowEvents(captured.workflowEvents);

      expect(finalState.facts.tradeCategory).toBe('freies_gewerbe');
      expect(finalState.facts.expectedAnnualGrossRevenueEur).toBe(42000);
      expect(finalState.facts.vatRegime).toBe('kleinunternehmer');
      expect(finalState.steps.qualification_proof.status).toBe('skipped_by_branch');
      expect(finalState.steps.gewerbeanmeldung_gisa.status).toBe('async_waiting');
      expect(finalState.steps.svs_registration.status).toBe('async_waiting');
      expect(finalState.steps.finanzamt_verf24.status).toBe('async_waiting');
      expect(finalState.legalStatus.canWork).toBe('allowed');
      expect(finalState.legalStatus.canIssueInvoices).toBe('full');
    }

    // 2. § 95 Zuverlässigkeitsgewerbe + Non-AT without ID Austria
    {
      const captured = createCapturingTarget();
      const player = new ScenarioPlayer(captured.target);
      player.jumpToEnd('zuverlaessigkeitsgewerbe-no-id', 'en');
      const finalState = reduceWorkflowEvents(captured.workflowEvents);

      expect(finalState.facts.citizenshipGroup).toBe('non_at');
      expect(finalState.facts.tradeCategory).toBe('zuverlaessigkeitsgewerbe_95');
      expect(finalState.facts.qualificationProof).toBe('available');
      expect(finalState.steps.gewerbeanmeldung_gisa.status).toBe('blocked_waiting');
      expect(finalState.steps.gewerbeanmeldung_gisa.waitMetadata?.blocking).toBe(true);
      expect(finalState.legalStatus.canWork).toBe('blocked_section_95');
      expect(finalState.legalStatus.canIssueInvoices).toBe('not_yet');
      expect(
        captured.transcriptEvents.some(
          (e) =>
            e.type === 'transcript.attachment.added' &&
            e.payload.attachment.source === 'camera',
        ),
      ).toBe(true);
    }

    // 3. Regelbesteuerung > 55k + 3-state <= 400 EUR cap + Ergänzungsersuchen + Screen share
    {
      const captured = createCapturingTarget();
      const player = new ScenarioPlayer(captured.target);
      player.jumpToEnd('regelbesteuerung-uid', 'de-AT');
      const finalState = reduceWorkflowEvents(captured.workflowEvents);

      expect(finalState.facts.expectedAnnualGrossRevenueEur).toBe(78000);
      expect(finalState.facts.vatRegime).toBe('regelbesteuerung');
      expect(finalState.facts.finanzamtRequestedClarification).toBe(true);
      expect(finalState.steps.uid_and_ezustellung.status).toBe('blocked_waiting');
      expect(finalState.steps.finanzamt_clarification.status).toBe('action_required');
      expect(finalState.legalStatus.canWork).toBe('allowed');
      expect(finalState.legalStatus.canIssueInvoices).toBe('limited_up_to_400');
      expect(
        captured.transcriptEvents.some(
          (e) =>
            e.type === 'transcript.attachment.added' &&
            e.payload.attachment.source === 'screen',
        ),
      ).toBe(true);
      expect(
        captured.controlEvents.some(
          (e) =>
            e.type === 'agent.video_attention' &&
            e.payload.observing === true &&
            e.payload.source === 'screen',
        ),
      ).toBe(true);
    }

    // 4. Neuer Selbstständiger + ASVG Mehrfachversicherung + < 6,613.20 EUR profit
    {
      const captured = createCapturingTarget();
      const player = new ScenarioPlayer(captured.target);
      player.jumpToEnd('neuer-selbststaendiger', 'de-AT');
      const finalState = reduceWorkflowEvents(captured.workflowEvents);

      expect(finalState.facts.tradeCategory).toBe('neuer_selbststaendiger');
      expect(finalState.facts.isAlsoEmployedAsvg).toBe(true);
      expect(finalState.facts.expectedAnnualProfitEur).toBe(5200);
      expect(finalState.steps.qualification_proof.status).toBe('skipped_by_branch');
      expect(finalState.steps.gewerbeanmeldung_gisa.status).toBe('skipped_by_branch');
      expect(finalState.steps.svs_registration.status).toBe('async_waiting');
      expect(finalState.legalStatus.canWork).toBe('allowed');
      expect(finalState.legalStatus.canIssueInvoices).toBe('full');
    }
  });

  it('supports pause, resume, speed scaling, step-jump, and mid-speech barge-in cleanly', async () => {
    vi.useFakeTimers();

    const captured = createCapturingTarget();
    const player = new ScenarioPlayer(captured.target, { initialSpeed: 2 });

    player.play('freies-gewerbe-ku', 'de-AT');
    expect(player.getState().status).toBe('playing');

    // Advance into the first AI speaking turn
    await vi.advanceTimersByTimeAsync(1100);
    const seqBeforePause = player.getState().seq;
    expect(seqBeforePause).toBeGreaterThan(5);

    player.pause();
    expect(player.getState().status).toBe('paused');

    // No events emit while paused
    await vi.advanceTimersByTimeAsync(5000);
    expect(player.getState().seq).toBe(seqBeforePause);

    player.resume();
    expect(player.getState().status).toBe('playing');

    // Advance briefly until assistant is actively streaming deltas
    await vi.advanceTimersByTimeAsync(250);
    const interrupted = player.interruptActiveTurn('user_barge_in');
    expect(interrupted).toBe(true);

    const interruptEvent = captured.transcriptEvents.find(
      (e) => e.type === 'transcript.item.interrupted',
    );
    expect(interruptEvent).toBeDefined();
    if (interruptEvent && interruptEvent.type === 'transcript.item.interrupted') {
      expect(interruptEvent.payload.reason).toBe('user_barge_in');
      expect(interruptEvent.payload.truncatedText?.length).toBe(
        interruptEvent.payload.interruptedAtChar,
      );
    }

    // Jump to step 2 (3rd step) and finish via instant speed
    player.jumpToStep(2);
    player.setSpeed('instant');
    expect(player.getState().status).toBe('completed');
    expect(player.getState().currentStepIndex).toBe(2);

    // Switching scenarios keeps seq and workflowVersion strictly monotonic
    const seqAfterFirst = player.getState().seq;
    const wfVersionAfterFirst = player.getState().workflowVersion;
    player.play('regelbesteuerung-uid', 'en');
    expect(player.getState().status).toBe('completed');
    expect(player.getState().seq).toBeGreaterThan(seqAfterFirst);
    expect(player.getState().workflowVersion).toBeGreaterThan(wfVersionAfterFirst);
    reduceWorkflowEvents(captured.workflowEvents);
  });

  it('stop resets active playback without emitting stale events afterwards', async () => {
    vi.useFakeTimers();

    const captured = createCapturingTarget();
    const player = new ScenarioPlayer(captured.target);

    player.play('neuer-selbststaendiger', 'de-AT');
    await vi.advanceTimersByTimeAsync(350);
    const seqAtStop = player.getState().seq;

    player.stop();
    expect(player.getState().status).toBe('idle');
    expect(captured.audioStates.at(-1) ?? false).toBe(false);

    await vi.advanceTimersByTimeAsync(10000);
    expect(player.getState().seq).toBe(seqAtStop);
  });
});

describe('MockDevToolsDrawer', () => {
  it('opens via toggle button and Ctrl+Shift+M, fires scenario/timeline/fault callbacks, and has zero em dashes', async () => {
    const user = userEvent.setup();
    const onRunScenario = vi.fn<(id: MockScenarioId, locale?: AppLocale) => void>();
    const onPauseScenario = vi.fn();
    const onResumeScenario = vi.fn();
    const onStopScenario = vi.fn();
    const onJumpToStep = vi.fn<(stepIndex: number) => void>();
    const onJumpToEnd = vi.fn();
    const onSpeedChange = vi.fn();
    const onLatencyChange = vi.fn<(ms: number) => void>();
    const onInjectFault = vi.fn<(fault: MockFaultId) => void>();

    render(
      createElement(MockDevToolsDrawer, {
        scenarios: MOCK_SCENARIO_SUMMARIES,
        activeScenarioId: 'freies-gewerbe-ku',
        activeLocale: 'de-AT',
        playerStatus: 'playing',
        currentStepIndex: 0,
        speed: 1,
        latencyMs: 150,
        isConnected: true,
        onRunScenario,
        onPauseScenario,
        onResumeScenario,
        onStopScenario,
        onJumpToStep,
        onJumpToEnd,
        onSpeedChange,
        onLatencyChange,
        onInjectFault,
      }),
    );

    const toggle = screen.getByTestId('mock-devtools-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    // Open via Ctrl+Shift+M
    fireEvent.keyDown(window, { key: 'M', ctrlKey: true, shiftKey: true });
    const drawer = await screen.findByTestId('mock-devtools-drawer');
    expect(drawer).toBeInTheDocument();
    expect(drawer.textContent).not.toContain('\u2014');

    // Run a scenario
    await user.click(screen.getByTestId('mock-scenario-regelbesteuerung-uid'));
    expect(onRunScenario).toHaveBeenCalledWith('regelbesteuerung-uid', 'de-AT');

    // Speed, Pause, Step-Jump, Jump to End, Stop
    await user.click(screen.getByTestId('mock-speed-2'));
    expect(onSpeedChange).toHaveBeenCalledWith(2);

    await user.click(screen.getByTestId('mock-pause-btn'));
    expect(onPauseScenario).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('mock-jump-step-1'));
    expect(onJumpToStep).toHaveBeenCalledWith(1);

    await user.click(screen.getByTestId('mock-jump-end'));
    expect(onJumpToEnd).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('mock-stop-btn'));
    expect(onStopScenario).toHaveBeenCalledTimes(1);

    // Latency slider
    const slider = screen.getByTestId('mock-latency-slider');
    fireEvent.change(slider, { target: { value: '600' } });
    expect(onLatencyChange).toHaveBeenCalledWith(600);

    // All 8 fault buttons
    for (const fault of MOCK_FAULT_OPTIONS) {
      await user.click(screen.getByTestId(`mock-fault-${fault.id}`));
      expect(onInjectFault).toHaveBeenCalledWith(fault.id);
    }

    // Toggle closed via toggle button or Escape
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('mock-devtools-drawer')).not.toBeInTheDocument();
  });
});
