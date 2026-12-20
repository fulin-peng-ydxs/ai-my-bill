import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { registerArtifact, finishArtifact, releaseArtifact, closeArtifactSession, leaseArtifact, planArtifactCleanup, applyArtifactCleanup, compactReports,
  maintainArtifacts, assertArtifactSpace, leaseArtifactInputs, registerResultBundles } from '../lib/ios-artifacts.mjs'
import { resultsDirectory } from '../lib/ios-ci-run.mjs'
import { inputHash, controlInputs } from '../lib/ios-verification.mjs'
import { equivalentCaseInputs } from '../lib/ios-equivalent-evidence.mjs'
import { measurementInputs } from '../lib/ios-evidence-inputs.mjs'
import { validationInput, withValidationAnalysis } from '../lib/ios-validation-policy.mjs'

const day = 86400000
function hashableProject(p) {
  const directories = ['app/src', 'app/native-tests', 'app/test-support', 'app/ios/App', 'scripts/lib', 'scripts/tests']
  for (const relative of directories) fs.mkdirSync(path.join(p.root, relative), { recursive: true })
  for (const relative of [...controlInputs, 'app/package.json', 'app/package-lock.json', 'app/capacitor.config.ts',
    'app/vite.config.ts', 'app/tsconfig.json', 'app/tsconfig.tools.json', 'scripts/normalize-capacitor-spm.mjs'])
    if (!fs.existsSync(path.join(p.root, relative))) p.write(relative, 'controlled source input')
  p.write('scripts/tests/ios-controlled.test.mjs', '// controlled fixture')
  p.write('config/ios-ci.json', '{}')
}
function fixture(t) {
  // Quota cases control their own pressure; the host's unrelated disk usage is not a test input.
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 100 * 1024 ** 3, bsize: 1 }))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-artifacts-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (relative, text = 'artifact') => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file
  }
  write('config/ios-artifacts.json', fs.readFileSync('config/ios-artifacts.json'))
  const file = write('.local/ios/tmp/ai-agent/ios-command.lock/owner.json', JSON.stringify({ pid: process.pid }))
  const managed = (name, options = {}) => {
    const relative = '.local/ios/tmp/ai-agent/ios-check-' + name
    write(relative + '/test.log')
    const id = registerArtifact(root, relative, { kind: 'log', active: false, ...options })
    const index = path.join(root, '.local/ios/maintenance/artifacts.json'), data = JSON.parse(fs.readFileSync(index))
    data.records.find(r => r.id === id).usedAt -= 30 * day
    fs.writeFileSync(index, JSON.stringify(data))
    return { id, relative, directory: path.join(root, relative) }
  }
  return { root, write, managed, lock: file }
}

test('产物清理：只登记本轮归属，活动/失败/有效引用保留，过期普通日志删除且不改失败锁', async t => {
  const p = fixture(t), old = p.managed('old'), pinned = p.managed('pinned', { protected: true }),
    active = p.managed('active', { active: true }), failed = p.managed('failed', { failed: true }), referenced = p.managed('reference')
  const state = JSON.stringify({ localAttempts: { [referenced.relative]: { status: 'passed' } }, history: [{ status: 'failed' }] })
  const file = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  const plan = planArtifactCleanup(p.root, { now: Date.now() + 8 * day })
  assert.deepEqual(plan.selected.map(r => r.id), [old.id])
  const result = await applyArtifactCleanup(p.root, plan)
  assert.deepEqual(result.deleted, [old.relative]);
  assert.deepEqual(result.errors, [])
  for (const row of [pinned, active, failed, referenced]) assert.ok(fs.existsSync(row.directory))
  assert.equal(fs.readFileSync(file, 'utf8'), state)
})

test('多次复用及 CI 复制的测试数据不消耗引用额度，副本所属目录和相邻清单的引用仍受保护', t => {
  const p = fixture(t)
  const run = p.managed('reuse')
  const unrelated = p.managed('unrelated')
  const external = p.managed('external')
  const alias = '.local/ios/deliveries/common-reuse/3-app-tests.json'
  p.write(alias, JSON.stringify({ original: external.relative }))
  const reports = ['common-reuse/3-app-tests.json', 'common-reuse/3-3-app-tests.json',
    'reports/primary-4-3-app-tests.json', 'reports/repair-2-5-vitest.json',
    'reports/precondition-1-coverage-final.json']
  const payload = JSON.stringify({ testResults: unrelated.relative, padding: 'x'.repeat(7 * 1024 ** 2) })
  for (const name of reports) p.write(run.relative + '/' + name, payload)
  const manifests = ['common-reuse/coverage/coverage-proof.json', 'common-reuse/3-result.json',
    'reports/primary-4-coverage-proof.json', 'other/3-app-tests.json', 'reports/unknown-1-app-tests.json']
  for (const [index, name] of manifests.entries()) {
    const original = p.managed('original' + index)
    p.write(run.relative + '/' + name, JSON.stringify({ [original.relative]: true }))
  }
  const copies = [...reports, ...manifests].map(name => run.relative + '/' + name)
  p.write('.local/ios/deliveries/refs.json', JSON.stringify([alias, ...copies]))
  assert.deepEqual(planArtifactCleanup(p.root).selected.map(row => row.id), [unrelated.id])
  p.write(run.relative + '/common-reuse/3-result.json', '{')
  assert.throws(() => planArtifactCleanup(p.root), SyntaxError)
  for (const name of manifests) p.write(run.relative + '/' + name, payload)
  assert.throws(() => planArtifactCleanup(p.root), /证据引用元数据超限/)
})

const localMac = process.platform === 'darwin' && process.env.GITHUB_ACTIONS !== 'true'

