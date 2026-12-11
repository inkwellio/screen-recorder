import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { followCommands, followTrack, followXAt, mapCursorSamples, type CursorPath } from '../shared/cursorPath'

describe('cursor path on the video timeline', () => {
  const rect = { x: 100, y: 50, width: 1920, height: 1080 }
  const video = { width: 1920, height: 1080 }
  // Two segments: 0–2 s of video ending at wall 10 000 ms, then 0–3 s ending at wall 20 000 ms.
  const segments = [
    { stopWallMs: 10_000, durationSec: 2 },
    { stopWallMs: 20_000, durationSec: 3 },
  ]

  it('aligns each segment by its end and offsets later segments', () => {
    const path = mapCursorSamples([8_500, 600, 550, 18_000, 1100, 600], segments, rect, video)
    assert.deepEqual(path.samples, [0.5, 500, 500, 3, 1000, 550])
  })

  it('drops samples taken while paused, before or after the recording', () => {
    const path = mapCursorSamples([5_000, 600, 550, 12_000, 600, 550, 25_000, 600, 550], segments, rect, video)
    assert.deepEqual(path.samples, [])
  })

  it('clamps to the frame and scales when the video size differs from the captured area', () => {
    const path = mapCursorSamples([9_000, 50, 5_000], [{ stopWallMs: 10_000, durationSec: 2 }], rect, { width: 960, height: 540 })
    assert.deepEqual(path.samples, [1, 0, 540])
  })
})

describe('follow-the-mouse crop track', () => {
  const crop = 606
  const width = 1920
  const pathOf = (points: Array<[number, number]>): CursorPath => ({ width, height: 1080, samples: points.flatMap(([t, x]) => [t, x, 500]) })

  it('stays put while the cursor wiggles in the middle of the frame', () => {
    const track = followTrack(pathOf([[0, 960], [1, 1000], [2, 920], [3, 980]]), { cropWidth: crop, durationSec: 3 })
    assert.equal(new Set(track).size, 1)
  })

  it('eases after a cursor that moves to the right edge, without overshooting the frame', () => {
    const track = followTrack(pathOf([[0, 960], [1, 960], [1.01, 1900], [6, 1900]]), { cropWidth: crop, durationSec: 6 })
    const atJump = followXAt(track, 1)
    const soon = followXAt(track, 1.2)
    const later = followXAt(track, 2)
    const end = followXAt(track, 5.9)
    assert.ok(atJump < soon && soon < later && later <= end, `should move right smoothly: ${atJump} ${soon} ${later} ${end}`)
    assert.ok(soon - atJump < 600, 'no jump straight to the target')
    assert.equal(end, width - crop, 'reaches the edge and stops there')
    for (const x of track) assert.ok(x >= 0 && x <= width - crop && x % 2 === 0)
  })

  it('starts centred on the cursor and falls back to the middle without samples', () => {
    assert.equal(followXAt(followTrack(pathOf([[0, 200]]), { cropWidth: crop, durationSec: 1 }), 0), 0)
    const none = followTrack({ width, height: 1080, samples: [] }, { cropWidth: crop, durationSec: 1 })
    assert.equal(none[0], 656)
  })

  it('writes only position changes as sendcmd lines', () => {
    const commands = followCommands(Int32Array.from([10, 10, 10, 12, 12, 14]), 30)
    assert.equal(commands, '0.000 crop x 10;\n0.100 crop x 12;\n0.167 crop x 14;\n')
  })
})
