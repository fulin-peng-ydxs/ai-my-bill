import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { controlInputs, inputHash, verificationHash, readState, writeJson, finishFull, beginFull } from '../lib/ios-verification.mjs'
import { publishTouchCheckpoint, readTouchResume, restoreTouchCheckpoint, validateTouchReuse, touchStages } from '../lib/ios-touch-checkpoints.mjs'
import { touchStageCases, readTouchInputs } from '../lib/ios-touch-inputs.mjs'
import { fileURLToPath } from 'node:url'
import { suiteMeasurement } from '../lib/ios-execution-inputs.mjs'

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-touch-checkpoint-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (relative, value) => {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 })
    return file
  }
  fs.mkdirSync(path.join(root, 'scripts/lib'), { recursive: true })
  write('scripts/lib/fixture.mjs', '')
  for (const relative of controlInputs) if (relative !== 'scripts/lib') write(relative, 'fixture')
  for (const relative of ['app/src', 'app/native-tests', 'app/test-support', 'app/ios/App'])
    fs.mkdirSync(path.join(root, relative), { recursive: true })
  for (const relative of ['app/package.json', 'app/package-lock.json', 'app/capacitor.config.ts',
    'app/vite.config.ts', 'app/tsconfig.json', 'app/tsconfig.tools.json', 'scripts/normalize-capacitor-spm.mjs']) write(relative, '{}')
  const base = '.local/ios/tmp/ai-agent', session = path.join(root, base, 'ios-debug-Owned')
  const runId = randomUUID(), simulatorId = randomUUID(), now = Date.now() - 10000
  write(base + '/ios-debug-Owned/test-context.json', { kind: 'ios-debug', schema: 1, state: 'open',
    runId, simulatorId, appId: 'com.mybill.offline', name: '我的账单调试-' + runId })
  const source = path.join(root, base, 'ios-full-Source'), native = path.join(root, base, 'native-Source')
  fs.mkdirSync(source); fs.mkdirSync(native)
  const container = path.join(root, 'CoreSimulator/Devices', simulatorId, 'data/Containers/Data/Application', randomUUID())
  fs.mkdirSync(path.join(container, 'Library/OfflineLedger'), { recursive: true })
  fs.mkdirSync(path.join(container, 'Documents'), { recursive: true })
  const db = new DatabaseSync(path.join(container, 'Library/OfflineLedger/ledgerSQLite.db'))
  db.exec("CREATE TABLE ledger_meta(singleton INTEGER PRIMARY KEY,dataset_id TEXT,initialized INTEGER); INSERT INTO ledger_meta VALUES(1,'owned-dataset',1)")
  db.close()
  fs.writeFileSync(path.join(container, 'Documents/file.txt'), 'before')
  const app = path.join(root, 'App.app'); fs.mkdirSync(app); fs.writeFileSync(path.join(app, 'App'), 'same bundle')
  let phaseIndex = 0
  const phase = (name, stage, coverage, content, expectedFailure = false) => {
    const log = path.join(native, name + '.log'); fs.writeFileSync(log, content)
    const startedAt = now + phaseIndex++ * 10
    return { id: randomUUID(), stage, coverage: [coverage], log, expectedFailure,
      startedAt, finishedAt: startedAt + 1, elapsedMs: 1, status: 'passed' }
  }
  const phases = [phase('touch-reject-ui', 'test', 'guard', 'expected rejection', true)]
  write(base + '/native-Source/touch-guard-receipts.log', 'hosted -> owned-context-missing -> xcodebuild=65 -> businessRowsUnchanged\nui -> owned-context-missing -> xcodebuild=65 -> businessRowsUnchanged\n')
  write(base + '/native-Source/touch-fixture.json', { controlled: true })
  const original = { mode: 'ios-touch', status: 'running', run: source, ownerPid: process.pid,
    startedAt: now, inputHash: inputHash(root), fingerprint: verificationHash(root, 'fixture'), environment: 'fixture',
    invocation: base + '/ios-invocation-Source/result.json' }
  const state = { schema: 2, attempts: { 'ios-touch': original }, history: [original], localFailures: {}, cacheRepairs: {} }
  const save = () => write(base + '/ios-verification-state.json', state)
  save(); write(base + '/ios-command.lock/owner.json', { pid: process.pid })
  write(base + '/ios-full-Source/timings.json', phases)
  const capture = stage => publishTouchCheckpoint(root, source, native, stage, session, container, app)
  const finish = async (failedTarget = 'case/DictionaryUITests/DictionaryTouchTests/test09MergeConfirm') => {
    await new Promise(resolve => setTimeout(resolve, 2))
    original.touchCheckpoint = readState(root).attempts['ios-touch'].touchCheckpoint
    Object.assign(original, { status: 'failed', finishedAt: Date.now(), timings: phases, failure: { required: [failedTarget] } })
    write(base + '/ios-full-Source/result.json', original); save()
    write(original.invocation, { scope: 'invocation', mode: 'ios-touch', status: 'failed', ownerPid: process.pid,
      cleanupCompleted: true, finishedAt: Date.now(), startedAt: now })
    return readTouchResume(root, source, session, original.fingerprint, original.environment)
  }
  return { root, base, source, native, session, container, app, phases, original, state, write, save, phase, capture, finish }
}

