import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { registry, selectSuites, createPlan, digest } from '../lib/ios-ci-plan.mjs'
import { testOnlyDependencyChange as classifyDependencyChange, nativeDependencyInput } from '../lib/ios-dependency-inputs.mjs'
import { uiSourceScope, uiScopePolicyInput } from '../lib/ios-ui-dependencies.mjs'
import { caseMeasurement, caseMeasurements, suiteMeasurement } from '../lib/ios-execution-inputs.mjs'
import { controlInputs, inputHash, requireEvidence, requireEvidenceSet, readState, beginFull, recordLocal, needsPhaseRepair } from '../lib/ios-verification.mjs'
import { coverageReport } from '../lib/ios-coverage.mjs'
import { captureCommonChecks, readCommonChecks, readOriginalFullCommon, restoreCommonChecks, validateCommonReuse, validateCommonChecks, registerEngineering, assertCommonFailureBarrier, assertSelectedFailureBarrier } from '../lib/ios-common-checks.mjs'
import { verifyFinalCandidate, verifyMaintenanceCandidate, registeredUiRepair, maintenanceCommonRepairs } from '../lib/ios-release-final.mjs'
import { checkScopeInputs, validationInput } from '../lib/ios-validation-policy.mjs'
import { productionIdentity } from '../lib/ios-manual-acceptance.mjs'
import { executeGroup, resultsDirectory, reconcile, validateSuiteEvidence } from '../lib/ios-ci-run.mjs'
import { localGate } from '../lib/ios-local-gate.mjs'
import { automaticLocalGate, rememberLocalResult } from '../lib/ios-local-delivery.mjs'
import { requiredModePhases } from '../lib/ios-test-reports.mjs'
import { nativeCases } from '../lib/ios-debug.mjs'
import { checkDefinition } from '../lib/ios-checks.mjs'
import { standaloneCompilerProofs, compilerInput, registerCompilerAttempt, verifiedCompilerProofs, withCompilerFailures, compilerStageRepairs } from '../lib/ios-compiler-proofs.mjs'
import { partialMeasurement, registerPartial, finishPartialMeasurement } from '../lib/ios-local-measurement.mjs'
import { partialRuns } from '../lib/ios-local-partials.mjs'
import { measurementHost } from '../lib/ios-evidence-inputs.mjs'
import { selection } from '../lib/ios-debug.mjs'
import { dependencyUsage } from '../lib/ios-dependency-usage.mjs'
import { completeInvocation } from '../lib/ios-evidence-terminal.mjs'
import { recoveryFailureBarrier } from '../lib/ios-formal-failures.mjs'
import { dependencyAnalysisBudget, moduleLoads } from '../lib/ios-dependency-loaders.mjs'
import { createRequire } from 'node:module'

test('加载器长链：自引用和相互引用保持有界增长，深链预算耗尽不授予豁免', () => {
  const source = `
    import assert from 'node:assert/strict';
    import {createRequire} from 'node:module';
    import {moduleLoads, dependencyAnalysisBudget} from './scripts/lib/ios-dependency-loaders.mjs';
    const ts=createRequire(new URL('./app/package.json',import.meta.url))('typescript');
    const results=[];
    for (const count of [16,128,1024]) {
      const code='var require;'+('require=require;'.repeat(count))+'require.resolve("jsdom")';
      const budget=dependencyAnalysisBudget();
      assert.deepEqual(moduleLoads(ts,ts.createSourceFile('loader.cjs',code,ts.ScriptTarget.Latest,true),{budget}),['jsdom']);
      results.push({count,steps:budget.stats().steps});
    }
    assert.ok(results[2].steps < results[1].steps*12,JSON.stringify(results));
    const mutual='var require; let a=require; let b=a; a=b; b=a; a.resolve("jsdom")';
    assert.throws(()=>moduleLoads(ts,ts.createSourceFile('mutual.cjs',mutual,ts.ScriptTarget.Latest,true)),/不明确|循环|递归|预算/);
    const forward=Array.from({length:512},(_,i)=>'const a'+i+'=a'+(i+1)+';').join('')+'const a512=require;a0.resolve("jsdom")';
    assert.throws(()=>moduleLoads(ts,ts.createSourceFile('forward.cjs',forward,ts.ScriptTarget.Latest,true)),/预算/);
    console.log(JSON.stringify(results));
  `
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: repository, encoding: 'utf8', timeout: 10000
  })
  assert.equal(JSON.parse(output).at(-1).count, 1024)
})

test('依赖分析预算：操作数、体积、深度和耗时耗尽均保守保留，预算不能放宽或重启', t => {
  for (const options of [{ maxSteps: 2000001 }, { maxMs: 5001 }, { maxDepth: 0 }, { wrongLimit: 1 }])
    assert.throws(() => dependencyAnalysisBudget(options), /预算无效/)
  let time = 0
  const clock = dependencyAnalysisBudget({ now: () => time })
  time = 6000
  assert.throws(() => clock.step(0), /预算/)
  time = 0
  assert.throws(() => clock.step(), /预算/, '耗尽后不能重启预算')
  const size = dependencyAnalysisBudget({ maxSource: 4 })
  assert.throws(() => size.source('large.ts', '12345'), /体积/)
  const total = dependencyAnalysisBudget({ maxTotal: 5 })
  total.source('a', '123')
  assert.throws(() => total.source('b', '456'), /总体积/)
  const ts = createRequire(new URL('../../app/package.json', import.meta.url))('typescript')
  let reads = 0
  const finishing = dependencyAnalysisBudget({ now: () => ++reads < 3 ? 0 : 6000 })
  assert.throws(() => moduleLoads(ts, ts.createSourceFile('short.mjs', 'export const value=1', ts.ScriptTarget.Latest, true),
    { budget: finishing }), /耗时/, '短 AST 也必须检查收尾耗时，不能依赖第 128 次操作采样')
  const p = fixture(t)
  const before = { scripts: { build: 'vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  p.write('app/vite.config.ts', 'export default {}')
  assert.equal(classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root }), true)
  let tick = 0
  for (const analysisLimits of [{ maxSteps: 1 }, { maxDepth: 1 }, { maxSource: 4 }, { maxTotal: 4 },
    { maxMs: 1, now: () => tick += 2 }]) {
    let reason
    const context = { root: p.root, analysisLimits, onUnknown: error => { reason = error.message } }
    assert.equal(classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), context), false)
    assert.match(reason, /预算/)
    const usage = dependencyUsage(context, before)
    assert.equal(usage.testScript, true)
    assert.deepEqual([...usage.packages].sort(), ['@vitest/coverage-v8', 'jsdom', 'vitest'])
  }
})

test('模块格式：明确 ESM 无 CJS 初值，最近 package 与变更前后两侧均参与判断', t => {
  const p = fixture(t)
  p.write('app/vite.config.ts', 'export default {}')
  const code = 'var require; require ??= value=>"business:"+value; console.log(require("jsdom"))'
  const check = (file, type, changes) => {
    p.write('app/' + file, code)
    const before = { scripts: { build: 'node ' + file + ' && vite build' },
      ...(type ? { type } : {}), devDependencies: { jsdom: '1', vite: '1' } }
    const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root, changes })
  }
  for (const ext of ['mjs', 'mts']) assert.equal(check('loader.' + ext, 'commonjs'), true, ext)
  for (const ext of ['cjs', 'cts']) assert.equal(check('loader.' + ext, 'module'), false, ext)
  assert.equal(check('loader.js', 'module'), true)
  assert.equal(check('loader.ts', 'module'), true)
  assert.equal(check('loader.js', 'commonjs'), false)
  assert.equal(check('loader.ts'), false, '未知格式不猜测无包装器初值')
  assert.equal(check('loader.js', 'invalid'), false, '非法 package type 不猜测格式')
  p.write('app/nested/package.json', { type: 'module' })
  assert.equal(check('nested/loader.js', 'commonjs'), true, '最近 package 覆盖父级')
  for (const invalid of ['null', '[]', '"module"', '{"type":null}']) {
    p.write('app/nested/package.json', invalid)
    assert.equal(check('nested/loader.js', 'module'), false, '存在但无效的包边界不能退回父级 ESM：' + invalid)
  }
  p.write('app/nested/package.json', { type: 'module' })
  const changes = new Map([['app/nested/package.json', {
    before: '{"type":"commonjs"}', after: '{"type":"module"}'
  }]])
  assert.equal(check('nested/loader.js', 'module', changes), false, '前侧 CJS 真实使用不能由新侧 ESM 掩盖')
  for (const [before, after] of [[null, '{"type":"module"}'], ['{"type":"module"}', null]]) {
    const change = new Map([['app/nested/package.json', { before, after }]])
    assert.equal(check('nested/loader.js', 'commonjs', change), false, '新增/删除包边界不能跨侧混用')
  }
  // ESM can still construct a real Node loader; format recognition must not waive it.
  p.write('app/real.mjs', 'import {createRequire} from "node:module"; const load=createRequire(import.meta.url); load("jsdom")')
  const real = { type: 'module', scripts: { build: 'node real.mjs && vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  assert.equal(classifyDependencyChange('app/package.json', JSON.stringify(real),
    JSON.stringify({ ...real, devDependencies: { ...real.devDependencies, jsdom: '2' } }), { root: p.root }), false)
  p.write('package.json', { type: 'module' })
  p.write('scripts/loader.js', code)
  const outside = { type: 'commonjs', scripts: { build: 'node ../scripts/loader.js && vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  assert.equal(classifyDependencyChange('app/package.json', JSON.stringify(outside),
    JSON.stringify({ ...outside, devDependencies: { ...outside.devDependencies, jsdom: '2' } }), { root: p.root }), true,
  'App 之外脚本读取自己的包边界')
  p.write('app/loader.mjs', code)
  assert.equal(execFileSync(process.execPath, ['loader.mjs'], { cwd: path.join(p.root, 'app'), encoding: 'utf8' }).trim(), 'business:jsdom')
})

const repository = new URL('../../', import.meta.url).pathname
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-verification-policy-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, value) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
  for (const directory of ['app/src', 'app/native-tests', 'app/test-support', 'app/public', 'scripts/lib', 'scripts/tests'])
    fs.mkdirSync(path.join(root, directory), { recursive: true })
  for (const file of [...controlInputs, 'app/capacitor.config.ts', 'app/vite.config.ts', 'app/tsconfig.json', 'app/tsconfig.tools.json',
    'scripts/normalize-capacitor-spm.mjs']) if (!fs.existsSync(path.join(root, file))) write(file, '')
  write('app/package.json', { name: 'fixture', version: '0.2.0' })
  write('app/package-lock.json', { lockfileVersion: 3, packages: { '': { name: 'fixture' } } })
  write('scripts/tests/ios-fixture.test.mjs', '')
  write('config/ios-ci.json', fs.readFileSync(path.join(repository, 'config/ios-ci.json'), 'utf8'))
  const policy = JSON.parse(fs.readFileSync(path.join(root, 'config/ios-ci.json')))
  policy.macosScriptFiles = ['scripts/tests/ios-fixture.test.mjs']
  policy.commonOnlyScriptFiles = []
  write('config/ios-ci.json', policy)
  write('app/ios/App/NativeTests/NativeSqliteTests.swift', fs.readFileSync(path.join(repository, 'app/ios/App/NativeTests/NativeSqliteTests.swift'), 'utf8'))
  write('app/ios/App/UITests/DictionaryTouchTests.swift', fs.readFileSync(path.join(repository, 'app/ios/App/UITests/DictionaryTouchTests.swift'), 'utf8'))
  write('app/src/sample.ts', 'export const value = 1')
  return { root, write }
}

function lockFixture() {
  return {
    lockfileVersion: 3, packages: {
      '': { dependencies: { vue: '1' }, devDependencies: { vite: '1', jsdom: '1' } },
      'node_modules/vue': { version: '1' },
      'node_modules/vite': { version: '1', dev: true, dependencies: { shared: '1' } },
      'node_modules/jsdom': { version: '1', dev: true, dependencies: { shared: '1', 'test-leaf': '1' } },
      'node_modules/shared': { version: '1', dev: true },
      'node_modules/test-leaf': { version: '1', dev: true }
    }
  }
}

test('依赖选测：纯测试版本与脚本不启动原生，编译/运行/未知或不完整依赖仍保守命中', t => {
  const r = registry(repository), file = 'app/package.json'
  const before = JSON.parse(fs.readFileSync(path.join(repository, file))), after = structuredClone(before)
  after.devDependencies.jsdom = '27.4.1'
  after.scripts.test = 'vitest run --bail=1'
  const changes = new Map([[file, { before: JSON.stringify(before), after: JSON.stringify(after) }]])
  for (const profile of ['change', 'pull-request']) {
    const selected = selectSuites(r, profile, [file], { execution: profile === 'change' ? 'local' : 'remote', changes, root: repository }).map(s => s.name)
    assert.ok(selected.includes('app-tests') && selected.includes('dependency-audit'))
    assert.ok(!selected.includes('app-common'))
    assert.ok(!selected.includes('native-build') && !selected.includes('native-sqlite'))
  }
  const legacy = { ...r }; delete legacy.ciCheckScope
  assert.ok(selectSuites(legacy, 'pull-request', [file], { changes, root: repository }).some(s => s.name === 'app-common'))
  // Version/lock-graph boundaries use an explicit small build, not repeated full
  // App AST scans. The real App's two routing profiles and npm graph stay below.
  const p = fixture(t), context = { root: p.root }
  const manifest = { dependencies: { vue: '1' }, devDependencies: { vite: '1', jsdom: '1' },
    scripts: { build: 'vite build', test: 'vitest run' } }
  p.write(file, manifest)
  p.write('app/vite.config.ts', 'export default {}')
  const check = (file, before, after) => classifyDependencyChange(file, before, after, context)
  for (const mutate of [p => p.devDependencies.vite = '99', p => p.dependencies.vue = '99',
  p => p.devDependencies.unknown = '1', p => p.scripts.build = 'other-build']) {
    const value = structuredClone(manifest)
    mutate(value)
    assert.equal(check(file, JSON.stringify(manifest), JSON.stringify(value)), false)
  }
  const lock = lockFixture(), changed = structuredClone(lock)
  changed.packages['node_modules/jsdom'].version = '2'
  changed.packages['node_modules/test-leaf'].version = '2'
  p.write('app/package-lock.json', lock)
  assert.equal(check('app/package-lock.json', JSON.stringify(lock), JSON.stringify(changed)), true)
  changed.packages['node_modules/shared'].version = '2'
  assert.equal(check('app/package-lock.json', JSON.stringify(lock), JSON.stringify(changed)), false)
  delete changed.packages['node_modules/shared']
  assert.equal(check('app/package-lock.json', JSON.stringify(lock), JSON.stringify(changed)), false)
  assert.equal(check(file, null, JSON.stringify(after)), false)
  assert.equal(check(file, '{broken', JSON.stringify(after)), false)
  assert.equal(check(file, '{}', JSON.stringify({ devDependencies: { jsdom: '1' }, scripts: { test: 'vitest' } })), true)
  const nextVersion = before.version.split('.').map(Number)
  nextVersion[2] += 1
  assert.notEqual(nativeDependencyInput(file, JSON.stringify(before), { root: repository }), nativeDependencyInput(file, JSON.stringify({ ...before, version: nextVersion.join('.') }), { root: repository }))
  const realLock = fs.readFileSync(path.join(repository, 'app/package-lock.json'), 'utf8'), updated = JSON.parse(realLock)
  updated.packages['node_modules/jsdom'].version += '-policy-probe'
  updated.packages[''].devDependencies.jsdom = updated.packages['node_modules/jsdom'].version
  assert.equal(classifyDependencyChange('app/package-lock.json', realLock, JSON.stringify(updated), { root: repository }), true,
    '实际 npm 锁图中未安装的可选平台分支不误拦纯测试依赖')
})

