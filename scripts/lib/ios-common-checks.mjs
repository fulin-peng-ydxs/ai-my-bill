import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { release } from 'node:os'
import { inputHash, writeJson, evidenceRoot, readState, vitestTargets } from './ios-verification.mjs'
import { assetOutputs, contentHash } from './ios-cache.mjs'
import { requiredModePhases, assertModePhases, assertScriptReport } from './ios-test-reports.mjs'
import { coverageReport } from './ios-coverage.mjs'
import { assertEvidenceTerminal, assertTerminalRecord } from './ios-evidence-terminal.mjs'
import { standaloneCompilerProofs, verifiedCompilerProofs, compilerFailures } from './ios-compiler-proofs.mjs'
import { validateTouchReuse } from './ios-touch-checkpoints.mjs'
import { readTouchInputs } from './ios-touch-inputs.mjs'
import { selectedCheckFailures } from './ios-selected-checks.mjs'
import { scriptTestFiles } from './ios-script-files.mjs'
import { checkScopeInputs, scopedFailureMatches, validationProtocol } from './ios-validation-policy.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const host = () => [process.version, process.platform, process.arch, release()].join('/')
const outputPaths = () => [...assetOutputs, 'app/.native-test']
const plain = file => {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('公共检查原件必须是普通文件。')
  return fs.readFileSync(file)
}
const commonKeys = new Set(requiredModePhases('common').map(([, key]) => key))
const commonPhases = result => (result.timings ?? []).filter(phase => phase.coverage?.some(key => commonKeys.has(key)))
const targetKey = target => target.startsWith('app-test/') ? 'check/app-tests' : target
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** All engineering consumers validate the complete ledger, never coerce malformed data to an empty one. */
export function engineeringFailures(root, state = readState(root)) {
  const records = state.engineeringAttempts === undefined ? {} : state.engineeringAttempts
  if (!object(records) || Object.keys(records).length > 10000) throw new Error('工程登记容器无效。')
  const rows = Object.entries(records).map(([relative, row]) => {
    if (!/^\.local\/ios\/tmp\/ai-agent\/ios-command-[A-Za-z0-9]+$/.test(relative) || !object(row) ||
        row.run !== path.join(root, relative) || !['common', 'ios-build'].includes(row.mode) ||
        !/^[a-f0-9]{64}$/.test(row.inputHash ?? '') || !Number.isSafeInteger(row.ownerPid) || row.ownerPid <= 1 ||
        !Number.isSafeInteger(row.startedAt) || row.startedAt <= 0 || !Number.isSafeInteger(row.completedAt) ||
        row.completedAt < row.startedAt || row.completedAt > Date.now() ||
        !['running', 'failed', 'passed'].includes(row.status) ||
        !Array.isArray(row.required) || !row.required.length || new Set(row.required).size !== row.required.length ||
        row.required.some(key => typeof key !== 'string' ||
          ![...requiredModePhases(row.mode), ...requiredModePhases('common')].some(([, allowed]) => allowed === targetKey(key))) ||
        row.cancelled !== undefined && typeof row.cancelled !== 'boolean' ||
        row.cleanupErrors !== undefined && (!Array.isArray(row.cleanupErrors) || row.cleanupErrors.some(error => typeof error !== 'string')) ||
        row.status === 'passed' && (row.cancelled || row.cleanupErrors?.length))
      throw new Error('工程登记记录无效，不能忽略历史失败。')
    return row
  })
  return rows.filter(row => row.status !== 'passed')
}

/** The measured stage, rather than a later summary timestamp, must follow the failure. */
export function engineeringStageAfter(result, target, after) {
  const completedAt = result.finishedAt ?? result.completedAt
  return result.status === 'passed' && !result.cancelled && !result.failure &&
    Number.isSafeInteger(completedAt) && completedAt <= Date.now() &&
    result.timings?.some(phase => phase.status === 'passed' && phase.coverage?.includes(targetKey(target)) &&
      Number.isSafeInteger(phase.startedAt) && phase.startedAt > after &&
      Number.isSafeInteger(phase.finishedAt) && phase.finishedAt >= phase.startedAt && phase.finishedAt <= completedAt)
}

