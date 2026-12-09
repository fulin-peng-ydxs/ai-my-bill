import { environment, ui, target, project, clock, finishAttempt, virtualClock, scopedClockRun, clockInvocation } from './fixtures/ios-verification.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { spawnSync, spawn } from 'node:child_process'
import { registerArtifact } from '../lib/ios-artifacts.mjs'
import { selection, APP_ID, RUNTIME, DEVICE_TYPE } from '../lib/ios-debug.mjs'
import { createDeadline, totalBudgetFor, budgets, inputHash, requireEvidence, requireEvidenceSet, beginFull, finishFull, requireActiveFull, observeFull, startPhase, finishPhases, recordLocal, readState, needsPhaseRepair, caseKey, scenarioKey, failureDetails } from '../lib/ios-verification.mjs'
import { checkDefinition } from '../lib/ios-checks.mjs'
import { requiredModePhases } from '../lib/ios-test-reports.mjs'
import { assertCommonFailureBarrier, registerEngineering } from '../lib/ios-common-checks.mjs'
import { partialSeal } from '../lib/ios-local-measurement.mjs'
import { compilerInput, compilerFailures, registerCompilerAttempt, withCompilerFailures } from '../lib/ios-compiler-proofs.mjs'
import { synchronizeVersion } from '../lib/ios-release.mjs'
import { standaloneCompilerProofs } from '../lib/ios-local-gate.mjs'

test('T15 聚合主失败及补偿原因同时进入完整失败锁、历史和原始回执',t=>{
  const p=project(t),proof=p.evidence()
  const attempt=beginFull(p.root,'ios-touch',proof,p.hash(),process.pid,p.context())
  const failure=new AggregateError([new Error('PRIMARY_FAILURE',{cause:new Error('ROOT_CAUSE')}),new Error('CLEANUP_FAILURE')],'combined')
  failure.errors[0].code = 'IOS_EXECUTION_TIMEOUT'
  finishFull(p.root,attempt,failure,[target])
  const state=readState(p.root),result=JSON.parse(fs.readFileSync(path.join(attempt.run,'result.json')))
  for(const record of [state.attempts['ios-touch'],state.history.at(-1),result]){
    assert.equal(record.status,'failed')
    assert.equal(record.failureCategory.category, 'execution-timeout')
    for(const message of ['PRIMARY_FAILURE','ROOT_CAUSE','CLEANUP_FAILURE'])assert.ok(record.error.includes(message))
    assert.ok(record.failure.required.includes(caseKey(target)))
  }
})

test('合成局部证据制备延迟不倒置外层与内层时间，真实外层晚启动仍拒绝', t => {
  const p=project(t), proof=p.evidence(undefined,{completedAt:Date.now()-1000})
  const measurement=JSON.parse(fs.readFileSync(path.join(proof.run,'local-measurement.json')))
  const terminal=path.join(p.root,measurement.invocation)
  const original=JSON.parse(fs.readFileSync(terminal))
  assert.ok(original.startedAt<=measurement.startedAt)
  assert.equal(requireEvidence(p.root,proof.run,inputHash(p.root),environment).result.status,'passed')
  fs.writeFileSync(terminal,JSON.stringify({...original,startedAt:measurement.startedAt+1}))
  assert.throws(()=>requireEvidence(p.root,proof.run,inputHash(p.root),environment),/局部命令未完成/)
})

test('当前局部证据校验：失败/旧输入/错误环境/范围/符号链接拒绝，文档变化不作废', (t) => {
  const p = project(t),
    good = p.evidence(),
    read = (run) => requireEvidence(p.root, run, inputHash(p.root), environment)
  assert.equal(read(good.run).run, good.run)
  assert.throws(() => read(undefined), /--from/)
  for (const overrides of [
    { status: 'failed' },
    { inputHash: 'old' },
    { environment: 'different' },
    { coverage: [] },
    { executedCases: [] },
    { coverage: [...good.result.coverage, 'app-test/other.spec.ts#unrelated'] }
  ])
    assert.throws(() => read(p.evidence(target, overrides).run))
  const link = path.join(p.session, 'run-link')
  fs.symlinkSync(good.run, link)
  assert.throws(() => read(link))
  p.write('README.md', 'docs')
  assert.equal(read(good.run).run, good.run)
  fs.appendFileSync(path.join(p.root, 'scripts/fixtures/dictionary-touch.py'), '# changed')
  assert.throws(() => read(good.run), /版本不符/)
})

test('Vitest 配置变更使完整输入失效，但不抹去未受影响的 UI 结果，新配置正常复验', t => {
  clock(t)
  const p = project(t)
  p.write('app/vitest.config.ts', 'export default { test: { include: ["src/**/*.spec.ts"] } }')
  const previous = p.evidence('crud'), before = p.hash()
  finishAttempt(p, before, previous, false)
  p.write('app/vitest.config.ts', 'export default { test: { include: ["src/domain/money.spec.ts"] } }')
  assert.notEqual(p.hash(), before)
  assert.doesNotThrow(() => requireEvidence(p.root, previous.run, inputHash(p.root), environment))
  const current = p.evidence('crud')
  assert.doesNotThrow(() => requireEvidence(p.root, current.run, inputHash(p.root), environment))
  const attempt = beginFull(p.root, 'ios-touch', current, p.hash(), process.pid, p.context())
  finishFull(p.root, attempt)
  assert.equal(readState(p.root).history.length, 2, '旧输入历史保留，不清除锁和次数')
})

test('A→B→A 保留 A 的初验/复验次数，已通过 A→B→A 也不重复', (t) => {
  clock(t)
  const p = project(t),
    A = 'a'.repeat(64),
    B = 'b'.repeat(64)
  finishAttempt(p, A, p.evidence())
  finishAttempt(p, A, p.evidence())
  assert.throws(() => finishAttempt(p, A, p.evidence()), /初验及一次复验/)
  finishAttempt(p, B, p.evidence())
  assert.throws(() => finishAttempt(p, A, p.evidence()), /初验及一次复验/)
  const q = project(t)
  finishAttempt(q, A, q.evidence(), false)
  finishAttempt(q, B, q.evidence(), false)
  assert.throws(() => finishAttempt(q, A, q.evidence(), false), /拒绝重复/)
})

test('v1 历史回执迁移保留其他版本次数及最近失败，不清空旧记录', (t) => {
  clock(t)
  const p = project(t),
    A = 'a'.repeat(64),
    B = 'b'.repeat(64)
  const a = finishAttempt(p, A, p.evidence())
  finishAttempt(p, A, p.evidence())
  const b = finishAttempt(p, B, p.evidence())
  p.write(
    '.local/ios/tmp/ai-agent/ios-verification-state.json',
    JSON.stringify({ schema: 1, attempts: { 'ios-touch': readState(p.root).attempts['ios-touch'] } })
  )
  const migrated = readState(p.root)
  assert.equal(migrated.schema, 2)
  assert.ok(migrated.history.some((v) => v.run === a.run))
  assert.ok(migrated.history.some((v) => v.run === b.run))
  assert.throws(() => finishAttempt(p, A, p.evidence()), /初验及一次复验/)
})

test('已有成功后，新局部真实失败及相关修复可复验；无故刷绿色、旧/无关证据拒绝', (t) => {
  clock(t)
  const p = project(t),
    H = p.hash()
  finishAttempt(p, H, p.evidence(), false)
  assert.throws(() => finishAttempt(p, H, p.evidence(), false), /拒绝重复/)
  const failure = p.evidence(target, { status: 'failed', failure: { required: [caseKey(target)] } })
  recordLocal(p.root, failure.run, failure.result)
  assert.throws(() => finishAttempt(p, H, p.evidence(ui('test07RestoreCandidates')), false), /相关局部/)
  const repair = p.evidence()
  const repeated = finishAttempt(p, H, repair, false)
  assert.ok(repeated.incident.startsWith('local:'))
  assert.throws(() => finishAttempt(p, H, p.evidence(), false), /拒绝重复/)
  const secondFailure = p.evidence(target, { status: 'failed', failure: { required: [caseKey(target)] } })
  recordLocal(p.root, secondFailure.run, secondFailure.result)
  finishAttempt(p, H, p.evidence(), true)
  assert.doesNotThrow(
    () =>
      beginFull(
        p.root,
        'ios-smoke',
        p.evidence('NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection'),
        H,
        process.pid,
        p.context()
      ),
    '另一个完整专项可继续，原触摸失败锁保留'
  )
})

test('失败锁按完整专项隔离，原专项旧回执拒绝；恢复须同阶段成对场景解锁', (t) => {
  clock(t)
  const p = project(t),
    H = p.hash(),
    proof = p.evidence()
  finishAttempt(p, H, proof)
  assert.throws(() => finishAttempt(p, H, proof), /相关局部/)
  assert.doesNotThrow(() => beginFull(p.root, 'ios-smoke', p.evidence(), H, process.pid, p.context()))
  assert.equal(readState(p.root).attempts['ios-touch'].status, 'failed', '不相关专项继续执行不清除原完整失败锁')
  const q = project(t),
    native = 'NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection'
  const a = beginFull(q.root, 'ios-smoke', q.evidence(native), H, process.pid, q.context())
  startPhase(a.run, {
    stage: 'test',
    coverage: ['recovery/migration-recorded'],
    log: path.join(q.base, 'recovery.log')
  })
  finishFull(q.root, a, new Error('recover failed'), [
    'NativeTests/NativeSqliteTests/testRecoverProcessInterruption'
  ])
  assert.throws(
    () =>
      beginFull(q.root, 'ios-smoke', q.evidence('interruption-snapshot-ready'), H, process.pid, q.context()),
    /相关局部/
  )
  const related = q.evidence('interruption-migration-recorded')
  requireEvidence(q.root, related.run, inputHash(q.root), environment)
  assert.equal(beginFull(q.root, 'ios-smoke', related, H, process.pid, q.context()).retry, 1)
  assert.throws(() => selection('--case', 'NativeTests/NativeSqliteTests/testRecoverProcessInterruption', []))
})

test('构建/安装/启动/单用例分别计时，长构建不误耗启动预算；预期中断失败不误停', (t) => {
  const p = project(t),
    run = fs.mkdtempSync(path.join(p.base, 'ios-full-')),
    log = p.write('.local/ios/tmp/ai-agent/native-clock/test.log', '')
  let time = 1000
  t.mock.method(Date, 'now', () => time)
  const w = observeFull({ run, root: p.root, evidenceRoot: p.base }, { now: () => time, limits: {...budgets,testCase:60000} })
  startPhase(run, { stage: 'build', coverage: ['native-build/App/Debug'], log })
  time += 200000
  w.poll()
  startPhase(run, { stage: 'install', coverage: ['native-install/App/Debug'], log })
  time += 100000
  w.poll()
  startPhase(run, { stage: 'test', coverage: ['native-startup/App/Debug'], log })
  time += 100000
  w.poll()
  fs.writeFileSync(
    log,
    `Test Case '-[DictionaryUITests.DictionaryTouchTests test02RenameProduct]' started.\n`
  )
  w.poll()
  time += 60001
  assert.doesNotThrow(() => w.poll())
  assert.equal(w.timeoutWarnings.length, 1)
  assert.deepEqual(w.failedCases, [], '执行未完成不能登记成业务断言失败')
  const times = finishPhases(run, new Error('timeout'))
  assert.equal(times[0].elapsedMs, 200000)
  assert.equal(times[1].elapsedMs, 100000)
  const guard = fs.mkdtempSync(path.join(p.base, 'ios-full-'))
  startPhase(guard, { stage: 'test', coverage: ['recovery/snapshot-ready'], log, expectedFailure: true })
  fs.writeFileSync(
    log,
    "Test Case '-[NativeTests.NativeSqliteTests testPrepareProcessInterruption]' failed (1 seconds).\n"
  )
  observeFull({ run: guard, evidenceRoot: p.base }, { now: () => time }).poll()
  time += 121000
  assert.throws(
    () => observeFull({ run: guard, evidenceRoot: p.base }, { now: () => time }).poll(),
    /中断准备阶段超时/
  )
})

