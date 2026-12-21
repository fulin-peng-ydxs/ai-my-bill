import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { hashPaths } from './ios-debug.mjs'

export function releaseConfiguration(root) {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'config/ios-release.json'), 'utf8'))
  const baseline = JSON.parse(fs.readFileSync(path.join(root, 'config/ios-release-baseline.json'), 'utf8'))
  const newerVersion = validVersion(config.version) && config.version.split('.').some((part, index, parts) =>
    parts.slice(0, index).every((value, i) => Number(value) === Number(baseline.version.split('.')[i])) && Number(part) > Number(baseline.version.split('.')[index]))
  if (!newerVersion || !Number.isSafeInteger(config.build) || config.build <= baseline.build ||
    config.bundleId !== 'com.mybill.offline' || !Number.isSafeInteger(config.schemaVersion) || config.schemaVersion < baseline.schemaVersion ||
    config.backupFormatVersion !== 1) throw new Error('版本配置无效、构建号已交付或格式尚不支持。')
  for (const [file, expected] of Object.entries(baseline.files)) {
    if (createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex') !== expected)
      throw new Error('已交付的迁移或版本化算法不可修改：' + file)
  }
  for (const section of baseline.frozenSections ?? []) {
    const source = fs.readFileSync(path.join(root, section.file), 'utf8'), start = source.indexOf(section.start), end = source.indexOf(section.end, start)
    if (start < 0 || end < start || source.indexOf(section.start, start + 1) !== -1 ||
      createHash('sha256').update(source.slice(start, end)).digest('hex') !== section.sha256)
      throw new Error('已交付的备份格式 1 编解码算法不可改写。')
  }
  if (config.preparation) {
    const expected = nextRelease(config.preparation.from, config.preparation.type)
    if (expected.version !== config.version || expected.build !== config.build)
      throw new Error('发布准备记录与当前版本不一致。')
  }
  return config
}

function validVersion(version) {
  return typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) &&
    version.split('.').every(part => Number.isSafeInteger(Number(part)))
}

/** 发布类型由发布者选择；版本与数据库/备份格式独立，不通过 diff 猜测业务语义。 */
function nextRelease(from, type) {
  if (!['patch', 'minor'].includes(type) || !from || !validVersion(from.version) ||
    !Number.isSafeInteger(from.build) || from.build < 1)
    throw new Error('发布类型须为 patch（修复）或 minor（功能），基准须为 VERSION/BUILD。')
  const [major, minor, patch] = from.version.split('.').map(Number)
  const version = type === 'patch' ? `${major}.${minor}.${patch + 1}` : `${major}.${minor + 1}.0`
  const build = from.build + 1
  if (!validVersion(version) || !Number.isSafeInteger(build)) throw new Error('版本或构建号超出安全整数范围。')
  return { version, build }
}

/** 准备和出包共用占号规则；目录本身即保留号码，pending/失败制品不因未交付而释放。 */
export function assertBuildNotReused(root, version, source) {
  let resolvedSource = typeof source === 'function' ? undefined : source
  const sourceCommit = () => {
    if (typeof source === 'function' && resolvedSource === undefined) resolvedSource = source()
    return resolvedSource?.commit
  }
  for (const kind of ['releases', 'candidates']) {
    const base = path.join(root, '.local/ios', kind)
    if (!fs.existsSync(base)) continue
    for (const sha of fs.readdirSync(base).filter(name => /^[a-f0-9]{40}$/.test(name))) {
      const directory = path.join(base, sha)
      if (fs.realpathSync(directory) !== directory) throw new Error('版本归档不能使用链接。')
      for (const group of fs.readdirSync(directory)) {
        const match = /^(\d+\.\d+\.\d+)-(\d+)-(personal|development|ad-hoc)$/.exec(group)
        if (match && (Number(match[2]) > version.build || Number(match[2]) === version.build &&
          (match[1] !== version.version || sha !== sourceCommit())))
          throw new Error('构建号已被占用或已有更高占号；请核对最新已分配版本，不能覆盖或删除旧制品绕过冲突。')
      }
    }
  }
}

/** 同轮重试或已有版本同步按真实 HEAD 核对，不接受调用者自报源码来放行占号。 */
function preparationSource(root) {
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('无法核对当前源码，拒绝复用构建号。')
  return { commit }
}

function withVersionLock(root, action) {
  const lock = path.join(root, '.local/ios/tmp/ai-agent/release-version.lock')
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 })
  try { fs.mkdirSync(lock) }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    throw new Error('版本准备已被占用；若上次进程中断，核实无进程占用后再移除版本锁。', { cause: error })
  }
  let primary
  try { return action(lock) }
  catch (error) {
    primary = error
    throw error
  } finally {
    try { fs.rmSync(lock, { recursive: true }) }
    catch (error) {
      throw primary ? new AggregateError([primary, error], '版本准备与锁清理均失败。') : error
    }
  }
}

