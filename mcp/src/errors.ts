// mcp/src/errors.ts
export class AppError extends Error {
  readonly status: number
  readonly code: string

  constructor(message: string, status = 400, code = 'INVALID_INPUT') {
    super(message)
    this.name = 'AppError'
    this.status = status
    this.code = code
  }
}

export function safeError(error: unknown): AppError {
  // Nunca devolve stack, corpo da RPC ou mensagens arbitrárias do Supabase/SDK.
  return error instanceof AppError ? error : new AppError('Não foi possível concluir a operação.', 500, 'INTERNAL_ERROR')
}

export function databaseError(code: string | undefined, status: number, message?: string): AppError {
  if (code === '28000') return new AppError('Token inválido.', 401, 'INVALID_TOKEN')
  if (['PGRST202', 'PGRST205', '42883', '42P01', '42703'].includes(code ?? '')) {
    return new AppError('O acesso MCP ainda não está ativo. Aplique a migration 0019 no Supabase.', 503, 'MCP_UNAVAILABLE')
  }
  if (code === '42501' || status === 403) {
    return new AppError('Recurso indisponível ou sem permissão para este token.', 403, 'FORBIDDEN')
  }
  if (code === '40001' || code === '40P01') {
    return new AppError('O quadro mudou durante a operação. Consulte os dados e tente novamente.', 409, 'CONFLICT')
  }
  if (code === '23514' && /^Limite atingido: /.test(message ?? '')) {
    return new AppError('Limite de itens atingido. Remova itens pelo app antes de criar outros.', 409, 'QUOTA_EXCEEDED')
  }
  if (['23514', '23502', '23503', '23505', '22023', '22007', '22008', '22P02', '22003'].includes(code ?? '')) {
    return new AppError('Dados inválidos ou recurso indisponível. Confira os campos e os vínculos com o quadro.', 400, 'INVALID_INPUT')
  }
  if (status === 429) return new AppError('Muitas solicitações. Aguarde um minuto e tente novamente.', 429, 'RATE_LIMITED')
  if (code === '57014' || status >= 500) {
    return new AppError('O banco está indisponível ou demorou para responder. Tente novamente em instantes.', 503, 'DATABASE_UNAVAILABLE')
  }
  return new AppError('Não foi possível acessar o banco. Confira a configuração do Worker.', 503, 'DATABASE_UNAVAILABLE')
}
