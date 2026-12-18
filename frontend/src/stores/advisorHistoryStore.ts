import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import type { BonkoConversationTurn } from './bonkoStore';

export interface ArchivedConversation {
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly turns: readonly BonkoConversationTurn[];
}

interface AdvisorHistoryState {
  readonly conversations: readonly ArchivedConversation[];
  /** Id of the archived conversation being viewed, or null for the live one. */
  readonly viewingId: string | null;
  archive: (turns: readonly BonkoConversationTurn[], fallbackTitle: string) => void;
  view: (id: string | null) => void;
  remove: (id: string) => void;
}

const MAX_CONVERSATIONS = 30;

function safeStorage(): StateStorage {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Restricted contexts (private mode, sandboxed iframes).
  }
  const memory = new Map<string, string>();
  return {
    getItem: (k) => memory.get(k) ?? null,
    setItem: (k, v) => void memory.set(k, v),
    removeItem: (k) => void memory.delete(k),
  };
}

export function conversationTitle(
  turns: readonly BonkoConversationTurn[],
  fallback: string,
): string {
  const firstUser = turns.find((turn) => turn.role === 'user')?.text.trim();
  if (!firstUser) return fallback;
  const oneLine = firstUser.replace(/\s+/g, ' ');
  return oneLine.length > 60 ? `${oneLine.slice(0, 57)}…` : oneLine;
}

/** Past conversations with the advisor, kept in this browser so the user can look them up. */
export const useAdvisorHistoryStore = create<AdvisorHistoryState>()(
  persist(
    (set) => ({
      conversations: [],
      viewingId: null,
      archive: (turns, fallbackTitle) => {
        if (!turns.some((turn) => turn.role === 'user')) return;
        const entry: ArchivedConversation = {
          id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          title: conversationTitle(turns, fallbackTitle),
          createdAt: Date.now(),
          turns: [...turns],
        };
        set((state) => ({
          conversations: [entry, ...state.conversations].slice(0, MAX_CONVERSATIONS),
          viewingId: null,
        }));
      },
      view: (id) => set({ viewingId: id }),
      remove: (id) =>
        set((state) => ({
          conversations: state.conversations.filter((c) => c.id !== id),
          viewingId: state.viewingId === id ? null : state.viewingId,
        })),
    }),
    {
      name: 'bonko-advisor-history-v1',
      storage: createJSONStorage(safeStorage),
      partialize: (state) => ({ conversations: state.conversations }),
    },
  ),
);
