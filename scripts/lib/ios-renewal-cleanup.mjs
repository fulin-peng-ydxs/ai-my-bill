import fs from 'node:fs'
import path from 'node:path'
import { createHash, verify, createPublicKey } from 'node:crypto'
import { verifyReleaseArchive, archiveFiles } from './ios-release.mjs'
import { writeJson } from './ios-verification.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const renewalIndex = root => path.join(root, '.local/ios/maintenance/signature-renewals.json')
const installedIndex = root => path.join(root, '.local/ios/maintenance/installed-apps.json')
const archivePattern = /^\.local\/ios\/releases\/[a-f0-9]{40}\/[0-9]+\.[0-9]+\.[0-9]+-[1-9][0-9]*-(?:personal|development|ad-hoc)\/[a-f0-9-]{36}$/
const read = file => {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 8 * 1024 * 1024)
    throw new Error('续签回收元数据不安全或超限。')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
const key = row => row.deviceId + '/' + row.appId
const stamp = row => Number.isSafeInteger(row.startedAt) && row.startedAt > 0 &&
  Number.isSafeInteger(row.confirmedAt) && row.confirmedAt >= row.startedAt && row.confirmedAt <= Date.now()
const digest = value => /^[a-f0-9]{64}$/.test(value ?? '')

function installed(root) {
  const file = installedIndex(root)
  if (!fs.existsSync(file)) return { schema: 1, records: [] }
  const index = read(file)
  assertInstalledIndex(index)
  return index
}

function assertInstalledIndex(index) {
  if (index?.schema !== 1 || !Array.isArray(index.records) || !index.records.length || index.records.length > 10000 ||
      index.records.some(row => !row) || new Set(index.records.map(key)).size !== index.records.length ||
      index.records.some(row =>
        !/^[a-fA-F0-9-]{20,64}$/.test(row.deviceId ?? '') || row.appId !== 'com.mybill.offline' ||
        !digest(row.artifactHash) || !stamp(row))) throw new Error('已安装 App 登记无效。')
}

/** Only a completed real install/readiness producer calls this; replaying old closeout never moves the phone backwards. */
export function recordInstalledApplication(root, record) {
  const index = installed(root), current = index.records.find(row => key(row) === key(record))
  if (!stamp(record) || !digest(record.artifactHash) || !/^[a-fA-F0-9-]{20,64}$/.test(record.deviceId ?? '') ||
      record.appId !== 'com.mybill.offline') throw new Error('实际安装登记字段无效。')
  if (current && current.startedAt > record.startedAt) return
  if (current?.startedAt === record.startedAt && current.artifactHash !== record.artifactHash)
    throw new Error('同一安装时刻存在不同制品，保留原登记。')
  const directory = path.dirname(installedIndex(root))
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (fs.realpathSync(directory) !== directory) throw new Error('安装登记目录不能为链接。')
  writeJson(installedIndex(root), { schema: 1,
    records: [...index.records.filter(row => key(row) !== key(record)), record] })
}

function facts(directory, manifest) {
  const candidate = read(path.join(directory, 'candidate.json'))
  const installation = read(path.join(directory, 'maintenance/maintenance-installation.json'))
  const readiness = read(path.join(directory, 'maintenance/readiness-observation.json'))
  const receipt = read(path.join(directory, 'maintenance/device-install.json'))
  const args = receipt.info?.arguments, target = receipt.result?.installedApplications
  const startedAt = Date.parse(installation.startedAt), confirmedAt = Date.parse(readiness.observedAt)
  const result = { deviceId: candidate.deviceId, appId: candidate.appId, artifactHash: manifest.artifactHash,
    startedAt, confirmedAt }
  if (!stamp(result) || !digest(result.artifactHash) || installation.artifactHash !== result.artifactHash ||
      installation.device !== result.deviceId || installation.uninstalled !== false ||
      readiness.kind !== 'signature-maintenance-readiness' || readiness.status !== 'opened' ||
      readiness.preview !== 'stopped; View Screen visible' || receipt.info?.outcome !== 'success' ||
      receipt.info.commandType !== 'devicectl.device.install.app' || !Array.isArray(args) ||
      args.filter(arg => arg === '--device').length !== 1 || args[args.indexOf('--device') + 1] !== result.deviceId ||
      !Array.isArray(target) || target.length !== 1 || target[0].bundleID !== result.appId ||
      !readiness.process?.some(row => row.executable === target[0].installationURL + 'App'))
    throw new Error('续签实际安装与就绪记录不一致。')
  return result
}

