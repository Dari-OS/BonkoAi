import type { BonkoClientFrame, BonkoServerFrame } from './types';

export interface BonkoWsClientHandlers {
  readonly onFrame: (frame: BonkoServerFrame) => void;
  readonly onOpen?: () => void;
  readonly onClose?: (event: { readonly code: number; readonly reason: string }) => void;
  readonly onError?: (message: string) => void;
}

export function resolveBonkoWsUrl(baseUrl: string): string {
  const cleaned = baseUrl.replace(/\/+$/, '');
  if (cleaned.startsWith('https://')) {
    return `wss://${cleaned.slice('https://'.length)}/ws`;
  }
  if (cleaned.startsWith('http://')) {
    return `ws://${cleaned.slice('http://'.length)}/ws`;
  }
  if (typeof window !== 'undefined') {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const path = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
    return `${proto}//${window.location.host}${path}/ws`;
  }
  return `ws://127.0.0.1:8787${cleaned.startsWith('/') ? cleaned : `/${cleaned}`}/ws`;
}

export class BonkoWsClient {
  private ws: WebSocket | null = null;
  private readonly wsUrl: string;
  private readonly handlers: BonkoWsClientHandlers;

  constructor(baseUrl: string, handlers: BonkoWsClientHandlers) {
    this.wsUrl = resolveBonkoWsUrl(baseUrl);
    this.handlers = handlers;
  }

  isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect(): Promise<void> {
    this.disconnect();
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        settled = true;
        this.handlers.onOpen?.();
        resolve();
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        if (typeof event.data !== 'string') return;
        try {
          const parsed = JSON.parse(event.data) as BonkoServerFrame;
          this.handlers.onFrame(parsed);
        } catch {
          this.handlers.onError?.('Received malformed frame from bonko-server.');
        }
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        const message = 'WebSocket connection error.';
        this.handlers.onError?.(message);
        if (!settled) {
          settled = true;
          reject(new Error(message));
        }
      };

      ws.onclose = (event) => {
        if (this.ws !== ws) return;
        this.ws = null;
        if (!settled) {
          settled = true;
          reject(new Error(event.reason || `WebSocket closed (${event.code})`));
        }
        this.handlers.onClose?.({ code: event.code, reason: event.reason });
      };
    });
  }

  send(frame: BonkoClientFrame): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Not connected to bonko-server.');
    }
    this.ws.send(JSON.stringify(frame));
  }

  disconnect(): void {
    const active = this.ws;
    this.ws = null;
    if (active && (active.readyState === WebSocket.OPEN || active.readyState === WebSocket.CONNECTING)) {
      active.close();
    }
  }
}
