import fs from 'node:fs'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import os from 'node:os'
import { writeJson, inputHash } from './ios-verification.mjs'
import { equivalentCaseInputs, equivalentSuiteInputs } from './ios-equivalent-evidence.mjs'
import { measurementInputs } from './ios-evidence-inputs.mjs'
import { compactRegisteredReports, reportPayload } from './ios-report-storage.mjs'
import { withValidationAnalysis } from './ios-validation-policy.mjs'
import { assertMeasurement } from './ios-local-measurement.mjs'
import { assertCapacityMeasurement } from './ios-capacity-registration.mjs'
import { planRenewalCleanup, applyRenewalCleanup } from './ios-renewal-cleanup.mjs'

const GiB = 1024 ** 3, day = 86400000
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const directory = root => path.join(root, '.local/ios/maintenance')
const indexPath = root => path.join(directory(root), 'artifacts.json')
const validLocation = (relative, kind) => kind === 'cache'
  ? /^\.local\/ios\/(?:DerivedData|SourcePackages)$/.test(relative) || /^\.local\/ios\/tmp\/ai-agent\/ios-debug-[A-Za-z0-9]+\/DerivedData$/.test(relative)
  : kind === 'session' ? /^\.local\/ios\/tmp\/ai-agent\/ios-debug-[A-Za-z0-9]+$/.test(relative)
  : kind === 'candidate' ? /^\.local\/ios\/candidates\/[a-f0-9]{40}\/[^/]+\/(?:\.pending-)?[A-Za-z0-9-]+$/.test(relative)
  : ['log', 'xcresult', 'attachment'].includes(kind) &&
    !relative.split('/').includes('ios-ci-local-index') &&
    new RegExp('^\\.local/ios/tmp/ai-agent/(?:ios-debug-[A-Za-z0-9]+/)?' +
      '(?:run-[A-Za-z0-9]+|native-[A-Za-z0-9]+|ios-(?:check|invocation|command|full)-[A-Za-z0-9]+|ios-ci-[A-Za-z0-9-]+)' +
      (kind === 'log' ? '$' : kind === 'xcresult' ? '/[^/]+\\.xcresult$' : '/(?:coverage|screenshots|[^/]+\\.(?:png|jpe?g)|(?:[a-z][a-z0-9-]+/)?reports/[^/]+-coverage-(?:final|summary)\\.json)$')).test(relative)
const plain = file => {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('产物元数据不能是链接。')
  if (fs.statSync(file).size > 16 * 1024 * 1024) throw new Error('产物元数据超过上限。')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

export function artifactPolicy(root) {
  const p = plain(path.join(root, 'config/ios-artifacts.json'))
  if (p.schema !== 1 || ['cache', 'session', 'log', 'xcresult', 'candidate'].some(k => !p[k]) ||
      p.cache.targetGiB >= p.cache.limitGiB || p.releaseWarningGiB >= p.releaseStopGiB ||
      Object.values(p).some(value => typeof value === 'number' && (!Number.isFinite(value) || value <= 0)) ||
      ['cache', 'session', 'log', 'xcresult', 'candidate'].some(k => Object.values(p[k]).some(n => !Number.isFinite(n) || n <= 0)))
    throw new Error('产物保留策略无效。')
  return p
}

/** Registrations stay inside permitted artifact trees; historical adoption has a separate explicit entry.
 * Directory identity lives outside sealed evidence; no marker is added to an immutable report.
 */
function ownedPath(root, relative, verifiedParents) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.includes('\\') ||
      relative.split('/').some(p => !p || p === '.' || p === '..') ||
      !relative.startsWith('.local/ios/') || /(?:^|\/)(?:web|releases|acceptance|deliveries)(?:\/|$)/.test(relative) ||
      ['.local/ios', '.local/ios/tmp', '.local/ios/tmp/ai-agent', '.local/ios/maintenance'].includes(relative))
    throw new Error('清理目标不属于可登记的 iOS 产物。')
  const absolute = path.join(root, relative)
  let current = root
  for (const part of relative.split('/')) {
    current = path.join(current, part)
    if (verifiedParents?.has(current)) continue
    if (fs.existsSync(current)) {
      if (fs.lstatSync(current).isSymbolicLink() || fs.realpathSync(current) !== current)
        throw new Error('清理路径不能穿过链接。')
      verifiedParents?.add(current)
    }
  }
  return absolute
}

function load(root) {
  const file = indexPath(root)
  if (!fs.existsSync(file)) return { schema: 1, records: [] }
  const index = plain(file)
  if (index.schema !== 1 || !Array.isArray(index.records) || index.records.length > 10000 ||
      new Set(index.records.map(r => r.id)).size !== index.records.length) throw new Error('产物登记损坏，停止清理。')
  // Deduplicate ancestor checks within this synchronous index read only. Each new
  // plan and each destructive operation revalidates paths from a fresh boundary.
  const verifiedParents = new Set()
  for (const row of index.records) {
    ownedPath(root, row.path, verifiedParents)
    if (!uuid.test(row.id ?? '') || !Number.isSafeInteger(row.ino) || !Number.isSafeInteger(row.dev) ||
        !validLocation(row.path, row.kind) ||
        !Number.isSafeInteger(row.usedAt) || !['active', 'ready', 'retiring', 'deleted'].includes(row.state))
      throw new Error('产物登记字段无效，停止清理。')
  }
  return index
}

function withIndex(root, action) {
  const base = directory(root)
  fs.mkdirSync(base, { recursive: true, mode: 0o700 })
  if (fs.realpathSync(base) !== base) throw new Error('产物登记目录不能是链接。')
  const lock = path.join(base, 'index.lock')
  fs.mkdirSync(lock)
  try {
    const index = load(root), result = action(index)
    const retired = index.records.filter(r => r.state === 'deleted').sort((a, b) => b.usedAt - a.usedAt)
    if (retired.length > 200) {
      const keep = new Set(retired.slice(0, 200).map(r => r.id))
      index.records = index.records.filter(r => r.state !== 'deleted' || keep.has(r.id))
      index.retiredCount = (index.retiredCount ?? 0) + retired.length - keep.size
    }
    writeJson(indexPath(root), index)
    return result
  } finally { fs.rmdirSync(lock) }
}

