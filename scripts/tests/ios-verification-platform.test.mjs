import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { APP_ID } from '../lib/ios-debug.mjs'
import { inputHash, requireEvidence, beginFull, finishFull, startPhase, readState, scenarioKey } from '../lib/ios-verification.mjs'
import { environment, ui, controlledFixtureArtifacts, project, runnerProject, scopedClockRun } from './fixtures/ios-verification.mjs'

for (const interruption of ['cancelled', 'timed-out']) {
  test(`T12 真实 CLI 换库后 ${interruption} 保留意图且停止续发，下轮先恢复再准备`,
    { timeout: 30000, skip: process.platform !== 'darwin' }, t => {
      const p = runnerProject(t), trace = path.join(p.root, 'data-trace.json')
      const intent = path.join(p.session, 'ui-data-intent.json'), committed = path.join(p.root, 'data-committed')
      const interrupt = p.write('interrupt-data', interruption)
      const python = p.write('bin/python3', '#!' + process.execPath + '\n' + `
const fs=require('node:fs'),path=require('node:path'),a=process.argv.slice(2),trace=${JSON.stringify(trace)},intent=${JSON.stringify(intent)}
const mode=a[0]==='-I'?a[2]:a[1]
const history=fs.existsSync(trace)?JSON.parse(fs.readFileSync(trace)):[];history.push(mode);fs.writeFileSync(trace,JSON.stringify(history))
${controlledFixtureArtifacts(p.session)}
if(mode==='arm-data')fs.writeFileSync(intent,'controlled intent')
if(mode==='resume-data'||mode==='settle-data')fs.unlinkSync(intent)
if(mode==='wait-initialized'){
 const file=path.join(${JSON.stringify(p.container)},'Library/OfflineLedger/ledgerSQLite.db')
 fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'controlled ledger')
}
`)
      fs.chmodSync(python, 0o755)
      const xcode = path.join(p.root, 'bin/xcodebuild')
      fs.appendFileSync(xcode, `
if(a[0]==='test-without-building'&&fs.existsSync(${JSON.stringify(interrupt)})){
 fs.writeFileSync(${JSON.stringify(committed)},'controlled switch committed')
 process.kill(process.ppid,'SIGTERM')
}
`)
      const args = ['debug','run','--session',p.session,'--case',ui('test48DataRestoreConfirm')]
      const failed = p.run(args)
      assert.notEqual(failed.status,0,failed.stderr)
      assert.equal(fs.existsSync(committed),true,'只有模拟换库提交就绪后才Agent 发起停止信号')
      assert.equal(fs.existsSync(intent),true)
      const first = JSON.parse(fs.readFileSync(trace))
      assert.ok(first.includes('arm-data'))
      assert.ok(!first.includes('settle-data'),'取消/Agent 停止后不能在旧执行中追加文件终态登记')
      fs.unlinkSync(interrupt)
      fs.unlinkSync(committed)
      const resumed = p.run(args)
      assert.equal(resumed.status,0,resumed.stderr)
      const second = JSON.parse(fs.readFileSync(trace)).slice(first.length)
      assert.ok(second.indexOf('resume-data')>=0 && second.indexOf('resume-data')<second.indexOf('restore'))
      assert.ok(second.indexOf('restore')<second.indexOf('arm-data'))
      assert.ok(second.indexOf('arm-data')<second.indexOf('settle-data'))
      assert.equal(fs.existsSync(intent),false)
    })
}

