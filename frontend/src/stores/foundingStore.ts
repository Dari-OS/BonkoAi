import { create } from 'zustand';
import { z } from 'zod';

const nodeSchema = z.object({
  id: z.string(), title: z.string(), status: z.string(),
  fact: z.string().nullable().optional(), value: z.unknown().optional(),
});
export const FoundingSessionSchema = z.object({
  session_id: z.string(), done: z.boolean(), facts: z.record(z.string(), z.unknown()),
  current: z.object({
    node_id: z.string(), title: z.string(), say: z.string(),
    fact: z.string().nullable(), value_type: z.string().nullable(),
    options: z.array(z.object({ id: z.string(), label: z.string() })).nullable(),
    help: z.string().optional(), previous_value: z.unknown().optional(),
  }).nullable(),
  nodes: z.array(nodeSchema), dormant: z.array(nodeSchema),
  documents: z.array(z.object({ id: z.string(), title: z.string(), summary: z.string() })),
});
export type FoundingSession = z.infer<typeof FoundingSessionSchema>;
export type FoundingCommand = { type: 'answer'; fact: string; value: string } | { type: 'back'; node_id: string } | { type: 'documents' };
interface FoundingStore {
  session: FoundingSession | null;
  status: string | null;
  sendCommand: ((command: FoundingCommand) => Promise<void>) | null;
}
export const useFoundingStore = create<FoundingStore>(() => ({ session: null, status: null, sendCommand: null }));
