import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { errorMessage } from '../lib/ios-errors.mjs'
import { finishScale } from '../lib/ios-scale-run.mjs'
import { coverageReport } from '../lib/ios-coverage.mjs'
import { installationGate } from '../lib/ios-install-gate.mjs'
import { registry,selectSuites } from '../lib/ios-ci-plan.mjs'
import { runCommand } from '../lib/ios-ci-run.mjs'
import { measuredStageProofs, compilerStageRepairs } from '../lib/ios-local-gate.mjs'
import { capacityEvidenceFixture } from '../fixtures/capacity-report.mjs'
import { scaleProtocolFixture } from '../lib/ios-scale-test-fixture.mjs'
import { simulatorPerformancePolicy } from '../lib/ios-simulator-performance.mjs'
import { uiPreparationStages, uiPreparationRepairs, uiPreparationProofs, formalUiPreparation, formalUiInstallations } from '../lib/ios-ui-preparation-proofs.mjs'
import { measurementHost } from '../lib/ios-evidence-inputs.mjs'

const repository = path.resolve(fileURLToPath(new URL('../..',import.meta.url)))

test('完整 UI 安装命中只承接同设备同编译输入的真实安装，保留原时间与更新失败屏障', t => {
  const root = temporary(t), run = path.join(root, 'installed')
  fs.mkdirSync(run)
  const target = 'native-install/DictionaryTouch/Release/runner'
  const id = 'DictionaryUITests/DictionaryTouchTests/test13UnitLastPage'
  const input = 'a'.repeat(64), sourceHash = 'b'.repeat(64), environment = { sdk: 'fixture' }
  const original = { status: 'passed', configuration: 'Release', sourceHash, runId: 'owned', simulatorId: 'device',
    executedCases: [id], runnerInstallationReused: true }
  const result = { ...original, runnerInstallationReused: false, completedAt: 150, coverage: [target], timings: [
    { stage: 'install', status: 'passed', coverage: [target], startedAt: 100, finishedAt: 120 }
  ] }
  const row = { run, recordedStatus: 'passed', measurement: { host: measurementHost(), runId: 'owned',
    simulatorId: 'device', environment: JSON.stringify(environment), startedAt: 90, cases: { [id]: 'case-input' } } }
  const file = path.join(run, 'result.json'), aliases = { [id]: ['case-input'] }
  fs.writeFileSync(file, JSON.stringify(result))
  const before = fs.readFileSync(file)
  const validate = (_root, actualRun) => {
    assert.equal(actualRun, run)
    return { result: JSON.parse(fs.readFileSync(file, 'utf8')) }
  }
  const collect = (business = original, rows = [row], verify = validate, boundary = 200) =>
    formalUiInstallations(root, input, environment, rows, aliases, business, boundary, verify)
  const proof = collect()
  assert.deepEqual(proof.stages, { [target]: 100 }, '不能把缓存命中时间改成新安装时间')
  assert.equal(proof.repairs[0].run, 'installed')
  assert.equal(proof.repairs[0].sharedInstallation, true)
  assert.ok(proof.stages[target] > 99)
  assert.equal(proof.stages[target] > 110, false, '新安装失败不能被旧实际安装覆盖')
  assert.deepEqual(fs.readFileSync(file), before, '不改原报告')
  const appTarget = 'native-install/DictionaryTouch/Release/app'
  fs.writeFileSync(file, JSON.stringify({ ...result, installationReused: false,
    coverage: [target, appTarget], timings: [...result.timings,
      { ...result.timings[0], coverage: [appTarget], startedAt: 95, finishedAt: 99 }] }))
  assert.deepEqual(collect({ ...original, installationReused: true }).stages, { [appTarget]: 95, [target]: 100 })
  fs.writeFileSync(file, before)
  for (const changed of [
    { ...original, status: 'failed' }, { ...original, cancelled: true }, { ...original, failure: {} },
    { ...original, runnerInstallationReused: false }, { ...original, sourceHash: 'c'.repeat(64) },
    { ...original, configuration: 'Debug' }, { ...original, runId: 'other' }, { ...original, simulatorId: 'other' },
    { ...original, executedCases: ['NativeTests/NativeSqliteTests/testProbe'] }
  ]) assert.deepEqual(collect(changed).stages, {})
  for (const changed of [
    { ...row, error: 'broken seal' }, { ...row, recordedStatus: 'failed' },
    { ...row, measurement: { ...row.measurement, host: 'other' } },
    { ...row, measurement: { ...row.measurement, environment: '{}' } },
    { ...row, measurement: { ...row.measurement, cases: { [id]: 'changed-input' } } }
  ]) assert.deepEqual(collect(original, [changed]).stages, {})
  assert.deepEqual(collect(original, [row], () => { throw new Error('invalid original seal') }).stages, {})
  assert.deepEqual(collect(original, [row], validate, 140).stages, {}, '业务开始后的安装不能追认其缓存')
  for (const changed of [
    { ...result, coverage: [] }, { ...result, runnerInstallationReused: true },
    { ...result, status: 'failed' }, { ...result, cancelled: true }, { ...result, failure: {} },
    { ...result, timings: [{ ...result.timings[0], status: 'failed' }] },
    { ...result, timings: [{ ...result.timings[0], finishedAt: 160 }] }
  ]) {
    fs.writeFileSync(file, JSON.stringify(changed))
    assert.deepEqual(collect().stages, {})
  }
})