test(
  '真实 CLI 成对恢复局部入口只接受受管阶段，结束后回收活动许可并生成可用证据',
  { timeout: 15000, skip: process.platform !== 'darwin' },
  (t) => {
    const p = project(t)
    p.write(
      'scripts/lib/ios-app-full.sh',
      `#!/bin/bash
set -e
node scripts/lib/ios-verification.mjs permit ios-recovery "$MYBILL_FULL_ATTEMPT"
IFS=',' read -r -a phases <<< "$MYBILL_RECOVERY_PHASES"
for item in "\${phases[@]}"; do echo "LEDGER_PROCESS_INTERRUPTION_RECOVERED $item"; done
`
    )
    const run = p.run([
      'debug',
      'run',
      '--session',
      p.session,
      '--scenario',
      'interruption-migration-recorded'
    ])
    assert.equal(
      run.status,
      0,
      run.stderr +
        run.stdout +
        fs
          .readdirSync(p.session)
          .filter((n) => n.startsWith('run-'))
          .map((n) => fs.readFileSync(path.join(p.session, n, 'test.log'), 'utf8'))
          .join('\n')
    )
    const proof = run.stdout.match(/^EVIDENCE=(.+)$/m)[1]
    assert.ok(!fs.existsSync(path.join(proof, 'active.json')))
    const evidence = requireEvidence(p.root, proof, inputHash(p.root), environment)
    assert.ok(evidence.result.coverage.includes('recovery/migration-recorded'))
    assert.ok(!evidence.result.coverage.includes('recovery/snapshot-ready'))
    const closed = p.run(['debug', 'close', '--session', p.session])
    assert.equal(closed.status, 0, closed.stderr)
    assert.equal(JSON.parse(fs.readFileSync(path.join(p.session, 'test-context.json'))).state, 'closed')
  }
)

test(
  '原生场景 CLI 把具体场景传入测试阶段及最终回执，受控工具替身不启动设备',
  { timeout: 15000, skip: process.platform !== 'darwin' },
  (t) => {
    const p = project(t)
    const executable = (name, source) => {
      const file = p.write('bin/' + name, source)
      fs.chmodSync(file, 0o755)
    }
    executable('plutil', '#!/bin/sh\nprintf "{}"\n')
    executable('python3', '#!/bin/sh\nprintf "ISOLATED_NATIVE_HOST_INITIALIZED"\n')
    // simctl 已退出，但辅助进程仍持有输出 FD；必须允许进入后续测试，不能等管道 EOF。
    // 辅助进程到达测试启动信号或 8 秒上限即退出，故障反例也不遗留进程。
    const startupSignal = path.join(p.root, 'test-started')
    const drainResult = path.join(p.root, 'output-drain-result')
    const helper = p.write('hold-output.cjs', `
const fs = require('node:fs')
const signal = ${JSON.stringify(startupSignal)}
const result = ${JSON.stringify(drainResult)}
const started = Date.now()
const timer = setInterval(() => {
  const ready = fs.existsSync(signal)
  if (ready || Date.now() - started > 8000) {
    fs.writeFileSync(result, ready ? 'test-started' : 'deadline')
    clearInterval(timer)
  }
}, 10)
`)
    const launcher = p.write('hold-output-launch.cjs', `
const { spawn } = require('node:child_process')
spawn(process.execPath, [${JSON.stringify(helper)}], { detached: true, stdio: ['ignore', 1, 2] }).unref()
`)
    const originalXcrun = fs.readFileSync(path.join(p.root, 'bin/xcrun'), 'utf8')
    executable('xcrun', `#!/bin/sh
if [ "$2" = terminate ]; then
  "${process.execPath}" "${launcher}"
  exit $?
fi
${originalXcrun.replace(/^#![^\n]*\n/, '')}`)
    executable(
      'xcodebuild',
      `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
if (args.includes('-version')) {
  console.log('Xcode 27.0')
} else if (args[0] === 'build-for-testing') {
  const derived = args[args.indexOf('-derivedDataPath') + 1]
  const products = path.join(derived, 'Build/Products')
  fs.mkdirSync(path.join(products, 'Debug-iphonesimulator/App.app'), { recursive: true })
  fs.writeFileSync(path.join(products, 'Debug-iphonesimulator/App.app/App'), 'controlled fixture binary')
  fs.writeFileSync(path.join(products, 'App.xctestrun'), 'controlled fixture plan')
} else if (args[0] === 'test-without-building') {
  fs.writeFileSync(${JSON.stringify(startupSignal)}, 'started')
  const context = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(p.session, 'test-context.json'))}))
  console.log("Test Case '-[NativeTests.NativeSqliteTests testOfflineDictionaryScenario]' passed (0.1 seconds).")
  console.log('Executed 1 test, with 0 failures')
  console.log('NATIVE_DICTIONARY_SCENARIO_VERIFIED ' + context.scenario)
} else {
  process.exit(9)
}
`
    )
    const key = 'native-build/App/Debug'
    const full = beginFull(
      p.root,
      'ios-smoke',
      p.evidence('template-tie'),
      p.hash(),
      process.pid,
      p.context()
    )
    startPhase(full.run, { stage: 'build', coverage: [key] })
    finishFull(p.root, full, new Error('controlled full build failure'))
    const result = p.run(['debug', 'run', '--session', p.session, '--scenario', 'template-tie'])
    assert.equal(result.status, 0, result.stderr)
    const run = result.stdout.match(/^EVIDENCE=(.+)$/m)[1]
    assert.equal(fs.readFileSync(drainResult, 'utf8'), 'test-started', '初始化收尾不得等待辅助输出管道 EOF')
    assert.ok(fs.existsSync(path.join(run, 'initialize-launch.log')))
    assert.ok(fs.existsSync(path.join(run, 'stop-initialize.log')))
    const evidence = requireEvidence(p.root, run, inputHash(p.root), environment)
    assert.ok(evidence.result.coverage.includes(scenarioKey('template-tie')))
    assert.ok(!evidence.result.coverage.includes(scenarioKey('crud')))
    const phase = evidence.result.timings.find((item) => item.stage === 'test')
    assert.equal(phase.scenario, 'template-tie')
    assert.ok(phase.coverage.includes(scenarioKey('template-tie')))
    const second = p.run(['debug', 'run', '--session', p.session, '--scenario', 'crud'])
    assert.equal(second.status, 0, second.stderr)
    assert.match(second.stdout, /BUILD_CACHE_HIT/)
    const cachedRun = second.stdout.match(/^EVIDENCE=(.+)$/m)[1]
    assert.equal(requireEvidence(p.root, cachedRun, inputHash(p.root), environment).result.cacheHit, true)
    assert.equal(readState(p.root).attempts['ios-smoke'].status, 'failed')
    // 只使启动请求失败；缓存与设备归属不变，下一次修复不得重编或新建设备。
    executable('xcrun', `#!/bin/sh
if [ "$2" = launch ] && [ -f "${p.root}/fail-initialize" ]; then exit 9; fi
${originalXcrun.replace(/^#![^\n]*\n/, '')}`)
    p.write('fail-initialize', 'controlled launch failure')
    const launchFailure = p.run(['debug', 'run', '--session', p.session, '--scenario', 'crud'])
    assert.notEqual(launchFailure.status, 0)
    assert.match(launchFailure.stdout, /BUILD_LAYER_HIT native/)
    fs.unlinkSync(path.join(p.root, 'fail-initialize'))
    const repaired = p.run(['debug', 'run', '--session', p.session, '--scenario', 'crud'])
    assert.equal(repaired.status, 0, repaired.stderr)
    for (const layer of ['types', 'assets', 'probe', 'native'])
      assert.match(repaired.stdout, new RegExp('BUILD_LAYER_HIT ' + layer))
    const repairedRun = repaired.stdout.match(/^EVIDENCE=(.+)$/m)[1]
    assert.equal(fs.existsSync(path.join(repairedRun, 'build.log')), false)
    assert.equal(readState(p.root).attempts['ios-smoke'].status, 'failed', '局部修复不清除完整失败锁')
  }
)

