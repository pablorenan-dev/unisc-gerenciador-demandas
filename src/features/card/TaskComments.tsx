import { useEffect, useState } from 'react'
import { CornerDownRight, Pencil, Send, Trash2, X } from 'lucide-react'
import { commentThreads, type CommentThread } from '../../lib/taskComments'
import { TASK_TEXT_MAX, type TaskComment } from '../../lib/types'
import { useAuth } from '../../state/auth'

const formatWhen = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })

type ComposerProps = {
  label: string
  value: string
  submitLabel: string
  disabled: boolean
  autoFocus?: boolean
  onChange: (text: string) => void
  onSubmit: () => void
  onCancel?: () => void
}

function CommentComposer({ label, value, submitLabel, disabled, autoFocus, onChange, onSubmit, onCancel }: ComposerProps) {
  return <form className="task-comments__composer" data-inline-editor={onCancel ? '' : undefined}
    onSubmit={(event) => { event.preventDefault(); onSubmit() }}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && onCancel) { event.preventDefault(); event.stopPropagation(); if (!disabled) onCancel() }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (value.trim() && !disabled) onSubmit() }
    }}>
    <textarea className="input" rows={1} maxLength={TASK_TEXT_MAX} aria-label={label} placeholder={label + '…'}
      value={value} disabled={disabled} autoFocus={autoFocus} onChange={(event) => onChange(event.target.value)} />
    <button type="submit" className="icon-btn icon-btn--sm task-inline__save" aria-label={submitLabel} title={submitLabel} disabled={disabled || !value.trim()}><Send size={14} aria-hidden /></button>
    {onCancel && <button type="button" className="icon-btn icon-btn--sm" aria-label={'Cancelar ' + label.toLocaleLowerCase('pt-BR')} title="Cancelar" disabled={disabled} onClick={onCancel}><X size={14} aria-hidden /></button>}
  </form>
}

