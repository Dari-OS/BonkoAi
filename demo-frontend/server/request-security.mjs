const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const FRONTEND_PORTS = new Set(['5173', '5174', '4173'])

// The token service is a local development service, not a public token mint.
// Check both Host (DNS rebinding) and Origin / Fetch Metadata (browser CSRF).
export function inspectLocalRequest(req, serverPort) {
  let host
  try { host = new URL(`http://${req.headers.host || ''}`) } catch { return { allowed: false } }
  if (!LOOPBACK_HOSTS.has(host.hostname) || host.port !== String(serverPort)) return { allowed: false }
  const origin = req.headers.origin
  if (origin) {
    try {
      const parsed = new URL(origin)
      if (!['http:', 'https:'].includes(parsed.protocol) || !LOOPBACK_HOSTS.has(parsed.hostname)) return { allowed: false }
      if (!FRONTEND_PORTS.has(parsed.port) && parsed.port !== String(serverPort)) return { allowed: false }
      if (parsed.origin !== origin) return { allowed: false }
      return { allowed: true, origin }
    } catch { return { allowed: false } }
  }
  // Browsers include Fetch Metadata even for requests that omit Origin.
  if (req.headers['sec-fetch-site'] === 'cross-site') return { allowed: false }
  return { allowed: true }
}

export function setLocalCors(res, origin) {
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
}
