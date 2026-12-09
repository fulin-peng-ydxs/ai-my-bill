import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { assertPlan, remoteSuite, digest } from './ios-ci-plan.mjs'
import { resultsDirectory, validateSuiteEvidence } from './ios-ci-run.mjs'
import { errorMessage } from './ios-errors.mjs'
import { writeJson, inputHash } from './ios-verification.mjs'
import { standaloneCompilerProofs, verifiedCompilerProofs, compilerStageRepairs, withCompilerFailures, compilerFailures } from './ios-compiler-proofs.mjs'
export { standaloneCompilerProofs, compilerStageRepairs }
import { nativeEnvironment } from './ios-evidence-inputs.mjs'
import { aggregatePartials, partialRuns, partialFailureStatus } from './ios-local-partials.mjs'
import { selection, nativeCases } from './ios-debug.mjs'
import { uiPreparationStages, uiPreparationProofs, uiPreparationRepairs, formalUiPreparation, formalUiInstallations } from './ios-ui-preparation-proofs.mjs'

/** Only call after validateSuiteEvidence has checked the sealed original and its actual stage logs.
 * Full Shell reports expose coverage on timings; partial reports additionally declare covered targets.
 */
export function measuredStageProofs(suite, original) {
  const fullNative = suite.kind === 'full' && suite.mode === 'ios-smoke' &&
    original?.mode === 'ios-smoke' && original.status === 'passed'
  const fullTouch = suite.kind === 'full' && suite.mode === 'ios-touch' &&
    original?.mode === 'ios-touch' && original.status === 'passed'
  const proofs = {}
  for (const timing of original?.timings ?? []) {
    if (timing.status !== 'passed' || !Number.isSafeInteger(timing.startedAt) || timing.startedAt <= 0) continue
    for (const key of timing.coverage ?? []) {
      if (!fullNative && !fullTouch && !original.coverage?.includes(key)) continue
      proofs[key] = Math.max(proofs[key] ?? 0, timing.startedAt)
      // App/Debug is hosted XCTest: the full install phase installs the App containing its test bundle.
      // It cannot certify a separate UI runner or another scheme/configuration.
      if (fullNative && timing.stage === 'install' && key === 'native-install/App/Debug')
        proofs[key + '/app'] = Math.max(proofs[key + '/app'] ?? 0, timing.startedAt)
      // The validated complete XCTest main run includes its native/SQL readback
      // assertions. Unlike UI runs, it has no separate external readback phase.
      if (fullNative && timing.stage === 'test' && key === 'native-startup/App/Debug' &&
          timing.log?.endsWith('/test.log'))
        proofs['native-readback/App/Debug'] = Math.max(proofs['native-readback/App/Debug'] ?? 0, timing.startedAt)
    }
  }
  return { ...proofs, ...uiPreparationStages(original) }
}

