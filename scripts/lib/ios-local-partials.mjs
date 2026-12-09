import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { measurementHost } from './ios-evidence-inputs.mjs'
import { suiteMeasurement, swiftCaseInput } from './ios-execution-inputs.mjs'
import { assertMeasurement, partialSeal } from './ios-local-measurement.mjs'
export { partialSeal, finishPartialMeasurement } from './ios-local-measurement.mjs'
export { partialMeasurement, registerPartial } from './ios-capacity-registration.mjs'
import { selection, readSession, sourceHash } from './ios-debug.mjs'
import { assertUiReadback, assertUiInteractionLog } from './ios-ui-readback.mjs'
import { readEvidenceResult, readState, evidenceRoot, inputHash } from './ios-verification.mjs'
import { equivalentCaseInputs } from './ios-equivalent-evidence.mjs'
import { validateCapacityPartial } from './ios-capacity-evidence.mjs'
import { assertEvidenceTerminal } from './ios-evidence-terminal.mjs'

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const read = file => {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('局部测量必须为受管普通文件。')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** The durable terminal record wins over a missing, truncated or altered result file. */
function failedAttempt(root, row, result) {
  const { measurement: m } = row
  let required = row.recordedRequired ?? result?.failure?.required
  // Older producers can time out before opening test.log. Keep the failed attempt,
  // but consume the matching startup observation as a runner barrier, not a case failure.
  if (prelaunchTimeout(root, row, result, required)) required = ['native-startup/DictionaryTouch/Release']
  const validTime = time => Number.isSafeInteger(time) && time > 0 && time <= Date.now()
  const time = [row.recordedAt, result?.completedAt, m.startedAt].find(validTime)
  return { required, time }
}

/** Only the stopped-before-restore path is dataset independent; missing baseline alone is insufficient. */
function beforeBaselineStop(row, result) {
  const m = row.measurement
  if (row.error || !row.registered || row.recordedStatus !== 'failed' || row.recordedCancelled ||
      m.schema !== 2 || m.baseline !== undefined || result?.cancelled || result?.failure?.stage !== 'initialize' ||
      row.recordedAt !== result?.completedAt || result?.runId !== m.runId || result?.simulatorId !== m.simulatorId)
    return false
  try {
    const stop = path.join(row.run, 'stop-reset.log')
    if (fs.realpathSync(stop) !== stop || !fs.lstatSync(stop).isFile()) return false
    return ['baseline-restore.log', 'baseline-capture.log', 'fixture.log', 'fixture.json', 'test.log', 'ui-launch.log']
      .every(name => {
        try { fs.lstatSync(path.join(row.run, name)); return false }
        catch (error) { if (error.code === 'ENOENT') return true; throw error }
      })
  } catch { return false }
}

function prelaunchTimeout(root, row, result, required) {
  const m = row.measurement, log = path.join(row.run, 'test.log')
  if (row.error || !row.registered || row.recordedStatus !== 'failed' || row.recordedCancelled ||
      result?.status !== 'failed' || result.cancelled || row.recordedAt !== result.completedAt ||
      !Number.isSafeInteger(result.completedAt) || result.completedAt > Date.now() ||
      result.error !== '测试启动阶段超时；构建和安装时间不计入该阶段。' ||
      (m.scheme ?? 'DictionaryTouch') !== 'DictionaryTouch' || result.configuration !== 'Release' ||
      result.runId !== m.runId || result.simulatorId !== m.simulatorId ||
      result.environment !== m.environment || !Array.isArray(required) || !required.length ||
      !Array.isArray(result.failure?.required) || !Array.isArray(result.executedCases) ||
      hash(required) !== hash(result.failure?.required) || required.some(key =>
        typeof key !== 'string' || !key.startsWith('case/DictionaryUITests/DictionaryTouchTests/') ||
        !Object.hasOwn(m.cases, key.slice(5))) ||
      hash(result.executedCases) !== hash(Object.keys(m.cases))) return false
  try {
    try { fs.lstatSync(log); return false } catch (error) { if (error.code !== 'ENOENT') return false }
    const bounded = name => {
      const file = path.join(row.run, name)
      if (fs.lstatSync(file).size > 65536) throw new Error('启动观察超过上限。')
      return read(file)
    }
    const phase = bounded('progress.json'), observed = bounded('observation.json')
    const timing = result.timings?.at(-1)
    if (!/^\.local\/ios\/tmp\/ai-agent\/ios-invocation-[A-Za-z0-9]+\/result.json$/.test(m.invocation ?? '')) return false
    const outerFile = path.join(root, m.invocation)
    if (fs.lstatSync(outerFile).size > 65536) return false
    const outer = read(outerFile), command = outer.command
    if (outer.scope !== 'invocation' || outer.run !== path.dirname(outerFile) ||
        !Number.isSafeInteger(outer.ownerPid) || outer.ownerPid <= 1 ||
        outer.mode !== 'debug run' || outer.phase !== 'execution' ||
        outer.status !== 'failed' || outer.cancelled || outer.error !== result.error ||
        !Number.isSafeInteger(outer.startedAt) || outer.startedAt > m.startedAt ||
        !Number.isSafeInteger(outer.finishedAt) || outer.finishedAt < result.completedAt || outer.finishedAt > Date.now() ||
        typeof command?.program !== 'string' || !command.program.endsWith('/CoreSimulator.framework/Versions/A/Resources/bin/simctl') ||
        !Number.isSafeInteger(command.pid) || command.pid <= 1 || command.pid === outer.ownerPid ||
        command.status !== 'exited' || command.exit !== 143 || !Number.isSafeInteger(command.startedAt) ||
        command.startedAt < phase.startedAt || !Number.isSafeInteger(command.completedAt) ||
        command.completedAt < command.startedAt || command.completedAt > result.completedAt) return false
    return phase.stage === 'test' && !phase.expectedFailure && !phase.scenario && phase.log === log &&
      hash(phase.coverage) === hash(required) && Number.isSafeInteger(phase.startedAt) &&
      phase.startedAt >= m.startedAt && phase.startedAt < result.completedAt &&
      timing?.stage === 'test' && timing.status === 'failed' && timing.log === log &&
      timing.startedAt === phase.startedAt && timing.finishedAt === result.completedAt &&
      observed.phaseStartedAt === phase.startedAt && observed.phaseLog === log &&
      observed.startupFailed === true && observed.anyStarted === false && !observed.active &&
      Array.isArray(observed.failedCases) && observed.failedCases.length === 0
  } catch { return false }
}

export function partialRuns(root, { groups = [], run: requestedRun } = {}) {
  const base = evidenceRoot(root), rows = new Map(), errors = [], state = readState(root)
  const registered = state.localAttempts ?? {}
  const route = relative => {
    if (!/^\.local\/ios\/tmp\/ai-agent\/ios-debug-[A-Za-z0-9]+\/run-[A-Za-z0-9]+$/.test(relative))
      throw new Error('局部任务登记路径无效。')
    return path.join(root, relative)
  }
  for (const [relative, attempt] of Object.entries(registered)) {
    const run = route(relative)
    assertMeasurement(attempt.measurement)
    rows.set(run, { run, measurement: attempt.measurement, registered: true,
      recordedAt: attempt.completedAt, recordedRequired: attempt.required,
      recordedStatus: attempt.status, recordedCancelled: attempt.cancelled })
  }
  if (fs.existsSync(base)) for (const name of fs.readdirSync(base).filter(n => /^ios-debug-[A-Za-z0-9]+$/.test(n))) {
    const directory = path.join(base, name)
    if (fs.realpathSync(directory) !== directory || !fs.lstatSync(directory).isDirectory()) continue
    for (const runName of fs.readdirSync(directory).filter(n => /^run-[A-Za-z0-9]+$/.test(n))) {
      const run = path.join(directory, runName), file = path.join(run, 'local-measurement.json')
      // Capacity has its own authoritative pre-execution route, never an App/UI success.
      if (Object.hasOwn(state.capacityAttempts ?? {},path.relative(root,run)) && !rows.has(run)) continue
      if (!fs.existsSync(file) && !rows.has(run)) continue
      try {
        if (fs.realpathSync(run) !== run) throw new Error('局部证据目录不能经符号链接。')
        readSession(base, directory, true)
        const measurement = read(file), registeredRow = rows.get(run), prior = registeredRow?.measurement
        assertMeasurement(measurement)
        const core = m => { const { baseline, ...body } = m; return body }
        if (prior && hash(core(prior)) !== hash(core(measurement))) throw new Error('局部路由与执行前登记不符。')
        rows.set(run, { ...registeredRow, run, measurement, registered: Boolean(prior) })
      } catch (error) {
        errors.push({ run, error: error.message })
        // A bad unrelated legacy file is isolated; a registered attempt retains its immutable routing.
        if (rows.has(run)) rows.get(run).error = error.message
      }
      if (rows.size > 10000) throw new Error('局部测量超过受管上限。')
    }
  }
  for (const row of rows.values()) if (!fs.existsSync(path.join(row.run, 'local-measurement.json')))
    row.error = '已登记局部测量缺失。'
  // Compare the consumer's actual targets before scanning unrelated history.
  // This only seeds source relations; all original attempts and failures remain below.
  if (requestedRun && rows.has(requestedRun))
    groups = [...groups, Object.keys(rows.get(requestedRun).measurement.cases)]
  const requestedTargets = [...new Set(groups.flat())]
  const caseInputs = equivalentCaseInputs(root, requestedTargets.length ? requestedTargets :
    [...new Set([...rows.values()].flatMap(row => Object.keys(row.measurement.cases)))])
  const legacy = Object.values(state.localFailures).filter(f => {
    const row = rows.get(f.run), m = row?.measurement
    if (!row?.registered || row.recordedAt !== f.completedAt ||
        !Array.isArray(row.recordedRequired) || !row.recordedRequired.length ||
        hash(row.recordedRequired) !== hash(f.required) || m.host !== measurementHost() || m.environment !== f.environment)
      return true
    // A matching path alone is insufficient: the authoritative route must still cover the current inputs.
    return Object.keys(m.cases).some(id => !caseInputs[id]?.includes(m.cases[id]))
  })
  const currentInput = legacy.length ? inputHash(root) : undefined
  const legacyFailures = legacy.filter(f => f.inputHash === currentInput)
  return { rows: [...rows.values()], errors, legacyFailures, caseInputs }
}

// Terminal authority is independent of the current execution fingerprint. Unknown
// historical positives are not reusable, but a canceled outer command is still a negative.
function assertTerminal(root, m, result, row) {
  if (row?.error) throw new Error(row.error)
  if (row?.registered && (row.recordedStatus !== 'passed' || row.recordedCancelled || row.recordedAt !== result.completedAt))
    throw new Error('执行前登记未取得一致的成功终态，不能由结果文件覆盖失败、取消或未完成。')
  if (result.status !== 'passed' || result.cancelled || result.failure)
    throw new Error('局部未取得成功终态。')
  assertEvidenceTerminal(root,m,result)
}

function checkedPartial(root, run, m, result, row) {
  assertTerminal(root, m, result, row)
  if (result.runId !== m.runId || result.simulatorId !== m.simulatorId ||
      result.completedAt < m.startedAt || result.measurementSeal !== partialSeal(run, m, result) ||
      JSON.stringify(Object.keys(m.cases)) !== JSON.stringify(result.executedCases))
    throw new Error('局部范围、摘要或归属不符。')
  const ui = (m.scheme ?? 'DictionaryTouch') === 'DictionaryTouch'
  if (ui && (!/^[a-f0-9]{64}$/.test(m.baseline ?? '') || result.configuration !== 'Release'))
    throw new Error('UI 基线或构建配置不符。')
  readEvidenceResult(root, run, result.inputHash, m.environment)
  if (ui) {
    const readback = result.timings?.find(t => t.coverage?.includes('native-readback/DictionaryTouch/Release'))
    if (readback?.status !== 'passed' || path.resolve(readback.log ?? '') !== path.join(run, 'readback.log'))
      throw new Error('局部缺少对应夹具的成功数据回读。')
    const selected = selection('--' + result.requested.kind, result.requested.name, [])
    assertUiReadback(selected, fs.readFileSync(readback.log, 'utf8'))
    assertUiInteractionLog(selected, fs.readFileSync(path.join(run, 'test.log'), 'utf8'))
  }
  return result
}

/** Formal CI receipts consume the same original seal, owner, baseline and terminal checks as aggregation. */
export function validateLocalPartial(root, run) {
  const snapshot = partialRuns(root, { run }), row = snapshot.rows.find(row => row.run === run)
  if (!row) return validateCapacityPartial(root,run)
  return validatePartialRow(root, row, snapshot.caseInputs)
}

/** Consume a row from the caller's real snapshot without rescanning all history. */
export function validatePartialRow(root, row, current) {
  if (row.error) throw new Error('UI 原始登记缺失或损坏，不能只用归档报告通过。')
  const m = row.measurement, run = row.run
  if (m.host !== measurementHost()) throw new Error('UI/原生原始封存不属于本宿主。')
  if (Object.keys(m.cases).some(id => !current[id]?.includes(m.cases[id])))
    throw new Error('UI 原始执行输入已失效。')
  return checkedPartial(root, run, m, read(path.join(run, 'result.json')), row)
}

/** Historical installation is usable only by a separately validated business
 * result from the exact same execution input, compiled image and owned device.
 * This does not certify any historical business case against current sources.
 */
export function validateHistoricalUiInstallation(root, run, original, currentCases) {
  const attempt = readState(root).localAttempts?.[path.relative(root, run)]
  if (!attempt || attempt.status !== 'passed' || attempt.cancelled)
    throw new Error('历史安装缺少权威成功登记。')
  const m = read(path.join(run, 'local-measurement.json'))
  assertMeasurement(m)
  const { baseline: ignored, ...body } = m
  const { baseline: priorBaseline, ...prior } = attempt.measurement
  const result = read(path.join(run, 'result.json'))
  if (m.schema !== 2 || hash(body) !== hash(prior) || m.host !== measurementHost() ||
      (m.scheme ?? 'DictionaryTouch') !== 'DictionaryTouch' ||
      original?.status !== 'passed' || original.cancelled || original.failure ||
      original.configuration !== 'Release' || !/^[a-f0-9]{64}$/.test(original.inputHash ?? '') ||
      !/^[a-f0-9]{64}$/.test(original.sourceHash ?? '') ||
      result.inputHash !== original.inputHash || result.sourceHash !== original.sourceHash ||
      result.environment !== original.environment || m.environment !== original.environment ||
      m.runId !== original.runId || m.simulatorId !== original.simulatorId ||
      !Object.keys(m.cases).some(id => currentCases?.[id]?.includes(m.cases[id])))
    throw new Error('历史安装与有效业务来源的输入、编译或归属不符。')
  return { result: checkedPartial(root, run, m, result, {
    registered: true, recordedStatus: attempt.status, recordedCancelled: attempt.cancelled,
    recordedAt: attempt.completedAt
  }) }
}

const compilerPhase = target => /^(?:check\/(?:app-build|probe-build|resources\/source)|native-build\/DictionaryTouch\/Release)$/.test(target)
const startupPhase = target => target === 'native-startup/DictionaryTouch/Release'
const initializePhase = target => target === 'native-initialize/DictionaryTouch/Release'
const nonCasePhase = target => compilerPhase(target) || startupPhase(target) ||
  /^native-(?:boot$|(?:install|initialize|readback)\/DictionaryTouch\/Release(?:\/(?:app|runner))?$)/.test(target)

/** Checked current runs can prove shared preparation without certifying another business case.
 * Compilation additionally binds the full compiled source; skipped phases cannot repair a failure.
 */
function currentPreparationProofs(root, environment, snapshot) {
  let compiled
  try { compiled = sourceHash(root, JSON.stringify(environment)) } catch { return [] }
  return snapshot.rows.flatMap(row => {
    const m = row.measurement
    if (row.error || m.schema !== 2 || m.host !== measurementHost() || m.environment !== JSON.stringify(environment)) return []
    const ids = Object.keys(m.cases ?? {}), current = snapshot.caseInputs ?? equivalentCaseInputs(root, ids)
    if (!ids.length || ids.some(id => !current[id]?.includes(m.cases[id]))) return []
    try {
      const result = read(path.join(row.run, 'result.json'))
      const buildOnly = result.sourceHash === compiled &&
        result.timings?.some(t => t.status === 'passed' && t.coverage?.some(compilerPhase))
      const startupOnly = ids.every(id => id.startsWith('DictionaryUITests/DictionaryTouchTests/')) &&
        result.coverage?.includes('native-startup/DictionaryTouch/Release') && result.timings?.some(t =>
          t.stage === 'test' && t.status === 'passed' && t.coverage?.some(key => key.startsWith('case/') && ids.includes(key.slice(5))))
      // stop-initialize always executes, even when the existing database initialization is cached.
      // This proves stopping the App only, not a fresh database initialization.
      const resetOnly = ids.every(id => id.startsWith('DictionaryUITests/DictionaryTouchTests/')) && result.timings?.some(t =>
          t.stage === 'initialize' && t.status === 'passed' && t.coverage?.includes('native-initialize/DictionaryTouch/Release'))
      if (!buildOnly && !startupOnly && !resetOnly) return []
      checkedPartial(root, row.run, m, result, row)
      return [{ run: row.run, m, result, buildOnly, startupOnly, resetOnly }]
    } catch { return [] }
  })
}

/** One failure authority for native and UI. A local native repair never replaces the full SQLite suite. */
export function partialFailureStatus(root, suite, environment, snapshot) {
  const ui = suite.kind === 'ui', native = suite.kind === 'native' || suite.kind === 'full' && suite.mode === 'ios-smoke'
  if (!ui && !native) return { failureTimes: {}, repairs: [], errors: [] }
  const owners = ui ? snapshot.preparationOwners : undefined
  if (owners !== undefined && (!(owners instanceof Set) || !owners.size))
    throw new Error('设备阶段隔离缺少已验证的业务归属。')
  const expected = ui || suite.kind === 'native' ? selection(suite.case ? '--case' : '--scenario', suite.case ?? suite.scenario, []).cases : []
  const relevant = id => ui || suite.kind === 'native' ? expected.includes(id) : id.startsWith('NativeTests/')
  const failures = [], successes = [], errors = []
  for (const row of snapshot.rows) {
    const m = row.measurement
    const ids = Object.keys(m.cases ?? {}).filter(relevant)
    if (!ids.length || m.host !== measurementHost() || m.environment !== JSON.stringify(environment)) continue
    const current = snapshot.caseInputs ?? equivalentCaseInputs(root,ids)
    const matching = ids.filter(id => current[id]?.includes(m.cases[id]))
    const unproven = !matching.length
    // Unknown historical inputs cannot supply successes. A durable related negative
    // still prevents returning to an older green; do not claim it repaired by equivalence.
    if (unproven && !row.registered) continue
    const negativeIds = row.registered ? ids : matching
    let result
    const addFailure = (required, time) => {
      const targets = Array.isArray(required) && required.length && required.every(key =>
        typeof key === 'string' && (key.startsWith('case/') ? Object.hasOwn(m.cases, key.slice(5))
          : /^(?:native-|check\/|scenario\/|recovery\/)/.test(key))) ? required : negativeIds.map(id => 'case/' + id)
      for (let target of targets) {
        if (target.startsWith('case/') && !negativeIds.includes(target.slice(5))) continue
        // Device state belongs to its original session. Selecting a complete,
        // validated replacement business cohort does not repair or erase the old
        // device. Source compilation, case and data readback failures remain shared.
        if (owners && typeof m.runId === 'string' && typeof m.simulatorId === 'string' &&
            /^native-(?:boot$|(?:install|initialize|startup)\/DictionaryTouch\/Release(?:\/(?:app|runner))?$)/.test(target) &&
            !owners.has(JSON.stringify([m.runId, m.simulatorId]))) continue
        const targetIds = target.startsWith('case/') ? [target.slice(5)] : negativeIds
        if (m.scenario && target === 'case/NativeTests/NativeSqliteTests/testOfflineDictionaryScenario') target = 'scenario/' + m.scenario
        failures.push({ target, time: Number.isSafeInteger(time) && time > 0 && time <= Date.now() ? time : m.startedAt,
          m, ids: targetIds, unproven: targetIds.some(id => !matching.includes(id)), beforeBaselineStop: beforeBaselineStop(row, result) })
      }
    }
    try {
      if (![1, 2].includes(m.schema) || !Number.isSafeInteger(m.startedAt) || m.startedAt <= 0 || m.startedAt > Date.now())
        throw new Error('登记时间或格式无效。')
      if (row.error) throw new Error(row.error)
      const file = path.join(row.run, 'result.json')
      result = fs.existsSync(file) ? read(file) : undefined
      if (unproven) {
        if (!result) throw new Error('已登记结果缺失。')
        assertTerminal(root,m,result,row)
        continue
      }
      if (!result || result.status !== 'passed') {
        const failure = failedAttempt(root, row, result)
        addFailure(failure.required, failure.time)
        continue
      }
      checkedPartial(root, row.run, m, result, row)
      successes.push({ run: row.run, m, result })
    } catch (error) {
      errors.push({ run: row.run, error: error.message })
      const failure = failedAttempt(root, row, result)
      addFailure(failure.required, failure.time)
    }
  }
  for (const f of snapshot.legacyFailures) {
    if (f.environment && f.environment !== JSON.stringify(environment)) continue
    for (const target of f.required ?? []) {
      const applicable = target.startsWith('case/') ? relevant(target.slice(5)) : native
        ? /^(scenario\/|recovery\/|native-.*\/App\/Debug)/.test(target)
        : /native-.*\/DictionaryTouch\/Release/.test(target) || /^check\/(?:app-build|probe-build|resources\/source)$/.test(target)
      if (applicable) {
        const row = snapshot.rows.find(row => row.run === f.run && row.registered && row.recordedAt === f.completedAt && Array.isArray(row.recordedRequired) &&
          hash(row.recordedRequired) === hash(f.required) && row.measurement.environment === f.environment)
        let stoppedBeforeBaseline = false
        try { if (row) stoppedBeforeBaseline = beforeBaselineStop(row, read(path.join(row.run, 'result.json'))) } catch { /* Keep the original barrier. */ }
        failures.push({ target, time: f.completedAt, legacy: f,
          ...(stoppedBeforeBaseline ? { m: row.measurement, beforeBaselineStop: true } : {}) })
      }
    }
  }
  const failureTimes = {}, repairs = []
  if (ui && failures.some(f => compilerPhase(f.target) || startupPhase(f.target) ||
      (initializePhase(f.target) && f.beforeBaselineStop)))
    successes.push(...currentPreparationProofs(root, environment, snapshot))
  for (const f of failures) {
    const repaired = successes.find(proof => {
      // Prove only the blocked stop operation. A reused database is not a fresh initialization.
      if (proof.resetOnly && initializePhase(f.target) && f.beforeBaselineStop)
        return proof.m.startedAt > f.time && proof.m.runId === f.m.runId && proof.m.simulatorId === f.m.simulatorId &&
          proof.result.timings.some(t => t.stage === 'initialize' && t.status === 'passed' &&
            t.coverage?.includes(f.target) && Number.isSafeInteger(t.startedAt) &&
            t.startedAt > f.time && t.startedAt <= proof.result.completedAt)
      // Runner startup does not consume a ledger baseline. A later, fully checked UI run
      // on the same owned device repairs startup only, never a case or data/readback failure.
      if (proof.startupOnly && startupPhase(f.target)) return proof.m.startedAt > f.time &&
        proof.m.runId === f.m?.runId && proof.m.simulatorId === f.m?.simulatorId &&
        proof.result.timings.some(t => t.stage === 'test' && t.status === 'passed' &&
          Number.isSafeInteger(t.startedAt) && t.startedAt > f.time && t.startedAt <= proof.result.completedAt)
      if (proof.buildOnly) return compilerPhase(f.target) && proof.m.startedAt > f.time &&
        proof.m.runId === f.m?.runId && proof.m.simulatorId === f.m?.simulatorId &&
        proof.result.coverage.includes(f.target) && proof.result.timings.some(t => t.status === 'passed' &&
          Number.isSafeInteger(t.startedAt) && t.startedAt > f.time && t.coverage?.includes(f.target))
      if (f.unproven && f.target.startsWith('case/')) return false
      if (proof.m.startedAt <= f.time || !proof.result.coverage.includes(f.target)) return false
      if (f.legacy) {
        if (proof.result.inputHash !== f.legacy.inputHash) return false
      } else {
        const current = snapshot.caseInputs ?? equivalentCaseInputs(root,f.ids)
        if (!f.ids.some(id => current[id]?.includes(proof.m.cases[id]) &&
            (f.unproven || current[id]?.includes(f.m.cases[id])))) return false
        if (ui) {
          if (proof.m.runId !== f.m.runId || proof.m.simulatorId !== f.m.simulatorId) return false
          // A preparation failure may precede baseline capture. It can only be repaired by an
          // actually repeated preparation phase; case/readback failures still need the same baseline.
          const beforeBaseline = !f.m.baseline && /^(?:native-(?:build|install|initialize)\/DictionaryTouch\/Release(?:\/(?:app|runner))?|check\/(?:app-build|probe-build|resources\/source))$/.test(f.target)
          if (!beforeBaseline && (!f.m.baseline || proof.m.baseline !== f.m.baseline)) return false
        }
      }
      if (/^(native-|check\/)/.test(f.target)) return proof.m.schema === 2 && proof.result.timings?.some(t => t.status === 'passed' && t.coverage?.includes(f.target))
      return true
    })
    if (repaired) repairs.push({ target: f.target, run: repaired.run, completedAt: repaired.result.completedAt,
      ...(f.beforeBaselineStop ? { recoveredSubphase: 'stop-before-baseline' } : {}),
      ...(f.unproven ? {reverifiedCurrentTarget:true} : {}),
      reportHash: hash([read(path.join(repaired.run, 'result.json')), repaired.m]) })
    else failureTimes[f.target] = Math.max(failureTimes[f.target] ?? 0, f.time)
  }
  return { failureTimes, repairs, errors }
}

/** Independent checked fixtures can cover a suite; every proof retains its own readback and ownership. */
export function aggregatePartials(root, suite, environment, rows, barrier = 0, caseInputs) {
  if (!['ui', 'native'].includes(suite.kind)) return undefined
  const expected = selection(suite.case ? '--case' : '--scenario', suite.case ?? suite.scenario, []).cases
  const inputs = caseInputs ?? equivalentCaseInputs(root, expected)
  const policyFile = path.join(root, 'config/ios-ci.json')
  const atomic = fs.existsSync(policyFile) && JSON.parse(fs.readFileSync(policyFile, 'utf8')).validationScope === 1
  const candidates = new Map(), failures = new Map(), errors = []
  const keyboard = 'DictionaryUITests/DictionaryTouchTests/test00DebugKeyboardReady'
  const prerequisites = new Map()
  let neutralKeyboard = false
  try {
    // Exact reviewed no-write implementation and all its shared Swift dependencies.
    // Any new typing, save action or helper change disables cross-baseline prerequisite reuse.
    neutralKeyboard = swiftCaseInput(fs.readFileSync(path.join(root,'app/ios/App/UITests/DictionaryTouchTests.swift'),'utf8'),
      'test00DebugKeyboardReady') === 'b07652a7828f03bf1f9b07e77612d09654f83cdf08b9cf8b086ec9d4d19507a8'
  } catch { /* Unknown prerequisite remains bound to its business baseline. */ }
  for (const row of rows) {
    const { run, measurement: m } = row
    const relevant = expected.filter(id => inputs[id]?.includes(m.cases?.[id]))
    const unproven = !relevant.length
    if (unproven && !row.registered) continue
    const negativeIds = row.registered ? expected.filter(id=>Object.hasOwn(m.cases,id)) : relevant
    if (!negativeIds.length) continue
    if (m.host !== measurementHost() || m.environment !== JSON.stringify(environment)) continue
    let result
    const rememberFailure = () => {
      const failure = failedAttempt(root, row, result)
      const targeted = Array.isArray(failure.required) ? failure.required.map(key =>
        typeof key === 'string' && key.startsWith('case/') ? key.slice(5) : undefined) : []
      // A recorded non-case failure remains a phase barrier in partialFailureStatus;
      // it is not evidence that any of the not-yet-executed business cases failed.
      const known = targeted.length && failure.required.every((key, i) => typeof key === 'string' &&
        (targeted[i] ? Object.hasOwn(m.cases, targeted[i]) : nonCasePhase(key)))
      for (const id of negativeIds.filter(id => !known || targeted.includes(id)))
        failures.set(id, Math.max(failures.get(id) ?? 0, failure.time))
    }
    try {
      if (![1, 2].includes(m.schema) || m.host !== measurementHost() || m.environment !== JSON.stringify(environment) ||
          !Number.isSafeInteger(m.startedAt) || m.startedAt <= 0 || m.startedAt > Date.now())
        throw new Error('局部宿主、工具链或时间无效。')
      const file = path.join(run, 'result.json')
      result = fs.existsSync(file) ? read(file) : undefined
      if (unproven) {
        if (!result) throw new Error('已登记结果缺失。')
        assertTerminal(root,m,result,row)
        continue
      }
      if (!result || result.status !== 'passed') { rememberFailure(); continue }
      if (row.error) throw new Error(row.error)
      checkedPartial(root, run, m, result, row)
      // New protocol: a stateful group passes in one sealed run. Never assemble
      // individually green cancel/confirm/relaunch cases into an invented run.
      const group = hash([m.runId, m.simulatorId, m.baseline, m.environment, ...(atomic ? [run] : [])])
      if (!candidates.has(group)) candidates.set(group, new Map())
      for (const id of relevant) {
        const prior = candidates.get(group).get(id)
        const proof = { run, completedAt: result.completedAt, startedAt: m.startedAt,
            runId:m.runId, simulatorId:m.simulatorId, baseline:m.baseline,
            reportHash: hash([fs.readFileSync(file, 'utf8'), fs.readFileSync(path.join(run, 'test.log'), 'utf8'),
              ...(suite.kind === 'ui' ? [fs.readFileSync(path.join(run, 'readback.log'), 'utf8')] : []), m]) }
        if (!prior || prior.completedAt < result.completedAt) candidates.get(group).set(id, proof)
        const owner = hash([m.runId,m.simulatorId,m.environment])
        if (neutralKeyboard && id === keyboard && (!prerequisites.has(owner) || prerequisites.get(owner).completedAt < result.completedAt))
          prerequisites.set(owner,{...proof,prerequisite:true})
      }
    } catch (error) {
      errors.push({ run, error: error.message })
      // Use the durable target/time even if the per-run result or measurement was lost.
      rememberFailure()
    }
  }
  let best = new Map()
  for (const group of candidates.values()) {
    const valid = new Map([...group].filter(([id, proof]) => proof.startedAt > Math.max(barrier, failures.get(id) ?? 0)))
    const first = group.values().next().value
    const prerequisite = first && prerequisites.get(hash([first.runId,first.simulatorId,JSON.stringify(environment)]))
    if (!atomic && prerequisite && prerequisite.startedAt > Math.max(barrier, failures.get(keyboard) ?? 0))
      valid.set(keyboard,prerequisite)
    if (valid.size > best.size) best = valid
  }
  const proofs = [...best].map(([id, proof]) => ({ id, ...proof }))
  return { status: best.size === expected.length ? 'passed' : 'not-verified',
    missingCases: expected.filter(id => !best.has(id)), proofs, errors, failureTimes: Object.fromEntries(failures),
    measurementInput: suiteMeasurement(root, suite), reportHash: hash(proofs), host: measurementHost(),
    environmentHash: hash(environment), completedAt: Math.max(0, ...proofs.map(p => p.completedAt)) }
}