/** 同轮重试复用号码；下一轮必须显式指定当前 VERSION/BUILD，重放旧命令不连续加号。 */
export function prepareRelease(root, { type, from } = {}) {
  root = fs.realpathSync(root)
  return withVersionLock(root, lock => {
    const config = releaseConfiguration(root)
    const current = { version: config.version, build: config.build }
    let base = current
    if (from !== undefined) {
      const match = /^(\d+\.\d+\.\d+)\/([1-9]\d*)$/.exec(from)
      if (!match) throw new Error('发布基准须为 VERSION/BUILD。')
      base = { version: match[1], build: Number(match[2]) }
    } else if (config.preparation) base = config.preparation.from
    const next = nextRelease(base, type)
    const sameBase = config.preparation && config.preparation.from.version === base.version &&
      config.preparation.from.build === base.build
    if (sameBase && config.preparation.type !== type)
      throw new Error('本轮已选择其他发布类型，不能重用 build 改写版本；开启下一轮请指定当前 --from VERSION/BUILD。')
    if (!sameBase && (base.version !== current.version || base.build !== current.build))
      throw new Error('发布基准不是当前版本，拒绝使用过时命令递增或回退。')
    const prepared = { ...config, ...next, preparation: { type, from: base } }
    // 新分配不接管任何已占号码；已准备的同轮只允许当前冻结源码复用。
    assertBuildNotReused(root, prepared, sameBase ? () => preparationSource(root) : undefined)
    writeVersion(root, prepared, lock, true)
    return prepared
  })
}

/** 只消费 PR 的真实终态；失败、取消、跳过、未知或同名重复检查均拒绝。 */
export function assertReleasePullRequest(pr, commit) {
  if (!pr || pr.state !== 'MERGED' || pr.baseRefName !== 'codex/offline-ios-app' || !(pr.headRefOid === commit || pr.mergeCommit?.oid === commit))
    throw new Error('PR 与冻结源码不匹配。')
  const result = []
  for (const name of ['CI common result', 'Local evidence result']) {
    const checks = pr.statusCheckRollup?.filter(check => check.name === name || check.context === name)
    const check = checks?.[0]
    // GitHub Actions 是 CheckRun；可信本地回执通过 commits/statuses 发布为 StatusContext。
    const statusContext = check && (check.__typename === 'StatusContext' ||
      !check.__typename && typeof check.context === 'string' && !check.name)
    const checkRun = check && (check.__typename === 'CheckRun' ||
      !check.__typename && typeof check.name === 'string' && !check.context)
    const passed = statusContext ? check.context === name && check.state === 'SUCCESS' :
      checkRun && check.name === name && check.status === 'COMPLETED' && check.conclusion === 'SUCCESS'
    if (checks?.length !== 1 || !passed)
      throw new Error('出包前双门禁未通过：' + name)
    result.push({ name, status: 'passed', url: statusContext ? check.targetUrl : check.detailsUrl })
  }
  return result
}

/** 发布前后可重复核验，不修改 manifest；重签也必须产生另一个 artifactId。 */
export function verifyReleaseArchive(directory) {
  return verifyArchive(directory, false)
}

/** 开发包共享逐文件核验，但正式安装、验收及归档入口均拒绝其身份。 */
export function verifyDevelopmentBuild(directory) {
  return verifyArchive(directory, true)
}

function verifyArchive(directory, development) {
  directory = path.resolve(directory)
  if (fs.realpathSync(directory) !== directory || !fs.lstatSync(directory).isDirectory())
    throw new Error('归档目录无效。')
  const manifestFile = path.join(directory, 'release.json')
  if (!fs.lstatSync(manifestFile).isFile() || fs.realpathSync(manifestFile) !== manifestFile)
    throw new Error('归档清单必须为普通文件。')
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'release.json'), 'utf8'))
  if (manifest.schema !== 1 || !manifest.artifactId || manifest.finalDelivery !== false ||
    !Array.isArray(manifest.files) || !manifest.files.length) throw new Error('归档清单无效。')
  const declared = new Map()
  for (const file of manifest.files) {
    if (typeof file.path !== 'string' || file.path.includes('\\') ||
      file.path.split('/').some(part => !part || part === '.' || part === '..') ||
      path.isAbsolute(file.path) || file.path === 'release.json' || declared.has(file.path))
      throw new Error('归档路径无效或重复。')
    declared.set(file.path, file)
  }
  const actual = archiveFiles(directory)
  if (actual.length !== declared.size || actual.some(file => !declared.has(file.path)))
    throw new Error('归档实际文件集合与清单不符。')
  for (const file of actual) {
    const expected = declared.get(file.path)
    if (expected.bytes !== file.bytes || expected.mode !== file.mode || expected.sha256 !== file.sha256)
      throw new Error('归档文件摘要不符或权限发生变化。')
  }
  const app = path.join(directory, 'App.app')
  if (!fs.existsSync(app) || !fs.lstatSync(app).isDirectory() ||
    hashPaths(app, ['.']) !== manifest.artifactHash) throw new Error('归档 App 制品摘要不符。')
  const candidate = JSON.parse(fs.readFileSync(path.join(directory, 'candidate.json'), 'utf8'))
  const signature = JSON.parse(fs.readFileSync(path.join(directory, 'signature.json'), 'utf8'))
  const worktree = manifest.stage === 'worktree'
  if (development !== worktree || worktree !== (candidate.workingTree === true) ||
      worktree !== (signature.workingTree === true) ||
      (worktree && (manifest.productionInput !== undefined || candidate.productionInput !== undefined)))
    throw new Error('开发包和发布制品不可混用。')
  if (!manifest.files.some(file => file.path === 'candidate.json') || !manifest.files.some(file => file.path === 'signature.json') ||
    candidate.version !== manifest.version || candidate.buildVersion !== String(manifest.build) || candidate.appId !== manifest.bundleId ||
    candidate.artifactHash !== manifest.artifactHash || signature.artifactHash !== candidate.artifactHash ||
    JSON.stringify(candidate.source) !== JSON.stringify(manifest.source) || JSON.stringify(signature.source) !== JSON.stringify(manifest.source) ||
    signature.status !== 'passed' || signature.profileExpiresAt !== manifest.profileExpiresAt ||
    !Number.isFinite(Date.parse(manifest.profileExpiresAt))) throw new Error('归档版本、源码或签名摘要不一致。')
  return manifest
}

