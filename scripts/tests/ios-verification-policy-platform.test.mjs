import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { captureCommonChecks, restoreCommonChecks, validateCommonReuse } from '../lib/ios-common-checks.mjs'
import { saveCommon, commonFixture } from './fixtures/ios-verification-policy.mjs'

test('有限公共复用：Darwin 全部工具可证明 macOS 子集，旧格式和篡改范围不能冒充', t => {
  const p = commonFixture(t)
  const run = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-subset')
  fs.mkdirSync(run)
  const reuse = restoreCommonChecks(p.root, p.directory, { run })
  const timings = JSON.parse(fs.readFileSync(path.join(run, 'timings.json')))
  const subset = timings.find(phase => phase.coverage.includes('check/script-tests-macos'))
  assert.equal(Boolean(subset), process.platform === 'darwin')
  if (process.platform !== 'darwin') return
  const consumer = { timings, commonReuse: reuse, commonChecks: captureCommonChecks(p.root, { timings }) }
  assert.doesNotThrow(() => validateCommonReuse(p.root, consumer, file => fs.readFileSync(file, 'utf8')))
  const start = subset.startedAt
  subset.startedAt++
  assert.throws(() => validateCommonReuse(p.root, consumer, file => fs.readFileSync(file, 'utf8')), /子集复用/)
  subset.startedAt = start
  reuse.macosSubset = false
  assert.throws(() => validateCommonReuse(p.root, consumer, file => fs.readFileSync(file, 'utf8')), /子集复用/)
  p.result.commonChecks.schema = 1
  delete p.result.commonChecks.scriptFiles
  saveCommon(p, p.directory, p.result)
  const legacy = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-legacy-subset')
  fs.mkdirSync(legacy)
  assert.equal(restoreCommonChecks(p.root, p.directory, { run: legacy }).macosSubset, undefined)
})
