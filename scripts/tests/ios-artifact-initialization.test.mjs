import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { recordInstalledApplication, renewalReclamation, planRenewalCleanup, applyRenewalCleanup } from '../lib/ios-renewal-cleanup.mjs'
import { historicalArtifactInventory, initializeHistoricalArtifacts } from '../lib/ios-artifact-initialization.mjs'
import { retainSignatureRenewal } from '../lib/ios-signature-maintenance.mjs'
import { registerArtifact, finishArtifact, planArtifactCleanup, applyArtifactCleanup, artifactProtection, maintainArtifacts } from '../lib/ios-artifacts.mjs'
import { archiveFiles, verifyReleaseArchive } from '../lib/ios-release.mjs'
import { hashPaths } from '../lib/ios-debug.mjs'

function fixture(t) {
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 100 * 1024 ** 3, bsize: 1 }))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-artifact-init-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, value) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 })
    return file
  }
  write('config/ios-artifacts.json', fs.readFileSync('config/ios-artifacts.json', 'utf8'))
  write('.local/ios/tmp/ai-agent/ios-command.lock/owner.json', { pid: process.pid })
  return { root, write }
}
const idle = { opened: [], isAlive: () => false }

function historicalReport(t) {
  const p = fixture(t)
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 15 * 1024 ** 3, bsize: 1 }))
  const relative = '.local/ios/tmp/ai-agent/ios-ci-history'
  const id = 'a'.repeat(64)
  p.write(relative + '/ci-plan.json', { schema: 1, suites: [], id })
  const report = p.write(relative + '/ci-result.json', { plan: id, status: 'passed' })
  const index = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const inventory = historicalArtifactInventory(p.root, idle)
  assert.equal(fs.existsSync(index), false)
  return { ...p, inventory, index, relative, report }
}

test('历史纳管：仅登记也会写入索引，后续自动维护按实际空间回收', async t => {
  const { root, inventory, index, relative, report } = historicalReport(t)
  const catalog = await initializeHistoricalArtifacts(root, inventory, { ...idle, catalogOnly: true })
  assert.equal(catalog.catalogOnly, true)
  assert.deepEqual(catalog.selected, [])
  assert.ok(fs.existsSync(report))
  const [row] = JSON.parse(fs.readFileSync(index)).records
  assert.equal(row.path, relative)
  assert.equal(row.initialized, true)
  assert.equal(row.pinned, false)
  assert.equal(row.usedAt, inventory.entries[0].usedAt)
  assert.deepEqual(planArtifactCleanup(root).selected.map(item => item.path), [relative])
  const result = await maintainArtifacts(root)
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.deleted, [relative])
  assert.equal(fs.existsSync(report), false)
})

test('历史纳管：低空间不扩大初始化的常规回收范围', async t => {
  const { root, inventory, relative, report } = historicalReport(t)
  const initialized = await initializeHistoricalArtifacts(root, inventory, idle)
  assert.deepEqual(initialized.errors, [])
  assert.deepEqual(initialized.deleted, [])
  assert.ok(fs.existsSync(report))
  assert.deepEqual(planArtifactCleanup(root).selected.map(item => item.path), [relative])
})

test('历史初始化只纳管协议匹配、无占用的原件，未知/链接/活动目录保留', async t => {
  const p = fixture(t), base = '.local/ios/tmp/ai-agent/'
  const original = JSON.stringify({ scope: 'invocation', status: 'failed', ownerPid: 1234 })
  p.write(base + 'ios-invocation-old/result.json', original)
  p.write(base + 'ios-check-busy/result.json', { scope: 'partial', status: 'passed' })
  p.write(base + 'user-ledger/real.db', 'do not touch')
  p.write(base + 'ios-check-unknown/result.json', { status: 'passed' })
  p.write(base + 'ios-check-not-supported/result.json', { scope: 'partial', status: 'passed' })
  fs.symlinkSync(path.join(p.root, base, 'ios-invocation-old'), path.join(p.root, base, 'ios-check-link'))
  fs.symlinkSync(path.join(p.root, 'missing'), path.join(p.root, base, 'ios-check-broken'))
  const plan = historicalArtifactInventory(p.root, { ...idle,
    opened: [path.join(p.root, base, 'ios-check-busy/result.json')] })
  assert.deepEqual(plan.entries.map(e => e.path), [base + 'ios-invocation-old'])
  const result = await initializeHistoricalArtifacts(p.root, plan, { ...idle,
    opened: [path.join(p.root, base, 'ios-check-busy/result.json')] })
  assert.equal(result.initialized, 1)
  assert.equal(fs.readFileSync(path.join(p.root, base, 'ios-invocation-old/result.json'), 'utf8'), original)
  assert.equal(fs.readFileSync(path.join(p.root, base, 'user-ledger/real.db'), 'utf8'), 'do not touch')
  const row = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json'))).records[0]
  assert.equal(row.failed, true)
  assert.equal(row.initialized, true)
})

