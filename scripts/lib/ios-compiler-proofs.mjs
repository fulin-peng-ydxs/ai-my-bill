import fs from 'node:fs'
import path from 'node:path'
import { digest } from './ios-ci-plan.mjs'
import { readEvidenceResult, evidenceRoot, readState, writeJson } from './ios-verification.mjs'
import { assertEvidenceTerminal } from './ios-evidence-terminal.mjs'
import { contentHash, generated, layerInputs } from './ios-cache.mjs'
import { checkDefinition } from './ios-checks.mjs'
import { partialRuns, validatePartialRow } from './ios-local-partials.mjs'

/** Compiler inputs describe the command and its build targets, not unrelated tool tests.
 * Keep the original execution digest on disk; this separate key is consumed read-only.
 */
function compilerTarget(check, options = {}) {
  if (!['app-build', 'probe-build', 'resources', 'native-build'].includes(check)) return undefined
  const allowed = check === 'native-build' ? ['scheme','configuration'] : check === 'resources' ? ['target'] : []
  if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key=>!allowed.includes(key))) return undefined
  if (check === 'resources' && (options.target ?? 'source') !== 'source') return undefined
  const target = check === 'native-build' ? {scheme:options.scheme ?? 'App',
    configuration:options.configuration ?? ((options.scheme ?? 'App') === 'App' ? 'Debug' : 'Release')}
    : check === 'resources' ? {target:'source'} : {}
  if (check === 'native-build' && !['App/Debug','DictionaryTouch/Release'].includes(target.scheme+'/'+target.configuration)) return undefined
  return target
}

export function compilerInput(root, check, options = {}) {
  const target = compilerTarget(check, options)
  if (!target) return undefined
  const command = ['scripts/ios-app.mjs', 'scripts/ios-app.sh', 'scripts/toolchain.sh',
    'scripts/lib/ios-processes.mjs', 'scripts/lib/ios-process-scope.mjs',
    'scripts/lib/ios-process-launch.mjs', 'scripts/lib/ios-process-launch.sh',
    'scripts/lib/ios-execution-policy.mjs', 'package.json', '.nvmrc']
  const sources = ['app/src', 'app/native-tests', 'app/test-support', 'app/vitest.config.ts', 'app/public', 'app/index.html', 'app/package.json', 'app/package-lock.json',
    'app/tsconfig.json', 'app/tsconfig.tools.json', 'app/vite.config.ts', 'app/capacitor.config.ts',
    'config/ios-release.json', 'config/ios-release-baseline.json', 'scripts/ios-release.mjs',
    'scripts/lib/ios-release.mjs', 'scripts/normalize-capacitor-spm.mjs']
  // npm's native:sync runs the release prebuild check, including native version
  // fields and the delivered algorithm sections. They are real build inputs.
  if (check === 'app-build') {
    sources.push('app/ios/App/App.xcodeproj/project.pbxproj')
    const baselineFile = path.join(root, 'config/ios-release-baseline.json')
    if (fs.existsSync(baselineFile)) {
      const baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8'))
      sources.push(...Object.keys(baseline.files ?? {}),
        ...(baseline.frozenSections ?? []).map(section => section.file))
    }
  }
  const targets = check === 'resources' ? ['scripts/verify-ios-resources.mjs', 'scripts/ios-storage-policy.mjs', ...sources] :
    check === 'probe-build' ? ['app/native-tests', 'app/test-support', ...sources] :
      check === 'native-build' ? ['app/ios/App', 'app/native-tests', 'app/test-support', ...sources] : sources
  const definition = checkDefinition(root, path.join(root,'.local/ios/tmp/ai-agent/ios-check-input'),check,target)
  const recipe = {program:definition.program,args:definition.args,stage:definition.stage,coverage:definition.coverage}
  if (check === 'native-build') {
    // Use the same assets/probe/native dependency layers as a real build. Type
    // checking is a separate phase; a UI runner does not embed the hosted probe.
    const layers = layerInputs(root, 'source-only', target)
    return digest([1, check, target, recipe, process.version, process.platform, process.arch,
      contentHash(root, command, generated), layers.assets,
      target.scheme === 'App' ? layers.probe : '', layers.native])
  }
  return digest([1, check, target, recipe, process.version, process.platform, process.arch,
    contentHash(root, [...command, ...targets], generated)])
}

