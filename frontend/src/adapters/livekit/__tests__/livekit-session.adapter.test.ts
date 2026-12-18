import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConnectionState,
  DisconnectReason,
  ParticipantKind,
  RoomEvent,
  Track,
  type LocalAudioTrack,
  type LocalVideoTrack,
  type Room,
} from 'livekit-client';
import { DATA_TOPICS, PROTOCOL_VERSION, type ClientControlEvent } from '@/contracts';
import { VideoFrameController } from '@/adapters/media/video-frame-controller';
import { LiveKitSessionAdapter } from '../livekit-session.adapter';
import { useFoundingStore } from '@/stores/foundingStore';

class FakeMediaTrack extends EventTarget {
  kind: 'audio' | 'video';
  id: string;
  contentHint = '';
  enabled = true;
  readyState: MediaStreamTrackState = 'live';
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });

  constructor(kind: 'audio' | 'video', id: string) {
    super();
    this.kind = kind;
    this.id = id;
  }
}

class FakeMediaStream {
  private readonly tracks: MediaStreamTrack[];

  constructor(tracks: MediaStreamTrack[]) {
    this.tracks = tracks;
  }

  getTracks(): MediaStreamTrack[] {
    return this.tracks;
  }
}

function makeFakeLocalTrack(
  kind: Track.Kind.Audio | Track.Kind.Video,
  id: string,
): (LocalAudioTrack | LocalVideoTrack) & {
  _mediaTrack: FakeMediaTrack;
  _senderParams: RTCRtpSendParameters;
} {
  const mediaTrack = new FakeMediaTrack(kind === Track.Kind.Audio ? 'audio' : 'video', id);
  const senderParams: RTCRtpSendParameters = {
    transactionId: `tx-${id}`,
    codecs: [],
    headerExtensions: [],
    rtcp: {},
    encodings: [{}],
  };

  const trackObj = {
    kind,
    sid: `sid-${id}`,
    isMuted: false,
    isStopped: false,
    mediaStreamTrack: mediaTrack as unknown as MediaStreamTrack,
    sender: {
      getParameters: vi.fn(() => senderParams),
      setParameters: vi.fn(async (next: RTCRtpSendParameters) => {
        Object.assign(senderParams, next);
      }),
    } as unknown as RTCRtpSender,
    mute: vi.fn(async () => {
      trackObj.isMuted = true;
      return trackObj;
    }),
    unmute: vi.fn(async () => {
      trackObj.isMuted = false;
      return trackObj;
    }),
    setDeviceId: vi.fn(async () => true),
    stop: vi.fn(() => {
      trackObj.isStopped = true;
      mediaTrack.stop();
    }),
    _mediaTrack: mediaTrack,
    _senderParams: senderParams,
  };

  return trackObj as unknown as (LocalAudioTrack | LocalVideoTrack) & {
    _mediaTrack: FakeMediaTrack;
    _senderParams: RTCRtpSendParameters;
  };
}