test('容量冷启动的启动和收尾独立记录，显式短预算回归保留执行超时分类', (t) => {
  const p = project(t), run = fs.mkdtempSync(path.join(p.base, 'ios-full-')),
    log = p.write('.local/ios/tmp/ai-agent/cold-clock/test.log', '')
  let time = 1000
  t.mock.method(Date, 'now', () => time)
  const observer = observeFull({ run, evidenceRoot:p.base },
    { now:() => time, limits:{ ...budgets,testCase:600000 } })
  const id = 'CapacityColdTests/CapacityColdTests/testColdLaunch'
  startPhase(run,{ stage:'test',coverage:['case/'+id],log,testCaseMs:60000 })
  time += 37000
  observer.poll()
  fs.appendFileSync(log,"Test Case '-[CapacityColdTests.CapacityColdTests testColdLaunch]' started.\n")
  observer.poll()
  time += 55000
  observer.poll()
  fs.appendFileSync(log,"Test Case '-[CapacityColdTests.CapacityColdTests testColdLaunch]' passed (55 seconds).\n")
  observer.poll()
  time += 10000
  observer.poll()
  assert.deepEqual(observer.failedCases,[])
  startPhase(run,{ stage:'test',coverage:['case/'+id],log,testCaseMs:60000 })
  fs.writeFileSync(log,"Test Case '-[CapacityColdTests.CapacityColdTests testColdLaunch]' started.\n")
  observer.poll()
  time += 60001
  assert.doesNotThrow(() => observer.poll())
  assert.equal(observer.timeoutWarnings.length, 1)
  assert.deepEqual(observer.failedCases,[], '执行超时仍保留当前目标，不冒充断言失败')
  startPhase(run,{ stage:'test',coverage:['case/'+id],log,testCaseMs:-1 })
  assert.throws(() => observeFull({ run,evidenceRoot:p.base }).poll(),/预算不合法/)
})

test('各阶段超时与没有进入测试的启动超时明确分类，阶段内日志分块仍识别首败', (t) => {
  const p = project(t)
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  for (const [stage, elapsed] of [
    ['build', 1001],
    ['install', 1001],
    ['test', 1001]
  ]) {
    const run = fs.mkdtempSync(path.join(p.base, 'ios-full-')),
      log = p.write('.local/ios/tmp/ai-agent/native-' + stage + '/test.log', '')
    startPhase(run, { stage, coverage: ['native-startup/App/Debug'], log })
    now += elapsed
    const observer = observeFull({run,evidenceRoot:p.base}, {now:()=>now,limits:{...budgets,build:1000,install:1000,startup:1000}})
    assert.doesNotThrow(() => observer.poll())
    observer.poll()
    assert.equal(observer.timeoutWarnings.length,1,'相同超时不重复告警')
  }
  const run = fs.mkdtempSync(path.join(p.base, 'ios-full-')),
    log = p.write(
      '.local/ios/tmp/ai-agent/native-split/test.log',
      "Test Case '-[DictionaryUITests.DictionaryTouchTests test02RenameProduct]' fa"
    )
  startPhase(run, { stage: 'test', coverage: [caseKey(target)], log })
  const w = observeFull({ run, evidenceRoot: p.base })
  w.poll()
  fs.appendFileSync(log, 'iled (1 seconds).\n')
  assert.throws(() => w.poll(), /立即停止/)
})

test('runner 明确拒绝且尚未进入用例时只登记启动故障，不扩散为共享键盘或业务失败', t => {
  const p = project(t), run = fs.mkdtempSync(path.join(p.base, 'ios-full-'))
  const log = path.join(run, 'test.log')
  const keyboard = ui('test00DebugKeyboardReady'), coverage = [caseKey(keyboard), caseKey(target)]
  startPhase(run, { stage: 'test', coverage, log })
  const denied = 'Simulator device failed to launch com.mybill.offline.DictionaryUITests.xctrunner.\nApplication failed preflight checks\n'
  fs.writeFileSync(log, denied)
  assert.deepEqual(failureDetails({ run, root:p.root }), {
    stage:'startup', required:['native-startup/DictionaryTouch/Release']
  })
  for (const suffix of [
    `Test Case '-[DictionaryUITests.DictionaryTouchTests test02RenameProduct]' started.\n`,
    `Test Case '-[DictionaryUITests.DictionaryTouchTests test02RenameProduct]' passed (1 seconds).\n`
  ]) {
    fs.writeFileSync(log, denied + suffix)
    assert.deepEqual(failureDetails({run,root:p.root}).required, coverage, '已执行用例不能重分类为启动故障')
  }
  fs.writeFileSync(log, denied + `Test Case '-[DictionaryUITests.DictionaryTouchTests test02RenameProduct]' failed (1 seconds).\n`)
  assert.deepEqual(failureDetails({run,root:p.root},[target]).required,[caseKey(target)])
  for (const text of ['', 'unknown exit', denied.replace('.xctrunner','.other')]) {
    fs.writeFileSync(log,text)
    assert.deepEqual(failureDetails({run,root:p.root}).required,coverage,'无明确启动拒绝证据时保持保守失败')
  }
  fs.unlinkSync(log)
  assert.deepEqual(failureDetails({run,root:p.root}).required,coverage)
})

test('启动超时与用例交接超时分开归属，原阶段和单例预算不变', t => {
  const p=project(t), run=fs.mkdtempSync(path.join(p.base,'ios-full-')), log=path.join(run,'test.log')
  const coverage=[caseKey(ui('test00DebugKeyboardReady')),caseKey(target)]
  let time=Date.now()
  t.mock.method(Date,'now',()=>time)
  fs.writeFileSync(log,'')
  startPhase(run,{stage:'test',coverage,log})
  const observer=observeFull({run,evidenceRoot:p.base},{now:()=>time,limits:{...budgets,startup:1000}})
  observer.poll();time+=1001
  assert.doesNotThrow(()=>observer.poll())
  assert.equal(observer.timeoutWarnings[0].label,'test-startup')
  assert.deepEqual(failureDetails({run,root:p.root}).required,['native-startup/DictionaryTouch/Release'])
  startPhase(run,{stage:'test',coverage,log})
  fs.writeFileSync(log,`Test Case '-[DictionaryUITests.DictionaryTouchTests test02RenameProduct]' started.\nTest Case '-[DictionaryUITests.DictionaryTouchTests test02RenameProduct]' passed (1 seconds).\n`)
  const handoff=observeFull({run,evidenceRoot:p.base},{now:()=>time,limits:{...budgets,startup:1000}})
  handoff.poll();time+=1001
  assert.doesNotThrow(()=>handoff.poll())
  assert.equal(handoff.timeoutWarnings[0].label,'test-handoff')
  assert.deepEqual(failureDetails({run,root:p.root}).required,coverage)
  startPhase(run,{stage:'test',coverage,log})
  fs.writeFileSync(log,'')
  const diskFailure=observeFull({run,evidenceRoot:p.base},{now:()=>time,limits:{...budgets,startup:1000}})
  diskFailure.poll();time+=1001
  const write=fs.writeFileSync
  t.mock.method(fs,'writeFileSync',function(file,...args) {
    if(String(file).includes('observation.json'))throw new Error('controlled observation write failure')
    return write.call(this,file,...args)
  })
  assert.throws(()=>diskFailure.poll(),/controlled observation/)
})

test('真实 debug check 构建入口关联成功外层终态，可消费且不启动 Apple 工具', t => {
  const p=project(t)
  p.write('bin/xcrun','#!/bin/sh\necho unexpected-apple-tool >&2\nexit 99\n')
  p.write('bin/xcodebuild','#!/bin/sh\necho unexpected-apple-tool >&2\nexit 99\n')
  const executed=p.run(['debug','check','--check','app-build'])
  assert.equal(executed.status,0,executed.stderr)
  const run=executed.stdout.match(/^EVIDENCE=(.+)$/m)?.[1]
  assert.ok(run,executed.stdout)
  const result=JSON.parse(fs.readFileSync(path.join(run,'result.json')))
  assert.ok(result.invocation)
  assert.ok(result.ownerPid>1)
  const key=compilerInput(p.root,'native-build')
  assert.equal(key,compilerInput(p.root,'native-build',{configuration:'Debug',scheme:'App'}),'默认及参数顺序不影响相同构建目标')
  const proofs=standaloneCompilerProofs(p.root,inputHash(p.root))
  assert.equal(proofs.length,1, JSON.stringify({ result, terminal: JSON.parse(fs.readFileSync(path.join(p.root, result.invocation))) }))
  assert.equal(proofs[0].run,path.relative(p.root,run))
  assert.ok(proofs[0].stages['check/app-build']>=result.startedAt)
  const originalReport = fs.readFileSync(path.join(run,'result.json'))
  p.write('scripts/tests/ios-new-fixture.test.mjs','// unrelated tool fixture')
  assert.notEqual(inputHash(p.root),result.inputHash)
  assert.equal(standaloneCompilerProofs(p.root,inputHash(p.root)).length,1,'工具测试变化不失效编译证明')
  assert.equal(requireEvidence(p.root,run,inputHash(p.root)).result.inputHash,result.inputHash,'所有入口只读消费原始来源')
  p.write('app/native-tests/new-target.ts','export const value=1')
  assert.equal(standaloneCompilerProofs(p.root,inputHash(p.root)).length,0,'typecheck 实际包含原生探针源码')
  fs.unlinkSync(path.join(p.root,'app/native-tests/new-target.ts'))
  p.write('app/vitest.config.ts','// actual build typecheck configuration')
  assert.equal(standaloneCompilerProofs(p.root,inputHash(p.root)).length,0,'工具配置实际参与编译时必须失效')
  fs.unlinkSync(path.join(p.root,'app/vitest.config.ts'))
  assert.deepEqual(fs.readFileSync(path.join(run,'result.json')),originalReport,'复用不改写原报告')
  fs.writeFileSync(path.join(run,'result.json'),JSON.stringify({...result,compilerInput:'a'.repeat(64)}))
  assert.equal(standaloneCompilerProofs(p.root,inputHash(p.root)).length,0,'构建键不能脱离外层来源单独修改')
  fs.writeFileSync(path.join(run,'result.json'),originalReport)
  const terminal=path.join(p.root,result.invocation), old=fs.readFileSync(terminal,'utf8')
  fs.writeFileSync(terminal,JSON.stringify({...JSON.parse(old),status:'failed'}))
  assert.deepEqual(standaloneCompilerProofs(p.root,inputHash(p.root)),[])
})

for (const scheme of ['App','DictionaryTouch']) {
  test(`原生独立编译按实际工具链消费，局部/完整入口一致：${scheme}`, t => {
    const p=project(t)
    const executed=p.run(['debug','check','--check','native-build','--scheme',scheme])
    assert.equal(executed.status,0,executed.stderr)
    const run=executed.stdout.match(/^EVIDENCE=(.+)$/m)[1]
    const result=JSON.parse(fs.readFileSync(path.join(run,'result.json')))
    p.write('scripts/tests/ios-new-tool-fixture.test.mjs','// not a native build input')
    const current=inputHash(p.root), toolchain=JSON.parse(result.environment)
    assert.equal(standaloneCompilerProofs(p.root,current,toolchain).length,1)
    assert.equal(requireEvidence(p.root,run,current,result.environment).run,run)
    assert.throws(()=>requireEvidence(p.root,run,current,JSON.stringify({...toolchain,runtime:'other'})),/编译证明/)
  })
}