export function registerArtifact(root, relative, { kind, active = true, protected: pinned = false, failed = false, input } = {}) {
  if (!validLocation(relative, kind)) throw new Error('该路径不是此类产物的受管生成位置。')
  const absolute = ownedPath(root, relative), stat = fs.lstatSync(absolute)
  if (!['cache', 'session', 'log', 'xcresult', 'attachment', 'candidate'].includes(kind) || (!stat.isFile() && !stat.isDirectory()) ||
      input !== undefined && !/^[a-f0-9]{64}$/.test(input))
    throw new Error('产物类型无效。')
  return withIndex(root, index => {
    const existing = index.records.find(r => r.path === relative && r.state !== 'deleted')
    if (existing) {
      if (existing.ino !== stat.ino || existing.dev !== stat.dev || existing.state === 'retiring') throw new Error('产物被替换或正在清理。')
      existing.usedAt = Date.now()
      return existing.id
    }
    if (index.records.filter(r => r.state !== 'deleted').length >= 10000) throw new Error('受保护产物登记达到上限，请先核对归档；不删除有效证据。')
    const record = { id: randomUUID(), path: relative, kind, ino: stat.ino, dev: stat.dev,
      state: active ? 'active' : 'ready', usedAt: Date.now(), pinned, failed, ownerPid: process.pid,
      ...(input ? { input } : {}) }
    index.records.push(record)
    return record.id
  })
}

/** Shared discovery preserves the same attachment whitelist for producers and explicit initialization. */
export function resultBundleLocations(root, relative) {
  const parent = ownedPath(root, relative), names = fs.readdirSync(parent), locations = []
  for (const name of names.filter(n => n.endsWith('.xcresult') || /^(?:coverage|screenshots)$|\.(?:png|jpe?g)$/.test(n)))
    locations.push({ path: relative + '/' + name, kind: name.endsWith('.xcresult') ? 'xcresult' : 'attachment' })
  const reports = ['reports']
  if (names.includes('ci-plan.json')) {
    const plan = plain(path.join(parent, 'ci-plan.json'))
    for (const suite of plan.suites ?? []) {
      if (!/^[a-z][a-z0-9-]*$/.test(suite.name ?? '')) throw new Error('附件登记的套件路径无效。')
      reports.push(suite.name + '/reports')
    }
  }
  for (const report of reports) {
    const directory = ownedPath(root, relative + '/' + report)
    if (!fs.existsSync(directory)) continue
    for (const name of fs.readdirSync(directory).filter(n => /-coverage-(?:final|summary)\.json$/.test(n)))
      locations.push({ path: relative + '/' + report + '/' + name, kind: 'attachment' })
  }
  return locations
}

export function registerResultBundles(root, relative, failed) {
  for (const entry of resultBundleLocations(root, relative))
    registerArtifact(root, entry.path, { kind: entry.kind, active: false, failed })
}

/** Full Shell receives a directory freshly allocated by its parent, never an external environment path. */
export function assertRegisteredArtifact(root, relative, ownerPid) {
  const row = load(root).records.find(r => r.path === relative && r.state === 'active')
  const stat = fs.lstatSync(ownedPath(root, relative))
  if (!row || row.ownerPid !== ownerPid || row.ino !== stat.ino || row.dev !== stat.dev)
    throw new Error('完整流程产物缺少本轮登记或归属不符。')
}

/** Reusing a known cache/session leases it before daily maintenance. Legacy paths are not adopted. */
export function leaseArtifact(root, relative) {
  return leaseArtifactInputs(root, [relative])[0]
}

/** Lease command inputs before maintenance, including a reused session's child cache.
 * Unknown legacy paths stay outside ownership; interrupted leases are not stolen.
 */
export function leaseArtifactInputs(root, relatives) {
  if (!fs.existsSync(indexPath(root))) return []
  return withIndex(root, index => {
    const rows = index.records.filter(row => row.state !== 'deleted' && relatives.some(relative =>
      row.path === relative || row.kind === 'cache' && row.path.startsWith(relative + '/')))
    for (const row of rows) {
      const stat = fs.lstatSync(ownedPath(root, row.path))
      if (row.state === 'retiring' || row.state === 'active' && row.ownerPid !== process.pid ||
          stat.ino !== row.ino || stat.dev !== row.dev) throw new Error('产物身份或租约变化，拒绝复用。')
    }
    for (const row of rows) {
      row.state = 'active'
      row.ownerPid = process.pid
      row.usedAt = Date.now()
    }
    return rows.map(row => row.id)
  })
}

export function closeArtifactSession(root, relative) {
  if (!fs.existsSync(indexPath(root))) return
  withIndex(root, index => {
    const row = index.records.find(r => r.path === relative && r.kind === 'session' && r.state !== 'deleted')
    const closed = [row, ...index.records.filter(r => r.kind === 'cache' && r.path.startsWith(relative + '/'))].filter(Boolean)
    if (closed.some(record => record.state === 'active' && record.ownerPid !== process.pid))
      throw new Error('不能关闭其他任务租用的会话产物。')
    for (const record of closed) {
      record.state = 'deleted'
      record.deletedReason = 'session-close'
      record.closedByPid = process.pid
    }
  })
}

function closedByThisSession(root, record) {
  return record?.state === 'deleted' && record.deletedReason === 'session-close' &&
    record.closedByPid === process.pid && ['session', 'cache'].includes(record.kind) &&
    (record.kind === 'session' || !fs.existsSync(ownedPath(root, record.path)))
}

/** Borrowing never changes the producer's result, completion or immutable input.
 * Only this process's lease (or its own completed session-close) may be released.
 */
export function releaseArtifact(root, id) {
  withIndex(root, index => {
    const record = index.records.find(row => row.id === id)
    if (closedByThisSession(root, record)) return
    if (!record || !['active', 'ready'].includes(record.state) || record.ownerPid !== process.pid)
      throw new Error('未知或不属于本轮的产物租约。')
    if (record.state === 'ready') return
    record.state = 'ready'
    record.usedAt = Date.now()
  })
}

/** Producer completion requires an explicit outcome. An earlier failure remains latched;
 * a successful borrower or another group cannot rewrite it as a successful production.
 */
export function finishArtifact(root, id, { failed, protected: pinned } = {}) {
  if (typeof failed !== 'boolean') throw new Error('生产终态必须显式指定结果；借用结束使用租约释放。')
  withIndex(root, index => {
    const record = index.records.find(r => r.id === id)
    if (closedByThisSession(root, record)) return
    if (!record || !['active', 'ready'].includes(record.state) || record.ownerPid !== process.pid)
      throw new Error('未知、已回收或不属于本轮的产物。')
    record.state = 'ready'
    record.completed = true
    record.failed ||= failed
    record.usedAt = Date.now()
    if (pinned !== undefined) record.pinned = pinned
  })
}

export function moveArtifact(root, id, relative) {
  const stat = fs.lstatSync(ownedPath(root, relative))
  withIndex(root, index => {
    const row = index.records.find(r => r.id === id)
    if (!row || row.state !== 'active' || stat.ino !== row.ino || stat.dev !== row.dev) throw new Error('产物发布身份不符。')
    row.path = relative
  })
}

