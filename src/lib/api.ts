import type { SupabaseClient } from '@supabase/supabase-js'
import { addDays, toISODate } from './dates'
import { byPosition, STEP } from './order'
import { AVATAR_PATH, CARD_IMAGE_PATH, parseBlocks, type StoredBlock } from './blocks'
import { safeIcon } from './disciplines'
import { defaultColumns, TASK_TEXT_MAX, type Board, type Card, type CardInput, type Bucket, type CardType, type Column, type Discipline, type DisciplineInput, type Note, type Priority, type Profile, type Task, type TaskComment, type TaskCommentsData, type TelegramSettings, type TelegramStatus } from './types'
import { newestCommentFirst } from './taskComments'
import type { CreatedMcpToken, McpScope, McpToken, McpTokenInput } from './types'
import { friendlyError } from './supabase'

export type CardPatch = Partial<Pick<Card, 'title' | 'description' | 'discipline' | 'disciplineId' | 'type' | 'priority' | 'dueStart' | 'due' | 'labels' | 'column' | 'position'>>
export type ColumnPatch = Partial<Pick<Column, 'title' | 'color' | 'position'>>
export type BoardData = {
  columns: Column[]
  cards: Card[]
  disciplines: Discipline[]
  /** Falso quando o banco ainda não tem a tabela de disciplinas (migration 0011 não aplicada). */
  disciplinesReady: boolean
  /** Falso quando o banco ainda não tem observações e imagens (migration 0012 não aplicada). */
  notesReady: boolean
  /** Descrição e observações das tarefas disponíveis (migration 0015). */
  taskDetailsReady: boolean
}

export type UploadedImage = { blob: Blob; extension: 'webp' | 'jpg' }

/** Tudo que a interface precisa do backend. A autorização real é a RLS do banco. */
export interface Api {
  /** null quando a migration 0019 não está disponível, inclusive no modo demonstração. */
  listMcpTokens(): Promise<McpToken[] | null>
  createMcpToken(input: McpTokenInput): Promise<CreatedMcpToken>
  revokeMcpToken(id: string): Promise<void>
  listBoards(): Promise<Board[]>
  createBoard(name: string): Promise<Board>
  renameBoard(id: string, name: string): Promise<void>
  deleteBoard(id: string): Promise<void>
  loadBoard(id: string): Promise<BoardData>
  createColumn(boardId: string, title: string, color: string, position: number): Promise<Column>
  updateColumn(id: string, patch: ColumnPatch): Promise<void>
  /** Regrava a posição de todas as colunas na ordem informada. */
  reorderColumns(boardId: string, orderedIds: string[]): Promise<void>
  deleteColumn(id: string): Promise<void>
  createCard(boardId: string, input: CardInput & { position: number }): Promise<Card>
  updateCard(id: string, patch: CardPatch): Promise<void>
  saveTasks(cardId: string, tasks: Task[], removedIds: string[]): Promise<void>
  deleteCard(id: string): Promise<void>
  createDiscipline(boardId: string, input: DisciplineInput): Promise<Discipline>
  updateDiscipline(id: string, patch: Partial<DisciplineInput>): Promise<void>
  deleteDiscipline(id: string): Promise<void>
  /** `null` quando o perfil não está disponível (migration 0012 não aplicada). */
  getProfile(): Promise<Profile | null>
  /** Envia a nova foto, troca no perfil e apaga a anterior. Devolve o caminho no bucket. */
  setAvatar(image: UploadedImage): Promise<string>
  removeAvatar(): Promise<void>
  /** Volume do Chiquinho (0 a 100), guardado no perfil. */
  setVolume(volume: number): Promise<void>
  /** Links temporários para arquivos dos buckets privados. */
  signedUrls(bucket: Bucket, paths: string[]): Promise<Record<string, string>>
  uploadCardImage(boardId: string, cardId: string, image: UploadedImage): Promise<string>
  removeImages(bucket: Bucket, paths: string[]): Promise<void>
  listNotes(cardId: string): Promise<Note[]>
  createNote(cardId: string, content: StoredBlock[]): Promise<Note>
  updateNote(id: string, content: StoredBlock[]): Promise<Note>
  deleteNote(id: string): Promise<void>
  /** `null` quando os comentários das tarefas ainda não estão disponíveis (migration 0016). */
  listTaskComments(taskId: string): Promise<TaskCommentsData | null>
  createTaskComment(taskId: string, text: string, parentId?: string): Promise<TaskComment>
  updateTaskComment(id: string, text: string): Promise<TaskComment>
  deleteTaskComment(id: string): Promise<TaskComment>
  /** `null` quando o banco não tem os lembretes (migration 0013 não aplicada). */
  telegramStatus(): Promise<TelegramStatus | null>
  /** Link de uso único que abre o bot já com o código de conexão. */
  telegramConnect(): Promise<string>
  telegramUpdate(settings: TelegramSettings): Promise<void>
  telegramDisconnect(): Promise<void>
  telegramTest(): Promise<void>
  deleteAccount(): Promise<void>
}

/** Erros das funções do Telegram já vêm em português do banco; os demais viram uma frase genérica. */
export class TelegramError extends Error {}

/** Contém somente mensagens selecionadas pelo app, nunca a resposta bruta do banco. */
export class McpError extends Error {}

