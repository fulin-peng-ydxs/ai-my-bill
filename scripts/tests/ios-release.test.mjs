import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { synchronizeVersion, prepareRelease, assertBuildNotReused as sharedBuildGuard,
  assertReleasePullRequest, verifyReleaseArchive, archiveFiles } from '../lib/ios-release.mjs'
import { assertBuildNotReused, assertSigningTeam, buildRelease } from '../lib/ios-release-build.mjs'
import { hashPaths } from '../lib/ios-debug.mjs'

function versionFixture(t, { cli = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mybill-release-version-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const baseline = JSON.parse(fs.readFileSync('config/ios-release-baseline.json', 'utf8'))
  for (const file of ['config/ios-release.json', 'config/ios-release-baseline.json', 'app/package.json',
    'app/package-lock.json', 'app/ios/App/App.xcodeproj/project.pbxproj', ...Object.keys(baseline.files),
    ...baseline.frozenSections.map(section => section.file)]) {
    const target = path.join(root, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(file, target)
  }
  // 发布协议验证固定的历史起点，不继承工作仓库当前发布轮的 preparation。
  const configFile = path.join(root, 'config/ios-release.json')
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'))
  delete config.preparation
  fs.writeFileSync(configFile, JSON.stringify({ ...config, version: '0.2.0', build: 4 }))
  synchronizeVersion(root, true)
  if (cli) fs.cpSync('scripts', path.join(root, 'scripts'), { recursive: true })
  return root
}

const versionPaths = ['config/ios-release.json', 'app/package.json', 'app/package-lock.json',
  'app/ios/App/App.xcodeproj/project.pbxproj']

function fixtureGit(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function commitVersions(root) {
  fixtureGit(root, 'add', ...versionPaths)
  fixtureGit(root, '-c', 'user.name=Release Test', '-c', 'user.email=release@example.invalid',
    'commit', '--quiet', '-m', 'fixture version')
  return fixtureGit(root, 'rev-parse', 'HEAD')
}

function releaseEnvironmentFixture(t, { developerDir, selected, applicationExists = true, failArchive = false }) {
  const root = versionFixture(t)
  fs.copyFileSync('config/ios-artifacts.json', path.join(root, 'config/ios-artifacts.json'))
  fs.writeFileSync(path.join(root, '.gitignore'), '.local/\n')
  fixtureGit(root, 'init', '--quiet', '--initial-branch=release-base')
  fixtureGit(root, 'add', '.')
  commitVersions(root)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  const originalDeveloperDir = process.env.DEVELOPER_DIR
  const originalPath = process.env.PATH
  // macOS 的 /usr/bin/git 也经 xcrun 分派；合成 Xcode 路径只用于被测命令，不传给夹具 Git。
  const gitBinary = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const bin = path.join(root, '.local/test-tools')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nunset DEVELOPER_DIR\nexec '${gitBinary.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o755 })
  process.env.PATH = bin + path.delimiter + originalPath
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  if (developerDir === undefined) delete process.env.DEVELOPER_DIR
  else process.env.DEVELOPER_DIR = developerDir
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    if (originalDeveloperDir === undefined) delete process.env.DEVELOPER_DIR
    else process.env.DEVELOPER_DIR = originalDeveloperDir
    process.env.PATH = originalPath
  })
  const exists = fs.existsSync, statfs = fs.statfsSync
  t.mock.method(fs, 'existsSync', file => file === '/Applications/Xcode.app' ? applicationExists : exists(file))
  // 工具协议夹具不依赖测试机器的磁盘余量，也不读写其真实 Xcode、签名或制品。
  t.mock.method(fs, 'statfsSync', file => file === root ? { bavail: 1024 ** 3, bsize: 4096 } : statfs(file))
  const reads = [], commands = []
  const readCommand = (program, args, env = process.env) => {
    reads.push({ program, args, developerDir: env.DEVELOPER_DIR })
    if (program === 'git') return fixtureGit(root, ...args)
    if (program === 'xcode-select') {
      assert.deepEqual(args, ['-p'])
      return selected
    }
    if (program === 'xcodebuild') {
      assert.deepEqual(args, ['-version'])
      if (!env.DEVELOPER_DIR && selected === '/Library/Developer/CommandLineTools') throw new Error('xcodebuild requires Xcode')
      return 'Xcode 27.0\nBuild version controlled'
    }
    assert.equal(program, 'xcrun')
    assert.deepEqual(args, ['--sdk', 'iphoneos', '--show-sdk-version'])
    return '27.0'
  }
  const command = async (_root, program, args, log, _budget, { env }) => {
    commands.push({ program, args, developerDir: env.DEVELOPER_DIR })
    fs.writeFileSync(log, 'controlled external command\n')
    if (program === 'npm') {
      assert.deepEqual(args, ['--prefix', 'app', 'run', 'native:sync'])
    } else if (program === 'xcodebuild') {
      assert.equal(args[0], 'archive')
      if (failArchive) throw new Error('controlled archive failure')
      const app = path.join(args[args.indexOf('-archivePath') + 1], 'Products/Applications/App.app')
      fs.mkdirSync(app, { recursive: true })
      fs.writeFileSync(path.join(app, 'App'), 'synthetic app, not signed or installable')
    } else {
      assert.equal(program, process.execPath)
      if (args[0] === 'scripts/ios-signing-check.mjs') {
        const candidate = JSON.parse(fs.readFileSync(args[2], 'utf8'))
        fs.writeFileSync(args[3], JSON.stringify({ source: candidate.source, artifactHash: candidate.artifactHash,
          status: 'passed', profileExpiresAt: '2030-01-01T00:00:00Z' }))
      } else assert.equal(args[0], 'scripts/verify-ios-resources.mjs')
    }
  }
  return { root, reads, commands, readCommand, command }
}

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

test('release：历史版本夹具不继承当前发布轮且同步全部版本消费方', t => {
  const original = versionPaths.map(file => fs.readFileSync(file, 'utf8'))
  const root = versionFixture(t)
  const config = synchronizeVersion(root)
  assert.equal(config.version, '0.2.0')
  assert.equal(config.build, 4)
  assert.equal(config.preparation, undefined)
  for (const file of ['app/package.json', 'app/package-lock.json']) {
    const value = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
    assert.equal(value.version, config.version)
    if (value.packages) assert.equal(value.packages[''].version, config.version)
  }
  assert.deepEqual(versionPaths.map(file => fs.readFileSync(file, 'utf8')), original)
})

test('release：无 preparation 的旧版可同步已有同源版本，新分配不接管同源占号', t => {
  const root = versionFixture(t)
  fixtureGit(root, 'init', '--quiet', '--initial-branch=release-base')
  const sha = commitVersions(root)
  const base = path.join(root, '.local/ios/candidates', sha)
  fs.mkdirSync(path.join(base, '0.2.0-4-personal'), { recursive: true })
  assert.equal(synchronizeVersion(root, true).build, 4)
  const occupied = path.join(base, '0.2.1-5-personal')
  fs.mkdirSync(occupied)
  const before = versionPaths.map(file => fs.readFileSync(path.join(root, file), 'utf8'))
  assert.throws(() => prepareRelease(root, { type: 'patch' }), /构建号/)
  assert.deepEqual(versionPaths.map(file => fs.readFileSync(path.join(root, file), 'utf8')), before)
  fs.rmSync(occupied, { recursive: true })
  assert.equal(prepareRelease(root, { type: 'patch' }).build, 5)
})

for (const kind of ['candidates', 'releases']) {
  test(`release：跨分支 ${kind} 占号在版本写入前拒绝，冲突后全部配置及旧制品不变`, t => {
    const root = versionFixture(t)
    fixtureGit(root, 'init', '--quiet', '--initial-branch=release-base')
    commitVersions(root)
    fixtureGit(root, 'switch', '--quiet', '-c', 'other-release')
    const occupied = prepareRelease(root, { type: 'patch' })
    const sha = commitVersions(root)
    const directory = path.join(root, '.local/ios', kind, sha, '0.2.1-5-personal')
    fs.mkdirSync(directory, { recursive: true })
    fs.writeFileSync(path.join(directory, 'App.bin'), 'immutable occupied build')
    fixtureGit(root, 'switch', '--quiet', 'release-base')
    const before = versionPaths.map(file => fs.readFileSync(path.join(root, file), 'utf8'))
    for (const options of [{ type: 'patch' }, { type: 'patch', from: '0.2.0/4' }]) {
      assert.throws(() => prepareRelease(root, options), /构建号/)
      assert.deepEqual(versionPaths.map(file => fs.readFileSync(path.join(root, file), 'utf8')), before)
    }
    assert.throws(() => synchronizeVersion(root, true), /构建号/)
    assert.deepEqual(versionPaths.map(file => fs.readFileSync(path.join(root, file), 'utf8')), before)
    assert.equal(fs.readFileSync(path.join(directory, 'App.bin'), 'utf8'), 'immutable occupied build')
    assert.throws(() => assertBuildNotReused(root, occupied, {
      commit: fixtureGit(root, 'rev-parse', 'HEAD'),
    }), /构建号/)
  })

  test(`release：${kind} 同轮同版本同源码可重试，其他源码、版本及更高 build 仍拒绝`, t => {
    const root = versionFixture(t)
    const prepared = prepareRelease(root, { type: 'patch' })
    fixtureGit(root, 'init', '--quiet', '--initial-branch=release-base')
    const sha = commitVersions(root)
    const base = path.join(root, '.local/ios', kind, sha)
    fs.mkdirSync(path.join(base, '0.2.1-5-personal'), { recursive: true })
    assert.deepEqual(prepareRelease(root, { type: 'patch' }), prepared)
    assert.deepEqual(prepareRelease(root, { type: 'patch', from: '0.2.0/4' }), prepared)
    assert.deepEqual(synchronizeVersion(root, true), prepared)
    const before = versionPaths.map(file => fs.readFileSync(path.join(root, file), 'utf8'))
    const otherKind = kind === 'candidates' ? 'releases' : 'candidates'
    for (const directory of [
      path.join(root, '.local/ios', otherKind, 'b'.repeat(40), '0.2.1-5-personal'),
      path.join(base, '0.3.0-5-personal'),
      path.join(base, '0.3.0-6-personal'),
    ]) {
      fs.mkdirSync(directory, { recursive: true })
      assert.throws(() => prepareRelease(root, { type: 'patch' }), /构建号/)
      assert.throws(() => synchronizeVersion(root, true), /构建号/)
      assert.deepEqual(versionPaths.map(file => fs.readFileSync(path.join(root, file), 'utf8')), before)
      fs.rmSync(directory, { recursive: true })
    }
    assert.equal(prepareRelease(root, { type: 'minor', from: '0.2.1/5' }).build, 6)
  })
}

test('release：修复和功能更新自动计算，重放与普通同步不递增，下一轮显式匹配基准', t => {
  const root = versionFixture(t)
  const before = synchronizeVersion(root)
  const patch = prepareRelease(root, { type: 'patch' })
  assert.equal(patch.version, '0.2.1')
  assert.equal(patch.build, 5)
  assert.equal(patch.schemaVersion, before.schemaVersion)
  assert.equal(patch.backupFormatVersion, before.backupFormatVersion)
  assert.deepEqual(synchronizeVersion(root), patch)
  assert.deepEqual(synchronizeVersion(root, true), patch)
  assert.deepEqual(prepareRelease(root, { type: 'patch' }), patch)
  assert.deepEqual(prepareRelease(root, { type: 'patch', from: '0.2.0/4' }), patch)
  assert.throws(() => prepareRelease(root, { type: 'minor' }), /本轮已选择/)
  const minor = prepareRelease(root, { type: 'minor', from: '0.2.1/5' })
  assert.equal(minor.version, '0.3.0')
  assert.equal(minor.build, 6)
  assert.deepEqual(prepareRelease(root, { type: 'minor', from: '0.2.1/5' }), minor)
  assert.throws(() => prepareRelease(root, { type: 'patch', from: '0.2.0/4' }), /过时命令/)
  for (const file of ['app/package.json', 'app/package-lock.json']) {
    const value = JSON.parse(fs.readFileSync(path.join(root, file)))
    assert.equal(value.version, minor.version)
    if (value.packages) assert.equal(value.packages[''].version, minor.version)
  }
  const project = fs.readFileSync(path.join(root, 'app/ios/App/App.xcodeproj/project.pbxproj'), 'utf8')
  assert.equal([...project.matchAll(/MARKETING_VERSION = 0\.3\.0;/g)].length, 2)
  assert.equal([...project.matchAll(/CURRENT_PROJECT_VERSION = 6;/g)].length, 2)
})

test('release：非法类型、过时基准、整数溢出和损坏准备记录拒绝且不写版本', t => {
  const root = versionFixture(t)
  const file = path.join(root, 'config/ios-release.json')
  const original = fs.readFileSync(file, 'utf8')
  for (const options of [{}, { type: 'major' }, { type: 'fix' }, { type: 'minor', from: '0.1.0/3' },
    { type: 'patch', from: '0.2.0/04' }, { type: 'patch', from: '0.2.0/9007199254740992' }]) {
    assert.throws(() => prepareRelease(root, options))
    assert.equal(fs.readFileSync(file, 'utf8'), original)
  }
  const config = JSON.parse(original)
  for (const changed of [{ ...config, build: Number.MAX_SAFE_INTEGER },
    { ...config, version: '0.2.' + Number.MAX_SAFE_INTEGER }]) {
    fs.writeFileSync(file, JSON.stringify(changed))
    assert.throws(() => prepareRelease(root, { type: 'patch' }), /安全整数/)
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), changed)
  }
  fs.writeFileSync(file, original)
  const prepared = prepareRelease(root, { type: 'patch' })
  fs.writeFileSync(file, JSON.stringify({ ...prepared, build: prepared.build + 1 }))
  assert.throws(() => synchronizeVersion(root), /准备记录/)
})