for (const change of ['replacement', 'protocol', 'opened']) {
  test('历史初始化拒绝盘点后的变化：' + change, async t => {
    const p = fixture(t), relative = '.local/ios/tmp/ai-agent/ios-invocation-old'
    p.write(relative + '/result.json', { scope: 'invocation', status: 'passed' })
    const inventory = historicalArtifactInventory(p.root, idle)
    const options = { ...idle }
    if (change === 'replacement') {
      fs.renameSync(path.join(p.root, relative), path.join(p.root, relative + '-saved'))
      p.write(relative + '/result.json', { scope: 'invocation', status: 'passed' })
    } else if (change === 'protocol') p.write(relative + '/result.json', { scope: 'invocation', status: 'failed' })
    else options.opened = [path.join(p.root, relative, 'result.json')]
    await assert.rejects(initializeHistoricalArtifacts(p.root, inventory, options), /变化/)
    assert.ok(fs.existsSync(path.join(p.root, relative, 'result.json')))
    assert.equal(fs.existsSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')), false)
  })
}

function renewalFixture(t) {
  const p = fixture(t), source = { commit: 'a'.repeat(40), hash: 'b'.repeat(64) }
  const originalRelative = '.local/ios/releases/' + source.commit + '/0.2.0-4-personal/' + '1'.repeat(36)
  const original = path.join(p.root, originalRelative), runRelative = '.local/ios/tmp/ai-agent/ios-command-renewal'
  const run = path.join(p.root, runRelative), expires = new Date(Date.now() + 86400000).toISOString()
  p.write(originalRelative + '/App.app/main', 'original accepted binary')
  const oldHash = hashPaths(path.join(original, 'App.app'), ['.'])
  const old = { source, artifactHash: oldHash, appId: 'com.mybill.offline', teamId: 'TEAM000001',
    deviceId: 'a'.repeat(24), version: '0.2.0', buildVersion: '4', productionInput: 'c'.repeat(64), configuration: 'Release', workingTree: false }
  p.write(originalRelative + '/candidate.json', old)
  p.write(originalRelative + '/signature.json', { source, artifactHash: oldHash, status: 'passed', profileExpiresAt: expires })
  p.write(originalRelative + '/release.json', { schema: 1, artifactId: '1'.repeat(36), finalDelivery: false,
    source, artifactHash: oldHash, version: '0.2.0', build: 4, bundleId: old.appId, signing: 'personal',
    profileExpiresAt: expires, files: archiveFiles(original) })
  p.write(runRelative + '/App.app/main', 'same binary with renewed signature')
  const artifactHash = hashPaths(path.join(run, 'App.app'), ['.'])
  p.write(runRelative + '/signature-renewal.json', { kind: 'signature-maintenance', originalArtifact: original,
    originalArtifactHash: oldHash, productionInput: old.productionInput, source, appId: old.appId,
    version: old.version, build: old.buildVersion, app: path.join(run, 'App.app'), artifactHash, profileExpiresAt: expires })
  p.write(runRelative + '/maintenance-installation.json', { status: 'failed', artifactHash,
    device: old.deviceId, productionInput: old.productionInput, uninstalled: false, startedAt: new Date(Date.now() - 1000).toISOString() })
  const url = 'file:///private/var/containers/Bundle/Application/AAAAAAAA-1111-2222-3333-AAAAAAAAAAAA/App.app/'
  p.write(runRelative + '/device-install.json', { info: { outcome: 'success', commandType: 'devicectl.device.install.app',
    arguments: ['--device', old.deviceId, path.join(run, 'App.app')] }, result: { installedApplications: [{ bundleID: old.appId, installationURL: url }] } })
  p.write(runRelative + '/device-launch.log', 'first automatic launch failed; keep this exact original')
  p.write(runRelative + '/readiness-observation.json', { kind: 'signature-maintenance-readiness', status: 'opened',
    observedAt: new Date().toISOString(), preview: 'stopped; View Screen visible', process: [{ executable: url + 'App', processIdentifier: 4321 }] })
  const id = registerArtifact(p.root, runRelative, { kind: 'log', protected: true })
  finishArtifact(p.root, id, { failed: false, protected: true })
  const inspect = async (app, candidate, output) => fs.writeFileSync(output,
    JSON.stringify({ status: 'passed', artifactHash: candidate.artifactHash, source, profileExpiresAt: expires }))
  return { ...p, id, run, runRelative, original, old, artifactHash, options: { inspect, production: () => old.productionInput } }
}

test('续签收尾只归档安装包及必要原件，失败不改写，临时保护解除且重复收尾幂等', async t => {
  const p = renewalFixture(t)
  const before = fs.readFileSync(path.join(p.original, 'release.json'), 'utf8')
  const archive = await retainSignatureRenewal(p.root, p.run, p.options)
  assert.equal(verifyReleaseArchive(archive).artifactHash, p.artifactHash)
  assert.equal(verifyReleaseArchive(archive).finalDelivery, false)
  assert.equal(fs.existsSync(path.join(p.run, 'App.app')), false)
  assert.equal(fs.readFileSync(path.join(archive, 'maintenance/device-launch.log'), 'utf8'),
    'first automatic launch failed; keep this exact original')
  assert.equal(JSON.parse(fs.readFileSync(path.join(archive, 'maintenance/maintenance-installation.json'))).status, 'failed')
  assert.equal(fs.readFileSync(path.join(p.original, 'release.json'), 'utf8'), before)
  const index = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')))
  assert.equal(index.records.find(r => r.path === p.runRelative).pinned, false)
  assert.equal(await retainSignatureRenewal(p.root, p.run, p.options), archive)
  assert.ok(!planArtifactCleanup(p.root, { now: Date.now() + 30 * 86400000 }).selected.some(r => r.path.startsWith('.local/ios/releases/')))
})

for (const mutation of ['production', 'package', 'device', 'readiness', 'signature']) {
  test('续签收尾拒绝不匹配，源包和临时保护保留：' + mutation, async t => {
    const p = renewalFixture(t)
    if (mutation === 'production') p.options.production = () => 'changed'
    if (mutation === 'package') fs.appendFileSync(path.join(p.run, 'App.app/main'), 'tampered')
    if (mutation === 'device') { const f = path.join(p.run, 'maintenance-installation.json'); const v = JSON.parse(fs.readFileSync(f)); v.device = 'wrong'; fs.writeFileSync(f, JSON.stringify(v)) }
    if (mutation === 'readiness') { const f = path.join(p.run, 'readiness-observation.json'); const v = JSON.parse(fs.readFileSync(f)); v.process[0].executable = 'other'; fs.writeFileSync(f, JSON.stringify(v)) }
    if (mutation === 'signature') p.options.inspect = async () => { throw new Error('signature rejected') }
    await assert.rejects(retainSignatureRenewal(p.root, p.run, p.options))
    assert.ok(fs.existsSync(path.join(p.run, 'App.app')))
    const index = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')))
    assert.equal(index.records.find(r => r.path === p.runRelative).pinned, true)
    assert.ok(fs.existsSync(path.join(p.original, 'release.json')))
  })
}

test('续签归档 rename 后中断仍保留源包与保护，重试复用同一发布意图', async t => {
  const p = renewalFixture(t), originalRename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    originalRename(from, to)
    if (String(to).startsWith(path.join(p.root, '.local/ios/releases'))) throw new Error('controlled interruption after rename')
  })
  await assert.rejects(retainSignatureRenewal(p.root, p.run, p.options), /controlled interruption/)
  t.mock.restoreAll()
  assert.ok(fs.existsSync(path.join(p.run, 'App.app')))
  const before = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')))
  assert.equal(before.records.find(r => r.path === p.runRelative).pinned, true)
  const intent = JSON.parse(fs.readFileSync(path.join(p.run, 'renewal-closeout-intent.json')))
  const archive = await retainSignatureRenewal(p.root, p.run, p.options)
  assert.equal(archive, path.join(p.root, intent.archive))
  assert.equal(fs.existsSync(path.join(p.run, 'App.app')), false)
  assert.equal(verifyReleaseArchive(archive).artifactHash, p.artifactHash)
})

