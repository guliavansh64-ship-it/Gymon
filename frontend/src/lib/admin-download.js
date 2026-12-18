import { appBase, remoteAuth } from './api.js'

export async function adminDownload(path, filename) {
  const auth = remoteAuth()
  const base = auth?.base ? auth.base.replace(/\/$/, '') : appBase().replace(/\/$/, '')
  const res = await fetch(base + path, { headers: auth?.headers || {}, credentials: auth ? 'omit' : 'same-origin' })
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try { const data = await res.json(); if (data?.error) msg = data.error } catch { /* plain text */ }
    throw new Error(msg)
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
