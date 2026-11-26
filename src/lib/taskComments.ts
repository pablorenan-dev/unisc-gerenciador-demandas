import type { TaskComment } from './types'

export const newestCommentFirst = (a: TaskComment, b: TaskComment) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
export type CommentThread = { comment: TaskComment; replies: CommentThread[] }

/** Mantém respostas junto ao pai e oculta exclusões sem conversa abaixo. */
export function commentThreads(comments: TaskComment[]): CommentThread[] {
  const nodes = new Map(comments.map((comment) => [comment.id, { comment, replies: [] } as CommentThread]))
  const roots: CommentThread[] = []
  for (const node of nodes.values()) {
    const parent = node.comment.parentId ? nodes.get(node.comment.parentId) : null
    if (parent) parent.replies.push(node)
    else roots.push(node)
  }
  const visible = (list: CommentThread[]): CommentThread[] => list
    .map((node) => ({ ...node, replies: visible(node.replies) }))
    .filter((node) => !node.comment.deletedAt || node.replies.length > 0)
    .sort((a, b) => newestCommentFirst(a.comment, b.comment))
  return visible(roots)
}
