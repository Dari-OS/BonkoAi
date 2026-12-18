import { Readable } from 'node:stream'
import assert from 'node:assert/strict'
import test from 'node:test'
import { handleSessionApi } from './session-api.mjs'

function client(mintToken = async () => ({ url: 'ws://127.0.0.1:7880', token: 'test-token' })) {
  return async (path, body = {}, raw = false) => {
    const req = Readable.from([raw ? body : JSON.stringify(body)])
    req.method = 'POST'
    const res = { writeHead(status) { this.status = status }, end() {} }
    const handled = await handleSessionApi(req, res, path, {
      sendJson(target, status, payload) { target.status = status; target.body = payload }, mintToken,
    })
    return { ...res, handled }
  }
}

test('session lifecycle uses the same room and identity on token refresh', async () => {
  const calls = []
  const post = client(async options => { calls.push(options); return { url: 'ws://127.0.0.1:7880', token: 'test-token' } })
  const created = await post('/api/v1/sessions', { locale: 'en', requestedModalities: ['voice', 'camera'] })
  assert.equal(created.status, 201)
  const sessionId = created.body.sessionId
  assert.equal(created.body.transport.roomName, `bonko-${sessionId}`)
  assert.equal(created.body.initialWorkflow.facts.activityDescription, null)
  assert.equal(Object.keys(created.body.initialWorkflow.steps).length, 12)
  const refreshed = await post(`/api/v1/sessions/${sessionId}/token`, { reason: 'reconnect', resumeFromSeq: 0 })
  assert.equal(refreshed.status, 200)
  assert.deepEqual(calls[0], calls[1])
  assert.equal((await post(`/api/v1/sessions/${sessionId}/extend`, { extendBySec: 300 })).status, 200)
  assert.equal((await post(`/api/v1/sessions/${sessionId}/extend`, { extendBySec: -1 })).status, 400)
  assert.equal((await post(`/api/v1/sessions/${sessionId}/end`)).status, 204)
  assert.equal((await post(`/api/v1/sessions/${sessionId}/token`)).status, 404)
})

test('invalid input and missing credentials return structured API errors', async () => {
  const post = client()
  assert.equal((await post('/api/v1/sessions', '{', true)).body.error.code, 'INVALID_REQUEST')
  assert.equal((await post('/api/v1/sessions', { locale: 'bad', requestedModalities: [] })).status, 400)
  const unavailable = client(async () => { throw Object.assign(new Error('LiveKit configuration missing'), { status: 503 }) })
  const result = await unavailable('/api/v1/sessions', { locale: 'de-AT', requestedModalities: ['voice'] })
  assert.equal(result.status, 503)
  assert.equal(result.body.error.retryable, true)
  assert.equal(result.body.error.code, 'INTERNAL_ERROR')
})
