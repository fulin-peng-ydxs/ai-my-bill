import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { writeJson, inputHash } from './ios-verification.mjs'
import { equivalentCaseInputs, equivalentSuiteInputs } from './ios-equivalent-evidence.mjs'
import { measurementInputs } from './ios-evidence-inputs.mjs'
import { assertMeasurement } from './ios-local-measurement.mjs'
import { assertCapacityMeasurement } from './ios-capacity-registration.mjs'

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

/** No legacy adoption: only paths created by a producer in this generation may be registered.
 * Directory identity lives outside sealed evidence; no marker is added to an immutable report.
 */
function ownedPath(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.includes('\\') ||
      relative.split('/').some(p => !p || p === '.' || p === '..') ||
      !relative.startsWith('.local/ios/') || /(?:^|\/)(?:web|releases|acceptance|deliveries)(?:\/|$)/.test(relative) ||
      ['.local/ios', '.local/ios/tmp', '.local/ios/tmp/ai-agent', '.local/ios/maintenance'].includes(relative))
    throw new Error('清理目标不属于可登记的 iOS 产物。')
  const absolute = path.join(root, relative)
  let current = root
  for (const part of relative.split('/')) {
    current = path.join(current, part)
    if (fs.existsSync(current) && (fs.lstatSync(current).isSymbolicLink() || fs.realpathSync(current) !== current))
      throw new Error('清理路径不能穿过链接。')
  }
  return absolute
}

