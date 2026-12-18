import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CursorPath } from '../shared/cursorPath'
import { AUTO_ZOOM_SCALE, sliceZoomTrack, zoomCommands, zoomScaleCrop, zoomSpans, zoomTrack, zoomViewAt, zoomViewBox } from '../shared/zoomPath'
import { buildExportArgs, buildGifArgs, fileTimeLabel, zoomFilter } from '../electron/plan'

const W = 1920
const H = 1080

/** Cursor resting at (x, y) for the whole clip, with clicks at the given times there. */
function still(x: number, y: number, clicks: number[], duration = 20): CursorPath {
  return {
    width: W,
    height: H,
    samples: [0, x, y, duration, x, y],
    clicks: clicks.flatMap((t) => [t, x, y]),
  }
}

describe('auto zoom', () => {
  it('groups nearby clicks into one zoom and keeps far-apart clicks separate', () => {
    const spans = zoomSpans([2, 100, 100, 3, 100, 100, 4.5, 100, 100, 12, 500, 500], { durationSec: 20 })
    assert.equal(spans.length, 2)
    assert.equal(spans[0].clicks, 3)
    // Fully zoomed just before the first click, held until well after the last one.
    assert.ok(spans[0].full < 2 && spans[0].full > 1.5, `full at ${spans[0].full}`)
    assert.ok(spans[0].release >= 4.5 + 2)
    assert.equal(spans[1].focusX, 500)
    // Clicks right at the start still zoom, just faster; clicks past the end are ignored.
    const early = zoomSpans([0.1, 1, 1, 30, 1, 1], { durationSec: 20 })
    assert.equal(early.length, 1)
    assert.equal(early[0].start, 0)
    assert.ok(early[0].full <= 0.1 + 1e-9)
    assert.deepEqual(zoomSpans([], { durationSec: 20 }), [])
  })

  it('is zoomed in at the click, centred on it, and back to the full frame afterwards and at the end', () => {
    const path = still(1500, 300, [5])
    const track = zoomTrack(path, { durationSec: 20 })
    assert.equal(track.length, 20 * 30 * 3)
    const before = zoomViewAt(track, 1)
    assert.deepEqual(before, { z: 1, x: 0, y: 0 })
    const at = zoomViewAt(track, 5)
    assert.ok(Math.abs(at.z - AUTO_ZOOM_SCALE) < 1e-6, `zoom ${at.z}`)
    // The click is inside the view, and the view stays inside the frame.
    const vw = W / at.z
    const vh = H / at.z
    assert.ok(at.x <= 1500 && 1500 <= at.x + vw)
    assert.ok(at.y <= 300 && 300 <= at.y + vh)
    assert.ok(at.x >= 0 && at.x + vw <= W + 1e-3 && at.y >= 0 && at.y + vh <= H + 1e-3)
    assert.equal(zoomViewAt(track, 12).z, 1)
    assert.equal(zoomViewAt(track, 19.99).z, 1)
    // Zooming is smooth: the eased 0.8 s ramp peaks at about 0.1× per frame, never a jump.
    for (let i = 3; i < track.length; i += 3) assert.ok(Math.abs(track[i] - track[i - 3]) < 0.12, `jump at step ${i / 3}`)
  })

  it('zooms out before the video ends even when the last click is near the end', () => {
    const late = zoomTrack(still(960, 540, [8.8], 10), { durationSec: 10 })
    assert.ok(zoomViewAt(late, 9).z > 1.5)
    assert.equal(zoomViewAt(late, 9.99).z, 1)
    // A click in the last second starts no new zoom, but still extends one already running.
    assert.equal(zoomSpans([9.5, 1, 1], { durationSec: 10 }).length, 0)
    const extended = zoomSpans([7.5, 1, 1, 9.5, 1, 1], { durationSec: 10 })
    assert.equal(extended.length, 1)
    assert.equal(extended[0].clicks, 2)
    assert.ok(extended[0].end <= 9.9 + 1e-9)
  })

  it('pans after the cursor while zoomed, but not for small moves', () => {
    const path: CursorPath = {
      width: W,
      height: H,
      // Clicks at the left, then the cursor wanders a little, then moves far right and clicks again.
      samples: [0, 400, 540, 3, 400, 540, 3.5, 450, 560, 5, 450, 560, 6, 1500, 540, 20, 1500, 540],
      clicks: [2, 400, 540, 6.5, 1500, 540],
    }
    const track = zoomTrack(path, { durationSec: 20 })
    const at3 = zoomViewAt(track, 3)
    const at4 = zoomViewAt(track, 4.5)
    assert.ok(Math.abs(at4.x - at3.x) < 1, 'a small move inside the dead zone should not pan')
    const at8 = zoomViewAt(track, 8)
    assert.ok(at8.z > 1.7, 'still zoomed between the two clicks')
    assert.ok(at8.x + W / at8.z >= 1500, `view should have followed to x=1500, ends at ${at8.x + W / at8.z}`)
  })

  it('writes scale + crop commands that keep the output size and only when something changes', () => {
    const track = zoomTrack(still(1800, 1000, [3]), { durationSec: 10 })
    const script = zoomCommands(track, W, H)
    const lines = script.trim().split('\n')
    assert.match(lines[0], /^0\.000 scale w 1920, scale h 1080, crop x 0, crop y 0;$/)
    assert.ok(lines.length < 10 * 30, 'static stretches are not repeated')
    let w = W
    let h = H
    for (const line of lines) {
      const scaled = /scale w (\d+), scale h (\d+)/.exec(line)
      if (scaled) [w, h] = [Number(scaled[1]), Number(scaled[2])]
      const [, x, y] = /crop x (\d+), crop y (\d+)/.exec(line)!.map(Number)
      assert.ok(w >= W && h >= H && w % 2 === 0 && h % 2 === 0, line)
      assert.ok(x >= 0 && x <= w - W && y >= 0 && y <= h - H, line)
    }
    // A pan at a steady zoom moves only the crop (rebuilding the scaler every frame is what is slow).
    const panning = zoomCommands(zoomTrack({ width: W, height: H, samples: [0, 300, 540, 3, 300, 540, 6, 1700, 540, 10, 1700, 540], clicks: [2, 300, 540, 5, 1700, 540, 7, 1700, 540] }, { durationSec: 10 }), W, H)
    assert.ok(panning.split('\n').some((line) => /^\S+ crop x \d+, crop y \d+;$/.test(line)), 'expected crop-only lines while panning')
    // Fully zoomed at the bottom-right corner: the crop sits against the scaled frame's corner.
    assert.deepEqual(zoomScaleCrop({ z: 2, x: W / 2, y: H / 2 }, W, H), { w: 3840, h: 2160, x: 1920, y: 1080 })
    assert.equal(zoomViewBox({ z: 1, x: 0, y: 0 }, W, H), 'none')
    assert.equal(zoomViewBox({ z: 2, x: 0, y: 0 }, W, H), 'inset(0.000% 50.000% 50.000% 0.000%)')
  })

  it('puts the zoom in front of the landscape export filter and never in Shorts', () => {
    const zoom = { commandsFile: 'auto-zoom.cmd', width: W, height: H }
    assert.equal(zoomFilter(zoom), 'sendcmd=f=auto-zoom.cmd,scale=w=1920:h=1080:in_range=full:out_range=full:flags=bicubic,crop=w=1920:h=1080:x=0:y=0')
    const high = buildExportArgs({ input: 'in.mp4', output: 'out.mp4', preset: 'high', hasAudio: false, zoom })
    assert.match(high[high.indexOf('-vf') + 1], /^sendcmd=f=auto-zoom\.cmd,scale=w=1920.*,crop=w=1920:h=1080:x=0:y=0,scale=in_range=full:out_range=tv/)
    const plain = buildExportArgs({ input: 'in.mp4', output: 'out.mp4', preset: 'high', hasAudio: false })
    assert.ok(!plain.join(' ').includes('sendcmd'))
  })

  it('cuts the zoom track to a clip and re-times it from 0', () => {
    const track = zoomTrack(still(1500, 300, [5]), { durationSec: 20 })
    const clip = sliceZoomTrack(track, 4.5, 6.5)
    assert.equal(clip.length, 2 * 30 * 3)
    assert.deepEqual(zoomViewAt(clip, 0.5), zoomViewAt(track, 5))
    assert.ok(sliceZoomTrack(track, 19.9, 30).length >= 3, 'a clip at the very end still has a step')
  })

  it('builds a two-pass GIF: palette first, then the clip mapped onto it', () => {
    const { palette, gif } = buildGifArgs({ input: 'in.mp4', output: 'out.gif', palette: 'p.png', start: 3.25, end: 8.25, width: 720, fps: 15 })
    for (const args of [palette, gif]) assert.match(args.join(' '), /-ss 3\.250 -t 5\.000 -i in\.mp4/)
    assert.match(palette.join(' '), /-vf fps=15,scale=720:-2:in_range=full:in_color_matrix=bt709:flags=lanczos,format=rgb24,palettegen=stats_mode=full .*p\.png$/)
    assert.match(gif.join(' '), /-i p\.png -filter_complex \[0:v:0\]fps=15,.*\[frames\];\[frames\]\[1:v\]paletteuse=dither=bayer.* -an -loop 0 out\.gif$/)
    const zoomed = buildGifArgs({ input: 'in.mp4', output: 'out.gif', palette: 'p.png', start: 0, end: 1, width: 480, fps: 10, zoom: { commandsFile: 'gif-zoom.cmd', width: W, height: H } })
    assert.match(zoomed.gif.join(' '), /\[0:v:0\]sendcmd=f=gif-zoom\.cmd,scale=w=1920.*crop=w=1920:h=1080:x=0:y=0,fps=10,/)
    assert.equal(fileTimeLabel(83.9), '01-23')
  })
})
