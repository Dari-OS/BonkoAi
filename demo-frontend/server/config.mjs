import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'dotenv'

// Re-read server-only credentials so a hackathon setup can be completed while running.
export function readLiveKitConfig(webRoot, env = process.env) {
  const keys = ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']
  const config = source => ({
    url: source.LIVEKIT_URL?.trim() || '',
    apiKey: source.LIVEKIT_API_KEY?.trim() || '',
    apiSecret: source.LIVEKIT_API_SECRET?.trim() || '',
  })
  // Treat each configuration as a unit. Partial overrides must fail closed rather
  // than combine a cloud URL with a development signing key (or vice versa).
  if (keys.some(key => env[key]?.trim())) return config(env)
  for (const file of [
    path.join(webRoot, '../agent/.env.cloud.local'),
    path.join(webRoot, '.env.local'),
    path.join(webRoot, '.env'),
    path.join(webRoot, '../agent/.env.local'),
    path.join(webRoot, '../agent/.env'),
  ]) {
    try {
      const source = parse(fs.readFileSync(file))
      if (keys.some(key => source[key]?.trim())) return config(source)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  return config({})
}
