// src/features/settings/McpTokensField.test.tsx
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { createDemoApi, McpError } from '../../lib/api'
import type { McpToken } from '../../lib/types'
import { AuthProvider } from '../../state/auth'
import { McpTokensField } from './McpTokensField'
import { MCP_GUIDE_URL, MCP_PUBLIC_URL } from '../../lib/mcp'

const secret = `ugd_${'a'.repeat(64)}`
const metadata: McpToken = {
  id: 'token-id', name: 'Assistente', prefix: secret.slice(0, 12), scopes: ['cards:read'], boardIds: ['board-a'],
  createdAt: '2026-12-03T12:00:00Z', expiresAt: null, revokedAt: null, lastUsedAt: null,
}
function setup(tokens: McpToken[] | null = []) {
  const api = createDemoApi()
  const list = vi.spyOn(api, 'listMcpTokens').mockResolvedValue(tokens)
  vi.spyOn(api, 'listBoards').mockResolvedValue([{ id: 'board-a', name: 'Estudos' }, { id: 'board-b', name: 'Trabalho' }])
  const create = vi.spyOn(api, 'createMcpToken').mockResolvedValue({ id: metadata.id, token: secret, prefix: metadata.prefix })
  const revoke = vi.spyOn(api, 'revokeMcpToken').mockResolvedValue()
  const user = userEvent.setup()
  const rendered = render(<AuthProvider api={api}><McpTokensField /></AuthProvider>)
  return { api, list, create, revoke, user, ...rendered }
}
async function openCreate(user: ReturnType<typeof userEvent.setup>) {
  const create = await screen.findByRole('button', { name: 'Criar token' })
  await waitFor(() => expect(create).toBeEnabled())
  await user.click(create)
  return within(screen.getByRole('dialog', { name: 'Criar token MCP' }))
}

