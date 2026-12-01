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
  const output = [], barriers = {}, failures = {}, candidates = []
  if (!environment || !/^[a-f0-9]{64}$/.test(currentInput ?? '')) return { proofs: output, barriers, failures }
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
        for (const target of targets) {
          barriers[target] = Math.max(barriers[target] ?? 0, time)
          if (!failures[target]) failures[target] = []
          failures[target].push({ time, runId: measured.runId, simulatorId: measured.simulatorId })
        }
      }
    }
    if (row.error || negative || !header ||
        !Object.keys(measured.cases).every(id => caseInputs?.[id]?.includes(measured.cases[id]))) continue
    const stages = uiPreparationStages(header)
    if (Object.keys(stages).length) candidates.push({ row, stages })
  }
  // Scan every negative first. Full seal validation is expensive; after the newest
  // valid sources cover both preparation targets, older positives add no evidence.
  const ownerKey = value => JSON.stringify([value.runId, value.simulatorId])
  const needed = new Map()
  for (const target of [initialization, startup]) {
    for (const failure of failures[target] ?? []) {
      const key = target + ownerKey(failure)
      needed.set(key, { target, ...failure, time: Math.max(needed.get(key)?.time ?? 0, failure.time) })
    }
    if (!failures[target]?.length) needed.set(target, { target, time: 0 })
  }
  const matches = (need, measured, stages) => stages[need.target] > need.time &&
    (need.time === 0 || typeof need.runId === 'string' && typeof need.simulatorId === 'string' &&
      need.runId === measured.runId && need.simulatorId === measured.simulatorId)
  candidates.sort((a, b) => b.row.measurement.startedAt - a.row.measurement.startedAt)
  for (const { row, stages: declared } of candidates) {
    if (![...needed.values()].some(need => matches(need, row.measurement, declared))) continue
    try {
      const { result } = validate(root, row.run, currentInput, JSON.stringify(environment))
      const stages = uiPreparationStages(result)
      output.push({ status: 'passed', input: currentInput, measuredInput: result.inputHash,
        stages, run: path.relative(root, row.run),
        runId: row.measurement.runId, simulatorId: row.measurement.simulatorId,
        completedAt: result.completedAt, reportHash: digest([result, row.measurement]) })
      for (const [key, need] of needed) if (matches(need, row.measurement, stages)) needed.delete(key)
      if (!needed.size) break
    } catch { /* An invalid positive cannot remove any durable negative. */ }
  }
  return { proofs: output, barriers, failures }
}

export function uiPreparationRepairs(failure, proofs, currentInput, barriers = {}, failures = {}) {
  if (!/^[a-f0-9]{64}$/.test(currentInput ?? '')) return failure
  const remaining = { ...failure.failureTimes }, repairs = [...failure.repairs]
  for (const target of [initialization, startup]) {
    if (barriers[target]) remaining[target] = Math.max(remaining[target] ?? 0, barriers[target])
    const time = remaining[target]
    if (!Number.isSafeInteger(time)) continue
    const origins = failures[target] ?? []
    // Preparation is device state. Keep unknown/legacy ownership blocked, and
    // require each failed owned session to have its own later completed repair.
    if (!origins.length || !origins.some(origin => origin.time === time)) continue
    const sources = origins.map(origin => proofs.find(p => p.status === 'passed' && p.input === currentInput &&
      typeof origin.runId === 'string' && typeof origin.simulatorId === 'string' &&
      p.runId === origin.runId && p.simulatorId === origin.simulatorId &&
      Number.isSafeInteger(p.stages[target]) && p.stages[target] > origin.time && p.stages[target] <= p.completedAt))
    if (sources.some(proof => !proof)) continue
    for (const proof of new Set(sources)) repairs.push({ target, run: proof.run,
      startedAt: proof.stages[target], completedAt: proof.completedAt,
      reportHash: proof.reportHash, sharedPreparation: true })
    delete remaining[target]
  }
  return { ...failure, failureTimes: remaining, repairs }
}

/** Supplement an already validated complete business result on its own device.
 * This proves the replacement environment; it does not repair the old device.
 */
export function formalUiPreparation(originalStages, proofs, owner) {
  const stages = { ...originalStages }, repairs = []
  if (!owner) return { stages, repairs }
  for (const proof of proofs) {
    if (JSON.stringify([proof.runId, proof.simulatorId]) !== owner) continue
    for (const target of [initialization, startup]) {
      const startedAt = proof.stages[target]
      if (!Number.isSafeInteger(startedAt) || startedAt <= (stages[target] ?? 0)) continue
      stages[target] = startedAt
      repairs.push({ target, run: proof.run, startedAt, completedAt: proof.completedAt,
        reportHash: proof.reportHash, sharedPreparation: true })
    }
  }
  return { stages, repairs }
}
