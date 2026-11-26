import { useCallback, useEffect, useState } from 'react'
import { Copy, Plus, Trash2 } from 'lucide-react'
import { finishTask, isDone, taskSeconds } from '../../lib/insights'
import { priorityLabels, TITLE_MAX, typeLabels, type Card, type CardType, type Column, type Discipline, type Priority, type Task } from '../../lib/types'
import { MiniChico } from '../../mascot/MiniChico'
import { miniState, useCelebration } from '../../state/celebration'
import { catSay, toast } from '../../state/feedback'
import { ConfirmDialog, Dialog } from '../../ui/Dialog'
import { DisciplineSelect } from '../disciplines/DisciplineSelect'
import { DueFields } from './DueFields'
import { NotesSection } from './NotesSection'
import { TaskRow } from './TaskRow'

type Props = {
  card: Card
  columns: Column[]
  boardId: string
  boardName: string
  /** Falso enquanto o banco não tem observações (migration 0012). */
  notesReady: boolean
  taskDetailsReady: boolean
  onNotesCount: (count: number) => void
  disciplines: Discipline[]
  /** Falso enquanto o banco não tem o cadastro de disciplinas: o campo volta a ser texto livre. */
  disciplinesReady: boolean
  onNewDiscipline: (onCreated: (discipline: Discipline) => void) => void
  onManageDisciplines: () => void
  onClose: () => void
  onSave: (card: Card) => Promise<boolean>
  onDelete: () => void
  onDuplicate: () => void
}

const fieldsOf = (card: Card) => JSON.stringify([card.title, card.description, card.disciplineId, card.discipline, card.type, card.priority, card.dueStart, card.due, card.column])

/**
 * Detalhe da demanda. Os campos são salvos pelo botão "Salvar";
 * a lista de tarefas (marcar, adicionar, remover, timer) é salva na hora, como um checklist.
 */