test('依赖实际用途：构建调用 test、构建配置/探针/业务导入及未知命令不允许测试豁免', t => {
  const p = fixture(t), context = { root: p.root }, file = 'app/package.json'
  const before = { scripts: { build: 'vite build', test: 'vitest run', 'probe:bundle': 'vite build --config native-tests/vite.config.ts' }, devDependencies: { jsdom: '1', vitest: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  p.write(file, before)
  p.write('app/native-tests/vite.config.ts', 'export default {}')
  p.write('app/vite.config.ts', 'new URL("./generated-output", import.meta.url)')
  const check = (b = before, a = after, c = context) => classifyDependencyChange(file, JSON.stringify(b), JSON.stringify(a), c)
  assert.equal(check(), true)
  assert.equal(classifyDependencyChange(file, JSON.stringify(before), JSON.stringify(after)), false, '缺用途上下文不能豁免')
  for (const [source, code] of [
    ['app/src/consumer.ts', 'import { JSDOM } from "jsdom"; export const parser=JSDOM'],
    ['app/vite.config.ts', 'import "jsdom"'],
    ['app/native-tests/probe.ts', 'import "jsdom"']
  ]) {
    p.write(source, code)
    if (source.includes('native-tests')) p.write('app/native-tests/vite.config.ts', 'new URL("./probe.ts", import.meta.url)')
    assert.equal(check(), false, source)
    const lock = lockFixture(), updated = structuredClone(lock)
    updated.packages['node_modules/jsdom'].version = '2'
    assert.equal(classifyDependencyChange('app/package-lock.json', JSON.stringify(lock), JSON.stringify(updated), context), false,
      '实际构建消费的测试包在锁图中也不能排除')
    p.write(source, '')
  }
  const b = { ...before, scripts: { ...before.scripts, build: 'npm run generate && vite build', generate: 'npm run test', test: 'node ./one.mjs' } }
  p.write('app/one.mjs', 'export const generate=1')
  p.write('app/two.mjs', 'export const generate=2')
  assert.equal(check(b, { ...b, scripts: { ...b.scripts, test: 'node ./two.mjs' } }), false)
  assert.equal(dependencyUsage(context, b).testScript, true)
  const unknown = { ...before, scripts: { build: 'some-unknown-builder', test: 'vitest run' } }
  assert.equal(check(unknown, { ...unknown, devDependencies: after.devDependencies }), false)
  p.write('app/src/consumer.ts', 'import "jsdom"')
  const changes = new Map([['app/src/consumer.ts', { before: 'import "jsdom"', after: '' }]])
  assert.equal(check(before, after, { root: p.root, changes }), false, '删除构建消费者的同轮变更仍保留旧侧要求')
  p.write('app/src/consumer.ts', 'import(variable)')
  assert.equal(check(), false, '动态导入无法证明仅测试使用')
  p.write('app/src/consumer.ts', '')
  for (const code of [
    'import {createRequire as make} from "node:module"; const load=make(import.meta.url); load(variable)',
    'import * as module from "node:module"; const load=module.createRequire(import.meta.url); load.resolve(variable)',
    'const load=require; load(variable)'
  ]) {
    p.write('app/vite.config.ts', code)
    assert.equal(check(), false, '别名或解析调用仍不能放行未知依赖')
  }
})

test('依赖入口：npm 根脚本前后钩子、嵌套生命周期与 Vite 配置参数均保留实际消费者', t => {
  const p = fixture(t)
  const base = {
    scripts: { build: 'vite build', 'native:sync': 'vite build', 'probe:bundle': 'vite build' },
    devDependencies: { jsdom: '1', vite: '1' }
  }
  p.write('app/consumer.mjs', 'import "jsdom"')
  const changed = manifest => {
    const after = structuredClone(manifest)
    after.devDependencies.jsdom = '2'
    return classifyDependencyChange('app/package.json', JSON.stringify(manifest), JSON.stringify(after), { root: p.root })
  }
  for (const name of ['build', 'native:sync', 'probe:bundle']) {
    for (const prefix of ['pre', 'post']) {
      const manifest = { ...base, scripts: { ...base.scripts, [prefix + name]: 'node ./consumer.mjs' } }
      p.write('app/package.json', manifest)
      assert.equal(changed(manifest), false, prefix + name)
    }
  }
  for (const option of ['--config consumer.mjs', '--config=consumer.mjs', '-c consumer.mjs', '-c=consumer.mjs']) {
    const manifest = { ...base, scripts: { ...base.scripts, build: 'vite build ' + option } }
    p.write('app/package.json', manifest)
    assert.equal(changed(manifest), false, option)
  }
  const nested = { ...base, scripts: { ...base.scripts, build: 'npm run generate', generate: 'vite build', pregenerate: 'node ./consumer.mjs' } }
  p.write('app/package.json', nested)
  assert.equal(changed(nested), false)
  const deleted = new Map([['app/consumer.mjs', { before: 'import "jsdom"', after: '' }]])
  const before = { ...base, scripts: { ...base.scripts, prebuild: 'node ./consumer.mjs' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  assert.equal(classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after),
    { root: p.root, changes: deleted }), false, '前侧实际消费不能被同轮删除遮蔽')
  for (const option of ['--config=', '--config', '--config=a.mjs --config=b.mjs', '-cunknown']) {
    const manifest = { ...base, scripts: { ...base.scripts, build: 'vite build ' + option } }
    p.write('app/package.json', manifest)
    assert.equal(changed(manifest), false, '未知/缺失参数保守保留')
  }
})

test('依赖语法：普通字符串、日志及业务函数不消费包，真实导入和解析仍保护', t => {
  const p = fixture(t)
  const before = { scripts: { build: 'vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  p.write('app/package.json', before)
  const check = () => classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  for (const source of ['console.log("jsdom")', 'const names=["jsdom"]; names.includes("jsdom")',
    'function route(value) {return value}; route("jsdom/path")', 'const value="jsdom"; export {value}',
    'const router={resolve(value) {return value}}; router.resolve("jsdom")']) {
    p.write('app/src/consumer.ts', source)
    assert.equal(check(), true, source)
  }
  for (const source of ['import "jsdom"', 'export {JSDOM} from "jsdom"', 'import("jsdom")',
    'require("jsdom")', 'require.resolve("jsdom")', 'module.require("jsdom")',
    'import.meta.resolve("jsdom")', 'import jsdom = require("jsdom")',
    'import {createRequire as make} from "node:module"; const load=make(import.meta.url); load("jsdom")']) {
    p.write('app/src/consumer.ts', source)
    assert.equal(check(), false, source)
  }
})

test('加载器绑定：赋值、逻辑赋值和别名均追踪真实来源，局部同名函数与对象不误判', t => {
  const p = fixture(t)
  const before = { scripts: { build: 'vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  p.write('app/package.json', before)
  const check = code => {
    p.write('app/vite.config.ts', code + '\nexport default {}')
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const code of [
    'import {createRequire} from "node:module"; let load; load=createRequire(import.meta.url); load("jsdom")',
    'import {createRequire as make} from "node:module"; let load; load ??= make(import.meta.url); load.resolve("jsdom")',
    'import * as NodeModule from "node:module"; let load; load=NodeModule.createRequire(import.meta.url); const alias=load; alias("jsdom")',
    'const {createRequire:make}=require("node:module"); let load; load=make(import.meta.url); load("jsdom")',
    'import * as NodeModule from "node:module"; let load; load=NodeModule["createRequire"](import.meta.url); load["resolve"]("jsdom")',
    'import NodeModule = require("node:module"); let load; load=NodeModule.createRequire(import.meta.url); load("jsdom")',
    'import {createRequire as make} from "node:module"; let load; let alias; load=alias; alias=load; alias=make(import.meta.url); load("jsdom")',
    'import {createRequire} from "node:module"; const holder={load:createRequire(import.meta.url)}; holder.load("jsdom")'
  ]) assert.equal(check(code), false, code)
  for (const code of [
    'const require=(value)=>value; require("jsdom")',
    'function require(value) {return value}; require.resolve=()=>"jsdom"; require.resolve("jsdom")',
    'const module={require(value) {return value}}; module.require("jsdom")',
    'function createRequire(value) {return value}; const load=createRequire; load("jsdom")',
    'import {createRequire as make} from "node:module"; function business(make) {const load=make; return load("jsdom")}',
    'import * as NodeModule from "node:module"; function business(NodeModule) {return NodeModule.createRequire("jsdom")}',
    'class Business {static {const require=(value)=>value; require("jsdom")}}',
    'let count=0; count=count+1; console.log("jsdom",count)'
  ]) assert.equal(check(code), true, code)
  const beforeCode = 'import {createRequire} from "node:module"; let load; load=createRequire(import.meta.url); load("jsdom")'
  p.write('app/vite.config.ts', 'export default {}')
  const changes = new Map([['app/vite.config.ts', { before: beforeCode, after: 'export default {}' }]])
  assert.equal(classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after),
    { root: p.root, changes }), false, '前侧真实加载器不会被新侧移除遮蔽')
  p.write('app/loader.ts', 'import {createRequire} from "node:module"; export const load=createRequire(import.meta.url)')
  assert.equal(check('import {load} from "./loader"; load("jsdom")'), false, '导出加载器不能被当成普通导入漏检')
})

test('加载器赋值返回值：嵌套、直接调用及别名消费保留真实能力', () => {
  const ts = createRequire(new URL('../../app/package.json', import.meta.url))('typescript')
  for (const source of [
    'var require; require=(require=require); require("jsdom")',
    'var saved; var require; require=(saved=require); require("jsdom")',
    'var saved; const alias=(saved=require); alias("jsdom")',
    'var saved; (saved=require)("jsdom")',
    'var a,b; const alias=(a=(b=require)); alias.resolve("jsdom")',
    'var saved; var module; module=(saved=module); module.require("jsdom")',
    'var saved; const holder=(saved=module); holder.require("jsdom")',
    'var require; const alias=(require ||= value=>value); alias("jsdom")',
    'var require; const alias=(require ??= value=>value); alias("jsdom")',
    'var require; const alias=(require &&= require); alias("jsdom")'
  ]) assert.deepEqual(moduleLoads(ts, ts.createSourceFile('loader.cjs', source, ts.ScriptTarget.Latest, true)), ['jsdom'], source)
  for (const body of [
    'let saved; const load=(saved=createRequire)(import.meta.url); load("jsdom")',
    'let saved; const load=(saved=createRequire(import.meta.url)); load.resolve("jsdom")',
    'var require; const alias=(require ??= createRequire(import.meta.url)); alias("jsdom")',
    'var require; const alias=(require ||= createRequire(import.meta.url)); alias("jsdom")'
  ]) {
    const source = 'import {createRequire} from "node:module";' + body
    assert.deepEqual(moduleLoads(ts, ts.createSourceFile('loader.mjs', source, ts.ScriptTarget.Latest, true)), ['jsdom'], source)
  }
  assert.equal(execFileSync(process.execPath, ['--input-type=commonjs', '-e',
    'var saved; var require; require=(saved=require); console.log(typeof require("node:fs").readFileSync)'],
  { encoding: 'utf8' }).trim(), 'function')
})

test('加载器赋值选测：真实返回值不能豁免专项，普通业务赋值不误拦', t => {
  const p = fixture(t)
  p.write('app/vite.config.ts', 'export default {}')
  const before = { scripts: { build: 'node loader.cjs && vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  const check = source => {
    p.write('app/loader.cjs', source)
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const source of [
    'var saved; var require; require=(saved=require); require("jsdom")',
    'var saved; const alias=(saved=require); alias("jsdom")',
    'var saved; const load=(saved=require("node:module").createRequire)(__filename); load("jsdom")'
  ]) {
    assert.equal(check(source), false, source)
    const changes = new Map([['app/package.json', { before: JSON.stringify(before), after: JSON.stringify(after) }]])
    const selected = selectSuites(registry(p.root), 'change', ['app/package.json'], { root: p.root, changes, execution: 'local' }).map(s => s.name)
    assert.ok(selected.includes('native-build') && selected.includes('native-sqlite'), source)
  }
  for (const source of [
    'var saved; const alias=(saved=value=>value); alias("jsdom")',
    'var require; require=(require=value=>value); require("jsdom")',
    'var saved; const alias=(saved={resolve:value=>value}); alias.resolve("jsdom")',
    'let saved=value=>value; const alias=(saved ||= value=>value); alias("jsdom")',
    'let saved=value=>value; const alias=(saved &&= value=>value); alias("jsdom")',
    'let saved=value=>value; const alias=(saved ??= value=>value); alias("jsdom")',
    'const holder={}; const alias=(holder.load=value=>value); alias("jsdom")',
    'let saved; const alias=flag ? ((saved=value=>value)) : value=>value; alias("jsdom")',
    'let count=0; const result=(count+=1); console.log(result,"jsdom")'
  ]) assert.equal(check(source), true, source)
})

test('加载器赋值不确定消费：分支、包装及逃逸不能丢失能力后放行', t => {
  const p = fixture(t)
  p.write('app/vite.config.ts', 'export default {}')
  const before = { scripts: { build: 'node loader.cjs && vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  for (const source of [
    'var saved; const alias=flag ? (saved=require) : business; alias("jsdom")',
    'var saved; const alias=flag ? (((saved=require))) : business; alias("jsdom")',
    'const alias=flag ? (((require))) : business; alias("jsdom")',
    'var saved; const alias=(flag ? (saved=require) : business); alias("jsdom")',
    'var saved; const alias=((saved=require),saved); alias("jsdom")',
    'var saved; consume(((saved=require)))',
    'var saved; const holder={load:((saved=require))}; holder.load("jsdom")',
    'var saved; const holder=[((saved=require))]; holder[0]("jsdom")',
    'var saved; const alias=flag ? (saved ||= require) : business; alias("jsdom")',
    'const holder={}; const alias=(holder.load=require); alias("jsdom")',
    'var saved; function capture() {return ((saved=require))}; capture()("jsdom")',
    'var require; if(flag) require=value=>value; const alias=(require ||= value=>value); alias("jsdom")'
  ]) {
    p.write('app/loader.cjs', source)
    assert.equal(classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root }), false, source)
  }
  const ts = createRequire(new URL('../../app/package.json', import.meta.url))('typescript')
  for (const body of [
    'let saved; const alias=flag ? (((saved=createRequire(import.meta.url))) as unknown) : business; alias("jsdom")',
    'let saved; consume(((saved=createRequire(import.meta.url)))!)',
    'let saved; const alias=flag ? ((saved=createRequire(import.meta.url)) satisfies unknown) : business; alias("jsdom")'
  ]) {
    const source = 'import {createRequire} from "node:module";' + body
    assert.throws(() => moduleLoads(ts, ts.createSourceFile('loader.mts', source, ts.ScriptTarget.Latest, true)), /逃逸|无法确认/, source)
  }
})

test('加载器导出：导出后赋值及解构导出的能力不能跨模块漏检，普通值导出不误拦', t => {
  const p = fixture(t)
  const before = { scripts: { build: 'vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  const check = code => {
    p.write('app/loader.ts', code)
    p.write('app/vite.config.ts', 'import {load} from "./loader"; load("jsdom"); export default {}')
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const code of [
    'import {createRequire} from "node:module"; export let load; load=createRequire(import.meta.url)',
    'import {createRequire} from "node:module"; export let load; load ??= createRequire(import.meta.url)',
    'import {createRequire} from "node:module"; export let load; const alias=createRequire; load=alias(import.meta.url)',
    'import {createRequire} from "node:module"; export const {resolve:load}=createRequire(import.meta.url)',
    'import {createRequire} from "node:module"; let load; load=createRequire(import.meta.url); export {load}'
  ]) assert.equal(check(code), false, code)
  for (const code of ['export let load; load=(value)=>value',
    'export const {load}={load:(value)=>value}', 'export let load=(value)=>value; {let load; load=2}'])
    assert.equal(check(code), true, code)
})

test('加载器声明与解构：环境类型不遮蔽 Node 能力，真实局部值和同名业务解构不误拦', t => {
  const p = fixture(t)
  const before = { scripts: { build: 'vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  const check = code => {
    p.write('app/vite.config.ts', code + '\nexport default {}')
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const code of ['const {resolve:load}=require; load("jsdom")',
    'const {require:load}=module; load("jsdom")',
    'import {createRequire} from "node:module"; const {resolve:load}=createRequire(import.meta.url); load("jsdom")',
    'declare const require: (name:string)=>unknown; require("jsdom")',
    'declare const module: {require(name:string):unknown}; module.require("jsdom")',
    'declare global {var require: (name:string)=>unknown}; require("jsdom")',
    'declare namespace module {function require(name:string):unknown}; module.require("jsdom")',
    'var require; require("jsdom")', 'var module; module.require("jsdom")',
    'interface require {}; require("jsdom")', 'type module = {}; module.require("jsdom")'])
    assert.equal(check(code), false, code)
  for (const code of ['const require={resolve:(value)=>value}; const {resolve:load}=require; load("jsdom")',
    'const module={require:(value)=>value}; const {require:load}=module; load("jsdom")',
    'function business(require) {const {resolve:load}=require; return load("jsdom")}',
    'function business() {var require; require("jsdom")}',
    'declare const module: unknown; function business(module) {return module.require("jsdom")}',
    'declare namespace module {function require(name:string):unknown}; const message="jsdom"',
    'declare const require: unknown; class B {static {const require=(value)=>value; require("jsdom")}}'])
    assert.equal(check(code), true, code)
})

test('加载器提升：模块块内 var 保留 CJS 能力，函数和静态块内局部值不误拦', t => {
  const p = fixture(t)
  p.write('app/vite.config.ts', 'export default {}')
  const before = { scripts: { build: 'node loader.cjs && vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  const check = code => {
    p.write('app/loader.cjs', code)
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const code of ['if (true) {var require;} require.resolve("jsdom")',
    'try {} finally {var module;} module.require("jsdom")',
    'for (var require; false;) {} require.resolve("jsdom")',
    '{ {var require;} } const {resolve:load}=require; load("jsdom")'])
    assert.equal(check(code), false, code)
  for (const code of ['function f() {if (true) {var require;} require("jsdom")}',
    'class F {static {if (true) {var require;} require("jsdom")}}',
    'const require=(value)=>value; if (true) {var other;} require("jsdom")'])
    assert.equal(check(code), true, code)
  // Exercise real CJS wrapper semantics with a builtin, without loading test packages.
  p.write('app/loader.cjs', 'if (true) {var require;} console.log(require.resolve("node:fs"))')
  assert.equal(execFileSync(process.execPath, ['loader.cjs'], { cwd: path.join(p.root, 'app'), encoding: 'utf8' }).trim(), 'node:fs')
})

test('加载器赋值时序：后写不抹掉先读，包装器初值、自引用及已捕获别名保留', t => {
  const p = fixture(t)
  p.write('app/vite.config.ts', 'export default {}')
  const before = { scripts: { build: 'node loader.cjs && vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  const check = code => {
    p.write('app/loader.cjs', code)
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const code of ['require.resolve("jsdom"); var require=value=>value',
    'require.resolve("jsdom"); var require; require=value=>value',
    'module.require("jsdom"); var module={require:value=>value}',
    'var require=require; require.resolve("jsdom")',
    'var require; require=require; require.resolve("jsdom")',
    'var module=module; module.require("jsdom")',
    'var require; const load=require; require=value=>value; load.resolve("jsdom")',
    'var require; const {resolve:load}=require; require=value=>value; load("jsdom")',
    'require.resolve("jsdom"); require=value=>value',
    'require ||= value=>value; require.resolve("jsdom")',
    'require ??= value=>value; require.resolve("jsdom")'])
    assert.equal(check(code), false, code)
  for (const code of ['var require=value=>value; require("jsdom")',
    'var require; require=value=>value; require("jsdom")',
    'var module={require:value=>value}; module.require("jsdom")',
    'require=value=>value; require("jsdom")',
    'var require=value=>value; const load=require; load("jsdom")',
    'var require; const saved=require; require=value=>value; const current=require; current("jsdom")',
    'function require(value) {return value}; var require; require("jsdom")',
    'const require=value=>value; require("jsdom")'])
    assert.equal(check(code), true, code)
  p.write('app/loader.cjs', 'console.log(require.resolve("node:fs")); var require=value=>value; console.log(require("business"))')
  assert.equal(execFileSync(process.execPath, ['loader.cjs'], { cwd: path.join(p.root, 'app'), encoding: 'utf8' }), 'node:fs\nbusiness\n')
})

test('加载器不确定时序：分支、延迟写入及延迟读取不以最终普通值豁免', t => {
  const p = fixture(t)
  p.write('app/vite.config.ts', 'export default {}')
  const before = { scripts: { build: 'node loader.cjs && vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  const check = code => {
    p.write('app/loader.cjs', code)
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const code of ['var require; if(flag) require=value=>value; require("jsdom")',
    'var require; function replace() {require=value=>value}; require("jsdom")',
    'var require; function load() {return require("jsdom")}; require=value=>value; load()',
    'var require=value=>value; for(require of candidates) {} require("jsdom")',
    'var require; for(;flag;) {require=value=>value}; require("jsdom")'])
    assert.equal(check(code), false, code)
  assert.equal(check('var require; if(flag) require=value=>value; require=value=>value; require("jsdom")'), true,
    '后续明确覆盖可消除早先分支的不确定值')
})

test('加载器类型位置：纯类型引用不消费能力，类型模块依赖与运行时继承仍受保护', t => {
  const p = fixture(t)
  const before = { scripts: { build: 'vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  const check = code => {
    p.write('app/vite.config.ts', code)
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const code of ['import type {createRequire} from "node:module"; type Loader=typeof createRequire; export default {}',
    'type Loader=typeof require; export default {}',
    'import {createRequire} from "node:module"; export type {createRequire}; export default {}',
    'import {createRequire} from "node:module"; export {type createRequire}; export default {}',
    'interface Settings {loader: typeof require}; export default {}',
    'type Loader=typeof require; class Settings implements Loader {}; export default {}'])
    assert.equal(check(code), true, code)
  for (const code of ['type Config=import("jsdom").Config; export default {}',
    'type Config=typeof import("jsdom"); export default {}',
    'import type {Config} from "jsdom"; export default {}',
    'class Config extends require("jsdom").Config {}; export default {}',
    'import {createRequire} from "node:module"; type Loader=typeof createRequire; const load=createRequire(import.meta.url); load("jsdom"); export default {}'])
    assert.equal(check(code), false, code)
})

test('Vite 空 base：合法显式空值不扩大专项，缺参、空配置与其他根目录仍拒绝', t => {
  const p = fixture(t)
  p.write('app/vite.config.ts', 'import "jsdom"; export default {}')
  p.write('app/active.mjs', 'export default {}')
  const check = build => {
    const before = { scripts: { build }, devDependencies: { jsdom: '1', vite: '1' } }
    const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const command of ['vite build --config active.mjs --base=',
    'vite --base= build -c active.mjs', 'vite build --base= --mode production --config=active.mjs'])
    assert.equal(check(command), true, command)
  for (const command of ['vite build --config active.mjs --base',
    'vite build --config= --base=', 'vite build --config active.mjs --mode=',
    'vite build --config active.mjs --base= other'])
    assert.equal(check(command), false, command)
  assert.equal(check('vite build --base='), false, '默认配置真实消费依赖时仍选择专项')
})

test('Vite 参数顺序：选项前后的位置根目录均保守处理，有效选项和显式配置不扩大范围', t => {
  const p = fixture(t)
  p.write('app/vite.config.ts', 'export default {}')
  p.write('app/other/vite.config.ts', 'import "jsdom"; export default {}')
  p.write('app/active.mjs', 'export default {}')
  const check = build => {
    const before = { scripts: { build, nested: 'vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
    const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const command of ['vite build other', 'vite build --mode production other',
    'vite --mode production build other', 'vite build --mode=production other',
    'vite build --mode production -- other', 'vite build --unknown ignored',
    'vite build --config active.mjs --mode production other', 'vite build --mode',
    'vite build --no-minify other',
    'vite build . other', 'npm run nested -- --config other/vite.config.ts'])
    assert.equal(check(command), false, command)
  for (const command of ['vite build --mode production', 'vite --mode production build',
    'vite build --mode=production .', 'vite build --mode production -- .',
    'vite build --emptyOutDir --mode production', 'vite build --sourcemap=inline --mode production',
    'vite build --no-minify --no-sourcemap --no-app --mode production'])
    assert.equal(check(command), true, command)
  p.write('app/vite.config.ts', 'import "jsdom"; export default {}')
  for (const command of ['vite build --mode production --config active.mjs',
    'vite --config=active.mjs build --mode production', 'vite build -m production -c active.mjs'])
    assert.equal(check(command), true, command)
})

test('生效配置：显式配置排除未使用默认项，直接导入及其他构建入口使用时仍保护', t => {
  const p = fixture(t)
  const manifest = { scripts: { build: 'vite build --config=active.mjs' }, devDependencies: { jsdom: '1', vite: '1' } }
  const next = { ...manifest, devDependencies: { ...manifest.devDependencies, jsdom: '2' } }
  p.write('app/package.json', manifest)
  p.write('app/vite.config.ts', 'import "jsdom"; export default {}')
  p.write('app/active.mjs', 'export default {}')
  const check = (before = manifest, after = next) => classifyDependencyChange('app/package.json',
    JSON.stringify(before), JSON.stringify(after), { root: p.root })
  assert.equal(check(), true)
  p.write('app/active.mjs', 'import "./vite.config.ts"; export default {}')
  assert.equal(check(), false, '显式配置直接引用默认项时是真实依赖')
  p.write('app/active.mjs', 'export default {}')
  const shared = { ...manifest, scripts: { ...manifest.scripts, 'probe:bundle': 'vite build --config vite.config.ts' } }
  assert.equal(check(shared, { ...shared, devDependencies: next.devDependencies }), false, '另一实际入口仍消费默认项')
  const defaults = { ...manifest, scripts: { build: 'vite build' } }
  p.write('app/vite.config.js', 'export default {}')
  assert.equal(check(defaults, { ...defaults, devDependencies: next.devDependencies }), true, '默认顺序先命中 js，不叠加 ts')
  p.write('app/vite.config.js', 'import "./vite.config.ts"; export default {}')
  assert.equal(check(defaults, { ...defaults, devDependencies: next.devDependencies }), false)
  p.write('app/vite.config.js', 'export default {}')
  const otherRoot = { ...manifest, scripts: { build: 'vite build other-root' } }
  assert.equal(check(otherRoot, { ...otherRoot, devDependencies: next.devDependencies }), false, '未知根目录不能误读 App 默认配置')
  fs.rmSync(path.join(p.root, 'app/active.mjs'))
  assert.equal(check(), false, '显式配置丢失不能静默回退默认配置')
})

function pageFixture(t) {
  const p = fixture(t)
  // Positive page isolation needs a valid App/UI delegation; a missing adapter
  // deliberately binds all inputs and cannot prove independent-page reuse.
  p.write('scripts/lib/ios-capacity-registration.mjs',
    fs.readFileSync(path.join(repository, 'scripts/lib/ios-capacity-registration.mjs'), 'utf8'))
  // These positive scope fixtures exercise the reviewed navigation contract;
  // current unreviewed Swift changes are covered by the fallback cases below.
  p.write('app/ios/App/UITests/DictionaryTouchTests.swift',
    execFileSync('git', ['cat-file', 'blob', 'a68f7a17c0f9807fdc666c7a7224ba60df351087'], {
      cwd: repository, encoding: 'utf8', timeout: 5000
    }))
  for (const file of ['app/src/main.ts', 'app/src/router/index.ts', 'app/src/views/LedgerView.vue',
    'app/src/views/LedgerEntryPreferenceView.vue', 'app/src/views/ProfileView.vue']) {
    const content = file.endsWith('.vue') ? '<script setup lang="ts">import { value } from "../shared"</script><template><p>page</p></template>' : ''
    p.write(file, content)
  }
  p.write('app/src/main.ts', 'import "./router"; import "./App.vue"')
  p.write('app/src/router/index.ts', 'import Ledger from "../views/LedgerView.vue"; import Profile from "../views/ProfileView.vue"; import Entry from "../views/LedgerEntryPreferenceView.vue"; export const pages={Ledger,Profile,Entry}')
  p.write('app/src/shared.ts', 'export const value = 1')
  p.write('app/src/App.vue', '<script setup lang="ts">import "./shared"</script><template><slot/></template>')
  return p
}
const queryCase = 'DictionaryUITests/DictionaryTouchTests/test31LedgerPagingSearch'

test('UI 场景失效：独立页面文案不影响搜索，访问页/共享模块/全局 CSS/资源及路由变化仍失效', t => {
  const p = pageFixture(t), scope = uiSourceScope(p.root, queryCase)
  assert.ok(scope && !scope.files.has('app/src/views/ProfileView.vue'))
  const before = caseMeasurement(p.root, queryCase)
  const file = 'app/src/views/ProfileView.vue', original = fs.readFileSync(path.join(p.root, file), 'utf8')
  p.write(file, original.replace('page', 'profile changed'))
  assert.equal(caseMeasurement(p.root, queryCase), before)
  for (const [name, content] of [
    [file, original + '<style>p {color:red}</style>'],
    [file, original + '<script>console.log("module side effect")</script>'],
    ['app/src/shared.ts', 'export const value = 2'],
    ['app/src/views/LedgerView.vue', original.replace('page', 'ledger changed')],
    ['app/src/router/index.ts', 'export const routeChanged = true'],
    ['app/src/image.svg', '<svg/>'],
    ['app/src/global.d.ts', 'declare interface SharedProps { value: number }']
  ]) {
    const target = path.join(p.root, name), saved = fs.existsSync(target) ? fs.readFileSync(target) : undefined
    p.write(name, content)
    assert.notEqual(caseMeasurement(p.root, queryCase), before, name)
    if (saved) fs.writeFileSync(target, saved); else fs.rmSync(target)
  }
})

test('scoped 全局样式：Vue 全局伪类和全局 at-rule 使未访问页的结果失效，普通 scoped 和注释不扩散', t => {
  const p = pageFixture(t), file = 'app/src/views/ProfileView.vue'
  const original = fs.readFileSync(path.join(p.root, file), 'utf8')
  const before = caseMeasurement(p.root, queryCase)
  for (const css of [':global(body) {color:red}', '::v-global(body) {color:red}',
    '@media (min-width:1px) { :global(body) {color:red} }',
    '@font-face {font-family:shared;src:url(x.woff)}', '@property --shared {syntax:"*";inherits:true}']) {
    p.write(file, original + '<style scoped>' + css + '</style>')
    assert.notEqual(caseMeasurement(p.root, queryCase), before, css)
  }
  for (const css of ['.local { color:red }', '/* :global(body) {} */ .local {color:red}',
    '[title=":global(body)"] {color:red}', '.local::before {content:":global(body)"}']) {
    p.write(file, original + '<style scoped>' + css + '</style>')
    assert.equal(caseMeasurement(p.root, queryCase), before, css)
  }
})

test('UI 场景失效：动态未知导入、缺依赖、新场景和解析失败回退完整绑定，不伪造历史等价', t => {
  const p = pageFixture(t)
  for (const content of ['import(variable)', 'import "./missing"', 'export const x = (']) {
    p.write('app/src/shared.ts', content)
    assert.equal(uiSourceScope(p.root, queryCase), undefined)
  }
  assert.equal(uiSourceScope(p.root, 'DictionaryUITests/DictionaryTouchTests/test99NewPage'), undefined)
  assert.equal(uiSourceScope(p.root, 'DictionaryUITests/DictionaryTouchTests/test31UnknownNavigation'), undefined)
  p.write('app/src/shared.ts', 'export const value = 1')
  p.write('app/src/views/ProfileView.vue', '<script setup lang="ts">import "../shared"</script><template>profile</template>')
  const keyboard = uiSourceScope(p.root, 'DictionaryUITests/DictionaryTouchTests/test51IosKeyboardNavigation')
  assert.ok(keyboard.files.has('app/src/views/LedgerView.vue'), '原生键盘例实际进入明细搜索，必须绑定')
  const swiftFile = 'app/ios/App/UITests/DictionaryTouchTests.swift'
  p.write(swiftFile, fs.readFileSync(path.join(p.root, swiftFile), 'utf8').replace('func test31LedgerPagingSearch() {', 'func test31LedgerPagingSearch() { tap("我的");'))
  assert.equal(uiSourceScope(p.root, queryCase), undefined, '已知用例改变导航后也先回退，不按旧映射缩窄')
})

test('UI 场景守卫：只更新其他用例的审查数据不扩散，批量与单用例摘要一致', t => {
  const p = pageFixture(t), file = 'scripts/lib/ios-ui-dependencies.mjs'
  const source = fs.readFileSync(path.join(repository, file), 'utf8')
  p.write(file, source)
  const name = queryCase.split('/').at(-1), before = caseMeasurement(p.root, queryCase)
  const changed = source.replace(/("test01CreateProduct": ")[a-f0-9]{64}/, '$1' + '0'.repeat(64))
  assert.notEqual(changed, source)
  assert.equal(uiScopePolicyInput(changed, name), uiScopePolicyInput(source, name))
  p.write(file, changed)
  assert.equal(caseMeasurement(p.root, queryCase), before)
  const ids = [queryCase, 'DictionaryUITests/DictionaryTouchTests/test32LedgerFilterReset']
  const batch = caseMeasurements(p.root, ids)
  for (const id of ids) assert.equal(batch[id], caseMeasurement(p.root, id))
})

test('当前输入摘要：分析预算不足不生成替代摘要，恢复后不失效，未知用途仍保守绑定', t => {
  const p = fixture(t)
  p.write('app/index.html', '<script type="module" src="/src/main.ts"></script>')
  p.write('app/src/main.ts', 'export const main = 1')
  p.write('app/src/unused.spec.ts', 'export const unused = 1')
  assert.ok(dependencyUsage({ root: p.root, fileScope: true }).files instanceof Set)
  const before = validationInput(p.root, 'production')
  let tick = 0
  const clock = t.mock.method(performance, 'now', () => tick += 6000)
  try {
    assert.throws(() => validationInput(p.root, 'production'), {
      code: 'IOS_DEPENDENCY_ANALYSIS_BUDGET'
    }, '不得把分析中断转换成另一份较宽的成功输入')
  } finally { clock.mock.restore() }
  assert.equal(validationInput(p.root, 'production'), before)
  p.write('app/src/unused.spec.ts', 'export const unused = 2')
  assert.equal(validationInput(p.root, 'production'), before, '无关测试修改不扩散')
  p.write('app/src/main.ts', 'import "./unused.spec"')
  const consumed = validationInput(p.root, 'production')
  p.write('app/src/unused.spec.ts', 'export const unused = 3')
  assert.notEqual(validationInput(p.root, 'production'), consumed, '实际使用的测试命名源码仍绑定')
  p.write('app/index.html', '<script>unknownEntry()</script>')
  const unknown = validationInput(p.root, 'production')
  p.write('app/src/unused.spec.ts', 'export const unused = 4')
  assert.notEqual(validationInput(p.root, 'production'), unknown, '未知语法仍保守保留，不授予豁免')
})

test('原生输入隔离：UI 导航守卫和纯测试依赖不作废 SQLite，构建/运行依赖仍失效', t => {
  const p = fixture(t), native = { kind: 'full', mode: 'ios-smoke' }
  p.write('app/package.json', { devDependencies: { jsdom: '1', vite: '1' } })
  const before = suiteMeasurement(p.root, native)
  p.write('scripts/lib/ios-ui-dependencies.mjs', '// UI-only policy')
  p.write('app/package.json', { devDependencies: { jsdom: '2', vite: '1' } })
  assert.equal(suiteMeasurement(p.root, native), before)
  p.write('app/package.json', { devDependencies: { jsdom: '2', vite: '2' } })
  assert.notEqual(suiteMeasurement(p.root, native), before)
})

function saveCommon(p, directory, result) {
  result.ownerPid = process.pid
  result.run = path.join(p.root, directory)
  result.invocation = '.local/ios/tmp/ai-agent/ios-invocation-' + path.basename(directory).replace('ios-command-', '') + '/result.json'
  p.write(directory + '/result.json', result)
  p.write(result.invocation, {
    scope: 'invocation', mode: result.mode, status: 'passed', cleanupCompleted: true,
    startedAt: result.startedAt - 1, finishedAt: Date.now(), ownerPid: process.pid,
    common: { run: directory, input: result.commonChecks?.input ?? result.inputHash }
  })
}

function commonFixture(t) {
  const p = fixture(t), directory = '.local/ios/tmp/ai-agent/ios-command-common'
  const source = path.join(p.root, 'app/src/sample.ts')
  const metrics = {
    lines: { total: 1, covered: 1, pct: 100 }, statements: { total: 1, covered: 1, pct: 100 },
    functions: { total: 0, covered: 0, pct: 100 }, branches: { total: 0, covered: 0, pct: 100 }
  }
  const coverage = { [source]: { path: source, s: { 0: 1 }, statementMap: { 0: { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } } }, f: {}, fnMap: {}, b: {}, branchMap: {} } }
  const summary = { total: metrics, [source]: metrics }
  const coverageFile = p.write(directory + '/coverage/coverage-proof.json', coverageReport(p.root, coverage, summary))
  p.write(directory + '/coverage/coverage-final.json', coverage)
  p.write(directory + '/coverage/coverage-summary.json', summary)
  const testFile = p.write(directory + '/app-tests.json', { success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0 })
  const keys = ['app-build', 'probe-build', 'app-tests', 'app-coverage', 'script-tests', 'resources/source']
  const startedAt = Date.now() - 2000
  const timings = keys.map((key, index) => ({
    stage: index < 2 ? 'build' : 'check', coverage: ['check/' + key],
    log: p.write(directory + '/phase-' + index + '.log', key === 'script-tests' ? '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n' : 'passed'),
    ...(key === 'app-tests' ? { report: testFile } : key === 'app-coverage' ? { report: coverageFile } : {}),
    startedAt, finishedAt: startedAt + 100, status: 'passed'
  }))
  const result = { mode: 'common', scope: 'engineering', status: 'passed', startedAt, finishedAt: startedAt + 200, timings }
  result.commonChecks = captureCommonChecks(p.root, result)
  saveCommon(p, directory, result)
  return { ...p, directory, result }
}

test('已完成业务的原公共前置不依赖当前缓存，不能签发当前公共能力或隐藏新失败', t => {
  const p = commonFixture(t), input = inputHash(p.root)
  assert.throws(()=>readOriginalFullCommon(p.root,p.directory,input),/只接受已完成/)
  p.result.mode = 'ios-smoke'
  saveCommon(p,p.directory,p.result)
  const before = fs.readFileSync(path.join(p.root,p.directory,'result.json'))
  p.write('app/dist/index.html','new disposable cache')
  assert.throws(()=>readCommonChecks(p.root,p.directory),/构建产物已失效/)
  const original = readOriginalFullCommon(p.root,p.directory,input)
  assert.equal(original.scope,'original-precondition')
  assert.equal(original.proof,undefined);assert.equal(original.phases,undefined)
  const state = readState(p.root)
  state.localFailures['new-failure'] = {inputHash:input,completedAt:Date.now(),required:['check/app-tests']}
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json',state)
  assert.throws(()=>readOriginalFullCommon(p.root,p.directory,input),/更新失败/)
  assert.deepEqual(fs.readFileSync(path.join(p.root,p.directory,'result.json')),before)
})

test('公共检查：同输入同平台复用原阶段，保留时间和日志；前置只证明实际公共范围', t => {
  const p = commonFixture(t), input = inputHash(p.root)
  assert.equal(readCommonChecks(p.root, p.directory).proof.input, input)
  const run = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-consumer')
  fs.mkdirSync(run)
  const reuse = restoreCommonChecks(p.root, p.directory, { run })
  const timings = JSON.parse(fs.readFileSync(path.join(run, 'timings.json')))
  assert.equal(timings[0].startedAt, p.result.timings[0].startedAt)
  const consumer = { timings, commonReuse: reuse, commonChecks: captureCommonChecks(p.root, { timings }) }
  assert.doesNotThrow(() => validateCommonReuse(p.root, consumer, file => fs.readFileSync(file, 'utf8')))
  const preflight = requireEvidence(p.root, path.join(p.root, p.directory), input)
  assert.deepEqual(preflight.result.coverage.sort(), p.result.timings.flatMap(phase => phase.coverage).sort())
  assert.ok(!preflight.result.coverage.some(key => key.startsWith('case/') || key.startsWith('native-')))
  timings[0].startedAt++
  assert.throws(() => validateCommonReuse(p.root, consumer, file => fs.readFileSync(file, 'utf8')), /时间或范围/)
})

test('公共检查：跨平台/输入/输出变化、失败、取消、缺报告和原件篡改不能命中', t => {
  const p = commonFixture(t), resultFile = p.directory + '/result.json'
  for (const mutate of [r => r.commonChecks.host = 'other-host', r => r.commonChecks.input = '0'.repeat(64),
  r => r.status = 'failed', r => r.status = 'cancelled', r => r.commonChecks.outputs = '0'.repeat(64)]) {
    const changed = structuredClone(p.result)
    mutate(changed)
    p.write(resultFile, changed)
    assert.throws(() => readCommonChecks(p.root, p.directory))
  }
  p.write(resultFile, p.result)
  fs.appendFileSync(p.result.timings[0].log, 'tampered')
  assert.throws(() => readCommonChecks(p.root, p.directory), /原件/)
  fs.rmSync(p.result.timings[0].log)
  assert.throws(() => readCommonChecks(p.root, p.directory))
})

test('有限公共复用：Darwin 全部工具可证明 macOS 子集，旧格式和篡改范围不能冒充', t => {
  const p = commonFixture(t)
  const run = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-subset')
  fs.mkdirSync(run)
  const reuse = restoreCommonChecks(p.root, p.directory, { run })
  const timings = JSON.parse(fs.readFileSync(path.join(run, 'timings.json')))
  const subset = timings.find(phase => phase.coverage.includes('check/script-tests-macos'))
  assert.equal(Boolean(subset), process.platform === 'darwin')
  if (process.platform !== 'darwin') return
  const consumer = { timings, commonReuse: reuse, commonChecks: captureCommonChecks(p.root, { timings }) }
  assert.doesNotThrow(() => validateCommonReuse(p.root, consumer, file => fs.readFileSync(file, 'utf8')))
  const start = subset.startedAt
  subset.startedAt++
  assert.throws(() => validateCommonReuse(p.root, consumer, file => fs.readFileSync(file, 'utf8')), /子集复用/)
  subset.startedAt = start
  reuse.macosSubset = false
  assert.throws(() => validateCommonReuse(p.root, consumer, file => fs.readFileSync(file, 'utf8')), /子集复用/)
  p.result.commonChecks.schema = 1
  delete p.result.commonChecks.scriptFiles
  saveCommon(p, p.directory, p.result)
  const legacy = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-legacy-subset')
  fs.mkdirSync(legacy)
  assert.equal(restoreCommonChecks(p.root, p.directory, { run: legacy }).macosSubset, undefined)
})

test('有限失败范围：无关工具修改不能抹去 App 新失败，其他模块不被扩大，修复保留原失败', t => {
  const p = fixture(t), time = Date.now() - 1000, state = readState(p.root)
  const required = ['check/app-tests']
  state.localFailures.app = { inputHash: inputHash(p.root), scopeInputs: checkScopeInputs(p.root, required),
    completedAt: time, required }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  p.write('scripts/lib/diagnostics.mjs', 'tooling change')
  const suite = { name: 'app-tests', kind: 'check', check: 'app-test-suite' }
  assert.throws(() => assertSelectedFailureBarrier(p.root, suite, { startedAt: time - 1 }), /较新失败/)
  assert.doesNotThrow(() => assertSelectedFailureBarrier(p.root, suite, { startedAt: time + 1 }))
  assert.ok(readState(p.root).localFailures.app)
  state.localFailures.app.status = 'running'
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => assertSelectedFailureBarrier(p.root, suite, { startedAt: time - 1 }), /未完成/)
  state.localFailures.app.status = 'failed'
  state.localFailures.app.scopeInputs = { 'check/app-tests': 'bad hash' }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => assertSelectedFailureBarrier(p.root, suite, { startedAt: time + 1 }), /专项输入无效/)
})

test('原生单例编译屏障：新编译失败仍拦旧成功，精确 App/Debug 修复不扩张为 UI 或业务通过', () => {
  const suite = { kind: 'native', case: 'NativeTests/NativeSqliteTests/testIosStatusBarTheme' }
  const input = 'a'.repeat(64), target = 'native-build/App/Debug'
  const failure = withCompilerFailures('', { failureTimes: {}, repairs: [] }, suite, input,
    [{ completedAt: 100, required: [target, 'native-build/DictionaryTouch/Release'] }])
  assert.deepEqual(failure.failureTimes, { [target]: 100 })
  const proof = { status: 'passed', input, stages: { [target]: 101 }, completedAt: 102, run: 'compiler', reportHash: 'hash' }
  assert.deepEqual(compilerStageRepairs(failure, [proof], input, suite).failureTimes, {})
  assert.equal(compilerStageRepairs(failure, [{ ...proof, stages: { [target]: 99 } }], input, suite).failureTimes[target], 100)
  const newer = withCompilerFailures('', failure, suite, input, [{ completedAt: 103, required: [target] }])
  assert.equal(compilerStageRepairs(newer, [proof], input, suite).failureTimes[target], 103)
})

test('维护发布消费：仅核验所选原件和相关屏障，不执行设备、不修改原报告、不冒充完整验收', t => {
  const p = fixture(t), directory = path.join(p.root, '.local/ios/tmp/ai-agent/ios-ci-maintenance')
  const plan = { id: 'plan', profile: 'release', execution: 'local', commonViaPr: true, source: { commit: 'a'.repeat(40) },
    deliveryBaseline: { build: 5 }, suites: [{ name: 'ui-ios-interaction', kind: 'ui' }] }
  const original = { status: 'passed', releaseReady: true, plan: plan.id, profile: plan.profile, execution: 'local',
    source: plan.source, suites: [{ suite: 'ui-ios-interaction', status: 'passed' }] }
  p.write(path.relative(p.root, directory) + '/ci-result.json', original)
  const bytes = fs.readFileSync(path.join(directory, 'ci-result.json'))
  const time = Date.now() - 1000
  p.write(path.relative(p.root, directory) + '/ui-ios-interaction/receipt.json', { startedAt: time })
  const options = { validatePlan: () => plan, identity: () => ({ input: 'production' }), recheck: () => structuredClone(original),
    attempts: () => [], gate: (_root, _dir, inputs, flags) => {
      assert.equal(flags.writeReports, false)
      assert.equal(inputs.length, 1)
      return { status: 'passed' }
    } }
  const check = extra => verifyMaintenanceCandidate(p.root, directory, plan, original, { input: 'production' }, { ...options, ...extra })
  assert.equal(check().scope, 'maintenance-release')
  assert.equal(check().commonVerification, 'merged-pr-double-gate')
  assert.equal(check().completeCandidate, false)
  assert.throws(() => check({ gate: () => ({ status: 'not-verified', error: 'readback missing' }) }), /readback missing/)
  for (const status of ['failed', 'cancelled', 'running'])
    assert.throws(() => check({ attempts: () => [{ suite: 'ui-ios-interaction', status, completedAt: time + 1 }] }), /较新登记失败/)
  assert.doesNotThrow(() => check({ attempts: () => [{ suite: 'native-sqlite', status: 'failed', completedAt: time + 1 }] }), '无关数据库旧失败不扩散到外观发布')
  assert.throws(() => check({ recheck: () => ({ ...original, status: 'incomplete' }) }), /复核失败/)
  assert.deepEqual(fs.readFileSync(path.join(directory, 'ci-result.json')), bytes)
  const state = readState(p.root), required = ['check/app-tests']
  state.localFailures.newer = { inputHash: inputHash(p.root), scopeInputs: checkScopeInputs(p.root, required),
    completedAt: Date.now() - 1, required }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => check(), /普通检查失败/)
})

test('维护发布公共失败：精确 App 局部修复有效，新失败及取消收尾、错误归属不能被 PR 旧成功覆盖', t => {
  const p = fixture(t), time = Date.now() - 5000
  p.write('app/src/sample.spec.ts', 'test fixture')
  const target = 'app-test/src/sample.spec.ts#sample', state = readState(p.root)
  state.localFailures.app = { inputHash: inputHash(p.root), completedAt: time, required: [target],
    scopeInputs: checkScopeInputs(p.root, [target]) }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => maintenanceCommonRepairs(p.root), /普通检查失败/)
  const proof = compilerProof(p, time + 100, 'apptestrepair', 'app-tests')
  const resultPath = proof.relative + '/result.json', result = JSON.parse(fs.readFileSync(path.join(p.root, resultPath)))
  result.coverage = [target, 'check/app-tests']
  p.write(resultPath, result)
  p.write(proof.relative + '/vitest.json', { success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0,
    testResults: [{ name: path.join(p.root, 'app/src/sample.spec.ts'), status: 'passed',
      assertionResults: [{ fullName: 'sample', status: 'passed' }] }] })
  const bytes = fs.readFileSync(path.join(p.root, resultPath))
  assert.equal(maintenanceCommonRepairs(p.root)[0].target, target)
  const terminal = JSON.parse(fs.readFileSync(path.join(p.root, proof.invocation)))
  for (const patch of [{ status: 'failed' }, { cancelled: true }, { cleanupCompleted: false },
    { check: { ...terminal.check, run: 'wrong-owner' } }]) {
    p.write(proof.invocation, { ...terminal, ...patch })
    assert.throws(() => maintenanceCommonRepairs(p.root), /普通检查失败/)
  }
  p.write(proof.invocation, terminal)
  state.localFailures.app = { ...state.localFailures.app, required: ['check/app-tests'], completedAt: time,
    scopeInputs: checkScopeInputs(p.root, ['check/app-tests']) }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => maintenanceCommonRepairs(p.root), /普通检查失败/, '单用例不能冒充完整 App 检查')
  for (const required of [[target], ['check/app-coverage']]) {
    state.localFailures.app = { ...state.localFailures.app, required, completedAt: result.startedAt + 1,
      scopeInputs: checkScopeInputs(p.root, required) }
    p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
    assert.throws(() => maintenanceCommonRepairs(p.root), /普通检查失败/)
  }
  assert.deepEqual(fs.readFileSync(path.join(p.root, resultPath)), bytes)
  assert.ok(readState(p.root).localFailures.app)
})

test('维护发布公共失败：真实同平台完整来源可修复，后续失败及损坏收尾仍拦截', t => {
  const p = commonFixture(t), state = readState(p.root), input = inputHash(p.root)
  const required = ['check/app-tests', 'check/app-coverage'], relative = p.directory
  state.localFailures.old = { inputHash: input, required, completedAt: p.result.startedAt - 1,
    scopeInputs: checkScopeInputs(p.root, required) }
  state.engineeringAttempts = { [relative]: { run: path.join(p.root, relative), mode: 'common', ownerPid: process.pid,
    inputHash: input, startedAt: p.result.startedAt, completedAt: p.result.finishedAt,
    required: requiredModePhases('common').map(([, key]) => key), status: 'passed' } }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.equal(maintenanceCommonRepairs(p.root).length, 2)
  const original = fs.readFileSync(path.join(p.root, p.result.invocation))
  p.write(p.result.invocation, { ...JSON.parse(original), status: 'failed' })
  assert.throws(() => maintenanceCommonRepairs(p.root), /普通检查失败/)
  fs.writeFileSync(path.join(p.root, p.result.invocation), original)
  state.localFailures.old.completedAt = p.result.finishedAt + 1
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => maintenanceCommonRepairs(p.root), /普通检查失败/)
  assert.ok(readState(p.root).localFailures.old)
})

test('维护发布无相关失败：不扫描历史成功目录，不隐式补跑公共检查', t => {
  const p = fixture(t), base = path.join(p.root, '.local/ios/tmp/ai-agent'), original = fs.readdirSync
  fs.readdirSync = function (file, ...args) {
    if (path.resolve(String(file)) === base) throw new Error('unexpected historical success scan')
    return original.call(this, file, ...args)
  }
  try { assert.deepEqual(maintenanceCommonRepairs(p.root), []) }
  finally { fs.readdirSync = original }
})

test('公共单用例失败：app-test 目标与整组键一致阻断，新阶段后允许复用但不删失败', t => {
  const p = commonFixture(t), state = readState(p.root), time = Date.now() - 1000
  for (const target of ['check/app-tests', 'app-test/src/domain/money.spec.ts#precise amount']) {
    state.localFailures = { failedCase: { inputHash: inputHash(p.root), completedAt: time, required: [target] } }
    p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
    assert.throws(() => readCommonChecks(p.root, p.directory), /更新失败/)
  }
  const phase = p.result.timings.find(row => row.coverage.includes('check/app-tests'))
  phase.startedAt = time + 1
  phase.finishedAt = time + 2
  p.result.finishedAt = time + 3
  p.result.commonChecks = captureCommonChecks(p.root, p.result)
  saveCommon(p, p.directory, p.result)
  assert.doesNotThrow(() => readCommonChecks(p.root, p.directory))
  assert.ok(readState(p.root).localFailures.failedCase)
})

test('公共屏障承接完整失败：真实公共阶段负面不能被旧公共成功覆盖，无关原生失败不扩散', t => {
  const p = commonFixture(t)
  const state = readState(p.root)
  state.history = [{
    status: 'failed', mode: 'ios-smoke', inputHash: inputHash(p.root),
    startedAt: Date.now() - 1200, finishedAt: Date.now() - 1000,
    failure: { required: ['app-test/src/domain/money.spec.ts#money sum'] }
  }]
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => readCommonChecks(p.root, p.directory), /更新失败/)
  state.history[0].failure.required = ['case/NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection']
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.doesNotThrow(() => readCommonChecks(p.root, p.directory))
  assert.equal(readState(p.root).history[0].status, 'failed')
})

test('公共外层终态：失败/取消/运行中/收尾缺失/错归属不复用，合法新 PID 租用不误拦', t => {
  const p = commonFixture(t), file = p.result.invocation, original = JSON.parse(fs.readFileSync(path.join(p.root, file)))
  for (const patch of [{ status: 'failed' }, { status: 'running' }, { cancelled: true }, { cleanupCompleted: false },
  { cleanupCompleted: undefined }, { ownerPid: process.pid + 1 }, { mode: 'debug run' },
  { startedAt: 0 }, { finishedAt: Date.now() + 60000 },
  { startedAt: original.finishedAt + 1 },
  { common: { ...original.common, run: 'foreign-run' } }]) {
    p.write(file, { ...original, ...patch })
    assert.throws(() => readCommonChecks(p.root, p.directory), JSON.stringify(patch))
  }
  p.write(file, original)
  assert.doesNotThrow(() => readCommonChecks(p.root, p.directory))
  p.write('.local/ios/tmp/ai-agent/ios-command.lock/owner.json', { pid: process.pid, startedAt: new Date(original.finishedAt + 100).toISOString() })
  assert.doesNotThrow(() => readCommonChecks(p.root, p.directory), '新的命令仅复用了 OS PID')
  p.write('.local/ios/tmp/ai-agent/ios-command.lock/owner.json', { pid: process.pid })
  assert.throws(() => readCommonChecks(p.root, p.directory), /收尾/)
  fs.rmSync(path.join(p.root, '.local/ios/tmp/ai-agent/ios-command.lock'), { recursive: true })
  fs.rmSync(path.join(p.root, file))
  assert.throws(() => readCommonChecks(p.root, p.directory))
})

test('命令终态发布：收尾全部尝试，原失败与收尾异常同时保留，取消不能发布通过', () => {
  const events = [], primary = { status: 'failed', error: 'PRIMARY_FAILURE', ownerPid: process.pid }
  const terminal = completeInvocation(primary, [
    () => {
      events.push('first')
      throw new Error('CLEANUP_ONE')
    },
    ({ failed }) => {
      events.push('release')
      assert.equal(failed, true)
    },
    () => {
      events.push('last')
      throw new Error('CLEANUP_TWO')
    }
  ], { now: () => 100 })
  assert.deepEqual(events, ['first', 'release', 'last'])
  assert.equal(terminal.error, 'PRIMARY_FAILURE')
  assert.equal(terminal.status, 'failed')
  assert.equal(terminal.cleanupCompleted, false)
  assert.deepEqual(terminal.cleanupErrors, ['CLEANUP_ONE', 'CLEANUP_TWO'])
  assert.equal(completeInvocation({ status: 'passed' }, [], { cancelled: true }).status, 'failed')
  assert.equal(completeInvocation({ status: 'passed' }, []).cleanupCompleted, true)
})

test('公共检查：更新的同输入失败不能被复用时间刷新，实际新阶段才可解除公共屏障', t => {
  const p = commonFixture(t), state = readState(p.root), time = Date.now() - 1000
  state.localFailures.controlled = { inputHash: inputHash(p.root), completedAt: time, required: ['check/app-tests'] }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => readCommonChecks(p.root, p.directory), /更新失败/)
  for (const phase of p.result.timings) {
    phase.startedAt = time + 1
    phase.finishedAt = time + 2
  }
  p.result.finishedAt = time + 3
  p.result.commonChecks = captureCommonChecks(p.root, p.result)
  saveCommon(p, p.directory, p.result)
  assert.doesNotThrow(() => readCommonChecks(p.root, p.directory))
  assert.equal(requireEvidence(p.root, path.join(p.root, p.directory), inputHash(p.root)).result.completedAt, time + 2)
  assert.ok(readState(p.root).localFailures.controlled, '保留失败历史，不删锁伪造成功')
})

function finalFixture(t, { partialCompiler = false } = {}) {
  const p = fixture(t), git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: p.root, encoding: 'utf8' }).trim()
  if (partialCompiler) {
    fs.cpSync(path.join(repository, 'scripts/lib'), path.join(p.root, 'scripts/lib'), { recursive: true })
    p.write('app/native-tests/scenarios.json', [])
  }
  p.write('.gitignore', '.local/\n')
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  const plan = createPlan(p.root, 'final'), directory = '.local/ios/tmp/ai-agent/ios-ci-final-fixture'
  p.write(directory + '/ci-plan.json', plan)
  const result = {
    schema: 1, plan: plan.id, source: plan.source, profile: 'final', execution: 'local', status: 'passed', completeCandidate: true,
    suites: plan.suites.map(suite => ({ suite: suite.name, status: 'passed' }))
  }
  p.write(directory + '/ci-result.json', result)
  const environment = { xcode: 'test toolchain' }, startedAt = Date.now() - 1000
  for (const suite of plan.suites.filter(item => ['engineering', 'full', 'scenario'].includes(item.kind))) {
    p.write(directory + '/' + suite.name + '/receipt.json', { startedAt, reports: [{ primary: true, role: 'primary', path: 'original.json' }] })
    p.write(directory + '/' + suite.name + '/original.json', {
      environment: JSON.stringify(environment), mode: suite.mode,
      status: 'passed', finishedAt: startedAt + 100, timings: []
    })
  }
  const options = {
    recheck: (...args) => {
      assert.deepEqual(args[4], { reuse: true })
      return structuredClone(result)
    },
    environment: () => environment, snapshot: () => ({ rows: [], errors: [], legacyFailures: [] })
  }
  return { ...p, git, plan, directory, result, environment, startedAt, options, production: productionIdentity(p.root) }
}

test('发布最终验收：必须当前生产候选完整 final，复核原件且不改原报告', t => {
  const p = finalFixture(t), file = path.join(p.root, p.directory, 'ci-result.json'), original = fs.readFileSync(file)
  assert.equal(verifyFinalCandidate(p.root, p.directory, p.production, p.options).completeCandidate, true)
  assert.deepEqual(fs.readFileSync(file), original)
  assert.throws(() => verifyFinalCandidate(p.root, undefined, p.production, p.options), /--final/)
  for (const changes of [{ status: 'incomplete' }, { completeCandidate: false }, { profile: 'change' }, { plan: 'bad' }, { source: {} }]) {
    p.write(p.directory + '/ci-result.json', { ...p.result, ...changes })
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /未通过/)
  }
  p.write(p.directory + '/ci-result.json', p.result)
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, { ...p.production, input: '0'.repeat(64) }, p.options), /当前候选/)
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, { ...p.options, recheck: () => ({ status: 'incomplete' }) }), /复核/)
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, { ...p.options, environment: () => ({ changed: true }) }), /工具链/)
})

