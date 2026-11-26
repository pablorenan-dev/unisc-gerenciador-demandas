import { createClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { createSupabaseApi } from './api'
import { commentThreads } from './taskComments'
import type { TaskComment } from './types'

const comment = (id: string) => ({ id, task_id: 'task-1', author_id: 'user-1', texto: 'Atualização', created_at: '2026-11-26T12:00:00.000Z' })
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const client = createClient('https://example.supabase.co', 'test-key', {
    global: { fetch }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  return { fetch, api: createSupabaseApi(client, 'user-1') }
}

describe('persistência dos comentários de tarefas', () => {
  it('carrega todo o histórico em páginas, em ordem cronológica e apenas da tarefa pedida', async () => {
    const { api, fetch } = setup()
    fetch.mockResolvedValueOnce(response(Array.from({ length: 500 }, (_, i) => comment(String(i)))))
      .mockResolvedValueOnce(response([comment('500')]))
    const data = await api.listTaskComments('task-1')
    expect(data?.comments).toHaveLength(501)
    expect(data?.threadsReady).toBe(true)
    expect(data?.comments[500]).toMatchObject({ id: '500', taskId: 'task-1', authorId: 'user-1', text: 'Atualização', createdAt: '2026-11-26T12:00:00.000Z' })
    const urls = fetch.mock.calls.map(([url]) => new URL(String(url)))
    expect(urls[0].pathname).toBe('/rest/v1/task_comments')
    expect(urls.every((url) => url.searchParams.get('task_id') === 'eq.task-1')).toBe(true)
    expect(urls[0].searchParams.get('order')).toBe('created_at.desc,id.desc')
    expect(urls[1].searchParams.get('offset')).toBe('500')
  })

  it('distingue migration ausente de uma falha de permissão', async () => {
    const { api, fetch } = setup()
    fetch.mockResolvedValueOnce(response({ code: 'PGRST205', message: 'missing table' }, 404))
      .mockResolvedValueOnce(response({ code: 'PGRST205', message: 'missing table' }, 404))
      .mockResolvedValueOnce(response({ code: '42501', message: 'permission denied' }, 403))
    await expect(api.listTaskComments('task-1')).resolves.toBeNull()
    await expect(api.listTaskComments('task-1')).rejects.toThrow('permission denied')
  })

  it('insere um comentário sem regravar a tarefa, deixando autor e horário para o banco', async () => {
    const { api, fetch } = setup()
    fetch.mockResolvedValueOnce(response(comment('comment-1'), 201))
    await expect(api.createTaskComment('task-1', '  Atualização  ')).resolves.toMatchObject({ id: 'comment-1', text: 'Atualização' })
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]
    expect(new URL(String(url)).pathname).toBe('/rest/v1/task_comments')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(init?.body as string)).toEqual({ task_id: 'task-1', texto: 'Atualização' })
  })

  it('rejeita comentários vazios ou acima do limite antes de enviar', async () => {
    const { api, fetch } = setup()
    await expect(api.createTaskComment('task-1', ' \n ')).rejects.toThrow()
    await expect(api.createTaskComment('task-1', 'x'.repeat(5001))).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('mantém leitura e criação de comentários se somente a migration de threads estiver ausente', async () => {
    const { api, fetch } = setup()
    fetch.mockResolvedValueOnce(response({ code: '42703', message: 'missing parent_id' }, 400))
      .mockResolvedValueOnce(response([comment('old')]))
      .mockResolvedValueOnce(response(comment('new'), 201))
    await expect(api.listTaskComments('task-1')).resolves.toMatchObject({ threadsReady: false, comments: [{ id: 'old', parentId: null, deletedAt: null }] })
    await api.createTaskComment('task-1', 'Novo comentário')
    expect(new URL(String(fetch.mock.calls[2][0])).searchParams.get('select')).not.toContain('parent_id')
    await expect(api.createTaskComment('task-1', 'Resposta', 'old')).rejects.toThrow('respostas ainda não estão disponíveis')
  })

  it('envia o vínculo da resposta, edita somente o texto e exclui sem apagar a thread', async () => {
    const { api, fetch } = setup()
    fetch.mockResolvedValueOnce(response({ ...comment('reply'), parent_id: 'parent' }, 201))
      .mockResolvedValueOnce(response({ ...comment('reply'), texto: 'Editado', updated_at: '2026-11-26T13:00:00Z' }))
      .mockResolvedValueOnce(response({ ...comment('reply'), texto: 'Comentário excluído.', deleted_at: '2026-11-26T14:00:00Z' }))
    await expect(api.createTaskComment('task-1', 'Resposta', 'parent')).resolves.toMatchObject({ parentId: 'parent' })
    expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({ task_id: 'task-1', texto: 'Resposta', parent_id: 'parent' })
    await expect(api.updateTaskComment('reply', '  Editado  ')).resolves.toMatchObject({ text: 'Editado' })
    expect(JSON.parse(fetch.mock.calls[1][1]?.body as string)).toEqual({ texto: 'Editado' })
    expect(new URL(String(fetch.mock.calls[1][0])).searchParams.get('id')).toBe('eq.reply')
    await expect(api.deleteTaskComment('reply')).resolves.toMatchObject({ deletedAt: expect.any(String) })
    expect(fetch.mock.calls[2][1]?.method).toBe('PATCH')
    expect(Object.keys(JSON.parse(fetch.mock.calls[2][1]?.body as string))).toEqual(['deleted_at'])
  })
})

describe('ordenação e agrupamento de threads', () => {
  const entry = (id: string, parentId: string | null = null, deletedAt: string | null = null): TaskComment => ({ id, parentId, deletedAt, taskId: 'task', authorId: 'user', text: id, createdAt: '2026-11-26T12:00:00Z', updatedAt: '2026-11-26T12:00:00Z' })
  it('põe os mais recentes primeiro em cada nível, mantendo respostas abaixo do pai', () => {
    const trees = commentThreads([entry('a'), entry('c'), entry('b', 'a'), entry('d', 'a'), entry('e', 'd')])
    expect(trees.map((tree) => tree.comment.id)).toEqual(['c', 'a'])
    expect(trees[1].replies.map((tree) => tree.comment.id)).toEqual(['d', 'b'])
    expect(trees[1].replies[0].replies[0].comment.id).toBe('e')
  })
  it('preserva o pai excluído enquanto houver respostas e esconde threads inteiramente excluídas', () => {
    expect(commentThreads([entry('a', null, 'now'), entry('b', 'a')])).toHaveLength(1)
    expect(commentThreads([entry('a', null, 'now'), entry('b', 'a', 'now')])).toHaveLength(0)
  })
})