test('release：所有消费方先校验，部分同步中断可重试，版本锁不被并发覆盖', t => {
  const root = versionFixture(t)
  const file = path.join(root, 'app/ios/App/App.xcodeproj/project.pbxproj')
  const original = fs.readFileSync(file, 'utf8')
  const config = fs.readFileSync(path.join(root, 'config/ios-release.json'), 'utf8')
  const packageBefore = fs.readFileSync(path.join(root, 'app/package.json'), 'utf8')
  fs.writeFileSync(file, original.replaceAll('MARKETING_VERSION', 'MISSING_VERSION'))
  assert.throws(() => prepareRelease(root, { type: 'patch' }), /数量不匹配/)
  assert.equal(fs.readFileSync(path.join(root, 'config/ios-release.json'), 'utf8'), config)
  assert.equal(fs.readFileSync(path.join(root, 'app/package.json'), 'utf8'), packageBefore)
  fs.writeFileSync(file, original)
  // 在真实写入路径注入最后提交失败：消费方已更新，权威版本仍旧；重试不跳号。
  const rename = fs.renameSync
  try {
    fs.renameSync = (source, target) => {
      if (target === path.join(root, 'config/ios-release.json')) throw new Error('injected config commit failure')
      return rename(source, target)
    }
    assert.throws(() => prepareRelease(root, { type: 'patch' }), /injected config commit failure/)
  } finally { fs.renameSync = rename }
  assert.equal(fs.readFileSync(path.join(root, 'config/ios-release.json'), 'utf8'), config)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'app/package.json'))).version, '0.2.1')
  assert.throws(() => synchronizeVersion(root), /版本漂移/)
  assert.equal(prepareRelease(root, { type: 'patch' }).build, 5)
  assert.equal(synchronizeVersion(root).build, 5)
  const lock = path.join(root, '.local/ios/tmp/ai-agent/release-version.lock')
  fs.mkdirSync(lock)
  fs.writeFileSync(path.join(lock, 'owner'), 'another process')
  assert.throws(() => prepareRelease(root, { type: 'patch', from: '0.2.1/5' }), /已被占用/)
  assert.equal(fs.readFileSync(path.join(lock, 'owner'), 'utf8'), 'another process')
  assert.equal(synchronizeVersion(root).build, 5)
})