test('发布最终验收：后续失败/取消/未完成保持屏障，不被旧绿色覆盖', t => {
  const p = finalFixture(t), stateFile = '.local/ios/tmp/ai-agent/ios-verification-state.json'
  for (const status of ['failed', 'cancelled', 'running']) {
    const state = readState(p.root)
    state.history = [{ mode: 'ios-touch', status, startedAt: Date.now() - 100 }]
    p.write(stateFile, state)
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /完整专项/)
  }
  const state = readState(p.root)
  state.history = []
  p.write(stateFile, state)
  const index = '.local/ios/tmp/ai-agent/ios-ci-local-index/attempt-' + randomUUID() + '.json'
  p.write(index, { entries: [{ suite: 'ui-query', status: 'failed', startedAt: Date.now() - 100, completedAt: Date.now() - 50 }] })
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /已登记失败/)
  fs.rmSync(path.join(p.root, index))
  state.capacityAttempts = {
    '.local/ios/tmp/ai-agent/ios-debug-owned/run-owned': {
      schema: 1, kind: 'capacity', target: 'scale-10000', cases: selection('--scenario', 'scale-10000', []).cases,
      host: measurementHost(), startedAt: Date.now() - 50, environment: JSON.stringify(p.environment),
      inputHash: inputHash(p.root), runId: randomUUID(), simulatorId: randomUUID(),
      invocation: '.local/ios/tmp/ai-agent/ios-invocation-owned/result.json', ownerPid: process.pid
    }
  }
  p.write(stateFile, state)
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /容量失败/)
})