/** Bind every ancestor, not only the final directory, before any release-tree access. */
function archivePath(root, relative) {
  if (!archivePattern.test(relative ?? '')) throw new Error('续签归档路径无效。')
  let file = root
  for (const part of relative.split('/')) {
    file = path.join(file, part)
    if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isDirectory()) throw new Error('续签路径含链接或身份变化。')
  }
  return file
}

function index(root) {
  const file = renewalIndex(root), value = fs.existsSync(file) ? read(file) : { schema: 1, records: [] }
  if (value.schema !== 1 || !Array.isArray(value.records) || value.records.length > 10000 ||
      new Set(value.records.map(row => row.archive)).size !== value.records.length)
    throw new Error('续签索引无效，停止续签回收。')
  return value
}

/** Hash the immutable metadata, not retired App bytes; replacement proofs remain usable after later reclamation. */
function verifyMetadata(directory, manifest) {
  if (!Array.isArray(manifest.files)) throw new Error('续签原始文件清单无效。')
  for (const file of manifest.files.filter(file => !file.path.startsWith('App.app/'))) {
    if (file.path.split('/').some(part => !part || part === '..' || part === '.') || path.isAbsolute(file.path))
      throw new Error('续签原始文件清单无效。')
    const absolute = path.join(directory, file.path), stat = fs.lstatSync(absolute)
    if (!stat.isFile() || fs.realpathSync(absolute) !== absolute || stat.size !== file.bytes ||
        (stat.mode & 0o777) !== file.mode || sha(fs.readFileSync(absolute)) !== file.sha256)
      throw new Error('续签关联原件已变化。')
  }
}

const identity = event => ({ deviceId: event.deviceId, appId: event.appId, artifactHash: event.artifactHash,
  startedAt: event.startedAt, confirmedAt: event.confirmedAt })
const renewalEvent = (root, row, fact) => ({ kind: 'renewal', archive: row.archive, ...identity(fact),
  manifestHash: sha(fs.readFileSync(path.join(root, row.archive, 'release.json'))) })

