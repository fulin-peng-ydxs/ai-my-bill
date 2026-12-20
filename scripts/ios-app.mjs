import { executionTimeout, classifyFailure, timeoutSummary } from './lib/ios-execution-policy.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { constants, release, totalmem, freemem } from 'node:os'
import {
  APP_ID,
  RUNTIME,
  DEVICE_TYPE,
  capacityScenarios,
  nativeCases,
  uiCases,
  uiScenarios,
  keyboardReadyScenario,
  incomeNoteScenario,
  incomeNoteAfterSaveScenario,
  recoveryScenarios,
  selection,
  readSession,
  needsSimulatorRecovery,
  assertDevice,
  hashPaths,
  sourceHash
} from './lib/ios-debug.mjs'
import {
  readState,
  verificationHash,
  inputHash,
  requireEvidenceSet,
  beginFull,
  finishFull,
  observeFull,
  startPhase,
  finishPhases,
  recordLocal,
  failureDetails,
  readVitest,
  caseKey,
  budgets,
  totalBudgetFor,
  createDeadline,
  writeJson,
  needsPhaseRepair,
  selectedCoverage
} from './lib/ios-verification.mjs'
import { readTouchResume } from './lib/ios-touch-checkpoints.mjs'

import { compilerInput, registerCompilerAttempt } from './lib/ios-compiler-proofs.mjs'
import { checkNames, checkDefinition } from './lib/ios-checks.mjs'
import { captureCommonChecks, restoreCommonChecks, hasCommonCheckStages, registerEngineering } from './lib/ios-common-checks.mjs'
import { completeInvocation } from './lib/ios-evidence-terminal.mjs'
import { spawnManaged, finishCleanup } from './lib/ios-processes.mjs'
import { errorMessage } from './lib/ios-errors.mjs'
import { partialMeasurement, finishPartialMeasurement, registerPartial } from './lib/ios-local-partials.mjs'
import { resolveSimctl } from './lib/ios-simctl.mjs'
import { assertBootStatus } from './lib/ios-boot-proof.mjs'
import { registerArtifact, registerResultBundles, leaseArtifact, leaseArtifactInputs, closeArtifactSession, finishArtifact, releaseArtifact, compactReports, maintainArtifacts, assertArtifactSpace, planArtifactCleanup } from './lib/ios-artifacts.mjs'
import { historicalArtifactInventory, initializeHistoricalArtifacts } from './lib/ios-artifact-initialization.mjs'
import { cachedLayer, layerInputs, assetOutputs, installationMatches,
  inspectInstallation, recordInstallation, forgetInstallation } from './lib/ios-cache.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temporary = path.join(root, '.local/ios/tmp/ai-agent')
const scenarios = JSON.parse(fs.readFileSync(path.join(root, 'app/native-tests/scenarios.json'), 'utf8'))
let activeCleanup
let phaseObserver
let deadline
let invocation
let engineering
let compilerCheck
const artifactIds = []
const artifactLeases = []
const artifactRuns = []
const observedRuns = new Set()
let artifactInput
const retentionEnabled = fs.existsSync(path.join(root, 'config/ios-artifacts.json')) && process.env.GITHUB_ACTIONS !== 'true'
function ownedTemporary(parent, prefix, kind = 'log') {
  const directory = fs.mkdtempSync(path.join(parent, prefix))
  if (kind === 'log') observedRuns.add(path.relative(root, directory))
  if (retentionEnabled) {
    const relative = path.relative(root, directory)
    // Capture once before execution, outside immutable reports. Unknown input remains protected.
    if (kind === 'log' && !artifactInput) {
      try { artifactInput = inputHash(root) } catch { /* Minimal diagnostic fixtures may lack inputs. */ }
    }
    artifactIds.push(registerArtifact(root, relative, { kind, ...(kind === 'log' ? { input: artifactInput } : {}) }))
    if (kind === 'log') artifactRuns.push(relative)
  }
  return directory
}
let interrupted
let terminationGraceMs = 10_000
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    interrupted = signal
    activeCleanup?.stop(signal)
  })

let simctlExecution

async function command(
  program,
  args,
  {
    log,
    timeout = Infinity,
    accept = [0],
    input,
    inherit = false,
    cwd = root,
    env = process.env,
    observer = phaseObserver,
    onStarted
  } = {}
) {
  if (interrupted) throw Object.assign(new Error(`已取消：${interrupted}`), {code:'IOS_CANCELLED'})
  const simctlArgs=program==='xcrun' && args[0]==='simctl' ? args.slice(1) : undefined
  if(simctlArgs && simctlExecution) {
    program=simctlExecution.program
    args=[...simctlExecution.prefix,...simctlArgs]
  }
  const remaining = deadline?.remaining() ?? Infinity
  const commandBudget = Math.min(timeout, remaining)
  const output = log ? fs.openSync(log, 'wx', 0o600) : undefined
  let text = ''
  let timedOut = false
  let inputError
  let timer
  let watching
  let observationError
  let child, cleanup, primaryError, serviceHandoff = false
  const stop = (error) => {
    if (observationError) return
    observationError = error
    cleanup?.stop()
  }
  try {
    const status = await new Promise((resolve, reject) => {
      const managed = spawnManaged(program, args, {
        cwd,
        env,
        detached: true,
        stdio: [
          input === undefined ? 'ignore' : 'pipe',
          inherit ? 'inherit' : (output ?? 'pipe'),
          inherit ? 'inherit' : (output ?? 'pipe')
        ]
      }, { root, graceMs: terminationGraceMs })
      child = managed.child
      cleanup = managed.cleanup
      activeCleanup = cleanup
      if (input !== undefined) {
        child.stdin.on('error', (error) => {
          inputError = error
        })
        child.stdin.end(input)
      }
      if (!log && !inherit)
        for (const stream of [child.stdout, child.stderr])
          stream.on('data', (data) => {
            text += data.toString()
            if (text.length > 1_048_576) {
              timedOut = true
              cleanup.stop('SIGKILL')
            }
          })
      if (Number.isFinite(commandBudget)) timer = setTimeout(() => {
        timedOut = true
        stop(
          executionTimeout(
            `${program} 超过明确系统操作期限，停止该操作并保留未完成结果。`
          )
        )
      }, commandBudget)
      if (observer)
        watching = setInterval(() => {
          try {
            deadline?.remaining()
            observer.poll()
          } catch (error) {
            stop(error)
          }
        }, 100)
      child.once('error', reject)
      child.once('close', (code, signal) => resolve(code ?? 128 + (constants.signals[signal] ?? 0)))
      if (child.pid) {
        if(invocation) {
          invocation.command={program,pid:child.pid,startedAt:Date.now(),status:'running'}
          writeJson(path.join(invocation.run,'result.json'),{...invocation,deadline:deadline.snapshot()})
        }
        onStarted?.(child.pid,program)
      }
    })
    if(invocation?.command?.pid===child.pid) {
      invocation.command.status='exited'
      invocation.command.exit=status
      invocation.command.completedAt=Date.now()
    }
    deadline?.remaining()
    if (observer && !observationError) {
      try {
        observer.poll()
      } catch (error) {
        observationError = error
      }
    }
    if (observationError) throw observationError
    if (interrupted) throw Object.assign(new Error(`已取消：${interrupted}`), {code:'IOS_CANCELLED'})
    // common/touch 可以在已完成门禁后正常提前 exit；仅此类成功退出允许输入端 EPIPE。
    if (interrupted || timedOut || (inputError && inputError.code !== 'EPIPE') || !accept.includes(status)) {
      throw new Error(
        `${program} 未通过（exit=${status}${timedOut ? ', timeout/output-limit' : ''}）${log ? `，日志：${log}` : `：${text.trim()}`}`
      )
    }
    // 设备服务/App 由对应 UUID 的 shutdown/terminate 管理，不能在成功请求返回后杀掉其组。
    serviceHandoff = status === 0 && simctlArgs &&
      (['boot','launch'].includes(simctlArgs[0]) ||
        (simctlArgs[0] === 'bootstatus' && simctlArgs.length === 3 && simctlArgs[2] === '-b'))
    return { status, text }
  } catch (error) {
    primaryError = error
    cleanup?.stop('SIGKILL')
    throw error
  } finally {
    clearTimeout(timer)
    clearInterval(watching)
    try {
      finishCleanup(cleanup, primaryError, { handoff: serviceHandoff })
    } finally {
      if (activeCleanup === cleanup) activeCleanup = undefined
      if (output !== undefined) fs.closeSync(output)
    }
  }
}
const simctl = (...args) => command('xcrun', ['simctl', ...args])
const writeContext = (session) =>
  fs.writeFileSync(session.file, JSON.stringify(session.context), { mode: 0o600 })
