import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { artifactFixture, hashableProject } from './fixtures/ios-artifacts.mjs'
import { compactReports, finishArtifact, maintainArtifacts, planArtifactCleanup, registerResultBundles } from '../lib/ios-artifacts.mjs'

const day = 86400000

function macFixture(t) {
  const p = artifactFixture(t)
  // 只在独立测试进程的临时项目中模拟本机入口，使用宿主真实的 ditto 和 clonefile。
  const previous = process.env.GITHUB_ACTIONS
  t.after(() => {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS
    else process.env.GITHUB_ACTIONS = previous
  })
  process.env.GITHUB_ACTIONS = 'false'
  return p
}

test('生产压缩入口拒绝远端执行', t => {
  const p = macFixture(t)
  process.env.GITHUB_ACTIONS = 'true'
  assert.throws(() => compactReports(p.root), /本机 Mac/)
})

test('报告压缩：原始字节、失败状态和时间不变，复用副本独立且重复执行不换身份', { skip: process.platform !== 'darwin' }, t => {
  const p = macFixture(t)
  const run = p.managed('compressed', { active: true })
  const data = JSON.stringify({ results: 'report'.repeat(30000) })
  const first = p.write(run.relative + '/app-tests.json', data)
  const second = p.write(run.relative + '/common-reuse/3-3-app-tests.json', data)
  const attachment = p.write(run.relative + '/reports/primary-2-coverage-final.json', data)
  const untouched = p.write(run.relative + '/coverage/coverage-proof.json', data)
  const identity = file => fs.statSync(file, { bigint: true })
  const original = identity(first), proof = identity(untouched)
  assert.equal(compactReports(p.root).reports, 0)
  registerResultBundles(p.root, run.relative, true)
  finishArtifact(p.root, run.id, { failed: true })
  const before = planArtifactCleanup(p.root)
  const result = compactReports(p.root)
  assert.deepEqual(result, { reports: 3, compressed: 1, clones: 2 })
  assert.equal(identity(first).mtimeNs, original.mtimeNs)
  assert.equal(identity(untouched).ino, proof.ino)
  const after = planArtifactCleanup(p.root)
  const facts = plan => plan.rows.map(r => [r.id, r.failed, r.protected, r.usedAt, r.state])
  assert.deepEqual(facts(after), facts(before))
  assert.deepEqual(after.warnings, [])
  assert.ok(after.rows.find(row => row.id === run.id).bytes < before.rows.find(row => row.id === run.id).bytes)
  const files = [first, second, attachment]
  const ids = files.map(file => identity(file).ino)
  assert.equal(new Set(ids).size, 3)
  assert.equal(compactReports(p.root).clones, 0)
  assert.deepEqual(files.map(file => identity(file).ino), ids)
  for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), data)
  fs.writeFileSync(first, '{}')
  assert.equal(fs.readFileSync(second, 'utf8'), data)
  assert.equal(fs.readFileSync(attachment, 'utf8'), data)
})

test('每日维护保留推送快验绑定文件，过期后才可压缩，未登记目录不参与', { skip: process.platform !== 'darwin' }, async t => {
  const p = macFixture(t), run = p.managed('pinnedReport', { active: true, protected: true })
  const data = JSON.stringify({ coverage: 'test'.repeat(20000) })
  const file = p.write(run.relative + '/app-tests.json', data)
  const original = fs.statSync(file).ino
  const outside = p.write('.local/ios/tmp/ai-agent/ios-check-external/app-tests.json', data)
  const other = fs.statSync(outside).ino
  finishArtifact(p.root, run.id, { failed: false, protected: true })
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: p.root }).status, 0)
  const manifest = [{ kind: 'lstat', file: path.relative(p.root, file) }]
  const readiness = validUntil => p.write('.git/codex/push-readiness.json', JSON.stringify({ payload: { validUntil, manifest } }))
  readiness(Date.now() + day)
  const first = await maintainArtifacts(p.root)
  assert.deepEqual(first.errors, [])
  assert.equal(fs.statSync(file).ino, original)
  readiness(Date.now() - day)
  fs.unlinkSync(path.join(p.root, '.local/ios/maintenance/last-cleanup.json'))
  const second = await maintainArtifacts(p.root)
  assert.deepEqual(second.errors, [])
  assert.notEqual(fs.statSync(file).ino, original)
  assert.equal(fs.statSync(outside).ino, other)
  assert.equal(fs.readFileSync(file, 'utf8'), data)
})

