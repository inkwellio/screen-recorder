import type { QingluBridge } from '../shared/bridge'

declare global {
  interface Window {
    qinglu: QingluBridge
  }
}

export {}
