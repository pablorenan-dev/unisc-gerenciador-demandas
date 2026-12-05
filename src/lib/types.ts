import type { StoredBlock } from './blocks'
import type { DisciplineIcon } from './disciplines'

export type Priority = 'baixa' | 'media' | 'alta' | 'urgente' | 'critica'
export type CardType = 'trabalho' | 'prova' | 'seminario' | 'leitura' | 'projeto' | 'exercicios' | 'estudo' | 'outro'

export type Task = {
  id: string
  title: string
  description: string
  observations: string
  /** Dia de entrega (AAAA-MM-DD); vazio significa sem prazo. Independente do prazo da demanda. */
  due: string
  done: boolean
  elapsedSeconds: number
  timerStartedAt: string | null
}

export type Card = {
  id: string
  column: string
  position: number
  title: string
  description: string
  /** Disciplina cadastrada no quadro (ou `null`). */
  disciplineId: string | null
  /** Nome da disciplina. Preenchido a partir do cadastro; em cards antigos pode ser texto livre. */
  discipline: string
  type: CardType
  priority: Priority
  /** Datas no formato AAAA-MM-DD; string vazia significa "sem data". */
  dueStart: string
  due: string
  labels: string[]
  tasks: Task[]
  /** Quantidade de observações (as observações em si são carregadas ao abrir o card). */
  notesCount: number
}

export type Note = { id: string; cardId: string; authorId: string; content: StoredBlock[]; createdAt: string; updatedAt: string }
export type TaskComment = { id: string; taskId: string; authorId: string; parentId: string | null; text: string; createdAt: string; updatedAt: string; deletedAt: string | null }
export type TaskCommentsData = { comments: TaskComment[]; threadsReady: boolean }
/** `volume`: 0 a 100; `null` quando o banco ainda não guarda o volume (migration 0018 não aplicada). */
export type Profile = { avatarPath: string | null; volume: number | null }
export type Bucket = 'avatars' | 'card-images'

export type TelegramSettings = { enabled: boolean; remindHour: number; daysAhead: number; timezone: string }
export type TelegramStatus = TelegramSettings & { configured: boolean; linked: boolean; username: string | null; firstName: string | null }

export const mcpScopes = ['boards:read', 'cards:read', 'cards:write', 'cards:delete', 'tasks:read', 'tasks:write', 'comments:read', 'comments:write', 'focus:read'] as const
export type McpScope = typeof mcpScopes[number]
export const MCP_TOKEN_NAME_MAX = 80
export const MCP_ACTIVE_TOKEN_LIMIT = 10
/** Metadados públicos da RPC; nunca contém segredo ou hash. */
export type McpToken = {
  id: string
  name: string
  prefix: string
  scopes: McpScope[]
  boardIds: string[] | null
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
}
export type McpTokenInput = Pick<McpToken, 'name' | 'scopes' | 'boardIds' | 'expiresAt'>
/** Resposta exclusiva da criação; manter somente na memória do diálogo. */
export type CreatedMcpToken = { id: string; token: string; prefix: string }

export type Discipline = { id: string; name: string; icon: DisciplineIcon; color: string }
export type DisciplineInput = Omit<Discipline, 'id'>

export type Column = { id: string; title: string; color: string; position: number }
export type Board = { id: string; name: string }

export type CardInput = Omit<Card, 'id' | 'position'> & { position?: number }

export const TITLE_MAX = 200
export const TASK_TEXT_MAX = 5000
export const COLUMN_TITLE_MAX = 80
export const BOARD_NAME_MAX = 120
export const DISCIPLINE_NAME_MAX = 120

export const typeLabels: Record<CardType, string> = {
  trabalho: 'Trabalho',
  prova: 'Prova',
  seminario: 'Seminário',
  leitura: 'Leitura',
  projeto: 'Projeto',
  exercicios: 'Exercícios',
  estudo: 'Estudo',
  outro: 'Outro',
}

export const priorityLabels: Record<Priority, string> = {
  baixa: 'Baixa',
  media: 'Média',
  alta: 'Alta',
  urgente: 'Urgente',
  critica: 'Crítica',
}

export const priorityOrder: Priority[] = ['critica', 'urgente', 'alta', 'media', 'baixa']

export const columnColors = ['#a8a29e', '#f5a524', '#f97316', '#ef6351', '#ec4899', '#a78bfa', '#6366f1', '#3b82f6', '#22b8cf', '#14b8a6', '#b7c95a', '#22c55e']

export const defaultColumns = [
  { title: 'A fazer', color: '#a8a29e' },
  { title: 'Em andamento', color: '#f5a524' },
  { title: 'Em revisão', color: '#a78bfa' },
  { title: 'Concluído', color: '#b7c95a' },
]