/** Publish the running negative before a compiler command starts. Only its own
 * successful outer terminal can remove that pending marker; older failures remain.
 */
export function registerCompilerAttempt(root, run, result, terminal) {
  if (!result.compilerInput) return
  const state = readState(root), relative = path.relative(root, run)
  if (!/^\.local\/ios\/tmp\/ai-agent\/ios-check-[A-Za-z0-9]+$/.test(relative)) throw new Error('编译登记路径无效。')
  const key = 'compiler:' + relative
  if (terminal?.status === 'passed' && terminal.cleanupCompleted && result.status === 'passed') delete state.localFailures[key]
  else state.localFailures[key] = {run, inputHash:result.inputHash, compilerInput:result.compilerInput,
    check:result.check, options:result.options, required:result.failure?.required ?? result.coverage,
    completedAt:terminal?.finishedAt ?? result.startedAt, environment:result.environment,
    status:terminal ? 'failed' : 'running'}
  writeJson(path.join(evidenceRoot(root),'ios-verification-state.json'),state)
}

/** Negatives remain target barriers even when a source/key definition changes.
 * A newer actual successful stage may repair them; changing a digest cannot.
 * Original records, including earlier broader keys, are never rebound on disk.
 */
export function compilerFailures(root, currentInput) {
  return Object.values(readState(root).localFailures).filter(failure => {
    if (!failure.compilerInput) return false
    if (!/^[a-f0-9]{64}$/.test(failure.compilerInput) ||
        !/^[a-f0-9]{64}$/.test(failure.inputHash ?? '') ||
        !/^\.local\/ios\/tmp\/ai-agent\/ios-check-[A-Za-z0-9]+$/.test(path.relative(root,failure.run ?? '')) ||
        !Number.isSafeInteger(failure.completedAt) || failure.completedAt <= 0 || failure.completedAt > Date.now() ||
        !Array.isArray(failure.required) || !failure.required.length)
      throw new Error('编译失败登记损坏，不能忽略失败。')
    const definition = checkDefinition(root,failure.run,failure.check,failure.options)
    if (!compilerTarget(failure.check, failure.options) ||
        failure.required.some(target => !definition.coverage.includes(target)))
      throw new Error('编译失败登记目标不符。')
    return true
  }).map(failure => ({...failure,inputHash:currentInput}))
}

/** Local gates and final promotion share the same source-only failure view. */
export function withCompilerFailures(root, failure, suite, currentInput, negatives = compilerFailures(root,currentInput)) {
  if (!['ui', 'native'].includes(suite.kind) && !(suite.kind === 'full' && ['ios-smoke','ios-touch'].includes(suite.mode))) return failure
  const failureTimes = {...failure.failureTimes}
  for (const negative of negatives) for (const target of negative.required) {
    const common = /^check\/(?:app-build|probe-build|resources\/source)$/.test(target)
    const native = target === 'native-build/App/Debug' && suite.kind !== 'ui' && !suite.scenario?.startsWith('scale-')
    const ui = target === 'native-build/DictionaryTouch/Release' && (suite.kind === 'ui' || suite.mode === 'ios-touch')
    if (common || native || ui) failureTimes[target] = Math.max(failureTimes[target] ?? 0,negative.completedAt)
  }
  return {...failure,failureTimes}
}

/** Standalone source checks can repair a compiler failure without rerunning any UI.
 * Consume the real command, stage log and successful outer invocation at the exact current input.
 * Missing/incomplete outer cleanup cannot establish a compiler repair or full-retry precondition.
 */