test('编译作用域跨工具改动复用，但新的失败、取消和未完成仍拦旧成功且保留原件', t => {
  const p=project(t), args=['debug','check','--check','app-build']
  const first=p.run(args)
  assert.equal(first.status,0,first.stderr)
  const old=first.stdout.match(/^EVIDENCE=(.+)$/m)[1], original=fs.readFileSync(path.join(old,'result.json'))
  p.write('scripts/tests/ios-tool-only.test.mjs','// unrelated test change')
  assert.equal(standaloneCompilerProofs(p.root,inputHash(p.root)).length,1)
  const npm=p.write('bin/npm','#!/bin/sh\nexit 23\n')
  fs.chmodSync(npm,0o755)
  const failed=p.run(args)
  assert.equal(failed.status,1,failed.stderr)
  assert.equal(standaloneCompilerProofs(p.root,inputHash(p.root)).length,0)
  assert.throws(()=>requireEvidence(p.root,old,inputHash(p.root)),/编译证明/)
  const blocked=withCompilerFailures(p.root,{failureTimes:{},repairs:[]},{kind:'ui'},inputHash(p.root))
  assert.ok(blocked.failureTimes['check/app-build'])
  const failures=Object.values(readState(p.root).localFailures)
  assert.ok(failures.some(f=>f.compilerInput))
  p.write('scripts/tests/ios-tool-only.test.mjs','// another unrelated change')
  assert.equal(standaloneCompilerProofs(p.root,inputHash(p.root)).length,0,'跨全局摘要不能丢失败锁')
  fs.writeFileSync(npm,'#!/bin/sh\nexit 0\n')
  assert.equal(p.run(args).status,0)
  assert.equal(standaloneCompilerProofs(p.root,inputHash(p.root)).length,1,'后来真实成功修复源编译，旧失败记录保留')
  assert.ok(Object.values(readState(p.root).localFailures).some(f=>f.compilerInput))
  fs.writeFileSync(npm,'#!'+process.execPath+'\nprocess.kill(process.ppid,"SIGTERM");setInterval(()=>{},1000)\n')
  const cancelled=p.run(args)
  assert.equal(cancelled.status,143,cancelled.stderr)
  assert.equal(standaloneCompilerProofs(p.root,inputHash(p.root)).length,0,'取消不能用旧通过结果覆盖')
  const pending=path.join(p.base,'ios-check-pending')
  registerCompilerAttempt(p.root,pending,{compilerInput:compilerInput(p.root,'app-build'),check:'app-build',options:{},
    inputHash:inputHash(p.root),coverage:['check/app-build'],startedAt:Date.now()})
  assert.ok(compilerFailures(p.root,inputHash(p.root)).some(f=>f.run===pending&&f.status==='running'))
  assert.deepEqual(fs.readFileSync(path.join(old,'result.json')),original)
  const file=path.join(p.base,'ios-verification-state.json'), state=JSON.parse(fs.readFileSync(file))
  state.localFailures['compiler:'+path.relative(p.root,pending)].compilerInput='bad'
  fs.writeFileSync(file,JSON.stringify(state))
  assert.throws(()=>compilerFailures(p.root,inputHash(p.root)),/编译失败登记损坏/)
})

test('原生编译按 scheme 隔离测试源码；旧键和变更后的输入不能隐去目标失败', t => {
  const p = project(t)
  const nativeFile = 'app/ios/App/NativeTests/NativeSqliteTests.swift'
  const sharedFile = 'app/ios/App/NativeTests/OwnedSimulatorTestContext.swift'
  p.write(nativeFile, '// hosted tests')
  p.write(sharedFile, '// shared guard')
  p.write('app/ios/App/CapacityTests/CapacityTests.swift', '// capacity tests')
  const app = () => compilerInput(p.root, 'native-build')
  const uiBuild = () => compilerInput(p.root, 'native-build', { scheme: 'DictionaryTouch' })
  const appBefore = app(), uiBefore = uiBuild()
  const run = path.join(p.base, 'ios-check-previouskey')
  // A valid earlier issuer's broader digest is retained as a negative, never
  // rewritten to the current key merely to make a compatibility test green.
  registerCompilerAttempt(p.root, run, {
    compilerInput: 'a'.repeat(64), inputHash: inputHash(p.root), check: 'native-build', options: {},
    coverage: ['native-build/App/Debug'], startedAt: Date.now() - 100
  })
  const stateFile = path.join(p.base, 'ios-verification-state.json')
  const original = fs.readFileSync(stateFile)
  const barrier = () => withCompilerFailures(p.root, { failureTimes: {}, repairs: [] },
    { kind: 'full', mode: 'ios-smoke' }, inputHash(p.root)).failureTimes['native-build/App/Debug']
  assert.ok(barrier())
  assert.equal(needsPhaseRepair(p.root, 'native-build/App/Debug', environment), true)
  fs.appendFileSync(path.join(p.root, 'app/ios/App/UITests/DictionaryTouchTests.swift'), '\n// UI-only edit\n')
  assert.equal(app(), appBefore)
  assert.notEqual(uiBuild(), uiBefore)
  assert.ok(barrier(), 'UI-only change cannot discard an old native failure key')
  assert.equal(needsPhaseRepair(p.root, 'native-build/App/Debug', environment), true,
    'the unresolved failure must also force a real build rather than a cache hit')
  const uiAfter = uiBuild()
  p.write(nativeFile, '// changed hosted tests')
  assert.notEqual(app(), appBefore)
  assert.equal(uiBuild(), uiAfter)
  assert.ok(barrier(), 'changing inputs requires a real repair, not disappearance of a negative')
  const appAfter = app()
  p.write('app/ios/App/CapacityTests/CapacityTests.swift', '// capacity-only change')
  assert.equal(app(), appAfter)
  assert.equal(uiBuild(), uiAfter)
  p.write(sharedFile, '// changed shared guard')
  assert.notEqual(app(), appAfter)
  assert.notEqual(uiBuild(), uiAfter)
  assert.deepEqual(fs.readFileSync(stateFile), original)
  const executed = p.run(['debug', 'check', '--check', 'native-build'])
  assert.equal(executed.status, 0, executed.stderr)
  const proofs = standaloneCompilerProofs(p.root, inputHash(p.root), JSON.parse(environment))
  assert.equal(proofs.length, 1, 'a later real matching stage can repair the retained target barrier')
  assert.ok(proofs[0].stages['native-build/App/Debug'] > barrier())
  assert.equal(needsPhaseRepair(p.root, 'native-build/App/Debug', environment), false)
  p.write('scripts/tests/ios-later-tool.test.mjs', '// unrelated tool regression')
  assert.equal(needsPhaseRepair(p.root, 'native-build/App/Debug', environment), false,
    'the valid scoped repair remains reusable after unrelated tool edits')
  assert.ok(Object.values(readState(p.root).localFailures).some(row => row.run === run))
})

test('App 构建证明绑定真实版本前置与冻结定义，版本漂移或冻结材料变化拒绝旧证明', t => {
  const p = project(t), version = '0.2.0', build = 4
  const native = 'app/ios/App/App/Frozen.swift', originalNative = 'begin frozen algorithm end'
  const projectFile = 'app/ios/App/App.xcodeproj/project.pbxproj'
  const projectSource = `MARKETING_VERSION = ${version};\nCURRENT_PROJECT_VERSION = ${build};\n`.repeat(2)
  p.write(native, originalNative)
  p.write(projectFile, projectSource)
  p.write('config/ios-release.json', JSON.stringify({ version, build, schemaVersion: 9,
    backupFormatVersion: 1, bundleId: APP_ID }))
  p.write('config/ios-release-baseline.json', JSON.stringify({ version: '0.1.0', build: 3,
    schemaVersion: 9, files: {}, frozenSections: [{ file: native, start: 'begin', end: 'end',
      sha256: createHash('sha256').update('begin frozen algorithm ').digest('hex') }] }))
  p.write('app/package.json', JSON.stringify({ type: 'module', version }))
  p.write('app/package-lock.json', JSON.stringify({ version, packages: { '': { version } } }))
  assert.doesNotThrow(() => synchronizeVersion(p.root))
  const executed = p.run(['debug', 'check', '--check', 'app-build'])
  assert.equal(executed.status, 0, executed.stderr)
  const run = executed.stdout.match(/^EVIDENCE=(.+)$/m)[1]
  const raw = fs.readFileSync(path.join(run, 'result.json'))
  const key = compilerInput(p.root, 'app-build')
  p.write(projectFile, projectSource.replaceAll('CURRENT_PROJECT_VERSION = 4;', 'CURRENT_PROJECT_VERSION = 999;'))
  assert.throws(() => synchronizeVersion(p.root), /Xcode 版本漂移/)
  assert.notEqual(compilerInput(p.root, 'app-build'), key)
  assert.equal(standaloneCompilerProofs(p.root, inputHash(p.root)).length, 0)
  p.write(projectFile, projectSource)
  assert.equal(standaloneCompilerProofs(p.root, inputHash(p.root)).length, 1)
  p.write(native, originalNative.replace('frozen', 'changed'))
  assert.throws(() => synchronizeVersion(p.root), /不可改写/)
  assert.notEqual(compilerInput(p.root, 'app-build'), key)
  assert.equal(standaloneCompilerProofs(p.root, inputHash(p.root)).length, 0)
  assert.deepEqual(fs.readFileSync(path.join(run, 'result.json')), raw)
})

test('递增时钟下局部和工程完成时间均晚于最后阶段，独立编译证明保持可消费', t => {
  for (const engineering of [false, true]) {
    const p = project(t)
    const preload = p.write('.local/advancing-clock.mjs',
      'const now=Date.now;let calls=0;Date.now=()=>now()-10000+(++calls);\n')
    if (engineering) p.write('scripts/lib/ios-app-full.sh', `#!/bin/bash
node scripts/lib/ios-verification.mjs phase common "$MYBILL_FULL_ATTEMPT" build check/app-build "$MYBILL_FULL_ATTEMPT/build.log"
`)
    const executed = p.run(engineering ? ['common'] : ['debug', 'check', '--check', 'app-build'],
      { NODE_OPTIONS: '--import=' + preload })
    assert.equal(executed.status, 0, executed.stderr)
    const run = executed.stdout.match(engineering ? /^CI_RESULT=(.+)$/m : /^EVIDENCE=(.+)$/m)?.[1]
    assert.ok(run, executed.stdout)
    const result = JSON.parse(fs.readFileSync(path.join(run, 'result.json')))
    for (const phase of result.timings) assert.ok(phase.finishedAt <= (result.completedAt ?? result.finishedAt))
    if (!engineering) assert.equal(standaloneCompilerProofs(p.root, inputHash(p.root)).length, 1)
  }
})

test('完整结果先结束最后阶段再记录终态，递增时钟不会生成倒序报告', t => {
  clock(t)
  const p = project(t)
  const attempt = beginFull(p.root, 'ios-touch', p.evidence(), p.hash(), process.pid, p.context())
  startPhase(attempt.run, { stage: 'build', coverage: ['check/app-build'], log: path.join(attempt.run, 'build.log') })
  finishFull(p.root, attempt)
  const result = readState(p.root).history[0]
  assert.ok(result.timings[0].finishedAt <= result.finishedAt)
})

test('Vitest、资源及编译失败保留所属层次，不降级成原生入口绿色；检查命令拒绝任意路径', (t) => {
  const p = project(t),
    run = fs.mkdtempSync(path.join(p.base, 'ios-check-')),
    report = p.write(
      '.local/ios/tmp/ai-agent/report.json',
      JSON.stringify({
        testResults: [
          {
            name: path.join(p.root, 'app/src/domain/money.spec.ts'),
            assertionResults: [{ fullName: 'money sum', status: 'failed' }]
          }
        ]
      })
    )
  startPhase(run, { stage: 'check', coverage: ['check/app-tests'], report })
  assert.deepEqual(failureDetails({ run, root: p.root }).required, [
    'app-test/src/domain/money.spec.ts#money sum'
  ])
  assert.throws(() => checkDefinition(p.root, run, 'app-tests', { file: '../private.spec.ts' }))
  assert.throws(() => checkDefinition(p.root, run, 'resources', { scheme: 'App' }))
  assert.throws(() => checkDefinition(p.root, run, 'native-build', { scheme: 'Unknown' }))
  assert.throws(() => checkDefinition(p.root, run, 'resources', { target: 'arbitrary' }))
  startPhase(run, { stage: 'build', coverage: ['native-build/DictionaryTouch/Release'] })
  assert.deepEqual(failureDetails({ run, root: p.root }).required, ['native-build/DictionaryTouch/Release'])
})

