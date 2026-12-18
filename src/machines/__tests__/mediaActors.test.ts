import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor, toPromise, waitFor } from 'xstate';
import { PROTOCOL_VERSION } from '@/contracts';
import { SessionApiError, type RealtimeSessionAdapter, type SessionApiClient } from '@/adapters/interfaces';
import {
  connectTransportActor,
  extendSessionActor,
  fetchSessionTokenActor,
  mapApiErrorToConnectionCode,
  normalizeConnectionError,
  requestPermissionsActor,
  unlockAudioActor,
} from '../actors/mediaActors';

describe('mediaActors and error normalization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes DOMException, SessionApiError, and network error messages accurately', () => {
    expect(
      normalizeConnectionError(new DOMException('Blocked by system policy', 'NotAllowedError')).code,
    ).toBe('PERMISSION_BLOCKED_BY_SYSTEM');
    expect(
      normalizeConnectionError(new DOMException('User denied', 'NotAllowedError')).code,
    ).toBe('PERMISSION_DENIED');
    expect(
      normalizeConnectionError(new DOMException('No mic', 'NotFoundError')).code,
    ).toBe('DEVICE_NOT_FOUND');
    expect(
      normalizeConnectionError(new DOMException('Busy', 'NotReadableError')).code,
    ).toBe('DEVICE_IN_USE');
    expect(
      normalizeConnectionError(new DOMException('Closed', 'AbortError')).code,
    ).toBe('PERMISSION_DISMISSED');

    expect(
      normalizeConnectionError(
        new SessionApiError({ code: 'RATE_LIMITED', retryable: true, message: '429' }),
      ),
    ).toMatchObject({ code: 'TOKEN_FETCH_FAILED', retryable: true, apiErrorCode: 'RATE_LIMITED' });

    expect(
      normalizeConnectionError(
        new SessionApiError({ code: 'UNAUTHORIZED', retryable: false, message: '401' }),
      ),
    ).toMatchObject({ code: 'TOKEN_FETCH_FAILED', retryable: false, apiErrorCode: 'UNAUTHORIZED' });

    expect(mapApiErrorToConnectionCode('TOKEN_EXPIRED')).toEqual({
      code: 'TOKEN_EXPIRED',
      retryable: true,
    });
    expect(mapApiErrorToConnectionCode('SESSION_NOT_FOUND')).toEqual({
      code: 'SESSION_EXPIRED',
      retryable: false,
    });

    expect(normalizeConnectionError(new Error('Network offline')).code).toBe('NETWORK_OFFLINE');
    expect(normalizeConnectionError(new Error('Room timed out')).code).toBe(
      'ROOM_CONNECTION_TIMEOUT',
    );
  });

  it('requestPermissionsActor probes navigator.mediaDevices, handles OverconstrainedError fallback, and stops probe tracks', async () => {
    const stopTrack = vi.fn();
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('Constraint mismatch', 'OverconstrainedError'))
      .mockResolvedValueOnce({
        getTracks: () => [{ stop: stopTrack }],
      } as unknown as MediaStream);

    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const actor = createActor(requestPermissionsActor, {
      input: {
        requestedModalities: ['text', 'voice', 'camera'],
        micDeviceId: 'missing-mic',
      },
    });
    actor.start();

    const snap = await waitFor(actor, (s) => s.status === 'done');
    expect(snap.output).toEqual({ audioGranted: true, videoGranted: true });
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it('connectTransportActor disconnects cleanly if aborted mid-connect', async () => {
    let resolveConnect!: () => void;
    const disconnect = vi.fn(async () => {});
    const adapter = {
      connect: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveConnect = resolve;
          }),
      ),
      disconnect,
      canPlaybackAudio: () => true,
    } as unknown as RealtimeSessionAdapter;

    const actor = createActor(connectTransportActor, {
      input: {
        adapter,
        params: {
          sessionId: 's-1',
          wsUrl: 'wss://rtc.example.at',
          token: 't-1',
          roomName: 'room-1',
          participantIdentity: 'u-1',
        },
      },
    });
    actor.start();
    actor.stop();
    resolveConnect();
    await Promise.resolve();

    expect(disconnect).toHaveBeenCalledWith('aborted');
  });

  it('fetchSessionTokenActor throws MachineActorError when apiClient is missing', async () => {
    const actor = createActor(fetchSessionTokenActor, {
      input: {
        mode: 'create',
        request: {
          locale: 'de-AT',
          clientVersion: '0.1.0',
          requestedModalities: ['text'],
        },
      },
    });
    actor.start();

    await expect(toPromise(actor)).rejects.toMatchObject({
      name: 'MachineActorError',
      code: 'TOKEN_FETCH_FAILED',
      retryable: false,
    });
    expect(actor.getSnapshot().status).toBe('error');
  });

  it('unlockAudioActor and extendSessionActor coordinate adapter and REST client safely', async () => {
    const resumeAudioContext = vi.fn(async () => {});
    const adapter = {
      unlockAudioPlayback: vi.fn(async () => true),
      isConnected: () => true,
      publishControl: vi.fn(async () => {
        throw new Error('non-fatal control error');
      }),
    } as unknown as RealtimeSessionAdapter;

    const unlockActor = createActor(unlockAudioActor, {
      input: { adapter, resumeAudioContext },
    });
    unlockActor.start();
    const unlockSnap = await waitFor(unlockActor, (s) => s.status === 'done');
    expect(unlockSnap.output).toBe(true);
    expect(resumeAudioContext).toHaveBeenCalledTimes(1);

    const apiClient = {
      extendSession: vi.fn(async () => ({
        sessionId: 's-1',
        newIdleTimeoutAt: '2026-05-01T10:30:00.000Z',
      })),
    } as unknown as SessionApiClient;

    const extendActor = createActor(extendSessionActor, {
      input: {
        apiClient,
        adapter,
        sessionId: 's-1',
        extendBySec: 300,
        commandId: 'cmd-1',
        clientSeq: 7,
      },
    });
    extendActor.start();
    const extendSnap = await waitFor(extendActor, (s) => s.status === 'done');
    expect(extendSnap.output).toEqual({
      sessionId: 's-1',
      newIdleTimeoutAt: '2026-05-01T10:30:00.000Z',
    });
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        protocolVersion: PROTOCOL_VERSION,
        type: 'session.extend_timeout',
        payload: { requestedExtensionSec: 300 },
      }),
    );
  });
});