type McpTokenRow = {
  id: string; nome: string; prefixo: string; escopos: McpScope[]; board_ids: string[] | null
  expira_em: string | null; ultimo_uso_em: string | null; revogado_em: string | null; criado_em: string
}
const toMcpToken = (row: McpTokenRow): McpToken => ({
  id: row.id, name: row.nome, prefix: row.prefixo, scopes: row.escopos, boardIds: row.board_ids,
  expiresAt: row.expira_em, lastUsedAt: row.ultimo_uso_em, revokedAt: row.revogado_em, createdAt: row.criado_em,
})
const missingMcp = (error: { code?: string } | null) => Boolean(error && ['PGRST202', '42883'].includes(error.code ?? ''))
function checkMcp(error: { code?: string; message: string } | null, fallback: string): void {
  if (!error) return
  if (missingMcp(error)) fallback = 'O acesso para IAs ainda não está ativo no servidor. A migration 0019 precisa ser aplicada.'
  else if (error.code === '28000') fallback = 'Sua sessão expirou. Entre novamente.'
  else if (error.code === '42501') fallback = 'Quadro indisponível ou sem permissão. Atualize a lista e tente novamente.'
  else if (error.code === '23514' && error.message === 'Limite atingido: 10 tokens ativos por conta.') fallback = error.message
  else if (error.code === '22023' && [
    'O nome deve ter entre 1 e 80 caracteres.', 'Selecione escopos válidos.',
    'Selecione ao menos um quadro.', 'A validade deve ser uma data futura.',
  ].includes(error.message)) fallback = error.message
  throw new McpError(friendlyError(error, fallback))
}

type Result = { error: { message: string; code?: string } | null }

function check<T extends Result>(result: T): T {
  if (result.error) throw Object.assign(new Error(result.error.message), { code: result.error.code })
  return result
}

type TaskRow = { id: string; titulo: string; descricao?: string | null; observacoes?: string | null; data_limite: string | null; concluida: boolean; tempo_segundos: number | null; timer_iniciado_em: string | null; posicao: number | null; created_at?: string }
type CardRow = { id: string; column_id: string; posicao: number; titulo: string; descricao: string | null; disciplina: string | null; discipline_id?: string | null; notes?: { count: number }[]; tipo: CardType; prioridade: Priority; data_inicio: string | null; data_entrega: string | null; labels: string[] | null; created_at?: string; tasks?: TaskRow[] }
type ColumnRow = { id: string; nome: string; cor: string; posicao: number }
type DisciplineRow = { id: string; nome: string; icone: string; cor: string }
type NoteRow = { id: string; card_id: string; author_id: string; conteudo: unknown; created_at: string; updated_at: string }
type TaskCommentRow = { id: string; task_id: string; author_id: string; texto: string; created_at: string; parent_id?: string | null; updated_at?: string; deleted_at?: string | null }

const NOTE_FIELDS = 'id, card_id, author_id, conteudo, created_at, updated_at'
const TASK_COMMENT_FIELDS = 'id, task_id, author_id, texto, created_at'
const TASK_THREAD_FIELDS = `${TASK_COMMENT_FIELDS}, parent_id, updated_at, deleted_at`
const SIGNED_URL_SECONDS = 3600

const toNote = (row: NoteRow): Note => ({ id: row.id, cardId: row.card_id, authorId: row.author_id, content: parseBlocks(row.conteudo), createdAt: row.created_at, updatedAt: row.updated_at })
const toTaskComment = (row: TaskCommentRow): TaskComment => ({ id: row.id, taskId: row.task_id, authorId: row.author_id, text: row.texto, createdAt: row.created_at, parentId: row.parent_id ?? null, updatedAt: row.updated_at ?? row.created_at, deletedAt: row.deleted_at ?? null })

function commentText(text: string) {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > TASK_TEXT_MAX) throw new Error('O comentário deve ter entre 1 e 5000 caracteres.')
  return trimmed
}

/** Só caminhos no formato esperado de cada bucket chegam ao Storage. */
const validPath = (bucket: Bucket, path: string) => (bucket === 'avatars' ? AVATAR_PATH : CARD_IMAGE_PATH).test(path)

const DISCIPLINE_FIELDS = 'id, nome, icone, cor'

