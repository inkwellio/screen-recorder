import fs from 'fs'
import path from 'path'

export const MB = 1024 * 1024
export const GB = 1024 * 1024 * 1024
export const DISK_WARN_BYTES = 2 * GB
export const DISK_CRITICAL_BYTES = 500 * MB
export const REMUX_HEADROOM_BYTES = 256 * MB
export const DISK_CHECK_INTERVAL_MS = 5000

export type DiskSpaceLevel = 'ok' | 'low' | 'critical'

function findExistingAncestor(targetPath: string): string | null {
  let cur = path.resolve(targetPath)
  while (true) {
    if (fs.existsSync(cur)) return cur
    const parent = path.dirname(cur)
    if (parent === cur) return null
    cur = parent
  }
}

export function freeDiskBytes(targetPath: string): number | null {
  const existing = findExistingAncestor(targetPath)
  if (!existing) return null
  try {
    const stat = fs.statfsSync(existing)
    const bytes = stat.bavail * stat.bsize
    return Number.isFinite(bytes) && bytes >= 0 ? bytes : null
  } catch {
    return null
  }
}

export async function freeDiskBytesAsync(targetPath: string): Promise<number | null> {
  const existing = findExistingAncestor(targetPath)
  if (!existing) return null
  try {
    const stat = await fs.promises.statfs(existing)
    const bytes = stat.bavail * stat.bsize
    return Number.isFinite(bytes) && bytes >= 0 ? bytes : null
  } catch {
    return null
  }
}

export function classifyDiskSpace(
  freeBytes: number | null,
  thresholds: { warn: number; critical: number } = { warn: DISK_WARN_BYTES, critical: DISK_CRITICAL_BYTES },
): DiskSpaceLevel {
  if (freeBytes === null) return 'ok'
  if (freeBytes < thresholds.critical) return 'critical'
  if (freeBytes < thresholds.warn) return 'low'
  return 'ok'
}

export function canRemuxFaststart(
  segmentBytes: number,
  freeBytes: number | null,
  headroomBytes = REMUX_HEADROOM_BYTES,
): boolean {
  if (freeBytes === null) return true
  return freeBytes >= segmentBytes + headroomBytes
}

export function formatDiskSize(bytes: number): string {
  if (bytes < GB) return `${Math.max(0, Math.round(bytes / MB))} MB`
  return `${(bytes / GB).toFixed(1)} GB`
}
