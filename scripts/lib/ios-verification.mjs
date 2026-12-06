import { compilerFailures, verifiedCompilerProofs } from './ios-compiler-proofs.mjs'
import fs from 'node:fs'
import { validateLocalPartial } from './ios-local-partials.mjs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { release } from 'node:os'
import { createExecutionDeadline, classifyFailure, latencyWarning } from './ios-execution-policy.mjs'
import { readSession, sourceHash, hashPaths, selection } from './ios-debug.mjs'
import { checkDefinition, scriptTestFiles } from './ios-checks.mjs'
import { assertScriptReport } from './ios-test-reports.mjs'
import { errorMessage } from './ios-errors.mjs'
import { commonPrecondition, engineeringFailures, engineeringStageAfter } from './ios-common-checks.mjs'

export const controlInputs = [
  'config/ios-artifacts.json',
  'scripts/ios-app.sh',
  'scripts/ios-app.mjs',
  'scripts/ios-capacity-report.mjs',
  'scripts/ios-coverage.mjs',
  'scripts/ios-install-gate.mjs',
  'scripts/ios-signing-check.mjs',
  'scripts/fixtures/capacity-report.mjs',
  'scripts/lib',
  'scripts/fixtures/dictionary-touch.py',
  'scripts/fixtures/ios-ui-baseline.py',
  'scripts/fixtures/ios_data_management.py',
  'scripts/tests/ios-cache.test.mjs',
  'scripts/verify-ios-resources.mjs',
  'scripts/ios-storage-policy.mjs',
  'scripts/tests/ios-debug.test.mjs',
  'scripts/tests/ios-verification.test.mjs',
  'scripts/tests/ios-resources.test.mjs',
  'scripts/tests/ios-ci.test.mjs',
  'scripts/ios-ci.mjs',
  'scripts/ios-ci.sh',
  'config/ios-ci.json',
  'config/ios-security-exceptions.json',
  'config/ios-simulator-performance.json',
  'scripts/tests/ios-security-cases.py',
  'scripts/toolchain.sh',
  'package.json',
  '.nvmrc'
]
// These are execution ceilings, not App performance or business assertions.
export const budgets = Object.fromEntries(
  ['build', 'install', 'boot', 'initialize', 'check', 'startup', 'testCase'].map(stage => [stage, Infinity])
)
// Deliberate interruption is a bounded recovery protocol, independent of execution ceilings.
budgets.interruption = 120_000
export const totalBudgets = { acceptance: Infinity, touch: Infinity, engineering: Infinity }
export function totalBudgetFor() { return Infinity }
export const createDeadline = createExecutionDeadline
const digest = (text) => createHash('sha256').update(text).digest('hex')
const cacheRepairKey = (inputs, environment, key) => digest(inputs + '\0' + environment + '\0' + key)
const cachedPhase = (key) => /^(native-build|native-install|native-initialize)\//.test(key)
export const evidenceRoot = (root) => path.join(root, '.local/ios/tmp/ai-agent')
const stateFile = (root) => path.join(evidenceRoot(root), 'ios-verification-state.json')
export const inputHash = (root) =>
  digest(
    sourceHash(root, [process.version, process.platform, process.arch, release()].join('/')) +
      hashPaths(root, [...new Set([...controlInputs, ...scriptTestFiles(root)])])
  )
export const verificationHash = (root, environment) => digest(inputHash(root) + '\0' + environment)
export function writeJson(file, value) {
  const temporary = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 })
  fs.renameSync(temporary, file)
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
export const caseKey = (id) => 'case/' + id
export const scenarioKey = (name) =>
  'scenario/NativeTests/NativeSqliteTests/testOfflineDictionaryScenario/' + name
export function selectedCoverage(selected) {
  if (selected.recoveryPhases) return selected.recoveryPhases.map((p) => 'recovery/' + p)
  return [...selected.cases.map(caseKey), ...(selected.scenario ? [scenarioKey(selected.scenario)] : [])]
}
export const recoveryKeys = ['snapshot-ready', 'migration-recorded', 'upgrade-committed'].map(
  (p) => 'recovery/' + p
)

