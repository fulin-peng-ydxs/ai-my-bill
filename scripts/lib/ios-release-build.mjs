import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { sourceIdentity } from './ios-ci-plan.mjs'
import { hashPaths } from './ios-debug.mjs'
import { runCommand } from './ios-processes.mjs'
import { synchronizeVersion, assertReleasePullRequest, verifyReleaseArchive, archiveFiles } from './ios-release.mjs'

const json = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })

/** 本机候选出包；不启动设备、不购买签名、不把工程检查等同于最终真机交付。 */
export async function buildRelease(root, options, { command = runCommand, readCommand = (program, args) =>
  execFileSync(program, args, { cwd: root, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }).trim() } = {}) {
  const until = Date.now() + 20 * 60_000
  const { pr, team, device, signing } = options
  if (process.platform !== 'darwin' || !/^\d+$/.test(pr ?? '') || !/^[A-Z0-9]{10}$/.test(team ?? '') ||
    !/^[a-fA-F0-9-]{20,64}$/.test(device ?? '') || !['personal', 'development', 'ad-hoc'].includes(signing))
    throw new Error('archive 需要 Mac、PR 编号、Team、设备 UDID 和 personal|development|ad-hoc 签名类型。')
  const version = synchronizeVersion(root), source = sourceIdentity(root)
  if (readCommand('git', ['status', '--porcelain', '--untracked-files=normal'])) throw new Error('请先提交版本和源码，出包不接受未提交改动。')
  const pull = jsonText(readCommand('gh', ['pr', 'view', pr, '--json', 'state,headRefOid,mergeCommit,statusCheckRollup,url,baseRefName']))
  const gates = assertReleasePullRequest(pull, source.commit)
  assertBuildNotReused(root, version, source)
  assertSigningTeam(root, team)
  const base = privateDirectory(root, ['.local', 'ios', 'releases', source.commit, `${version.version}-${version.build}-${signing}`])
  const artifactId = new Date().toISOString().replaceAll(/[:.]/g, '-') + '-' + randomUUID()
  const pending = path.join(base, '.pending-' + artifactId), final = path.join(base, artifactId)
  fs.mkdirSync(pending, { mode: 0o700 })
  const controller = new AbortController(), stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const run = async (program, args, log, budget) => {
    if (controller.signal.aborted) throw new Error('出包已取消。')
    const remaining = Math.min(budget, until - Date.now())
    if (remaining <= 0) throw new Error('候选出包超过整轮 20 分钟上限。')
    await command(root, program, args, path.join(pending, log), remaining, { signal: controller.signal })
  }
  try {
    // Xcode 的选择仅作用于本轮，不改全局 xcode-select。
    if (!process.env.DEVELOPER_DIR && readCommand('xcode-select', ['-p']) === '/Library/Developer/CommandLineTools' && fs.existsSync('/Applications/Xcode.app'))
      process.env.DEVELOPER_DIR = '/Applications/Xcode.app/Contents/Developer'
    const toolchain = { xcode: readCommand('xcodebuild', ['-version']), sdk: readCommand('xcrun', ['--sdk', 'iphoneos', '--show-sdk-version']), node: process.version }
    if (!/^Xcode 27\./.test(toolchain.xcode) || !/^27\./.test(toolchain.sdk)) throw new Error('出包工具链必须支持 iOS 27。')
    await run('npm', ['--prefix', 'app', 'run', 'native:sync'], 'resources.log', 180_000)
    const archive = path.join(pending, 'App.xcarchive')
    await run('xcodebuild', ['archive', '-project', 'app/ios/App/App.xcodeproj', '-scheme', 'App', '-configuration', 'Release',
      '-destination', 'generic/platform=iOS', '-archivePath', archive, '-derivedDataPath', '.local/ios/DerivedData',
      '-clonedSourcePackagesDirPath', '.local/ios/SourcePackages', '-disableAutomaticPackageResolution',
      '-allowProvisioningUpdates', 'DEVELOPMENT_TEAM=' + team, 'CODE_SIGN_STYLE=Automatic'], 'archive.log', 600_000)
    let app = path.join(archive, 'Products/Applications/App.app')
    if (signing !== 'personal') {
      const plist = path.join(pending, 'export-options.plist')
      fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>method</key><string>${signing === 'ad-hoc' ? 'release-testing' : 'debugging'}</string><key>teamID</key><string>${team}</string><key>signingStyle</key><string>automatic</string></dict></plist>`, { flag: 'wx', mode: 0o600 })
      await run('xcodebuild', ['-exportArchive', '-archivePath', archive, '-exportPath', path.join(pending, 'Export'), '-exportOptionsPlist', plist, '-allowProvisioningUpdates'], 'export.log', 300_000)
      const ipas = fs.readdirSync(path.join(pending, 'Export')).filter(name => name.endsWith('.ipa'))
      if (ipas.length !== 1) throw new Error('导出没有唯一 IPA。')
      await run('ditto', ['-x', '-k', path.join(pending, 'Export', ipas[0]), path.join(pending, 'Unpacked')], 'unpack.log', 30_000)
      const apps = fs.readdirSync(path.join(pending, 'Unpacked/Payload')).filter(name => name.endsWith('.app'))
      if (apps.length !== 1) throw new Error('IPA 没有唯一 App。')
      app = path.join(pending, 'Unpacked/Payload', apps[0])
    }
    fs.cpSync(app, path.join(pending, 'App.app'), { recursive: true, errorOnExist: true, force: false })
    const candidate = {
      schema: 1, source, configuration: 'Release', workingTree: false, debugger: false, appId: version.bundleId,
      version: version.version, buildVersion: String(version.build), teamId: team, deviceId: device,
      artifactHash: hashPaths(path.join(pending, 'App.app'), ['.']), signingPath: signing, finalDelivery: false
    }
    write(path.join(pending, 'candidate.json'), candidate)
    await run(process.execPath, ['scripts/ios-signing-check.mjs', path.join(pending, 'App.app'), path.join(pending, 'candidate.json'), path.join(pending, 'signature.json')], 'signing.log', 90_000)
    await run(process.execPath, ['scripts/verify-ios-resources.mjs', path.join(pending, 'App.app')], 'resource-check.log', 30_000)
    const signature = json(path.join(pending, 'signature.json'))
    if (sourceIdentity(root).hash !== source.hash || sourceIdentity(root).commit !== source.commit || readCommand('git', ['status', '--porcelain', '--untracked-files=normal']))
      throw new Error('构建期间源码发生变化，拒绝归档为冻结候选。')
    // 同一 build 的再次签名只允许同一源码；新源码必须先递增 build。
    assertBuildNotReused(root, version, source)
    fs.writeFileSync(path.join(pending, 'INSTALL.txt'), `候选 ${version.version} (${version.build})\n签名有效至 ${signature.profileExpiresAt}\n使用 Xcode Devices and Simulators 安装本目录 App.app，或执行：\nxcrun devicectl device install app --device ${device} <本归档绝对路径>/App.app\n覆盖安装前导出密码备份，不要卸载 App。\n${signing === 'personal' ? 'Personal Team 不生成 IPA；需到期前重新签名并覆盖安装。' : 'Export 中 IPA 来自 Xcode 的实际导出；尚未证明在目标设备安装成功。'}\n`, { flag: 'wx', mode: 0o600 })
    const files = archiveFiles(pending)
    write(path.join(pending, 'release.json'), {
      schema: 1, artifactId, createdAt: new Date().toISOString(), source, ...version, signing,
      profileExpiresAt: signature.profileExpiresAt, artifactHash: candidate.artifactHash, toolchain, pr: { url: pull.url, gates }, finalDelivery: false,
      verified: ['PR 双门禁', 'Release 资源门禁', '真实签名、Team、目标设备授权及描述文件有效期'],
      unverified: ['当前候选真机功能、安装及覆盖升级', '独立新装', '真机 1 万/10 万条量化性能', ...(signing === 'personal' ? ['付费签名'] : [])], files
    })
    verifyReleaseArchive(pending)
    if (controller.signal.aborted || Date.now() > until) throw new Error('出包已取消或超过整轮执行预算，未发布归档。')
    if (fs.existsSync(final)) throw new Error('归档目标已存在，禁止覆盖。')
    fs.renameSync(pending, final)
    return final
  } catch (error) {
    let failure = error
    try {
      write(path.join(pending, 'failed.json'), { status: 'failed', source, artifactId, message: error.message })
    } catch (summary) {
      failure = new AggregateError([error, summary], '出包失败且失败摘要写入未完成。')
    }
    throw new Error('候选出包未完成；保留本轮诊断：' + pending, { cause: failure })
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
}

/** 本机有交付记录时先拒绝无迁移安排的 Team 变化，不能等覆盖安装后再发现容器不同。 */
export function assertSigningTeam(root, team) {
  const base = path.join(root, '.local/ios/releases'), candidates = []
  if (!fs.existsSync(base)) return
  const visit = (directory, depth) => {
    if (depth > 3) return
    if (fs.realpathSync(directory) !== directory || !fs.lstatSync(directory).isDirectory()) throw new Error('既有归档目录不能是链接。')
    const file = path.join(directory, 'candidate.json')
    if (fs.existsSync(file)) {
      if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) throw new Error('既有候选登记无效。')
      const value = json(file)
      if (value.appId === 'com.mybill.offline' && value.teamId && /^\d+$/.test(value.buildVersion)) candidates.push(value)
    }
    for (const name of fs.readdirSync(directory)) {
      if (name.startsWith('.')) continue
      const child = path.join(directory, name)
      if (fs.lstatSync(child).isDirectory()) visit(child, depth + 1)
    }
  }
  visit(base, 0)
  const latest = Math.max(0, ...candidates.map(value => Number(value.buildVersion)))
  if (candidates.some(value => Number(value.buildVersion) === latest && value.teamId !== team))
    throw new Error('Team 与最近本机制品不同；请先完成外部备份及数据迁移安排，不能直接覆盖安装。')
}

function jsonText(value) {
  return JSON.parse(value)
}
function privateDirectory(root, segments) {
  let current = root
  for (const segment of segments) {
    current = path.join(current, segment)
    if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 })
    if (!fs.lstatSync(current).isDirectory() || fs.realpathSync(current) !== current) throw new Error('归档父目录不能是符号链接。')
  }
  return current
}
export function assertBuildNotReused(root, version, source) {
  const base = path.join(root, '.local/ios/releases')
  if (!fs.existsSync(base)) return
  for (const sha of fs.readdirSync(base).filter(name => /^[a-f0-9]{40}$/.test(name))) {
    const sourceDirectory = path.join(base, sha)
    if (fs.realpathSync(sourceDirectory) !== sourceDirectory) throw new Error('版本归档不能使用链接。')
    for (const group of fs.readdirSync(sourceDirectory)) {
      const match = /^(\d+\.\d+\.\d+)-(\d+)-(personal|development|ad-hoc)$/.exec(group)
      if (match && (Number(match[2]) > version.build || Number(match[2]) === version.build && (sha !== source.commit || match[1] !== version.version)))
        throw new Error('构建号已由其他源码使用，必须递增。')
    }
  }
}
