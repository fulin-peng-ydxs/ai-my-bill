import { performance } from 'node:perf_hooks'

// No program-wide task timer. The agent owns the two-hour task limit.
// Infinity preserves existing call signatures without installing an execution timer.

export function executionTimeout(message = '系统操作期限已到，保留未完成状态。') {
  return Object.assign(new Error(message), { code: 'IOS_EXECUTION_TIMEOUT', category: 'execution-timeout' })
}

/** Only explicit system protocols (cleanup/interruption) have a terminating timer.
 * Old whole-round environment variables are deliberately ignored and not forwarded.
 */
export function createExecutionDeadline(budgetMs = Infinity, {
  now = () => performance.now(), wallNow = Date.now, env = process.env
} = {}) {
  if (budgetMs !== Infinity && (!Number.isSafeInteger(budgetMs) || budgetMs < 1))
    throw new Error('系统期限必须为正整数。')
  const started = now(), wall = wallNow(), expiresAt = wall + budgetMs
  const environment = { ...env }
  delete environment.MYBILL_EXECUTION_DEADLINE
  delete environment.MYBILL_EXECUTION_STOP_AT
  const remaining = () => {
    const left = Math.min(budgetMs - Math.max(0, now() - started), expiresAt - wallNow())
    if (left <= 0) throw executionTimeout()
    return Math.ceil(left)
  }
  return {
    env: environment,
    snapshot: () => ({ budgetMs: Number.isFinite(budgetMs) ? budgetMs : null,
      elapsedMs: Math.max(0, now() - started), expiresAt: Number.isFinite(expiresAt) ? expiresAt : null }),
    remaining,
    cleanupRemaining: remaining
  }
}

/** Business latency is an observation, never a command cancellation or a success assertion. */
export function latencyWarning(label, elapsedMs, limitMs) {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || !Number.isFinite(limitMs) || limitMs <= 0)
    throw new Error('业务计时或期限无效。')
  return elapsedMs > limitMs ? { category: 'business-timeout', label, elapsedMs, limitMs } : undefined
}

/** Summarize only this invocation's observed warnings; synthetic/old history is not scanned. */
export function timeoutSummary(reports) {
  const warnings = reports.flatMap(report => [...(report.timeoutWarnings ?? []),
    ...(report.performance?.timeoutWarnings ?? []),
    ...(report.timings ?? []).flatMap(phase => phase.timeoutWarnings ?? [])])
  return [...new Map(warnings.map(warning => [JSON.stringify(warning), warning])).values()]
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
