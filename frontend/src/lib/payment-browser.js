// Hosted payments leave the app's authenticated WebView. Native builds open the system browser
// and keep GymOn active so it can poll its own backend for a verified result.
export async function isNativePaymentApp() {
  try {
    const { Capacitor } = await import('@capacitor/core')
    return !!Capacitor?.isNativePlatform?.()
  } catch { return false }
}

export async function openHostedPayment(url) {
  const { Capacitor, registerPlugin } = await import('@capacitor/core')
  if (!Capacitor?.isNativePlatform?.()) return false
  const browser = registerPlugin('OidcBrowser')
  await browser.openExternal({ url })
  return true
}
