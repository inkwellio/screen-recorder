import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { loadPersisted } from '../electron/store'
import { defaultPrompter, prompterPxPerSecond } from '../shared/types'
import { scriptLength } from '../src/components/PrompterEditor'

describe('prompter', () => {
  it('scrolls faster for larger text so lines pass at the same pace', () => {
    assert.equal(prompterPxPerSecond(0, 34), 0)
    assert.equal(prompterPxPerSecond(100, 20), 60)
    assert.equal(prompterPxPerSecond(50, 40), 60)
    assert.equal(prompterPxPerSecond(150, 20), 60)
    assert.equal(prompterPxPerSecond(-5, 20), 0)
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

  it('keeps saved prompter fields and defaults the missing ones', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-prompter-')), 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ settings: { prompter: { text: '你好', fontSize: 48 } }, draft: {} }))
    const prompter = loadPersisted(file, 'win32', 'C:\\Videos').settings.prompter
    assert.equal(prompter.text, '你好')
    assert.equal(prompter.fontSize, 48)
    assert.equal(prompter.speed, defaultPrompter().speed)
    assert.equal(prompter.enabled, true)
  })
})