/** v1 的最近记录和仍在保留的逐轮回执一起迁移，不把已有失败次数清零。 */
export function readState(root) {
  if (!fs.existsSync(stateFile(root)))
    return { schema: 2, attempts: {}, history: [], localFailures: {}, cacheRepairs: {} }
  const state = readJson(stateFile(root))
  if (state.schema === 2 && Array.isArray(state.history) && state.attempts && state.localFailures)
    return { ...state, cacheRepairs: state.cacheRepairs ?? {} }
  if (state.schema !== 1 || !state.attempts || Array.isArray(state.attempts))
    throw new Error('完整验收状态损坏，先排查，不自动清空。')
  const records = new Map()
  for (const name of fs.readdirSync(evidenceRoot(root)).filter((n) => /^ios-full-[A-Za-z0-9]+$/.test(n))) {
    const file = path.join(evidenceRoot(root), name, 'result.json')
    if (fs.existsSync(file) && fs.lstatSync(file).isFile()) {
      const value = readJson(file)
      if (['ios-smoke', 'ios-touch'].includes(value.mode) && value.fingerprint && value.run)
        records.set(value.run, value)
    }
  }
  for (const value of Object.values(state.attempts))
    if (!records.has(value.run)) records.set(value.run, value)
  return {
    schema: 2,
    attempts: state.attempts,
    history: [...records.values()].sort((a, b) => a.startedAt - b.startedAt),
    localFailures: {},
    cacheRepairs: {},
    ...(state.engineeringAttempts !== undefined ? { engineeringAttempts: state.engineeringAttempts } : {})
  }
}
const covers = (coverage, required) => required.every((key) => coverage.includes(key))
function relevant(mode, keys) {
  return keys.some(
    (key) =>
      key.startsWith('check/') ||
      key.startsWith('app-test/') ||
      key.startsWith('native-') ||
      (mode === 'ios-smoke'
        ? key.startsWith('recovery/') ||
          key.startsWith('scenario/NativeTests/') ||
          key.startsWith('case/NativeTests/')
        : key.startsWith('case/DictionaryUITests/'))
  )
}

/** 每个模式在当前输入的最后结论优先于该模式在其他输入的最新记录。 */
function currentAttempts(state, fingerprint) {
  const attempts = new Map()
  for (const attempt of state.history) {
    if (attempt.fingerprint === fingerprint) attempts.set(attempt.mode, attempt)
  }
  return attempts
}

/** 非 XCTest 失败按已注册阶段处理；恢复用例按稳定的阶段键处理，不要求单跑中断半流程。 */
export function failureDetails(attempt, failedCases = []) {
  const progress = path.join(attempt.run, 'progress.json')
  const phase = fs.existsSync(progress) ? readJson(progress) : undefined
  if (phase?.coverage?.some((k) => k.startsWith('recovery/')))
    return { stage: phase.stage, required: phase.coverage }
  if (phase?.stage === 'test' && phase.scenario)
    return { stage: 'test', required: [scenarioKey(phase.scenario)] }
  const observedFile = path.join(attempt.run, 'observation.json')
  let observed
  if (!failedCases.length && phase?.stage === 'test' && fs.existsSync(observedFile)) {
    observed = readJson(observedFile)
    if (observed.phaseStartedAt === phase.startedAt && observed.phaseLog === phase.log)
      failedCases = observed.failedCases?.length
        ? observed.failedCases
        : observed.active
          ? [observed.active.id]
          : []
  }
  const legacyRecovery =
    phase?.log &&
    path
      .basename(phase.log)
      .match(/^(?:recovery|interruption)-(snapshot-ready|migration-recorded|upgrade-committed)/)
  if (legacyRecovery) return { stage: 'test', required: ['recovery/' + legacyRecovery[1]] }
  if (failedCases.length)
    return {
      stage: 'test',
      required: failedCases.flatMap((id) =>
        id.endsWith('/testRecoverProcessInterruption') || id.endsWith('/testPrepareProcessInterruption')
          ? recoveryKeys
          : [caseKey(id)]
      )
    }
  // Only a positively identified pre-test failure belongs to the runner. Unknown exits,
  // interrupted cases and missing/corrupt logs retain the conservative original targets.
  if (phase?.stage === 'test' && !phase.expectedFailure && !phase.scenario) {
    const startup = phase.coverage?.filter(key => /^native-startup\/(?:App\/Debug|DictionaryTouch\/Release)$/.test(key)) ?? []
    const target = startup.length === 1 ? startup[0] : phase.coverage?.length &&
      phase.coverage.every(key => key.startsWith('case/DictionaryUITests/DictionaryTouchTests/'))
      ? 'native-startup/DictionaryTouch/Release' : undefined
    const boundary = attempt.evidenceRoot ?? (attempt.root && evidenceRoot(attempt.root))
    if (target && boundary && path.isAbsolute(phase.log ?? '') && phase.log.startsWith(boundary + path.sep) &&
        fs.existsSync(phase.log) && fs.realpathSync(phase.log) === phase.log &&
        fs.lstatSync(phase.log).isFile() && fs.statSync(phase.log).size <= 16 * 1024 * 1024) {
      const log = fs.readFileSync(phase.log, 'utf8')
      const entered = /Test Case '-\[[^\r\n]+\]' (?:started|passed|failed|exceeded execution time allowance)/.test(log)
      const timedOut = observed?.phaseStartedAt === phase.startedAt && observed?.phaseLog === phase.log &&
        observed.startupFailed === true && observed.anyStarted === false
      const denied = /Simulator device failed to launch [^\r\n]*\.xctrunner/.test(log) &&
        /Application failed preflight checks|Failed to install or launch the test runner/.test(log)
      if (!entered && (timedOut || denied)) return { stage: 'startup', required: [target] }
    }
  }
  if (phase?.report && phase.coverage?.includes('check/app-tests')) {
    const report = readVitest(phase.report, attempt.root)
    if (report.failed.length) return { stage: 'check', required: report.failed }
  }
  if (phase?.coverage?.length) return { stage: phase.stage ?? 'test', required: phase.coverage }
  // 兼容 v1 恢复阶段日志；中断的运行也可从最近日志重建所需局部目标。
  if (phase?.log) {
    const match = path
      .basename(phase.log)
      .match(/^(?:recovery|interruption)-(snapshot-ready|migration-recorded|upgrade-committed)/)
    if (match) return { stage: 'test', required: ['recovery/' + match[1]] }
  }
  return { stage: 'launcher', required: ['check/script-tests'] }
}
export function readVitest(file, root) {
  if (!fs.existsSync(file)) return { passed: [], failed: [] }
  return vitestTargets(readJson(file), root)
}