export function CardDialog({ card, columns, boardId, boardName, notesReady, taskDetailsReady, onNotesCount, disciplines, disciplinesReady, onNewDiscipline, onManageDisciplines, onClose, onSave, onDelete, onDuplicate }: Props) {
  const [draft, setDraft] = useState(card)
  const [newTask, setNewTask] = useState('')
  const [dirtyTasks, setDirtyTasks] = useState<string[]>([])
  const [now, setNow] = useState(() => Date.now())
  const [saving, setSaving] = useState(false)
  const [confirm, setConfirm] = useState<'discard' | 'delete' | null>(null)

  const tasks = card.tasks
  const running = tasks.some((task) => task.timerStartedAt)
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])

  const dirty = fieldsOf(draft) !== fieldsOf(card)
  const [notesDirty, setNotesDirty] = useState(false)
  const tasksDirty = dirtyTasks.length > 0
  const onTaskDirty = useCallback((id: string, changed: boolean) => {
    setDirtyTasks((current) => current.includes(id) === changed ? current : changed ? [...current, id] : current.filter((item) => item !== id))
  }, [])
  const invalidRange = Boolean(draft.dueStart && draft.due && draft.dueStart > draft.due)
  const canSave = dirty && draft.title.trim().length > 0 && !invalidRange && !saving && !tasksDirty
  const set = (patch: Partial<Card>) => setDraft((current) => ({ ...current, ...patch }))
  const completed = tasks.filter((task) => task.done).length
  // No detalhe o Chiquinho está sempre de lápis na mão; quando a demanda fecha, ele comemora e fica verde.
  const done = isDone(card, columns)
  const celebrating = useCelebration(card.id, done)

  /** Tarefas são gravadas imediatamente sobre a versão já salva do card (sem levar junto campos em edição). */
  async function persistTasks(next: Task[]) {
    const allDone = next.length > 0 && next.every((task) => task.done)
    const wasDone = tasks.length > 0 && tasks.every((task) => task.done)
    const ok = await onSave({ ...card, tasks: next })
    if (ok && allDone && !wasDone) catSay('Todas as tarefas feitas! Isso merece um sachê.', 'party')
    return ok
  }

  function addTask() {
    const title = newTask.trim().slice(0, TITLE_MAX)
    if (!title) return
    void persistTasks([...tasks, { id: crypto.randomUUID(), title, description: '', observations: '', due: '', done: false, elapsedSeconds: 0, timerStartedAt: null }])
    setNewTask('')
  }

  const changeTask = (id: string, change: (task: Task) => Task) => persistTasks(tasks.map((task) => (task.id === id ? change(task) : task)))
  // Concluir também para o timer (guardando o tempo); desmarcar só reabre a tarefa.
  const toggleTask = (id: string) => changeTask(id, (task) => (task.done ? { ...task, done: false } : finishTask(task)))
  const toggleTimer = (id: string) => changeTask(id, (task) => (task.timerStartedAt ? { ...task, elapsedSeconds: taskSeconds(task), timerStartedAt: null } : { ...task, timerStartedAt: new Date().toISOString() }))

  async function save() {
    if (!canSave) return
    setSaving(true)
    const ok = await onSave({ ...draft, tasks })
    setSaving(false)
    if (ok) { toast.success('Alterações salvas.'); onClose() }
  }

  const requestClose = () => (dirty || notesDirty || tasksDirty ? setConfirm('discard') : onClose())
  const column = columns.find((item) => item.id === draft.column)

  return (
    <>
      <Dialog title={`Demanda: ${card.title}`} size="lg" onClose={requestClose}
        header={<div className="detail__crumbs"><span className={`chip chip--${draft.type}`}>{typeLabels[draft.type]}</span><span>{boardName}</span><span aria-hidden>›</span><span>{column?.title}</span><MiniChico className="detail__cat" size={30} state={miniState({ celebrating, done, working: true })} /></div>}
        footer={<>
          <div className="dialog__footer-start">
            <button type="button" className="btn btn--ghost" onClick={onDuplicate}><Copy size={16} aria-hidden /> Duplicar</button>
            <button type="button" className="btn btn--ghost btn--danger-text" onClick={() => setConfirm('delete')}><Trash2 size={16} aria-hidden /> Excluir</button>
          </div>
          <button type="button" className="btn" onClick={requestClose}>{dirty ? 'Cancelar' : 'Fechar'}</button>
          <button type="button" className="btn btn--primary" onClick={() => void save()} disabled={!canSave}>{saving ? 'Salvando…' : 'Salvar'}</button>
        </>}>
        <div className="detail">
          <section className="detail__main">
            <label className="field">
              <span className="sr-only">Título</span>
              <textarea className="input detail__title" rows={1} maxLength={TITLE_MAX} value={draft.title} placeholder="Título da demanda" aria-invalid={!draft.title.trim()}
                onChange={(event) => set({ title: event.target.value.replace(/\n/g, ' ') })}
                onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void save() } }} />
            </label>
            {!draft.title.trim() && <p className="field__error" role="alert">A demanda precisa de um título.</p>}
            <label className="field">
              <span>Descrição</span>
              <textarea className="input" rows={4} maxLength={5000} value={draft.description} placeholder="Detalhes, links, combinados com o grupo…" onChange={(event) => set({ description: event.target.value })} />
            </label>

            <div className="tasks">
              <div className="tasks__heading">
                <h3>Tarefas</h3>
                <span className="tasks__total">{completed}/{tasks.length}</span>
              </div>
              {tasks.length > 0 && <div className="meter meter--lg" role="progressbar" aria-label="Progresso das tarefas" aria-valuemin={0} aria-valuemax={tasks.length} aria-valuenow={completed}><span style={{ width: `${(completed / tasks.length) * 100}%` }} /></div>}
              <ul className="tasks__list">
                {tasks.map((task) => (
                  <TaskRow key={task.id} task={task} seconds={taskSeconds(task, now)} detailsReady={taskDetailsReady} onDirty={onTaskDirty}
                    onSave={(details) => changeTask(task.id, (current) => ({ ...current, ...details }))}
                    onToggle={() => void toggleTask(task.id)} onTimer={() => void toggleTimer(task.id)} onRemove={() => void persistTasks(tasks.filter((item) => item.id !== task.id))} />
                ))}
              </ul>
              <form className="tasks__add" onSubmit={(event) => { event.preventDefault(); addTask() }}>
                <input className="input" placeholder="Adicionar tarefa…" aria-label="Nova tarefa" maxLength={TITLE_MAX} value={newTask} onChange={(event) => setNewTask(event.target.value)} />
                <button type="submit" className="btn" disabled={!newTask.trim()}><Plus size={16} aria-hidden /> Adicionar</button>
              </form>
            </div>

            {notesReady
              ? <NotesSection boardId={boardId} cardId={card.id} onCount={onNotesCount} onDirty={setNotesDirty} />
              : <p className="notes__status">Observações com imagens ficam disponíveis depois que a migration 0012 for aplicada no Supabase.</p>}
          </section>

          <aside className="detail__side">
            <label className="field"><span>Coluna</span>
              <select className="select" value={draft.column} onChange={(event) => set({ column: event.target.value })}>{columns.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select>
            </label>
            <DueFields dueStart={draft.dueStart} due={draft.due} onChange={set} />
            <label className="field"><span>Tipo</span>
              <select className="select" value={draft.type} onChange={(event) => set({ type: event.target.value as CardType })}>{Object.entries(typeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            </label>
            <label className="field"><span>Prioridade</span>
              <select className="select" value={draft.priority} onChange={(event) => set({ priority: event.target.value as Priority })}>{Object.entries(priorityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            </label>
            <label className="field"><span>Disciplina</span>
              {disciplinesReady ? (
                <DisciplineSelect disciplines={disciplines} value={draft.disciplineId} legacyName={draft.discipline}
                  onChange={(id) => set({ disciplineId: id, discipline: disciplines.find((item) => item.id === id)?.name ?? '' })}
                  onCreate={() => onNewDiscipline((created) => set({ disciplineId: created.id, discipline: created.name }))} onManage={onManageDisciplines} />
              ) : (
                <input className="input" maxLength={120} value={draft.discipline} placeholder="Ex.: Banco de Dados" onChange={(event) => set({ discipline: event.target.value })} />
              )}
            </label>
          </aside>
        </div>
      </Dialog>
      {confirm === 'discard' && <ConfirmDialog title="Descartar alterações?" text={tasksDirty ? 'Há alterações ou comentários nas tarefas que ainda não foram salvos.' : dirty ? 'Você editou esta demanda e ainda não salvou.' : 'Há uma observação escrita que ainda não foi salva.'} confirmLabel="Descartar" danger onClose={() => setConfirm(null)} onConfirm={onClose} />}
      {confirm === 'delete' && <ConfirmDialog title="Excluir esta demanda?" text="Ela some do quadro junto com as tarefas. Você ainda tem alguns segundos para desfazer." confirmLabel="Excluir" danger onClose={() => setConfirm(null)} onConfirm={onDelete} />}
    </>
  )
}
