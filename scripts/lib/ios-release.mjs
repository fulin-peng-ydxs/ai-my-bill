import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { hashPaths } from './ios-debug.mjs'

export function releaseConfiguration(root) {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'config/ios-release.json'), 'utf8'))
  const baseline = JSON.parse(fs.readFileSync(path.join(root, 'config/ios-release-baseline.json'), 'utf8'))
  const newerVersion = /^\d+\.\d+\.\d+$/.test(config.version) && config.version.split('.').some((part, index, parts) =>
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
  return config
}

/** 只消费 PR 的真实终态；失败、取消、跳过、未知或同名重复检查均拒绝。 */
export function assertReleasePullRequest(pr, commit) {
  if (!pr || !['OPEN', 'MERGED'].includes(pr.state) || pr.baseRefName !== 'codex/offline-ios-app' || !(pr.headRefOid === commit || pr.state === 'MERGED' && pr.mergeCommit?.oid === commit))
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
  const config = releaseConfiguration(root)
  for (const file of ['app/package.json', 'app/package-lock.json']) {
    const target = path.join(root, file), value = JSON.parse(fs.readFileSync(target, 'utf8'))
    if (!write && (value.version !== config.version || (value.packages && value.packages[''].version !== config.version)))
      throw new Error('版本漂移：' + file + '；先执行 release:ios -- prepare。')
    if (write) {
      value.version = config.version
      if (value.packages) value.packages[''].version = config.version
      fs.writeFileSync(target, JSON.stringify(value, null, 2) + '\n')
    }
  }
  const file = path.join(root, 'app/ios/App/App.xcodeproj/project.pbxproj')
  const original = fs.readFileSync(file, 'utf8')
  const versions = [...original.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map(match => match[1])
  const builds = [...original.matchAll(/CURRENT_PROJECT_VERSION = ([^;]+);/g)].map(match => match[1])
  if (versions.length !== 2 || builds.length !== 2) throw new Error('App 版本配置数量不匹配。')
  if (write) fs.writeFileSync(file, original.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${config.version};`)
    .replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${config.build};`))
  else if (versions.some(value => value !== config.version) || builds.some(value => value !== String(config.build)))
    throw new Error('Xcode 版本漂移；先执行 release:ios -- prepare。')
  return config
}