test('报告压缩：原始字节、失败状态和时间不变，复用副本独立且重复执行不换身份', t => {
  const p = fixture(t)
  const run = p.managed('compressed', { active: true })
  const data = JSON.stringify({ results: 'report'.repeat(30000) })
  const first = p.write(run.relative + '/app-tests.json', data)
  const second = p.write(run.relative + '/common-reuse/3-3-app-tests.json', data)
  const attachment = p.write(run.relative + '/reports/primary-2-coverage-final.json', data)
  const untouched = p.write(run.relative + '/coverage/coverage-proof.json', data)
  const identity = file => fs.statSync(file, { bigint: true })
  const original = identity(first), proof = identity(untouched)
  if (!localMac) {
    assert.throws(() => compactReports(p.root), /本机 Mac/)
    assert.equal(identity(first).ino, original.ino)
    return
  }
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

test('每日维护保留推送快验绑定文件，过期后才可压缩，未登记目录不参与', async t => {
  const p = fixture(t), run = p.managed('pinnedReport', { active: true, protected: true })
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
  assert.equal(fs.statSync(file).ino !== original, localMac)
  assert.equal(fs.statSync(outside).ino, other)
  assert.equal(fs.readFileSync(file, 'utf8'), data)
})

test('报告压缩：切换附件后断点续作，只接纳预登记身份和原摘要', t => {
  const p = fixture(t), run = p.managed('recover', { active: true })
  const data = JSON.stringify({ coverage: 'x'.repeat(150000) })
  const file = p.write(run.relative + '/reports/primary-1-coverage-final.json', data)
  registerResultBundles(p.root, run.relative, false)
  finishArtifact(p.root, run.id, { failed: false })
  if (!localMac) {
    assert.throws(() => compactReports(p.root), /本机 Mac/)
    assert.equal(fs.readFileSync(file, 'utf8'), data)
    return
  }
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

test('正式报告的传递引用保护原始日志，损坏登记不能指向真实账本', async t => {
  const p = fixture(t), row = p.managed('original')
  p.write('.local/ios/tmp/ai-agent/formal/receipt.json', JSON.stringify({ original: row.relative }))
  p.write('.local/ios/tmp/ai-agent/ios-ci-local-index/attempt.json', JSON.stringify({ directory: '.local/ios/tmp/ai-agent/formal' }))
  assert.deepEqual(planArtifactCleanup(p.root, { now: Date.now() + 40 * day }).selected, [])
  p.write('.local/ios/ledger.db', 'real data')
  const file = path.join(p.root, '.local/ios/maintenance/artifacts.json'), index = JSON.parse(fs.readFileSync(file))
  const stat = fs.statSync(path.join(p.root, '.local/ios/ledger.db'))
  Object.assign(index.records[0], { path: '.local/ios/ledger.db', ino: stat.ino, dev: stat.dev })
  fs.writeFileSync(file, JSON.stringify(index))
  assert.throws(() => planArtifactCleanup(p.root), /登记字段无效/)
  assert.equal(fs.readFileSync(path.join(p.root, '.local/ios/ledger.db'), 'utf8'), 'real data')
})

test('产物清理：旧目录不自动接管，路径越界/原库/正式包/链接拒绝，内部链接不跟随', async t => {
  const p = fixture(t)
  p.write('.local/ios/tmp/ai-agent/old-legacy/test.log')
  for (const file of ['../outside', '.local/web/db', '.local/ios/releases/release', '.local/ios/ledger.db', '.local/ios/tmp/ai-agent'])
    assert.throws(() => registerArtifact(p.root, file, { kind: 'log' }))
  const row = p.managed('linked'), outside = p.write('user-data/db', 'keep')
  fs.symlinkSync(outside, path.join(row.directory, 'external'))
  await applyArtifactCleanup(p.root, planArtifactCleanup(p.root, { now: Date.now() + 8 * day }))
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep')
  assert.ok(fs.existsSync(path.join(p.root, '.local/ios/tmp/ai-agent/old-legacy/test.log')))
})

test('产物清理：容量 LRU、当前缓存租约及身份替换保护，不能清理另一任务', async t => {
  const p = fixture(t), cache = '.local/ios/DerivedData'
  p.write(cache + '/build', 'x'.repeat(100))
  const id = registerArtifact(p.root, cache, { kind: 'cache', active: false })
  const config = path.join(p.root, 'config/ios-artifacts.json'), policy = JSON.parse(fs.readFileSync(config))
  policy.cache.limitGiB = 0.00000005;
  policy.cache.targetGiB = 0.00000001
  fs.writeFileSync(config, JSON.stringify(policy))
  assert.equal(planArtifactCleanup(p.root).selected[0].id, id)
  assert.equal(leaseArtifact(p.root, cache), id)
  assert.equal(planArtifactCleanup(p.root).selected.length, 0)
  releaseArtifact(p.root, id)
  const plan = planArtifactCleanup(p.root)
  fs.renameSync(path.join(p.root, cache), path.join(p.root, cache + '-original'))
  p.write(cache + '/another', 'another task')
  assert.deepEqual((await applyArtifactCleanup(p.root, plan)).deleted, [])
  assert.ok(fs.existsSync(path.join(p.root, cache + '/another')))
  fs.writeFileSync(p.lock, JSON.stringify({ pid: process.pid + 1 }))
  await assert.rejects(applyArtifactCleanup(p.root, plan), /命令锁/)
})

test('产物清理：rename 后删除失败保留退役意图，重试完成，不改无关文件', async t => {
  const p = fixture(t), row = p.managed('interrupt'), plan = planArtifactCleanup(p.root, { now: Date.now() + 8 * day })
  const original = fs.rmSync
  const mocked = t.mock.method(fs, 'rmSync', (file, options) => {
    if (String(file).includes('.gc-retiring-')) throw new Error('controlled remove failure')
    return original(file, options)
  })
  const first = await applyArtifactCleanup(p.root, plan)
  assert.equal(first.errors.length, 1);
  assert.ok(!fs.existsSync(row.directory))
  mocked.mock.restore()
  p.write('.local/ios/tmp/ai-agent/unrelated/data', 'keep')
  assert.equal((await applyArtifactCleanup(p.root, planArtifactCleanup(p.root))).errors.length, 0)
  assert.equal(fs.readFileSync(path.join(p.root, '.local/ios/tmp/ai-agent/unrelated/data'), 'utf8'), 'keep')
  assert.equal(planArtifactCleanup(p.root).rows.length, 0)
})

test('产物清理：损坏证据索引停止删除，正式制品超限只拒绝新归档，日常轻量不受影响', async t => {
  const p = fixture(t);
  p.managed('old')
  const file = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', '{')
  assert.throws(() => planArtifactCleanup(p.root), SyntaxError)
  fs.unlinkSync(file)
  p.write('.local/ios/releases/formal/App.app', 'x'.repeat(100))
  const config = path.join(p.root, 'config/ios-artifacts.json'), policy = JSON.parse(fs.readFileSync(config))
  policy.releaseWarningGiB = 0.00000001;
  policy.releaseStopGiB = 0.00000005
  fs.writeFileSync(config, JSON.stringify(policy))
  assert.throws(() => assertArtifactSpace(p.root, { release: true }), /归档上限/)
  const plan = planArtifactCleanup(p.root, { now: Date.now() + 40 * day })
  await applyArtifactCleanup(p.root, plan)
  assert.ok(fs.existsSync(path.join(p.root, '.local/ios/releases/formal/App.app')))
  assert.ok(plan.warnings.some(w => w.includes('原正式交付包不会自动删除')))
})

test('产物维护：每天最多一次、压力可提前触发；过期受管会话只调用归属关闭器', async t => {
  const p = fixture(t), relative = '.local/ios/tmp/ai-agent/ios-debug-owned'
  p.write(relative + '/test-context.json', JSON.stringify({ kind: 'ios-debug', appId: 'com.mybill.offline',
    runId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', simulatorId: 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB',
    name: '我的账单调试-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }))
  registerArtifact(p.root, relative, { kind: 'session', active: false })
  const indexFile = path.join(p.root, '.local/ios/maintenance/artifacts.json'), old = JSON.parse(fs.readFileSync(indexFile))
  old.records.find(r => r.path === relative).usedAt -= 8 * day
  fs.writeFileSync(indexFile, JSON.stringify(old))
  const closed = []
  const plan = planArtifactCleanup(p.root, { now: Date.now() + 8 * day })
  await applyArtifactCleanup(p.root, plan, { closeSession: async file => closed.push(file) })
  assert.deepEqual(closed, [path.join(p.root, relative)])
  assert.ok(fs.existsSync(path.join(p.root, relative, 'test-context.json')))
  await maintainArtifacts(p.root, { force: true })
  const statfs = t.mock.method(fs, 'statfsSync', () => ({ bavail: 100 * 1024 ** 3, bsize: 1 }))
  assert.equal((await maintainArtifacts(p.root)).skipped, true)
  statfs.mock.restore()
})

test('磁盘压力：只读规划与自动维护选中同一未受保护的开发包，临界值不触发', async t => {
  const p = fixture(t)
  const relative = `.local/ios/candidates/${'a'.repeat(40)}/worktree-0.2.0-4-personal/external`
  const binary = p.write(relative + '/App.app/main')
  registerArtifact(p.root, relative, { kind: 'candidate', active: false })
  const index = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const original = fs.readFileSync(index)
  const threshold = JSON.parse(fs.readFileSync(path.join(p.root, 'config/ios-artifacts.json'))).lowSpaceGiB
  let freeGiB = threshold
  t.mock.method(fs, 'statfsSync', () => ({ bavail: freeGiB * 1024 ** 2, bsize: 1024 }))
  const normal = planArtifactCleanup(p.root)
  assert.deepEqual(normal.selected, [])
  assert.deepEqual((await maintainArtifacts(p.root)).deleted, [])
  freeGiB = 15
  const low = planArtifactCleanup(p.root)
  assert.ok(fs.existsSync(binary))
  assert.deepEqual(fs.readFileSync(index), original)
  const result = await maintainArtifacts(p.root)
  assert.deepEqual(result.deleted, [relative])
  assert.equal(fs.existsSync(binary), false)
  assert.deepEqual(low.selected.map(row => row.path), result.deleted)
  assert.equal(normal.pressure, false)
  assert.equal(low.pressure, true)
  for (const plan of [normal, low]) {
    assert.equal(plan.rows[0].eligibleUnderPressure, true)
    assert.equal(plan.rows[0].protected, false)
    assert.deepEqual(plan.rows[0].protectionReasons, [])
  }
})

test('磁盘压力：执行前重新核对空间和新增的安装引用，不执行过期计划', async t => {
  const p = fixture(t)
  const relative = `.local/ios/candidates/${'b'.repeat(40)}/worktree-0.2.0-4-personal/current`
  const binary = p.write(relative + '/App.app/main')
  registerArtifact(p.root, relative, { kind: 'candidate', active: false })
  const stat = t.mock.method(fs, 'statfsSync', () => ({ bavail: 15 * 1024 ** 3, bsize: 1 }))
  const low = planArtifactCleanup(p.root)
  assert.equal(low.selected.length, 1)
  stat.mock.restore()
  assert.deepEqual((await applyArtifactCleanup(p.root, low)).deleted, [])
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 15 * 1024 ** 3, bsize: 1 }))
  p.write('.local/ios/maintenance/dev-install-pending.json', JSON.stringify({ build: relative }))
  assert.deepEqual((await applyArtifactCleanup(p.root, low)).deleted, [])
  assert.ok(fs.existsSync(binary))
  const row = planArtifactCleanup(p.root).rows[0]
  assert.equal(row.protected, true)
  assert.equal(row.eligibleUnderPressure, false)
  assert.ok(row.protectionReasons.includes('pending-installation'))
})

test('失败候选满七天只回收大文件，原失败记录和日志逐字保留，重复维护幂等', async t => {
  const p = fixture(t), source = 'a'.repeat(40)
  const relative = `.local/ios/candidates/${source}/0.2.0-4-personal/.pending-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`
  const failure = JSON.stringify({ status: 'failed', source: { commit: source }, message: 'original failure' })
  p.write(relative + '/failed.json', failure);
  p.write(relative + '/archive.log', 'original log')
  p.write(relative + '/App.xcarchive/bulk', 'large cache')
  registerArtifact(p.root, relative, { kind: 'candidate', active: false, failed: true })
  const index = path.join(p.root, '.local/ios/maintenance/artifacts.json'), records = JSON.parse(fs.readFileSync(index))
  records.records[0].usedAt -= 8 * day;
  fs.writeFileSync(index, JSON.stringify(records))
  const plan = planArtifactCleanup(p.root)
  assert.equal(plan.selected[0].pruneOnly, true)
  assert.deepEqual((await applyArtifactCleanup(p.root, plan)).errors, [])
  assert.ok(!fs.existsSync(path.join(p.root, relative, 'App.xcarchive')))
  assert.equal(fs.readFileSync(path.join(p.root, relative, 'failed.json'), 'utf8'), failure)
  assert.equal(fs.readFileSync(path.join(p.root, relative, 'archive.log'), 'utf8'), 'original log')
  assert.deepEqual(planArtifactCleanup(p.root).selected, [])
})

test('补充 xcresult 只在失败正式修复且满三十天后回收，失败锁与原日志持续保留', async t => {
  const p = fixture(t), parent = p.managed('proof', { protected: true })
  const bundle = parent.relative + '/test.xcresult'
  p.write(bundle + '/data')
  registerArtifact(p.root, bundle, { kind: 'xcresult', active: false, failed: true })
  const index = path.join(p.root, '.local/ios/maintenance/artifacts.json'), data = JSON.parse(fs.readFileSync(index))
  data.records.find(r => r.kind === 'xcresult').usedAt -= 40 * day
  fs.writeFileSync(index, JSON.stringify(data))
  const file = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', JSON.stringify({
    localFailures: { failure: { run: parent.relative, completedAt: Date.now() - 40 * day } }
  }))
  assert.deepEqual(planArtifactCleanup(p.root).selected, [])
  const state = JSON.parse(fs.readFileSync(file));
  state.localFailures.failure.repairedAt = Date.now() - 31 * day
  const original = JSON.stringify(state);
  fs.writeFileSync(file, original)
  const plan = planArtifactCleanup(p.root)
  assert.deepEqual(plan.selected.map(r => r.path), [bundle])
  assert.deepEqual((await applyArtifactCleanup(p.root, plan)).errors, [])
  assert.ok(fs.existsSync(path.join(parent.directory, 'test.log')))
  assert.equal(fs.readFileSync(file, 'utf8'), original)
})

test('真实 CLI 自动登记及收尾，旧目录不采纳，维护不用手机或模拟器', t => {
  const p = fixture(t)
  fs.rmSync(path.dirname(p.lock), { recursive: true })
  for (const file of ['scripts/lib', 'scripts/ios-app.mjs', 'app/native-tests/scenarios.json']) {
    const target = path.join(p.root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(new URL('../../' + file, import.meta.url), target, { recursive: true })
  }
  hashableProject(p)
  p.write('app/package.json', '{"type":"module"}')
  p.write('app/package-lock.json', '{"packages":{}}')
  p.write('scripts/lib/ios-app-full.sh', '#!/bin/bash\nmkdir -p "$MYBILL_NATIVE_ARTIFACT/test.xcresult"\nprintf data > "$MYBILL_NATIVE_ARTIFACT/test.xcresult/data"\nprintf CONTROLLED_COMMON\n')
  p.write('.local/ios/tmp/ai-agent/legacy/keep', 'legacy data')
  const result = spawnSync(process.execPath, ['scripts/ios-app.mjs', 'common'], { cwd: p.root,
    encoding: 'utf8', timeout: 15000, env: { ...process.env, GITHUB_ACTIONS: 'false' } })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /CONTROLLED_COMMON/)
  const index = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')))
  assert.ok(index.records.some(r => r.kind === 'cache'))
  assert.ok(index.records.some(r => r.kind === 'log'))
  assert.ok(index.records.some(r => r.kind === 'xcresult'))
  assert.ok(index.records.every(r => r.state === 'ready'))
  assert.equal(fs.existsSync(path.dirname(p.lock)), false)
  assert.equal(fs.readFileSync(path.join(p.root, '.local/ios/tmp/ai-agent/legacy/keep'), 'utf8'), 'legacy data')
  const old = p.managed('cliold'), indexFile = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const updated = JSON.parse(fs.readFileSync(indexFile))
  updated.records.find(r => r.id === old.id).usedAt -= 8 * day
  fs.writeFileSync(indexFile, JSON.stringify(updated))
  const remote = spawnSync(process.execPath, ['scripts/ios-app.mjs', 'artifacts', 'gc'], { cwd: p.root,
    encoding: 'utf8', timeout: 15000, env: { ...process.env, GITHUB_ACTIONS: 'true' } })
  assert.equal(remote.status, 1);
  assert.match(remote.stderr, /远端不执行/)
  assert.ok(fs.existsSync(old.directory))
  const gc = spawnSync(process.execPath, ['scripts/ios-app.mjs', 'artifacts', 'gc'], { cwd: p.root,
    encoding: 'utf8', timeout: 15000, env: { ...process.env, GITHUB_ACTIONS: 'false' } })
  assert.equal(gc.status, 0, gc.stderr)
  assert.ok(!fs.existsSync(old.directory))
  assert.ok(fs.existsSync(path.join(p.root, '.local/ios/tmp/ai-agent/legacy/keep')))
})

test('执行时重算到期与容量，不执行预览中的未来删除，也不因历史编译路径钉住缓存', async t => {
  const p = fixture(t), row = p.managed('future')
  const indexFile = path.join(p.root, '.local/ios/maintenance/artifacts.json'), index = JSON.parse(fs.readFileSync(indexFile))
  index.records[0].usedAt = Date.now();
  fs.writeFileSync(indexFile, JSON.stringify(index))
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 100 * 1024 ** 3, bsize: 1 }))
  const future = planArtifactCleanup(p.root, { now: Date.now() + 40 * day })
  assert.equal(future.selected.length, 1)
  assert.deepEqual((await applyArtifactCleanup(p.root, future)).deleted, [])
  assert.ok(fs.existsSync(row.directory))
  const cache = '.local/ios/DerivedData'
  p.write(cache + '/Build/Products/Capacitor.framework/Modules/metadata.json', 'binary-generated metadata, not receipt JSON')
  const id = registerArtifact(p.root, cache, { kind: 'cache', active: false })
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', JSON.stringify({ compilerPath: cache + '/Build/Products/Capacitor.framework/Modules/metadata.json' }))
  assert.ok(planArtifactCleanup(p.root, { now: Date.now() + 20 * day }).selected.some(r => r.id === id))
})