test('真实 CLI 首败取消、执行清理并拒绝无关证据；最低层局部修复可解锁', { timeout: 20000 }, (t) => {
  const p = project(t)
  p.write(
    'scripts/lib/ios-app-full.sh',
    `#!/bin/bash
set -e
trap 'echo cleaned > cleanup-receipt; exit 143' TERM INT
mkdir -p .local/ios/tmp/ai-agent/native-controlled
LOG="$PWD/.local/ios/tmp/ai-agent/native-controlled/test.log"
node scripts/lib/ios-verification.mjs phase ios-touch "$MYBILL_FULL_ATTEMPT" test case/${target} "$LOG"
printf "Test Case '-[DictionaryUITests.DictionaryTouchTests test02RenameProduct]' failed (0.1 seconds).\\n" > "$LOG"
sleep 5
echo SHOULD_NOT_CONTINUE > continued
`
  )
  const proof = p.evidence(),
    failed = p.run(['ios-touch', '--from', proof.run])
  assert.equal(failed.status, 1, failed.stderr)
  assert.match(failed.stderr, /立即停止/)
  assert.ok(fs.existsSync(path.join(p.root, 'cleanup-receipt')))
  assert.equal(fs.existsSync(path.join(p.root, 'continued')), false)
  assert.equal(fs.existsSync(path.join(p.base, 'ios-command.lock')), false)
  assert.equal(p.run(['ios-touch', '--from', proof.run]).status, 1)
  const other = p.run(['ios-touch', '--from', p.evidence(ui('test07RestoreCandidates')).run])
  assert.match(other.stderr, /相关局部/)
})

test(
  '真实 CLI 无需 Xcode 的精确 Vitest 局部修复解锁同层失败，新故障可复验但不无限重跑',
  { timeout: 20000 },
  (t) => {
    const p = project(t)
    p.write(
      'scripts/lib/ios-app-full.sh',
      `#!/bin/bash
set -e
if [[ -f allow-pass ]]; then exit 0; fi
mkdir -p .local/ios/tmp/ai-agent/native-unit
LOG="$PWD/.local/ios/tmp/ai-agent/native-unit/test.log"
REPORT="$PWD/.local/ios/tmp/ai-agent/native-unit/vitest.json"
node scripts/lib/ios-verification.mjs phase ios-touch "$MYBILL_FULL_ATTEMPT" check check/app-tests "$LOG" "$REPORT"
node -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({testResults:[{name:process.cwd()+"/app/src/domain/money.spec.ts",assertionResults:[{fullName:"money sum",status:"failed"}]}]}))' "$REPORT"
exit 1
`
    )
    const first = p.run(['debug', 'check', '--check', 'resources'])
    assert.equal(first.status, 0, first.stderr)
    const from = (text) => text.match(/^EVIDENCE=(.+)$/m)[1]
    const proof = from(first.stdout)
    const full = p.run(['ios-touch', '--from', proof])
    assert.equal(full.status, 1)
    const unrelated = p.run(['ios-touch', '--from', p.evidence(ui('test00EightOriginalEntries')).run])
    assert.match(unrelated.stderr, /app-test.*money sum/)
    p.write('allow-pass', 'fixed environment')
    const local = p.run([
      'debug',
      'check',
      '--check',
      'app-tests',
      '--file',
      'src/domain/money.spec.ts',
      '--name',
      'money sum'
    ])
    assert.equal(local.status, 0, local.stderr)
    const moneyProof = from(local.stdout)
    assert.equal(p.run(['ios-touch', '--from', moneyProof]).status, 0)
    assert.match(p.run(['ios-touch', '--from', moneyProof]).stderr, /拒绝重复/)
    const zero = p.run(['debug', 'check', '--check', 'app-tests', '--name', 'absent'])
    assert.equal(zero.status, 1)
    const justGreen = p.run(['debug', 'check', '--check', 'app-tests'])
    assert.equal(justGreen.status, 0, justGreen.stderr)
    assert.match(p.run(['ios-touch', '--from', from(justGreen.stdout)]).stderr, /拒绝重复/)
    p.write('fail-local', 'newly observed failure')
    assert.equal(
      p.run(['debug', 'check', '--check', 'app-tests', '--file', 'src/domain/money.spec.ts']).status,
      1
    )
    fs.unlinkSync(path.join(p.root, 'fail-local'))
    const repaired = p.run(['debug', 'check', '--check', 'app-tests', '--file', 'src/domain/money.spec.ts'])
    assert.equal(repaired.status, 0, repaired.stderr)
    assert.equal(p.run(['ios-touch', '--from', from(repaired.stdout)]).status, 0)
    assert.match(p.run(['ios-touch', '--from', from(repaired.stdout)]).stderr, /拒绝重复/)
  }
)

test('内部许可绑定工作区锁、存活进程与模式，直接内部调用拒绝', (t) => {
  const p = project(t),
    a = beginFull(p.root, 'ios-touch', p.evidence(), p.hash(), process.pid, p.context())
  assert.throws(() => requireActiveFull(p.root, 'ios-touch', a.run))
  p.write('.local/ios/tmp/ai-agent/ios-command.lock/owner.json', JSON.stringify({ pid: process.pid }))
  assert.equal(requireActiveFull(p.root, 'ios-touch', a.run).run, a.run)
  assert.throws(() => requireActiveFull(p.root, 'ios-smoke', a.run))
  finishFull(p.root, a)
  assert.throws(() => requireActiveFull(p.root, 'ios-touch', a.run))
})

test('本机阶段新失败强制重做，相关成功后恢复缓存但仍保留故障复验依据', (t) => {
  clock(t)
  const p = project(t),
    key = 'native-install/App/Debug',
    H = p.hash()
  finishAttempt(p, H, p.evidence(), false)
  const failed = p.evidence(target, { status: 'failed', failure: { required: [key] } })
  recordLocal(p.root, failed.run, failed.result)
  assert.equal(needsPhaseRepair(p.root, key, environment), true)
  assert.equal(needsPhaseRepair(p.root, key, 'another-runtime'), false)
  const unrelated = p.evidence()
  recordLocal(p.root, unrelated.run, unrelated.result)
  assert.equal(needsPhaseRepair(p.root, key), true)
  const repaired = p.evidence(target, { coverage: [caseKey(target), key] })
  recordLocal(p.root, repaired.run, repaired.result)
  assert.equal(needsPhaseRepair(p.root, key), false)
  const attempt = finishAttempt(p, H, repaired, false)
  assert.ok(attempt.incident.startsWith('local:'))
  assert.throws(() => finishAttempt(p, H, p.evidence(), false), /拒绝重复/)
})

test('跨版本/跨套件恢复旧输入仍检查历史失败，修复后可以继续正常验证', (t) => {
  clock(t)
  const p = project(t),
    A = 'A',
    B = 'B'
  finishAttempt(p, A, p.evidence())
  finishAttempt(p, B, p.evidence(), false)
  const native = p.evidence('NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection')
  const independent = beginFull(p.root, 'ios-smoke', native, A, process.pid, p.context())
  finishFull(p.root, independent)
  assert.ok(readState(p.root).history.some(row => row.mode === 'ios-touch' && row.fingerprint === A && row.status === 'failed'))
  finishAttempt(p, A, p.evidence(), false)
  assert.throws(() => beginFull(p.root, 'ios-smoke', native, A, process.pid, p.context()), /拒绝重复/)
  assert.throws(() => finishAttempt(p, A, p.evidence(), false), /拒绝重复/)
})

test('历史输入的构建失败仍要求重做，其他输入的新成功不覆盖该失败', (t) => {
  clock(t)
  const p = project(t),
    A = p.hash(),
    key = 'native-build/DictionaryTouch/Release'
  const failed = beginFull(p.root, 'ios-touch', p.evidence(), A, process.pid, p.context())
  startPhase(failed.run, { stage: 'build', coverage: [key] })
  finishFull(p.root, failed, new Error('controlled build failure'))
  p.write('app/src/view.vue', 'changed input')
  finishAttempt(p, p.hash(), p.evidence(target, { coverage: [caseKey(target), key] }), false)
  p.write('app/src/view.vue', 'fixture')
  assert.equal(p.hash(), A)
  assert.equal(needsPhaseRepair(p.root, key, environment), true)
})

test('场景名参与失败及成功证据，crud 不能修复 template-tie，也不能伪造场景覆盖', (t) => {
  clock(t)
  const p = project(t),
    H = p.hash(),
    native = 'NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection'
  const baseline = beginFull(p.root, 'ios-smoke', p.evidence(native), H, process.pid, p.context())
  finishFull(p.root, baseline)
  const failed = p.evidence('template-tie', { status: 'failed' })
  startPhase(failed.run, { stage: 'test', scenario: 'template-tie', coverage: failed.result.coverage })
  failed.result.failure = failureDetails({ root: p.root, run: failed.run }, failed.result.executedCases)
  assert.deepEqual(failed.result.failure.required, [scenarioKey('template-tie')])
  recordLocal(p.root, failed.run, failed.result)
  const unrelated = p.evidence('crud')
  requireEvidence(p.root, unrelated.run, inputHash(p.root), environment)
  assert.throws(() => beginFull(p.root, 'ios-smoke', unrelated, H, process.pid, p.context()), /template-tie/)
  const forged = p.evidence('crud', { coverage: [...unrelated.result.coverage, scenarioKey('template-tie')] })
  assert.throws(() => requireEvidence(p.root, forged.run, inputHash(p.root), environment), /未执行范围/)
  fs.writeFileSync(
    path.join(unrelated.run, 'test.log'),
    fs.readFileSync(path.join(unrelated.run, 'test.log'), 'utf8').replace('VERIFIED crud', 'VERIFIED merge')
  )
  unrelated.result.measurementSeal=partialSeal(unrelated.run,
    JSON.parse(fs.readFileSync(path.join(unrelated.run,'local-measurement.json'))),unrelated.result)
  fs.writeFileSync(path.join(unrelated.run,'result.json'),JSON.stringify(unrelated.result))
  assert.throws(() => requireEvidence(p.root, unrelated.run, inputHash(p.root), environment), /场景通过记录/)
  const repaired = p.evidence('template-tie')
  requireEvidence(p.root, repaired.run, inputHash(p.root), environment)
  const allowed = beginFull(p.root, 'ios-smoke', repaired, H, process.pid, p.context())
  finishFull(p.root, allowed)
})

test('产物登记：受控完整 CLI 成功和失败均登记 ios-full，保留原失败锁，不调用实际 Apple 工具', t => {
  const p = project(t), native = 'NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection'
  for (const exit of [0, 1]) {
    p.write('scripts/lib/ios-app-full.sh', '#!/bin/bash\nexit ' + exit + '\n')
    const result = p.run(['ios-smoke', '--from', p.evidence(native).run], { GITHUB_ACTIONS: 'false' })
    assert.equal(result.status, exit, result.stderr)
    const attempt = readState(p.root).attempts['ios-smoke']
    const index = JSON.parse(fs.readFileSync(path.join(p.root, '.local/ios/maintenance/artifacts.json')))
    const registered = index.records.find(row => row.path === path.relative(p.root, attempt.run))
    assert.equal(registered.kind, 'log')
    assert.equal(registered.state, 'ready')
    assert.equal(registered.failed, exit === 1)
    assert.equal(attempt.status, exit === 0 ? 'passed' : 'failed')
    assert.equal(JSON.parse(fs.readFileSync(path.join(attempt.run, 'result.json'))).status, attempt.status)
  }
})

