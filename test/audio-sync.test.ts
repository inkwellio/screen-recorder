import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { computeMicSync, SYNC_DEADBAND_SEC, SYNC_SEEK_SEC } from '../src/lib/audioSync'

describe('preview dual-track mic sync', () => {
  it('returns 1.0x for non-finite inputs and drift within the ±20 ms deadband', () => {
    assert.deepEqual(computeMicSync(Number.NaN, 1), { kind: 'ok', rate: 1 })
    assert.deepEqual(computeMicSync(1, Number.POSITIVE_INFINITY), { kind: 'ok', rate: 1 })
    assert.deepEqual(computeMicSync(5, 5), { kind: 'ok', rate: 1 })
    assert.deepEqual(computeMicSync(5, 5 + SYNC_DEADBAND_SEC), { kind: 'ok', rate: 1 })
    assert.deepEqual(computeMicSync(5, 5 - SYNC_DEADBAND_SEC), { kind: 'ok', rate: 1 })
  })

  it('slows down the mic gently when mic leads video by 20–120 ms', () => {
    const slight = computeMicSync(10, 10.025)
    assert.equal(slight.kind, 'nudge')
    if (slight.kind === 'nudge') assert.equal(slight.rate, 0.985)

    const medium = computeMicSync(10, 10.08)
    assert.equal(medium.kind, 'nudge')
    if (medium.kind === 'nudge') assert.equal(medium.rate, 0.96)

    const edge = computeMicSync(10, 10 + SYNC_SEEK_SEC)
    assert.equal(edge.kind, 'nudge')
    if (edge.kind === 'nudge') assert.equal(edge.rate, 0.95)
  })

  it('speeds up the mic gently when mic lags video by 20–120 ms', () => {
    const slight = computeMicSync(10, 9.975)
    assert.equal(slight.kind, 'nudge')
    if (slight.kind === 'nudge') assert.equal(slight.rate, 1.015)

    const medium = computeMicSync(10, 9.92)
    assert.equal(medium.kind, 'nudge')
    if (medium.kind === 'nudge') assert.equal(medium.rate, 1.04)

    const edge = computeMicSync(10, 10 - SYNC_SEEK_SEC)
    assert.equal(edge.kind, 'nudge')
    if (edge.kind === 'nudge') assert.equal(edge.rate, 1.05)
  })

  it('seeks cleanly to videoTime when drift exceeds ±120 ms', () => {
    assert.deepEqual(computeMicSync(10, 10.15), { kind: 'seek', targetTime: 10, rate: 1 })
    assert.deepEqual(computeMicSync(10, 9.85), { kind: 'seek', targetTime: 10, rate: 1 })
    assert.deepEqual(computeMicSync(-0.2, 0.5), { kind: 'seek', targetTime: 0, rate: 1 })
  })
})