test('UI 局部 CLI 只在夹具关闭后预启动，runner 准备复用前台 App，不扩大用例',
  { timeout: 15000, skip: process.platform !== 'darwin' }, t => {
    const p = project(t)
    const executable = (name, source) => {
      const file = p.write('bin/' + name, source)
      fs.chmodSync(file, 0o755)
    }
    const trace = path.join(p.root, 'ui-order.log')
    const capturePhase = p.write('.local/capture-ui-phase.cjs', `
const fs=require('node:fs'),path=require('node:path');
const output=process.argv.slice(2).find(arg=>arg.startsWith('--stdout='))?.slice(9);
if(output&&path.basename(output)==='app-stdout.log')
 fs.writeFileSync(${JSON.stringify(trace+'.phase')},fs.readFileSync(path.join(path.dirname(output),'progress.json')));
`)
    const originalXcrun = fs.readFileSync(path.join(p.root, 'bin/xcrun'), 'utf8')
    executable('xcrun', `#!/bin/sh
printf 'sim:%s\\n' "$2" >> "${trace}"
"${process.execPath}" "${capturePhase}" "$@"
if [ "$2" = launch ]; then printf 'arg:%s\\n' "$@" >> "${trace}.args"; fi
${originalXcrun.replace(/^#![^\n]*\n/, '')}`)
    executable('plutil', '#!/bin/sh\nprintf "{}"\n')
    executable('python3', `#!${process.execPath}
const fs=require('node:fs'),a=process.argv.slice(2),mode=a[0]==='-I'?a[2]:a[1];
${controlledFixtureArtifacts(p.session)}
fs.appendFileSync(${JSON.stringify(trace)},'python:'+a[1]+'\\n');
`)
    executable('xcodebuild', `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), args = process.argv.slice(2)
if (args.includes('-version')) console.log('Xcode 27.0')
else if (args[0] === 'build-for-testing') {
  const products = path.join(args[args.indexOf('-derivedDataPath') + 1], 'Build/Products')
  for (const name of ['App.app', 'DictionaryUITests-Runner.app']) {
    fs.mkdirSync(path.join(products, 'Release-iphonesimulator', name), { recursive: true })
    fs.writeFileSync(path.join(products, 'Release-iphonesimulator', name, 'binary'), 'controlled bundle')
  }
  fs.writeFileSync(path.join(products, 'DictionaryTouch.xctestrun'), 'controlled plan')
} else if (args[0] === 'test-without-building') {
  const before=JSON.parse(fs.readFileSync(${JSON.stringify(trace+'.phase')}));
  const run=path.dirname(args[args.indexOf('-resultBundlePath')+1]);
  const current=JSON.parse(fs.readFileSync(path.join(run,'progress.json')));
  require('node:assert/strict').equal(before.stage,'test','UI 预启动属于测试启动而非初始化');
  require('node:assert/strict').equal(current.id,before.id,'runner 启动不能重置预启动已消耗的窗口');
  require('node:assert/strict').equal(current.startedAt,before.startedAt);
  require('node:assert/strict').equal(current.log,path.join(run,'test.log'));
  fs.appendFileSync(${JSON.stringify(trace)}, 'test\\n')
  console.log("Test Case '-[DictionaryUITests.DictionaryTouchTests test00PrepareReportApp]' passed (0.1 seconds).")
  console.log('Executed 1 test, with 0 failures')
} else process.exit(9)
`)
    const leaseFile = path.join(p.session, 'ui-install.json')
    const context = JSON.parse(fs.readFileSync(path.join(p.session, 'test-context.json')))
    const invalidLease = JSON.stringify({ runId: randomUUID(), simulatorId: context.simulatorId,
      appId: APP_ID, container: '/other-scope', appHash: 'a'.repeat(64) })
    fs.writeFileSync(leaseFile, invalidLease, { mode: 0o600 })
    const rejected = p.run(['debug', 'run', '--session', p.session, '--case', ui('test00PrepareReportApp')])
    assert.notEqual(rejected.status, 0)
    assert.match(rejected.stderr, /安装回执与本会话不匹配/)
    assert.equal(fs.readFileSync(leaseFile, 'utf8'), invalidLease)
    assert.doesNotMatch(fs.readFileSync(trace, 'utf8'), /sim:(uninstall|install)/,
      '坏归属不能降级成冷安装并清除数据')
    fs.unlinkSync(leaseFile)
    const result = p.run(['debug', 'run', '--session', p.session, '--case', ui('test00PrepareReportApp')])
    assert.equal(result.status, 0, result.stderr)
    const lines = fs.readFileSync(trace, 'utf8').trim().split('\n')
    const fixture = lines.indexOf('python:debug-report-42')
    assert.ok(fixture >= 0)
    assert.deepEqual(lines.slice(fixture + 1, lines.indexOf('test')), ['sim:launch'],
      '夹具完成后启动且保持前台，不在 runner 之前再次终止')
    const run = result.stdout.match(/^EVIDENCE=(.+)$/m)[1]
    const launchArgs=fs.readFileSync(trace+'.args','utf8')
    for (const file of ['app-stdout.log','app-stderr.log','initialize-app-stdout.log','initialize-app-stderr.log']) {
      assert.equal(fs.statSync(path.join(run,file)).mode & 0o777,0o600,'App 原生日志保持私有')
      const option=file.includes('stdout')?'stdout':'stderr'
      assert.ok(launchArgs.includes('arg:--'+option+'='+path.join(run,file)+'\n'),'初始化与预启动均传递独立日志路径')
    }
    assert.equal(JSON.parse(fs.readFileSync(path.join(run, 'result.json'))).executedCases.length, 1)
  })

