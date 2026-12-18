import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { config as loadEnv } from 'dotenv'
import { RoomAgentDispatch, RoomConfiguration } from '@livekit/protocol'
import { AccessToken } from 'livekit-server-sdk'
import { readLiveKitConfig } from './config.mjs'
import { handleSessionApi } from './session-api.mjs'
import { inspectLocalRequest, setLocalCors } from './request-security.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.resolve(__dirname, '..')

const startupEnv = {}
loadEnv({ path: path.join(webRoot, '.env.local'), processEnv: startupEnv, quiet: true })
loadEnv({ path: path.join(webRoot, '.env'), processEnv: startupEnv, quiet: true })

const PORT = Number(process.env.TOKEN_PORT || startupEnv.TOKEN_PORT || 8788)
const AGENT_NAME = process.env.LIVEKIT_AGENT_NAME || startupEnv.LIVEKIT_AGENT_NAME || 'bonkoai'


function sendJson(res, status, body) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function readQuery(req) {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`)
  return {
    pathname: url.pathname,
    room: (url.searchParams.get('room') || '').trim(),
    identity: (url.searchParams.get('identity') || '').trim(),
    name: (url.searchParams.get('name') || '').trim(),
  }
}

async function mintToken({ room, identity, name }) {
  const { apiKey, apiSecret, url: livekitUrl } = readLiveKitConfig(webRoot)

  if (!apiKey || !apiSecret || !livekitUrl) {
    const missing = [
      !livekitUrl && 'LIVEKIT_URL',
      !apiKey && 'LIVEKIT_API_KEY',
      !apiSecret && 'LIVEKIT_API_SECRET',
    ].filter(Boolean)
    const error = `Missing LiveKit env: ${missing.join(', ')}. Copy demo-frontend/.env.example to demo-frontend/.env.local.`
    const err = new Error(error)
    err.status = 503
    throw err
  }

  if (!room) {
    const err = new Error('Query param "room" is required.')
    err.status = 400
    throw err
  }
  if (!identity) {
    const err = new Error('Query param "identity" is required.')
    err.status = 400
    throw err
  }

  const at = new AccessToken(apiKey, apiSecret, {
    identity,
    name: name || identity,
    ttl: '2h',
  })
  at.addGrant({
    roomJoin: true,
    room,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  })
  at.roomConfig = new RoomConfiguration({
    agents: [new RoomAgentDispatch({ agentName: AGENT_NAME })],
  })

  const token = await at.toJwt()
  return { token, url: livekitUrl }
}

const server = http.createServer(async (req, res) => {
  try {
    const access = inspectLocalRequest(req, PORT)
    if (!access.allowed) {
      sendJson(res, 403, { error: 'Only the local Bonkoai frontend may access this service.' })
      return
    }
    setLocalCors(res, access.origin)
    const method = (req.method || 'GET').toUpperCase()

    if (method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const { pathname, room, identity, name } = readQuery(req)

    if (pathname === '/health' || pathname === '/api/health') {
      const { apiKey, apiSecret, url } = readLiveKitConfig(webRoot)
      sendJson(res, 200, {
        ok: true,
        agent: AGENT_NAME,
        configured: Boolean(
          url && apiKey && apiSecret,
        ),
      })
      return
    }

    if (await handleSessionApi(req, res, pathname, { sendJson, mintToken })) return

    if (pathname !== '/api/token' && pathname !== '/token') {
      sendJson(res, 404, { error: 'Not found' })
      return
    }

    if (method !== 'GET' && method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' })
      return
    }

    try {
      const body = await mintToken({ room, identity, name })
      sendJson(res, 200, body)
    } catch (err) {
      const status = typeof err?.status === 'number' ? err.status : 500
      const message = err instanceof Error ? err.message : 'Token mint failed'
      console.error('[token]', message)
      sendJson(res, status, { error: message })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected token server error'
    console.error('[token] fatal', message)
    if (!res.headersSent) {
      sendJson(res, 500, { error: message })
    } else {
      res.end()
    }
  }
})

server.listen(PORT, '127.0.0.1', () => {
  const { apiKey, apiSecret, url } = readLiveKitConfig(webRoot)
  const configured = Boolean(
    url && apiKey && apiSecret,
  )
  console.log(
    `[token] listening on http://127.0.0.1:${PORT} (agent=${AGENT_NAME}, configured=${configured})`,
  )
  if (!configured) {
    console.warn(
      '[token] LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET missing — server is up; /api/token will return 503 until .env.local is filled.',
    )
  }
})

server.on('error', (err) => {
  console.error('[token] failed to start:', err.message)
  process.exit(1)
})