test('历史核对只在一次同步分析中共享全量生产输入，页面、驱动和下一轮独立计算', t => {
  const p = fixture(t)
  const source = p.write('app/src/main.ts', 'original')
  const read = fs.readFileSync
  let reads = 0
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === source) reads++
    return read(file, ...args)
  })
  const full = () => validationInput(p.root, 'production')
  const first = withValidationAnalysis(p.root, () => {
    const result = full()
    assert.equal(full(), result)
    assert.equal(reads, 1)
    const page = { files: new Set(), globals: new Map() }
    assert.notEqual(validationInput(p.root, 'production', '', page), result)
    assert.notEqual(validationInput(p.root, 'native-driver'), result)
    return result
  })
  reads = 0
  fs.writeFileSync(source, 'second')
  assert.throws(() => withValidationAnalysis(p.root, () => {
    assert.notEqual(full(), first)
    throw new Error('stop analysis')
  }), /stop analysis/)
  fs.writeFileSync(source, 'original')
  assert.equal(full(), first)
  assert.equal(reads, 2)
})

test('独立到期对象共享一次复查，预览后的引用、租约和身份替换仍拦截清理', async t => {
  const p = fixture(t)
  const first = p.managed('first'), second = p.managed('second')
  const held = p.managed('held'), leased = p.managed('leased'), swapped = p.managed('swapped')
  const plan = planArtifactCleanup(p.root)
  p.write('.local/ios/deliveries/hold.json', JSON.stringify({ run: held.relative }))
  leaseArtifact(p.root, leased.relative)
  fs.renameSync(swapped.directory, swapped.directory + '-original')
  p.write(swapped.relative + '/keep')
  const read = fs.readFileSync
  let scans = 0
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (String(file).endsWith('/deliveries/hold.json')) scans++
    return read(file, ...args)
  })
  const result = await applyArtifactCleanup(p.root, plan)
  assert.deepEqual(result.deleted, [first.relative, second.relative])
  assert.deepEqual(result.errors, [])
  assert.equal(scans, 1)
  for (const row of [held, leased, swapped]) assert.ok(fs.existsSync(row.directory))
})

