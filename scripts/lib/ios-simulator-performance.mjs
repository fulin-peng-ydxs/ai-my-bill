import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { latencyWarning } from './ios-execution-policy.mjs'
import { percentile95 } from './ios-capacity.mjs'

const policyFile = new URL('../../config/ios-simulator-performance.json', import.meta.url)

export function simulatorPerformancePolicy() {
  return JSON.parse(fs.readFileSync(policyFile, 'utf8'))
}

/** 只读硬件信息随本轮报告绑定；不控制模拟器或其他服务。 */
export function simulatorHardware() {
  const read = name => execFileSync('sysctl', ['-n', name], {
    encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  return { model: read('hw.model'), logicalCpus: Number(read('hw.logicalcpu')) }
}

/** 基于已登记的同环境观测检测退化，不套用真机绝对指标，不重写历史报告。 */
export function simulatorPerformance(report, policy = simulatorPerformancePolicy()) {
  const fail = message => {
    throw new Error('模拟器性能判据拒绝：' + message)
  }
  const baseline = policy.baselines?.[String(report.count)]
  if (policy.schema !== 1 || policy.clockDefinition !== 'automation-upper-bound' || !baseline ||
    !Number.isFinite(policy.timingMultiplier) || policy.timingMultiplier < 1 ||
    !Number.isFinite(policy.timingFloorMs) || policy.timingFloorMs < 0 ||
    !Number.isFinite(policy.memoryMultiplier) || policy.memoryMultiplier < 1 ||
    !/^[a-f0-9]{40}$/.test(baseline.source?.commit ?? '') ||
    ['sourceHash', 'artifactHash', 'reportHash'].some(key => !/^[a-f0-9]{64}$/.test(baseline.source?.[key] ?? '')))
    fail('判据版本或基线无效')
  if (report.phase !== 'all' || report.receipt?.mode !== 'simulator' ||
    report.receipt.count !== report.count ||
    report.receipt.configuration !== 'Release' || report.receipt.debugger !== false ||
    !isDeepStrictEqual(report.receipt.environment, policy.environment) ||
    !isDeepStrictEqual(report.receipt.hardware, policy.hardware))
    fail('不是完整 Release 观测或硬件/工具链不可比，须显式评估基线')
  if (report.pages?.correctness !== true || report.pages.crashed !== false ||
    report.cold?.clockDefinition !== policy.clockDefinition || report.cold.samples?.length !== 5)
    fail('正确性、稳定性或冷启动样本缺失')
  const metrics = {}
  for (const [key, value] of Object.entries(report.native ?? {})) {
    const values = value.rawMs
    if (!Array.isArray(values) || values.length < (key.startsWith('files.') ? 1 : 3)) fail('原生样本不足')
    metrics['native.' + key] = percentile95(values)
  }
  for (const [key, values] of Object.entries(report.pages.samples ?? {})) metrics['page.' + key] = percentile95(values)
  metrics.coldStart = Math.max(...report.cold.samples)
  percentile95(report.cold.samples)
  if (!isDeepStrictEqual(Object.keys(metrics).sort(), Object.keys(baseline.metricsMs ?? {}).sort())) fail('指标缺失或多出')
  const judgments = {}
  for (const [metric, measuredMs] of Object.entries(metrics)) {
    const referenceMs = baseline.metricsMs[metric]
    if (!Number.isFinite(referenceMs) || referenceMs <= 0) fail('基线耗时无效')
    const limitMs = Math.max(referenceMs * policy.timingMultiplier, referenceMs + policy.timingFloorMs)
    judgments[metric] = { measuredMs, limitMs, passed: measuredMs <= limitMs }
  }
  const samples = report.memory?.samples
  if (!Array.isArray(samples) || samples.length < 2 || samples.some(sample =>
    !Number.isFinite(sample.appBytes) || sample.appBytes <= 0 || !Number.isFinite(sample.webBytes) || sample.webBytes <= 0))
    fail('组合内存样本缺失')
  const peakBytes = Math.max(...samples.map(sample => sample.appBytes + sample.webBytes))
  if (peakBytes !== report.memory.peakBytes || !Number.isFinite(baseline.peakBytes) || baseline.peakBytes <= 0)
    fail('组合内存峰值不符')
  const limitBytes = baseline.peakBytes * policy.memoryMultiplier
  judgments.memory = { peakBytes, limitBytes, passed: peakBytes <= limitBytes }
  const passed = Object.values(judgments).every(value => value.passed)
  const timeoutWarnings = Object.entries(judgments).filter(([key]) => key !== 'memory')
    .map(([key, value]) => latencyWarning(key, value.measuredMs, value.limitMs)).filter(Boolean)
  return {
    schema: 1,
    count: report.count,
    status: passed ? 'passed' : judgments.memory.passed || report.count === 100000 ? 'observed-over-target' : 'failed',
    ...(timeoutWarnings.length ? {timeoutWarnings} : {}),
    scope: 'simulator-regression-only',
    baselineSource: baseline.source,
    judgments,
    deviceAcceptance: 'not-verified',
  }
}

/** 生产者和各消费入口共用判定；旧报告缺少判据不得补字段冒充当前成功。 */
export function requireSimulatorPerformance(report) {
  const actual = simulatorPerformance(report)
  if (!isDeepStrictEqual(report.performance, actual)) throw new Error('模拟器性能判定缺失或不符。')
  if (actual.status === 'failed') throw Object.assign(new Error('1 万条模拟器内存超过已登记回归上界。'), { code: 'IOS_PERFORMANCE_FAILED' })
  return actual
}