test('完整业务结果只补足自身设备准备，保留真实来源且不代替业务或安装', () => {
  const initialize = 'native-initialize/DictionaryTouch/Release', startup = 'native-startup/DictionaryTouch/Release'
  const owner = JSON.stringify(['session-a', 'device-a'])
  const original = { [startup]: 50, 'case/business': 40 }
  const proof = { runId: 'session-a', simulatorId: 'device-a', stages: {
    [initialize]: 100, [startup]: 110, 'case/business': 200, 'native-install/DictionaryTouch/Release/app': 200
  }, run: 'actual-run', completedAt: 120, reportHash: 'a'.repeat(64) }
  const result = formalUiPreparation(original, [proof], owner)
  assert.deepEqual(result.stages, { [initialize]: 100, [startup]: 110, 'case/business': 40 })
  assert.equal(result.repairs.length, 2)
  assert.ok(result.repairs.every(row => row.run === proof.run && row.reportHash === proof.reportHash))
  assert.deepEqual(original, { [startup]: 50, 'case/business': 40 })
  for (const foreign of [{ ...proof, runId: 'session-b' }, { ...proof, simulatorId: 'device-b' }])
    assert.deepEqual(formalUiPreparation(original, [foreign], owner), { stages: original, repairs: [] })
  assert.deepEqual(formalUiPreparation(original, [proof], undefined), { stages: original, repairs: [] })
})

test('UI 准备结果只修复真实初始化和启动，不修复业务、安装、缓存或更新失败', () => {
  const initialize = 'native-initialize/DictionaryTouch/Release'
  const startup = 'native-startup/DictionaryTouch/Release'
  const id = 'DictionaryUITests/DictionaryTouchTests/test00EightOriginalEntries'
  const result = { status: 'passed', configuration: 'Release', executedCases: [id], completedAt: 400,
    coverage: [initialize, startup], timings: [
      { stage: 'initialize', status: 'passed', coverage: [initialize], startedAt: 200, finishedAt: 220 },
      { stage: 'test', status: 'passed', coverage: ['case/' + id], startedAt: 230, finishedAt: 390 }
    ] }
  assert.deepEqual(uiPreparationStages(result), { [initialize]: 200, [startup]: 230 })
  assert.deepEqual(uiPreparationStages({ ...result, coverage: [startup] }), { [startup]: 230 },
    '缓存初始化即使有计时也不能解除初始化故障')
  for (const changed of [{ ...result, status: 'failed' }, { ...result, cancelled: true },
    { ...result, configuration: 'Debug' }, { ...result, failure: { stage: 'test' } },
    { ...result, executedCases: [] }]) assert.deepEqual(uiPreparationStages(changed), {})
  assert.equal(uiPreparationStages({ ...result, timings: [result.timings[0],
    { ...result.timings[1], coverage: [] }] })[startup], undefined)
  const input = 'a'.repeat(64), failure = { repairs: [], errors: [], failureTimes: {
    [initialize]: 100, [startup]: 100, ['case/' + id]: 100,
    'native-install/DictionaryTouch/Release/app': 100, 'native-readback/DictionaryTouch/Release': 100 } }
  const owner = { runId: 'session-a', simulatorId: 'device-a' }
  const origins = Object.fromEntries([initialize, startup].map(target => [target, [{ time: 100, ...owner }]]))
  const proof = { status: 'passed', input, stages: uiPreparationStages(result), completedAt: 400,
    run: 'owned', reportHash: 'b'.repeat(64), ...owner }
  const repair = (value, proofs, barriers = {}, failures = origins) =>
    uiPreparationRepairs(value, proofs, input, barriers, failures)
  const repaired = repair(failure, [proof])
  assert.equal(repaired.failureTimes[initialize], undefined)
  assert.equal(repaired.failureTimes[startup], undefined)
  assert.equal(repaired.failureTimes['case/' + id], 100)
  assert.equal(repaired.failureTimes['native-install/DictionaryTouch/Release/app'], 100)
  assert.equal(repaired.failureTimes['native-readback/DictionaryTouch/Release'], 100)
  assert.equal(failure.failureTimes[initialize], 100)
  for (const invalid of [{ ...proof, status: 'failed' }, { ...proof, input: 'c'.repeat(64) },
    { ...proof, stages: { [initialize]: 100 } }, { ...proof, completedAt: 199 }])
    assert.equal(repair(failure, [invalid]).failureTimes[initialize], 100)
  assert.equal(uiPreparationRepairs(failure, [proof], undefined), failure)
  assert.equal(uiPreparationRepairs({ ...failure, failureTimes: { [initialize]: 250 } }, [proof], input)
    .failureTimes[initialize], 250)
  assert.equal(uiPreparationRepairs(failure, [proof], input, { [initialize]: 250 })
    .failureTimes[initialize], 250, '其他 UI 用例的更新准备失败也阻断旧成功')
  assert.equal(uiPreparationRepairs({ ...failure, failureTimes: {} }, [proof], input, { [startup]: 250 })
    .failureTimes[startup], 250, '不能依赖业务套件是否恰好包含该失败用例')
  assert.equal(repair(failure, [{ ...proof, simulatorId: 'device-b' }]).failureTimes[startup], 100)
  assert.equal(repair(failure, [{ ...proof, runId: 'session-b' }]).failureTimes[startup], 100)
  assert.equal(repair(failure, [proof], {}, {}).failureTimes[startup], 100, '归属未知的历史失败不能共享修复')
  const second = { time: 110, runId: 'session-b', simulatorId: 'device-b' }
  const mixed = { ...origins, [startup]: [...origins[startup], second] }
  assert.equal(repair(failure, [proof], { [startup]: 110 }, mixed).failureTimes[startup], 110,
    '一个设备的成功不能遮蔽另一设备的失败')
  const both = repair(failure, [proof, { ...proof, ...second, run: 'second' }], { [startup]: 110 }, mixed)
  assert.equal(both.failureTimes[startup], undefined)
  assert.equal(both.repairs.filter(p => p.target === startup).length, 2)
})

