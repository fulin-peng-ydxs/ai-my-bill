import { createExecutionDeadline, classifyFailure } from './ios-execution-policy.mjs'
import { isDeepStrictEqual } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { assertPlan, assertMeasuredPlan, digest, executionMatrix, executionGroup } from './ios-ci-plan.mjs'
import { measurementHost } from './ios-evidence-inputs.mjs'
import { audit, auditDependencies } from './ios-audit.mjs'
import { inputHash, requireEvidence, writeJson, vitestTargets } from './ios-verification.mjs'
import { contentHash } from './ios-cache.mjs'
import { selection, nativeCases, uiCases,readSession,DEVICE_TYPE } from './ios-debug.mjs'
import { assertScriptReport, assertModePhases } from './ios-test-reports.mjs'
import { installationGate } from './ios-install-gate.mjs'
import { validateScenario } from './ios-scenario-evidence.mjs'
import { readScaleCold } from './ios-scale-run.mjs'
import { coverageReport } from './ios-coverage.mjs'
import { runCommand } from './ios-processes.mjs'
import { errorMessage } from './ios-errors.mjs'
import { assertBootStatus } from './ios-boot-proof.mjs'
import { registerArtifact } from './ios-artifacts.mjs'
import { readCommonChecks, validateCommonChecks, validateCommonReuse, assertEngineeringFailureBarrier, assertSelectedFailureBarrier } from './ios-common-checks.mjs'
import { validateTouchReuse } from './ios-touch-checkpoints.mjs'

const read = (file) => JSON.parse(plainFile(file))

/** Bootstrap uses the same process cleanup and inherited deadline as test execution. */
export async function prepareDependencies(root, { env = process.env, execute = runCommand } = {}) {
  if (env.GITHUB_ACTIONS !== 'true' || !env.RUNNER_TEMP)
    throw new Error('依赖准备入口仅用于 CI runner。')
  const deadline = createExecutionDeadline(undefined, { env })
  deadline.remaining()
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(env.RUNNER_TEMP), 'ai-agent-ios-dependencies-'))
  const log = path.join(directory, 'npm.log')
  try {
    return await execute(root, 'npm', ['--prefix', 'app', 'ci', '--ignore-scripts'], log,
      deadline.remaining(), { env: deadline.env })
  } catch (error) {
    try {
      if (fs.existsSync(log)) {
        const fd = fs.openSync(log, 'r')
        try {
          const size = fs.fstatSync(fd).size, bytes = Buffer.alloc(Math.min(size, 65536))
          fs.readSync(fd, bytes, 0, bytes.length, size - bytes.length)
          process.stderr.write(bytes)
        } finally { fs.closeSync(fd) }
      }
    } catch (diagnostic) {
      throw new AggregateError([error, diagnostic], '依赖准备失败且日志读取失败。')
    }
    throw error
  }
}

/** 计划和报告始终留在本项目 iOS 私有目录；拒绝符号链接和跨工作区结果目录。 */
export function resultsDirectory(root, input, create = false) {
  const base = path.join(root, '.local/ios/tmp/ai-agent'),
    absolute = path.resolve(root, input)
  if (path.dirname(absolute) !== base || !/^ios-ci-[A-Za-z0-9-]+$/.test(path.basename(absolute)))
    throw new Error('CI 结果必须位于 .local/ios/tmp/ai-agent/ios-ci-*。')
  // 在 mkdir 之前逐级拒绝链接，不能先经链接创建目录再报错。
  let parent = root
  for (const part of path.relative(root, base).split(path.sep)) {
    parent = path.join(parent, part)
    if (!fs.existsSync(parent) && create) fs.mkdirSync(parent, { mode: 0o700 })
    if (!fs.lstatSync(parent).isDirectory() || fs.realpathSync(parent) !== parent)
      throw new Error('CI 结果父目录不能经符号链接。')
  }
  if (create) fs.mkdirSync(absolute, { mode: 0o700 })
  if (fs.realpathSync(base) !== base || fs.realpathSync(absolute) !== absolute)
    throw new Error('CI 结果目录不能经符号链接。')
  // Only the creator registers a fresh directory. Reads never adopt historical data.
  if (create && path.basename(absolute) !== 'ios-ci-local-index' && process.env.GITHUB_ACTIONS !== 'true' &&
      fs.existsSync(path.join(root, 'config/ios-artifacts.json')))
    registerArtifact(root, path.relative(root, absolute), { kind: 'log' })
  return absolute
}

// 兼容原 CI 调用方；App 启动取证直接复用底层执行器，避免加载整套 CI/规划模块。
export { runCommand } from './ios-processes.mjs'

function plainFile(file) {
  if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file)
    throw new Error('CI 报告必须为普通文件。')
  return fs.readFileSync(file)
}
function marker(output, key) {
  const matches = [...output.matchAll(new RegExp('^' + key + '=(.+)$', 'gm'))]
  if (matches.length !== 1) throw new Error('执行器缺少唯一 ' + key + ' 回执。')
  return matches[0][1].trim()
}

/** 拷贝原执行器的实际回执及阶段日志/报告；总对账不依赖另一台机器的绝对沙盒路径。 */
function collectEvidence(root, directory, proof, role) {
  const base = path.join(root, '.local/ios/tmp/ai-agent')
  if (!proof.startsWith(base + path.sep) || fs.realpathSync(proof) !== proof)
    throw new Error('执行器回执不属于本项目。')
  const result = read(path.join(proof, 'result.json'))
  if (result.status !== 'passed') throw new Error('执行器回执未通过。')
  if (result.scope === 'partial') {
    if (/^scale-\d+$/.test(result.requested?.name ?? '')) {
      if (result.inputHash !== inputHash(root)) throw new Error('容量证据输入失效。')
      validateScenario(root,result.requested.name,result, name=>plainFile(path.join(proof,name)).toString(),name=>readScaleCold(path.join(proof,name)))
    } else requireEvidence(root, proof, inputHash(root), result.environment)
  }
  const files = new Set([path.join(proof, 'result.json')])
  for (const name of fs.readdirSync(proof))
    if (/\.(json|log)$/.test(name) && name !== 'active.json') files.add(path.join(proof, name))
  for (const phase of result.timings ?? [])
    for (const file of [phase.log, phase.report]) {
      if (file) {
        const absolute = path.resolve(root, file)
        if (!absolute.startsWith(base + path.sep)) throw new Error('阶段报告越出 iOS 私有目录。')
        if (fs.existsSync(absolute)) files.add(absolute)
        if (path.basename(absolute)==='coverage-proof.json')
          for (const name of ['coverage-final.json','coverage-summary.json']) files.add(path.join(path.dirname(absolute),name))
      }
    }
  return [...files].map((file, index) => {
    const bytes = plainFile(file),
      relative = `reports/${role}-${index}-${path.basename(file)}`
    fs.mkdirSync(path.join(directory, 'reports'), { recursive: true })
    fs.writeFileSync(path.join(directory, relative), bytes, { flag: 'wx', mode: 0o600 })
    return {
      path: relative,
      origin: path.relative(base, file),
      hash: digest(bytes),
      role,
      primary: file === path.join(proof, 'result.json')
    }
  })
}