test('历史初始化附件保留原始年龄、失败和根报告，重复初始化不刷新使用时间', async t => {
  const p = fixture(t), relative = '.local/ios/tmp/ai-agent/ios-check-old'
  p.write(relative + '/result.json', { scope: 'partial', status: 'failed' })
  const bundle = p.write(relative + '/test.xcresult/Info.plist', 'failure material')
  const original = Date.now() - 40 * 86400000
  fs.utimesSync(path.dirname(bundle), original / 1000, original / 1000)
  const plan = historicalArtifactInventory(p.root, idle)
  const entry = plan.entries.find(row => row.kind === 'xcresult')
  assert.equal(entry.usedAt, Math.floor(fs.lstatSync(path.dirname(bundle)).mtimeMs))
  await initializeHistoricalArtifacts(p.root, plan, idle)
  const indexFile = path.join(p.root, '.local/ios/maintenance/artifacts.json')
  const before = JSON.parse(fs.readFileSync(indexFile)).records.find(row => row.kind === 'xcresult')
  await initializeHistoricalArtifacts(p.root, plan, idle)
  const after = JSON.parse(fs.readFileSync(indexFile)).records.find(row => row.kind === 'xcresult')
  assert.equal(after.usedAt, before.usedAt)
  assert.equal(after.failed, true)
  assert.ok(fs.existsSync(bundle), '未修复失败不会因初始化或超过天数被删除')
})


