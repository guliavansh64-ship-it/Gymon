import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import { auditLine } from '../lib/audit.js'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

// The admin landing report. Every number comes from the server's own records; no placeholder
// revenue, no invented counts, and no horizontal carousels hiding data.

const PRESETS = [
  { id: 'today', days: 1, label: 'Today' },
  { id: '7d', days: 7, label: '7 days' },
  { id: '30d', days: 30, label: '30 days' },
  { id: '6m', days: 180, label: '6 months' },
  { id: '1y', days: 365, label: '1 year' },
]

const nf = new Intl.NumberFormat()
const fmt = value => Number.isFinite(Number(value)) ? nf.format(Number(value)) : '0'
const fmtMoney = (minor, currency) => {
  const n = Number(minor)
  if (!Number.isFinite(n)) return '0'
  if (!currency || currency === 'MIXED') {
    return `${nf.format(n)} ${currency === 'MIXED' ? 'MIXED' : adminT('minor units')}`
  }
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(n / 100)
  } catch {
    return `${currency} ${(n / 100).toFixed(2)}`
  }
}
const dayLabel = iso => {
  if (!iso) return ''
  const date = new Date(`${iso}T00:00:00.000Z`)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}
const when = ts => {
  if (!ts) return ''
  const date = new Date(ts)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
const pct = (part, whole) => whole > 0 ? Math.round(part / whole * 100) : 0

function normalizeReport(raw, range) {
  if (!raw || typeof raw !== 'object') return raw
  if (raw.overview && raw.range) return raw
  const today = new Date().toISOString().slice(0, 10)
  const totals = raw.overview?.totals || raw.totals || {}
  return {
    ...raw,
    generatedAt: raw.generatedAt || Date.now(),
    range: raw.range || { days: range.days, from: range.from || today, to: range.to || today, bucket: 'day' },
    users: raw.users || { totalProfiles: totals.totalProfiles || 0, enabledProfiles: totals.enabledProfiles || 0, disabledProfiles: totals.disabledProfiles || 0, createdInRange: totals.newProfiles || 0, syncedInRange: totals.activeProfiles || 0, series: [] },
    training: raw.training || { loggedWorkouts: 0, trainingProfiles: 0, series: [] },
    subscriptions: raw.subscriptions || { active: totals.activeSubscribers || 0, activeTrials: totals.trialUsers || 0, expiringWithin7Days: totals.expiringWithin7Days || 0, expiredRecords: totals.expiredSubscriptions || 0, series: [] },
    payments: raw.payments || { recordedPayments: totals.recordedPayments || 0, available: false, pendingCount: 0, failedCount: 0, revenueSeries: [] },
    revenue: raw.revenue || raw.overview?.revenue || { available: false, revenueSeries: [] },
    notifications: raw.notifications || { delivered: 0, failed: 0, queued: 0 },
    operations: raw.operations || { auditLoggingEnabled: true, storageWritable: true, adminDataViewEnabled: false },
    overview: raw.overview || {
      recentUsers: [],
      expiring: [],
      activity: [],
      payments: [],
      revenue: { available: false, reason: adminT('No gateway is selected.') },
      totals,
    },
  }
}

function Kpi({ label, value, detail, tone = '', icon = null, spotlight = false, onClick = null }) {
  const cls = 'adm-ov-kpi' + (spotlight ? ' spot' : '') + (onClick ? ' clickable ' : ' ') + tone
  const content = <>
    <div className="adm-ov-kpi-top">
      <span>{label}</span>
      {icon && <span className="adm-ov-kpi-ico"><Icon name={icon} /></span>}
    </div>
    <strong>{value}</strong>
    {detail && <small>{detail}</small>}
  </>
  return onClick
    ? <button type="button" className={cls.trim()} onClick={onClick}>{content}</button>
    : <div className={cls.trim()}>{content}</div>
}

function TrendChart({ title, description, series, valueKey, total, formatValue = fmt, emptyText = null }) {
  const values = (series || []).map(row => Number(row[valueKey]) || 0)
  const max = Math.max(1, ...values)
  const sum = values.reduce((a, b) => a + b, 0)
  const mid = series?.[Math.floor(((series?.length || 1) - 1) / 2)]
  const first = series?.[0]
  const last = series?.[series.length - 1]
  return <div className="card adm-ov-chart">
    <div className="row between" style={{ gap: 8, alignItems: 'flex-start' }}>
      <div>
        <h2 style={{ margin: '0 0 3px' }}>{title}</h2>
        <div className="adm-lead" style={{ marginBottom: 0 }}>{description}</div>
      </div>
      <span className="adm-pill acc">{formatValue(total ?? sum)}</span>
    </div>
    {sum === 0
      ? <div className="adm-empty">{emptyText || adminT('No records in this date range.')}</div>
      : <>
        <div className="adm-ov-bars" role="img" aria-label={`${title}: ${formatValue(total ?? sum)}`}>
          {(series || []).map((row, index) => {
            const value = Number(row[valueKey]) || 0
            const height = value ? Math.max(4, value / max * 100) : 0
            return <span key={`${row.from}-${index}`} title={`${dayLabel(row.from)}${row.to && row.to !== row.from ? ` to ${dayLabel(row.to)}` : ''}: ${formatValue(value)}`}
              style={{ height: `${height}%` }} aria-hidden="true" />
          })}
        </div>
        <div className="adm-ov-axis"><span>{dayLabel(first?.from)}</span><span>{dayLabel(mid?.from)}</span><span>{dayLabel(last?.to || last?.from)}</span></div>
      </>}
  </div>
}

function RecentList({ title, description, empty, rows, render }) {
  return <div className="card adm-ov-recent">
    <h2 style={{ margin: '0 0 3px' }}>{title}</h2>
    <div className="adm-lead">{description}</div>
    {rows?.length ? <div className="adm-ov-recent-list">{rows.map(render)}</div> : <div className="adm-empty">{empty}</div>}
  </div>
}

function todayIso(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * 86400000)
  return date.toISOString().slice(0, 10)
}

