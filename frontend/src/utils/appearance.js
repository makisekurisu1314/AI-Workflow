export const defaultAppearance = { accentColor: '#6956d8', darkMode: false }

export function readSiteAppearance() {
  try {
    return { ...defaultAppearance, ...JSON.parse(localStorage.getItem('ai-workflow-site-appearance') || '{}') }
  } catch {
    return defaultAppearance
  }
}