const inventory = async () => JSON.parse((await simctl('list', 'devices', '--json')).text)
async function closeDebugSession(directory) {
  const session = readSession(temporary, directory, true)
  if (session.context.state !== 'closed') {
    const devices = await inventory()
    const exists = Object.values(devices.devices).flat().some(d => d.udid === session.context.simulatorId)
    if (exists) {
      const device = assertDevice(session.context, devices)
      if (!['Shutdown', 'Booted'].includes(device.state)) await simctl('shutdown', device.udid)
      await simctl('delete', device.udid)
    }
    session.context.state = 'closed'
    delete session.context.scenario
    writeContext(session)
  }
  fs.rmSync(path.join(session.directory, 'DerivedData'), { recursive: true, force: true })
  forgetInstallation(session)
  if (retentionEnabled) closeArtifactSession(root, path.relative(root, directory))
}
async function selectDeveloperTools() {
  if (
    process.platform === 'darwin' &&
    !process.env.DEVELOPER_DIR &&
    (await command('xcode-select', ['-p'])).text.trim() === '/Library/Developer/CommandLineTools' &&
    fs.existsSync('/Applications/Xcode.app')
  )
    process.env.DEVELOPER_DIR = '/Applications/Xcode.app/Contents/Developer'
}
async function nativeToolchain() {
  await selectDeveloperTools()
  const sdk = (await command('xcrun', ['--sdk', 'iphoneos', '--show-sdk-version'])).text.trim()
  if (!/^27\./.test(sdk)) throw new Error('需要 Xcode / iOS 27 SDK。')
  simctlExecution=await resolveSimctl(command)
  const runtimes = JSON.parse((await command('xcrun', ['simctl', 'list', 'runtimes', '--json'])).text)
  const runtime = runtimes.runtimes.find((r) => r.identifier === RUNTIME && r.isAvailable)
  if (!runtime) throw new Error('需要可用的 iOS 27.0 simulator runtime。')
  return JSON.stringify({
    sdk,
    xcode: (await command('xcodebuild', ['-version'])).text,
    node: process.version,
    arch: process.arch,
    host: release(),
    runtime: runtime.buildversion
  })
}

async function tracked(run, stage, coverage, program, args, options = {}) {
  startPhase(run, { stage, coverage, log: options.log, report: options.report, scenario: options.scenario,
    testCaseMs: options.testCaseMs })
  return command(program, args, { ...options, timeout: options.timeout ?? budgets[stage] ?? Infinity })
}

async function runCheck(args) {
  const options = {}
  for (let i = 2; i < args.length; i += 2) {
    if (
      !['--check', '--file', '--name', '--target', '--scheme', '--configuration', '--script-files'].includes(args[i]) ||
      !args[i + 1] ||
      Object.hasOwn(options, args[i])
    )
      throw new Error('debug check 参数无效。')
    options[args[i]] = args[i + 1]
  }
  const run = ownedTemporary(temporary, 'ios-check-')
  const name = options['--check']
  const checkOptions = Object.fromEntries(
    Object.entries(options)
      .filter(([k]) => k !== '--check')
      .map(([k, v]) => [k.slice(2), v])
  )
  let selected
  try {
    selected = checkDefinition(root, run, name, checkOptions)
  } catch (error) {
    fs.rmdirSync(run)
    throw error
  }
  const inputs = inputHash(root)
  const compilerKey = compilerInput(root,name,checkOptions)
  if (invocation) invocation.check = {run:path.relative(root,run),name,inputHash:inputs,
    ...(compilerKey ? {compilerInput:compilerKey} : {})}
  let environment
  const result = {
    scope: 'partial',
    check: name,
    compilerInput: compilerKey,
    status: 'failed',
    inputHash: inputs,
    options: checkOptions,
    invocation: invocation && path.relative(root, path.join(invocation.run, 'result.json')),
    ownerPid: invocation?.ownerPid,
    coverage: selected.coverage,
    startedAt: Date.now()
  }
  if (result.compilerInput) {
    compilerCheck = {run,result}
    registerCompilerAttempt(root,run,result)
  }
  phaseObserver = observeFull({ run, root, evidenceRoot: temporary })
  try {
    if (selected.native) {
      startPhase(run, { stage: 'build', coverage: selected.coverage, log: selected.log })
      environment = await nativeToolchain()
      result.environment = environment
    }
    if (invocation) invocation.phase = 'execution'
    await tracked(run, selected.stage, selected.coverage, selected.program, selected.args, selected)
    result.command = { program: path.basename(selected.program), args: selected.args, exit: 0 }
    if (name === 'app-tests') {
      const parsed = readVitest(selected.report, root)
      if (!parsed.passed.length || parsed.failed.length)
        throw new Error('局部 Vitest 未命中或未通过实际目标。')
      result.coverage = [
        ...parsed.passed,
        ...(options['--file'] || options['--name'] ? [] : ['check/app-tests'])
      ]
    }
    if (result.compilerInput ? compilerInput(root,name,checkOptions) !== result.compilerInput : inputHash(root) !== inputs)
      throw new Error('局部执行期间相关输入变化，不能作为当前版本证据。')
    deadline?.remaining()
    result.status = 'passed'
  } catch (error) {
    result.error = errorMessage(error)
    result.failureCategory = classifyFailure(error)
    result.cancelled = Boolean(interrupted)
    result.failure = failureDetails({ run, root })
    if (name === 'app-tests') {
      const parsed = readVitest(selected.report, root)
      // 未命中与纯取消是执行缺口，不伪装成新出现的业务失败来解锁完整重跑。
      if (!parsed.failed.length) result.failure.observed = false
      else { error.code ??= 'IOS_FUNCTIONAL_FAILED'; result.failureCategory = classifyFailure(error) }
    }
    throw error
  } finally {
    result.timings = finishPhases(run, result.status === 'passed' ? undefined : new Error(result.error))
    result.completedAt = Date.now()
    phaseObserver = undefined
    writeJson(path.join(run, 'result.json'), result)
    recordLocal(root, run, result)
    console.log(`局部检查证据：${run}`)
    if (result.status === 'passed') console.log(`EVIDENCE=${run}`)
  }
}

async function launchApp(id, run, prefix, log) {
  const streams = ['stdout','stderr'].map(name => path.join(run, prefix + '-' + name + '.log'))
  for (const file of streams) fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
  return command('xcrun', ['simctl', 'launch', '--stdout=' + streams[0], '--stderr=' + streams[1], id, APP_ID], { log })
}