/** Standalone checks and engineering preconditions use identical exact target identities. */
export function vitestTargets(result, root) {
  const passed = [],
    failed = []
  for (const suite of result.testResults ?? [])
    for (const test of suite.assertionResults ?? []) {
      const key =
        'app-test/' +
        path.relative(path.join(root, 'app'), suite.name).split(path.sep).join('/') +
        '#' +
        test.fullName
      if (test.status === 'passed') passed.push(key)
      if (test.status === 'failed') failed.push(key)
    }
  if (
    !failed.length &&
    (result.numFailedTestSuites > 0 || (result.testResults ?? []).some((s) => s.status === 'failed'))
  )
    failed.push('check/app-tests')
  return { passed, failed }
}
export function recordLocal(root, run, result) {
  const state = readState(root)
  const registered = state.localAttempts?.[path.relative(root, run)]
  if (registered) Object.assign(registered, { status: result.status, completedAt: result.completedAt,
    required: result.failure?.required, cancelled: result.cancelled })
  if (result.status !== 'passed' && (!result.cancelled || result.compilerInput) && result.failure?.observed !== false) {
    const failure = result.failure ?? { required: result.coverage ?? ['check/script-tests'] }
    const key = digest(
      result.inputHash + '\0' + (result.environment ?? '') + '\0' + failure.required.join('\0')
    )
    state.localFailures[key] = {
      run,
      completedAt: result.completedAt,
      inputHash: result.inputHash,
      ...(result.compilerInput ? {compilerInput:result.compilerInput,check:result.check,options:result.options} : {}),
      environment: result.environment,
      required: failure.required
    }
  }
  if (result.status === 'passed') {
    // 缓存修复是逐阶段、逐输入的事实；不把完整失败/未完成记录改为通过。
    if (result.scope === 'partial' && result.environment) {
      for (const key of result.coverage.filter(cachedPhase)) {
        const identity = cacheRepairKey(result.inputHash, result.environment, key)
        if (state.cacheRepairs[identity]?.completedAt >= result.completedAt) continue
        state.cacheRepairs[identity] = {
          run,
          inputHash: result.inputHash,
          environment: result.environment,
          completedAt: result.completedAt
        }
      }
    }
    for (const failure of Object.values(state.localFailures)) {
      if (
        failure.inputHash === result.inputHash &&
        (!failure.environment || failure.environment === result.environment) &&
        result.completedAt > failure.completedAt &&
        covers(result.coverage, failure.required)
      )
        failure.repairedAt = result.completedAt
    }
  }
  writeJson(stateFile(root), state)
}

/** 失败阶段必须重做；成功修复后恢复缓存，不把旧输入故障永久变成缓存禁用。 */
export function needsPhaseRepair(root, key, environment) {
  const state = readState(root)
  const inputs = inputHash(root)
  const current = currentAttempts(state, digest(inputs + '\0' + environment))
  const repaired = state.cacheRepairs[cacheRepairKey(inputs, environment, key)]
  const repairedAfter = (time) => repaired?.completedAt > time
  const pendingFull = Object.entries(state.attempts)
    .map(([mode, attempt]) => current.get(mode) ?? attempt)
    .some(
      (a) =>
        a.status !== 'passed' &&
        (a.failure ?? failureDetails({ ...a, root }, a.failedCases)).required.includes(key) &&
        !repairedAfter(a.finishedAt ?? a.startedAt)
    )
  if (pendingFull) return true
  const compilerBarriers = compilerFailures(root, inputs).filter(failure =>
    failure.required.includes(key) &&
    (!environment || !failure.environment || failure.environment === environment))
  if (compilerBarriers.length) {
    // A changed global input must not turn an unresolved compiler failure into a
    // cache hit. Reuse a later sealed source-only repair without rerunning it.
    let toolchain
    try { toolchain = typeof environment === 'string' ? JSON.parse(environment) : environment }
    catch { return true }
    const proofs = verifiedCompilerProofs(root, inputs, toolchain, { targets: [key] })
    if (compilerBarriers.some(failure => !proofs.some(proof => proof.stages[key] > failure.completedAt))) return true
  }
  return Object.values(state.localFailures).filter(failure => !failure.compilerInput).some(
    (f) =>
      !f.repairedAt &&
      !repairedAfter(f.completedAt) &&
      f.inputHash === inputs &&
      (!environment || !f.environment || f.environment === environment) &&
      f.required.includes(key)
  )
}

