import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import { useUI } from '../store/useUI.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

function fmtTime(v) {
  if (!v) return adminT('never')
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString()
}

function fmtBytes(b) {
  if (!Number.isFinite(Number(b))) return '0 B'
  const n = Number(b)
  if (n < 1024) return `${n} B`
  if (n < 1048576) return `${Math.round(n / 1024)} KB`
  return `${(n / 1048576).toFixed(1)} MB`
}

function alertTone(sev) {
  if (sev === 'high' || sev === 'critical') return 'bad'
  if (sev === 'medium' || sev === 'warn') return 'warn'
  return 'acc'
}

export default function AdminSecurityPanel({ tick = 0 }) {
  useLang()
  const toast = useUI(s => s.toast)

  const [report, setReport] = useState(null)
  const [sessions, setSessions] = useState([])
  const [currentSid, setCurrentSid] = useState(null)
  const [showRevoked, setShowRevoked] = useState(false)
  const [tab, setTab] = useState('sessions')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyKey, setBusyKey] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [sec, sessRes] = await Promise.all([
        api('/api/admin/security'),
        api('/api/admin/security/sessions?includeRevoked=1'),
      ])
      setReport(sec)
      setSessions(Array.isArray(sessRes?.sessions) ? sessRes.sessions : (sec?.activeAdminSessions?.sessions || []))
      setCurrentSid(sessRes?.currentSid || null)
    } catch (e) {
      setError(e?.message || adminT('Failed to load security telemetry'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load, tick])

  const revokeSession = s => confirmSheet({
    title: adminT('Revoke admin session?'),
    message: adminT('Session {0} for {1} will be terminated immediately.', s.sid, s.username || s.adminId),
    confirmText: adminT('Revoke session'),
    danger: true,
    onConfirm: async () => {
      setBusyKey('sid:' + s.sid)
      try {
        await api('/api/admin/security/sessions/revoke', {
          method: 'POST',
          body: JSON.stringify({ sid: s.sid }),
        })
        toast(adminT('Session revoked'))
        await load()
      } catch (e) {
        toast(e?.message || adminT('Could not revoke session'))
      } finally {
        setBusyKey('')
      }
    },
  })

  const revokeAllForAdmin = s => confirmSheet({
    title: adminT('Revoke all sessions for {0}?', s.username || s.adminId),
    message: adminT('Every active portal session for this admin account will be invalidated at once.'),
    confirmText: adminT('Revoke all sessions'),
    danger: true,
    onConfirm: async () => {
      setBusyKey('adm:' + s.adminId)
      try {
        await api('/api/admin/security/sessions/revoke', {
          method: 'POST',
          body: JSON.stringify({ adminId: s.adminId }),
        })
        toast(adminT('All sessions revoked for admin'))
        await load()
      } catch (e) {
        toast(e?.message || adminT('Could not revoke sessions'))
      } finally {
        setBusyKey('')
      }
    },
  })

  const visibleSessions = sessions.filter(s => {
    const isRevoked = !!(s.revokedAt || s.revoked)
    return showRevoked || !isRevoked
  })

  const alerts = report?.suspiciousAlerts || []
  const cfg = report?.securityConfig || {}
  const health = report?.storageHealth || {}
  const backups = report?.backupStatus || {}

  return <div className="list" style={{ gap: 12 }}>
    <div className="card">
      <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: '0 0 2px' }}>{adminT('Security Center')}</h2>
          <div className="adm-lead" style={{ marginBottom: 0 }}>
            {adminT('Live portal session oversight, suspicious activity alerts, audit trails, redacted API errors, and storage health.')}
          </div>
        </div>
        <Button type="button" size="sm" icon="reset" disabled={loading} onClick={load}>{adminT('Refresh')}</Button>
      </div>
      {error && <div className="adm-result bad" role="alert"><b>{adminT('Could not load security center')}</b>{error}</div>}
      {loading && !report && <div className="adm-empty">{adminT('Loading security telemetry…')}</div>}
    </div>

    {report && <>
      {/* KPI grid */}
      <div className="adm-analytics-metrics">
        <div className="adm-analytics-metric">
          <span>{adminT('Active sessions')}</span>
          <strong>{report.activeAdminSessions?.count ?? 0}</strong>
          <small>{adminT('Across {0} active admins', cfg.activeAdmins ?? 0)}</small>
        </div>
        <div className="adm-analytics-metric">
          <span>{adminT('Admin logins (24h)')}</span>
          <strong>{report.adminLogins?.last24h ?? 0}</strong>
          <small>{adminT('{0} total recorded', report.adminLogins?.total ?? 0)}</small>
        </div>
        <div className="adm-analytics-metric">
          <span>{adminT('Failed attempts (24h)')}</span>
          <strong>{report.failedAttempts?.last24h ?? 0}</strong>
          <small>{adminT('{0} in last 1h · {1} throttled', report.failedAttempts?.last1h ?? 0, report.failedAttempts?.throttled ?? 0)}</small>
        </div>
        <div className="adm-analytics-metric">
          <span>{adminT('API errors')}</span>
          <strong>{report.apiErrors?.count5xx ?? 0} / {report.apiErrors?.count4xx ?? 0}</strong>
          <small>{adminT('5xx / 4xx ({0} buffered)', report.apiErrors?.total ?? 0)}</small>
        </div>
      </div>

      {/* Suspicious Alerts */}
      <div className="card">
        <h3 style={{ margin: '0 0 8px' }}><Icon name="warning" /> {adminT('Suspicious Activity Alerts')}</h3>
        {!alerts.length ? (
          <div className="adm-result ok">{adminT('No suspicious activity alerts detected.')}</div>
        ) : (
          <div className="list" style={{ gap: 8 }}>
            {alerts.map(a => (
              <div key={a.id || a.code} className={'adm-result ' + (alertTone(a.severity) === 'bad' ? 'bad' : '')} style={{ marginTop: 0 }}>
                <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <span className={'adm-pill ' + alertTone(a.severity)}>{a.severity}</span>
                  <span className="dim small">{fmtTime(a.ts)}</span>
                </div>
                <div style={{ marginTop: 6, fontWeight: 600 }}>{a.message}</div>
                <div className="dim small">{a.code} · {adminT('{0} events', a.count)}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Navigation Tabs */}
      <div className="card">
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {[
              ['sessions', adminT('Sessions ({0})', visibleSessions.length)],
              ['logins', adminT('Admin Logins ({0})', report.adminLogins?.recent?.length ?? 0)],
              ['failures', adminT('Failed Attempts ({0})', report.failedAttempts?.recent?.length ?? 0)],
              ['changes', adminT('Security & Role Changes ({0})', report.roleChanges?.recent?.length ?? 0)],
              ['errors', adminT('API Errors ({0})', report.apiErrors?.recent?.length ?? 0)],
            ].map(([id, label]) => (
              <button key={id} type="button" className={'chip' + (tab === id ? ' on' : '')} aria-pressed={tab === id} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </div>
          {tab === 'sessions' && (
            <button type="button" className={'chip' + (showRevoked ? ' on' : '')} aria-pressed={showRevoked} onClick={() => setShowRevoked(v => !v)}>
              {adminT('Include revoked')}
            </button>
          )}
        </div>

        {tab === 'sessions' && (
          !visibleSessions.length
            ? <div className="adm-empty">{adminT('No sessions matching filter.')}</div>
            : <div style={{ overflowX: 'auto' }}>
              <table className="adm-notify-table">
                <thead>
                  <tr>
                    <th>{adminT('Admin')}</th>
                    <th>{adminT('Status')}</th>
                    <th>{adminT('IP / Client')}</th>
                    <th>{adminT('Last seen')}</th>
                    <th>{adminT('Expires')}</th>
                    <th>{adminT('Actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleSessions.map(s => {
                    const isCurrent = !!currentSid && s.sid === currentSid
                    const isRevoked = !!(s.revokedAt || s.revoked)
                    const isExpired = !!(s.expiresAt && Date.parse(s.expiresAt) <= Date.now())
                    return (
                      <tr key={s.sid}>
                        <td>
                          <div style={{ fontWeight: 600 }}>{s.username || s.adminId}</div>
                          <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{s.role} · {s.sid}</div>
                        </td>
                        <td>
                          {isCurrent && <span className="adm-pill acc">{adminT('Current')}</span>}{' '}
                          {isRevoked
                            ? <span className="adm-pill bad">{adminT('Revoked')}</span>
                            : isExpired
                              ? <span className="adm-pill warn">{adminT('Expired')}</span>
                              : <span className="adm-pill ok">{adminT('Active')}</span>}
                        </td>
                        <td>
                          <div>{s.ip || '—'}</div>
                          <div className="dim" style={{ fontSize: 'var(--fs-caption2)', maxWidth: 220, overflowWrap: 'anywhere' }}>{s.userAgent || '—'}</div>
                        </td>
                        <td>{fmtTime(s.lastSeenAt || s.lastUsedAt || s.createdAt)}</td>
                        <td>{fmtTime(s.expiresAt)}</td>
                        <td>
                          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                            {!isRevoked && (
                              <Button
                                type="button"
                                size="xs"
                                variant="danger"
                                disabled={busyKey === 'sid:' + s.sid}
                                onClick={() => revokeSession(s)}
                              >
                                {adminT('Revoke')}
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="xs"
                              disabled={busyKey === 'adm:' + s.adminId}
                              onClick={() => revokeAllForAdmin(s)}
                            >
                              {adminT('Revoke all')}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
        )}

        {tab === 'logins' && <AuditRows rows={report.adminLogins?.recent} emptyText={adminT('No admin logins recorded.')} />}
        {tab === 'failures' && <AuditRows rows={report.failedAttempts?.recent} emptyText={adminT('No failed attempts recorded.')} />}
        {tab === 'changes' && <AuditRows rows={report.roleChanges?.recent} emptyText={adminT('No security or role changes recorded.')} />}

        {tab === 'errors' && (
          !(report.apiErrors?.recent?.length)
            ? <div className="adm-empty">{adminT('No API errors recorded in memory.')}</div>
            : <div style={{ overflowX: 'auto' }}>
              <table className="adm-notify-table">
                <thead>
                  <tr>
                    <th>{adminT('Status')}</th>
                    <th>{adminT('Request')}</th>
                    <th>{adminT('Message')}</th>
                    <th>{adminT('Time')}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.apiErrors.recent.map((e, i) => (
                    <tr key={e.id || i}>
                      <td><span className={'adm-pill ' + (e.status >= 500 ? 'bad' : 'warn')}>{e.status}</span></td>
                      <td><code>{e.method} {e.route}</code>{e.code ? <div className="dim small">{e.code}</div> : null}</td>
                      <td>{e.message}</td>
                      <td>{fmtTime(e.ts)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
        )}
      </div>

      {/* Security Checklist + Storage Health */}
      <div className="adm-analytics-grid">
        <div className="card">
          <h3 style={{ margin: '0 0 8px' }}><Icon name="lock" /> {adminT('Security Configuration')}</h3>
          <div className="adm-analytics-status">
            <StatusRow label={adminT('Admin portal configured')} ok={cfg.adminConfigured} />
            <StatusRow label={adminT('Passkeys configured')} ok={cfg.passkeysConfigured} />
            <StatusRow label={adminT('Password login configured')} ok={cfg.passwordLoginConfigured} warnWhenFalse />
            <StatusRow label={adminT('Audit logging enabled')} ok={cfg.auditLoggingEnabled} />
            <StatusRow label={adminT('Server secret file present')} ok={cfg.secretPresent} />
            <StatusRow label={adminT('Storage secret permissions ok')} ok={health.secretModeOk} />
            <StatusRow label={adminT('Maintenance mode')} ok={!cfg.maintenanceMode} okText={adminT('Off')} badText={adminT('On')} warnWhenFalse />
            <StatusRow label={adminT('AI Coach connected')} ok={cfg.coachConnected} okText={cfg.coachEnabled ? adminT('Connected') : adminT('Off')} badText={cfg.coachEnabled ? adminT('Not connected') : adminT('Disabled')} warnWhenFalse />
          </div>
        </div>

        <div className="card">
          <h3 style={{ margin: '0 0 8px' }}><Icon name="shield" /> {adminT('Storage & Backup Posture')}</h3>
          <div className="adm-analytics-status">
            <StatusRow label={adminT('DATA_DIR exists')} ok={health.dataDirExists} />
            <StatusRow label={adminT('DATA_DIR writable')} ok={health.writable} />
            <div><span>{adminT('Main database (db.json)')}</span><b className={'adm-pill ' + (health.dbExists ? 'ok' : 'bad')}>{health.dbExists ? fmtBytes(health.dbBytes) : adminT('Missing')}</b></div>
            <div><span>{adminT('Audit log (audit.log)')}</span><b className={'adm-pill ' + (health.auditLogExists ? 'ok' : 'warn')}>{health.auditLogExists ? fmtBytes(health.auditLogBytes) : adminT('Missing')}</b></div>
            <div><span>{adminT('Users / Disabled')}</span><b>{health.usersCount ?? 0} / {health.disabledUsersCount ?? 0}</b></div>
            <div><span>{adminT('Manual backups')}</span><b>{backups.backupsCount ?? 0}</b></div>
            <div><span>{adminT('Deletion snapshots')}</span><b>{backups.deletionSnapshots ?? 0}</b></div>
            <div><span>{adminT('Latest snapshot')}</span><b>{fmtTime(backups.latestSnapshotAt)}</b></div>
          </div>
        </div>
      </div>
    </>}
  </div>
}

function StatusRow({ label, ok, okText, badText, warnWhenFalse = false }) {
  const cls = ok ? 'ok' : (warnWhenFalse ? 'warn' : 'bad')
  const text = ok ? (okText || adminT('Yes')) : (badText || adminT('No'))
  return <div><span>{label}</span><b className={'adm-pill ' + cls}>{text}</b></div>
}

function AuditRows({ rows, emptyText }) {
  if (!rows?.length) return <div className="adm-empty">{emptyText}</div>
  return (
    <div className="list">
      {rows.map((r, i) => (
        <div key={r.id || i} className="item" style={{ cursor: 'default' }}>
          <div className="grow">
            <div className="tt" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span>{r.ev}</span>
              <span className={'adm-pill ' + (r.ok !== false ? 'ok' : 'bad')}>{r.ok !== false ? adminT('ok') : adminT('failed')}</span>
            </div>
            <div className="ss">
              {[r.name || r.uid, r.tname || r.tgt ? `→ ${r.tname || r.tgt}` : '', r.ip, r.msg].filter(Boolean).join(' · ')}
            </div>
          </div>
          <span className="dim small" style={{ flex: 'none' }}>{fmtTime(r.ts)}</span>
        </div>
      ))}
    </div>
  )
}
