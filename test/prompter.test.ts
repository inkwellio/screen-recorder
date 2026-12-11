import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { loadPersisted } from '../electron/store'
import { defaultPrompter, defaultPrompterBounds, PROMPTER_THEMES, prompterPxPerSecond, prompterTheme, type PrompterTheme } from '../shared/types'
import { scriptLength } from '../src/components/PrompterEditor'

describe('prompter', () => {
  it('scrolls faster for larger text so lines pass at the same pace', () => {
    assert.equal(prompterPxPerSecond(0, 34), 0)
    assert.equal(prompterPxPerSecond(100, 20), 60)
    assert.equal(prompterPxPerSecond(50, 40), 60)
    assert.equal(prompterPxPerSecond(150, 20), 60)
    assert.equal(prompterPxPerSecond(-5, 20), 0)
  })

  it('defaults to a tall column on the left, vertically centred', () => {
    assert.deepEqual(defaultPrompterBounds({ x: 0, y: 0, width: 1920, height: 1040 }), { x: 32, y: 208, width: 560, height: 624 })
    assert.deepEqual(defaultPrompterBounds({ x: 0, y: 0, width: 1366, height: 728 }), { x: 32, y: 146, width: 410, height: 437 })
    // A secondary display to the left of the primary one.
    const left = defaultPrompterBounds({ x: -2560, y: 0, width: 2560, height: 1400 })
    assert.equal(left.x, -2528)
    assert.equal(left.height, 680)
  })

  it('still fits on a very small work area', () => {
    const b = defaultPrompterBounds({ x: 0, y: 0, width: 800, height: 400 })
    assert.ok(b.x + b.width <= 800 - 32 && b.y >= 0 && b.y + b.height <= 400)
  })

  it('counts characters without whitespace', () => {
    assert.equal(scriptLength('大家好，\n\n欢迎 回来'), 8)
    assert.equal(scriptLength('   '), 0)
  })

  it('fills in prompter defaults for settings saved before the prompter existed', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-prompter-')), 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ settings: { saveDir: 'D:\\x', hotkeys: {} }, draft: {} }))
    assert.deepEqual(loadPersisted(file, 'win32', 'C:\\Videos').settings.prompter, defaultPrompter())
  })

  it('moves settings still on the old 34px default to the new default, keeping chosen sizes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-prompter-'))
    const legacy = path.join(dir, 'legacy.json')
    fs.writeFileSync(legacy, JSON.stringify({ settings: { prompter: { text: 'x', fontSize: 34 } }, draft: {} }))
    assert.equal(loadPersisted(legacy, 'win32', '').settings.prompter.fontSize, 26)
    const picked34 = path.join(dir, 'picked34.json')
    fs.writeFileSync(picked34, JSON.stringify({ version: 2, settings: { prompter: { text: 'x', fontSize: 34 } }, draft: {} }))
    assert.equal(loadPersisted(picked34, 'win32', '').settings.prompter.fontSize, 34, 'a 34px size chosen after the migration is kept')
    const chosen = path.join(dir, 'chosen.json')
    fs.writeFileSync(chosen, JSON.stringify({ settings: { prompter: { text: 'x', fontSize: 40 } }, draft: {} }))
    assert.equal(loadPersisted(chosen, 'win32', '').settings.prompter.fontSize, 40)
  })

  it('keeps saved prompter fields and defaults the missing ones', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-prompter-')), 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ settings: { prompter: { text: '你好', fontSize: 48 } }, draft: {} }))
    const prompter = loadPersisted(file, 'win32', 'C:\\Videos').settings.prompter
    assert.equal(prompter.text, '你好')
    assert.equal(prompter.fontSize, 48)
    assert.equal(prompter.speed, defaultPrompter().speed)
    assert.equal(prompter.enabled, true)
  })

  it('falls back to the ink theme for unknown or missing themes', () => {
    assert.equal(prompterTheme(undefined).id, 'ink')
    assert.equal(prompterTheme('neon' as PrompterTheme).id, 'ink')
    assert.equal(prompterTheme('paper').light, true)
    assert.equal(new Set(PROMPTER_THEMES.map((theme) => theme.id)).size, PROMPTER_THEMES.length)
  })

  it('gives settings saved before themes existed the default theme', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-prompter-')), 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ version: 2, settings: { prompter: { text: 'x', opacity: 30 } }, draft: {} }))
    const prompter = loadPersisted(file, 'win32', '').settings.prompter
    assert.equal(prompter.theme, 'ink')
    assert.equal(prompter.opacity, 30)
  })
})
