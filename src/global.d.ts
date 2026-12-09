import type { LightRecBridge } from '../shared/bridge'

declare global {
  interface Window {
    lightrec: LightRecBridge
  }
}

export {}