async function stopApp(id, log) {
  // 不等待模拟器辅助进程继承的输出管道关闭；直接落文件，仍以 simctl 退出码确认终止。
  const { status } = await command('xcrun', ['simctl', 'terminate', id, APP_ID], { accept: [0, 3], log })
  const text = fs.readFileSync(log, 'utf8')
  if (status === 3 && !text.includes('found nothing to terminate'))
    throw new Error('结束本轮 App 失败，拒绝夹具读写。')
}
function needsRepair(key, environment) {
  return needsPhaseRepair(root, key, environment)
}
async function prepareBuild(session, selected, run, toolchain) {
  const derived = path.join(session.directory, 'DerivedData', selected.capacity ? 'Capacity-'+selected.configuration : selected.configuration)
  if (retentionEnabled) {
    const cache = path.relative(root, path.join(session.directory, 'DerivedData'))
    if (!fs.existsSync(path.join(root, cache))) {
      fs.mkdirSync(path.join(root, cache), { recursive: true })
      artifactIds.push(registerArtifact(root, cache, { kind: 'cache' }))
    } else {
      const id = leaseArtifact(root, cache)
      if (id) artifactLeases.push(id)
    }
  }
  const products = path.join(derived, 'Build/Products')
  const fingerprint = sourceHash(root, toolchain)
  const layers = {}
  const use = async (name, outputs, build, force = false) => {
    const receipt = await cachedLayer({ root, directory: session.directory,
      name: name === 'native' ? `native-${selected.scheme}-${selected.configuration}` : name,
      input: () => layerInputs(root, toolchain, selected, layers)[name], outputs, build, force })
    layers[name] = receipt.output
    console.log(`BUILD_LAYER_${receipt.hit ? 'HIT' : 'MISS'} ${name}`)
    return receipt.hit
  }
  const hits = {}
  hits.types = await use('types', [], () => tracked(run, 'build', ['check/app-build'], 'npm',
    ['--prefix', 'app', 'run', 'typecheck'], { log: path.join(run, 'typecheck.log') }))
  hits.assets = await use('assets', assetOutputs, async () => {
    await tracked(run, 'build', ['check/app-build'], 'npm', ['exec', '--', 'vite', 'build'],
      { log: path.join(run, 'assets.log'), cwd: path.join(root, 'app') })
    await tracked(run, 'build', ['check/app-build'], 'node', ['scripts/normalize-capacitor-spm.mjs', '--prepare'],
      { log: path.join(run, 'spm-prepare.log') })
    await tracked(run, 'build', ['check/app-build'], 'npm', ['exec', '--', 'cap', 'sync', 'ios'],
      { log: path.join(run, 'sync.log'), cwd: path.join(root, 'app') })
    await tracked(run, 'build', ['check/app-build'], 'node', ['scripts/normalize-capacitor-spm.mjs'],
      { log: path.join(run, 'normalize.log') })
  })
  // DictionaryTouch 不加载 hosted 探针；只在 App scheme 编译资源需要时准备。
  if (['App','Capacity'].includes(selected.scheme))
    hits.probe = await use('probe', ['app/.native-test/sqlite-probe.js'], () =>
      tracked(run, 'build', ['check/probe-build'], 'npm', ['--prefix', 'app', 'run', 'probe:bundle'],
        { log: path.join(run, 'probe.log') }))
  await tracked(run, 'check', ['check/resources/source'], 'node', ['scripts/verify-ios-resources.mjs'], {
    log: path.join(run, 'resources.log')
  })
  hits.native = await use('native', [path.relative(root, products)], () => tracked(
    run, 'build', [`native-build/${selected.scheme}/${selected.configuration}`], 'xcodebuild', [
      'build-for-testing', '-project', 'app/ios/App/App.xcodeproj', '-scheme', selected.scheme,
      '-configuration', selected.configuration, '-destination',
      `platform=iOS Simulator,id=${session.context.simulatorId}`, '-derivedDataPath', derived,
      '-clonedSourcePackagesDirPath', '.local/ios/SourcePackages', '-disableAutomaticPackageResolution',
      'CODE_SIGNING_ALLOWED=NO', `MYBILL_TEST_CONTEXT_FILE=${session.file}`,
      ...(selected.capacity ? ['MYBILL_APP_ID=com.mybill.offline.capacity','MYBILL_APP_NAME=我的账单容量验收'] : [])
    ], { log: path.join(run, 'build.log'), timeout: budgets.build }
  ), needsRepair(`native-build/${selected.scheme}/${selected.configuration}`, toolchain))
  console.log(hits.native ? 'BUILD_CACHE_HIT：复用已核验原生产物。' : 'BUILD_CACHE_MISS：已构建原生测试。')
  const plans = fs.readdirSync(products).filter(name => name.endsWith('.xctestrun'))
  if (plans.length !== 1) throw new Error('未找到唯一的本轮测试运行清单。')
  if (sourceHash(root, toolchain) !== fingerprint)
    throw new Error('构建期间源码或配置发生变化，拒绝复用或验证混合版本。')
  return { sourceHash: fingerprint, plan: path.join(products, plans[0]),
    cacheHit: hits.native, buildLayers: hits, products }

}

