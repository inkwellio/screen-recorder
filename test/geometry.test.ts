import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defaultSaveDir, repairSaveDir } from '../electron/store'
import { captureRect } from '../electron/plan'

describe('capture rectangle', () => {
  it('captures a full display that starts at 0,0 from 0,0 (was shifted to 2,2 and rejected)', () => {
    const display = { x: 0, y: 0, width: 2560, height: 1600 }
    assert.deepEqual(captureRect(display, display), { absoluteX: 0, absoluteY: 0, relativeX: 0, relativeY: 0, width: 2560, height: 1600 })
  })

  it('keeps odd offsets exact and only evens out the size', () => {
    const rect = captureRect({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 269, y: 151, width: 1383, height: 777 })
    assert.deepEqual(rect, { absoluteX: 269, absoluteY: 151, relativeX: 269, relativeY: 151, width: 1382, height: 776 })
  })

  it('clips a region dragged past the screen edge', () => {
    const rect = captureRect({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1800, y: -40, width: 400, height: 300 })
    assert.equal(rect.absoluteX + rect.width <= 1920, true)
    assert.equal(rect.absoluteY, 0)
    assert.deepEqual([rect.width, rect.height], [120, 260])
  })

  it('absorbs a pixel of DPI rounding at the far edge', () => {
    const rect = captureRect({ x: 0, y: 0, width: 2560, height: 1600 }, { x: 0, y: 0, width: 2561, height: 1601 })
    assert.deepEqual([rect.width, rect.height], [2560, 1600])
  })

  it('reports offsets relative to a secondary display', () => {
    const rect = captureRect({ x: 1920, y: -200, width: 2560, height: 1440 }, { x: 2000, y: -100, width: 800, height: 450 })
    assert.deepEqual(rect, { absoluteX: 2000, absoluteY: -100, relativeX: 80, relativeY: 100, width: 800, height: 450 })
  })

  it('never returns an empty area', () => {
    const rect = captureRect({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 5000, y: 5000, width: 10, height: 10 })
    assert.ok(rect.width >= 2 && rect.height >= 2)
    assert.ok(rect.absoluteX + rect.width <= 1920 && rect.absoluteY + rect.height <= 1080)
  })
})

describe('save directory', () => {
  it('defaults to D:\\Videos\\LightRec on Windows with real backslashes', () => {
    assert.equal(defaultSaveDir('win32', 'C:\\Users\\me\\Videos'), 'D:\\Videos\\LightRec')
  })

  it('repairs the broken default saved by earlier builds and leaves other folders alone', () => {
    assert.equal(repairSaveDir('D:VideosLightRec', 'win32', ''), 'D:\\Videos\\LightRec')
    assert.equal(repairSaveDir('E:\\录屏', 'win32', ''), 'E:\\录屏')
    assert.equal(repairSaveDir('D:VideosLightRec', 'linux', '/home/me/Videos'), 'D:VideosLightRec')
  })
})