for (const suiteName of ['ui-query-input', 'native-appearance'])
test('归档登记修复：只消费失败后完整专项原件，旧成功、错输入及损坏终态仍拒绝：' + suiteName, t => {
  const p = finalFixture(t), directory = '.local/ios/tmp/ai-agent/ios-ci-query-repair'
  const plan = createPlan(p.root, suiteName), suite = plan.suites.find(row => row.name === suiteName)
  const startedAt = Date.now() - 200, completedAt = startedAt + 50
  const row = { suite: suiteName, status: 'passed', directory, input: plan.measurementInput,
    scopeInput: plan.measurementScopes?.[suiteName], startedAt, completedAt }
  const failure = { suite: suiteName, status: 'failed', startedAt: startedAt - 100, completedAt: startedAt - 1 }
  const receipt = { startedAt, completedAt, reports: [{ primary: true, role: 'primary', path: 'original.json' }] }
  p.write(directory + '/ci-plan.json', plan)
  p.write(directory + '/' + suiteName + '/receipt.json', receipt)
  const reportFile = directory + '/' + suiteName + '/original.json'
  p.write(reportFile, { environment: JSON.stringify(p.environment) })
  let calls = 0
  const validate = (root, actual, input, target, options) => {
    calls++
    assert.equal(root, p.root); assert.equal(actual, path.join(p.root, directory))
    assert.deepEqual(input, plan); assert.deepEqual(target, suite); assert.deepEqual(options, { reuse: true })
  }
  const original = fs.readFileSync(path.join(p.root, reportFile))
  assert.equal(registeredUiRepair(p.root, failure, [failure, row], p.environment, validate).directory, directory)
  assert.equal(calls, 1)
  assert.equal(registeredUiRepair(p.root, { ...failure, completedAt: startedAt }, [row], p.environment, validate), undefined)
  assert.equal(registeredUiRepair(p.root, { ...failure, suite: 'native-sqlite' }, [row], p.environment, validate), undefined)
  for (const patch of [{ input: 'wrong' }, { scopeInput: 'wrong' }, { completedAt: completedAt + 1 }])
    assert.throws(() => registeredUiRepair(p.root, failure, [{ ...row, ...patch }], p.environment, validate), /不符/)
  assert.throws(() => registeredUiRepair(p.root, failure, [row], p.environment, () => { throw new Error('外层失败或原报告损坏') }), /外层失败/)
  assert.throws(() => registeredUiRepair(p.root, failure, [row], { other: true }, validate), /不符/)
  p.write(directory + '/' + suiteName + '/receipt.json', { ...receipt, aggregation: {} })
  assert.throws(() => registeredUiRepair(p.root, failure, [row], p.environment, validate), /不符/)
  p.write(directory + '/' + suiteName + '/receipt.json', receipt)
  p.write(directory + '/ci-plan.json', { ...plan, suites: [{ ...suite, scenario: 'other' }] })
  assert.throws(() => registeredUiRepair(p.root, failure, [row], p.environment, validate), /不符/)
  assert.deepEqual(fs.readFileSync(path.join(p.root, reportFile)), original)
})