async function runPartial(session, selected, toolchain, requested) {
  const device = assertDevice(session.context, await inventory())
  const needsRecovery = needsSimulatorRecovery(session.directory)
  const run = ownedTemporary(session.directory, 'run-')
  const started = Date.now()
  let result = {
    scope: 'partial',
    requested,
    executedCases: selected.cases,
    configuration: selected.configuration,
    status: 'failed',
    simulatorId: device.udid,
    runId: session.context.runId
  }
  console.log(
    `请求：${requested.kind} ${requested.name}\n实际局部用例：${selected.cases.join(', ')}\n证据：${run}`
  )
  try {
    result.inputHash = inputHash(root)
    result.environment = toolchain
    const measurement = partialMeasurement(root, selected, toolchain, session, invocation)
    if (measurement) {
      registerPartial(root, run, measurement)
      writeJson(path.join(run, 'local-measurement.json'), measurement)
    }
    result.coverage = []
    if (invocation) invocation.phase = 'execution'
    result.verificationHash = verificationHash(root, toolchain)
    phaseObserver = observeFull({ run, root, evidenceRoot: temporary },
      { limits: { ...budgets, testCase: budgets.testCase } })
    if (selected.recoveryPhases) {
      writeJson(path.join(run, 'active.json'), {
        ownerPid: process.pid,
        runId: session.context.runId,
        recoveryPhases: selected.recoveryPhases
      })
      const script = fs.readFileSync(path.join(root, 'scripts/lib/ios-app-full.sh'), 'utf8')
      await command('bash', ['-n'], { input: script })
      await command('bash', ['-s', '--', 'ios-recovery'], {
        input: script,
        log: path.join(run, 'test.log'),
        timeout: Infinity,
        env: {
          ...process.env,
          MYBILL_FULL_SESSION: session.directory,
          MYBILL_COMMON_REUSED: '',
          MYBILL_MACOS_SCRIPTS_REUSED: '',
          MYBILL_FULL_ATTEMPT: run,
          MYBILL_RECOVERY_PHASES: selected.recoveryPhases.join(',')
        }
      })
      const log = fs.readFileSync(path.join(run, 'test.log'), 'utf8')
      for (const p of selected.recoveryPhases)
        if (!log.includes('LEDGER_PROCESS_INTERRUPTION_RECOVERED ' + p))
          throw new Error('成对恢复未完成：' + p)
      if (verificationHash(root, toolchain) !== result.verificationHash)
        throw new Error('恢复期间执行输入变化。')
      result.coverage = [
        ...new Set([
          ...selected.recoveryPhases.map((p) => 'recovery/' + p),
          ...finishPhases(run).flatMap((p) => p.coverage)
        ])
      ]
      deadline?.remaining()
      if (measurement) {
        result.timings = finishPhases(run)
        result.measurementSeal = finishPartialMeasurement(root, run, selected, result)
      }
      result.status = 'passed'
      return
    }
    startPhase(run, { stage: 'boot', coverage: ['native-boot'], log: path.join(run, 'boot.log') })
    // 失败的 UI 自动化会话可能在 launchd 中遗留 runner；只重启本轮设备，保留 UUID 和产物。
    if (needsRecovery && (selected.scheme === 'DictionaryTouch' || selected.cases.some(name => name.startsWith('CapacityColdTests/'))) && device.state !== 'Shutdown') {
      await command('xcrun', ['simctl', 'shutdown', device.udid], {
        log: path.join(run, 'recover-device.log')
      })
      device.state = 'Shutdown'
      result.recoveredDevice = true
    }
    await command('xcrun', ['simctl', 'bootstatus', device.udid, '-b'], { log: path.join(run, 'boot.log') })
    if (selected.scheme === 'Capacity' && selected.capacity) {
      const { runScaleSimulator,readScaleCold } = await import('./lib/ios-scale-run.mjs')
      const scale = await runScaleSimulator({ root,run,session,selected,toolchain,command,tracked,prepareBuild })
      if (interrupted) throw Object.assign(new Error(`已取消：${interrupted}`), {code:'IOS_CANCELLED'})
      if (verificationHash(root, toolchain) !== result.verificationHash) throw new Error('容量执行期间输入变化。')
      // 校验与最终回执消费同一份已结束阶段；不能等 finally 才补 timings。
      const timings = finishPhases(run)
      const candidate = { ...result,...scale,status:'passed',timings,
        coverage:[...selectedCoverage(selected),...timings.flatMap(p => p.coverage)] }
      if (selected.capacityPhase === 'all') {
        const { validateScenario } = await import('./lib/ios-scenario-evidence.mjs')
        validateScenario(root,requested.name,{...candidate,completedAt:Date.now()},
          name => fs.readFileSync(path.join(run,name),'utf8'),name => readScaleCold(path.join(run,name)))
      }
      // 共享对账通过后才发布成功；校验失败保持初始 failed，不留下局部绿色。
      if (interrupted) throw Object.assign(new Error(`已取消：${interrupted}`), {code:'IOS_CANCELLED'})
      deadline?.remaining()
      result = candidate
      console.log('容量局部观测通过；模拟器不计作真机容量验收。')
      return
    }
    const build = await prepareBuild(session, selected, run, toolchain)
    result = { ...result, sourceHash: build.sourceHash, cacheHit: build.cacheHit, buildLayers: build.buildLayers }
    session.context.scenario = selected.scenario
    writeContext(session)
    const installDeadline = createDeadline(budgets.install)
    startPhase(run, {
      stage: 'install', coverage: [`native-install/${selected.scheme}/${selected.configuration}/app`],
      log: path.join(run, 'install.log')
    })
    const installed = JSON.parse((await command('plutil', ['-convert', 'json', '-o', '-', '-'], {
      input: (await simctl('listapps', device.udid)).text
    })).text)
    const app = path.join(build.products, `${selected.configuration}-iphonesimulator/App.app`)
    const appHash = hashPaths(app, ['.'])
    let container = installed[APP_ID]
      ? (await simctl('get_app_container', device.udid, APP_ID, 'data')).text.trim() : undefined
    const ui = selected.scheme === 'DictionaryTouch'
    const baseline = path.join(session.directory, 'ui-baseline')
    const actualApp = installed[APP_ID]
      ? (await simctl('get_app_container', device.udid, APP_ID, 'app')).text.trim() : undefined
    const installedHash = actualApp ? hashPaths(actualApp, ['.']) : undefined
    const bundleMatches = installedHash === appHash
    const { lease: oldLease, rebound } = await inspectInstallation(session, container, installedHash, async (lease, mode) => {
      await stopApp(device.udid, path.join(run, `stop-install-${mode}.log`))
      await command('python3', ['-I', 'scripts/fixtures/ios-ui-baseline.py', mode, session.file,
        container, lease.appHash], { log: path.join(run, `installation-${mode}.log`) })
    }, !bundleMatches)
    if (rebound) result.containerRebound = true
    const reuseInstallation = bundleMatches && oldLease?.container === container
    // 包切换包括 UI/Release ↔ App/Debug；冷安装隔离宿主账本，构建层仍各自复用。
    if (!reuseInstallation) {
      if (installed[APP_ID]) {
        await stopApp(device.udid, path.join(run, 'stop-reinstall.log'))
        await simctl('uninstall', device.udid, APP_ID)
      }
      forgetInstallation(session)
    }
    const installKey = `native-install/${selected.scheme}/${selected.configuration}`
    // 旧完整回执只有整体安装键，仍重做两项；新的局部故障精确到 App/runner。
    const repairLegacyInstall = needsRepair(installKey, toolchain)
    const repairApp = repairLegacyInstall || needsRepair(installKey + '/app', toolchain)
    if (!reuseInstallation || repairApp) {
      await command('xcrun', ['simctl', 'install', device.udid, app], { log: path.join(run, 'install.log') })
      const actual = (await simctl('get_app_container', device.udid, APP_ID, 'app')).text.trim()
      if (!installationMatches(app, actual)) throw new Error('已安装 App 与当前制品不一致，拒绝登记。')
    }
    container = (await simctl('get_app_container', device.udid, APP_ID, 'data')).text.trim()
    // App 成功立即登记；之后 runner 失败不会丢掉已验证安装或触发卸载。
    recordInstallation(session, container, appHash)
    result.installationReused = reuseInstallation && !repairApp
    let runnerReused = true
    if (ui) {
      startPhase(run, { stage: 'install', coverage: [installKey + '/runner'], budgetMs: installDeadline.remaining(),
        log: path.join(run, 'install-runner.log') })
      const runner = path.join(build.products, `${selected.configuration}-iphonesimulator/DictionaryUITests-Runner.app`)
      const runnerId = (await command('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-',
        path.join(runner, 'Info.plist')])).text.trim()
      runnerReused = Boolean(installed[runnerId]) && installationMatches(runner,
        (await simctl('get_app_container', device.udid, runnerId, 'app')).text.trim())
      const repairRunner = repairLegacyInstall || needsRepair(installKey + '/runner', toolchain)
      if (!runnerReused || repairRunner) {
        await command('xcrun', ['simctl', 'install', device.udid, runner],
          { log: path.join(run, 'install-runner.log') })
        const actual = (await simctl('get_app_container', device.udid, runnerId, 'app')).text.trim()
        if (!installationMatches(runner, actual)) throw new Error('已安装 runner 与当前制品不一致。')
      }
      result.runnerInstallationReused = runnerReused && !repairRunner
    }
    console.log(`INSTALL_APP_${result.installationReused ? 'HIT' : 'MISS'}; RUNNER_${!ui || result.runnerInstallationReused ? 'HIT' : 'MISS'}`)
    const fixture = path.join(run, 'fixture.json')
    startPhase(run, {
      stage: 'initialize', coverage: [`native-initialize/${selected.scheme}/${selected.configuration}`],
      log: path.join(run, 'initialize.log')
    })
    const baselineCommand = (mode, log) => command('python3', ['-I', 'scripts/fixtures/ios-ui-baseline.py',
      mode, session.file, container, appHash], { log: path.join(run, log) })
    // 停止宿主后才替换合成账本；恢复默认配置、草稿、维护状态及内部快照，不延续上轮终态。
    if (fs.existsSync(baseline)) {
      await stopApp(device.udid, path.join(run, 'stop-reset.log'))
      await baselineCommand('restore', 'baseline-restore.log')
      result.fixtureBaselineReused = true
    }
    const initialized = reuseInstallation &&
      !needsRepair(`native-initialize/${selected.scheme}/${selected.configuration}`, toolchain) &&
      fs.existsSync(path.join(container, 'Library/OfflineLedger/ledgerSQLite.db'))
    if (!initialized)
      await launchApp(device.udid, run, 'initialize-app', path.join(run, 'initialize-launch.log'))
    await command('python3', ['scripts/fixtures/dictionary-touch.py', 'wait-initialized', container, device.udid, fixture],
      { log: path.join(run, 'initialize.log') })
    await stopApp(device.udid, path.join(run, 'stop-initialize.log'))
    if (!fs.existsSync(baseline)) {
      await baselineCommand('capture', 'baseline-capture.log')
      result.fixtureBaselineReused = false
    }
    if (selected.fixture)
      await command(
        'python3',
        [
          'scripts/fixtures/dictionary-touch.py',
          'debug-' + selected.fixture,
          container,
          device.udid,
          fixture
        ],
        { log: path.join(run, 'fixture.log') }
      )
    if (selected.fixture?.startsWith('data-'))
      await command('python3', ['-I', 'scripts/fixtures/ios-ui-baseline.py', 'arm-data',
        session.file, container, appHash, fixture, selected.fixture], { log: path.join(run, 'data-intent.log') })
    if (selected.fixture === 'data-65') {
      // 故障仅在基线/来源/换库意图完成登记后注入本轮已核验沙盒；不改变来源或报告。
      const ownedLedger=path.join(container,'Library/OfflineLedger/ledgerSQLite.db')
      if (fs.realpathSync(ownedLedger)!==ownedLedger) throw new Error('恢复故障目标不是受管普通文件。')
      fs.writeFileSync(ownedLedger,'TEST-OWNED-RECOVERY-CORRUPTION')
    }
    // 局部夹具已落盘且连接已关闭；让首屏与 runner 准备并行，避免重复冷启动挤占业务用例。
    if (ui) {
      const measured = JSON.parse(fs.readFileSync(path.join(run, 'local-measurement.json'), 'utf8'))
      measured.baseline = hashPaths(root, [path.relative(root, path.join(session.directory, 'ui-baseline/receipt.json'))])
      writeJson(path.join(run, 'local-measurement.json'), measured)
    }
    // XCTest 仍建立原生自动化会话并执行原断言；不把预启动记为冷启动/正式初始化通过。
    const testLog = path.join(run, 'test.log')
    if (ui) {
      // 预启动与 runner 共用同一 180 秒测试启动窗口，不能消耗已完成的账本初始化预算。
      startPhase(run, { stage: 'test', coverage: selectedCoverage(selected), log: testLog, scenario: selected.scenario })
      await launchApp(device.udid, run, 'app', path.join(run, 'ui-launch.log'))
    }
    const testCommand = ui ? command : (program, args, options) =>
      tracked(run, 'test', selectedCoverage(selected), program, args, options)
    let testFailure
    try {
      await testCommand(
        'xcodebuild',
        [
          'test-without-building',
          '-xctestrun',
          build.plan,
          '-destination',
          `platform=iOS Simulator,id=${device.udid}`,
          '-parallel-testing-enabled',
          'NO',
          '-test-timeouts-enabled',
          'NO',
          '-collect-test-diagnostics',
          'never',
          ...selected.cases.map((name) => '-only-testing:' + name),
          '-resultBundlePath',
          path.join(run, 'test.xcresult')
        ],
        { log: testLog, timeout: Infinity, scenario: selected.scenario }
      )
    } catch (error) { testFailure = error }
    if (selected.fixture?.startsWith('data-')) {
      try {
        await stopApp(device.udid, path.join(run, 'stop-data-transition.log'))
        container = (await simctl('get_app_container', device.udid, APP_ID, 'data')).text.trim()
        await command('python3', ['-I', 'scripts/fixtures/ios-ui-baseline.py', 'settle-data',
          session.file, container, appHash, fixture], { log: path.join(run, 'data-transition.log') })
      } catch (error) {
        if (testFailure) testFailure.message += `；换库终态登记失败：${errorMessage(error)}`
        else throw error
      }
    }
    if (testFailure) throw testFailure
    const output = fs.readFileSync(testLog, 'utf8')
    for (const id of selected.cases)
      if (!output.includes(` ${id.split('/').at(-1)}]' passed`))
        throw new Error(`未观察到目标用例通过：${id}`)
    if (selected.scenario && !output.includes('NATIVE_DICTIONARY_SCENARIO_VERIFIED ' + selected.scenario))
      throw new Error('未观察到所选原生场景的完成信号。')
    if (
      !output.includes(
        `Executed ${selected.cases.length} test${selected.cases.length === 1 ? '' : 's'}, with 0 failures`
      )
    )
      throw new Error('实际执行数量不符。')
    if (sourceHash(root, toolchain) !== build.sourceHash)
      throw new Error('测试期间源码发生变化，结果不可作为当前版本通过。')
    startPhase(run, {
      stage: 'check',
      coverage: [`native-readback/${selected.scheme}/${selected.configuration}`],
      log: path.join(run, 'readback.log')
    })
    await stopApp(device.udid, path.join(run, 'stop-final.log'))
    if (selected.fixture)
      await command(
        'python3',
        [
          'scripts/fixtures/dictionary-touch.py',
          'debug-check-' + selected.fixture,
          (await simctl('get_app_container', device.udid, APP_ID, 'data')).text.trim(),
          device.udid,
          fixture
        ],
        { log: path.join(run, 'readback.log') }
      )
    if (verificationHash(root, toolchain) !== result.verificationHash)
      throw new Error('执行器、夹具或测试输入变化，局部结果不能用于当前版本完整验收。')
    const successful = finishPhases(run)
      .flatMap((p) => p.coverage)
      .filter(
        (k) =>
          !(result.installationReused && k === installKey + '/app') &&
          !(result.runnerInstallationReused && k === installKey + '/runner') &&
          !(initialized && k.startsWith('native-initialize/'))
      )
    result.coverage = [
      ...new Set([
        ...(!result.installationReused && (!ui || !result.runnerInstallationReused) ? [installKey] : []),
        ...selectedCoverage(selected),
        `native-startup/${selected.scheme}/${selected.configuration}`,
        ...successful
      ])
    ]
    deadline?.remaining()
    if (measurement) {
      result.timings = finishPhases(run)
      result.measurementSeal = finishPartialMeasurement(root, run, selected, result)
    }
    result.status = 'passed'
    console.log(`局部验证通过（${selected.cases.length} 项，不能替代完整验收）；保留本轮模拟器供下一次调试。`)
  } catch (error) {
    result.error = errorMessage(error)
    result.failureCategory = classifyFailure(error)
    result.cancelled = Boolean(interrupted)
    result.failure = failureDetails({ run, root }, phaseObserver?.failedCases)
    throw error
  } finally {
    result.timings = finishPhases(run, result.status === 'passed' ? undefined : new Error(result.error))
    result.completedAt = Date.now()
    result.elapsedMs = Date.now() - started
    phaseObserver = undefined
    fs.rmSync(path.join(run, 'active.json'), { force: true })
    writeJson(path.join(run, 'result.json'), result)
    recordLocal(root, run, result)
    if (result.status === 'passed') console.log(`EVIDENCE=${run}`)
  }
}

