import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { catSay, resetFeedback } from '../state/feedback'
import { getPrefs, setPrefs } from '../state/prefs'
import { Companion } from './Companion'

vi.mock('./voice', () => ({ meow: vi.fn() }))

afterEach(() => { resetFeedback(); vi.useRealTimers(); vi.restoreAllMocks() })

const cat = () => screen.getByRole('button', { name: 'Fazer carinho no Chiquinho' }).querySelector('.cat')!

describe('humor do Chiquinho no canto', () => {
  it('troca imediatamente para desconfiado mesmo durante a fala inicial do quadro', () => {
    const { rerender } = render(<Companion fallbackMood="worried" />)
    act(() => catSay('Uma demanda atrasada.', null, 7000))
    expect(cat()).toHaveClass('cat--worried')
    rerender(<Companion fallbackMood="skeptical" />)
    expect(screen.getByRole('status')).toHaveTextContent('Uma demanda atrasada.')
    expect(cat()).toHaveClass('cat--skeptical')
    expect(cat().querySelector('img')).toHaveAttribute('src', expect.stringContaining('desconfiado'))
    rerender(<Companion fallbackMood="worried" />)
    expect(cat()).toHaveClass('cat--worried')
  })

  it('mantém a foto desconfiada durante as frases automáticas', () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const before = getPrefs()
    setPrefs({ chatter: true })
    const { unmount } = render(<Companion fallbackMood="skeptical" />)
    act(() => vi.advanceTimersByTime(15000))
    expect(screen.getByRole('status').textContent).not.toBe('')
    expect(cat()).toHaveClass('cat--skeptical')
    unmount()
    setPrefs(before)
  })

  it('reage ao carinho e depois retorna ao estado desconfiado', () => {
    vi.useFakeTimers()
    render(<Companion fallbackMood="skeptical" />)
    fireEvent.click(screen.getByRole('button', { name: 'Fazer carinho no Chiquinho' }))
    expect(cat()).toHaveClass('cat--happy')
    act(() => vi.advanceTimersByTime(2300))
    expect(cat()).toHaveClass('cat--skeptical')
  })
})
