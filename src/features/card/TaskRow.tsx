import { useCallback, useEffect, useId, useState } from 'react'
import { CalendarDays, Check, ChevronDown, Pause, Play, X } from 'lucide-react'
import { dueLabel, dueTone, formatDuration, formatShort } from '../../lib/dates'
import { TASK_TEXT_MAX, TITLE_MAX, type Task } from '../../lib/types'
import { MiniChico } from '../../mascot/MiniChico'
import { miniState, useCelebration } from '../../state/celebration'
import { InlineTaskField } from './InlineTaskField'
import { TaskComments } from './TaskComments'

type Props = {
  task: Task
  seconds: number
  detailsReady: boolean
  onSave: (details: Partial<Pick<Task, 'title' | 'description' | 'due'>>) => Promise<boolean>
  onDirty: (id: string, dirty: boolean) => void
  onToggle: () => void
  onTimer: () => void
  onRemove: () => void
}

/** Editores e conversas ficam montados depois da primeira expansão, preservando rascunhos. */
export function TaskRow({ task, seconds, detailsReady, onSave, onDirty, onToggle, onTimer, onRemove }: Props) {
  const [expanded, setExpanded] = useState(false)
  const [opened, setOpened] = useState(false)
  const [dirtyFields, setDirtyFields] = useState<string[]>([])
  const [commentsDirty, setCommentsDirty] = useState(false)
  const panelId = useId()
  const toggleId = useId()
  const dirty = dirtyFields.length > 0 || commentsDirty
  const timing = Boolean(task.timerStartedAt)
  const celebrating = useCelebration(task.id, task.done)
  const fieldDirty = useCallback((name: string, changed: boolean) => {
    setDirtyFields((current) => current.includes(name) === changed ? current : changed ? [...current, name] : current.filter((item) => item !== name))
  }, [])
  useEffect(() => { onDirty(task.id, dirty) }, [task.id, dirty, onDirty])
  useEffect(() => () => onDirty(task.id, false), [task.id, onDirty])

  return <li className={`task ${task.done ? 'task--done' : ''} ${celebrating ? 'task--celebrate' : ''} ${expanded ? 'task--expanded' : ''}`}>
    <div className="task__row">
      <button type="button" role="checkbox" aria-checked={task.done} aria-label={task.title} className="check" onClick={onToggle}>{task.done && <Check size={14} aria-hidden />}</button>
      <div className="task__summary">
        <InlineTaskField name="title" label="Título da tarefa" value={task.title} maxLength={TITLE_MAX} onDirty={fieldDirty} onSave={(title) => onSave({ title })}>
          <span className="task__title">{task.title}</span>
        </InlineTaskField>
      </div>
      <MiniChico className="task__cat" size={24} state={miniState({ celebrating, done: task.done, working: timing })} />
      <span className={`task__time ${timing ? 'task__time--on' : ''}`}>{formatDuration(seconds)}</span>
      <button type="button" className="icon-btn icon-btn--sm" aria-label={timing ? `Pausar timer de ${task.title}` : `Iniciar timer de ${task.title}`} title={timing ? 'Pausar timer' : 'Iniciar timer'} onClick={onTimer}>
        {timing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
      </button>
      <button type="button" className="icon-btn icon-btn--sm" aria-label={`Remover tarefa ${task.title}`} onClick={onRemove}><X size={16} aria-hidden /></button>
    </div>
    <div className="task__toolbar">
      <button id={toggleId} type="button" className="task__expand" aria-label={`${expanded ? 'Recolher' : 'Expandir'} tarefa ${task.title}`} aria-expanded={expanded} aria-controls={panelId}
        onClick={() => { setOpened(true); setExpanded((current) => !current) }}>
        <ChevronDown size={14} aria-hidden /><span>{expanded ? 'Recolher' : 'Detalhes e comentários'}</span>
      </button>
      <InlineTaskField name="due" label="Prazo da tarefa" kind="date" value={task.due} onDirty={fieldDirty} onSave={(due) => onSave({ due })}>
        <span className={`task__due ${!task.done ? `task__due--${dueTone(task.due)}` : ''}`} title={dueLabel(task.due)}><CalendarDays size={12} aria-hidden />{task.due ? <time dateTime={task.due}>{formatShort(task.due)}</time> : 'Sem prazo'}</span>
      </InlineTaskField>
      {dirty && <span className="task__unsaved">Não salvo</span>}
    </div>
    <div id={panelId} hidden={!expanded} role="region" aria-labelledby={toggleId}>
      {opened && <div className="task__expanded">
        <InlineTaskField name="description" label="Descrição da tarefa" kind="multiline" value={task.description} maxLength={TASK_TEXT_MAX} disabled={!detailsReady} onDirty={fieldDirty} onSave={(description) => onSave({ description })}>
          <span className={!task.description ? 'task-inline__placeholder' : undefined}>{task.description || 'Adicionar descrição…'}</span>
        </InlineTaskField>
        {!detailsReady && <p className="notes__status">A descrição ainda não está disponível neste quadro.</p>}
        <TaskComments taskId={task.id} observations={task.observations} onDirty={setCommentsDirty} />
      </div>}
    </div>
  </li>
}
