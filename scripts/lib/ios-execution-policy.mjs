import { performance } from 'node:perf_hooks'

export const roundBudgetMs = 4 * 60 * 60 * 1000
export const deadlineVariable = 'MYBILL_EXECUTION_DEADLINE'
const stopVariable = 'MYBILL_EXECUTION_STOP_AT'

export function executionTimeout(message = '整轮执行超时，停止并保留未完成状态。') {
  return Object.assign(new Error(message), { code: 'IOS_EXECUTION_TIMEOUT', category: 'execution-timeout' })
}

/** The inherited wall deadline is a ceiling; elapsed time is measured monotonically locally. */
export function createExecutionDeadline(budgetMs = roundBudgetMs, {
  now = () => performance.now(), wallNow = Date.now, env = process.env
} = {}) {
  if (!Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > roundBudgetMs)
    throw new Error('执行预算必须为正整数且不超过四小时。')
  const started = now(), wall = wallNow(), inherited = env[deadlineVariable]
  if (inherited !== undefined && (!/^\d+$/.test(inherited) || !Number.isSafeInteger(Number(inherited))))
    throw new Error('继承的执行截止时间无效。')
  const expiresAt = Math.min(wall + budgetMs, inherited === undefined ? Infinity : Number(inherited))
  const inheritedStop = env[stopVariable]
  if (inheritedStop !== undefined && (!/^\d+$/.test(inheritedStop) || !Number.isSafeInteger(Number(inheritedStop)) ||
      inherited === undefined || Number(inheritedStop) > Number(inherited))) throw new Error('继承的收尾预留时间无效。')
  const stopAt = Math.min(expiresAt, inheritedStop === undefined
    ? expiresAt - (budgetMs === roundBudgetMs ? 10000 : 0) : Number(inheritedStop))
  const allowed = Math.max(0, expiresAt - wall)
  const workBudgetMs = Math.max(0, stopAt - wall)
  const snapshot = () => ({ budgetMs: allowed, elapsedMs: Math.max(0, now() - started), expiresAt })
  return {
    snapshot,
    env: { ...env, [deadlineVariable]: String(expiresAt), [stopVariable]: String(stopAt) },
    cleanupRemaining() {
      const left = Math.min(allowed - snapshot().elapsedMs, expiresAt - wallNow())
      if (left <= 0) throw executionTimeout('整轮截止，无剩余收尾时间；保留归属材料。')
      return Math.ceil(left)
    },
    remaining() {
      const left = Math.min(workBudgetMs - snapshot().elapsedMs, stopAt - wallNow())
      if (left <= 0) throw executionTimeout()
      return Math.ceil(left)
    }
  }
}

/** Keep correctness, measured performance and unfinished execution independent. */
export function classifyFailure(error) {
  if (!error) return undefined
  if (error instanceof AggregateError && error.errors.length) {
    const primary = classifyFailure(error.errors[0])
    return { ...primary, secondary: [...(primary.secondary ?? []), ...error.errors.slice(1).map(classifyFailure)] }
  }
  const errors = [error]
  const primary = errors[0]
  const category = primary?.category ?? ({
    IOS_EXECUTION_TIMEOUT: 'execution-timeout',
    IOS_PERFORMANCE_FAILED: 'performance',
    IOS_FUNCTIONAL_FAILED: 'functional',
    IOS_CANCELLED: 'cancelled',
    IOS_SYSTEM_DEADLINE: 'system-deadline',
    IOS_PROCESS_CLEANUP_FAILED: 'cleanup'
  }[primary?.code] ?? 'infrastructure')
  return { category, code: primary?.code, message: primary?.message ?? String(primary),
    ...(errors.length > 1 ? { secondary: errors.slice(1).map(classifyFailure) } : {}) }
}
