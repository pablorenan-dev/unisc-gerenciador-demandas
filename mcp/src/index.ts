// mcp/src/index.ts
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { type Env, isConfigured, MAX_REQUEST_BYTES, SERVER_NAME, SERVER_VERSION } from './env'
import { AppError, safeError } from './errors'
import { readBoundedBody, RpcClient } from './rpc'
import { identitySchema } from './schemas'
import { createServer, createTools } from './tools'

type RpcId = string | number | null

function rpcError(message: string, status: number, code = -32000, id: RpcId = null, headers?: HeadersInit) {
  return Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status, headers })
}

async function digest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function trustedOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get('Origin')
  if (origin === null) return null
  // Nunca aceita '*' ou 'null'. Clientes nativos não precisam enviar Origin.
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  if (origin === 'null' || !allowed.includes(origin) || !/^https?:\/\//.test(origin)) {
    throw new AppError('Origem não permitida.', 403, 'INVALID_ORIGIN')
  }
  try {
    if (new URL(origin).origin !== origin) throw new Error('Invalid origin')
  } catch {
    throw new AppError('Origem não permitida.', 403, 'INVALID_ORIGIN')
  }
  return origin
}

function responseHeaders(response: Response, origin: string | null): Response {
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', 'no-store')
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('Vary', 'Origin')
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Access-Control-Expose-Headers', 'Retry-After, WWW-Authenticate, MCP-Protocol-Version')
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname === '/health' && ['GET', 'HEAD'].includes(request.method)) {
    const ready = isConfigured(env)
    return new Response(request.method === 'HEAD' ? null : JSON.stringify({ name: SERVER_NAME, version: SERVER_VERSION, status: ready ? 'ok' : 'not_configured' }), {
      status: ready ? 200 : 503, headers: { 'Content-Type': 'application/json' },
    })
  }
  if (url.pathname !== '/mcp') return rpcError('Rota não encontrada.', 404)
  if (url.search) return rpcError('Use o token somente no cabeçalho Authorization. Esta rota não aceita parâmetros na URL.', 400)
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: {
      Allow: 'POST, OPTIONS', 'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version',
      'Access-Control-Max-Age': '600',
    } })
  }
  if (!['POST', 'GET', 'DELETE'].includes(request.method)) {
    return rpcError('Método não permitido. Use POST em /mcp.', 405, -32000, null, { Allow: 'POST, OPTIONS' })
  }
  if (!isConfigured(env)) throw new AppError('O Worker MCP não está configurado. Confira SUPABASE_URL, a chave anon e os bindings de rate limiting.', 503, 'NOT_CONFIGURED')

  // CF-Connecting-IP é definido pela borda Cloudflare. Sem ele (ambiente local),
  // todas as chamadas compartilham um limite; X-Forwarded-For não é confiável.
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local'
  if (!(await env.IP_RATE_LIMIT.limit({ key: `ip:${await digest(ip)}` })).success) {
    throw new AppError('Muitas solicitações deste endereço. Aguarde um minuto.', 429, 'RATE_LIMITED')
  }
  const match = /^Bearer (ugd_[0-9a-f]{64})$/i.exec(request.headers.get('Authorization') ?? '')
  if (!match || !/^ugd_[0-9a-f]{64}$/.test(match[1])) throw new AppError('Token inválido.', 401, 'INVALID_TOKEN')
  const token = match[1]
  if (!(await env.TOKEN_RATE_LIMIT.limit({ key: `token:${await digest(token)}` })).success) {
    throw new AppError('Muitas solicitações com este token. Aguarde um minuto.', 429, 'RATE_LIMITED')
  }

  // Nenhuma autenticação ou lista de ferramentas é guardada entre requisições.
  const rpc = new RpcClient(env, token, AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]))
  const identity = await rpc.call('mcp_whoami', {}, identitySchema)
  if (request.method !== 'POST') {
    return rpcError('Este servidor é sem estado e não mantém streams ou sessões. Use POST em /mcp.', 405, -32000, null, { Allow: 'POST, OPTIONS' })
  }
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return rpcError('Envie Content-Type: application/json.', 415)
  }
  const accept = request.headers.get('Accept') ?? ''
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
    return rpcError('O cabeçalho Accept deve incluir application/json e text/event-stream.', 406)
  }
  const length = Number(request.headers.get('Content-Length') ?? 0)
  if (length > MAX_REQUEST_BYTES) throw new AppError('A solicitação deve ter até 64 KiB.', 413, 'PAYLOAD_TOO_LARGE')
  let raw: unknown
  try {
    raw = JSON.parse(await readBoundedBody(request.body, MAX_REQUEST_BYTES))
  } catch (error) {
    if (error instanceof AppError) throw error
    return rpcError('JSON inválido.', 400, -32700)
  }
  const parsed = JSONRPCMessageSchema.safeParse(raw)
  if (!parsed.success) return rpcError('Envie uma única mensagem JSON-RPC 2.0 válida. Lotes não são aceitos.', 400, -32600)
  let message = parsed.data
  const tools = createTools(rpc, identity, env)
  if ('method' in message && message.method === 'tools/call') {
    const id = 'id' in message ? message.id : null
    if (id === null) return rpcError('tools/call exige um ID de requisição.', 400, -32600)
    const params = z.object({ name: z.string(), arguments: z.unknown().optional() }).safeParse(message.params)
    const definition = params.success ? tools.find((entry) => entry.name === params.data.name) : undefined
    if (!definition || !params.success) return rpcError('Ferramenta indisponível para este token.', 200, -32602, id)
    const input = definition.schema.safeParse(params.data.arguments ?? {})
    if (!input.success) return rpcError('Parâmetros inválidos. Confira IDs, datas, tamanhos e campos permitidos em tools/list.', 200, -32602, id)
    message = { ...message, params: { ...message.params, arguments: input.data } }
  }

  // Streamable HTTP com respostas JSON é parte do protocolo. Sem SSE persistente,
  // é possível liberar a instância após a resposta, sem memória compartilhada.
  const server = createServer(tools)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  try {
    await server.connect(transport)
    const response = await transport.handleRequest(request, { parsedBody: message })
    if (response.headers.get('Content-Type')?.includes('application/json')) {
      const body = await response.json() as { error?: { code: number; message: string }; id?: RpcId }
      if (body.error) {
        const messages: Record<number, string> = {
          [-32700]: 'JSON inválido.', [-32600]: 'Mensagem MCP inválida.',
          [-32601]: 'Método MCP indisponível.', [-32602]: 'Parâmetros MCP inválidos.', [-32603]: 'Não foi possível concluir a solicitação MCP.',
        }
        return rpcError(messages[body.error.code] ?? 'A solicitação MCP não pôde ser atendida.', response.status, body.error.code, body.id ?? null)
      }
      return Response.json(body, { status: response.status, headers: response.headers })
    }
    return response
  } finally {
    await server.close()
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let origin: string | null = null
    try {
      origin = trustedOrigin(request, env)
      return responseHeaders(await handle(request, env), origin)
    } catch (error) {
      const safe = safeError(error)
      const headers = new Headers()
      if (safe.status === 401) headers.set('WWW-Authenticate', 'Bearer realm="ugd-mcp", error="invalid_token"')
      if (safe.status === 429) headers.set('Retry-After', '60')
      return responseHeaders(rpcError(safe.message, safe.status, -32000, null, headers), origin)
    }
  },
}