/** Device-only engineering negatives do not poison common-only reuse; final combines matching real stages. */
export function assertEngineeringFailureBarrier(root, results, currentInput = inputHash(root)) {
  for (const failure of engineeringFailures(root)) {
    if (failure.inputHash !== currentInput) continue
    for (const target of failure.required.filter(key => !commonKeys.has(targetKey(key)))) {
      if (!results.some(result => ['common', 'ios-build', 'ios-smoke', 'ios-touch'].includes(result.mode) &&
          requiredModePhases(result.mode).some(([, key]) => key === target) &&
          !(failure.status === 'running' && result.run === failure.run) &&
          engineeringStageAfter(result, target, failure.completedAt)))
        throw new Error('工程存在更新失败、取消或未完成，缺少对应较晚阶段：' + target)
    }
  }
}

/** Engineering commands retain their own attempts; they never spend the full-device retry budget. */
export function registerEngineering(root, attempt, result, terminal) {
  const state = readState(root), key = path.relative(root, attempt.run)
  engineeringFailures(root, state)
  if (!/^\.local\/ios\/tmp\/ai-agent\/ios-command-[A-Za-z0-9]+$/.test(key) ||
      !['common', 'ios-build'].includes(attempt.mode) || !attempt.inputHash)
    throw new Error('公共工程登记归属无效。')
  const records = state.engineeringAttempts ??= {}
  const old = records[key]
  if (old && (old.inputHash !== attempt.inputHash || old.startedAt !== attempt.startedAt || old.ownerPid !== attempt.ownerPid))
    throw new Error('公共工程登记不可覆盖其他执行。')
  if (!old && Object.keys(records).length >= 10000) throw new Error('公共工程登记达到上限，保留历史后先排查。')
  const measured = result?.failure?.required ?? (result?.status === 'passed' && terminal?.status !== 'passed'
    ? result.timings?.flatMap(phase => phase.coverage ?? []) : undefined)
  records[key] = {
    run: attempt.run, mode: attempt.mode, ownerPid: attempt.ownerPid,
    inputHash: attempt.inputHash, startedAt: attempt.startedAt,
    status: terminal ? terminal.status : 'running',
    completedAt: terminal?.finishedAt ?? attempt.startedAt,
    required: measured?.length ? [...new Set(measured)] : requiredModePhases(attempt.mode).map(([, key]) => key),
    scopeInputs: old?.scopeInputs ?? (validationProtocol(root) === 1 && attempt.inputHash === inputHash(root)
      ? checkScopeInputs(root, requiredModePhases(attempt.mode).map(([, key]) => key)) : undefined),
    ...(terminal?.error ? { error: terminal.error } : {}),
    ...(terminal?.cleanupErrors ? { cleanupErrors: terminal.cleanupErrors } : {}),
    ...(terminal?.cancelled ? { cancelled: true } : {})
  }
  engineeringFailures(root, state)
  writeJson(path.join(evidenceRoot(root), 'ios-verification-state.json'), state)
}

/** Shared target-scoped negatives for full and maintenance consumers. */
export function commonFailureRequirements(root, currentInput = inputHash(root)) {
  const state = readState(root)
  const failures = [...engineeringFailures(root, state), ...selectedCheckFailures(root),
    ...Object.values(state.localFailures).filter(f=>!f.compilerInput), ...compilerFailures(root,currentInput), ...state.history
    .filter(attempt => attempt.status !== 'passed' && attempt.failure?.required?.length)
    .map(attempt => ({
      inputHash: attempt.inputHash, completedAt: attempt.finishedAt ?? attempt.startedAt,
      required: attempt.failure.required
    }))]
  const scopes = checkScopeInputs(root, [...commonKeys, 'check/script-tests-macos'])
  return failures.flatMap(failure => (failure.required ?? []).flatMap(target => {
    const key = target.startsWith('app-test/') ? 'check/app-tests' : target
    if (!commonKeys.has(key) && !(key === 'check/script-tests-macos' && process.platform === 'darwin') ||
        !scopedFailureMatches(root, failure, target, currentInput, scopes)) return []
    if (!Number.isSafeInteger(failure.completedAt) || failure.completedAt <= 0 || failure.completedAt > Date.now())
      throw new Error('公共检查失败登记时间无效。')
    return [{ failure, target, key }]
  }))
}

