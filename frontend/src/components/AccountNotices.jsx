import { useEffect, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { api } from '../lib/api.js'
import { DEMO } from '../lib/demo.js'
import { t } from '../lib/i18n.js'
import Icon from './Icon.jsx'

// In-app notifications and maintenance notice rendered on Home when returned by the backend.
export default function AccountNotices() {
  const config = useStore(s => s.config)
  const user = useStore(s => s.user)
  const [rows, setRows] = useState([])

  useEffect(() => {
    if (!user?.id || DEMO) { setRows([]); return }
    let live = true
    api('/api/account/notifications?unread=1')
      .then(r => { if (live && Array.isArray(r?.notifications)) setRows(r.notifications.slice(0, 3)) })
      .catch(() => {})
    return () => { live = false }
  }, [user?.id])

  const dismiss = id => {
    setRows(list => list.filter(x => x.id !== id))
    api('/api/account/notifications/read', { method: 'POST', body: JSON.stringify({ ids: [id] }) }).catch(() => {})
  }

  const site = config?.site || {}
  const system = site.system || site
  const maint = !!system.maintenanceMode
  if (!maint && !rows.length) return null

  return <>
    {maint && (
      <div className="card" role="status" style={{ borderColor: 'var(--orange)', marginBottom: 10 }}>
        <div className="row" style={{ gap: 10 }}>
          <span className="lrow-i" style={{ background: 'var(--orange)' }}><Icon name="warning" /></span>
          <div className="grow small" style={{ fontWeight: 500 }}>
            {system.maintenanceMessage || site.brand?.appName || 'GymOn'}
          </div>
        </div>
      </div>
    )}
    {rows.map(n => (
      <div key={n.id} className="card" style={{ marginBottom: 10 }}>
        <div className="row between" style={{ gap: 10, alignItems: 'flex-start' }}>
          <div className="row" style={{ gap: 10, minWidth: 0, alignItems: 'flex-start' }}>
            <span className="lrow-i" style={{ background: 'var(--acc)', flex: 'none' }}><Icon name="bell" /></span>
            <div style={{ minWidth: 0 }}>
              {n.title && <div className="small" style={{ fontWeight: 600 }}>{n.title}</div>}
              {n.body && <div className="small dim">{n.body}</div>}
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => dismiss(n.id)} style={{ flex: 'none' }}>{t('Dismiss')}</button>
        </div>
      </div>
    ))}
  </>
}