test('完整归档同样承接新增原生单例的外层失败，不把旧完整 SQLite 通过当作后来修复', t => {
  const p = finalFixture(t)
  p.write('.local/ios/tmp/ai-agent/ios-ci-local-index/attempt-' + randomUUID() + '.json', {
    schema: 1, entries: [{ suite: 'native-appearance', status: 'failed',
      startedAt: p.startedAt + 10, completedAt: p.startedAt + 20 }]
  })
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /已登记失败/)
})

test('最终安装屏障与本地阶段判据一致：完整 hosted 安装承接 App，其他目标和较新失败仍拒绝', t => {
  const p = finalFixture(t), input = inputHash(p.root), target = 'native-install/App/Debug/app'
  const file = p.directory + '/native-sqlite/original.json', original = JSON.parse(fs.readFileSync(path.join(p.root, file)))
  const stateFile = '.local/ios/tmp/ai-agent/ios-verification-state.json', state = readState(p.root)
  const phase = { stage: 'install', status: 'passed', startedAt: p.startedAt + 10,
    finishedAt: p.startedAt + 20, coverage: ['native-install/App/Debug'] }
  p.write(file, { ...original, timings: [phase] })
  state.localFailures.install = { inputHash: input, environment: JSON.stringify(p.environment),
    completedAt: p.startedAt - 10, required: [target] }
  p.write(stateFile, state)
  const options = { ...p.options, snapshot: () => ({ rows: [], errors: [],
    legacyFailures: Object.values(readState(p.root).localFailures) }) }
  const before = fs.readFileSync(path.join(p.root, stateFile)), result = fs.readFileSync(path.join(p.root, file))
  assert.doesNotThrow(() => verifyFinalCandidate(p.root, p.directory, p.production, options))
  assert.deepEqual(fs.readFileSync(path.join(p.root, stateFile)), before)
  assert.deepEqual(fs.readFileSync(path.join(p.root, file)), result)
  for (const patch of [{ stage: 'test' }, { status: 'failed' }, { startedAt: p.startedAt - 10 },
    { coverage: ['native-install/DictionaryTouch/Release'] }, { coverage: ['native-install/App/Release'] }]) {
    p.write(file, { ...original, timings: [{ ...phase, ...patch }] })
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /未消除失败/)
  }
  p.write(file, { ...original, timings: [phase] })
  for (const key of ['native-install/App/Debug/runner', 'native-install/App/Debug/app']) {
    state.localFailures.install.required = [key]
    state.localFailures.install.completedAt = key.endsWith('/app') ? phase.startedAt + 1 : p.startedAt - 10
    p.write(stateFile, state)
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /未消除失败/)
  }
})

test('最终触摸按封存检查点隔离设备准备，未知归属、同设备新失败及数据回读仍拦截', t => {
  const p = finalFixture(t), file = p.directory + '/touch/original.json'
  const original = JSON.parse(fs.readFileSync(path.join(p.root, file)))
  const session = '.local/ios/tmp/ai-agent/ios-debug-finalowner', runId = randomUUID(), simulatorId = randomUUID()
  p.write(session + '/test-context.json', { kind: 'ios-debug', schema: 1, appId: 'com.mybill.offline',
    name: '我的账单调试-' + runId, state: 'closed', runId, simulatorId })
  fs.chmodSync(path.join(p.root, session, 'test-context.json'), 0o600)
  const checkpoint = '.local/ios/tmp/ai-agent/native-final/touch-checkpoints/touch-recovery-startup/checkpoint.json'
  const raw = { ...original, run: path.join(p.root, '.local/ios/tmp/ai-agent/ios-full-final'),
    startedAt: p.startedAt, inputHash: inputHash(p.root), fingerprint: 'f'.repeat(64), timings: [
      { stage: 'test', status: 'passed', startedAt: p.startedAt + 10, coverage: ['native-startup/DictionaryTouch/Release'] },
      { stage: 'check', status: 'passed', startedAt: p.startedAt + 20, coverage: ['native-readback/DictionaryTouch/Release'] }
    ] }
  const meta = { schema: 2, stage: 'touch-recovery-startup', index: 11, session, runId, simulatorId,
    input: raw.inputHash, fingerprint: raw.fingerprint, environment: raw.environment,
    attempt: path.relative(p.root, raw.run), completedAt: p.startedAt + 40 }
  const checkpointFile = p.write(checkpoint, meta)
  raw.touchCheckpoint = { path: checkpoint, stage: meta.stage, index: meta.index, hash: digest(fs.readFileSync(checkpointFile)) }
  p.write(file, raw)
  const target = 'native-initialize/DictionaryTouch/Release', failedRun = path.join(p.root, session, 'run-failed')
  const measurement = { schema: 2, host: measurementHost(), environment: raw.environment, scheme: 'DictionaryTouch',
    runId: randomUUID(), simulatorId: randomUUID(), startedAt: p.startedAt + 120, cases: { [queryCase]: 'a'.repeat(64) } }
  let required = target, time = p.startedAt + 150
  const options = { ...p.options, snapshot: () => {
    p.write(path.relative(p.root, failedRun) + '/result.json', { status: 'failed', completedAt: time,
      failure: { required: [required], stage: 'test' } })
    return { rows: [{ run: failedRun, measurement, registered: true, recordedStatus: 'failed',
      recordedAt: time, recordedRequired: [required] }], errors: [], legacyFailures: [], caseInputs: { [queryCase]: ['a'.repeat(64)] } }
  } }
  assert.doesNotThrow(() => verifyFinalCandidate(p.root, p.directory, p.production, options), '已知其他设备准备不误拦完整来源')
  const binding = raw.touchCheckpoint
  delete raw.touchCheckpoint
  p.write(file, raw)
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /未消除失败/, '无归属旧报告不能隔离准备故障')
  raw.touchCheckpoint = binding
  p.write(file, raw)
  measurement.runId = runId; measurement.simulatorId = simulatorId
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /未消除失败/)
  delete measurement.runId
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /未消除失败/)
  measurement.runId = randomUUID(); measurement.simulatorId = randomUUID()
  for (const key of ['native-readback/DictionaryTouch/Release', 'case/' + queryCase]) {
    required = key
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /未消除失败/)
  }
  required = 'native-startup/DictionaryTouch/Release'; time = p.startedAt - 10
  measurement.runId = runId; measurement.simulatorId = simulatorId
  measurement.startedAt = time - 10
  assert.doesNotThrow(() => verifyFinalCandidate(p.root, p.directory, p.production, options), '完整实际启动阶段保留原始时间')
  time = p.startedAt + 150
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /未消除失败/)
  p.write(checkpoint, { ...meta, runId: randomUUID() })
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /归属检查点/)
  raw.touchCheckpoint.hash = digest(fs.readFileSync(checkpointFile))
  p.write(file, raw)
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /受管设备/, '重算摘要也不能错绑设备')
})


test('最终恢复屏障：启动前失败/取消/未完成仍阻断归档，后续完整原生实测才承接', t => {
  const p = finalFixture(t), index = '.local/ios/tmp/ai-agent/ios-ci-local-index/attempt-' + randomUUID() + '.json'
  for (const status of ['failed', 'cancelled', 'running']) {
    const entries = [{ suite: 'recovery', status, startedAt: Date.now() - 100, completedAt: Date.now() - 50 }]
    p.write(index, { entries })
    assert.equal(recoveryFailureBarrier(entries), entries[0].completedAt)
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /恢复专项/)
  }
  const old = [{ suite: 'recovery', status: 'failed', startedAt: p.startedAt - 100, completedAt: p.startedAt - 50 }]
  p.write(index, { entries: old })
  assert.doesNotThrow(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options))
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(p.root, index))).entries, old)
  p.write(index, { entries: [{ suite: 'recovery', status: 'failed', startedAt: 2, completedAt: 1 }] })
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /恢复失败登记时间/)
})

test('最终公共屏障：App 单用例和整组新失败均阻断，其他输入不误拦且不改报告或失败记录', t => {
  const p = finalFixture(t)
  const file = path.join(p.root, p.directory, 'ci-result.json')
  const original = fs.readFileSync(file)
  const state = readState(p.root)
  for (const target of ['app-test/src/domain/money.spec.ts#money sum', 'check/app-tests', 'check/app-build']) {
    state.localFailures.test = { inputHash: inputHash(p.root), completedAt: Date.now() - 100, required: [target] }
    p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /公共检查存在更新失败/)
    assert.ok(readState(p.root).localFailures.test)
    assert.deepEqual(fs.readFileSync(file), original)
  }
  state.localFailures.test.inputHash = '0'.repeat(64)
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.doesNotThrow(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options))
})

