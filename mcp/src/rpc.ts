// mcp/src/rpc.ts
import { z } from 'zod'
import { type Env, MAX_RPC_BYTES } from './env'
import { AppError, databaseError } from './errors'

export async function readBoundedBody(body: ReadableStream<Uint8Array> | null, maximum: number): Promise<string> {
  if (!body) return ''
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const chunks: string[] = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maximum) {
        await reader.cancel()
        throw new AppError('O conteúdo ultrapassa o tamanho permitido.', 413, 'PAYLOAD_TOO_LARGE')
      }
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return chunks.join('')
  } finally {
    reader.releaseLock()
  }
}

export class RpcClient {
  readonly #env: Env
  readonly #token: string
  readonly #signal: AbortSignal

  constructor(env: Env, token: string, signal: AbortSignal) {
    this.#env = env
    this.#token = token
    this.#signal = signal
  }

  async call<S extends z.ZodType>(name: string, args: Record<string, unknown>, schema: S): Promise<z.output<S>> {
    if (!/^mcp_[a-z_]+$/.test(name)) throw new AppError('Operação indisponível.', 500, 'INTERNAL_ERROR')
    const key = this.#env.SUPABASE_ANON_KEY
    const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json', Accept: 'application/json' }
    // Publishable keys autenticam no gateway via apikey. JWTs anon também vão no Bearer.
    if (!key.startsWith('sb_publishable_')) headers.Authorization = `Bearer ${key}`
    let response: Response
    let raw: unknown
    try {
      response = await fetch(`${this.#env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${name}`, {
        method: 'POST', headers, body: JSON.stringify({ ...args, p_token: this.#token }),
        // 'manual' funciona também nos runtimes workerd que ainda não aceitam
        // 'error'. Nunca seguimos Location nem reenviamos token/headers.
        redirect: 'manual', signal: AbortSignal.any([this.#signal, AbortSignal.timeout(15_000)]),
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel()
        throw new Error('Redirect rejected')
      }
      raw = JSON.parse(await readBoundedBody(response.body, MAX_RPC_BYTES))
    } catch (error) {
      if (error instanceof AppError) {
        throw new AppError('A resposta do quadro é grande demais. Reduza o tamanho da página.', 502, 'RESPONSE_TOO_LARGE')
      }
      // Não há retry automático de rede: uma escrita pode já ter sido confirmada.
      throw new AppError('Não foi possível confirmar a resposta do banco. Em operações de escrita, confira o app antes de repetir.', 503, 'DATABASE_UNAVAILABLE')
    }
    if (!response.ok) {
      const error = z.object({ code: z.string().optional(), message: z.string().optional() }).safeParse(raw)
      throw databaseError(error.success ? error.data.code : undefined, response.status, error.success ? error.data.message : undefined)
    }
    const parsed = schema.safeParse(raw)
    if (!parsed.success) throw new AppError('O banco retornou dados incompatíveis. Confira a migration 0019.', 502, 'INVALID_DATABASE_RESPONSE')
    return parsed.data
  }
}
