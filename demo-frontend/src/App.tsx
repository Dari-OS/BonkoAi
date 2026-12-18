import { useCallback, useRef, useState } from 'react'
import { CallColumn } from './components/CallColumn'
import { PathColumn } from './components/PathColumn'
import { sampleState } from './sampleState'
import type { SessionState } from './types'

export function App() {
  const [liveState, setLiveState] = useState<SessionState | null>(null)
  const [replay, setReplay] = useState(
    () => new URLSearchParams(window.location.search).get('replay') === '1',
  )
  const [connected, setConnected] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const sendRef = useRef<((nodeId: string) => Promise<void>) | null>(null)
  const replayRef = useRef(replay)
  replayRef.current = replay

  const registerSend = useCallback((send: ((nodeId: string) => Promise<void>) | null) => {
    sendRef.current = send
  }, [])

  const onState = useCallback((state: SessionState) => {
    if (replayRef.current) return
    setLiveState(state)
  }, [])

  const onConnected = useCallback((next: boolean) => {
    setConnected(next)
    if (!next) {
      sendRef.current = null
      setStatus(null)
    }
  }, [])

  const changeReplay = useCallback((next: boolean) => {
    replayRef.current = next
    sendRef.current = null
    setConnected(false)
    setStatus(null)
    setReplay(next)
  }, [])

  const sendBack = useCallback(async (nodeId: string) => {
    if (replayRef.current) {
      setStatus('Replay sample is on — back commands are paused.')
      return
    }
    const send = sendRef.current
    if (!send) {
      setStatus('Join the call to step back on the tree.')
      return
    }
    try {
      await send(nodeId)
      setStatus('Stepped back.')
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not send the back command.')
    }
  }, [])

  const displayState = replay ? sampleState : liveState
  const pathStatus =
    status ??
    (replay ? 'Showing the pitch sample.' : connected ? 'Live path from the call.' : null)

  return (
    <div className="app">
      <header className="masthead">
        <div className="brand">
          <div className="mark" aria-hidden="true">
            B
          </div>
          <div>
            <h1>Bonkoai</h1>
            <p className="subtitle">Voice guide for founding in Austria</p>
          </div>
        </div>
        <p className="disclaimer">
          Guidance only — not Steuerberatung. Bonkoai drafts a checklist; you file GISA, NeuFöG,
          Verf24 / FinanzOnline, and SVS yourself.
        </p>
      </header>

      <div className="workspace">
        <CallColumn
          key={replay ? 'replay' : 'live'}
          replay={replay}
          onReplay={changeReplay}
          onState={onState}
          onConnected={onConnected}
          sendBack={sendBack}
          registerSend={registerSend}
        />
        <PathColumn
          state={displayState}
          replay={replay}
          onReplay={changeReplay}
          onBack={(nodeId) => {
            void sendBack(nodeId)
          }}
          status={pathStatus}
        />
      </div>
    </div>
  )
}