/** Metadata is immutable. A separate retiring record explains missing App bytes after interruption. */
function checked(root, row) {
  const directory = archivePath(root, row.archive), reclamation = row.reclamation
  const manifest = reclamation ? read(path.join(directory, 'release.json')) : verifyReleaseArchive(directory)
  if (row.kind !== 'signature-maintenance' || manifest.stage !== row.kind || manifest.artifactId !== path.basename(directory) ||
      manifest.artifactHash !== row.artifactHash || manifest.version !== row.version || manifest.build !== row.build ||
      manifest.profileExpiresAt !== row.profileExpiresAt || !Number.isFinite(Date.parse(row.profileExpiresAt)) ||
      !archivePattern.test(manifest.maintenance?.original ?? '') || !digest(manifest.maintenance?.originalArtifactHash))
    throw new Error('续签登记与归档不一致。')
  const trash = '.renewal-retiring-' + manifest.artifactId + '.app'
  if (reclamation) {
    if (!['retiring', 'reclaimed'].includes(reclamation.state) || reclamation.trash !== trash ||
        reclamation.artifactHash !== row.artifactHash || reclamation.original !== manifest.maintenance.original ||
        reclamation.manifestHash !== sha(fs.readFileSync(path.join(directory, 'release.json'))) ||
        !Number.isSafeInteger(reclamation.ino) || !Number.isSafeInteger(reclamation.dev))
      throw new Error('续签回收意图无效。')
    verifyMetadata(directory, manifest)
    const names = new Set(['release.json', ...manifest.files.map(file => file.path.split('/')[0]), trash])
    if (fs.readdirSync(directory).some(name => !names.has(name))) throw new Error('续签目录出现未知文件。')
    if (reclamation.state === 'reclaimed' && (fs.existsSync(path.join(directory, 'App.app')) || fs.existsSync(path.join(directory, trash))))
      throw new Error('已回收续签目录重新出现 App。')
  }
  const installation = facts(directory, manifest)
  if (reclamation) {
    if (!digest(reclamation.replacement) || reclamation.replacement === row.artifactHash ||
        !Number.isSafeInteger(reclamation.replacementStartedAt) || reclamation.replacementStartedAt <= installation.startedAt ||
        !Number.isSafeInteger(reclamation.startedAt) || reclamation.startedAt < reclamation.replacementStartedAt || reclamation.startedAt > Date.now() ||
        (reclamation.state === 'reclaimed' ? !Number.isSafeInteger(reclamation.completedAt) ||
          reclamation.completedAt < reclamation.startedAt || reclamation.completedAt > Date.now() : reclamation.completedAt !== undefined))
      throw new Error('续签回收替代关系或时间无效。')
    const replacement = verifyInstallationEvent(root, reclamation.replacementInstallation)
    if (replacement.deviceId !== installation.deviceId || replacement.appId !== installation.appId ||
        replacement.artifactHash !== reclamation.replacement || replacement.startedAt !== reclamation.replacementStartedAt ||
        replacement.confirmedAt > reclamation.startedAt) throw new Error('续签回收替代安装原件不匹配。')
  }
  return { directory, manifest, trash, ...installation }
}

/** Generic archive consumers can distinguish a validated, intentionally reclaimed maintenance App. */
export function renewalReclamation(root, relative) {
  if (!archivePattern.test(relative ?? '')) return undefined
  const manifest = read(path.join(archivePath(root, relative), 'release.json'))
  if (manifest.stage !== 'signature-maintenance') return undefined
  const row = index(root).records.find(row => row.archive === relative)
  if (!row?.reclamation) return undefined
  checked(root, row)
  return row.reclamation
}

/** Shared validation for both the current-device pointer and saved historical replacement proofs. */
function verifyInstallationEvent(root, event) {
  if (!event || !stamp(event) || !digest(event.artifactHash) || event.appId !== 'com.mybill.offline' ||
      !/^[a-fA-F0-9-]{20,64}$/.test(event.deviceId ?? '')) throw new Error('替代安装登记字段无效。')
  if (event.kind === 'renewal') {
    const directory = archivePath(root, event.archive), manifestFile = path.join(directory, 'release.json')
    const manifest = read(manifestFile)
    if (!digest(event.manifestHash) || sha(fs.readFileSync(manifestFile)) !== event.manifestHash ||
        manifest.stage !== 'signature-maintenance' || manifest.artifactHash !== event.artifactHash)
      throw new Error('替代续签安装原始清单不匹配。')
    verifyMetadata(directory, manifest)
    const found = facts(directory, manifest)
    if (Object.keys(identity(found)).some(field => event[field] !== found[field]))
      throw new Error('替代续签安装登记与原件不一致。')
  } else if (event.kind === 'candidate' || event.kind === 'worktree') {
    const development = event.kind === 'worktree'
    const proofPath = development ? /^\.local\/ios\/maintenance\/dev-install-[A-Za-z0-9]+\/installation\.json$/ : /^\.local\/ios\/acceptance\/install-[A-Za-z0-9]+\/installation\.json$/
    if (!proofPath.test(event.proof?.file ?? ''))
      throw new Error('当前候选安装缺少受管原件。')
    const file = path.join(root, event.proof.file), receipt = read(file), payload = receipt.payload
    if (sha(fs.readFileSync(file)) !== event.proof.sha256 || payload?.status !== (development ? 'development-launched' : 'launched') ||
        payload.artifactHash !== event.artifactHash || payload.deviceHash !== sha(event.deviceId) ||
        payload.startedAt !== event.startedAt || payload.completedAt !== event.confirmedAt ||
        !verify(null, Buffer.from(JSON.stringify(payload)), createPublicKey(event.proof.publicKey), Buffer.from(receipt.signature ?? '', 'base64')))
      throw new Error('当前候选安装登记与签名原件不一致。')
  } else throw new Error('当前安装登记类型未知。')
  return event
}

