import { useEffect, useState } from 'react'
import type { AppState } from '../shared/types'

export function useAppState(): AppState | null {
  const [state, setState] = useState<AppState | null>(null)
  useEffect(() => {
    void window.qinglu.getState().then(setState)
    return window.qinglu.onState(setState)
  }, [])
  return state
}