function load(root) {
  const file = indexPath(root)
  if (!fs.existsSync(file)) return { schema: 1, records: [] }
  const index = plain(file)
  if (index.schema !== 1 || !Array.isArray(index.records) || index.records.length > 10000 ||
      new Set(index.records.map(r => r.id)).size !== index.records.length) throw new Error('产物登记损坏，停止清理。')
  for (const row of index.records) {
    ownedPath(root, row.path)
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

export function registerResultBundles(root, relative, failed) {
  const parent = ownedPath(root, relative)
  const names = fs.readdirSync(parent)
  for (const name of names.filter(n => n.endsWith('.xcresult') || /^(?:coverage|screenshots)$|\.(?:png|jpe?g)$/.test(n))) {
    const child = relative + '/' + name
    registerArtifact(root, child, { kind: name.endsWith('.xcresult') ? 'xcresult' : 'attachment', active: false, failed })
  }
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
      registerArtifact(root, relative + '/' + report + '/' + name, { kind: 'attachment', active: false, failed })
  }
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
export function publishArtifact(root, id, relative) {
  if (!relative.startsWith('.local/ios/releases/') || path.normalize(relative) !== relative || relative.includes('..'))
    throw new Error('正式制品发布路径无效。')
  const file = path.join(root, relative), stat = fs.lstatSync(file)
  if (fs.realpathSync(file) !== file) throw new Error('正式制品路径不能是链接。')
  withIndex(root, index => {
    const row = index.records.find(r => r.id === id)
    if (!row || row.state !== 'active' || row.ino !== stat.ino || row.dev !== stat.dev) throw new Error('正式制品发布归属不符。')
    row.state = 'deleted'
  })
}

/** Bounded, symlink-rejecting scan. A failure protects the entire object; no partial size is accepted. */
function size(file, until, count = { n: 0 }) {
  if (Date.now() > until || ++count.n > 200000) throw new Error('产物扫描超出预算，保留对象。')
  const stat = fs.lstatSync(file)
  // Never follow interior links. Recursive rm unlinks them; referenced external files are untouched.
  if (stat.isSymbolicLink()) return stat.size
  if (stat.isFile()) return stat.size
  if (!stat.isDirectory()) throw new Error('产物含特殊文件，保留对象。')
  return fs.readdirSync(file).reduce((n, name) => n + size(path.join(file, name), until, count), 0)
}

/** All durable failure/attempt indexes and acceptance references are protection roots.
 * Unknown/malformed roots stop deletion; gc never rewrites them to make an old success usable.
 */
function protectionRoots(root, records, obsolete) {
  const base = path.join(root, '.local/ios/tmp/ai-agent'), roots = new Set(), hard = new Set()
  const obsoleteAttachment = file => records.some(row => ['xcresult', 'attachment'].includes(row.kind) &&
    (file === path.join(root, row.path) || file.startsWith(path.join(root, row.path) + path.sep)) &&
    [...obsolete].some(owner => row.path.startsWith(owner + '/')))
  const visit = (value, omitObsoleteAttachments = false) => {
    if (typeof value === 'string') {
      const original = /^(?:ios-[A-Za-z0-9-]+|native-[A-Za-z0-9]+)\//.test(value) &&
        !value.split('/').some(part => part === '..')
      const file = original ? path.resolve(base, value) : path.isAbsolute(value) ? value : path.resolve(root, value)
      const boundary = ['.local/ios', '.local/ios/tmp', '.local/ios/tmp/ai-agent', '.local/ios/releases', '.local/ios/candidates']
        .some(relative => file === path.join(root, relative))
      if (!boundary && file.startsWith(path.join(root, '.local/ios') + path.sep) &&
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
    // V8/Vitest payloads contain source maps and assertion data, not artifact-reference manifests.
    // The referenced run directory itself remains protected; do not parse megabytes of coverage as pointers.
    if (['coverage', 'coverage-final.json', 'coverage-summary.json', 'vitest.json', 'app-tests.json'].includes(path.basename(file))) return
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink() || fs.realpathSync(file) !== file) throw new Error('证据引用包含链接，保留产物。')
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
      const owner = records.filter(row => row.kind === 'log' && file.startsWith(path.join(root, row.path) + path.sep))
        .sort((a, b) => b.path.length - a.path.length)[0]
      visit(plain(file), !force && Boolean(owner && obsolete.has(owner.path)))
    }
  }
  for (const file of roots) scan(file)
  // A hard reference may be discovered after a soft scan of the same manifest.
  for (const file of hard) scan(file, 0, true)
  return { references: roots, hard }
}

function related(a, b) { return a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep) }

/** Obsolescence only releases supplemental bulk, never reports, logs or failure routing.
 * Scoped App/UI identities use the same accepted aliases as the existing consumer.
 * Mixed current/stale targets, missing/corrupt metadata and failed attempts stay protected.
 */
function obsoleteSuccesses(root, records) {
  const obsolete = new Set(), aliases = new Map()
  let current, measured
  const globalInput = () => current ??= inputHash(root)
  const suiteInputs = suite => {
    const key = JSON.stringify(suite)
    if (!aliases.has(key)) aliases.set(key, equivalentSuiteInputs(root, suite))
    return aliases.get(key)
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
          const accepted = equivalentCaseInputs(root, ids)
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

export function planArtifactCleanup(root, { now = Date.now(), pressure = false } = {}) {
  const policy = artifactPolicy(root), index = load(root), obsolete = obsoleteSuccesses(root, index.records)
  const { references, hard } = protectionRoots(root, index.records, obsolete)
  const rows = [], warnings = [], until = Date.now() + 5000
  const failureFile = path.join(root, '.local/ios/tmp/ai-agent/ios-verification-state.json')
  const failures = fs.existsSync(failureFile) ? Object.values(plain(failureFile).localFailures ?? {}) : []
  // Known legacy locations count toward budgets but are never silently adopted for deletion.
  const known = new Set(index.records.filter(r => r.state !== 'deleted').map(r => r.path))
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
  for (const row of legacy) {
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
  for (const record of index.records.filter(r => r.state !== 'deleted')) {
    const absolute = ownedPath(root, record.path)
    const row = { ...record, bytes: 0, protected: record.pinned || record.state === 'active' }
    let retainFailure = record.failed && !['cache', 'session'].includes(record.kind)
    if (record.kind === 'log' && obsolete.has(record.path)) row.protected = true // keep original metadata and logs
    // Closing a simulator keeps its report tree; referenced reports do not pin the device itself.
    // Rebuildable caches are released by the existing close contract, even when old reports
    // contain compiler paths. Live leases, not historical path strings, protect those binaries.
    const supplemental = ['xcresult', 'attachment'].includes(record.kind)
    const owner = supplemental && index.records.find(parent => parent.kind === 'log' && record.path.startsWith(parent.path + '/'))
    const referenced = record.kind !== 'cache' && [...references].some(ref => supplemental
      ? ref === absolute || ref.startsWith(absolute + path.sep) : related(ref, absolute))
    if (record.kind !== 'session') row.protected ||= referenced
    if (supplemental) row.protected ||= [...hard].some(ref => ref === absolute || absolute.startsWith(ref + path.sep))
    if (owner?.state === 'active') row.protected = true
    if (owner?.failed) retainFailure = true
    // Success bundles follow the same all-target obsolescence proof as screenshots.
    // Failed xcresult keeps its separate, formally repaired + 30 day retention path.
    if (record.kind === 'attachment' || record.kind === 'xcresult' && !retainFailure) {
      row.protected ||= !owner || !obsolete.has(owner.path)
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
    row.protected ||= retainFailure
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
        } else row.bytes = size(absolute, until)
      }
    } catch (error) {
      row.protected = true;
      warnings.push(record.path + ': ' + error.message)
    }
    rows.push(row)
  }
  // Avoid counting xcresult bytes twice, and never remove a parent that contains a protected child.
  for (const row of rows.filter(r => r.kind === 'log')) {
    const children = rows.filter(child => child.path.startsWith(row.path + '/'))
    row.bytes = Math.max(0, row.bytes - children.reduce((n, child) => n + child.bytes, 0))
    row.protected ||= children.some(child => child.protected)
  }
  const selected = new Set(rows.filter(r => r.state === 'retiring').map(r => r.id))
  for (const kind of ['cache', 'session', 'log', 'xcresult', 'candidate']) {
    const group = rows.filter(r => (r.kind === kind || kind === 'log' && r.kind === 'attachment') &&
      r.state !== 'retiring').sort((a, b) => a.usedAt - b.usedAt)
    const rules = policy[kind]
    let bytes = group.reduce((n, r) => n + r.bytes, 0), count = group.length
    const target = (rules.targetGiB ?? rules.limitGiB ?? Infinity) * GiB
    const over = bytes > (rules.limitGiB ?? Infinity) * GiB || (kind === 'session' && count > rules.maxCount)
    for (const row of group) {
      if (row.protected || row.state !== 'ready') continue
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
  if (releaseBytes >= policy.releaseWarningGiB * GiB) warnings.push('候选及发布制品达到预警容量；正式安装包不会自动删除。')
  return { schema: 1, rows, selected: rows.filter(r => selected.has(r.id)), warnings, releaseBytes }
}

/** Call under the existing native command lock. Retiring intent precedes rename and survives partial rm. */
export async function applyArtifactCleanup(root, plan, { closeSession } = {}) {
  const lock = path.join(root, '.local/ios/tmp/ai-agent/ios-command.lock/owner.json')
  if (!fs.existsSync(lock) || plain(lock).pid !== process.pid) throw new Error('自动清理必须持有本轮原生命令锁。')
  const deleted = [], errors = []
  let processed = 0
  const until = Date.now() + 10000
  for (const selected of plan.selected.slice(0, 20)) {
    if (Date.now() >= until) break
    processed++
    try {
      // Recheck live references and registrations immediately before each operation.
      const stat = fs.statfsSync(root), pressure = stat.bavail * stat.bsize < artifactPolicy(root).lowSpaceGiB * GiB
      const fresh = planArtifactCleanup(root, { pressure }).selected.find(r => r.id === selected.id)
      if (!fresh || fresh.protected || !['ready', 'retiring'].includes(fresh.state)) continue
      if (fresh.kind === 'session') {
        if (!closeSession) throw new Error('缺少受管模拟器关闭器。')
        await closeSession(ownedPath(root, fresh.path))
        withIndex(root, index => { index.records.find(r => r.id === fresh.id).state = 'deleted' })
      } else {
        const original = ownedPath(root, fresh.path)
        const retired = path.join(path.dirname(original), '.gc-retiring-' + fresh.id)
        withIndex(root, index => {
          const row = index.records.find(r => r.id === fresh.id)
          row.state = 'retiring'
          if (fresh.pruneOnly) row.pruneOnly = true
        })
        if (fs.existsSync(original)) {
          if (fs.existsSync(retired)) throw new Error('清理提交点冲突，保留两个路径。')
          const stat = fs.lstatSync(original)
          if (stat.ino !== fresh.ino || stat.dev !== fresh.dev) throw new Error('清理前产物被替换。')
          fs.renameSync(original, retired)
        }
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
        withIndex(root, index => {
          for (const row of index.records) if (row.id === fresh.id || !fresh.pruneOnly && row.path.startsWith(fresh.path + '/')) {
            row.state = fresh.pruneOnly ? 'ready' : 'deleted'
            if (fresh.pruneOnly) {
              row.pruned = true;
              delete row.pruneOnly
            }
          }
        })
      }
      deleted.push(fresh.path)
    } catch (error) { errors.push({ path: selected.path, error: error.message }) }
  }
  return { deleted, errors, remaining: Math.max(0, plan.selected.length - processed) }
}

export function assertArtifactSpace(root, { estimateBytes = 0, release = false, createSession = false } = {}) {
  const policy = artifactPolicy(root), stat = fs.statfsSync(root)
  const free = stat.bavail * stat.bsize
  if (free < Math.max(policy.minimumFreeGiB * GiB, estimateBytes + policy.reserveGiB * GiB))
    throw new Error('可用空间不足，停止新增大构建；未删除保护对象。')
  if (!release && !createSession) return
  const plan = planArtifactCleanup(root)
  if (release && plan.releaseBytes + estimateBytes >= policy.releaseStopGiB * GiB) throw new Error('候选及正式制品达到归档上限，请先人工迁移；旧安装包保留。')
  if (createSession && plan.rows.filter(r => r.kind === 'session' && r.state !== 'retiring').length >= policy.session.maxCount)
    throw new Error('受管会话达到数量上限，请复用或关闭闲置会话。')
  if (createSession && plan.rows.filter(r => r.kind === 'session').reduce((n, row) => n + row.bytes, 0) >= policy.session.limitGiB * GiB)
    throw new Error('受管模拟器数据达到容量预算，请复用现有会话；不删除受保护设备。')
  return plan
}

/** Daily maintenance is lazy, local and serialized; no background service or remote deletion. */
export async function maintainArtifacts(root, options = {}) {
  const policy = artifactPolicy(root), state = path.join(directory(root), 'last-cleanup.json')
  const stat = fs.statfsSync(root), pressure = stat.bavail * stat.bsize < policy.lowSpaceGiB * GiB
  const dateKey = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at))
  if (!options.force && fs.existsSync(state) && dateKey(plain(state).at) === dateKey(Date.now()) && !pressure) return { skipped: true }
  const plan = planArtifactCleanup(root, { pressure })
  const result = await applyArtifactCleanup(root, plan, options)
  fs.mkdirSync(directory(root), { recursive: true, mode: 0o700 })
  writeJson(state, { at: result.errors.length || result.remaining ? 0 : Date.now(), ...result, warnings: plan.warnings })
  return { ...result, warnings: plan.warnings }
}