export function standaloneCompilerProofs(root, currentInput, environment) {
  if (!/^[a-f0-9]{64}$/.test(currentInput ?? '')) return []
  const base = evidenceRoot(root)
  if (!fs.existsSync(base)) return []
  const negatives = compilerFailures(root, currentInput), keys = new Map()
  const names = fs.readdirSync(base).filter(name => /^ios-check-[A-Za-z0-9]+$/.test(name))
  if (names.length > 10000) throw new Error('局部工程检查超过受管上限。')
  return names.flatMap(name => {
    try {
      const run = path.join(base, name)
      const header = JSON.parse(fs.readFileSync(path.join(run, 'result.json'), 'utf8'))
      const key = JSON.stringify([header.check,header.options ?? {}])
      if (!keys.has(key)) keys.set(key,compilerInput(root,header.check,header.options))
      const scoped = keys.get(key)
      if (Object.hasOwn(header,'compilerInput') && header.compilerInput !== scoped) return []
      const matching = header.compilerInput && header.compilerInput === scoped
      const { result } = readEvidenceResult(root, run, matching ? header.inputHash : currentInput,
        header.environment && environment ? JSON.stringify(environment) : undefined)
      if (!['app-build', 'probe-build', 'resources', 'native-build'].includes(result.check) || result.cancelled || result.failure ||
          !Number.isSafeInteger(result.ownerPid) || result.ownerPid <= 1 ||
          !Number.isSafeInteger(result.startedAt) || result.startedAt <= 0 || result.startedAt > result.completedAt) return []
      const terminal = assertEvidenceTerminal(root, result, result, 'debug check', { requireCleanup: true })
      if (terminal.check?.run !== path.relative(root, run) || terminal.check.name !== result.check ||
          terminal.check.inputHash !== result.inputHash ||
          terminal.check.compilerInput !== result.compilerInput) return []
      const definition = checkDefinition(root, run, result.check, result.options)
      const stages = {}
      for (const timing of result.timings ?? []) {
        if (timing.status !== 'passed' || timing.stage !== definition.stage ||
            timing.log !== path.join(run, 'check.log') || !Number.isSafeInteger(timing.startedAt) ||
            timing.startedAt < result.startedAt || !Number.isSafeInteger(timing.finishedAt) ||
            timing.finishedAt < timing.startedAt || timing.finishedAt > result.completedAt) continue
        for (const key of timing.coverage ?? []) if (definition.coverage.includes(key) &&
            /^(?:check\/(?:app-build|probe-build|resources\/source)|native-build\/(?:DictionaryTouch\/Release|App\/Debug))$/.test(key)) stages[key] = timing.startedAt
      }
      if (!Object.keys(stages).length || negatives.some(failure => failure.required.some(target =>
        Object.hasOwn(stages,target) && stages[target] <= failure.completedAt))) return []
      const log = path.join(run, 'check.log')
      if (fs.realpathSync(log) !== log || !fs.lstatSync(log).isFile() || fs.statSync(log).size > 16 * 1024 * 1024) return []
      const rawLog = fs.readFileSync(log)
      return [{ status: 'passed', input: currentInput, measuredInput: result.inputHash, stages, run: path.relative(root, run),
        completedAt: result.completedAt, reportHash: digest([result, digest(rawLog), digest(terminal)]),
        evidence: { run, result } }]
    } catch { return [] } // Invalid positives are isolated; durable failed checks remain in the failure ledger.
  })
}

/** A sealed partial may repair its real compiler phases, never a cached/skipped
 * phase or its business scope. All consumers use these same checked originals.
 */
