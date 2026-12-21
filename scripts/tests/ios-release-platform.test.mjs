import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { installDevelopmentBuild, installReviewCandidate, readInstallation, recordManualAcceptance } from '../lib/ios-manual-acceptance.mjs'
import { maintainArtifacts, planArtifactCleanup } from '../lib/ios-artifacts.mjs'
import { assertBuildNotReused, verifyDevelopmentBuild, verifyReleaseArchive } from '../lib/ios-release.mjs'
import { buildRelease } from '../lib/ios-release-build.mjs'
import { fixtureGit, releaseEnvironmentFixture } from './fixtures/ios-release.mjs'

for (const scenario of [
  { name: '命令行工具默认目录自动选择完整 Xcode', selected: '/Library/Developer/CommandLineTools', expected: '/Applications/Xcode.app/Contents/Developer' },
  { name: '空显式目录按未设置处理', developerDir: '', selected: '/Library/Developer/CommandLineTools', expected: '/Applications/Xcode.app/Contents/Developer' },
  { name: '显式自定义 Xcode 优先', developerDir: '/controlled/Custom Xcode.app/Contents/Developer', expected: '/controlled/Custom Xcode.app/Contents/Developer' },
  { name: '已有完整 Xcode 选择保持', selected: '/controlled/Selected Xcode.app/Contents/Developer' }
]) {
  test(`release 环境：${scenario.name}，预检与实际阶段一致且不污染进程环境`, async t => {
    const p = releaseEnvironmentFixture(t, scenario)
    const directory = await buildRelease(p.root, { team: 'EXAMPLE123', device: '00008120-0000000000000000', signing: 'personal' }, p)
    assert.equal(verifyReleaseArchive(directory).stage, 'candidate')
    assert.deepEqual(p.commands.map(call => call.program), ['npm', 'xcodebuild', process.execPath, process.execPath])
    for (const call of [...p.reads.filter(call => ['xcodebuild', 'xcrun'].includes(call.program)), ...p.commands])
      assert.equal(call.developerDir, scenario.expected, `${call.program} 使用与预检相同的环境`)
    assert.equal(p.reads.some(call => call.program === 'xcode-select'), !scenario.developerDir)
    assert.equal(process.env.DEVELOPER_DIR, scenario.developerDir)
  })
}

for (const scenario of [
  { name: '自动选择后归档失败', selected: '/Library/Developer/CommandLineTools', failArchive: true, expected: /controlled archive failure/, count: 2 },
  { name: '缺少完整 Xcode 时预检失败', selected: '/Library/Developer/CommandLineTools', applicationExists: false, expected: /requires Xcode/, count: 0 }
]) {
  test(`release 环境：${scenario.name}保留失败且不污染进程环境`, async t => {
    const p = releaseEnvironmentFixture(t, scenario)
    await assert.rejects(buildRelease(p.root, { team: 'EXAMPLE123', device: '00008120-0000000000000000', signing: 'personal' }, p), error => {
      assert.match(error.cause.message, scenario.expected)
      return true
    })
    assert.equal(p.commands.length, scenario.count)
    assert.equal(process.env.DEVELOPER_DIR, undefined)
    const base = path.join(p.root, '.local/ios/candidates', fixtureGit(p.root, 'rev-parse', 'HEAD'), '0.2.0-4-personal')
    const [name] = fs.readdirSync(base)
    assert.ok(name.startsWith('.pending-'))
    assert.equal(JSON.parse(fs.readFileSync(path.join(base, name, 'failed.json'), 'utf8')).status, 'failed')
  })
}

const worktree = { stage: 'worktree', team: 'EXAMPLE123', device: '00008120-0000000000000000', signing: 'personal' }

