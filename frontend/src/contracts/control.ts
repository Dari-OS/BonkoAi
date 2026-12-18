import type {
  EinzelunternehmenFacts,
  WorkflowStepId,
} from '@/domain/einzelunternehmen/types';
import type {
  AppLocale,
  ClientWireEnvelope,
  ServerWireEnvelope,
} from './protocol';

export type ClientControlEvent =
  | ClientWireEnvelope<
      'mic.mute',
      {
        readonly muted: boolean;
        readonly reason: 'user_toggle' | 'hardware_lost' | 'privacy_pause';
      }
    >
  | ClientWireEnvelope<'mic.ptt_start', { readonly clientTurnId: string }>
  | ClientWireEnvelope<
      'mic.ptt_end',
      { readonly clientTurnId: string; readonly holdDurationMs: number }
    >
  | ClientWireEnvelope<
      'turn.interrupt',
      {
        readonly targetTurnId: string;
        readonly targetItemId?: string;
        readonly clientAudioPlaybackMs?: number;
        readonly trigger:
          | 'manual_button'
          | 'keyboard_shortcut'
          | 'text_submit'
          | 'ptt_start'
          | 'client_vad';
      }
    >
  | ClientWireEnvelope<
      'text.send',
      {
        readonly clientTempId: string;
        readonly text: string;
        readonly locale: AppLocale;
        readonly interruptActiveTurn: boolean;
        readonly attachedFrameSeq?: number;
      }
    >
  | ClientWireEnvelope<
      'video.state_changed',
      {
        readonly mode: 'off' | 'camera' | 'screen';
        readonly paused: boolean;
        readonly targetFps: 0 | 1 | 2;
        readonly width?: number;
        readonly height?: number;
        readonly reason:
          | 'user_action'
          | 'privacy_pause'
          | 'track_ended'
          | 'bandwidth_throttle';
      }
    >
  | ClientWireEnvelope<
      'workflow.fact_override',
      {
        readonly mutationId: string;
        readonly baseVersion: number;
        readonly changes: Partial<EinzelunternehmenFacts>;
        readonly lockFacts: boolean;
      }
    >
  | ClientWireEnvelope<
      'workflow.step_acknowledge',
      {
        readonly mutationId: string;
        readonly baseVersion: number;
        readonly stepId: WorkflowStepId;
        readonly targetStatus: 'active' | 'async_waiting' | 'completed';
        readonly referenceNumber?: string;
        readonly submittedAt?: string;
      }
    >
  | ClientWireEnvelope<
      'workflow.verify_document_intent',
      {
        readonly stepId: WorkflowStepId;
        readonly source: 'camera' | 'screen';
      }
    >
  | ClientWireEnvelope<'workflow.resync_request', { readonly lastKnownVersion: number }>
  | ClientWireEnvelope<
      'session.locale_changed',
      {
        readonly uiLocale: AppLocale;
        readonly syncVoiceLanguage: boolean;
      }
    >
  | ClientWireEnvelope<
      'session.heartbeat',
      { readonly lastReceivedSeq: number; readonly rttMs?: number }
    >
  | ClientWireEnvelope<'session.extend_timeout', { readonly requestedExtensionSec: number }>
  | ClientWireEnvelope<
      'session.end',
      { readonly reason: 'user_ended' | 'idle_timeout' | 'fatal_error' }
    >;

export type ServerControlEvent =
  | ServerWireEnvelope<'vad.speech_started', { readonly turnId: string }>
  | ServerWireEnvelope<
      'vad.speech_ended',
      { readonly turnId: string; readonly hasTranscript: boolean }
    >
  | ServerWireEnvelope<
      'agent.turn_state',
      {
        readonly turnId: string;
        readonly state: 'idle' | 'thinking' | 'speaking';
        readonly activeItemId?: string;
      }
    >
  | ServerWireEnvelope<
      'agent.video_attention',
      {
        readonly observing: boolean;
        readonly source: 'camera' | 'screen' | 'none';
        readonly lastProcessedFrameSeq?: number;
      }
    >
  | ServerWireEnvelope<
      'session.idle_warning',
      {
        readonly secondsRemaining: number;
        readonly expiresAt: string;
      }
    >
  | ServerWireEnvelope<
      'session.ended',
      {
        readonly reason:
          | 'idle_timeout'
          | 'max_duration'
          | 'server_shutdown'
          | 'user_ended';
      }
    >;
