import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readLiveKitConfig } from './config.mjs'

test('cloud credentials remain an atomic source and reload without process restart', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bonko-config-'))
  try {
    const web = path.join(root, 'demo-frontend')
    const agent = path.join(root, 'agent')
    fs.mkdirSync(web); fs.mkdirSync(agent)
    fs.writeFileSync(path.join(web, '.env.local'), 'LIVEKIT_URL=ws://127.0.0.1:7880\nLIVEKIT_API_KEY=dev\nLIVEKIT_API_SECRET=dev-secret\n')
    const cloud = path.join(agent, '.env.cloud.local')
    fs.writeFileSync(cloud, 'LIVEKIT_URL=wss://example.livekit.cloud\nLIVEKIT_API_KEY=cloud\n')
    assert.deepEqual(readLiveKitConfig(web, {}), {url:'wss://example.livekit.cloud',apiKey:'cloud',apiSecret:''})
    fs.appendFileSync(cloud, 'LIVEKIT_API_SECRET=cloud-secret\n')
    assert.equal(readLiveKitConfig(web, {}).apiSecret, 'cloud-secret')
    assert.deepEqual(readLiveKitConfig(web, { LIVEKIT_URL: 'ws://override' }), { url: 'ws://override', apiKey: '', apiSecret: '' })
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