test('最终公共屏障：实际更晚阶段可以承接，复用时间和未来时间不能代替执行', t => {
  const p = finalFixture(t)
  const time = Date.now() - 500
  const state = readState(p.root)
  state.localFailures.test = { inputHash: inputHash(p.root), completedAt: time, required: ['app-test/src/domain/money.spec.ts#money sum'] }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  const files = p.plan.suites.filter(s => ['engineering', 'full'].includes(s.kind))
    .map(s => p.directory + '/' + s.name + '/original.json')
  const fresh = { status: 'passed', coverage: ['check/app-tests'], startedAt: time + 1, finishedAt: time + 2 }
  for (const file of files) {
    const result = JSON.parse(fs.readFileSync(path.join(p.root, file)))
    p.write(file, { ...result, finishedAt: time + 3, timings: [fresh] })
  }
  assert.doesNotThrow(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options))
  const file = files[0]
  const result = JSON.parse(fs.readFileSync(path.join(p.root, file)))
  for (const phase of [{ ...fresh, startedAt: time - 1 },
  { ...fresh, startedAt: Date.now() + 1000, finishedAt: Date.now() + 1001 }]) {
    p.write(file, { ...result, finishedAt: Date.now() + 2000, timings: [phase] })
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /公共检查存在更新失败/)
  }
  assert.ok(readState(p.root).localFailures.test)
})

/** Uses the existing standalone-check wire format; the log is synthetic, not a real build claim. */
function compilerProof(p, time, name = 'compiler', check = 'app-build') {
  const relative = '.local/ios/tmp/ai-agent/ios-check-' + name
  const run = path.join(p.root, relative)
  const invocation = '.local/ios/tmp/ai-agent/ios-invocation-' + name + '/result.json'
  const definition = checkDefinition(p.root, run, check)
  const input = inputHash(p.root)
  p.write(relative + '/check.log', 'controlled compiler success\n')
  p.write(relative + '/result.json', { scope: 'partial', check, status: 'passed', options: {},
    inputHash: input, invocation, ownerPid: process.pid, startedAt: time, completedAt: time + 20,
    command: { program: path.basename(definition.program), args: definition.args, exit: 0 }, coverage: definition.coverage,
    timings: [{ stage: definition.stage, status: 'passed', coverage: definition.coverage, startedAt: time + 1,
      finishedAt: time + 19, log: definition.log }] })
  p.write(invocation, { scope: 'invocation', mode: 'debug check', status: 'passed', cleanupCompleted: true,
    ownerPid: process.pid, startedAt: time - 1, finishedAt: time + 21,
    check: { run: relative, name: check, inputHash: input } })
  return { relative, invocation }
}

function partialCompilerProof(p, time, keys, name = 'partialcompiler') {
  const relative = '.local/ios/tmp/ai-agent/ios-debug-' + name
  const run = path.join(p.root, relative, 'run-repair')
  const context = { kind: 'ios-debug', schema: 1, state: 'closed', appId: 'com.mybill.offline',
    runId: randomUUID(), simulatorId: randomUUID() }
  context.name = '我的账单调试-' + context.runId
  p.write(relative + '/test-context.json', context)
  fs.chmodSync(path.join(p.root, relative, 'test-context.json'), 0o600)
  const invocation = { run: path.join(p.root, '.local/ios/tmp/ai-agent/ios-invocation-' + name) }
  const selected = selection('--case', 'NativeTests/NativeSqliteTests/testBundledEntryAndNativeSqliteBridge', [])
  const measured = { ...partialMeasurement(p.root, selected, JSON.stringify(p.environment),
    { context }, invocation), startedAt: time }
  registerPartial(p.root, run, measured)
  const runRelative = path.relative(p.root, run)
  p.write(runRelative + '/local-measurement.json', measured)
  p.write(runRelative + '/test.log', "Test Case '-[NativeTests.NativeSqliteTests testBundledEntryAndNativeSqliteBridge]' passed\nExecuted 1 test, with 0 failures\n")
  const result = { scope: 'partial', status: 'passed', configuration: 'Debug',
    requested: { kind: 'case', name: selected.cases[0] }, executedCases: selected.cases,
    inputHash: inputHash(p.root), environment: measured.environment,
    runId: context.runId, simulatorId: context.simulatorId, completedAt: time + 10,
    coverage: ['case/' + selected.cases[0], ...keys], timings: keys.map((key, index) => ({
      stage: key === 'check/resources/source' ? 'check' : 'build', status: 'passed', coverage: [key],
      startedAt: time + index + 1, finishedAt: time + index + 2,
      log: p.write(runRelative + '/compiler-' + index + '.log', '** TEST BUILD SUCCEEDED **\n') })) }
  result.measurementSeal = finishPartialMeasurement(p.root, run, selected, result)
  p.write(runRelative + '/result.json', result)
  p.write(path.relative(p.root, invocation.run) + '/result.json', { scope: 'invocation', mode: 'debug run',
    status: 'passed', cleanupCompleted: true, ownerPid: process.pid, startedAt: time - 1, finishedAt: time + 11 })
  recordLocal(p.root, run, result)
  return { run, relative: runRelative, result, measured, invocation }
}

test('公共编译修复：当前独立构建可承接归档编译失败并登记来源，不承接单测或失败外层', t => {
  const p = finalFixture(t)
  const state = readState(p.root)
  const time = Date.now() - 500
  state.localFailures.build = { inputHash: inputHash(p.root), completedAt: time - 100, required: ['check/app-build'] }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /公共检查存在更新失败/)
  const proof = compilerProof(p, time)
  const original = fs.readFileSync(path.join(p.root, p.directory, 'ci-result.json'))
  const result = verifyFinalCandidate(p.root, p.directory, p.production, p.options)
  assert.ok(result.commonRepairs.every(row => row.run === proof.relative && row.startedAt > time - 100))
  assert.deepEqual(fs.readFileSync(path.join(p.root, p.directory, 'ci-result.json')), original)
  const outer = JSON.parse(fs.readFileSync(path.join(p.root, proof.invocation)))
  p.write(proof.invocation, { ...outer, status: 'failed' })
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /公共检查存在更新失败/)
  p.write(proof.invocation, outer)
  state.localFailures.build.required = ['check/app-tests']
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /公共检查存在更新失败/)
})

test('最终编译修复：非空局部失败快照与公共屏障一致，真实来源保留且新失败仍拒绝', t => {
  const p = finalFixture(t), time = Date.now() - 500, input = inputHash(p.root)
  const stateFile = '.local/ios/tmp/ai-agent/ios-verification-state.json'
  const options = { ...p.options, snapshot: () => ({ rows: [], errors: [],
    // Controlled partial routing reads the same durable negatives as the production snapshot.
    legacyFailures: Object.values(readState(p.root).localFailures).filter(row => row.inputHash === input) }) }
  const original = fs.readFileSync(path.join(p.root, p.directory, 'ci-result.json'))
  const state = readState(p.root)
  for (const [index, check] of ['app-build', 'probe-build', 'resources'].entries()) {
    const target = check === 'resources' ? 'check/resources/source' : 'check/' + check
    state.localFailures.build = { inputHash: input, completedAt: time - 100, required: [target] }
    p.write(stateFile, state)
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /公共检查存在更新失败/)
    const proof = compilerProof(p, time, 'finalrepair' + index, check)
    const resultBytes = fs.readFileSync(path.join(p.root, proof.relative, 'result.json'))
    const failureBytes = fs.readFileSync(path.join(p.root, stateFile))
    const verified = verifyFinalCandidate(p.root, p.directory, p.production, options)
    const repair = verified.commonRepairs.find(row => row.suite === 'touch' && row.target === target)
    assert.equal(repair.run, proof.relative)
    assert.ok(repair.startedAt > time - 100 && /^[a-f0-9]{64}$/.test(repair.reportHash))
    assert.deepEqual(fs.readFileSync(path.join(p.root, proof.relative, 'result.json')), resultBytes)
    assert.deepEqual(fs.readFileSync(path.join(p.root, stateFile)), failureBytes)
    assert.deepEqual(fs.readFileSync(path.join(p.root, p.directory, 'ci-result.json')), original)
    state.localFailures.build.completedAt = time + 50
    p.write(stateFile, state)
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /公共检查存在更新失败/)
    state.localFailures.build.required = ['case/' + queryCase]
    p.write(stateFile, state)
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, options), /未消除失败/)
  }
})

test('公共编译缓存复用保留最新修复引用：混合历史顺序不能把来源回退到旧编译', t => {
  const p = commonFixture(t)
  const now = Date.now()
  const state = readState(p.root)
  const input = inputHash(p.root)
  state.localFailures.newest = { inputHash: input, completedAt: now - 1000, required: ['check/app-build'] }
  state.history = [{ status: 'failed', mode: 'ios-build', inputHash: input,
    startedAt: now - 1600, finishedAt: now - 1500, failure: { required: ['check/app-build'] } }]
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  compilerProof(p, now - 1200, 'aold')
  const latest = compilerProof(p, now - 500, 'znew')
  const checked = readCommonChecks(p.root, p.directory)
  assert.equal(checked.repairs[0].run, latest.relative)
  const run = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-compiler')
  fs.mkdirSync(run)
  const reuse = restoreCommonChecks(p.root, p.directory, { run })
  assert.equal(reuse.repairs[0].run, latest.relative)
  assert.equal(readState(p.root).history[0].status, 'failed')
})

test('独立编译收尾：缺失、未完成或矛盾清理终态不能作为完整前置、公共修复或最终归档来源', t => {
  const p = finalFixture(t), time = Date.now() - 500, input = inputHash(p.root)
  const state = readState(p.root)
  state.localFailures.build = { inputHash: input, completedAt: time - 100, required: ['check/app-build'] }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  const proof = compilerProof(p, time)
  const outer = JSON.parse(fs.readFileSync(path.join(p.root, proof.invocation)))
  const original = fs.readFileSync(path.join(p.root, proof.relative, 'result.json'))
  const failed = fs.readFileSync(path.join(p.root, '.local/ios/tmp/ai-agent/ios-verification-state.json'))
  for (const cleanup of [{ cleanupCompleted: undefined }, { cleanupCompleted: false },
    { cleanupCompleted: true, cleanupErrors: ['lease release failed'] },
    { cleanupCompleted: true, cleanupErrors: 'invalid' }]) {
    p.write(proof.invocation, { ...outer, ...cleanup })
    assert.deepEqual(standaloneCompilerProofs(p.root, input), [])
    assert.throws(() => requireEvidence(p.root, path.join(p.root, proof.relative), input), /收尾校验/)
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /公共检查存在更新失败/)
    assert.deepEqual(fs.readFileSync(path.join(p.root, proof.relative, 'result.json')), original)
    assert.deepEqual(fs.readFileSync(path.join(p.root, '.local/ios/tmp/ai-agent/ios-verification-state.json')), failed)
  }
  p.write(proof.invocation, { ...outer, cleanupErrors: [] })
  assert.doesNotThrow(() => requireEvidence(p.root, path.join(p.root, proof.relative), input))
  assert.doesNotThrow(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options))
})

test('完整复验：公共旧时间不刷新，真实编译修复独立承接失败锁并保留原来源与次数', t => {
  const p = commonFixture(t), input = inputHash(p.root), now = Date.now()
  const failed = { mode: 'ios-smoke', status: 'failed', fingerprint: 'same-input', inputHash: input,
    startedAt: now - 1400, finishedAt: now - 1000, retry: 0, incident: 'initial',
    evidenceRuns: [path.join(p.root, p.directory)], failure: { required: ['check/app-build'] } }
  const state = readState(p.root)
  state.attempts['ios-smoke'] = failed
  state.history = [failed]
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  const proof = compilerProof(p, now - 500)
  const original = fs.readFileSync(path.join(p.root, p.directory, 'result.json'))
  const common = path.join(p.root, p.directory), compiler = path.join(p.root, proof.relative)
  const proofs = requireEvidenceSet(p.root, [common], input)
  assert.equal(proofs.length, 2)
  assert.equal(proofs[0].result.completedAt, p.result.timings[0].finishedAt)
  assert.ok(proofs[0].result.completedAt < failed.finishedAt)
  assert.equal(proofs[1].run, path.join(p.root, proof.relative))
  assert.equal(requireEvidenceSet(p.root, [common, compiler], input).length, 2)
  assert.throws(() => requireEvidenceSet(p.root, [common, common], input), /重复/)
  const attempt = beginFull(p.root, 'ios-smoke', proofs, 'same-input', process.pid)
  assert.equal(attempt.retry, 1)
  assert.deepEqual(attempt.evidenceRuns, proofs.map(row => row.run))
  assert.deepEqual(readState(p.root).history[0], failed)
  assert.deepEqual(fs.readFileSync(path.join(p.root, p.directory, 'result.json')), original)
  // A newer failure still requires a newer repair; neither this read nor the retry rewrites old evidence.
  state.localFailures.new = { inputHash: input, completedAt: now - 100, required: ['check/app-build'] }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.throws(() => requireEvidenceSet(p.root, [common], input), /公共检查存在更新失败/)
})

test('完整前置份数：隐式编译修复参与 32 份上限，同一显式来源只计一次', t => {
  const p = commonFixture(t), input = inputHash(p.root), now = Date.now()
  const state = readState(p.root)
  state.localFailures.build = { inputHash: input, completedAt: now - 1000, required: ['check/app-build'] }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  const proof = compilerProof(p, now - 500)
  const paths = []
  for (let i = 0; i < 32; i++) {
    const directory = '.local/ios/tmp/ai-agent/ios-command-copy' + i
    saveCommon(p, directory, structuredClone(p.result))
    paths.push(path.join(p.root, directory))
  }
  assert.equal(requireEvidenceSet(p.root, paths.slice(0, 31), input).length, 32)
  assert.equal(requireEvidenceSet(p.root, [...paths.slice(0, 31), path.join(p.root, proof.relative)], input).length, 32)
  assert.throws(() => requireEvidenceSet(p.root, paths, input), /合计不能超过 32/)
  assert.ok(readState(p.root).localFailures.build)
})

async function commonGroupFixture(t) {
  const p = commonFixture(t), config = JSON.parse(fs.readFileSync(path.join(p.root, 'config/ios-ci.json')))
  config.suites['common-first'] = { kind: 'engineering', mode: 'common', runner: 'linux', description: 'fixture first' }
  config.suites['common-second'] = { kind: 'engineering', mode: 'common', runner: 'linux', description: 'fixture second' }
  config.profiles['common-reuse'] = ['common-first', 'common-second']
  p.write('config/ios-ci.json', config)
  p.result.commonChecks = captureCommonChecks(p.root, p.result)
  saveCommon(p, p.directory, p.result)
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: p.root, encoding: 'utf8' }).trim()
  p.write('.gitignore', '.local/\n')
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  const plan = createPlan(p.root, 'common-reuse'), directory = resultsDirectory(p.root, '.local/ios/tmp/ai-agent/ios-ci-reuse', true)
  p.write(path.relative(p.root, path.join(directory, 'ci-plan.json')), plan)
  const calls = []
  const command = async (root, program, args, log) => {
    calls.push(args)
    fs.writeFileSync(log, 'controlled executor\n')
    if (!args.includes('--common-from')) return 'CI_RESULT=' + path.join(p.root, p.directory) + '\n'
    assert.equal(args[args.indexOf('--common-from') + 1], path.join(p.root, p.directory))
    const run = path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-second')
    fs.mkdirSync(run)
    const commonReuse = restoreCommonChecks(root, path.join(p.root, p.directory), { run })
    const timings = JSON.parse(fs.readFileSync(path.join(run, 'timings.json')))
    const result = { ...p.result, timings, commonReuse, finishedAt: Date.now() }
    result.commonChecks = captureCommonChecks(root, result)
    saveCommon(p, path.relative(root, run), result)
    return 'CI_RESULT=' + run + '\n'
  }
  await executeGroup(p.root, directory, 'linux', { command })
  return { ...p, calls, plan, results: directory }
}

test('公共检查执行接线：同计划同平台两个入口只执行一次公共范围，对账重读复用原件', async t => {
  const p = await commonGroupFixture(t)
  const { calls, plan, results: directory } = p
  assert.equal(calls.length, 2)
  assert.equal(calls.filter(args => !args.includes('--common-from')).length, 1)
  assert.equal(reconcile(p.root, directory).status, 'passed')
  const receipt = JSON.parse(fs.readFileSync(path.join(directory, 'common-second/receipt.json')))
  const report = receipt.reports.find(row => row.primary && row.role === 'primary')
  const original = JSON.parse(fs.readFileSync(path.join(directory, 'common-second', report.path)))
  assert.ok(original.commonReuse)
  assert.equal(original.timings[0].startedAt, p.result.timings[0].startedAt)
})

test('公共屏障各入口一致：新单用例失败同时阻断直接复用、拷贝复用与正式归档对账', async t => {
  const p = await commonGroupFixture(t)
  const state = readState(p.root)
  state.localFailures.test = {
    inputHash: inputHash(p.root), completedAt: Date.now() - 1000,
    required: ['app-test/src/domain/money.spec.ts#money sum']
  }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  const first = p.plan.suites.find(s => s.name === 'common-first')
  const second = p.plan.suites.find(s => s.name === 'common-second')
  assert.throws(() => readCommonChecks(p.root, p.directory), /更新失败/)
  for (const suite of [first, second])
    assert.throws(() => validateSuiteEvidence(p.root, p.results, p.plan, suite), /更新失败/)
  assert.equal(reconcile(p.root, p.results, undefined, undefined, { reuse: true }).status, 'incomplete')
  assert.ok(readState(p.root).localFailures.test)
})

