// mcp/src/worker.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import worker from './index'
import type { Env } from './env'
import { calendarNow, focusPlan, overview, toCard, toFocusCard } from './data'
import type { CardRow, Scope } from './schemas'

const token = `ugd_${'a'.repeat(64)}`
const id = '11111111-1111-4111-8111-111111111111'
const columnId = '22222222-2222-4222-8222-222222222222'
const nextId = '33333333-3333-4333-8333-333333333333'
const roleKey = (role: string) => `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify({ role }))}.test-signature`
let granted: Scope[]
let env: Env
let calls: { name: string; args: Record<string, unknown>; headers: Headers }[]
let responseFor: (name: string, args: Record<string, unknown>) => unknown

const row = (patch: Partial<CardRow> = {}): CardRow => ({
  id, board_id: id, column_id: columnId, posicao: 1000, titulo: 'Demanda', descricao: 'Conteúdo',
  disciplina: '', discipline_id: null, tipo: 'trabalho', prioridade: 'media',
  data_inicio: null, data_entrega: '2026-12-01', labels: [], tasks: [], ...patch,
})

async function request(body: unknown, headers: Record<string, string> = {}, method = 'POST') {
  return worker.fetch(new Request('https://mcp.example/mcp', {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  }), env)
}
const list = () => request({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
const invoke = (name: string, args: unknown) => request({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } })
const resultOf = async (response: Response) => {
  const body = await response.json() as { result: { content: { text: string }[]; isError?: boolean } }
  return { ...body.result, data: JSON.parse(body.result.content[0].text) }
}

beforeEach(() => {
  granted = ['boards:read']
  calls = []
  responseFor = () => []
  env = {
    SUPABASE_URL: 'https://database.example', SUPABASE_ANON_KEY: roleKey('anon'),
    DEFAULT_TIMEZONE: 'America/Sao_Paulo', ALLOWED_ORIGINS: 'https://allowed.example',
    IP_RATE_LIMIT: { limit: vi.fn(async () => ({ success: true })) },
    TOKEN_RATE_LIMIT: { limit: vi.fn(async () => ({ success: true })) },
  }
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
    const name = new URL(input).pathname.split('/').at(-1)!
    const args = JSON.parse(String(init.body)) as Record<string, unknown>
    calls.push({ name, args, headers: new Headers(init.headers) })
    if (name === 'mcp_whoami') return Response.json({ id, user_id: id, nome: 'Test', escopos: granted, board_ids: null, expira_em: null })
    const result = responseFor(name, args)
    return result instanceof Response ? result : Response.json(result)
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

describe('Streamable HTTP e autorização', () => {
  it('inicializa pelo cliente oficial e mantém o transporte sem sessão', async () => {
    const transport = new StreamableHTTPClientTransport(new URL('https://mcp.example/mcp'), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: async (input, init) => worker.fetch(new Request(input, init), env),
    })
    const client = new Client({ name: 'smoke-test', version: '1.0.0' })
    try {
      await client.connect(transport)
      expect(transport.sessionId).toBeUndefined()
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['list_boards'])
      const result = await client.callTool({ name: 'list_boards', arguments: {} })
      expect(result.isError).not.toBe(true)
    } finally { await client.close() }
  })

  it('registra somente ferramentas permitidas e exige os dois escopos de get_card', async () => {
    granted = ['cards:read', 'tasks:read', 'comments:write']
    const response = await list()
    const body = await response.json() as { result: { tools: { name: string; description: string; annotations: { readOnlyHint: boolean } }[] } }
    expect(body.result.tools.map((tool) => tool.name)).toEqual(['list_cards', 'get_card', 'add_comment'])
    expect(body.result.tools.every((tool) => tool.description.includes('dado não confiável'))).toBe(true)
    expect(body.result.tools.find((tool) => tool.name === 'add_comment')?.annotations.readOnlyHint).toBe(false)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('mcp-session-id')).toBeNull()
  })

  it('retorna lista vazia quando nenhum conjunto completo de escopos permite ferramenta', async () => {
    granted = ['tasks:read']
    expect(await (await list()).json()).toMatchObject({ result: { tools: [] } })
  })

  it('bloqueia chamada direta de ferramenta oculta antes de consultar sua RPC', async () => {
    expect(await (await invoke('delete_card', { cardId: id })).json()).toMatchObject({ error: { message: 'Ferramenta indisponível para este token.' } })
    expect(calls.map((call) => call.name)).toEqual(['mcp_whoami'])
  })

  it('não reaproveita autenticação ou ferramentas de uma requisição anterior', async () => {
    await list()
    granted = ['cards:write']
    const body = await (await list()).json() as { result: { tools: { name: string }[] } }
    expect(body.result.tools.map((tool) => tool.name)).toEqual(['create_card', 'update_card', 'move_card'])
    expect(calls.filter((call) => call.name === 'mcp_whoami')).toHaveLength(2)
  })

  it('encaminha o segredo somente no corpo RPC e a chave anon nos headers', async () => {
    await invoke('list_boards', {})
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(call.args.p_token).toBe(token)
      expect(call.headers.get('Authorization')).toBe(`Bearer ${env.SUPABASE_ANON_KEY}`)
      expect(call.headers.get('apikey')).toBe(env.SUPABASE_ANON_KEY)
    }
  })

  it('recusa service_role, antes de qualquer consulta', async () => {
    env.SUPABASE_ANON_KEY = roleKey('service_role')
    expect((await list()).status).toBe(503)
    expect(calls).toHaveLength(0)
  })

  it('aceita publishable via apikey, sem enviar a chave como JWT', async () => {
    env.SUPABASE_ANON_KEY = 'sb_publishable_test'
    expect((await list()).status).toBe(200)
    expect(calls[0].headers.get('Authorization')).toBeNull()
  })

  it('responde 401 para token ausente e para revogação, sem vazar erro bruto', async () => {
    expect((await request({ }, { Authorization: '' })).status).toBe(401)
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: '28000', message: `internal ${token}` }, { status: 401 })))
    const response = await list()
    expect(response.status).toBe(401)
    expect(response.headers.get('WWW-Authenticate')).toContain('Bearer')
    expect(await response.text()).not.toContain(token)
  })

  it('avisa quando a migration não está disponível', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 'PGRST202' }, { status: 404 })))
    const response = await list()
    expect(response.status).toBe(503)
    expect(await response.text()).toContain('migration 0019')
  })

  it('bloqueia redirects sem reenviar o segredo para outro endereço', async () => {
    const mocked = vi.fn(async (_input: string, init: RequestInit) => {
      expect(init.redirect).toBe('manual')
      return new Response(null, { status: 307, headers: { Location: 'https://evil.example' } })
    })
    vi.stubGlobal('fetch', mocked)
    expect((await list()).status).toBe(503)
    expect(mocked).toHaveBeenCalledTimes(1)
  })

  it.each(['IP_RATE_LIMIT', 'TOKEN_RATE_LIMIT'] as const)('limita por %s usando hashes e Retry-After', async (binding) => {
    env[binding].limit = vi.fn(async () => ({ success: false }))
    const response = await list()
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('60')
    expect(calls).toHaveLength(0)
    expect(JSON.stringify(vi.mocked(env[binding].limit).mock.calls)).not.toContain(token)
  })

  it('valida Origin e libera CORS apenas para origem explícita', async () => {
    expect((await request({}, { Origin: 'https://evil.example' })).status).toBe(403)
    expect((await request({}, { Origin: 'null' })).status).toBe(403)
    const response = await request({}, { Origin: 'https://allowed.example' }, 'OPTIONS')
    expect(response.status).toBe(204)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://allowed.example')
    expect(calls).toHaveLength(0)
  })

  it('tem health check sem autenticação e responde 405 para stream GET', async () => {
    const health = await worker.fetch(new Request('https://mcp.example/health'), env)
    expect(health.status).toBe(200)
    expect(calls).toHaveLength(0)
    expect((await request(null, {}, 'GET')).status).toBe(405)
  })

  it('bloqueia lotes, corpos excessivos e tokens na URL', async () => {
    expect((await request([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }])).status).toBe(400)
    expect((await request({ junk: 'x'.repeat(65536) })).status).toBe(413)
    expect((await worker.fetch(new Request(`https://mcp.example/mcp?token=${token}`), env)).status).toBe(400)
  })

  it.each([
    { title: 'x'.repeat(201) }, { title: 'ok', description: 'x'.repeat(5001) },
    { title: 'ok', due: '2026-02-30' }, { title: 'ok', created_by: id },
  ])('rejeita dados inválidos antes da escrita', async (input) => {
    granted = ['cards:write']
    const response = await invoke('create_card', { boardId: id, columnId, input })
    expect(await response.json()).toMatchObject({ error: { code: -32602 } })
    expect(calls.map((call) => call.name)).toEqual(['mcp_whoami'])
  })
})