/** All native/UI consumers, including an identical --from input, must re-read the original seal.
 * The low-level reader below checks structure only and is used internally by checkedPartial;
 * keeping the two levels separate avoids recursive validation and an identical-input bypass.
 */
export function requireEvidence(root, input, currentInput, environment) {
  if (!input) throw new Error('完整验收前必须先通过局部验证，并用 --from RUN_DIRECTORY 指定成功证据。')
  const run = path.resolve(input), base = fs.realpathSync(evidenceRoot(root))
  if (fs.realpathSync(run) !== run) throw new Error('拒绝非受管局部证据路径。')
  if (path.dirname(run) === base && /^ios-(?:command|full)-[A-Za-z0-9]+$/.test(path.basename(run)))
    return commonPrecondition(root, run, currentInput, environment)
  if (path.dirname(run) === base && /^ios-check-[A-Za-z0-9]+$/.test(path.basename(run))) {
    const header = readJson(path.join(run, 'result.json'))
    if (['app-build', 'probe-build', 'native-build'].includes(header.check) ||
        header.check === 'resources' && (header.options?.target ?? 'source') === 'source')
      return commonPrecondition(root, run, currentInput, environment)
    return readEvidenceResult(root, run, currentInput, environment)
  }
  const session = readSession(base, path.dirname(run), true)
  if (!/^run-[A-Za-z0-9]+$/.test(path.basename(run))) throw new Error('拒绝非受管局部证据路径。')
  const result = readJson(path.join(run, 'result.json'))
  const selected = selection('--' + result.requested?.kind, result.requested?.name,
    readJson(path.join(root, 'app/native-tests/scenarios.json')))
  // Registration takes precedence over a result's claimed selector, including Capacity.
  if (result.inputHash !== currentInput && currentInput !== inputHash(root))
    throw new Error('局部证据失败、过期、版本不符或环境不符。')
  try {
    const checked = validateLocalPartial(root, run)
    if (checked.runId !== session.context.runId || checked.simulatorId !== session.context.simulatorId ||
        (checked.environment && checked.environment !== environment) ||
        digest(JSON.stringify(checked)) !== digest(JSON.stringify(result)))
      throw new Error('局部证据环境、归属或原始结果发生变化。')
    // Capacity may only prove its measured cases, not borrow unsealed generic build keys.
    return { run, result: selected.scheme === 'Capacity' ? {...checked,coverage:selectedCoverage(selected)} : checked }
  } catch (cause) {
    throw new Error(`局部证据失败、过期、版本不符或环境不符（无有效原始封存证据）：${errorMessage(cause)}`, { cause })
  }
}