/** 同组复用独立模拟器；仅公共工程阶段可复用，完整原生/业务范围及失败锁保持。 */
export async function executeGroup(root, directory, group, { command = runCommand,session:borrowedSession, evidence = [] } = {}) {
  const groupStarted = performance.now()
  const plan = assertPlan(root, read(path.join(directory, 'ci-plan.json')))
  if (!['linux', 'macos', 'audit'].includes(group)) throw new Error('未知 CI 执行组。')
  const suites = plan.suites.filter((s) => executionGroup(s) === group)
  if (!suites.length) throw new Error('计划没有该执行组。')
  if (!Array.isArray(evidence) || evidence.length > 31 || new Set(evidence.map(p => path.resolve(root, p))).size !== evidence.length ||
      (evidence.length && (group !== 'macos' || !suites.some(s => s.kind === 'full'))))
    throw new Error('额外局部修复证据只用于本机完整原生入口，最多 31 份且不能重复。')
  const deadline = createExecutionDeadline(Infinity)
  const budgetMs = deadline.remaining()
  const remaining = () => deadline.remaining()
  const execute = (root, program, args, log, timeout, options) =>
    command(root, program, args, log, Math.min(timeout ?? remaining(), remaining()), { ...options, env: deadline.env })
  if (group === 'macos' && process.platform !== 'darwin')
    throw new Error('macOS 专项必须在 macOS 执行。')
  if (borrowedSession && group!=='macos') throw new Error('仅 macOS 原生组可复用模拟器。')
  if (borrowedSession && suites.some(s=>s.kind==='environment'))
    throw new Error('启动环境专项要求本轮新会话，不能复用旧启动回执。')
  if (borrowedSession) readSession(path.join(root,'.local/ios/tmp/ai-agent'),borrowedSession)
  const groupFile = path.join(directory, `group-${group}.json`)
  const groupStartedAt = Date.now()
  fs.writeFileSync(groupFile, JSON.stringify({ status: 'running', plan: plan.id, startedAt: groupStartedAt }), {
    flag: 'wx',
    mode: 0o600
  })
  let session = borrowedSession, error, closeAttempted = false
  let commonSource
  // Only consume an already completed group from this exact plan and this actual host.
  for (const suite of plan.suites.filter(item => ['engineering', 'full'].includes(item.kind))) {
    const receiptFile = path.join(directory, suite.name, 'receipt.json')
    if (!fs.existsSync(receiptFile)) continue
    const receipt = read(receiptFile)
    if (receipt.platform !== process.platform || receipt.node !== process.version) continue
    try {
      const completed = read(path.join(directory, `group-${executionGroup(suite)}.json`))
      if (receipt.plan !== plan.id || receipt.definition !== digest(suite) || receipt.status !== 'passed' ||
          receipt.exit !== 0 || completed.plan !== plan.id || completed.status !== 'passed') continue
      validateReports(root, path.join(directory, suite.name), suite, receipt, plan)
      const original = receipt.reports.find(report => report.primary && report.role === 'primary')
      const source = path.dirname(path.join(root, '.local/ios/tmp/ai-agent', original.origin))
      readCommonChecks(root, source)
      commonSource = source
      break
    } catch { /* Missing/stale local output is a cache miss; it cannot establish a passed suite. */ }
  }
  const needsSession = suites.some(s => ['full','ui','native','scenario'].includes(s.kind))
  const closeSession = async () => {
    if(!session || closeAttempted)return
    closeAttempted=true
    // Lifecycle cleanup has its own system protocol; it cannot start another test.
    const left = Math.min(120_000, deadline.cleanupRemaining())
    await command(root,'bash',
      ['scripts/ios-app.sh','debug',borrowedSession?'suspend':'close','--session',session],
      path.join(directory,'close-session.log'), left,
      {cleanupGraceMs:0, env:deadline.env})
    session=undefined
  }
  const ensureSession = async () => {
    if (!session) {
      session = marker(
        await execute(
          root,
          'bash',
          ['scripts/ios-app.sh', 'debug', 'create', '--boot','--after-boot',needsSession?'suspend':'close'],
          path.join(directory, 'create-session.log'),
          remaining()
        ),
        'SESSION'
      )
      if(!needsSession) {
        const closed=session
        session=undefined
        closeAttempted=true
        return closed
      }
    }
    return session
  }
  try {
    // 新宿主先验证最小可启动环境；同一受管会话随后用于业务测试，不先消耗 SDK 编译。
    if (!borrowedSession && needsSession) await ensureSession()
    for (const suite of suites) {
      assertPlan(root, plan)
      const dest = path.join(directory, suite.name)
      fs.mkdirSync(dest, { mode: 0o700 })
      const file = path.join(dest, 'receipt.json'),
        startedAt = Date.now(),
        started = performance.now()
      const receipt = {
        schema: 1,
        plan: plan.id,
        suite: suite.name,
        definition: digest(suite),
        source: plan.source,
        platform: process.platform,
        node: process.version,
        measurementHost: measurementHost(),
        status: 'running',
        startedAt,
        reports: []
      }
      writeJson(file, receipt)
      let index = 0
      const exec = async (args) => {
        const log = path.join(dest, `command-${index++}.log`)
        return execute(
          root,
          'bash',
          ['scripts/ios-app.sh', ...args],
          log,
          remaining()
        )
      }
      try {
        if (suite.kind === 'environment') {
          const directory = await ensureSession()
          const owned = readSession(path.join(root,'.local/ios/tmp/ai-agent'),directory,!needsSession)
          const readiness = read(path.join(directory,'boot-readiness.json'))
          if (readiness.simulatorId !== owned.context.simulatorId || readiness.runId !== owned.context.runId)
            throw new Error('启动预检回执不属于本轮设备。')
          const lifecycle=read(path.join(directory,'boot-lifecycle.json'))
          if(lifecycle.action!==(needsSession?'suspend':'close') || (!needsSession && owned.context.state!=='closed'))throw new Error('启动后设备未完成本轮生命周期。')
          writeJson(path.join(dest,'environment.json'),{source:plan.source,readiness,lifecycle})
          for (const name of ['boot-status.log'])
            fs.writeFileSync(path.join(dest,name),plainFile(path.join(directory,name)),{flag:'wx',mode:0o600})
        } else if (suite.kind === 'installation') {
          await execute(root,process.execPath,['scripts/ios-install-gate.mjs',path.join(directory,'install-input.json'),path.join(dest,'install-report.json')],path.join(dest,'install.log'),remaining())
        } else if (suite.kind === 'audit') {
          const report = await audit(root, { budgetMs: Math.min(120_000, remaining()) })
          fs.writeFileSync(path.join(dest, 'audit.json'), JSON.stringify(report, null, 2), {
            flag: 'wx',
            mode: 0o600
          })
          if (report.status !== 'passed')
            throw new Error(`依赖审计发现 ${report.findings.length} 项已知漏洞。`)
        } else if (group === 'linux' && !suites.some(item => item.kind === 'environment') &&
          suite.kind === 'check' && suite.check === 'app-engineering') {
          const { engineeringCommands, engineeringReports, assertEngineeringReports } = await import('./ios-app-engineering.mjs')
          const { selectedCheckAttempt } = await import('./ios-selected-checks.mjs')
          const finish = process.env.GITHUB_ACTIONS === 'true' ? () => {} : selectedCheckAttempt(root, dest,
            ['check/app-build', 'check/probe-build', 'check/app-tests', 'check/app-coverage', 'check/resources/source'], inputHash(root))
          let passed = false, primary
          try {
            for (const name of ['app-build', 'probe-build', 'resources']) {
              const proof = marker(await exec(['debug', 'check', '--check', name]), 'EVIDENCE')
              receipt.reports.push(...collectEvidence(root, dest, proof, name))
              for (const [source, target] of [['check.log', name + '.log'], ['result.json', name + '.json']])
                fs.writeFileSync(path.join(dest, target), plainFile(path.join(proof, source)), { flag: 'wx', mode: 0o600 })
              const original = read(path.join(proof, 'result.json'))
              if (!/^\.local\/ios\/tmp\/ai-agent\/ios-invocation-[A-Za-z0-9]+\/result.json$/.test(original.invocation ?? ''))
                throw new Error('App 工程缺少受管命令终态。')
              fs.writeFileSync(path.join(dest, name + '-terminal.json'), plainFile(path.join(root, original.invocation)), { flag: 'wx', mode: 0o600 })
            }
            for (const [program, args, log] of engineeringCommands(dest))
              await execute(root, program, args, path.join(dest, log), remaining())
            for (const file of engineeringReports.filter(file => file.includes('/')))
              receipt.reports.push({ path: file, hash: digest(plainFile(path.join(dest, file))), role: 'command' })
            assertEngineeringReports(root, dest, { ...receipt, reports: [...receipt.reports, ...engineeringReports.map(path => ({ path }))] })
            passed = true
          } catch (error) { primary = error; throw error }
          finally { finish(passed ? 'passed' : 'failed', primary) }
        } else if (group === 'linux' && !suites.some(item => item.kind === 'environment') &&
          suite.kind === 'check' && suite.check === 'script-module') {
          const { assertModuleReports } = await import('./ios-tool-modules.mjs')
          const { selectedCheckAttempt } = await import('./ios-selected-checks.mjs')
          const finish = process.env.GITHUB_ACTIONS === 'true' ? () => {} : selectedCheckAttempt(root, dest, ['check/script-tests'], inputHash(root))
          let passed = false, primary
          try {
            await execute(root, process.execPath, ['scripts/lib/ios-script-module-run.mjs', suite.module, dest], path.join(dest, 'module.log'), remaining())
            for (const file of ['tools.tap'])
              receipt.reports.push({ path: file, hash: digest(plainFile(path.join(dest, file))), role: 'command' })
            assertModuleReports(root, dest, { ...receipt, reports: [...receipt.reports, { path: 'module.log' }, { path: 'module.json' }] }, registry(root), suite.module)
            passed = true
          } catch (error) { primary = error; throw error }
          finally { finish(passed ? 'passed' : 'failed', primary) }
        } else if (group === 'linux' && !suites.some(item => item.kind === 'environment') &&
          suite.kind === 'check' && suite.check === 'app-test-suite') {
          // Load only in the App-test branch; boot-only execution never consumes this capability.
          const { appTestCommands, appTestReports, assertAppTestReports } = await import('./ios-app-test-checks.mjs')
          const { selectedCheckAttempt } = await import('./ios-selected-checks.mjs')
          const finish = process.env.GITHUB_ACTIONS === 'true' ? () => {} : selectedCheckAttempt(root, dest,
            ['check/app-tests', 'check/app-coverage'], inputHash(root))
          let passed = false, primary
          try {
            for (const [program, args, log] of appTestCommands(dest))
              await execute(root, program, args, path.join(dest, log), remaining())
            for (const file of appTestReports.filter(file => file.includes('/')))
              receipt.reports.push({ path: file, hash: digest(plainFile(path.join(dest, file))), role: 'command' })
            assertAppTestReports(root, dest, { ...receipt, reports: [...receipt.reports, ...appTestReports.map(path => ({ path }))] })
            passed = true
          } catch (error) { primary = error; throw error }
          finally { finish(passed ? 'passed' : 'failed', primary) }
        } else if (group === 'linux' && !suites.some(item => item.kind === 'environment') &&
          suite.kind === 'check' && ['document-contracts', 'design-contract'].includes(suite.check)) {
          if (suite.check === 'document-contracts') {
            const { documentTestArgs } = await import('./ios-document-checks.mjs')
            await execute(root, process.execPath, ['scripts/ios-document-checks.mjs', JSON.stringify(plan.files),
              path.join(dest, 'documents.json')], path.join(dest, 'documents.log'), remaining())
            await execute(root, process.execPath, documentTestArgs(), path.join(dest, 'contracts.log'), remaining())
          } else {
            await execute(root, 'npm', ['--prefix', 'app', 'test', '--', 'src/app/designContract.spec.ts',
              '--coverage=false', '--maxWorkers=2', '--reporter=json', '--outputFile=' + path.join(dest, 'design.json')],
              path.join(dest, 'design.log'), remaining())
          }
        } else if (suite.kind === 'quality') {
          await execute(root, 'python3', ['scripts/lib/ios-security.py', 'quality'], path.join(dest, 'quality.log'), remaining())
        } else if (suite.kind === 'secrets') {
          await execute(
            root,
            'bash',
            ['scripts/check-secrets.sh', ...(suite.name === 'secrets-history' ? ['--history'] : plan.range ? ['--base', plan.range.mergeBase ?? plan.range.base] : [])],
            path.join(dest, 'secrets.log'),
            remaining()
          )
        } else {
          let proof
          if (commonSource && ['engineering', 'full'].includes(suite.kind)) {
            try { readCommonChecks(root, commonSource) }
            catch { commonSource = undefined } // stale outputs require real checks, never a synthetic cache hit
          }
          if (suite.kind === 'check') {
            const extra = suite.check === 'script-tests-macos'
              ? ['--script-files', JSON.stringify(requiredMacosTests(root, plan))] : []
            proof = marker(await exec(['debug', 'check', '--check', suite.check, ...extra]), 'EVIDENCE')
          }
          if (suite.kind === 'engineering') proof = marker(await exec([suite.mode,
            ...(commonSource ? ['--common-from', commonSource] : [])]), 'CI_RESULT')
          if (suite.kind === 'scenario') proof = marker(await exec(['debug','run','--session',await ensureSession(),'--scenario',suite.scenario]),'EVIDENCE')
          if (['ui', 'native'].includes(suite.kind))
            proof = marker(
              await exec([
                'debug',
                'run',
                '--session',
                await ensureSession(),
                suite.case ? '--case' : '--scenario',
                suite.case ?? suite.scenario
              ]),
              'EVIDENCE'
            )
          if (suite.kind === 'full') {
            const local = commonSource ?? marker(
              await exec([
                'debug',
                'check',
                '--check',
                'app-tests',
                ...(suite.mode === 'ios-touch'
                  ? ['--file', 'src/views/me/dictionaries/DictionaryDetailView.spec.ts']
                  : [])
              ]),
              'EVIDENCE'
            )
            receipt.reports.push(...collectEvidence(root, dest, local, 'precondition'))
            const repairs = [...new Set([...evidence.map(repair => path.resolve(root, repair)),
              ...(commonSource ? readCommonChecks(root, commonSource).repairs.map(repair => path.resolve(root, repair.run)) : [])])]
            if (repairs.length > 31) throw new Error('完整入口最多附加 31 份真实局部修复来源。')
            // Preserve every repair proof; the full entry rechecks scope, time, environment and failure locks.
            for (const [index, repair] of repairs.entries())
              receipt.reports.push(...collectEvidence(root, dest, path.resolve(root, repair), 'repair-' + index))
            proof = marker(
              await exec([suite.mode, '--session', await ensureSession(), '--from', local,
                ...(commonSource ? ['--common-from', commonSource] : []),
                ...repairs.flatMap(repair => ['--from', repair])]),
              'CI_RESULT'
            )
          }
          receipt.reports.push(...collectEvidence(root, dest, proof, 'primary'))
        }
        for (const name of fs
          .readdirSync(dest)
          .filter((n) => /\.(log|json)$/.test(n) && n !== 'receipt.json'))
          receipt.reports.push({
            path: name,
            hash: digest(plainFile(path.join(dest, name))),
            role: 'command'
          })
        remaining()
        assertPlan(root, plan)
        // 执行组内即拒绝不完整报告，避免在已知缺口后继续启动其他专项；汇总仍独立复核。
        validateReports(root, dest, suite, receipt,plan)
        if (!commonSource && ['engineering', 'full'].includes(suite.kind)) {
          const primary = receipt.reports.find(report => report.primary && report.role === 'primary')
          const source = path.dirname(path.join(root, '.local/ios/tmp/ai-agent', primary.origin))
          // Legacy results without common metadata remain valid but cannot suppress execution.
          if (read(path.join(source, 'result.json')).commonChecks) {
            readCommonChecks(root, source)
            commonSource = source
          }
        }
        remaining()
        receipt.status = 'passed'
        receipt.exit = 0
      } catch (e) {
        receipt.status = 'failed'
        receipt.exit = 1
        receipt.error = errorMessage(e)
        receipt.failureCategory = classifyFailure(e)
        throw e
      } finally {
        receipt.completedAt = Date.now()
        receipt.durationMs = performance.now() - started
        writeJson(file, receipt)
      }
    }
  } catch (e) {
    error = e
  } finally {
    if (session && !closeAttempted) {
      try { await closeSession() } catch (e) { error = error ? new AggregateError([error,e],'执行失败且会话收尾失败。') : e }
    }
    writeJson(groupFile, {
      schema: 1,
      plan: plan.id,
      startedAt: groupStartedAt,
      completedAt: Date.now(),
      status: error ? 'failed' : 'passed',
      error: error ? errorMessage(error) : undefined,
      failureCategory: classifyFailure(error),
      budgetMs,
      durationMs: performance.now() - groupStarted
    })
  }
  if (error) throw error
}