// 当前设备登记和历史替代证明的生命周期不同。只对当前开发安装要求包目录仍与回执匹配。
export function assertCurrentInstallations(root, index) {
  assertInstalledIndex(index)
  for (const event of index.records) assertCurrentInstallation(root, event)
}

function assertCurrentInstallation(root, event) {
  if (event.kind === 'renewal') {
    if (!archivePattern.test(event.archive ?? '')) throw new Error('续签安装路径无效。')
    return
  }
  verifyInstallationEvent(root, event)
  if (event.kind !== 'worktree') return
  const directory = developmentDirectory(root, event.build)
  const manifest = read(path.join(directory, 'release.json'))
  const candidate = read(path.join(directory, 'candidate.json'))
  if (manifest.stage !== 'worktree' || manifest.artifactId !== path.basename(directory) ||
      manifest.artifactHash !== event.artifactHash || candidate.artifactHash !== event.artifactHash ||
      candidate.deviceId !== event.deviceId || candidate.appId !== event.appId || candidate.workingTree !== true)
    throw new Error('开发安装与制品清单不匹配。')
}

export function developmentDirectory(root, build) {
  if (typeof build !== 'string' ||
      !/^\.local\/ios\/candidates\/[a-f0-9]{40}\/worktree-[0-9]+\.[0-9]+\.[0-9]+-[1-9][0-9]*-(?:personal|development|ad-hoc)\/[A-Za-z0-9-]+$/.test(build))
    throw new Error('开发安装缺少有效的包路径。')
  const directory = path.join(root, build)
  if (!fs.existsSync(directory) || fs.realpathSync(directory) !== directory || !fs.lstatSync(directory).isDirectory())
    throw new Error('开发安装包目录缺失或含链接。')
  return directory
}

function installedEvents(root, checks) {
  return installed(root).records.map(event => {
    assertCurrentInstallation(root, event)
    if (event.kind === 'renewal') {
      const item = checks.find(item => item.row.archive === event.archive)
      if (!item || Object.keys(identity(item.checked)).some(field => event[field] !== item.checked[field]))
        throw new Error('当前续签安装登记与原件不一致。')
      return renewalEvent(root, item.row, item.checked)
    }
    return { kind: event.kind, ...identity(event), proof: event.proof }
  })
}

/** A source reference from any retained release or unfinished signing operation is still live.
 * Own closeout history and the renewal index are associations, not permanent pins of every old App.
 */