/** 校验本工作区的实际局部回执；Node 局部不绑定 Xcode，原生局部须匹配运行环境。 */
export function readEvidenceResult(root, input, currentInput, environment) {
  if (!input) throw new Error('完整验收前必须先通过局部验证，并用 --from RUN_DIRECTORY 指定成功证据。')
  const run = path.resolve(input),
    base = fs.realpathSync(evidenceRoot(root))
  if (fs.realpathSync(run) !== run) throw new Error('拒绝非受管局部证据路径。')
  let session
  if (path.dirname(run) === base && /^ios-check-[A-Za-z0-9]+$/.test(path.basename(run))) {
    /* 无需启动模拟器的局部检查 */
  } else {
    session = readSession(base, path.dirname(run), true)
    if (!/^run-[A-Za-z0-9]+$/.test(path.basename(run))) throw new Error('拒绝非受管局部证据路径。')
  }
  const file = path.join(run, 'result.json')
  if (!fs.lstatSync(file).isFile()) throw new Error('局部回执必须是普通文件。')
  const result = readJson(file)
  if (
    result.scope !== 'partial' ||
    result.status !== 'passed' ||
    !/^[a-f0-9]{64}$/.test(result.inputHash ?? '') ||
    result.inputHash !== currentInput ||
    (result.environment && result.environment !== environment) ||
    !result.coverage?.length ||
    !Number.isSafeInteger(result.completedAt) ||
    result.completedAt > Date.now()
  )
    throw new Error('局部证据失败、过期、版本不符或环境不符。')
  if (session) {
    if (result.runId !== session.context.runId || result.simulatorId !== session.context.simulatorId)
      throw new Error('局部证据设备归属不符。')
    const selected = selection(
      '--' + result.requested?.kind,
      result.requested?.name,
      readJson(path.join(root, 'app/native-tests/scenarios.json'))
    )
    if (JSON.stringify(selected.cases) !== JSON.stringify(result.executedCases))
      throw new Error('局部证据范围不符。')
    const allowed = [
      ...selectedCoverage(selected),
      'native-boot',
      'check/app-build',
      'check/probe-build',
      'check/resources/source',
      `native-install/${selected.scheme}/${selected.configuration}/app`,
      ...(selected.scheme === 'DictionaryTouch'
        ? [`native-install/${selected.scheme}/${selected.configuration}/runner`] : []),
      ...['native-build', 'native-install', 'native-initialize', 'native-startup', 'native-readback'].map(
        (k) => `${k}/${selected.scheme}/${selected.configuration}`
      )
    ]
    if (!result.coverage.every((key) => allowed.includes(key)))
      throw new Error('局部原生证据包含未执行范围。')
    const log = fs.readFileSync(path.join(run, 'test.log'), 'utf8')
    if (selected.recoveryPhases) {
      for (const p of selected.recoveryPhases)
        if (
          !log.includes('LEDGER_PROCESS_INTERRUPTION_RECOVERED ' + p) ||
          !result.coverage.includes('recovery/' + p)
        )
          throw new Error('成对恢复证据缺少阶段完成信号。')
    } else {
      for (const id of selected.cases)
        if (!log.includes(` ${id.split('/').at(-1)}]' passed`) || !result.coverage.includes(caseKey(id)))
          throw new Error('缺少实际目标通过记录。')
      if (
        selected.scenario &&
        (!result.coverage.includes(scenarioKey(selected.scenario)) ||
          !log.includes('NATIVE_DICTIONARY_SCENARIO_VERIFIED ' + selected.scenario))
      )
        throw new Error('缺少实际场景通过记录。')
      if (
        !log.includes(
          `Executed ${selected.cases.length} test${selected.cases.length === 1 ? '' : 's'}, with 0 failures`
        )
      )
        throw new Error('实际执行数量不符。')
    }
  } else {
    const definition = checkDefinition(root, run, result.check, result.options)
    if (
      result.command?.exit !== 0 ||
      result.command.program !== path.basename(definition.program) ||
      JSON.stringify(result.command.args) !== JSON.stringify(definition.args)
    )
      throw new Error('局部检查命令回执不符。')
    if (
      result.check !== 'app-tests' &&
      JSON.stringify(result.coverage) !== JSON.stringify(definition.coverage)
    )
      throw new Error('局部检查证据层次不符。')
    if (result.check === 'script-tests')
      assertScriptReport(root, fs.readFileSync(path.join(run, 'check.log'), 'utf8'), process.platform)
    if (result.check === 'app-tests') {
      const parsed = readVitest(path.join(run, 'vitest.json'), root)
      if (
        !parsed.passed.length ||
        parsed.failed.length ||
        !parsed.passed.every((key) => result.coverage.includes(key))
      )
        throw new Error('局部 Vitest 没有实际命中/通过目标。')
      const expected = [
        ...parsed.passed,
        ...(result.options?.file || result.options?.name ? [] : ['check/app-tests'])
      ]
      if (JSON.stringify(result.coverage) !== JSON.stringify(expected))
        throw new Error('局部 Vitest 覆盖范围不符。')
    }
  }
  return { run, result }
}

/** 每份回执独立验证；覆盖可合并，但旧输入、旧环境与未命中不能混入。 */
export function requireEvidenceSet(root, inputs, currentInput, environment) {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 32) {
    throw new Error('完整验收需要 1 至 32 份 --from 局部成功证据。')
  }
  const evidence = inputs.map((input) => requireEvidence(root, input, currentInput, environment))
  if (new Set(evidence.map((item) => item.run)).size !== evidence.length) {
    throw new Error('重复的 --from 回执不能增加覆盖范围。')
  }
  const all = new Map(evidence.map(item => [item.run, item]))
  for (const proof of evidence) for (const repair of proof.repairs ?? []) all.set(repair.run, repair)
  if (all.size > 32) throw new Error('完整验收的局部证明及隐式编译修复合计不能超过 32 份。')
  return [...all.values()]
}

