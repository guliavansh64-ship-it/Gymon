import { useState } from 'react'
import { t } from '../lib/i18n.js'
import { seasonNow, useSeasonDay } from '../lib/season-clock.js'
import { logoColorsMode, resolveGymonLogo, shownGymonLogos } from '../lib/gymon-logos.js'
import { Button, Segmented } from './ui.jsx'

export default function GymonLogoPicker({ S = {}, update, compact = false, onOpenAll = null }) {
  useSeasonDay()
  const [expanded, setExpanded] = useState(false)
  const now = seasonNow()
  const active = resolveGymonLogo(S, now)
  const manual = S?.seasonal?.logoTheme || 'auto'
  const isAuto = !manual || manual === 'auto'
  const colorMode = logoColorsMode(S)
  const logos = shownGymonLogos(now)

  const pick = id => update?.(s => {
    s.seasonal = { ...(s.seasonal || {}), logoTheme: id }
  })

  const setColorMode = v => update?.(s => {
    const next = { ...(s.seasonal || {}) }
    if (v === 'auto') delete next.logoColors
    else next.logoColors = v
    s.seasonal = next
  })

  if (compact && !expanded) {
    return (
      <div className="card" style={{ marginTop: 12 }}>
        <div className="gymon-logo-head">
          <div className="gymon-logo-cur">
            <img src={active.src} alt={t(active.label)} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 'var(--fs-subhead)' }}>GymOn · {t(active.label)}</div>
              <div className="dim small">
                {isAuto ? `${t('Auto')} (${t(active.windowLabel)})` : t(active.windowLabel)}
              </div>
            </div>
          </div>
          {onOpenAll ? (
            <Button size="sm" onClick={onOpenAll}>{t('Seasonal themes')}</Button>
          ) : (
            <Button size="sm" onClick={() => setExpanded(true)}>{t('Customize')}</Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="gymon-logo-head">
        <div className="gymon-logo-cur">
          <img src={active.src} alt={t(active.label)} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 'var(--fs-subhead)' }}>GymOn · {t(active.label)}</div>
            <div className="dim small">
              {isAuto ? `${t('Auto')} · ${t(active.windowLabel)}` : t(active.windowLabel)}
            </div>
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <Button size="sm" variant={isAuto ? 'primary' : undefined} onClick={() => pick('auto')}>
            {t('Auto')}
          </Button>
          {compact && (
            <Button size="sm" onClick={() => setExpanded(false)}>{t('Done')}</Button>
          )}
        </div>
      </div>

      <div className="dim small" style={{ marginBottom: 10 }}>
        {t('Logo switches automatically for each season and festival, or pick one below to preview.')}
      </div>

      <div className="gymon-logo-grid" role="radiogroup" aria-label={t('GymOn seasonal logos')}>
        {logos.map(item => {
          const selected = !isAuto ? manual === item.id : active.id === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className={'gymon-logo-tile' + (selected ? ' on' : '')}
              style={{ '--tile-hex': item.hex }}
              onClick={() => pick(item.id)}
            >
              <img src={item.src} alt="" width="48" height="48" draggable="false" />
              <span className="gymon-logo-tile-name">{t(item.label)}</span>
              <span className="gymon-logo-tile-win">{t(item.windowLabel)}</span>
            </button>
          )
        })}
      </div>

      <div className="row between" style={{ marginTop: 12, paddingTop: 10, borderTop: 'var(--hair) solid var(--sep)', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <div className="small muted">{t('Match accent color to active logo')}</div>
          <div className="dim small">
            {colorMode === 'auto'
              ? t('Auto changes theme color with each season and festival.')
              : colorMode === true
                ? t('Always matches the selected logo color.')
                : t('Keeps your chosen Accent color.')}
          </div>
        </div>
        <Segmented
          className="seg-inline"
          value={colorMode}
          onChange={setColorMode}
          options={[
            { value: 'auto', label: t('Auto') },
            { value: true, label: t('On') },
            { value: false, label: t('Off') },
          ]}
        />
      </div>
    </div>
  )
}