test('续验实现变更使完整触摸输入失效，不扩散到 SQLite 测量输入', t => {
  const f = fixture(t)
  f.write('scripts/lib/ios-touch-checkpoints.mjs', 'export const protocol = 1')
  const touch = () => suiteMeasurement(f.root, { kind: 'full', mode: 'ios-touch' })
  const native = () => suiteMeasurement(f.root, { kind: 'full', mode: 'ios-smoke' })
  const before = [touch(), native()]
  f.write('scripts/lib/ios-touch-checkpoints.mjs', 'export const protocol = 2')
  assert.notEqual(touch(), before[0])
  assert.equal(native(), before[1])
})

test('阶段续验保留旧失败及原阶段时间，只恢复受管合成账本与夹具', async t => {
  const f = fixture(t), checkpoint = f.capture('prepared'), binding = await f.finish()
  const oldResult = fs.readFileSync(path.join(f.source, 'result.json'))
  const oldState = readState(f.root)
  assert.equal(binding.stage, 'prepared')
  const destination = path.join(f.root, f.base, 'ios-full-Next'), native = path.join(f.root, f.base, 'native-Next')
  fs.mkdirSync(destination); fs.mkdirSync(native)
  const next = { ...f.original, status: 'running', run: destination, touchResume: binding, startedAt: Date.now() }
  f.state.attempts['ios-touch'] = next; f.state.history.push(next); f.save()
  fs.writeFileSync(path.join(f.container, 'Documents/file.txt'), 'failed-stage-change')
  assert.equal(restoreTouchCheckpoint(f.root, destination, native, f.container, f.app), 'prepared')
  assert.equal(fs.readFileSync(path.join(f.container, 'Documents/file.txt'), 'utf8'), 'before')
  const timings = JSON.parse(fs.readFileSync(path.join(destination, 'timings.json')))
  assert.equal(timings[0].startedAt, checkpoint.phases[0].startedAt)
  assert.ok(timings[0].touchReusedFrom)
  validateTouchReuse(f.root, { ...next, timings })
  assert.deepEqual(fs.readFileSync(path.join(f.source, 'result.json')), oldResult)
  assert.deepEqual(readState(f.root).history[0], oldState.history[0], '旧完整失败不被覆盖或改为成功')
  assert.equal(fs.existsSync(path.join(native, 'touch-fixture.json')), true)
})

test('已完成触摸按原源码只读核验，真实续验不能借旧视图且较新失败仍阻断', async t => {
  const f = fixture(t)
  f.capture('prepared')
  const binding = await f.finish()
  const meta = JSON.parse(fs.readFileSync(path.join(f.root,binding.checkpoint,'checkpoint.json')))
  const completed = {...f.original,touchResume:binding,
    timings:meta.phases.map(phase=>({...phase,touchReusedFrom:binding.checkpoint}))}
  const original = fs.readFileSync(path.join(f.source,'result.json'))
  f.write('scripts/lib/fixture.mjs','// consumer-only source changed')
  assert.doesNotThrow(()=>validateTouchReuse(f.root,completed,0,meta.sourceInputs))
  assert.throws(()=>readTouchResume(f.root,f.source,f.session,f.original.fingerprint,f.original.environment,0,
    meta.sourceInputs,{verificationSource:meta.sourceInputs,verificationInput:f.original.inputHash}),/仅供已结束/)
  const state = readState(f.root)
  state.localFailures['new-readback'] = {completedAt:Date.now(),required:['native-readback/DictionaryTouch/Release']}
  f.write(f.base+'/ios-verification-state.json',state)
  assert.throws(()=>validateTouchReuse(f.root,completed,0,meta.sourceInputs),/不能追认|来源失效|来源绑定/)
  assert.deepEqual(fs.readFileSync(path.join(f.source,'result.json')),original)
})

test('失败测试或缺少实际回读不得发布快照，旧目录不能覆盖', t => {
  const f = fixture(t)
  f.capture('prepared')
  assert.throws(() => f.capture('prepared'), /覆盖/)
  assert.throws(() => f.capture('touch'), /真实回读/)
  f.phases.push(f.phase('touch', 'test', 'native-startup/DictionaryTouch/Release', "Test Case '-[DictionaryUITests.DictionaryTouchTests test01CreateProduct]' passed\n** TEST EXECUTE SUCCEEDED **"))
  f.phases.push(f.phase('touch-readback', 'check', 'native-readback/DictionaryTouch/Release', 'DICTIONARY_TOUCH_SQLITE_VERIFIED'))
  f.write(f.base + '/ios-full-Source/timings.json', f.phases)
  f.capture('touch')
  assert.equal(fs.existsSync(path.join(f.native, 'touch-checkpoints/touch/checkpoint.json')), true)
})