/** 历史按 mode+fingerprint+故障事件计数；A→B→A 不重置 A 的预算。 */
export function beginFull(root, mode, evidence, fingerprint, ownerPid, context = {}) {
  const proofs = Array.isArray(evidence) ? evidence : [evidence]
  if (!proofs.length) throw new Error('完整验收缺少局部成功证据。')
  const state = readState(root)
  const same = state.history.filter((attempt) => attempt.mode === mode && attempt.fingerprint === fingerprint)
  const current = currentAttempts(state, fingerprint)
  const currentPending = current.get(mode)?.status !== 'passed' ? current.get(mode) : undefined
  const currentOtherPending = [...current.values()]
    .filter((attempt) => attempt.status !== 'passed')
    .sort((a, b) => b.startedAt - a.startedAt)[0]
  // 修复新输入可继续正常开发；切回旧输入时，旧输入自己的失败仍须修复。
  const otherInputPending = Object.values(state.attempts)
    .filter((attempt) => attempt.status !== 'passed' && current.get(attempt.mode)?.status !== 'passed')
    .sort((a, b) => b.startedAt - a.startedAt)[0]
  const pending = currentPending ?? currentOtherPending ?? otherInputPending
  const passed = same.filter((attempt) => attempt.status === 'passed').at(-1)
  const inputs = context.inputHash ?? proofs[0].result.inputHash
  const environment = context.environment ?? proofs[0].result.environment
  const requirements = new Map()
  let incident = 'initial'
  const need = (keys, after) => {
    for (const key of keys) requirements.set(key, Math.max(requirements.get(key) ?? 0, after))
  }
  if (pending) {
    if (pending.mode !== mode) {
      throw new Error(`先处理 ${pending.mode} 的未完成/失败验收，不能转跑另一套完整验收。`)
    }
    need(
      (pending.failure ?? failureDetails({ ...pending, root }, pending.failedCases)).required,
      pending.finishedAt ?? pending.startedAt
    )
    if (pending.fingerprint === fingerprint) incident = pending.incident ?? 'initial'
  }
  // 首次完整检查也不能忽略已发现的局部故障；完整失败后暴露的新故障一并校验。
  const since = pending?.startedAt ?? passed?.finishedAt ?? 0
  const applicable = failure => failure.inputHash === inputs &&
    (!failure.environment || failure.environment === environment) &&
    failure.completedAt > since && relevant(mode, failure.required)
  const engineering = engineeringFailures(root, state).filter(applicable)
  const compiler = compilerFailures(root, inputs).filter(applicable)
  const engineeringTargets = new Set([...engineering, ...compiler].flatMap(failure => failure.required))
  const unfinishedEngineering = new Set(engineering.filter(failure => failure.status === 'running').map(failure => failure.run))
  const failures = [...Object.values(state.localFailures).filter(f=>!f.compilerInput).filter(applicable),
    ...compiler, ...engineering]
    .sort((a, b) => a.completedAt - b.completedAt)
  if (!pending && passed) {
    if (!failures.length) {
      throw new Error('相同输入完整验收已通过，拒绝重复；需有实际新增局部失败及相关修复证据。')
    }
    incident = 'local:' + failures[0].run
  }
  for (const failure of failures) need(failure.required, failure.completedAt)
  // 每个目标按自己的最近失败时间校验，允许 A 修好后再修 B，无须倒回重跑 A。
  const oldRuns = pending?.evidenceRuns ?? (pending?.evidence ? [pending.evidence] : [])
  const missing = [...requirements].filter(
    ([key, after]) =>
      !proofs.some(
        (proof) =>
          proof.result.coverage.includes(key) &&
          !oldRuns.includes(proof.run) &&
          (engineeringTargets.has(key)
            ? engineeringStageAfter(proof.result, key, after) && !unfinishedEngineering.has(proof.run)
            : proof.result.completedAt > after)
      )
  )
  if (missing.length) {
    throw new Error(
      `失败后先转相关局部：需要新成功证据覆盖 ${missing.map(([key]) => key).join(', ')}；旧/无关回执拒绝。`
    )
  }
  const prior = same.filter((attempt) => (attempt.incident ?? 'initial') === incident)
  const count = Math.max(prior.length, ...prior.map((attempt) => (attempt.retry ?? 0) + 1), 0)
  if (count >= 2) {
    throw new Error(
      '该输入/故障事件已完成初验及一次复验；再次失败/中断后必须修正相关输入，不能刷局部绿色重置次数。'
    )
  }
  const run = fs.mkdtempSync(path.join(evidenceRoot(root), 'ios-full-'))
  const attempt = {
    mode,
    status: 'running',
    startedAt: Date.now(),
    ownerPid,
    fingerprint,
    inputHash: inputs,
    environment,
    evidence: proofs[0].run,
    evidenceRuns: proofs.map((proof) => proof.run),
    run,
    retry: count,
    incident,
    failedCases: []
  }
  state.attempts[mode] = attempt
  state.history.push(attempt)
  writeJson(stateFile(root), state)
  writeJson(path.join(run, 'result.json'), attempt)
  return attempt
}
export function finishFull(root, attempt, error, failedCases = []) {
  const state = readState(root)
  if (state.attempts[attempt.mode]?.run !== attempt.run) throw new Error('验收状态归属变化，拒绝覆盖。')
  const timings = finishPhases(attempt.run, error)
  const checkpoint = state.attempts[attempt.mode].touchCheckpoint
  let stageIncident
  if (attempt.mode === 'ios-touch' && checkpoint) {
    try {
      if (!/^\.local\/ios\/tmp\/ai-agent\/native-[A-Za-z0-9]+\/touch-checkpoints\/(?:prepared|touch(?:-[a-z-]+)?)\/checkpoint.json$/.test(checkpoint.path ?? ''))
        throw new Error('触摸阶段发布路径无效，不能重分类故障次数。')
      const file = path.join(root, checkpoint.path), raw = fs.readFileSync(file), meta = JSON.parse(raw)
      if (fs.realpathSync(file) !== file || digest(raw) !== checkpoint.hash ||
          meta.attempt !== path.relative(root, attempt.run) || meta.input !== attempt.inputHash ||
          meta.fingerprint !== attempt.fingerprint || meta.index !== checkpoint.index || meta.stage !== checkpoint.stage)
        throw new Error('触摸阶段发布不完整，保留失败。')
      const completed = state.history.filter(row => row.run !== attempt.run && row.mode === attempt.mode &&
        row.fingerprint === attempt.fingerprint && row.status === 'passed' && row.finishedAt < attempt.startedAt)
        .at(-1)?.finishedAt ?? 0
      const incident = 'touch-stage/' + completed + '/' + checkpoint.index
      const prior = state.history.filter(row => row.run !== attempt.run && row.mode === attempt.mode &&
        row.fingerprint === attempt.fingerprint && row.incident === incident)
      stageIncident = { touchCheckpoint: checkpoint, initialIncident: attempt.incident, initialRetry: attempt.retry,
        incident, retry: Math.max(prior.length, ...prior.map(row => (row.retry ?? 0) + 1), 0) }
    } catch (checkpointError) {
      error = error ? new AggregateError([error, checkpointError], '验收失败且阶段发布无效') : checkpointError
      stageIncident = { invalidTouchCheckpoint: checkpoint }
    }
  }
  const result = {
    ...attempt,
    ...stageIncident,
    status: error ? 'failed' : 'passed',
    finishedAt: Date.now(),
    failedCases,
    failure: error ? failureDetails({ ...attempt, root }, failedCases) : undefined,
    error: error ? errorMessage(error) : undefined,
    failureCategory: classifyFailure(error),
    timings
  }
  state.attempts[attempt.mode] = result
  state.history = state.history.map((a) => (a.run === attempt.run ? result : a))
  writeJson(path.join(attempt.run, 'result.json'), result)
  writeJson(stateFile(root), state)
}
export function requireActiveFull(root, mode, run) {
  const attempt = readState(root).attempts[mode]
  const lock = readJson(path.join(evidenceRoot(root), 'ios-command.lock/owner.json'))
  if (!attempt || attempt.status !== 'running' || attempt.run !== run || attempt.ownerPid !== lock.pid)
    throw new Error('内部完整入口缺少有效调度许可。')
  process.kill(attempt.ownerPid, 0)
  return attempt
}
function requireExecution(root, mode, run) {
  if (['common', 'ios-build'].includes(mode)) {
    if (
      path.dirname(run) !== fs.realpathSync(evidenceRoot(root)) ||
      fs.realpathSync(run) !== run ||
      !/^ios-command-[A-Za-z0-9]+$/.test(path.basename(run))
    )
      throw new Error('工程检查路径不合法。')
    const active = readJson(path.join(run, 'active.json'))
    const owner = readJson(path.join(evidenceRoot(root), 'ios-command.lock/owner.json'))
    if (active.mode !== mode || active.ownerPid !== owner.pid) throw new Error('工程检查缺少有效调度许可。')
    process.kill(owner.pid, 0)
    return
  }
  if (mode !== 'ios-recovery') return requireActiveFull(root, mode, run)
  const session = readSession(evidenceRoot(root), path.dirname(run))
  if (fs.realpathSync(run) !== run || !/^run-[A-Za-z0-9]+$/.test(path.basename(run)))
    throw new Error('局部恢复路径不合法。')
  const result = readJson(path.join(run, 'active.json')),
    owner = readJson(path.join(evidenceRoot(root), 'ios-command.lock/owner.json'))
  if (
    result.ownerPid !== owner.pid ||
    result.runId !== session.context.runId ||
    !result.recoveryPhases?.length ||
    !result.recoveryPhases.every((p) => recoveryKeys.includes('recovery/' + p)) ||
    process.env.MYBILL_RECOVERY_PHASES !== result.recoveryPhases.join(',') ||
    process.env.MYBILL_FULL_SESSION !== session.directory
  )
    throw new Error('局部成对恢复缺少活动许可。')
  process.kill(owner.pid, 0)
}

