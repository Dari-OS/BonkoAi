import { create } from 'zustand';
import { z } from 'zod';

const nodeSchema = z.object({
  id: z.string(), title: z.string(), status: z.string(),
  fact: z.string().nullable().optional(), value: z.unknown().optional(),
});
export const FoundingSessionSchema = z.object({
  session_id: z.string(),
  engine: z.string().optional(),
  graph_id: z.string().optional(),
  done: z.boolean(),
  facts: z.record(z.string(), z.unknown()),
  company: z.record(z.string(), z.unknown()).optional(),
  active_phase: z.number().optional(),
  active_step_title: z.string().optional(),
  running: z.boolean().optional(),
  active_tool: z.string().nullable().optional(),
  last_answer: z.string().nullable().optional(),
  awaiting_auth: z.boolean().optional(),
  voice_review: z.object({ id: z.string().min(1), value: z.string() }).optional(),
  current: z
    .object({
      node_id: z.string(),
      title: z.string(),
      say: z.string(),
      fact: z.string().nullable(),
      value_type: z.string().nullable(),
      options: z.array(z.object({ id: z.string(), label: z.string() })).nullable(),
      help: z.string().optional(),
      previous_value: z.unknown().optional(),
      confirm: z.boolean().optional(),
      requested_documents: z.array(z.string()).optional(),
    })
    .nullable(),
  nodes: z.array(nodeSchema),
  dormant: z.array(nodeSchema),
  documents: z.array(z.object({ id: z.string(), title: z.string(), summary: z.string() })),
});
export type FoundingSession = z.infer<typeof FoundingSessionSchema>;
export type FoundingCommand =
  | { type: 'answer'; fact: string; value: string; review_id?: string }
  | { type: 'cancel_review'; review_id: string }
  | { type: 'back'; node_id: string }
  | { type: 'documents' }
  | { type: 'auth'; token: string; graph?: string; initial_prompt?: string; speak?: boolean }
  | { type: 'message'; text: string; documents?: string[]; approve?: boolean; speak?: boolean }
  | { type: 'start_graph'; graph?: string; initial_prompt?: string; speak?: boolean }
  | { type: 'cancel' };
export const EmailEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('draft'), draft_id: z.string(), to: z.string(), subject: z.string(), body: z.string() }),
  z.object({ type: z.literal('sent'), draft_id: z.string(), to: z.string() }),
]);
interface FoundingStore {
  email: z.infer<typeof EmailEvent> | null;
  session: FoundingSession | null;
  status: string | null;
  sendCommand: ((command: FoundingCommand) => Promise<void>) | null;
}
export const useFoundingStore = create<FoundingStore>(() => ({ email: null, session: null, status: null, sendCommand: null }));
