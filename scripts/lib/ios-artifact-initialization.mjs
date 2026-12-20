import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { adoptHistoricalArtifacts, resultBundleLocations, planArtifactCleanup, applyArtifactCleanup } from './ios-artifacts.mjs'

const baseOf = root => path.join(root, '.local/ios/tmp/ai-agent')
const read = file => {
  if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file || fs.statSync(file).size > 4 * 1024 * 1024)
    throw new Error('历史元数据不安全或超限。')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
const hash = value => createHash('sha256').update(value).digest('hex')
const alive = pid => {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code !== 'ESRCH' }
}

/** Files open by any process are excluded. Failure to inspect is a blocker, not an empty result. */
export function openArtifactPaths(root) {
  const base = baseOf(root) + path.sep
  const output = execFileSync('lsof', ['-nP', '-Fn'], { encoding: 'utf8', timeout: 30000,
    maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  return output.split('\n').filter(line => line.startsWith('n' + base)).map(line => line.slice(1))
}

/** Inventory only protocol-identified report roots; unknown files and sessions are not deleted/adopted.
 * Original JSON/log bytes and their timestamps remain unchanged. Live-owner ambiguity is protective.
 */
export function historicalArtifactInventory(root, { opened = openArtifactPaths(root), isAlive = alive } = {}) {
  root = fs.realpathSync(root)
  const base = baseOf(root), entries = [], retained = [], until = Date.now() + 30000
  const inspect = (absolute, nested = false) => {
    const relative = path.relative(root, absolute)
    if (Date.now() > until || entries.length + retained.length > 8000) throw new Error('历史盘点超出预算，停止。')
    const keep = reason => retained.push({ path: relative, reason })
    const name = path.basename(absolute)
    try {
      if (fs.realpathSync(absolute) !== absolute || !fs.lstatSync(absolute).isDirectory()) return keep('链接、文件或未知对象')
      if (opened.some(file => file === absolute || file.startsWith(absolute + path.sep))) return keep('有进程占用')
      if (!nested && /^ios-debug-[A-Za-z0-9]+$/.test(name)) {
        const context = read(path.join(absolute, 'test-context.json'))
        if (context.kind !== 'ios-debug' || context.appId !== 'com.mybill.offline' || context.state !== 'closed')
          return keep('会话未确认关闭，保留设备、准备与原件')
        keep('已关闭会话上下文保留；仅独立核对其结果目录')
        for (const child of fs.readdirSync(absolute).filter(n => /^run-[A-Za-z0-9]+$/.test(n)))
          inspect(path.join(absolute, child), true)
        return
      }
      if (!nested && !/^(?:ios-(?:check|invocation|command|full)-[A-Za-z0-9]+|ios-ci-[A-Za-z0-9-]+|native-[A-Za-z0-9]+)$/.test(name))
        return keep('非既有产物协议，需人工分类')
      if (['ios-ci-local-index', 'ios-command.lock'].includes(name)) return keep('索引或命令锁')
      const resultFile = path.join(absolute, 'result.json')
      let failed = true
      if (fs.existsSync(resultFile)) {
        const result = read(resultFile)
        if (!['invocation', 'partial', 'engineering', 'full'].includes(result.scope) ||
            !['passed', 'failed', 'running', 'cancelled'].includes(result.status)) return keep('未知结果协议')
        if (isAlive(result.ownerPid)) return keep('原 owner PID 仍存在，保守保留')
        if (result.run && path.resolve(root, result.run) !== absolute) return keep('结果归属不匹配')
        failed = result.status !== 'passed' || result.cancelled === true || result.cleanupCompleted === false
      } else if (/^ios-ci-/.test(name) && fs.existsSync(path.join(absolute, 'ci-plan.json'))) {
        const plan = read(path.join(absolute, 'ci-plan.json'))
        if (plan.schema !== 1 || !Array.isArray(plan.suites) || !/^[a-f0-9]{64}$/.test(plan.id ?? '')) return keep('未知 CI 计划')
        const result = path.join(absolute, 'ci-result.json')
        const final = fs.existsSync(result) ? read(result) : undefined
        failed = final?.status !== 'passed' || final?.plan !== plan.id
      } else return keep('缺少结果/归属协议，保留待分类')
      const stat = fs.lstatSync(absolute)
      const protocolFiles = fs.existsSync(resultFile) ? ['result.json'] : ['ci-plan.json', 'ci-result.json']
      const protocolHash = hash(JSON.stringify(protocolFiles.map(name => {
        const file = path.join(absolute, name)
        return [name, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null]
      })))
      entries.push({ path: relative, kind: 'log', ino: stat.ino, dev: stat.dev,
        usedAt: Math.floor(stat.mtimeMs), failed, protocolHash })
      for (const child of resultBundleLocations(root, relative)) {
        const file = path.join(root, child.path), childStat = fs.lstatSync(file)
        if (fs.realpathSync(file) !== file || childStat.isSymbolicLink()) {
          retained.push({ path: child.path, reason: '附件为链接，保留' })
          continue
        }
        entries.push({ ...child, ino: childStat.ino, dev: childStat.dev,
          usedAt: Math.floor(childStat.mtimeMs), failed, protocolHash })
      }
    } catch (error) { keep(error.message) }
  }
  for (const name of fs.readdirSync(base)) inspect(path.join(base, name))
  return { schema: 1, root, createdAt: Date.now(), entries, retained }
}

/** A saved inventory is an exact review input; re-read all ownership/open-file facts before adopting.
 * Adoption grants no green evidence and does not bypass normal failure/reference/retention barriers.
 */
export async function initializeHistoricalArtifacts(root, inventory, options = {}) {
  if (inventory.schema !== 1 || inventory.root !== fs.realpathSync(root) || !Array.isArray(inventory.entries))
    throw new Error('历史初始化清单不属于本项目。')
  const current = historicalArtifactInventory(root, options)
  const byPath = new Map(current.entries.map(entry => [entry.path, entry]))
  if (inventory.entries.some(entry => JSON.stringify(byPath.get(entry.path)) !== JSON.stringify(entry)))
    throw new Error('历史对象或占用状态变化，请重新盘点。')
  adoptHistoricalArtifacts(root, inventory.entries)
  // 首次纳管沿用常规回收范围，不因磁盘压力扩大本次初始化删除集合。
  const plan = planArtifactCleanup(root, { pressure: false })
  if (options.catalogOnly) return { initialized: inventory.entries.length, selected: plan.selected,
    retained: current.retained, warnings: plan.warnings, catalogOnly: true }
  const result = await applyArtifactCleanup(root, plan, options)
  return { initialized: inventory.entries.length, ...result, retained: current.retained, warnings: plan.warnings }
}