test('runner 安装失败后 App 回执仍有效，重试只装 runner；旧整体安装失败仍保留完整锁',
  { timeout: 30000, skip: process.platform !== 'darwin' }, t => {
    const p = runnerProject(t), key = 'native-install/DictionaryTouch/Release'
    p.write('fail-runner', 'controlled runner failure')
    const failed = p.run(p.args)
    assert.notEqual(failed.status, 0)
    const failedRun = fs.readdirSync(p.session).find(n => n.startsWith('run-'))
    const receipt = JSON.parse(fs.readFileSync(path.join(p.session, failedRun, 'result.json')))
    assert.deepEqual(receipt.failure.required, [key + '/runner'])
    assert.ok(fs.existsSync(path.join(p.session, 'ui-install.json')), 'App 已成功，不因 runner 失败丢回执')
    fs.unlinkSync(path.join(p.root, 'fail-runner'))
    const fixed = p.run(p.args)
    assert.equal(fixed.status, 0, fixed.stderr)
    const run = fixed.stdout.match(/^EVIDENCE=(.+)$/m)[1]
    const proof = requireEvidence(p.root, run, inputHash(p.root), environment)
    assert.equal(proof.result.installationReused, true)
    assert.equal(proof.result.runnerInstallationReused, false)
    assert.ok(proof.result.coverage.includes(key + '/runner'))
    assert.ok(!proof.result.coverage.includes(key + '/app'))
    assert.ok(!proof.result.coverage.includes(key), '只修 runner 不冒充完整安装修复')
    assert.deepEqual(JSON.parse(fs.readFileSync(p.trace)), ['install-App', 'install-runner', 'install-runner'])
    const full = beginFull(p.root, 'ios-touch', proof, p.hash(), process.pid, p.context())
    startPhase(full.run, { stage: 'install', coverage: [key] })
    finishFull(p.root, full, new Error('legacy install failure'))
    const legacy = p.run(p.args)
    assert.equal(legacy.status, 0, legacy.stderr)
    const legacyRun = legacy.stdout.match(/^EVIDENCE=(.+)$/m)[1]
    assert.ok(requireEvidence(p.root, legacyRun, inputHash(p.root), environment).result.coverage.includes(key))
    assert.equal(readState(p.root).attempts['ios-touch'].status, 'failed')
    const cached = p.run(p.args)
    assert.equal(cached.status, 0, cached.stderr)
    assert.match(cached.stdout, /INSTALL_APP_HIT; RUNNER_HIT/)
    const trace = JSON.parse(fs.readFileSync(p.trace))
    assert.equal(trace.filter(x => x === 'install-App').length, 2, '整体失败修复后再次恢复缓存')
    assert.ok(!trace.includes('uninstall-App'))
    p.write(path.relative(p.root, path.join(p.session, 'ui-reset.json')), 'old-install-reset')
    p.write('app/src/view.vue', 'new App candidate')
    const changed = p.run(p.args)
    assert.equal(changed.status, 0, changed.stderr)
    assert.equal(fs.existsSync(path.join(p.session, 'ui-reset.json')), false, '冷安装不继承旧包的重置断点')
    assert.ok(JSON.parse(fs.readFileSync(p.trace)).includes('uninstall-App'))
  })

