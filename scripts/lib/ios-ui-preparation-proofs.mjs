import fs from 'node:fs'
import path from 'node:path'
import { digest } from './ios-ci-plan.mjs'
import { requireEvidence } from './ios-verification.mjs'
import { measurementHost } from './ios-evidence-inputs.mjs'

const initialization = 'native-initialize/DictionaryTouch/Release'
const startup = 'native-startup/DictionaryTouch/Release'

/** Only after full raw/seal validation: cached ledger checks cannot claim initialization.
 * A completed native UI test does prove its real runner/App startup, even though
 * the producer records case coverage, rather than a synthetic startup-only phase.
 */
export function uiPreparationStages(result) {
  if (result?.status !== 'passed' || result.cancelled || result.failure ||
      result.configuration !== 'Release' || !result.executedCases?.length ||
      result.executedCases.some(id => !id.startsWith('DictionaryUITests/DictionaryTouchTests/')))
    return {}
  const stages = {}
  for (const phase of result.timings ?? []) {
    if (phase.status !== 'passed' || !Number.isSafeInteger(phase.startedAt) || phase.startedAt <= 0 ||
        !Number.isSafeInteger(phase.finishedAt) || phase.finishedAt < phase.startedAt ||
        phase.finishedAt > result.completedAt) continue
    if (phase.stage === 'initialize' && result.coverage?.includes(initialization) &&
        phase.coverage?.includes(initialization)) stages[initialization] = phase.startedAt
    if (phase.stage === 'test' && result.coverage?.includes(startup) &&
        result.executedCases.every(id => phase.coverage?.includes('case/' + id)))
      stages[startup] = phase.startedAt
  }
  return stages
}

/** Re-read successful preparations through the existing scoped-input/seal validator.
 * Consumer/test-only changes do not require replaying an unchanged execution.
 * Every source keeps its original input, time, owned
 * device, seal and readback; no business case, install or dataset phase is shared.
 */
export function uiPreparationProofs(root, currentInput, environment, rows, caseInputs,
  validate = requireEvidence) {
  const output = [], barriers = {}, candidates = []
  if (!environment || !/^[a-f0-9]{64}$/.test(currentInput ?? '')) return { proofs: output, barriers }
  for (const row of rows) {
    const measured = row.measurement
    if (measured.host !== measurementHost() || measured.environment !== JSON.stringify(environment) ||
        !Object.keys(measured.cases).some(id => id.startsWith('DictionaryUITests/DictionaryTouchTests/'))) continue
    let header
    try { header = JSON.parse(fs.readFileSync(path.join(row.run, 'result.json'), 'utf8')) } catch { /* Durable registration below still applies. */ }
    const negative = row.recordedStatus && row.recordedStatus !== 'passed' || header?.status !== 'passed'
    const required = row.recordedRequired ?? header?.failure?.required
    if (negative && Array.isArray(required)) {
      const targets = required.filter(key => key === initialization || key === startup)
      if (targets.length) {
        const time = row.recordedAt ?? header?.completedAt ?? measured.startedAt
        if (!Number.isSafeInteger(time) || time <= 0 || time > Date.now())
          throw new Error('UI 准备失败登记时间无效，不能忽略更新失败。')
        for (const target of targets) barriers[target] = Math.max(barriers[target] ?? 0, time)
      }
    }
    if (row.error || negative || !header ||
        !Object.keys(measured.cases).every(id => caseInputs?.[id]?.includes(measured.cases[id]))) continue
    const stages = uiPreparationStages(header)
    if (Object.keys(stages).length) candidates.push({ row, stages })
  }
  // Scan every negative first. Full seal validation is expensive; after the newest
  // valid sources cover both preparation targets, older positives add no evidence.
  const needed = new Set([initialization, startup])
  candidates.sort((a, b) => b.row.measurement.startedAt - a.row.measurement.startedAt)
  for (const { row, stages: declared } of candidates) {
    if (!Object.keys(declared).some(key => needed.has(key) && declared[key] > (barriers[key] ?? 0))) continue
    try {
      const { result } = validate(root, row.run, currentInput, JSON.stringify(environment))
      const stages = uiPreparationStages(result)
      output.push({ status: 'passed', input: currentInput, measuredInput: result.inputHash,
        stages, run: path.relative(root, row.run),
        completedAt: result.completedAt, reportHash: digest([result, row.measurement]) })
      for (const key of Object.keys(stages)) if (stages[key] > (barriers[key] ?? 0)) needed.delete(key)
      if (!needed.size) break
    } catch { /* An invalid positive cannot remove any durable negative. */ }
  }
  return { proofs: output, barriers }
}

export function uiPreparationRepairs(failure, proofs, currentInput, barriers = {}) {
  if (!/^[a-f0-9]{64}$/.test(currentInput ?? '')) return failure
  const remaining = { ...failure.failureTimes }, repairs = [...failure.repairs]
  for (const target of [initialization, startup]) {
    if (barriers[target]) remaining[target] = Math.max(remaining[target] ?? 0, barriers[target])
    const time = remaining[target]
    if (!Number.isSafeInteger(time)) continue
    const proof = proofs.find(p => p.status === 'passed' && p.input === currentInput &&
      Number.isSafeInteger(p.stages[target]) && p.stages[target] > time && p.stages[target] <= p.completedAt)
    if (!proof) continue
    repairs.push({ target, run: proof.run, startedAt: proof.stages[target], completedAt: proof.completedAt,
      reportHash: proof.reportHash, sharedPreparation: true })
    delete remaining[target]
  }
  return { ...failure, failureTimes: remaining, repairs }
}