test('历史 CI 初始化同时绑定计划和实际终态，盘点后同状态内容变化仍拒绝', async t => {
  const p = fixture(t), relative = '.local/ios/tmp/ai-agent/ios-ci-legacy'
  p.write(relative + '/ci-plan.json', { schema: 1, id: 'a'.repeat(64), suites: [] })
  p.write(relative + '/ci-result.json', { status: 'passed', plan: 'a'.repeat(64) })
  const inventory = historicalArtifactInventory(p.root, idle)
  assert.equal(inventory.entries.length, 1)
  p.write(relative + '/ci-result.json', { status: 'passed', plan: 'a'.repeat(64), altered: true })
  await assert.rejects(initializeHistoricalArtifacts(p.root, inventory, idle), /变化/)
  assert.equal(fs.existsSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')), false)
})


test('续签收尾解除临时 pin 仍保留原生产失败和完成状态', async t => {
  const p = renewalFixture(t)
  finishArtifact(p.root, p.id, { failed: true, protected: true })
  await retainSignatureRenewal(p.root, p.run, p.options)
  const index = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')))
  const row = index.records.find(record => record.id === p.id)
  assert.equal(row.pinned, false)
  assert.equal(row.failed, true)
  assert.equal(row.completed, true)
  assert.equal(row.state, 'ready')
  assert.ok(!planArtifactCleanup(p.root, { now: Date.now() + 40 * 86400000 }).selected.some(record => record.id === p.id))
})

// These scenarios exercise actual on-disk archives and the shared maintenance entry,
// with signing itself substituted; no device installation is performed.
async function renewalPair(t) {
  const p = renewalFixture(t)
  const first = await retainSignatureRenewal(p.root, p.run, p.options)
  const next = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-second')
  fs.mkdirSync(next)
  fs.cpSync(path.join(first, 'maintenance'), next, { recursive: true })
  fs.cpSync(path.join(first, 'App.app'), path.join(next, 'App.app'), { recursive: true })
  fs.appendFileSync(path.join(next, 'App.app/main'), 'new signing bytes')
  const artifactHash = hashPaths(path.join(next, 'App.app'), ['.'])
  const renewalFile = path.join(next, 'signature-renewal.json'), renewal = JSON.parse(fs.readFileSync(renewalFile))
  Object.assign(renewal, { app: path.join(next, 'App.app'), artifactHash })
  fs.writeFileSync(renewalFile, JSON.stringify(renewal))
  const installFile = path.join(next, 'maintenance-installation.json'), installation = JSON.parse(fs.readFileSync(installFile))
  Object.assign(installation, { artifactHash, startedAt: new Date(Date.now() - 500).toISOString() })
  fs.writeFileSync(installFile, JSON.stringify(installation))
  const receiptFile = path.join(next, 'device-install.json'), receipt = JSON.parse(fs.readFileSync(receiptFile))
  receipt.info.arguments[receipt.info.arguments.length - 1] = renewal.app
  fs.writeFileSync(receiptFile, JSON.stringify(receipt))
  const id = registerArtifact(p.root, path.relative(p.root, next), { kind: 'log', protected: true })
  finishArtifact(p.root, id, { failed: false, protected: true })
  const second = await retainSignatureRenewal(p.root, next, p.options)
  const now = Date.now()
  const clock = { now: now + 2 * 86400000 }
  t.mock.method(Date, 'now', () => clock.now)
  return { ...p, first, second, clock, clockNow: clock.now }
}

test('旧续签只回收已替代过期 App，原正式包、当前过期包、原始材料与关联保留，重复维护幂等', async t => {
  const p = await renewalPair(t)
  const manifest = fs.readFileSync(path.join(p.first, 'release.json'), 'utf8')
  const state = p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', '{"localFailures":{}}')
  const beforeState = fs.readFileSync(state, 'utf8')
  const plan = planArtifactCleanup(p.root)
  assert.deepEqual(plan.renewals.selected.map(row => row.archive), [path.relative(p.root, p.first)])
  const result = await applyArtifactCleanup(p.root, plan)
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.reclaimedRenewals, [path.relative(p.root, p.first)])
  assert.equal(fs.existsSync(path.join(p.first, 'App.app')), false)
  assert.ok(fs.existsSync(path.join(p.second, 'App.app/main')))
  assert.ok(fs.existsSync(path.join(p.original, 'App.app/main')))
  assert.equal(fs.readFileSync(path.join(p.first, 'release.json'), 'utf8'), manifest)
  assert.equal(fs.readFileSync(state, 'utf8'), beforeState)
  assert.throws(() => verifyReleaseArchive(p.first))
  const index = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/signature-renewals.json')))
  assert.equal(index.records[0].reclamation.state, 'reclaimed')
  assert.equal(index.records[0].reclamation.replacement, index.records[1].artifactHash)
  assert.deepEqual(planArtifactCleanup(p.root).renewals.selected, [])
  assert.deepEqual(planArtifactCleanup(p.root).renewals.warnings, [])
})