test('受控真实关闭入口删除本轮缓存后成功收尾，重复关闭幂等，不操作宿主模拟器', t => {
  const p = project(t)
  const relative = path.relative(p.root, p.session)
  p.write(relative + '/DerivedData/build', 'controlled cache')
  registerArtifact(p.root, relative, { kind: 'session', active: false })
  registerArtifact(p.root, relative + '/DerivedData', { kind: 'cache', active: false })
  // Only this fixture's child process receives a synthetic platform; xcrun/Xcode
  // already resolve to project()'s tool doubles. Keep the real Linux refusal too.
  const linux = p.write('.local/platform-linux.mjs', "Object.defineProperty(process, 'platform', { value: 'linux' });\n")
  const darwin = p.write('.local/platform-darwin.mjs', "Object.defineProperty(process, 'platform', { value: 'darwin' });\n")
  const denied = p.run(['debug', 'close', '--session', p.session], {
    GITHUB_ACTIONS: 'false', NODE_OPTIONS: '--import=' + linux
  })
  assert.equal(denied.status, 1, denied.stderr)
  assert.match(denied.stderr, /原生调试需要 macOS/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(p.session, 'test-context.json'))).state, 'open')
  assert.equal(fs.readFileSync(path.join(p.session, 'DerivedData/build'), 'utf8'), 'controlled cache')
  for (let index = 0; index < 2; index++) {
    const result = p.run(['debug', 'close', '--session', p.session], {
      GITHUB_ACTIONS: 'false', NODE_OPTIONS: '--import=' + darwin
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(fs.readFileSync(path.join(p.session, 'test-context.json'))).state, 'closed')
    assert.equal(fs.existsSync(path.join(p.session, 'DerivedData')), false)
  }
})

test('多份证据逐份校验，拒绝重复/空集合/过多/旧输入回执', (t) => {
  const p = project(t),
    good = p.evidence(),
    another = p.evidence(ui('test07RestoreCandidates'))
  const read = (paths) => requireEvidenceSet(p.root, paths, inputHash(p.root), environment)
  assert.equal(read([good.run, another.run]).length, 2)
  assert.throws(() => read([]), /1 至 32/)
  assert.throws(() => read(Array(33).fill(good.run)), /1 至 32/)
  assert.throws(() => read([good.run, good.run]), /重复/)
  assert.throws(() => read([good.run, p.evidence(target, { inputHash: 'old' }).run]), /版本不符/)
})

test(
  '真实 CLI 合并跨层修复证据，各目标按自己的失败时间验证，单份/重复/无关证据拒绝',
  { timeout: 20000 },
  async (t) => {
    const p = project(t),
      native = 'NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection'
    p.write('scripts/lib/ios-app-full.sh', '#!/bin/bash\nexit 0\n')
    const from = (text) => text.match(/^EVIDENCE=(.+)$/m)[1]
    assert.equal(p.run(['ios-smoke', '--from', p.evidence(native).run]).status, 0)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const failed = p.evidence(native, { status: 'failed', failure: { required: [caseKey(native)] } })
    recordLocal(p.root, failed.run, failed.result)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const fixedNative = p.evidence(native)
    recordLocal(p.root, fixedNative.run, fixedNative.result)
    p.write('fail-local', 'controlled newer Vitest failure')
    assert.equal(
      p.run(['debug', 'check', '--check', 'app-tests', '--file', 'src/domain/money.spec.ts']).status,
      1
    )
    fs.unlinkSync(path.join(p.root, 'fail-local'))
    const fixedVitest = p.run([
      'debug',
      'check',
      '--check',
      'app-tests',
      '--file',
      'src/domain/money.spec.ts'
    ])
    assert.equal(fixedVitest.status, 0, fixedVitest.stderr)
    const nodeProof = from(fixedVitest.stdout)
    assert.match(p.run(['ios-smoke', '--from', fixedNative.run]).stderr, /app-test/)
    assert.match(p.run(['ios-smoke', '--from', nodeProof]).stderr, /testLedgerLifecycleAndProtection/)
    assert.match(p.run(['ios-smoke', '--from', nodeProof, '--from', nodeProof]).stderr, /重复/)
    const combined = p.run(['ios-smoke', '--from', fixedNative.run, '--from', nodeProof])
    assert.equal(combined.status, 0, combined.stderr)
    const attempt = readState(p.root).attempts['ios-smoke']
    assert.deepEqual(attempt.evidenceRuns, [fixedNative.run, nodeProof])
    assert.match(p.run(['ios-smoke', '--from', fixedNative.run, '--from', nodeProof]).stderr, /拒绝重复/)
  }
)

for (const mode of ['common', 'ios-build']) {
  test(`真实 ${mode} 入口保留阶段许可，耗时超标记录告警但继续执行`, { timeout: 15000 }, (t) => {
    const p = project(t)
    p.write(
      'scripts/lib/ios-app-full.sh',
      `#!/bin/bash
set -e
trap 'echo cleaned > cleanup-receipt; exit 143' TERM INT
node scripts/lib/ios-verification.mjs permit ${mode} "$MYBILL_FULL_ATTEMPT"
LOG="$MYBILL_FULL_ATTEMPT/build.log"
node scripts/lib/ios-verification.mjs phase ${mode} "$MYBILL_FULL_ATTEMPT" build check/app-build "$LOG"
node -e 'const fs=require("fs");const p=process.env.MYBILL_FULL_ATTEMPT+"/progress.json";const d=JSON.parse(fs.readFileSync(p));d.startedAt-=1500;d.budgetMs=1000;fs.writeFileSync(p,JSON.stringify(d))'
sleep 0.2
echo SHOULD_NOT_CONTINUE > continued
`
    )
    const result = p.run([mode])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stderr, /本次业务耗时告警/)
    assert.equal(fs.existsSync(path.join(p.root, 'cleanup-receipt')),false)
    assert.equal(fs.existsSync(path.join(p.root, 'continued')), true)
    assert.equal(fs.existsSync(path.join(p.base, 'ios-command.lock')), false)
    const run = fs.readdirSync(p.base).find((name) => name.startsWith('ios-command-'))
    const receipt = JSON.parse(fs.readFileSync(path.join(p.base, run, 'result.json')))
    assert.equal(receipt.scope, 'engineering')
    assert.equal(receipt.timings[0].timeoutWarnings[0].category,'business-timeout')
    const invocation=JSON.parse(fs.readFileSync(path.join(p.root,receipt.invocation)))
    assert.equal(invocation.timeoutWarnings.length,1,'任务结束统一汇总，不在命令中途反复输出')
    assert.equal(receipt.status, 'passed')
    assert.equal(receipt.timings[0].status, 'passed')
    assert.ok(receipt.timings[0].elapsedMs >= 1500)
    assert.equal(fs.existsSync(path.join(p.base, run, 'active.json')), false)
    assert.equal(readState(p.root).history.length, 0)
    assert.equal(Object.values(readState(p.root).engineeringAttempts)[0].status, 'passed')
  })
}

test('工程检查正常分阶段执行并保存耗时，错误模式许可被拒绝，不消耗完整验收次数', (t) => {
  const p = project(t)
  p.write(
    'scripts/lib/ios-app-full.sh',
    `#!/bin/bash
set -e
node scripts/lib/ios-verification.mjs permit common "$MYBILL_FULL_ATTEMPT"
if node scripts/lib/ios-verification.mjs permit ios-build "$MYBILL_FULL_ATTEMPT"; then exit 9; fi
node scripts/lib/ios-verification.mjs phase common "$MYBILL_FULL_ATTEMPT" build check/app-build "$MYBILL_FULL_ATTEMPT/build.log"
node scripts/lib/ios-verification.mjs phase common "$MYBILL_FULL_ATTEMPT" check check/resources/source "$MYBILL_FULL_ATTEMPT/resources.log"
`
  )
  const result = p.run(['common'])
  assert.equal(result.status, 0, result.stderr)
  const run = fs.readdirSync(p.base).find((name) => name.startsWith('ios-command-'))
  const receipt = JSON.parse(fs.readFileSync(path.join(p.base, run, 'result.json')))
  assert.equal(receipt.status, 'passed')
  assert.equal(receipt.commonChecks, undefined, '阶段测试不冒充完整公共检查或签发缓存能力')
  assert.deepEqual(
    receipt.timings.map((phase) => phase.stage),
    ['build', 'check']
  )
  assert.equal(readState(p.root).history.length, 0)
  assert.equal(Object.values(readState(p.root).engineeringAttempts)[0].status, 'passed')
  assert.equal(fs.existsSync(path.join(p.base, run, 'active.json')), false)
  assert.throws(() => requireEvidence(p.root, path.join(p.base, run), inputHash(p.root), environment))
})

test('公共命令外层收尾：内层通过后清理失败不得发布通过，主失败与清理异常同时保留', t => {
  for (const [exit, cleanupFailure] of [[0, false], [0, true], [1, true]]) {
    const p = project(t)
    p.write('scripts/lib/ios-app-full.sh', '#!/bin/bash\nexit ' + exit + '\n')
    if (cleanupFailure) {
      const file = 'scripts/lib/ios-artifacts.mjs'
      const original = fs.readFileSync(path.join(p.root, file), 'utf8')
      const signature = 'export function registerResultBundles(root, relative, failed) {'
      assert.ok(original.includes(signature))
      p.write(file, original.replace(signature, signature + '\nthrow new Error("CONTROLLED_CLEANUP_FAILURE")'))
    }
    const result = p.run(['common'], { GITHUB_ACTIONS: 'false' })
    assert.equal(result.status, exit || Number(cleanupFailure), result.stderr)
    const name = fs.readdirSync(p.base).find(name => name.startsWith('ios-invocation-'))
    const outer = JSON.parse(fs.readFileSync(path.join(p.base, name, 'result.json')))
    const inner = JSON.parse(fs.readFileSync(path.join(p.root, outer.common.run, 'result.json')))
    assert.equal(inner.status, exit ? 'failed' : 'passed')
    assert.equal(outer.status, exit || cleanupFailure ? 'failed' : 'passed')
    assert.equal(outer.cleanupCompleted, !cleanupFailure)
    const registered = Object.values(readState(p.root).engineeringAttempts)[0]
    assert.equal(registered.status, outer.status)
    if (cleanupFailure) {
      const old = { finishedAt: outer.startedAt, timings: [] }
      assert.throws(() => assertCommonFailureBarrier(p.root, old), /更新失败/)
      assert.match(registered.cleanupErrors.join('\n'), /CONTROLLED_CLEANUP_FAILURE/)
    }
    assert.ok(outer.finishedAt >= inner.finishedAt)
    assert.equal(fs.existsSync(path.join(p.base, 'ios-command.lock')), false, '前项收尾失败仍释放本轮锁')
    if (cleanupFailure) assert.match(outer.cleanupErrors.join('\n'), /CONTROLLED_CLEANUP_FAILURE/)
    if (exit) assert.ok(outer.error, '保留主执行失败，不由清理异常覆盖')
  }
})

test('完整失败后局部发现另一层故障，两层相关修复均须覆盖', (t) => {
  clock(t)
  const p = project(t)
  const H = p.hash()
  finishAttempt(p, H, p.evidence())
  const otherKey = 'app-test/src/domain/money.spec.ts#money sum'
  const failed = p.evidence(target, {
    status: 'failed',
    failure: { required: [otherKey] }
  })
  recordLocal(p.root, failed.run, failed.result)
  const fixedUi = p.evidence()
  assert.throws(() => finishAttempt(p, H, fixedUi, false), /app-test/)
  const fixedNode = {
    run: 'controlled-node-proof',
    result: { ...p.context(), coverage: [otherKey], completedAt: Date.now() }
  }
  const retry = finishAttempt(p, H, [fixedUi, fixedNode], false)
  assert.equal(retry.retry, 1)
})