test('原生独立编译只修复精确 UI Release 编译键，不跨配置或代替设备和数据验证', () => {
  const input = 'a'.repeat(64), target = 'native-build/DictionaryTouch/Release'
  const other = ['native-build/App/Debug', 'native-build/DictionaryTouch/Debug',
    'native-install/DictionaryTouch/Release/app', 'native-initialize/DictionaryTouch/Release', 'case/one']
  const failure = { failureTimes: Object.fromEntries([target, ...other].map(key => [key, 100])), repairs: [], errors: [] }
  const proof = { status: 'passed', input, stages: Object.fromEntries([target, ...other].map(key => [key, 200])),
    completedAt: 300, run: 'compiler', reportHash: 'b'.repeat(64) }
  const result = compilerStageRepairs(failure, [proof], input)
  assert.equal(result.failureTimes[target], undefined)
  for (const key of other) assert.equal(result.failureTimes[key], 100)
  const native=compilerStageRepairs(failure,[proof],input,{kind:'full',mode:'ios-smoke'})
  assert.equal(native.failureTimes['native-build/App/Debug'],undefined)
  assert.equal(native.failureTimes[target],100,'App 编译前置不能修复 UI Release')
  for (const key of other.slice(1)) assert.equal(native.failureTimes[key],100)
})

test('已校验正式结果只共享当前全输入的类型/资源阶段，不共享安装、数据或旧成功', () => {
  const input='a'.repeat(64), target='check/app-build'
  const failure={failureTimes:{[target]:100,'native-install/DictionaryTouch/Release/app':100,
    'native-readback/DictionaryTouch/Release':100,'case/test':100},repairs:[],errors:[]}
  const proof={status:'passed',input,stages:{[target]:200,'native-install/DictionaryTouch/Release/app':200,
    'native-readback/DictionaryTouch/Release':200,'case/test':200},run:'owned',completedAt:300,reportHash:'b'.repeat(64)}
  const repaired=compilerStageRepairs(failure,[proof],input)
  assert.equal(repaired.failureTimes[target],undefined)
  for(const key of Object.keys(failure.failureTimes).filter(k=>k!==target))assert.equal(repaired.failureTimes[key],100)
  assert.equal(repaired.repairs[0].reportHash,proof.reportHash)
  assert.equal(failure.failureTimes[target],100,'不修改原失败记录')
  for(const p of [{...proof,status:'failed'},{...proof,input:'c'.repeat(64)},
    {...proof,stages:{[target]:100}},{...proof,stages:{[target]:301}}])
    assert.equal(compilerStageRepairs(failure,[p],input).failureTimes[target],100)
  assert.equal(compilerStageRepairs({...failure,failureTimes:{[target]:250}},[proof],input).failureTimes[target],250)
})

test('完整原生阶段不要求局部扁平覆盖字段，安装只证明 hosted App；局部仍取覆盖交集', () => {
  const suite = { kind: 'full', mode: 'ios-smoke' }
  const original = { mode: 'ios-smoke', status: 'passed', timings: [
    { stage: 'install', status: 'passed', startedAt: 100, coverage: ['native-install/App/Debug'] },
    { stage: 'initialize', status: 'passed', startedAt: 120, coverage: ['native-initialize/App/Debug'] },
    { stage: 'test', status: 'failed', startedAt: 130, coverage: ['native-startup/App/Debug'] },
  ] }
  assert.deepEqual(measuredStageProofs(suite, original), {
    'native-install/App/Debug': 100, 'native-install/App/Debug/app': 100, 'native-initialize/App/Debug': 120,
  })
  for (const value of [measuredStageProofs(suite, original),
    measuredStageProofs({kind:'ui'}, {...original, coverage:['native-initialize/App/Debug']})]) {
    assert.equal(value['native-install/App/Debug/runner'], undefined)
    assert.equal(value['native-install/DictionaryTouch/Release/app'], undefined)
    assert.equal(value['native-startup/App/Debug'], undefined)
  }
  assert.deepEqual(measuredStageProofs({kind:'ui'}, {...original, coverage:['native-initialize/App/Debug']}),
    {'native-initialize/App/Debug':120})
  assert.deepEqual(measuredStageProofs(suite, {...original,status:'failed'}), {})
  assert.deepEqual(measuredStageProofs(suite, {...original,mode:'ios-touch'}), {})
})
const temporary = t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ios-delivery-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return root
}

test('完整原生主 XCTest 的实际回读解除旧回读失败，不扩展其他阶段或套件', () => {
  const suite = { kind: 'full', mode: 'ios-smoke' }
  const main = { stage: 'test', status: 'passed', startedAt: 200,
    coverage: ['native-startup/App/Debug'], log: '/original/native/test.log' }
  const original = { mode: 'ios-smoke', status: 'passed', timings: [main] }
  assert.deepEqual(measuredStageProofs(suite, original), {
    'native-startup/App/Debug': 200, 'native-readback/App/Debug': 200
  })
  for (const timing of [
    { ...main, status: 'failed' }, { ...main, stage: 'initialize' },
    { ...main, log: '/original/native/recovery.log' },
    { ...main, coverage: ['native-startup/DictionaryTouch/Release'] },
    { ...main, startedAt: 0 }
  ]) assert.equal(measuredStageProofs(suite, { ...original, timings: [timing] })['native-readback/App/Debug'], undefined)
  for (const definition of [{ kind: 'ui' }, { kind: 'full', mode: 'ios-touch' }])
    assert.equal(measuredStageProofs(definition, original)['native-readback/App/Debug'], undefined)
  assert.equal(measuredStageProofs(suite, { ...original, status: 'failed' })['native-readback/App/Debug'], undefined)
})

