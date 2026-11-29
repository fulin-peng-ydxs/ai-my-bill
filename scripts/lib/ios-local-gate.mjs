import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { assertPlan, remoteSuite, digest } from './ios-ci-plan.mjs'
import { resultsDirectory, validateSuiteEvidence } from './ios-ci-run.mjs'
import { errorMessage } from './ios-errors.mjs'
import { writeJson, inputHash, readEvidenceResult, evidenceRoot } from './ios-verification.mjs'
import { assertEvidenceTerminal } from './ios-evidence-terminal.mjs'
import { checkDefinition } from './ios-checks.mjs'
import { nativeEnvironment } from './ios-evidence-inputs.mjs'
import { aggregatePartials, partialRuns, partialFailureStatus } from './ios-local-partials.mjs'

/** Only call after validateSuiteEvidence has checked the sealed original and its actual stage logs.
 * Full Shell reports expose coverage on timings; partial reports additionally declare covered targets.
 */
export function measuredStageProofs(suite, original) {
  const fullNative = suite.kind === 'full' && suite.mode === 'ios-smoke' &&
    original?.mode === 'ios-smoke' && original.status === 'passed'
  const proofs = {}
  for (const timing of original?.timings ?? []) {
    if (timing.status !== 'passed' || !Number.isSafeInteger(timing.startedAt) || timing.startedAt <= 0) continue
    for (const key of timing.coverage ?? []) {
      if (!fullNative && !original.coverage?.includes(key)) continue
      proofs[key] = Math.max(proofs[key] ?? 0, timing.startedAt)
      // App/Debug is hosted XCTest: the full install phase installs the App containing its test bundle.
      // It cannot certify a separate UI runner or another scheme/configuration.
      if (fullNative && timing.stage === 'install' && key === 'native-install/App/Debug')
        proofs[key + '/app'] = Math.max(proofs[key + '/app'] ?? 0, timing.startedAt)
    }
  }
  return proofs
}

/** Already verified complete results can share source-only checks; no App install or data phase is shared. */
export function compilerStageRepairs(failure, verified, currentInput) {
  const remaining = { ...failure.failureTimes }, repairs = [...failure.repairs]
  if (!/^[a-f0-9]{64}$/.test(currentInput ?? '')) return failure
  for (const [target, time] of Object.entries(remaining)) {
    if (!/^check\/(?:app-build|probe-build|resources\/source)$/.test(target)) continue
    const proof = verified.find(p => p.status === 'passed' && p.input === currentInput &&
      Number.isSafeInteger(p.stages[target]) && p.stages[target] > time && p.stages[target] <= p.completedAt)
    if (!proof) continue
    repairs.push({ target, run: proof.run, completedAt: proof.completedAt, reportHash: proof.reportHash, sharedCompiler: true })
    delete remaining[target]
  }
  return { ...failure, failureTimes: remaining, repairs }
}

/** Standalone source checks can repair a compiler failure without rerunning any UI.
 * Consume the real command, stage log and successful outer invocation at the exact current input.
 * Old checks without an invocation link remain usable only through their existing consumers.
 */