test('报告压缩：切换附件后断点续作，只接纳预登记身份和原摘要', { skip: process.platform !== 'darwin' }, t => {
  const p = macFixture(t), run = p.managed('recover', { active: true })
  const data = JSON.stringify({ coverage: 'x'.repeat(150000) })
  const file = p.write(run.relative + '/reports/primary-1-coverage-final.json', data)
  registerResultBundles(p.root, run.relative, false)
  finishArtifact(p.root, run.id, { failed: false })
  const rename = fs.renameSync
  const fault = t.mock.method(fs, 'renameSync', (from, to) => {
    rename(from, to)
    if (to === file) throw new Error('interrupted')
  })
  assert.throws(() => compactReports(p.root), /interrupted/)
  fault.mock.restore()
  assert.equal(fs.readFileSync(file, 'utf8'), data)
  fs.renameSync(file, file + '.original')
  fs.writeFileSync(file, data)
  assert.throws(() => compactReports(p.root), /身份或摘要变化/)
  fs.renameSync(file + '.original', file)
  compactReports(p.root)
  assert.deepEqual(planArtifactCleanup(p.root).warnings, [])
})

test('压缩切换前中断：显式回收保护待切换附件，恢复后才可按原判据清理', { skip: process.platform !== 'darwin' }, async t => {
  const p = macFixture(t)
  hashableProject(p)
  const run = p.managed('before', { active: true, input: 'a'.repeat(64) })
  const data = JSON.stringify({ coverage: 'C'.repeat(100000) })
  const file = p.write(run.relative + '/reports/primary-1-coverage-final.json', data)
  registerResultBundles(p.root, run.relative, false)
  finishArtifact(p.root, run.id, { failed: false })
  const pressureTargets = () => planArtifactCleanup(p.root, { pressure: true }).selected.map(row => row.id)
  const [attachment] = pressureTargets()
  assert.ok(attachment)
  const rename = fs.renameSync
  const fault = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) throw new Error('before rename')
    return rename(from, to)
  })
  assert.throws(() => compactReports(p.root), /before rename/)
  fault.mock.restore()
  const index = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const stored = fs.readFileSync(index)
  const pending = planArtifactCleanup(p.root, { pressure: true }).rows.find(r => r.kind === 'attachment')
  assert.ok(pending.reportReplacement)
  assert.ok(pending.protectionReasons.includes('report-replacement'))
  assert.deepEqual(fs.readFileSync(index), stored)
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 15 * 1024 ** 3, bsize: 1 }))
  assert.deepEqual((await maintainArtifacts(p.root, { force: true })).deleted, [])
  assert.equal(fs.readFileSync(file, 'utf8'), data)
  compactReports(p.root)
  assert.ok(!JSON.parse(fs.readFileSync(index)).records.some(r => r.reportReplacement))
  assert.deepEqual(pressureTargets(), [attachment])
  assert.equal(fs.readFileSync(file, 'utf8'), data)

  // 旧版本曾在切换前回收附件。此类已删除记录不能阻塞其他报告，也不能重新接管同名路径。
  assert.deepEqual((await maintainArtifacts(p.root, { force: true })).deleted, [pending.path])
  const historical = JSON.parse(fs.readFileSync(index))
  historical.records.find(row => row.id === attachment).reportReplacement = pending.reportReplacement
  fs.writeFileSync(index, JSON.stringify(historical))
  const other = p.write(run.relative + '/vitest.json', data)
  const before = fs.statSync(other).ino
  compactReports(p.root)
  assert.notEqual(fs.statSync(other).ino, before)
  assert.equal(fs.existsSync(file), false)
})