for (const reference of ['document', 'acceptance', 'delivery', 'provenance', 'unfinished']) {
  test('有效引用保护旧续签包：' + reference, async t => {
    const p = await renewalPair(t), relative = path.relative(p.root, p.first)
    if (reference === 'document') p.write('README.md', `[所需安装包](${relative}/App.app)\n`)
    if (reference === 'acceptance') p.write('.local/ios/acceptance/required.json', { archive: relative })
    if (reference === 'delivery') p.write('.local/ios/deliveries/required.json', { archive: relative })
    if (reference === 'provenance') {
      const file = path.join(p.second, 'release.json'), manifest = JSON.parse(fs.readFileSync(file))
      manifest.maintenance.original = relative
      fs.writeFileSync(file, JSON.stringify(manifest))
    }
    if (reference === 'unfinished') p.write('.local/ios/tmp/ai-agent/ios-command-pending/signature-renewal.json', { originalArtifact: relative })
    assert.deepEqual(planArtifactCleanup(p.root).renewals.selected, [])
    assert.ok(fs.existsSync(path.join(p.first, 'App.app')))
  })
}

for (const interruption of ['after-rename', 'partial-rm', 'final-index']) {
  test('续签回收中断可续作且不改原清单：' + interruption, async t => {
    const p = await renewalPair(t), plan = planArtifactCleanup(p.root), rm = fs.rmSync, rename = fs.renameSync
    if (interruption === 'after-rename') t.mock.method(fs, 'renameSync', (from, to) => {
      rename(from, to)
      if (String(to).includes('.renewal-retiring-')) throw new Error('controlled after rename')
    })
    if (interruption === 'partial-rm') t.mock.method(fs, 'rmSync', (file, options) => {
      if (String(file).includes('.renewal-retiring-')) {
        fs.unlinkSync(path.join(file, 'main'))
        throw new Error('controlled partial deletion')
      }
      return rm(file, options)
    })
    if (interruption === 'final-index') {
      const write = fs.writeFileSync
      t.mock.method(fs, 'writeFileSync', (file, value, ...args) => {
        if (String(file).includes('signature-renewals.json') && String(value).includes('"state": "reclaimed"'))
          throw new Error('controlled final index write')
        return write(file, value, ...args)
      })
    }
    const failed = await applyArtifactCleanup(p.root, plan)
    assert.ok(failed.errors.some(row => /controlled/.test(row.error)))
    t.mock.restoreAll()
    t.mock.method(Date, 'now', () => p.clockNow)
    const resumed = planArtifactCleanup(p.root)
    assert.deepEqual(resumed.renewals.warnings, [])
    const next = await applyArtifactCleanup(p.root, resumed)
    assert.deepEqual(next.errors, [])
    assert.equal(next.reclaimedRenewals.length, 1)
    assert.ok(fs.existsSync(path.join(p.second, 'App.app/main')))
    assert.ok(fs.existsSync(path.join(p.original, 'App.app/main')))
  })
}

test('续签回收前新增引用、包替换、索引损坏或未过期均保留', async t => {
  const p = await renewalPair(t), plan = planArtifactCleanup(p.root)
  p.write('.local/ios/deliveries/late.json', { archive: path.relative(p.root, p.first) })
  assert.deepEqual((await applyArtifactCleanup(p.root, plan)).reclaimedRenewals, [])
  fs.unlinkSync(path.join(p.root, '.local/ios/deliveries/late.json'))
  fs.appendFileSync(path.join(p.first, 'App.app/main'), 'unexpected change')
  assert.deepEqual(planArtifactCleanup(p.root).renewals.selected, [])
  assert.ok(planArtifactCleanup(p.root).renewals.warnings.length)
  assert.ok(fs.existsSync(path.join(p.first, 'App.app/main')))
})


test('续签失效与设备隔离：未过期和其他设备的新包不能替代当前手机包', async t => {
  const p = await renewalPair(t), beforeExpiry = p.clockNow - 1.5 * 86400000
  p.clock.now = beforeExpiry
  assert.deepEqual(planArtifactCleanup(p.root).renewals.selected, [])
  p.clock.now = p.clockNow
  const file = path.join(p.root, '.local/ios/maintenance/installed-apps.json')
  fs.unlinkSync(file) // Legacy archives without a current-device index still derive their true device separately.
  const candidateFile = path.join(p.second, 'candidate.json'), candidate = JSON.parse(fs.readFileSync(candidateFile))
  candidate.deviceId = 'b'.repeat(24)
  fs.writeFileSync(candidateFile, JSON.stringify(candidate))
  const installationFile = path.join(p.second, 'maintenance/maintenance-installation.json')
  const installation = JSON.parse(fs.readFileSync(installationFile)); installation.device = candidate.deviceId
  fs.writeFileSync(installationFile, JSON.stringify(installation))
  const receiptFile = path.join(p.second, 'maintenance/device-install.json'), receipt = JSON.parse(fs.readFileSync(receiptFile))
  receipt.info.arguments[receipt.info.arguments.indexOf('--device') + 1] = candidate.deviceId
  fs.writeFileSync(receiptFile, JSON.stringify(receipt))
  const manifestFile = path.join(p.second, 'release.json'), manifest = JSON.parse(fs.readFileSync(manifestFile))
  manifest.files = archiveFiles(p.second)
  fs.writeFileSync(manifestFile, JSON.stringify(manifest))
  const plan = planArtifactCleanup(p.root).renewals
  assert.deepEqual(plan.warnings, [])
  assert.deepEqual(plan.selected, [])
})