test('完整触摸读取已验证阶段，不要求局部扁平字段且不把 hosted 安装扩成 runner', () => {
  const proofs = measuredStageProofs({ kind: 'full', mode: 'ios-touch' }, {
    mode: 'ios-touch', status: 'passed', timings: [
      { stage: 'install', status: 'passed', startedAt: 100, coverage: ['native-install/App/Debug'] },
      { stage: 'test', status: 'passed', startedAt: 110, coverage: ['native-startup/DictionaryTouch/Release'] },
      { stage: 'check', status: 'passed', startedAt: 120, coverage: ['native-readback/DictionaryTouch/Release'] },
      { stage: 'initialize', status: 'failed', startedAt: 130, coverage: ['native-initialize/DictionaryTouch/Release'] }
    ]
  })
  assert.deepEqual(proofs, { 'native-install/App/Debug': 100,
    'native-startup/DictionaryTouch/Release': 110, 'native-readback/DictionaryTouch/Release': 120 })
})

test('UI 准备扫描保留全部更新失败，只验证补足阶段所需的最新成功来源', t => {
  const root = temporary(t), input = 'a'.repeat(64), env = { sdk: 'fixture' }
  const id = 'DictionaryUITests/DictionaryTouchTests/test00EightOriginalEntries'
  const initialize = 'native-initialize/DictionaryTouch/Release', startup = 'native-startup/DictionaryTouch/Release'
  const make = (time, status = 'passed', owner = { runId: 'session-a', simulatorId: 'device-a' }) => {
    const run = path.join(root, 'run-' + time)
    fs.mkdirSync(run)
    const result = { status, inputHash: 'b'.repeat(64), configuration: 'Release', executedCases: [id],
      completedAt: time + 4, coverage: [initialize, startup], timings: [
        { stage: 'initialize', status: 'passed', coverage: [initialize], startedAt: time + 1, finishedAt: time + 2 },
        { stage: 'test', status: 'passed', coverage: ['case/' + id], startedAt: time + 2, finishedAt: time + 3 }
      ], ...(status === 'failed' ? { failure: { required: [initialize] } } : {}) }
    fs.writeFileSync(path.join(run, 'result.json'), JSON.stringify(result))
    return { run, measurement: { host: measurementHost(), environment: JSON.stringify(env),
      startedAt: time, ...owner, cases: { [id]: 'current-case' } }, recordedStatus: status,
      recordedAt: time + 4, ...(status === 'failed' ? { recordedRequired: [initialize] } : {}) }
  }
  const rows = Array.from({ length: 40 }, (_, i) => make(100 + i * 10))
  let checked = 0
  const validate = (_root, run) => { checked++; return { result: JSON.parse(fs.readFileSync(path.join(run, 'result.json'))) } }
  const aliases = { [id]: ['current-case'] }
  const positive = uiPreparationProofs(root, input, env, rows, aliases, validate)
  assert.equal(checked, 1, '不能逐份重复校验较旧的同用途成功')
  assert.equal(positive.proofs[0].measuredInput, 'b'.repeat(64), '保留原输入，不刷新原报告摘要')
  // Put the latest negative last: early success must never hide it.
  const later = make(1000, 'failed')
  checked = 0
  const blocked = uiPreparationProofs(root, input, env, [...rows, later], aliases, validate)
  assert.equal(blocked.barriers[initialize], 1004)
  assert.equal(blocked.proofs.some(p => p.stages[initialize] > blocked.barriers[initialize]), false)
  assert.equal(checked, 1, '仅启动层仍可取一次来源；初始化仍被更新失败锁定')
  checked = 0
  assert.equal(uiPreparationProofs(root, input, env, rows, { [id]: ['changed-case'] }, validate).proofs.length, 0)
  assert.equal(checked, 0, '依赖不匹配先拒绝，不用昂贵校验发现同一事实')
  const foreign = make(1100, 'passed', { runId: 'session-b', simulatorId: 'device-b' })
  const crossDevice = uiPreparationProofs(root, input, env, [...rows, later, foreign], aliases, validate)
  const failure = { failureTimes: {}, repairs: [], errors: [] }
  assert.equal(uiPreparationRepairs(failure, crossDevice.proofs, input, crossDevice.barriers,
    crossDevice.failures).failureTimes[initialize], 1004, '其他设备的较新成功不能修复初始化')
  const own = make(1200)
  const repaired = uiPreparationProofs(root, input, env, [...rows, later, foreign, own], aliases, validate)
  assert.equal(uiPreparationRepairs(failure, repaired.proofs, input, repaired.barriers,
    repaired.failures).failureTimes[initialize], undefined)
})