for (const fault of ['input', 'environment', 'session', 'cancel', 'cleanup', 'log', 'snapshot', 'authority'])
  test('续验拒绝来源损坏/过时：' + fault, async t => {
    const f = fixture(t)
    f.capture('prepared'); await f.finish()
    if (fault === 'input') f.write('app/src/change.ts', 'changed')
    if (fault === 'cancel') { f.original.cancelled = true; f.write(f.base + '/ios-full-Source/result.json', f.original); f.save() }
    if (fault === 'cleanup') f.write(f.original.invocation, { mode: 'ios-touch', status: 'failed', ownerPid: process.pid, cleanupCompleted: false, finishedAt: Date.now() })
    if (fault === 'log') fs.appendFileSync(f.phases[0].log, 'changed')
    if (fault === 'snapshot') fs.appendFileSync(path.join(f.native, 'touch-checkpoints/prepared/data/Documents/file.txt'), 'changed')
    if (fault === 'authority') { f.state.history = []; f.save() }
    let session = f.session
    if (fault === 'session') {
      session = path.join(f.root, f.base, 'ios-debug-Other'); fs.mkdirSync(session)
      const context = JSON.parse(fs.readFileSync(path.join(f.session, 'test-context.json')))
      context.runId = randomUUID(); context.name = '我的账单调试-' + context.runId
      fs.writeFileSync(path.join(session, 'test-context.json'), JSON.stringify(context), { mode: 0o600 })
    }
    assert.throws(() => readTouchResume(f.root, f.source, session, f.original.fingerprint,
      fault === 'environment' ? 'different' : f.original.environment))
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.source, 'result.json'))).status, 'failed')
  })

test('阶段间准备失败保留自身已发布前缀，未知来源或真实回读失败仍阻断', async t => {
  const f = fixture(t)
  f.capture('prepared')
  const binding = await f.finish('native-readback/DictionaryTouch/Release')
  assert.equal(binding.index, 0)
  const original = fs.readFileSync(path.join(f.source, 'result.json'))
  const unknown = { ...f.original, run: '/unknown-full', completedAt: Date.now(),
    finishedAt: Date.now(), failure: { required: ['native-readback/DictionaryTouch/Release'] } }
  f.state.history.push(unknown); f.save()
  assert.throws(() => readTouchResume(f.root, f.source, f.session, f.original.fingerprint, f.original.environment), /没有完成/)
  f.state.history.pop()
  const failed = { ...f.phases[0], status: 'failed', log: f.phases[0].log }
  f.original.timings = [...f.phases, failed]
  f.write(f.base + '/ios-full-Source/result.json', f.original); f.save()
  assert.throws(() => readTouchResume(f.root, f.source, f.session, f.original.fingerprint, f.original.environment), /没有完成/)
  assert.notDeepEqual(fs.readFileSync(path.join(f.source, 'result.json')), original, '只有测试故意登记真实失败；消费不修改原件')
  const failedOriginal = fs.readFileSync(path.join(f.source, 'result.json'))
  assert.throws(() => readTouchResume(f.root, f.source, f.session, f.original.fingerprint, f.original.environment))
  assert.deepEqual(fs.readFileSync(path.join(f.source, 'result.json')), failedOriginal)
})

test('恢复续验只清理匹配已发布夹具的临时计数，不覆盖未知上下文或旧报告', async t => {
  const f = fixture(t)
  f.write(f.base+'/native-Source/touch-data-fixture.json',{
    dataSource:{ledger_entry:[{id:'one'},{id:'two'},{id:'three'},{id:'history'}],expense_adjustment:[{id:'refund'}]},
    drafts:{EXPENSE:{},INCOME:{}}
  })
  f.capture('prepared')
  for(const stage of touchStages.slice(1,10)) {
    f.phases.push(f.phase(stage,'test','native-startup/DictionaryTouch/Release',"Test Case '-[DictionaryUITests.DictionaryTouchTests test01CreateProduct]' passed\n** TEST EXECUTE SUCCEEDED **"))
    f.phases.push(f.phase(stage+'-readback','check','native-readback/DictionaryTouch/Release','SQLITE_VERIFIED'))
    f.write(f.base+'/ios-full-Source/timings.json',f.phases)
    f.capture(stage)
  }
  const binding=await f.finish('case/DictionaryUITests/DictionaryTouchTests/test54InternalSnapshotRecovery')
  const old=fs.readFileSync(path.join(f.source,'result.json'))
  const destination=path.join(f.root,f.base,'ios-full-Recovery'),native=path.join(f.root,f.base,'native-Recovery')
  fs.mkdirSync(destination);fs.mkdirSync(native)
  const next={...f.original,status:'running',run:destination,touchResume:binding}
  f.state.attempts['ios-touch']=next;f.state.history.push(next);f.save()
  const context=path.join(f.session,'test-context.json'),value=JSON.parse(fs.readFileSync(context))
  value.scenario='full-recovery-64:99:1:2:'+randomUUID()
  fs.writeFileSync(context,JSON.stringify(value))
  assert.throws(()=>restoreTouchCheckpoint(f.root,destination,native,f.container,f.app),/恢复失败/)
  assert.equal(JSON.parse(fs.readFileSync(context)).scenario,value.scenario)
  // Retry uses fresh attempt/native output; failed restoration artifacts remain.
  const destination2=path.join(f.root,f.base,'ios-full-RecoveryRetry'),native2=path.join(f.root,f.base,'native-RecoveryRetry')
  fs.mkdirSync(destination2);fs.mkdirSync(native2)
  const retry={...next,run:destination2}
  f.state.attempts['ios-touch']=retry;f.state.history.push(retry);f.save()
  value.scenario='full-recovery-64:4:1:2:'+randomUUID()
  fs.writeFileSync(context,JSON.stringify(value))
  assert.equal(restoreTouchCheckpoint(f.root,destination2,native2,f.container,f.app),'touch-data')
  assert.equal(JSON.parse(fs.readFileSync(context)).scenario,undefined)
  validateTouchReuse(f.root,{...retry,timings:JSON.parse(fs.readFileSync(path.join(destination2,'timings.json')))})
  assert.deepEqual(fs.readFileSync(path.join(f.source,'result.json')),old)
})

