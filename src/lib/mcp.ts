// src/lib/mcp.ts
import { mcpScopes, type McpScope, type McpToken } from './types'

export const MCP_PUBLIC_URL = 'https://ugd-mcp.pablonichterwistz.workers.dev/mcp'
export const MCP_GUIDE_URL = 'https://github.com/pablorenan-dev/unisc-gerenciador-demandas/blob/main/docs/MCP.md'

/** Uma configuração explícita inválida continua inválida; nunca troca silenciosamente de servidor. */
export function resolveMcpEndpoint(value: string | undefined): string | null {
  return mcpEndpoint(value?.trim() ? value : MCP_PUBLIC_URL)
}

export const mcpScopeLabels: Record<McpScope, string> = {
  'boards:read': 'Ver quadros, colunas e disciplinas',
  'cards:read': 'Ler demandas',
  'cards:write': 'Criar, editar e mover demandas',
  'cards:delete': 'Excluir demandas',
  'tasks:read': 'Ler tarefas junto das demandas',
  'tasks:write': 'Criar, editar e concluir tarefas',
  'comments:read': 'Ler comentários de tarefas',
  'comments:write': 'Adicionar comentários',
  'focus:read': 'Ver resumo de prazos e plano de foco',
}
export const mcpScopeGroups: { label: string; scopes: McpScope[] }[] = [
  { label: 'Quadros e foco', scopes: ['boards:read', 'focus:read'] },
  { label: 'Demandas', scopes: ['cards:read', 'cards:write', 'cards:delete'] },
  { label: 'Tarefas', scopes: ['tasks:read', 'tasks:write'] },
  { label: 'Comentários', scopes: ['comments:read', 'comments:write'] },
]
export type McpPreset = 'read' | 'write' | 'custom'
export const mcpPresetScopes = (preset: Exclude<McpPreset, 'custom'>): McpScope[] =>
  mcpScopes.filter((scope) => preset === 'read' ? scope.endsWith(':read') : scope !== 'cards:delete')

export function isMcpTokenActive(token: McpToken, now = Date.now()): boolean {
  return !token.revokedAt && (!token.expiresAt || Date.parse(token.expiresAt) > now)
}

/** URL pública do Worker, nunca uma chave. HTTP somente no desenvolvimento local. */
export function mcpEndpoint(value: string | undefined): string | null {
  if (!value?.trim()) return null
  try {
    const url = new URL(value.trim())
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/mcp' || !/^[a-z0-9.[\]:-]+$/i.test(url.host)) return null
    return url.href
  } catch { return null }
}

export function mcpClientConfigs(url: string, token: string) {
  if (!mcpEndpoint(url) || !/^ugd_[0-9a-f]{64}$/.test(token)) throw new Error('Configuração MCP inválida.')
  // A URL validada contém somente origem + /mcp; o segredo contém somente hex após ugd_.
  const endpoint = mcpEndpoint(url)!
  return {
    vscode: JSON.stringify({ servers: { ugd: { type: 'http', url: endpoint, headers: { Authorization: `Bearer ${token}` } } } }, null, 2),
    claudeCode: `claude mcp add --transport http ugd ${endpoint} --header "Authorization: Bearer ${token}"`,
    claudeHeaders: JSON.stringify({ Authorization: `Bearer ${token}` }, null, 2),
  }
}