/** A successful promotion leaves the reclaimable registry; releases are permanently outside gc. */
export function publishArtifact(root, id, relative, { resume = false } = {}) {
  if (!relative.startsWith('.local/ios/releases/') || path.normalize(relative) !== relative || relative.includes('..'))
    throw new Error('正式制品发布路径无效。')
  const file = path.join(root, relative), stat = fs.lstatSync(file)
  if (fs.realpathSync(file) !== file) throw new Error('正式制品路径不能是链接。')
  withIndex(root, index => {
    const row = index.records.find(r => r.id === id)
    if (row?.state === 'deleted' && row.publishedPath === relative && row.ino === stat.ino && row.dev === stat.dev) return
    if (resume && row?.state === 'ready' && row.failed && row.ownerPid !== process.pid) {
      try { process.kill(row.ownerPid, 0); throw new Error('归档原生产进程仍存在。') }
      catch (error) { if (error.code !== 'ESRCH') throw error }
    }
    if (!row || !(row.state === 'active' || resume && row.state === 'ready' && row.failed) ||
        row.ino !== stat.ino || row.dev !== stat.dev) throw new Error('正式制品发布归属不符。')
    row.state = 'deleted'
    row.publishedPath = relative
  })
}

/** Only a verified immutable maintenance archive can release its source directory's pin.
 * Neither failure state nor evidence timestamps are cleared by this administrative closeout.
 */
export async function releaseArchivedArtifact(root, relative, archive) {
  const { verifyReleaseArchive } = await import('./ios-release.mjs')
  const destination = path.relative(root, archive)
  if (!/^\.local\/ios\/releases\/[a-f0-9]{40}\/[^/]+\/[a-f0-9-]{36}$/.test(destination))
    throw new Error('解除临时保护需要本项目的永久制品归档。')
  const manifest = verifyReleaseArchive(archive)
  if (manifest.stage !== 'signature-maintenance' || manifest.maintenance?.sourceDirectory !== relative)
    throw new Error('永久归档与临时保护目录不匹配。')
  withIndex(root, index => {
    const row = index.records.find(r => r.path === relative && r.state !== 'deleted')
    const stat = fs.lstatSync(ownedPath(root, relative))
    if (!row || row.kind !== 'log' || !(row.state === 'ready' || row.state === 'active' && row.ownerPid === process.pid) || !row.completed ||
        row.ino !== stat.ino || row.dev !== stat.dev) throw new Error('维护目录未完成或归属已变化。')
    row.pinned = false
    row.archivedAt = destination
  })
}

/** Explicit historical initialization only; normal gc never discovers/adopts arbitrary directories. */
export function adoptHistoricalArtifacts(root, entries) {
  withIndex(root, index => {
    for (const entry of entries) {
      const absolute = ownedPath(root, entry.path), stat = fs.lstatSync(absolute)
      if (!validLocation(entry.path, entry.kind) || !(stat.isDirectory() || entry.kind === 'attachment' && stat.isFile()) ||
          !Number.isSafeInteger(entry.usedAt) || entry.usedAt <= 0 || entry.usedAt > Date.now() ||
          typeof entry.failed !== 'boolean' || stat.ino !== entry.ino || stat.dev !== entry.dev)
        throw new Error('历史初始化对象已经变化。')
      if (index.records.some(row => row.path === entry.path && row.state !== 'deleted')) continue
      index.records.push({ id: randomUUID(), path: entry.path, kind: entry.kind,
        ino: stat.ino, dev: stat.dev, state: 'ready', usedAt: entry.usedAt,
        pinned: false, failed: entry.failed, completed: true, ownerPid: process.pid,
        initialized: true })
    }
    if (index.records.length > 10000) throw new Error('历史登记超过上限，未写入。')
  })
}

/** Bounded, symlink-rejecting scan. A failure protects the entire object; no partial size is accepted. */
function size(file, until, count = { n: 0 }) {
  if (Date.now() > until || ++count.n > 200000) throw new Error('产物扫描超出预算，保留对象。')
  const stat = fs.lstatSync(file)
  // Never follow interior links. Recursive rm unlinks them; referenced external files are untouched.
  if (stat.isSymbolicLink()) return stat.size
  if (stat.isFile()) {
    // 仅报告按分配块计费。共享块保守地逐路径计算，容量准入及其他产物仍按原大小。
    if (count.reports && stat.blocks > 0 && stat.blocks * 512 < stat.size && reportPayload(file))
      return stat.blocks * 512
    return stat.size
  }
  if (!stat.isDirectory()) throw new Error('产物含特殊文件，保留对象。')
  return fs.readdirSync(file).reduce((n, name) => n + size(path.join(file, name), until, count), 0)
}

/** Maintained and archived Markdown may explicitly retain original local evidence.
 * Only literal temporary evidence and release paths are roots; no glob expansion, external traversal or document edits.
 */
