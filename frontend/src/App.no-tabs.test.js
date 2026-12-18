// The Android app's first-launch card ("How do you want to use openGym?") showed the tab bar under
// it, and a tap on a tab changed the route behind the card and stacked history entries for back to
// walk through. Shell is not rendered in a test, so this reads the condition from the source.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8')

describe('the tab bar', () => {
  it('stays away from the first-launch onboarding', () => {
    const cond = app.match(/const noTabs = ([^\n]+)/)?.[1] || ''
    expect(cond).toContain('needsMobileOnboarding')
    expect(app).toMatch(/\{!noTabs && <TabBar /)
  })
})

describe('the first-launch choice', () => {
  // A phone with no pairing file has no guest to be `authed` with, so the choice comes before the
  // sign-in screen: otherwise a fresh install opened on a sign-in form it could not use.
  it('is shown before the sign-in screen', () => {
    const view = app.match(/const view = l => [^\n]+/)?.[0] || ''
    const onboarding = view.indexOf('needsMobileOnboarding')
    expect(onboarding).toBeGreaterThanOrEqual(0)
    expect(onboarding).toBeLessThan(view.indexOf('authed'))
  })
})
