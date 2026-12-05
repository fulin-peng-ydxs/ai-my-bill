import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { swiftCaseInput } from '../lib/ios-execution-inputs.mjs'
import { uiPageSeeds } from '../lib/ios-ui-dependencies.mjs'
import os from 'node:os'
import path from 'node:path'

test('开发工具的 glob 匹配不被原型键污染，合法大小写选项仍有效', () => {
  const require = createRequire(import.meta.url)
  const { minimatch } = require('../../app/node_modules/minimatch')
  const pattern = 'security-cache-boundary-app.txt', file = pattern.toUpperCase()
  minimatch(file, pattern, JSON.parse('{"__proto__":{"nocase":true}}'))
  assert.equal(minimatch(file, pattern), false, '不能污染后续无选项调用的共享缓存')
  assert.equal(minimatch(file, pattern, { nocase: true }), true)
  assert.equal(minimatch('src/a.ts', 'src/**/*.ts'), true)
})

test('固定安全工具下载校验、缓存、工作流和 Gitleaks 范围及精确例外拒绝', () => {
  const run = spawnSync('python3', ['-B', new URL('./ios-security-cases.py', import.meta.url).pathname], {
    encoding: 'utf8', timeout: 30000
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stderr, /Ran 14 tests/)
})

test('测试摘要安全例外精确匹配审核样本与当前原行，未知用例不缩窄范围', t => {
  const relative = 'scripts/lib/ios-ui-dependencies.mjs'
  const source = fs.readFileSync(new URL('../../' + relative, import.meta.url), 'utf8')
  const table = JSON.parse(source.match(/const reviewedCases = (\{[\s\S]*?\n\})/)[1])
  const name = 'test46DataWrongPassword'
  const swift = fs.readFileSync(new URL('../../app/ios/App/UITests/DictionaryTouchTests.swift', import.meta.url), 'utf8')
  // The exception protects the reviewed table line, not future Swift edits.
  // Keep the original sample/digest and prove that drift disables page narrowing.
  const reviewed = spawnSync('git', ['cat-file', 'blob', 'a68f7a17c0f9807fdc666c7a7224ba60df351087'], {
    cwd: new URL('../../', import.meta.url), encoding: 'utf8', timeout: 5000
  })
  assert.equal(reviewed.status, 0, reviewed.stderr)
  assert.equal(table[name], swiftCaseInput(reviewed.stdout, name))
  assert.match(swift, new RegExp('\\bfunc\\s+' + name + '\\s*\\('))
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-security-scope-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const target = path.join(root, 'app/ios/App/UITests/DictionaryTouchTests.swift')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, reviewed.stdout)
  const id = 'DictionaryUITests/DictionaryTouchTests/' + name
  assert.ok(uiPageSeeds(id, root)?.length)
  const changed = reviewed.stdout.replace('func ' + name + '() {',
    'func ' + name + '() { print("changed security sample")')
  assert.notEqual(changed, reviewed.stdout)
  fs.writeFileSync(target, changed)
  assert.equal(uiPageSeeds(id, root), undefined)
  if (swiftCaseInput(swift, name) !== table[name])
    assert.equal(uiPageSeeds(id, new URL('../../', import.meta.url).pathname), undefined)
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
