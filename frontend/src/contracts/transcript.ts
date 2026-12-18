import type { WorkflowStepId } from '@/domain/einzelunternehmen/types';
import type { ServerWireEnvelope } from './protocol';

export type SpeakerRole = 'user' | 'assistant' | 'system';
export type InputModality = 'text' | 'voice' | 'multimodal';

export type TranscriptItemStatus =
  | 'optimistic'
  | 'interim'
  | 'streaming'
  | 'final'
  | 'interrupted'
  | 'failed';

export type InterruptionReason =
  | 'user_barge_in'
  | 'manual_stop'
  | 'text_override'
  | 'connection_lost';

export type ToolCallStatus = 'running' | 'succeeded' | 'failed';

export type KnownAgentToolName =
  | 'update_workflow_facts'
  | 'update_workflow_step'
  | 'lookup_gisa_trade'
  | 'check_kleinunternehmer_rule'
  | 'analyze_shared_screen'
  | 'verify_authority_document'
  | (string & {});

export interface ToolCallBadge {
  readonly toolCallId: string;
  readonly toolName: KnownAgentToolName;
  readonly status: ToolCallStatus;
  readonly startedAtMs: number;
  readonly finishedAtMs?: number;
  readonly affectedStepIds?: readonly WorkflowStepId[];
  readonly summaryParams?: Readonly<Record<string, string | number>>;
  readonly undoMutationId?: string;
  readonly errorCode?: string;
}

export interface VisualAttachmentRef {
  readonly attachmentId: string;
  readonly source: 'camera' | 'screen' | 'document';
  readonly capturedAtMs: number;
  readonly frameSeq?: number;
  readonly width: number;
  readonly height: number;
  readonly thumbnailUrl?: string;
  readonly caption?: string;
}

export interface TranscriptItem {
  readonly itemId: string;
  readonly turnId: string;
  readonly clientTempId?: string;
  readonly seq: number;
  readonly revision: number;
  readonly timestampMs: number;
  readonly role: SpeakerRole;
  readonly modality: InputModality;
  readonly status: TranscriptItemStatus;
  readonly text: string;
  readonly interruptedAtChar?: number;
  readonly interruptedAtAudioMs?: number;
  readonly interruptionReason?: InterruptionReason;
  readonly toolCalls: readonly ToolCallBadge[];
  readonly attachments: readonly VisualAttachmentRef[];
  readonly sttConfidence?: number;
}

export interface TranscriptItemUpsertPayload {
  readonly itemId: string;
  readonly turnId: string;
  readonly clientTempId?: string;
  readonly revision: number;
  readonly timestampMs: number;
  readonly role: SpeakerRole;
  readonly modality: InputModality;
  readonly status: Exclude<TranscriptItemStatus, 'optimistic'>;
  readonly text: string;
  readonly sttConfidence?: number;
}

export interface TranscriptItemDeltaPayload {
  readonly itemId: string;
  readonly turnId: string;
  readonly revision: number;
  readonly offsetChar: number;
  readonly deltaText: string;
  readonly audioEndMs?: number;
}

export interface TranscriptItemInterruptedPayload {
  readonly itemId: string;
  readonly turnId: string;
  readonly revision: number;
  readonly interruptedAtChar: number;
  readonly interruptedAtAudioMs?: number;
  readonly reason: InterruptionReason;
  readonly truncatedText?: string;
}

export interface TranscriptToolCallUpsertPayload {
  readonly itemId: string;
  readonly turnId: string;
  readonly toolCall: ToolCallBadge;
}

export interface TranscriptAttachmentAddedPayload {
  readonly itemId: string;
  readonly turnId: string;
  readonly attachment: VisualAttachmentRef;
}

export interface TranscriptSnapshotPayload {
  readonly items: readonly TranscriptItem[];
  readonly snapshotAtSeq: number;
}

export type TranscriptWireEvent =
  | ServerWireEnvelope<'transcript.snapshot', TranscriptSnapshotPayload>
  | ServerWireEnvelope<'transcript.item.upsert', TranscriptItemUpsertPayload>
  | ServerWireEnvelope<'transcript.item.delta', TranscriptItemDeltaPayload>
  | ServerWireEnvelope<'transcript.item.interrupted', TranscriptItemInterruptedPayload>
  | ServerWireEnvelope<'transcript.tool_call.upsert', TranscriptToolCallUpsertPayload>
  | ServerWireEnvelope<'transcript.attachment.added', TranscriptAttachmentAddedPayload>;