test('新候选 App 在卸载前拒绝错误沙盒回执，保留有效安装、基线和中断日志',
  { timeout: 30000, skip: process.platform !== 'darwin' }, t => {
    const p = runnerProject(t)
    const initial = p.run(p.args)
    assert.equal(initial.status, 0, initial.stderr)
    const leaseFile = path.join(p.session, 'ui-install.json')
    const lease = JSON.parse(fs.readFileSync(leaseFile))
    p.write('app/src/view.vue', 'new candidate requiring cold installation')
    const baseline = p.write(path.relative(p.root, path.join(p.session, 'ui-baseline/keep')), 'baseline sentinel')
    const journal = p.write(path.relative(p.root, path.join(p.session, 'ui-reset.json')), 'pending reset sentinel')
    const before = fs.readFileSync(p.trace, 'utf8')
    for (const patch of [
      { container: '/foreign-container' },
      { container: lease.container.replace(lease.simulatorId, randomUUID()) },
      { appHash: 'f'.repeat(64) }
    ]) {
      const invalid = JSON.stringify({ ...lease, ...patch })
      fs.writeFileSync(leaseFile, invalid)
      const rejected = p.run(p.args)
      assert.notEqual(rejected.status, 0)
      assert.match(rejected.stderr, /安装回执.*拒绝/)
      assert.equal(fs.readFileSync(leaseFile, 'utf8'), invalid)
      assert.equal(fs.readFileSync(p.trace, 'utf8'), before, '卸载/安装前拒绝')
      assert.equal(fs.readFileSync(baseline, 'utf8'), 'baseline sentinel')
      assert.equal(fs.readFileSync(journal, 'utf8'), 'pending reset sentinel')
    }
    // 同设备另一 UUID 也不能凭路径形状通过：须实际完成基线重绑。
    fs.writeFileSync(leaseFile, JSON.stringify({ ...lease, container: path.join(path.dirname(lease.container), randomUUID()) }))
    const unbound = p.run(p.args)
    assert.notEqual(unbound.status, 0)
    assert.match(unbound.stderr, /沙盒重绑未确认/)
    assert.equal(fs.readFileSync(p.trace, 'utf8'), before)
    // 模拟基线工具已核实同一数据集的合法搬迁；必须使用旧安装摘要，而非新候选摘要。
    const python = p.write('bin/python3', '#!' + process.execPath + '\n' + `
const fs=require('node:fs'),a=process.argv.slice(2),mode=a[0]==='-I'?a[2]:a[1]
${controlledFixtureArtifacts(p.session)}
if(a[2]==='rebind'){
 if(a[5]!==${JSON.stringify(lease.appHash)})process.exit(9)
 const file=${JSON.stringify(leaseFile)},value=JSON.parse(fs.readFileSync(file))
 fs.writeFileSync(file,JSON.stringify({...value,container:a[4]}))
}
`)
    fs.chmodSync(python, 0o755)
    const accepted = p.run(p.args)
    assert.equal(accepted.status, 0, accepted.stderr)
    const acceptedRun = accepted.stdout.match(/^EVIDENCE=(.+)$/m)[1]
    assert.equal(JSON.parse(fs.readFileSync(path.join(acceptedRun, 'result.json'))).containerRebound, true)
    assert.equal(JSON.parse(fs.readFileSync(p.trace)).filter(x => x === 'uninstall-App').length, 1,
      '确认同一旧安装的合法搬迁后允许新包冷安装')
  })