test('回退到恢复前阶段丢弃过时的受管恢复输入，不把旧计数当作新阶段证明', async t => {
  const f=fixture(t);f.capture('prepared');const binding=await f.finish()
  const destination=path.join(f.root,f.base,'ios-full-Earlier'),native=path.join(f.root,f.base,'native-Earlier')
  fs.mkdirSync(destination);fs.mkdirSync(native)
  const next={...f.original,status:'running',run:destination,touchResume:binding}
  f.state.attempts['ios-touch']=next;f.state.history.push(next);f.save()
  const context=path.join(f.session,'test-context.json'),value=JSON.parse(fs.readFileSync(context))
  value.scenario='full-recovery-65:46:2:2:'+randomUUID()
  fs.writeFileSync(context,JSON.stringify(value))
  assert.equal(restoreTouchCheckpoint(f.root,destination,native,f.container,f.app),'prepared')
  assert.equal(JSON.parse(fs.readFileSync(context)).scenario,undefined)
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.source,'result.json'))).status,'failed')
})

test('恢复拒绝其他数据集和包；拒绝链接且不动外部文件', async t => {
  const f = fixture(t)
  f.capture('prepared'); const binding = await f.finish()
  const destination = path.join(f.root, f.base, 'ios-full-Next'), native = path.join(f.root, f.base, 'native-Next')
  fs.mkdirSync(destination); fs.mkdirSync(native)
  f.state.attempts['ios-touch'] = { ...f.original, status: 'running', run: destination, touchResume: binding }; f.save()
  fs.appendFileSync(path.join(f.app, 'App'), 'changed')
  assert.throws(() => restoreTouchCheckpoint(f.root, destination, native, f.container, f.app), /App/)
  fs.writeFileSync(path.join(f.app, 'App'), 'same bundle')
  const db = new DatabaseSync(path.join(f.container, 'Library/OfflineLedger/ledgerSQLite.db'))
  db.exec("UPDATE ledger_meta SET dataset_id='foreign'"); db.close()
  assert.throws(() => restoreTouchCheckpoint(f.root, destination, native, f.container, f.app), /数据集/)
  assert.equal(fs.readFileSync(path.join(f.container, 'Documents/file.txt'), 'utf8'), 'before')
})

test('同输入更新失败不能被旧阶段检查点遮蔽', async t => {
  const f = fixture(t)
  f.capture('prepared')
  f.phases.push(f.phase('touch', 'test', 'native-startup/DictionaryTouch/Release', "Test Case '-[DictionaryUITests.DictionaryTouchTests test01CreateProduct]' passed\n** TEST EXECUTE SUCCEEDED **"))
  f.phases.push(f.phase('touch-readback', 'check', 'native-readback/DictionaryTouch/Release', 'DICTIONARY_TOUCH_SQLITE_VERIFIED'))
  f.write(f.base + '/ios-full-Source/timings.json', f.phases)
  f.capture('touch'); await f.finish()
  f.state.localFailures.new = { inputHash: f.original.inputHash, completedAt: Date.now(), required: ['case/DictionaryUITests/DictionaryTouchTests/test01CreateProduct'] }; f.save()
  const binding = readTouchResume(f.root, f.source, f.session, f.original.fingerprint, f.original.environment)
  assert.equal(binding.stage, 'prepared', '只回退到失败阶段之前，保留该阶段补验要求')
})

