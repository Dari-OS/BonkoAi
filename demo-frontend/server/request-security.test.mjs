import assert from 'node:assert/strict'
import test from 'node:test'
import { inspectLocalRequest, setLocalCors } from './request-security.mjs'

const check = headers => inspectLocalRequest({ headers: { host: '127.0.0.1:8788', ...headers } }, 8788)
test('permits local frontend origins and CLI requests without exposing wildcard CORS', () => {
  for (const origin of ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:4173']) {
    assert.deepEqual(check({ origin }), { allowed: true, origin })
  }
  assert.equal(check({}).allowed, true)
  const headers = {}
  setLocalCors({ setHeader(key, value) { headers[key] = value } }, 'http://127.0.0.1:5173')
  assert.equal(headers['Access-Control-Allow-Origin'], 'http://127.0.0.1:5173')
})
test('rejects hostile origins, null origins, DNS rebinding and cross-site no-cors requests', () => {
  for (const origin of ['https://evil.example', 'null', 'http://localhost.evil.example:5173', 'http://127.0.0.1:9000', 'http://127.0.0.1:5173/']) {
    assert.equal(check({ origin }).allowed, false, origin)
  }
  assert.equal(check({ host: 'evil.example:8788' }).allowed, false)
  assert.equal(check({ host: '127.0.0.1:9000' }).allowed, false)
  assert.equal(check({ 'sec-fetch-site': 'cross-site' }).allowed, false)
})