/** 阶段时钟分离；build/install 不消耗测试启动或单用例预算。 */
export function startPhase(run, phase) {
  finishPhases(run)
  const metadata = Object.fromEntries(Object.entries(phase).filter(([, value]) => value !== Infinity))
  writeJson(path.join(run, 'progress.json'), { ...metadata, id: randomUUID(), startedAt: Date.now() })
}
export function finishPhases(run, error) {
  const file = path.join(run, 'progress.json'),
    timings = path.join(run, 'timings.json')
  const history = fs.existsSync(timings) ? readJson(timings) : []
  if (fs.existsSync(file)) {
    const phase = readJson(file)
    if (!phase.finishedAt) {
      phase.finishedAt = Date.now()
      phase.elapsedMs = phase.finishedAt - phase.startedAt
      phase.status = error ? 'failed' : 'passed'
      const observation = path.join(run, 'observation.json')
      if (fs.existsSync(observation)) phase.timeoutWarnings = readJson(observation).timeoutWarnings ?? []
      history.push(phase)
      writeJson(file, phase)
      writeJson(timings, history)
    }
  }
  return history
}
export function observeFull(attempt, { now = Date.now, limits = budgets } = {}) {
  let phase,
    offset = 0,
    buffer = '',
    active,
    lastActivity,
    anyStarted = false
  const failedCases = [], timeoutWarnings = [], warned = new Set()
  const observation = path.join(attempt.run, 'observation.json')
  const remember = (startupFailed = false) =>
    writeJson(observation, {
      active,
      failedCases,
      timeoutWarnings,
      anyStarted,
      startupFailed,
      phaseStartedAt: phase.startedAt,
      phaseLog: phase.log,
      required: active ? [caseKey(active.id)] : phase.coverage
    })
  const warn = (label, elapsedMs, limitMs) => {
    if (!Number.isFinite(limitMs)) return
    const warning = latencyWarning(label, elapsedMs, limitMs)
    const key = phase.id + '/' + label
    if (warning && !warned.has(key)) {
      warned.add(key)
      timeoutWarnings.push(warning)
      remember(label === 'test-startup')
    }
  }
  const failCase = (id, reason) => {
    failedCases.push(id)
    remember()
    throw Object.assign(new Error(`正例失败，立即停止并转局部：${id}（${reason}）`), { code: 'IOS_FUNCTIONAL_FAILED' })
  }
  return {
    failedCases,
    timeoutWarnings,
    poll() {
      const file = path.join(attempt.run, 'progress.json')
      if (!fs.existsSync(file)) return
      const next = readJson(file)
      if (
        next.id !== phase?.id ||
        next.startedAt !== phase?.startedAt ||
        next.log !== phase?.log ||
        next.stage !== phase?.stage
      ) {
        phase = next
        offset = 0
        buffer = ''
        active = undefined
        anyStarted = false
        lastActivity = phase.startedAt
      }
      if (next.finishedAt) return
      if (
        !Array.isArray(phase.coverage) ||
        !phase.coverage.length ||
        !Number.isFinite(phase.startedAt) ||
        !['build', 'install', 'boot', 'initialize', 'check', 'test'].includes(phase.stage)
      )
        throw new Error('执行阶段元数据不合法。')
      if (phase.stage !== 'test') {
        if (phase.budgetMs !== undefined &&
          (!Number.isSafeInteger(phase.budgetMs) || phase.budgetMs < 1 || phase.budgetMs > limits[phase.stage]))
          throw new Error('阶段剩余预算不合法。')
        warn(phase.stage + ':' + phase.coverage.join(', '), now() - phase.startedAt, phase.budgetMs ?? limits[phase.stage])
        return
      }
      if (phase.testCaseMs !== undefined &&
          (!Number.isSafeInteger(phase.testCaseMs) || phase.testCaseMs < 1 || phase.testCaseMs > limits.testCase))
        throw new Error('单用例阶段预算不合法。')
      const testCaseMs = phase.testCaseMs ?? limits.testCase
      const boundary = attempt.evidenceRoot ?? path.dirname(attempt.run)
      if (
        !path.isAbsolute(phase.log) ||
        !phase.log.startsWith(boundary + path.sep) ||
        fs.realpathSync(path.dirname(phase.log)) !== path.dirname(phase.log)
      )
        throw new Error('验收进度日志越界。')
      if (fs.existsSync(phase.log)) {
        if (!fs.lstatSync(phase.log).isFile()) throw new Error('验收日志必须是普通文件。')
        const size = fs.statSync(phase.log).size
        if (size > offset) {
          const fd = fs.openSync(phase.log, 'r'),
            data = Buffer.alloc(Math.min(size - offset, 1_048_576))
          try {
            offset += fs.readSync(fd, data, 0, data.length, offset)
          } finally {
            fs.closeSync(fd)
          }
          buffer += data.toString()
          const lines = buffer.split('\n')
          buffer = lines.pop()
          for (const line of lines) {
            const match = line.match(
              /Test Case '-\[([^\.]+)\.([^ ]+) ([^\]]+)\]' (started|passed|failed|exceeded execution time allowance)/
            )
            if (!match) continue
            const id = `${match[1]}/${match[2]}/${match[3]}`
            if (match[4] === 'started') {
              active = { id, startedAt: now() }
              anyStarted = true
              lastActivity = now()
              remember()
            } else if (match[4] === 'passed') {
              active = undefined
              lastActivity = now()
              remember()
            } else if (!phase.expectedFailure) failCase(id, match[4])
          }
          if (buffer.length > 1_048_576) throw new Error('验收日志单行超限。')
        }
      }
      if (phase.expectedFailure) {
        if (now() - phase.startedAt > limits.interruption)
          throw Object.assign(new Error('主动中断准备阶段超时，先执行同阶段成对局部恢复。'), { code: 'IOS_SYSTEM_DEADLINE' })
      } else if (active) warn('case:' + active.id, now() - active.startedAt, testCaseMs)
      else warn(anyStarted ? 'test-handoff' : 'test-startup', now() - lastActivity, limits.startup)
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [action, mode, run, stage, coverage, log, report, expectedFailure] = process.argv.slice(2)
    requireExecution(process.cwd(), mode, run)
    if (action === 'phase')
      startPhase(run, {
        stage,
        coverage: coverage.split(','),
        log,
        report: report || undefined,
        expectedFailure: expectedFailure === 'yes'
      })
    else if (action !== 'permit') throw new Error('未知内部操作。')
  } catch (error) {
    console.error(errorMessage(error))
    process.exitCode = 1
  }
}