function provenance(root, deadline) {
  const references = [], releases = path.join(root, '.local/ios/releases')
  let count = 0, nodes = 0, bytes = 0
  const until = Math.min(deadline, Date.now() + 2000)
  const guard = (entry = false) => {
    if (entry) count++
    if (count > 10000 || Date.now() >= until) throw new Error('制品引用扫描超限。')
  }
  const metadata = file => {
    guard(true)
    bytes += fs.statSync(file).size
    if (bytes > 32 * 1024 * 1024) throw new Error('制品引用元数据超过总大小上限。')
    const value = read(file)
    guard()
    return value
  }
  const collect = (value, depth = 0) => {
    guard()
    if (++nodes > 100000 || depth > 32) throw new Error('制品引用结构超限。')
    if (typeof value === 'string') {
      const file = path.resolve(root, value)
      if (file.startsWith(releases + path.sep)) references.push(file)
    } else if (Array.isArray(value)) value.forEach(entry => collect(entry, depth + 1))
    else if (value && typeof value === 'object') for (const [name, entry] of Object.entries(value)) {
      collect(name, depth + 1)
      collect(entry, depth + 1)
    }
  }
  const walk = (directory, depth) => {
    guard(true)
    if (fs.realpathSync(directory) !== directory) throw new Error('制品引用含链接。')
    if (depth === 3) {
      const file = path.join(directory, 'release.json')
      if (fs.existsSync(file)) {
        collect(metadata(file))
      }
      return
    }
    const names = fs.readdirSync(directory)
    guard()
    if (names.length > 10000) throw new Error('制品引用目录项超限。')
    for (const name of names) {
      guard(true)
      const file = path.join(directory, name)
      const stat = fs.lstatSync(file)
      if (stat.isDirectory()) walk(file, depth + 1)
      else if (stat.isFile() && file.endsWith('.json')) collect(metadata(file))
      else if (!stat.isFile() || !(/\.ipa(?:\.sha256)?$/.test(name) || name === '.DS_Store'))
        throw new Error('制品树出现未知对象。')
    }
  }
  if (fs.existsSync(releases)) walk(releases, 0)
  const temporary = path.join(root, '.local/ios/tmp/ai-agent')
  const temporaryNames = fs.existsSync(temporary) ? fs.readdirSync(temporary) : []
  guard()
  if (temporaryNames.length > 10000) throw new Error('未完成续签目录项超限。')
  for (const name of temporaryNames) {
    guard(true)
    if (!/^ios-command-[A-Za-z0-9]+$/.test(name)) continue
    const directory = path.join(temporary, name), file = path.join(directory, 'signature-renewal.json')
    if (fs.existsSync(file) && !fs.existsSync(path.join(directory, 'renewal-closeout.json'))) {
      const renewal = metadata(file)
      if (typeof renewal.originalArtifact !== 'string') throw new Error('未完成续签缺少原包归属。')
      references.push(path.resolve(root, renewal.originalArtifact))
    }
  }
  guard()
  return references
}

/** Read-only and fail-closed. Ordering uses actual installation start, never archive insertion order. */
export function planRenewalCleanup(root, { references, now = Date.now(), until = Infinity } = {}) {
  if (typeof references !== 'function') throw new Error('续签规划必须提供权威引用读取器，不能默认空引用。')
  const selected = [], rows = [], warnings = []
  try {
    const entries = index(root).records
    if (!entries.length) return { rows, selected, warnings }
    const checks = entries.map(row => {
      if (Date.now() >= until) throw new Error('续签规划超出本轮预算。')
      const result = { row, checked: checked(root, row) }
      if (Date.now() >= until) throw new Error('续签规划超出本轮预算。')
      return result
    })
    const current = new Map()
    for (const event of [...checks.map(item => renewalEvent(root, item.row, item.checked)), ...installedEvents(root, checks)]) {
      const previous = current.get(key(event))
      if (previous?.startedAt === event.startedAt && previous.artifactHash !== event.artifactHash)
        throw new Error('安装时序有歧义，保留续签包。')
      if (!previous || previous.startedAt < event.startedAt) current.set(key(event), event)
    }
    const external = references()
    if (!Array.isArray(external) || external.some(file => typeof file !== 'string' || !path.isAbsolute(file)))
      throw new Error('权威引用读取器返回值无效。')
    const refs = [...external, ...provenance(root, until)]
    for (const { row, checked: fact } of checks) {
      const replacement = current.get(key(fact)), directory = fact.directory
      const referenced = refs.some(ref => ref === directory || ref.startsWith(directory + path.sep) || directory.startsWith(ref + path.sep))
      const replaceable = replacement.startedAt > fact.startedAt && replacement.artifactHash !== row.artifactHash
      const reclaimable = row.reclamation?.state !== 'reclaimed' && replaceable && !referenced && Date.parse(row.profileExpiresAt) <= now
      const item = { archive: row.archive, artifactHash: row.artifactHash, deviceId: fact.deviceId,
        appId: fact.appId, replacement: replacement.artifactHash, replacementStartedAt: replacement.startedAt,
        replacementInstallation: replacement,
        expired: Date.parse(row.profileExpiresAt) <= now, protected: !replaceable || referenced,
        state: row.reclamation?.state ?? 'ready' }
      rows.push(item)
      if (reclaimable) selected.push(item)
    }
  } catch (error) {
    selected.length = 0
    warnings.push('续签回收停止，原包保留：' + error.message)
  }
  return { rows, selected, warnings }
}

