// src/features/settings/McpTokensField.tsx
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { McpError, type Api } from '../../lib/api'
import { isMcpTokenActive, mcpClientConfigs, resolveMcpEndpoint, MCP_GUIDE_URL, mcpPresetScopes, mcpScopeGroups, mcpScopeLabels, type McpPreset } from '../../lib/mcp'
import { friendlyError } from '../../lib/supabase'
import { MCP_ACTIVE_TOKEN_LIMIT, MCP_TOKEN_NAME_MAX, type Board, type CreatedMcpToken, type McpScope, type McpToken, type McpTokenInput } from '../../lib/types'
import { Chiquinho } from '../../mascot/Chiquinho'
import { useAuth } from '../../state/auth'
import { Dialog } from '../../ui/Dialog'
import './mcp.css'

const endpoint = resolveMcpEndpoint(import.meta.env.VITE_MCP_URL)
const errorText = (error: unknown, fallback: string) => friendlyError(error, error instanceof McpError ? error.message : fallback)
const dateTime = (value: string) => new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

function McpStatus({ children, error = false, loading = false }: { children: ReactNode; error?: boolean; loading?: boolean }) {
  return <div className="mcp-status" role={error ? 'alert' : 'status'}>
    <Chiquinho size={40} mood={error ? 'worried' : loading ? 'thinking' : 'sleepy'} />
    <div>{children}</div>
  </div>
}

export function McpTokensField() {
  const { api, user } = useAuth()
  return api ? <McpTokensPanel key={user?.id} api={api} /> : <McpStatus loading>Entre na sua conta para gerenciar tokens.</McpStatus>
}