test('公共工程登记：未完成、失败和取消贯穿各消费入口，其他输入及原生专属失败不扩散', async t => {
  const p = await commonGroupFixture(t), input = inputHash(p.root)
  const attempt = {
    run: path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-negative'),
    mode: 'ios-build', ownerPid: process.pid, startedAt: Date.now() - 200,
    inputHash: input
  }
  const assertRejected = () => {
    assert.throws(() => readCommonChecks(p.root, p.directory), /更新失败/)
    for (const suite of p.plan.suites)
      assert.throws(() => validateSuiteEvidence(p.root, p.results, p.plan, suite), /更新失败/)
    assert.equal(reconcile(p.root, p.results, undefined, undefined, { reuse: true }).status, 'incomplete')
  }
  registerEngineering(p.root, attempt)
  assertRejected()
  const now = Date.now()
  const fresh = { run: attempt.run + 'Later', finishedAt: now,
    timings: [...requiredModePhases('common'), ['check', 'check/script-tests-macos']].map(([, key]) => ({ status: 'passed', coverage: [key],
      startedAt: now - 10, finishedAt: now - 5 })) }
  assert.doesNotThrow(() => assertCommonFailureBarrier(p.root, fresh, input), '中断登记可由下一轮实际执行承接')
  assert.throws(() => assertCommonFailureBarrier(p.root, { ...fresh, run: attempt.run }, input), /未完成/,
    '未完成登记不能由自身内层绿色解除')
  for (const cancelled of [false, true]) {
    registerEngineering(p.root, attempt, { status: 'failed', failure: { required: ['check/app-tests'] } },
      { status: 'failed', cancelled, finishedAt: Date.now() })
    assertRejected()
  }
  registerEngineering(p.root, attempt, { status: 'failed', failure: { required: ['native-build/App/Release'] } },
    { status: 'failed', finishedAt: Date.now() })
  assert.doesNotThrow(() => readCommonChecks(p.root, p.directory))
  const other = { ...attempt, run: attempt.run + 'Other', inputHash: '0'.repeat(64) }
  registerEngineering(p.root, other)
  assert.doesNotThrow(() => readCommonChecks(p.root, p.directory))
  assert.equal(Object.keys(readState(p.root).engineeringAttempts).length, 2)
  assert.equal(readState(p.root).history.length, 0)
})

test('公共工程登记：最终归档同样拒绝工程新失败，不改旧报告或历史登记', t => {
  const p = finalFixture(t), file = path.join(p.root, p.directory, 'ci-result.json'), before = fs.readFileSync(file)
  const attempt = { run: path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-negative'),
    mode: 'common', ownerPid: process.pid, startedAt: Date.now() - 100, inputHash: inputHash(p.root) }
  registerEngineering(p.root, attempt, { status: 'failed', failure: { required: ['check/app-tests'] } },
    { status: 'failed', finishedAt: Date.now() })
  const state = readState(p.root)
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /更新失败/)
  assert.deepEqual(readState(p.root), state)
  assert.deepEqual(fs.readFileSync(file), before)
})

/** Synthetic complete reports exercise consumers only; no Xcode, App or simulator command is executed. */
function nativeConsumerFixture(t) {
  const p = commonFixture(t)
  fs.cpSync(path.join(repository, 'scripts/lib'), path.join(p.root, 'scripts/lib'), { recursive: true })
  p.write('app/native-tests/scenarios.json', [])
  const config = JSON.parse(fs.readFileSync(path.join(p.root, 'config/ios-ci.json')))
  config.rules = [{ paths: ['app/src/sample.ts'], suites: ['native-sqlite'] }]
  p.write('config/ios-ci.json', config)
  p.write('.gitignore', '.local/\n')
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: p.root, encoding: 'utf8' }).trim()
  const commit = () => {
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q')
  const base = commit()
  p.write('app/src/sample.ts', 'export const value = 2')
  commit()
  const plan = createPlan(p.root, 'change', { base })
  const suite = plan.suites.find(item => item.name === 'native-sqlite')
  const expected = '.local/ios/tmp/ai-agent/ios-ci-required'
  const input = p.write('.local/ios/consumer-input.json', [])
  p.write(expected + '/ci-plan.json', plan)
  const environment = { sdk: 'controlled', xcode: 'controlled' }
  const produce = (suffix, startedAt) => {
    const directory = '.local/ios/tmp/ai-agent/ios-ci-native-' + suffix
    const raw = '.local/ios/tmp/ai-agent/ios-full-' + suffix
    const timings = p.result.timings.map((phase, index) => ({
      ...phase,
      startedAt: startedAt + index * 2, finishedAt: startedAt + index * 2 + 1
    }))
    const coverage = timings.find(phase => phase.coverage.includes('check/app-coverage'))
    const coverageDirectory = path.dirname(coverage.report)
    fs.writeFileSync(coverage.report, JSON.stringify(coverageReport(p.root,
      JSON.parse(fs.readFileSync(path.join(coverageDirectory, 'coverage-final.json'))),
      JSON.parse(fs.readFileSync(path.join(coverageDirectory, 'coverage-summary.json'))))))
    for (const [index, [stage, key, basename]] of requiredModePhases('ios-smoke').slice(6).entries()) {
      const name = basename ?? 'phase-' + index + '.log'
      const log = p.write(raw + '/' + name, '** TEST BUILD SUCCEEDED **\n')
      const phase = {
        stage, coverage: [key], log, status: 'passed',
        startedAt: startedAt + 20 + index * 2, finishedAt: startedAt + 21 + index * 2
      }
      if (name === 'test.log') fs.writeFileSync(log, nativeCases.map(name =>
        `Test Case '-[NativeTests.NativeSqliteTests ${name}]' passed`).join('\n') +
        `\nExecuted ${nativeCases.length} tests, with 0 failures\n`)
      if (stage === 'test' && name.startsWith('interruption-')) phase.expectedFailure = true
      if (stage === 'test' && name.startsWith('recovery-')) {
        phase.expectedFailure = false
        fs.writeFileSync(log, "Test Case '-[NativeTests.NativeSqliteTests testRecoverProcessInterruption]' passed\n" +
          'Executed 1 test, with 0 failures\n** TEST SUCCEEDED **\nLEDGER_PROCESS_INTERRUPTION_RECOVERED ' + name.slice(9, -4) + '\n')
      }
      timings.push(phase)
    }
    const result = {
      mode: 'ios-smoke', status: 'passed', fingerprint: 'controlled', evidenceRuns: ['controlled'],
      inputHash: inputHash(p.root), environment: JSON.stringify(environment), timings, startedAt, finishedAt: startedAt + 100
    }
    const original = p.write(raw + '/result.json', result)
    const reports = []
    const archive = (file, role = 'primary', primary = false) => {
      const bytes = fs.readFileSync(file)
      const name = reports.length + '-' + path.basename(file)
      p.write(directory + '/native-sqlite/' + name, bytes.toString())
      reports.push({
        path: name, hash: digest(bytes), role, primary,
        origin: path.relative(path.join(p.root, '.local/ios/tmp/ai-agent'), file)
      })
    }
    archive(original, 'primary', true)
    const files = new Set(timings.flatMap(phase => [phase.log, phase.report].filter(Boolean)))
    for (const name of ['coverage-final.json', 'coverage-summary.json']) files.add(path.join(coverageDirectory, name))
    for (const file of files) archive(file)
    archive(p.write(raw + '/precondition.json', {
      status: 'passed', scope: 'partial', check: 'app-tests',
      inputHash: result.inputHash
    }), 'precondition', true)
    p.write(directory + '/ci-plan.json', plan)
    p.write(directory + '/native-sqlite/receipt.json', {
      schema: 1, plan: plan.id, suite: suite.name,
      definition: digest(suite), source: plan.source, node: process.version, platform: 'darwin', measurementHost: measurementHost(),
      status: 'passed', exit: 0, startedAt, completedAt: startedAt + 101, reports
    })
    p.write(directory + '/group-macos.json', { plan: plan.id, status: 'passed' })
    p.write('.local/ios/consumer-input.json', [directory])
    rememberLocalResult(p.root, path.join(p.root, directory))
    return path.join(p.root, directory)
  }
  return { ...p, produce, plan, suite, base, environment, input, expected: path.join(p.root, expected) }
}

test('恢复屏障各入口一致：显式核验、自动核验和归档对账拒绝新负面，后续完整执行才承接', t => {
  const p = nativeConsumerFixture(t)
  const now = Date.now()
  const original = p.produce('old', now - 6000)
  const gate = () => localGate(p.root, p.expected, p.input)
  assert.equal(gate().status, 'passed')
  const index = '.local/ios/tmp/ai-agent/ios-ci-local-index/attempt-' + randomUUID() + '.json'
  for (const status of ['failed', 'cancelled', 'running']) {
    p.write(index, { entries: [{ suite: 'recovery', status, startedAt: now - 4100, completedAt: now - 4000 }] })
    const bytes = fs.readFileSync(path.join(p.root, index))
    assert.equal(gate().status, 'incomplete', status)
    assert.throws(() => validateSuiteEvidence(p.root, original, p.plan, p.suite), /恢复专项/)
    const automatic = automaticLocalGate(p.root, p.base, { readEnvironment: () => p.environment })
    assert.equal(automatic.result.status, 'incomplete')
    assert.equal(automatic.result.suites.find(s => s.suite === 'native-sqlite').requiredAfter, now - 4000)
    assert.deepEqual(fs.readFileSync(path.join(p.root, index)), bytes)
  }
  const fresh = p.produce('fresh', now - 2000)
  assert.equal(gate().status, 'passed')
  assert.doesNotThrow(() => validateSuiteEvidence(p.root, fresh, p.plan, p.suite))
  assert.equal(automaticLocalGate(p.root, p.base, { readEnvironment: () => p.environment }).result.status, 'passed')
  assert.ok(fs.existsSync(path.join(p.root, index)), '保留失败历史')
})

test('显式本地核验保留最小编译修复：新独立构建承接公共失败，不重跑原生业务且原失败保留', t => {
  const p = nativeConsumerFixture(t)
  const now = Date.now()
  p.produce('compiler', now - 6000)
  const state = readState(p.root)
  state.localFailures.build = { inputHash: inputHash(p.root), completedAt: now - 4000, required: ['check/app-build'] }
  p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
  assert.equal(localGate(p.root, p.expected, p.input).status, 'incomplete')
  const proof = compilerProof(p, now - 2000)
  const gate = localGate(p.root, p.expected, p.input)
  assert.equal(gate.status, 'passed', gate.error)
  assert.equal(gate.suites.find(s => s.suite === 'native-sqlite').commonRepairs[0].run, proof.relative)
  assert.ok(readState(p.root).localFailures.build)
})

test('封存局部编译修复贯穿本地门禁、公共复用与缓存选择，不额外重编且不清历史失败', t => {
  const p = nativeConsumerFixture(t), now = Date.now(), key = 'native-build/App/Debug'
  p.result.startedAt = now - 6000
  p.result.finishedAt = now - 5800
  p.result.timings.forEach(phase => { phase.startedAt = now - 6000; phase.finishedAt = now - 5900 })
  const coverageFile = p.result.timings.find(phase => phase.coverage.includes('check/app-coverage')).report
  const coverageDirectory = path.dirname(coverageFile)
  fs.writeFileSync(coverageFile, JSON.stringify(coverageReport(p.root,
    JSON.parse(fs.readFileSync(path.join(coverageDirectory, 'coverage-final.json'))),
    JSON.parse(fs.readFileSync(path.join(coverageDirectory, 'coverage-summary.json'))))))
  p.result.commonChecks = captureCommonChecks(p.root, p.result)
  saveCommon(p, p.directory, p.result)
  p.produce('before-partial-repair', now - 6000)
  const current = inputHash(p.root)
  for (const [check, target] of [['native-build', key], ['app-build', 'check/app-build']]) {
    registerCompilerAttempt(p.root, path.join(p.root, '.local/ios/tmp/ai-agent/ios-check-old' + check.replaceAll('-', '')), {
      compilerInput: compilerInput(p.root, check), inputHash: current, check, options: {},
      coverage: [target], startedAt: now - 4000
    })
  }
  const repair = partialCompilerProof(p, now - 2000, [key, 'check/app-build'])
  const bytes = fs.readFileSync(path.join(repair.run, 'result.json'))
  const gate = localGate(p.root, p.expected, p.input, { reuse: true, readEnvironment: () => p.environment })
  assert.equal(gate.status, 'passed', JSON.stringify(gate))
  assert.ok(gate.suites.find(s => s.suite === 'native-sqlite').repairs.some(item => item.run === repair.relative))
  assert.equal(needsPhaseRepair(p.root, key, JSON.stringify(p.environment)), false)
  const common = readCommonChecks(p.root, p.directory)
  assert.ok(common.repairs.some(item => item.run === repair.relative && item.target === 'check/app-build'))
  const precondition = requireEvidenceSet(p.root, [path.join(p.root, p.directory)], current, JSON.stringify(p.environment))
  const implicit = precondition.find(item => item.run === repair.run)
  assert.ok(implicit)
  assert.ok(implicit.result.coverage.every(target => target.startsWith('check/') || target.startsWith('native-build/')))
  assert.ok(!implicit.result.coverage.some(target => target.startsWith('case/')))
  fs.appendFileSync(path.join(p.root, 'app/ios/App/UITests/DictionaryTouchTests.swift'), '\n// unrelated UI change\n')
  assert.equal(needsPhaseRepair(p.root, key, JSON.stringify(p.environment)), false)
  assert.ok(verifiedCompilerProofs(p.root, inputHash(p.root), p.environment).some(proof => proof.stages[key]))
  registerCompilerAttempt(p.root, path.join(p.root, '.local/ios/tmp/ai-agent/ios-check-newfailure'), {
    compilerInput: compilerInput(p.root, 'native-build'), inputHash: inputHash(p.root), check: 'native-build', options: {},
    coverage: [key], startedAt: now - 1000
  })
  assert.equal(needsPhaseRepair(p.root, key, JSON.stringify(p.environment)), true)
  assert.equal(verifiedCompilerProofs(p.root, inputHash(p.root), p.environment).some(proof => proof.stages[key]), false)
  assert.deepEqual(fs.readFileSync(path.join(repair.run, 'result.json')), bytes)
  assert.ok(Object.keys(readState(p.root).localFailures).length >= 3)
})

test('最终归档使用同一封存局部编译修复；取消、缺失日志、旧阶段和新失败仍拒绝', t => {
  const p = finalFixture(t, { partialCompiler: true })
  const now = Date.now(), key = 'native-build/App/Debug'
  registerCompilerAttempt(p.root, path.join(p.root, '.local/ios/tmp/ai-agent/ios-check-finalold'), {
    compilerInput: compilerInput(p.root, 'native-build'), inputHash: inputHash(p.root), check: 'native-build', options: {},
    coverage: [key], startedAt: now - 400
  })
  const repair = partialCompilerProof(p, now - 300, [key])
  p.options.snapshot = () => partialRuns(p.root)
  const archived = verifyFinalCandidate(p.root, p.directory, p.production, p.options)
  assert.ok(archived.commonRepairs.some(item => item.run === repair.relative && item.target === key))
  const terminalFile = path.join(repair.invocation.run, 'result.json')
  const terminal = JSON.parse(fs.readFileSync(terminalFile)), original = fs.readFileSync(path.join(repair.run, 'result.json'))
  for (const patch of [{ status: 'failed' }, { cancelled: true }, { status: 'running' },
    { cleanupCompleted: false }, { cleanupCompleted: undefined }]) {
    fs.writeFileSync(terminalFile, JSON.stringify({ ...terminal, ...patch }))
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /失败/)
  }
  fs.writeFileSync(terminalFile, JSON.stringify(terminal))
  const log = repair.result.timings[0].log, logBytes = fs.readFileSync(log)
  fs.unlinkSync(log)
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /失败/)
  fs.writeFileSync(log, logBytes)
  const cached = { ...repair.result, timings: [] }
  cached.measurementSeal = finishPartialMeasurement(p.root, repair.run,
    selection('--case', cached.requested.name, []), cached)
  fs.writeFileSync(path.join(repair.run, 'result.json'), JSON.stringify(cached))
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /失败/)
  fs.writeFileSync(path.join(repair.run, 'result.json'), original)
  registerCompilerAttempt(p.root, path.join(p.root, '.local/ios/tmp/ai-agent/ios-check-finalnew'), {
    compilerInput: compilerInput(p.root, 'native-build'), inputHash: inputHash(p.root), check: 'native-build', options: {},
    coverage: [key], startedAt: now - 200
  })
  assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /失败/)
  assert.deepEqual(fs.readFileSync(path.join(repair.run, 'result.json')), original)
})

test('局部编译不能用迟到完成或缓存修复时间覆盖新失败，完整前置与缓存选择按实际阶段拦截', t => {
  const p = nativeConsumerFixture(t), now = Date.now(), key = 'native-build/App/Debug'
  registerCompilerAttempt(p.root, path.join(p.root, '.local/ios/tmp/ai-agent/ios-check-stagefailure'), {
    compilerInput: compilerInput(p.root, 'native-build'), inputHash: inputHash(p.root), check: 'native-build', options: {},
    coverage: [key], startedAt: now - 400
  })
  const old = partialCompilerProof(p, now - 500, [key])
  old.result.completedAt = now - 200
  old.result.measurementSeal = finishPartialMeasurement(p.root, old.run,
    selection('--case', old.result.requested.name, []), old.result)
  fs.writeFileSync(path.join(old.run, 'result.json'), JSON.stringify(old.result))
  const terminalFile = path.join(old.invocation.run, 'result.json')
  const terminal = JSON.parse(fs.readFileSync(terminalFile))
  fs.writeFileSync(terminalFile, JSON.stringify({ ...terminal, finishedAt: now - 199 }))
  recordLocal(p.root, old.run, old.result)
  assert.equal(verifiedCompilerProofs(p.root, inputHash(p.root), p.environment).some(proof => proof.stages[key]), false)
  assert.equal(needsPhaseRepair(p.root, key, JSON.stringify(p.environment)), true)
  const proof = requireEvidence(p.root, old.run, inputHash(p.root), JSON.stringify(p.environment))
  assert.throws(() => beginFull(p.root, 'ios-smoke', proof, 'stage-window', process.pid,
    { inputHash: inputHash(p.root), environment: JSON.stringify(p.environment) }), /需要新成功证据/)
})

