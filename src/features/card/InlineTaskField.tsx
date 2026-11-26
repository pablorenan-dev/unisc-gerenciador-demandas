import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'

type Props = {
  name: string
  label: string
  value: string
  children: ReactNode
  kind?: 'text' | 'date' | 'multiline'
  maxLength?: number
  disabled?: boolean
  onSave: (value: string) => Promise<boolean>
  onDirty: (name: string, dirty: boolean) => void
}

export function InlineTaskField({ name, label, value, children, kind = 'text', maxLength, disabled, onSave, onDirty }: Props) {
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const dirty = draft !== null && draft !== value
  useEffect(() => { onDirty(name, dirty || saving) }, [name, dirty, saving, onDirty])
  useEffect(() => () => onDirty(name, false), [name, onDirty])

  function close() { setDraft(null); setError(false); requestAnimationFrame(() => trigger.current?.focus()) }
  async function save(next = draft) {
    if (saving || next === null || (name === 'title' && !next.trim())) return
    if (next === value) { close(); return }
    setSaving(true)
    setError(false)
    try {
      if (await onSave(name === 'title' ? next.trim() : next)) close()
      else setError(true)
    } catch { setError(true) }
    finally { setSaving(false) }
  }

  return <div className={`task-inline task-inline--${name}`}>
    {draft === null ? <button ref={trigger} type="button" className="task-inline__value" aria-label={`Editar ${label.toLocaleLowerCase('pt-BR')}`} title="Clique para editar" disabled={disabled} onClick={() => setDraft(value)}>{children}</button> :
      <form className="task-inline__editor" data-inline-editor onSubmit={(event) => { event.preventDefault(); void save() }} onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!saving) close() }
        if (kind === 'multiline' && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void save() }
      }}>
        {kind === 'multiline'
          ? <textarea className="input task-inline__input" aria-label={label} rows={1} maxLength={maxLength} value={draft} disabled={saving} autoFocus onChange={(event) => setDraft(event.target.value)} />
          : <input className="input task-inline__input" type={kind} aria-label={label} required={name === 'title'} maxLength={maxLength} value={draft} disabled={saving} autoFocus onChange={(event) => setDraft(event.target.value)} />}
        <button type="submit" className="icon-btn icon-btn--sm task-inline__save" aria-label={`Salvar ${label.toLocaleLowerCase('pt-BR')}`} title="Salvar" disabled={saving || (name === 'title' && !draft.trim())}><Check size={15} aria-hidden /></button>
        <button type="button" className="icon-btn icon-btn--sm" aria-label={`Cancelar edição de ${label.toLocaleLowerCase('pt-BR')}`} title="Cancelar" disabled={saving} onClick={close}><X size={15} aria-hidden /></button>
        {kind === 'date' && value && <button type="button" className="task-comment__action" disabled={saving} onClick={() => { setDraft(''); void save('') }}>Remover prazo</button>}
      </form>}
    {error && <p className="field__error" role="alert">Não foi possível salvar. Seu texto foi mantido; tente novamente.</p>}
  </div>
}
