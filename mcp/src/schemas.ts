// mcp/src/schemas.ts
import { z } from 'zod'
import { parseISODate, toISODate } from '../../src/lib/dates'
import { mcpScopes, priorityOrder, typeLabels, TITLE_MAX, TASK_TEXT_MAX, type CardType } from '../../src/lib/types'

export const scopes = mcpScopes
export type Scope = typeof scopes[number]
export const uuid = z.uuid({ error: 'Informe um UUID válido.' })
export const title = z.string().trim().min(1, 'Informe o título.').max(TITLE_MAX, `O título deve ter até ${TITLE_MAX} caracteres.`)
export const description = z.string().max(TASK_TEXT_MAX, `O texto deve ter até ${TASK_TEXT_MAX} caracteres.`)
export const date = z.iso.date({ error: 'Use uma data válida no formato AAAA-MM-DD.' }).refine((value) => {
  const parsed = parseISODate(value)
  return parsed !== null && toISODate(parsed) === value
}, 'Use uma data compatível com o calendário do app.')
export const priority = z.enum(priorityOrder)
export const cardType = z.enum(Object.keys(typeLabels) as [CardType, ...CardType[]])
export const timezone = z.string().max(100).refine((value) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }).format(); return true } catch { return false }
}, 'Informe um fuso IANA válido, como America/Sao_Paulo.').optional()

export const pageInput = {
  offset: z.number().int().min(0).max(1_000_000).default(0),
  limit: z.number().int().min(1).max(100).default(25),
}
export const cardFields = {
  title,
  description: description.optional(),
  disciplineId: uuid.nullable().optional().describe('Disciplina já cadastrada no quadro; null remove a disciplina.'),
  type: cardType.optional(),
  priority: priority.optional(),
  dueStart: date.nullable().optional(),
  due: date.nullable().optional(),
  // O banco/app limitam a quantidade a 20; o corpo HTTP também tem limite de bytes.
  labels: z.array(z.string()).max(20, 'Use até 20 marcadores.').optional(),
}
export const taskFields = {
  title,
  description: description.optional(),
  due: date.nullable().optional(),
  done: z.boolean().optional(),
}
const nonempty = (value: object) => Object.keys(value).length > 0
export const cardPatch = z.strictObject(cardFields).partial().refine(nonempty, 'Informe ao menos um campo para alterar.')
export const taskPatch = z.strictObject(taskFields).partial().refine(nonempty, 'Informe ao menos um campo para alterar.')

export const identitySchema = z.object({
  id: uuid, user_id: uuid, nome: z.string(), escopos: z.array(z.enum(scopes)),
  board_ids: z.array(uuid).nullable(), expira_em: z.string().nullable(),
})
export type Identity = z.infer<typeof identitySchema>
export const idResult = z.object({ id: uuid })

// Somente os campos efetivamente retornados pela migration 0019.
export const taskRowSchema = z.object({
  id: uuid.optional(), titulo: z.string().optional(), posicao: z.number().optional(),
  concluida: z.boolean(), data_limite: z.string().nullable(),
  descricao: z.string().optional(), observacoes: z.string().optional(),
})
export const cardRowSchema = z.object({
  id: uuid, board_id: uuid, column_id: uuid, posicao: z.number(), titulo: z.string(),
  disciplina: z.string(), discipline_id: uuid.nullable(), tipo: cardType, prioridade: priority,
  data_inicio: z.string().nullable(), data_entrega: z.string().nullable(),
  descricao: z.string().optional(), labels: z.array(z.string()).optional(), tasks: z.array(taskRowSchema),
})
export const columnRowSchema = z.object({ id: uuid, posicao: z.number(), nome: z.string().optional(), cor: z.string().optional() })
export const cardPageSchema = z.object({
  cards: z.array(cardRowSchema), columns: z.array(columnRowSchema),
  total: z.number().int().nonnegative(), next_offset: z.number().int().nonnegative().nullable(),
})
export const boardsSchema = z.array(z.object({
  id: uuid, nome: z.string(), role: z.enum(['owner', 'editor', 'viewer']), columns: z.array(columnRowSchema),
  disciplines: z.array(z.object({ id: uuid, nome: z.string(), icone: z.string(), cor: z.string() })),
}))
export const moveStateSchema = z.object({
  siblings: z.array(z.object({ id: uuid, position: z.number().int() })),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
})
export const commentsPageSchema = z.object({
  comments: z.array(z.object({
    id: uuid, task_id: uuid, author_id: uuid, texto: z.string(), parent_id: uuid.nullable(),
    created_at: z.string(), updated_at: z.string(), deleted_at: z.string().nullable(),
  })),
  total: z.number().int().nonnegative(), next_offset: z.number().int().nonnegative().nullable(),
})
export type CardRow = z.infer<typeof cardRowSchema>
export type ColumnRow = z.infer<typeof columnRowSchema>