// CI_CONSUMER_BOUNDARY: result validation below does not change executed native commands.
// Readers below issue no commands at module initialization. Their validation
// logic is separate from the native commands bound by the producer input.
import { maintenanceReadiness } from './ios-release-final.mjs'
import { measurementInputs } from './ios-evidence-inputs.mjs'
import { registry, remoteSuite, requiredMacosTests } from './ios-ci-plan.mjs'
import { readOriginalFullCommon } from './ios-common-checks.mjs'
import { withMeasuredPlanSource } from './ios-touch-inputs.mjs'

// This module only reads durable negatives; it does not issue commands or mutate execution state.
import { assertRecoveryFailureBarrier } from './ios-formal-failures.mjs'
import { assertPairedRecovery } from './ios-test-reports.mjs'
import { assertUiReadback } from './ios-ui-readback.mjs'
import { validateLocalPartial } from './ios-local-partials.mjs'
import { createPlan } from './ios-ci-plan.mjs'
import { suiteMeasurement } from './ios-measurement-scope.mjs'

/** Collection only stages artifacts. Before issuing a suite success, and on every
 * later consumption, compare the archive with the strict original partial proof.
 */
function assertOriginalPartial(root,directory,receipt,result) {
  const original = receipt.reports.find(r => r.role === 'primary' && r.primary)
  const base = path.join(root,'.local/ios/tmp/ai-agent')
  if (!original?.origin || !original.origin.endsWith('/result.json')) throw new Error('缺少受管原始局部结果。')
  const originalRun = path.dirname(path.resolve(base,original.origin))
  if (!originalRun.startsWith(base+path.sep) || digest(validateLocalPartial(root,originalRun)) !== digest(result))
    throw new Error('局部归档结果与原始封存结果不一致。')
  if (receipt.registration) {
    const binding = receipt.registration
    const attempt = read(path.join(base, 'ios-verification-state.json')).localAttempts?.[path.relative(root, originalRun)]
    if (binding.schema !== 1 || binding.kind !== 'ui-original' || binding.run !== path.relative(root, originalRun) ||
        binding.resultHash !== digest(result) || receipt.startedAt !== attempt?.measurement?.startedAt ||
        receipt.completedAt !== result.completedAt)
      throw new Error('UI 登记改变了原始来源或执行时间。')
  }
  for (const report of receipt.reports.filter(r=>r.role==='primary')) {
    const source = path.resolve(base,report.origin)
    if (!source.startsWith(base+path.sep) || !plainFile(source).equals(plainFile(path.join(directory,report.path))))
      throw new Error('局部归档证据与原始受管文件不一致。')
  }
}