export function TaskComments({ taskId, observations, onDirty }: { taskId: string; observations: string; onDirty: (dirty: boolean) => void }) {
  const { api, user } = useAuth()
  const [comments, setComments] = useState<TaskComment[]>([])
  const [threadsReady, setThreadsReady] = useState(false)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'unavailable'>('loading')
  const [attempt, setAttempt] = useState(0)
  // Um rascunho por comentário: abrir outra resposta não apaga o texto da anterior.
  const [drafts, setDrafts] = useState<Record<string, string>>({ new: '' })
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ scope: string; text: string } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const dirty = Boolean(busy) || Object.entries(drafts).some(([scope, text]) => scope.startsWith('edit:') ? text !== comments.find((item) => 'edit:' + item.id === scope)?.text : Boolean(text.trim()))
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  useEffect(() => {
    if (!api) return
    let active = true
    api.listTaskComments(taskId).then(
      (data) => { if (active) { setComments(data?.comments ?? []); setThreadsReady(data?.threadsReady ?? false); setStatus(data === null ? 'unavailable' : 'ready') } },
      () => { if (active) setStatus('error') },
    )
    return () => { active = false }
  }, [api, taskId, attempt])

  const setDraft = (scope: string, text: string) => setDrafts((current) => ({ ...current, [scope]: text }))
  const discard = (scope: string) => {
    setDrafts((current) => { const next = { ...current }; delete next[scope]; return next })
    setError((current) => current?.scope === scope ? null : current)
  }
  const replace = (comment: TaskComment) => setComments((current) => current.map((item) => item.id === comment.id ? comment : item))

  async function run(scope: string, failure: string, action: () => Promise<void>) {
    if (busy) return
    setBusy(scope)
    setError(null)
    try { await action() }
    catch { setError({ scope, text: failure }) }
    finally { setBusy(null) }
  }

  function send(scope: string, parentId?: string) {
    if (!api || !drafts[scope]?.trim() || status !== 'ready') return
    void run(scope, 'Não foi possível enviar. Seu texto foi mantido; tente novamente.', async () => {
      const comment = await api.createTaskComment(taskId, drafts[scope], parentId)
      setComments((current) => [...current, comment])
      discard(scope)
    })
  }

  function edit(comment: TaskComment) {
    const scope = 'edit:' + comment.id
    if (!api || !drafts[scope]?.trim()) return
    void run(scope, 'Não foi possível salvar a edição. Seu texto foi mantido; tente novamente.', async () => {
      replace(await api.updateTaskComment(comment.id, drafts[scope]))
      discard(scope)
    })
  }

  function remove(comment: TaskComment) {
    if (!api) return
    void run('delete:' + comment.id, 'Não foi possível excluir o comentário. Tente novamente.', async () => {
      replace(await api.deleteTaskComment(comment.id))
      discard('edit:' + comment.id)
      discard('reply:' + comment.id)
      setRemoving(null)
    })
  }

  const errorFor = (scope: string) => error?.scope === scope && <p className="field__error" role="alert">{error.text}</p>
  const trees = commentThreads(comments)

  function renderThread({ comment, replies }: CommentThread, depth = 0) {
    const editScope = 'edit:' + comment.id
    const replyScope = 'reply:' + comment.id
    const own = comment.authorId === user?.id
    return <li key={comment.id} className="task-comment">
      <span className="task-comment__dot" aria-hidden />
      <div className="task-comment__body">
        <div className="task-comment__meta">
          <strong>{own ? 'Você' : 'Membro do quadro'}</strong>
          <time dateTime={comment.createdAt} title={new Date(comment.createdAt).toLocaleString('pt-BR')}>{formatWhen(comment.createdAt)}</time>
          {!comment.deletedAt && comment.updatedAt !== comment.createdAt && <span title={new Date(comment.updatedAt).toLocaleString('pt-BR')}>· editado</span>}
          {!comment.deletedAt && own && threadsReady && <div className="task-comment__tools">
            <button type="button" className="icon-btn icon-btn--sm" aria-label="Editar comentário" title="Editar" disabled={Boolean(busy)} onClick={() => setDraft(editScope, drafts[editScope] ?? comment.text)}><Pencil size={13} aria-hidden /></button>
            <button type="button" className="icon-btn icon-btn--sm" aria-label="Excluir comentário" title="Excluir" disabled={Boolean(busy)} onClick={() => setRemoving(comment.id)}><Trash2 size={13} aria-hidden /></button>
          </div>}
        </div>
        {comment.deletedAt ? <p className="task-comment__deleted">Comentário excluído.</p> : drafts[editScope] !== undefined
          ? <CommentComposer label="Editar comentário" value={drafts[editScope]} submitLabel="Salvar comentário" disabled={Boolean(busy)} autoFocus onChange={(text) => setDraft(editScope, text)} onSubmit={() => edit(comment)} onCancel={() => discard(editScope)} />
          : <p className="task-comment__text">{comment.text}</p>}
        {errorFor(editScope)}
        {!comment.deletedAt && threadsReady && <button type="button" className="task-comment__action" disabled={Boolean(busy)} onClick={() => setDraft(replyScope, drafts[replyScope] ?? '')}><CornerDownRight size={12} aria-hidden />Responder</button>}
        {removing === comment.id && <div className="task-comment__confirm">
          <span>Excluir este comentário?{replies.length > 0 && ' As respostas serão mantidas.'}</span>
          <button type="button" className="task-comment__action task-comment__action--danger" disabled={Boolean(busy)} onClick={() => remove(comment)}>Excluir</button>
          <button type="button" className="task-comment__action" disabled={Boolean(busy)} onClick={() => { setRemoving(null); setError(null) }}>Cancelar</button>
        </div>}
        {errorFor('delete:' + comment.id)}
        {drafts[replyScope] !== undefined && <CommentComposer label="Sua resposta" value={drafts[replyScope]} submitLabel="Enviar resposta" disabled={Boolean(busy)} autoFocus onChange={(text) => setDraft(replyScope, text)} onSubmit={() => send(replyScope, comment.id)} onCancel={() => discard(replyScope)} />}
        {errorFor(replyScope)}
        {replies.length > 0 && <ol className={'task-comments__replies' + (depth >= 2 ? ' task-comments__replies--flat' : '')} aria-label="Respostas">{replies.map((reply) => renderThread(reply, depth + 1))}</ol>}
      </div>
    </li>
  }

  return <section className="task-comments" aria-label="Comentários da tarefa">
    <div className="tasks__heading"><h4>Comentários</h4><span className="tasks__total">{comments.filter((comment) => !comment.deletedAt).length + (observations ? 1 : 0)}</span></div>
    {status === 'loading' && <p className="notes__status" role="status">Carregando comentários…</p>}
    {status === 'error' && <p className="notes__status" role="alert">Não foi possível carregar os comentários. <button type="button" className="task-comment__action" onClick={() => { setStatus('loading'); setAttempt((value) => value + 1) }}>Tentar novamente</button></p>}
    {status === 'unavailable' && <p className="notes__status" role="status">Os comentários ainda não estão disponíveis neste quadro.</p>}
    {status === 'ready' && <>
      <CommentComposer label="Novo comentário" value={drafts.new ?? ''} submitLabel="Comentar" disabled={Boolean(busy)} onChange={(text) => setDraft('new', text)} onSubmit={() => send('new')} />
      {errorFor('new')}
      {!threadsReady && <p className="notes__status">Respostas e edição ainda não estão disponíveis neste quadro.</p>}
    </>}
    {(observations || trees.length > 0) && <ol className="task-comments__timeline" aria-label="Histórico de comentários">
      {trees.map((tree) => renderThread(tree))}
      {observations && <li className="task-comment"><span className="task-comment__dot" aria-hidden /><div className="task-comment__body"><div className="task-comment__meta"><strong>Observação anterior</strong></div><p className="task-comment__text">{observations}</p></div></li>}
    </ol>}
    {status === 'ready' && !trees.length && !observations && <p className="notes__status">Nenhum comentário ainda.</p>}
  </section>
}