test('T15 真实 V8 采集包含未导入文件；缺文件、映射、坏计数与伪造汇总均拒绝',async t => {
  const root = temporary(t), app = path.join(root,'app')
  fs.mkdirSync(path.join(app,'src'),{recursive:true})
  fs.symlinkSync(path.join(repository,'app/node_modules'),path.join(app,'node_modules'))
  fs.writeFileSync(path.join(app,'src/used.ts'),'export const value=1\n')
  fs.writeFileSync(path.join(app,'src/unused.ts'),'export function unused(){if(Date.now()>0)return 2; return 3}\n')
  fs.writeFileSync(path.join(app,'src/types.ts'),'export interface OnlyType { value:string }\n')
  fs.writeFileSync(path.join(app,'src/Panel.vue'),`<script setup lang="ts">import {ref,computed} from 'vue';const count=ref(1);const next=computed(()=>count.value+1)</script><template><button v-if="count" @click="count++">{{next}}</button></template>`)
  fs.writeFileSync(path.join(app,'src/sample.spec.ts'),"import {it,expect} from 'vitest';import {value} from './used';import Panel from './Panel.vue';it('sample',()=>{expect(value).toBe(1);expect(Panel).toBeDefined()})")
  const config = path.join(app,'vitest.config.mjs'), output = path.join(root,'reports')
  fs.writeFileSync(config,"import vue from '@vitejs/plugin-vue';export default {plugins:[vue()],test:{include:['src/**/*.spec.ts'],coverage:{provider:'v8',include:['src/**/*.{ts,vue}'],exclude:['src/**/*.spec.ts'],reporter:['json','json-summary']}}}")
  await runCommand(app,process.execPath,[path.join(repository,'app/node_modules/vitest/vitest.mjs'),'run','--config',config,'--coverage','--coverage.reportsDirectory='+output],path.join(root,'test.log'),20000)
  const raw = JSON.parse(fs.readFileSync(path.join(output,'coverage-final.json'))), summary = JSON.parse(fs.readFileSync(path.join(output,'coverage-summary.json')))
  const report = coverageReport(root,raw,summary)
  assert.deepEqual(report.files,['app/src/Panel.vue','app/src/types.ts','app/src/unused.ts','app/src/used.ts'])
  const unused = Object.keys(raw).find(x=>x.endsWith('/unused.ts'))
  assert.ok(Object.values(raw[unused].s).every(x=>x===0))
  const zero=structuredClone(raw),zeroSummary=structuredClone(summary)
  for(const value of Object.values(zero)){for(const key of ['s','f'])for(const id of Object.keys(value[key]))value[key][id]=0;for(const id of Object.keys(value.b))value.b[id].fill(0)}
  for(const value of Object.values(zeroSummary))for(const key of ['lines','statements','functions','branches']){value[key].covered=0;value[key].pct=value[key].total?0:100}
  assert.equal(coverageReport(root,zero,zeroSummary).totals.statements.pct,0)
  for (const mutate of [p=>delete p.raw[unused],p=>p.raw[unused].s[0]=-1,p=>delete p.raw[unused].statementMap,
    p=>p.summary.total.lines.covered++,p=>p.summary[unused].statements.covered++,p=>p.summary.total.lines.pct=999,
    p=>{for(const v of Object.values(p.raw))for(const k of ['statementMap','fnMap','branchMap','s','f','b'])v[k]={};for(const v of Object.values(p.summary))for(const k of ['lines','statements','functions','branches'])v[k]={total:0,covered:0,skipped:0,pct:100}},
    p=>{const key=Object.keys(p.raw[unused].fnMap)[0];p.raw[unused].fnMap[key].loc.end.line=-1}]) {
    const p = {raw:structuredClone(raw),summary:structuredClone(summary)}; mutate(p)
    assert.throws(()=>coverageReport(root,p.raw,p.summary))
  }
})