/** 逐份核实原报告；只收集到成功 exit 或手填 passed 不能补足实际执行证据。 */
function validateReports(root, directory, suite, receipt,plan) {
  let commonRepairs = []
  assertRecoveryFailureBarrier(root, suite, receipt.startedAt)
  if (!receipt.reports?.length) throw new Error('缺少实际报告。')
  const primary = []
  for (const report of receipt.reports) {
    if (
      typeof report.path !== 'string' ||
      path.isAbsolute(report.path) ||
      report.path.split('/').includes('..')
    )
      throw new Error('报告路径越界。')
    const bytes = plainFile(path.join(directory, report.path))
    if (digest(bytes) !== report.hash) throw new Error('原报告摘要不符。')
    if (report.primary && report.role === 'primary') primary.push(JSON.parse(bytes))
  }
  if (suite.kind === 'environment') {
    const {source,readiness:r,lifecycle:life} = read(path.join(directory,'environment.json'))
    const environment = JSON.parse(r?.environment ?? 'null')
    const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
    if (!isDeepStrictEqual(source,receipt.source) || ![3,4].includes(r?.schema) || r.startupMode!=='bootstatus-b' || r?.scope!=='environment' || r.status!=='passed' ||
      r.deviceState!=='Booted' || r.initialDevice?.udid!==r.simulatorId ||
      r.initialDevice?.state!=='Shutdown' || r.initialDevice?.name!=='我的账单调试-'+r.runId ||
      r.initialDevice?.deviceTypeIdentifier!==DEVICE_TYPE || r.initialDevice?.isAvailable!==true || !uuid.test(r.simulatorId??'') || !uuid.test(r.runId??'') ||
      (r.schema === 4 ? r.budgetMs !== null : ![120000,14400000].includes(r.budgetMs)) || !Number.isFinite(r.startedAt) || !Number.isFinite(r.completedAt) ||
      r.completedAt<=r.startedAt || r.completedAt>(receipt.completedAt??Date.now()) ||
      !/^27\./.test(environment?.sdk??'') || !/^Xcode 27\./.test(environment?.xcode??'') || !environment?.runtime || r.elapsedMs!==r.completedAt-r.startedAt || r.schema === 3 && r.elapsedMs>r.budgetMs ||
      !receipt.reports.some(x=>x.path==='boot-status.log') ||
      typeof r.tool?.program!=='string' || !['sdk-wrapper','sdk-binary','installed-binary'].includes(r.tool?.mode) ||
      !Array.isArray(r.commands) || r.commands.length!==2 ||
      r.commands.some((step,index)=>step.program!==r.tool.program || step.stage!==['verify-device','boot-ready'][index] || step.status!=='passed' ||
        !Number.isSafeInteger(step.pid) || step.pid<=1 || !Number.isFinite(step.startedAt) ||
        !Number.isFinite(step.completedAt) || step.completedAt<step.startedAt || step.startedAt<r.startedAt ||
        step.completedAt>r.completedAt || (index>0 && step.startedAt<r.commands[index-1].completedAt)))
      throw new Error('模拟器启动环境回执未通过、范围或来源不符。')
    const operations=life?.action==='close'?['delete']:life?.action==='suspend'?['shutdown']:[]
    if(life?.schema!==1 || life.action!==(plan.suites.some(s=>s.runner===suite.runner && ['full','ui','scenario'].includes(s.kind))?'suspend':'close') || life.status!=='passed' || life.simulatorId!==r.simulatorId || life.runId!==r.runId ||
      life.budgetMs!==120000 || !Number.isFinite(life.durationMs) || life.durationMs<0 || life.durationMs>120000 ||
      !Number.isFinite(life.startedAt) || !Number.isFinite(life.completedAt) || life.startedAt<r.completedAt || life.completedAt<life.startedAt || life.completedAt>(receipt.completedAt??Date.now()) ||
      !operations.length || life.commands?.length!==operations.length || life.commands.some((step,index)=>step.operation!==operations[index] ||
        step.status!=='passed' || step.exit!==0 || step.program!==r.tool.program || !Number.isSafeInteger(step.pid) || step.pid<=1 ||
        !Number.isFinite(step.startedAt) || !Number.isFinite(step.completedAt) || step.completedAt<step.startedAt || step.startedAt<life.startedAt || step.completedAt>life.completedAt ||
        (index>0 && step.startedAt<life.commands[index-1].completedAt)))throw new Error('启动后生命周期回执未通过或归属不符。')
    assertBootStatus(plainFile(path.join(directory,'boot-status.log')).toString('utf8'),r.simulatorId)
    return
  }
  if (suite.kind === 'installation') {
    const value = read(path.join(directory,'install-report.json'))
    const evidence = value.evidence
    if (!evidence) throw new Error('安装汇总缺少原始报告。')
    const checked = installationGate(evidence.ci,evidence.candidate,evidence.devices,evidence.signature)
    if (['source','artifactHash','deviceId','observations'].some(key=>JSON.stringify(value[key])!==JSON.stringify(checked[key])))
      throw new Error('安装汇总与原始报告不符。')
    if (value.status !== 'passed' || value.deviceAcceptance !== 'passed' || !isDeepStrictEqual(value.source,receipt.source))
      throw new Error('安装交付报告未通过或源码不符。')
    return
  }
  if (suite.kind === 'audit') {
    const result = read(path.join(directory, 'audit.json')),
      inventory = auditDependencies(root)
    if (
      result.status !== 'passed' ||
      result.count !== inventory.dependencies.length ||
      result.findings?.length !== 0 ||
      JSON.stringify(result.dependencies) !==
        JSON.stringify(inventory.dependencies.map((d) => d.label)) ||
      !Number.isFinite(Date.parse(result.checkedAt))
    )
      throw new Error('依赖审计覆盖不足或未通过。')
    return
  }
  if (suite.kind === 'check' && ['document-contracts', 'design-contract'].includes(suite.check)) {
    // 只在消费文档报告时加载；ESM 顶层导入会使文档模块初始化进入启动路径。
    const { documentChecks, assertDocumentCases, assertDesignReport } =
      process.getBuiltinModule('module').createRequire(import.meta.url)('./ios-document-checks.mjs')
    const required = suite.check === 'document-contracts' ? ['documents.json', 'documents.log', 'contracts.log'] : ['design.json', 'design.log']
    if (required.some(file => !receipt.reports.some(report => report.path === file)))
      throw new Error('文档检查缺少原始报告或日志。')
    if (suite.check === 'document-contracts') {
      if (!isDeepStrictEqual(read(path.join(directory, 'documents.json')), documentChecks(root, plan.files, registry(root))))
        throw new Error('文档引用或登记检查范围不符。')
      assertDocumentCases(root, plainFile(path.join(directory, 'contracts.log')).toString(), receipt.platform)
    } else assertDesignReport(read(path.join(directory, 'design.json')))
    return
  }
  if (suite.kind === 'check' && suite.check === 'app-test-suite') {
    const { assertAppTestReports } = process.getBuiltinModule('module').createRequire(import.meta.url)('./ios-app-test-checks.mjs')
    assertAppTestReports(root, directory, receipt)
    return
  }
  if (suite.kind === 'check' && suite.check === 'app-engineering') {
    const { assertEngineeringReports } = process.getBuiltinModule('module').createRequire(import.meta.url)('./ios-app-engineering.mjs')
    assertEngineeringReports(root, directory, receipt)
    return
  }
  if (suite.kind === 'check' && suite.check === 'script-module') {
    const { assertModuleReports } = process.getBuiltinModule('module').createRequire(import.meta.url)('./ios-tool-modules.mjs')
    assertModuleReports(root, directory, receipt, registry(root), suite.module)
    return
  }
  if (suite.kind === 'quality') {
    if (!receipt.reports.some(r => r.path === 'quality.log')) throw new Error('工作流质量检查未执行。')
    return
  }
  if (suite.kind === 'secrets') {
    if (!receipt.reports.some((r) => r.path === 'secrets.log')) throw new Error('密钥检查未执行。')
    return
  }
  if (primary.length !== 1 || primary[0].status !== 'passed')
    throw new Error('缺少唯一原执行器通过回执。')
  const result = primary[0]
  const raw = (origin) => {
    const report = receipt.reports.find((r) => r.role === 'primary' && r.origin === origin)
    if (!report) throw new Error('缺少原阶段日志或报告：' + origin)
    return fs.readFileSync(path.join(directory, report.path), 'utf8')
  }
  const phaseRaw = (file) => {
    const marker = '.local/ios/tmp/ai-agent/'
    if (!file?.includes(marker)) throw new Error('原阶段报告路径无效。')
    return raw(file.slice(file.lastIndexOf(marker) + marker.length))
  }
  const scriptSummary = (log) => assertScriptReport(root, log, receipt.platform)
  if (
    suite.kind === 'check' &&
    (result.scope !== 'partial' || result.check !== suite.check || result.command?.exit !== 0)
  )
    throw new Error('局部检查回执范围不符。')
  if (suite.kind === 'check') {
    if (suite.check === 'script-tests-macos') {
      const required = JSON.stringify(requiredMacosTests(root, plan))
      if (result.options?.['script-files'] !== required || result.command?.program !== path.basename(process.execPath) ||
          !isDeepStrictEqual(result.command.args, ['scripts/lib/ios-checks.mjs', 'run-macos-tests', required]))
        throw new Error('macOS 工具回归遗漏本次必须执行的测试文件。')
    }
    const report = receipt.reports.find(
      (r) => r.role === 'primary' && r.path.endsWith('-check.log')
    )
    scriptSummary(report ? fs.readFileSync(path.join(directory, report.path), 'utf8') : '')
  }
  if (['engineering', 'full'].includes(suite.kind) && result.mode !== suite.mode)
    throw new Error('原生模式不符。')
  if (suite.kind === 'engineering' && result.scope !== 'engineering')
    throw new Error('工程回执不符。')
  if (
    suite.kind === 'full' &&
    (!result.fingerprint || !result.evidenceRuns?.length || !result.timings?.length)
  )
    throw new Error('完整验收缺少证据锁或阶段执行记录。')
  if (suite.kind === 'full') {
    if (receipt.registration) validateRegisteredFull(root, receipt, result)
    const prerequisites = receipt.reports
      .filter((r) => r.role === 'precondition' && r.primary)
      .map((r) => read(path.join(directory, r.path)))
    if (
      prerequisites.length !== 1 ||
      prerequisites[0].status !== 'passed' ||
      !(prerequisites[0].scope === 'partial' && prerequisites[0].check === 'app-tests' &&
        prerequisites[0].inputHash === result.inputHash || prerequisites[0].commonChecks &&
        prerequisites[0].commonChecks.input === result.inputHash && result.commonReuse?.sourceResult &&
        digest(result.commonReuse.sourceResult) === result.commonReuse.resultHash &&
        digest(prerequisites[0]) === digest(JSON.parse(result.commonReuse.sourceResult)))
    )
      throw new Error('完整验收缺少同输入的实际局部前置回执。')
    if (prerequisites[0].commonChecks) {
      const priorRaw = file => {
        const marker = '.local/ios/tmp/ai-agent/'
        if (!file?.includes(marker)) throw new Error('公共前置报告路径无效。')
        const origin = file.slice(file.lastIndexOf(marker) + marker.length)
        const report = receipt.reports.find(item => item.role === 'precondition' && item.origin === origin)
        if (!report) throw new Error('公共前置原件缺失。')
        return plainFile(path.join(directory, report.path)).toString()
      }
      validateCommonChecks(root, prerequisites[0], priorRaw, receipt.platform)
    }
  }
  if (['engineering', 'full'].includes(suite.kind)) {
    commonRepairs = validateCommonReuse(root, result, phaseRaw)
    if (suite.mode === 'ios-build') assertEngineeringFailureBarrier(root, [result])
    assertModePhases(suite.mode, result.timings, phaseRaw)
    if (suite.mode === 'ios-build' && result.timings.some(p => p.coverage?.includes('check/script-tests-macos'))) {
      const scripts = result.timings.find(p => p.coverage?.includes('check/script-tests-macos'))
      scriptSummary(phaseRaw(scripts?.log))
    } else {
      const tests = result.timings.find((p) => p.coverage?.includes('check/app-tests'))
      const scripts = result.timings.find((p) => p.coverage?.includes('check/script-tests'))
      const vitest = JSON.parse(phaseRaw(tests?.report))
      if (
        vitest.success !== true ||
        !(vitest.numTotalTests > 0) ||
        vitest.numPassedTests !== vitest.numTotalTests ||
        vitest.numFailedTests !== 0 ||
        vitest.numPendingTests !== 0 || vitestTargets(vitest, root).failed.length > 0
      )
        throw new Error('App 单测报告为空或执行不完整。')
      scriptSummary(phaseRaw(scripts?.log))
      const coverage = result.timings.find(p => p.coverage?.includes('check/app-coverage'))
      if (!coverage?.report) throw new Error('缺少覆盖率阶段报告。')
      const parent = path.posix.dirname(coverage.report)
      const checked = coverageReport(root,JSON.parse(phaseRaw(parent+'/coverage-final.json')),JSON.parse(phaseRaw(parent+'/coverage-summary.json')))
      if (JSON.stringify(checked) !== JSON.stringify(JSON.parse(phaseRaw(coverage.report))))
        throw new Error('覆盖率原报告与回执不符。')
    }
    if (suite.mode === 'ios-smoke') {
      assertPairedRecovery(result.timings, phaseRaw)
      const native = result.timings.find((p) => p.stage === 'test' && p.log?.endsWith('/test.log'))
      const log = phaseRaw(native?.log)
      if (
        !nativeCases.every((name) => log.includes(` ${name}]' passed`)) ||
        !/Executed [1-9]\d* tests, with 0 failures/.test(log)
      )
        throw new Error('原生 SQLite 实际执行不完整。')
    }
    if (suite.mode === 'ios-touch') {
      validateTouchReuse(root, result, 0, {kind:'git',revision:plan.source.commit})
      const logs = result.timings
        .filter((p) => p.stage === 'test')
        .map((p) => phaseRaw(p.log))
        .join('\n')
      const requiredUiCases = new Set([...uiCases,
        ...selection('--scenario', 'entry-cycle', []).cases.map(id => id.split('/').at(-1))])
      if (![...requiredUiCases].every((name) => logs.includes(` ${name}]' passed`)))
        throw new Error('完整触摸缺少已登记专项的实际用例。')
    }
  }
  if (suite.kind === 'scenario') {
    const reportFor = name => {
      const item = receipt.reports.find(r=>r.role==='primary' && r.origin?.endsWith('/'+name))
      if (!item) throw new Error('缺少专项原始报告：'+name)
      return path.join(directory,item.path)
    }
    if (selection('--scenario',suite.scenario,[]).scheme === 'Capacity') {
      if (result.requested?.kind !== 'scenario' || result.requested.name !== suite.scenario)
        throw new Error('容量实际执行规模与计划不符。')
      // The shared original reader verifies source projection AND every raw metric/window.
      // Archived files must match it byte-for-byte; do not also compare unrelated current UI sources.
      assertOriginalPartial(root,directory,receipt,result)
    } else {
      validateScenario(root,suite.scenario,result,name=>plainFile(reportFor(name)).toString(),name=>readScaleCold(reportFor(name)))
    }
  }
  if (['ui', 'native'].includes(suite.kind)) {
    const kind = suite.case ? 'case' : 'scenario'
    const target = suite.case ?? suite.scenario
    const expected = selection('--' + kind, target, []).cases
    if (
      result.requested?.kind !== kind ||
      result.requested.name !== target ||
      JSON.stringify(result.executedCases) !== JSON.stringify(expected)
    )
      throw new Error('UI 实际用例不符。')
    const logReport = receipt.reports.find(
      (r) => r.primary !== true && r.role === 'primary' && r.path.endsWith('-test.log')
    )
    const log = logReport ? fs.readFileSync(path.join(directory, logReport.path), 'utf8') : ''
    if (
      !expected.every((id) => log.includes(` ${id.split('/').at(-1)}]' passed`)) ||
      !log.includes(
        `Executed ${expected.length} test${expected.length === 1 ? '' : 's'}, with 0 failures`
      )
    )
      throw new Error('UI 实际执行数或原始日志不符。')
    const readback = receipt.reports.find(r => r.role === 'primary' && r.origin?.endsWith('/readback.log'))
    if (suite.kind === 'native') { assertOriginalPartial(root,directory,receipt,result); return commonRepairs }
    if (!readback) throw new Error('UI 缺少真实回读日志。')
    assertUiReadback(selection('--' + kind, target, []), plainFile(path.join(directory, readback.path)).toString())
    assertOriginalPartial(root,directory,receipt,result)
  }
  return commonRepairs
}