describe('Acesso para IAs', () => {
  it('mostra e copia a URL sem criar token e abre o guia em outra aba', async () => {
    const { user, create } = setup()
    await screen.findByText(/Nenhum token criado/)
    expect(screen.getByLabelText('URL de conexão MCP')).toHaveValue(MCP_PUBLIC_URL)
    const copy = vi.spyOn(navigator.clipboard, 'writeText')
    await user.click(screen.getByRole('button', { name: 'Copiar URL de conexão MCP' }))
    expect(copy).toHaveBeenCalledExactlyOnceWith(MCP_PUBLIC_URL)
    const guide = screen.getByRole('link', { name: /Como conectar no Claude/ })
    expect(guide).toHaveAttribute('href', MCP_GUIDE_URL)
    expect(guide).toHaveAttribute('target', '_blank')
    expect(guide).toHaveAttribute('rel', 'noopener noreferrer')
    expect(create).not.toHaveBeenCalled()
  })
  it('mostra ausência da migration com Chiquinho e sem botão de criação', async () => {
    setup(null)
    expect(await screen.findByText(/O acesso para IAs ainda não está ativo/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Criar token' })).not.toBeInTheDocument()
    expect(document.querySelector('.mcp-status .cat')).toBeInTheDocument()
  })
  it('aplica atalhos sem exclusão e exige seleção quando os quadros são específicos', async () => {
    const { user, create } = setup()
    const dialog = await openCreate(user)
    await user.type(dialog.getByLabelText('Nome do token'), 'Minha IA')
    const deletion = dialog.getByRole('checkbox', { name: /Excluir demandas/ })
    expect(deletion).not.toBeChecked()
    await user.click(dialog.getByRole('button', { name: 'Leitura + escrita' }))
    expect(deletion).not.toBeChecked()
    await user.click(deletion)
    expect(dialog.getByRole('button', { name: 'Personalizado' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(dialog.getByRole('button', { name: 'Somente leitura' }))
    expect(deletion).not.toBeChecked()
    await user.click(dialog.getByLabelText('Selecionar quadros específicos'))
    expect(dialog.getByRole('button', { name: 'Criar token' })).toBeDisabled()
    await user.click(dialog.getByRole('checkbox', { name: 'Estudos' }))
    await user.selectOptions(dialog.getByLabelText('Validade'), 'never')
    await user.click(dialog.getByRole('button', { name: 'Criar token' }))
    expect(create).toHaveBeenCalledExactlyOnceWith({ name: 'Minha IA', scopes: ['boards:read', 'cards:read', 'tasks:read', 'comments:read', 'focus:read'], boardIds: ['board-a'], expiresAt: null })
    expect(await screen.findByRole('dialog', { name: 'Guarde seu token' })).toBeInTheDocument()
  })
  it('exibe o segredo uma vez, copia por ação explícita e o remove ao fechar', async () => {
    const { user, list } = setup()
    const copy = vi.spyOn(navigator.clipboard, 'writeText')
    const dialog = await openCreate(user)
    await user.type(dialog.getByLabelText('Nome do token'), 'Assistente')
    list.mockResolvedValue([metadata])
    await user.click(dialog.getByRole('button', { name: 'Criar token' }))
    const reveal = within(await screen.findByRole('dialog', { name: 'Guarde seu token' }))
    expect(copy).not.toHaveBeenCalled()
    expect(reveal.getByLabelText('Token')).toHaveValue(secret)
    await user.click(reveal.getByRole('button', { name: 'Copiar Token' }))
    expect(copy).toHaveBeenCalledExactlyOnceWith(secret)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    await user.click(reveal.getByRole('button', { name: 'Já guardei o token' }))
    expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument()
    expect(await screen.findByText(`${metadata.prefix}…`)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Atualizar lista' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Atualizar lista' })).toBeEnabled())
    expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument()
  })
  it('exige confirmação para revogar e permite cancelar', async () => {
    const { user, revoke, list } = setup([metadata])
    await user.click(await screen.findByRole('button', { name: 'Revogar Assistente' }))
    expect(revoke).not.toHaveBeenCalled()
    await user.click(within(screen.getByRole('dialog', { name: 'Revogar token?' })).getByRole('button', { name: 'Cancelar' }))
    expect(revoke).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Revogar Assistente' }))
    list.mockResolvedValue([{ ...metadata, revokedAt: new Date().toISOString() }])
    await user.click(within(screen.getByRole('dialog', { name: 'Revogar token?' })).getByRole('button', { name: 'Revogar token' }))
    expect(revoke).toHaveBeenCalledExactlyOnceWith(metadata.id)
    expect(await screen.findByText('Revogado')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Revogar Assistente' })).not.toBeInTheDocument()
  })
  it('mantém o diálogo aberto e mostra o erro seguro se a revogação falhar', async () => {
    const { user, revoke } = setup([metadata])
    revoke.mockRejectedValue(new McpError('Não foi possível revogar o token. Tente novamente.'))
    await user.click(await screen.findByRole('button', { name: 'Revogar Assistente' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Revogar token?' })).getByRole('button', { name: 'Revogar token' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível revogar')
    expect(screen.getByRole('dialog', { name: 'Revogar token?' })).toBeInTheDocument()
  })
  it('impede criar quando há dez tokens ativos, mas não conta revogados e expirados', async () => {
    const tokens = Array.from({ length: 10 }, (_, index) => ({ ...metadata, id: `id-${index}` }))
    const { list, user } = setup(tokens)
    const button = await screen.findByRole('button', { name: 'Criar token' })
    await screen.findByText(/Você atingiu o limite/)
    expect(button).toBeDisabled()
    list.mockResolvedValue(tokens.map((token, index) => index === 0 ? { ...token, revokedAt: '2026-12-01T00:00:00Z' } : index === 1 ? { ...token, expiresAt: '2000-01-01T00:00:00Z' } : token))
    await user.click(screen.getByRole('button', { name: 'Atualizar lista' }))
    await waitFor(() => expect(button).toBeEnabled())
    expect(screen.getByText('8 de 10 tokens ativos')).toBeInTheDocument()
  })
})