/** Erros do PostgREST/Postgres para tabela ou coluna que ainda não existe. */
const isMissingSchema = (error: { code?: string } | null) => Boolean(error && ['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code ?? ''))
/** Tabela sem permissão para o usuário logado (ex.: profiles antes da 0012). */
const isUnavailable = (error: { code?: string } | null) => isMissingSchema(error) || error?.code === '42501'

/** Volume sempre inteiro entre 0 e 100, venha de onde vier (banco ou tela). */
export function clampVolume(value: unknown): number {
  const number = Math.round(Number(value))
  return Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : 100
}

const CARD_FIELDS = 'id, column_id, posicao, titulo, descricao, disciplina, tipo, prioridade, data_inicio, data_entrega, labels, created_at'
const TASK_FIELDS = 'id, titulo, data_limite, concluida, tempo_segundos, timer_iniciado_em, posicao, created_at'

function toTask(row: TaskRow): Task {
  return { id: row.id, title: row.titulo, description: row.descricao ?? '', observations: row.observacoes ?? '', due: row.data_limite ?? '', done: row.concluida, elapsedSeconds: row.tempo_segundos ?? 0, timerStartedAt: row.timer_iniciado_em }
}

function toCard(row: CardRow): Card {
  const tasks = [...(row.tasks ?? [])].sort((a, b) => (a.posicao ?? 0) - (b.posicao ?? 0) || (a.created_at ?? '').localeCompare(b.created_at ?? ''))
  return {
    id: row.id,
    column: row.column_id,
    position: row.posicao,
    title: row.titulo,
    description: row.descricao ?? '',
    disciplineId: row.discipline_id ?? null,
    discipline: row.disciplina ?? '',
    type: row.tipo,
    priority: row.prioridade,
    dueStart: row.data_inicio ?? '',
    due: row.data_entrega ?? '',
    labels: row.labels ?? [],
    tasks: tasks.map(toTask),
    notesCount: row.notes?.[0]?.count ?? 0,
  }
}

/** A cor vai para um `style`; só aceitamos hexadecimal, venha de onde vier (banco ou tela). */
export function safeColor(value: unknown): string {
  return typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value) ? value : '#a8a29e'
}

const toDiscipline = (row: DisciplineRow): Discipline => ({ id: row.id, name: row.nome, icon: safeIcon(row.icone), color: safeColor(row.cor) })

const toColumn = (row: ColumnRow): Column => ({ id: row.id, title: row.nome, color: safeColor(row.cor), position: row.posicao })

function cardPatchToRow(patch: CardPatch, withDisciplineId: boolean) {
  const row: Record<string, unknown> = {}
  if (withDisciplineId && patch.disciplineId !== undefined) row.discipline_id = patch.disciplineId
  if (patch.title !== undefined) row.titulo = patch.title
  if (patch.description !== undefined) row.descricao = patch.description
  if (patch.discipline !== undefined) row.disciplina = patch.discipline
  if (patch.type !== undefined) row.tipo = patch.type
  if (patch.priority !== undefined) row.prioridade = patch.priority
  if (patch.dueStart !== undefined) row.data_inicio = patch.dueStart || null
  if (patch.due !== undefined) row.data_entrega = patch.due || null
  if (patch.labels !== undefined) row.labels = patch.labels
  if (patch.column !== undefined) row.column_id = patch.column
  if (patch.position !== undefined) row.posicao = patch.position
  return row
}

const taskToRow = (cardId: string, withDetails: boolean) => (task: Task, index: number) => ({
  id: task.id,
  card_id: cardId,
  titulo: task.title,
  ...(withDetails ? { descricao: task.description, observacoes: task.observations } : {}),
  data_limite: task.due || null,
  concluida: task.done,
  tempo_segundos: task.elapsedSeconds,
  timer_iniciado_em: task.timerStartedAt,
  posicao: (index + 1) * STEP,
})

export function createSupabaseApi(client: SupabaseClient, userId: string): Api {
  // Descoberto em `loadBoard`: enquanto a migration 0011 não existir no banco, o app segue
  // funcionando com a disciplina em texto, sem enviar a coluna nova.
  let disciplinesReady = true
  let notesReady = true
  let notesProbed = false
  let taskDetailsReady = true
  let taskDetailsProbed = false
  let taskThreadsReady = true
  const commentFields = (): string => taskThreadsReady ? TASK_THREAD_FIELDS : TASK_COMMENT_FIELDS
  // Vira falso se o banco ainda não tiver a coluna do volume (migration 0018 não aplicada).
  let volumeReady = true
  const cardFields = () => (disciplinesReady ? `${CARD_FIELDS}, discipline_id` : CARD_FIELDS)
  const storage = (bucket: Bucket) => client.storage.from(bucket)

  async function removePaths(bucket: Bucket, paths: string[]) {
    const valid = paths.filter((path) => validPath(bucket, path))
    for (let index = 0; index < valid.length; index += 100) {
      const { error } = await storage(bucket).remove(valid.slice(index, index + 100))
      if (error) throw error
    }
  }

  /** Apaga uma pasta inteira do bucket (até 2 níveis). Limpeza "melhor esforço": nunca impede a exclusão principal. */
  async function removeFolder(bucket: Bucket, prefix: string) {
    if (!notesReady) return
    try {
      const files: string[] = []
      const walk = async (folder: string, depth: number) => {
        const { data, error } = await storage(bucket).list(folder, { limit: 1000 })
        if (error) return
        for (const item of data ?? []) {
          const path = `${folder}/${item.name}`
          if (item.id) files.push(path)
          else if (depth < 2) await walk(path, depth + 1)
        }
      }
      await walk(prefix, 0)
      await removePaths(bucket, files)
    } catch { /* arquivos órfãos não afetam o uso; ver README */ }
  }

  async function upload(bucket: Bucket, path: string, image: UploadedImage) {
    const { error } = await storage(bucket).upload(path, image.blob, { contentType: image.extension === 'jpg' ? 'image/jpeg' : 'image/webp', cacheControl: '3600', upsert: false })
    if (error) throw error
    return path
  }

  return {
    async listBoards() {
      const { data } = check(await client.from('boards').select('id, nome').order('created_at', { ascending: true }))
      return ((data ?? []) as { id: string; nome: string }[]).map((row) => ({ id: row.id, name: row.nome }))
    },

    async createBoard(name) {
      // As colunas padrão e o vínculo de dono são criados pelo trigger `handle_new_board`.
      const { data } = check(await client.from('boards').insert({ nome: name, owner_id: userId }).select('id, nome').single())
      const row = data as { id: string; nome: string }
      return { id: row.id, name: row.nome }
    },

    async renameBoard(id, name) {
      check(await client.from('boards').update({ nome: name }).eq('id', id))
    },

    async deleteBoard(id) {
      await removeFolder('card-images', id)
      check(await client.from('boards').delete().eq('id', id))
    },

    async loadBoard(id) {
      // Colunas, disciplinas e a sondagem das observações não dependem uma da outra: vão juntas,
      // e o quadro abre em duas idas ao servidor em vez de quatro. A sondagem só se repete
      // enquanto a tabela não existir (depois de confirmada, ela não some).
      const [columnsResult, found, probe, taskProbe] = await Promise.all([
        client.from('columns').select('id, nome, cor, posicao').eq('board_id', id).order('posicao', { ascending: true }),
        client.from('disciplines').select(DISCIPLINE_FIELDS).eq('board_id', id).order('nome', { ascending: true }),
        notesProbed ? null : client.from('notes').select('id').limit(0),
        taskDetailsProbed ? null : client.from('tasks').select('descricao, observacoes').limit(0),
      ])
      let columnRows = check(columnsResult).data
      if (!columnRows?.length) {
        const created = check(await client.from('columns').insert(defaultColumns.map((column, index) => ({ board_id: id, nome: column.title, cor: column.color, posicao: (index + 1) * STEP }))).select('id, nome, cor, posicao'))
        columnRows = created.data
      }
      disciplinesReady = !isMissingSchema(found.error)
      if (disciplinesReady) check(found)
      const disciplines = disciplinesReady ? ((found.data ?? []) as DisciplineRow[]).map(toDiscipline) : []

      if (probe) {
        notesReady = !isMissingSchema(probe.error)
        notesProbed = notesReady
      }

      if (taskProbe) {
        taskDetailsReady = !isMissingSchema(taskProbe.error)
        if (taskDetailsReady) check(taskProbe)
        taskDetailsProbed = taskDetailsReady
      }
      const taskFields = taskDetailsReady ? `${TASK_FIELDS}, descricao, observacoes` : TASK_FIELDS
      const { data: cardRows } = check(await client.from('cards').select(`${cardFields()}, tasks(${taskFields})${notesReady ? ', notes(count)' : ''}`).eq('board_id', id).order('posicao', { ascending: true }).order('created_at', { ascending: true }))
      return {
        columns: ((columnRows ?? []) as ColumnRow[]).map(toColumn),
        cards: ((cardRows ?? []) as unknown as CardRow[]).map(toCard),
        disciplines,
        disciplinesReady,
        notesReady,
        taskDetailsReady,
      }
    },

    async createColumn(boardId, title, color, position) {
      const { data } = check(await client.from('columns').insert({ board_id: boardId, nome: title, cor: safeColor(color), posicao: position }).select('id, nome, cor, posicao').single())
      return toColumn(data as ColumnRow)
    },

    async updateColumn(id, patch) {
      const row: Record<string, unknown> = {}
      if (patch.title !== undefined) row.nome = patch.title
      if (patch.color !== undefined) row.cor = safeColor(patch.color)
      if (patch.position !== undefined) row.posicao = patch.position
      check(await client.from('columns').update(row).eq('id', id))
    },

    async reorderColumns(boardId, orderedIds) {
      // `unique (board_id, posicao)`: primeiro tira todas do caminho (negativas), depois grava as finais.
      for (const [index, id] of orderedIds.entries()) check(await client.from('columns').update({ posicao: -(index + 1) }).eq('id', id).eq('board_id', boardId))
      for (const [index, id] of orderedIds.entries()) check(await client.from('columns').update({ posicao: (index + 1) * STEP }).eq('id', id).eq('board_id', boardId))
    },

    async deleteColumn(id) {
      const { data } = check(await client.from('cards').delete().eq('column_id', id).select('id, board_id'))
      check(await client.from('columns').delete().eq('id', id))
      for (const card of (data ?? []) as { id: string; board_id: string }[]) await removeFolder('card-images', `${card.board_id}/${card.id}`)
    },

    async createCard(boardId, input) {
      const { data } = check(await client.from('cards').insert({ board_id: boardId, ...cardPatchToRow(input, disciplinesReady) }).select(cardFields()).single())
      const card = toCard(data as unknown as CardRow)
      if (input.tasks.length) check(await client.from('tasks').insert(input.tasks.map(taskToRow(card.id, taskDetailsReady))))
      return { ...card, tasks: input.tasks, notesCount: 0 }
    },

    async updateCard(id, patch) {
      check(await client.from('cards').update(cardPatchToRow(patch, disciplinesReady)).eq('id', id))
    },

    async saveTasks(cardId, tasks, removedIds) {
      // Grava primeiro, apaga depois: uma falha no meio nunca deixa o card sem tarefas.
      if (!taskDetailsReady && tasks.some((task) => task.description || task.observations)) throw new Error('Os detalhes das tarefas ainda não estão disponíveis neste quadro.')
      if (tasks.length) check(await client.from('tasks').upsert(tasks.map(taskToRow(cardId, taskDetailsReady)), { onConflict: 'id' }))
      if (removedIds.length) check(await client.from('tasks').delete().in('id', removedIds).eq('card_id', cardId))
    },

    async deleteCard(id) {
      const { data } = check(await client.from('cards').delete().eq('id', id).select('board_id'))
      const boardId = (data as { board_id: string }[] | null)?.[0]?.board_id
      if (boardId) await removeFolder('card-images', `${boardId}/${id}`)
    },

    async createDiscipline(boardId, input) {
      const { data } = check(await client.from('disciplines').insert({ board_id: boardId, nome: input.name, icone: safeIcon(input.icon), cor: safeColor(input.color) }).select(DISCIPLINE_FIELDS).single())
      return toDiscipline(data as DisciplineRow)
    },

    async updateDiscipline(id, patch) {
      const row: Record<string, unknown> = {}
      if (patch.name !== undefined) row.nome = patch.name
      if (patch.icon !== undefined) row.icone = safeIcon(patch.icon)
      if (patch.color !== undefined) row.cor = safeColor(patch.color)
      check(await client.from('disciplines').update(row).eq('id', id))
      // O nome também fica copiado no card (coluna de texto antiga); mantém a cópia em dia.
      if (patch.name !== undefined) check(await client.from('cards').update({ disciplina: patch.name }).eq('discipline_id', id))
    },

    async deleteDiscipline(id) {
      check(await client.from('cards').update({ disciplina: '' }).eq('discipline_id', id))
      check(await client.from('disciplines').delete().eq('id', id))
    },

    async getProfile() {
      let result = await client.from('profiles').select(volumeReady ? 'avatar_url, chiquinho_volume' : 'avatar_url').eq('id', userId).maybeSingle()
      if (volumeReady && result.error?.code === '42703') {
        // Banco sem a coluna do volume (migration 0018): o resto do perfil continua valendo.
        volumeReady = false
        result = await client.from('profiles').select('avatar_url').eq('id', userId).maybeSingle()
      }
      if (isUnavailable(result.error)) return null
      if (result.error) throw result.error
      const row = result.data as unknown as { avatar_url: string | null; chiquinho_volume?: number | null } | null
      const path = row?.avatar_url ?? null
      const volume = volumeReady ? clampVolume(row?.chiquinho_volume ?? 100) : null
      return { avatarPath: path && AVATAR_PATH.test(path) ? path : null, volume }
    },

    async setVolume(volume) {
      if (!volumeReady) return
      const { error } = await client.from('profiles').upsert({ id: userId, chiquinho_volume: clampVolume(volume) }, { onConflict: 'id' })
      if (isUnavailable(error)) { volumeReady = false; return }
      if (error) throw error
    },

    async setAvatar(image) {
      const previous = (await this.getProfile())?.avatarPath ?? null
      const path = await upload('avatars', `${userId}/${crypto.randomUUID()}.${image.extension}`, image)
      const { error } = await client.from('profiles').upsert({ id: userId, avatar_url: path }, { onConflict: 'id' })
      if (error) {
        await removePaths('avatars', [path]).catch(() => {})
        throw error
      }
      if (previous) await removePaths('avatars', [previous]).catch(() => {})
      return path
    },

    async removeAvatar() {
      const previous = (await this.getProfile())?.avatarPath ?? null
      check(await client.from('profiles').upsert({ id: userId, avatar_url: null }, { onConflict: 'id' }))
      if (previous) await removePaths('avatars', [previous]).catch(() => {})
    },

    async signedUrls(bucket, paths) {
      const valid = [...new Set(paths)].filter((path) => validPath(bucket, path))
      if (!valid.length) return {}
      const { data, error } = await storage(bucket).createSignedUrls(valid, SIGNED_URL_SECONDS)
      if (error) throw error
      const urls: Record<string, string> = {}
      for (const item of data ?? []) if (item.path && item.signedUrl && !item.error) urls[item.path] = item.signedUrl
      return urls
    },

    async uploadCardImage(boardId, cardId, image) {
      return upload('card-images', `${boardId}/${cardId}/${crypto.randomUUID()}.${image.extension}`, image)
    },

    async removeImages(bucket, paths) {
      await removePaths(bucket, paths)
    },

    async listNotes(cardId) {
      const { data } = check(await client.from('notes').select(NOTE_FIELDS).eq('card_id', cardId).order('created_at', { ascending: false }))
      return ((data ?? []) as NoteRow[]).map(toNote)
    },

    async createNote(cardId, content) {
      const { data } = check(await client.from('notes').insert({ card_id: cardId, conteudo: content }).select(NOTE_FIELDS).single())
      return toNote(data as NoteRow)
    },

    async updateNote(id, content) {
      const { data } = check(await client.from('notes').update({ conteudo: content }).eq('id', id).select(NOTE_FIELDS).single())
      return toNote(data as NoteRow)
    },

    async deleteNote(id) {
      check(await client.from('notes').delete().eq('id', id))
    },

    async listTaskComments(taskId) {
      const comments: TaskComment[] = []
      const pageSize = 500
      taskThreadsReady = true
      for (let offset = 0; ; offset += pageSize) {
        const read = () => client.from('task_comments').select(commentFields()).eq('task_id', taskId)
          .order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + pageSize - 1).returns<TaskCommentRow[]>()
        let result = await read()
        if (isMissingSchema(result.error) && taskThreadsReady) {
          taskThreadsReady = false
          result = await read()
        }
        if (isMissingSchema(result.error)) return null
        const rows = (check(result).data ?? []) as TaskCommentRow[]
        comments.push(...rows.map(toTaskComment))
        if (rows.length < pageSize) return { comments, threadsReady: taskThreadsReady }
      }
    },

    async createTaskComment(taskId, text, parentId) {
      if (parentId && !taskThreadsReady) throw new Error('As respostas ainda não estão disponíveis neste quadro.')
      const { data } = check(await client.from('task_comments').insert({ task_id: taskId, texto: commentText(text), ...(parentId ? { parent_id: parentId } : {}) }).select(commentFields()).single<TaskCommentRow>())
      return toTaskComment(data as TaskCommentRow)
    },

    async updateTaskComment(id, text) {
      const { data } = check(await client.from('task_comments').update({ texto: commentText(text) }).eq('id', id).select(TASK_THREAD_FIELDS).single())
      return toTaskComment(data as TaskCommentRow)
    },

    async deleteTaskComment(id) {
      const { data } = check(await client.from('task_comments').update({ deleted_at: new Date().toISOString() }).eq('id', id).select(TASK_THREAD_FIELDS).single())
      return toTaskComment(data as TaskCommentRow)
    },

    async telegramStatus() {
      const { data, error } = await client.rpc('telegram_status')
      if (error && ['PGRST202', '42883'].includes(error.code ?? '')) return null
      if (error) throw error
      const value = data as Partial<TelegramStatus>
      return {
        configured: Boolean(value.configured), linked: Boolean(value.linked), username: value.username ?? null, firstName: value.firstName ?? null,
        enabled: value.enabled !== false, remindHour: Number(value.remindHour ?? 19), daysAhead: Number(value.daysAhead ?? 2), timezone: String(value.timezone ?? 'America/Sao_Paulo'),
      }
    },

    async listMcpTokens() {
      const { data, error } = await client.rpc('list_mcp_tokens')
      if (missingMcp(error)) return null
      checkMcp(error, 'Não foi possível carregar os tokens.')
      return ((data ?? []) as McpTokenRow[]).map(toMcpToken)
    },
    async createMcpToken(input) {
      const { data, error } = await client.rpc('create_mcp_token', {
        nome: input.name.trim(), escopos: input.scopes, board_ids: input.boardIds, expira_em: input.expiresAt,
      })
      checkMcp(error, 'Não foi possível confirmar a criação. Atualize a lista antes de tentar novamente; se o token foi criado sem ser exibido, revogue-o.')
      const value = data as { id?: string; token?: string; prefixo?: string } | null
      if (!value?.id || !/^ugd_[0-9a-f]{64}$/.test(value.token ?? '') || value.prefixo !== value.token?.slice(0, 12)) {
        throw new McpError('O servidor retornou um token inesperado. Atualize a lista e revogue o token criado antes de tentar novamente.')
      }
      return { id: value.id, token: value.token!, prefix: value.prefixo! }
    },
    async revokeMcpToken(id) {
      const { error } = await client.rpc('revoke_mcp_token', { id })
      checkMcp(error, 'Não foi possível revogar o token. Tente novamente.')
    },

    async telegramConnect() {
      const { data, error } = await client.rpc('telegram_connect')
      if (error) throw new TelegramError(error.code === 'P0001' ? error.message : 'Não foi possível gerar o link de conexão.')
      const url = (data as { url?: string } | null)?.url ?? ''
      if (!/^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\?start=[a-f0-9]{32}$/.test(url)) throw new TelegramError('O link de conexão veio num formato inesperado.')
      return url
    },

    async telegramUpdate(settings) {
      const { error } = await client.rpc('telegram_update_settings', { p_enabled: settings.enabled, p_remind_hour: settings.remindHour, p_days_ahead: settings.daysAhead, p_timezone: settings.timezone })
      if (error) throw new TelegramError(error.code === '22023' ? error.message : 'Não foi possível salvar os lembretes.')
    },

    async telegramDisconnect() {
      const { error } = await client.rpc('telegram_disconnect')
      if (error) throw new TelegramError('Não foi possível desconectar o Telegram.')
    },

    async telegramTest() {
      const { error } = await client.rpc('telegram_send_test')
      if (error) throw new TelegramError(['P0002', 'P0003'].includes(error.code ?? '') ? error.message : 'Não foi possível enviar a mensagem de teste.')
    },

    async deleteAccount() {
      // Apaga os arquivos antes: depois que a conta some, as policies do Storage não deixam mais.
      const { data } = await client.from('boards').select('id').eq('owner_id', userId)
      for (const board of (data ?? []) as { id: string }[]) await removeFolder('card-images', board.id)
      await removeFolder('avatars', userId)
      check(await client.rpc('delete_my_account'))
    },
  }
}