/** Legacy audits shared the Linux group. Select its original terminal only when
 * the immutable source positively proves that routing; a new failed/missing audit
 * group must never fall back to an older green Linux terminal.
 */
export function suiteGroupFile(root, directory, plan, suite) {
  const current = path.join(directory, `group-${executionGroup(suite)}.json`)
  try { fs.lstatSync(current); return current }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (suite.kind !== 'audit' || plan.measurementFormat !== undefined) return current
  const { id, ...body } = plan
  if (id !== digest(body) || !/^[a-f0-9]{40}$/.test(plan.source?.commit ?? '')) return current
  let producer
  try {
    producer = process.getBuiltinModule('child_process').execFileSync('git', ['show', plan.source.commit + ':scripts/lib/ios-ci-plan.mjs'], {
      cwd: root, encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch { return current }
  if (!legacyAuditRouting(producer)) return current
  return path.join(directory, 'group-linux.json')
}

function legacyAuditRouting(text) {
  try {
    const ts = process.getBuiltinModule('module').createRequire(new URL('../../app/package.json', import.meta.url))('typescript')
    const source = ts.createSourceFile('plan.mjs', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    if (source.parseDiagnostics.length) return false
    if (source.statements.some(node => !(ts.isImportDeclaration(node) && node.importClause ||
        ts.isFunctionDeclaration(node) || ts.isEmptyStatement(node) ||
        ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.Const &&
        node.declarationList.declarations.every(item => ts.isIdentifier(item.name) && item.initializer &&
          (ts.isArrowFunction(item.initializer) || ts.isStringLiteral(item.initializer)))))) return false
    let shadowedSet = false
    const visit = node => {
      if (ts.isIdentifier(node) && node.text === 'Set' &&
          !(ts.isNewExpression(node.parent) && node.parent.expression === node)) shadowedSet = true
      ts.forEachChild(node, visit)
    }
    visit(source)
    if (shadowedSet) return false
    const functions = source.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === 'executionMatrix')
    if (functions.length !== 1) return false
    const fn = functions[0], returned = fn.body?.statements
    if (fn.parameters.length !== 1 || !ts.isIdentifier(fn.parameters[0].name) || returned?.length !== 1 ||
        !ts.isReturnStatement(returned[0]) || !returned[0].expression || !ts.isObjectLiteralExpression(returned[0].expression)) return false
    const unparen = node => { while (ts.isParenthesizedExpression(node)) node = node.expression; return node }
    const object = returned[0].expression
    if (object.properties.length !== 1 || !ts.isPropertyAssignment(object.properties[0]) || object.properties[0].name.getText(source) !== 'include') return false
    const call = object.properties[0].initializer
    if (!ts.isCallExpression(call) || call.arguments.length !== 1 || !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'map') return false
    const array = call.expression.expression
    if (!ts.isArrayLiteralExpression(array) || array.elements.length !== 1 || !ts.isSpreadElement(array.elements[0])) return false
    const set = array.elements[0].expression
    if (!ts.isNewExpression(set) || !ts.isIdentifier(set.expression) || set.expression.text !== 'Set' || set.arguments?.length !== 1) return false
    const runners = set.arguments[0]
    if (!ts.isCallExpression(runners) || runners.arguments.length !== 1 || !ts.isPropertyAccessExpression(runners.expression) || runners.expression.name.text !== 'map') return false
    const suites = runners.expression.expression, select = runners.arguments[0]
    if (!ts.isPropertyAccessExpression(suites) || suites.name.text !== 'suites' ||
        !ts.isIdentifier(suites.expression) || suites.expression.text !== fn.parameters[0].name.text ||
        !ts.isArrowFunction(select) || select.parameters.length !== 1 || !ts.isIdentifier(select.parameters[0].name)) return false
    const selected = unparen(select.body)
    if (!ts.isPropertyAccessExpression(selected) || selected.name.text !== 'runner' ||
        !ts.isIdentifier(selected.expression) || selected.expression.text !== select.parameters[0].name.text) return false
    const row = call.arguments[0]
    if (!ts.isArrowFunction(row) || row.parameters.length !== 1 || !ts.isIdentifier(row.parameters[0].name)) return false
    const result = unparen(row.body)
    if (!ts.isObjectLiteralExpression(result) || result.properties.some(property =>
        !(ts.isShorthandPropertyAssignment(property) || ts.isPropertyAssignment(property)) ||
        !ts.isIdentifier(property.name))) return false
    const names = result.properties.map(property => property.name.text)
    const group = result.properties.find(property => property.name.text === 'group')
    return new Set(names).size === names.length && group && ts.isShorthandPropertyAssignment(group) &&
      row.parameters[0].name.text === 'group'
  } catch { return false }
}

/** An older audit cannot hide a later failed/cancelled/incomplete audit of the
 * same dependencies. Old grouping and whole-input plans use the same reader;
 * missing or corrupt related records stay blocking, never synthetic successes.
 */
function assertAuditFailureBarrier(root, directory, suite, receipt) {
  if (suite.kind !== 'audit') return
  const validTime = time => Number.isSafeInteger(time) && time > 0 && time <= Date.now()
  if (!validTime(receipt.startedAt) || !validTime(receipt.completedAt))
    throw new Error('审计时间无效，不能以未来时间修复失败。')
  const base = path.join(root, '.local/ios/tmp/ai-agent')
  const names = fs.readdirSync(base).filter(name => /^ios-ci-[A-Za-z0-9-]+$/.test(name))
  if (names.length > 10000) throw new Error('审计历史超过有界范围，保留失败状态。')
  for (const name of names) {
    const candidate = path.join(base,name)
    if (candidate === directory) continue
    const file = path.join(candidate,suite.name,'receipt.json')
    let later, recordError, groupOnly = false
    try {
      if (fs.existsSync(file)) later = read(file)
      else {
        const groupFile = path.join(candidate,'group-audit.json')
        if (!fs.existsSync(groupFile)) continue
        later = read(groupFile)
        groupOnly = true
      }
      if (!Number.isSafeInteger(later.startedAt) || later.startedAt <= 0) throw new Error('审计历史时间损坏。')
    } catch (error) { recordError = error }
    const plan = read(path.join(candidate,'ci-plan.json'))
    if (plan.execution !== 'local') continue
    const measured = plan.suites.find(item => item.name === suite.name)
    if (!measured) throw new Error('审计历史缺少原计划范围。')
    // 新的完整审计可承接更早已结束的终态；这不消费旧成功，也不要求重建旧执行输入。
    // 无法证明终态/归属/严格先后时仍走下面的相关性及失败屏障校验。
    const { id, ...body } = plan
    if (!recordError && plan.schema === 1 && id === digest(body) && measured.kind === 'audit' &&
        (plan.measurementFormat === undefined || plan.measurementFormat === 2)) {
      let group
      try { group = read(suiteGroupFile(root, candidate, plan, measured)) }
      catch { /* 快路径不能证明已结束；由下方严格校验保留错误。 */ }
      const terminal = group?.plan === plan.id && ['passed', 'failed', 'cancelled'].includes(group.status)
      const bound = groupOnly
        ? validTime(group?.startedAt) && validTime(group?.completedAt) && group.completedAt >= group.startedAt
        : later.plan === plan.id && later.suite === suite.name && later.definition === digest(measured) &&
          isDeepStrictEqual(later.source, plan.source) && ['passed', 'failed', 'cancelled'].includes(later.status) &&
          validTime(later.startedAt) && validTime(later.completedAt) && later.completedAt >= later.startedAt &&
          (group?.startedAt === undefined || validTime(group.startedAt) && group.startedAt <= later.startedAt) &&
          ((group?.completedAt === undefined && group?.status === 'passed') ||
            validTime(group?.completedAt) && group.completedAt >= later.completedAt)
      const endedAt = group?.completedAt ?? (groupOnly ? undefined : later.completedAt)
      if (terminal && bound && validTime(endedAt) && receipt.startedAt > endedAt) continue
    }
    try { assertMeasuredPlan(root,plan,suite.name) }
    catch (error) { if (error.code === 'IOS_MEASUREMENT_CHANGED') continue; throw error }
    if (recordError) throw recordError
    const group = read(suiteGroupFile(root,candidate,plan,measured))
    // Start order does not order concurrent outcomes. An unfinished peer cannot
    // be repaired yet; a finished negative needs a real run begun after its end.
    if (groupOnly) {
      // A missing leaf is never a success. Only a subsequent real run can repair
      // a closed group; a legacy group without its finish time stays unresolved.
      if (group.plan === plan.id && ['passed', 'failed', 'cancelled'].includes(group.status) &&
          validTime(group.completedAt) && group.completedAt >= group.startedAt && receipt.startedAt > group.completedAt) continue
      throw new Error('审计存在较新的失败、取消或未完成，不能复用旧成功。')
    }
    if (later.plan !== plan.id || group.plan !== plan.id || later.suite !== suite.name ||
        later.definition !== digest(measured) || !isDeepStrictEqual(later.source,plan.source) ||
        !['passed', 'failed', 'cancelled'].includes(later.status) || !['passed', 'failed', 'cancelled'].includes(group.status) ||
        !validTime(later.startedAt) ||
        !validTime(later.completedAt) || later.completedAt < later.startedAt ||
        (group.completedAt !== undefined || group.status !== 'passed') &&
          (!validTime(group.completedAt) || group.completedAt < later.completedAt))
      throw new Error('审计存在较新的失败、取消或未完成，不能复用旧成功。')
    const completedAt = group.completedAt ?? later.completedAt
    if (receipt.startedAt > completedAt) continue
    if (later.status !== 'passed' || later.exit !== 0 || group.status !== 'passed' || later.cancelled)
      throw new Error('审计存在较新的失败、取消或未完成，不能复用旧成功。')
    const report = later.reports?.find(item => item.path === 'audit.json')
    const bytes = plainFile(path.join(candidate,suite.name,'audit.json'))
    const actual = JSON.parse(bytes)
    if (!report || report.hash !== digest(bytes) || actual.status !== 'passed' || actual.findings?.length !== 0)
      throw new Error('较新审计原报告未通过或已损坏，不能复用旧成功。')
  }
}

/** Re-read one immutable suite without requiring unrelated suites to stay current or rewriting reports. */
export function validateSuiteEvidence(root, directory, plan, suite, { reuse = false } = {}) {
  if (reuse) assertMeasuredPlan(root, plan, suite.name)
  const dest = path.join(directory, suite.name),
    receipt = JSON.parse(plainFile(path.join(dest, 'receipt.json')))
  if (
    receipt.schema !== 1 ||
    receipt.plan !== plan.id ||
    receipt.suite !== suite.name ||
    receipt.definition !== digest(suite) ||
    JSON.stringify(receipt.source) !== JSON.stringify(plan.source) ||
    !Number.isSafeInteger(receipt.startedAt) ||
    !Number.isSafeInteger(receipt.completedAt) ||
    receipt.completedAt < receipt.startedAt ||
    !/^v24\./.test(receipt.node) ||
    (suite.runner === 'macos' && receipt.platform !== 'darwin')
  )
    throw new Error('套件回执失败、版本或执行环境不符。')
  if (reuse && receipt.measurementHost !== measurementHost()) throw new Error('历史证据的宿主/Node 环境失效。')
  if (receipt.status !== 'passed' || receipt.exit !== 0)
    throw new Error(receipt.error ?? '套件未完成或取消。')
  const group = read(suiteGroupFile(root, directory, plan, suite))
  if (group.plan !== plan.id || group.status !== 'passed')
    throw new Error('执行组未完成或清理失败。')
  assertAuditFailureBarrier(root,directory,suite,receipt)
  assertSelectedFailureBarrier(root, suite, receipt)
  if (receipt.aggregation) return validateAggregatedSuite(root, directory, plan, suite, receipt)
  return validateReports(root, dest, suite, receipt,plan)
}

/** Aggregate complete suites, never individual device cases, with immutable source bindings.
 * Keep measurement times: collecting an old success cannot repair a newer failure.
 */
export function aggregateSuiteReference(root, directory, plan, suite, sourceDirectory) {
  const source = resultsDirectory(root, sourceDirectory)
  if (source === directory) throw new Error('最终汇总不能引用自身。')
  const originalPlan = read(path.join(source, 'ci-plan.json'))
  const originalSuite = originalPlan.suites.find(item => item.name === suite.name)
  if (!originalSuite) throw new Error('来源缺少完整专项：' + suite.name)
  validateSuiteEvidence(root, source, originalPlan, originalSuite, { reuse: true })
  return copySuiteReference(root, directory, plan, suite, source, originalPlan)
}

function copySuiteReference(root, directory, plan, suite, source, originalPlan) {
  const originalSuite = originalPlan.suites.find(item => item.name === suite.name)
  const original = read(path.join(source, suite.name, 'receipt.json'))
  if (original.aggregation || original.platform !== process.platform || original.node !== process.version ||
      original.measurementHost !== measurementHost()) throw new Error('只汇总原本机完整专项，不接受嵌套或跨平台汇总。')
  const group = read(suiteGroupFile(root, source, originalPlan, originalSuite))
  const aggregation = { schema: 1, directory: path.relative(root, source),
    planHash: digest(originalPlan), receiptHash: digest(original), groupHash: digest(group) }
  const target = path.join(directory, suite.name)
  fs.mkdirSync(target, { mode: 0o700 })
  for (const report of original.reports) {
    const file = path.join(target, report.path)
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, plainFile(path.join(source, suite.name, report.path)), { flag: 'wx', mode: 0o600 })
  }
  const receipt = { ...original, plan: plan.id, definition: digest(suite), source: plan.source, aggregation }
  fs.writeFileSync(path.join(target, 'receipt.json'), JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 })
  return receipt
}

/** Every consumer re-reads the original plan, group terminal, receipt and report bytes. */
function validateAggregatedSuite(root, directory, plan, suite, receipt) {
  const binding = receipt.aggregation
  if (!['final', 'release'].includes(plan.profile) || plan.execution !== 'local' || binding.schema !== 1)
    throw new Error('专项汇总只用于本地固定最终计划。')
  const source = resultsDirectory(root, binding.directory)
  if (source === directory) throw new Error('最终汇总不能引用自身。')
  const originalPlan = read(path.join(source, 'ci-plan.json'))
  const original = read(path.join(source, suite.name, 'receipt.json'))
  const originalSuite = originalPlan.suites.find(item => item.name === suite.name)
  if (!originalSuite) throw new Error('来源缺少完整专项。')
  const group = read(suiteGroupFile(root, source, originalPlan, originalSuite))
  if (original.aggregation || digest(originalPlan) !== binding.planHash || digest(original) !== binding.receiptHash ||
      digest(group) !== binding.groupHash || original.platform !== process.platform ||
      original.node !== process.version || original.measurementHost !== measurementHost())
    throw new Error('最终汇总原件或执行平台已变化。')
  const checked = validateSuiteEvidence(root, source, originalPlan, originalSuite, { reuse: true })
  const { aggregation, ...actual } = receipt
  const expected = { ...original, plan: plan.id, definition: digest(suite), source: plan.source }
  if (!isDeepStrictEqual(actual, expected)) throw new Error('最终汇总改变了原专项范围、时间或报告。')
  for (const report of original.reports)
    if (!plainFile(path.join(source, suite.name, report.path)).equals(plainFile(path.join(directory, suite.name, report.path))))
      throw new Error('最终汇总报告与原件不一致。')
  return checked
}

/** Publish a fixed final plan only after every required complete suite is available.
 * This performs validation/copying only; it cannot launch tests or relabel partial UI successes.
 */
export function assembleFinalResult(root, directory, inputs, profile = 'final') {
  if (!['final', 'release'].includes(profile)) throw new Error('汇总范围无效。')
  if (process.env.GITHUB_ACTIONS === 'true' || process.platform !== 'darwin')
    throw new Error('最终汇总只能在原 macOS 本机执行。')
  resultsDirectory(root, directory)
  if (fs.readdirSync(directory).length) throw new Error('最终汇总目录必须为空，不能覆盖旧结果。')
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 32 || new Set(inputs).size !== inputs.length)
    throw new Error('最终汇总需要 1–32 份不重复的完整专项来源。')
  const plan = createPlan(root, profile, { execution: 'local' })
  const sources = inputs.map(input => resultsDirectory(root, input))
  const selected = []
  // Preflight the entire set before copying: missing or invalid inputs leave no apparent final success.
  for (const suite of plan.suites) {
    const matches = sources.filter(source => {
      const original = read(path.join(source, 'ci-plan.json'))
      return original.suites.some(item => item.name === suite.name)
    })
    if (matches.length !== 1) throw new Error('最终汇总要求唯一完整专项来源：' + suite.name)
    const source = matches[0], originalPlan = read(path.join(source, 'ci-plan.json'))
    const originalSuite = originalPlan.suites.find(item => item.name === suite.name)
    validateSuiteEvidence(root, source, originalPlan, originalSuite, { reuse: true })
    selected.push({ suite, source, originalPlan })
  }
  for (const { suite, source, originalPlan } of selected) copySuiteReference(root, directory, plan, suite, source, originalPlan)
  for (const runner of new Set(plan.suites.map(executionGroup)))
    fs.writeFileSync(path.join(directory, `group-${runner}.json`), JSON.stringify({ schema: 1, plan: plan.id,
      status: 'passed', kind: 'validated-complete-suite-aggregation', completedAt: Date.now() }), { flag: 'wx', mode: 0o600 })
  fs.writeFileSync(path.join(directory, 'ci-plan.json'), JSON.stringify(plan, null, 2), { flag: 'wx', mode: 0o600 })
  return reconcile(root, directory)
}

