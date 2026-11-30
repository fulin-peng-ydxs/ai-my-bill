import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { swiftCaseInput } from '../lib/ios-execution-inputs.mjs'

test('固定安全工具下载校验、缓存、工作流和 Gitleaks 范围及精确例外拒绝', () => {
  const run = spawnSync('python3', ['-B', new URL('./ios-security-cases.py', import.meta.url).pathname], {
    encoding: 'utf8', timeout: 30000
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stderr, /Ran 12 tests/)
})

test('测试摘要安全例外精确匹配当前原行和真实用例，不扩展到同文件或修改后的内容', () => {
  const relative = 'scripts/lib/ios-ui-dependencies.mjs'
  const source = fs.readFileSync(new URL('../../' + relative, import.meta.url), 'utf8')
  const table = JSON.parse(source.match(/const reviewedCases = (\{[\s\S]*?\n\})/)[1])
  const name = 'test46DataWrongPassword'
  const swift = fs.readFileSync(new URL('../../app/ios/App/UITests/DictionaryTouchTests.swift', import.meta.url), 'utf8')
  assert.equal(table[name], swiftCaseInput(swift, name))
  const lines = source.split('\n').filter(line => line.includes('"' + name + '":'))
  assert.equal(lines.length, 1)
  const digest = text => createHash('sha256').update(text).digest('hex')
  const config = JSON.parse(fs.readFileSync(new URL('../../config/ios-security-exceptions.json', import.meta.url)))
  const entries = config.exceptions.filter(entry => entry.path === relative && entry.rule === 'generic-api-key')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].lineSha256, digest(lines[0]))
  assert.notEqual(entries[0].lineSha256, digest(lines[0] + ' changed'))
  assert.ok(entries[0].reason)
  assert.ok(Date.parse(entries[0].expires + 'T00:00:00Z') > Date.now())
})