test('快照半写入不发布登记；恢复复制失败完整回滚，不改原报告', async t => {
  const f = fixture(t), write = fs.writeFileSync
  fs.writeFileSync = function(file, ...args) {
    if (String(file).includes('/.pending-') && String(file).endsWith('/checkpoint.json')) throw new Error('controlled write failure')
    return write.call(this, file, ...args)
  }
  try { assert.throws(() => f.capture('prepared'), /controlled write failure/) }
  finally { fs.writeFileSync = write }
  assert.deepEqual(fs.readdirSync(path.join(f.native, 'touch-checkpoints')), [])
  assert.equal(readState(f.root).attempts['ios-touch'].touchCheckpoint, undefined)
  f.capture('prepared'); const binding = await f.finish()
  const destination = path.join(f.root, f.base, 'ios-full-Next'), native = path.join(f.root, f.base, 'native-Next')
  fs.mkdirSync(destination); fs.mkdirSync(native)
  f.state.attempts['ios-touch'] = { ...f.original, status: 'running', run: destination, touchResume: binding }; f.save()
  const document = path.join(f.container, 'Documents/file.txt')
  fs.writeFileSync(document, 'failed-stage-data')
  const copy = fs.cpSync
  fs.cpSync = function(source, ...args) {
    if (String(source).endsWith('/data/Documents')) throw new Error('controlled copy failure')
    return copy.call(this, source, ...args)
  }
  try { assert.throws(() => restoreTouchCheckpoint(f.root, destination, native, f.container, f.app), /恢复失败/) }
  finally { fs.cpSync = copy }
  assert.equal(fs.readFileSync(document, 'utf8'), 'failed-stage-data')
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.source, 'result.json'))).status, 'failed')
})

test('恢复拒绝损坏链接；消费入口拒绝伪造来源、删减阶段和改变时间', async t => {
  const f = fixture(t)
  f.capture('prepared'); const binding = await f.finish()
  const meta = JSON.parse(fs.readFileSync(path.join(f.root, binding.checkpoint, 'checkpoint.json')))
  const valid = { ...f.original, touchResume: binding, timings: meta.phases.map(p => ({ ...p, touchReusedFrom: binding.checkpoint })) }
  validateTouchReuse(f.root, valid)
  assert.throws(() => validateTouchReuse(f.root, { ...valid, touchResume: undefined }), /来源绑定/)
  assert.throws(() => validateTouchReuse(f.root, { ...valid, timings: [] }), /遗漏/)
  assert.throws(() => validateTouchReuse(f.root, { ...valid, timings: valid.timings.map(p => ({ ...p, startedAt: p.startedAt + 1 })) }), /时间/)
  const destination = path.join(f.root, f.base, 'ios-full-Next'), native = path.join(f.root, f.base, 'native-Next')
  fs.mkdirSync(destination); fs.mkdirSync(native)
  f.state.attempts['ios-touch'] = { ...f.original, status: 'running', run: destination, touchResume: binding }; f.save()
  fs.rmSync(path.join(f.container, 'Documents'), { recursive: true })
  fs.symlinkSync(path.join(f.root, 'missing-external'), path.join(f.container, 'Documents'))
  assert.throws(() => restoreTouchCheckpoint(f.root, destination, native, f.container, f.app), error =>
    error instanceof AggregateError && /链接/.test(error.errors[0].message))
  assert.equal(fs.existsSync(path.join(f.root, 'missing-external')), false)
})

test('同一失败阶段仍只允许一次局部修复后的复验，续验不能重置计数', async t => {
  const f = fixture(t), id = 'DictionaryUITests/DictionaryTouchTests/test09MergeConfirm'
  f.capture('prepared'); await new Promise(resolve => setTimeout(resolve, 2))
  finishFull(f.root, f.original, new Error('controlled UI failure'), [id])
  const first = readState(f.root).attempts['ios-touch']
  assert.equal(first.incident, 'touch-stage/0/0'); assert.equal(first.retry, 0)
  const proof = name => ({ run: '/controlled/' + name, result: { coverage: ['case/' + id],
    completedAt: Date.now(), inputHash: f.original.inputHash, environment: f.original.environment } })
  await new Promise(resolve => setTimeout(resolve, 2))
  const second = beginFull(f.root, 'ios-touch', proof('repair1'), f.original.fingerprint, process.pid)
  assert.equal(second.retry, 1)
  finishFull(f.root, second, new Error('same controlled failure'), [id])
  await new Promise(resolve => setTimeout(resolve, 2))
  assert.throws(() => beginFull(f.root, 'ios-touch', proof('repair2'), f.original.fingerprint, process.pid), /初验及一次复验/)
  assert.equal(readState(f.root).history.length, 2)
})