async function main(args) {
  const full = ['common', 'ios-build', 'ios-smoke', 'ios-touch']
  if (!args.length) args = ['common']
  if (args[0] !== 'debug') {
    const guarded = ['ios-smoke', 'ios-touch'].includes(args[0])
    const options = {}
    const evidencePaths = []
    if (!full.includes(args[0]))
      throw new Error(
        '用法：common|ios-build [--common-from RUN_DIRECTORY]；ios-smoke|ios-touch --from RUN_DIRECTORY [--from OTHER_RUN] [--session PATH] [--common-from RUN_DIRECTORY]；debug list|create|run|suspend|close'
      )
    for (let i = 1; i < args.length; i += 2) {
      if (
        !['--session', '--from', '--common-from', '--resume-from'].includes(args[i]) ||
        !args[i + 1] ||
        (args[i] !== '--from' && Object.hasOwn(options, args[i]))
      )
        throw new Error('完整验收参数无效；拒绝局部过滤、重复会话参数和强制绕过。')
      if (args[i] === '--from') evidencePaths.push(args[i + 1])
      else options[args[i]] = args[i + 1]
    }
    if (guarded && !evidencePaths.length)
      throw new Error('完整验收前必须先通过局部验证，并用 --from RUN_DIRECTORY 指定成功证据。')
    if (!guarded && (evidencePaths.length || options['--session'])) throw new Error('工程入口不接受设备或局部过滤。')
    const session = options['--session'] ? readSession(temporary, options['--session']) : undefined
    if (options['--resume-from'] && (args[0] !== 'ios-touch' || !session))
      throw new Error('--resume-from 仅用于同一受管会话的完整触摸续验。')
    const scriptPath = path.join(root, 'scripts/lib/ios-app-full.sh')
    const script = fs.readFileSync(scriptPath, 'utf8')
    // Shell 会逐段读取脚本；用校验后的不可变输入，避免运行中编辑文件造成偏移/解析错误。
    await command('bash', ['-n'], { input: script })
    const toolchain = guarded ? await nativeToolchain() : undefined
    const fingerprint = guarded ? verificationHash(root, toolchain) : undefined
    const evidence = guarded ? requireEvidenceSet(root, evidencePaths, inputHash(root), toolchain) : undefined
    const touchResume = options['--resume-from']
      ? readTouchResume(root, options['--resume-from'], session.directory, fingerprint, toolchain)
      : undefined
    const attempt = guarded
      ? beginFull(root, args[0], evidence, fingerprint, process.pid, {
          inputHash: inputHash(root),
          environment: toolchain
        })
      : {
          mode: args[0],
          scope: 'engineering',
          ownerPid: process.pid,
          startedAt: Date.now(),
          run: ownedTemporary(temporary, 'ios-command-')
        }
    if (touchResume) {
      attempt.touchResume = touchResume
      const state = readState(root)
      state.attempts[args[0]] = attempt
      state.history = state.history.map(row => row.run === attempt.run ? attempt : row)
      writeJson(path.join(temporary, 'ios-verification-state.json'), state)
      writeJson(path.join(attempt.run, 'result.json'), attempt)
    }
    observedRuns.add(path.relative(root, attempt.run))
    if (guarded && retentionEnabled) {
      const relative = path.relative(root, attempt.run)
      artifactIds.push(registerArtifact(root, relative, { kind: 'log', input: artifactInput }))
      artifactRuns.push(relative)
    }
    if (!guarded) writeJson(path.join(attempt.run, 'active.json'), { mode: args[0], ownerPid: process.pid })
    const observer = observeFull({ ...attempt, root, evidenceRoot: temporary })
    // 公共工程阶段可核验后复用；完整原生/业务范围不变，子流程重新核对设备后才重置 App。
    try {
      const beforeInput = inputHash(root)
      if (invocation) {
        attempt.invocation = path.relative(root, path.join(invocation.run, 'result.json'))
        invocation.common = { run: path.relative(root, attempt.run), input: beforeInput }
      }
      if (options['--common-from']) attempt.commonReuse = restoreCommonChecks(root, options['--common-from'], attempt)
      if (!guarded) {
        attempt.inputHash = beforeInput
        registerEngineering(root, attempt)
        engineering = attempt
      }
      if (invocation) invocation.phase = 'execution'
      if (guarded) console.log(`完整验收记录：${attempt.run}`)
      const nativeDirectory = retentionEnabled ? ownedTemporary(temporary, 'native-') : ''
      await command('bash', ['-s', '--', args[0]], {
        timeout: totalBudgetFor(args[0]),
        inherit: true,
        input: script,
        observer,
        env: {
          ...process.env,
          MYBILL_NATIVE_ARTIFACT: nativeDirectory,
          MYBILL_FULL_SESSION: session?.directory ?? '',
          MYBILL_COMMON_REUSED: attempt.commonReuse ? 'yes' : '',
          MYBILL_MACOS_SCRIPTS_REUSED: attempt.commonReuse?.macosSubset ? 'yes' : '',
          MYBILL_FULL_ATTEMPT: attempt.run
        }
      })
      if (fs.readFileSync(scriptPath, 'utf8') !== script)
        throw new Error('完整流程脚本在执行期间变化；快照已执行，但不能认定当前脚本通过。')
      if (inputHash(root) !== beforeInput) throw new Error('公共检查执行期间输入变化。')
      const completed = { timings: finishPhases(attempt.run) }
      if (hasCommonCheckStages(completed)) attempt.commonChecks = captureCommonChecks(root, completed)
      if (guarded && verificationHash(root, toolchain) !== fingerprint)
        throw new Error('完整验收期间源码、测试或执行器变化，不能认定当前版本通过。')
      deadline?.remaining()
      if (guarded) finishFull(root, attempt)
    } catch (error) {
      if (guarded) finishFull(root, attempt, error, observer.failedCases)
      else attempt.error = errorMessage(error)
      attempt.failureCategory = classifyFailure(error)
      throw error
    } finally {
      if (!guarded) {
        const error = attempt.error ? new Error(attempt.error) : undefined
        const timings = finishPhases(attempt.run, error)
        writeJson(path.join(attempt.run, 'result.json'), {
          ...attempt,
          status: error ? 'failed' : 'passed',
          finishedAt: Date.now(),
          failure: error ? failureDetails({ ...attempt, root }, observer.failedCases) : undefined,
          timings
        })
        fs.rmSync(path.join(attempt.run, 'active.json'), { force: true })
      }
      // 子命令最后一行可能没有换行；机器回执必须独占一行，供 CI 读取原始报告。
      console.log(`\nCI_RESULT=${attempt.run}`)
    }
    return
  }
  if (args[1] === 'list' && args.length === 2) {
    console.log(
      [
        ...nativeCases.map((x) => `--case NativeTests/NativeSqliteTests/${x}`),
        ...uiCases.map((x) => `--case DictionaryUITests/DictionaryTouchTests/${x}`),
        ...[...scenarios, ...Object.keys(uiScenarios), ...recoveryScenarios,...capacityScenarios,keyboardReadyScenario,incomeNoteScenario,incomeNoteAfterSaveScenario,'ios-review'].map((x) => `--scenario ${x}`),
        ...checkNames.map((x) => `check --check ${x}`)
      ].join('\n')
    )
    return
  }
  if (args[1] === 'check') return runCheck(args)
  if (!['create', 'run', 'suspend', 'close'].includes(args[1])) throw new Error('未知 debug 操作。')
  if (process.platform !== 'darwin') throw new Error('原生调试需要 macOS。')
  const managing = ['suspend', 'close'].includes(args[1])
  if (managing) {
    await selectDeveloperTools()
    simctlExecution=await resolveSimctl(command,{firstLaunch:false})
  }
  const toolchain = managing ? '' : await nativeToolchain()
  if (args[1] === 'create') {
    if (retentionEnabled) assertArtifactSpace(root, { createSession: true })
    const boot = args[2] === '--boot' && (args.length === 3 || (args.length === 5 && args[3] === '--after-boot' && ['suspend','close'].includes(args[4])))
    if (args.length !== 2 && !boot) throw new Error('create 仅接受 --boot [--after-boot suspend|close]，不接受已有设备或会话参数。')
    const afterBoot=boot && args[4]
    // 只读检查首次启动组件；不接受许可或安装组件，且不把它强加给纯脚本检查。
    if (boot && simctlExecution?.mode!=='installed-binary') await command('xcodebuild',['-checkFirstLaunchStatus'])
    const directory = ownedTemporary(temporary, 'ios-debug-', 'session')
    const runId = randomUUID()
    const context = {
      kind: 'ios-debug',
      schema: 1,
      state: 'open',
      runId,
      appId: APP_ID,
      name: `我的账单调试-${runId}`
    }
    // 创建失败/取消也有归属线索；补偿只允许本命令随机名称与型号完全匹配的设备。
    const pending = path.join(directory, 'creating.json')
    fs.writeFileSync(pending, JSON.stringify(context), { mode: 0o600 })
    try {
      if (invocation) invocation.phase = 'execution'
      context.simulatorId = (await simctl('create', context.name, DEVICE_TYPE, RUNTIME)).text.trim()
      writeContext({ file: path.join(directory, 'test-context.json'), context })
      if (boot) {
        const file = path.join(directory, 'boot-readiness.json')
        const readiness = { schema: 4, afterBoot:afterBoot||undefined, startupMode: 'bootstatus-b', scope: 'environment', status: 'running', tool: simctlExecution, simulatorId: context.simulatorId,
          runId, environment: toolchain, startedAt: Date.now(), budgetMs: null,
          host: { totalMemory: totalmem(), freeMemory: freemem() }, commands:[] }
        const bootDeadline = createDeadline(Math.min(budgets.boot, deadline.remaining()))
        writeJson(file, readiness)
        console.log(`模拟器启动预检：${file}；只验证环境，不编译或运行 App。`)
        let bootFailure
        const persist = (primary) => {
          try {writeJson(file,readiness)} catch(error) {
            if(primary)throw new AggregateError([primary,error],'启动失败且诊断记录未完成。')
            throw error
          }
        }
        const bootCommand = async (stage,args,log,validate) => {
          const step={stage,status:'running',startedAt:Date.now()}
          let failure
          readiness.stage=stage
          readiness.commands.push(step)
          writeJson(file,readiness)
          try {
            const result=await command('xcrun',args,{log,timeout:bootDeadline.remaining(),onStarted:(pid,program)=>{
              step.pid=pid
              step.program=program
              writeJson(file,readiness)
            }})
            const value=validate ? validate(result) : result
            bootDeadline.remaining()
            step.status='passed'
            return value
          } catch(error) {failure=error;step.status='failed';step.error=errorMessage(error);throw error}
          finally {step.completedAt=Date.now();persist(failure)}
        }
        try {
          // 身份核对放在冷启动前；完成后由同一原生 bootstatus 的成功终态证明就绪，
          // 避免高负载时再启动查询客户端/SDK 包装器，并非以 Booting 或退出码独自充当成功。
          readiness.initialDevice=await bootCommand('verify-device',['simctl','list','devices','--json'],undefined,result=>{
            const device=assertDevice(context,JSON.parse(result.text))
            if(device.state!=='Shutdown')throw new Error('新建调试设备不处于 Shutdown，拒绝冒充冷启动。')
            return Object.fromEntries(['udid','name','deviceTypeIdentifier','state','isAvailable'].map(key=>[key,device[key]]))
          })
          const log=path.join(directory,'boot-status.log')
          readiness.deviceState=await bootCommand('boot-ready',['simctl','bootstatus',context.simulatorId,'-b'],log,()=>{
            if(fs.statSync(log).size>262144)throw new Error('原生启动终态日志过大。')
            return assertBootStatus(fs.readFileSync(log,'utf8'),context.simulatorId)
          })
          readiness.status = 'passed'
        } catch (error) {
          readiness.status = 'failed'
          readiness.error = errorMessage(error)
          bootFailure=new Error('模拟器启动预检未通过；原生业务尚未执行。', { cause: error })
          throw bootFailure
        } finally {
          readiness.completedAt = Date.now()
          readiness.elapsedMs = readiness.completedAt - readiness.startedAt
          persist(bootFailure)
        }
      }
      if(afterBoot) {
        // 身份已由本次启动前检查，直接管理该随机 UUID；不在重载期另起 CLI/SDK/查询客户端。
        const file=path.join(directory,'boot-lifecycle.json'),started=performance.now()
        const life={schema:1,runId,simulatorId:context.simulatorId,action:afterBoot,budgetMs:120000,startedAt:Date.now(),status:'running',commands:[]}
        const lifecycleDeadline=createDeadline(Math.min(120000,deadline.remaining()))
        writeJson(file,life)
        let lifecycleError
        try {
          for(const operation of afterBoot==='close'?['delete']:['shutdown']) {
            const step={operation,status:'running',startedAt:Date.now()};life.commands.push(step)
            const result=await command('xcrun',['simctl',operation,context.simulatorId],{timeout:lifecycleDeadline.remaining(),onStarted:(pid,program)=>{
              Object.assign(step,{pid,program});writeJson(file,life)
            }})
            lifecycleDeadline.remaining();Object.assign(step,{status:'passed',exit:result.status,completedAt:Date.now()});writeJson(file,life)
          }
          if(afterBoot==='close') {context.state='closed';writeContext({file:path.join(directory,'test-context.json'),context})}
          life.status='passed'
        } catch(error) {lifecycleError=error;life.error=errorMessage(error);life.status='failed';throw error}
        finally {
          life.completedAt=Date.now();life.durationMs=performance.now()-started
          try {writeJson(file,life)} catch(error) {
            if(lifecycleError)throw new AggregateError([lifecycleError,error],'生命周期失败且记录未完成。')
            throw error
          }
        }
      }
      deadline?.remaining()
      fs.unlinkSync(pending)
    } catch (error) {
      const signal = interrupted
      const validationDeadline = deadline
      const validationGraceMs = terminationGraceMs
      let cleanupBudget
      try { cleanupBudget = Math.min(10_000, validationDeadline?.cleanupRemaining() ?? 10_000) }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], '创建失败且整轮已截止，保留归属材料。') }
      interrupted = undefined
      // 失败补偿单独最多 10 秒，不能延长验证预算。
      deadline = createDeadline(cleanupBudget, { env: {} })
      terminationGraceMs = 0
      try {
        const devices = Object.values((await inventory()).devices)
          .flat()
          .filter((d) => d.name === context.name && d.deviceTypeIdentifier === DEVICE_TYPE)
        if (devices.length > 1) throw new Error('创建补偿发现归属不唯一，未删除设备')
        for (const device of devices) {
          if (device.state !== 'Shutdown') await simctl('shutdown',device.udid)
          await simctl('delete', device.udid)
        }
      } catch (cleanupError) {
        throw new Error(`${errorMessage(error)}；创建补偿失败：${errorMessage(cleanupError)}，归属清单：${pending}`)
      } finally {
        interrupted = signal
        deadline = validationDeadline
        terminationGraceMs = validationGraceMs
      }
      throw error
    }
    console.log(
      `SESSION=${directory}\nSIMULATOR=${context.simulatorId}\n结束本轮调试后执行 debug close --session 上述路径。`
    )
    return
  }
  if (
    args[2] !== '--session' ||
    !args[3] ||
    (managing ? args.length !== 4 : args.length !== 6 || !['--case', '--scenario'].includes(args[4]))
  ) {
    throw new Error(
      '用法：debug run --session PATH --case ID|--scenario NAME；debug suspend|close --session PATH'
    )
  }
  const selected = args[1] === 'run' ? selection(args[4], args[5], scenarios) : undefined
  const session = readSession(temporary, args[3], args[1] === 'close')
  if (args[1] === 'suspend') {
    const device = assertDevice(session.context, await inventory())
    if (device.state !== 'Shutdown') await simctl('shutdown', device.udid)
    console.log('本轮调试设备已关闭运行，保留会话和缓存；run 恢复同一设备，最终 close 清理。')
    return
  }
  if (args[1] === 'close') {
    if (session.context.state === 'closed') {
      await closeDebugSession(session.directory)
      console.log('会话已关闭。')
      return
    }
    await closeDebugSession(session.directory)
    console.log('本轮调试设备和构建缓存已清理，证据保留。')
    return
  }
  await runPartial(session, selected, toolchain, { kind: args[4].slice(2), name: args[5] })
}

