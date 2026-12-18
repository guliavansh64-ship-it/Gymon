import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api.js'
import { adminT } from '../lib/admin-i18n.js'
import { useLang } from '../lib/i18n.js'
import { useUI } from '../store/useUI.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button, TextField } from '../components/ui.jsx'

const DEFAULT_ROLE_IDS = [
  'super_admin',
  'admin',
  'subscription_manager',
  'support_manager',
  'content_manager',
  'finance_manager',
]

function normalizePermissionCatalog(raw) {
  if (Array.isArray(raw)) {
    return raw.map(p => typeof p === 'string'
      ? { id: p, group: p.split('.')[0] || 'other', label: p }
      : { id: p.id, group: p.group || (p.id?.split('.')[0] || 'other'), label: p.label || p.id })
  }
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([id, v]) => typeof v === 'string'
      ? { id, group: id.split('.')[0] || 'other', label: v }
      : { id, group: v?.group || id.split('.')[0] || 'other', label: v?.label || id })
  }
  return []
}

function fmtDate(val) {
  if (!val) return adminT('never')
  const d = new Date(val)
  return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleString()
}

export default function AdminRolesPanel({ currentAdmin = null, tick = 0 }) {
  useLang()
  const toast = useUI(s => s.toast)

  const [roles, setRoles] = useState([])
  const [permissions, setPermissions] = useState([])
  const [admins, setAdmins] = useState([])
  const [selectedRoleId, setSelectedRoleId] = useState('admin')
  const [permDraft, setPermDraft] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [savingRole, setSavingRole] = useState(false)
  const [busyAdminId, setBusyAdminId] = useState('')

  const [newUsername, setNewUsername] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newRole, setNewRole] = useState('admin')
  const [creating, setCreating] = useState(false)
  const [createErr, setCreateErr] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [rolesRes, adminsRes] = await Promise.all([
        api('/api/admin/roles'),
        api('/api/admin/admins'),
      ])
      const nextRoles = Array.isArray(rolesRes?.roles) ? rolesRes.roles : (Array.isArray(adminsRes?.roles) ? adminsRes.roles : [])
      setRoles(nextRoles)
      setPermissions(normalizePermissionCatalog(rolesRes?.permissions))
      setAdmins(Array.isArray(adminsRes?.admins) ? adminsRes.admins : [])
      setSelectedRoleId(prev => nextRoles.some(r => r.id === prev) ? prev : (nextRoles[0]?.id || 'admin'))
    } catch (e) {
      setError(e?.message || adminT('Failed to load roles and admins'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load, tick])

  const selectedRole = useMemo(
    () => roles.find(r => r.id === selectedRoleId) || null,
    [roles, selectedRoleId]
  )

  useEffect(() => {
    if (!selectedRole) { setPermDraft([]); return }
    setPermDraft(Array.isArray(selectedRole.permissions) ? [...selectedRole.permissions] : [])
  }, [selectedRole])

  const groupedPermissions = useMemo(() => {
    const groups = new Map()
    for (const p of permissions) {
      const g = p.group || 'other'
      if (!groups.has(g)) groups.set(g, [])
      groups.get(g).push(p)
    }
    return Array.from(groups.entries())
  }, [permissions])

  const isSuperRole = selectedRole?.id === 'super_admin' || selectedRole?.mutable === false

  const togglePerm = id => {
    if (isSuperRole) return
    setPermDraft(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  const saveRolePerms = async () => {
    if (!selectedRole || isSuperRole) return
    setSavingRole(true)
    try {
      await api(`/api/admin/roles/${encodeURIComponent(selectedRole.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ permissions: permDraft }),
      })
      toast(adminT('Role permissions saved'))
      await load()
    } catch (e) {
      toast(e?.message || adminT('Could not update role permissions'))
    } finally {
      setSavingRole(false)
    }
  }

  const resetRoleDefaults = () => {
    if (!selectedRole || isSuperRole) return
    confirmSheet({
      title: adminT('Reset {0} permissions to defaults?', selectedRole.label || selectedRole.name || selectedRole.id),
      message: adminT('This discards custom permission overrides for this role and restores the default RBAC policy.'),
      confirmText: adminT('Reset defaults'),
      danger: true,
      onConfirm: async () => {
        setSavingRole(true)
        try {
          await api(`/api/admin/roles/${encodeURIComponent(selectedRole.id)}`, {
            method: 'PUT',
            body: JSON.stringify({ permissions: null }),
          })
          toast(adminT('Role reset to defaults'))
          await load()
        } catch (e) {
          toast(e?.message || adminT('Could not reset role'))
        } finally {
          setSavingRole(false)
        }
      },
    })
  }

  const createAdmin = async e => {
    e.preventDefault()
    setCreateErr('')
    if (newUsername.trim().length < 2) { setCreateErr(adminT('Username must be at least 2 characters.')); return }
    if (newPassword.length < 10) { setCreateErr(adminT('Password must be at least 10 characters.')); return }
    setCreating(true)
    try {
      await api('/api/admin/admins', {
        method: 'POST',
        body: JSON.stringify({ username: newUsername.trim(), password: newPassword, role: newRole }),
      })
      setNewUsername('')
      setNewPassword('')
      setNewRole('admin')
      toast(adminT('Admin account created'))
      await load()
    } catch (e2) {
      setCreateErr(e2?.message || adminT('Could not create admin account'))
    } finally {
      setCreating(false)
    }
  }

  const changeAdminRole = async (adm, role) => {
    setBusyAdminId(adm.id)
    try {
      await api(`/api/admin/admins/${encodeURIComponent(adm.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ role }),
      })
      toast(adminT('Admin role updated'))
      await load()
    } catch (e) {
      toast(e?.message || adminT('Could not update admin role'))
    } finally {
      setBusyAdminId('')
    }
  }

  const toggleAdminDisabled = adm => {
    const nextDisabled = !adm.disabled
    if (nextDisabled) {
      confirmSheet({
        title: adminT('Disable admin "{0}"?', adm.username),
        message: adminT('Their active portal sessions will be revoked immediately and they cannot sign in until re-enabled.'),
        confirmText: adminT('Disable'),
        danger: true,
        onConfirm: async () => {
          setBusyAdminId(adm.id)
          try {
            await api(`/api/admin/admins/${encodeURIComponent(adm.id)}`, {
              method: 'PUT',
              body: JSON.stringify({ disabled: true }),
            })
            toast(adminT('Admin disabled'))
            await load()
          } catch (e) {
            toast(e?.message || adminT('Could not disable admin'))
          } finally {
            setBusyAdminId('')
          }
        },
      })
      return
    }
    setBusyAdminId(adm.id)
    api(`/api/admin/admins/${encodeURIComponent(adm.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ disabled: false }),
    })
      .then(() => { toast(adminT('Admin re-enabled')); return load() })
      .catch(e => toast(e?.message || adminT('Could not enable admin')))
      .finally(() => setBusyAdminId(''))
  }

  const deleteAdminAccount = adm => confirmSheet({
    title: adminT('Delete admin "{0}"?', adm.username),
    message: adminT('This permanently deletes this admin account and revokes all of their sessions.'),
    confirmText: adminT('Delete admin'),
    danger: true,
    onConfirm: async () => {
      setBusyAdminId(adm.id)
      try {
        await api(`/api/admin/admins/${encodeURIComponent(adm.id)}`, { method: 'DELETE' })
        toast(adminT('Admin account deleted'))
        await load()
      } catch (e) {
        toast(e?.message || adminT('Could not delete admin'))
      } finally {
        setBusyAdminId('')
      }
    },
  })

  const roleSelectOptions = roles.length
    ? roles.map(r => ({ id: r.id, label: r.label || r.name || r.id }))
    : DEFAULT_ROLE_IDS.map(id => ({ id, label: id }))

  return <div className="list" style={{ gap: 12 }}>
    <div className="card">
      <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: '0 0 2px' }}>{adminT('Roles & RBAC')}</h2>
          <div className="adm-lead" style={{ marginBottom: 0 }}>
            {adminT('Manage admin staff accounts, role assignments, and granular permission policies.')}
          </div>
        </div>
        <Button type="button" size="sm" icon="reset" disabled={loading} onClick={load}>{adminT('Refresh')}</Button>
      </div>
      {error && <div className="adm-result bad" role="alert"><b>{adminT('Could not load RBAC data')}</b>{error}</div>}
      {loading && !roles.length && <div className="adm-empty">{adminT('Loading roles and admin accounts…')}</div>}
    </div>

    {/* Role Permission Matrix */}
    {roles.length > 0 && (
      <div className="card">
        <h3 style={{ margin: '0 0 8px' }}><Icon name="shield" /> {adminT('Role Permission Matrix')}</h3>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
          {roles.map(r => (
            <button
              key={r.id}
              type="button"
              className={'chip nocap' + (r.id === selectedRoleId ? ' on' : '')}
              aria-pressed={r.id === selectedRoleId}
              onClick={() => setSelectedRoleId(r.id)}
            >
              {r.label || r.name || r.id} ({r.adminCount ?? 0})
            </button>
          ))}
        </div>

        {selectedRole && (
          <>
            <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
              <div>
                <div style={{ fontWeight: 700 }}>{selectedRole.label || selectedRole.name || selectedRole.id}</div>
                <div className="dim small">{selectedRole.description}</div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                {isSuperRole && <span className="adm-pill acc">{adminT('Locked full access')}</span>}
                {!isSuperRole && selectedRole.customized && <span className="adm-pill warn">{adminT('Customized')}</span>}
              </div>
            </div>

            {isSuperRole && (
              <div className="adm-hint">
                {adminT('Super Admin always retains unrestricted access across all permissions and cannot be restricted.')}
              </div>
            )}

            <div className="list" style={{ gap: 10, marginTop: 8 }}>
              {groupedPermissions.map(([group, items]) => (
                <div key={group} style={{ padding: 10, borderRadius: 12, background: 'var(--surface-2)' }}>
                  <div className="adm-group-t">{group}</div>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    {items.map(p => {
                      const checked = isSuperRole || permDraft.includes('*') || permDraft.includes(p.id)
                      return (
                        <label
                          key={p.id}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '6px 10px',
                            borderRadius: 10,
                            background: 'var(--surface)',
                            fontSize: 'var(--fs-footnote)',
                            cursor: isSuperRole ? 'default' : 'pointer',
                            opacity: isSuperRole ? 0.85 : 1,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isSuperRole || savingRole}
                            onChange={() => togglePerm(p.id)}
                          />
                          <span>{p.label}</span>
                        </label>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>

            {!isSuperRole && (
              <div className="adm-actions" style={{ marginTop: 12 }}>
                <Button type="button" variant="primary" disabled={savingRole} onClick={saveRolePerms}>
                  {savingRole ? adminT('Saving…') : adminT('Save role permissions')}
                </Button>
                <Button type="button" disabled={savingRole} onClick={resetRoleDefaults}>
                  {adminT('Reset to defaults')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    )}

    {/* Create Admin Form */}
    <form className="card" onSubmit={createAdmin}>
      <h3 style={{ margin: '0 0 8px' }}><Icon name="plus" /> {adminT('Create Admin Account')}</h3>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="adm-field" style={{ flex: '1 1 180px' }}>
          <label>{adminT('Username')}</label>
          <TextField value={newUsername} maxLength={40} autoComplete="off" onChange={e => setNewUsername(e.target.value)} placeholder={adminT('2 to 40 characters')} />
        </div>
        <div className="adm-field" style={{ flex: '1 1 180px' }}>
          <label>{adminT('Initial password')}</label>
          <TextField type="password" value={newPassword} maxLength={256} autoComplete="new-password" onChange={e => setNewPassword(e.target.value)} placeholder={adminT('At least 10 characters')} />
        </div>
        <div className="adm-field" style={{ flex: '1 1 180px' }}>
          <label>{adminT('Role')}</label>
          <select className="adm-select" value={newRole} onChange={e => setNewRole(e.target.value)}>
            {roleSelectOptions.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </div>
      </div>
      {createErr && <div className="adm-result bad" role="alert">{createErr}</div>}
      <div className="adm-actions">
        <Button type="submit" variant="primary" disabled={creating}>{creating ? adminT('Creating…') : adminT('Create admin')}</Button>
      </div>
    </form>

    {/* Admin Accounts Table */}
    <div className="card">
      <h3 style={{ margin: '0 0 8px' }}><Icon name="personCircle" /> {adminT('Admin Accounts ({0})', admins.length)}</h3>
      {!admins.length && !loading && <div className="adm-empty">{adminT('No admin accounts found.')}</div>}
      <div className="list">
        {admins.map(adm => {
          const isSelf = currentAdmin?.id && currentAdmin.id === adm.id
          const busy = busyAdminId === adm.id
          return (
            <div key={adm.id} className="item" style={{ alignItems: 'flex-start', opacity: adm.disabled ? 0.6 : 1 }}>
              <div className="grow">
                <div className="tt" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span>{adm.username}</span>
                  <span className="adm-pill acc">{adm.role}</span>
                  {adm.owner && <span className="adm-pill ok">{adminT('owner')}</span>}
                  {isSelf && <span className="adm-pill">{adminT('You')}</span>}
                  {adm.disabled && <span className="adm-pill bad">{adminT('disabled')}</span>}
                </div>
                <div className="ss">
                  {adminT('{0} passkeys', adm.passkeyCount ?? 0)} · {adm.hasPassword ? adminT('password set') : adminT('passkey only')} · {adminT('Last login: {0}', fmtDate(adm.lastLoginAt))}
                  {adm.lastLoginIp ? ` · ${adm.lastLoginIp}` : ''}
                </div>
              </div>
              <div className="row" style={{ gap: 6, flex: 'none', flexWrap: 'wrap', alignItems: 'center' }}>
                <select
                  className="adm-select"
                  style={{ width: 'auto', minHeight: 36, padding: '6px 32px 6px 10px' }}
                  aria-label={adminT('Role for {0}', adm.username)}
                  value={adm.role}
                  disabled={busy}
                  onChange={e => changeAdminRole(adm, e.target.value)}
                >
                  {roleSelectOptions.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
                </select>
                <Button
                  type="button"
                  size="xs"
                  variant={adm.disabled ? 'primary' : 'danger'}
                  disabled={busy || isSelf}
                  onClick={() => toggleAdminDisabled(adm)}
                >
                  {adm.disabled ? adminT('Enable') : adminT('Disable')}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="danger"
                  icon="trash"
                  disabled={busy || isSelf}
                  aria-label={adminT('Delete {0}', adm.username)}
                  onClick={() => deleteAdminAccount(adm)}
                />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  </div>
}