/** Every consumer uses actual stage starts, including archived/reused phases; reading is not a repair. */
export function assertCommonFailureBarrier(root, result, currentInput = inputHash(root)) {
  const requirements = commonFailureRequirements(root, currentInput)
  const failures = requirements.map(row => row.failure), repairs = []
  let compilers
  for (const { failure, target, key } of requirements) {
    const macosSubset = key === 'check/script-tests-macos' && process.platform === 'darwin'
    // An interrupted registration can be repaired by a later real command;
    // its own unfinished report must never repair itself.
    if (failure.status === 'running' && result.run === failure.run)
      throw new Error('公共检查存在未完成执行，不能复用自身结果：' + target)
    const repaired = result.timings?.some(phase => phase.status === 'passed' &&
      (phase.coverage?.includes(key) || macosSubset && phase.coverage?.includes('check/script-tests') &&
        result.commonChecks?.schema === 2 &&
        JSON.stringify(result.commonChecks.scriptFiles) === JSON.stringify(scriptTestFiles(root))) &&
      Number.isSafeInteger(phase.startedAt) && Number.isSafeInteger(phase.finishedAt) &&
      Number.isSafeInteger(failure.completedAt) && failure.completedAt > 0 &&
      phase.startedAt > failure.completedAt && phase.finishedAt >= phase.startedAt &&
      phase.finishedAt <= result.finishedAt && phase.finishedAt <= Date.now())
    if (repaired) continue
    // The existing standalone compiler protocol can repair source-only stages without
    // rerunning native business. It cannot repair App tests, coverage or device stages.
    if (/^check\/(?:app-build|probe-build|resources\/source)$/.test(key) &&
        Number.isSafeInteger(failure.completedAt) && failure.completedAt > 0) {
      compilers ??= verifiedCompilerProofs(root, currentInput, undefined, {
        targets: ['check/app-build', 'check/probe-build', 'check/resources/source'],
        after: Math.min(...failures.filter(item => Number.isSafeInteger(item.completedAt) && item.completedAt > 0)
          .map(item => item.completedAt))
      })
      const proof = compilers.filter(proof => proof.stages[key] > failure.completedAt)
        .sort((left, right) => right.stages[key] - left.stages[key])[0]
      if (proof) {
        repairs.push({ target: key, run: proof.run, startedAt: proof.stages[key],
          completedAt: proof.completedAt, reportHash: proof.reportHash, sharedCompiler: true })
        continue
      }
    }
    throw new Error('公共检查存在更新失败，不能复用旧成功：' + target)
  }
  return [...new Map(repairs.map(proof => [proof.target, proof])).values()]
}

/** Leaf suites use the same negative ledger as common/full consumers. Scoped
 * inputs prevent unrelated tool edits from hiding a newer App failure.
 */
export function assertSelectedFailureBarrier(root, suite, receipt) {
  if (suite.kind !== 'check') return
  const keys = suite.check === 'app-test-suite' ? ['check/app-tests', 'check/app-coverage']
    : suite.check === 'app-engineering' ? ['check/app-build', 'check/probe-build', 'check/resources/source', 'check/app-tests', 'check/app-coverage']
      : suite.check === 'script-tests-macos' ? ['check/script-tests', 'check/script-tests-macos']
        : ['script-module', 'script-tests'].includes(suite.check) ? ['check/script-tests'] : []
  if (!keys.length) return
  const state = readState(root)
  const failures = [...selectedCheckFailures(root), ...engineeringFailures(root, state), ...Object.values(state.localFailures)]
    .filter(failure => failure.required?.some(target => keys.includes(targetKey(target))))
  if (!failures.length) return
  const currentInput = inputHash(root), scopes = checkScopeInputs(root, keys)
  for (const failure of failures) {
    if (suite.check === 'script-module' && failure.suiteName?.startsWith('tools-') && failure.suiteName !== suite.name) continue
    for (const target of failure.required ?? []) {
      const key = targetKey(target)
      if (!keys.includes(key) || !scopedFailureMatches(root, failure, key, currentInput, scopes)) continue
      if (!(receipt.startedAt > failure.completedAt))
        throw new Error('专项存在较新失败、取消或未完成：' + target)
    }
  }
}