function McpTokensPanel({ api }: { api: Api }) {
  const [tokens, setTokens] = useState<McpToken[] | null>()
  const [boards, setBoards] = useState<Board[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<CreatedMcpToken | null>(null)
  const [revoking, setRevoking] = useState<McpToken | null>(null)
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    let active = true
    void api.listMcpTokens().then(async (result) => {
      if (!active) return
      setTokens(result)
      if (result !== null) {
        const availableBoards = await api.listBoards()
        if (active) setBoards(availableBoards)
      }
    }).catch((reason: unknown) => {
      if (active) setError(errorText(reason, 'Não foi possível carregar o acesso para IAs. Tente novamente.'))
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [api, revision])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const activeCount = tokens?.filter((token) => isMcpTokenActive(token, now)).length ?? 0
  function refresh() { setLoading(true); setError(''); setNow(Date.now()); setRevision((value) => value + 1) }

  return <div className="mcp">
    <p>Escolha o que cada IA pode acessar. As permissões do token continuam limitadas ao seu papel atual em cada quadro.</p>
    {endpoint && <section className="mcp mcp__connection" aria-label="Como conectar uma IA">
      <CopyBlock label="URL de conexão MCP" value={endpoint} />
      <p>Use esta URL no seu cliente de IA. No cabeçalho <code>Authorization</code>, informe <code>Bearer</code>, um espaço e o token que você criou aqui.</p>
      <a className="link" href={MCP_GUIDE_URL} target="_blank" rel="noopener noreferrer">Como conectar no Claude, Claude Code e VS Code (abre em nova aba)</a>
    </section>}
    <p className="mcp__privacy">Ao conectar uma IA, o conteúdo das demandas e dos comentários passa pelo provedor de IA que você usar. Compartilhe o token apenas com clientes de confiança.</p>
    {loading && <McpStatus loading>Carregando tokens…</McpStatus>}
    {error && <McpStatus error>{error}</McpStatus>}
    {tokens === null && <McpStatus>O acesso para IAs ainda não está ativo neste ambiente. No servidor, é necessário aplicar a migration 0019. O modo demonstração não cria tokens reais.</McpStatus>}
    {tokens !== undefined && tokens !== null && <>
      <div className="mcp__actions">
        <button type="button" className="btn" disabled={loading || Boolean(error) || activeCount >= MCP_ACTIVE_TOKEN_LIMIT} onClick={() => setCreating(true)}>Criar token</button>
        <span>{activeCount} de {MCP_ACTIVE_TOKEN_LIMIT} tokens ativos</span>
      </div>
      {!loading && tokens.length === 0 && <McpStatus>Nenhum token criado. Comece com somente leitura e os quadros de que a IA precisa.</McpStatus>}
      {activeCount >= MCP_ACTIVE_TOKEN_LIMIT && <McpStatus>Você atingiu o limite de tokens ativos. Revogue um deles para criar outro.</McpStatus>}
      {!endpoint && <McpStatus>O endereço do servidor MCP configurado no app é inválido. Avise o responsável pelo site para corrigir a URL de conexão.</McpStatus>}
      <ul className="mcp__tokens" aria-label="Tokens MCP">
        {tokens.map((token) => <li className="mcp-token" key={token.id}>
          <div className="mcp-token__heading"><strong>{token.name}</strong><span>{token.revokedAt ? 'Revogado' : isMcpTokenActive(token, now) ? 'Ativo' : 'Expirado'}</span></div>
          <dl>
            <div><dt>Prefixo</dt><dd><code>{token.prefix}…</code></dd></div>
            <div><dt>Permissões</dt><dd>{token.scopes.map((scope) => mcpScopeLabels[scope] ?? scope).join(' · ')}</dd></div>
            <div><dt>Quadros</dt><dd>{token.boardIds === null ? 'Todos em que você tem permissão, incluindo novos quadros' : token.boardIds.map((id) => boards.find((board) => board.id === id)?.name ?? 'Quadro indisponível').join(' · ')}</dd></div>
            <div><dt>Último uso</dt><dd>{token.lastUsedAt ? dateTime(token.lastUsedAt) : 'Ainda não usado'}</dd></div>
            <div><dt>Validade</dt><dd>{token.expiresAt ? dateTime(token.expiresAt) : 'Sem expiração'}</dd></div>
          </dl>
          {!token.revokedAt && <button type="button" className="btn btn--danger-text" aria-label={`Revogar ${token.name}`} onClick={() => setRevoking(token)}>Revogar</button>}
        </li>)}
      </ul>
    </>}
    <button type="button" className="btn btn--ghost" disabled={loading} onClick={refresh}>{error ? 'Tentar novamente' : 'Atualizar lista'}</button>
    {creating && <CreateTokenDialog api={api} boards={boards} onClose={() => setCreating(false)} onCreated={(value) => {
      setCreated(value)
      setCreating(false)
      refresh()
    }} />}
    {created && <TokenSecretDialog token={created.token} onClose={() => setCreated(null)} />}
    {revoking && <RevokeTokenDialog api={api} token={revoking} onClose={() => setRevoking(null)} onRevoked={() => {
      setTokens((current) => current?.map((token) => token.id === revoking.id ? { ...token, revokedAt: new Date().toISOString() } : token))
      setRevoking(null)
      refresh()
    }} />}
  </div>
}

function CreateTokenDialog({ api, boards, onClose, onCreated }: { api: Api; boards: Board[]; onClose: () => void; onCreated: (value: CreatedMcpToken) => void }) {
  const formId = useId()
  const [name, setName] = useState('')
  const [preset, setPreset] = useState<McpPreset>('read')
  const [scopes, setScopes] = useState<McpScope[]>(() => mcpPresetScopes('read'))
  const [allBoards, setAllBoards] = useState(true)
  const [boardIds, setBoardIds] = useState<string[]>([])
  const [days, setDays] = useState('30')
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const [error, setError] = useState('')
  const valid = name.trim().length > 0 && scopes.length > 0 && (allBoards || boardIds.length > 0)
  function choosePreset(value: McpPreset) {
    setPreset(value)
    if (value !== 'custom') setScopes(mcpPresetScopes(value))
  }
  function toggleScope(scope: McpScope) {
    setPreset('custom')
    setScopes((current) => current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope])
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!valid || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    const input: McpTokenInput = {
      name: name.trim(), scopes, boardIds: allBoards ? null : boardIds,
      expiresAt: days === 'never' ? null : new Date(Date.now() + Number(days) * 86_400_000).toISOString(),
    }
    try { onCreated(await api.createMcpToken(input)) }
    catch (reason) {
      setError(errorText(reason, 'Não foi possível confirmar a criação. Feche este diálogo e atualize a lista antes de tentar novamente; revogue qualquer token criado sem ser exibido.'))
    } finally { submitting.current = false; setBusy(false) }
  }
  return <Dialog title="Criar token MCP" onClose={() => { if (!submitting.current) onClose() }} footer={<>
    <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancelar</button>
    <button type="submit" form={formId} className="btn btn--primary" disabled={busy || !valid}>{busy ? 'Criando…' : 'Criar token'}</button>
  </>}>
    <form id={formId} className="mcp form" onSubmit={(event) => void submit(event)}>
      <fieldset className="mcp" disabled={busy}>
        <label className="field"><span>Nome do token</span><input data-autofocus className="input" value={name} maxLength={MCP_TOKEN_NAME_MAX} required autoComplete="off" placeholder="Ex.: Claude para estudos" onChange={(event) => setName(event.target.value)} /></label>
        <fieldset className="mcp__group">
          <legend>Permissões</legend>
          <div className="mcp__actions" aria-label="Atalhos de permissões">
            {([['read', 'Somente leitura'], ['write', 'Leitura + escrita'], ['custom', 'Personalizado']] as const).map(([value, label]) =>
              <button type="button" key={value} aria-pressed={preset === value} className={`btn${preset === value ? ' btn--active' : ''}`} onClick={() => choosePreset(value)}>{label}</button>)}
          </div>
          {mcpScopeGroups.map((group) => <fieldset className="mcp__group" key={group.label}>
            <legend>{group.label}</legend>
            {group.scopes.map((scope) => <label className="mcp__check" key={scope}>
              <input type="checkbox" checked={scopes.includes(scope)} onChange={() => toggleScope(scope)} />
              <span>{mcpScopeLabels[scope]}{scope === 'cards:delete' && <small>Permissão de exclusão, separada da escrita.</small>}</span>
            </label>)}
          </fieldset>)}
        </fieldset>
        <p className="mcp__hint">Para abrir uma demanda com suas tarefas, marque “Ler demandas” e “Ler tarefas junto das demandas”. O resumo e o plano de foco também leem títulos e prazos de demandas e tarefas.</p>
        <fieldset className="mcp__group">
          <legend>Quadros permitidos</legend>
          <label className="mcp__check"><input type="radio" name={`${formId}-boards`} checked={allBoards} onChange={() => setAllBoards(true)} /><span>Todos os meus quadros<small>Inclui quadros futuros em que você tiver permissão.</small></span></label>
          <label className="mcp__check"><input type="radio" name={`${formId}-boards`} checked={!allBoards} onChange={() => setAllBoards(false)} /><span>Selecionar quadros específicos</span></label>
          {!allBoards && <div className="mcp__boards">
            {boards.length === 0 && <McpStatus>Nenhum quadro disponível para selecionar.</McpStatus>}
            {boards.map((board) => <label className="mcp__check" key={board.id}><input type="checkbox" checked={boardIds.includes(board.id)} onChange={() => setBoardIds((current) => current.includes(board.id) ? current.filter((id) => id !== board.id) : [...current, board.id])} /><span>{board.name}</span></label>)}
          </div>}
        </fieldset>
        <label className="field"><span>Validade</span><select className="select" value={days} onChange={(event) => setDays(event.target.value)}>
          <option value="7">7 dias</option><option value="30">30 dias</option><option value="90">90 dias</option><option value="never">Sem expirar</option>
        </select></label>
      </fieldset>
      {busy && <McpStatus loading>Criando seu token. Aguarde para copiar o segredo.</McpStatus>}
      {error && <McpStatus error>{error}</McpStatus>}
    </form>
  </Dialog>
}

function TokenSecretDialog({ token, onClose }: { token: string; onClose: () => void }) {
  const configs = endpoint ? mcpClientConfigs(endpoint, token) : null
  return <Dialog title="Guarde seu token" onClose={onClose} footer={<button type="button" className="btn btn--primary" onClick={onClose}>Já guardei o token</button>}>
    <div className="mcp">
      <p><strong>Este token é exibido somente agora.</strong> Ao fechar, você não poderá vê-lo novamente. Guarde-o em um local seguro.</p>
      <CopyBlock label="Token" value={token} autofocus />
      <p className="mcp__privacy">Os trechos abaixo também contêm seu segredo. Não os publique nem os inclua no Git. As IAs recebem dados conforme as permissões escolhidas.</p>
      {configs && endpoint ? <>
        <CopyBlock label="VS Code · .vscode/mcp.json" value={configs.vscode} />
        <CopyBlock label="Claude Code · terminal" value={configs.claudeCode} />
        <section className="mcp">
          <h3>Claude · conector personalizado</h3>
          <p>Use a URL abaixo no conector personalizado e adicione Authorization no campo Request headers, com o valor Bearer seguido do token.</p>
          <CopyBlock label="URL do servidor" value={endpoint} />
          <CopyBlock label="Request headers" value={configs.claudeHeaders} />
        </section>
      </> : <McpStatus>Copie e guarde o token. O endereço do servidor MCP ainda não está configurado neste app; os trechos de conexão dependem dele.</McpStatus>}
    </div>
  </Dialog>
}

function CopyBlock({ label, value, autofocus = false }: { label: string; value: string; autofocus?: boolean }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle')
  async function copy() {
    try { await navigator.clipboard.writeText(value); setStatus('copied') }
    catch { setStatus('error') }
  }
  return <div className="mcp-copy">
    <label className="field"><span>{label}</span><textarea className="input mcp-copy__value" readOnly value={value} rows={Math.min(12, Math.max(2, value.split('\n').length))} spellCheck={false} autoComplete="off" /></label>
    <button type="button" className="btn" data-autofocus={autofocus || undefined} onClick={() => void copy()} aria-label={`Copiar ${label}`}>{status === 'copied' ? 'Copiado!' : 'Copiar'}</button>
    {status === 'copied' && <span className="sr-only" role="status">{label} copiado.</span>}
    {status === 'error' && <McpStatus error>Não foi possível copiar. Selecione e copie o texto do campo acima.</McpStatus>}
  </div>
}

function RevokeTokenDialog({ api, token, onClose, onRevoked }: { api: Api; token: McpToken; onClose: () => void; onRevoked: () => void }) {
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const [error, setError] = useState('')
  async function revoke() {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try { await api.revokeMcpToken(token.id); onRevoked() }
    catch (reason) { setError(errorText(reason, 'Não foi possível revogar o token. Tente novamente.')) }
    finally { submitting.current = false; setBusy(false) }
  }
  return <Dialog title="Revogar token?" size="sm" onClose={() => { if (!submitting.current) onClose() }} footer={<>
    <button type="button" data-autofocus className="btn" disabled={busy} onClick={onClose}>Cancelar</button>
    <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void revoke()}>{busy ? 'Revogando…' : 'Revogar token'}</button>
  </>}>
    <div className="mcp">
      <p>As IAs que usam <strong>{token.name}</strong> perderão o acesso em novas chamadas. Para conectá-las novamente, será preciso criar outro token.</p>
      {busy && <McpStatus loading>Revogando o token…</McpStatus>}
      {error && <McpStatus error>{error}</McpStatus>}
    </div>
  </Dialog>
}