export function standaloneCompilerProofs(root, currentInput) {
  if (!/^[a-f0-9]{64}$/.test(currentInput ?? '')) return []
  const base = evidenceRoot(root)
  if (!fs.existsSync(base)) return []
  const names = fs.readdirSync(base).filter(name => /^ios-check-[A-Za-z0-9]+$/.test(name))
  if (names.length > 10000) throw new Error('局部工程检查超过受管上限。')
  return names.flatMap(name => {
    try {
      const run = path.join(base, name)
      const { result } = readEvidenceResult(root, run, currentInput)
      if (!['app-build', 'probe-build', 'resources'].includes(result.check) || result.cancelled || result.failure ||
          !Number.isSafeInteger(result.ownerPid) || result.ownerPid <= 1 ||
          !Number.isSafeInteger(result.startedAt) || result.startedAt <= 0 || result.startedAt > result.completedAt) return []
      const terminal = assertEvidenceTerminal(root, result, result, 'debug check')
      if (terminal.check?.run !== path.relative(root, run) || terminal.check.name !== result.check ||
          terminal.check.inputHash !== currentInput) return []
      const definition = checkDefinition(root, run, result.check, result.options)
      const stages = {}
      for (const timing of result.timings ?? []) {
        if (timing.status !== 'passed' || timing.stage !== definition.stage ||
            timing.log !== path.join(run, 'check.log') || !Number.isSafeInteger(timing.startedAt) ||
            timing.startedAt < result.startedAt || !Number.isSafeInteger(timing.finishedAt) ||
            timing.finishedAt < timing.startedAt || timing.finishedAt > result.completedAt) continue
        for (const key of timing.coverage ?? []) if (definition.coverage.includes(key) &&
            /^check\/(?:app-build|probe-build|resources\/source)$/.test(key)) stages[key] = timing.startedAt
      }
      if (!Object.keys(stages).length) return []
      const log = path.join(run, 'check.log')
      if (fs.realpathSync(log) !== log || !fs.lstatSync(log).isFile() || fs.statSync(log).size > 16 * 1024 * 1024) return []
      const rawLog = fs.readFileSync(log)
      return [{ status: 'passed', input: result.inputHash, stages, run: path.relative(root, run),
        completedAt: result.completedAt, reportHash: digest([result, digest(rawLog), digest(terminal)]) }]
    } catch { return [] } // Invalid positives are isolated; durable failed checks remain in the failure ledger.
  })
}