test('批量复查期间登记发生变化，提交退役意图前停止，不覆盖新租约', async t => {
  const p = fixture(t)
  const first = p.managed('first'), second = p.managed('second')
  const plan = planArtifactCleanup(p.root)
  const read = fs.readFileSync
  const trigger = p.write('.local/ios/deliveries/trigger.json', '{}')
  let lease
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === trigger && !lease) lease = leaseArtifact(p.root, second.relative)
    return read(file, ...args)
  })
  const result = await applyArtifactCleanup(p.root, plan)
  assert.deepEqual(result.deleted, [])
  assert.match(result.errors[0].error, /登记变化/)
  assert.equal(result.remaining, 2)
  assert.deepEqual(planArtifactCleanup(p.root).selected.map(row => row.id), [first.id])
  assert.ok(fs.existsSync(second.directory))
  releaseArtifact(p.root, lease)
})

test('隔离后批次用时耗尽，剩余对象保留退役意图并可续作', async t => {
  const p = fixture(t)
  const first = p.managed('first'), second = p.managed('second')
  const plan = planArtifactCleanup(p.root)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const remove = fs.rmSync
  t.mock.method(fs, 'rmSync', (file, ...args) => {
    if (String(file).endsWith('.gc-retiring-' + first.id)) now += 10001
    return remove(file, ...args)
  })
  const result = await applyArtifactCleanup(p.root, plan)
  assert.deepEqual(result.deleted, [first.relative])
  assert.equal(result.remaining, 1)
  const retry = planArtifactCleanup(p.root)
  assert.deepEqual(retry.selected.map(row => row.state), ['retiring'])
  assert.deepEqual((await applyArtifactCleanup(p.root, retry)).deleted, [second.relative])
})

test('批量隔离后单项删除失败，仅续作未完成对象，其他项正常登记', async t => {
  const p = fixture(t)
  const first = p.managed('first'), second = p.managed('second')
  const remove = fs.rmSync
  const failure = t.mock.method(fs, 'rmSync', (file, ...args) => {
    if (String(file).endsWith('.gc-retiring-' + first.id)) throw new Error('interrupted')
    return remove(file, ...args)
  })
  const result = await applyArtifactCleanup(p.root, planArtifactCleanup(p.root))
  assert.deepEqual(result.deleted, [second.relative])
  assert.deepEqual(result.errors, [{ path: first.relative, error: 'interrupted' }])
  failure.mock.restore()
  const retry = planArtifactCleanup(p.root)
  assert.deepEqual(retry.selected.map(row => row.state), ['retiring'])
  assert.deepEqual((await applyArtifactCleanup(p.root, retry)).deleted, [first.relative])
})

test('有界清理未完成保留进度，普通命令不反复扫描，显式 gc 可继续', async t => {
  const p = fixture(t)
  for (let i = 0; i < 21; i++) p.managed('batch' + i)
  const first = await maintainArtifacts(p.root, { force: true })
  assert.equal(first.deleted.length, 20);
  assert.equal(first.remaining, 1)
  assert.equal((await maintainArtifacts(p.root)).skipped, true)
  const second = await maintainArtifacts(p.root, { force: true })
  assert.equal(second.deleted.length, 1);
  assert.equal(second.remaining, 0)
  assert.equal(planArtifactCleanup(p.root).rows.length, 0)
})

test('受保护会话已超过容量时阻止新建，仍保留设备和已有报告', t => {
  const p = fixture(t), id = 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB'
  t.mock.method(os, 'homedir', () => p.root)
  const relative = '.local/ios/tmp/ai-agent/ios-debug-capacity'
  p.write(relative + '/test-context.json', JSON.stringify({ kind: 'ios-debug', state: 'open', appId: 'com.mybill.offline',
    runId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', simulatorId: id, name: '我的账单调试-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }))
  const file = p.write('Library/Developer/CoreSimulator/Devices/' + id + '/data/file', 'x'.repeat(100))
  registerArtifact(p.root, relative, { kind: 'session', active: false, protected: true })
  const config = path.join(p.root, 'config/ios-artifacts.json'), policy = JSON.parse(fs.readFileSync(config))
  policy.session.limitGiB = 0.00000005;
  fs.writeFileSync(config, JSON.stringify(policy))
  assert.throws(() => assertArtifactSpace(p.root, { createSession: true }), /容量预算/)
  assert.ok(fs.existsSync(file))
})

test('只读容量准入不依赖无关证据图，清理仍拒绝损坏引用且保护文件不变', t => {
  const p = fixture(t), kept = p.managed('kept', { protected: true })
  const broken = '.local/ios/tmp/ai-agent/ios-check-broken/receipt.json'
  p.write(broken, '{')
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', JSON.stringify({ reference: broken }))
  const index = path.join(p.root, '.local/ios/maintenance/artifacts.json'), before = fs.readFileSync(index)
  assert.throws(() => planArtifactCleanup(p.root))
  assert.deepEqual(assertArtifactSpace(p.root, { createSession: true }), { sessionCount: 0, sessionBytes: 0, releaseBytes: 0 })
  const archive = p.write('.local/ios/releases/original/App.app/App', 'signed bytes')
  assert.equal(assertArtifactSpace(p.root, { release: true }).releaseBytes, 12)
  assert.deepEqual(fs.readFileSync(index), before)
  assert.equal(fs.readFileSync(archive, 'utf8'), 'signed bytes')
  assert.ok(fs.existsSync(kept.directory))
  assert.equal(fs.readFileSync(path.join(p.root, broken), 'utf8'), '{')
  assert.throws(() => planArtifactCleanup(p.root), '准入不能把损坏引用修成可删除')
})