function createFakeRoom() {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  const rpcHandlers = new Map<string, (data: unknown) => Promise<string>>();
  const byteStreamWriter = {
    write: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  };

  const room = {
    name: 'bonko-room-1',
    state: ConnectionState.Disconnected,
    canPlaybackAudio: false,
    remoteParticipants: new Map([
      [
        'agent-bonko',
        {
          identity: 'agent-bonko',
          kind: ParticipantKind.AGENT,
        },
      ],
    ]),
    localParticipant: {
      publishTrack: vi.fn(async (_track: unknown, opts: { source?: Track.Source }) => ({
        source: opts?.source ?? Track.Source.Unknown,
        track: _track,
      })),
      unpublishTrack: vi.fn(async (track: { stop?: () => void }, stopOnUnpublish = true) => {
        if (stopOnUnpublish) {
          track.stop?.();
        }
        return undefined;
      }),
      publishData: vi.fn(
        async (_data: Uint8Array, _options: { reliable: boolean; topic: string }) => undefined,
      ),
      streamBytes: vi.fn(async () => byteStreamWriter),
      performRpc: vi.fn(async () => '{"ok":true}'),
    },
    connect: vi.fn(async () => {
      room.state = ConnectionState.Connected;
      room.emit(RoomEvent.Connected);
    }),
    disconnect: vi.fn(async () => {
      room.state = ConnectionState.Disconnected;
      room.emit(RoomEvent.Disconnected, DisconnectReason.CLIENT_INITIATED);
    }),
    startAudio: vi.fn(async () => {
      room.canPlaybackAudio = true;
      room.emit(RoomEvent.AudioPlaybackStatusChanged, true);
    }),
    switchActiveDevice: vi.fn(async () => true),
    registerRpcMethod: vi.fn((method: string, handler: (data: unknown) => Promise<string>) => {
      rpcHandlers.set(method, handler);
    }),
    unregisterRpcMethod: vi.fn((method: string) => {
      rpcHandlers.delete(method);
    }),
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      const set = handlers.get(event) ?? new Set();
      set.add(cb);
      handlers.set(event, set);
      return room;
    }),
    off: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      handlers.get(event)?.delete(cb);
      return room;
    }),
    emit: (event: string, ...args: unknown[]) => {
      for (const cb of [...(handlers.get(event) ?? [])]) {
        cb(...args);
      }
    },
    _rpcHandlers: rpcHandlers,
    _byteStreamWriter: byteStreamWriter,
  };

  return room;
}