/** Match complete registered local suites, re-reading original evidence through the existing reconciler. */
export function localGate(root, directory, input, { reuse = false, readEnvironment = nativeEnvironment, barriers = {}, writeReports = true } = {}) {
  const report = { schema: 1, status: 'incomplete', completeCandidate: false, scope: 'required-local-checks', suites: [] }
  try {
    const read = file => {
      if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) throw new Error('本地核验输入必须为普通文件。')
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    }
    const plan = assertPlan(root, read(path.join(directory, 'ci-plan.json')))
    if (!['release', 'change', 'pull-request'].includes(plan.profile)) throw new Error('本地核验须使用按变更计划。')
    report.plan = plan.id
    report.source = plan.source
    const required = plan.execution === 'remote' ? plan.localRequired : plan.suites.filter(s => !remoteSuite(s))
    const paths = Array.isArray(input) ? input : read(path.resolve(root, input))
    if (!Array.isArray(paths) || paths.some(p => typeof p !== 'string')) throw new Error('本地证据清单必须为结果目录数组。')
    const directories = paths.map(p => resultsDirectory(root, p))
    const groups = required.filter(suite => ['ui', 'native'].includes(suite.kind)).map(suite =>
      selection(suite.case ? '--case' : '--scenario', suite.case ?? suite.scenario, []).cases)
    if (required.some(s => s.kind === 'full' && s.mode === 'ios-smoke'))
      groups.push(nativeCases.map(name => 'NativeTests/NativeSqliteTests/' + name))
    const needsPartials = required.some(s => ['ui', 'native'].includes(s.kind) || s.kind === 'full' && s.mode === 'ios-smoke')
    const needsCompiler = needsPartials || required.some(s => s.kind === 'full' && s.mode === 'ios-touch')
    const snapshot = reuse && needsPartials ? partialRuns(root, { groups }) : { rows: [], errors: [], legacyFailures: [] }
    const partials = snapshot.rows
    if (snapshot.errors.length) report.isolatedEvidence = snapshot.errors
    const environment = reuse && required.length && (directories.length || partials.length || snapshot.legacyFailures.length) ? readEnvironment() : undefined
    if (new Set(directories).size !== directories.length || (writeReports && directories.includes(directory))) throw new Error('本地证据目录重复或引用自身。')
    const definitions = new Map(), compilerProofs = [], suiteOwners = new Map(), originals = new Map(), preparationCache = new Map()
    let currentInputs
    try { if (needsCompiler) currentInputs = inputHash(root) } catch { /* 未能完整核对源码时不共享构建检查。 */ }
    if (reuse && needsCompiler) compilerProofs.push(...verifiedCompilerProofs(root, currentInputs, environment, { snapshot }))
    for (const evidence of directories) {
      try {
        const candidate = read(path.join(evidence, 'ci-plan.json'))
        if (!reuse) assertPlan(root, candidate)
        if (candidate.execution !== 'local' || (!reuse && !isDeepStrictEqual(candidate.source, plan.source))) throw new Error('证据必须来自同源码的本地执行。')
        for (const suite of candidate.suites.filter(s => required.some(r => r.name === s.name))) {
          try {
            const commonRepairs = validateSuiteEvidence(root, evidence, candidate, suite, { reuse }) ?? []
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
            originals.set(suite.name, original)
            if (suite.kind === 'ui' && original?.runId && original?.simulatorId)
              suiteOwners.set(suite.name, JSON.stringify([original.runId, original.simulatorId]))
            const stageProofs = measuredStageProofs(suite, original)
            for (const repair of commonRepairs)
              stageProofs[repair.target] = Math.max(stageProofs[repair.target] ?? 0, repair.startedAt)
            if (original?.status === 'passed') compilerProofs.push({ status: original.status, input: original.inputHash,
              stages: stageProofs, run: path.relative(root, evidence),
              completedAt: Math.max(receipt.completedAt, ...commonRepairs.map(proof => proof.completedAt)),
              reportHash: commonRepairs.length ? digest([receipt, commonRepairs]) : digest(receipt) })
            definitions.set(suite.name, { definition, directory: path.relative(root, evidence),
              stageProofs, ...(commonRepairs.length ? { commonRepairs } : {}),
              measuredSource: candidate.source, measurementInput: candidate.measurementScopes?.[suite.name] ?? candidate.measurementInput,
              startedAt: receipt.startedAt, completedAt: Math.max(receipt.completedAt, ...commonRepairs.map(proof => proof.completedAt)),
              reportHash: commonRepairs.length ? digest([receipt, commonRepairs]) : digest(receipt), host: receipt.measurementHost, environmentHash })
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
    const compilerNegatives = needsCompiler ? compilerFailures(root,currentInputs) : []
    for (const suite of required) {
      const { reasons, ...definition } = suite
      const actual = definitions.get(suite.name)
      const partial = aggregatePartials(root, suite, environment ?? { unverified: true },
        environment ? partials : [], barriers[suite.name],snapshot.caseInputs)
      const owners = suiteOwners.has(suite.name) ? new Set([suiteOwners.get(suite.name)]) :
        new Set((partial?.proofs ?? []).map(proof => JSON.stringify([proof.runId, proof.simulatorId])))
      let preparationProofs = { proofs: [], barriers: {}, failures: {} }
      if (reuse && suite.kind === 'ui' && owners.size) {
        const key = [...owners].sort().join('|')
        if (!preparationCache.has(key)) preparationCache.set(key,
          uiPreparationProofs(root, currentInputs, environment, partials.filter(row =>
            owners.has(JSON.stringify([row.measurement.runId, row.measurement.simulatorId]))), snapshot.caseInputs))
        preparationProofs = preparationCache.get(key)
      }
      // A complete newer business result may come from a replacement owned device.
      // Bind its missing preparation to that result's own device, rather than
      // pretending to repair an old device or transplanting its business baseline.
      const { stages: stageProofs, repairs: formalPreparation } = formalUiPreparation(
        actual?.stageProofs, preparationProofs.proofs, actual && suiteOwners.get(suite.name))
      if (reuse && suite.kind === 'ui' && actual) {
        const installed = formalUiInstallations(root, currentInputs, environment, partials, snapshot.caseInputs,
          originals.get(suite.name), actual.startedAt)
        Object.assign(stageProofs, installed.stages)
        formalPreparation.push(...installed.repairs)
      }
      const partialFailure = partialFailureStatus(root, suite, environment ?? { unverified: true },
          environment ? { ...snapshot, ...(suite.kind === 'ui' && owners.size ? { preparationOwners: owners } : {}) }
            : { rows: [], legacyFailures: [] })
      const failure = uiPreparationRepairs(compilerStageRepairs(withCompilerFailures(root,partialFailure,suite,currentInputs,compilerNegatives), compilerProofs, currentInputs, suite),
        suite.kind === 'ui' ? preparationProofs.proofs : [], currentInputs,
        suite.kind === 'ui' ? preparationProofs.barriers : {},
        suite.kind === 'ui' ? preparationProofs.failures : {})
      const passed = actual && isDeepStrictEqual(actual.definition, definition) &&
        !Object.entries(failure.failureTimes).some(([target,time]) => target.startsWith('case/')
          ? time >= actual.startedAt : !(stageProofs[target] > time))
      if (partial?.status === 'passed') {
        const blocked = Object.entries(failure.failureTimes).filter(([target, time]) =>
          !target.startsWith('case/') || partial.proofs.some(proof => target === 'case/' + proof.id && proof.startedAt <= time))
        if (blocked.length) {
          partial.status = 'not-verified'
          partial.missingCases = [...new Set(blocked.filter(([target]) => target.startsWith('case/')).map(([target]) => target.slice(5)))]
          partial.missingPreparation = blocked.filter(([target]) => !target.startsWith('case/')).map(([target]) => target)
        }
      }
      const repairs = [...failure.repairs, ...formalPreparation]
      report.suites.push(passed ? { suite: suite.name, status: 'passed', ...actual, stageProofs, repairs,
        reportHash: repairs.length ? digest([actual.reportHash, repairs]) : actual.reportHash,
        completedAt: Math.max(actual.completedAt, ...repairs.map(r => r.completedAt)) }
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
  if (writeReports) {
    writeJson(path.join(directory, 'local-readiness-' + randomUUID() + '.json'), report)
    writeJson(path.join(directory, 'local-readiness.json'), report)
  }
  return report
}