/* ------------------------------ Modo demonstração ------------------------------ */

let demoCounter = 0
const demoId = (prefix: string) => `${prefix}-${(demoCounter += 1)}`

type DemoBoard = Board & Omit<BoardData, 'disciplinesReady' | 'notesReady' | 'taskDetailsReady'>

/** Ids no formato uuid (as pastas de imagem usam o id), mas estáveis entre recargas do modo demo. */
let demoUuidCounter = 0
const demoUuid = () => `00000000-0000-4000-8000-${String((demoUuidCounter += 1)).padStart(12, '0')}`

function seedBoard(name: string, withCards: boolean): DemoBoard {
  const columns: Column[] = defaultColumns.map((column, index) => ({ id: demoId('col'), title: column.title, color: column.color, position: (index + 1) * STEP }))
  const day = (offset: number) => toISODate(addDays(new Date(), offset))
  const task = (title: string, done = false): Task => ({ id: demoId('task'), title, description: '', observations: '', due: '', done, elapsedSeconds: 0, timerStartedAt: null })
  const names: [string, Discipline['icon'], string][] = [['Banco de Dados', 'database', '#3b82f6'], ['Estruturas de Dados', 'puzzle', '#b7c95a'], ['Metodologia', 'graduation', '#a8a29e'], ['Compiladores', 'braces', '#f5a524'], ['Engenharia de Software', 'layers', '#a78bfa'], ['Inteligência Artificial', 'brain', '#ec4899']]
  const disciplines: Discipline[] = !withCards ? [] : names.map(([name, icon, color]) => ({ id: demoId('disc'), name, icon, color }))
  const base = { description: '', labels: [], dueStart: '', disciplineId: null as string | null, notesCount: 0 }
  const cards: Card[] = !withCards ? [] : [
    { ...base, id: demoUuid(), column: columns[0].id, position: 1000, title: 'Prova de Banco de Dados', description: 'Revisar normalização, SQL e transações.', discipline: 'Banco de Dados', type: 'prova', priority: 'alta', due: day(6), tasks: [task('Revisar material'), task('Resolver exercícios')] },
    { ...base, id: demoUuid(), column: columns[0].id, position: 2000, title: 'Lista de exercícios 3', discipline: 'Estruturas de Dados', type: 'exercicios', priority: 'media', due: day(-1), tasks: [] },
    { ...base, id: demoUuid(), column: columns[0].id, position: 3000, title: 'Ler capítulo 4', discipline: 'Metodologia', type: 'leitura', priority: 'baixa', due: '', tasks: [] },
    { ...base, id: demoUuid(), column: columns[1].id, position: 1000, title: 'Trabalho de Compiladores', description: 'Implementar o analisador léxico e entregar o relatório.', discipline: 'Compiladores', type: 'trabalho', priority: 'urgente', due: day(1), tasks: [task('Definir gramática', true), task('Implementar lexer', true), task('Escrever relatório')] },
    { ...base, id: demoUuid(), column: columns[1].id, position: 2000, title: 'Projeto integrador: protótipo', discipline: 'Engenharia de Software', type: 'projeto', priority: 'alta', dueStart: day(2), due: day(12), tasks: [task('Wireframes', true), task('Tela de login'), task('Apresentação')] },
    { ...base, id: demoUuid(), column: columns[2].id, position: 1000, title: 'Seminário de IA', description: 'Preparar apresentação sobre redes neurais.', discipline: 'Inteligência Artificial', type: 'seminario', priority: 'media', due: day(4), tasks: [task('Escolher referências', true), task('Montar slides')] },
    { ...base, id: demoUuid(), column: columns[3].id, position: 1000, title: 'Ler artigo científico', discipline: 'Metodologia', type: 'leitura', priority: 'baixa', due: day(-3), tasks: [task('Fazer anotações', true)] },
  ]
  cards.forEach((card) => { card.disciplineId = disciplines.find((item) => item.name === card.discipline)?.id ?? null })
  if (withCards) cards[3].notesCount = 1
  return { id: demoUuid(), name, columns, cards, disciplines }
}