test('开发包使用未提交输入，不递增或占用版本，正式候选仍要求干净提交并检查占号', async t => {
  const p = releaseEnvironmentFixture(t, { selected: '/Library/Developer/CommandLineTools' })
  const config = path.join(p.root, 'config/ios-release.json')
  const version = fs.readFileSync(config, 'utf8')
  const extra = path.join(p.root, 'app/unsaved.ts')
  fs.writeFileSync(extra, 'export const value = 1')
  const status = () => fixtureGit(p.root, 'status', '--porcelain')
  const before = status()
  const release = { ...worktree, stage: 'candidate' }
  await assert.rejects(buildRelease(p.root, release, p), /未提交/)
  const directory = await buildRelease(p.root, worktree, p)
  const first = verifyDevelopmentBuild(directory)
  assert.equal(first.stage, 'worktree')
  assert.equal(first.productionInput, undefined)
  assert.equal(p.commands[2].args.at(-1), '--worktree')
  assert.equal(status(), before)
  assertBuildNotReused(p.root, first, { commit: 'b'.repeat(40) })
  assert.throws(() => verifyReleaseArchive(directory), /不可混用/)
  await assert.rejects(installReviewCandidate(p.root, directory), /不可混用/)
  assert.throws(() => recordManualAcceptance(p.root, directory), /不可混用/)
  fs.writeFileSync(extra, 'export const value = 2')
  fixtureGit(p.root, 'add', 'app/unsaved.ts')
  const second = verifyDevelopmentBuild(await buildRelease(p.root, worktree, p))
  assert.notEqual(first.source.hash, second.source.hash)
  assert.equal(first.source.commit, second.source.commit)
  assert.equal(fs.readFileSync(config, 'utf8'), version)
  fixtureGit(p.root, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  const candidate = await buildRelease(p.root, release, p)
  assert.throws(() => verifyDevelopmentBuild(candidate), /不可混用/)
  assert.throws(() => assertBuildNotReused(p.root, first, first.source), /占用/)
  assert.equal(verifyDevelopmentBuild(await buildRelease(p.root, worktree, p)).build, first.build)
})

test('开发包在构建过程中发生源码变化则拒绝继续', async t => {
  const p = releaseEnvironmentFixture(t, { selected: '/Library/Developer/CommandLineTools' })
  await assert.rejects(buildRelease(p.root, worktree, { ...p, command: async (...args) => {
    await p.command(...args)
    if (args[1] === 'xcodebuild') fs.writeFileSync(path.join(p.root, 'app/changed.ts'), 'changed')
  } }), error => /源码发生变化/.test(error.cause.message))
})

test('开发安装签发独立回执，保护当前和未完成安装的包，不触碰验收记录', async t => {
  const p = releaseEnvironmentFixture(t, { selected: '/Library/Developer/CommandLineTools' })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const signer = { keyId: 'local', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }
  const directory = await buildRelease(p.root, worktree, p)
  const calls = []
  const command = async (_root, program, args) => {
    assert.equal(program, 'xcrun')
    assert.ok(args.includes(worktree.device))
    calls.push(args.slice(3, 6))
    fs.writeFileSync(args[2], JSON.stringify({ info: { outcome: 'success' } }))
  }
  const file = await installDevelopmentBuild(p.root, directory, signer, privateKey, command)
  assert.equal(readInstallation(file, { local: signer.publicKey }).status, 'development-launched')
  assert.deepEqual(calls, [['device', 'install', 'app'], ['device', 'process', 'launch']])
  const installed = path.join(p.root, '.local/ios/maintenance/installed-apps.json')
  const original = fs.readFileSync(installed, 'utf8')
  assert.equal(JSON.parse(original).records[0].kind, 'worktree')
  const next = await buildRelease(p.root, worktree, { ...p, command: async (...args) => {
    await p.command(...args)
    if (args[1] === 'xcodebuild') {
      const archive = args[2][args[2].indexOf('-archivePath') + 1]
      fs.appendFileSync(path.join(archive, 'Products/Applications/App.app/App'), 'second')
    }
  } })
  await assert.rejects(installDevelopmentBuild(p.root, next, signer, privateKey, async (...args) => {
    if (args[2].includes('launch')) throw new Error('locked')
    await command(...args)
  }), /locked/)
  assert.equal(fs.readFileSync(installed, 'utf8'), original)
  assert.equal(fs.existsSync(path.join(p.root, '.local/ios/acceptance')), false)
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 15 * 1024 ** 3, bsize: 1 }))
  const plan = planArtifactCleanup(p.root, { now: Date.now() + 30 * 86400000 })
  assert.equal(plan.pressure, true)
  for (const [target, reason] of [[directory, 'installation-record'], [next, 'pending-installation']]) {
    const row = plan.rows.find(row => row.path === path.relative(p.root, target))
    assert.equal(row.protected, true)
    assert.ok(row.protectionReasons.includes(reason))
    assert.equal(row.eligibleUnderPressure, false)
    assert.ok(!plan.selected.includes(row))
  }
  const lock = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command.lock')
  fs.mkdirSync(lock, { recursive: true })
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid }))
  const result = await maintainArtifacts(p.root, { force: true })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.deleted, [])
  for (const target of [directory, next]) verifyDevelopmentBuild(target)
  assert.equal(fs.readFileSync(installed, 'utf8'), original)

  // 保留匹配的签名回执，只破坏当前安装的路径映射。
  for (const build of [undefined, '', '../invalid', path.relative(p.root, next)]) {
    const broken = JSON.parse(original)
    broken.records[0].build = build
    fs.writeFileSync(installed, JSON.stringify(broken))
    const preview = planArtifactCleanup(p.root)
    const current = preview.rows.find(row => row.path === path.relative(p.root, directory))
    assert.ok(current.protectionReasons.includes('installation-uncertain'))
    assert.equal(current.eligibleUnderPressure, false)
    const cleanup = await maintainArtifacts(p.root)
    assert.ok(cleanup.warnings.some(w => w.includes('安装登记')))
    assert.deepEqual(cleanup.deleted, [])
    assert.equal(verifyDevelopmentBuild(directory).artifactHash, broken.records[0].artifactHash)
  }
  for (const data of ['{', '{"schema":1,"records":[]}', undefined]) {
    if (data) fs.writeFileSync(installed, data)
    else fs.unlinkSync(installed)
    const preview = planArtifactCleanup(p.root)
    assert.deepEqual(preview.selected, [])
    assert.ok(preview.warnings.some(w => w.includes('安装登记')))
  }
  fs.writeFileSync(installed, original)
  assert.deepEqual(planArtifactCleanup(p.root).warnings, [])
})