/** 计划与实际逐项对账；未知/缺失/失败/取消/旧版本/篡改报告均不通过，不覆盖原失败回执。 */
export function reconcile(root, directory, jobsStatus, planStatus, { reuse = false, localEvidenceStatus, readEnvironment, releaseCheck = maintenanceReadiness } = {}) {
  // Historical local reports cannot import archives from unrelated remote attempts.
  if (reuse && fs.existsSync(path.join(directory, 'archives'))) throw new Error('历史本地证据不能导入远端归档。')
  if (!reuse) mergeArchives(root, directory)
  const plan = (reuse ? assertMeasuredPlan : assertPlan)(root, read(path.join(directory, 'ci-plan.json')))
  const rows = []
  const allowed = new Set(plan.suites.map((s) => s.name))
  for (const name of fs.readdirSync(directory)) {
    if (
      fs.lstatSync(path.join(directory, name)).isDirectory() &&
      name !== 'archives' &&
      !allowed.has(name)
    )
      throw new Error('出现计划外套件：' + name)
  }
  let localReadiness, releaseError, commonRepairs
  if (plan.profile === 'release') {
    try { ({ readiness: localReadiness, commonRepairs } = releaseCheck(root, directory, plan, { environment: readEnvironment })) }
    catch (error) { releaseError = errorMessage(error) }
  }
  for (const suite of plan.suites) {
    const row = { suite: suite.name, status: 'not-executed' }
    try {
      if (plan.profile === 'release' && !remoteSuite(suite)) {
        if (releaseError) throw new Error(releaseError)
        if (!localReadiness?.suites.some(item => item.suite === suite.name && item.status === 'passed'))
          throw new Error('维护发布缺少本地专项：' + suite.name)
      } else validateSuiteEvidence(root, directory, plan, suite, { reuse })
      row.status = 'passed'
    } catch (e) {
      row.status = e.code === 'ENOENT' ? 'not-executed' : 'failed'
      row.reason = errorMessage(e)
    }
    rows.push(row)
  }
  const result = {
    schema: 1,
    plan: plan.id,
    profile: plan.profile,
    execution:plan.execution,
    scope:plan.execution==='remote'?'common-checks':'selected-local-checks',
    localRequired:(plan.localRequired??[]).map(s=>({suite:s.name,status:'not-verified-here'})),
    source: plan.source,
    ...(commonRepairs?.length ? { commonRepairs } : {}),
    ...(releaseError ? { error: releaseError } : {}),
    status:
      !releaseError && rows.every((r) => r.status === 'passed') &&
      (localEvidenceStatus === undefined || localEvidenceStatus === 'success') &&
      (jobsStatus === undefined || jobsStatus === 'success') &&
      (planStatus === undefined || planStatus === 'success')
        ? 'passed'
        : 'incomplete',
    jobsStatus: jobsStatus ?? 'local',
    localEvidenceStatus,
    planStatus: planStatus ?? 'local',
    releaseReady: false,
    completeCandidate: false,
    suites: rows
  }
  result.releaseReady = plan.profile === 'release' && result.status === 'passed'
  result.completeCandidate = plan.profile === 'final' && result.status === 'passed'
  // Revalidation must not mutate the historical result or relabel its source commit.
  if (!reuse) {
    writeJson(path.join(directory, 'ci-result.json'), result)
    fs.writeFileSync(
    path.join(directory, 'ci-result.md'),
    `CI ${plan.profile}: ${result.status}\n执行位置：${plan.execution}；完整候选：${result.completeCandidate}\n\n` +
      rows.map((r) => `- ${r.suite}: ${r.status}${r.reason ? ' — ' + r.reason : ''}`).join('\n') +
      '\n' + (result.localRequired.length?'本地专项（本运行未验证）：'+result.localRequired.map(x=>x.suite).join(', ')+'\n':''),
    { mode: 0o600 }
  )
  }
  return result
}