fs.mkdirSync(temporary, { recursive: true })
const lock = path.join(temporary, 'ios-command.lock')
let locked = false
try {
  try {
    fs.mkdirSync(lock)
    locked = true
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    throw new Error(`已有原生命令或遗留锁：${lock}；先核对其中 owner.json 的进程，不自动接管。`)
  }
  fs.writeFileSync(
    path.join(lock, 'owner.json'),
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
    { mode: 0o600 }
  )
  const args = process.argv.slice(2)
  const mode = args[0] ?? 'common'
  if (mode === 'artifacts') {
    const action = args[1]
    if (action === 'compact' && args.length === 2) console.log(JSON.stringify(compactReports(root), null, 2))
    else if (action === 'inventory' && args.length === 2) {
      console.log(JSON.stringify(historicalArtifactInventory(root), null, 2))
    } else if (action === 'initialize' && (args.length === 3 || args.length === 4 && args[3] === '--catalog-only')) {
      if (process.env.GITHUB_ACTIONS === 'true') throw new Error('远端不初始化本机历史产物。')
      console.log(JSON.stringify(await initializeHistoricalArtifacts(root,
        JSON.parse(fs.readFileSync(path.resolve(args[2]), 'utf8')), { catalogOnly: args[3] === '--catalog-only' }), null, 2))
    } else if (args.length === 2 && ['plan', 'gc'].includes(action)) {
      if (action === 'gc' && process.env.GITHUB_ACTIONS === 'true') throw new Error('远端不执行本地产物清理。')
      if (action === 'plan') console.log(JSON.stringify(planArtifactCleanup(root), null, 2))
      else {
        await selectDeveloperTools()
        console.log(JSON.stringify(await maintainArtifacts(root, { force: true, closeSession: closeDebugSession }), null, 2))
      }
    } else throw new Error('用法：artifacts plan|gc|compact|inventory|initialize INVENTORY_JSON')
  } else {
    if (mode !== 'debug' || args[1] !== 'list') {
      const budget = totalBudgetFor(mode)
      deadline = createDeadline(budget)


      invocation = {
        scope: 'invocation',
        ownerPid: process.pid,
        mode: args.slice(0, mode === 'debug' ? 2 : 1).join(' ') || 'common',
        phase: 'preflight',
        startedAt: Date.now(),
        status: 'running',
        run: ownedTemporary(temporary, 'ios-invocation-')
      }
      writeJson(path.join(invocation.run, 'result.json'), { ...invocation, deadline: deadline.snapshot() })
      if (retentionEnabled) {
        const builds = ['common', 'ios-build', 'ios-smoke', 'ios-touch'].includes(mode) || args[1] === 'run' ||
          args[1] === 'check' && ['app-build', 'probe-build', 'native-build'].includes(args[args.indexOf('--check') + 1])
        const packagedResources = args[1] === 'check' && args[args.indexOf('--check') + 1] === 'resources' &&
          args.includes('--target') && ['simulator', 'device'].includes(args[args.indexOf('--target') + 1])
        // A package resource check reads existing build output without building. Protect
        // that input before gc, but do not renew SourcePackages or impose build space.
        const cacheInputs = builds ? ['.local/ios/DerivedData', '.local/ios/SourcePackages'] :
          packagedResources ? ['.local/ios/DerivedData'] : []
        artifactLeases.push(...leaseArtifactInputs(root, [...cacheInputs,
          ...args.flatMap((argument, index) => ['--from', '--common-from', '--resume-from'].includes(argument) && args[index + 1]
            ? [path.relative(root, path.resolve(args[index + 1]))] : []),
          ...(args.includes('--session') ? [path.relative(root, path.resolve(args[args.indexOf('--session') + 1]))] : [])]))
        // Maintenance failures cannot turn an executed test into success or hide its primary failure.
        if (builds)
          assertArtifactSpace(root)
        for (const relative of builds ? ['.local/ios/DerivedData', '.local/ios/SourcePackages'] : []) {
          if (!fs.existsSync(path.join(root, relative))) {
            fs.mkdirSync(path.join(root, relative), { recursive: true })
            artifactIds.push(registerArtifact(root, relative, { kind: 'cache' }))
          }
        }
      }
    }
    await main(args)
    // Retention runs at a work-session boundary, not before each test/build.
    // Its own failed-attempt cooldown prevents paying the same graph scan repeatedly.
    if (retentionEnabled && mode === 'debug' && ['suspend','close'].includes(args[1])) {
      try { await maintainArtifacts(root, {closeSession:closeDebugSession}) }
      catch (error) { console.warn('产物维护保留待处理：' + errorMessage(error)) }
    }
    if (invocation) invocation.status = 'passed'
  }
} catch (error) {
  if (invocation) {
    invocation.status = 'failed'
    invocation.error = errorMessage(error)
    invocation.failureCategory = classifyFailure(error)
    invocation.cancelled = Boolean(interrupted)
  }
  console.error(errorMessage(error))
  process.exitCode = interrupted === 'SIGINT' ? 130 : interrupted ? 143 : 1
} finally {
  let timeoutWarnings = []
  const terminal = completeInvocation(invocation, [
    () => {
      const reports = [...observedRuns].flatMap(relative => ['observation.json','capacity-report.json'].flatMap(name => {
        const file = path.join(root, relative, name)
        return fs.existsSync(file) ? [JSON.parse(fs.readFileSync(file,'utf8'))] : []
      }))
      timeoutWarnings = timeoutSummary([invocation ?? {}, ...reports])
      if (invocation) invocation.timeoutWarnings = timeoutWarnings
    },
    ...artifactRuns.map(relative => ({ failed }) => registerResultBundles(root, relative, failed)),
    ...[...new Set(artifactIds)].map(id => ({ failed }) => finishArtifact(root, id, { failed })),
    ...[...new Set(artifactLeases)].map(id => () => releaseArtifact(root, id))
  ], { cancelled: Boolean(interrupted) })
  if (timeoutWarnings.length) console.warn('本次业务耗时告警（不终止程序）：' +
    timeoutWarnings.map(w => `${w.label} ${w.elapsedMs}ms > ${w.limitMs}ms`).join('；'))
  for (const error of terminal.cleanupErrors ?? []) {
    console.error('产物登记收尾失败：' + error)
    process.exitCode ||= 1
  }
  if (terminal.cancelled) process.exitCode ||= interrupted === 'SIGINT' ? 130 : 143
  const publish = () => {
    if (invocation) writeJson(path.join(invocation.run, 'result.json'), { ...terminal, deadline: deadline.snapshot() })
    if (compilerCheck) registerCompilerAttempt(root,compilerCheck.run,compilerCheck.result,terminal)
    if (engineering) {
      // Keep the command lock until terminal and state are published together.
      // A crash or write failure retains the pending barrier, never old green.
      registerEngineering(root, engineering,
        JSON.parse(fs.readFileSync(path.join(engineering.run, 'result.json'), 'utf8')), terminal)
    }
  }
  try { publish() }
  catch (error) {
    terminal.status = 'failed'
    terminal.cleanupCompleted = false
    terminal.cleanupErrors = [...(terminal.cleanupErrors ?? []), errorMessage(error)]
    console.error('命令结果登记失败：' + errorMessage(error))
    process.exitCode ||= 1
    try { publish() }
    catch (retryError) { console.error('命令失败终态保留未完成登记：' + errorMessage(retryError)) }
  }
  finally {
    if (locked) {
      try { fs.rmSync(lock, { recursive: true }) }
      catch (error) {
        terminal.status = 'failed'
        terminal.cleanupCompleted = false
        terminal.cleanupErrors = [...(terminal.cleanupErrors ?? []), errorMessage(error)]
        console.error('命令锁收尾失败：' + errorMessage(error))
        process.exitCode ||= 1
        publish()
      }
    }
  }
}