for (const failProbe of [false, true]) {
  test(`同会话 UI/Release→App/Debug→UI/Release 统一登记且热缓存恢复，探针安装失败=${failProbe}`,
    { timeout: 30000, skip: process.platform !== 'darwin' }, t => {
      const p = runnerProject(t), leaseFile = path.join(p.session, 'ui-install.json')
      const probeArgs = ['debug', 'run', '--session', p.session, '--case',
        'NativeTests/NativeSqliteTests/testLedgerLifecycleAndProtection']
      const run = args => {
        const result = p.run(args)
        assert.equal(result.status, 0, result.stderr)
        return JSON.parse(fs.readFileSync(path.join(result.stdout.match(/^EVIDENCE=(.+)$/m)[1], 'result.json')))
      }
      run(p.args)
      const release = JSON.parse(fs.readFileSync(leaseFile))
      if (failProbe) {
        p.write('fail-app', 'controlled failed install after owned uninstall')
        const failed = p.run(probeArgs)
        assert.notEqual(failed.status, 0)
        assert.equal(fs.existsSync(leaseFile), false, '已卸载的旧 App 不留错误登记')
        fs.unlinkSync(path.join(p.root, 'fail-app'))
      }
      const probe = run(probeArgs), debug = JSON.parse(fs.readFileSync(leaseFile))
      assert.notEqual(debug.appHash, release.appHash, 'Debug 与 Release 为真实不同的受控包')
      assert.equal(debug.container, p.container)
      assert.equal(probe.fixtureBaselineReused, false, '新包重新捕获空基线')
      const returned = run(p.args)
      assert.equal(JSON.parse(fs.readFileSync(leaseFile)).appHash, release.appHash)
      assert.equal(returned.buildLayers.native, true, '返回 UI 复用 Release 原生产物')
      assert.equal(returned.fixtureBaselineReused, false, '不继承 Debug 数据初态')
      const hot = run(p.args)
      assert.equal(hot.installationReused, true)
      for (const key of ['types', 'assets', 'native']) assert.equal(hot.buildLayers[key], true)
      const before = fs.readFileSync(p.trace, 'utf8')
      fs.writeFileSync(leaseFile, JSON.stringify({ ...release, container: '/wrong-scope' }))
      for (const args of [probeArgs, p.args]) {
        const rejected = p.run(args)
        assert.notEqual(rejected.status, 0)
        assert.match(rejected.stderr, /安装回执沙盒路径.*拒绝/)
        assert.equal(fs.readFileSync(p.trace, 'utf8'), before, '两种方案均在安装/卸载前拒绝')
      }
    })
}