function csv(report) {
  const byDay = new Map()
  const touch = (from, to) => {
    const key = from || ''
    if (!byDay.has(key)) byDay.set(key, { from, to, signups: 0, workouts: 0, activations: 0, revenueMinor: 0 })
    return byDay.get(key)
  }
  for (const row of report.users?.series || []) touch(row.from, row.to).signups = row.signups
  for (const row of report.training?.series || []) touch(row.from, row.to).workouts = row.loggedWorkouts
  for (const row of report.subscriptions?.series || []) touch(row.from, row.to).activations = row.activated
  for (const row of report.revenue?.revenueSeries || report.payments?.revenueSeries || []) touch(row.from, row.to).revenueMinor = row.netRevenueMinor ?? row.revenueMinor ?? 0
  const lines = [['from', 'to', 'new_profiles', 'logged_workouts', 'subscription_activations', 'net_revenue_minor']]
  for (const row of byDay.values()) lines.push([row.from, row.to, row.signups, row.workouts, row.activations, row.revenueMinor])
  return lines.map(line => line.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\n')
}

export default function AdminOverview({ onOpenUser, onNavigate = null, tick = 0 }) {
  useLang()
  const [range, setRange] = useState({ id: '30d', days: 30, from: null, to: null })
  const [custom, setCustom] = useState({ from: todayIso(-29), to: todayIso(0) })
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let alive = true
    setBusy(true)
    setError('')
    const query = new URLSearchParams()
    query.set('range', range.id)
    if (range.from && range.to) { query.set('from', range.from); query.set('to', range.to) }
    else query.set('days', String(range.days))
    const qs = query.toString()

    api('/api/admin/overview?' + qs)
      .catch(primaryErr => api('/api/admin/stats?' + qs).catch(() => { throw primaryErr }))
      .then(value => { if (alive) setReport(normalizeReport(value, range)) })
      .catch(err => { if (alive) setError(err?.message || adminT('Could not load the dashboard.')) })
      .finally(() => { if (alive) setBusy(false) })
    return () => { alive = false }
  }, [range, refresh, tick])

  const overview = report?.overview
  const totals = overview?.totals || {}
  const users = report?.users || {}
  const training = report?.training || {}
  const subscriptions = report?.subscriptions || {}
  const operations = report?.operations || {}
  const payments = report?.payments || {}
  const revenue = report?.revenue || overview?.revenue || {}
  const revenueAvailable = !!revenue?.available
  const currency = revenue?.currency || payments?.currency || null
  const totalRevMinor = revenue?.totalRevenueMinor ?? revenue?.recordedMinor ?? 0
  const monthlyRevMinor = revenue?.monthlyRevenueMinor ?? 0
  const weeklyRevMinor = revenue?.weeklyRevenueMinor ?? 0
  const pendingCount = payments?.pendingCount ?? revenue?.pendingCount ?? 0
  const failedCount = payments?.failedCount ?? revenue?.failedCount ?? 0
  const revenueSeries = revenue?.revenueSeries || payments?.revenueSeries || []
  const notifSummary = report?.notifications || overview?.notifications || {}
  const plansInfo = overview?.plans || null
  const catalogueInfo = overview?.catalogue || null
  const coachInfo = overview?.coachConfig || null
  const adminsInfo = overview?.admins || null
  const backupsInfo = overview?.backups || null

  const applyCustom = () => {
    if (!custom.from || !custom.to) return
    setRange({ id: 'custom', days: 30, from: custom.from, to: custom.to })
  }
  const download = () => {
    if (!report) return
    const blob = new Blob([csv(report)], { type: 'text/csv;charset=utf-8' })
    const anchor = document.createElement('a')
    anchor.href = URL.createObjectURL(blob)
    anchor.download = `gymon-overview-${report.range?.from || 'report'}-to-${report.range?.to || 'now'}.csv`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000)
  }

  const rangeFrom = report?.range?.from
  const rangeTo = report?.range?.to
  const rangeLabel = rangeFrom ? (rangeFrom === rangeTo ? dayLabel(rangeFrom) : `${dayLabel(rangeFrom)} to ${dayLabel(rangeTo)}`) : ''

  return <div className="adm-ov">
    <div className="card adm-ov-head">
      <div className="row between" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <div className="adm-ov-eyebrow"><span className="adm-live-dot" aria-hidden="true" />{adminT('Control center')}</div>
          <h2 style={{ margin: '2px 0 4px' }}>{adminT('GymOn at a glance')}</h2>
          <div className="adm-lead" style={{ marginBottom: 0 }}>{report ? adminT('Range {0} · updated {1}', rangeLabel || adminT('selected'), when(report.generatedAt)) : adminT('Loading the server records…')}</div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <Button size="sm" icon="chartLine" onClick={download} disabled={!report}>{adminT('Export CSV')}</Button>
          <Button size="sm" icon="reset" onClick={() => setRefresh(value => value + 1)} disabled={busy}>{busy ? adminT('Loading…') : adminT('Refresh')}</Button>
        </div>
      </div>
      <div className="adm-ov-ranges" role="group" aria-label={adminT('Dashboard date range')}>
        {PRESETS.map(preset => <button key={preset.id} type="button" className={'chip' + (range.id === preset.id ? ' on' : '')}
          aria-pressed={range.id === preset.id} onClick={() => setRange({ id: preset.id, days: preset.days, from: null, to: null })}>{adminT(preset.label)}</button>)}
        <span className="adm-ov-custom">
          <input className="field" type="date" aria-label={adminT('From date')} value={custom.from} max={custom.to} onChange={event => setCustom(value => ({ ...value, from: event.target.value }))} />
          <input className="field" type="date" aria-label={adminT('To date')} value={custom.to} min={custom.from} max={todayIso(0)} onChange={event => setCustom(value => ({ ...value, to: event.target.value }))} />
          <Button size="sm" onClick={applyCustom} disabled={!custom.from || !custom.to}>{adminT('Apply')}</Button>
        </span>
      </div>
    </div>

    {error && <div className="adm-result bad" role="alert"><b>{report ? adminT('The last refresh failed') : adminT('Could not load the dashboard')}</b>{error}</div>}
    {!report && busy && <div className="card adm-empty" role="status">{adminT('Reading server records…')}</div>}

    {report && <>
      <div className="adm-ov-spotlight" role="region" aria-label={adminT('Key metrics')}>
        <Kpi spotlight icon="personCircle" label={adminT('Total users')} value={fmt(totals.totalProfiles)} detail={adminT('{0} disabled', fmt(totals.disabledProfiles))} onClick={onNavigate ? () => onNavigate('users') : null} />
        <Kpi spotlight icon="checkCircle" label={adminT('Active users')} value={fmt(totals.activeProfiles)} detail={adminT('{0}% of enabled profiles', pct(totals.activeProfiles, totals.enabledProfiles))} tone="ok" onClick={onNavigate ? () => onNavigate('users') : null} />
        <Kpi spotlight icon="bolt" label={adminT('Live / Online users')} value={fmt(totals.trainingNow)} detail={adminT('Live workout heartbeat')} tone={totals.trainingNow ? 'acc' : ''} />
        <Kpi spotlight icon="chartLine" label={adminT('Total revenue')} value={revenueAvailable ? fmtMoney(totalRevMinor, currency) : adminT('Not connected')} detail={revenueAvailable ? adminT('Net: {0}', fmtMoney(revenue?.netRevenueMinor ?? totalRevMinor, currency)) : adminT('No gateway')} tone={revenueAvailable ? 'ok' : 'warn'} onClick={onNavigate ? () => onNavigate('payments') : null} />
      </div>

      <div className="adm-ov-kpis">
        <Kpi icon="clock" label={adminT('Inactive users')} value={fmt(totals.inactiveProfiles)} detail={adminT('No sync in this range')} tone={totals.inactiveProfiles ? 'warn' : ''} />
        <Kpi icon="plusCircle" label={adminT('New registrations')} value={fmt(totals.newProfiles)} detail={rangeLabel} />
        <Kpi icon="star" label={adminT('Free trials')} value={fmt(totals.trialUsers)} detail={adminT('Active trial access')} onClick={onNavigate ? () => onNavigate('subscriptions') : null} />
        <Kpi icon="crown" label={adminT('Active subscribers')} value={fmt(totals.activeSubscribers)} detail={adminT('{0} expiring in 7d', fmt(totals.expiringWithin7Days))} tone="ok" onClick={onNavigate ? () => onNavigate('subscriptions') : null} />
        <Kpi icon="warning" label={adminT('Expired subscriptions')} value={fmt(totals.expiredSubscriptions)} detail={adminT('Upcoming expirations: {0}', fmt(totals.expiringWithin7Days))} tone={totals.expiringWithin7Days ? 'warn' : ''} onClick={onNavigate ? () => onNavigate('subscriptions') : null} />
        <Kpi icon="calculator" label={adminT('Monthly revenue')} value={revenueAvailable ? fmtMoney(monthlyRevMinor, currency) : adminT('Not connected')} detail={revenueAvailable ? adminT('Weekly: {0}', fmtMoney(weeklyRevMinor, currency)) : adminT('Gateway required')} tone={revenueAvailable ? 'acc' : ''} onClick={onNavigate ? () => onNavigate('payments') : null} />
        <Kpi icon="info" label={adminT('Pending & failed payments')} value={fmt(pendingCount + failedCount)} detail={adminT('{0} pending · {1} failed', fmt(pendingCount), fmt(failedCount))} tone={failedCount ? 'warn' : ''} onClick={onNavigate ? () => onNavigate('payments') : null} />
        <Kpi icon="calendar" label={adminT('Upcoming expirations')} value={fmt(totals.expiringWithin7Days)} detail={adminT('Next 7 days')} tone={totals.expiringWithin7Days ? 'warn' : ''} onClick={onNavigate ? () => onNavigate('subscriptions') : null} />
      </div>

      <div className="adm-ops-grid">
        <button type="button" className="adm-ops-card" onClick={() => onNavigate?.('subscriptions')}>
          <div className="adm-ops-head"><span className="adm-ops-k">{adminT('Subscription plans')}</span><span className="adm-ops-ico"><Icon name="crown" /></span></div>
          <b>{plansInfo ? adminT('{0} enabled / {1} total', fmt(plansInfo.enabled), fmt(plansInfo.total)) : adminT('Managed')}</b>
          <small>{adminT('Logged workouts')}: {fmt(training.loggedWorkouts)} ({fmt(training.trainingProfiles)} {adminT('active')})</small>
        </button>
        <button type="button" className="adm-ops-card" onClick={() => onNavigate?.('exercises')}>
          <div className="adm-ops-head"><span className="adm-ops-k">{adminT('Exercise catalogue')}</span><span className="adm-ops-ico"><Icon name="dumbbell" /></span></div>
          <b>{catalogueInfo ? adminT('{0} exercises', fmt(catalogueInfo.exercises)) : adminT('Catalogue')}</b>
          <small>{catalogueInfo ? adminT('{0} workouts · {1} programs', fmt(catalogueInfo.workouts), fmt(catalogueInfo.programs)) : adminT('Templates & programs')}</small>
        </button>
        <button type="button" className="adm-ops-card" onClick={() => onNavigate?.('notifications')}>
          <div className="adm-ops-head"><span className="adm-ops-k">{adminT('Notifications')}</span><span className="adm-ops-ico"><Icon name="bell" /></span></div>
          <b>{adminT('{0} delivered', fmt(notifSummary.delivered))}</b>
          <small>{adminT('{0} failed · {1} queued', fmt(notifSummary.failed), fmt(notifSummary.queued))}</small>
        </button>
        <button type="button" className="adm-ops-card" onClick={() => onNavigate?.('modules')}>
          <div className="adm-ops-head"><span className="adm-ops-k">{adminT('AI Coach')}</span><span className="adm-ops-ico"><Icon name="sparkles" /></span></div>
          <b>{coachInfo?.enabled ? (coachInfo.provider || adminT('ready')) : adminT('Off')}</b>
          <small>{coachInfo?.connected ? adminT('connected') : adminT('Setup available')}</small>
        </button>
        <button type="button" className="adm-ops-card" onClick={() => onNavigate?.('roles')}>
          <div className="adm-ops-head"><span className="adm-ops-k">{adminT('Admin security')}</span><span className="adm-ops-ico"><Icon name="shield" /></span></div>
          <b>{adminsInfo ? adminT('{0} admins · {1} active sessions', fmt(adminsInfo.total), fmt(adminsInfo.activeSessions)) : (operations.auditLoggingEnabled ? adminT('Audited') : adminT('Audit off'))}</b>
          <small>{operations.adminDataViewEnabled ? adminT('Workout detail view on') : adminT('Privacy counts only')}</small>
        </button>
        <button type="button" className="adm-ops-card" onClick={() => onNavigate?.('backups')}>
          <div className="adm-ops-head"><span className="adm-ops-k">{adminT('Backups & storage')}</span><span className="adm-ops-ico"><Icon name="folder" /></span></div>
          <b>{backupsInfo ? adminT('{0} backups', fmt(backupsInfo.backups?.length ?? backupsInfo.totalBackups ?? 0)) : (operations.storageWritable ? adminT('storage ready') : adminT('storage unknown'))}</b>
          <small>{operations.storageWritable ? adminT('Storage writable') : adminT('Check storage permissions')}</small>
        </button>
      </div>

      <div className="adm-ov-charts">
        <TrendChart title={adminT('User growth')} description={report.range?.bucket === 'day' ? adminT('Grouped by day') : report.range?.bucket === 'month' ? adminT('Grouped by month') : adminT('Grouped by week')}
          series={users.series} valueKey="signups" />
        <TrendChart title={adminT('Subscription growth')} description={adminT('Trials, plans and manual grants started in this range')}
          series={subscriptions.series} valueKey="activated" />
        <TrendChart title={adminT('Logged workouts')} description={adminT('Saved workout history, by their recorded date')}
          series={training.series} valueKey="loggedWorkouts" />
      </div>

      <div className="card adm-ov-chart">
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div>
            <h2 style={{ margin: '0 0 3px' }}>{adminT('Revenue breakdown')}</h2>
            <div className="adm-lead" style={{ marginBottom: 0 }}>
              {revenueAvailable
                ? adminT('Verified payments and refunds recorded by the active gateway.')
                : (revenue?.reason || adminT('No payment gateway is configured; revenue figures stay disabled until verified transactions exist.'))}
            </div>
          </div>
          <span className={'adm-pill ' + (revenueAvailable ? 'ok' : 'warn')}>
            {revenueAvailable ? fmtMoney(revenue?.netRevenueMinor ?? totalRevMinor, currency) : adminT('Not connected')}
          </span>
        </div>
        {revenueAvailable && revenueSeries.length > 0 && (
          <>
            <div className="adm-ov-bars" role="img" aria-label={adminT('Revenue breakdown')}>
              {(() => {
                const maxRev = Math.max(1, ...revenueSeries.map(r => Number(r.netRevenueMinor ?? r.revenueMinor) || 0))
                return revenueSeries.map((row, idx) => {
                  const val = Number(row.netRevenueMinor ?? row.revenueMinor) || 0
                  const height = val ? Math.max(4, (val / maxRev) * 100) : 0
                  return <span key={`${row.from}-${idx}`} title={`${dayLabel(row.from)}: ${fmtMoney(val, currency)}`} style={{ height: `${height}%` }} aria-hidden="true" />
                })
              })()}
            </div>
            <div className="adm-ov-axis">
              <span>{dayLabel(revenueSeries[0]?.from)}</span>
              <span>{dayLabel(revenueSeries[Math.floor((revenueSeries.length - 1) / 2)]?.from)}</span>
              <span>{dayLabel(revenueSeries[revenueSeries.length - 1]?.to || revenueSeries[revenueSeries.length - 1]?.from)}</span>
            </div>
          </>
        )}
        <div className="adm-ov-revenue-breakdown">
          <div className="adm-ov-rev-row"><span>{adminT('Weekly / Monthly / Total')}</span><b>{revenueAvailable ? `${fmtMoney(weeklyRevMinor, currency)} / ${fmtMoney(monthlyRevMinor, currency)} / ${fmtMoney(totalRevMinor, currency)}` : adminT('Not connected')}</b></div>
          <div className="adm-ov-rev-row"><span>{adminT('Paid / Refunded / Pending / Failed')}</span><b>{`${fmt(payments?.paidCount)} / ${fmt(payments?.refundedCount)} / ${fmt(pendingCount)} / ${fmt(failedCount)}`}</b></div>
        </div>
      </div>

      <div className="adm-ov-grid">
        <RecentList title={adminT('Recent registrations')} description={adminT('The newest profiles on this server.')}
          empty={adminT('No profiles yet.')} rows={overview?.recentUsers}
          render={user => <button type="button" key={user.id} className="adm-ov-row" onClick={() => onOpenUser?.(user.id)}>
            <span className="grow">
              <b>{user.name}</b>
              <small>
                {when(user.created)}
                {user.lastLoginAt ? ` · ${adminT('last login')} ${when(user.lastLoginAt)}` : ''}
              </small>
            </span>
            <span className={'adm-pill ' + (user.disabled ? 'bad' : user.emailVerified && user.phoneVerified ? 'ok' : 'warn')}>
              {user.disabled ? adminT('disabled') : user.emailVerified && user.phoneVerified ? adminT('verified') : adminT('contacts pending')}
            </span>
            <Icon name="chevronRight" />
          </button>} />

        <RecentList title={adminT('Recent transactions')} description={adminT('Latest payment records recorded by the server.')}
          empty={adminT('No payment records. Online checkout is disabled until a gateway is configured.')} rows={overview?.payments}
          render={row => {
            const inner = <>
              <span className="grow">
                <b>{row.planName || row.planId || row.kind || row.id}</b>
                <small>{row.userName ? `${row.userName} · ` : ''}{row.id}{row.method ? ` · ${row.method}` : ''} · {when(row.createdAt)}</small>
              </span>
              <span className={'adm-pill ' + (row.status === 'paid' || row.status === 'succeeded' ? 'ok' : row.status === 'failed' ? 'bad' : 'warn')}>
                {row.amountMinor != null && row.currency ? `${fmtMoney(row.amountMinor, row.currency)} · ` : ''}{row.status || adminT('unverified')}
              </span>
              {row.userId && <Icon name="chevronRight" />}
            </>
            return row.userId
              ? <button type="button" key={row.id} className="adm-ov-row" onClick={() => onOpenUser?.(row.userId)}>{inner}</button>
              : <div key={row.id} className="adm-ov-row as-div">{inner}</div>
          }} />

        <RecentList title={adminT('Upcoming expirations')} description={adminT('Access ending in the next 30 days.')}
          empty={adminT('Nothing expires in the next 30 days.')} rows={overview?.expiring}
          render={row => <button type="button" key={row.id} className="adm-ov-row" onClick={() => onOpenUser?.(row.userId)}>
            <span className="grow"><b>{row.userName}</b><small>{row.planName} · {row.kind}</small></span>
            <span className={'adm-pill ' + (row.expiresAt - Date.now() < 7 * 86400000 ? 'warn' : '')}>{dayLabel(new Date(row.expiresAt).toISOString().slice(0, 10))}</span>
            <Icon name="chevronRight" />
          </button>} />

        <RecentList title={adminT('Recent admin activities')} description={adminT('What changed lately, from the audit log.')}
          empty={operations.auditLoggingEnabled ? adminT('Nothing logged yet.') : adminT('Audit logging is off.')} rows={overview?.activity}
          render={event => {
            const line = auditLine(event)
            return <div key={event.id} className="adm-ov-activity">
              <span className="when">{when(event.ts)}</span>
              <span className="grow"><b>{line.title}</b>{line.sub && <small>{line.sub}</small>}</span>
            </div>
          }} />
      </div>
    </>}
  </div>
}
