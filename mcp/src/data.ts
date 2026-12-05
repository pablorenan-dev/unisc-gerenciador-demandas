// mcp/src/data.ts
import { summarize, buildPlan, cardDueLabel, cardDueTone, isDone, type PlanItem } from '../../src/lib/insights'
import { parseISODate, toISODate } from '../../src/lib/dates'
import { byPosition } from '../../src/lib/order'
import type { Card, Column } from '../../src/lib/types'
import { AppError } from './errors'
import { RpcClient } from './rpc'
import { cardPageSchema, type CardRow, type ColumnRow } from './schemas'

/** Injeta o dia de calendário do usuário nas funções compartilhadas, sem mudar
 * TZ global nem depender do UTC do Worker. Meio-dia evita bordas de horário de verão. */
export function calendarNow(timeZone: string, instant = new Date()): Date {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(instant)
    const part = (name: Intl.DateTimeFormatPartTypes) => Number(parts.find((item) => item.type === name)?.value)
    return new Date(part('year'), part('month') - 1, part('day'), 12)
  } catch {
    throw new AppError('O fuso horário do Worker é inválido.', 503, 'INVALID_TIMEZONE')
  }
}

export function toCard(row: CardRow): Card {
  return {
    id: row.id, column: row.column_id, position: row.posicao, title: row.titulo,
    description: row.descricao ?? '', disciplineId: row.discipline_id, discipline: row.disciplina,
    type: row.tipo, priority: row.prioridade, dueStart: row.data_inicio ?? '', due: row.data_entrega ?? '',
    labels: row.labels ?? [], notesCount: 0,
    tasks: row.tasks.map((task) => ({
      id: task.id ?? '', title: task.titulo ?? '', description: task.descricao ?? '',
      observations: task.observacoes ?? '', due: task.data_limite ?? '', done: task.concluida,
      // Campos exigidos pelo modelo compartilhado; nunca são expostos como dados reais.
      elapsedSeconds: 0, timerStartedAt: null,
    })),
  }
}

/** O foco precisa apenas de: alguma concluída, primeira pendente e extremos de
 * prazo das pendentes. Esses representantes preservam isDone/cardDueTone/buildPlan.
 * Evita reter até 400 mil tarefas em memória num quadro no limite das cotas.
 * A leitura detalhada e list_cards continuam usando todas as tarefas da página. */
export function toFocusCard(row: CardRow): Card {
  let done = -1
  let pending = -1
  let earliest = -1
  let latest = -1
  row.tasks.forEach((task, index) => {
    if (task.concluida) {
      if (done < 0) done = index
    } else {
      if (pending < 0) pending = index
      if (task.data_limite && parseISODate(task.data_limite)) {
        if (earliest < 0 || task.data_limite < row.tasks[earliest].data_limite!) earliest = index
        if (latest < 0 || task.data_limite > row.tasks[latest].data_limite!) latest = index
      }
    }
  })
  const indices = [...new Set([done, pending, earliest, latest])].filter((index) => index >= 0).sort((a, b) => a - b)
  return toCard({ ...row, tasks: indices.map((index) => row.tasks[index]) })
}

export function toColumns(rows: ColumnRow[]): Column[] {
  return rows.map((row) => ({ id: row.id, position: row.posicao, title: row.nome ?? '', color: row.cor ?? '' }))
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
}

export function compactCard(card: Card, now: Date) {
  return {
    id: card.id, columnId: card.column, title: card.title,
    disciplineId: card.disciplineId, discipline: card.discipline,
    type: card.type, priority: card.priority, dueStart: card.dueStart || null, due: card.due || null,
    dueTone: cardDueTone(card, now), dueLabel: cardDueLabel(card, now),
  }
}

export function listedCard(card: Card, columns: Column[], now: Date) {
  return {
    ...compactCard(card, now), position: card.position, description: card.description, labels: card.labels,
    status: isDone(card, columns) ? 'done' : 'open',
    taskCount: card.tasks.length, completedTaskCount: card.tasks.filter((task) => task.done).length,
  }
}

export async function loadFocusBoard(rpc: RpcClient, name: 'mcp_get_overview' | 'mcp_get_focus_plan', boardId: string) {
  const cards: Card[] = []
  const seen = new Set<string>()
  let columns: Column[] = []
  let offset = 0
  let expectedTotal: number | undefined
  let previousColumns: string | undefined
  for (let page = 0; page < 20; page++) {
    const result = await rpc.call(name, { p_board_id: boardId, p_offset: offset, p_limit: 100 }, cardPageSchema)
    if (result.total > 2000) throw new AppError('Este quadro excede a cota de 2000 demandas. Use list_cards para consultar por páginas.', 409, 'BOARD_TOO_LARGE')
    const columnState = JSON.stringify(result.columns)
    if ((expectedTotal !== undefined && expectedTotal !== result.total)
      || (previousColumns !== undefined && previousColumns !== columnState)) {
      throw new AppError('O quadro mudou durante a leitura. Tente novamente.', 409, 'CONFLICT')
    }
    expectedTotal = result.total
    previousColumns = columnState
    columns = toColumns(result.columns)
    for (const row of result.cards) {
      if (seen.has(row.id)) throw new AppError('O quadro mudou durante a leitura. Tente novamente.', 409, 'CONFLICT')
      seen.add(row.id)
      cards.push(toFocusCard(row))
    }
    if (result.next_offset === null) {
      if (cards.length !== expectedTotal) throw new AppError('O quadro mudou durante a leitura. Tente novamente.', 409, 'CONFLICT')
      return { cards: cards.sort(byPosition), columns }
    }
    if (result.next_offset <= offset) break
    offset = result.next_offset
  }
  throw new AppError('Não foi possível obter todas as páginas do quadro. Tente novamente.', 502, 'INVALID_DATABASE_RESPONSE')
}

function pageOf<T>(items: T[], offset: number, limit: number) {
  return { items: items.slice(offset, offset + limit), total: items.length, nextOffset: offset + limit < items.length ? offset + limit : null }
}

export function overview(cards: Card[], columns: Column[], now: Date, timeZone: string, offset: number, limit: number) {
  const result = summarize(cards, columns, now)
  const section = (items: Card[]) => pageOf(items.map((card) => compactCard(card, now)), offset, limit)
  return {
    timezone: timeZone, today: toISODate(now),
    counts: { total: result.total, done: result.done, open: result.open, undated: result.undated, progress: result.progress },
    overdue: section(result.late), extended: section(result.extended), dueToday: section(result.today), upcoming: section(result.week),
  }
}

export function focusPlan(cards: Card[], columns: Column[], now: Date, timeZone: string, offset: number, limit: number) {
  const result = buildPlan(cards, columns, now)
  const section = (items: PlanItem[]) => pageOf(items.map((item) => ({
    card: compactCard(item.card, now),
    nextTask: item.nextTask ? { id: item.nextTask.id, title: item.nextTask.title, due: item.nextTask.due || null } : null,
    // spentSeconds é omitido: timers estão fora da v1 e não vieram da RPC.
  })), offset, limit)
  return {
    timezone: timeZone, today: toISODate(now), weekend: result.weekend, total: result.total,
    overdue: section(result.overdue), extended: section(result.extended), upcoming: section(result.upcoming), advance: section(result.advance),
  }
}