test('续签按实际安装时序而非索引顺序保护，旧收尾重放不回退当前包', async t => {
  const p = await renewalPair(t), file = path.join(p.root, '.local/ios/maintenance/signature-renewals.json')
  const index = JSON.parse(fs.readFileSync(file)); index.records.reverse()
  fs.writeFileSync(file, JSON.stringify(index))
  await retainSignatureRenewal(p.root, p.run, p.options)
  const plan = planArtifactCleanup(p.root).renewals
  assert.deepEqual(plan.warnings, [])
  assert.deepEqual(plan.selected.map(row => row.archive), [path.relative(p.root, p.first)])
})

test('未完成安装、损坏当前登记及冒充续签的正式包都不能成为删除依据', async t => {
  const p = await renewalPair(t), file = path.join(p.root, '.local/ios/maintenance/signature-renewals.json')
  const index = JSON.parse(fs.readFileSync(file))
  index.records.push({ ...index.records[0], archive: path.relative(p.root, p.original) })
  fs.writeFileSync(file, JSON.stringify(index))
  assert.deepEqual(planArtifactCleanup(p.root).renewals.selected, [])
  assert.ok(fs.existsSync(path.join(p.original, 'App.app/main')))
  index.records.pop(); fs.writeFileSync(file, JSON.stringify(index))
  const installedFile = path.join(p.root, '.local/ios/maintenance/installed-apps.json')
  const installed = JSON.parse(fs.readFileSync(installedFile)); installed.records[0].artifactHash = '0'.repeat(64)
  fs.writeFileSync(installedFile, JSON.stringify(installed))
  assert.ok(planArtifactCleanup(p.root).renewals.warnings.length)
  assert.deepEqual(planArtifactCleanup(p.root).renewals.selected, [])
  fs.unlinkSync(installedFile)
  fs.unlinkSync(path.join(p.second, 'maintenance/readiness-observation.json'))
  assert.deepEqual(planArtifactCleanup(p.root).renewals.selected, [])
  assert.ok(fs.existsSync(path.join(p.first, 'App.app/main')))
})

test('普通新版本成功安装也可替代旧续签，必须核验签名原件，坏原件保留旧包', async t => {
  const p = await renewalPair(t), pair = generateKeyPairSync('ed25519')
  const payload = { status: 'launched', artifactHash: 'e'.repeat(64), startedAt: p.clockNow - 1000,
    completedAt: p.clockNow, deviceHash: createHash('sha256').update(p.old.deviceId).digest('hex') }
  const relative = '.local/ios/acceptance/install-normal/installation.json'
  p.write(relative, { payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), pair.privateKey).toString('base64') })
  const file = path.join(p.root, relative)
  recordInstalledApplication(p.root, { kind: 'candidate', deviceId: p.old.deviceId, appId: p.old.appId,
    artifactHash: payload.artifactHash, startedAt: payload.startedAt, confirmedAt: payload.completedAt,
    proof: { file: relative, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }) } })
  const plan = planArtifactCleanup(p.root).renewals
  assert.deepEqual(plan.warnings, [])
  assert.equal(plan.selected.length, 2)
  fs.writeFileSync(file, '{}')
  assert.deepEqual(planArtifactCleanup(p.root).renewals.selected, [])
  assert.ok(planArtifactCleanup(p.root).renewals.warnings.length)
})

test('回收中断后未知文件不能被补偿删除，回收标记与原包仍保留', async t => {
  const p = await renewalPair(t), rm = fs.rmSync
  const mocked = t.mock.method(fs, 'rmSync', (file, options) => {
    if (String(file).includes('.renewal-retiring-')) throw new Error('controlled keep pending')
    return rm(file, options)
  })
  assert.ok((await applyArtifactCleanup(p.root, planArtifactCleanup(p.root))).errors.length)
  mocked.mock.restore()
  const tombstone = renewalReclamation(p.root, path.relative(p.root, p.first))
  const foreign = path.join(p.first, tombstone.trash, 'another-task')
  fs.writeFileSync(foreign, 'must survive')
  const retried = await applyArtifactCleanup(p.root, planArtifactCleanup(p.root))
  assert.ok(retried.errors.some(row => /未知或变化/.test(row.error)))
  assert.equal(fs.readFileSync(foreign, 'utf8'), 'must survive')
  assert.ok(fs.existsSync(path.join(p.original, 'App.app/main')))
  assert.equal(renewalReclamation(p.root, path.relative(p.root, p.first)).state, 'retiring')
})