/** 生成与消费共用文件集合；只排除清单自身，拒绝链接并绑定大小和权限。 */
export function archiveFiles(directory) {
  const files = []
  const walk = relative => {
    const absolute = path.join(directory, relative)
    const stat = fs.lstatSync(absolute)
    if (stat.isSymbolicLink() || fs.realpathSync(absolute) !== absolute)
      throw new Error('归档包含链接或非普通文件。')
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(absolute).sort()) walk(path.join(relative, name))
    } else {
      if (!stat.isFile()) throw new Error('归档包含链接或非普通文件。')
      files.push({
        path: relative,
        bytes: stat.size,
        mode: stat.mode & 0o777,
        sha256: createHash('sha256').update(fs.readFileSync(absolute)).digest('hex'),
      })
    }
  }
  for (const name of fs.readdirSync(directory).sort()) {
    if (name !== 'release.json') walk(name)
  }
  return files
}

/** prepare 只在提交前显式执行；构建仅 check，不改写源码。 */
export function synchronizeVersion(root, write = false) {
  root = fs.realpathSync(root)
  const config = releaseConfiguration(root)
  if (write) return withVersionLock(root, lock => {
    // 取得锁后重读，不能把锁外读取的旧版本覆盖回来。
    const current = releaseConfiguration(root)
    assertBuildNotReused(root, current, () => preparationSource(root))
    writeVersion(root, current, lock)
    return current
  })
  versionFiles(root, config, false)
  return config
}

/** 先完整解析所有消费方；同卷暂存后逐文件原子替换，版本源最后提交。中断重试计算不变。 */
function writeVersion(root, config, lock, includeConfig = false) {
  const files = versionFiles(root, config, true)
  if (includeConfig) files.push(['config/ios-release.json', JSON.stringify(config, null, 2) + '\n'])
  const staged = files.map(([relative, text]) => {
    const target = path.join(root, relative)
    if (!fs.lstatSync(target).isFile() || fs.realpathSync(target) !== target)
      throw new Error('版本配置必须为普通文件：' + relative)
    const temp = path.join(lock, randomUUID())
    const fd = fs.openSync(temp, 'wx', fs.statSync(target).mode & 0o777)
    try {
      fs.writeFileSync(fd, text)
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    return [temp, target]
  })
  for (const [temp, target] of staged) fs.renameSync(temp, target)
}

function versionFiles(root, config, write) {
  const files = []
  for (const file of ['app/package.json', 'app/package-lock.json']) {
    const target = path.join(root, file), value = JSON.parse(fs.readFileSync(target, 'utf8'))
    if (!write && (value.version !== config.version || (value.packages && value.packages[''].version !== config.version)))
      throw new Error('版本漂移：' + file + '；先执行 release:ios -- prepare。')
    if (write) {
      value.version = config.version
      if (value.packages) value.packages[''].version = config.version
      files.push([file, JSON.stringify(value, null, 2) + '\n'])
    }
  }
  const file = path.join(root, 'app/ios/App/App.xcodeproj/project.pbxproj')
  const original = fs.readFileSync(file, 'utf8')
  const versions = [...original.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map(match => match[1])
  const builds = [...original.matchAll(/CURRENT_PROJECT_VERSION = ([^;]+);/g)].map(match => match[1])
  if (versions.length !== 2 || builds.length !== 2) throw new Error('App 版本配置数量不匹配。')
  if (write) files.push(['app/ios/App/App.xcodeproj/project.pbxproj',
    original.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${config.version};`)
      .replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${config.build};`)])
  else if (versions.some(value => value !== config.version) || builds.some(value => value !== String(config.build)))
    throw new Error('Xcode 版本漂移；先执行 release:ios -- prepare。')
  return files
}
