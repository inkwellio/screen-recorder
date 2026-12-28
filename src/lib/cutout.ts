import type { ImageSegmenter } from '@mediapipe/tasks-vision'
// Bundled with the app, so segmentation works offline and no camera image leaves the computer.
// tasks-vision is pinned to 0.10.21: later releases (checked: 1.5.0) send usage metrics to Google.
import wasmLoaderPath from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url'
import wasmBinaryUrl from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url'
import modelUrl from '../assets/selfie_segmenter.tflite?url'
import { openCamera } from './camera'

/** The selfie segmentation model works on a square of this size. */
const MODEL_SIZE = 256
/** Confidence below LOW is background and above HIGH is person; in between is the soft edge. */
const LOW = 0.35
const HIGH = 0.8
/** Share of the previous mask kept, which stops the outline from flickering. */
const SMOOTHING = 0.35

async function readAsset(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`无法读取抠图组件 (${response.status})`)
  return response.arrayBuffer()
}

let segmenterTask: Promise<ImageSegmenter> | null = null
let lastTimestamp = 0

function loadSegmenter(): Promise<ImageSegmenter> {
  segmenterTask ??= (async () => {
    const [{ ImageSegmenter }, wasm, model] = await Promise.all([import('@mediapipe/tasks-vision'), readAsset(wasmBinaryUrl), readAsset(modelUrl)])
    // The packaged app runs from file://, where MediaPipe's loader refuses to fetch the wasm; a blob URL works.
    const wasmBinaryPath = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }))
    try {
      return await ImageSegmenter.createFromOptions(
        { wasmLoaderPath, wasmBinaryPath },
        { baseOptions: { modelAssetBuffer: new Uint8Array(model), delegate: 'CPU' }, runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false },
      )
    } finally {
      URL.revokeObjectURL(wasmBinaryPath)
    }
  })()
  segmenterTask.catch(() => {
    segmenterTask = null
  })
  return segmenterTask
}

function context2d(canvas: HTMLCanvasElement, size: number): CanvasRenderingContext2D {
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('无法创建画布')
  ctx.imageSmoothingQuality = 'high'
  return ctx
}

/**
 * Draws the camera's centre square into `canvas` with everything but the person transparent, until
 * `signal` aborts. Frames come straight from the track, so this also runs in a hidden window.
 * Rejects when the camera or the model fails, or the camera goes away.
 */
export async function runCutout(options: {
  deviceName: string
  canvas: HTMLCanvasElement
  size: number
  signal: AbortSignal
  onFrame: (ctx: CanvasRenderingContext2D) => void
}): Promise<void> {
  const { size, signal, onFrame } = options
  const segmenter = await loadSegmenter()
  if (signal.aborted) return
  const stream = await openCamera(options.deviceName, { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } })
  const stopTracks = () => stream.getTracks().forEach((track) => track.stop())
  try {
    if (signal.aborted) return
    const out = context2d(options.canvas, size)
    const input = context2d(document.createElement('canvas'), MODEL_SIZE)
    const mask = context2d(document.createElement('canvas'), MODEL_SIZE)
    const maskImage = mask.createImageData(MODEL_SIZE, MODEL_SIZE)
    const smooth = new Float32Array(MODEL_SIZE * MODEL_SIZE)
    let primed = false

    const draw = (frame: VideoFrame) => {
      const side = Math.min(frame.displayWidth, frame.displayHeight)
      const sx = (frame.displayWidth - side) / 2
      const sy = (frame.displayHeight - side) / 2
      // Converting the camera frame is the slow part (~12 ms), so do it once and scale the copy for the model.
      out.globalCompositeOperation = 'copy'
      out.drawImage(frame, sx, sy, side, side, 0, 0, size, size)
      input.drawImage(out.canvas, 0, 0, MODEL_SIZE, MODEL_SIZE)
      lastTimestamp = Math.max(lastTimestamp + 1, performance.now())
      segmenter.segmentForVideo(input.canvas, lastTimestamp, (result) => {
        const person = result.confidenceMasks?.[0]?.getAsFloat32Array()
        if (!person) return
        for (let i = 0; i < smooth.length; i += 1) {
          smooth[i] = primed ? smooth[i] * SMOOTHING + person[i] * (1 - SMOOTHING) : person[i]
          const t = Math.min(1, Math.max(0, (smooth[i] - LOW) / (HIGH - LOW)))
          maskImage.data[i * 4 + 3] = 255 * t * t * (3 - 2 * t)
        }
        primed = true
      })
      mask.putImageData(maskImage, 0, 0)
      out.globalCompositeOperation = 'destination-in'
      out.drawImage(mask.canvas, 0, 0, size, size)
      onFrame(out)
    }

    const reader = new MediaStreamTrackProcessor({ track: stream.getVideoTracks()[0] }).readable.getReader()
    // Stopping the track ends the stream, which releases a pending read.
    signal.addEventListener('abort', stopTracks, { once: true })
    while (!signal.aborted) {
      const { value: frame, done } = await reader.read()
      if (done) break
      try {
        if (!signal.aborted) draw(frame)
      } finally {
        frame.close()
      }
    }
    if (!signal.aborted) throw new Error('摄像头已断开')
  } finally {
    stopTracks()
  }
}