test('实际完成下一阶段才形成新故障事件，保留前一阶段的两次尝试', async t => {
  const f = fixture(t), firstId = 'DictionaryUITests/DictionaryTouchTests/test09MergeConfirm'
  f.capture('prepared'); await f.finish()
  finishFull(f.root, f.original, new Error('first stage failed'), [firstId])
  const terminal = JSON.parse(fs.readFileSync(path.join(f.root, f.original.invocation)))
  f.write(f.original.invocation, { ...terminal, finishedAt: Date.now() })
  const binding = readTouchResume(f.root, f.source, f.session, f.original.fingerprint, f.original.environment)
  await new Promise(resolve => setTimeout(resolve, 2))
  const evidence = id => ({ run: '/controlled/' + randomUUID(), result: { coverage: ['case/' + id],
    completedAt: Date.now(), inputHash: f.original.inputHash, environment: f.original.environment } })
  const second = beginFull(f.root, 'ios-touch', evidence(firstId), f.original.fingerprint, process.pid)
  assert.equal(second.retry, 1)
  second.touchResume = binding
  const state = readState(f.root)
  state.attempts['ios-touch'] = second; state.history = state.history.map(row => row.run === second.run ? second : row)
  f.write(f.base + '/ios-verification-state.json', state)
  const native = path.join(f.root, f.base, 'native-Next'); fs.mkdirSync(native)
  restoreTouchCheckpoint(f.root, second.run, native, f.container, f.app)
  await new Promise(resolve => setTimeout(resolve, 2))
  const phases = JSON.parse(fs.readFileSync(path.join(second.run, 'timings.json')))
  for (const [name, kind, text] of [
    ['touch', 'test', "Test Case '-[DictionaryUITests.DictionaryTouchTests test01CreateProduct]' passed\n** TEST EXECUTE SUCCEEDED **"],
    ['touch-readback', 'check', 'DICTIONARY_TOUCH_SQLITE_VERIFIED']
  ]) {
    const time = Date.now(), log = path.join(native, name + '.log')
    fs.writeFileSync(log, text)
    phases.push({ id: randomUUID(), stage: kind, coverage: [kind === 'test' ? 'native-startup/DictionaryTouch/Release' : 'native-readback/DictionaryTouch/Release'],
      log, startedAt: time, finishedAt: time, elapsedMs: 0, status: 'passed' })
  }
  writeJson(path.join(second.run, 'timings.json'), phases)
  publishTouchCheckpoint(f.root, second.run, native, 'touch', f.session, f.container, f.app)
  const nextId = 'DictionaryUITests/DictionaryTouchTests/test11ProductLastPage'
  finishFull(f.root, second, new Error('next stage failed'), [nextId])
  const finished = readState(f.root).attempts['ios-touch']
  assert.equal(finished.incident, 'touch-stage/0/1')
  assert.equal(finished.retry, 0)
  assert.equal(finished.initialRetry, 1)
  await new Promise(resolve => setTimeout(resolve, 2))
  const third = beginFull(f.root, 'ios-touch', evidence(nextId), f.original.fingerprint, process.pid)
  assert.equal(third.retry, 1)
  assert.equal(readState(f.root).history.length, 3)
  assert.equal(readState(f.root).history[0].status, 'failed')
})

test('完整成功后出现新的真实故障，不混用上轮阶段次数，旧历史仍保留', async t => {
  const f = fixture(t)
  const completed = f.original.startedAt - 10
  f.state.history.unshift({ ...f.original, run: '/controlled/old-failure', status: 'failed',
    finishedAt: completed - 5, incident: 'touch-stage/0/0', retry: 0 },
  { ...f.original, run: '/controlled/old-success', status: 'passed',
    finishedAt: completed, incident: 'touch-stage/0/0', retry: 1 })
  f.save(); f.capture('prepared'); await new Promise(resolve => setTimeout(resolve, 2))
  finishFull(f.root, f.original, new Error('new actual failure'), ['DictionaryUITests/DictionaryTouchTests/test09MergeConfirm'])
  const state = readState(f.root), latest = state.attempts['ios-touch']
  assert.equal(latest.incident, 'touch-stage/' + completed + '/0')
  assert.equal(latest.retry, 0)
  assert.equal(state.history[0].status, 'failed')
  assert.equal(state.history[1].retry, 1)
})

// Real execution selection is used here so an invalid test selector cannot make
// a cross-input checkpoint appear compatible merely through a synthetic digest.
function stagedFixture(t) {
  const f = fixture(t), repository = fileURLToPath(new URL('../..', import.meta.url))
  const files = ['scripts/lib/ios-app-full.sh', 'app/test-support/reportTouchFixture.json', 'app/ios/App/UITests/DictionaryTouchTests.swift',
    'app/ios/App/NativeTests/NativeSqliteTests.swift']
  files.push(...fs.readdirSync(path.join(repository, 'scripts/fixtures')).filter(name => name.endsWith('.py')).map(name => 'scripts/fixtures/' + name))
  for (const name of files) f.write(name, fs.readFileSync(path.join(repository, name), 'utf8'))
  Object.assign(f.original, { inputHash: inputHash(f.root), fingerprint: verificationHash(f.root, 'fixture') })
  f.save()
  f.phases.push(f.phase('bridge', 'test', 'native-startup/Native/Release', "Test Case '-[NativeTests.NativeSqliteTests testBundledEntryAndNativeSqliteBridge]' passed\n** TEST EXECUTE SUCCEEDED **"))
  f.write(f.base + '/ios-full-Source/timings.json', f.phases)
  const baseline = f.capture('prepared')
  return { ...f, baseline, finish: () => f.finish('case/DictionaryUITests/DictionaryTouchTests/test15ExpensePrepareSave') }
}

