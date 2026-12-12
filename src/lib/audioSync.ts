export const SYNC_DEADBAND_SEC = 0.02
export const SYNC_SEEK_SEC = 0.12
export const SYNC_MAX_RATE_DELTA = 0.05
export const SYNC_MIN_RATE_DELTA = 0.015

export type MicSyncAction =
  | { kind: 'ok'; rate: 1 }
  | { kind: 'nudge'; rate: number }
  | { kind: 'seek'; targetTime: number; rate: 1 }

/**
 * Computes how the preview microphone `<audio>` element should align with the `<video>` clock:
 * keep 1.0x within ±20 ms, smoothly nudge playbackRate (0.95x–1.05x) for 20–120 ms drift,
 * and hard-seek beyond 120 ms.
 */
export function computeMicSync(videoTime: number, micTime: number): MicSyncAction {
  if (!Number.isFinite(videoTime) || !Number.isFinite(micTime)) {
    return { kind: 'ok', rate: 1 }
  }
  const drift = micTime - videoTime
  const abs = Math.abs(drift)
  if (abs <= SYNC_DEADBAND_SEC) {
    return { kind: 'ok', rate: 1 }
  }
  if (abs > SYNC_SEEK_SEC) {
    return { kind: 'seek', targetTime: Math.max(0, videoTime), rate: 1 }
  }
  const delta = Math.min(SYNC_MAX_RATE_DELTA, Math.max(SYNC_MIN_RATE_DELTA, abs * 0.5))
  const rawRate = drift > 0 ? 1 - delta : 1 + delta
  const rate = Math.round(rawRate * 1000) / 1000
  return { kind: 'nudge', rate }
}