export function verifiedCompilerProofs(root, currentInput, environment, { snapshot, targets, run, after = 0 } = {}) {
  const proofs = standaloneCompilerProofs(root, currentInput, environment)
  const negatives = compilerFailures(root, currentInput)
  const commonTarget = target => /^check\/(?:app-build|probe-build|resources\/source)$/.test(target)
  // Source-only Node phases do not require an Apple runtime. Native compiler
  // phases must be consumed against the caller's actual toolchain.
  const requested = new Set((targets ?? negatives.flatMap(failure => failure.required))
    .filter(target => commonTarget(target) || environment && /^native-build\//.test(target)))
  if (!requested.size) return proofs
  const relevantNegatives = negatives.filter(failure => failure.required.some(target => requested.has(target)))
  if (!snapshot && run) snapshot = partialRuns(root, { run })
  if (!snapshot) {
    const attempts = Object.values(readState(root).localAttempts ?? {})
    const groups = attempts.filter(attempt => attempt.status === 'passed' && !attempt.cancelled &&
      (!environment || attempt.measurement?.environment === JSON.stringify(environment)) &&
      [...requested].some(target => commonTarget(target) ||
        target.startsWith('native-build/' + (attempt.measurement?.scheme ?? 'DictionaryTouch') + '/')) &&
      attempt.completedAt > after && (!relevantNegatives.length ||
        relevantNegatives.some(failure =>
          attempt.completedAt > failure.completedAt)))
      .map(attempt => Object.keys(attempt.measurement.cases ?? {}))
    if (!groups.length) return proofs
    snapshot = partialRuns(root, { groups })
  }
  for (const row of snapshot.rows) {
    try {
      if (run && row.run !== path.resolve(run)) continue
      if (!row.registered || row.measurement.schema !== 2 ||
          environment && row.measurement.environment !== JSON.stringify(environment)) continue
      const result = validatePartialRow(root, row, snapshot.caseInputs)
      const terminal = assertEvidenceTerminal(root, row.measurement, result, 'debug run', { requireCleanup: true })
      const stages = {}, logs = []
      for (const phase of result.timings ?? []) {
        if (phase.status !== 'passed' || !Number.isSafeInteger(phase.startedAt) ||
            !Number.isSafeInteger(phase.finishedAt) || phase.startedAt < row.measurement.startedAt ||
            phase.finishedAt < phase.startedAt || phase.finishedAt > result.completedAt) continue
        for (const target of phase.coverage ?? []) {
          if (!requested.has(target) || !result.coverage.includes(target)) continue
          const native = target === `native-build/${row.measurement.scheme ?? 'DictionaryTouch'}/${result.configuration}`
          const common = commonTarget(target)
          if (!(native && phase.stage === 'build' || common && phase.stage === (target === 'check/resources/source' ? 'check' : 'build'))) continue
          // Native App cases bind the whole hosted target (not unrelated UI
          // tests). Other historical compiler phases require the exact input.
          if (result.inputHash !== currentInput && !(native && row.measurement.scheme === 'App')) continue
          if (negatives.some(failure => failure.required.includes(target) && phase.startedAt <= failure.completedAt)) continue
          if (typeof phase.log !== 'string' || path.dirname(phase.log) !== row.run ||
              fs.realpathSync(phase.log) !== phase.log || !fs.lstatSync(phase.log).isFile() ||
              fs.statSync(phase.log).size > 16 * 1024 * 1024) continue
          stages[target] = Math.max(stages[target] ?? 0, phase.startedAt)
          logs.push([phase.log, digest(fs.readFileSync(phase.log))])
        }
      }
      if (!Object.keys(stages).length) continue
      proofs.push({ status: 'passed', input: currentInput, measuredInput: result.inputHash, stages,
        run: path.relative(root, row.run), completedAt: result.completedAt,
        reportHash: digest([row.measurement, result, terminal, logs]), evidence: { run: row.run, result } })
    } catch { /* Invalid positives cannot remove a durable negative. */ }
  }
  return proofs
}

/** Already verified complete results can share source-only checks; no App install or data phase is shared. */
export function compilerStageRepairs(failure, verified, currentInput, suite) {
  const remaining = { ...failure.failureTimes }
  const repairs = [...failure.repairs]
  if (!/^[a-f0-9]{64}$/.test(currentInput ?? '')) return failure
  for (const [target, time] of Object.entries(remaining)) {
    const common = /^check\/(?:app-build|probe-build|resources\/source)$/.test(target)
    const ui = target === 'native-build/DictionaryTouch/Release' && (!suite || suite.kind === 'ui' || suite.mode === 'ios-touch')
    const native = target === 'native-build/App/Debug' && suite &&
      (suite.kind === 'native' || suite.kind === 'full' && suite.mode === 'ios-smoke' || suite.kind === 'scenario' && !suite.scenario?.startsWith('scale-'))
    if (!common && !ui && !native) continue
    const proof = verified.find(p => p.status === 'passed' && p.input === currentInput &&
      Number.isSafeInteger(p.stages[target]) && p.stages[target] > time && p.stages[target] <= p.completedAt)
    if (!proof) continue
    repairs.push({ target, run: proof.run, startedAt: proof.stages[target], completedAt: proof.completedAt, reportHash: proof.reportHash, sharedCompiler: true })
    delete remaining[target]
  }
  return { ...failure, failureTimes: remaining, repairs }
}