function documentedArtifacts(root) {
  const paths = [], until = Date.now() + 2000
  let bytes = 0, count = 0
  const scan = file => {
    if (!fs.existsSync(file)) return
    if (Date.now() > until || ++count > 1000) throw new Error('文档证据引用扫描超限，保留产物。')
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink()) throw new Error('文档证据引用路径含链接，保留产物。')
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) scan(path.join(file, name))
    } else if (file.endsWith('.md')) {
      bytes += stat.size
      if (bytes > 8 * 1024 * 1024) throw new Error('文档证据引用超过大小上限，保留产物。')
      const text = fs.readFileSync(file, 'utf8')
      paths.push(...text.matchAll(/\.local\/ios\/(?:tmp\/ai-agent|releases)\/[^\s`"'<>\]\)]+/g).map(match => match[0]))
    }
  }
  for (const relative of ['README.md', 'AGENTS.md', 'DESIGN.md', 'agent-works']) scan(path.join(root, relative))
  return paths
}

// Path indexes are rebuilt for every plan; no evidence or protection decision is cached.
function ancestors(file, includeSelf = true) {
  const values = []
  for (let current = includeSelf ? file : path.dirname(file);;) {
    values.push(current)
    const parent = path.dirname(current)
    if (parent === current) return values
    current = parent
  }
}

function referenceIndex(references) {
  const exact = new Set(references), parents = new Set()
  for (const file of exact) for (const parent of ancestors(file, false)) parents.add(parent)
  return {
    descendant: file => exact.has(file) || parents.has(file),
    ancestor: file => ancestors(file).some(parent => exact.has(parent)),
  }
}

function logOwners(root, records) {
  const logs = new Map(records.filter(row => row.kind === 'log').map(row => [path.join(root, row.path), row]))
  return file => ancestors(file, false).map(parent => logs.get(parent)).find(Boolean)
}

// restoreCommonChecks 每次复用都会再加一层序号，collectEvidence 另加角色和序号。
// 只识别这两种复制目录中的已知测试载荷，其他 JSON（包括 coverage-proof）仍需追踪。
function testPayload(file, base) {
  const name = path.basename(file)
  return name === 'coverage' || reportPayload(file.startsWith(base + path.sep) ? file : name)
}

/** All durable failure/attempt indexes and acceptance references are protection roots.
 * Unknown/malformed roots stop deletion; gc never rewrites them to make an old success usable.
 */
function protectionRoots(root, records, obsolete) {
  const base = path.join(root, '.local/ios/tmp/ai-agent'), roots = new Set(), hard = new Set()
  const installations = new Map()
  const ownerOf = logOwners(root, records)
  const obsoleteAttachments = new Set(records.filter(row => ['xcresult', 'attachment'].includes(row.kind) &&
    ancestors(row.path, false).some(parent => obsolete.has(parent))).map(row => path.join(root, row.path)))
  const obsoleteAttachment = file => ancestors(file).some(parent => obsoleteAttachments.has(parent))
  const prefix = path.join(root, '.local/ios') + path.sep
  const boundaries = new Set(['.local/ios', '.local/ios/tmp', '.local/ios/tmp/ai-agent', '.local/ios/releases', '.local/ios/candidates']
    .map(relative => path.join(root, relative)))
  const visit = (value, omitObsoleteAttachments = false) => {
    if (typeof value === 'string') {
      // 普通字段名、状态和摘要不可能指向 iOS 子路径。
      if (!value.includes(path.sep)) return
      const original = /^(?:ios-[A-Za-z0-9-]+|native-[A-Za-z0-9]+)\//.test(value) &&
        !value.split('/').some(part => part === '..')
      const file = original ? path.resolve(base, value) : path.isAbsolute(value) ? value : path.resolve(root, value)
      if (file.startsWith(prefix) && !boundaries.has(file) &&
          !(omitObsoleteAttachments && obsoleteAttachment(file))) {
        roots.add(file)
        if (!omitObsoleteAttachments) hard.add(file)
      }
    } else if (Array.isArray(value)) value.forEach(entry => visit(entry, omitObsoleteAttachments))
    else if (value && typeof value === 'object') for (const [key, entry] of Object.entries(value)) {
      visit(key, omitObsoleteAttachments);
      visit(entry, omitObsoleteAttachments)
    }
  }
  // 开发安装不写验收索引。实际在用的包及未完成启动登记的包仍受保护。
  const maintenance = directory(root)
  if (fs.existsSync(maintenance)) {
    for (const name of fs.readdirSync(maintenance)) {
      const installed = name === 'installed-apps.json'
      if (!installed && !/^dev-install-[A-Za-z0-9]+\.json$/.test(name)) continue
      const data = plain(path.join(maintenance, name))
      visit(data)
      // 只标注登记直接指向的开发包。引用仍按统一路径规则保护，不据此推断手机状态。
      const entries = installed ? data?.records : [data]
      if (!Array.isArray(entries)) continue
      for (const entry of entries) {
        if (typeof entry?.build !== 'string') continue
        const reasons = installations.get(entry.build) ?? new Set()
        reasons.add(installed ? 'installation-record' : 'pending-installation')
        installations.set(entry.build, reasons)
      }
    }
  }
  for (const reference of documentedArtifacts(root)) visit(reference)
  const state = path.join(base, 'ios-verification-state.json')
  if (fs.existsSync(state)) {
    const value = plain(state)
    visit(value, true)
    for (const failure of Object.values(value.localFailures ?? {}))
      if (!Number.isSafeInteger(failure.repairedAt) || failure.repairedAt <= failure.completedAt) visit(failure)
  }
  for (const location of [path.join(base, 'ios-ci-local-index'), path.join(root, '.local/ios/acceptance'), path.join(root, '.local/ios/deliveries')]) {
    if (!fs.existsSync(location)) continue
    if (fs.realpathSync(location) !== location) throw new Error('证据索引路径不安全。')
    for (const name of fs.readdirSync(location).filter(name => name.endsWith('.json')))
      visit(plain(path.join(location, name)), location === path.join(base, 'ios-ci-local-index'))
  }
  // Formal receipts refer to original runs through nested report manifests. Follow that graph,
  // not just the top-level index, while excluding rebuildable binaries and database fixtures.
  const visited = new Map(), until = Date.now() + 5000
  let bytes = 0
  const scan = (file, depth = 0, force = hard.has(file)) => {
    if (visited.has(file) && (!force || visited.get(file)) || !fs.existsSync(file)) return
    if (file.split(path.sep).some(part => /\.(?:app|xcarchive|xcresult|framework|dSYM)$/.test(part) ||
      ['DerivedData', 'SourcePackages', 'ui-baseline'].includes(part))) return
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink() || fs.realpathSync(file) !== file) throw new Error('证据引用包含链接，保留产物。')
    // 保留载荷路径对所属运行的保护，不将断言和源码映射当成引用清单。
    if (testPayload(file, base)) return
    // Logs/screenshots are protected by their owning run, but cannot add JSON reference edges.
    if (stat.isFile() && !file.endsWith('.json')) return
    if (Date.now() > until || visited.size > 10000 || depth > 8)
      throw new Error(`证据引用扫描超限（数量=${visited.size}, 深度=${depth}, 超时=${Date.now() > until}），保留产物：${path.relative(root, file)}`)
    visited.set(file, force)
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) {
        // Receipt origins enumerate original files. Follow the protocol manifests rather than
        // recursively treating coverage, fixture data and every copied report as pointer metadata.
        if (['result.json', 'receipt.json', 'ci-plan.json', 'ci-result.json', 'local-readiness.json',
          'local-measurement.json', 'timings.json', 'test-context.json', 'boot-readiness.json',
          'release.json', 'candidate.json'].includes(name) || /^group-.*\.json$/.test(name)) scan(path.join(file, name), depth + 1, force)
        else {
          const receipt = path.join(file, name, 'receipt.json')
          if (fs.existsSync(receipt)) scan(receipt, depth + 1, force)
        }
      }
    } else if (stat.isFile() && file.endsWith('.json')) {
      bytes += stat.size
      if (bytes > 32 * 1024 * 1024) throw new Error('证据引用元数据超限，保留产物：' + path.relative(root, file))
      const owner = ownerOf(file)
      visit(plain(file), !force && Boolean(owner && obsolete.has(owner.path)))
    }
  }
  for (const file of roots) scan(file)
  // A hard reference may be discovered after a soft scan of the same manifest.
  for (const file of hard) scan(file, 0, true)
  return { references: roots, hard, installations }
}

/** Obsolescence only releases supplemental bulk, never reports, logs or failure routing.
 * Scoped App/UI identities use the same accepted aliases as the existing consumer.
 * Mixed current/stale targets, missing/corrupt metadata and failed attempts stay protected.
 */
// Rechecks within one cleanup command share only source-derived aliases. References,
// failures and object identities are always read again. Source changes select a new cache.
const obsolescenceAliases = new Map()
function obsoleteSuccesses(root, records) {
  return withValidationAnalysis(root, () => resolveObsoleteSuccesses(root, records))
}

function resolveObsoleteSuccesses(root, records) {
  const obsolete = new Set()
  let current, measured, compatibilityInput
  const globalInput = () => current ??= inputHash(root)
  const caseCache = () => {
    const compatibility = path.join(root, 'config/ios-measurement-v1.json')
    if (compatibilityInput === undefined) {
      if (fs.existsSync(compatibility)) {
        plain(compatibility) // Validate the same plain-file boundary before hashing.
        compatibilityInput = createHash('sha256').update(fs.readFileSync(compatibility)).digest('hex')
      } else compatibilityInput = 'missing'
    }
    const key = root + '\0' + (measured ??= measurementInputs(root)) + '\0' + compatibilityInput
    if (!obsolescenceAliases.has(key)) {
      if (obsolescenceAliases.size >= 4) obsolescenceAliases.delete(obsolescenceAliases.keys().next().value)
      obsolescenceAliases.set(key, new Map())
    }
    return obsolescenceAliases.get(key)
  }
  const suiteInputs = suite => {
    const cache = caseCache(), key = 'suite:' + JSON.stringify(suite)
    if (!cache.has(key)) cache.set(key, equivalentSuiteInputs(root, suite))
    return cache.get(key)
  }
  // Historical initialization can contain thousands of reports for the same small
  // set of cases. Resolve their shared source graph once, without caching any result.
  const targets = new Set()
  for (const row of records.filter(r => r.kind === 'log' && r.state === 'ready' && !r.failed && !r.pinned)) {
    const directory = path.join(root, row.path)
    try {
      const file = path.join(directory, 'local-measurement.json')
      if (!fs.existsSync(file)) continue
      const measurement = plain(file), result = plain(path.join(directory, 'result.json'))
      if (measurement.kind === 'capacity' || result.status !== 'passed' || result.cancelled) continue
      assertMeasurement(measurement)
      for (const id of Object.keys(measurement.cases)) targets.add(id)
    } catch { /* Isolate malformed reports; their own attachments remain protected. */ }
  }
  if (targets.size) {
    try {
      const cache = caseCache(), missing = [...targets].filter(id => !cache.has(id))
      if (missing.length) for (const [id, aliases] of Object.entries(equivalentCaseInputs(root, missing))) cache.set(id, aliases)
    } catch { /* Per-report resolution remains the conservative fallback. */ }
  }
  for (const row of records.filter(r => r.kind === 'log' && r.state === 'ready' && !r.failed && !r.pinned)) {
    const base = path.join(root, row.path)
    try {
      const resultFile = path.join(base, 'result.json'), planFile = path.join(base, 'ci-plan.json')
      if (fs.existsSync(planFile)) {
        const plan = plain(planFile), final = plain(path.join(base, 'ci-result.json'))
        if (final.status !== 'passed' || final.plan !== plan.id || !Array.isArray(plan.suites) || !plan.suites.length) continue
        measured ??= measurementInputs(root)
        const stale = plan.suites.every(suite => {
          const receipt = plain(path.join(base, suite.name, 'receipt.json'))
          const group = plain(path.join(base, 'group-' + suite.runner + '.json'))
          if (receipt.status !== 'passed' || group.status !== 'passed' || receipt.plan !== plan.id || group.plan !== plan.id) return false
          const recorded = plan.measurementScopes?.[suite.name]
          return recorded ? /^[a-f0-9]{64}$/.test(recorded) && !suiteInputs(suite).includes(recorded) :
            /^[a-f0-9]{64}$/.test(plan.measurementInput ?? '') && plan.measurementInput !== measured
        })
        if (stale) obsolete.add(row.path)
      } else if (fs.existsSync(path.join(base, 'local-measurement.json'))) {
        const result = plain(resultFile), measurement = plain(path.join(base, 'local-measurement.json'))
        if (result.status !== 'passed' || result.cancelled) continue
        if (measurement.kind === 'capacity') {
          assertCapacityMeasurement(measurement)
          if (/^[a-f0-9]{64}$/.test(measurement.inputHash ?? '') && measurement.inputHash === result.inputHash &&
              measurement.inputHash !== globalInput()) obsolete.add(row.path)
        } else {
          assertMeasurement(measurement)
          const cases = measurement.cases, ids = cases && Object.keys(cases)
          if (!ids?.length || ids.some(id => !/^[a-f0-9]{64}$/.test(cases[id]))) continue
          const caseAliases = caseCache()
          const missing = ids.filter(id => !caseAliases.has(id))
          if (missing.length) for (const [id, aliases] of Object.entries(equivalentCaseInputs(root, missing)))
            caseAliases.set(id, aliases)
          const accepted = Object.fromEntries(ids.map(id => [id, caseAliases.get(id)]))
          if (ids.every(id => !accepted[id].includes(cases[id]))) obsolete.add(row.path)
        }
      } else {
        const result = fs.existsSync(resultFile) ? plain(resultFile) : undefined
        if (result && (result.status !== 'passed' || result.cancelled)) continue
        if (result?.scope === 'partial' && ['case', 'scenario'].includes(result.requested?.kind)) continue
        // A captured producer input is immutable; leasing an old report never refreshes it.
        const recorded = result?.inputHash ?? result?.check?.inputHash ?? (row.completed ? row.input : undefined)
        if (/^[a-f0-9]{64}$/.test(recorded ?? '') && recorded !== globalInput()) obsolete.add(row.path)
      }
    } catch { /* Cannot prove that every target is obsolete: keep its attachments. */ }
  }
  return obsolete
}

export function artifactProtection(root) {
  const index = load(root)
  return protectionRoots(root, index.records, obsoleteSuccesses(root, index.records))
}

// Discovery counts known legacy locations without adopting them or authorizing deletion.
function legacyLocations(root, known) {
  const legacy = []
  for (const relative of ['.local/ios/DerivedData', '.local/ios/SourcePackages']) {
    if (!known.has(relative) && fs.existsSync(path.join(root, relative))) legacy.push({ path: relative, kind: 'cache' })
  }
  const temporary = path.join(root, '.local/ios/tmp/ai-agent')
  if (fs.existsSync(temporary)) for (const name of fs.readdirSync(temporary).filter(n => /^ios-debug-[A-Za-z0-9]+$/.test(n))) {
    const relative = '.local/ios/tmp/ai-agent/' + name
    if (!known.has(relative) && fs.existsSync(path.join(root, relative, 'test-context.json')))
      legacy.push({ path: relative, kind: 'session' })
    const cache = relative + '/DerivedData'
    if (!known.has(cache) && fs.existsSync(path.join(root, cache))) legacy.push({ path: cache, kind: 'cache' })
  }
  return legacy
}

export function planArtifactCleanup(root, options) {
  return cleanupPlan(root, load(root), artifactPolicy(root), options)
}

function underDiskPressure(root, policy) {
  const { bavail, bsize } = fs.statfsSync(root)
  return bavail * bsize < policy.lowSpaceGiB * GiB
}

function protect(row, reason) {
  row.protected = true
  row.protectionReasons.push(reason)
}

function cleanupPlan(root, index, policy, { now = Date.now(), pressure = underDiskPressure(root, policy) } = {}) {
  const obsolete = obsoleteSuccesses(root, index.records)
  const { references, hard, installations } = protectionRoots(root, index.records, obsolete)
  const rows = [], warnings = [], until = Date.now() + 5000
  const failureFile = path.join(root, '.local/ios/tmp/ai-agent/ios-verification-state.json')
  const failures = fs.existsSync(failureFile) ? Object.values(plain(failureFile).localFailures ?? {}) : []
  const known = new Set(index.records.filter(r => r.state !== 'deleted').map(r => r.path))
  for (const row of legacyLocations(root, known)) {
    const absolute = ownedPath(root, row.path), stat = fs.lstatSync(absolute)
    index.records.push({ ...row, id: 'legacy:' + row.path, state: 'ready', usedAt: now,
      ino: stat.ino, dev: stat.dev, pinned: true, legacy: true })
  }
  let currentInput
  const standalone = index.records.filter(r => r.state !== 'deleted' && r.kind === 'log' &&
    fs.existsSync(path.join(root, r.path, 'result.json')))
  if (standalone.length) {
    try { currentInput = inputHash(root) }
    catch { /* Without proof of obsolescence, conservatively retain standalone verification reports. */ }
    for (const row of standalone) {
      const result = plain(path.join(root, row.path, 'result.json'))
      if (!currentInput || result.status === 'passed' &&
          (result.inputHash === currentInput || result.check?.inputHash === currentInput)) {
        references.add(path.join(root, row.path))
        // Invocation links and original command paths are needed by the compiler-proof consumer.
        const collect = value => {
          if (typeof value === 'string' && value.startsWith('.local/ios/')) references.add(path.resolve(root, value))
          else if (Array.isArray(value)) value.forEach(collect)
          else if (value && typeof value === 'object') Object.values(value).forEach(collect)
        }
        collect(result)
      }
    }
  }
  const referencePaths = referenceIndex(references), hardPaths = referenceIndex(hard)
  const ownerOf = logOwners(root, index.records)
  for (const record of index.records.filter(r => r.state !== 'deleted')) {
    const absolute = ownedPath(root, record.path)
    const row = { ...record, bytes: 0, protected: false, protectionReasons: [] }
    if (record.pinned) protect(row, record.legacy ? 'unregistered' : 'pinned')
    if (record.state === 'active') protect(row, 'active')
    let retainFailure = record.failed && !['cache', 'session'].includes(record.kind)
    if (record.kind === 'log' && obsolete.has(record.path)) protect(row, 'original-log')
    // Closing a simulator keeps its report tree; referenced reports do not pin the device itself.
    // Rebuildable caches are released by the existing close contract, even when old reports
    // contain compiler paths. Live leases, not historical path strings, protect those binaries.
    const supplemental = ['xcresult', 'attachment'].includes(record.kind)
    const owner = supplemental && ownerOf(absolute)
    const referenced = record.kind !== 'cache' && (referencePaths.descendant(absolute) ||
      !supplemental && referencePaths.ancestor(absolute))
    if ((record.kind !== 'session' && referenced) || (supplemental && hardPaths.ancestor(absolute))) {
      for (const reason of installations.get(record.path) ?? ['reference']) protect(row, reason)
    }
    if (owner?.state === 'active') protect(row, 'active-owner')
    if (owner?.failed) retainFailure = true
    // Success bundles follow the same all-target obsolescence proof as screenshots.
    // Failed xcresult keeps its separate, formally repaired + 30 day retention path.
    if (record.kind === 'attachment' || record.kind === 'xcresult' && !retainFailure) {
      if (!owner || !obsolete.has(owner.path)) protect(row, 'unconfirmed-obsolescence')
    }
    if (record.kind === 'xcresult' && retainFailure && !row.protected) {
      const original = path.dirname(absolute)
      const matching = failures.filter(f => path.resolve(root, f.run ?? '') === original)
      if (matching.length && matching.every(f => Number.isSafeInteger(f.repairedAt) && f.repairedAt > f.completedAt)) {
        row.resolvedAt = Math.max(...matching.map(f => f.repairedAt))
        retainFailure = now - Math.max(row.usedAt, row.resolvedAt) < policy.xcresult.resolvedFailureDays * day
      }
    }
    if (record.kind === 'candidate' && record.failed && !record.pruned && !row.protected) {
      const failedFile = path.join(absolute, 'failed.json')
      const valid = record.state === 'retiring' ? record.pruneOnly : fs.existsSync(failedFile) &&
        plain(failedFile).status === 'failed' && record.path.includes('/' + plain(failedFile).source?.commit + '/')
      if (valid && now - record.usedAt >= policy.candidate.failedDays * day) {
        retainFailure = false
        row.pruneOnly = true
      }
    }
    if (retainFailure) protect(row, 'failure')
    try {
      if (record.state !== 'retiring') {
        const stat = fs.lstatSync(absolute)
        if (stat.ino !== record.ino || stat.dev !== record.dev) throw new Error('产物身份变化。')
        if (record.kind === 'session') {
          const context = plain(path.join(absolute, 'test-context.json'))
          if (context.state === 'closed') continue
          if (context.kind !== 'ios-debug' || context.appId !== 'com.mybill.offline' ||
              !uuid.test(context.simulatorId ?? '') || !uuid.test(context.runId ?? '') || context.name !== '我的账单调试-' + context.runId)
            throw new Error('模拟器归属不符。')
          const device = path.join(os.homedir(), 'Library/Developer/CoreSimulator/Devices', context.simulatorId)
          row.bytes = fs.existsSync(device) ? size(device, until) : 0
        } else row.bytes = size(absolute, until, { n: 0, reports: ['log', 'attachment'].includes(record.kind) })
      }
    } catch (error) {
      protect(row, 'inspection-failed')
      warnings.push(record.path + ': ' + error.message)
    }
    rows.push(row)
  }
  // Avoid counting xcresult bytes twice, and never remove a parent that contains a protected child.
  const parents = new Map(rows.filter(row => row.kind === 'log').map(row => [row.path, { row, bytes: 0, protected: false }]))
  for (const child of rows) for (const prefix of ancestors(child.path, false)) {
    const parent = parents.get(prefix)
    if (parent) {
      parent.bytes += child.bytes
      parent.protected ||= child.protected
    }
  }
  for (const parent of parents.values()) {
    parent.row.bytes = Math.max(0, parent.row.bytes - parent.bytes)
    if (parent.protected) protect(parent.row, 'protected-child')
  }
  // 压力只放宽闲置时间和容量条件。普通规划也展示这个范围，避免把暂未入选误认为受保护。
  for (const row of rows) row.eligibleUnderPressure = !row.protected && ['ready', 'retiring'].includes(row.state)
  const selected = new Set(rows.filter(r => r.state === 'retiring' && r.eligibleUnderPressure).map(r => r.id))
  for (const kind of ['cache', 'session', 'log', 'xcresult', 'candidate']) {
    const group = rows.filter(r => (r.kind === kind || kind === 'log' && r.kind === 'attachment') &&
      r.state !== 'retiring').sort((a, b) => a.usedAt - b.usedAt)
    const rules = policy[kind]
    let bytes = group.reduce((n, r) => n + r.bytes, 0), count = group.length
    const target = (rules.targetGiB ?? rules.limitGiB ?? Infinity) * GiB
    const over = bytes > (rules.limitGiB ?? Infinity) * GiB || (kind === 'session' && count > rules.maxCount)
    for (const row of group) {
      if (!row.eligibleUnderPressure) continue
      const retentionDays = row.pruneOnly ? policy.candidate.failedDays : row.resolvedAt ? rules.resolvedFailureDays : rules.idleDays
      const expired = now - Math.max(row.usedAt, row.resolvedAt ?? 0) >= retentionDays * day
      if (!expired && !pressure && !(over && (bytes > target || kind === 'session' && count > rules.maxCount))) continue
      selected.add(row.id);
      bytes -= row.bytes;
      count--
    }
    if (bytes > (rules.limitGiB ?? Infinity) * GiB || kind === 'session' && count > rules.maxCount)
      warnings.push(kind + ' 超出预算，活动或受保护产物保留。')
  }
  const protectedBytes = rows.filter(r => r.protected && r.kind !== 'cache' && r.kind !== 'session').reduce((n, r) => n + r.bytes, 0)
  if (protectedBytes > policy.evidenceWarningGiB * GiB) warnings.push('受保护测试证据超过预警容量，未删除。')
  let releaseBytes = 0
  for (const kind of ['releases', 'candidates']) {
    const releases = path.join(root, '.local/ios', kind)
    if (!fs.existsSync(releases)) continue
    try { releaseBytes += size(releases, Date.now() + 5000) }
    catch (error) {
      warnings.push(error.message);
      releaseBytes = Infinity
    }
  }
  if (releaseBytes >= policy.releaseWarningGiB * GiB) warnings.push('候选及发布制品达到预警容量；原正式交付包不会自动删除。')
  const renewals = planRenewalCleanup(root, { references: () => [...references, ...hard], now })
  return { schema: 1, pressure, rows, selected: rows.filter(r => selected.has(r.id)),
    renewals, warnings: [...warnings, ...renewals.warnings], releaseBytes }
}

// 已自然到期的独立日志和附件不依赖前一项释放的容量。其他对象仍逐项重算，
// 包括仅因磁盘压力入选的对象、会话、父目录、失败修复和中断续作。
function retirementBatch(queue, plan, policy, now) {
  const parents = new Set(plan.rows.flatMap(row => ancestors(row.path, false)))
  const batch = []
  for (const row of queue) {
    const rules = row.kind === 'xcresult' ? policy.xcresult : policy.log
    if (!['log', 'attachment', 'xcresult'].includes(row.kind) || row.state !== 'ready' ||
        row.failed || row.resolvedAt || parents.has(row.path) || now - row.usedAt < rules.idleDays * day)
      return batch.length ? batch : [row]
    batch.push(row)
  }
  return batch
}

function isolateArtifact(root, fresh) {
  const original = ownedPath(root, fresh.path)
  const retired = path.join(path.dirname(original), '.gc-retiring-' + fresh.id)
  if (fs.existsSync(original)) {
    if (fs.existsSync(retired)) throw new Error('清理提交点冲突，保留两个路径。')
    const stat = fs.lstatSync(original)
    if (stat.ino !== fresh.ino || stat.dev !== fresh.dev) throw new Error('清理前产物被替换。')
    fs.renameSync(original, retired)
  }
  return { fresh, original, retired }
}

function removeIsolated({ fresh, original, retired }) {
  if (fs.existsSync(retired)) {
    const stat = fs.lstatSync(retired)
    if (stat.ino !== fresh.ino || stat.dev !== fresh.dev || fs.realpathSync(retired) !== retired) throw new Error('退役产物归属不符。')
    size(retired, Date.now() + 5000) // Reject links before recursive deletion, including after an interrupted attempt.
    if (fresh.pruneOnly) {
      // Failed staging is never a formal package: keep its original failure/logs, discard only reproducible bulk.
      for (const name of ['App.app', 'App.xcarchive', 'Export', 'Unpacked'])
        fs.rmSync(path.join(retired, name), { recursive: true, force: true })
      fs.renameSync(retired, original)
    } else fs.rmSync(retired, { recursive: true })
  }
}

/** 一次登记整批退役意图，先逐项核对身份并隔离，再删除。中断后仍按原有 retiring 路径续作。 */
function retireArtifacts(root, batch, snapshot, until, deleted, errors) {
  const retiring = new Map(batch.map(row => [row.id, row]))
  withIndex(root, index => {
    // 完整复查期间不长持登记锁。任何并发租约、归属或状态变化都使本次复查失效。
    if (JSON.stringify(index) !== snapshot) throw new Error('复查期间产物登记变化，保留本批产物。')
    for (const row of index.records) if (retiring.has(row.id)) {
      row.state = 'retiring'
      if (retiring.get(row.id).pruneOnly) row.pruneOnly = true
    }
  })
  const isolated = [], completed = new Set()
  let started = 0
  for (const row of batch) {
    if (Date.now() >= until) break
    started++
    try { isolated.push(isolateArtifact(root, row)) }
    catch (error) { errors.push({ path: row.path, error: error.message }) }
  }
  let deferred = 0
  for (const item of isolated) {
    // 已隔离的对象超出预算时保留退役登记，下次从隔离路径续作。
    if (Date.now() >= until) {
      deferred++
      continue
    }
    const row = item.fresh
    try {
      removeIsolated(item)
      completed.add(row.id)
    } catch (error) { errors.push({ path: row.path, error: error.message }) }
  }
  withIndex(root, index => {
    const pending = new Set(batch.slice(started).filter(row => row.state === 'ready').map(row => row.id))
    const removedParent = batch.length === 1 && completed.size && !batch[0].pruneOnly ? batch[0].path + '/' : undefined
    for (const row of index.records) {
      if (pending.has(row.id)) {
        row.state = 'ready'
        delete row.pruneOnly
      }
      if (completed.has(row.id) && row.pruneOnly) {
        row.state = 'ready'
        row.pruned = true
        delete row.pruneOnly
      } else if (completed.has(row.id) || removedParent && row.path.startsWith(removedParent)) row.state = 'deleted'
    }
  })
  for (const row of batch) if (completed.has(row.id)) deleted.push(row.path)
  return started - deferred
}

/** Call under the existing native command lock. Retiring intent precedes rename and survives partial rm. */
export async function applyArtifactCleanup(root, plan, { closeSession } = {}) {
  const lock = path.join(root, '.local/ios/tmp/ai-agent/ios-command.lock/owner.json')
  if (!fs.existsSync(lock) || plain(lock).pid !== process.pid) throw new Error('自动清理必须持有本轮原生命令锁。')
  const deleted = [], errors = []
  let processed = 0
  const until = Date.now() + 10000
  let queue = plan.selected.slice(0, 20)
  while (queue.length && Date.now() < until) {
    try {
      const policy = artifactPolicy(root)
      const index = load(root), snapshot = JSON.stringify(index), now = Date.now()
      const live = cleanupPlan(root, index, policy, { now })
      if (Date.now() >= until) break
      const eligible = new Map(live.selected.map(row => [row.id, row]))
      const remaining = queue.map(row => eligible.get(row.id))
        .filter(row => row && !row.protected && ['ready', 'retiring'].includes(row.state))
      processed += queue.length - remaining.length
      queue = remaining
      if (!queue.length) break
      const batch = retirementBatch(queue, live, policy, now)
      const fresh = batch[0]
      if (fresh.kind === 'session') {
        if (!closeSession) throw new Error('缺少受管模拟器关闭器。')
        await closeSession(ownedPath(root, fresh.path))
        withIndex(root, index => { index.records.find(r => r.id === fresh.id).state = 'deleted' })
        deleted.push(fresh.path)
      } else {
        const count = retireArtifacts(root, batch, snapshot, until, deleted, errors)
        if (count < batch.length) {
          processed += count
          break
        }
      }
      processed += batch.length
      queue = queue.slice(batch.length)
    } catch (error) {
      errors.push({ path: queue[0].path, error: error.message })
      break
    }
  }
  const renewals = applyRenewalCleanup(root, plan.renewals ?? { selected: [] }, { until, limit: 20 - processed,
    references: () => { const roots = artifactProtection(root); return [...roots.references, ...roots.hard] } })
  return { deleted, errors: [...errors, ...renewals.errors], reclaimedRenewals: renewals.reclaimed,
    remaining: Math.max(0, plan.selected.length - processed) + renewals.remaining }
}

export function assertArtifactSpace(root, { estimateBytes = 0, release = false, createSession = false } = {}) {
  const policy = artifactPolicy(root), stat = fs.statfsSync(root)
  const free = stat.bavail * stat.bsize
  if (free < Math.max(policy.minimumFreeGiB * GiB, estimateBytes + policy.reserveGiB * GiB))
    throw new Error('可用空间不足，停止新增大构建；未删除保护对象。')
  if (!release && !createSession) return
  // Admission never deletes: unrelated report graphs must not be a prerequisite.
  // Still reject incomplete identities/measurements; never treat an unknown size as zero.
  let sessionCount = 0, sessionBytes = 0, releaseBytes = 0
  if (createSession) {
    const index = load(root), until = Date.now() + 5000
    const known = new Set(index.records.filter(r => r.state !== 'deleted').map(r => r.path))
    const sessions = [...index.records.filter(r => r.state !== 'deleted' && r.kind === 'session'),
      ...legacyLocations(root, known).filter(r => r.kind === 'session')]
    for (const row of sessions) {
      if (!validLocation(row.path, 'session') || row.state === 'retiring') throw new Error('会话归属或回收状态未完成，停止新增。')
      const absolute = ownedPath(root, row.path), actual = fs.lstatSync(absolute)
      if (row.ino !== undefined && (actual.ino !== row.ino || actual.dev !== row.dev)) throw new Error('会话产物身份变化，停止新增。')
      const context = plain(path.join(absolute, 'test-context.json'))
      if (context.kind !== 'ios-debug' || context.appId !== 'com.mybill.offline' ||
          !['open', 'closed'].includes(context.state) || !uuid.test(context.simulatorId ?? '') ||
          !uuid.test(context.runId ?? '') || context.name !== '我的账单调试-' + context.runId)
        throw new Error('模拟器归属不符，停止新增。')
      if (context.state === 'closed') continue
      sessionCount++
      const device = path.join(os.homedir(), 'Library/Developer/CoreSimulator/Devices', context.simulatorId)
      if (fs.existsSync(device)) {
        if (fs.realpathSync(device) !== device) throw new Error('模拟器数据目录含链接，停止新增。')
        sessionBytes += size(device, until)
      }
    }
  }
  if (release) for (const kind of ['releases', 'candidates']) {
    const directory = path.join(root, '.local/ios', kind)
    if (!fs.existsSync(directory)) continue
    if (fs.realpathSync(directory) !== directory) throw new Error('制品目录含链接，停止新增。')
    releaseBytes += size(directory, Date.now() + 5000)
  }
  if (release && releaseBytes + estimateBytes >= policy.releaseStopGiB * GiB) throw new Error('候选及正式制品达到归档上限，请先人工迁移；旧安装包保留。')
  if (createSession && sessionCount >= policy.session.maxCount)
    throw new Error('受管会话达到数量上限，请复用或关闭闲置会话。')
  if (createSession && sessionBytes >= policy.session.limitGiB * GiB)
    throw new Error(`受管模拟器数据达到容量预算（实际 ${(sessionBytes / GiB).toFixed(2)} GiB，上限 ${policy.session.limitGiB} GiB），请复用现有会话；不删除受保护设备。`)
  return { sessionCount, sessionBytes, releaseBytes }
}

export function compactReports(root) {
  if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS === 'true')
    throw new Error('报告压缩仅用于本机 Mac。')
  const lock = path.join(root, '.local/ios/tmp/ai-agent/ios-command.lock')
  if (plain(path.join(lock, 'owner.json')).pid !== process.pid) throw new Error('报告压缩需要本轮原生命令锁。')
  return compactRegisteredReports(root, lock, load(root), action => withIndex(root, action))
}

/** Daily maintenance is lazy, local and serialized; no background service or remote deletion. */
export async function maintainArtifacts(root, options = {}) {
  const policy = artifactPolicy(root), state = path.join(directory(root), 'last-cleanup.json')
  const pressure = underDiskPressure(root, policy)
  const dateKey = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at))
  if (!options.force && fs.existsSync(state) && dateKey(plain(state).attemptedAt ?? plain(state).at) === dateKey(Date.now()) && !pressure) return { skipped: true }
  fs.mkdirSync(directory(root), { recursive: true, mode: 0o700 })
  const attemptedAt = Date.now()
  writeJson(state, { attemptedAt, at: 0, status: 'running' })
  try {
    if (process.platform === 'darwin' && process.env.GITHUB_ACTIONS !== 'true' && !options.force && fs.existsSync(indexPath(root))) compactReports(root)
    const plan = planArtifactCleanup(root, { pressure })
    const result = await applyArtifactCleanup(root, plan, options)
    writeJson(state, { attemptedAt, at: result.errors.length || result.remaining ? 0 : Date.now(),
      ...result, warnings: plan.warnings })
    return { ...result, warnings: plan.warnings }
  } catch (error) {
    try { writeJson(state, { attemptedAt, at: 0, status: 'failed', errors: [error.message] }) }
    catch (recordError) { throw new AggregateError([error, recordError], '维护失败且冷却记录未完成。') }
    throw error
  }
}
