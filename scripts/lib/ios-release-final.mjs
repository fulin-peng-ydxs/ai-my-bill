import fs from 'node:fs'
import path from 'node:path'
import { resultsDirectory, reconcile, validateSuiteEvidence } from './ios-ci-run.mjs'
import { assertMeasuredPlan, digest, registry } from './ios-ci-plan.mjs'
import { productionIdentity } from './ios-manual-acceptance.mjs'
import { nativeEnvironment, measurementHost } from './ios-evidence-inputs.mjs'
import { partialRuns, partialFailureStatus } from './ios-local-partials.mjs'
import { readState, inputHash } from './ios-verification.mjs'
import { assertCapacityMeasurement } from './ios-capacity-registration.mjs'
import { validateCapacityPartial } from './ios-capacity-evidence.mjs'
import { assertEvidenceTerminal } from './ios-evidence-terminal.mjs'
import { formalAttempts, assertRecoveryFailureBarrier } from './ios-formal-failures.mjs'
import { assertCommonFailureBarrier, assertEngineeringFailureBarrier } from './ios-common-checks.mjs'
import { verifiedCompilerProofs, compilerStageRepairs, withCompilerFailures, compilerFailures } from './ios-compiler-proofs.mjs'
import { measuredStageProofs } from './ios-local-gate.mjs'
import { formalTouchOwner, uiPreparationProofs, formalUiPreparation, uiPreparationRepairs } from './ios-ui-preparation-proofs.mjs'