test('旧版平铺 IPA/候选资料不误拦回收，其 JSON 有效引用仍保护续签包', async t => {
  const p = await renewalPair(t), legacy = '.local/ios/releases/' + 'f'.repeat(40) + '/0.1.0-3-development'
  p.write(legacy + '/MyBill.ipa', 'original legacy package')
  p.write(legacy + '/MyBill.ipa.sha256', 'original legacy checksum')
  p.write(legacy + '/candidate.json', { historical: true })
  const plan = planArtifactCleanup(p.root).renewals
  assert.deepEqual(plan.warnings, [])
  assert.equal(plan.selected.length, 1)
  p.write(legacy + '/candidate.json', { original: path.relative(p.root, p.first) })
  assert.deepEqual(planArtifactCleanup(p.root).renewals.selected, [])
  assert.equal(fs.readFileSync(path.join(p.root, legacy, 'MyBill.ipa'), 'utf8'), 'original legacy package')
})


test('回收续签拒绝 App 链接，原包与外部目录不受影响', async t => {
  const p = await renewalPair(t), external = path.join(p.root, 'another-task-app')
  fs.renameSync(path.join(p.first, 'App.app'), external)
  fs.symlinkSync(external, path.join(p.first, 'App.app'))
  const plan = planArtifactCleanup(p.root).renewals
  assert.deepEqual(plan.selected, [])
  assert.ok(plan.warnings.length)
  assert.ok(fs.existsSync(path.join(external, 'main')))
  assert.ok(fs.existsSync(path.join(p.original, 'App.app/main')))
})


test('预览后未完成安装登记损坏，旧续签包也停止回收', async t => {
  const p = await renewalPair(t)
  const plan = planArtifactCleanup(p.root)
  assert.equal(plan.renewals.selected.length, 1)
  p.write('.local/ios/maintenance/dev-install-invalid.json', {})
  const preview = planArtifactCleanup(p.root)
  assert.deepEqual(preview.renewals.selected, [])
  assert.ok(preview.warnings.some(w => w.includes('安装登记')))
  const result = await applyArtifactCleanup(p.root, plan)
  assert.deepEqual(result.reclaimedRenewals, [])
  assert.ok(result.errors.some(row => row.error.includes('安装登记')))
  assert.ok(fs.existsSync(path.join(p.first, 'App.app/main')))
})

test('共享续签入口拒绝遗漏引用读取器，并保护同一权威读取器中的文档与迟到引用', async t => {
  const p = await renewalPair(t), relative = path.relative(p.root, p.first)
  assert.throws(() => planRenewalCleanup(p.root), /权威引用读取器/)
  assert.throws(() => applyRenewalCleanup(p.root, { selected: [] }), /权威引用读取器/)
  p.write('README.md', `[required](${relative}/App.app)\n`)
  const references = () => { const roots = artifactProtection(p.root); return [...roots.references, ...roots.hard] }
  assert.deepEqual(planRenewalCleanup(p.root, { references }).selected, [])
  fs.unlinkSync(path.join(p.root, 'README.md'))
  const plan = planRenewalCleanup(p.root, { references })
  assert.equal(plan.selected.length, 1)
  p.write('.local/ios/deliveries/late.json', { archive: relative })
  assert.deepEqual(applyRenewalCleanup(p.root, plan, { references }).reclaimed, [])
  const invalid = planRenewalCleanup(p.root, { references: () => undefined })
  assert.deepEqual(invalid.selected, [])
  assert.ok(invalid.warnings.length)
  assert.ok(fs.existsSync(path.join(p.first, 'App.app/main')))
})