/** Older/phase-only producers remain readable but cannot issue reusable common-check capability. */
export function hasCommonCheckStages(result) {
  return requiredModePhases('common').every(([stage, key]) => result.timings?.some(phase =>
    phase.stage === stage && phase.coverage?.includes(key)))
}

/** Reused execution is explicit: original timestamps and byte hashes survive; nothing is reported as newly run. */
export function validateCommonChecks(root, result, raw, platform = process.platform) {
  const phases = commonPhases(result)
  assertModePhases('common', phases, raw)
  if (phases.some(phase => !Number.isSafeInteger(phase.startedAt) || !Number.isSafeInteger(phase.finishedAt) ||
    phase.startedAt <= 0 || phase.finishedAt < phase.startedAt || phase.finishedAt > Date.now()))
    throw new Error('公共检查阶段时间无效。')
  const tests = phases.find(phase => phase.coverage.includes('check/app-tests'))
  const parsed = JSON.parse(raw(tests.report))
  if (parsed.success !== true || !(parsed.numTotalTests > 0) || parsed.numPassedTests !== parsed.numTotalTests ||
    parsed.numFailedTests !== 0 || parsed.numPendingTests !== 0) throw new Error('公共 App 单测不完整。')
  if (vitestTargets(parsed, root).failed.length) throw new Error('公共 App 单测原始断言包含失败。')
  const scripts = phases.find(phase => phase.coverage.includes('check/script-tests'))
  assertScriptReport(root, raw(scripts.log), platform)
  const coverage = phases.find(phase => phase.coverage.includes('check/app-coverage'))
  const parent = path.dirname(coverage.report)
  const report = coverageReport(root, JSON.parse(raw(path.join(parent, 'coverage-final.json'))),
    JSON.parse(raw(path.join(parent, 'coverage-summary.json'))))
  if (JSON.stringify(report) !== JSON.stringify(JSON.parse(raw(coverage.report)))) throw new Error('公共覆盖率原件不符。')
  return phases
}

export function captureCommonChecks(root, result) {
  const phases = validateCommonChecks(root, result, file => plain(file).toString())
  const files = new Set(phases.flatMap(phase => [phase.log, phase.report].filter(Boolean)))
  const coverage = phases.find(phase => phase.coverage.includes('check/app-coverage'))
  for (const name of ['coverage-final.json', 'coverage-summary.json']) files.add(path.join(path.dirname(coverage.report), name))
  return {
    schema: 2, input: inputHash(root), host: host(), outputs: contentHash(root, outputPaths()),
    scriptFiles: scriptTestFiles(root),
    files: Object.fromEntries([...files].map(file => [file, hash(plain(file))]))
  }
}

/** No global cache: the caller supplies a prior successful run. Inputs, host, outputs and original reports are re-read. */
function inspectCommonChecks(root, directory, currentInput, executionSource, requireOutputs) {
  const run = path.resolve(root, directory), base = evidenceRoot(root)
  if (path.dirname(run) !== base || !/^ios-(?:command|full)-[A-Za-z0-9]+$/.test(path.basename(run)) || fs.realpathSync(run) !== run)
    throw new Error('公共检查来源不属于本项目。')
  const result = JSON.parse(plain(path.join(run, 'result.json'))), proof = result.commonChecks
  if (result.status !== 'passed' || !['common', 'ios-build', 'ios-smoke', 'ios-touch'].includes(result.mode) ||
    (['common', 'ios-build'].includes(result.mode) && result.scope !== 'engineering') ||
    !proof || ![1, 2].includes(proof.schema) || proof.input !== currentInput || proof.host !== host() ||
    !Number.isSafeInteger(result.finishedAt) || result.finishedAt > Date.now()) throw new Error('公共检查失败、输入或平台已失效。')
  const raw = file => {
    if (!file.startsWith(base + path.sep)) throw new Error('公共检查文件越界。')
    const bytes = plain(file)
    if (proof.files[file] !== hash(bytes)) throw new Error('公共检查原件已变化。')
    return bytes.toString()
  }
  const phases = validateCommonChecks(root, result, raw)
  if (proof.schema === 2 && JSON.stringify(proof.scriptFiles) !== JSON.stringify(scriptTestFiles(root)))
    throw new Error('公共检查实际工具文件集合已变化。')
  const tests = phases.find(phase => phase.coverage.includes('check/app-tests'))
  const appTests = vitestTargets(JSON.parse(raw(tests.report)), root)
  if (phases.some(phase => phase.finishedAt > result.finishedAt)) throw new Error('公共检查阶段晚于原执行终态。')
  const repairs = validateCommonReuse(root, result, raw, currentInput)
  validateTouchReuse(root, result, 0, executionSource)
  const terminal = assertEvidenceTerminal(root, result, { completedAt: result.finishedAt }, result.mode, { requireCleanup: true })
  if (terminal.common?.run !== path.relative(root, run) || terminal.common?.input !== proof.input)
    throw new Error('公共检查外层命令与原执行结果不匹配。')
  if (requireOutputs && proof.outputs !== contentHash(root, outputPaths())) throw new Error('公共构建产物已失效。')
  return {
    run, result, phases, proof, resultRaw: plain(path.join(run, 'result.json')).toString(),
    resultHash: hash(plain(path.join(run, 'result.json'))), terminal, repairs, appTests
  }
}