function captureUiStage(f, stage) {
  const source = readTouchInputs(f.root, f.baseline.sourceInputs, f.original.inputHash).files
  const lines = touchStageCases(source, stage).map(id => "Test Case '-[DictionaryUITests.DictionaryTouchTests " + id.split('/').at(-1) + "]' passed")
  f.phases.push(f.phase(stage, 'test', 'native-startup/DictionaryTouch/Release', lines.join('\n') + '\n** TEST EXECUTE SUCCEEDED **'))
  f.phases.push(f.phase(stage + '-readback', 'check', 'native-readback/DictionaryTouch/Release', 'DICTIONARY_TOUCH_SQLITE_VERIFIED'))
  f.write(f.base + '/ios-full-Source/timings.json', f.phases)
  f.capture(stage)
}
const mutateUi = (f, name) => {
  const file = 'app/ios/App/UITests/DictionaryTouchTests.swift'
  f.write(file, fs.readFileSync(path.join(f.root, file), 'utf8').replace('func ' + name + '() {', 'func ' + name + '() {\n        XCTAssertTrue(1 == 1)'))
}

test('跨输入续验保留未受影响阶段，所有消费入口重验来源且原件不变', async t => {
  const f = stagedFixture(t)
  captureUiStage(f, 'touch'); captureUiStage(f, 'touch-paging'); await f.finish()
  const original = fs.readFileSync(path.join(f.source, 'result.json'))
  mutateUi(f, 'test15ExpensePrepareSave')
  const fingerprint = verificationHash(f.root, 'fixture')
  const binding = readTouchResume(f.root, f.source, f.session, fingerprint, 'fixture')
  assert.equal(binding.index, 2)
  const destination = path.join(f.root, f.base, 'ios-full-Next'), native = path.join(f.root, f.base, 'native-Next')
  fs.mkdirSync(destination); fs.mkdirSync(native)
  const next = { ...f.original, run: destination, status: 'running', inputHash: inputHash(f.root), fingerprint, touchResume: binding }
  f.state.attempts['ios-touch'] = next; f.state.history.push(next); f.save()
  assert.equal(restoreTouchCheckpoint(f.root, destination, native, f.container, f.app), 'touch-paging')
  const timings = JSON.parse(fs.readFileSync(path.join(destination, 'timings.json')))
  validateTouchReuse(f.root, { ...next, timings })
  assert.deepEqual(fs.readFileSync(path.join(f.source, 'result.json')), original)
  mutateUi(f, 'test01CreateProduct')
  assert.throws(() => validateTouchReuse(f.root, { ...next, timings }), /来源绑定/)
})

test('跨摘要新失败、取消及缺失结果按登记用例回退，不摘取旧绿色', async t => {
  const f = stagedFixture(t)
  captureUiStage(f, 'touch'); captureUiStage(f, 'touch-paging'); await f.finish()
  f.write('scripts/lib/ios-touch-checkpoints.mjs', 'changed consumer')
  const fingerprint = verificationHash(f.root, 'fixture'), id = 'DictionaryUITests/DictionaryTouchTests/test01CreateProduct'
  for (const status of ['failed', 'cancelled', 'running']) {
    const relative = f.base + '/local-' + status
    f.state.localAttempts = { [relative]: { status, measurement: { startedAt: Date.now(), cases: { [id]: 'real-dependency' } } } }
    f.save()
    assert.equal(readTouchResume(f.root, f.source, f.session, fingerprint, 'fixture').index, 0, status)
  }
  f.state.localAttempts = {}
  f.state.localFailures.other = { inputHash: 'different', completedAt: Date.now(), required: ['case/DictionaryUITests/DictionaryTouchTests/test15ExpensePrepareSave'] }
  f.save()
  assert.equal(readTouchResume(f.root, f.source, f.session, fingerprint, 'fixture').index, 2, '后续阶段失败不抹掉已完成前缀')
  f.state.localFailures.target = { inputHash: 'different', completedAt: Date.now(), required: ['case/' + id] }; f.save()
  assert.equal(readTouchResume(f.root, f.source, f.session, fingerprint, 'fixture').index, 0)
})

test('无关输入不能重置同一失败阶段预算；实际修复该阶段才可继续', async t => {
  const f = stagedFixture(t)
  await f.finish()
  Object.assign(f.original, { retry: 1 })
  f.write(f.base + '/ios-full-Source/result.json', f.original); f.save()
  f.write('scripts/lib/ios-touch-checkpoints.mjs', 'consumer-only')
  assert.throws(() => readTouchResume(f.root, f.source, f.session, verificationHash(f.root, 'fixture'), 'fixture'), /不能重置次数/)
  mutateUi(f, 'test01CreateProduct')
  assert.equal(readTouchResume(f.root, f.source, f.session, verificationHash(f.root, 'fixture'), 'fixture').index, 0)
})