/** 各 attempt 独立归档；重跑失败组不会覆盖旧现场，计划组可以来自不同合法 attempt。 */
export function archiveGroup(root, directory, group, attempt) {
  if (!['linux', 'macos', 'audit'].includes(group) || !/^[1-9]\d*$/.test(String(attempt)))
    throw new Error('归档组或 attempt 无效。')
  const base = path.join(root, '.local/ios/tmp/ai-agent/ios-ci-archives')
  if (!fs.existsSync(base)) resultsDirectory(root, base, true)
  else resultsDirectory(root, base)
  const dest = path.join(base, `${group}-${attempt}`)
  fs.mkdirSync(dest, { mode: 0o700 })
  fs.writeFileSync(
    path.join(dest, 'attempt.json'),
    JSON.stringify({ schema: 1, group, attempt: Number(attempt) }),
    { flag: 'wx', mode: 0o600 }
  )
  if (fs.existsSync(directory))
    fs.cpSync(directory, dest, { recursive: true, errorOnExist: true, force: false })
  return base
}

/** 只选择每组最新 attempt，缺失/失败的最新组不能回退旧绿色；原始归档始终保留。 */
export function mergeArchives(root, directory) {
  const archives = path.join(directory, 'archives')
  if (!fs.existsSync(archives)) return
  if (fs.realpathSync(archives) !== archives) throw new Error('归档目录不能经链接。')
  const plan = assertPlan(root, read(path.join(directory, 'ci-plan.json'))),
    latest = new Map()
  for (const name of fs.readdirSync(archives)) {
    const match = /^(linux|macos|audit)-([1-9]\d*)$/.exec(name)
    if (!match) throw new Error('未知归档目录：' + name)
    const dir = path.join(archives, name),
      meta = read(path.join(dir, 'attempt.json'))
    if (
      fs.realpathSync(dir) !== dir ||
      meta.group !== match[1] ||
      meta.attempt !== Number(match[2])
    )
      throw new Error('归档 attempt 不符。')
    if (!latest.has(meta.group) || meta.attempt > latest.get(meta.group).attempt)
      latest.set(meta.group, { ...meta, dir })
  }
  const selection = {}
  for (const group of new Set(plan.suites.map(executionGroup))) {
    const selected = latest.get(group)
    if (!selected) throw new Error('缺少执行组归档：' + group)
    const archivedPlan = read(path.join(selected.dir, 'ci-plan.json'))
    if (JSON.stringify(archivedPlan) !== JSON.stringify(plan))
      throw new Error('最新归档不是当前计划。')
    selection[group] = { attempt: selected.attempt, hash: contentHash(selected.dir, ['.']) }
  }
  const merged = path.join(directory, 'merged.json')
  if (fs.existsSync(merged)) {
    if (JSON.stringify(read(merged)) !== JSON.stringify(selection))
      throw new Error('归档变化，须使用新的对账目录，不能覆盖旧结论。')
    return
  }
  for (const [group, selected] of latest) {
    const names = plan.suites.filter((s) => executionGroup(s) === group).map((s) => s.name)
    if (!names.length) throw new Error('出现计划外执行组。')
    for (const name of fs.readdirSync(selected.dir)) {
      const source = path.join(selected.dir, name)
      if (fs.lstatSync(source).isDirectory() && !names.includes(name))
        throw new Error('归档含计划外套件。')
    }
    for (const name of [...names, `group-${group}.json`]) {
      const source = path.join(selected.dir, name),
        dest = path.join(directory, name)
      if (fs.existsSync(dest)) throw new Error('拒绝覆盖已有执行记录：' + name)
      if (fs.existsSync(source))
        fs.cpSync(source, dest, { recursive: true, errorOnExist: true, force: false })
    }
  }
  writeJson(merged, selection)
}

/** Binding an existing run never creates execution evidence or advances its original time. */
export function assertFullRegistrationBinding(result, prerequisite, recorded, later = []) {
  if (!['ios-smoke', 'ios-touch'].includes(result?.mode) || result.status !== 'passed' || result.cancelled || result.failure ||
      !Number.isSafeInteger(result.startedAt) || !Number.isSafeInteger(result.finishedAt) ||
      result.startedAt <= 0 || result.finishedAt <= result.startedAt || result.finishedAt > Date.now() ||
      !/^[a-f0-9]{64}$/.test(result.inputHash ?? '') ||
      prerequisite?.status !== 'passed' || prerequisite.inputHash !== result.inputHash ||
      prerequisite.commonChecks?.input !== result.inputHash ||
      !result.commonReuse?.sourceResult || digest(prerequisite) !== digest(JSON.parse(result.commonReuse.sourceResult)) ||
      digest(recorded) !== digest(result))
    throw new Error('完整原生登记缺少同输入前置、实际成功或权威原件。')
  if (!Array.isArray(later) || later.some(row => row?.mode === result.mode &&
      (!Number.isSafeInteger(row.startedAt) || row.startedAt <= 0 ||
        !['running', 'failed', 'passed'].includes(row.status))))
    throw new Error('完整原生权威登记损坏，不能忽略后续状态。')
  if (later.some(row => row.mode === result.mode && row.startedAt > result.startedAt &&
      (row.status !== 'passed' || row.cancelled || row.failure)))
    throw new Error('完整原生登记不能覆盖后续失败、取消或未完成。')
}