export function readCommonChecks(root, directory, currentInput = inputHash(root)) {
  return inspectCommonChecks(root,directory,currentInput,undefined,true)
}

/** Completed business provenance does not depend on today's disposable cache.
 * This narrow reader cannot issue a current common/compiler reuse capability.
 */
export function readOriginalFullCommon(root, directory, originalInput, executionSource) {
  if (originalInput !== inputHash(root)) {
    if (!executionSource) throw new Error('原完整前置缺少可重现源码。')
    readTouchInputs(root,executionSource,originalInput)
  }
  const checked = inspectCommonChecks(root,directory,originalInput,executionSource,false)
  if (!['ios-smoke','ios-touch'].includes(checked.result.mode)) throw new Error('原完整前置只接受已完成的业务专项。')
  return { scope:'original-precondition',resultHash:checked.resultHash,terminal:checked.terminal }
}

/** Import the original stage records, with explicit provenance; never reuse install, fixture or test-device phases. */
export function restoreCommonChecks(root, directory, attempt) {
  const checked = readCommonChecks(root, directory), target = path.join(attempt.run, 'common-reuse')
  fs.mkdirSync(target, { mode: 0o700 })
  const relocated = new Map()
  for (const [index, file] of Object.keys(checked.proof.files).entries()) {
    // Keep coverage siblings together for the existing independent coverage reconciler.
    const relative = file.endsWith('.json') && path.basename(path.dirname(file)) === 'coverage'
      ? 'coverage/' + path.basename(file) : index + '-' + path.basename(file)
    const dest = path.join(target, relative)
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 })
    fs.writeFileSync(dest, plain(file), { flag: 'wx', mode: 0o600 })
    relocated.set(file, dest)
  }
  const phases = checked.phases.map(phase => ({
    ...phase, log: relocated.get(phase.log),
    ...(phase.report ? { report: relocated.get(phase.report) } : {}),
    reusedFrom: {
      run: path.relative(root, checked.run), resultHash: checked.resultHash, log: phase.log,
      logHash: checked.proof.files[phase.log]
    }
  }))
  const allScripts = phases.find(phase => phase.coverage.includes('check/script-tests'))
  const reuseMacos = process.platform === 'darwin' && checked.proof.schema === 2 &&
    scriptTestFiles(root, 'macos').every(file => checked.proof.scriptFiles.includes(file))
  if (reuseMacos) phases.push({ ...allScripts, coverage: ['check/script-tests-macos'],
    derivedSubset: 'check/script-tests' })
  writeJson(path.join(attempt.run, 'timings.json'), phases)
  return {
    run: path.relative(root, checked.run), resultHash: checked.resultHash, input: checked.proof.input,
    host: checked.proof.host, phases: checked.phases.length, sourceResult: checked.resultRaw, sourceTerminal: checked.terminal,
    ...(reuseMacos ? { macosSubset: true } : {}),
    ...(checked.repairs.length ? { repairs: checked.repairs } : {})
  }
}