test('首次完整验证也拒绝用无关绿色跳过已观察到的局部失败', (t) => {
  clock(t)
  const p = project(t)
  const H = p.hash()
  const failed = p.evidence('template-tie', {
    status: 'failed',
    failure: { required: [scenarioKey('template-tie')] }
  })
  recordLocal(p.root, failed.run, failed.result)
  assert.throws(
    () => beginFull(p.root, 'ios-smoke', p.evidence('crud'), H, process.pid, p.context()),
    /template-tie/
  )
  const allowed = beginFull(p.root, 'ios-smoke', p.evidence('template-tie'), H, process.pid, p.context())
  finishFull(p.root, allowed)
})

for (const mode of ['passed','direct','quiesced','closed','close-failed','quiesce-failed','quiesce-journal-failed','failed','journal-failed','invalid-terminal','wrong-terminal','expired','hard-expired','cancelled']) {
  test('模拟器启动预检不构建 App，无 Agent 自动倒计时，失败和取消只清理本次设备：' + mode, { timeout:20000 }, async t => {
    const p = project(t)
    const succeeds=['passed','direct','quiesced','closed','close-failed','quiesce-failed','quiesce-journal-failed','expired','hard-expired'].includes(mode), id = randomUUID(), sentinel = randomUUID()
    const state = p.write('.local/boot-state.json', JSON.stringify({ device:null }))
    const trace = p.write('.local/boot-trace.json','[]'), clockFile = p.write('.local/boot-clock','0')
    const ready = path.join(p.root,'.local/boot-waiting')
    const serviceReady=path.join(p.root,'.local/boot-service-ready')
    let helperPid
    t.after(()=>{if(helperPid)try{process.kill(helperPid,'SIGKILL')}catch(e){if(e.code!=='ESRCH')throw e}})
    const xcode=p.write('bin/xcodebuild', `#!${process.execPath}
const fs=require('node:fs'),file=${JSON.stringify(trace)},calls=JSON.parse(fs.readFileSync(file));calls.push(['xcodebuild',...process.argv.slice(2)]);fs.writeFileSync(file,JSON.stringify(calls));console.log('Xcode 27.0');
`)
    fs.chmodSync(xcode,0o755)
    const platform = p.write('.local/boot-platform.mjs', `import fs from 'node:fs';import {performance} from 'node:perf_hooks';
Object.defineProperty(process,'platform',{value:'darwin'});
if(['journal-failed','quiesce-journal-failed'].includes(${JSON.stringify(mode)})){
 const write=fs.writeFileSync;let injected=false;
 fs.writeFileSync=(file,data,...args)=>{
  if(!injected&&String(file).includes(${JSON.stringify(mode)}==='journal-failed'?'boot-readiness.json.':'boot-lifecycle.json.')){
   const value=JSON.parse(String(data));
   if(value.commands?.at(-1)?.status==='failed'||value.status==='failed'){injected=true;throw new Error('controlled boot journal failure')}
  }
  return write(file,data,...args);
 };
}
const original=performance.now.bind(performance);Object.defineProperty(performance,'now',{value:()=>original()+Number(fs.readFileSync(${JSON.stringify(clockFile)},'utf8'))});`)
    const executable = p.write('bin/xcrun', `#!${process.execPath}
const fs=require('node:fs'),a=process.argv.slice(2),file=${JSON.stringify(state)},trace=${JSON.stringify(trace)},clock=${JSON.stringify(clockFile)};
const state=JSON.parse(fs.readFileSync(file)),calls=JSON.parse(fs.readFileSync(trace));calls.push(a);fs.writeFileSync(trace,JSON.stringify(calls));
const save=()=>fs.writeFileSync(file,JSON.stringify(state));
if(a[0]!=='simctl')console.log('27.0');
else if(a[1]==='list'&&a[2]==='runtimes')console.log(JSON.stringify({runtimes:[{identifier:${JSON.stringify(RUNTIME)},isAvailable:true,buildversion:'TEST'}]}));
else if(a[1]==='list')console.log(JSON.stringify({devices:{[${JSON.stringify(RUNTIME)}]:[
{udid:${JSON.stringify(sentinel)},name:'OTHER_TASK',state:'Booted',deviceTypeIdentifier:${JSON.stringify(DEVICE_TYPE)}},...(state.device?[state.device]:[])]}}));
else if(a[1]==='create'){state.device={udid:${JSON.stringify(id)},name:a[2],deviceTypeIdentifier:a[3],state:'Shutdown',isAvailable:true};save();console.log(state.device.udid)}
else if(!state.device||a[2]!==state.device.udid)throw new Error('wrong ownership');
else if(a[1]==='bootstatus'){
if(a[3]!=='-b'||state.device.state!=='Shutdown')throw new Error('must boot and wait in one process');
state.device.state='Booting';
if(${JSON.stringify(succeeds)}){
 const script='require("node:fs").writeFileSync('+JSON.stringify(${JSON.stringify(serviceReady)})+',"ready");setInterval(()=>{},1000)';
 const child=require('node:child_process').spawn(process.execPath,['-e',script],{stdio:'ignore'});state.helperPid=child.pid;child.unref();
}
save();
if(['failed','journal-failed'].includes(${JSON.stringify(mode)}))process.exit(9);
if(${JSON.stringify(mode)}==='cancelled'){fs.writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>{},1000)}
else {
 if(${JSON.stringify(succeeds)}){
  const until=Date.now()+1000;while(!fs.existsSync(${JSON.stringify(serviceReady)})&&Date.now()<until)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
  if(!fs.existsSync(${JSON.stringify(serviceReady)}))throw new Error('successful boot killed device service');process.kill(state.helperPid,0);
 }
 state.device.state='Booted';save();if(${JSON.stringify(mode)}==='expired')fs.writeFileSync(clock,'14395000');if(${JSON.stringify(mode)}==='hard-expired')fs.writeFileSync(clock,'14440000');console.log('Monitoring boot status for '+state.device.name+' ('+(${JSON.stringify(mode)}==='wrong-terminal'?${JSON.stringify(sentinel)}:state.device.udid)+').\\n'+(${JSON.stringify(mode)}==='invalid-terminal'?'Status=0, isTerminal=NO\\n':'Status=4294967295, isTerminal=YES, Elapsed=00:01.\\n\\tFinished\\n'))}

}else if(a[1]==='shutdown'){if(['quiesce-failed','quiesce-journal-failed'].includes(${JSON.stringify(mode)}))process.exit(19);state.device.state='Shutdown';save()}
else if(a[1]==='delete'){if(${JSON.stringify(mode)}==='close-failed')process.exit(19);state.device=null;save()}
else throw new Error('unexpected simulator command');
`)
    fs.chmodSync(executable,0o755)
    let directProgram
    if(mode==='direct') {
      const original=fs.readFileSync(executable,'utf8')
      directProgram=p.write('bin/direct-simctl',original.replace('a=process.argv.slice(2)',"a=['simctl',...process.argv.slice(2)]"))
      fs.chmodSync(directProgram,0o755)
      fs.writeFileSync(executable,original.replace('const save=()=>',"if(a[0]==='simctl')throw new Error('unexpected SDK wrapper after resolution');\nconst save=()=>"))
      p.write('scripts/lib/ios-simctl.mjs',`export async function resolveSimctl(command,{firstLaunch=true}={}) {
        if(firstLaunch)await command('xcodebuild',['-checkFirstLaunchStatus']);
        return {program:${JSON.stringify(directProgram)},prefix:[],mode:'installed-binary'};
      }`)
    }
    const env = {NODE_OPTIONS:'--import='+platform,DEVELOPER_DIR:''}
    let child
    if (mode==='cancelled') {
      const isolated = {...process.env,...env,PATH:path.join(p.root,'bin')+path.delimiter+process.env.PATH}
      for (const key of ['MYBILL_EXECUTION_DEADLINE', 'MYBILL_EXECUTION_STOP_AT', 'MYBILL_PROCESS_SCOPE']) delete isolated[key]
      const processHandle = spawn(process.execPath,['scripts/ios-app.mjs','debug','create','--boot'],{
        cwd:p.root,env:isolated,stdio:['ignore','pipe','pipe']
      })
      let stdout='',stderr=''
      processHandle.stdout.on('data',b=>stdout+=b);processHandle.stderr.on('data',b=>stderr+=b)
      const ended = new Promise((resolve,reject)=>{processHandle.once('error',reject);processHandle.once('close',status=>resolve({status,stdout,stderr}))})
      try {
        const until=Date.now()+5000
        while(!fs.existsSync(ready)) {
          assert.ok(Date.now()<until,'boot status did not become ready')
          await new Promise(resolve=>setTimeout(resolve,20))
        }
        processHandle.kill('SIGTERM');child=await ended
      } finally {processHandle.kill('SIGKILL');await ended}
    } else child=p.run(['debug','create','--boot',...(['quiesced','closed','close-failed','quiesce-failed','quiesce-journal-failed'].includes(mode)?['--after-boot',['closed','close-failed'].includes(mode)?'close':'suspend']:[])],env)
    const calls=JSON.parse(fs.readFileSync(trace)), devices=JSON.parse(fs.readFileSync(state))
    helperPid=devices.helperPid
    assert.ok(calls.findIndex(a=>a[0]==='xcodebuild'&&a[1]==='-checkFirstLaunchStatus') < calls.findIndex(a=>a[1]==='create'))
    assert.ok(calls.some(a=>a[0]==='xcodebuild'&&a[1]==='-checkFirstLaunchStatus'))
    assert.equal(calls.filter(a=>a[1]==='bootstatus').length,1)
    assert.ok(!calls.some(a=>a[1]==='boot'),'不在冷启动期间第二次执行 SDK 包装器')
    assert.ok(calls.some(a=>JSON.stringify(a)===JSON.stringify(['simctl','bootstatus',id,'-b'])))
    assert.ok(calls.filter(a=>['boot','bootstatus','shutdown','delete'].includes(a[1])).every(a=>a[2]===id))
    const folders=fs.readdirSync(p.base).filter(name=>name.startsWith('ios-debug-')&&path.join(p.base,name)!==p.session)
    assert.equal(folders.length,1)
    const readiness=JSON.parse(fs.readFileSync(path.join(p.base,folders[0],'boot-readiness.json')))
    assert.equal(readiness.scope,'environment');assert.equal(readiness.budgetMs,null)
    assert.equal(readiness.schema,4);assert.equal(readiness.startupMode,'bootstatus-b')
    if(mode==='direct')assert.ok(readiness.commands.every(step=>step.program===directProgram),'启动及状态核对均绕过 SDK 包装器')
    assert.ok(readiness.commands.every(step=>step.pid>1 || step.status==='failed'))
    if(succeeds)assert.deepEqual(readiness.commands.map(x=>[x.stage,x.status]),[['verify-device','passed'],['boot-ready','passed']])
    if(mode==='failed')assert.equal(readiness.stage,'boot-ready')
    if(['quiesced','closed','close-failed','quiesce-failed','quiesce-journal-failed'].includes(mode)) {
      const session=path.join(p.base,folders[0]),life=JSON.parse(fs.readFileSync(path.join(session,'boot-lifecycle.json')))
      assert.equal(life.simulatorId,id);assert.equal(life.runId,readiness.runId);assert.equal(life.budgetMs,120000)
      if(mode.startsWith('quiesce-')||mode==='close-failed'){assert.notEqual(child.status,0);assert.doesNotMatch(child.stdout,/^SESSION=/m);assert.match(child.stderr,/exit=19/);if(mode==='quiesce-journal-failed')assert.match(child.stderr,/controlled boot journal failure/);else assert.equal(life.status,'failed')}
      else {assert.equal(child.status,0,child.stderr);assert.equal(life.status,'passed');assert.equal(devices.device?.state,mode==='closed'?undefined:'Shutdown');
        assert.deepEqual(life.commands.map(x=>x.operation),mode==='closed'?['delete']:['shutdown']);assert.ok(life.commands.every(x=>x.pid>1&&x.exit===0));
        const afterBoot=calls.slice(calls.findIndex(a=>a[1]==='bootstatus')+1);assert.ok(!afterBoot.some(a=>a[1]==='list'||a[0]==='xcodebuild'),'启动后收尾复用工具和身份，不重走前置或查询')}
    } else if(succeeds) {
      assert.equal(child.status,0,child.stderr);assert.match(child.stdout,/SESSION=/)
      assert.equal(devices.device.state,'Booted');assert.equal(readiness.status,'passed')
      assert.equal(readiness.initialDevice.state,'Shutdown')
      const bootIndex=calls.findIndex(a=>a[1]==='bootstatus')
      assert.ok(!calls.slice(bootIndex+1).some(a=>a[1]==='list'),'就绪后不重新启动查询客户端')
      const alive=spawnSync('ps',['-p',String(helperPid),'-o','stat='],{encoding:'utf8'})
      assert.equal(alive.status,0);assert.ok(!alive.stdout.trim().startsWith('Z'),'成功交接后的设备服务仍存活')
      if(mode==='direct') {
        const session=path.join(p.base,folders[0]),before=JSON.parse(fs.readFileSync(trace)).filter(a=>a[0]==='xcodebuild').length
        const closed=p.run(['debug','close','--session',session],env)
        assert.equal(closed.status,0,closed.stderr)
        assert.equal(JSON.parse(fs.readFileSync(trace)).filter(a=>a[0]==='xcodebuild').length,before)
        assert.equal(JSON.parse(fs.readFileSync(state)).device,null)
        assert.ok(!JSON.parse(fs.readFileSync(trace)).slice(calls.length).some(a=>a[1]==='shutdown'),'Booted 会话销毁复用 delete 自带关闭，不叠加 shutdown 客户端')
        const invocations=fs.readdirSync(p.base).filter(n=>n.startsWith('ios-invocation-')).map(n=>JSON.parse(fs.readFileSync(path.join(p.base,n,'result.json'))))
        const report=invocations.find(v=>v.mode==='debug close')
        assert.equal(report.status,'passed');assert.equal(report.command.program,directProgram)
        assert.ok(report.command.pid>1);assert.equal(report.command.status,'exited');assert.equal(report.command.exit,0)
      }
    } else {
      assert.notEqual(child.status,0);assert.doesNotMatch(child.stdout,/^SESSION=|^EVIDENCE=/m)
      assert.equal(readiness.status,'failed')
      if (mode === 'hard-expired') {
        assert.equal(devices.device.udid,id)
        assert.ok(fs.existsSync(path.join(p.base,folders[0],'creating.json')), '到硬截止保留归属，不追加新的补偿窗口')
        assert.ok(!calls.some(a=>a[1]==='shutdown'||a[1]==='delete'))
      } else assert.equal(devices.device,null)
      if(mode==='journal-failed')assert.match(readiness.error,/controlled boot journal failure/)
      if(mode !== 'hard-expired') assert.ok(calls.some(a=>a[1]==='shutdown')&&calls.some(a=>a[1]==='delete'))
      assert.match(readiness.error, ['expired','hard-expired'].includes(mode) ? /超时|截止/ : ['failed','journal-failed'].includes(mode) ? /exit=9/ : ['invalid-terminal','wrong-terminal'].includes(mode) ? /原生启动成功终态/ : /取消|SIGTERM|143/)
    }
    assert.equal(fs.existsSync(path.join(p.root,'app/dist')),false,'环境预检不编译 App')
  })
}

