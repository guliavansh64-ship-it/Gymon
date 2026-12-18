// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import itPack from '../locales/it.js'
import { _setLangState } from '../lib/i18n-core.js'
import GymonLogoPicker from './GymonLogoPicker.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mounted = []
function renderPicker(initialS = {}, props = {}) {
  let state = structuredClone(initialS)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  const update = mut => {
    const next = structuredClone(state)
    mut(next)
    state = next
    act(() => { root.render(<GymonLogoPicker S={state} update={update} {...props} />) })
  }
  act(() => { root.render(<GymonLogoPicker S={state} update={update} {...props} />) })
  return { host, getState: () => state }
}

afterEach(() => {
  vi.useRealTimers()
  act(() => {
    mounted.splice(0).forEach(({ root, host }) => {
      root.unmount()
      host.remove()
    })
  })
  _setLangState('en', {}, null, null)
})

describe('GymonLogoPicker', () => {
  it('translates picker copy, logo labels, and seasonal windows into Italian', () => {
    _setLangState('it', itPack, null, null)
    const { host } = renderPicker({ seasonal: { logoTheme: 'summer' } })

    expect(host.textContent).toContain(itPack['Logo switches automatically for each season and festival, or pick one below to preview.'])
    expect(host.textContent).toContain(itPack['Match accent color to active logo'])
    expect(host.textContent).toContain(itPack['Auto changes theme color with each season and festival.'])
    expect(host.textContent).toContain(itPack['Summer'])
    expect(host.textContent).toContain(itPack['Apr – Jun'])
    expect(host.querySelector('[role="radiogroup"]').getAttribute('aria-label')).toBe(itPack['GymOn seasonal logos'])
  })

  it('lets the user select a logo, reset to Auto, and toggle logo color matching', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 12)) // June 15: outside December
    const { host, getState } = renderPicker({})

    const radios = [...host.querySelectorAll('[role="radio"]')]
    expect(radios.some(r => r.textContent.includes('Christmas'))).toBe(false)

    const proTile = radios.find(r => r.textContent.includes('GymOn Pro'))
    act(() => { proTile.click() })
    expect(getState().seasonal.logoTheme).toBe('pro')
    expect(host.querySelector('[role="radio"][aria-checked="true"]').textContent).toContain('GymOn Pro')

    const autoBtn = [...host.querySelectorAll('button')].find(b => b.textContent === 'Auto')
    act(() => { autoBtn.click() })
    expect(getState().seasonal.logoTheme).toBe('auto')

    const segBtns = [...host.querySelectorAll('.seg button')]
    act(() => { segBtns.find(b => b.textContent === 'Off').click() })
    expect(getState().seasonal.logoColors).toBe(false)
    act(() => { segBtns.find(b => b.textContent === 'On').click() })
    expect(getState().seasonal.logoColors).toBe(true)
    act(() => { segBtns.find(b => b.textContent === 'Auto').click() })
    expect('logoColors' in getState().seasonal).toBe(false)
  })

  it('expands inline from compact mode when seasonal module is off (no onOpenAll)', () => {
    const { host, getState } = renderPicker({ modules: { seasonal: false } }, { compact: true })
    const btn = [...host.querySelectorAll('button')].find(b => b.textContent === 'Customize')
    expect(btn).toBeTruthy()
    act(() => { btn.click() })
    expect(host.querySelector('[role="radiogroup"]')).toBeTruthy()
    const customTile = [...host.querySelectorAll('[role="radio"]')].find(r => r.textContent.includes('Custom'))
    act(() => { customTile.click() })
    expect(getState().seasonal.logoTheme).toBe('custom')
  })
})
