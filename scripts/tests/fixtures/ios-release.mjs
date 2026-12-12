import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { synchronizeVersion } from '../../lib/ios-release.mjs'
export function versionFixture(t, { cli = false } = {}) {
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

export const versionPaths = ['config/ios-release.json', 'app/package.json', 'app/package-lock.json',
  'app/ios/App/App.xcodeproj/project.pbxproj']

export function fixtureGit(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function commitVersions(root) {
  fixtureGit(root, 'add', ...versionPaths)
  fixtureGit(root, '-c', 'user.name=Release Test', '-c', 'user.email=release@example.invalid',
    'commit', '--quiet', '-m', 'fixture version')
  return fixtureGit(root, 'rev-parse', 'HEAD')
}

export function releaseEnvironmentFixture(t, { developerDir, selected, applicationExists = true, failArchive = false }) {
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
        assert.equal(args.includes('--worktree'), candidate.workingTree)
        fs.writeFileSync(args[3], JSON.stringify({ source: candidate.source, artifactHash: candidate.artifactHash,
          workingTree: candidate.workingTree,
          status: 'passed', profileExpiresAt: '2030-01-01T00:00:00Z' }))
      } else assert.equal(args[0], 'scripts/verify-ios-resources.mjs')
    }
  }
  return { root, reads, commands, readCommand, command }
}
