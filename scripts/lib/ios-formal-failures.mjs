import fs from 'node:fs'
import path from 'node:path'

/** ios-smoke contains all paired recovery phases. Consolidation must carry its standalone negatives too. */
export function recoveryFailureBarrier(rows) {
  const recovery = rows.filter(row => row.suite === 'recovery' && row.status !== 'passed')
  const times = recovery.map(row => row.completedAt ?? row.startedAt)
  if (times.some((time, index) => !Number.isSafeInteger(time) || time <= 0 || time > Date.now() ||
    !Number.isSafeInteger(recovery[index].startedAt) || recovery[index].startedAt <= 0 || recovery[index].startedAt > time))
    throw new Error('恢复失败登记时间无效，不能忽略历史屏障。')
  return Math.max(0, ...times)
}
/** Shared read-only catalog: explicit gates must not depend on automatic-gate arguments. */
export function formalAttempts(root) {
  const directory = path.join(root, '.local/ios/tmp/ai-agent/ios-ci-local-index')
  if (!fs.existsSync(directory)) return []
  if (fs.realpathSync(directory) !== directory || !fs.lstatSync(directory).isDirectory())
    throw new Error('正式专项登记目录归属无效。')
  const names = fs.readdirSync(directory).filter(name => /^attempt-[a-f0-9-]{36}\.json$/.test(name))
  if (names.length > 10000) throw new Error('本地证据索引超过上限，先整理已归档历史。')
  return names.flatMap(name => {
    const file = path.join(directory, name)
    if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 4 * 1024 * 1024)
      throw new Error('正式专项登记必须为有界普通文件。')
    const { entries } = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(entries) || entries.some(row => !row || typeof row !== 'object' || Array.isArray(row)))
      throw new Error('正式专项登记无效。')
    return entries
  })
}


/** ios-smoke proves paired recovery only when the complete attempt started after its latest negative. */
export function assertRecoveryFailureBarrier(root, suite, startedAt, rows) {
  if (suite.kind !== 'full' || suite.mode !== 'ios-smoke') return
  const barrier = recoveryFailureBarrier(rows ?? formalAttempts(root))
  if (barrier && (!Number.isSafeInteger(startedAt) || startedAt <= barrier))
    throw new Error('完整原生结果早于恢复专项失败、取消或未完成登记。')
}
