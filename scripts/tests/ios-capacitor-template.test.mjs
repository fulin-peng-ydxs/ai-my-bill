import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

test('锁定 tar 保持 Capacitor CLI 的 CommonJS 加载及本地 iOS 模板解包兼容', async t => {
  const require = createRequire(new URL('../../app/package.json', import.meta.url))
  const cli = path.dirname(require.resolve('@capacitor/cli/package.json'))
  const cliRequire = createRequire(path.join(cli, 'package.json'))
  assert.equal(typeof cliRequire('tar').extract, 'function')
  const { extractTemplate } = cliRequire('./dist/util/template.js')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bill-cap-template-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  await extractTemplate(path.join(cli, 'assets/ios-spm-template.tar.gz'), directory)
  const manifest = fs.readFileSync(path.join(directory, 'App/CapApp-SPM/Package.swift'), 'utf8')
  assert.match(manifest, /swift-tools-version:/)
  assert.match(manifest, /CapApp-SPM/)
  assert.ok(fs.statSync(path.join(directory, 'debug.xcconfig')).isFile())
})
