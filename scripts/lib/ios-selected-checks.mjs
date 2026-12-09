import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { checkScopeInputs } from './ios-validation-policy.mjs'

const catalog = root => path.join(root, '.local/ios/tmp/ai-agent/ios-ci-local-index')
const validKeys = keys => Array.isArray(keys) && keys.length > 0 && keys.every(key =>
  /^check\/(?:app-build|probe-build|app-tests|app-coverage|resources\/source|script-tests)$/.test(key))
const validate = (root, row) => {
  if (!row || !/^[a-f0-9]{64}$/.test(row.inputHash ?? '') || !validKeys(row.required) ||
      !['running', 'failed', 'passed'].includes(row.status) ||
      !/^ios-ci-[A-Za-z0-9-]+\/[a-z][a-z0-9-]*$/.test(path.relative(path.dirname(catalog(root)), row.run ?? '')) ||
      !Number.isSafeInteger(row.completedAt) || row.completedAt <= 0 || row.completedAt > Date.now())
    throw new Error('定向检查失败登记损坏。')
  return row
}
const plain = file => {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 65536)
    throw new Error('定向检查登记必须为有界普通文件。')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** Independent attempt files share the protected local catalog. Concurrent
 * common/compiler state writers cannot erase these negatives. A partial success
 * terminates only its own pending attempt, never an earlier complete requirement.
 */
export function selectedCheckAttempt(root, directory, required, input) {
  const scopeInputs = checkScopeInputs(root, required)
  const row = validate(root, { run: directory, inputHash: input, completedAt: Date.now(), required, status: 'running',
    ...(scopeInputs ? { scopeInputs, suiteName: path.basename(directory) } : {}) })
  const base = catalog(root)
  fs.mkdirSync(base, { recursive: true, mode: 0o700 })
  if (fs.realpathSync(base) !== base || !fs.lstatSync(base).isDirectory()) throw new Error('定向检查登记目录归属无效。')
  const key = createHash('sha256').update('selected-check\0' + directory).digest('hex')
  const file = path.join(base, 'selected-' + key + '.json')
  fs.writeFileSync(file, JSON.stringify(row), { flag: 'wx', mode: 0o600 })
  return (status, primary) => {
    try {
      const current = validate(root, plain(file))
      if (!['passed', 'failed'].includes(status) || current.status !== 'running' ||
          current.run !== directory || current.inputHash !== input) throw new Error('定向检查登记损坏。')
      const temporary = file + '.' + randomUUID() + '.tmp'
      fs.writeFileSync(temporary, JSON.stringify({ ...current, status, completedAt: Date.now() }), { flag: 'wx', mode: 0o600 })
      fs.renameSync(temporary, file)
    } catch (error) { throw primary ? new AggregateError([primary, error], '定向检查失败且终态登记失败。') : error }
  }
}

export function selectedCheckRecords(root) {
  const base = catalog(root)
  if (!fs.existsSync(base)) return []
  if (fs.realpathSync(base) !== base || !fs.lstatSync(base).isDirectory()) throw new Error('定向检查登记目录归属无效。')
  const names = fs.readdirSync(base).filter(name => /^selected-[a-f0-9]{64}\.json$/.test(name))
  if (names.length > 10000) throw new Error('定向检查登记超过上限。')
  return names.map(name => validate(root, plain(path.join(base, name))))
}

export function selectedCheckFailures(root) {
  return selectedCheckRecords(root).flatMap(row => {
    // A leaf finishes before its suite receipt and group terminal are published.
    // Missing/failed outer completion must keep the negative effective.
    const readTerminal = file => {
      try { return plain(file) }
      catch { return undefined /* Interrupted or failed publication remains a negative. */ }
    }
    const receipt = readTerminal(path.join(row.run, 'receipt.json'))
    const group = readTerminal(path.join(path.dirname(row.run), 'group-linux.json'))
    if (row.status === 'passed' && receipt?.status === 'passed' && receipt.exit === 0 && group?.status === 'passed' &&
        typeof receipt.plan === 'string' && receipt.plan === group.plan) return []
    // Repairs must begin after outer failure too, not merely after the green
    // leaf. Keep the row's negative even when either terminal is unavailable.
    const times = [receipt?.completedAt, group?.completedAt].filter(time => time !== undefined)
    if (times.some(time => !Number.isSafeInteger(time) || time <= 0 || time > Date.now()))
      throw new Error('定向检查外层终态时间无效。')
    return [{ ...row, status: row.status === 'passed' ? 'failed' : row.status,
      completedAt: Math.max(row.completedAt, ...times) }]
  })
}