test('只读准入计入未登记会话且不纳管，闭合会话不占名额，未知归属仍拒绝', t => {
  const p = fixture(t)
  t.mock.method(os, 'homedir', () => p.root)
  const context = (id, state = 'open') => ({ schema: 1, kind: 'ios-debug', state, appId: 'com.mybill.offline',
    simulatorId: id, runId: id, name: '我的账单调试-' + id })
  const a = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', b = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  p.write('.local/ios/tmp/ai-agent/ios-debug-legacyA/test-context.json', JSON.stringify(context(a)))
  p.write('Library/Developer/CoreSimulator/Devices/' + a + '/data/file', 'x'.repeat(100))
  p.write('.local/ios/tmp/ai-agent/ios-debug-legacyB/test-context.json', JSON.stringify(context(b, 'closed')))
  assert.deepEqual(assertArtifactSpace(p.root, { createSession: true }), { sessionCount: 1, sessionBytes: 100, releaseBytes: 0 })
  assert.equal(fs.existsSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')), false)
  p.write('.local/ios/tmp/ai-agent/ios-debug-legacyB/test-context.json', JSON.stringify(context(b)))
  assert.throws(() => assertArtifactSpace(p.root, { createSession: true }), /数量上限/)
  p.write('.local/ios/tmp/ai-agent/ios-debug-legacyB/test-context.json', JSON.stringify({ ...context(b), appId: 'unrelated.app' }))
  assert.throws(() => assertArtifactSpace(p.root, { createSession: true }), /归属/)
})

test('准入不能将身份变化、回收未完成或计量超时当作零容量', t => {
  const p = fixture(t), id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  t.mock.method(os, 'homedir', () => p.root)
  const rel = '.local/ios/tmp/ai-agent/ios-debug-owned'
  p.write(rel + '/test-context.json', JSON.stringify({ kind: 'ios-debug', state: 'open', appId: 'com.mybill.offline',
    runId: id, simulatorId: id, name: '我的账单调试-' + id }))
  const device = p.write('Library/Developer/CoreSimulator/Devices/' + id + '/data/file', 'kept')
  const artifact = registerArtifact(p.root, rel, { kind: 'session', active: false })
  const indexFile = path.join(p.root, '.local/ios/maintenance/artifacts.json'), original = fs.readFileSync(indexFile, 'utf8')
  let index = JSON.parse(original)
  index.records.find(r => r.id === artifact).ino++
  fs.writeFileSync(indexFile, JSON.stringify(index))
  assert.throws(() => assertArtifactSpace(p.root, { createSession: true }), /身份变化/)
  index = JSON.parse(original); index.records.find(r => r.id === artifact).state = 'retiring'
  fs.writeFileSync(indexFile, JSON.stringify(index))
  assert.throws(() => assertArtifactSpace(p.root, { createSession: true }), /未完成/)
  fs.writeFileSync(indexFile, original)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now += 6000)
  assert.throws(() => assertArtifactSpace(p.root, { createSession: true }), /扫描超出预算/)
  assert.equal(fs.readFileSync(device, 'utf8'), 'kept')
})

test('发布只读容量准入仍计入原归档与候选并执行原上限，不删除旧包', t => {
  const p = fixture(t), config = path.join(p.root, 'config/ios-artifacts.json')
  const policy = JSON.parse(fs.readFileSync(config)); policy.releaseWarningGiB = 0.00000001; policy.releaseStopGiB = 0.0000001
  fs.writeFileSync(config, JSON.stringify(policy))
  const a = p.write('.local/ios/releases/original/App.app/App', 'a'.repeat(60))
  const b = p.write('.local/ios/candidates/pending/App.app/App', 'b'.repeat(60))
  assert.throws(() => assertArtifactSpace(p.root, { release: true }), /归档上限/)
  assert.equal(fs.readFileSync(a).length, 60); assert.equal(fs.readFileSync(b).length, 60)
})

test('每日维护按上海自然日触发，跨午夜首次命令不等满二十四小时', async t => {
  const p = fixture(t)
  let now = Date.parse('2026-11-28T15:59:00Z')
  t.mock.method(Date, 'now', () => now)
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 100 * 1024 ** 3, bsize: 1 }))
  await maintainArtifacts(p.root)
  now += 30000
  assert.equal((await maintainArtifacts(p.root)).skipped, true)
  now += 90000
  assert.equal((await maintainArtifacts(p.root)).skipped, undefined)
})

test('当前命令租约覆盖候选与会话子缓存，维护只回收其他过期对象，旧输入不刷新', async t => {
  const p = fixture(t), session = '.local/ios/tmp/ai-agent/ios-debug-current'
  p.write(session + '/test-context.json', JSON.stringify({ kind: 'ios-debug', appId: 'com.mybill.offline',
    runId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', simulatorId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    name: '我的账单调试-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }))
  p.write(session + '/DerivedData/build', 'reusable cache')
  const candidate = '.local/ios/candidates/' + 'a'.repeat(40) + '/0.2.0-4-development/current'
  p.write(candidate + '/App.app/main', 'current install target')
  registerArtifact(p.root, session, { kind: 'session', active: false })
  registerArtifact(p.root, session + '/DerivedData', { kind: 'cache', active: false })
  registerArtifact(p.root, candidate, { kind: 'candidate', active: false, input: 'c'.repeat(64) })
  const indexFile = path.join(p.root, '.local/ios/maintenance/artifacts.json'), index = JSON.parse(fs.readFileSync(indexFile))
  for (const row of index.records) row.usedAt -= 40 * day
  fs.writeFileSync(indexFile, JSON.stringify(index))
  const old = p.managed('unrelated')
  const leases = leaseArtifactInputs(p.root, [session, candidate])
  assert.equal(leases.length, 3)
  await maintainArtifacts(p.root, { force: true })
  assert.ok(fs.existsSync(path.join(p.root, candidate, 'App.app/main')))
  assert.ok(fs.existsSync(path.join(p.root, session, 'DerivedData/build')))
  assert.equal(JSON.parse(fs.readFileSync(indexFile)).records.find(r => r.path === candidate).input, 'c'.repeat(64))
  assert.equal(fs.existsSync(old.directory), false)
  for (const id of leases) releaseArtifact(p.root, id)
})