test('T15 完整规模 CLI 在校验前传入结束阶段，拒绝后不发布成功回执', { timeout:15000 }, t => {
  const p = project(t)
  // 只替换昂贵的规模执行与校验边界，真实 CLI 负责阶段归集、调用顺序及回执。
  // 报告内容规则另由 ios-delivery 的真实 validateScenario 回归覆盖。
  p.write('scripts/lib/ios-scale-run.mjs', `
import { startPhase } from './ios-verification.mjs'
export async function runScaleSimulator({run,selected}) {
  for (const id of selected.cases) startPhase(run,{stage:'test',coverage:['case/'+id]})
  return {sourceHash:'controlled-scale-source'}
}
export function readScaleCold() { throw new Error('unexpected cold log read') }
`)
  p.write('scripts/lib/ios-scenario-evidence.mjs', `
import fs from 'node:fs'
import path from 'node:path'
export function validateScenario(root,scenario,result) {
  fs.writeFileSync(path.join(root,'validation-input.json'),JSON.stringify({scenario,result}))
  if (fs.existsSync(path.join(root,'reject-report'))) throw new Error('CONTROLLED_REPORT_REJECTED')
}
`)
  const platform = p.write('platform.mjs', "Object.defineProperty(process,'platform',{value:'darwin'});\n")
  const run = name => p.run(['debug','run','--session',p.session,'--scenario',name],{
    NODE_OPTIONS:'--import='+platform, DEVELOPER_DIR:''
  })
  for (const count of [10000,100000]) {
    const name = 'scale-'+count, child = run(name)
    assert.equal(child.status,0,child.stderr)
    const directory = child.stdout.match(/^EVIDENCE=(.+)$/m)?.[1]
    assert.ok(directory,child.stdout)
    const observed = JSON.parse(fs.readFileSync(path.join(p.root,'validation-input.json')))
    const result = JSON.parse(fs.readFileSync(path.join(directory,'result.json')))
    const registration = JSON.parse(fs.readFileSync(path.join(directory,'local-measurement.json')))
    assert.equal(registration.kind,'capacity')
    assert.equal(registration.target,name)
    assert.deepEqual(readState(p.root).capacityAttempts[path.relative(p.root,directory)],registration,
      '真实 CLI 在执行前登记原始范围与外层命令，不补造终态关联')
    const terminal=JSON.parse(fs.readFileSync(path.join(p.root,registration.invocation)))
    assert.equal(terminal.ownerPid,registration.ownerPid)
    assert.equal(terminal.status,'passed')
    assert.equal(observed.scenario,name)
    assert.ok(observed.result.timings?.length,'共享校验器收到阶段记录，不能依赖 finally 事后补齐')
    assert.deepEqual(observed.result.timings,result.timings)
    for (const id of selection('--scenario',name,[]).cases) {
      const phase = observed.result.timings.find(x=>x.coverage.includes('case/'+id))
      assert.equal(phase?.status,'passed',id)
      assert.ok(phase.finishedAt>=phase.startedAt && phase.finishedAt<=observed.result.completedAt,id)
    }
    assert.equal(result.status,'passed')
  }
  p.write('reject-report','controlled report rejection')
  const rejected = run('scale-10000')
  assert.equal(rejected.status,1,rejected.stderr)
  assert.match(rejected.stderr,/CONTROLLED_REPORT_REJECTED/)
  assert.doesNotMatch(rejected.stdout,/^EVIDENCE=|容量局部观测通过/m)
  const directory = rejected.stdout.match(/^证据：(.+)$/m)?.[1]
  const result = JSON.parse(fs.readFileSync(path.join(directory,'result.json')))
  assert.equal(result.status,'failed')
  assert.match(result.error,/CONTROLLED_REPORT_REJECTED/)
  const measured=JSON.parse(fs.readFileSync(path.join(directory,'local-measurement.json')))
  assert.equal(JSON.parse(fs.readFileSync(path.join(p.root,measured.invocation))).status,'failed')
  assert.deepEqual(readState(p.root).capacityAttempts[path.relative(p.root,directory)],measured,
    '失败后仍保留原始登记，不改写成成功或删除')
})

test('完整触摸每组停止后重新查询沙盒，迁移不沿用旧回读路径，停止/查询失败均阻断', t => {
  const p = project(t), shell = fs.readFileSync(path.join(p.root, 'scripts/lib/ios-app-full.sh'), 'utf8')
  const body = shell.match(/    stop_owned_app\(\) \{([\s\S]*?)\n    \}/)?.[1]
  assert.ok(body)
  const xcrun = p.write('bin/xcrun', '#!/bin/sh\n' + `
if [ "$2" = terminate ]; then
 if [ -f fail-stop ]; then exit 9; fi
 if [ -f no-host ]; then echo 'found nothing to terminate' >&2; exit 3; fi
elif [ "$2" = get_app_container ]; then
 if [ -f fail-query ]; then exit 9; fi
 cat current-container
fi
`)
  fs.chmodSync(xcrun, 0o755)
  const run = () => spawnSync('bash', ['-s'], { cwd: p.root, encoding: 'utf8', env: { ...process.env,
    PATH: path.join(p.root, 'bin') + path.delimiter + process.env.PATH }, input: `set -euo pipefail
SIMULATOR_ID=owned-test-device
APP_CONTAINER=old-container
stop_owned_app() {${body}
}
stop_owned_app stop.log
printf 'READBACK=%s\\n' "$APP_CONTAINER"
` })
  for (const group of ['entry', 'personal', 'lifecycle', 'query', 'report']) {
    p.write('current-container', 'migrated-' + group)
    const result = run()
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, new RegExp('READBACK=migrated-' + group))
  }
  p.write('no-host', '')
  assert.equal(run().status, 0, '已结束宿主的明确 ESRCH 仍可回读当前路径')
  for (const flag of ['fail-stop', 'fail-query']) {
    p.write(flag, '')
    const rejected = run()
    assert.notEqual(rejected.status, 0)
    assert.doesNotMatch(rejected.stdout, /READBACK=/)
    fs.unlinkSync(path.join(p.root, flag))
  }
})

test('App 与 runner 分开计时，明确耗时目标只告警且非法计时拒绝', t => {
  const p = project(t), run = fs.mkdtempSync(path.join(p.base, 'ios-full-'))
  let time = 0
  t.mock.method(Date, 'now', () => time)
  const observer = observeFull({ run, root: p.root }, { now: () => time })
  startPhase(run, { stage: 'install', coverage: ['native-install/DictionaryTouch/Release/app'] })
  time = 70000
  observer.poll()
  startPhase(run, { stage: 'install', coverage: ['native-install/DictionaryTouch/Release/runner'], budgetMs: 50000 })
  time = 120001
  assert.doesNotThrow(() => observer.poll())
  assert.equal(observer.timeoutWarnings.length,1)
  startPhase(run, { stage: 'install', coverage: ['native-install/DictionaryTouch/Release/runner'], budgetMs: -1 })
  assert.throws(() => observer.poll(), /预算不合法/)
})