/** Every consumer rechecks the standard command's originals, cleanup and source-plan binding. */
function validateRegisteredFull(root, receipt, result) {
  const registration = receipt.registration
  if (registration?.schema !== 1 ||
      !/^\.local\/ios\/tmp\/ai-agent\/ios-full-[A-Za-z0-9]+$/.test(registration.run ?? '') ||
      !/^\.local\/ios\/tmp\/ai-agent\/ios-ci-[A-Za-z0-9-]+$/.test(registration.reference ?? ''))
    throw new Error('完整原生登记归属无效。')
  const source = path.join(root, registration.run)
  const original = read(path.join(source, 'result.json'))
  const reference = resultsDirectory(root, registration.reference)
  const plan = read(path.join(reference, 'ci-plan.json'))
  const preconditionSuite = registration.preconditionSuite ?? receipt.suite
  const suite = plan.suites.find(item => item.name === preconditionSuite)
  // This is provenance of an ALREADY completed full run, not a claim that its
  // old common checks cover today's tool changes. The outer full-suite check
  // proves current business compatibility; final still requires current common.
  const { id, ...originalPlan } = plan
  if (id !== digest(originalPlan)) throw new Error('原完整前置计划摘要不符。')
  if (plan.measurementInput !== measurementInputs(root)) withMeasuredPlanSource(root,plan,() => true)
  const prior = read(path.join(reference, preconditionSuite, 'receipt.json'))
  const directTouch = registration.preconditionSuite === 'app-common' && result.mode === 'ios-touch' && receipt.suite === 'touch'
  const precondition = prior.reports?.find(item => item.primary && item.role === (directTouch ? 'primary' : 'precondition'))
  if (!suite || !(directTouch ? suite.kind === 'engineering' && suite.mode === 'common' : suite.kind === 'full' && suite.mode === 'ios-smoke') ||
      prior.plan !== plan.id || prior.definition !== digest(suite) ||
      !isDeepStrictEqual(prior.source, plan.source) || !isDeepStrictEqual(receipt.source, plan.source) ||
      prior.measurementHost !== measurementHost() || receipt.measurementHost !== prior.measurementHost ||
      prior.platform !== process.platform || prior.node !== process.version || !precondition ||
      digest(plan) !== registration.referencePlanHash || digest(original) !== registration.resultHash ||
      digest(result) !== registration.resultHash || receipt.startedAt !== original.startedAt ||
      receipt.completedAt !== original.finishedAt)
    throw new Error('完整原生登记的来源、宿主或执行时间不符。')
  if (typeof precondition.path !== 'string' || path.isAbsolute(precondition.path) || precondition.path.split('/').includes('..'))
    throw new Error('完整原生前置路径越界。')
  if (directTouch) validateSuiteEvidence(root, reference, plan, suite, { reuse: false })
  const prerequisiteBytes = plainFile(path.join(reference, preconditionSuite, precondition.path))
  if (digest(prerequisiteBytes) !== precondition.hash) throw new Error('完整原生前置原件已变化。')
  const prerequisite = JSON.parse(prerequisiteBytes)
  const state = read(path.join(root, '.local/ios/tmp/ai-agent/ios-verification-state.json'))
  if (!Array.isArray(state.history)) throw new Error('完整原生权威登记缺失。')
  assertFullRegistrationBinding(original, prerequisite,
    state.history.find(item => item.run === source), state.history)
  // Also validates the invocation terminal and cleanup. Native stages are checked below
  // by the same validateReports/assertModePhases path as a CI-launched full suite.
  readOriginalFullCommon(root,source,original.inputHash,{kind:'git',revision:plan.source.commit})
}

/** Register a completed standard native/touch command against its measured CI precondition.
 * The new record is an aggregation, not a rerun; reference plans and raw reports stay immutable.
 */
export function registerFullResult(root, directory, referenceInput, proofInput) {
  if (process.env.GITHUB_ACTIONS === 'true' || process.platform !== 'darwin')
    throw new Error('完整原生结果只能在原 macOS 本机登记。')
  resultsDirectory(root, directory)
  const reference = resultsDirectory(root, referenceInput)
  const oldPlan = read(path.join(reference, 'ci-plan.json'))
  const proof = path.resolve(root, proofInput)
  if (/^\.local\/ios\/tmp\/ai-agent\/ios-debug-[A-Za-z0-9]+\/run-[A-Za-z0-9]+$/.test(path.relative(root, proof)))
    return registerUiResult(root, directory, oldPlan, proof)
  if (!/^\.local\/ios\/tmp\/ai-agent\/ios-full-[A-Za-z0-9]+$/.test(path.relative(root, proof)))
    throw new Error('完整原生原件不属于本项目。')
  const result = read(path.join(proof, 'result.json'))
  const directTouch = result.mode === 'ios-touch'
  const preconditionSuite = directTouch ? 'app-common' : 'native-sqlite'
  const precondition = oldPlan.suites.find(item => item.name === preconditionSuite)
  if (!precondition || (directTouch ? precondition.kind !== 'engineering' || precondition.mode !== 'common' :
    precondition.kind !== 'full' || precondition.mode !== 'ios-smoke')) throw new Error('参考计划缺少完整原生套件或触摸公共前置。')
  assertMeasuredPlan(root, oldPlan, preconditionSuite)
  if (directTouch && result.inputHash !== inputHash(root)) throw new Error('完整触摸原执行输入已失效。')
  const suite = directTouch ? createPlan(root, 'touch').suites[0] : precondition
  const { id, ...body } = oldPlan
  const planBody = { ...body, profile: suite.name, suites: [suite],
    measurementScopes: { [suite.name]: directTouch ? suiteMeasurement(root, suite) : oldPlan.measurementScopes[suite.name] } }
  const plan = { ...planBody, id: digest(planBody) }
  const receipt = { schema: 1, plan: plan.id, suite: suite.name, definition: digest(suite),
    source: plan.source, platform: process.platform, node: process.version, measurementHost: measurementHost(),
    status: 'passed', exit: 0, startedAt: result.startedAt, completedAt: result.finishedAt,
    registration: { schema: 1, run: path.relative(root, proof), reference: path.relative(root, reference),
      ...(directTouch ? { preconditionSuite } : {}),
      resultHash: digest(result), referencePlanHash: digest(oldPlan) }, reports: [] }
  validateRegisteredFull(root, receipt, result)
  const dest = path.join(directory, suite.name)
  fs.mkdirSync(dest, { mode: 0o700 })
  receipt.reports.push(...collectEvidence(root, dest, path.resolve(root, result.commonReuse.run), 'precondition'))
  receipt.reports.push(...collectEvidence(root, dest, proof, 'primary'))
  validateReports(root, dest, suite, receipt, plan)
  // Publish only after all raw reports and original terminals have passed validation.
  fs.writeFileSync(path.join(directory, 'ci-plan.json'), JSON.stringify(plan, null, 2), { flag: 'wx', mode: 0o600 })
  fs.writeFileSync(path.join(dest, 'receipt.json'), JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 })
  fs.writeFileSync(path.join(directory, 'group-macos.json'), JSON.stringify({ schema: 1, plan: plan.id,
    status: 'passed', kind: 'registered-standard-result', startedAt: result.startedAt,
    completedAt: result.finishedAt, registeredAt: Date.now() }), { flag: 'wx', mode: 0o600 })
  return plan
}

/** Only a complete registered UI selection can be adopted; partial unions cannot
 * acquire suite status. Original seals, ownership, terminals and times remain authoritative.
 */
export function assertRegisteredUiTarget(suite, result, startedAt) {
  if (!['ui', 'native'].includes(suite?.kind) || result.scope !== 'partial' || result.status !== 'passed' ||
      result.cancelled || result.failure || !Number.isSafeInteger(startedAt) ||
      !Number.isSafeInteger(result.completedAt) || result.completedAt < startedAt)
    throw new Error('UI 登记要求完整成功且已结束的原始场景。')
  const kind = suite.case ? 'case' : 'scenario', target = suite.case ?? suite.scenario
  if (result.requested?.kind !== kind || result.requested.name !== target ||
      !isDeepStrictEqual(result.executedCases, selection('--' + kind, target, []).cases))
    throw new Error('UI 登记不能拼接或替换实际用例。')
}

function registerUiResult(root, directory, plan, proof) {
  if (plan.suites.length !== 1 || !['ui', 'native'].includes(plan.suites[0].kind))
    throw new Error('UI 登记参考计划必须只含一个 UI 套件。')
  const suite = plan.suites[0]
  assertPlan(root, plan)
  const result = validateLocalPartial(root, proof)
  const startedAt = read(path.join(root, '.local/ios/tmp/ai-agent/ios-verification-state.json'))
    .localAttempts[path.relative(root, proof)].measurement.startedAt
  assertRegisteredUiTarget(suite, result, startedAt)
  const receipt = { schema: 1, plan: plan.id, suite: suite.name, definition: digest(suite),
    source: plan.source, platform: process.platform, node: process.version, measurementHost: measurementHost(),
    status: 'passed', exit: 0, startedAt, completedAt: result.completedAt,
    registration: { schema: 1, kind: 'ui-original', run: path.relative(root, proof), resultHash: digest(result) }, reports: [] }
  const dest = path.join(directory, suite.name)
  fs.mkdirSync(dest, { mode: 0o700 })
  receipt.reports.push(...collectEvidence(root, dest, proof, 'primary'))
  validateReports(root, dest, suite, receipt, plan)
  // Never replace measurement times with registration time: later negatives must still win.
  fs.writeFileSync(path.join(directory, 'ci-plan.json'), JSON.stringify(plan, null, 2), { flag: 'wx', mode: 0o600 })
  fs.writeFileSync(path.join(dest, 'receipt.json'), JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 })
  fs.writeFileSync(path.join(directory, 'group-macos.json'), JSON.stringify({ schema: 1, plan: plan.id,
    status: 'passed', kind: 'registered-standard-result', startedAt,
    completedAt: result.completedAt, registeredAt: Date.now() }), { flag: 'wx', mode: 0o600 })
  return plan
}