test('真实 release accept 入口先保护当前过期候选，即使后续参数检查失败也不先删除候选', t => {
  const p = fixture(t), source = 'a'.repeat(40)
  fs.rmSync(path.dirname(p.lock), { recursive: true })
  for (const file of ['scripts/ios-release.mjs', 'scripts/lib']) {
    const target = path.join(p.root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(new URL('../../' + file, import.meta.url), target, { recursive: true })
  }
  const relative = `.local/ios/candidates/${source}/0.2.0-4-development/current`
  p.write(relative + '/App.app/main', 'installed candidate input')
  registerArtifact(p.root, relative, { kind: 'candidate', active: false })
  const indexFile = path.join(p.root, '.local/ios/maintenance/artifacts.json'), index = JSON.parse(fs.readFileSync(indexFile))
  index.records[0].usedAt -= 40 * day;
  fs.writeFileSync(indexFile, JSON.stringify(index))
  const result = spawnSync(process.execPath, ['scripts/ios-release.mjs', 'accept', relative, 'missing-feedback', 'missing-installation'],
    { cwd: p.root, env: { ...process.env, GITHUB_ACTIONS: 'false' }, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 1, '后续凭据/参数检查应拒绝；不能连接手机或伪造验收')
  assert.ok(fs.existsSync(path.join(p.root, relative, 'App.app/main')), result.stderr)
  assert.equal(JSON.parse(fs.readFileSync(indexFile)).records[0].state, 'ready')
})

function prepareAppCommand(p) {
  fs.rmSync(path.dirname(p.lock), { recursive: true })
  for (const file of ['scripts/lib', 'scripts/ios-app.mjs', 'app/native-tests/scenarios.json']) {
    const target = path.join(p.root, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(new URL('../../' + file, import.meta.url), target, { recursive: true })
  }
}

test('磁盘压力：真实 plan 命令按项目阈值报告风险与保护原因，不写登记或触发回收', t => {
  const p = fixture(t)
  prepareAppCommand(p)
  const policy = JSON.parse(fs.readFileSync(path.join(p.root, 'config/ios-artifacts.json')))
  p.write('config/ios-artifacts.json', JSON.stringify({ ...policy, lowSpaceGiB: 30 }))
  p.write('space.mjs', "import fs from 'node:fs'\nfs.statfsSync = () => ({ bavail: 25 * 1024 ** 3, bsize: 1 })")
  const base = `.local/ios/candidates/${'a'.repeat(40)}/worktree-0.2.0-4-personal/`
  for (const name of ['external', 'leased']) {
    p.write(base + name + '/App.app/main')
    registerArtifact(p.root, base + name, { kind: 'candidate', active: name === 'leased' })
  }
  const index = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const original = fs.readFileSync(index)
  const run = spawnSync(process.execPath, ['--import', './space.mjs', 'scripts/ios-app.mjs', 'artifacts', 'plan'],
    { cwd: p.root, encoding: 'utf8', timeout: 15000 })
  assert.equal(run.status, 0, run.stderr)
  const plan = JSON.parse(run.stdout)
  assert.equal(plan.pressure, true)
  assert.deepEqual(plan.selected.map(row => row.path), [base + 'external'])
  assert.deepEqual(plan.rows.find(row => row.path === base + 'leased').protectionReasons, ['active'])
  assert.deepEqual(fs.readFileSync(index), original)
  assert.equal(fs.existsSync(path.join(p.root, '.local/ios/maintenance/last-cleanup.json')), false)
  assert.ok(fs.existsSync(path.join(p.root, base + 'external/App.app/main')))
})

test('无关轻量检查不续租闲置构建缓存，真实 CLI 不调度全图维护且仍可完成检查', t => {
  const p = fixture(t)
  hashableProject(p)
  prepareAppCommand(p)
  p.write('package.json', '{"type":"module"}')
  p.write('app/package.json', '{"type":"module"}')
  p.write('scripts/verify-ios-resources.mjs', 'console.log("CONTROLLED_RESOURCE_CHECK")')
  p.write('.local/ios/DerivedData/unused', 'old cache')
  registerArtifact(p.root, '.local/ios/DerivedData', { kind: 'cache', active: false })
  const file = path.join(p.root, '.local/ios/maintenance/artifacts.json'), index = JSON.parse(fs.readFileSync(file))
  index.records[0].usedAt -= 30 * day
  fs.writeFileSync(file, JSON.stringify(index))
  const result = spawnSync(process.execPath, ['scripts/ios-app.mjs', 'debug', 'check', '--check', 'resources', '--target', 'source'],
    { cwd: p.root, encoding: 'utf8', timeout: 15000, env: { ...process.env, GITHUB_ACTIONS: 'false' } })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.existsSync(path.join(p.root, '.local/ios/DerivedData')), true)
  assert.equal(fs.existsSync(path.join(p.root, '.local/ios/maintenance/last-cleanup.json')), false)
})

test('过时成功只回收登记附件，原报告、日志、失败锁和显式交付引用逐字保留', async t => {
  const p = fixture(t), row = p.managed('obsolete')
  hashableProject(p)
  assert.notEqual(inputHash(p.root), 'a'.repeat(64))
  const result = JSON.stringify({ status: 'passed', inputHash: 'a'.repeat(64), report: row.relative + '/coverage/coverage-proof.json' })
  p.write(row.relative + '/result.json', result)
  p.write(row.relative + '/coverage/coverage-proof.json', '{}');
  p.write(row.relative + '/coverage/coverage-final.json', 'old coverage')
  p.write(row.relative + '/test.xcresult/data', 'supplemental result');
  p.write(row.relative + '/capture.png', 'screenshot')
  p.write(row.relative + '/kept.png', 'delivery reference')
  registerResultBundles(p.root, row.relative, false)
  const indexFile = path.join(p.root, '.local/ios/maintenance/artifacts.json'), index = JSON.parse(fs.readFileSync(indexFile))
  for (const r of index.records) r.usedAt -= 30 * day
  fs.writeFileSync(indexFile, JSON.stringify(index))
  const state = JSON.stringify({ localAttempts: { [row.relative]: { status: 'passed' } }, localFailures: { old: { run: '.local/ios/tmp/ai-agent/ios-check-failed', required: ['case/original'] } } })
  const stateFile = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  p.write('.local/ios/deliveries/previous.json', JSON.stringify({ screenshot: row.relative + '/kept.png' }))
  const held = p.write('.local/ios/deliveries/hold.json', JSON.stringify({ originalReport: row.relative }))
  assert.deepEqual(planArtifactCleanup(p.root).selected, [], '显式交付引用整份报告时，传递附件也必须保留')
  fs.unlinkSync(held) // Release only this synthetic external hold, never rewrite the original report.
  const plan = planArtifactCleanup(p.root)
  assert.deepEqual(plan.selected.map(r => path.basename(r.path)).sort(), ['capture.png', 'coverage', 'test.xcresult'])
  assert.deepEqual((await applyArtifactCleanup(p.root, plan)).errors, [])
  assert.equal(fs.readFileSync(path.join(row.directory, 'result.json'), 'utf8'), result)
  assert.equal(fs.readFileSync(path.join(row.directory, 'test.log'), 'utf8'), 'artifact')
  assert.equal(fs.readFileSync(stateFile, 'utf8'), state)
  assert.ok(fs.existsSync(path.join(row.directory, 'kept.png')))
  assert.deepEqual(planArtifactCleanup(p.root).selected, [])
})

test('当前、失败和无法证明失效的成功附件不回收，混合场景保留仍有效的局部证据', async t => {
  const p = fixture(t)
  for (const file of ['scripts/lib', 'app/ios/App/UITests/DictionaryTouchTests.swift']) {
    const target = path.join(p.root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(new URL('../../' + file, import.meta.url), target, { recursive: true })
  }
  const ids = ['DictionaryUITests/DictionaryTouchTests/test22PrepareDualDrafts', 'DictionaryUITests/DictionaryTouchTests/test23SaveThemePreference']
  const aliases = equivalentCaseInputs(p.root, ids)
  const mixed = p.managed('mixed'), failed = p.managed('failedkeep', { failed: true }), unknown = p.managed('unknownkeep')
  p.write(mixed.relative + '/result.json', JSON.stringify({ status: 'passed', inputHash: 'a'.repeat(64) }))
  const cases = { [ids[0]]: 'a'.repeat(64), [ids[1]]: aliases[ids[1]].at(-1) }
  const measurement = { schema: 1, startedAt: Date.now() - 30 * day, host: 'd'.repeat(64), environment: '{}',
    runId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', simulatorId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', cases }
  p.write(mixed.relative + '/local-measurement.json', JSON.stringify(measurement))
  p.write(failed.relative + '/result.json', JSON.stringify({ status: 'failed', inputHash: 'a'.repeat(64) }))
  p.write(unknown.relative + '/result.json', JSON.stringify({ status: 'passed', scope: 'partial', inputHash: 'a'.repeat(64),
    requested: { kind: 'case', name: ids[0] } }))
  for (const row of [mixed, failed, unknown]) {
    p.write(row.relative + '/coverage/data', 'keep bulk');
    p.write(row.relative + '/test.xcresult/data', 'keep native result')
    registerResultBundles(p.root, row.relative, false)
  }
  const indexFile = path.join(p.root, '.local/ios/maintenance/artifacts.json'), index = JSON.parse(fs.readFileSync(indexFile))
  for (const r of index.records) r.usedAt -= 30 * day
  fs.writeFileSync(indexFile, JSON.stringify(index))
  assert.ok(!planArtifactCleanup(p.root).selected.some(r => ['attachment', 'xcresult'].includes(r.kind)))
  cases[ids[1]] = 'b'.repeat(64)
  p.write(mixed.relative + '/local-measurement.json', JSON.stringify(measurement))
  const plan = planArtifactCleanup(p.root)
  assert.ok(plan.selected.some(r => r.path === mixed.relative + '/coverage'))
  assert.ok(plan.selected.some(r => r.path === mixed.relative + '/test.xcresult'))
  assert.ok(!plan.selected.some(r => r.path.startsWith(failed.relative + '/') || r.path.startsWith(unknown.relative + '/')))
  cases[ids[1]] = aliases[ids[1]].at(-1)
  p.write(mixed.relative + '/local-measurement.json', JSON.stringify(measurement))
  assert.ok(!planArtifactCleanup(p.root).selected.some(r => r.path === mixed.relative + '/coverage'))
  const swift = path.join(p.root, 'app/ios/App/UITests/DictionaryTouchTests.swift')
  fs.writeFileSync(swift, fs.readFileSync(swift, 'utf8').replace('func test23SaveThemePreference() {',
    'func test23SaveThemePreference() {\n        // changed test implementation input'))
  assert.ok(planArtifactCleanup(p.root).selected.some(r => r.path === mixed.relative + '/coverage'),
    '源码变化须使依赖别名缓存失效；只缓存分析，不能缓存成功或失败结果')
})

test('当前成功 xcresult 与截图同受保护，只有输入确已失效才允许回收补充结果', async t => {
  const p = fixture(t)
  hashableProject(p)
  const row = p.managed('currentresult')
  const report = JSON.stringify({ status: 'passed', inputHash: inputHash(p.root) })
  p.write(row.relative + '/result.json', report)
  p.write(row.relative + '/test.xcresult/data', 'native result')
  p.write(row.relative + '/screenshots/a.png', 'screenshot')
  registerResultBundles(p.root, row.relative, false)
  const file = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const index = JSON.parse(fs.readFileSync(file))
  for (const record of index.records) record.usedAt -= 30 * day
  fs.writeFileSync(file, JSON.stringify(index))
  assert.deepEqual(planArtifactCleanup(p.root, { pressure: true }).selected, [])
  p.write('app/src/changed.ts', 'export const changed = true')
  const plan = planArtifactCleanup(p.root)
  assert.deepEqual(plan.selected.map(r => path.basename(r.path)).sort(), ['screenshots', 'test.xcresult'])
  assert.deepEqual((await applyArtifactCleanup(p.root, plan)).errors, [])
  assert.equal(fs.readFileSync(path.join(row.directory, 'result.json'), 'utf8'), report)
})

test('资源包检查先租用实际缓存，source 不续租；不构建、不启动设备且已有包可直接验证', t => {
  for (const [target, product] of [['source'], ['simulator', 'Release-iphonesimulator'], ['device', 'Release-iphoneos']]) {
    const p = fixture(t)
    fs.rmSync(path.dirname(p.lock), { recursive: true })
    hashableProject(p)
    for (const file of ['scripts/lib', 'scripts/ios-app.mjs', 'app/native-tests/scenarios.json']) {
      const destination = path.join(p.root, file)
      fs.mkdirSync(path.dirname(destination), { recursive: true })
      fs.cpSync(new URL('../../' + file, import.meta.url), destination, { recursive: true })
    }
    p.write('package.json', '{"type":"module"}')
    p.write('app/package.json', '{"type":"module"}')
    p.write('scripts/verify-ios-resources.mjs', 'import fs from "node:fs"; if (process.argv[2] && !fs.existsSync(process.argv[2])) throw new Error("PACKAGE_MISSING"); console.log("RESOURCE_PACKAGE_VERIFIED")')
    p.write(`.local/ios/DerivedData/Build/Products/${product ?? 'unused'}/App.app/data`)
    p.write('.local/ios/SourcePackages/unused', 'unused package cache')
    for (const cache of ['DerivedData', 'SourcePackages'])
      registerArtifact(p.root, '.local/ios/' + cache, { kind: 'cache', active: false })
    const file = path.join(p.root, '.local/ios/maintenance/artifacts.json')
    const index = JSON.parse(fs.readFileSync(file))
    for (const record of index.records) record.usedAt -= 30 * day
    fs.writeFileSync(file, JSON.stringify(index))
    const result = spawnSync(process.execPath, ['scripts/ios-app.mjs', 'debug', 'check', '--check', 'resources', '--target', target],
      { cwd: p.root, encoding: 'utf8', timeout: 15000, env: { ...process.env, GITHUB_ACTIONS: 'false' } })
    assert.equal(result.status, 0, result.stderr)
    const evidence = /^EVIDENCE=(.+)$/m.exec(result.stdout)?.[1]
    assert.ok(evidence, result.stdout)
    assert.match(fs.readFileSync(path.join(evidence, 'check.log'), 'utf8'), /RESOURCE_PACKAGE_VERIFIED/)
    assert.equal(fs.existsSync(path.join(p.root, '.local/ios/DerivedData')), true)
    assert.equal(fs.existsSync(path.join(p.root, '.local/ios/SourcePackages')), true, '检查不触发 GC')
    const after = JSON.parse(fs.readFileSync(file)).records
    assert.equal(after.find(r => r.path.endsWith('SourcePackages')).usedAt, index.records.find(r => r.path.endsWith('SourcePackages')).usedAt, '无关缓存不续租')
    const records = JSON.parse(fs.readFileSync(file)).records
    assert.ok(records.every(row => row.state !== 'active'))
  }
})

test('真实手动门禁 CLI 登记成功及失败日志，只回收无引用成功诊断，旧目录不接管', async t => {
  const p = fixture(t)
  for (const file of ['scripts/lib', 'scripts/ios-ci.mjs']) {
    const destination = path.join(p.root, file)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.cpSync(new URL('../../' + file, import.meta.url), destination, { recursive: true })
  }
  p.write('scripts/ios-signing-check.mjs', 'console.log("CONTROLLED_SIGNING"); if (process.argv[2] === "fail") throw new Error("CONTROLLED_GATE_FAILURE")')
  p.write('scripts/ios-install-gate.mjs', 'console.log("CONTROLLED_INSTALL_GATE"); if (process.argv[2] === "fail") throw new Error("CONTROLLED_GATE_FAILURE")')
  p.write('.local/ios/tmp/ai-agent/ios-gate-legacy/gate.log', 'legacy retained')
  for (const mode of ['signing-check', 'install-gate']) {
    for (const outcome of ['pass', 'fail']) {
      const args = mode === 'signing-check' ? ['--app', outcome, '--candidate', 'fixture', '--output', 'fixture'] : ['--input', outcome, '--output', 'fixture']
      const result = spawnSync(process.execPath, ['scripts/ios-ci.mjs', mode, ...args],
        { cwd: p.root, encoding: 'utf8', timeout: 15000, env: { ...process.env, GITHUB_ACTIONS: 'false' } })
      assert.equal(result.status, outcome === 'pass' ? 0 : 1, result.stderr)
    }
  }
  const file = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const index = JSON.parse(fs.readFileSync(file))
  assert.equal(index.records.length, 4)
  assert.ok(index.records.every(row => row.state === 'ready' && row.completed))
  assert.equal(index.records.filter(row => row.failed).length, 2)
  for (const row of index.records) row.usedAt -= 30 * day
  fs.writeFileSync(file, JSON.stringify(index))
  const plan = planArtifactCleanup(p.root)
  assert.equal(plan.selected.length, 2)
  assert.ok(plan.selected.every(row => !row.failed))
  assert.deepEqual((await applyArtifactCleanup(p.root, plan)).errors, [])
  assert.equal(fs.readFileSync(path.join(p.root, '.local/ios/tmp/ai-agent/ios-gate-legacy/gate.log'), 'utf8'), 'legacy retained')
  for (const row of index.records.filter(row => row.failed)) assert.ok(fs.existsSync(path.join(p.root, row.path, 'gate.log')))
})

test('默认 CI 名称、自定义结果目录及完整结果登记一致，索引目录不能登记为产物', t => {
  const p = fixture(t), previous = process.env.GITHUB_ACTIONS
  process.env.GITHUB_ACTIONS = 'false'
  t.after(() => { if (previous === undefined) delete process.env.GITHUB_ACTIONS; else process.env.GITHUB_ACTIONS = previous })
  for (const name of ['ios-ci-123456789-456', 'ios-ci-custom-check']) {
    const relative = '.local/ios/tmp/ai-agent/' + name
    resultsDirectory(p.root, relative, true)
    const id = leaseArtifact(p.root, relative)
    assert.ok(id);
    releaseArtifact(p.root, id)
    assert.equal(leaseArtifact(p.root, relative), id);
    releaseArtifact(p.root, id)
  }
  const full = '.local/ios/tmp/ai-agent/ios-full-test'
  p.write(full + '/result.json', '{"status":"passed"}')
  const id = registerArtifact(p.root, full, { kind: 'log' });
  finishArtifact(p.root, id, { failed: false })
  const protectedIndex = '.local/ios/tmp/ai-agent/ios-ci-local-index'
  resultsDirectory(p.root, protectedIndex, true)
  assert.throws(() => registerArtifact(p.root, protectedIndex, { kind: 'log' }), /受管生成位置/)
})

test('CI 成功附件按整份计划核对失效，真实套件 reports 被登记；当前输入及失败结果保留', async t => {
  const p = fixture(t)
  hashableProject(p)
  const current = measurementInputs(p.root)
  const add = (name, input, status) => {
    const relative = '.local/ios/tmp/ai-agent/ios-ci-' + name
    p.write(relative + '/ci-plan.json', JSON.stringify({ id: name, measurementInput: input,
      suites: [{ name: 'app-common', kind: 'engineering', mode: 'common', runner: 'linux' }] }))
    p.write(relative + '/ci-result.json', JSON.stringify({ plan: name, status }))
    p.write(relative + '/group-linux.json', JSON.stringify({ plan: name, status }))
    p.write(relative + '/app-common/receipt.json', JSON.stringify({ plan: name, status }))
    p.write(relative + '/app-common/reports/primary-1-coverage-final.json', '{"large":"supplemental coverage"}')
    registerArtifact(p.root, relative, { kind: 'log', active: false })
    registerResultBundles(p.root, relative, false)
    return relative
  }
  const old = add('old-success', 'a'.repeat(64), 'passed'), currentRun = add('current-success', current, 'passed'), failed = add('failure', 'a'.repeat(64), 'failed')
  const file = path.join(p.root, '.local/ios/maintenance/artifacts.json'), index = JSON.parse(fs.readFileSync(file))
  for (const row of index.records) row.usedAt -= 30 * day
  fs.writeFileSync(file, JSON.stringify(index))
  const plan = planArtifactCleanup(p.root)
  const selected = plan.selected.filter(row => row.kind === 'attachment')
  assert.equal(selected.length, 1)
  assert.ok(selected[0].path.startsWith(old + '/app-common/reports/'))
  assert.ok(!plan.selected.some(row => row.path.startsWith(currentRun + '/') || row.path.startsWith(failed + '/')))
  await applyArtifactCleanup(p.root, plan)
  assert.equal(JSON.parse(fs.readFileSync(path.join(p.root, old, 'ci-result.json'))).status, 'passed')
  assert.ok(fs.existsSync(path.join(p.root, failed, 'app-common/reports/primary-1-coverage-final.json')))
})

test('强保护不被三十天修复规则、磁盘压力或到期条件覆盖，解除租约后才恢复回收', async t => {
  const p = fixture(t)
  const failures = {}
  const bundles = []
  for (const name of ['delivery', 'lease', 'pinned', 'direct', 'control']) {
    const parent = p.managed('strong' + name, { protected: true })
    const relative = parent.relative + '/test.xcresult'
    p.write(relative + '/data', 'original supplemental result')
    registerArtifact(p.root, relative, { kind: 'xcresult', active: false, failed: true, protected: name === 'pinned' })
    failures[name] = { run: parent.relative, completedAt: Date.now() - 40 * day, repairedAt: Date.now() - 31 * day }
    bundles.push({ name, parent, relative })
  }
  const indexFile = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const index = JSON.parse(fs.readFileSync(indexFile))
  for (const row of index.records) row.usedAt -= 40 * day
  fs.writeFileSync(indexFile, JSON.stringify(index))
  const state = JSON.stringify({ localFailures: failures })
  const stateFile = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  p.write('.local/ios/deliveries/report.json', JSON.stringify({
    parent: bundles.find(row => row.name === 'delivery').parent.relative,
    direct: bundles.find(row => row.name === 'direct').relative
  }))
  const leased = leaseArtifact(p.root, bundles.find(row => row.name === 'lease').parent.relative)
  const plan = planArtifactCleanup(p.root, { pressure: true })
  assert.deepEqual(plan.selected.map(row => row.path), [bundles.find(row => row.name === 'control').relative])
  await applyArtifactCleanup(p.root, plan)
  for (const row of bundles.filter(row => row.name !== 'control'))
    assert.ok(fs.existsSync(path.join(p.root, row.relative)))
  assert.equal(fs.readFileSync(stateFile, 'utf8'), state)
  releaseArtifact(p.root, leased)
  assert.ok(planArtifactCleanup(p.root).selected.some(row => row.path === bundles.find(row => row.name === 'lease').relative))
})

test('会话关闭后的缓存和会话租约幂等收尾，只接受本轮合法删除，拒绝无关墓碑和其他任务', t => {
  const p = fixture(t), relative = '.local/ios/tmp/ai-agent/ios-debug-close'
  p.write(relative + '/test-context.json', '{}')
  p.write(relative + '/DerivedData/build', 'owned cache')
  registerArtifact(p.root, relative, { kind: 'session', active: false })
  registerArtifact(p.root, relative + '/DerivedData', { kind: 'cache', active: false })
  const leases = leaseArtifactInputs(p.root, [relative])
  fs.rmSync(path.join(p.root, relative, 'DerivedData'), { recursive: true })
  closeArtifactSession(p.root, relative)
  for (const id of leases) {
    releaseArtifact(p.root, id)
    releaseArtifact(p.root, id)
    finishArtifact(p.root, id, { failed: false })
  }
  const file = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const index = JSON.parse(fs.readFileSync(file))
  assert.ok(index.records.every(row => row.state === 'deleted'))
  index.records[1].closedByPid = process.pid + 1
  fs.writeFileSync(file, JSON.stringify(index))
  assert.throws(() => releaseArtifact(p.root, leases[1]), /不属于本轮/)
  delete index.records[1].deletedReason
  index.records[1].closedByPid = process.pid
  fs.writeFileSync(file, JSON.stringify(index))
  assert.throws(() => finishArtifact(p.root, leases[1], { failed: false }), /已回收/)
})

test('租约释放保持生产失败、完成状态和输入不变，生产终态必须显式指定且旧失败不能清零', t => {
  const p = fixture(t)
  const failed = p.managed('producerFailure', { failed: true, input: 'b'.repeat(64) })
  const file = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const before = JSON.parse(fs.readFileSync(file)).records[0]
  const id = leaseArtifact(p.root, failed.relative)
  releaseArtifact(p.root, id)
  releaseArtifact(p.root, id)
  const after = JSON.parse(fs.readFileSync(file)).records[0]
  assert.equal(after.failed, true)
  assert.equal(after.completed, before.completed)
  assert.equal(after.input, before.input)
  assert.throws(() => finishArtifact(p.root, id), /显式指定/)
  finishArtifact(p.root, id, { failed: false })
  assert.equal(JSON.parse(fs.readFileSync(file)).records[0].failed, true)
  assert.ok(!planArtifactCleanup(p.root, { now: Date.now() + 400 * day, pressure: true }).selected.some(row => row.id === id))
})

test('真实 CI 归档成功只释放借用，不把原执行失败改成成功；归档目录自身也释放租约', t => {
  const p = fixture(t)
  for (const file of ['scripts/lib', 'scripts/ios-ci.mjs']) {
    const target = path.join(p.root, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(new URL('../../' + file, import.meta.url), target, { recursive: true })
  }
  const relative = '.local/ios/tmp/ai-agent/ios-ci-failed-archive'
  p.write(relative + '/ci-plan.json', JSON.stringify({ id: 'original', suites: [{ name: 'scripts', kind: 'check', runner: 'linux' }] }))
  const failure = JSON.stringify({ plan: 'original', status: 'failed', error: 'original execution failure' })
  p.write(relative + '/group-linux.json', failure)
  registerArtifact(p.root, relative, { kind: 'log', active: false, failed: true })
  const result = spawnSync(process.execPath, ['scripts/ios-ci.mjs', 'archive', '--results', relative, '--group', 'linux', '--attempt', '1'],
    { cwd: p.root, encoding: 'utf8', timeout: 15000, env: { ...process.env, GITHUB_ACTIONS: 'false' } })
  assert.equal(result.status, 0, result.stderr)
  const index = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')))
  assert.equal(index.records.find(row => row.path === relative).failed, true)
  assert.ok(index.records.every(row => row.state === 'ready'))
  assert.equal(fs.readFileSync(path.join(p.root, relative, 'group-linux.json'), 'utf8'), failure)
})

test('当前文档及归档中的显式本地证据引用保护原件，不扩大到相邻目录', async t => {
  const p = fixture(t), documented = p.managed('documented'), neighbor = p.managed('neighbor')
  p.write('agent-works/archive/plan.md', `[历史验证](../../${documented.relative}/test.log)\n`)
  const plan = planArtifactCleanup(p.root, { now: Date.now() + 40 * day })
  assert.ok(!plan.selected.some(row => row.id === documented.id))
  assert.ok(plan.selected.some(row => row.id === neighbor.id))
  await applyArtifactCleanup(p.root, plan)
  assert.ok(fs.existsSync(path.join(documented.directory, 'test.log')))
  assert.equal(fs.existsSync(neighbor.directory), false)
})

test('维护计划失败仍记录冷却，保留原失败资料，显式修复后才能继续', async t => {
  const p=fixture(t), row=p.managed('cooldown')
  const file=p.write('.local/ios/tmp/ai-agent/ios-verification-state.json','invalid failure ledger')
  await assert.rejects(maintainArtifacts(p.root,{force:true}))
  const record=JSON.parse(fs.readFileSync(path.join(p.root,'.local/ios/maintenance/last-cleanup.json')))
  assert.equal(record.status,'failed')
  assert.ok(record.attemptedAt>0)
  assert.equal((await maintainArtifacts(p.root)).skipped,true)
  assert.ok(fs.existsSync(row.directory))
  assert.equal(fs.readFileSync(file,'utf8'),'invalid failure ledger')
})
