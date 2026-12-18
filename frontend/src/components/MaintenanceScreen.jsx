import { t } from '../lib/i18n.js'
import { Button } from './ui.jsx'
import { BrandMark } from './BrandLogo.jsx'

export default function MaintenanceScreen({ appName = 'GymOn', message = '', onRefresh = () => window.location.reload() }) {
  return <main className="narrow" style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 24 }}>
    <section className="card" role="status" style={{ width: '100%', textAlign: 'center', padding: 24 }}>
      <BrandMark height={42} />
      <h1 style={{ margin: '20px 0 8px' }}>{t('Temporarily unavailable')}</h1>
      <p className="dim" style={{ lineHeight: 1.55 }}>{message}</p>
      <div className="dim small" style={{ margin: '16px 0' }}>{appName}</div>
      <Button variant="primary" onClick={onRefresh}>{t('Check again')}</Button>
      <p className="dim small" style={{ marginTop: 16 }}>{t('Administrators can still open the admin dashboard.')}</p>
      <a href="/admin">{t('Open admin dashboard')}</a>
    </section>
  </main>
}
