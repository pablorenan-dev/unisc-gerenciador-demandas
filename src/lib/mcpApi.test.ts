// src/lib/mcpApi.test.ts
import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { createDemoApi, createSupabaseApi } from './api'

const secret = `ugd_${'b'.repeat(64)}`
const input = { name: ' Assistente ', scopes: ['cards:read' as const], boardIds: ['board-a'], expiresAt: null }
const setup = (data: unknown = null, error: { code: string; message: string } | null = null) => {
  const rpc = vi.fn().mockResolvedValue({ data, error })
  return { rpc, api: createSupabaseApi({ rpc } as unknown as SupabaseClient, 'user-a') }
}

describe('RPCs dos tokens no app', () => {
  it('usa os argumentos da migration e devolve o segredo somente na criação', async () => {
    const { api, rpc } = setup({ id: 'token-id', token: secret, prefixo: secret.slice(0, 12), token_hash: 'never-return-this' })
    expect(await api.createMcpToken(input)).toEqual({ id: 'token-id', token: secret, prefix: secret.slice(0, 12) })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('create_mcp_token', { nome: 'Assistente', escopos: ['cards:read'], board_ids: ['board-a'], expira_em: null })
  })
  it('mapeia somente metadados conhecidos, mesmo se a resposta tiver campos extras', async () => {
    const { api, rpc } = setup([{
      id: 'token-id', nome: 'Assistente', prefixo: secret.slice(0, 12), escopos: ['cards:read'], board_ids: null,
      expira_em: null, ultimo_uso_em: null, revogado_em: null, criado_em: '2026-12-03T12:00:00Z', token: secret, token_hash: 'hash',
    }])
    expect(await api.listMcpTokens()).toEqual([{
      id: 'token-id', name: 'Assistente', prefix: secret.slice(0, 12), scopes: ['cards:read'], boardIds: null,
      expiresAt: null, lastUsedAt: null, revokedAt: null, createdAt: '2026-12-03T12:00:00Z',
    }])
    expect(rpc).toHaveBeenCalledExactlyOnceWith('list_mcp_tokens')
  })
  it.each(['PGRST202', '42883'])('trata migration ausente (%s) sem quebrar o app', async (code) => {
    const { api } = setup(null, { code, message: 'internal detail' })
    expect(await api.listMcpTokens()).toBeNull()
    await expect(api.createMcpToken(input)).rejects.toThrow('migration 0019')
  })
  it('revoga pela RPC autenticada usando somente o ID', async () => {
    const { api, rpc } = setup()
    await api.revokeMcpToken('token-id')
    expect(rpc).toHaveBeenCalledExactlyOnceWith('revoke_mcp_token', { id: 'token-id' })
  })
  it('não expõe mensagens internas do banco ou segredo em erros', async () => {
    const { api } = setup(null, { code: 'XX000', message: `internal ${secret}` })
    await expect(api.createMcpToken(input)).rejects.toThrow('Não foi possível confirmar a criação.')
    await expect(api.listMcpTokens()).rejects.toThrow('Não foi possível carregar os tokens.')
    await expect(api.revokeMcpToken('token-id')).rejects.toThrow('Não foi possível revogar o token.')
  })
  it('explica a cota e rejeita segredos fora do formato', async () => {
    const { api } = setup(null, { code: '23514', message: 'Limite atingido: 10 tokens ativos por conta.' })
    await expect(api.createMcpToken(input)).rejects.toThrow('10 tokens ativos')
    await expect(setup({ id: 'id', token: 'invalid', prefixo: 'invalid' }).api.createMcpToken(input)).rejects.toThrow('token inesperado')
  })
  it('não simula tokens reais no modo demonstração', async () => {
    const api = createDemoApi()
    expect(await api.listMcpTokens()).toBeNull()
    await expect(api.createMcpToken(input)).rejects.toThrow('modo demonstração')
  })
})
