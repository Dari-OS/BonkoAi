import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'dotenv'

// Re-read server-only credentials so a hackathon setup can be completed while running.
export function readLiveKitConfig(webRoot, env = process.env) {
  const sources = [env]
  for (const file of [
    path.join(webRoot, '../agent/.env.cloud.local'),
    path.join(webRoot, '.env.local'),
    path.join(webRoot, '.env'),
    path.join(webRoot, '../agent/.env.local'),
    path.join(webRoot, '../agent/.env'),
  ]) {
    try {
      const source = parse(fs.readFileSync(file))
      if (file.endsWith('.env.cloud.local') && source.LIVEKIT_URL?.trim()) {
        // Never sign a cloud token with the local development secret.
        return {
          url: env.LIVEKIT_URL || source.LIVEKIT_URL.trim(),
          apiKey: env.LIVEKIT_API_KEY || source.LIVEKIT_API_KEY?.trim() || '',
          apiSecret: env.LIVEKIT_API_SECRET || source.LIVEKIT_API_SECRET?.trim() || '',
        }
      }
      sources.push(source)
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
