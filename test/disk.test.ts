import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  canRemuxFaststart,
  classifyDiskSpace,
  DISK_CRITICAL_BYTES,
  DISK_WARN_BYTES,
  formatDiskSize,
  freeDiskBytes,
  freeDiskBytesAsync,
  GB,
  MB,
  REMUX_HEADROOM_BYTES,
} from '../electron/disk'

describe('disk space helpers', () => {
  it('reads positive free bytes synchronously and asynchronously for existing and non-existent child paths', async () => {
    const tmp = os.tmpdir()
    const nested = path.join(tmp, 'lightrec-missing-dir', 'nested', 'session')

    const syncExisting = freeDiskBytes(tmp)
    const syncNested = freeDiskBytes(nested)
    const asyncExisting = await freeDiskBytesAsync(tmp)
    const asyncNested = await freeDiskBytesAsync(nested)

    assert.ok(typeof syncExisting === 'number' && Number.isFinite(syncExisting) && syncExisting > 0)
    assert.ok(typeof syncNested === 'number' && Number.isFinite(syncNested) && syncNested > 0)
    assert.ok(typeof asyncExisting === 'number' && Number.isFinite(asyncExisting) && asyncExisting > 0)
    assert.ok(typeof asyncNested === 'number' && Number.isFinite(asyncNested) && asyncNested > 0)
  })

  it('classifies disk space thresholds accurately', () => {
    assert.equal(classifyDiskSpace(null), 'ok')
    assert.equal(classifyDiskSpace(DISK_CRITICAL_BYTES - 1), 'critical')
    assert.equal(classifyDiskSpace(DISK_CRITICAL_BYTES), 'low')
    assert.equal(classifyDiskSpace(DISK_WARN_BYTES - 1), 'low')
    assert.equal(classifyDiskSpace(DISK_WARN_BYTES), 'ok')
    assert.equal(classifyDiskSpace(10 * GB), 'ok')
  })

  it('decides whether +faststart remux has enough headroom', () => {
    const seg = 500 * MB
    assert.equal(canRemuxFaststart(seg, null), true)
    assert.equal(canRemuxFaststart(seg, seg + REMUX_HEADROOM_BYTES - 1), false)
    assert.equal(canRemuxFaststart(seg, seg + REMUX_HEADROOM_BYTES), true)
    assert.equal(canRemuxFaststart(seg, 5 * GB), true)
  })

  it('formats sizes in MB and GB cleanly', () => {
    assert.equal(formatDiskSize(0), '0 MB')
    assert.equal(formatDiskSize(500 * MB), '500 MB')
    assert.equal(formatDiskSize(1.5 * GB), '1.5 GB')
  })
})
