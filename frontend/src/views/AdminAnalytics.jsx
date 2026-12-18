import { useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api.js'
import { adminDownload } from '../lib/admin-download.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

const RANGES = [
  { id: '1', days: 1, label: 'Today' },
  { id: '7', days: 7, label: '7 Days' },
  { id: '30', days: 30, label: '30 Days' },
  { id: '90', days: 90, label: '90 Days' },
  { id: '180', days: 180, label: '6 Months' },
  { id: '365', days: 365, label: '1 Year' },
]

const todayIso = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10)
const dateLabel = value => {
  if (!value) return '—'
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}
const count = value => Number.isFinite(Number(value)) ? new Intl.NumberFormat().format(Number(value)) : '—'
const pct = value => Number.isFinite(Number(value)) ? `${Number(value)}%` : '—'
const timeLabel = value => value ? new Date(value).toLocaleString() : '—'

function formatMinor(minor, currency) {
  if (!Number.isFinite(Number(minor))) return '—'
  const num = Number(minor)
  if (currency && /^[A-Z]{3}$/.test(currency) && currency !== 'MIXED') {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(num / 100)
    } catch { /* fall through */ }
  }
  return currency ? `${count(num)} ${currency}` : count(num)
}

function Metric({ label, value, detail }) {
  return <div className="adm-analytics-metric">
    <span>{label}</span>
    <strong>{value}</strong>
    {detail && <small>{detail}</small>}
  </div>
}

function BarChart({ title, series, valueKey, description, formatTotal = count }) {
  const safeSeries = Array.isArray(series) ? series : []
  const values = safeSeries.map(row => Number(row[valueKey]) || 0)
  const max = Math.max(1, ...values)
  const total = values.reduce((sum, value) => sum + value, 0)
  const midpoint = safeSeries[Math.floor((safeSeries.length - 1) / 2)]
  const last = safeSeries[safeSeries.length - 1]
  return <div className="adm-analytics-chart">
    <div className="row between" style={{ gap: 8, alignItems: 'flex-start' }}>
      <div><h3>{title}</h3><div className="adm-analytics-chart-sub">{description}</div></div>
      <span className="adm-pill acc">{adminT('{0} total', formatTotal(total))}</span>
    </div>
    {total === 0
      ? <div className="adm-empty">{adminT('No records in this date range.')}</div>
      : <>
        <div className="adm-analytics-bars" role="img" aria-label={adminT('{0}: {1} total from {2} to {3}.', title, formatTotal(total), dateLabel(safeSeries[0]?.from), dateLabel(last?.to))}>
          {safeSeries.map(row => {
            const value = Number(row[valueKey]) || 0
            const height = value ? Math.max(3, value / max * 100) : 0
            return <div className="adm-analytics-bar-wrap" key={row.from} title={`${dateLabel(row.from)}${row.to !== row.from ? `–${dateLabel(row.to)}` : ''}: ${formatTotal(value)}`} aria-hidden="true">
              <span style={{ height: `${height}%` }} />
            </div>
          })}
        </div>
        <div className="adm-analytics-axis"><span>{dateLabel(safeSeries[0]?.from)}</span><span>{dateLabel(midpoint?.from)}</span><span>{dateLabel(last?.to)}</span></div>
      </>}
  </div>
}

