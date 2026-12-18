import { afterEach, describe, expect, it, vi } from 'vitest';
import { useBonkoStore } from '@/stores/bonkoStore';
import { useFoundingStore } from '@/stores/foundingStore';
import i18n from '@/i18n';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly sent: string[] = [];
  readyState = FakeWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.onopen?.();
    });
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }

  emitFrame(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

describe('useBonkoStore Protocol v4', () => {
  afterEach(() => {
    FakeWebSocket.instances = [];
    vi.unstubAllGlobals();
    useBonkoStore.getState().reset();
    useFoundingStore.setState({ session: null, status: null, sendCommand: null });
  });

  it('opens auto mode without graph, handles graph_chosen, confirm, and sends approve flag', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const startPromise = useBonkoStore.getState().startDirectSession('auto', 'Need help hiring.');
    await Promise.resolve();

    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();

    await Promise.resolve();
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0])).toEqual({ type: 'start' });

    ws.emitFrame({
      type: 'ready',
      graph: null,
      spec: null,
      auto: true,
      protocol: 4,
      company: {
        name: 'Alpha Studio e.U.',
        owner: null,
        legal_form: 'Einzelunternehmen',
        stage: 'active',
        activity: 'Webdesign',
        trade: null,
        trade_kind: null,
        industry: null,
        founded_on: null,
        address: null,
        state: 'Wien',
        insurance: null,
        tax_number: null,
        vat_id: null,
        small_business: null,
        register_number: null,
        gisa_number: null,
        employees: null,
        notes: null,
      },
    });
    await startPromise;
    await Promise.resolve();

    expect(ws.sent).toHaveLength(2);
    expect(JSON.parse(ws.sent[1])).toEqual({ type: 'message', text: 'Need help hiring.' });

    ws.emitFrame({
      type: 'graph_chosen',
      run: 1,
      graph: 'hiring_first',
      title: 'Erste Mitarbeitende anstellen',
      spec: { start: 'h0', steps: {} },
      reason: 'Opening hiring workflow.',
    });
    expect(useBonkoStore.getState().selectedGraphId).toBe('hiring_first');
    expect(useBonkoStore.getState().activeStepTitle).toBe('Erste Mitarbeitende anstellen');

    ws.emitFrame({
      type: 'run_paused',
      run: 1,
      question: 'Soll ich die ELDA-Anmeldung vorbereiten?',
      confirm: true,
      path: ['s0_start'],
      requested_documents: [],
    });

    const session = useFoundingStore.getState().session;
    expect(session?.current?.confirm).toBe(true);
    expect(useFoundingStore.getState().status).toBe(i18n.t('workflow:advisor.status.waitingConfirm'));

    await useBonkoStore.getState().sendDirectMessage('Approved', [], { approve: true });
    expect(JSON.parse(ws.sent[2])).toEqual({
      type: 'message',
      text: 'Approved',
      approve: true,
    });
  });
});