const read = file => {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('最终验收必须读取普通原件。')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** A later complete UI suite may repair its registration barrier; never relabel the older full touch run. */
export function registeredUiRepair(root, failure, rows, environment, validate = validateSuiteEvidence) {
  const definition = registry(root).suites[failure.suite]
  if (definition?.kind !== 'ui') return
  const barrier = failure.completedAt ?? failure.startedAt
  const success = rows.filter(row => row.suite === failure.suite && row.status === 'passed' && row.startedAt > barrier)
    .sort((a, b) => b.startedAt - a.startedAt || b.completedAt - a.completedAt)[0]
  if (!success) return
  const directory = resultsDirectory(root, success.directory)
  const plan = read(path.join(directory, 'ci-plan.json'))
  const suite = plan.suites.find(item => item.name === failure.suite)
  const strip = ({ name, reasons, ...value }) => value
  if (plan.execution !== 'local' || !suite || digest(strip(suite)) !== digest(strip(definition)) ||
      success.input !== plan.measurementInput || success.scopeInput !== plan.measurementScopes?.[suite.name])
    throw new Error('后续 UI 专项登记与原计划不符。')
  validate(root, directory, plan, suite, { reuse: true })
  const receipt = read(path.join(directory, suite.name, 'receipt.json'))
  const primary = receipt.reports.find(report => report.primary && report.role === 'primary')
  const result = primary && read(path.join(directory, suite.name, primary.path))
  if (receipt.aggregation || success.startedAt !== receipt.startedAt || success.completedAt !== receipt.completedAt ||
      !Number.isSafeInteger(success.startedAt) || !Number.isSafeInteger(success.completedAt) ||
      success.completedAt < success.startedAt || success.completedAt > Date.now() ||
      result?.environment !== JSON.stringify(environment))
    throw new Error('后续 UI 专项时间、平台或原件归属不符。')
  return { suite: suite.name, directory: success.directory, startedAt: receipt.startedAt,
    completedAt: receipt.completedAt, reportHash: digest(receipt), planHash: digest(plan) }
}

/** Archive consumes a complete final run, never reruns it or replaces it with a PR/local-required summary. */
export function verifyFinalCandidate(root, input, production, {
  recheck = reconcile, environment = nativeEnvironment, snapshot = partialRuns
} = {}) {
  if (!input) throw new Error('正式归档缺少 --final 最终集中验收目录。')
  const directory = resultsDirectory(root, input), plan = read(path.join(directory, 'ci-plan.json'))
  const original = read(path.join(directory, 'ci-result.json'))
  if (plan.profile !== 'final' || plan.execution !== 'local' || original.status !== 'passed' ||
    original.completeCandidate !== true || original.plan !== plan.id || original.profile !== 'final' ||
    original.execution !== 'local' || digest(original.source) !== digest(plan.source) ||
    productionIdentity(root, plan.source.commit).input !== production.input)
    throw new Error('最终验收未通过、范围不足或不属于当前候选。')
  assertMeasuredPlan(root, plan)
  const checked = recheck(root, directory, undefined, undefined, { reuse: true })
  if (checked.status !== 'passed' || checked.completeCandidate !== true ||
    JSON.stringify(original.suites) !== JSON.stringify(checked.suites)) throw new Error('最终验收原件复核失败。')
  const actualEnvironment = environment(), partials = snapshot(root), sources = new Map()
  const commonRepairs = []
  const engineeringSources = []
  const currentInput = inputHash(root)
  const compilers = verifiedCompilerProofs(root, currentInput, actualEnvironment, { snapshot: partials })
  const compilerNegatives = compilerFailures(root,currentInput)
  const definitions = registry(root).suites
  for (const suite of plan.suites.filter(item => ['engineering', 'full', 'scenario'].includes(item.kind))) {
    const receipt = read(path.join(directory, suite.name, 'receipt.json'))
    const primary = receipt.reports.find(report => report.primary && report.role === 'primary')
    if (!primary) throw new Error('最终验收原执行器结果缺失。')
    const result = read(path.join(directory, suite.name, primary.path))
    if (['engineering', 'full'].includes(suite.kind)) engineeringSources.push(result)
    if (['engineering', 'full'].includes(suite.kind))
      commonRepairs.push(...assertCommonFailureBarrier(root, result).map(proof => ({ suite: suite.name, ...proof })))
    if (suite.kind === 'engineering') continue
    if (result.environment !== JSON.stringify(actualEnvironment)) throw new Error('最终验收工具链已变化。')
    sources.set(suite.name, { receipt, result })
  }
  assertEngineeringFailureBarrier(root, engineeringSources, currentInput)
  const touch = sources.get('touch'), owner = touch && formalTouchOwner(root, touch.result)
  const owners = owner && new Set([owner])
  const preparation = owner ? uiPreparationProofs(root, currentInput, actualEnvironment,
    partials.rows.filter(row => owner === JSON.stringify([row.measurement.runId, row.measurement.simulatorId])), partials.caseInputs)
    : { proofs: [], barriers: {}, failures: {} }
  const touchStages = formalUiPreparation(touch && measuredStageProofs(definitions.touch, touch.result), preparation.proofs, owner)
  const preparationRepairs = [...touchStages.repairs]
  // Final covers all registered UI cases. Later local failures still block, even if the old summary is green.
  for (const [name, definition] of Object.entries(definitions)) {
    if (definition.kind !== 'ui' && !(definition.kind === 'full' && definition.mode === 'ios-smoke')) continue
    const source = sources.get(definition.kind === 'ui' ? 'touch' : 'native-sqlite')
    if (!source) throw new Error('最终验收缺少完整触摸或原生结果。')
    // Reuse the same narrowly scoped, later-execution repair as local gates. Keep all
    // business/device failures and the original final report untouched.
    const failures = uiPreparationRepairs(compilerStageRepairs(
      withCompilerFailures(root,partialFailureStatus(root, { name, ...definition }, actualEnvironment,
        definition.kind === 'ui' && owners ? { ...partials, preparationOwners: owners } : partials),
        {name,...definition},currentInput,compilerNegatives), compilers, currentInput, {name,...definition}),
      definition.kind === 'ui' ? preparation.proofs : [], currentInput,
      definition.kind === 'ui' ? preparation.barriers : {}, definition.kind === 'ui' ? preparation.failures : {})
    preparationRepairs.push(...failures.repairs.filter(proof => proof.sharedPreparation))
    commonRepairs.push(...failures.repairs.filter(proof => proof.sharedCompiler)
      .map(proof => ({ suite: definition.kind === 'ui' ? 'touch' : 'native-sqlite', ...proof })))
    const stages = definition.kind === 'ui' ? touchStages.stages : measuredStageProofs(definition, source.result)
    for (const [target, time] of Object.entries(failures.failureTimes)) {
      const provedAt = target.startsWith('case/') ? source.receipt.startedAt : stages[target] ?? 0
      if (!(provedAt > time)) throw new Error('最终验收后存在未消除失败：' + target)
    }
  }
  const completedByMode = new Map([...sources.values()].filter(source => source.result.mode)
    .map(source => [source.result.mode, source.result.finishedAt]))
  const state = readState(root)
  if (state.capacityAttempts !== undefined && (!state.capacityAttempts || typeof state.capacityAttempts !== 'object' || Array.isArray(state.capacityAttempts)))
    throw new Error('容量权威登记无效，不能忽略失败记录。')
  for (const attempt of state.history) {
    if (!completedByMode.has(attempt.mode) || attempt.status === 'passed') continue
    const time = attempt.finishedAt ?? attempt.startedAt
    if (!Number.isSafeInteger(time) || time <= 0 || time >= completedByMode.get(attempt.mode))
      throw new Error('最终验收后存在完整专项失败、取消或未完成记录。')
  }
  for (const [relative, measured] of Object.entries(state.capacityAttempts ?? {})) {
    assertCapacityMeasurement(measured)
    const count = /^scale-(10000|100000)(?:-|$)/.exec(measured.target)?.[1]
    const source = sources.get('scale-' + count)
    if (!source || measured.host !== measurementHost() || measured.environment !== JSON.stringify(actualEnvironment) ||
      measured.startedAt < source.receipt.startedAt) continue
    if (!/^\.local\/ios\/tmp\/ai-agent\/ios-debug-[A-Za-z0-9]+\/run-[A-Za-z0-9]+$/.test(relative))
      throw new Error('容量失败登记路径无效。')
    const run = path.join(root, relative)
    try {
      const result = read(path.join(run, 'result.json'))
      if (result.status !== 'passed' || result.cancelled || result.failure) throw new Error('容量未完成。')
      assertEvidenceTerminal(root, measured, result)
      if (/^scale-\d+$/.test(measured.target)) validateCapacityPartial(root, run)
    } catch (cause) {
      throw new Error('最终验收后存在容量失败、取消或未完成记录。', { cause })
    }
  }
  const formalRows = formalAttempts(root), registeredRepairs = []
  for (const row of formalRows) {
    if (row.status === 'passed') continue
    const source = sources.get(row.suite) ?? (definitions[row.suite]?.kind === 'ui' ? sources.get('touch') : undefined)
    const time = row.completedAt ?? row.startedAt
    if (source && (!Number.isSafeInteger(time) || time <= 0 || time >= source.receipt.startedAt)) {
      const repair = Number.isSafeInteger(time) && time > 0 && registeredUiRepair(root, row, formalRows, actualEnvironment)
      if (!repair) throw new Error('最终验收后存在已登记失败或未完成专项：' + row.suite)
      registeredRepairs.push(repair)
    }
  }
  assertRecoveryFailureBarrier(root, definitions['native-sqlite'], sources.get('native-sqlite').receipt.startedAt, formalRows)
  return {
    directory: path.relative(root, directory), plan: plan.id, resultHash: digest(original),
    source: plan.source, productionInput: production.input, environment: actualEnvironment, completeCandidate: true,
    ...(registeredRepairs.length ? { registeredRepairs: [...new Map(registeredRepairs.map(proof =>
      [JSON.stringify([proof.suite, proof.directory]), proof])).values()] } : {}),
    ...(preparationRepairs.length ? { preparationRepairs: [...new Map(preparationRepairs.map(proof =>
      [JSON.stringify([proof.target, proof.run]), proof])).values()] } : {}),
    ...(commonRepairs.length ? { commonRepairs: [...new Map(commonRepairs.map(proof =>
      [JSON.stringify([proof.suite, proof.target, proof.run]), proof])).values()] } : {})
  }
}