function installFixture() {
  const source = {commit:'c'.repeat(40),hash:'d'.repeat(64)}
  const suites = ['app-common','native-build','native-sqlite','touch','dependency-audit','scale-10000','scale-100000']
  const first = capacityEvidenceFixture(),second = capacityEvidenceFixture()
  second.observation.count=second.capture.count=second.capture.memory.count=100000
  const candidate = {source,configuration:'Release',workingTree:false,debugger:false,appId:'com.mybill.offline',
    artifactHash:'f'.repeat(64),capacityArtifactHash:first.receipt.artifactHash,measurementSourceHash:first.receipt.sourceHash,
    teamId:first.receipt.teamId,version:first.receipt.appVersion,buildVersion:first.receipt.buildVersion}
  return {ci:{status:'passed',profile:'final',completeCandidate:true,source,suites:suites.map(suite=>({suite,status:'passed'}))},candidate,
    devices:[first,second].map(p=>({receipt:p.receipt,observation:p.observation,capture:p.capture})),
    signature:{status:'passed',kind:'codesign',source,artifactHash:candidate.artifactHash,appId:candidate.appId,teamId:candidate.teamId,
      authorization:signingFixture(candidate),deviceId:first.receipt.deviceId,checkedAt:'2026-11-01T00:00:00Z',profileExpiresAt:'2027-01-01T00:00:00Z'},now:Date.parse('2026-11-23T00:00:00Z')}
}
function signingFixture(candidate) {
  return {signedEntitlements:{'application-identifier':'PREFIX1234.'+candidate.appId,'com.apple.developer.team-identifier':candidate.teamId,'get-task-allow':false},
    profileEntitlements:{'application-identifier':'PREFIX1234.*','com.apple.developer.team-identifier':candidate.teamId,'get-task-allow':false},
    profileTeamIds:[candidate.teamId],appIdPrefixes:['PREFIX1234'],signingCertificateSHA256:'a'.repeat(64),profileCertificatesSHA256:['a'.repeat(64)]}
}
const gate = p => installationGate(p.ci,p.candidate,p.devices,p.signature,p.now)
test('T15 安装汇总仅在工程、签名、1 万硬指标和 10 万完整观测全部满足后通过',()=>{
  assert.equal(gate(installFixture()).status,'passed')
  const reordered=installFixture()
  reordered.candidate.source={hash:reordered.candidate.source.hash,commit:reordered.candidate.source.commit}
  assert.equal(gate(reordered).status,'passed')
  const p = installFixture()
  p.devices[1].capture.samples.save.fill(2000)
  p.devices[1].capture.spans.save=Array(30).fill({start:0,end:2000})
  p.devices[1].capture.memory.windowEnd=2000
  p.devices[1].capture.memory.samples=Array.from({length:5},(_,i)=>({...p.devices[1].capture.memory.samples[0],at:i*500}))
  assert.equal(gate(p).observations[1].status,'observed-over-target')
  p.devices[0].capture.samples.save.fill(1000)
  p.devices[0].capture.spans.save=Array(30).fill({start:0,end:1000})
  assert.equal(gate(p).status,'passed')
  assert.ok(gate(p).timeoutWarnings.some(w=>w.label==='save'))
})
test('T15 安装汇总拒绝缺手机/缺报告、旧候选、Debug/模拟器、少样本、失控增长、取消及 1 万超标',()=>{
  const alters=[p=>p.devices=[],p=>p.devices.pop(),p=>p.devices[0].receipt.mode='simulator',p=>p.devices[0].receipt.debugger=true,
    p=>p.devices[0].receipt.deviceModel='iPhone 13',p=>p.devices[0].capture.samples.save.pop(),p=>delete p.devices[0].capture.samples['EXPENSE.QUALITY'],
    p=>p.devices[0].capture.unboundedGrowth=true,p=>p.devices[1].capture.crashed=true,p=>p.ci.status='cancelled',p=>p.ci.suites.pop(),
    p=>p.candidate.artifactHash='a'.repeat(64),p=>p.devices[0].receipt.commit='a'.repeat(40),p=>p.devices[0].receipt.artifactHash='a'.repeat(64),
    p=>p.signature.profileExpiresAt='2026-01-01',p=>p.signature.deviceId='other',p=>delete p.signature.authorization,p=>p.signature.authorization.profileEntitlements['application-identifier']='PREFIX1234.other.app',p=>p.devices[0].capture.memory.samples[1].webBytes=400_000_000]
  for (const alter of alters) {const p=installFixture();alter(p);assert.throws(()=>gate(p))}
})
test('T15 schema/seed/查询/恢复/锁与未知数据路径选择规模专项，单测不扩展、手动安装不自动选择',()=>{
  const r=registry(repository)
  for (const file of ['app/src/data/migrations/new.sql','app/src/data/seed/defaults.ts','app/src/data/entries/query.ts',
    'app/src/data/management/new.ts','app/package-lock.json','app/src/data/unknown-new.ts','app/src/new-feature.ts',
    'app/src/composables/useReportData.ts','app/src/api/reports.ts','app/src/components/ExpenseEntryForm.vue',
    'app/src/components/IncomeEntryForm.vue','app/src/components/LedgerListItem.vue','app/src/components/AppShell.vue']) {
    const selected=selectSuites(r,'change',[file]).map(s=>s.name)
    for (const name of ['scale-10000','scale-100000']) assert.ok(selected.includes(name),file+'/'+name)
    assert.ok(!selected.includes('install-gate'))
  }
  const migration=selectSuites(r,'change',['app/src/data/seed/new.ts'])
  assert.ok(migration.some(x=>x.name==='native-sqlite' && x.kind==='full' && x.mode==='ios-smoke'),
    'seed 修改仍须完整原生集成，包含三阶段成对恢复')
  assert.ok(!migration.some(x=>x.name==='recovery'),'已由完整原生严格覆盖，不重复运行独立恢复')
  assert.ok(selectSuites(r,'recovery').some(x=>x.name==='recovery'),'显式独立恢复入口仍可执行')
  for(const file of ['app/src/data/new.spec.ts','app/src/composables/useReportData.spec.ts','app/src/components/ExpenseEntryForm.spec.ts','app/src/api/types.d.ts'])
    assert.deepEqual(selectSuites(r,'change',[file]).map(x=>x.name),['secrets','app-common','workflow-quality'])
  assert.ok(!selectSuites(r,'change',['app/src/views/me/dictionaries/DictionaryDetailView.vue']).some(x=>x.name.startsWith('scale-')))
  const mixed=selectSuites(r,'change',['app/src/composables/useReportData.spec.ts','app/src/composables/useReportData.ts']).map(x=>x.name)
  assert.ok(mixed.includes('ui-report-dimensions')&&mixed.includes('scale-10000'))
})

test('T15 表单与抽屉共享组件选择跨页及容量专项，单测/声明排除且混合变更保留',()=>{
  const r=registry(repository)
  const shared=selectSuites(r,'change',['app/src/components/AppShell.vue']).map(x=>x.name)
  for(const suite of ['ui-entry','ui-personal','ui-lifecycle','ui-query','ui-reports','ui-report-dimensions',
    'ui-data-management','ui-dictionary-0','ui-ios-interaction','scale-10000','scale-100000']) assert.ok(shared.includes(suite),suite)
  for(const component of ['FormField','AppDrawer']) {
    const implementation='app/src/components/'+component+'.vue'
    const spec='app/src/components/'+component+'.spec.ts', declaration='app/src/components/'+component+'.d.ts'
    assert.deepEqual(selectSuites(r,'change',[implementation]).map(x=>x.name),shared)
    assert.deepEqual(selectSuites(r,'change',[spec,declaration]).map(x=>x.name),['secrets','app-common','workflow-quality'])
    assert.deepEqual(selectSuites(r,'change',[spec,declaration,implementation]).map(x=>x.name),shared)
  }
  assert.ok(!shared.includes('touch') && !shared.includes('install-gate'))
  assert.ok(!selectSuites(r,'change',['app/src/components/SettingsGroup.vue']).some(x=>x.name.startsWith('scale-')))
})

