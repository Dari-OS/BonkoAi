import { useEffect, useState } from 'react'
import {
  ControlBar,
  GridLayout,
  LiveKitRoom,
  ParticipantTile,
  PreJoin,
  RoomAudioRenderer,
  useRoomContext,
  useTracks,
  type LocalUserChoices,
} from '@livekit/components-react'
import { Track, type Room } from 'livekit-client'
import { parseSessionState, slugPart } from '../format'
import { COMMAND_TOPIC, TREE_TOPIC, type BackCommand, type SessionState } from '../types'

interface Connection {
  url: string
  token: string
  audio: LocalUserChoices['audioEnabled'] | { deviceId: string }
  video: LocalUserChoices['videoEnabled'] | { deviceId: string }
}

interface CallColumnProps {
  onState: (state: SessionState) => void
  onConnected: (connected: boolean) => void
  sendBack: (nodeId: string) => Promise<void>
  registerSend: (send: ((nodeId: string) => Promise<void>) | null) => void
}

export function CallColumn({ onState, onConnected, registerSend }: CallColumnProps) {
  const [roomName, setRoomName] = useState('bonkoai')
  const [connection, setConnection] = useState<Connection | null>(null)
  const [joining, setJoining] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function join(choices: LocalUserChoices) {
    if (joining) return
    setJoining(true)
    setError(null)
    try {
      const identity = `${slugPart(choices.username, 'founder')}-${Math.random().toString(36).slice(2, 6)}`
      const room = slugPart(roomName, 'bonkoai')
      const endpoint = import.meta.env.VITE_TOKEN_ENDPOINT || '/api/token'
      const target = new URL(endpoint, window.location.origin)
      target.searchParams.set('room', room)
      target.searchParams.set('identity', identity)
      if (choices.username.trim()) target.searchParams.set('name', choices.username.trim())
      const response = await fetch(target.toString(), { method: 'POST' })
      const raw = await response.text()
      let body: { token?: string; url?: string; error?: string } = {}
      if (raw.trim()) {
        try {
          body = JSON.parse(raw) as { token?: string; url?: string; error?: string }
        } catch {
          throw new Error(
            `Token server returned non-JSON (HTTP ${response.status}). Use Replay sample, or set LIVEKIT_* in demo-frontend/.env.local.`,
          )
        }
      } else if (!response.ok) {
        throw new Error(
          response.status === 503 || response.status === 404
            ? 'LiveKit is not configured. Copy demo-frontend/.env.example to demo-frontend/.env.local, or use Replay sample.'
            : `Token server error (HTTP ${response.status}). Use Replay sample without joining.`,
        )
      }
      if (!response.ok || !body.token || !body.url) {
        throw new Error(
          body.error ||
            'LiveKit keys missing. Copy demo-frontend/.env.example to demo-frontend/.env.local, or use Replay sample on the path.',
        )
      }
      setConnection({
        url: body.url,
        token: body.token,
        audio: choices.audioEnabled ? { deviceId: choices.audioDeviceId } : false,
        video: choices.videoEnabled ? { deviceId: choices.videoDeviceId } : false,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join the room.')
    } finally {
      setJoining(false)
    }
  }

  if (!connection) {
    return (
      <div className="room-column">
        <div className="room-frame">
          <div className="join-card">
            <h2>Join the call</h2>
            <p className="join-lead">
              Microphone, camera, and screen share stay one click away so the assistant can hear you
              and see a form.
            </p>
            <label className="field">
              <span>Room</span>
              <input
                value={roomName}
                onChange={(event) => setRoomName(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <PreJoin
              joinLabel={joining ? 'Joining…' : 'Join the call'}
              persistUserChoices={false}
              onSubmit={(choices) => {
                void join(choices)
              }}
              defaults={{ username: 'Founder', audioEnabled: true, videoEnabled: true }}
            />
            {error ? <p className="join-error">{error}</p> : null}
            <p className="note">If the call cannot start, use Replay sample on the path.</p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="room-column">
      <div className="room-frame">
        <LiveKitRoom
          serverUrl={connection.url}
          token={connection.token}
          connect
          audio={connection.audio}
          video={connection.video}
          onConnected={() => onConnected(true)}
          onDisconnected={() => {
            onConnected(false)
            setConnection(null)
          }}
          onError={(err) => setError(err.message)}
          data-lk-theme="default"
        >
          <Stage />
          <RoomBridge onState={onState} registerSend={registerSend} />
        </LiveKitRoom>
      </div>
    </div>
  )
}

function Stage() {
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  )

  return (
    <div className="stage">
      <div className="stage-grid">
        <GridLayout tracks={tracks}>
          <ParticipantTile />
        </GridLayout>
      </div>
      <RoomAudioRenderer />
      <ControlBar
        variation="verbose"
        controls={{
          microphone: true,
          camera: true,
          screenShare: true,
          chat: false,
          leave: true,
          settings: false,
        }}
      />
    </div>
  )
}

function RoomBridge({
  onState,
  registerSend,
}: {
  onState: (state: SessionState) => void
  registerSend: (send: ((nodeId: string) => Promise<void>) | null) => void
}) {
  const room = useRoomContext()

  useEffect(() => {
    room.registerTextStreamHandler(TREE_TOPIC, async (reader) => {
      const state = parseSessionState(await reader.readAll())
      onState(state)
    })
    return () => {
      room.unregisterTextStreamHandler(TREE_TOPIC)
    }
  }, [room, onState])

  useEffect(() => {
    registerSend((nodeId: string) => sendBack(room, nodeId))
    return () => registerSend(null)
  }, [room, registerSend])

  return null
}

async function sendBack(room: Room, nodeId: string) {
  const command: BackCommand = { type: 'back', node_id: nodeId }
  await room.localParticipant.sendText(JSON.stringify(command), { topic: COMMAND_TOPIC })
}