test('依赖用途修复：import.meta.resolve 别名、解构与赋值消费保留实际构建依赖', t => {
  const p = fixture(t)
  const before = { type: 'module', scripts: { build: 'vite build' }, devDependencies: { jsdom: '1', vite: '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  const classify = code => {
    p.write('app/vite.config.ts', code + '\nexport default {}')
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  for (const code of [
    'const resolve=import.meta.resolve; resolve("jsdom")',
    'const meta=import.meta; meta.resolve("jsdom")',
    'const {resolve: lookup}=import.meta; lookup("jsdom")',
    'let lookup; (lookup=import.meta.resolve)("jsdom")',
    'const {resolve}=import.meta; const alias=resolve; alias("jsdom")',
    'consume(import.meta)',
    'const meta=import.meta; consume(meta)',
    'const lookup=import.meta.resolve; consume(lookup)',
    'const lookup=import.meta.resolve; lookup(variable)'
  ]) assert.equal(classify(code), false, code)
  for (const code of ['const here=import.meta.url',
    'const meta={resolve:value=>value}; meta.resolve("jsdom")',
    'const {resolve}= {resolve:value=>value}; resolve("jsdom")'])
    assert.equal(classify(code), true, code)
})

test('依赖用途修复：三斜线类型与路径引用受保护，普通注释及无关类型依赖不误拦', t => {
  const p = fixture(t)
  const before = { type: 'module', scripts: { build: 'vite build' },
    devDependencies: { jsdom: '1', vite: '1', '@types/node': '1' } }
  const after = { ...before, devDependencies: { ...before.devDependencies, jsdom: '2' } }
  const classify = code => {
    p.write('app/vite.config.ts', code + '\nexport default {}')
    return classifyDependencyChange('app/package.json', JSON.stringify(before), JSON.stringify(after), { root: p.root })
  }
  assert.equal(classify('/// <reference types="jsdom" />'), false)
  p.write('app/build-types.d.ts', '/// <reference types="jsdom" />\ninterface BuildOptions {}')
  assert.equal(classify('/// <reference path="./build-types.d.ts" />'), false)
  assert.equal(classify('/// <reference types="missing-types" />'), false, '未知类型来源不得当作无消费')
  assert.equal(classify('/// <reference path="./missing.d.ts" />'), false)
  assert.equal(classify('/// <reference types="node" />'), true, '已知非测试类型依赖不扩散到 jsdom')
  assert.equal(classify('/// <reference lib="dom" />'), true)
  assert.equal(classify('// ordinary reference to jsdom\nconst text=\'/// <reference types="jsdom" />\''), true)
})

test('UI 投影修复：未访问路由页的导入副作用及传递依赖保持共享，模板和 setup 正文仍独立', t => {
  const p = pageFixture(t), profile = 'app/src/views/ProfileView.vue'
  const component = '<script setup lang="ts">import "../inactive"; import Child from "../Child.vue"; const local=1</script><template>profile</template>'
  p.write(profile, component)
  p.write('app/src/inactive.ts', 'globalThis.sharedCounter=1')
  p.write('app/src/Child.vue', '<script setup>import "./child-effect"</script><template>child</template>')
  p.write('app/src/child-effect.ts', 'globalThis.childCounter=1')
  const before = caseMeasurement(p.root, queryCase)
  for (const file of ['app/src/inactive.ts', 'app/src/child-effect.ts']) {
    const original = fs.readFileSync(path.join(p.root, file), 'utf8')
    p.write(file, original.replace('=1', '=2'))
    assert.notEqual(caseMeasurement(p.root, queryCase), before, file)
    p.write(file, original)
  }
  p.write(profile, component.replace('local=1', 'local=2').replace('>profile<', '>other<'))
  assert.equal(caseMeasurement(p.root, queryCase), before)
  p.write('app/src/Child.vue', '<script setup>import "./child-effect"</script><template>changed child</template>')
  assert.equal(caseMeasurement(p.root, queryCase), before)
  p.write(profile, component.replace('"../inactive"', '"../missing"'))
  assert.equal(uiSourceScope(p.root, queryCase), undefined)
  p.write(profile, '<script setup>defineOptions({ value: import("../inactive") })</script><template>profile</template>')
  const hoisted = caseMeasurement(p.root, queryCase)
  p.write('app/src/inactive.ts', 'globalThis.inactiveCounter=3')
  assert.notEqual(caseMeasurement(p.root, queryCase), hoisted, '提升配置沿同一依赖规则保护模块求值')
  p.write(profile, '<script setup>defineOptions({ value: import(variable) })</script><template>profile</template>')
  assert.equal(uiSourceScope(p.root, queryCase), undefined)
})

test('工程原生失败归档：设备构建和资源失败阻断旧 final，只由对应较晚实测承接', t => {
  for (const target of ['native-build/App/Release', 'check/resources/device']) {
    const p = finalFixture(t), now = Date.now()
    const attempt = { mode: 'ios-build', ownerPid: process.pid, run: path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-device'),
      inputHash: inputHash(p.root), startedAt: now - 200 }
    registerEngineering(p.root, attempt, { status: 'failed', failure: { required: [target] } },
      { status: 'failed', finishedAt: now - 100 })
    const state = readState(p.root), file = path.join(p.root, p.directory, 'ci-result.json'), original = fs.readFileSync(file)
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /工程.*失败/)
    const suite = p.plan.suites.find(suite => suite.mode === 'ios-build')
    const name = p.directory + '/' + suite.name + '/original.json'
    const old = JSON.parse(fs.readFileSync(path.join(p.root, name)))
    const phase = { status: 'passed', coverage: [target], startedAt: now - 50, finishedAt: now - 40 }
    p.write(name, { ...old, finishedAt: now - 30, timings: [phase] })
    assert.doesNotThrow(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options))
    for (const timing of [{ ...phase, startedAt: now - 100 }, { ...phase, status: 'failed' }]) {
      p.write(name, { ...old, finishedAt: now - 30, timings: [timing] })
      assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /工程.*失败/)
    }
    p.write(name, { ...old, mode: 'common', finishedAt: now - 30, timings: [phase] })
    assert.throws(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), /工程.*失败/,
      '公共模式不能凭额外阶段冒充设备构建')
    const other = readState(p.root)
    for (const row of Object.values(other.engineeringAttempts)) row.inputHash = '0'.repeat(64)
    p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', other)
    assert.doesNotThrow(() => verifyFinalCandidate(p.root, p.directory, p.production, p.options), '其他输入的原生失败不扩散')
    p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
    assert.deepEqual(readState(p.root), state)
    assert.deepEqual(fs.readFileSync(file), original)
  }
})

test('工程登记形态：错误容器及记录在读写与归档入口一致拒绝，原始状态保持不变', t => {
  const p = commonFixture(t), file = '.local/ios/tmp/ai-agent/ios-verification-state.json'
  const attempt = { mode: 'common', ownerPid: process.pid, run: path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-negative'),
    inputHash: inputHash(p.root), startedAt: Date.now() - 100 }
  registerEngineering(p.root, attempt)
  const valid = readState(p.root), key = Object.keys(valid.engineeringAttempts)[0]
  const row = valid.engineeringAttempts[key]
  p.write(file, { ...valid, schema: 1 })
  assert.deepEqual(readState(p.root).engineeringAttempts, valid.engineeringAttempts, '旧状态迁移不丢工程登记')
  const malformed = [[], null, true, 'wrong', { wrong: row }, { [key]: null }, { [key]: { ...row, required: [] } },
    { [key]: { ...row, inputHash: 'wrong' } }, { [key]: { ...row, status: 'unknown' } },
    { [key]: { ...row, ownerPid: 0 } }, { [key]: { ...row, completedAt: row.startedAt - 1 } },
    { [key]: { ...row, required: ['native-build/App/Release'] } }, { [key]: { ...row, cleanupErrors: 'wrong' } }]
  for (const records of malformed) {
    p.write(file, { ...valid, engineeringAttempts: records })
    const bytes = fs.readFileSync(path.join(p.root, file))
    assert.throws(() => registerEngineering(p.root, attempt), /工程登记/)
    assert.throws(() => readCommonChecks(p.root, p.directory), /工程登记/)
    assert.throws(() => beginFull(p.root, 'ios-touch', { run: p.directory,
      result: { ...p.result, inputHash: inputHash(p.root), coverage: ['check/app-build'], completedAt: p.result.finishedAt } },
    'a'.repeat(64), process.pid), /工程登记/)
    assert.deepEqual(fs.readFileSync(path.join(p.root, file)), bytes)
  }
  const final = finalFixture(t)
  final.write(file, { ...readState(final.root), engineeringAttempts: [] })
  const bytes = fs.readFileSync(path.join(final.root, file))
  assert.throws(() => verifyFinalCandidate(final.root, final.directory, final.production, final.options), /工程登记/)
  assert.deepEqual(fs.readFileSync(path.join(final.root, file)), bytes)
})

test('工程修复真实前置：复用旧公共阶段后的新设备构建可修复对应失败，不扩张公共复用', t => {
  const p = commonFixture(t), now = Date.now(), input = inputHash(p.root)
  const negative = { mode: 'ios-build', ownerPid: process.pid, run: path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-negative'),
    inputHash: input, startedAt: now - 200 }
  registerEngineering(p.root, negative, { status: 'failed', failure: { required: ['native-build/App/Release'] } },
    { status: 'failed', finishedAt: now - 100 })
  const log = p.write(p.directory + '/device.log', '** BUILD SUCCEEDED **\n')
  const resources = p.write(p.directory + '/device-resources.log', 'device resources verified\n')
  const result = { ...p.result, mode: 'ios-build', finishedAt: now - 10, timings: [...p.result.timings,
    { stage: 'build', coverage: ['native-build/App/Release'], status: 'passed', log, startedAt: now - 90, finishedAt: now - 40 },
    { stage: 'check', coverage: ['check/resources/device'], status: 'passed', log: resources, startedAt: now - 30, finishedAt: now - 20 }] }
  saveCommon(p, p.directory, result)
  const proof = requireEvidence(p.root, path.join(p.root, p.directory), input)
  assert.ok(proof.result.coverage.includes('native-build/App/Release'))
  assert.ok(proof.result.completedAt < now - 100, '公共阶段保留原时间，不刷新旧绿色')
  assert.doesNotThrow(() => beginFull(p.root, 'ios-touch', proof, 'a'.repeat(64), process.pid, { inputHash: input }))
  const common = readCommonChecks(p.root, p.directory)
  assert.ok(common.phases.every(phase => !phase.coverage.includes('native-build/App/Release')))
})

test('工程前置精确用例：原始 Vitest 通过目标可修复局部、工程和完整失败，不以组键代替漏测用例', t => {
  const target = 'app-test/src/domain/money.spec.ts#money sum'
  for (const mode of ['common', 'ios-build']) for (const origin of ['local', 'engineering', 'full']) {
    const p = commonFixture(t), input = inputHash(p.root), time = Date.now() - 3000
    const tests = p.result.timings.find(phase => phase.coverage.includes('check/app-tests'))
    const report = { success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0,
      testResults: [{ name: path.join(p.root, 'app/src/domain/money.spec.ts'),
        assertionResults: [{ fullName: 'money sum', status: 'passed' }] }] }
    p.write(path.relative(p.root, tests.report), report)
    if (mode === 'ios-build') {
      p.result.mode = mode
      p.result.timings.push(
        { stage: 'build', status: 'passed', coverage: ['native-build/App/Release'],
          log: p.write(p.directory + '/device.log', '** BUILD SUCCEEDED **\n'),
          startedAt: p.result.startedAt + 101, finishedAt: p.result.startedAt + 150 },
        { stage: 'check', status: 'passed', coverage: ['check/resources/device'],
          log: p.write(p.directory + '/device-resources.log', 'verified\n'),
          startedAt: p.result.startedAt + 151, finishedAt: p.result.startedAt + 190 })
    }
    p.result.commonChecks = captureCommonChecks(p.root, p.result)
    saveCommon(p, p.directory, p.result)
    if (origin === 'engineering') registerEngineering(p.root, {
      mode: 'common', ownerPid: process.pid, run: path.join(p.root, '.local/ios/tmp/ai-agent/ios-command-negative'),
      inputHash: input, startedAt: time - 1
    }, { status: 'failed', failure: { required: [target] } }, { status: 'failed', finishedAt: time })
    else {
      const state = readState(p.root)
      if (origin === 'local') state.localFailures.app = { inputHash: input, run: 'controlled-failure', completedAt: time, required: [target] }
      else {
        const attempt = { mode: 'ios-touch', run: 'controlled-failure', inputHash: input, fingerprint: 'a'.repeat(64),
          status: 'failed', startedAt: time - 1, finishedAt: time, failure: { required: [target] } }
        state.history.push(attempt); state.attempts['ios-touch'] = attempt
      }
      p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
    }
    const before = readState(p.root), raw = fs.readFileSync(tests.report)
    const proof = requireEvidence(p.root, path.join(p.root, p.directory), input)
    assert.ok(proof.result.coverage.includes(target), origin)
    assert.ok(!proof.result.coverage.includes(target.replace('money sum', 'not executed')), '不虚构相邻用例')
    assert.doesNotThrow(() => beginFull(p.root, 'ios-touch', proof, 'a'.repeat(64), process.pid, { inputHash: input }), origin)
    const after = readState(p.root)
    assert.deepEqual(after.localFailures, before.localFailures)
    assert.deepEqual(after.engineeringAttempts, before.engineeringAttempts)
    assert.deepEqual(fs.readFileSync(tests.report), raw)
  }
})

test('工程前置精确拒绝：缺失或未通过的断言不能借组成功解锁，旧阶段和篡改原件仍拒绝', t => {
  const target = 'app-test/src/domain/money.spec.ts#money sum'
  for (const status of ['missing', 'pending', 'failed', 'other', 'old', 'tampered']) {
    const p = commonFixture(t), input = inputHash(p.root), time = Date.now() - 3000
    const tests = p.result.timings.find(phase => phase.coverage.includes('check/app-tests'))
    const report = { success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0 }
    if (status !== 'missing') report.testResults = [{ name: path.join(p.root, 'app/src/domain/money.spec.ts'),
      assertionResults: [{ fullName: status === 'other' ? 'other test' : 'money sum',
        status: ['pending', 'failed'].includes(status) ? status : 'passed' }] }]
    p.write(path.relative(p.root, tests.report), report)
    if (status === 'failed') {
      assert.throws(() => captureCommonChecks(p.root, p.result), /原始断言包含失败/)
      assert.throws(() => validateCommonChecks(p.root, p.result, file => fs.readFileSync(file, 'utf8')), /原始断言包含失败/)
      continue
    }
    if (status === 'old') { tests.startedAt = time - 100; tests.finishedAt = time - 50 }
    p.result.commonChecks = captureCommonChecks(p.root, p.result)
    saveCommon(p, p.directory, p.result)
    if (status === 'tampered') fs.appendFileSync(tests.report, '\n')
    const state = readState(p.root)
    state.localFailures.app = { inputHash: input, run: 'controlled-failure', completedAt: time, required: [target] }
    p.write('.local/ios/tmp/ai-agent/ios-verification-state.json', state)
    const original = fs.readFileSync(tests.report)
    const consume = () => {
      const proof = requireEvidence(p.root, path.join(p.root, p.directory), input)
      assert.ok(!proof.result.coverage.includes(target))
      beginFull(p.root, 'ios-touch', proof, 'a'.repeat(64), process.pid, { inputHash: input })
    }
    assert.throws(consume, /相关局部|更新失败|原件已变化/, status)
    assert.deepEqual(readState(p.root), state)
    assert.deepEqual(fs.readFileSync(tests.report), original)
  }
})


test('SDK 独立前置只证明 macOS 工具与设备编译，原件和外层失败不能借公共成功绕过', t => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {value:'darwin'})
  try {
    const p = commonFixture(t), input = inputHash(p.root)
    const result = {...p.result, mode:'ios-build', inputHash:input}
    delete result.commonChecks
    result.timings = requiredModePhases('ios-build').map(([stage, key], index) => ({
      stage, coverage:[key], status:'passed', startedAt:result.startedAt + index, finishedAt:result.startedAt + index + 1,
      log:p.write(p.directory + '/sdk-' + index + '.log', key === 'check/script-tests-macos'
        ? '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
        : key.startsWith('native-build/') ? '** BUILD SUCCEEDED **\n' : 'verified\n')
    }))
    saveCommon(p, p.directory, result)
    const proof = requireEvidence(p.root, path.join(p.root, p.directory), input)
    assert.ok(proof.result.coverage.includes('native-build/App/Release'))
    assert.ok(!proof.result.coverage.includes('check/app-tests'))
    assert.throws(() => readCommonChecks(p.root, p.directory), /失效/)
    const originalBytes = fs.readFileSync(path.join(p.root, p.directory, 'result.json'))
    const invocation = JSON.parse(fs.readFileSync(path.join(p.root, result.invocation)))
    for (const status of ['failed','running','cancelled']) {
      p.write(result.invocation, {...invocation,status})
      assert.throws(() => requireEvidence(p.root, path.join(p.root, p.directory), input), /命令未完成/)
    }
    p.write(result.invocation, invocation)
    const phase = result.timings.find(phase => phase.coverage.includes('check/script-tests-macos'))
    fs.writeFileSync(phase.log, '# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n')
    assert.throws(() => requireEvidence(p.root, path.join(p.root, p.directory), input), /脚本回归/)
    assert.deepEqual(fs.readFileSync(path.join(p.root, p.directory, 'result.json')), originalBytes)
  } finally {Object.defineProperty(process,'platform',original)}
})
