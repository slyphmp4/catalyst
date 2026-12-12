import { useState, useEffect, useCallback } from 'react'

export type ConsoleTheme = 'monokai' | 'solarized-dark' | 'solarized-light' | 'dracula' | 'nord'
export type ConsoleFontSize = 'small' | 'medium' | 'large'

export interface ConsolePreferences {
  theme: ConsoleTheme
  fontSize: ConsoleFontSize
}

export interface AppPreferences {
  console: ConsolePreferences
  dashboardPassword?: string
  enableMobileLink: boolean
}

const DEFAULT_PREFERENCES: AppPreferences = {
  console: {
    theme: 'monokai',
    fontSize: 'medium'
  },
  enableMobileLink: false
}

const STORAGE_KEY = 'catalyst:preferences'

export function usePreferences() {
  const [preferences, setPreferences] = useState<AppPreferences>(DEFAULT_PREFERENCES)
  const [loaded, setLoaded] = useState(false)
  const [dirty, setDirty] = useState(false)

  // Hydrate once. Storage may be unavailable even when the renderer is otherwise usable.
  useEffect(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY)
      if (stored) setPreferences(JSON.parse(stored))
    } catch (error) {
      console.error('Failed to load preferences:', error)
    } finally {
      setLoaded(true)
    }
  }, [])

  // Persist committed state, never perform I/O inside a React state updater.
  // Avoid overwriting existing storage until the user actually changes a preference.
  useEffect(() => {
    if (!loaded || !dirty) return
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences))
    } catch (error) {
      console.error('Failed to save preferences:', error)
    }
  }, [loaded, dirty, preferences])

  const savePreferences = useCallback((newPrefs: AppPreferences) => {
    setPreferences(newPrefs)
    setDirty(true)
  }, [])

  const updateConsoleTheme = useCallback((theme: ConsoleTheme) => {
    setPreferences(prev => ({ ...prev, console: { ...prev.console, theme } }))
    setDirty(true)
  }, [])

  const updateConsoleFontSize = useCallback((fontSize: ConsoleFontSize) => {
    setPreferences(prev => ({ ...prev, console: { ...prev.console, fontSize } }))
    setDirty(true)
  }, [])

  const updateDashboardPassword = useCallback((password?: string) => {
    setPreferences(prev => ({ ...prev, dashboardPassword: password }))
    setDirty(true)
  }, [])

  const toggleMobileLink = useCallback((enabled: boolean) => {
    setPreferences(prev => ({ ...prev, enableMobileLink: enabled }))
    setDirty(true)
  }, [])

  return {
    preferences,
    loaded,
    savePreferences,
    updateConsoleTheme,
    updateConsoleFontSize,
    updateDashboardPassword,
    toggleMobileLink
  }
}
