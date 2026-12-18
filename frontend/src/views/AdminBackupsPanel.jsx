import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { adminDownload } from '../lib/admin-download.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import { useUI } from '../store/useUI.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button, Switch, TextField } from '../components/ui.jsx'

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

function healthTone(status) {
  if (status === 'ok' || status === 'healthy') return 'ok'
  if (status === 'missing' || status === 'incomplete') return 'warn'
  return 'bad'
}

export default function AdminBackupsPanel({ tick = 0, currentAdmin = null }) {
  useLang()
  const toast = useUI(s => s.toast)

  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')

  const [note, setNote] = useState('')
  const [includeUserStates, setIncludeUserStates] = useState(false)

  const [restoreMode, setRestoreMode] = useState('saved') // 'saved' | 'upload'
  const [selectedBackupId, setSelectedBackupId] = useState('')
  const [uploadedPayload, setUploadedPayload] = useState(null)
  const [uploadedFileName, setUploadedFileName] = useState('')
  const [confirmPhrase, setConfirmPhrase] = useState('')
  const [restoreResult, setRestoreResult] = useState(null)

  const canManage = !currentAdmin
    || currentAdmin.owner
    || currentAdmin.role === 'super_admin'
    || (Array.isArray(currentAdmin.permissions) && (currentAdmin.permissions.includes('*') || currentAdmin.permissions.includes('backups.manage')))

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await api('/api/admin/backups')
      setData(res)
      const firstValid = (res?.backups || []).find(b => b.checksumValid !== false && b.status !== 'corrupt')
      setSelectedBackupId(prev => (res?.backups || []).some(b => b.id === prev) ? prev : (firstValid?.id || ''))
    } catch (e) {
      setError(e?.message || adminT('Failed to load backups and database health'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load, tick])

  const createBackup = async e => {
    e.preventDefault()
    if (!canManage) return
    setBusy('create')
    try {
      const res = await api('/api/admin/backups/create', {
        method: 'POST',
        body: JSON.stringify({ note: note.trim(), includeUserStates }),
      })
      setNote('')
      toast(adminT('Backup created: {0}', res?.backup?.filename || res?.backup?.id || ''))
      await load()
    } catch (e2) {
      toast(e2?.message || adminT('Could not create backup'))
    } finally {
      setBusy('')
    }
  }

  const downloadBackup = async b => {
    setBusy('dl:' + b.id)
    try {
      await adminDownload('/api/admin/backups/' + encodeURIComponent(b.id) + '?download=1', b.filename || b.id)
      toast(adminT('Backup downloaded'))
    } catch (e) {
      toast(e?.message || adminT('Could not download backup'))
    } finally {
      setBusy('')
    }
  }

  const deleteBackup = b => confirmSheet({
    title: adminT('Delete backup {0}?', b.filename || b.id),
    message: adminT('This permanently deletes the backup file from the server.'),
    confirmText: adminT('Delete backup'),
    danger: true,
    onConfirm: async () => {
      setBusy('del:' + b.id)
      try {
        await api(`/api/admin/backups/${encodeURIComponent(b.id)}`, { method: 'DELETE' })
        toast(adminT('Backup deleted'))
        await load()
      } catch (e) {
        toast(e?.message || adminT('Could not delete backup'))
      } finally {
        setBusy('')
      }
    },
  })

  const onFilePick = async e => {
    const file = e.target.files?.[0]
    if (!file) { setUploadedPayload(null); setUploadedFileName(''); return }
    try {
      const text = await file.text()
      const parsed = JSON.parse(text)
      setUploadedPayload(parsed)
      setUploadedFileName(file.name)
    } catch {
      setUploadedPayload(null)
      setUploadedFileName('')
      toast(adminT('Selected file is not valid JSON.'))
    }
  }

  const canTriggerRestore = canManage
    && confirmPhrase === 'RESTORE BACKUP'
    && ((restoreMode === 'saved' && !!selectedBackupId) || (restoreMode === 'upload' && !!uploadedPayload))

  const triggerRestore = () => {
    if (!canTriggerRestore) return
    const label = restoreMode === 'saved' ? selectedBackupId : (uploadedFileName || adminT('uploaded backup JSON'))
    confirmSheet({
      title: adminT('Restore database from {0}?', label),
      message: adminT('An automatic pre-restore safety snapshot will be created before any live store file is overwritten. This replaces live server data.'),
      confirmText: adminT('Restore now'),
      danger: true,
      onConfirm: async () => {
        setBusy('restore')
        setRestoreResult(null)
        try {
          const body = {
            confirmPhrase,
            ...(restoreMode === 'saved' ? { backupId: selectedBackupId } : { payload: uploadedPayload }),
          }
          const res = await api('/api/admin/backups/restore', {
            method: 'POST',
            body: JSON.stringify(body),
          })
          setRestoreResult(res)
          setConfirmPhrase('')
          toast(adminT('Backup restored safely'))
          await load()
        } catch (e) {
          toast(e?.message || adminT('Restore failed'))
        } finally {
          setBusy('')
        }
      },
    })
  }

  const backups = data?.backups || []
  const deletionSnapshots = data?.deletionSnapshots || data?.deletionBackups || []
  const health = data?.health || null

  return <div className="list" style={{ gap: 12 }}>
    <div className="card">
      <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: '0 0 2px' }}>{adminT('Backups & Database Health')}</h2>
          <div className="adm-lead" style={{ marginBottom: 0 }}>
            {adminT('Inspect JSON/NDJSON store integrity, export sanitized SHA-256 verified backups, and restore safely with automatic pre-restore snapshots.')}
          </div>
        </div>
        <Button type="button" size="sm" icon="reset" disabled={loading} onClick={load}>{adminT('Refresh')}</Button>
      </div>
      {!canManage && (
        <div className="adm-hint" style={{ marginTop: 8 }}>
          {adminT('Read-only mode: Super Admin or backups.manage permission is required to create, delete, or restore backups.')}
        </div>
      )}
      {error && <div className="adm-result bad" role="alert"><b>{adminT('Could not load backups')}</b>{error}</div>}
      {loading && !data && <div className="adm-empty">{adminT('Checking database health and backups…')}</div>}
    </div>

    {/* Database Health */}
    {health && (
      <div className="card">
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}><Icon name="shield" /> {adminT('Database & Store Health')}</h3>
          <span className={'adm-pill ' + healthTone(health.overallStatus)}>{adminT(health.overallStatus)}</span>
        </div>

        <div className="adm-analytics-metrics compact">
          <div className="adm-analytics-metric">
            <span>{adminT('Storage writable')}</span>
            <strong>{health.writable ? adminT('Yes') : adminT('No')}</strong>
            <small>{health.migration?.storeFormat || 'atomic-json'} · {adminT('v{0}', health.migration?.schemaVersion ?? 1)}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('User state files')}</span>
            <strong>{health.userStates?.count ?? 0}</strong>
            <small>{adminT('{0} corrupt · {1}', health.userStates?.corruptCount ?? 0, fmtBytes(health.userStates?.totalBytes || 0))}</small>
          </div>
          <div className="adm-analytics-metric">
            <span>{adminT('Checks OK / Missing / Corrupt')}</span>
            <strong>{health.migration?.checks?.ok ?? 0} / {health.migration?.checks?.missing ?? 0} / {health.migration?.checks?.corrupt ?? 0}</strong>
            <small>{adminT('Checked {0}', fmtTime(health.checkedAt))}</small>
          </div>
        </div>

        <details className="adm-fold" style={{ marginTop: 10 }}>
          <summary>{adminT('File integrity checks ({0})', (health.checks || []).length)} <Icon name="chevronRight" className="chev" /></summary>
          <div className="adm-fold-b" style={{ overflowX: 'auto' }}>
            <table className="adm-notify-table">
              <thead>
                <tr>
                  <th>{adminT('File')}</th>
                  <th>{adminT('Status')}</th>
                  <th>{adminT('Size')}</th>
                  <th>{adminT('Records')}</th>
                  <th>{adminT('Modified')}</th>
                </tr>
              </thead>
              <tbody>
                {(health.checks || []).map(c => (
                  <tr key={c.name}>
                    <td><code>{c.name}</code>{c.error ? <div className="small" style={{ color: 'var(--red)' }}>{c.error}</div> : null}</td>
                    <td><span className={'adm-pill ' + healthTone(c.status)}>{c.status}</span></td>
                    <td>{fmtBytes(c.sizeBytes || 0)}</td>
                    <td>{c.recordCount ?? 0}</td>
                    <td>{fmtTime(c.mtime)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    )}

    {/* Create Backup */}
    <form className="card" onSubmit={createBackup}>
      <h3 style={{ margin: '0 0 8px' }}><Icon name="folder" /> {adminT('Create Manual Backup')}</h3>
      <div className="adm-hint" style={{ marginTop: 0 }}>
        {adminT('Backups strip secrets, DATA_DIR/secret, admin.json, and runtime OAuth/API tokens while verifying integrity with a SHA-256 manifest.')}
      </div>
      <div className="adm-field">
        <label>{adminT('Backup note (optional)')}</label>
        <TextField value={note} maxLength={300} disabled={!canManage || !!busy} onChange={e => setNote(e.target.value)} placeholder={adminT('e.g. Before server upgrade')} />
      </div>
      <div className="row between" style={{ marginBottom: 12 }}>
        <div>
          <div className="small" style={{ fontWeight: 600 }}>{adminT('Include user training state files')}</div>
          <div className="dim" style={{ fontSize: 'var(--fs-caption2)' }}>{adminT('Include state-*.json user workout archives in this snapshot.')}</div>
        </div>
        <Switch checked={includeUserStates} disabled={!canManage || !!busy} aria-label={adminT('Include user training state files')} onChange={setIncludeUserStates} />
      </div>
      <Button type="submit" variant="primary" disabled={!canManage || !!busy}>
        {busy === 'create' ? adminT('Creating backup…') : adminT('Create backup')}
      </Button>
    </form>

    {/* Saved Backups */}
    <div className="card">
      <h3 style={{ margin: '0 0 8px' }}><Icon name="download" /> {adminT('Saved Backups ({0})', backups.length)}</h3>
      {!backups.length && !loading && <div className="adm-empty">{adminT('No manual or pre-restore backups saved yet.')}</div>}
      <div className="list">
        {backups.map(b => {
          const valid = b.checksumValid !== false && b.status !== 'corrupt'
          return (
            <div key={b.id} className="item" style={{ alignItems: 'flex-start' }}>
              <div className="grow">
                <div className="tt" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span>{b.filename || b.id}</span>
                  <span className="adm-pill acc">{b.kind || adminT('manual')}</span>
                  <span className={'adm-pill ' + (valid ? 'ok' : 'bad')}>{valid ? adminT('SHA-256 verified') : adminT('Corrupt')}</span>
                </div>
                <div className="ss">
                  {fmtTime(b.createdAt)} · {b.createdBy || adminT('admin')} · {fmtBytes(b.sizeBytes || 0)} · {adminT('{0} files', b.fileCount ?? b.manifest?.fileCount ?? 0)}
                </div>
                {b.note && <div className="dim small" style={{ marginTop: 2 }}>{b.note}</div>}
              </div>
              <div className="row" style={{ gap: 6, flex: 'none', flexWrap: 'wrap' }}>
                <Button type="button" size="xs" icon="download" disabled={busy === 'dl:' + b.id} onClick={() => downloadBackup(b)}>
                  {adminT('Download')}
                </Button>
                {canManage && valid && (
                  <Button type="button" size="xs" onClick={() => { setRestoreMode('saved'); setSelectedBackupId(b.id) }}>
                    {adminT('Select for restore')}
                  </Button>
                )}
                {canManage && (
                  <Button type="button" size="xs" variant="danger" icon="trash" disabled={busy === 'del:' + b.id} onClick={() => deleteBackup(b)} aria-label={adminT('Delete backup')} />
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>

    {/* Deletion Snapshots */}
    <div className="card">
      <h3 style={{ margin: '0 0 6px' }}><Icon name="history" /> {adminT('Account Deletion Snapshots ({0})', deletionSnapshots.length)}</h3>
      <div className="adm-lead" style={{ marginBottom: 8 }}>
        {adminT('Automatic recovery snapshots captured under DATA_DIR/admin-deletion-backups/ before deleting a user account.')}
      </div>
      {!deletionSnapshots.length
        ? <div className="adm-empty">{adminT('No deletion snapshots stored.')}</div>
        : <div className="list">
          {deletionSnapshots.map(s => (
            <div key={s.id} className="item" style={{ cursor: 'default' }}>
              <div className="grow">
                <div className="tt" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span>{s.targetName || s.targetId || s.id}</span>
                  <span className={'adm-pill ' + (s.valid ? 'ok' : 'warn')}>{s.valid ? adminT('valid') : adminT('incomplete')}</span>
                </div>
                <div className="ss">{s.id} · {fmtTime(s.createdAt)} · {fmtBytes(s.sizeBytes || 0)}</div>
              </div>
            </div>
          ))}
        </div>}
    </div>

    {/* Safe Restore */}
    <div className="card" style={{ borderColor: 'var(--red)' }}>
      <h3 style={{ margin: '0 0 6px' }}><Icon name="warning" /> {adminT('Restore Backup')}</h3>
      <div className="adm-lead" style={{ marginBottom: 10 }}>
        {adminT('Verifies SHA-256 checksums before writing any file and automatically creates a pre-restore safety snapshot first.')}
      </div>

      <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <button type="button" className={'chip' + (restoreMode === 'saved' ? ' on' : '')} aria-pressed={restoreMode === 'saved'} onClick={() => setRestoreMode('saved')}>
          {adminT('Saved backup')}
        </button>
        <button type="button" className={'chip' + (restoreMode === 'upload' ? ' on' : '')} aria-pressed={restoreMode === 'upload'} onClick={() => setRestoreMode('upload')}>
          {adminT('Upload JSON file')}
        </button>
      </div>

      {restoreMode === 'saved' ? (
        <div className="adm-field">
          <label>{adminT('Select verified backup')}</label>
          <select className="adm-select" value={selectedBackupId} disabled={!canManage} onChange={e => setSelectedBackupId(e.target.value)}>
            <option value="">{adminT('Choose a backup…')}</option>
            {backups.filter(b => b.checksumValid !== false && b.status !== 'corrupt').map(b => (
              <option key={b.id} value={b.id}>{b.filename || b.id} ({fmtTime(b.createdAt)})</option>
            ))}
          </select>
        </div>
      ) : (
        <div className="adm-field">
          <label>{adminT('Upload backup JSON file')}</label>
          <input type="file" accept=".json,application/json" disabled={!canManage} onChange={onFilePick} />
          {uploadedPayload && (
            <div className="adm-hint">
              {adminT('Loaded {0} · format={1} · files={2}',
                uploadedFileName,
                uploadedPayload.format || 'unknown',
                uploadedPayload.files ? Object.keys(uploadedPayload.files).length : 0)}
            </div>
          )}
        </div>
      )}

      <div className="adm-field">
        <label>{adminT('Type RESTORE BACKUP to confirm')}</label>
        <TextField
          value={confirmPhrase}
          disabled={!canManage}
          onChange={e => setConfirmPhrase(e.target.value)}
          placeholder="RESTORE BACKUP"
          autoComplete="off"
        />
      </div>

      <Button type="button" variant="danger" disabled={!canTriggerRestore || busy === 'restore'} onClick={triggerRestore}>
        {busy === 'restore' ? adminT('Restoring…') : adminT('Restore backup')}
      </Button>

      {restoreResult && (
        <div className="adm-result ok" role="status">
          <b>{adminT('Restore completed')}</b>
          <div>{adminT('Pre-restore safety snapshot saved as: {0}', restoreResult.preRestoreBackupId)}</div>
          <div className="small dim">
            {adminT('Restored {0} file(s) from {1} at {2}.', (restoreResult.restoredFiles || []).length, restoreResult.restoredFrom, fmtTime(restoreResult.restoredAt))}
            {restoreResult.requiresReload ? ' ' + adminT('Server process reload recommended.') : ''}
          </div>
        </div>
      )}
    </div>
  </div>
}