for (const change of ['hash', 'missing-time', 'reversed-time', 'missing-completion', 'reversed-completion', 'missing-proof', 'wrong-proof', 'changed-original']) {
  test('回收关联非法时各消费入口一致拒绝：' + change, async t => {
    const p = await renewalPair(t)
    assert.equal((await applyArtifactCleanup(p.root, planArtifactCleanup(p.root))).reclaimedRenewals.length, 1)
    const file = path.join(p.root, '.local/ios/maintenance/signature-renewals.json')
    const index = JSON.parse(fs.readFileSync(file)), record = index.records[0].reclamation
    if (change === 'hash') record.replacement = 'invalid'
    if (change === 'missing-time') delete record.replacementStartedAt
    if (change === 'reversed-time') record.replacementStartedAt = 1
    if (change === 'missing-completion') delete record.completedAt
    if (change === 'reversed-completion') record.completedAt = record.startedAt - 1
    if (change === 'missing-proof') delete record.replacementInstallation
    if (change === 'wrong-proof') record.replacementInstallation.artifactHash = 'f'.repeat(64)
    if (change === 'changed-original') fs.appendFileSync(path.join(p.second, 'maintenance/readiness-observation.json'), ' ')
    fs.writeFileSync(file, JSON.stringify(index))
    assert.throws(() => renewalReclamation(p.root, path.relative(p.root, p.first)))
    const plan = planArtifactCleanup(p.root).renewals
    assert.deepEqual(plan.selected, [])
    assert.ok(plan.warnings.length)
    assert.ok(fs.existsSync(path.join(p.original, 'App.app/main')))
  })
}

test('回收记录保留的替代原件在后续安装及该替代包回收后仍可核验', async t => {
  const p = await renewalPair(t)
  await applyArtifactCleanup(p.root, planArtifactCleanup(p.root))
  const first = renewalReclamation(p.root, path.relative(p.root, p.first))
  assert.equal(first.replacementInstallation.archive, path.relative(p.root, p.second))
  const pair = generateKeyPairSync('ed25519'), payload = { status: 'launched', artifactHash: 'd'.repeat(64),
    startedAt: p.clockNow - 1000, completedAt: p.clockNow, deviceHash: createHash('sha256').update(p.old.deviceId).digest('hex') }
  const relative = '.local/ios/acceptance/install-latest/installation.json'
  p.write(relative, { payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), pair.privateKey).toString('base64') })
  const file = path.join(p.root, relative)
  recordInstalledApplication(p.root, { kind: 'candidate', deviceId: p.old.deviceId, appId: p.old.appId,
    artifactHash: payload.artifactHash, startedAt: payload.startedAt, confirmedAt: payload.completedAt,
    proof: { file: relative, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }) } })
  const next = await applyArtifactCleanup(p.root, planArtifactCleanup(p.root))
  assert.deepEqual(next.errors, [])
  assert.deepEqual(next.reclaimedRenewals, [path.relative(p.root, p.second)])
  assert.equal(renewalReclamation(p.root, path.relative(p.root, p.first)).state, 'reclaimed')
  assert.equal(renewalReclamation(p.root, path.relative(p.root, p.second)).state, 'reclaimed')
})

for (const exceeded of ['elapsed', 'count']) {
  test('平铺文件扫描计入预算且超限不生成回收候选：' + exceeded, async t => {
    const p = await renewalPair(t), legacy = '.local/ios/releases/' + 'f'.repeat(40) + '/0.1.0-3-development'
    for (let i = 0; i < 8; i++) p.write(legacy + '/slow-' + i + '.json', {})
    const original = fs.readFileSync
    let reads = 0
    t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (String(file).includes('/slow-')) { reads++; if (exceeded === 'elapsed') p.clock.now += 1000 }
      return original(file, ...args)
    })
    if (exceeded === 'count') {
      const readdir = fs.readdirSync
      t.mock.method(fs, 'readdirSync', file => String(file) === path.join(p.root, legacy)
        ? Array.from({ length: 10001 }, (_, i) => 'slow-' + i + '.json') : readdir(file))
    }
    const start = p.clock.now, plan = planRenewalCleanup(p.root, { references: () => [] })
    assert.deepEqual(plan.selected, [])
    assert.ok(plan.warnings.some(message => /超限/.test(message)))
    assert.ok(reads <= 2)
    if (exceeded === 'elapsed') assert.equal(p.clock.now - start, 2000)
    assert.ok(fs.existsSync(path.join(p.first, 'App.app/main')))
  })
}


test('文档中的维护目录准备命令可执行，登记及保护仅覆盖新建目录', t => {
  const p = fixture(t), guide = fs.readFileSync('README.md', 'utf8')
  const section = guide.slice(guide.indexOf('### 续签收尾输入与操作'))
  const body = /node --input-type=module <<'JS'\n([\s\S]*?)\n   JS/.exec(section)?.[1]
  assert.ok(body)
  const source = body.split('\n').map(line => line.replace(/^   /, '')).filter(line => !line.startsWith('import ')).join('\n')
  t.mock.method(process, 'cwd', () => p.root)
  t.mock.method(console, 'log', () => {})
  new Function('fs', 'path', 'registerArtifact', 'finishArtifact', source)(fs, path, registerArtifact, finishArtifact)
  const index = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')))
  assert.equal(index.records.length, 1)
  assert.equal(index.records[0].pinned, true)
  assert.equal(index.records[0].state, 'ready')
  assert.equal(index.records[0].completed, true)
  assert.match(index.records[0].path, /^\.local\/ios\/tmp\/ai-agent\/ios-command-[A-Za-z0-9]+$/)
})