test('release：真实 CLI 的准备、检查、重放与非法参数不启动构建或改写旧制品', t => {
  const root = versionFixture(t, { cli: true })
  assert.equal(assertBuildNotReused, sharedBuildGuard)
  const old = path.join(root, '.local/ios/releases', 'a'.repeat(40), '0.1.0-3-development')
  fs.mkdirSync(old, { recursive: true })
  fs.writeFileSync(path.join(old, 'delivered.ipa'), 'immutable delivered bytes')
  const run = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/ios-release.mjs', ...args], {
    cwd: root, encoding: 'utf8', timeout: 10000, env: { ...process.env, GITHUB_ACTIONS: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }))
  assert.equal(run('prepare').build, 4)
  const occupied = path.join(root, '.local/ios/candidates', 'd'.repeat(40), '0.3.0-5-personal')
  fs.mkdirSync(occupied, { recursive: true })
  const before = versionPaths.map(file => fs.readFileSync(path.join(root, file), 'utf8'))
  assert.throws(() => run('prepare', '--type', 'minor'), error =>
    error.status === 1 && /构建号/.test(String(error.stderr)))
  assert.deepEqual(versionPaths.map(file => fs.readFileSync(path.join(root, file), 'utf8')), before)
  assert.ok(!fs.existsSync(path.join(root, '.local/ios/tmp/ai-agent/ios-command.lock')))
  assert.ok(!fs.existsSync(path.join(root, '.local/ios/tmp/ai-agent/release-version.lock')))
  fs.rmSync(path.join(root, '.local/ios/candidates'), { recursive: true })
  assert.equal(run('prepare', '--type', 'minor').version, '0.3.0')
  assert.equal(run('check').build, 5)
  assert.equal(run('prepare', '--type', 'minor').build, 5)
  assert.equal(run('prepare', '--type', 'patch', '--from', '0.3.0/5').version, '0.3.1')
  assert.equal(run('prepare', '--type', 'patch', '--from', '0.3.0/5').build, 6)
  for (const args of [['prepare', '--type'], ['prepare', '--type', 'patch', '--type', 'minor'],
    ['prepare', '--from', '0.3.1/6'], ['check', '--type', 'minor']]) {
    assert.throws(() => run(...args))
    assert.equal(run('check').build, 6)
  }
  assert.equal(fs.readFileSync(path.join(old, 'delivered.ipa'), 'utf8'), 'immutable delivered bytes')
  assert.ok(!fs.existsSync(path.join(root, '.local/ios/DerivedData')))
  assert.ok(!fs.existsSync(path.join(root, '.local/ios/candidates')))
  for (const kind of ['candidates', 'releases']) {
    const group = path.join(root, '.local/ios', kind, 'b'.repeat(40), '0.3.1-6-personal')
    fs.mkdirSync(group, { recursive: true })
    assert.throws(() => assertBuildNotReused(root, { version: '0.3.1', build: 6 }, { commit: 'c'.repeat(40) }), /构建号/)
    assert.doesNotThrow(() => assertBuildNotReused(root, { version: '0.3.1', build: 6 }, { commit: 'b'.repeat(40) }))
    fs.rmSync(path.dirname(group), { recursive: true })
  }
})

