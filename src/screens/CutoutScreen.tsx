import { useEffect } from 'react'
import { runCutout } from '../lib/cutout'

/** Hidden window that cuts the person out of the camera picture and hands the frames to the recorder. */
export function CutoutScreen() {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const size = Number(params.get('size'))
    const abort = new AbortController()
    runCutout({
      deviceName: params.get('device') ?? '',
      canvas: document.createElement('canvas'),
      size,
      signal: abort.signal,
      onFrame: (ctx) => window.lightrec.cutoutFrame(new Uint8Array(ctx.getImageData(0, 0, size, size).data.buffer)),
    }).catch((error) => {
      if (!abort.signal.aborted) window.lightrec.cutoutFailed(error instanceof Error ? error.message : String(error))
    })
    return () => abort.abort()
  }, [])
  return null
}
