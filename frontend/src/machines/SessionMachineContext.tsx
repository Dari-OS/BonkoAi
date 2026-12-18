import type { ReactNode } from 'react';
import { createActorContext, useSelector } from '@xstate/react';
import type { ActorOptions, ActorRefFrom, SnapshotFrom } from 'xstate';
import type { ConnectionMachineContext, connectionMachine } from './connectionMachine';
import {
  sessionSystemMachine,
  type SessionSystemInput,
} from './sessionSystemMachine';
import type { TurnTakingContext, turnTakingMachine } from './turnTakingMachine';

export type SessionSystemActorRef = ActorRefFrom<typeof sessionSystemMachine>;
export type SessionSystemSnapshot = SnapshotFrom<typeof sessionSystemMachine>;
export type ConnectionActorRef = ActorRefFrom<typeof connectionMachine>;
export type ConnectionSnapshot = SnapshotFrom<typeof connectionMachine>;
export type TurnTakingActorRef = ActorRefFrom<typeof turnTakingMachine>;
export type TurnTakingSnapshot = SnapshotFrom<typeof turnTakingMachine>;

export const SessionMachineContext = createActorContext(sessionSystemMachine);

export interface SessionMachineProviderProps {
  readonly children: ReactNode;
  readonly input?: SessionSystemInput;
  readonly options?: ActorOptions<typeof sessionSystemMachine>;
  readonly logic?: typeof sessionSystemMachine;
}

export function SessionMachineProvider({
  children,
  input,
  options,
  logic,
}: SessionMachineProviderProps) {
  const mergedOptions: ActorOptions<typeof sessionSystemMachine> | undefined =
    input !== undefined ? { ...options, input } : options;

  return (
    <SessionMachineContext.Provider options={mergedOptions} logic={logic}>
      {children}
    </SessionMachineContext.Provider>
  );
}

export function useSessionActorRef(): SessionSystemActorRef {
  return SessionMachineContext.useActorRef();
}

export function useSessionSelector<T>(
  selector: (snapshot: SessionSystemSnapshot) => T,
  compare?: (a: T, b: T) => boolean,
): T {
  return SessionMachineContext.useSelector(selector, compare);
}

export function useConnectionActor(): ConnectionActorRef {
  const rootActor = SessionMachineContext.useActorRef();
  const child = SessionMachineContext.useSelector((snapshot) => snapshot.children.connection);
  const resolved = child ?? (rootActor.system.get('connection') as ConnectionActorRef | undefined);
  if (!resolved) {
    throw new Error('Connection actor is not registered in SessionMachineContext');
  }
  return resolved;
}

export function useTurnTakingActor(): TurnTakingActorRef {
  const rootActor = SessionMachineContext.useActorRef();
  const child = SessionMachineContext.useSelector((snapshot) => snapshot.children.turnTaking);
  const resolved = child ?? (rootActor.system.get('turnTaking') as TurnTakingActorRef | undefined);
  if (!resolved) {
    throw new Error('TurnTaking actor is not registered in SessionMachineContext');
  }
  return resolved;
}

export function useConnectionSelector<T>(
  selector: (snapshot: ConnectionSnapshot) => T,
  compare?: (a: T, b: T) => boolean,
): T {
  const connectionActor = useConnectionActor();
  return useSelector(connectionActor, selector, compare);
}

export function useTurnTakingSelector<T>(
  selector: (snapshot: TurnTakingSnapshot) => T,
  compare?: (a: T, b: T) => boolean,
): T {
  const turnTakingActor = useTurnTakingActor();
  return useSelector(turnTakingActor, selector, compare);
}

export type ConnectionTopLevelState =
  | 'disconnected'
  | 'requestingPermissions'
  | 'fetchingToken'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export function selectConnectionTopLevelState(
  snapshot: ConnectionSnapshot,
): ConnectionTopLevelState {
  if (snapshot.matches('connected')) return 'connected';
  if (snapshot.matches('reconnecting')) return 'reconnecting';
  if (snapshot.matches('connecting')) return 'connecting';
  if (snapshot.matches('fetchingToken')) return 'fetchingToken';
  if (snapshot.matches('requestingPermissions')) return 'requestingPermissions';
  if (snapshot.matches('error')) return 'error';
  return 'disconnected';
}

export function useConnectionStatus(): ConnectionTopLevelState {
  return useConnectionSelector(selectConnectionTopLevelState);
}

export type AudioPlaybackRegionState = 'audioUnlocked' | 'audioLocked' | 'unlocking' | null;

export function selectAudioPlaybackState(
  snapshot: ConnectionSnapshot,
): AudioPlaybackRegionState {
  if (!snapshot.matches('connected')) return null;
  if (snapshot.matches({ connected: { audioPlayback: 'audioLocked' } })) return 'audioLocked';
  if (snapshot.matches({ connected: { audioPlayback: 'unlocking' } })) return 'unlocking';
  return 'audioUnlocked';
}

export function useAudioPlaybackState(): AudioPlaybackRegionState {
  return useConnectionSelector(selectAudioPlaybackState);
}

export interface IdleWarningViewState {
  readonly isWarning: boolean;
  readonly isExtending: boolean;
  readonly secondsRemaining: number | null;
  readonly expiresAt: string | null;
  readonly extendError: string | null;
}

export function selectIdleWarningState(snapshot: ConnectionSnapshot): IdleWarningViewState {
  const isWarning = snapshot.matches({ connected: { activity: 'idleWarning' } });
  const isExtending = snapshot.matches({ connected: { activity: 'extending' } });
  return {
    isWarning,
    isExtending,
    secondsRemaining: snapshot.context.idleSecondsRemaining,
    expiresAt: snapshot.context.idleExpiresAt,
    extendError: snapshot.context.idleExtendError,
  };
}

function shallowEqualIdleWarning(a: IdleWarningViewState, b: IdleWarningViewState): boolean {
  return (
    a.isWarning === b.isWarning &&
    a.isExtending === b.isExtending &&
    a.secondsRemaining === b.secondsRemaining &&
    a.expiresAt === b.expiresAt &&
    a.extendError === b.extendError
  );
}

export function useIdleWarningState(): IdleWarningViewState {
  return useConnectionSelector(selectIdleWarningState, shallowEqualIdleWarning);
}

export type TurnTakingPhase =
  | 'disabled'
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'toolExecuting'
  | 'speaking'
  | 'interrupted';

export function selectTurnTakingPhase(snapshot: TurnTakingSnapshot): TurnTakingPhase {
  if (snapshot.matches({ thinking: 'toolExecuting' })) return 'toolExecuting';
  if (snapshot.matches('thinking')) return 'thinking';
  if (snapshot.matches('speaking')) return 'speaking';
  if (snapshot.matches('listening')) return 'listening';
  if (snapshot.matches('interrupted')) return 'interrupted';
  if (snapshot.matches('idle')) return 'idle';
  return 'disabled';
}

export function useTurnTakingState(): TurnTakingPhase {
  return useTurnTakingSelector(selectTurnTakingPhase);
}

export function useConnectionContext(): ConnectionMachineContext {
  return useConnectionSelector((snapshot) => snapshot.context);
}

export function useTurnTakingContext(): TurnTakingContext {
  return useTurnTakingSelector((snapshot) => snapshot.context);
}