test('跨输入多轮续验保留连续来源链，前缀再次变化时回退而不越过缺口', async t => {
  const f = stagedFixture(t)
  captureUiStage(f, 'touch'); captureUiStage(f, 'touch-paging'); await f.finish()
  mutateUi(f, 'test15ExpensePrepareSave')
  const fingerprint = verificationHash(f.root, 'fixture')
  const binding = readTouchResume(f.root, f.source, f.session, fingerprint, 'fixture')
  const destination = path.join(f.root, f.base, 'ios-full-Next'), native = path.join(f.root, f.base, 'native-Next')
  fs.mkdirSync(destination); fs.mkdirSync(native)
  const now = Date.now(), next = { ...f.original, run: destination, status: 'running', startedAt: now,
    inputHash: inputHash(f.root), fingerprint, touchResume: binding, touchCheckpoint: undefined,
    invocation: f.base + '/ios-invocation-Next/result.json' }
  f.state.attempts['ios-touch'] = next; f.state.history.push(next); f.save()
  restoreTouchCheckpoint(f.root, destination, native, f.container, f.app)
  const phases = JSON.parse(fs.readFileSync(path.join(destination, 'timings.json')))
  const descriptor = readTouchInputs(f.root, binding.sourceInputs, f.original.inputHash)
  const cases = touchStageCases(descriptor.files, 'touch-entry')
  for (const [name, stage, content] of [
    ['touch-entry', 'test', cases.map(id => "Test Case '-[DictionaryUITests.DictionaryTouchTests " + id.split('/').at(-1) + "]' passed").join('\n') + '\n** TEST EXECUTE SUCCEEDED **'],
    ['touch-entry-readback', 'check', 'DICTIONARY_TOUCH_SQLITE_VERIFIED']
  ]) {
    const log = path.join(native, name + '.log'), time = Date.now()
    fs.writeFileSync(log, content)
    phases.push({ id: randomUUID(), stage, coverage: ['native-readback/DictionaryTouch/Release'], log,
      startedAt: time, finishedAt: time, elapsedMs: 0, status: 'passed' })
  }
  f.write(path.relative(f.root, path.join(destination, 'timings.json')), phases)
  publishTouchCheckpoint(f.root, destination, native, 'touch-entry', f.session, f.container, f.app)
  await new Promise(resolve => setTimeout(resolve, 2))
  finishFull(f.root, next, new Error('next stage failed'), ['DictionaryUITests/DictionaryTouchTests/test17PersonalState'])
  f.write(next.invocation, { mode: 'ios-touch', status: 'failed', ownerPid: process.pid, cleanupCompleted: true, finishedAt: Date.now() })
  f.write('scripts/lib/ios-touch-checkpoints.mjs', 'consumer-only')
  assert.equal(readTouchResume(f.root, destination, f.session, verificationHash(f.root, 'fixture'), 'fixture').index, 3)
  mutateUi(f, 'test01CreateProduct')
  assert.equal(readTouchResume(f.root, destination, f.session, verificationHash(f.root, 'fixture'), 'fixture').index, 0)
})

test('关闭会话后原件仍可只读复核；实际续验及恢复拒绝，归属不能改变', async t => {
  const f = fixture(t)
  f.capture('prepared')
  const binding = await f.finish()
  const meta = JSON.parse(fs.readFileSync(path.join(f.root, binding.checkpoint, 'checkpoint.json')))
  const valid = { ...f.original, touchResume: binding,
    timings: meta.phases.map(phase => ({ ...phase, touchReusedFrom: binding.checkpoint })) }
  const oldResult = fs.readFileSync(path.join(f.source, 'result.json'))
  const oldHistory = readState(f.root).history[0]
  const contextFile = path.join(f.session, 'test-context.json')
  const closed = { ...JSON.parse(fs.readFileSync(contextFile)), state: 'closed', closedAt: Date.now() }
  fs.writeFileSync(contextFile, JSON.stringify(closed))
  fs.rmSync(f.container, { recursive: true })
  fs.rmSync(f.app, { recursive: true })
  assert.doesNotThrow(() => validateTouchReuse(f.root, valid), '已关闭设备不应使完整封存结果失效')
  assert.throws(() => readTouchResume(f.root, f.source, f.session, f.original.fingerprint, f.original.environment), /已关闭/)
  assert.throws(() => readTouchResume(f.root, f.source, f.session, f.original.fingerprint, f.original.environment,
    0, binding.sourceInputs, { allowClosed: 'false' }), /已关闭/)
  const destination = path.join(f.root, f.base, 'ios-full-Closed'), native = path.join(f.root, f.base, 'native-Closed')
  fs.mkdirSync(destination); fs.mkdirSync(native)
  f.state.attempts['ios-touch'] = { ...f.original, status: 'running', run: destination, touchResume: binding }; f.save()
  assert.throws(() => restoreTouchCheckpoint(f.root, destination, native, f.container, f.app), /已关闭/)
  assert.equal(fs.existsSync(f.container), false, '不能为已关闭会话续建或写入数据')
  for (const change of [{ runId: randomUUID() }, { simulatorId: randomUUID() }, { state: 'unknown' }]) {
    const changed = { ...closed, ...change }
    changed.name = '我的账单调试-' + changed.runId
    fs.writeFileSync(contextFile, JSON.stringify(changed))
    assert.throws(() => validateTouchReuse(f.root, valid), /归属|不符|清单/)
  }
  fs.writeFileSync(contextFile, JSON.stringify(closed))
  assert.deepEqual(fs.readFileSync(path.join(f.source, 'result.json')), oldResult)
  assert.deepEqual(readState(f.root).history[0], oldHistory)
})
