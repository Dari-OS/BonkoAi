import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'dotenv'

// Re-read server-only credentials so a hackathon setup can be completed while running.
export function readLiveKitConfig(webRoot, env = process.env) {
  const sources = [env]
  for (const file of [
    path.join(webRoot, '.env.local'),
    path.join(webRoot, '.env'),
    path.join(webRoot, '../agent/.env.local'),
    path.join(webRoot, '../agent/.env'),
  ]) {
    try {
      sources.push(parse(fs.readFileSync(file)))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  const value = (key) => sources.map((source) => source[key]?.trim()).find(Boolean) || ''
  return {
    url: value('LIVEKIT_URL'),
    apiKey: value('LIVEKIT_API_KEY'),
    apiSecret: value('LIVEKIT_API_SECRET'),
  }
}
