import { useEffect, useState } from 'react'
import type { AppState } from '../shared/types'

export function useAppState(): AppState | null {
  const [state, setState] = useState<AppState | null>(null)
  useEffect(() => {
    void window.lightrec.getState().then(setState)
    return window.lightrec.onState(setState)
  }, [])
  return state
}
