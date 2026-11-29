import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { synchronizeVersion, assertReleasePullRequest, verifyReleaseArchive, archiveFiles } from '../lib/ios-release.mjs'
import { assertBuildNotReused, assertSigningTeam } from '../lib/ios-release-build.mjs'
import { hashPaths } from '../lib/ios-debug.mjs'

test('release：单一版本源、不可复用已交付构建号，冻结迁移和算法', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mybill-release-'))
  const baseline = JSON.parse(fs.readFileSync('config/ios-release-baseline.json', 'utf8'))
  try {
    for (const file of ['config/ios-release.json', 'config/ios-release-baseline.json', 'app/package.json', 'app/package-lock.json', 'app/ios/App/App.xcodeproj/project.pbxproj', ...Object.keys(baseline.files), ...baseline.frozenSections.map(section => section.file)]) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.copyFileSync(file, path.join(root, file))
    }
    assert.equal(synchronizeVersion(root).build, 4)
    const configFile = path.join(root, 'config/ios-release.json'), config = JSON.parse(fs.readFileSync(configFile))
    fs.writeFileSync(configFile, JSON.stringify({ ...config, build: 3 }))
    assert.throws(() => synchronizeVersion(root), /构建号已交付/)
    fs.writeFileSync(configFile, JSON.stringify({ ...config, version: '0.2.1', build: 5 }))
    assert.throws(() => synchronizeVersion(root), /版本漂移/)
    synchronizeVersion(root, true)
    assert.equal(synchronizeVersion(root).build, 5)
    fs.appendFileSync(path.join(root, Object.keys(baseline.files)[0]), '\n-- changed')
    assert.throws(() => synchronizeVersion(root), /不可修改/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('release：双门禁拒绝失败、取消、跳过、缺失和错误源码，不消费旧 PR 成功', () => {
  const commit = 'a'.repeat(40)
  const pr = { state: 'OPEN', baseRefName: 'codex/offline-ios-app', headRefOid: commit, statusCheckRollup: ['CI common result', 'Local evidence result'].map(name => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS' })) }
  assert.equal(assertReleasePullRequest(pr, commit).length, 2)
  assert.throws(() => assertReleasePullRequest({ ...pr, state: 'CLOSED' }, commit), /不匹配/)
  assert.throws(() => assertReleasePullRequest({ ...pr, baseRefName: 'temporary' }, commit), /不匹配/)
  for (const conclusion of ['FAILURE', 'CANCELLED', 'SKIPPED', 'TIMED_OUT', 'NEUTRAL']) {
    const changed = structuredClone(pr)
    changed.statusCheckRollup[1].conclusion = conclusion
    assert.throws(() => assertReleasePullRequest(changed, commit), /双门禁/)
  }
  assert.throws(() => assertReleasePullRequest({ ...pr, statusCheckRollup: pr.statusCheckRollup.slice(0, 1) }, commit), /双门禁/)
  assert.throws(() => assertReleasePullRequest({ ...pr, statusCheckRollup: [...pr.statusCheckRollup, pr.statusCheckRollup[0]] }, commit), /双门禁/)
  assert.throws(() => assertReleasePullRequest(pr, 'b'.repeat(40)), /源码不匹配/)
  assert.equal(assertReleasePullRequest({ ...pr, state: 'MERGED', mergeCommit: { oid: 'b'.repeat(40) } }, 'b'.repeat(40)).length, 2)
})

test('release：消费真实 CheckRun 与 StatusContext，任何负终态、未知或重复来源均拒绝', () => {
  const commit = 'a'.repeat(40)
  const common = { __typename: 'CheckRun', name: 'CI common result', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'common-url' }
  const local = { __typename: 'StatusContext', context: 'Local evidence result', state: 'SUCCESS', targetUrl: 'local-url' }
  const pr = { state: 'OPEN', baseRefName: 'codex/offline-ios-app', headRefOid: commit, statusCheckRollup: [common, local] }
  assert.deepEqual(assertReleasePullRequest(pr, commit).map(row => row.url), ['common-url', 'local-url'])
  for (const state of ['PENDING', 'EXPECTED', 'ERROR', 'FAILURE', 'CANCELLED', 'SKIPPED', 'UNKNOWN']) {
    assert.throws(() => assertReleasePullRequest({ ...pr, statusCheckRollup: [common, { ...local, state }] }, commit), /双门禁/)
  }
  for (const statusCheckRollup of [
    [common],
    [common, local, { name: local.context, status: 'COMPLETED', conclusion: 'SUCCESS' }],
    [common, { ...local, __typename: 'Unknown' }],
    [common, { ...local, state: undefined, status: 'COMPLETED', conclusion: 'SUCCESS' }],
    [{ ...common, status: 'IN_PROGRESS' }, local],
  ]) {
    assert.throws(() => assertReleasePullRequest({ ...pr, statusCheckRollup }, commit), /双门禁/)
  }
})

test('release：私有归档逐文件核验且拒绝路径逃逸，同 build 不能绑定不同源码', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mybill-archive-')))
  try {
    fs.mkdirSync(path.join(root, 'App.app'))
    fs.writeFileSync(path.join(root, 'App.app/main'), 'signed-placeholder', { mode: 0o755 })
    const source = { commit: 'a'.repeat(40), hash: 'b'.repeat(64) }, artifactHash = hashPaths(path.join(root, 'App.app'), ['.']), profileExpiresAt = '2026-11-30T00:00:00Z'
    const candidate = { source, version: '0.2.0', buildVersion: '4', appId: 'com.mybill.offline', artifactHash }
    fs.writeFileSync(path.join(root, 'candidate.json'), JSON.stringify(candidate))
    fs.writeFileSync(path.join(root, 'signature.json'), JSON.stringify({ source, artifactHash, status: 'passed', profileExpiresAt }))
    const manifest = {
      schema: 1, artifactId: 'unique-artifact', finalDelivery: false, source, artifactHash, profileExpiresAt, version: '0.2.0', build: 4, bundleId: 'com.mybill.offline',
      files: archiveFiles(root)
    }
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify(manifest))
    assert.equal(verifyReleaseArchive(root).artifactId, 'unique-artifact')
    fs.renameSync(path.join(root, 'App.app/main'), path.join(root, 'App.app/moved'))
    assert.throws(() => verifyReleaseArchive(root), /文件集合/)
    fs.renameSync(path.join(root, 'App.app/moved'), path.join(root, 'App.app/main'))
    fs.renameSync(path.join(root, 'App.app'), path.join(root, 'Saved.app'))
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify({ ...manifest, files: archiveFiles(root) }))
    assert.throws(() => verifyReleaseArchive(root), /App 制品摘要/)
    fs.renameSync(path.join(root, 'Saved.app'), path.join(root, 'App.app'))
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify(manifest))
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify({ ...manifest, profileExpiresAt: '2030-01-01T00:00:00Z' }))
    assert.throws(() => verifyReleaseArchive(root), /不一致/)
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify(manifest))
    fs.writeFileSync(path.join(root, 'App.app/extra'), 'unexpected')
    assert.throws(() => verifyReleaseArchive(root), /文件集合/)
    fs.rmSync(path.join(root, 'App.app/extra'))
    fs.chmodSync(path.join(root, 'App.app/main'), 0o644)
    assert.throws(() => verifyReleaseArchive(root), /权限/)
    fs.chmodSync(path.join(root, 'App.app/main'), 0o755)
    fs.symlinkSync('main', path.join(root, 'App.app/link'))
    assert.throws(() => verifyReleaseArchive(root), /链接/)
    fs.rmSync(path.join(root, 'App.app/link'))
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify({ ...manifest, files: [...manifest.files, manifest.files[0]] }))
    assert.throws(() => verifyReleaseArchive(root), /重复/)
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify(manifest))
    fs.appendFileSync(path.join(root, 'App.app/main'), 'drift')
    assert.throws(() => verifyReleaseArchive(root), /摘要不符/)
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify({ ...manifest, files: archiveFiles(root) }))
    assert.throws(() => verifyReleaseArchive(root), /App 制品摘要/)
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify({ ...manifest, files: [{ path: '../outside' }] }))
    assert.throws(() => verifyReleaseArchive(root), /路径无效/)
    const sha = 'a'.repeat(40)
    fs.mkdirSync(path.join(root, '.local/ios/releases', sha, '0.2.0-4-personal', 'artifact'), { recursive: true })
    assert.doesNotThrow(() => assertBuildNotReused(root, { version: '0.2.0', build: 4 }, { commit: sha }))
    assert.throws(() => assertBuildNotReused(root, { version: '0.2.0', build: 4 }, { commit: 'b'.repeat(40) }), /构建号/)
    assert.throws(() => assertBuildNotReused(root, { version: '0.1.9', build: 3 }, { commit: sha }), /构建号/)
    assert.doesNotThrow(() => assertBuildNotReused(root, { version: '0.2.1', build: 5 }, { commit: 'b'.repeat(40) }))
    fs.writeFileSync(path.join(root, '.local/ios/releases', sha, '0.2.0-4-personal', 'artifact/candidate.json'), JSON.stringify({ ...candidate, teamId: 'TEAMONE123' }))
    assert.doesNotThrow(() => assertSigningTeam(root, 'TEAMONE123'))
    assert.throws(() => assertSigningTeam(root, 'TEAMTWO456'), /Team/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('release：恢复共享入口命中外部及两种内部恢复，纯出包实现不启动设备', async () => {
  const { registry, selectSuites } = await import('../lib/ios-ci-plan.mjs')
  const root = new URL('../../', import.meta.url).pathname, r = registry(root)
  const names = file => selectSuites(r, 'change', [file]).map(suite => suite.name)
  for (const file of ['app/src/components/LedgerRecoveryDialog.vue', 'app/src/platform/recoveryState.ts']) {
    const selected = names(file)
    for (const name of ['ui-data-management', 'ui-recovery-snapshot', 'ui-recovery-startup']) assert.ok(selected.includes(name), file + ' ' + name)
  }
  const tools = names('scripts/lib/ios-release-build.mjs')
  assert.ok(tools.includes('scripts'))
  assert.ok(tools.every(name => !name.startsWith('ui-') && !['touch', 'native-build', 'native-sqlite', 'recovery', 'simulator-boot'].includes(name)))
  assert.ok(r.supersedes.touch.includes('ui-recovery-snapshot') && r.supersedes.touch.includes('ui-recovery-startup'))
})

test('release：恢复专项覆盖共享弹层及自身 Swift 入口，局部修改只选受影响用例', async () => {
  const { registry, selectSuites } = await import('../lib/ios-ci-plan.mjs')
  const { relevantChange } = await import('../lib/ios-measurement-scope.mjs')
  const root = new URL('../../', import.meta.url).pathname
  const r = registry(root)
  for (const file of ['app/src/components/AppDrawer.vue', 'app/src/components/AppDialog.vue',
    'app/src/components/AppOverlayContent.vue', 'app/src/composables/useDialogController.ts',
    'app/src/styles/components.css', 'app/ios/App/UITests/DictionaryTouchTests.swift']) {
    const suites = selectSuites(r, 'change', [file]).map(suite => suite.name)
    for (const name of ['ui-recovery-snapshot', 'ui-recovery-startup']) assert.ok(suites.includes(name), file + '/' + name)
  }
  const file = 'app/ios/App/UITests/DictionaryTouchTests.swift'
  const before = fs.readFileSync(path.join(root, file), 'utf8')
  const after = before.replace('func test54InternalSnapshotRecovery() {', 'func test54InternalSnapshotRecovery() { /* changed */')
  assert.notEqual(after, before)
  const changes = new Map([[file, { before, after }]])
  const selected = selectSuites(r, 'change', [file], { changes, root }).map(suite => suite.name)
  assert.ok(selected.includes('ui-recovery-snapshot'))
  assert.ok(!selected.includes('ui-recovery-startup'))
  assert.ok(!selectSuites(r, 'change', ['app/src/components/LedgerRecoveryDialog.spec.ts']).some(suite => suite.kind === 'ui'))
  assert.ok(relevantChange({ kind: 'ui', case: 'DictionaryUITests/DictionaryTouchTests/testFutureRecovery' }, file, changes))
})
