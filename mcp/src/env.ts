// mcp/src/env.ts
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

export interface Env {
  SUPABASE_URL: string
  SUPABASE_ANON_KEY: string
  DEFAULT_TIMEZONE?: string
  ALLOWED_ORIGINS?: string
  IP_RATE_LIMIT: RateLimitBinding
  TOKEN_RATE_LIMIT: RateLimitBinding
}

export const SERVER_NAME = 'ugd-mcp'
export const SERVER_VERSION = '1.0.0'
export const MAX_REQUEST_BYTES = 64 * 1024
export const MAX_RPC_BYTES = 8 * 1024 * 1024

export function isAnonKey(key: string): boolean {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true
  try {
    const parts = key.split('.')
    if (parts.length !== 3) return false
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as { role?: unknown }
    return payload.role === 'anon'
  } catch {
    return false
  }
}

export function isConfigured(env: Env): boolean {
  try {
    const url = new URL(env.SUPABASE_URL)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return (url.protocol === 'https:' || (local && url.protocol === 'http:'))
      && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/'
      && isAnonKey(env.SUPABASE_ANON_KEY)
      && typeof env.IP_RATE_LIMIT?.limit === 'function'
      && typeof env.TOKEN_RATE_LIMIT?.limit === 'function'
  } catch {
    return false
  }
}