for (const phase of ['build', 'install', 'initialize']) {
  test(`完整 ${phase} 失败后的相关局部成功恢复缓存，失败锁和复验次数仍保留`, (t) => {
    clock(t)
    const p = project(t)
    const H = p.hash()
    const key = `native-${phase}/App/Debug`
    const native = 'NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection'
    const old = p.evidence(native)
    const full = beginFull(p.root, 'ios-smoke', old, H, process.pid, p.context())
    startPhase(full.run, { stage: phase, coverage: [key] })
    finishFull(p.root, full, new Error('controlled full phase failure'))
    const check = () => needsPhaseRepair(p.root, key, environment)
    assert.equal(check(), true)
    for (const overrides of [
      { coverage: ['native-build/DictionaryTouch/Release'] },
      { completedAt: full.startedAt - 1 },
      { inputHash: 'old-input' },
      { environment: 'another-runtime' },
      { scope: 'engineering' }
    ]) {
      const unrelated = p.evidence(native, { coverage: [caseKey(native), key], ...overrides })
      recordLocal(p.root, unrelated.run, unrelated.result)
      assert.equal(check(), true)
    }
    const repaired = p.evidence(native, { coverage: [caseKey(native), key] })
    recordLocal(p.root, repaired.run, repaired.result)
    assert.equal(check(), false)
    const older = p.evidence(native, { coverage: [caseKey(native), key], completedAt: full.startedAt - 1 })
    recordLocal(p.root, older.run, older.result)
    assert.equal(check(), false)
    assert.equal(readState(p.root).attempts['ios-smoke'].status, 'failed')
    assert.doesNotThrow(() => beginFull(p.root, 'ios-touch', repaired, H, process.pid, p.context()))
    assert.equal(readState(p.root).attempts['ios-smoke'].status, 'failed')
    assert.throws(() => beginFull(p.root, 'ios-smoke', old, H, process.pid, p.context()), /相关局部/)
    p.write('app/src/view.vue', 'another input')
    assert.equal(check(), true)
    p.write('app/src/view.vue', 'fixture')
    assert.equal(check(), false)
    const retry = beginFull(p.root, 'ios-smoke', repaired, H, process.pid, p.context())
    startPhase(retry.run, { stage: phase, coverage: [key] })
    finishFull(p.root, retry, new Error('same phase failed again'))
    assert.equal(check(), true)
    const fixedAgain = p.evidence(native, { coverage: [caseKey(native), key] })
    recordLocal(p.root, fixedAgain.run, fixedAgain.result)
    assert.equal(check(), false)
    assert.throws(
      () => beginFull(p.root, 'ios-smoke', fixedAgain, H, process.pid, p.context()),
      /初验及一次复验/
    )
  })
}

test('普通执行不设整轮倒计时，系统中断期限独立保留', () => {
  for (const mode of ['debug','ios-smoke','ios-recovery','ios-touch','common','ios-build']) assert.equal(totalBudgetFor(mode), Infinity)
  for (const stage of ['build','install','boot','initialize','check','startup','testCase']) assert.equal(budgets[stage], Infinity)
  assert.equal(budgets.interruption,120000)
  let elapsed = 0
  const deadline = createDeadline(undefined, {now:()=>elapsed,env:{MYBILL_EXECUTION_DEADLINE:'1'}})
  elapsed = 100000000
  assert.equal(deadline.remaining(),Infinity)
  assert.equal(deadline.snapshot().budgetMs,null)
})

test('旧程序整轮变量不再控制 Agent 任务，真实 CLI 保留耗时', t => {
  const p = project(t)
  p.write('scripts/lib/ios-app-full.sh', '#!/bin/bash\nexit 0\n')
  const proof = p.evidence('NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection')
  const expiresAt = Date.now() + 3600000
  const result = scopedClockRun(p, ['ios-smoke', '--from', proof.run], {
    DEVELOPER_DIR: '/controlled/sdk',
    NODE_OPTIONS: '--import=' + virtualClock(p, { syntax:0, toolchain:0, body:0 }),
    MYBILL_EXECUTION_DEADLINE: String(expiresAt),
    MYBILL_EXECUTION_STOP_AT: String(expiresAt - 10000)
  })
  assert.equal(result.status, 0, result.stderr)
  const receipt = clockInvocation(p, result)
  assert.equal(receipt.deadline.expiresAt,null)
  assert.equal(receipt.deadline.budgetMs,null)
})

for (const mode of ['ios-smoke','ios-touch']) {
  test(`真实 CLI 慢前置不误记功能失败，不安装整轮自动终止器：${mode}`, {timeout:15000}, t => {
    const p = project(t)
    p.write('scripts/lib/ios-app-full.sh','#!/bin/bash\nexit 0\n')
    const proof = p.evidence(mode === 'ios-touch' ? target : 'NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection')
    const result = scopedClockRun(p,[mode,'--from',proof.run], {DEVELOPER_DIR:'/controlled/sdk',
      NODE_OPTIONS:'--import='+virtualClock(p,{syntax:4000000,toolchain:4000000,body:4000000})})
    assert.equal(result.status,0,result.stderr)
    const receipt = clockInvocation(p,result)
    assert.equal(receipt.deadline.budgetMs,null)
    assert.ok(receipt.deadline.elapsedMs > 14_400_000)
    assert.equal(receipt.status,'passed')
    assert.equal(fs.existsSync(path.join(p.base,'ios-command.lock')),false)
  })
}

test('工程失败屏障修复：common 与 ios-build 新失败阻断旧公共成功，后续同输入成功不删除历史', t => {
  for (const mode of ['common', 'ios-build']) {
    const p = project(t)
    p.write('scripts/lib/ios-app-full.sh', `#!/bin/bash
set -e
node scripts/lib/ios-verification.mjs phase ${mode} "$MYBILL_FULL_ATTEMPT" build check/app-build "$MYBILL_FULL_ATTEMPT/build.log"
if [ -f fail-engineering ]; then exit 1; fi
`)
    const input = inputHash(p.root), time = Date.now() - 1000
    const old = { finishedAt: time + 1, timings: [{ status: 'passed', coverage: ['check/app-build'], startedAt: time, finishedAt: time + 1 }] }
    assert.doesNotThrow(() => assertCommonFailureBarrier(p.root, old, input))
    p.write('fail-engineering', 'controlled')
    assert.equal(p.run([mode]).status, 1)
    assert.throws(() => assertCommonFailureBarrier(p.root, old, input), /更新失败/)
    const failed = Object.values(readState(p.root).engineeringAttempts)
    assert.equal(failed.length, 1)
    assert.equal(failed[0].status, 'failed')
    assert.deepEqual(failed[0].required, ['check/app-build'])
    assert.equal(readState(p.root).history.length, 0, '工程失败不消耗完整尝试次数')
    fs.rmSync(path.join(p.root, 'fail-engineering'))
    assert.equal(p.run([mode]).status, 0)
    assert.equal(Object.values(readState(p.root).engineeringAttempts).filter(row => row.status === 'failed').length, 1)
    assert.throws(() => assertCommonFailureBarrier(p.root, old, input), /更新失败/, '较晚消费不刷新旧成功的阶段时间')
    const latest = Object.values(readState(p.root).engineeringAttempts).find(row => row.status === 'passed')
    const actual = JSON.parse(fs.readFileSync(path.join(latest.run, 'result.json')))
    assert.doesNotThrow(() => assertCommonFailureBarrier(p.root, actual, input))
  }
})

test('公共工程终态写入失败保留失败或未完成屏障，仍释放本轮锁且内层绿色不能自修复', t => {
  for (const persistent of [false, true]) {
    const p = project(t)
    p.write('scripts/lib/ios-app-full.sh', `#!/bin/bash
node scripts/lib/ios-verification.mjs phase common "$MYBILL_FULL_ATTEMPT" build check/app-build "$MYBILL_FULL_ATTEMPT/build.log"
`)
    const preload = p.write('.local/fail-state.mjs', `import fs from 'node:fs';
const rename=fs.renameSync; let count=0;
fs.renameSync=function(from,to,...rest){
 if(String(to).endsWith('/ios-verification-state.json')&&++count>1&&(${persistent}||count===2))
   throw new Error('CONTROLLED_STATE_PUBLISH_FAILURE');
 return rename.call(this,from,to,...rest);
};\n`)
    const executed = p.run(['common'], { NODE_OPTIONS: '--import=' + preload })
    assert.equal(executed.status, 1, executed.stderr)
    assert.match(executed.stderr, /CONTROLLED_STATE_PUBLISH_FAILURE/)
    assert.equal(fs.existsSync(path.join(p.base, 'ios-command.lock')), false)
    const registered = Object.values(readState(p.root).engineeringAttempts)[0]
    assert.equal(registered.status, persistent ? 'running' : 'failed')
    const inner = JSON.parse(fs.readFileSync(path.join(registered.run, 'result.json')))
    const outer = JSON.parse(fs.readFileSync(path.join(p.root, inner.invocation)))
    assert.equal(inner.status, 'passed')
    assert.equal(outer.status, 'failed')
    assert.match(outer.cleanupErrors.join('\n'), /CONTROLLED_STATE_PUBLISH_FAILURE/)
    assert.throws(() => assertCommonFailureBarrier(p.root, inner), /更新失败|未完成/)
  }
})

test('工程登记完整前置：新失败、取消和未完成要求对应真实较晚阶段，拒绝旧阶段与无关绿色', t => {
  clock(t)
  for (const status of ['failed', 'cancelled', 'running']) {
    for (const target of ['check/app-build', 'native-build/App/Release', 'check/resources/device']) {
      const p = project(t), old = p.evidence()
      const attempt = { mode: 'ios-build', run: path.join(p.base, 'ios-command-negative'), ownerPid: process.pid,
        inputHash: inputHash(p.root), startedAt: Date.now() }
      if (status === 'running') registerEngineering(p.root, attempt)
      else registerEngineering(p.root, attempt, { status: 'failed', failure: { required: [target] } },
        { status: 'failed', cancelled: status === 'cancelled', finishedAt: Date.now() })
      const before = readState(p.root)
      assert.throws(() => beginFull(p.root, 'ios-touch', old, p.hash(), process.pid, p.context()), /相关局部/)
      assert.deepEqual(readState(p.root), before, '前置拒绝不消耗完整次数，也不修改失败登记')
      const targets = status === 'running' ? [...new Set(requiredModePhases('ios-build').map(([, key]) => key))] : [target]
      const time = Date.now()
      const fixed = { run: 'controlled-engineering-repair', result: { ...p.context(), status: 'passed', coverage: targets,
        completedAt: time + 2, timings: targets.map(key => ({ status: 'passed', coverage: [key],
          startedAt: attempt.startedAt - 1, finishedAt: time + 1 })) } }
      assert.throws(() => beginFull(p.root, 'ios-touch', [old, fixed], p.hash(), process.pid, p.context()), /相关局部/)
      for (const phase of fixed.result.timings) phase.startedAt = time
      const full = beginFull(p.root, 'ios-touch', [old, fixed], p.hash(), process.pid, p.context())
      assert.equal(full.retry, 0)
      assert.deepEqual(readState(p.root).engineeringAttempts, before.engineeringAttempts)
    }
  }
})

test('工程登记完整前置：已有完整成功后新故障独立计次，多目标按各自失败时间修复', t => {
  clock(t)
  const p = project(t), fingerprint = p.hash(), old = p.evidence()
  const initial = finishAttempt(p, fingerprint, old, false)
  const failures = []
  const repairs = []
  for (const [index, target] of ['check/app-build', 'check/resources/device'].entries()) {
    const attempt = { mode: 'ios-build', run: path.join(p.base, 'ios-command-negative' + index), ownerPid: process.pid,
      inputHash: inputHash(p.root), startedAt: Date.now() }
    const completedAt = Date.now()
    registerEngineering(p.root, attempt, { status: 'failed', failure: { required: [target] } },
      { status: 'failed', finishedAt: completedAt })
    failures.push(attempt)
    assert.throws(() => beginFull(p.root, 'ios-touch', [old, ...repairs], fingerprint, process.pid, p.context()), /相关局部/)
    const time = Date.now()
    repairs.push({ run: 'controlled-repair-' + index, result: { ...p.context(), status: 'passed', coverage: [target],
      completedAt: time, timings: [{ status: 'passed', coverage: [target], startedAt: time, finishedAt: time }] } })
  }
  const records = readState(p.root).engineeringAttempts
  const retry = beginFull(p.root, 'ios-touch', [old, ...repairs], fingerprint, process.pid, p.context())
  assert.equal(retry.retry, 0, '新故障不消费原完整事件的复验次数')
  assert.equal(retry.incident, 'local:' + failures[0].run)
  assert.deepEqual(readState(p.root).engineeringAttempts, records)
  assert.equal(readState(p.root).history.find(row => row.run === initial.run).status, 'passed')
})
