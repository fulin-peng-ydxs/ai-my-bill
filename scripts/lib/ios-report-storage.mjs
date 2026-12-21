import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const worker = fileURLToPath(new URL('./ios-report-storage.py', import.meta.url))
const report = /^(?:app-tests|vitest|coverage-final|coverage-summary)\.json$/
const suite = /^[a-z][a-z0-9-]*$/

// 只接受公共检查、测试和 CI 发布的载荷。清单、凭据、日志、数据库及任意同名文件不迁移。
export function reportPayload(file) {
  const parent = path.basename(path.dirname(file))
  const name = path.basename(file)
  if (parent === 'reports')
    return report.test(name.replace(/^(?:primary|precondition|repair-\d+|app-build|probe-build|resources)-\d+-(?:\d+-)*/, ''))
  if (parent === 'common-reuse') return report.test(name.replace(/^(?:\d+-)+/, ''))
  return report.test(name)
}

const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')

// 推送快验会绑定部分文件的 inode。有效期内不切换这些文件，也不重签快验。
function readinessPins(root) {
  if (!fs.existsSync(path.join(root, '.git'))) return new Set()
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd: root, encoding: 'utf8', timeout: 10000 }).trim()
  const file = path.join(common, 'codex/push-readiness.json')
  if (!fs.existsSync(file)) return new Set()
  if (regular(file).size > 32 * 1024 ** 2) throw new Error('推送快验清单超限，保留报告。')
  const { payload } = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (payload.validUntil < Date.now()) return new Set()
  return new Set(payload.manifest.filter(row => ['stat', 'lstat'].includes(row.kind)).map(row => path.resolve(root, row.file)))
}

function regular(file) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(file) !== file)
    throw new Error('报告必须是独立普通文件。')
  return stat
}

function collect(root, records) {
  const registered = new Map(records.filter(r => r.state !== 'deleted').map(r => [r.path, r]))
  const files = []
  function visit(relative, level) {
    const row = registered.get(relative)
    if (row && row.state !== 'ready') return
    const file = path.join(root, relative)
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink() || fs.realpathSync(file) !== file ||
        row && (row.ino !== stat.ino || row.dev !== stat.dev)) throw new Error('报告目录归属不符：' + relative)
    if (stat.isFile()) {
      if (stat.nlink === 1 && reportPayload(file)) files.push({ file, stat, id: row?.id })
      return
    }
    if (!stat.isDirectory() || level > 6) return
    for (const entry of fs.readdirSync(file, { withFileTypes: true })) {
      const child = path.join(relative, entry.name)
      if (entry.isFile() && reportPayload(child)) visit(child, level + 1)
      if (!entry.isDirectory()) continue
      // 解包的远端归档可有同名内层目录；中断的套件可能只留下 reports，没有回执。
      if (['common-reuse', 'reports', 'coverage', 'archives'].includes(entry.name) ||
          ['archives', entry.name].includes(path.basename(file)) && /^(?:linux|macos)-\d+$/.test(entry.name) ||
          level === 0 && path.basename(file).startsWith('ios-ci-') && suite.test(entry.name) &&
            fs.existsSync(path.join(root, child, 'reports')) ||
          suite.test(entry.name) && (fs.existsSync(path.join(root, child, 'receipt.json')) ||
            fs.existsSync(path.join(file, 'ci-plan.json')))) visit(child, level + 1)
    }
  }
  for (const row of registered.values()) {
    if (row.kind !== 'log' || row.state !== 'ready' || !row.completed) continue
    if (registered.get(path.dirname(row.path))?.state === 'active') continue
    visit(row.path, 0)
  }
  return files
}

// 只有文件级附件需要切换登记 inode。中断时只接受已经预先登记且内容相同的新旧两种身份。
export function settleReportChanges(root, index) {
  for (const row of index.records) {
    const pending = row.reportReplacement
    // 已删除的历史登记不再拥有该路径，不能据此核验后来在同一路径生成的文件。
    if (!pending || row.state === 'deleted') continue
    const file = path.join(root, row.path)
    const stat = regular(file)
    if (row.kind !== 'attachment' || row.state !== 'ready' || !reportPayload(file) ||
        stat.dev !== row.dev || ![row.ino, pending.ino].includes(stat.ino) || hash(file) !== pending.hash)
      throw new Error('中断的报告迁移身份或摘要变化，保留现场。')
    row.ino = stat.ino
    delete row.reportReplacement
  }
}

// 压缩在登记锁外准备。发布前重查整份登记、原字节和暂存身份，单文件原子替换。
export function compactRegisteredReports(root, lock, index, update) {
  if (index.records.some(row => row.reportReplacement && row.state !== 'deleted')) {
    index = update(current => {
      settleReportChanges(root, current)
      return current
    })
  }
  const pins = readinessPins(root)
  const files = collect(root, index.records).filter(row => !pins.has(row.file))
  if (!files.length) return { reports: 0, compressed: 0, clones: 0 }
  const stage = fs.mkdtempSync(path.join(lock, 'reports-'))
  try {
    const result = JSON.parse(execFileSync('python3', ['-I', '-B', worker, stage], {
      input: JSON.stringify(files.map(r => r.file)), encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 ** 2
    }))
    const { compressed, clones, changes } = result
    if (changes.length) {
      const latest = readinessPins(root)
      if (changes.some(change => latest.has(files[change.index].file)))
        throw new Error('压缩期间新增推送快验引用，保留报告。')
      const snapshot = JSON.stringify(index)
      const bindings = new Map()
      for (const change of changes) {
        const { id } = files[change.index]
        if (id) bindings.set(id, { ino: change.ino, hash: change.hash })
      }
      if (bindings.size) update(current => {
        if (JSON.stringify(current) !== snapshot) throw new Error('报告准备期间登记发生变化。')
        for (const row of current.records) if (bindings.has(row.id)) row.reportReplacement = bindings.get(row.id)
      })
      for (const row of index.records) if (bindings.has(row.id)) row.reportReplacement = bindings.get(row.id)
      update(current => {
        if (JSON.stringify(current) !== JSON.stringify(index)) throw new Error('报告发布前登记发生变化。')
        for (const change of changes) {
          const { file, stat } = files[change.index]
          const next = path.join(stage, String(change.index))
          const before = regular(file), after = regular(next)
          if (before.ino !== stat.ino || before.dev !== stat.dev || before.ctimeMs !== stat.ctimeMs ||
              after.ino !== change.ino || after.dev !== stat.dev || after.mode !== before.mode ||
              hash(file) !== change.hash || hash(next) !== change.hash) throw new Error('报告发布前身份或内容变化。')
          fs.renameSync(next, file)
        }
        settleReportChanges(root, current)
      })
    }
    return { reports: files.length, compressed, clones }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}