test('完整入口借用会话共用安装校验，只有卸载成功才失效登记，不误拦返回局部',
  { timeout: 20000, skip: process.platform !== 'darwin' }, t => {
    const p = runnerProject(t)
    assert.equal(p.run(p.args).status, 0)
    const leaseFile = path.join(p.session, 'ui-install.json'), lease = JSON.parse(fs.readFileSync(leaseFile))
    const context = JSON.parse(fs.readFileSync(path.join(p.session, 'test-context.json')))
    // 仅执行实际完整脚本中的借用重置块，不编译或运行完整验收。
    const shell = fs.readFileSync(path.join(p.root, 'scripts/lib/ios-app-full.sh'), 'utf8')
    const code = shell.split('node --input-type=module - "${MYBILL_FULL_SESSION}" "${SIMULATOR_ID}" "${INSTALLED}" "${RUN_DIRECTORY}/reset-stop" <<\'JS\'\n')[1]?.split('\nJS')[0]
    assert.ok(code)
    const reset = () => spawnSync(process.execPath, ['--input-type=module', '-', p.session, context.simulatorId, 'true', path.join(p.root,'reset-stop-'+randomUUID())], {
      cwd: p.root, input: code, encoding: 'utf8', env: { ...process.env,
        MYBILL_FULL_SIMCTL_PROGRAM: 'xcrun', // 与完整入口解析后的 SDK 回退一致。
        PATH: path.join(p.root, 'bin') + path.delimiter + process.env.PATH }
    })
    const marker = p.write(path.relative(p.root, path.join(p.session, 'ui-baseline/marker')), 'old baseline')
    const journal = p.write(path.relative(p.root, path.join(p.session, 'ui-reset.json')), 'pending reset')
    const stateFile = path.join(p.base, 'ios-verification-state.json'), state = fs.readFileSync(stateFile)
    const before = fs.readFileSync(p.trace, 'utf8')
    fs.writeFileSync(leaseFile, JSON.stringify({ ...lease, appHash: 'f'.repeat(64) }))
    const invalid = reset()
    assert.notEqual(invalid.status, 0)
    assert.match(invalid.stderr, /安装回执与已安装 App 不匹配/)
    assert.equal(fs.readFileSync(p.trace, 'utf8'), before)
    assert.equal(fs.readFileSync(marker, 'utf8'), 'old baseline')
    fs.writeFileSync(leaseFile, JSON.stringify(lease))
    // 终止工具的后代继承输出句柄，不得让已退出的终止请求等到管道 EOF。
    const originalXcrun = fs.readFileSync(path.join(p.root,'bin/xcrun'),'utf8')
    p.write('bin/xcrun', `#!${process.execPath}
if (process.argv[3] === 'terminate') {
 const resetFs=require('node:fs');
 if(resetFs.existsSync('fail-reset-stop')){console.error('controlled stop failure');process.exit(9)}
 if(resetFs.existsSync('inherit-reset-output')){
  const helper=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'inherit'});
  resetFs.appendFileSync('reset-helper-pids',String(helper.pid)+'\\n');helper.unref();
  console.error('found nothing to terminate');process.exit(3);
 }
}
` + originalXcrun.replace(/^#![^\n]*\n/,''))
    // 打开句柄保留到 after，项目夹具先删除目录也能读回并结束本测试的后代。
    const helperFd=fs.openSync(path.join(p.root,'reset-helper-pids'),'wx+',0o600)
    t.after(()=>{
      try {
        for(const pid of fs.readFileSync(helperFd,'utf8').trim().split('\n').filter(Boolean).map(Number))
          try{process.kill(pid,'SIGKILL')}catch(e){if(e.code!=='ESRCH')throw e}
      } finally {fs.closeSync(helperFd)}
    })
    p.write('fail-reset-stop','failure')
    const stopFailure=reset()
    assert.notEqual(stopFailure.status,0);assert.match(stopFailure.stderr,/exit=9.*error=|controlled stop failure/)
    assert.deepEqual(JSON.parse(fs.readFileSync(leaseFile)),lease)
    assert.equal(fs.readFileSync(marker,'utf8'),'old baseline')
    fs.unlinkSync(path.join(p.root,'fail-reset-stop'))
    p.write('inherit-reset-output','inherited pipe')
    p.write('fail-uninstall', 'controlled uninstall failure')
    const stopStarted=performance.now()
    const uninstallFailure=reset()
    assert.notEqual(uninstallFailure.status,0)
    assert.doesNotMatch(uninstallFailure.stderr,/结束本轮 App 失败/)
    assert.ok(performance.now()-stopStarted<10000,'已退出的 terminate 不等待后代输出句柄关闭')
    fs.unlinkSync(path.join(p.root,'inherit-reset-output'))
    assert.deepEqual(JSON.parse(fs.readFileSync(leaseFile)), lease)
    assert.equal(fs.readFileSync(marker, 'utf8'), 'old baseline')
    assert.equal(fs.readFileSync(journal, 'utf8'), 'pending reset')
    fs.unlinkSync(path.join(p.root, 'fail-uninstall'))
    const accepted = reset()
    assert.equal(accepted.status, 0, accepted.stderr)
    for (const file of [leaseFile, path.dirname(marker), journal]) assert.equal(fs.existsSync(file), false)
    assert.deepEqual(fs.readFileSync(stateFile), state, '不清除完整失败锁与历史')
    assert.equal(p.run(p.args).status, 0, '返回局部按冷路径建立新登记')
  })

test(
  '创建失败补偿共享 10 秒清理预算，耗尽时不再叠加一次强杀宽限',
  {
    timeout: 15000,
    skip: process.platform !== 'darwin'
  },
  async (t) => {
    for (const managed of [false, true]) {
      await t.test(managed ? '受管嵌套' : '独立入口', t => {
        const p = project(t)
        const xcrun = p.write(
          'bin/xcrun',
          `#!/bin/sh
    if [ "$2" = "create" ]; then exit 1; fi
    if [ "$3" = "devices" ]; then trap '' TERM; sleep 5; exit 1; fi
    if [ "$1" = "simctl" ]; then
      printf '%s\\n' '{"runtimes":[{"identifier":"com.apple.CoreSimulator.SimRuntime.iOS-27-0","isAvailable":true,"buildversion":"TEST"}]}'
    else
      printf '27.0\\n'
    fi
    `
        )
        fs.chmodSync(xcrun, 0o755)
        const timers = path.join(p.base, 'cleanup-timers.jsonl')
        const preload = p.write(
          '.local/ios/cleanup-clock.mjs',
          `
    import fs from 'node:fs'
    import { performance } from 'node:perf_hooks'
    // The production clock legitimately deducts scheduling time. Control both clock
    // domains so this test observes exactly 10 seconds, then exhausts that same budget.
    const wall = Date.now()
    let elapsed = 0
    Date.now = () => wall + elapsed
    Object.defineProperty(performance, 'now', { value: () => elapsed })
    const original = globalThis.setTimeout
    globalThis.setTimeout = (fn, ms, ...args) => {
      fs.appendFileSync(${JSON.stringify(timers)}, JSON.stringify(ms) + '\\n')
      if (ms === 10000) return original(() => { elapsed += 10000; fn(...args) }, 10)
      return original(fn, ms, ...args)
    }
    `
        )
        const env = {
          DEVELOPER_DIR: '/controlled/sdk',
          NODE_OPTIONS: '--import=' + preload
        }
        const result = managed ? scopedClockRun(p, ['debug', 'create'], env) : p.run(['debug', 'create'], env)
        assert.equal(result.status, 1, result.stderr)
        assert.match(result.stderr, /创建补偿失败/)
        const delays = fs.readFileSync(timers, 'utf8').trim().split('\n').map(JSON.parse)
        assert.ok(delays.includes(10000))
        assert.equal(delays.at(-1), 0)
        assert.equal(fs.existsSync(path.join(p.base, 'ios-command.lock')), false)
      })
    }
  }
)