/** Backend em memória para desenvolvimento e testes. Nada é persistido. */
export function createDemoApi(options: { empty?: boolean } = {}): Api {
  const boards: DemoBoard[] = [seedBoard('Demandas do semestre', !options.empty)]
  // Arquivos "enviados" ficam só na memória do navegador.
  const files = new Map<string, string>()
  let avatarPath: string | null = null
  let volume = 100
  let telegram: TelegramStatus = { configured: true, linked: false, username: null, firstName: null, enabled: true, remindHour: 19, daysAhead: 2, timezone: 'America/Sao_Paulo' }
  const notes: Note[] = []
  const taskComments: TaskComment[] = []
  if (!options.empty) {
    const compiladores = boards[0].cards[3]
    const when = new Date(Date.now() - 26 * 3600 * 1000).toISOString()
    notes.push({ id: demoUuid(), cardId: compiladores.id, authorId: 'demo', createdAt: when, updatedAt: when, content: [{ type: 'text', text: 'O professor disse que o relatório pode ter no máximo 5 páginas.\nUsar o modelo da ABNT que está no Moodle.' }] })
  }
  const store = (path: string, blob: Blob) => {
    files.set(path, typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : '')
    return path
  }
  const find = (id: string) => {
    const board = boards.find((item) => item.id === id)
    if (!board) throw new Error('Quadro não encontrado')
    return board
  }
  const findCard = (id: string) => {
    for (const board of boards) {
      const card = board.cards.find((item) => item.id === id)
      if (card) return { board, card }
    }
    throw new Error('Demanda não encontrada')
  }
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

  return {
    async listBoards() { return boards.map(({ id, name }) => ({ id, name })) },
    async createBoard(name) { const board = seedBoard(name, false); boards.push(board); return { id: board.id, name } },
    async renameBoard(id, name) { find(id).name = name },
    async deleteBoard(id) { boards.splice(boards.findIndex((item) => item.id === id), 1) },
    async loadBoard(id) { const board = find(id); return clone({ columns: [...board.columns].sort(byPosition), cards: [...board.cards].sort(byPosition), disciplines: board.disciplines, disciplinesReady: true, notesReady: true, taskDetailsReady: true }) },
    async createColumn(boardId, title, color, position) { const column = { id: demoId('col'), title, color, position }; find(boardId).columns.push(column); return { ...column } },
    async updateColumn(id, patch) { for (const board of boards) { const column = board.columns.find((item) => item.id === id); if (column) Object.assign(column, patch) } },
    async reorderColumns(boardId, orderedIds) { find(boardId).columns.forEach((column) => { column.position = (orderedIds.indexOf(column.id) + 1) * STEP }) },
    async deleteColumn(id) { for (const board of boards) { board.columns = board.columns.filter((item) => item.id !== id); board.cards = board.cards.filter((item) => item.column !== id) } },
    async createCard(boardId, input) { const card: Card = clone({ ...input, id: demoUuid(), notesCount: 0 }); find(boardId).cards.push(card); return clone(card) },
    async updateCard(id, patch) { Object.assign(findCard(id).card, patch) },
    async saveTasks(cardId, tasks) { findCard(cardId).card.tasks = clone(tasks) },
    async deleteCard(id) { const { board } = findCard(id); board.cards = board.cards.filter((item) => item.id !== id) },
    async createDiscipline(boardId, input) { const discipline = { ...input, id: demoId('disc') }; find(boardId).disciplines.push(discipline); return { ...discipline } },
    async updateDiscipline(id, patch) { for (const board of boards) { const discipline = board.disciplines.find((item) => item.id === id); if (discipline) Object.assign(discipline, patch) } },
    async deleteDiscipline(id) { for (const board of boards) { board.disciplines = board.disciplines.filter((item) => item.id !== id); board.cards.forEach((card) => { if (card.disciplineId === id) { card.disciplineId = null; card.discipline = '' } }) } },
    async getProfile() { return { avatarPath, volume } },
    async setVolume(value) { volume = clampVolume(value) },
    async setAvatar(image) { avatarPath = store(`${demoUuid()}/${demoUuid()}.${image.extension}`, image.blob); return avatarPath },
    async removeAvatar() { avatarPath = null },
    async signedUrls(_bucket, paths) { return Object.fromEntries(paths.filter((path) => files.get(path)).map((path) => [path, files.get(path) as string])) },
    async uploadCardImage(boardId, cardId, image) { return store(`${boardId}/${cardId}/${demoUuid()}.${image.extension}`, image.blob) },
    async removeImages(_bucket, paths) { paths.forEach((path) => files.delete(path)) },
    async listNotes(cardId) { return clone(notes.filter((note) => note.cardId === cardId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))) },
    async createNote(cardId, content) {
      const now = new Date().toISOString()
      const note: Note = { id: demoUuid(), cardId, authorId: 'demo', content: clone(content), createdAt: now, updatedAt: now }
      notes.push(note)
      return clone(note)
    },
    async updateNote(id, content) {
      const note = notes.find((item) => item.id === id)
      if (!note) throw new Error('Observação não encontrada')
      Object.assign(note, { content: clone(content), updatedAt: new Date().toISOString() })
      return clone(note)
    },
    async deleteNote(id) { notes.splice(notes.findIndex((item) => item.id === id), 1) },
    async listTaskComments(taskId) {
      return { comments: clone(taskComments.filter((comment) => comment.taskId === taskId).sort(newestCommentFirst)), threadsReady: true }
    },
    async createTaskComment(taskId, text, parentId) {
      if (!boards.some((board) => board.cards.some((card) => card.tasks.some((task) => task.id === taskId)))) throw new Error('Tarefa não encontrada')
      if (parentId && !taskComments.some((comment) => comment.id === parentId && comment.taskId === taskId && !comment.deletedAt)) throw new Error('Comentário de origem indisponível')
      const now = new Date().toISOString()
      const comment: TaskComment = { id: demoUuid(), taskId, authorId: 'demo', parentId: parentId ?? null, text: commentText(text), createdAt: now, updatedAt: now, deletedAt: null }
      taskComments.push(comment)
      return clone(comment)
    },
    async updateTaskComment(id, text) {
      const comment = taskComments.find((item) => item.id === id && item.authorId === 'demo' && !item.deletedAt)
      if (!comment) throw new Error('Comentário indisponível')
      Object.assign(comment, { text: commentText(text), updatedAt: new Date().toISOString() })
      return clone(comment)
    },
    async deleteTaskComment(id) {
      const comment = taskComments.find((item) => item.id === id && item.authorId === 'demo' && !item.deletedAt)
      if (!comment) throw new Error('Comentário indisponível')
      const now = new Date().toISOString()
      Object.assign(comment, { text: 'Comentário excluído.', deletedAt: now, updatedAt: now })
      return clone(comment)
    },
    async telegramStatus() { return { ...telegram } },
    async listMcpTokens() { return null },
    async createMcpToken() { throw new McpError('Tokens reais não estão disponíveis no modo demonstração.') },
    async revokeMcpToken() { throw new McpError('Tokens reais não estão disponíveis no modo demonstração.') },
    async telegramConnect() {
      // No modo demo, a conta "conecta" sozinha alguns segundos depois de abrir o link.
      window.setTimeout(() => { telegram = { ...telegram, linked: true, username: 'visitante', firstName: 'Visitante' } }, 2500)
      return 'https://t.me/UgdChiquinhoBot?start=00000000000000000000000000000000'
    },
    async telegramUpdate(settings) { telegram = { ...telegram, ...settings } },
    async telegramDisconnect() { telegram = { ...telegram, linked: false, username: null, firstName: null } },
    async telegramTest() { if (!telegram.linked) throw new TelegramError('Telegram não conectado') },
    async deleteAccount() { throw new Error('Indisponível no modo demonstração') },
  }
}