/** Same lock/batch/deadline as ordinary artifact maintenance; only the old App directory is removed. */
export function applyRenewalCleanup(root, plan, { references, until = Date.now() + 10000, limit = 20 } = {}) {
  if (typeof references !== 'function') throw new Error('续签执行必须提供权威引用读取器，不能默认空引用。')
  const lock = path.join(root, '.local/ios/tmp/ai-agent/ios-command.lock/owner.json')
  if (!fs.existsSync(lock) || read(lock).pid !== process.pid) throw new Error('续签回收必须持有本轮原生命令锁。')
  const reclaimed = [], errors = []
  for (const target of plan.selected.slice(0, Math.max(0, limit))) {
    if (Date.now() >= until) break
    try {
      const refreshed = planRenewalCleanup(root, { references, until })
      if (refreshed.warnings.length) throw new Error(refreshed.warnings.join('；'))
      const fresh = refreshed.selected.find(row => row.archive === target.archive)
      if (Date.now() >= until) break
      if (!fresh || fresh.artifactHash !== target.artifactHash) continue
      const registry = index(root), row = registry.records.find(row => row.archive === target.archive), fact = checked(root, row)
      const app = path.join(fact.directory, 'App.app'), trash = path.join(fact.directory, fact.trash)
      if (!row.reclamation) {
        const stat = fs.lstatSync(app)
        row.reclamation = { state: 'retiring', ino: stat.ino, dev: stat.dev, trash: fact.trash,
          manifestHash: sha(fs.readFileSync(path.join(fact.directory, 'release.json'))),
          artifactHash: row.artifactHash, original: fact.manifest.maintenance.original,
          replacement: fresh.replacement, replacementStartedAt: fresh.replacementStartedAt,
          replacementInstallation: fresh.replacementInstallation,
          startedAt: Date.now() }
        writeJson(renewalIndex(root), registry)
      }
      if (Date.now() >= until) break
      if (fs.existsSync(app) && fs.existsSync(trash)) throw new Error('续签回收路径冲突。')
      const remaining = fs.existsSync(app) ? app : fs.existsSync(trash) ? trash : undefined
      if (remaining) {
        const stat = fs.lstatSync(remaining)
        if (fs.realpathSync(remaining) !== remaining || stat.ino !== row.reclamation.ino || stat.dev !== row.reclamation.dev)
          throw new Error('待回收 App 身份已变化。')
        const expected = new Map(fact.manifest.files.filter(file => file.path.startsWith('App.app/'))
          .map(file => [file.path.slice('App.app/'.length), file]))
        for (const file of archiveFiles(remaining)) {
          const original = expected.get(file.path)
          if (!original || file.sha256 !== original.sha256 || file.bytes !== original.bytes || file.mode !== original.mode)
            throw new Error('待回收 App 出现未知或变化文件。')
        }
        if (Date.now() >= until) break
        if (remaining === app) fs.renameSync(app, trash)
        fs.rmSync(trash, { recursive: true })
      }
      row.reclamation.state = 'reclaimed'
      row.reclamation.completedAt = Date.now()
      writeJson(renewalIndex(root), registry)
      reclaimed.push(row.archive)
    } catch (error) { errors.push({ path: target.archive, error: error.message }) }
  }
  return { reclaimed, errors, remaining: Math.max(0, plan.selected.length - reclaimed.length) }
}