test('release：单一版本源、不可复用已交付构建号，冻结迁移和算法', t => {
  const root = versionFixture(t)
  const baseline = JSON.parse(fs.readFileSync('config/ios-release-baseline.json', 'utf8'))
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
})

test('release：双门禁拒绝失败、取消、跳过、缺失和错误源码，不消费旧 PR 成功', () => {
  const commit = 'a'.repeat(40)
  const pr = { state: 'MERGED', baseRefName: 'codex/offline-ios-app', headRefOid: commit, statusCheckRollup: ['CI common result', 'Local evidence result'].map(name => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS' })) }
  assert.equal(assertReleasePullRequest(pr, commit).length, 2)
  assert.throws(() => assertReleasePullRequest({ ...pr, state: 'OPEN' }, commit), /不匹配/, '通过双门禁但尚未合并不能正式归档')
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
  const pr = { state: 'MERGED', baseRefName: 'codex/offline-ios-app', headRefOid: commit, statusCheckRollup: [common, local] }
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
  for (const file of ['scripts/lib/ios-release-build.mjs', 'scripts/lib/ios-release.mjs', 'scripts/ios-release.mjs']) {
    const tools = names(file)
    // 版本/归档校验选 macOS 工具组（包含常规脚本），纯构建适配沿用基础脚本组。
    assert.ok(tools.includes(file.endsWith('ios-release-build.mjs') ? 'scripts' : 'scripts-macos'), file)
    assert.ok(tools.every(name => !name.startsWith('ui-') &&
      !['touch', 'native-build', 'native-sqlite', 'recovery', 'simulator-boot'].includes(name)), file)
  }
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