test('T15 安全基础门禁跨本地远端及固定模式保持，纯单测不误选原生专项', () => {
  const r = registry(repository)
  const names = suites => suites.map(s => s.name)
  const options = [
    ['change', { execution: 'local' }],
    ['change', { execution: 'remote' }],
    ['pull-request', { execution: 'remote' }]
  ]
  for (const [profile, context] of options) {
    for (const file of ['app/src/data/new.spec.ts', 'app/src/components/FormField.spec.ts', 'app/src/components/AppDrawer.d.ts']) {
      assert.deepEqual(names(selectSuites(r, profile, [file], context)),
        ['secrets', 'app-common', 'workflow-quality'], profile + '/' + file)
    }
    const mixed = selectSuites(r, profile, ['app/src/components/FormField.spec.ts', 'app/src/components/FormField.vue'], context)
    assert.ok(mixed.some(s => s.name === 'workflow-quality'))
    assert.ok(mixed.every(s => !r.onDemandSuites.includes(s.name)), profile + '/不隐式执行完整或容量专项')
    if (context.execution === 'local') {
      assert.ok(mixed.some(s => s.name === 'ui-entry'))
      assert.ok(mixed.some(s => s.name === 'ui-reports'))
    } else {
      assert.ok(mixed.every(s => ['secrets', 'quality', 'check', 'engineering', 'audit'].includes(s.kind)))
    }
  }
  for (const profile of ['scripts', 'common', 'app', 'final']) {
    const selected = names(selectSuites(r, profile))
    assert.ok(selected.includes('secrets'), profile)
    assert.ok(selected.includes('workflow-quality'), profile)
  }
})

test('T15 规模原始报告拒绝缺阶段、少跑、混轮、过时源码及伪造页面/内存指标',async t=>{
  const {validateScenario}=await import('../lib/ios-scenario-evidence.mjs')
  const {readScaleCold}=await import('../lib/ios-scale-run.mjs')
  const root=temporary(t), file=path.join(root,'cold.log')
  const toolchain=JSON.stringify(simulatorPerformancePolicy().environment)
  const {selected,result,logs}=scaleProtocolFixture(repository,toolchain,file)
  const check=p=>validateScenario(repository,'scale-10000',p.result,name=>{if(!p.logs[name])throw Error('missing');return p.logs[name]},name=>{fs.writeFileSync(file,p.logs[name]);return readScaleCold(file)})
  assert.doesNotThrow(()=>check({result,logs}))
  const alterCold=(p,key,value)=>{
    p.logs['capacity-cold.log']=p.logs['capacity-cold.log'].split('\n').map(line=>{
      if(!line.startsWith('IOS_CAPACITY_COLD_SAMPLE '))return line
      const x=JSON.parse(line.slice('IOS_CAPACITY_COLD_SAMPLE '.length));x[key]=value;return 'IOS_CAPACITY_COLD_SAMPLE '+JSON.stringify(x)
    }).join('\n')
    fs.writeFileSync(file,p.logs['capacity-cold.log'])
    const report=JSON.parse(p.logs['capacity-report.json']);report.cold=readScaleCold(file);p.logs['capacity-report.json']=JSON.stringify(report)
  }
  const alterMemory=(p,change)=>{const report=JSON.parse(p.logs['capacity-report.json']);change(report.memory);p.logs['capacity-report.json']=JSON.stringify(report)}
  // 同步原始页面日志及派生报告，确保拒绝来自时间窗语义，而非副本不一致。
  const alterPageWindow=(p,duration)=>{
    const report=JSON.parse(p.logs['capacity-report.json']),pages=report.pages
    pages.samples.list[0]=0.5
    pages.spans.list[0].end=pages.spans.list[0].start+duration
    p.logs['capacity-pages.log']=p.logs['capacity-pages.log'].replace(/^IOS_CAPACITY_PAGES .*$/m,'IOS_CAPACITY_PAGES '+JSON.stringify(pages))
    p.logs['capacity-report.json']=JSON.stringify(report)
  }
  const subMillisecond={result:structuredClone(result),logs:{...logs}}
  alterPageWindow(subMillisecond,0.5)
  assert.doesNotThrow(()=>check(subMillisecond),'合法亚毫秒时间窗仍接纳')
  for(const duration of [0,-0.25]) {
    const p={result:structuredClone(result),logs:{...logs}}
    alterPageWindow(p,duration)
    assert.throws(()=>check(p),/页面缺少指标或时间窗/)
  }
  for(const mutate of [
    p=>{const r=JSON.parse(p.logs['capacity-report.json']);r.receipt.environment.runtime='foreign';p.logs['capacity-report.json']=JSON.stringify(r)},
    p=>alterCold(p,'deviceId','foreign-device'),p=>alterCold(p,'mode','device'),p=>alterCold(p,'clockDefinition','launch-only'),
    p=>alterMemory(p,m=>m.runId='other'),p=>alterMemory(p,m=>m.deviceId='other'),p=>alterMemory(p,m=>m.datasetId='other'),
    p=>alterMemory(p,m=>delete m.samples[0].at),p=>alterMemory(p,m=>m.samples[0].at=-1),
    p=>alterMemory(p,m=>m.samples.reverse()),p=>alterMemory(p,m=>m.samples[1].at=m.samples[0].at),
    p=>alterMemory(p,m=>m.windowStart=0),p=>alterMemory(p,m=>m.windowEnd=9999),
    p=>alterMemory(p,m=>m.samples=[{...m.samples[0],at:3100},{...m.samples[1],at:3110}]),
    p=>delete p.logs['capacity-native.log'],p=>delete p.result.timings,p=>p.result.timings.pop(),
    p=>p.result.timings[0].status='running',p=>p.result.status='cancelled',
    p=>p.result.sourceHash='f'.repeat(64),p=>p.logs['capacity-cold.log']=p.logs['capacity-cold.log'].replace("testColdLaunch05]' passed", "testColdLaunch05]' skipped"),
    p=>{const r=JSON.parse(p.logs['capacity-report.json']);r.pages.datasetId='foreign';p.logs['capacity-report.json']=JSON.stringify(r)},
    p=>{const r=JSON.parse(p.logs['capacity-report.json']);r.memory.peakBytes=1;p.logs['capacity-report.json']=JSON.stringify(r)},
    p=>{const r=JSON.parse(p.logs['capacity-report.json']);r.phase='native';p.logs['capacity-report.json']=JSON.stringify(r)},
    p=>{const r=JSON.parse(p.logs['capacity-report.json']);r.memory.samples[0].appPid=0;p.logs['capacity-report.json']=JSON.stringify(r)}]) {
    const p={result:structuredClone(result),logs:{...logs}};mutate(p);assert.throws(()=>check(p))
  }
})