/** Match complete registered local suites, re-reading original evidence through the existing reconciler. */
export function localGate(root, directory, input, { reuse = false, readEnvironment = nativeEnvironment, barriers = {} } = {}) {
  const report = { schema: 1, status: 'incomplete', completeCandidate: false, scope: 'required-local-checks', suites: [] }
  try {
    const read = file => {
      if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) throw new Error('本地核验输入必须为普通文件。')
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    }
    const plan = assertPlan(root, read(path.join(directory, 'ci-plan.json')))
    if (!['change', 'pull-request'].includes(plan.profile)) throw new Error('本地核验须使用按变更计划。')
    report.plan = plan.id
    report.source = plan.source
    const required = plan.execution === 'remote' ? plan.localRequired : plan.suites.filter(s => !remoteSuite(s))
    const paths = read(path.resolve(root, input))
    if (!Array.isArray(paths) || paths.some(p => typeof p !== 'string')) throw new Error('本地证据清单必须为结果目录数组。')
    const directories = paths.map(p => resultsDirectory(root, p))
    const snapshot = reuse && required.length ? partialRuns(root) : { rows: [], errors: [], legacyFailures: [] }
    const partials = snapshot.rows
    if (snapshot.errors.length) report.isolatedEvidence = snapshot.errors
    const environment = reuse && required.length && (directories.length || partials.length || snapshot.legacyFailures.length) ? readEnvironment() : undefined
    if (new Set(directories).size !== directories.length || directories.includes(directory)) throw new Error('本地证据目录重复或引用自身。')
    const definitions = new Map(), compilerProofs = []
    let currentInputs
    try { currentInputs = inputHash(root) } catch { /* 未能完整核对源码时不共享构建检查。 */ }
    if (reuse && required.length) compilerProofs.push(...standaloneCompilerProofs(root, currentInputs))
    for (const evidence of directories) {
      try {
        const candidate = read(path.join(evidence, 'ci-plan.json'))
        if (!reuse) assertPlan(root, candidate)
        if (candidate.execution !== 'local' || (!reuse && !isDeepStrictEqual(candidate.source, plan.source))) throw new Error('证据必须来自同源码的本地执行。')
        for (const suite of candidate.suites.filter(s => required.some(r => r.name === s.name))) {
          try {
            validateSuiteEvidence(root, evidence, candidate, suite, { reuse })
            const { reasons, ...definition } = suite
            const receipt = read(path.join(evidence, suite.name, 'receipt.json'))
            let environmentHash
            if (environment) {
              const primary = receipt.reports.find(r => r.primary && r.role === 'primary')
              const actual = suite.kind === 'environment'
                ? JSON.parse(read(path.join(evidence, suite.name, 'environment.json')).readiness.environment)
                : primary && JSON.parse(read(path.join(evidence, suite.name, primary.path)).environment)
              if (!isDeepStrictEqual(actual, environment)) throw new Error('本地证据 Xcode/SDK/runtime 工具链已失效。')
              environmentHash = digest(actual)
            }
            if (receipt.startedAt <= (barriers[suite.name] ?? 0)) throw new Error('旧成功不能覆盖后续失败。')
            const primary = receipt.reports.find(r => r.primary && r.role === 'primary')
            const original = primary && read(path.join(evidence,suite.name,primary.path))
            const stageProofs = measuredStageProofs(suite, original)
            if (original?.status === 'passed') compilerProofs.push({ status: original.status, input: original.inputHash,
              stages: stageProofs, run: path.relative(root, evidence), completedAt: receipt.completedAt, reportHash: digest(receipt) })
            definitions.set(suite.name, { definition, directory: path.relative(root, evidence),
              stageProofs,
              measuredSource: candidate.source, measurementInput: candidate.measurementScopes?.[suite.name] ?? candidate.measurementInput,
              startedAt: receipt.startedAt, completedAt: receipt.completedAt, reportHash: digest(receipt), host: receipt.measurementHost, environmentHash })
          } catch (error) {
            if (!reuse) throw error
            report.errors ??= []
            report.errors.push({ evidence: path.relative(root, evidence), suite: suite.name, error: errorMessage(error) })
          }
        }
      } catch (error) {
        if (!reuse) throw error
        report.errors ??= []
        report.errors.push({ evidence: path.relative(root, evidence), error: errorMessage(error) })
      }
    }
    for (const suite of required) {
      const { reasons, ...definition } = suite
      const actual = definitions.get(suite.name)
      const partial = aggregatePartials(root, suite, environment ?? { unverified: true },
        environment ? partials : [], barriers[suite.name],snapshot.caseInputs)
      const failure = compilerStageRepairs(partialFailureStatus(root, suite, environment ?? { unverified: true },
        environment ? snapshot : { rows: [], legacyFailures: [] }), compilerProofs, currentInputs)
      const passed = actual && isDeepStrictEqual(actual.definition, definition) &&
        !Object.entries(failure.failureTimes).some(([target,time]) => target.startsWith('case/')
          ? time >= actual.startedAt : !(actual.stageProofs?.[target] > time))
      if (partial?.status === 'passed') {
        const blocked = Object.entries(failure.failureTimes).filter(([target, time]) =>
          !target.startsWith('case/') || partial.proofs.some(proof => target === 'case/' + proof.id && proof.startedAt <= time))
        if (blocked.length) {
          partial.status = 'not-verified'
          partial.missingCases = [...new Set(blocked.flatMap(([target]) => target.startsWith('case/')
            ? [target.slice(5)] : partial.proofs.map(proof => proof.id)))]
        }
      }
      report.suites.push(passed ? { suite: suite.name, status: 'passed', ...actual, repairs: failure.repairs,
        reportHash: failure.repairs.length ? digest([actual.reportHash, failure.repairs]) : actual.reportHash,
        completedAt: Math.max(actual.completedAt, ...failure.repairs.map(r => r.completedAt)) }
        : { suite: suite.name, status: 'not-verified', ...partial, blockedBy: failure.failureTimes,
          ...(partial?.status === 'passed' && failure.repairs.length ? { repairs: failure.repairs,
            reportHash: digest([partial.reportHash, failure.repairs]),
            completedAt: Math.max(partial.completedAt, ...failure.repairs.map(r => r.completedAt)) } : {}),
          ...(barriers[suite.name] ? { requiredAfter: barriers[suite.name] } : {}) })
    }
    if (report.suites.some(s => s.status !== 'passed')) throw new Error('必需本地专项证据缺失或定义不符。')
    // Local readiness does not unlock a previous full failure or certify a final/device candidate.
    report.status = 'passed'
  } catch (error) {
    report.error = errorMessage(error)
  }
  // Keep each failed check, while replacing the latest summary so an old green cannot survive failure.
  writeJson(path.join(directory, 'local-readiness-' + randomUUID() + '.json'), report)
  writeJson(path.join(directory, 'local-readiness.json'), report)
  return report
}