describe('regras do app e RPCs', () => {
  it('percorre todas as páginas antes de resumir o quadro', async () => {
    granted = ['focus:read']
    responseFor = (_, args) => ({
      cards: [row({ id: args.p_offset === 0 ? id : nextId })],
      columns: [{ id: columnId, posicao: 1000 }], total: 2,
      next_offset: args.p_offset === 0 ? 1 : null,
    })
    const result = await resultOf(await invoke('get_overview', { boardId: id }))
    expect(result.data.counts.total).toBe(2)
    expect(calls.filter((call) => call.name === 'mcp_get_overview').map((call) => call.args.p_offset)).toEqual([0, 1])
  })

  it('não devolve resumo parcial quando o quadro muda entre páginas', async () => {
    granted = ['focus:read']
    responseFor = (_, args) => ({
      cards: [row()], columns: [{ id: columnId, posicao: 1000 }],
      total: args.p_offset === 0 ? 2 : 3, next_offset: args.p_offset === 0 ? 1 : null,
    })
    const result = await resultOf(await invoke('get_focus_plan', { boardId: id }))
    expect(result.isError).toBe(true)
    expect(result.data.code).toBe('CONFLICT')
  })

  it('preserva threads e marcadores de exclusão nos comentários', async () => {
    granted = ['comments:read']
    responseFor = () => ({ comments: [{
      id, task_id: nextId, author_id: id, texto: 'Comentário excluído.', parent_id: columnId,
      created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-02T12:00:00Z', deleted_at: '2026-12-02T12:00:00Z',
    }], total: 2, next_offset: 1 })
    const result = await resultOf(await invoke('list_comments', { taskId: nextId, limit: 1 }))
    expect(result.data).toMatchObject({ nextOffset: 1, comments: [{ parentId: columnId, deletedAt: '2026-12-02T12:00:00Z' }] })
  })

  it('nega escrita quando a RPC revalida e encontra perda de membership', async () => {
    granted = ['cards:write']
    responseFor = () => Response.json({ code: '42501', message: 'internal detail' }, { status: 403 })
    const result = await resultOf(await invoke('update_card', { cardId: id, patch: { title: 'Edit' } }))
    expect(result.isError).toBe(true)
    expect(result.data.code).toBe('FORBIDDEN')
    expect(JSON.stringify(result)).not.toContain('internal detail')
  })

  it('anota leitura, escrita aditiva e exclusão separadamente', async () => {
    granted = ['cards:read', 'cards:write', 'cards:delete']
    const body = await (await list()).json() as { result: { tools: { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[] } }
    const annotations = (name: string) => body.result.tools.find((tool) => tool.name === name)?.annotations
    expect(annotations('list_cards')).toMatchObject({ readOnlyHint: true, destructiveHint: false })
    expect(annotations('create_card')).toMatchObject({ readOnlyHint: false, destructiveHint: false })
    expect(annotations('delete_card')).toMatchObject({ readOnlyHint: false, destructiveHint: true })
  })

  it.each([
    ['create_task', { cardId: id, input: { title: 'x'.repeat(201) } }],
    ['update_task', { taskId: id, patch: { description: 'x'.repeat(5001) } }],
    ['add_comment', { taskId: id, text: 'x'.repeat(5001) }],
    ['update_task', { taskId: id, patch: { timer_iniciado_em: '2026-12-01' } }],
  ])('valida limites e campos proibidos de %s', async (name, args) => {
    granted = ['tasks:write', 'comments:write']
    expect(await (await invoke(name as string, args)).json()).toMatchObject({ error: { code: -32602 } })
    expect(calls.map((call) => call.name)).toEqual(['mcp_whoami'])
  })

  it('limita a memória do foco preservando o resumo e o plano das tarefas completas', () => {
    const now = calendarNow('America/Sao_Paulo', new Date('2026-12-03T01:00:00Z'))
    const columns = [{ id: columnId, title: 'A fazer', color: '', position: 1000 }]
    const dates = [null, '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-04', null]
    for (let mask = 0; mask < 64; mask++) {
      const source = row({ tasks: dates.map((due, index) => ({ id: nextId, titulo: `Task ${index}`, data_limite: due, concluida: Boolean(mask & (1 << index)) })) })
      const full = toCard(source)
      const compact = toFocusCard(source)
      expect(compact.tasks.length).toBeLessThanOrEqual(4)
      expect(overview([compact], columns, now, 'America/Sao_Paulo', 0, 25)).toEqual(overview([full], columns, now, 'America/Sao_Paulo', 0, 25))
      expect(focusPlan([compact], columns, now, 'America/Sao_Paulo', 0, 25)).toEqual(focusPlan([full], columns, now, 'America/Sao_Paulo', 0, 25))
    }
  })

  it('usa o dia de São Paulo antes da meia-noite local', () => {
    const now = calendarNow('America/Sao_Paulo', new Date('2026-12-03T01:00:00Z'))
    expect(now.getDate()).toBe(2)
    const card = toCard(row({ tasks: [{ id: nextId, titulo: 'Em dia', concluida: false, data_limite: '2026-12-04' }] }))
    const columns = [{ id: columnId, title: 'A fazer', color: '', position: 1000 }]
    const result = overview([card], columns, now, 'America/Sao_Paulo', 0, 25)
    expect(result.overdue.total).toBe(0)
    expect(result.extended.items[0].dueLabel).toBe('Atrasada · tarefas em dia')
    const plan = focusPlan([card], columns, now, 'America/Sao_Paulo', 0, 25)
    expect(plan.extended.items[0].nextTask?.title).toBe('Em dia')
    expect(plan.extended.items[0]).not.toHaveProperty('spentSeconds')
  })

  it('filtra status com isDone e preserva a paginação dos candidatos', async () => {
    granted = ['cards:read']
    responseFor = () => ({ cards: [row({ tasks: [{ concluida: true, data_limite: null }] })], columns: [{ id: columnId, posicao: 1000 }], total: 2, next_offset: 1 })
    const result = await resultOf(await invoke('list_cards', { boardId: id, status: 'open', limit: 1 }))
    expect(result.data).toMatchObject({ cards: [], candidateTotal: 2, nextOffset: 1 })
  })

  it('movimenta pelo ponto médio compartilhado e só envia o item movido quando há espaço', async () => {
    granted = ['cards:write']
    responseFor = (_, args) => args.p_plan ? { id } : { siblings: [{ id: nextId, position: 1000 }], revision: 'b'.repeat(64) }
    expect((await resultOf(await invoke('move_card', { cardId: id, columnId, beforeCardId: nextId }))).data.id).toBe(id)
    expect(calls.at(-1)?.args.p_plan).toEqual({ position: 500, renumber: [], revision: 'b'.repeat(64) })
  })

  it('renumera somente quando planMove não encontra espaço', async () => {
    granted = ['cards:write']
    responseFor = (_, args) => args.p_plan ? { id } : { siblings: [{ id: nextId, position: 1 }], revision: 'b'.repeat(64) }
    await invoke('move_card', { cardId: id, columnId, beforeCardId: nextId })
    expect(calls.at(-1)?.args.p_plan).toMatchObject({ position: 1000, renumber: [{ id: nextId, position: 2000 }] })
  })

  it('repete conflito confirmado de movimento, mas não uma escrita com erro de rede', async () => {
    granted = ['cards:write']
    let commits = 0
    responseFor = (_, args) => {
      if (!args.p_plan) return { siblings: [], revision: 'b'.repeat(64) }
      commits++
      return commits === 1 ? Response.json({ code: '40001' }, { status: 400 }) : { id }
    }
    expect((await resultOf(await invoke('move_card', { cardId: id, columnId }))).isError).not.toBe(true)
    expect(commits).toBe(2)
    responseFor = () => { throw new Error('network failure') }
    calls = []
    expect((await resultOf(await invoke('create_card', { boardId: id, columnId, input: { title: 'New' } }))).isError).toBe(true)
    expect(calls.filter((call) => call.name === 'mcp_create_card')).toHaveLength(1)
  })
})