export default function AdminAnalytics() {
  useLang()
  const [range, setRange] = useState({ id: '30', days: 30, from: null, to: null })
  const [custom, setCustom] = useState({ from: todayIso(-29), to: todayIso(0) })
  const [showCustom, setShowCustom] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [exporting, setExporting] = useState(false)

  const queryString = useMemo(() => {
    const params = new URLSearchParams()
    if (range.from && range.to) {
      params.set('from', range.from)
      params.set('to', range.to)
    } else {
      params.set('days', String(range.days))
    }
    return params.toString()
  }, [range])

  useEffect(() => {
    let alive = true
    setBusy(true)
    setError('')
    api(`/api/admin/analytics?${queryString}`)
      .then(value => { if (alive) setReport(value) })
      .catch(err => { if (alive) setError(err?.message || adminT('Could not load analytics.')) })
      .finally(() => { if (alive) setBusy(false) })
    return () => { alive = false }
  }, [queryString, refresh])

  const applyCustom = () => {
    if (!custom.from || !custom.to) return
    setRange({ id: 'custom', days: 30, from: custom.from, to: custom.to })
  }

  const exportCsv = async () => {
    setExporting(true)
    try {
      await adminDownload('/api/admin/analytics/export?' + queryString, 'gymon-analytics.csv')
    } catch (err) {
      setError(err?.message || adminT('Could not export CSV.'))
    } finally {
      setExporting(false)
    }
  }

  const activeSummary = useMemo(() => {
    if (!report) return []
    return [
      [adminT('Profiles'), count(report.users?.totalProfiles), adminT('{0} enabled', count(report.users?.enabledProfiles))],
      [adminT('Synced in range'), count(report.users?.syncedInRange), adminT('Last known sync, not an online-user count')],
      [adminT('Logged workouts'), count(report.training?.loggedWorkouts), adminT('Saved workout history only')],
      [adminT('Profiles training'), count(report.training?.trainingProfiles), adminT('Unique profiles with a logged workout')],
      [adminT('Training now'), count(report.operations?.liveTrainingSessions), adminT('Live workout heartbeat')],
    ]
  }, [report])

  const series = report?.training?.series || []
  const analytics = report?.analytics || null
  const retention = analytics?.retention || null
  const conversions = analytics?.conversions || null
  const planPopularity = Array.isArray(analytics?.planPopularity) ? analytics.planPopularity : []
  const featureUsage = analytics?.featureUsage || null
  const byChannel = report?.notifications?.byChannel ? Object.entries(report.notifications.byChannel) : []
  const failedBreakdown = Array.isArray(report?.notifications?.failedBreakdown) ? report.notifications.failedBreakdown : []
  const maxPlanTotal = Math.max(1, ...planPopularity.map(p => Number(p.totalCount) || 0))
  const bucketDesc = report?.range?.bucket === 'month'
    ? adminT('Grouped by month')
    : report?.range?.bucket === 'week'
      ? adminT('Grouped by week')
      : adminT('Grouped by day')

  return <div className="adm-analytics">
    <div className="card">
      <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div><h2 style={{ margin: '0 0 4px' }}>{adminT('Usage analytics')}</h2>
          <div className="adm-lead" style={{ marginBottom: 0 }}>{adminT('Aggregate counts from saved server records. No names, contact values or individual workout details are included.')}</div></div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Button size="sm" icon="download" disabled={busy || exporting} onClick={exportCsv}>
            {exporting ? adminT('Exporting…') : adminT('Export CSV')}
          </Button>
          <Button size="sm" icon="reset" disabled={busy} onClick={() => setRefresh(value => value + 1)}>
            {busy ? adminT('Loading…') : adminT('Refresh')}
          </Button>
        </div>
      </div>

      <div className="adm-ov-ranges" aria-label={adminT('Analytics date range')}>
        {RANGES.map(item => (
          <button
            key={item.id}
            type="button"
            className={'chip' + (range.id === item.id ? ' on' : '')}
            aria-pressed={range.id === item.id}
            onClick={() => { setShowCustom(false); setRange({ id: item.id, days: item.days, from: null, to: null }) }}
          >
            {adminT(item.label)}
          </button>
        ))}
        <button
          type="button"
          className={'chip' + (range.id === 'custom' || showCustom ? ' on' : '')}
          aria-pressed={range.id === 'custom' || showCustom}
          onClick={() => setShowCustom(v => !v)}
        >
          {adminT('Custom')}
        </button>

        {(showCustom || range.id === 'custom') && (
          <div className="adm-ov-custom">
            <input
              type="date"
              className="field"
              aria-label={adminT('From date')}
              value={custom.from}
              max={custom.to || todayIso(0)}
              onChange={e => setCustom(c => ({ ...c, from: e.target.value }))}
            />
            <span className="dim small">{adminT('to')}</span>
            <input
              type="date"
              className="field"
              aria-label={adminT('To date')}
              value={custom.to}
              min={custom.from || undefined}
              max={todayIso(0)}
              onChange={e => setCustom(c => ({ ...c, to: e.target.value }))}
            />
            <Button size="sm" variant="primary" disabled={!custom.from || !custom.to || busy} onClick={applyCustom}>
              {adminT('Apply')}
            </Button>
          </div>
        )}
      </div>

      {report && <div className="adm-analytics-meta">{adminT('Range {0} to {1}', dateLabel(report.range.from), dateLabel(report.range.to))} · {adminT('Updated {0}', timeLabel(report.generatedAt))}</div>}
      {error && <div className="adm-result bad" role="alert"><b>{report ? adminT('The last refresh failed') : adminT('Could not load analytics')}</b>{error}</div>}
      {!report && busy && <div className="adm-empty" role="status">{adminT('Loading aggregate analytics…')}</div>}
    </div>

    {report && <>
      <div className="adm-analytics-metrics">
        {activeSummary.map(([label, value, detail]) => <Metric key={label} label={label} value={value} detail={detail} />)}
      </div>

      <div className="adm-analytics-charts">
        <BarChart title={adminT('New profiles')} series={report.users?.series || []} valueKey="signups" description={bucketDesc} />
        <BarChart title={adminT('Logged workouts')} series={series} valueKey="loggedWorkouts" description={adminT('Recorded date; not abandoned live sessions')} />
      </div>

      {Array.isArray(report.subscriptions?.series) && report.subscriptions.series.length > 0 && (
        <div className="adm-analytics-charts">
          <BarChart title={adminT('Subscription activations')} series={report.subscriptions.series} valueKey="activated" description={bucketDesc} />
          {report.payments?.available && Array.isArray(report.payments?.revenueSeries) && report.payments.revenueSeries.length > 0 && (
            <BarChart
              title={adminT('Net revenue trend')}
              series={report.payments.revenueSeries}
              valueKey="netRevenueMinor"
              description={bucketDesc}
              formatTotal={v => formatMinor(v, report.payments.currency)}
            />
          )}
        </div>
      )}

      {retention && (
        <div className="card">
          <h2>{adminT('Retention & engagement')}</h2>
          <div className="adm-lead">{adminT('Sync return rates and multi-day training activity across enabled profiles.')}</div>
          <div className="adm-analytics-metrics compact">
            <Metric label={adminT('Retention rate')} value={pct(retention.retentionRate)} detail={adminT('{0} returning users', count(retention.returningUsers))} />
            <Metric label={adminT('Returning of synced')} value={pct(retention.returningPercent)} detail={adminT('{0} synced in range', count(retention.syncedInRange))} />
            <Metric label={adminT('Synced of enabled')} value={pct(retention.syncedPercent)} detail={adminT('{0} enabled users', count(retention.enabledUsers))} />
            <Metric label={adminT('Multi-day trainers')} value={count(retention.multiDayTrainingUsers)} detail={adminT('2+ distinct workout days')} />
          </div>
        </div>
      )}

      {conversions && (
        <div className="card">
          <h2>{adminT('Conversions, renewals & expiry')}</h2>
          <div className="adm-lead">{adminT('Funnel progression from profile signup to trial, active plan, paid conversion, renewal, and expiry.')}</div>
          <div className="adm-analytics-metrics compact">
            <Metric label={adminT('Signup → verified contact')} value={pct(conversions.signupToVerifiedContactPct)} detail={adminT('{0} verified', count(conversions.verifiedContactUsers))} />
            <Metric label={adminT('Signup → trial')} value={pct(conversions.signupToTrialPct)} detail={adminT('{0} trial users', count(conversions.trialUsers))} />
            <Metric label={adminT('Trial → active plan')} value={pct(conversions.trialToActivePlanPct)} detail={adminT('{0} converted', count(conversions.convertedFromTrialUsers))} />
            <Metric label={adminT('Trial → paid plan')} value={pct(conversions.trialToPaidPlanPct)} detail={adminT('{0} paid', count(conversions.paidConvertedFromTrialUsers))} />
            <Metric label={adminT('Renewal rate')} value={pct(conversions.renewalRatePct)} detail={adminT('{0} renewed users', count(conversions.renewedUsers))} />
            <Metric label={adminT('Expiry rate')} value={pct(conversions.expiryRatePct)} detail={adminT('{0} expired records', count(conversions.expiredSubscriptions))} />
          </div>
        </div>
      )}

      <div className="adm-analytics-grid">
        <div className="card">
          <h2>{adminT('Verified contacts')}</h2>
          <div className="adm-lead">{adminT('Counts only. The admin report never returns an address or phone number.')}</div>
          <div className="adm-analytics-metrics compact">
            <Metric label={adminT('Verified email')} value={count(report.contacts?.emailVerified)} />
            <Metric label={adminT('Verified mobile')} value={count(report.contacts?.phoneVerified)} />
            <Metric label={adminT('Both verified')} value={count(report.contacts?.bothContactsVerified)} />
          </div>
        </div>

        <div className="card">
          <h2>{adminT('Subscriptions')}</h2>
          <div className="adm-lead">{adminT('Current subscription records; manual access is not a purchase.')}</div>
          <div className="adm-analytics-metrics compact">
            <Metric label={adminT('Active')} value={count(report.subscriptions?.active)} />
            <Metric label={adminT('Active trials')} value={count(report.subscriptions?.activeTrials)} />
            <Metric label={adminT('Manual grants')} value={count(report.subscriptions?.activeManualGrants)} />
            <Metric label={adminT('Expiring within 7 days')} value={count(report.subscriptions?.expiringWithin7Days)} />
            <Metric label={adminT('Expired records')} value={count(report.subscriptions?.expiredRecords)} />
          </div>
        </div>

        {planPopularity.length > 0 && (
          <div className="card">
            <h2>{adminT('Plan popularity')}</h2>
            <div className="adm-lead">{adminT('Active and total subscription volume by plan.')}</div>
            <div className="list" style={{ gap: 8 }}>
              {planPopularity.map(p => {
                const width = Math.max(4, Math.round((Number(p.totalCount) || 0) / maxPlanTotal * 100))
                return (
                  <div key={p.planId} style={{ padding: '6px 0' }}>
                    <div className="row between" style={{ marginBottom: 4 }}>
                      <span className="small" style={{ fontWeight: 600 }}>{p.planName || p.planId}</span>
                      <span className="small dim">{adminT('{0} active · {1} total', count(p.activeCount), count(p.totalCount))}</span>
                    </div>
                    <div style={{ height: 6, borderRadius: 99, background: 'var(--surface-2)', overflow: 'hidden' }}>
                      <div style={{ width: `${width}%`, height: '100%', background: 'var(--acc)', borderRadius: 99 }} />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        <div className="card">
          <h2>{adminT('Payments & revenue')}</h2>
          {report.payments?.available ? (
            <div className="adm-analytics-metrics compact">
              <Metric label={adminT('Gross revenue')} value={formatMinor(report.payments.totalRevenueMinor, report.payments.currency)} detail={adminT('{0} paid', count(report.payments.paidCount))} />
              <Metric label={adminT('Net revenue')} value={formatMinor(report.payments.netRevenueMinor, report.payments.currency)} detail={adminT('Refunded: {0}', formatMinor(report.payments.refundedMinor, report.payments.currency))} />
              <Metric label={adminT('Last 30 days')} value={formatMinor(report.payments.monthlyRevenueMinor, report.payments.currency)} detail={adminT('Last 7d: {0}', formatMinor(report.payments.weeklyRevenueMinor, report.payments.currency))} />
              <Metric label={adminT('Payment failures')} value={count(report.payments.failedCount)} detail={adminT('Failure rate {0} · Refund {1}', pct(report.payments.failureRate), pct(report.payments.refundRate))} />
              <Metric label={adminT('Pending')} value={count(report.payments.pendingCount)} detail={adminT('{0} refunded records', count(report.payments.refundedCount))} />
            </div>
          ) : (
            <>
              <div className="adm-result bad"><b>{adminT('Checkout unavailable')}</b>{report.payments?.reason}</div>
              {report.payments?.recordedPayments > 0 && <div className="adm-hint">{adminT('{0} payment records exist, but revenue remains unavailable without a verified gateway.', count(report.payments.recordedPayments))}</div>}
              <div className="adm-hint">{adminT('Revenue and payment failure analytics are intentionally unavailable until a gateway and server-side verification flow are configured.')}</div>
            </>
          )}
        </div>

        <div className="card">
          <h2>{adminT('Notification delivery')}</h2>
          <div className="adm-lead">{adminT('Delivery outcomes from the retained notification log for this date range. Queued is the current queue.')}</div>
          <div className="adm-analytics-metrics compact">
            {['delivered', 'accepted', 'pending', 'failed', 'unknown', 'queued'].map(key => <Metric key={key} label={adminT(key)} value={count(report.notifications?.[key] || 0)} />)}
            {Number.isFinite(Number(report.notifications?.deliveryRatePct)) && (
              <Metric label={adminT('Delivery rate')} value={pct(report.notifications.deliveryRatePct)} detail={adminT('Failure rate {0}', pct(report.notifications.failureRatePct))} />
            )}
          </div>
          <div className="adm-hint">{adminT('{0} delivery rows in range; retention is capped at {1}.', count(report.notifications?.retainedRows || 0), count(report.notifications?.historyLimit || 0))}</div>
        </div>

        {featureUsage && (
          <div className="card">
            <h2>{adminT('Feature usage')}</h2>
            <div className="adm-lead">{adminT('Aggregate adoption across workouts, routines, AI Coach, shared library, and audit events.')}</div>
            <div className="adm-analytics-metrics compact">
              <Metric label={adminT('Workouts in range')} value={count(featureUsage.workoutLogs)} detail={adminT('{0} total stored', count(featureUsage.totalStoredWorkouts))} />
              <Metric label={adminT('Saved routines')} value={count(featureUsage.routines)} detail={adminT('{0} profiles with routines', count(featureUsage.usersWithRoutines))} />
              <Metric label={adminT('AI Coach jobs')} value={count(featureUsage.coachJobs)} />
              <Metric label={adminT('Shared items')} value={count(featureUsage.sharedItems)} />
              <Metric label={adminT('Audit events')} value={count(featureUsage.auditEventsInRange)} />
            </div>
          </div>
        )}

        <div className="card">
          <h2>{adminT('Operational status')}</h2>
          <div className="adm-analytics-status">
            <div><span>{adminT('Data directory writable')}</span><b className={'adm-pill ' + (report.operations?.storageWritable ? 'ok' : report.operations?.storageWritable === false ? 'bad' : 'warn')}>{report.operations?.storageWritable === true ? adminT('Yes') : report.operations?.storageWritable === false ? adminT('No') : adminT('Unknown')}</b></div>
            <div><span>{adminT('Audit logging')}</span><b className={'adm-pill ' + (report.operations?.auditLoggingEnabled ? 'ok' : 'warn')}>{report.operations?.auditLoggingEnabled ? adminT('Enabled') : adminT('Disabled')}</b></div>
            <div><span>{adminT('Workout detail view')}</span><b className="adm-pill">{report.operations?.adminDataViewEnabled ? adminT('Enabled') : adminT('Counts only')}</b></div>
            <div><span>{adminT('Server backups managed by GymOn')}</span><b className="adm-pill warn">{report.operations?.serverBackupManaged ? adminT('Enabled') : adminT('Not available')}</b></div>
          </div>
          <div className="adm-hint">{adminT('This application does not create or restore server backups. Back up the deployment DATA_DIR using your host’s documented backup process before destructive maintenance.')}</div>
        </div>
      </div>

      {(byChannel.length > 0 || failedBreakdown.length > 0) && (
        <div className="adm-analytics-grid">
          {byChannel.length > 0 && (
            <div className="card" style={{ overflowX: 'auto' }}>
              <h2>{adminT('Notifications by channel')}</h2>
              <table className="adm-notify-table">
                <thead>
                  <tr>
                    <th>{adminT('Channel')}</th>
                    <th>{adminT('Total')}</th>
                    <th>{adminT('Delivered')}</th>
                    <th>{adminT('Accepted')}</th>
                    <th>{adminT('Pending')}</th>
                    <th>{adminT('Failed')}</th>
                  </tr>
                </thead>
                <tbody>
                  {byChannel.map(([ch, st]) => (
                    <tr key={ch}>
                      <td><b>{ch}</b></td>
                      <td>{count(st.total)}</td>
                      <td>{count(st.delivered)}</td>
                      <td>{count(st.accepted)}</td>
                      <td>{count(st.pending)}</td>
                      <td>{count(st.failed)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {failedBreakdown.length > 0 && (
            <div className="card" style={{ overflowX: 'auto' }}>
              <h2>{adminT('Notification failure reasons')}</h2>
              <table className="adm-notify-table">
                <thead>
                  <tr>
                    <th>{adminT('Channel')}</th>
                    <th>{adminT('Event')}</th>
                    <th>{adminT('Reason')}</th>
                    <th>{adminT('Count')}</th>
                  </tr>
                </thead>
                <tbody>
                  {failedBreakdown.map((f, i) => (
                    <tr key={i}>
                      <td>{f.channel}</td>
                      <td>{f.event}</td>
                      <td>{f.reason}</td>
                      <td>{count(f.count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {!analytics && (
        <div className="card adm-analytics-boundaries">
          <h2><Icon name="shield" /> {adminT('Admin capability status')}</h2>
          <div className="adm-lead">{adminT('Unavailable controls are stated plainly; this view does not simulate actions or fill missing integrations with sample data.')}</div>
          <ul>
            <li><b>{adminT('Announcements & campaigns')}:</b> {adminT('Not implemented. Current notification support is transactional templates and delivery history.')}</li>
            <li><b>{adminT('Exercise catalogue editing')}:</b> {adminT('No server-side catalogue editor exists. The built-in catalogue is static and its exercise IDs must remain stable.')}</li>
            <li><b>{adminT('Granular admin roles')}:</b> {adminT('The portal uses one standalone admin credential; per-staff role and permission management is not available.')}</li>
            <li><b>{adminT('Email verification')}:</b> {adminT('Unavailable until the IndiaMail API contract is verified.')}</li>
            <li><b>{adminT('WhatsApp outbound sending')}:</b> {adminT('Disabled pending SendDesk approval and official WhatsApp Business Platform compliance verification.')}</li>
          </ul>
        </div>
      )}

      <div className="adm-analytics-footnote">
        <Icon name="info" />
        <span>{adminT('This is an aggregate report, not a user-level export. Workout dates come from saved records; missing dates are excluded. No revenue is inferred from manual subscriptions or provider wallet balances.')}</span>
      </div>
    </>}
  </div>
}