/** The archive contains the original signed-by-executor result plus unchanged logs, not a hand-filled skip. */
export function validateCommonReuse(root, result, raw, currentInput) {
  const repairs = assertCommonFailureBarrier(root, result, currentInput)
  if (!result.commonReuse) {
    if (commonPhases(result).some(phase => phase.reusedFrom)) throw new Error('公共复用缺少来源登记。')
    return repairs
  }
  const reuse = result.commonReuse, original = JSON.parse(reuse.sourceResult)
  assertTerminalRecord(reuse.sourceTerminal ?? {}, original, { completedAt: original.finishedAt }, original.mode, { requireCleanup: true })
  if (reuse.sourceTerminal.common?.run !== reuse.run || reuse.sourceTerminal.common?.input !== reuse.input)
    throw new Error('公共复用缺少匹配的外层命令终态。')
  if (hash(reuse.sourceResult) !== reuse.resultHash || original.status !== 'passed' || !original.commonChecks ||
    reuse.input !== original.commonChecks.input || reuse.host !== original.commonChecks.host ||
    result.commonChecks?.input !== reuse.input || result.commonChecks?.host !== reuse.host ||
    result.commonChecks?.outputs !== original.commonChecks.outputs)
    throw new Error('公共复用来源、输入或平台不符。')
  const phases = commonPhases(result), old = commonPhases(original)
  if (phases.length !== old.length || phases.length !== reuse.phases) throw new Error('公共复用阶段缺失。')
  for (let i = 0; i < phases.length; i++) {
    const phase = phases[i], source = old[i]
    if (phase.reusedFrom?.run !== reuse.run || phase.reusedFrom.resultHash !== reuse.resultHash ||
      phase.startedAt !== source.startedAt || phase.finishedAt !== source.finishedAt ||
      JSON.stringify(phase.coverage) !== JSON.stringify(source.coverage)) throw new Error('公共复用时间或范围被改写。')
    for (const key of ['log', 'report']) if (source[key] && hash(raw(phase[key])) !== original.commonChecks.files[source[key]])
      throw new Error('公共复用原始报告已变化。')
    if (phase.report && phase.coverage.includes('check/app-coverage'))
      for (const name of ['coverage-final.json', 'coverage-summary.json'])
        if (hash(raw(path.join(path.dirname(phase.report), name))) !== original.commonChecks.files[path.join(path.dirname(source.report), name)])
          throw new Error('公共复用覆盖率原件已变化。')
  }
  const derived = (result.timings ?? []).filter(phase => phase.derivedSubset ||
    phase.reusedFrom && phase.coverage?.includes('check/script-tests-macos'))
  if (reuse.macosSubset || derived.length) {
    const source = old.find(phase => phase.coverage.includes('check/script-tests'))
    const phase = derived[0]
    if (process.platform !== 'darwin' || reuse.macosSubset !== true || original.commonChecks.schema !== 2 ||
        JSON.stringify(original.commonChecks.scriptFiles) !== JSON.stringify(scriptTestFiles(root)) ||
        derived.length !== 1 || phase.derivedSubset !== 'check/script-tests' || phase.stage !== source?.stage ||
        JSON.stringify(phase.coverage) !== JSON.stringify(['check/script-tests-macos']) ||
        phase.startedAt !== source.startedAt || phase.finishedAt !== source.finishedAt ||
        phase.status !== 'passed' || phase.reusedFrom?.run !== reuse.run || phase.reusedFrom.resultHash !== reuse.resultHash ||
        phase.reusedFrom.log !== source.log || phase.reusedFrom.logHash !== original.commonChecks.files[source.log] ||
        hash(raw(phase.log)) !== original.commonChecks.files[source.log])
      throw new Error('macOS 子集复用缺少同平台完整执行来源。')
    assertScriptReport(root, raw(phase.log), 'darwin')
  }
  return repairs
}

