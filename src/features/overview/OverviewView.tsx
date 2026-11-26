import { useMemo, useState } from 'react'
import { AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, CircleDashed, Plus } from 'lucide-react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { dueLabel, isWeekend, parseISODate } from '../../lib/dates'
import { briefing, cardDueLabel, cardDueTone, isDone, summarize } from '../../lib/insights'
import type { Card } from '../../lib/types'
import { Chiquinho } from '../../mascot/Chiquinho'
import { DisciplineIcon } from '../disciplines/DisciplineIcon'
import { useAuth } from '../../state/auth'
import type { BoardContext } from '../shell/BoardLayout'

function greeting(now = new Date()) {
  const hour = now.getHours()
  return hour < 5 ? 'Boa madrugada' : hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite'
}

/** Visão geral: responde "o que eu preciso focar agora?" antes de mostrar qualquer número. */
export function OverviewView() {
  const { store, board, openCard, openNew, setFilters, clearFilters, openDisciplines } = useOutletContext<BoardContext>()
  const { user } = useAuth()
  const navigate = useNavigate()
  const [weekendMode] = useState(() => isWeekend() || new Date().getDay() === 5)
  const summary = useMemo(() => summarize(store.cards, store.columns), [store.cards, store.columns])
  const brief = briefing(summary)
  const focus: Card[] = [...summary.late, ...summary.today, ...summary.extended, ...summary.week].slice(0, 8)
  const kanban = `/q/${board.id}/kanban`
  const openCards = useMemo(() => store.cards.filter((card) => !isDone(card, store.columns)), [store.cards, store.columns])
  const openFiltered = (status: 'open' | 'done') => { clearFilters(); setFilters({ status }); navigate(kanban) }

  return (
    <div className="overview">
      <section className="hero">
        <Chiquinho mood={brief.mood} size={112} alt="" />
        <div className="hero__text">
          <p className="eyebrow">{greeting()}, {user?.name.split(' ')[0]}</p>
          <h1>{brief.title}</h1>
          <p>{brief.text}</p>
        </div>
        <div className="hero__actions">
          <button type="button" className="btn btn--primary" onClick={() => openNew()}><Plus size={18} aria-hidden /> Nova demanda</button>
          <button type="button" className="btn" onClick={() => navigate(`/q/${board.id}/foco`)}>{weekendMode ? 'Plano do fim de semana' : 'Plano de foco'} <ArrowRight size={16} aria-hidden /></button>
        </div>
      </section>

      <section className="stats" aria-label="Resumo do quadro">
        <button type="button" className="stat" onClick={() => openFiltered('open')}><CircleDashed size={20} aria-hidden /><strong>{summary.open}</strong><span>Abertas</span></button>
        <div className={`stat ${summary.late.length ? 'stat--danger' : ''}`}><AlertTriangle size={20} aria-hidden /><strong>{summary.late.length}</strong><span>Atrasadas</span></div>
        {summary.extended.length > 0 && <div className="stat stat--extended"><CalendarClock size={20} aria-hidden /><strong>{summary.extended.length}</strong><span>Atrasadas · tarefas em dia</span></div>}
        <button type="button" className="stat" onClick={() => navigate(`/q/${board.id}/calendario`)}><CalendarClock size={20} aria-hidden /><strong>{summary.today.length + summary.week.length}</strong><span>Próximos 7 dias</span></button>
        <button type="button" className="stat stat--ok" onClick={() => openFiltered('done')}><CheckCircle2 size={20} aria-hidden /><strong>{summary.done}</strong><span>Concluídas</span></button>
      </section>

      <div className="overview__grid">
        <section className="panel">
          <header className="panel__header"><div><p className="eyebrow">Foco agora</p><h2>Atrasadas e próximas entregas</h2></div></header>
          {focus.length === 0 ? (
            <div className="panel__empty"><Chiquinho mood={summary.total ? 'happy' : 'sleepy'} size={56} /><p>{summary.total ? 'Nada com prazo nos próximos 7 dias.' : 'Sem demandas ainda.'}{summary.undated > 0 && ` ${summary.undated} sem data definida.`}</p></div>
          ) : (
            <ul className="focus-list">
              {focus.map((card) => {
                const date = parseISODate(card.due)
                return (
                  <li key={card.id}>
                    <button type="button" className="focus-item" onClick={() => openCard(card.id)}>
                      <span className={`datebox datebox--${cardDueTone(card)}`} aria-hidden><strong>{date?.getDate()}</strong><small>{date?.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}</small></span>
                      <span className="focus-item__text"><strong>{card.title}</strong><small>{card.discipline || 'Sem disciplina'}</small></span>
                      <span className={`due due--${cardDueTone(card)}`}>{cardDueLabel(card)}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <div className="overview__side">
        <section className="panel">
          <header className="panel__header"><div><p className="eyebrow">Andamento</p><h2>{summary.progress}% concluído</h2></div></header>
          <div className="meter meter--lg" role="progressbar" aria-label="Demandas concluídas" aria-valuemin={0} aria-valuemax={100} aria-valuenow={summary.progress}><span style={{ width: `${summary.progress}%` }} /></div>
          <ul className="bars">
            {store.columns.map((column) => {
              const count = store.cards.filter((card) => card.column === column.id).length
              return (
                <li key={column.id}>
                  <span className="bars__label"><i style={{ background: column.color }} aria-hidden />{column.title}</span>
                  <span className="bars__track" aria-hidden><span style={{ width: `${summary.total ? (count / summary.total) * 100 : 0}%`, background: column.color }} /></span>
                  <span className="bars__count">{count}</span>
                </li>
              )
            })}
          </ul>
        </section>

        <section className="panel">
          <header className="panel__header panel__header--row">
            <div><p className="eyebrow">Disciplinas</p><h2>{store.disciplines.length ? 'Suas matérias' : 'Cadastre suas matérias'}</h2></div>
            <button type="button" className="btn btn--sm" onClick={openDisciplines}>{store.disciplines.length ? 'Gerenciar' : 'Cadastrar'}</button>
          </header>
          {store.disciplines.length === 0 ? (
            <p className="panel__hint">Cada disciplina ganha um ícone e uma cor, e passa a aparecer nos cards e nos filtros.</p>
          ) : (
            <ul className="disc-summary">
              {store.disciplines.map((discipline) => {
                const mine = openCards.filter((card) => card.disciplineId === discipline.id)
                const next = mine.map((card) => card.due).filter(Boolean).sort()[0]
                return (
                  <li key={discipline.id}>
                    <button type="button" className="disc-summary__item" onClick={() => { clearFilters(); setFilters({ discipline: discipline.name }); navigate(kanban) }}>
                      <DisciplineIcon icon={discipline.icon} color={discipline.color} size={34} />
                      <span className="disc-summary__text">
                        <strong>{discipline.name}</strong>
                        <small>{mine.length === 0 ? 'Nada em aberto' : `${mine.length} ${mine.length === 1 ? 'aberta' : 'abertas'}`}{next ? ` · próxima: ${dueLabel(next).toLowerCase()}` : ''}</small>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
        </div>
      </div>
    </div>
  )
}