test('T15 final 缺任一规模观测须拒绝，不将普通 App 范围升级为完整候选',t=>{
  const root=temporary(t)
  for(const file of ['config/ios-ci.json','app/ios/App/UITests/DictionaryTouchTests.swift']) {
    fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true})
    fs.copyFileSync(path.join(repository,file),path.join(root,file))
  }
  const file=path.join(root,'config/ios-ci.json'),original=JSON.parse(fs.readFileSync(file))
  for(const name of ['scale-10000','scale-100000']) {
    const value=structuredClone(original)
    value.profiles.final=value.profiles.final.filter(x=>x!==name)
    value.suites['native-sqlite'].scenario=name
    fs.writeFileSync(file,JSON.stringify(value))
    assert.throws(()=>registry(root),/固定范围缺少必需门禁/)
  }
  assert.ok(!selectSuites(original,'app').some(x=>x.name.startsWith('scale-')))
})


test('T15 主失败与补偿失败经过落盘仍保留，原因链有界且循环不递归失控',async t=>{
  const root=temporary(t), file=path.join(root,'result.json')
  const primary=new Error('PRIMARY_DATASET_MISMATCH',{cause:new Error('SOURCE_INTEGRITY_FAILED')})
  try { await finishScale({failure:primary,stop:async()=>{throw new Error('SECONDARY_STOP_FAILED')}});assert.fail('must reject') }
  catch(error){fs.writeFileSync(file,JSON.stringify({error:errorMessage(error)}))}
  const result=JSON.parse(fs.readFileSync(file));for(const message of ['PRIMARY_DATASET_MISMATCH','SOURCE_INTEGRITY_FAILED','SECONDARY_STOP_FAILED'])assert.ok(result.error.includes(message))
  const cyclic=new Error('CYCLE');cyclic.cause=cyclic;assert.match(errorMessage(cyclic),/重复原因/)
  assert.ok(errorMessage(new AggregateError(Array.from({length:100},()=>new Error('x'.repeat(10000))),'root')).length<=8192)
})

test('T15 真实 CLI 的落盘与 stderr 保留聚合主失败，不触发工具链或模拟器',t=>{
  const root=temporary(t)
  fs.mkdirSync(path.join(root,'scripts'),{recursive:true});fs.mkdirSync(path.join(root,'app/native-tests'),{recursive:true})
  fs.cpSync(path.join(repository,'scripts/lib'),path.join(root,'scripts/lib'),{recursive:true})
  fs.copyFileSync(path.join(repository,'scripts/ios-app.mjs'),path.join(root,'scripts/ios-app.mjs'))
  fs.copyFileSync(path.join(repository,'app/native-tests/scenarios.json'),path.join(root,'app/native-tests/scenarios.json'))
  const preload=path.join(root,'inject.mjs')
  fs.writeFileSync(preload,`import fs from 'node:fs';const original=fs.renameSync;let fired=false;fs.renameSync=(from,to)=>{if(!fired&&String(to).includes('/ios-invocation-')){fired=true;throw new AggregateError([new Error('PRIMARY_FAILURE'),new Error('CLEANUP_FAILURE')],'combined')}return original(from,to)};`)
  const child=spawnSync(process.execPath,['--import',preload,'scripts/ios-app.mjs','debug','create'],{cwd:root,encoding:'utf8',timeout:10000})
  assert.equal(child.status,1);assert.match(child.stderr,/PRIMARY_FAILURE/);assert.match(child.stderr,/CLEANUP_FAILURE/)
  const base=path.join(root,'.local/ios/tmp/ai-agent'),dir=fs.readdirSync(base).find(x=>x.startsWith('ios-invocation-'))
  const result=JSON.parse(fs.readFileSync(path.join(base,dir,'result.json')))
  assert.equal(result.status,'failed');assert.match(result.error,/PRIMARY_FAILURE/);assert.match(result.error,/CLEANUP_FAILURE/)
  assert.ok(!fs.existsSync(path.join(base,'ios-command.lock')))
})