/** Engineering preflight proves only its measured common/compiler targets, never device/business success. */
export function commonPrecondition(root, directory, currentInput, environment) {
  if (/^ios-check-[A-Za-z0-9]+$/.test(path.basename(directory)))
    return compilerPrecondition(root, directory, currentInput, environment)
  const candidate = path.resolve(root, directory)
  if (path.dirname(candidate) === evidenceRoot(root) && /^ios-command-[A-Za-z0-9]+$/.test(path.basename(candidate))) {
    const result = JSON.parse(plain(path.join(candidate, 'result.json')))
    if (result.mode === 'ios-build' && !result.commonChecks) return sdkPrecondition(root, candidate, result, currentInput)
  }
  const checked = readCommonChecks(root, directory, currentInput)
  let coverage = [...commonKeys]
  if (checked.result.mode === 'ios-build') {
    // --from may prove a real device compilation; --common-from still shares
    // only common stages. Neither path can invent a device/business success.
    assertModePhases('ios-build', checked.result.timings, file => {
      if (!file.startsWith(evidenceRoot(root) + path.sep)) throw new Error('工程前置报告路径越界。')
      return plain(file).toString()
    })
    assertEngineeringFailureBarrier(root, [checked.result], currentInput)
    coverage = [...new Set(checked.result.timings.flatMap(phase => phase.coverage))]
  }
  coverage = [...new Set([...coverage, ...checked.appTests.passed])]
  return {
    // These are separately validated inputs, never a newer timestamp on the old common report.
    repairs: checked.repairs.map(repair => compilerPrecondition(root, path.resolve(root, repair.run), currentInput)),
    run: checked.run, result: {
      ...checked.result, inputHash: checked.proof.input,
      // A later consumer must not make old checks look newer than a failure barrier.
      completedAt: Math.min(...checked.phases.map(phase => phase.finishedAt)), coverage
    }
  }
}

/** All full-retry inputs use the same compiler/outer-cleanup protocol as local gates and promotion. */
function compilerPrecondition(root, directory, currentInput, environment) {
  const run = path.resolve(root, directory)
  const toolchain = typeof environment === 'string' ? JSON.parse(environment) : environment
  const proofs = /^ios-check-[A-Za-z0-9]+$/.test(path.basename(run))
    ? standaloneCompilerProofs(root, currentInput, toolchain)
    : verifiedCompilerProofs(root, currentInput, toolchain, { run,
      targets: ['check/app-build', 'check/probe-build', 'check/resources/source',
        'native-build/App/Debug', 'native-build/DictionaryTouch/Release'] })
  const proof = proofs
    .find(proof => path.resolve(root, proof.run) === run)
  if (!proof) throw new Error('独立编译证明未通过输入、来源或外层收尾校验。')
  return { run: proof.evidence.run, result: { ...proof.evidence.result, coverage: Object.keys(proof.stages) } }
}

/** A platform-only SDK proof cannot claim Linux App tests or serve as --common-from. */
function sdkPrecondition(root, run, result, currentInput) {
  if (fs.realpathSync(run) !== run || result.status !== 'passed' || result.scope !== 'engineering' ||
      result.inputHash !== currentInput || !Number.isSafeInteger(result.finishedAt) || result.finishedAt > Date.now())
    throw new Error('SDK 前置的输入或终态无效。')
  const raw = file => {
    if (typeof file !== 'string' || !file.startsWith(evidenceRoot(root) + path.sep)) throw new Error('SDK 前置原件越界。')
    return plain(file).toString()
  }
  assertModePhases('ios-build', result.timings, raw)
  const scripts = result.timings.find(phase => phase.coverage?.includes('check/script-tests-macos'))
  assertScriptReport(root, raw(scripts?.log), process.platform)
  if (process.platform !== 'darwin' || result.timings.some(phase => !Number.isSafeInteger(phase.startedAt) ||
      !Number.isSafeInteger(phase.finishedAt) || phase.finishedAt < phase.startedAt || phase.finishedAt > result.finishedAt))
    throw new Error('SDK 前置的平台或阶段时间无效。')
  const terminal = assertEvidenceTerminal(root, result, {completedAt: result.finishedAt}, 'ios-build', {requireCleanup:true})
  if (terminal.common?.run !== path.relative(root, run) || terminal.common?.input !== currentInput)
    throw new Error('SDK 前置的外层命令归属不符。')
  assertEngineeringFailureBarrier(root, [result], currentInput)
  const coverage = [...new Set(requiredModePhases('ios-build').map(([, key]) => key))]
  for (const failure of engineeringFailures(root)) if (failure.inputHash === currentInput)
    for (const key of failure.required.filter(key => coverage.includes(targetKey(key))))
      if (!engineeringStageAfter(result, key, failure.completedAt)) throw new Error('SDK 前置存在更新失败：' + key)
  return {run, repairs:[], result:{...result, coverage, completedAt:Math.min(...result.timings.map(phase => phase.finishedAt))}}
}
