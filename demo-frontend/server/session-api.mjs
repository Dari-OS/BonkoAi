import { randomUUID } from 'node:crypto'

const sessions = new Map()
const STEP_IDS = ['id_austria_setup', 'neufog_neufoe2', 'activity_classification', 'qualification_proof', 'gewerbeanmeldung_gisa', 'svs_registration', 'finanzonline_databox_setup', 'finanzamt_verf24', 'uid_and_ezustellung', 'finanzamt_clarification', 'oegk_elda_employees', 'firmenbuch_eu']
const SESSION_TTL_MS = 60 * 60 * 1000

function initialWorkflow(now) {
  return {
    version: 1, updatedAt: now,
    facts: {
      rulesYear: 2026, businessStartDate: null, citizenshipGroup: 'unknown',
      idAustriaStatus: 'unknown', isFirstTimeFounder: null, useUspEgruendungBundle: null,
      activityDescription: null, tradeCategory: 'unknown', qualificationProof: 'unknown',
      expectedAnnualGrossRevenueEur: null, expectedAnnualProfitEur: null,
      isAlsoEmployedAsvg: null, vatRegime: 'unknown', hasEuCrossBorderServices: null,
      finanzamtRequestedClarification: null, plansEmployees: null, wantsFantasyName: null,
    },
    userLockedFacts: [],
    steps: Object.fromEntries(STEP_IDS.map(stepId => [stepId, {
      stepId,
      status: stepId === 'activity_classification' ? 'active' : ['finanzamt_clarification', 'oegk_elda_employees', 'firmenbuch_eu'].includes(stepId) ? 'optional_inactive' : 'action_required',
      updatedAt: now, updatedBy: 'system',
    }])),
    legalStatus: {
      canWork: 'not_yet', canIssueInvoices: 'not_yet',
      canWorkReasonKey: 'capabilities.work.notYetClassificationMissing',
      canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
      activeDeadlines: [], warningKeys: [],
    },
    activeStepId: 'activity_classification',
  }
}

async function readJson(req) {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk.toString()
    if (Buffer.byteLength(raw) > 65536) throw Object.assign(new Error('Request body too large'), { status: 413 })
  }
  try { return raw ? JSON.parse(raw) : {} }
  catch { throw Object.assign(new Error('Invalid JSON request body'), { status: 400 }) }
}

function apiError(sendJson, res, status, code, message) {
  sendJson(res, status, { error: { code, retryable: status >= 500, requestId: randomUUID(), diagnosticMessage: message } })
}

// Adapter for the real frontend's v1 session contract. Credentials stay server-side.
export async function handleSessionApi(req, res, pathname, { sendJson, mintToken }) {
  if (!pathname.startsWith('/api/v1/sessions')) return false
  if (req.method !== 'POST') {
    apiError(sendJson, res, 405, 'INVALID_REQUEST', 'Use POST for session operations.')
    return true
  }
  try {
    const body = await readJson(req)
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('Expected a JSON object'), { status: 400 })
    if (pathname === '/api/v1/sessions') {
      if (!['en', 'de-AT'].includes(body.locale) || !Array.isArray(body.requestedModalities) || body.requestedModalities.some(value => !['text', 'voice', 'camera', 'screen'].includes(value))) {
        throw Object.assign(new Error('locale and requestedModalities are required'), { status: 400 })
      }
      let session = body.resumeSessionId ? sessions.get(body.resumeSessionId) : undefined
      if (body.resumeSessionId && (!session || session.ended)) {
        apiError(sendJson, res, 404, 'SESSION_NOT_FOUND', 'Session not found. Start a new session.')
        return true
      }
      if (!session) {
        const sessionId = randomUUID()
        session = {
          sessionId, createdAt: new Date().toISOString(), locale: body.locale,
          roomName: `bonko-${sessionId}`, participantIdentity: `founder-${randomUUID()}`,
          expiresAt: Date.now() + SESSION_TTL_MS,
        }
      }
      const tokenData = await mintToken({ room: session.roomName, identity: session.participantIdentity, name: 'Founder' })
      sessions.set(session.sessionId, session)
      sendJson(res, 201, {
        protocolVersion: '1.0', sessionId: session.sessionId, createdAt: session.createdAt, locale: session.locale,
        transport: {
          provider: 'livekit', wsUrl: tokenData.url, roomName: session.roomName,
          participantIdentity: session.participantIdentity, token: tokenData.token,
          tokenExpiresAt: new Date(Date.now() + 2 * SESSION_TTL_MS).toISOString(),
        },
        timing: { idleWarningAfterSec: 240, idleTimeoutAfterSec: 300, maxDurationSec: 3600, heartbeatIntervalSec: 15 },
        capabilities: {
          voiceEnabled: true, cameraEnabled: true, screenShareEnabled: true,
          serverVadEnabled: true, bargeInEnabled: true, videoIngestionMode: 'webrtc_track', maxVideoFps: 2, maxFrameDimensionPx: 1280,
        },
        initialWorkflow: initialWorkflow(new Date().toISOString()), latestSeq: 0,
      })
      return true
    }
    const match = pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/(token|extend|end)$/)
    const session = match ? sessions.get(decodeURIComponent(match[1])) : undefined
    if (!session || session.ended) {
      apiError(sendJson, res, 404, 'SESSION_NOT_FOUND', 'Session not found.')
      return true
    }
    if (match[2] === 'end') {
      session.ended = true
      res.writeHead(204)
      res.end()
    } else if (Date.now() > session.expiresAt) {
      apiError(sendJson, res, 410, 'SESSION_EXPIRED', 'Session expired. Start a new session.')
    } else if (match[2] === 'token') {
      const tokenData = await mintToken({ room: session.roomName, identity: session.participantIdentity, name: 'Founder' })
      sendJson(res, 200, {
        protocolVersion: '1.0', sessionId: session.sessionId,
        token: tokenData.token, tokenExpiresAt: new Date(Date.now() + 2 * SESSION_TTL_MS).toISOString(),
        wsUrl: tokenData.url, requiresFullResync: true,
      })
    } else {
      if (!Number.isFinite(body.extendBySec) || body.extendBySec <= 0) throw Object.assign(new Error('extendBySec must be positive'), { status: 400 })
      session.expiresAt = Math.max(Date.now(), session.expiresAt) + Math.min(body.extendBySec, 3600) * 1000
      sendJson(res, 200, { sessionId: session.sessionId, newIdleTimeoutAt: new Date(Date.now() + Math.min(body.extendBySec, 3600) * 1000).toISOString() })
    }
  } catch (error) {
    const status = error.status || 500
    apiError(sendJson, res, status, status >= 500 ? 'INTERNAL_ERROR' : 'INVALID_REQUEST', error.message)
  }
  return true
}