describe('LiveKitSessionAdapter', () => {
  const originalMediaStream = globalThis.MediaStream;

  beforeEach(() => {
    globalThis.MediaStream = FakeMediaStream as unknown as typeof MediaStream;
  });

  afterEach(() => {
    globalThis.MediaStream = originalMediaStream;
  });

  it('receives the founding worker text streams and sends answer/back/document commands', async () => {
    const handlers = new Map<string, (reader: { readAll: () => Promise<string> }) => Promise<void>>();
    const sendText = vi.fn(async () => undefined);
    const fakeRoom = createFakeRoom();
    Object.assign(fakeRoom, {
      registerTextStreamHandler: (topic: string, handler: (reader: { readAll: () => Promise<string> }) => Promise<void>) => handlers.set(topic, handler),
      unregisterTextStreamHandler: (topic: string) => handlers.delete(topic),
    });
    Object.assign(fakeRoom.localParticipant, { sendText });
    const adapter = new LiveKitSessionAdapter({ roomFactory: () => fakeRoom as unknown as Room });
    await adapter.connect({ sessionId: 'live', wsUrl: 'ws://localhost:7880', token: 'test', roomName: 'founding', participantIdentity: 'founder' });
    const state = { session_id: 'live', done: false, facts: {}, current: { node_id: 'ask_activity', title: 'Activity', say: 'What will you do?', fact: 'activity', value_type: 'text', options: null }, nodes: [], dormant: [], documents: [] };
    await handlers.get('bonkoai.tree')!({ readAll: async () => JSON.stringify(state) });
    await handlers.get('bonkoai.status')!({ readAll: async () => 'Mazed session limit reached.' });
    expect(useFoundingStore.getState().session?.current?.fact).toBe('activity');
    expect(useFoundingStore.getState().status).toBe('Mazed session limit reached.');
    const send = useFoundingStore.getState().sendCommand!;
    for (const command of [{ type: 'answer', fact: 'activity', value: 'Web design' }, { type: 'back', node_id: 'ask_activity' }, { type: 'documents' }] as const) {
      await send(command);
      expect(sendText).toHaveBeenLastCalledWith(JSON.stringify(command), { topic: 'bonkoai.command' });
    }
    await adapter.disconnect();
    expect(useFoundingStore.getState().sendCommand).toBeNull();
    expect(handlers.size).toBe(0);
  });

  it('gates PTT on the actual track and serializes mute after microphone capture', async () => {
    const room = createFakeRoom();
    const track = makeFakeLocalTrack(Track.Kind.Audio, 'ptt') as LocalAudioTrack;
    const adapter = new LiveKitSessionAdapter({ roomFactory: () => room as unknown as Room, createAudioTrack: async () => track, initiallyEnableMic: () => false });
    await adapter.connect({ sessionId: 'live', wsUrl: 'ws://localhost', token: 'test', roomName: 'r', participantIdentity: 'p', enableMic: true });
    expect(room.localParticipant.publishTrack).not.toHaveBeenCalled();
    const event = { protocolVersion: PROTOCOL_VERSION, sessionId: 'live', commandId: 'ptt', clientSeq: 1, sentAtMs: 1 };
    await Promise.all([
      adapter.publishControl({ ...event, type: 'mic.ptt_start', payload: { clientTurnId: 't' } }),
      adapter.publishControl({ ...event, type: 'mic.ptt_end', payload: { clientTurnId: 't', holdDurationMs: 300 } }),
    ]);
    expect(room.localParticipant.publishTrack).toHaveBeenCalledTimes(1);
    expect(track.isMuted).toBe(true);
    await adapter.publishControl({ ...event, type: 'mic.ptt_start', payload: { clientTurnId: 't2' } });
    expect(track.isMuted).toBe(false);
    await adapter.disconnect();
  });

  it('stops a microphone captured after disconnect without publishing it', async () => {
    const room = createFakeRoom();
    const track = makeFakeLocalTrack(Track.Kind.Audio, 'late') as LocalAudioTrack;
    let resolveCapture!: (track: LocalAudioTrack) => void;
    const adapter = new LiveKitSessionAdapter({ roomFactory: () => room as unknown as Room, createAudioTrack: () => new Promise((resolve) => { resolveCapture = resolve; }) });
    await adapter.connect({ sessionId: 'live', wsUrl: 'ws://localhost', token: 'test', roomName: 'r', participantIdentity: 'p' });
    const enable = adapter.setMicEnabled(true);
    await Promise.resolve();
    await adapter.disconnect();
    resolveCapture(track);
    await enable;
    expect(track.stop).toHaveBeenCalled();
    expect(room.localParticipant.publishTrack).not.toHaveBeenCalled();
  });

  it('uses LiveKit active speakers for VAD and assistant playback state', async () => {
    const room = createFakeRoom();
    const adapter = new LiveKitSessionAdapter({ roomFactory: () => room as unknown as Room });
    const events: string[] = [];
    adapter.on('controlEvent', (event) => events.push(event.type === 'agent.turn_state' ? event.payload.state : event.type));
    await adapter.connect({ sessionId: 'live', wsUrl: 'ws://localhost', token: 'test', roomName: 'r', participantIdentity: 'p' });
    room.emit(RoomEvent.ActiveSpeakersChanged, [room.localParticipant]);
    room.emit(RoomEvent.ActiveSpeakersChanged, [...room.remoteParticipants.values()]);
    room.emit(RoomEvent.ActiveSpeakersChanged, []);
    expect(events).toEqual(['vad.speech_started', 'vad.speech_ended', 'speaking', 'idle']);
    await adapter.disconnect();
  });

  it('connects, unlocks autoplay, handles remote audio tracks, and disconnects cleanly', async () => {
    const fakeRoom = createFakeRoom();
    const adapter = new LiveKitSessionAdapter({
      roomFactory: () => fakeRoom as unknown as Room,
    });

    const events: string[] = [];
    const playbackStates: boolean[] = [];
    const remoteStreams: Array<MediaStream | null> = [];

    adapter.on('connected', () => events.push('connected'));
    adapter.on('disconnected', (e) => events.push(`disconnected:${e.reason}`));
    adapter.on('audioPlaybackChanged', (e) => playbackStates.push(e.canPlaybackAudio));
    adapter.on('remoteAudioTrackChanged', (e) => remoteStreams.push(e.stream));

    await adapter.connect({
      sessionId: 'sess-1',
      wsUrl: 'wss://rtc.example.at',
      token: 'jwt-1',
      roomName: 'bonko-room-1',
      participantIdentity: 'founder-1',
      iceServers: [{ urls: ['stun:stun.example.at:3478'] }],
    });

    expect(adapter.isConnected()).toBe(true);
    expect(adapter.canPlaybackAudio()).toBe(false);
    expect(playbackStates).toEqual([false]);

    const unlocked = await adapter.unlockAudioPlayback();
    expect(unlocked).toBe(true);
    expect(fakeRoom.startAudio).toHaveBeenCalledTimes(1);
    expect(playbackStates).toContain(true);

    const remoteTrack = {
      kind: Track.Kind.Audio,
      mediaStreamTrack: new FakeMediaTrack('audio', 'remote-a1') as unknown as MediaStreamTrack,
    };
    fakeRoom.emit(RoomEvent.TrackSubscribed, remoteTrack, {}, {});
    expect(adapter.getRemoteAudioStream()).not.toBeNull();
    expect(remoteStreams).toHaveLength(1);
    const ambience = {
      kind: Track.Kind.Audio,
      mediaStreamTrack: new FakeMediaTrack('audio', 'background') as unknown as MediaStreamTrack,
    };
    fakeRoom.emit(RoomEvent.TrackSubscribed, ambience, { trackName: 'background_audio' }, {});
    fakeRoom.emit(RoomEvent.TrackUnsubscribed, ambience, {}, {});
    expect(adapter.getRemoteAudioStream()?.getTracks()).toContain(remoteTrack.mediaStreamTrack);
    expect(remoteStreams).toHaveLength(1);

    const replacement = {
      kind: Track.Kind.Audio,
      mediaStreamTrack: new FakeMediaTrack('audio', 'remote-a2') as unknown as MediaStreamTrack,
    };
    fakeRoom.emit(RoomEvent.TrackSubscribed, replacement, {}, {});
    fakeRoom.emit(RoomEvent.TrackUnsubscribed, remoteTrack, {}, {});
    expect(adapter.getRemoteAudioStream()?.getTracks()).toContain(replacement.mediaStreamTrack);
    fakeRoom.emit(RoomEvent.TrackUnsubscribed, replacement, {}, {});
    expect(adapter.getRemoteAudioStream()).toBeNull();
    expect(remoteStreams[2]).toBeNull();

    await adapter.disconnect('user_ended');
    expect(adapter.isConnected()).toBe(false);
    expect(events).toEqual(['connected', 'disconnected:CLIENT_INITIATED']);
  });

  it('validates inbound DataReceived payloads via Zod and emits malformedWirePayload on invalid packets', async () => {
    const fakeRoom = createFakeRoom();
    const adapter = new LiveKitSessionAdapter({
      roomFactory: () => fakeRoom as unknown as Room,
    });

    const transcriptEvents: unknown[] = [];
    const workflowEvents: unknown[] = [];
    const controlEvents: unknown[] = [];
    const malformedPayloads: Array<{ topic: string }> = [];

    adapter.on('transcriptEvent', (e) => transcriptEvents.push(e));
    adapter.on('workflowEvent', (e) => workflowEvents.push(e));
    adapter.on('controlEvent', (e) => controlEvents.push(e));
    adapter.on('malformedWirePayload', (e) => malformedPayloads.push({ topic: e.topic }));

    await adapter.connect({
      sessionId: 'sess-1',
      wsUrl: 'wss://rtc.example.at',
      token: 'jwt-1',
      roomName: 'bonko-room-1',
      participantIdentity: 'founder-1',
    });

    const encoder = new TextEncoder();
    const base = {
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'evt-1',
      seq: 1,
      sentAtMs: 1775037600000,
    };

    fakeRoom.emit(
      RoomEvent.DataReceived,
      encoder.encode(
        JSON.stringify({
          ...base,
          type: 'transcript.snapshot',
          payload: { items: [], snapshotAtSeq: 1 },
        }),
      ),
      undefined,
      undefined,
      DATA_TOPICS.TRANSCRIPT,
    );

    fakeRoom.emit(
      RoomEvent.DataReceived,
      encoder.encode(
        JSON.stringify({
          ...base,
          eventId: 'evt-2',
          seq: 2,
          type: 'workflow.patch',
          payload: {
            baseVersion: 1,
            newVersion: 2,
            updatedAt: '2026-04-01T10:00:00.000Z',
            factChanges: { plansEmployees: true },
          },
        }),
      ),
      undefined,
      undefined,
      DATA_TOPICS.WORKFLOW,
    );

    fakeRoom.emit(
      RoomEvent.DataReceived,
      encoder.encode(
        JSON.stringify({
          ...base,
          eventId: 'evt-3',
          seq: 3,
          type: 'vad.speech_started',
          payload: { turnId: 't-1' },
        }),
      ),
      undefined,
      undefined,
      DATA_TOPICS.CONTROL_S2C,
    );

    // Invalid JSON on transcript topic
    fakeRoom.emit(
      RoomEvent.DataReceived,
      encoder.encode('{not-json'),
      undefined,
      undefined,
      DATA_TOPICS.TRANSCRIPT,
    );

    // Schema mismatch on control topic (negative seq)
    fakeRoom.emit(
      RoomEvent.DataReceived,
      encoder.encode(
        JSON.stringify({
          ...base,
          seq: -5,
          type: 'vad.speech_started',
          payload: { turnId: 't-1' },
        }),
      ),
      undefined,
      undefined,
      DATA_TOPICS.CONTROL_S2C,
    );

    // Schema mismatch on workflow topic (invalid protocolVersion)
    fakeRoom.emit(
      RoomEvent.DataReceived,
      encoder.encode(
        JSON.stringify({
          ...base,
          protocolVersion: '9.9',
          type: 'workflow.patch',
          payload: { baseVersion: 1, newVersion: 2, updatedAt: '2026-04-01T10:00:00.000Z' },
        }),
      ),
      undefined,
      undefined,
      DATA_TOPICS.WORKFLOW,
    );

    expect(transcriptEvents).toHaveLength(1);
    expect(workflowEvents).toHaveLength(1);
    expect(controlEvents).toHaveLength(1);
    expect(malformedPayloads).toEqual([
      { topic: DATA_TOPICS.TRANSCRIPT },
      { topic: DATA_TOPICS.CONTROL_S2C },
      { topic: DATA_TOPICS.WORKFLOW },
    ]);
  });

  it('enforces mutually exclusive camera vs screen share, Strategy A publish options, pause, and browser Stop sharing', async () => {
    const fakeRoom = createFakeRoom();
    const cameraTrack = makeFakeLocalTrack(Track.Kind.Video, 'cam-1');
    const screenTrack = makeFakeLocalTrack(Track.Kind.Video, 'screen-1');

    const videoController = new VideoFrameController({
      mediaDevices: {
        getUserMedia: vi.fn(),
        getDisplayMedia: vi.fn(),
      },
    });

    const adapter = new LiveKitSessionAdapter({
      roomFactory: () => fakeRoom as unknown as Room,
      videoController,
      createVideoTrack: vi.fn(async () => cameraTrack as unknown as LocalVideoTrack),
      createScreenTracks: vi.fn(async () => [screenTrack as unknown as LocalVideoTrack]),
    });

    const videoChanges: Array<{ source: string; endedByBrowser?: boolean; hasStream: boolean }> = [];
    adapter.on('localVideoTrackChanged', (evt) => {
      videoChanges.push({
        source: evt.source,
        endedByBrowser: evt.endedByBrowser,
        hasStream: evt.stream !== null,
      });
    });

    await adapter.connect({
      sessionId: 'sess-1',
      wsUrl: 'wss://rtc.example.at',
      token: 'jwt-1',
      roomName: 'bonko-room-1',
      participantIdentity: 'founder-1',
    });

    // Enable camera first
    await adapter.setCameraEnabled(true);
    expect(videoChanges[0]).toEqual({ source: 'camera', endedByBrowser: undefined, hasStream: true });

    // Enabling screen share unpublishes camera and publishes screen with Strategy A config
    await adapter.setScreenShareEnabled(true, { maxFps: 2, contentHint: 'text' });
    expect(fakeRoom.localParticipant.unpublishTrack).toHaveBeenCalledWith(cameraTrack, true);
    expect(screenTrack._mediaTrack.contentHint).toBe('text');
    expect(fakeRoom.localParticipant.publishTrack).toHaveBeenLastCalledWith(screenTrack, {
      source: Track.Source.ScreenShare,
      simulcast: false,
      degradationPreference: 'maintain-resolution',
      screenShareEncoding: {
        maxBitrate: 450_000,
        maxFramerate: 2,
      },
    });
    expect(screenTrack._senderParams.degradationPreference).toBe('maintain-resolution');
    expect(screenTrack._senderParams.encodings[0]?.maxBitrate).toBe(450_000);
    expect(screenTrack._senderParams.encodings[0]?.maxFramerate).toBe(2);

    // Pause and unpause vision without dropping permission grant
    await adapter.setVisionPaused(true);
    expect(adapter.isVisionPaused()).toBe(true);
    expect(screenTrack.mute).toHaveBeenCalledTimes(1);
    expect(screenTrack._mediaTrack.readyState).toBe('live');

    await adapter.setVisionPaused(false);
    expect(adapter.isVisionPaused()).toBe(false);
    expect(screenTrack.unmute).toHaveBeenCalledTimes(1);

    // Clicking browser's native "Stop sharing" triggers endedByBrowser: true
    screenTrack._mediaTrack.dispatchEvent(new Event('ended'));
    expect(videoChanges.at(-1)).toEqual({
      source: 'off',
      endedByBrowser: true,
      hasStream: false,
    });
    expect(adapter.getLocalVideoStream()).toBeNull();

    // Enabling screen then camera ensures camera stops screen share too
    const screenTrack2 = makeFakeLocalTrack(Track.Kind.Video, 'screen-2');
    const adapter2 = new LiveKitSessionAdapter({
      roomFactory: () => fakeRoom as unknown as Room,
      videoController,
      createVideoTrack: vi.fn(async () => makeFakeLocalTrack(Track.Kind.Video, 'cam-2') as unknown as LocalVideoTrack),
      createScreenTracks: vi.fn(async () => [screenTrack2 as unknown as LocalVideoTrack]),
    });
    await adapter2.connect({
      sessionId: 'sess-2',
      wsUrl: 'wss://rtc.example.at',
      token: 'jwt-2',
      roomName: 'bonko-room-1',
      participantIdentity: 'founder-1',
    });
    await adapter2.setScreenShareEnabled(true);
    await adapter2.setCameraEnabled(true);
    expect(fakeRoom.localParticipant.unpublishTrack).toHaveBeenCalledWith(screenTrack2, true);
  });

  it('publishes control events, streams frame bytes, handles RPC, and switches devices', async () => {
    const fakeRoom = createFakeRoom();
    const audioTrack = makeFakeLocalTrack(Track.Kind.Audio, 'mic-1');

    const adapter = new LiveKitSessionAdapter({
      roomFactory: () => fakeRoom as unknown as Room,
      createAudioTrack: vi.fn(async () => audioTrack as unknown as LocalAudioTrack),
    });

    await adapter.connect({
      sessionId: 'sess-1',
      wsUrl: 'wss://rtc.example.at',
      token: 'jwt-1',
      roomName: 'bonko-room-1',
      participantIdentity: 'founder-1',
      enableMic: true,
    });

    expect(adapter.getLocalAudioStream()).not.toBeNull();

    await adapter.setMicEnabled(false);
    expect(audioTrack.mute).toHaveBeenCalledTimes(1);

    const controlEvent: ClientControlEvent = {
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      commandId: 'cmd-1',
      clientSeq: 1,
      sentAtMs: 1775037600000,
      type: 'mic.mute',
      payload: { muted: true, reason: 'user_toggle' },
    };
    await adapter.publishControl(controlEvent);
    expect(fakeRoom.localParticipant.publishData).toHaveBeenCalledTimes(1);
    const [publishedBytes, publishOptions] = fakeRoom.localParticipant.publishData.mock.calls[0] as [
      Uint8Array,
      { reliable: boolean; topic: string },
    ];
    expect(ArrayBuffer.isView(publishedBytes)).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(publishedBytes))).toEqual(controlEvent);
    expect(publishOptions).toEqual({ reliable: true, topic: DATA_TOPICS.CONTROL_C2S });

    const frameBytes = new Uint8Array([1, 2, 3, 4]);
    await adapter.sendFrame(frameBytes, {
      frameSeq: 7,
      source: 'screen',
      width: 1280,
      height: 720,
      capturedAtMs: 1775037601000,
      mimeType: 'image/webp',
    });
    expect(fakeRoom.localParticipant.streamBytes).toHaveBeenCalledWith({
      topic: DATA_TOPICS.MEDIA_FALLBACK,
      mimeType: 'image/webp',
      name: 'frame-7.webp',
      totalSize: 4,
      attributes: {
        frameSeq: '7',
        source: 'screen',
        width: '1280',
        height: '720',
        capturedAtMs: '1775037601000',
      },
    });
    expect(fakeRoom._byteStreamWriter.write).toHaveBeenCalledWith(frameBytes);
    expect(fakeRoom._byteStreamWriter.close).toHaveBeenCalledTimes(1);

    const rpcReply = await adapter.invokeRpc('ping', '{"hello":1}', 9000);
    expect(rpcReply).toBe('{"ok":true}');
    expect(fakeRoom.localParticipant.performRpc).toHaveBeenCalledWith({
      destinationIdentity: 'agent-bonko',
      method: 'ping',
      payload: '{"hello":1}',
      responseTimeout: 9000,
    });

    const unregister = adapter.registerRpcHandler('client_action', async (payload) => `ack:${payload}`);
    const registeredFn = fakeRoom._rpcHandlers.get('client_action');
    expect(registeredFn).toBeDefined();
    expect(await registeredFn?.({ payload: 'done' })).toBe('ack:done');

    unregister();
    expect(fakeRoom.unregisterRpcMethod).toHaveBeenCalledWith('client_action');

    await adapter.switchDevice('audiooutput', 'speaker-2');
    expect(fakeRoom.switchActiveDevice).toHaveBeenCalledWith('audiooutput', 'speaker-2');
  });

  it('handles reconnect lifecycle, fatal disconnect mapping, and pre-connect RPC handler registration', async () => {
    const fakeRoom = createFakeRoom();
    const adapter = new LiveKitSessionAdapter({
      roomFactory: () => fakeRoom as unknown as Room,
    });

    const timeline: string[] = [];
    const errors: Array<{ code: string; retryable: boolean }> = [];
    adapter.on('reconnecting', (e) => timeline.push(`reconnecting:${e.attempt}`));
    adapter.on('reconnected', (e) => timeline.push(`reconnected:${e.roomName}`));
    adapter.on('disconnected', (e) => timeline.push(`disconnected:${e.reason}`));
    adapter.on('connectionError', (e) => errors.push({ code: e.code, retryable: e.retryable }));

    // Register RPC before connect()
    adapter.registerRpcHandler('sync_state', async () => 'synced');

    await adapter.connect({
      sessionId: 'sess-1',
      wsUrl: 'wss://rtc.example.at',
      token: 'jwt-1',
      roomName: 'bonko-room-1',
      participantIdentity: 'founder-1',
    });

    expect(fakeRoom._rpcHandlers.has('sync_state')).toBe(true);

    fakeRoom.emit(RoomEvent.Reconnecting);
    fakeRoom.emit(RoomEvent.Reconnecting);
    fakeRoom.emit(RoomEvent.Reconnected);
    expect(timeline).toEqual(['reconnecting:1', 'reconnecting:2', 'reconnected:bonko-room-1']);

    fakeRoom.emit(RoomEvent.Disconnected, DisconnectReason.ROOM_DELETED);
    expect(errors).toEqual([{ code: 'SESSION_EXPIRED', retryable: false }]);
    expect(timeline.at(-1)).toBe('disconnected:ROOM_DELETED');
  });

  it('emits SCREEN_SHARE_NOT_SUPPORTED when getDisplayMedia is missing and maps connect errors', async () => {
    const fakeRoom = createFakeRoom();
    const unsupportedVideoController = new VideoFrameController({
      mediaDevices: {
        getUserMedia: vi.fn(),
      } as unknown as Pick<MediaDevices, 'getUserMedia' | 'getDisplayMedia'>,
    });

    const adapter = new LiveKitSessionAdapter({
      roomFactory: () => fakeRoom as unknown as Room,
      videoController: unsupportedVideoController,
    });

    const emittedErrors: Array<{ code: string; retryable: boolean }> = [];
    adapter.on('connectionError', (err) => {
      emittedErrors.push({ code: err.code, retryable: err.retryable });
    });

    await adapter.connect({
      sessionId: 'sess-1',
      wsUrl: 'wss://rtc.example.at',
      token: 'jwt-1',
      roomName: 'bonko-room-1',
      participantIdentity: 'founder-1',
    });

    await expect(adapter.setScreenShareEnabled(true)).rejects.toThrow();
    expect(emittedErrors).toContainEqual({
      code: 'SCREEN_SHARE_NOT_SUPPORTED',
      retryable: false,
    });

    // Also verify Blob sendFrame path
    const frameBlob = new Blob([new Uint8Array([9, 8, 7])], { type: 'image/jpeg' });
    await adapter.sendFrame(frameBlob, {
      frameSeq: 8,
      source: 'camera',
      width: 640,
      height: 360,
      capturedAtMs: 1775037602000,
      mimeType: 'image/jpeg',
    });
    expect(fakeRoom.localParticipant.streamBytes).toHaveBeenLastCalledWith(
      expect.objectContaining({
        topic: DATA_TOPICS.MEDIA_FALLBACK,
        mimeType: 'image/jpeg',
        name: 'frame-8.jpg',
        totalSize: 3,
      }),
    );

    // Connect error cleanup
    const failingRoom = createFakeRoom();
    failingRoom.connect.mockRejectedValueOnce(new Error('Connection timed out'));
    const failingAdapter = new LiveKitSessionAdapter({
      roomFactory: () => failingRoom as unknown as Room,
    });
    const connectErrors: string[] = [];
    failingAdapter.on('connectionError', (err) => connectErrors.push(err.code));

    await expect(
      failingAdapter.connect({
        sessionId: 'sess-fail',
        wsUrl: 'wss://rtc.example.at',
        token: 'jwt-bad',
        roomName: 'bonko-room-1',
        participantIdentity: 'founder-1',
      }),
    ).rejects.toThrow('Connection timed out');
    expect(connectErrors).toEqual(['ROOM_CONNECTION_TIMEOUT']);
    expect(failingAdapter.isConnected()).toBe(false);
  });
});
