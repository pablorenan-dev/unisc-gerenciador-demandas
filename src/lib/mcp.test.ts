// src/lib/mcp.test.ts
import { describe, expect, it } from 'vitest'
import { isMcpTokenActive, mcpClientConfigs, mcpEndpoint, mcpPresetScopes, resolveMcpEndpoint, MCP_PUBLIC_URL } from './mcp'
import type { McpToken } from './types'

describe('configuração MCP', () => {
  it('usa a URL pública por padrão e respeita substituições sem ocultar erros', () => {
    expect(resolveMcpEndpoint(undefined)).toBe(MCP_PUBLIC_URL)
    expect(resolveMcpEndpoint(' ')).toBe(MCP_PUBLIC_URL)
    expect(resolveMcpEndpoint('http://127.0.0.1:8788/mcp')).toBe('http://127.0.0.1:8788/mcp')
    expect(resolveMcpEndpoint('https://outro.example/mcp')).toBe('https://outro.example/mcp')
    expect(resolveMcpEndpoint('https://outro.example/health')).toBeNull()
  })
  it('separa exclusão de escrita nos atalhos', () => {
    expect(mcpPresetScopes('read').every((scope) => scope.endsWith(':read'))).toBe(true)
    expect(mcpPresetScopes('write')).toContain('cards:write')
    expect(mcpPresetScopes('write')).not.toContain('cards:delete')
    expect(mcpPresetScopes('read')).not.toContain('cards:delete')
  })
  it('considera revogação e o instante exato da expiração na cota visual', () => {
    const token = { revokedAt: null, expiresAt: '2026-12-03T12:00:00Z' } as McpToken
    expect(isMcpTokenActive(token, Date.parse(token.expiresAt!) - 1)).toBe(true)
    expect(isMcpTokenActive(token, Date.parse(token.expiresAt!))).toBe(false)
    expect(isMcpTokenActive({ ...token, expiresAt: null })).toBe(true)
    expect(isMcpTokenActive({ ...token, expiresAt: null, revokedAt: '2026-12-01T12:00:00Z' })).toBe(false)
  })
  it.each([
    undefined, '', 'javascript:alert(1)', 'http://mcp.example.com/mcp', 'https://user:pass@mcp.example.com/mcp',
    'https://mcp.example.com/health', 'https://mcp.example.com/mcp?token=secret', 'https://mcp.example.com/mcp#secret',
    'https://evil&command.example/mcp', "https://evil'command.example/mcp",
  ])('recusa endereço inseguro ou ambíguo: %s', (value) => {
    expect(mcpEndpoint(value)).toBeNull()
  })
  it('gera configurações dos três clientes com o mesmo Bearer', () => {
    const token = `ugd_${'a'.repeat(64)}`
    const url = 'https://mcp.example.com/mcp'
    const configs = mcpClientConfigs(url, token)
    expect(JSON.parse(configs.vscode)).toEqual({ servers: { ugd: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } })
    expect(configs.claudeCode).toBe(`claude mcp add --transport http ugd ${url} --header "Authorization: Bearer ${token}"`)
    expect(JSON.parse(configs.claudeHeaders)).toEqual({ Authorization: `Bearer ${token}` })
    expect(mcpEndpoint('http://127.0.0.1:8788/mcp')).toBe('http://127.0.0.1:8788/mcp')
    expect(() => mcpClientConfigs(url, 'invalid')).toThrow()
  })
})
