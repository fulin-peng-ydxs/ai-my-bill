import fs from 'node:fs'
import path from 'node:path'
import { digest } from './ios-ci-plan.mjs'
import { requireEvidence } from './ios-verification.mjs'
import { measurementHost } from './ios-evidence-inputs.mjs'
import { validateHistoricalUiInstallation } from './ios-local-partials.mjs'
import { readSession } from './ios-debug.mjs'

const initialization = 'native-initialize/DictionaryTouch/Release'
const startup = 'native-startup/DictionaryTouch/Release'

/** After full source/seal verification, bind device-state barriers to the final
 * checkpoint's owned cohort. Legacy reports without this binding remain shared.
 */
export function formalTouchOwner(root, result) {
  if (result?.mode !== 'ios-touch' || result.status !== 'passed' || !result.touchCheckpoint) return undefined
  const binding = result.touchCheckpoint
  if (!/^\.local\/ios\/tmp\/ai-agent\/native-[A-Za-z0-9]+\/touch-checkpoints\/[a-z-]+\/checkpoint\.json$/.test(binding.path ?? ''))
    throw new Error('完整触摸归属检查点路径无效。')
  const file = path.join(root, binding.path), stat = fs.lstatSync(file)
  if (!stat.isFile() || fs.realpathSync(file) !== file || stat.size > 1024 * 1024)
    throw new Error('完整触摸归属检查点必须为普通原件。')
  const raw = fs.readFileSync(file), meta = JSON.parse(raw)
  if (digest(raw) !== binding.hash || meta.schema !== 2 || meta.stage !== binding.stage || meta.index !== binding.index ||
      typeof result.run !== 'string' || meta.attempt !== path.relative(root, result.run) ||
      meta.input !== result.inputHash || meta.fingerprint !== result.fingerprint || meta.environment !== result.environment ||
      !Number.isSafeInteger(result.startedAt) || !Number.isSafeInteger(result.finishedAt) ||
      !Number.isSafeInteger(meta.completedAt) || meta.completedAt < result.startedAt || meta.completedAt >= result.finishedAt ||
      typeof meta.session !== 'string' || result.touchResume && result.touchResume.session !== meta.session)
    throw new Error('完整触摸归属检查点与原终态不符。')
  const session = readSession(path.join(root, '.local/ios/tmp/ai-agent'), path.resolve(root, meta.session), true)
  if (session.context.runId !== meta.runId || session.context.simulatorId !== meta.simulatorId)
    throw new Error('完整触摸归属检查点与受管设备不符。')
  return JSON.stringify([meta.runId, meta.simulatorId])
}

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

/** A checked cache hit retains the earlier real install time, never the hit time.
 * Only a complete business result can consume this proof; no case/readback or
 * other device is repaired, and later install failures still compare against it.
 */
export function formalUiInstallations(root, input, environment, rows, caseInputs, original, startedAt,
  validate = requireEvidence, validateHistorical = validateHistoricalUiInstallation) {
  const stages = {}, repairs = []
  if (original?.status !== 'passed' || original.cancelled || original.failure || original.configuration !== 'Release' ||
      !/^[a-f0-9]{64}$/.test(input ?? '') || !environment ||
      !/^[a-f0-9]{64}$/.test(original.sourceHash ?? '') || !Number.isSafeInteger(startedAt) || startedAt <= 0 ||
      !original.executedCases?.length || original.executedCases.some(id => !id.startsWith('DictionaryUITests/DictionaryTouchTests/')))
    return { stages, repairs }
  const targets = ['app', 'runner'].filter(kind =>
    original[kind === 'app' ? 'installationReused' : 'runnerInstallationReused'] === true)
  for (const row of [...rows].sort((a, b) => b.measurement.startedAt - a.measurement.startedAt)) {
    if (!targets.length) break
    const m = row.measurement
    if (row.error || row.recordedStatus !== 'passed' || m.host !== measurementHost() ||
        m.environment !== JSON.stringify(environment) || m.runId !== original.runId ||
        m.simulatorId !== original.simulatorId || !Object.keys(m.cases).length ||
        !Object.keys(m.cases).every(id => id.startsWith('DictionaryUITests/DictionaryTouchTests/'))) continue
    try {
      const header = JSON.parse(fs.readFileSync(path.join(row.run, 'result.json'), 'utf8'))
      if (header.status !== 'passed' || header.sourceHash !== original.sourceHash ||
          header.completedAt > startedAt) continue
      const allCurrent = Object.keys(m.cases).every(id => caseInputs?.[id]?.includes(m.cases[id]))
      const { result } = allCurrent ? validate(root, row.run, input, JSON.stringify(environment))
        : validateHistorical(root, row.run, original, caseInputs)
      if (result.status !== 'passed' || result.cancelled || result.failure || result.configuration !== 'Release' ||
          result.runId !== original.runId || result.simulatorId !== original.simulatorId ||
          result.sourceHash !== original.sourceHash || !Number.isSafeInteger(result.completedAt) ||
          result.completedAt > startedAt) continue
      for (const kind of [...targets]) {
        const target = 'native-install/DictionaryTouch/Release/' + kind
        const reused = kind === 'app' ? 'installationReused' : 'runnerInstallationReused'
        const phase = result.timings?.find(p => p.stage === 'install' && p.status === 'passed' &&
          p.coverage?.includes(target) && Number.isSafeInteger(p.startedAt) && p.startedAt > 0 &&
          Number.isSafeInteger(p.finishedAt) && p.finishedAt >= p.startedAt && p.finishedAt <= result.completedAt)
        if (!phase || result[reused] !== false || !result.coverage?.includes(target)) continue
        stages[target] = phase.startedAt
        repairs.push({ target, run: path.relative(root, row.run), startedAt: phase.startedAt,
          completedAt: result.completedAt, reportHash: digest([result, m]), sharedInstallation: true })
        targets.splice(targets.indexOf(kind), 1)
      }
    } catch { /* Missing seals or an invalid original never repair installation. */ }
  }
  return { stages, repairs }
}
