import * as React from 'react';
import { detectDocumentRequestFromQuestion } from '@/adapters/bonko';
import { useBonkoStore } from '@/stores/bonkoStore';
import { useFoundingStore } from '@/stores/foundingStore';

/**
 * Where the conversation with the advisor stands. Everything in the advisor UI is derived from
 * this one value so the header, the chat and the activity panel never disagree.
 */
export type AdvisorPhase =
  | 'offline'
  | 'signin'
  | 'starting'
  | 'working'
  | 'waiting'
  | 'approval'
  | 'done';

export function useAdvisorPhase(): AdvisorPhase {
  const authStatus = useBonkoStore((s) => s.authStatus);
  const serverReachable = useBonkoStore((s) => s.serverReachable);
  const running = useBonkoStore((s) => s.running);
  const session = useFoundingStore((s) => s.session);

  if (authStatus === 'unknown') return 'starting';
  if (authStatus !== 'authenticated') return serverReachable ? 'signin' : 'offline';
  if (!session || session.engine !== 'bonko') return 'starting';
  if (running || session.running) return 'working';
  if (session.done) return 'done';
  if (session.current?.confirm) return 'approval';
  return 'waiting';
}

/** Documents the agent asked for in its last question, if any. */
export function useRequestedDocuments(): readonly string[] {
  const current = useFoundingStore((s) => (s.session?.engine === 'bonko' ? s.session.current : null));
  const running = useBonkoStore((s) => s.running);
  return React.useMemo(() => {
    if (!current || running) return [];
    return detectDocumentRequestFromQuestion(current.say, current.requested_documents);
  }, [current, running]);
}

/**
 * Sends a message to the advisor over whichever channel is live (direct WebSocket, or the
 * voice agent's command channel), with any files the user attached.
 */
export async function sendAdvisorMessage(
  text: string,
  options?: { readonly approve?: boolean },
): Promise<void> {
  const bonko = useBonkoStore.getState();
  const { sendCommand } = useFoundingStore.getState();
  const docIds = bonko.pendingUploads.map((d) => d.id);
  const trimmed = text.trim();
  if (!trimmed && docIds.length === 0) return;
  const effectiveText = trimmed || 'Hier sind die angeforderten Unterlagen.';

  if (bonko.directWsConnected || !sendCommand) {
    await bonko.sendDirectMessage(
      effectiveText,
      docIds,
      options?.approve ? { approve: true } : undefined,
    );
    return;
  }
  await sendCommand({
    type: 'message',
    text: effectiveText,
    ...(docIds.length > 0 ? { documents: docIds } : {}),
    ...(options?.approve ? { approve: true } : {}),
  });
  bonko.clearPendingUploads();
}

export function stopAdvisorRun(): void {
  const bonko = useBonkoStore.getState();
  const { sendCommand } = useFoundingStore.getState();
  if (bonko.directWsConnected) {
    bonko.cancelDirectRun();
  } else if (sendCommand) {
    void sendCommand({ type: 'cancel' });
  }
}

/**
 * Opens the advisor session as soon as the user is signed in, so the agent greets them and asks
 * the first question without any click. Returns the start error (if any) and a retry.
 */
export function useAdvisorAutoStart(): {
  readonly startError: string | null;
  readonly restart: () => void;
} {
  const authStatus = useBonkoStore((s) => s.authStatus);
  const hasSession = useFoundingStore((s) => s.session !== null);
  const ensureAdvisorSession = useBonkoStore((s) => s.ensureAdvisorSession);
  const [startError, setStartError] = React.useState<string | null>(null);
  const attemptedRef = React.useRef(false);

  const start = React.useCallback(() => {
    attemptedRef.current = true;
    setStartError(null);
    ensureAdvisorSession().catch((err: unknown) => {
      setStartError(err instanceof Error ? err.message : String(err));
    });
  }, [ensureAdvisorSession]);

  React.useEffect(() => {
    if (authStatus !== 'authenticated') {
      attemptedRef.current = false;
      return;
    }
    if (!hasSession && !attemptedRef.current) {
      start();
    }
  }, [authStatus, hasSession, start]);

  const restart = React.useCallback(() => {
    setStartError(null);
    useBonkoStore
      .getState()
      .startDirectSession('auto')
      .catch((err: unknown) => {
        setStartError(err instanceof Error ? err.message : String(err));
      });
  }, []);

  return { startError, restart };
}

/**
 * Local object URLs for images the user attached, so the composer and the sent message can
 * show a thumbnail. Keyed by uploaded document id and by file name (sent turns only keep names).
 */
const imagePreviews = new Map<string, string>();

export function rememberImagePreview(file: File, documentId: string): void {
  if (!file.type.startsWith('image/') || typeof URL.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(file);
  imagePreviews.set(documentId, url);
  imagePreviews.set(`name:${file.name}`, url);
}

export function imagePreviewFor(idOrName: { readonly id?: string; readonly name?: string }): string | null {
  if (idOrName.id && imagePreviews.has(idOrName.id)) return imagePreviews.get(idOrName.id) ?? null;
  if (idOrName.name) return imagePreviews.get(`name:${idOrName.name}`) ?? null;
  return null;
}
