import type { LightRecBridge } from '../shared/bridge'

declare global {
  interface Window {
    lightrec: LightRecBridge
  }
  /** Chromium API that TypeScript's DOM library does not declare. */
  class MediaStreamTrackProcessor {
    constructor(init: { track: MediaStreamTrack; maxBufferSize?: number })
    readonly readable: ReadableStream<VideoFrame>
  }
}

export {}
