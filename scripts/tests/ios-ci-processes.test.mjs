import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync, spawn } from 'node:child_process'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { runCommand } from '../lib/ios-ci-run.mjs'
import { inputHash } from '../lib/ios-verification.mjs'
import { processCleanup, finishCleanup, descendantGroups, spawnManaged } from '../lib/ios-processes.mjs'
import { commandScope } from '../lib/ios-process-scope.mjs'
import { fixture, processFixture, waitForProcessState, isRunningProcess, killOwnedGroup } from './fixtures/ios-ci.mjs'

const repository = new URL('../../', import.meta.url).pathname
const errorLeaves = error => error instanceof AggregateError ? error.errors.flatMap(errorLeaves) : [error]

test('受管测试收尾仅容忍已无存活成员的 EPERM，真实权限或快照失败仍保留', () => {
  const denied = Object.assign(new Error('controlled EPERM'), { code: 'EPERM' })
  const signal = () => { throw denied }
  for (const stdout of ['', ' 91 Z\n 42 S\n'])
    assert.doesNotThrow(() => killOwnedGroup(91, { signal, snapshot: () => ({ status: 0, stdout }) }))
  for (const result of [{ status: 0, stdout: '91 S\n' }, { status: 1, stdout: '' },
    { status: 0, stdout: 'unknown' }, { status: 0 }, { status: 0, stdout: '', error: new Error('ps failed') }])
    assert.throws(() => killOwnedGroup(91, { signal, snapshot: () => result }), error => error === denied)
  assert.doesNotThrow(() => killOwnedGroup(91, { signal: () => { throw Object.assign(new Error(), { code: 'ESRCH' }) },
    snapshot: () => { throw new Error('must not read ps') } }))
})

test('CI 命令超时终止子进程并保留失败，不能被空输出记为通过', async (t) => {
  const p = fixture(t),
    log = path.join(p.root, 'timed.log'),
    started = Date.now()
  await assert.rejects(
    runCommand(p.root, process.execPath, ['-e', 'setInterval(()=>{},1000)'], log, 50),
    { code: 'IOS_EXECUTION_TIMEOUT' }
  )
  assert.ok(Date.now() - started < 3000)
  assert.ok(fs.existsSync(log))
})

test('CI 清理宽限与执行预算独立，慢命令正常完成且内部参数不能延长清理预算', async (t) => {
  const p = fixture(t), log = path.join(p.root, 'slow-normal.log')
  const output = await runCommand(p.root, process.execPath,
    ['-e', "setTimeout(()=>console.log('SLOW_NORMAL_COMPLETED'),650)"], log, 10000,
    { cleanupGraceMs: 500 })
  assert.equal(output, 'SLOW_NORMAL_COMPLETED\n')
  for (const [i, cleanupGraceMs] of [-1, 10001, Infinity, '500'].entries()) {
    const rejectedLog = path.join(p.root, `rejected-${i}.log`)
    await assert.rejects(runCommand(p.root, process.execPath, [], rejectedLog, 10000,
      { cleanupGraceMs }), /清理宽限/)
    assert.equal(fs.existsSync(rejectedLog), false, '非法参数在启动或创建日志前拒绝')
  }
})

test('CI 超时及取消后组长提前退出，忽略 TERM 的后代仍被清理且正常完成不误杀', { timeout: 15000 }, async (t) => {
  for (const mode of ['timeout', 'SIGTERM']) {
    await t.test(mode, async (t) => {
      const p = fixture(t), ready = path.join(p.root, 'child.pid'), leaderFile = path.join(p.root, 'leader.pid')
      const descendant = `process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setInterval(()=>{},1000)`
      const leader = `require('node:fs').writeFileSync(${JSON.stringify(leaderFile)},String(process.pid));require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'ignore'});setInterval(()=>{},1000)`
      const workerSource = `import {runCommand} from ${JSON.stringify(new URL('../lib/ios-ci-run.mjs', import.meta.url).href)};try{await runCommand(${JSON.stringify(p.root)},process.execPath,['-e',${JSON.stringify(leader)}],${JSON.stringify(path.join(p.root, 'timeout.log'))},${mode === 'timeout' ? 900 : 10000});process.exitCode=2}catch{process.exitCode=1}`
      const workerFile = p.write('worker.mjs', workerSource)
      const worker = spawn(process.execPath, [workerFile], { stdio: 'ignore' })
      const ended = new Promise((resolve, reject) => { worker.once('error', reject); worker.once('close', resolve) })
      const cleanup = () => {
        worker.kill('SIGKILL')
        if (fs.existsSync(leaderFile)) {
          try { process.kill(-Number(fs.readFileSync(leaderFile)), 'SIGKILL') } catch (e) { if (e.code !== 'ESRCH') throw e }
        }
      }
      try {
        await waitForProcessState(() => fs.existsSync(ready))
        const child = Number(fs.readFileSync(ready))
        assert.ok(isRunningProcess(child), '后代实际进入忽略 TERM 的等待')
        if (mode === 'SIGTERM') worker.kill('SIGTERM')
        assert.equal(await ended, 1)
        await waitForProcessState(() => !isRunningProcess(child))
      } finally {
        cleanup()
        await ended
      }
    })
  }
  const p = fixture(t), log = path.join(p.root, 'normal.log')
  assert.equal(await runCommand(p.root, process.execPath, ['-e', "console.log('NORMAL_COMPLETED')"], log, 1000), 'NORMAL_COMPLETED\n')
})

test('CI 真实内外层命令统一清理嵌套独立进程组，超时/取消及外层先强杀不遗留、不误杀其他任务',
  { timeout: 20000 }, async (t) => {
    const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' })
    const sentinelEnded = new Promise((resolve) => sentinel.once('close', resolve))
    try {
      for (const mode of ['outer-timeout', 'outer-SIGTERM', 'outer-SIGINT', 'outer-force',
        'agent-time-limit', 'inner-SIGTERM', 'inner-SIGINT']) {
        await t.test(mode, async (t) => {
          const p = processFixture(t), ready = path.join(p.root, 'child.pid'), leaderFile = path.join(p.root, 'leader.json')
          const descendant = `process.on('SIGTERM',()=>{});process.on('SIGINT',()=>{});require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setInterval(()=>{},1000)`
          p.write('leader.cjs', `require('node:fs').writeFileSync(${JSON.stringify(leaderFile)},JSON.stringify({pid:process.pid,parent:process.ppid}));${mode === 'outer-force' ? "process.on('SIGTERM',()=>{});" : ''}require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{detached:true,stdio:'ignore'});setInterval(()=>{},1000)`)
          // 使用真实 command/信号处理。外层 500ms 留出快照时间，仍先于内层 10s 强杀；预检 1100ms 不属于清理宽限。
          p.write('scripts/lib/ios-app-full.sh',
            (mode === 'outer-force' ? "node -e 'setTimeout(()=>{},1100)'\n" : '') + 'exec node leader.cjs\n')
          const env = { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH }
          delete env.NODE_TEST_CONTEXT
          const direct = mode.startsWith('inner-') || mode === 'agent-time-limit'
          let args
          if (direct) {
            args = ['scripts/ios-app.mjs','common']
          } else {
            const worker = p.write('worker.mjs', `import {runCommand} from ${JSON.stringify(new URL('../lib/ios-ci-run.mjs', import.meta.url).href)};try{await runCommand(${JSON.stringify(p.root)},process.execPath,['scripts/ios-app.mjs','common'],${JSON.stringify(path.join(p.root, 'outer.log'))},${mode.endsWith('timeout') ? 900 : 10000},${mode === 'outer-force' ? '{cleanupGraceMs:500}' : '{}'});process.exitCode=2}catch{process.exitCode=1}`)
            args = [worker]
          }
          const worker = spawn(process.execPath, args, { cwd: p.root, env, detached: true, stdio: 'ignore' })
          const ended = new Promise((resolve, reject) => { worker.once('error', reject); worker.once('close', resolve) })
          let ownedStopped = false
          const stopOwned = () => {
            if (ownedStopped) return
            ownedStopped = true
            worker.kill('SIGKILL')
            if (fs.existsSync(ready)) killOwnedGroup(Number(fs.readFileSync(ready)))
            if (fs.existsSync(leaderFile)) {
              const leader=JSON.parse(fs.readFileSync(leaderFile))
              killOwnedGroup(leader.pid)
              killOwnedGroup(leader.parent)
            }
            killOwnedGroup(worker.pid)
          }
          // node:test cancellation does not interrupt an awaited child.close promise.
          // Register cleanup before waiting, including a failed/aborted test body.
          t.after(stopOwned)
          try {
            await waitForProcessState(() => fs.existsSync(ready))
            const child = Number(fs.readFileSync(ready)), leader = JSON.parse(fs.readFileSync(leaderFile))
            assert.ok(isRunningProcess(child),'取消前子进程已退出；worker exit='+worker.exitCode+'；outer='+ (fs.existsSync(path.join(p.root,'outer.log'))?fs.readFileSync(path.join(p.root,'outer.log'),'utf8').slice(-4000):'no log'))
            assert.equal(Number(spawnSync('ps', ['-p', String(child), '-o', 'pgid='], { encoding: 'utf8' }).stdout.trim()), child,
              '后代实际另起进程组')
            if (mode.endsWith('SIGTERM') || mode === 'outer-force' || mode === 'agent-time-limit') worker.kill('SIGTERM')
            if (mode.endsWith('SIGINT')) worker.kill('SIGINT')
            assert.equal(await ended, direct && (mode.endsWith('SIGTERM') || mode === 'agent-time-limit') ? 143 : direct && mode.endsWith('SIGINT') ? 130 : 1)
            await waitForProcessState(() => !isRunningProcess(child))
            assert.ok(isRunningProcess(sentinel.pid), '其他任务未被清理')
            const base = path.join(p.root, '.local/ios/tmp/ai-agent')
            const results = fs.readdirSync(base).filter((name) => /^ios-(?:command|invocation)-/.test(name))
              .map((name) => path.join(base, name, 'result.json')).filter((f) => fs.existsSync(f))
            assert.ok(results.length)
            for (const file of results) assert.notEqual(JSON.parse(fs.readFileSync(file)).status, 'passed')
          } finally {
            stopOwned()
            await ended
          }
        })
      }
    } finally {
      killOwnedGroup(sentinel.pid)
      await sentinelEnded
    }
  })

test('CI 正常内外层命令不扫描进程树、不误拦成功或影响其他任务', async (t) => {
  const p = processFixture(t), marker = path.join(p.root, 'unexpected-ps')
  const ps = p.write('bin/'+(process.platform==='darwin'?'python3':'ps'), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`)
  fs.chmodSync(ps, 0o755)
  p.write('scripts/lib/ios-app-full.sh', "printf 'NESTED_NORMAL_COMPLETED\\n'\n")
  const envPath = path.join(p.root, 'bin') + path.delimiter + process.env.PATH
  const output = await runCommand(p.root, '/usr/bin/env', ['PATH=' + envPath, process.execPath,
    'scripts/ios-app.mjs', 'common'], path.join(p.root, 'normal.log'), 3000)
  assert.match(output, /NESTED_NORMAL_COMPLETED/)
  assert.match(output, /^CI_RESULT=/m)
  assert.equal(fs.existsSync(marker), false)
})

test('CI 受控 CLI 输入完整且稳定，缺少必需输入仍在执行命令前拒绝', t => {
  const p = processFixture(t), before = inputHash(p.root)
  assert.equal(inputHash(p.root), before)
  p.write('scripts/lib/ios-app-full.sh', 'echo SHOULD_NOT_RUN > executed\n')
  fs.rmSync(path.join(p.root, 'app/tsconfig.tools.json'))
  const result = spawnSync(process.execPath, ['scripts/ios-app.mjs', 'common'], {
    cwd: p.root, encoding: 'utf8', timeout: 3000
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /tsconfig.tools.json/)
  assert.equal(fs.existsSync(path.join(p.root, 'executed')), false)
})

test('CI 成功退出的组长遗留同组后台成员时仍关闭自己的分支，保留成功退出结果', async (t) => {
  const p = fixture(t), pidFile = path.join(p.root, 'background.pid')
  const source = `const fs=require('node:fs'),{spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(pidFile)},String(c.pid));c.unref();console.log('SUCCESSFUL_OWNER_EXIT')`
  try {
    const output = await runCommand(p.root, process.execPath, ['-e', source], path.join(p.root, 'success.log'), 2000)
    assert.equal(output, 'SUCCESSFUL_OWNER_EXIT\n')
    await waitForProcessState(() => !isRunningProcess(Number(fs.readFileSync(pidFile))))
  } finally {
    if (fs.existsSync(pidFile)) {
      const pid = Number(fs.readFileSync(pidFile))
      try { process.kill(pid, 'SIGKILL') } catch (e) { if (e.code !== 'ESRCH') throw e }
    }
  }
})

test('CI 取消后新补偿组仍归外层清理，登记前后中断不放行工具，保持预算与其他任务保护',
  // 包含真实执行超时和受控慢预检，测试容器预算不改变执行器的生产预算。
  { timeout: 30000 }, async (t) => {
    const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' })
    const sentinelEnded = new Promise((resolve) => sentinel.once('close', resolve))
    try {
      for (const mode of ['timeout', 'SIGTERM', 'slow-preflight', 'seal-failure',
        'before-publish', 'before-publish-node', 'after-publish', 'bind-failure']) {
        await t.test(mode, async (t) => {
          const p = processFixture(t), initial = path.join(p.root, 'initial.json'), late = path.join(p.root, 'late.pid')
          const innerReady = path.join(p.root, 'inner.pid')
          const gate = path.join(p.root, 'gate.json'), sealFailure = path.join(p.root, 'seal-failure.json')
          const workerResult = path.join(p.root, 'worker-result.json')
          const launcherProbe = p.write('launcher-probe.cjs', `
const fs=require('node:fs'),path=require('node:path');
if(process.argv[1]?.endsWith('/ios-process-launch.mjs')){
  const target=path.join(${JSON.stringify(p.root)},'launcher-'+process.pid+'.json');
  const snapshot={pid:process.pid,ppid:process.ppid,owner:process.env.MYBILL_LAUNCH_OWNER,connected:process.connected,os:require('node:os').type(),stage:'bootstrap'};
  const save=()=>{try{fs.writeFileSync(target,JSON.stringify(snapshot))}catch{}};save();
  const write=fs.writeSync;
  fs.writeSync=(fd,value,...args)=>{
    if(fd===4){try{snapshot.trace=JSON.parse(String(value));snapshot.stage=snapshot.trace.stage;save()}catch{}}
    return write(fd,value,...args);
  };
}
`)
          const executionBudget = mode === 'timeout' ? 5000 : 10000
          // 受控 SDK 使用 shell 内建完成就绪登记；不把额外 Node VM 启动争用
          // 塞进 500ms 清理窗口。执行预算、强杀宽限及所有进程存活断言保持。
          const xcrun = p.write('bin/xcrun', `#!/bin/sh
if [ "$1" = '--find' ]; then printf '%s\\n' '/controlled/sdk/usr/bin/simctl'
elif [ "$1" = '--sdk' ]; then ${mode === 'slow-preflight' ? 'sleep 0.65;' : ''} printf '%s\\n' '27.0'
elif [ "$3" = 'runtimes' ]; then printf '%s\\n' '{"runtimes":[{"identifier":"com.apple.CoreSimulator.SimRuntime.iOS-27-0","isAvailable":true,"buildversion":"TEST"}]}'
elif [ "$2" = 'create' ]; then
  printf '{"pid":%s,"parent":%s}' "$$" "$PPID" > ${JSON.stringify(initial)}
  while :; do sleep 1; done
elif [ "$3" = 'devices' ]; then
  trap '' TERM
  ${mode === 'timeout' ? 'sleep 0.65;' : ''}
  printf '%s' "$$" > ${JSON.stringify(late)}
  while :; do sleep 1; done
else exit 2
fi
`)
          fs.chmodSync(xcrun, 0o755)
          const xcode = p.write('bin/xcodebuild', '#!/bin/sh\nprintf "Xcode 27.0\\n"\n')
          fs.chmodSync(xcode, 0o755)
          // 平台及工具链都由夹具提供；Linux 也执行相同控制器回归，不把它算作原生 SDK 验收。
          const platform = p.write('.local/controlled-platform.mjs',
            `process.getBuiltinModule('fs').writeFileSync(${JSON.stringify(innerReady)},String(process.pid));\n` +
            "Object.defineProperty(process,'platform',{value:'darwin'});\n" +
            (mode === 'before-publish-node' ? "import fs from 'node:fs';const exists=fs.existsSync;fs.existsSync=(file)=>file==='/bin/zsh'?false:exists(file);\n" : ''))
          let preload
          if (mode.endsWith('publish') || mode === 'before-publish-node' || mode === 'bind-failure') {
            preload = p.write('.local/publish-interruption.mjs', `
import fs from 'node:fs';import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
const original=fs.renameSync,spawn=cp.spawn,launchers=new Set();
cp.spawn=(program,args,options)=>{
  const child=spawn(program,args,options);
  if(args.some(arg=>/\\/ios-process-launch\\.(?:sh|mjs)$/.test(String(arg))))launchers.add(child.pid);
  // Force the initial tool's readiness to precede publication. It must never be
  // mistaken for the cancellation compensation launcher, on either host OS.
  if(args.includes('create')){
    const until=Date.now()+2500;
    while(!fs.existsSync(${JSON.stringify(initial)})){
      if(Date.now()>=until)throw new Error('controlled initial tool did not become ready');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
    }
  }
  return child;
};syncBuiltinESMExports();
fs.renameSync=(from,to)=>{
  if(String(from).includes('/ios-process-') && fs.existsSync(${JSON.stringify(initial)})){
    const r=JSON.parse(fs.readFileSync(from));
    if(r.state==='running' && launchers.has(r.pid)){
      fs.writeFileSync(${JSON.stringify(gate)},JSON.stringify({pid:r.pid,parent:process.pid}));
      ${mode === 'after-publish' ? 'original(from,to);' : ''}
      ${mode === 'bind-failure' ? "throw new Error('controlled process registration failure');" : "process.kill(process.pid,'SIGKILL');"}
    }
  }
  return original(from,to);
};
`)
          }
          const args = ['PATH=' + path.join(p.root, 'bin') + path.delimiter + process.env.PATH,
            'DEVELOPER_DIR=/controlled/sdk', process.execPath, '--import', platform, ...(preload ? ['--import', preload] : []),
            'scripts/ios-app.mjs', 'debug', 'create']
          const workerFile = p.write('worker.mjs', `
import fs from 'node:fs';
import {runCommand} from ${JSON.stringify(new URL('../lib/ios-ci-run.mjs', import.meta.url).href)};
import {errorMessage} from ${JSON.stringify(new URL('../lib/ios-errors.mjs', import.meta.url).href)};
${mode === 'seal-failure' ? `const original=fs.writeFileSync;
fs.writeFileSync=(file,...args)=>{
  if(String(file).includes('/ios-process-') && String(file).includes('/.closed-') && fs.existsSync(${JSON.stringify(late)})){
    original(${JSON.stringify(sealFailure)},JSON.stringify({code:'ENOSPC'}));
    throw Object.assign(new Error('controlled seal write failure'),{code:'ENOSPC'});
  }
  return original(file,...args);
};` : ''}
const started=Date.now();
try{await runCommand(${JSON.stringify(p.root)},'/usr/bin/env',${JSON.stringify(args)},${JSON.stringify(path.join(p.root, 'outer.log'))},${executionBudget},{cleanupGraceMs:500});process.exitCode=2}
catch(error){fs.writeFileSync(${JSON.stringify(workerResult)},JSON.stringify({error:errorMessage(error),elapsed:Date.now()-started}));process.exitCode=1}
`)
          const isolated = {...process.env}
          // This real nested-process test retains the enclosing CI domain/deadline.
          // Only the Node test-worker marker is unrelated to the controlled program.
          delete isolated.NODE_TEST_CONTEXT
          isolated.NODE_OPTIONS = (isolated.NODE_OPTIONS ?? '') + ' --require=' + JSON.stringify(launcherProbe)
          const worker = spawn(process.execPath, [workerFile], { cwd: p.root, env:isolated, detached: true, stdio: 'ignore' })
          const ended = new Promise((resolve, reject) => { worker.once('error', reject); worker.once('close', resolve) })
          const started = Date.now()
          try {
            await waitForProcessState(() => fs.existsSync(initial))
            // Establish the compensation window before testing its outer cleanup.
            // Startup scheduling is not required to fit inside a 500ms kill grace.
            const innerPid = Number(fs.readFileSync(innerReady))
            assert.ok(Number.isSafeInteger(innerPid) && innerPid > 1 && isRunningProcess(innerPid))
            process.kill(innerPid, 'SIGTERM')
            await waitForProcessState(() => fs.existsSync(preload ? gate : late))
            if (!preload) assert.ok(isRunningProcess(Number(fs.readFileSync(late))), '补偿工具实际就绪后才触发外层停止')
            // The original execution clock keeps running; timeout remains 5000ms.
            const cancelRequestedAt = Date.now()
            if (mode !== 'timeout') worker.kill('SIGTERM')
            assert.equal(await ended, 1)
            const result = JSON.parse(fs.readFileSync(workerResult))
            if (mode === 'timeout') {
              assert.ok(result.elapsed >= executionBudget, '执行超时不能误用缩短后的清理宽限')
              assert.ok(Date.now() - started < executionBudget + 3500, '超时后不等待内层新的 10 秒补偿预算')
            } else {
              assert.ok(Date.now() - cancelRequestedAt < 3500, '取消后不等待内层新的 10 秒补偿预算')
            }
            if (mode === 'slow-preflight')
              assert.ok(cancelRequestedAt - started >= 650, '实际慢预检超过清理宽限仍能到达创建阶段')
            if (mode === 'seal-failure') {
              assert.ok(fs.existsSync(sealFailure), '实际触发关闭标记写入失败')
              assert.match(result.error, /controlled seal write failure/, '清理已登记组后仍保留关闭失败')
            }
            if (preload) {
              assert.ok(fs.existsSync(gate), '实际中断了补偿组登记')
              assert.notEqual(JSON.parse(fs.readFileSync(gate)).pid, JSON.parse(fs.readFileSync(initial)).pid,
                '注入必须命中补偿放行器，不能把初始工具的提前就绪误当成补偿')
              assert.equal(fs.existsSync(late), false, '尚未完成放行，实际工具不能执行')
              try { await waitForProcessState(() => !isRunningProcess(JSON.parse(fs.readFileSync(gate)).pid)) }
              catch (error) {
                const pid = JSON.parse(fs.readFileSync(gate)).pid
                const state = spawnSync('ps',['-p',String(pid),'-o','pid=,ppid=,pgid=,stat=,comm='],{encoding:'utf8'})
                const probe = path.join(p.root, 'launcher-' + pid + '.json')
                const trace = fs.existsSync(probe) ? fs.readFileSync(probe, 'utf8') : 'not-entered-bootstrap'
                throw new Error(error.message + ' (controlled pid=' + pid + ', state=' + state.stdout.trim() + ', launcher=' + trace + ')', {cause:error})
              }
            } else {
              assert.ok(fs.existsSync(late), '实际工具在取消后的补偿中启动：' + fs.readFileSync(path.join(p.root, 'outer.log'), 'utf8'))
              await waitForProcessState(() => !isRunningProcess(Number(fs.readFileSync(late))))
            }
            assert.ok(isRunningProcess(sentinel.pid))
          } finally {
            worker.kill('SIGKILL')
            if (fs.existsSync(late)) {
              const pid = Number(fs.readFileSync(late))
              const group = Number(spawnSync('ps', ['-p', String(pid), '-o', 'pgid='], { encoding: 'utf8' }).stdout.trim())
              killOwnedGroup(group)
            }
            for (const file of [gate, initial]) if (fs.existsSync(file)) {
              const record = JSON.parse(fs.readFileSync(file))
              killOwnedGroup(record.pid)
              killOwnedGroup(record.parent)
            }
            killOwnedGroup(worker.pid)
            await ended
          }
        })
      }
    } finally {
      killOwnedGroup(sentinel.pid)
      await sentinelEnded
    }
  })

test('CI 关闭标记失败仍读取登记组并先清理内层，保留失败且旧回调不能再次清理', () => {
  const originalKill = process.kill, originalTimer = globalThis.setTimeout
  const signals = [], callbacks = [], outer = 200101, late = 200102
  const failure = Object.assign(new Error('controlled seal failure'), { code: 'ENOSPC' })
  let retained, readCount = 0
  try {
    process.kill = (pid, signal) => {
      signals.push([pid, signal])
      return true
    }
    globalThis.setTimeout = (fn, ms) => {
      assert.equal(ms, 0, '零宽限不因关闭失败增加等待')
      callbacks.push(fn)
      return undefined
    }
    const cleanup = processCleanup(outer, { graceMs: 0, scope: {
      seal() { throw failure },
      groups() {
        readCount++
        return new Set([outer, late])
      },
      finish(error) { retained = error }
    } })
    cleanup.stop('SIGKILL')
    assert.throws(() => cleanup.finish(), (error) => error === failure)
    assert.equal(retained, failure, '清理成功也不能抹除关闭标记失败')
    assert.equal(readCount, 2, '首次强杀及最终收尾均尝试读取登记组')
    assert.deepEqual(signals.filter(([, signal]) => signal === 'SIGKILL').map(([pid]) => pid),
      [-late, -outer, -late, -outer])
    const completed = signals.length
    cleanup.stop()
    cleanup.finish()
    callbacks[0]()
    assert.equal(signals.length, completed, '迟到回调不复活已完成的清理')
  } finally {
    process.kill = originalKill
    globalThis.setTimeout = originalTimer
  }
})

test('CI 快照、关闭、登记读取与收尾同时失败时逐项保留，重复强杀不重复登记异常', () => {
  const originalSpawn = childProcess.spawnSync, originalKill = process.kill
  const originalTimer = globalThis.setTimeout
  const snapshot = new Error('controlled snapshot timeout')
  const seal = new Error('controlled seal write failure')
  const groups = new Error('controlled groups read failure')
  const finalization = new Error('controlled scope finish failure')
  const signals = [], callbacks = []
  let retained
  try {
    childProcess.spawnSync = () => ({ error: snapshot, status: null })
    syncBuiltinESMExports()
    process.kill = (pid, signal) => { signals.push([pid, signal]); return true }
    globalThis.setTimeout = (callback) => { callbacks.push(callback); return undefined }
    const cleanup = processCleanup(200301, { graceMs: 500, scope: {
      seal() { throw seal },
      groups() { throw groups },
      finish(error) { retained = error; throw finalization }
    } })
    cleanup.stop()
    callbacks[0]()
    assert.throws(() => cleanup.finish(), error => {
      assert.ok(error instanceof AggregateError)
      assert.equal(error.errors.length, 4)
      assert.equal(error.errors[0].cause, snapshot)
      assert.deepEqual(error.errors.slice(1), [seal, groups, finalization])
      return true
    })
    assert.equal(retained.errors.length, 3, '登记收尾接收此前全部失败，保留失败状态')
    const completed = signals.length
    callbacks[0]()
    cleanup.finish()
    assert.equal(signals.length, completed, '收尾失败后旧回调也不能再次清理')
  } finally {
    childProcess.spawnSync = originalSpawn
    syncBuiltinESMExports()
    process.kill = originalKill
    globalThis.setTimeout = originalTimer
  }
})

test('CI 共享清理器不延长重复停止的宽限，完成后旧回调失效，进程树读取失败不伪报成功', (t) => {
  const p = fixture(t), ps = p.write('bin/'+(process.platform==='darwin'?'python3':'ps'), '#!/bin/sh\nexit 1\n')
  fs.chmodSync(ps, 0o755)
  const originalKill = process.kill, originalTimer = globalThis.setTimeout, originalPath = process.env.PATH
  try {
    for (const failSnapshot of [false, true]) {
      const signals = [], callbacks = []
      process.env.PATH = failSnapshot ? path.join(p.root, 'bin') + path.delimiter + originalPath : originalPath
      process.kill = (pid, signal) => { signals.push([pid, signal]); return true }
      globalThis.setTimeout = (fn) => { callbacks.push(fn); return undefined }
      const cleanup = processCleanup(Number.MAX_SAFE_INTEGER)
      cleanup.stop()
      cleanup.stop('SIGINT')
      assert.equal(callbacks.length, 1, '重复停止不重新计算宽限')
      if (failSnapshot) assert.throws(() => cleanup.finish(), /无法读取受管进程树/)
      else cleanup.finish()
      const completed = signals.length
      cleanup.finish()
      callbacks[0]()
      cleanup.stop()
      assert.equal(signals.length, completed, '迟到回调和重复收尾不能重新发信号')
    }
  } finally {
    process.kill = originalKill
    globalThis.setTimeout = originalTimer
    if (originalPath === undefined) delete process.env.PATH
    else process.env.PATH = originalPath
  }
})

test('CI 清理直接发送实际信号，拒绝真实 EPERM，保留执行主因和清理原因', () => {
  const original=process.kill, calls=[]
  try {
    process.kill=(pid,signal)=>{
      calls.push([pid,signal])
      if (signal===0) throw Object.assign(new Error('probe permission denied'),{code:'EPERM'})
      return true
    }
    const cleanup=processCleanup(200201,{graceMs:0,scope:{seal(){},groups(){return new Set([200201])},finish(){}}})
    cleanup.finish()
    assert.deepEqual(calls,[[-200201,'SIGKILL']], '权限探测不能误拦实际清理')
    process.kill=()=>{throw Object.assign(new Error('real permission denied'),{code:'EPERM'})}
    const denied=processCleanup(200202,{graceMs:0,scope:{seal(){},groups(){return new Set([200202])},finish(){}}})
    const primary=new Error('BOOT_EXECUTION_TIMEOUT')
    assert.throws(()=>finishCleanup(denied,primary),error=>{
      assert.ok(error instanceof AggregateError)
      assert.equal(error.errors[0],primary)
      assert.match(error.errors[1].message,/200202.*SIGKILL.*EPERM/)
      return true
    })
  } finally {process.kill=original}
})

test('CI 设备服务成功交接仅释放本组，取消时仍强杀且不误清理其他任务', () => {
  const original=process.kill,calls=[]
  try {
    process.kill=(pid,signal)=>{calls.push([pid,signal]);return true}
    const scope={seal(){},groups(){return new Set([200301,200302])},finish(){}}
    processCleanup(200301,{graceMs:0,scope}).finish({handoff:true})
    assert.deepEqual(calls,[[-200302,'SIGKILL']])
    calls.length=0
    const cancelled=processCleanup(200301,{graceMs:0,scope})
    cancelled.stop('SIGKILL');cancelled.finish({handoff:true})
    assert.ok(calls.some(([pid,signal])=>pid===-200301&&signal==='SIGKILL'),'取消不能以交接跳过清理')
    assert.ok(calls.every(([pid])=>[-200301,-200302].includes(pid)))
  } finally {process.kill=original}
})

test('CI 慢快照计入既有宽限，内外层失败不被快照故障覆盖', {timeout:10000}, async t => {
  const p=processFixture(t), original=process.env.PATH
  const tool=process.platform==='darwin'?'python3':'ps'
  const executable=execFileSync('which',[tool],{encoding:'utf8'}).trim()
  const ps=p.write('bin/'+tool, `#!${process.execPath}
const {spawnSync}=require('node:child_process');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,650);
const r=spawnSync(${JSON.stringify(executable)},process.argv.slice(2),{stdio:'inherit'});process.exit(r.status??1);
`)
  fs.chmodSync(ps,0o755)
  process.env.PATH=path.join(p.root,'bin')+path.delimiter+original
  try {
    const started=Date.now()
    await assert.rejects(runCommand(p.root,process.execPath,['-e','setInterval(()=>{},1000)'],path.join(p.root,'slow.log'),100),{code:'IOS_EXECUTION_TIMEOUT'})
    assert.ok(Date.now()-started<3000,'慢快照不增加第二轮清理宽限')
    // 清理前置失败仍不能把命令主错误（exit=7）抹掉；分别覆盖外层和实际内层 CLI。
    p.write('bin/'+tool,'#!/bin/sh\nexit 1\n');fs.chmodSync(ps,0o755)
    await assert.rejects(runCommand(p.root,process.execPath,['-e','process.exit(7)'],path.join(p.root,'failed.log'),1000),error=>{
      assert.ok(error instanceof AggregateError)
      assert.match(error.errors[0].message,/exit=7/)
      assert.ok(errorLeaves(error.errors[1]).some(item => /无法读取受管进程树/.test(item.message)))
      return true
    })
    p.write('scripts/lib/ios-app-full.sh','exit 7\n')
    const run=spawnSync(process.execPath,['scripts/ios-app.mjs','common'],{cwd:p.root,env:process.env,encoding:'utf8',timeout:3000})
    assert.equal(run.status,1,run.stderr)
    assert.match(run.stderr,/exit=7/);assert.match(run.stderr,/无法读取受管进程树/)
  } finally {process.env.PATH=original}
})

test('CI 数字进程树按平台选择提供器，超时或残缺拒绝，其他任务组不进入清理', () => {
  for(const platform of ['darwin','linux']) {
    let call
    const execute=(program,args,options)=>{call={program,args,options};return {status:0,stdout:'100 1 100\n101 100 101\n102 101 101\n200 1 200\n201 200 201\n'}}
    assert.deepEqual([...descendantGroups(100,700,{platform,execute})],[100,101])
    assert.equal(call.program,platform==='darwin'?'python3':'ps')
    assert.equal(call.options.timeout,700)
    assert.equal(call.options.killSignal,'SIGKILL')
    if(platform==='darwin')assert.deepEqual([call.args[0],path.basename(call.args[1]),call.args[2]],['-I','ios-host-diagnostics.py','--process-tree'])
    else assert.deepEqual(call.args,['-axo','pid=,ppid=,pgid='])
    for(const response of [{status:null,error:Object.assign(new Error('snapshot timeout'),{code:'ETIMEDOUT'})},
      {status:1,stderr:'failed'},{status:0,stdout:'100 invalid 100\n'}])
      assert.throws(()=>descendantGroups(100,700,{platform,execute:()=>response}),/无法读取|格式无效/)
  }
})

test('CI Darwin 原生进程树覆盖退出竞争、权限错误与截断上限，不读取命令参数或写入生产字节码', t => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-diagnostics-cache-'))
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }))
  const source=`
import ctypes, errno, importlib.util, sys
from unittest.mock import patch
assert sys.dont_write_bytecode, 'production imports must not mutate measured inputs'
sys.pycache_prefix=${JSON.stringify(cache)}
spec=importlib.util.spec_from_file_location('diagnostics',${JSON.stringify(path.join(repository,'scripts/lib/ios-host-diagnostics.py'))})
d=importlib.util.module_from_spec(spec);spec.loader.exec_module(d)
class Fn:
 def __init__(self,fn):self.fn=fn
 def __call__(self,*args):return self.fn(*args)
class Lib:
 def __init__(self,mode):
  self.mode=mode;self.calls=[];self.proc_listallpids=Fn(self.pids);self.proc_pidinfo=Fn(self.info)
 def pids(self,buffer,size):
  if buffer is None:return 40000 if self.mode=='oversize' else 3
  if self.mode=='truncated':return size//ctypes.sizeof(ctypes.c_int)
  if self.mode=='invalid':return -1
  for i,pid in enumerate([100,101,102]):buffer[i]=pid
  return 3
 def info(self,pid,flavor,arg,buffer,size):
  assert flavor==13 and arg==0
  self.calls.append(pid)
  if pid==102:
   ctypes.set_errno(errno.EACCES if self.mode=='denied' else errno.ESRCH);return 0
  row=ctypes.cast(buffer,ctypes.POINTER(d.BsdInfo)).contents
  row.pid=pid;row.ppid=1 if pid==100 else 100;row.pgid=pid;return size
for mode in ['good','denied','truncated','oversize','invalid']:
 lib=Lib(mode)
 with patch.object(d.sys,'platform','darwin'),patch.object(d.ctypes,'CDLL',return_value=lib):
  if mode=='good':assert d.observer().process_tree()==[(100,1,100),(101,100,101)]
  else:
   try:d.observer().process_tree()
   except RuntimeError:pass
   else:raise AssertionError(mode+' must fail')
print('NATIVE_PROCESS_TREE_BOUNDARIES_VERIFIED')
`
  const result=spawnSync('python3',['-I','-B','-c',source],{encoding:'utf8',timeout:5000})
  assert.equal(result.status,0,result.stderr)
  assert.match(result.stdout,/NATIVE_PROCESS_TREE_BOUNDARIES_VERIFIED/)
  assert.deepEqual(fs.readdirSync(cache), [], 'importing the real tool must not produce bytecode')
})

test('CI 非 Darwin 宿主即使存在 zsh 也使用 Node 放行器，不受 SDK 平台伪装影响', async t => {
  const p = fixture(t), parent = commandScope(p.root, {})
  parent.bind(process.pid)
  const originalType = os.type, originalExists = fs.existsSync
  let managed, output = ''
  try {
    os.type = () => 'Linux'
    fs.existsSync = file => file === '/bin/zsh' || originalExists(file)
    try {
      managed = spawnManaged(process.execPath, ['-e', "console.log('HOST_GATE_OK')"], {
        cwd: p.root, env: parent.env, detached: true, stdio: ['ignore', 'pipe', 'pipe']
      }, { root: p.root, graceMs: 0 })
    } finally {
      os.type = originalType
      fs.existsSync = originalExists
    }
    const { child } = managed
    const ended = new Promise((resolve, reject) => {
      child.once('error', reject); child.once('close', resolve)
    })
    child.stdout.on('data', data => { output += data })
    child.stderr.resume()
    try {
      assert.equal(child.spawnfile, process.execPath)
      assert.equal(await ended, 0)
      assert.equal(output, 'HOST_GATE_OK\n')
    } finally {
      managed.cleanup.finish()
      await ended
    }
  } finally {
    os.type = originalType
    fs.existsSync = originalExists
    parent.finish()
  }
})

test('CI Node 放行器在父死亡且控制管道仍被持有时退出，不等待 EOF 或启动工具', { timeout: 10000 }, async t => {
  const p = fixture(t), pids = path.join(p.root, 'pids.json')
  const ready = path.join(p.root, 'keeper-ready'), marker = path.join(p.root, 'tool-started')
  const gateReady = path.join(p.root, 'gate-ready'), exitRequested = path.join(p.root, 'gate-exit-requested')
  const gateError = path.join(p.root, 'gate-error.log'), gateTerminal = path.join(p.root, 'gate-terminal.json')
  const probe = p.write('exit-probe.mjs', `
import fs from 'node:fs';
const write=fs.writeSync;
fs.writeSync=(fd,data,...args)=>{
  if(fd===4&&String(data).includes(${JSON.stringify('"stage":"waiting"')}))fs.writeFileSync(${JSON.stringify(gateReady)},'ready');
  return write(fd,data,...args);
};
const exit=process.exit;
process.exit=code=>{fs.writeFileSync(${JSON.stringify(exitRequested)},JSON.stringify({code,pid:process.pid}));exit(code)};
`)
  const workerFile = p.write('gate-owner.mjs', `
import fs from 'node:fs';import {spawn} from 'node:child_process';
const ids={worker:process.pid};
const publish=()=>{fs.writeFileSync(${JSON.stringify(pids + '.tmp')},JSON.stringify(ids));fs.renameSync(${JSON.stringify(pids + '.tmp')},${JSON.stringify(pids)})};
const gate=spawn(process.execPath,[${JSON.stringify(path.join(repository, 'scripts/lib/ios-process-launch.mjs'))},process.execPath,'-e',${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`)}],{
  detached:true,env:{...process.env,MYBILL_LAUNCH_OWNER:String(process.pid),NODE_OPTIONS:${JSON.stringify('--import=' + probe)}},stdio:['ignore','ignore','pipe','pipe','pipe','ipc']
});
gate.stderr.on('data',data=>fs.appendFileSync(${JSON.stringify(gateError)},data));gate.once('close',code=>fs.writeFileSync(${JSON.stringify(gateTerminal)},JSON.stringify({code})));
ids.gate=gate.pid;publish();
gate.stdio[3].on('error',()=>{});gate.stdio[4].on('error',()=>{});
const keeper=spawn(process.execPath,['-e',${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>{},1000)`)}],{
  detached:true,stdio:['ignore','ignore','ignore',gate.stdio[3],gate.stdio[4]]
});
ids.keeper=keeper.pid;publish();setInterval(()=>{},1000);
`)
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const worker = spawn(process.execPath, [workerFile], { cwd: p.root, env, detached: true, stdio: ['ignore','ignore','pipe'] })
  let workerError = ''
  worker.stderr.on('data', data => { workerError += data })
  const ended = new Promise((resolve, reject) => { worker.once('error', reject); worker.once('close', resolve) })
  try {
    try { await waitForProcessState(() => fs.existsSync(ready) && fs.existsSync(gateReady) && fs.existsSync(pids) && JSON.parse(fs.readFileSync(pids)).keeper) }
    catch (error) {
      throw new Error(error.message + JSON.stringify({ready:fs.existsSync(ready),gateReady:fs.existsSync(gateReady),workerError,
      gateError:fs.existsSync(gateError)?fs.readFileSync(gateError,'utf8'):undefined,terminal:fs.existsSync(gateTerminal)?fs.readFileSync(gateTerminal,'utf8'):undefined,
      exit:fs.existsSync(exitRequested)?fs.readFileSync(exitRequested,'utf8'):undefined}),{cause:error}) }
    const ids = JSON.parse(fs.readFileSync(pids))
    assert.ok(isRunningProcess(ids.gate))
    worker.kill('SIGKILL')
    await ended
    try { await waitForProcessState(() => !isRunningProcess(ids.gate)) }
    catch (error) { throw new Error(error.message + ' (exit requested=' + fs.existsSync(exitRequested) + ')', { cause:error }) }
    assert.equal(JSON.parse(fs.readFileSync(exitRequested)).code, 1)
    assert.ok(isRunningProcess(ids.keeper), '控制管道持有者仍活着，退出不能依赖 EOF')
    assert.equal(fs.existsSync(marker), false)
  } finally {
    if (fs.existsSync(pids)) for (const pid of Object.values(JSON.parse(fs.readFileSync(pids)))) killOwnedGroup(pid)
    killOwnedGroup(worker.pid)
    await ended
  }
})

test('CI Node 放行器缺失、非法或不符的父身份即使取得 GO 也拒绝启动', async t => {
  const p = fixture(t), marker = path.join(p.root, 'unexpected-tool')
  for (const { owner, ipc } of [
    ...[undefined, '1', 'not-a-pid', String(process.pid + 1)].map(owner => ({ owner, ipc:true })),
    { owner:String(process.pid), ipc:false }
  ]) {
    const env = { ...process.env }
    delete env.MYBILL_LAUNCH_OWNER
    if (owner !== undefined) env.MYBILL_LAUNCH_OWNER = owner
    const child = spawn(process.execPath, [path.join(repository, 'scripts/lib/ios-process-launch.mjs'),
      process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`],
    { env, detached: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe', ...(ipc ? ['ipc'] : [])] })
    let stderr = ''
    child.stderr.on('data', data => { stderr += data })
    const ended = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
    child.stdio[3].on('error', () => {}); child.stdio[4].on('error', () => {})
    child.stdio[4].resume(); child.stdio[4].end(); child.stdio[3].end('GO\n')
    try {
      assert.equal(await ended, 1)
      assert.equal(stderr, '')
      assert.equal(fs.existsSync(marker), false)
    } finally { killOwnedGroup(child.pid); await ended }
  }
})

test('CI 放行帧不等待父流 EOF，半帧和非法帧拒绝，启动轨迹不污染命令输出', {timeout:12000}, async t => {
  for(const shellGate of fs.existsSync('/bin/zsh')?[false,true]:[false])
  for(const frame of ['GO\n','fragmented','G','','GO\nextra']) {
    const child=spawn(shellGate?'/bin/zsh':process.execPath,[...(shellGate?['-f']:[]),path.join(repository,'scripts/lib/ios-process-launch.'+(shellGate?'sh':'mjs')),process.execPath,'-e',"if(process.env.MYBILL_LAUNCH_OWNER||process.send)throw Error('internal owner leaked');console.log('CONTROLLED_GATE_TOOL '+process.pid)"],
      {detached:true,env:{...process.env,...(shellGate?{}:{MYBILL_LAUNCH_OWNER:String(process.pid)})},stdio:['ignore','pipe','pipe','pipe','pipe',...(shellGate?[]:['ipc'])]})
    let stdout='',stderr='',trace=''
    child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);child.stdio[4].on('data',b=>trace+=b)
    child.stdio[4].end()
    child.stdio[3].allowHalfOpen=true
    const ended=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>resolve(code))})
    try {
      const valid=frame==='GO\n'||frame==='fragmented'
      if(valid) {
        if(frame==='fragmented') {
          child.stdio[3].write('G');await waitForProcessState(()=>trace.includes('\"bytes\":1'))
          child.stdio[3].write('O');await waitForProcessState(()=>trace.includes('\"bytes\":2'))
          child.stdio[3].write('\n')
        } else child.stdio[3].write(frame)
        await waitForProcessState(()=>stdout.includes('CONTROLLED_GATE_TOOL'))
        assert.equal(child.stdio[3].writableEnded,false,'实际父流尚未 EOF，工具已经启动')
        child.stdio[3].end()
      } else child.stdio[3].end(frame)
      const code=await ended
      assert.equal(code,valid?0:1,stderr)
      if(valid) {assert.match(stdout,/^CONTROLLED_GATE_TOOL \d+\n$/);if(shellGate)assert.equal(stdout,'CONTROLLED_GATE_TOOL '+child.pid+'\n','macOS 放行后 exec 原位替换，不额外创建 Node 或改变进程组长')} else assert.equal(stdout,'')
      const events=trace.trim().split('\n').map(JSON.parse)
      assert.equal(events[0].stage,'waiting');assert.ok(events.every(v=>v.pid===child.pid&&v.uid===process.getuid()))
      assert.equal(events.some(v=>v.stage==='started'),valid)
    } finally {
      child.stdio[3].destroy();killOwnedGroup(child.pid);await ended
    }
  }
})

test('CI 迟到启动轨迹不能复活已关闭登记', t => {
  const p=fixture(t),scope=commandScope(p.root,{})
  const directory=JSON.parse(scope.env.MYBILL_PROCESS_SCOPE).directory
  scope.bind(200701);scope.noteLauncher({stage:'waiting',pid:200701})
  scope.finish()
  assert.equal(fs.existsSync(directory),false)
  scope.noteLauncher({stage:'exited',pid:200701})
  assert.equal(fs.existsSync(directory),false)
})

test('CI 诊断撤销信号通过真实命令入口清理子进程，预先撤销不启动命令', async t => {
  const p=fixture(t)
  // 本例验证正常取消，不把 Darwin 的 Python/libproc 冷启动预算误缩为 100ms。
  const {error,controller}=await cancelReadyCommand(p,'abort')
  assert.match(error.message,/取消/)
  assert.ok(!(error instanceof AggregateError),'正常取消不能带清理失败')
  const log=path.join(p.root,'not-started.log')
  await assert.rejects(runCommand(p.root,process.execPath,['-e','process.exit(0)'],log,1000,{signal:controller.signal}),/启动前已取消/)
  assert.equal(fs.existsSync(log),false)
})

test('CI 取消的慢快照在正式预算内完成，短宽限超时仍保留取消主因和清理失败', async t => {
  const p=fixture(t),original=process.env.PATH,tool=process.platform==='darwin'?'python3':'ps'
  const executable=execFileSync('which',[tool],{encoding:'utf8'}).trim()
  const snapshot=path.join(p.root,'snapshot-started')
  const shim=p.write('bin/'+tool,`#!${process.execPath}
const fs=require('node:fs'),{spawnSync}=require('node:child_process'),args=process.argv.slice(2);
if(args.includes('--process-tree')||args.includes('-axo')){
  fs.writeFileSync(${JSON.stringify(snapshot)},'started');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,200);
}
const result=spawnSync(${JSON.stringify(executable)},args,{stdio:'inherit'});process.exit(result.status??1);
`)
  fs.chmodSync(shim,0o755)
  process.env.PATH=path.join(p.root,'bin')+path.delimiter+original
  try {
    for (const shortened of [false,true]) {
      const label=shortened?'short':'production'
      fs.rmSync(snapshot,{force:true})
      const {error}=await cancelReadyCommand(p,label,shortened?{cleanupGraceMs:100}:{})
      if(shortened){
        assert.ok(error instanceof AggregateError)
        assert.equal(error.code,'IOS_PROCESS_CLEANUP_FAILED')
        assert.match(error.errors[0].message,/取消/)
        const snapshotFailure = errorLeaves(error.errors[1]).find(item => /无法读取受管进程树/.test(item.message))
        assert.ok(snapshotFailure, '清理汇总必须保留实际快照失败')
        assert.equal(snapshotFailure.cause.code,'ETIMEDOUT')
        assert.equal(snapshotFailure.cause.path,tool)
      }else{
        assert.match(error.message,/取消/)
        assert.ok(!(error instanceof AggregateError),'正式预算内的慢快照必须完成清理')
      }
      // 短宽限也可能耗在工具冷启动、尚未来得及写标记；其真实 ETIMEDOUT/path 已在上方强断言。
      if(!shortened)assert.ok(fs.existsSync(snapshot),'必须实际执行慢快照，不能提前取消绕过延迟')
    }
  }finally{process.env.PATH=original}
})

test('CI 活动进程登记按父子范围隔离，关闭后拒绝续建，错误令牌和链接不能越界', (t) => {
  const p = fixture(t), root = commandScope(p.root, {}), other = commandScope(p.root, {})
  const left = commandScope(p.root, root.env), right = commandScope(p.root, root.env)
  try {
    root.bind(200001); other.bind(200002); left.bind(200003); right.bind(200004)
    assert.deepEqual([...left.groups()], [200003])
    assert.deepEqual([...other.groups()], [200002])
    assert.deepEqual([...root.groups()].sort(), [200001, 200003, 200004])
    left.seal()
    assert.throws(() => commandScope(p.root, left.env), /已关闭/)
    const continuing = commandScope(p.root, right.env)
    continuing.bind(200005)
    assert.ok(root.groups().has(200005))
    continuing.finish()
    const uncertain = commandScope(p.root, right.env)
    uncertain.bind(200006)
    uncertain.finish(new Error('controlled cleanup failure'))
    uncertain.finish()
    assert.throws(() => uncertain.bind(200007), /已绑定或关闭/)
    assert.ok(root.groups().has(200006), '清理失败的组仍由外层持有，不提前摘除')
    assert.throws(() => commandScope(p.root, uncertain.env), /已关闭/)
    const wrong = JSON.parse(root.env.MYBILL_PROCESS_SCOPE)
    wrong.nonce = JSON.parse(other.env.MYBILL_PROCESS_SCOPE).nonce
    assert.throws(() => commandScope(p.root, { MYBILL_PROCESS_SCOPE: JSON.stringify(wrong) }), /不匹配/)
    const context = JSON.parse(other.env.MYBILL_PROCESS_SCOPE), target = p.write('unrelated.txt', 'PRESERVE')
    fs.symlinkSync(target, path.join(context.directory, '.closed-' + context.member))
    assert.throws(() => other.seal())
    assert.equal(fs.readFileSync(target, 'utf8'), 'PRESERVE')
  } finally {
    left.finish(); right.finish(); root.finish(); other.finish()
  }
  assert.throws(() => commandScope(p.root, root.env), /ENOENT/)
  const unsafe = fixture(t), outside = path.join(p.root, 'outside')
  fs.mkdirSync(outside)
  fs.mkdirSync(path.join(unsafe.root, '.local'))
  fs.symlinkSync(outside, path.join(unsafe.root, '.local/ios'))
  assert.throws(() => commandScope(unsafe.root, {}), /父目录不能经链接/)
  assert.deepEqual(fs.readdirSync(outside), [])
})

test('CI 预热宿主观察器保留主退出码，仅记录本轮树的实际 PGID 和 UID', {timeout:15000}, async t => {
  for(const managed of [false,true])await t.test(managed?'观察至管理完成':'启动即停止',async t=>{
  const p=fixture(t)
  const code=`
    const fs=require('node:fs'),path=require('node:path');
    (async()=>{
      const {commandScope}=await import(${JSON.stringify(new URL('../lib/ios-process-scope.mjs',import.meta.url).href)});
      const own=commandScope(process.cwd(),{});own.bind(process.pid);
      const foreign=commandScope(process.cwd(),{});foreign.bind(process.ppid);
      const directory=JSON.parse(foreign.env.MYBILL_PROCESS_SCOPE).directory;
      const header=path.join(directory,'scope.json'),value=JSON.parse(fs.readFileSync(header));
      value.owner=process.ppid;fs.writeFileSync(header,JSON.stringify(value));
      const base=path.join(process.cwd(),'.local/ios/tmp/ai-agent');
      const until=Date.now()+8000;
      let published=false, managedAt=0;
      const timer=setInterval(()=>{
        const file=fs.readdirSync(base).find(n=>n.startsWith('ios-host-processes-'));
        const text=file?fs.readFileSync(path.join(base,file),'utf8'):'';
        if(process.platform!=='darwin') {clearInterval(timer);process.exit(7)}
        if(text.includes('"process": {"pid": '+process.pid)&&!published) {
          const boot=path.join(base,'ios-debug-owned');fs.mkdirSync(boot);
          fs.writeFileSync(path.join(boot,'boot-readiness.json'),JSON.stringify({scope:'environment',status:'passed',afterBoot:${managed}?'close':undefined}));published=true;
          if(${managed}){managedAt=Date.now();fs.writeFileSync(path.join(boot,'boot-lifecycle.json'),JSON.stringify({status:'running',commands:[{pid:process.pid,startedAt:Date.now()}]}))}
        }
        if(${managed}&&managedAt>0){
          if(text.includes('"observationComplete": "boot-ready"')){clearInterval(timer);process.exit(9)}
          if(Date.now()-managedAt>750){fs.writeFileSync(path.join(base,'ios-debug-owned/boot-lifecycle.json'),JSON.stringify({status:'passed'}));managedAt=-1}
        }
        if(text.includes('"observationComplete": "boot-ready"')) {clearInterval(timer);process.exit(7)}
        else if(Date.now()>until){clearInterval(timer);process.exit(8)}
      },20);
    })();
  `
  const child=spawn('python3',[path.join(repository,'scripts/lib/ios-host-diagnostics.py'),'--',process.execPath,'-e',code],
    {cwd:p.root,detached:true,stdio:['ignore','pipe','pipe']})
  let stderr='';child.stderr.on('data',b=>stderr+=b);child.stdout.resume()
  const status=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)})
  assert.equal(status,7,stderr)
  const base=path.join(p.root,'.local/ios/tmp/ai-agent')
  const file=fs.readdirSync(base).find(n=>n.startsWith('ios-host-processes-'))
  const rows=fs.readFileSync(path.join(base,file),'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(rows.at(-1).commandExit,7)
  if(process.platform==='darwin') {
    assert.equal(rows[0].self.pid,child.pid)
    assert.equal(rows[0].self.uid,process.getuid())
    assert.equal(rows[0].self.ppid,process.pid)
    assert.equal(rows[0].self.pgid,child.pid)
    assert.ok(rows.some(r=>r.process?.ppid===child.pid&&r.process.uid===process.getuid()&&r.process.pgid>1))
    assert.ok(rows.every(r=>r.process?.pid!==child.pid),'外部父进程不能被登记冒充为本轮命令树')
    const stopped=rows.findIndex(r=>r.observationComplete==='boot-ready')
    assert.ok(stopped>0)
    assert.ok(rows.slice(stopped+1).every(r=>!r.process&&!r.load),'预检通过后不干扰后续测量')
  } else assert.match(rows[0].unavailable,/requires Darwin/)
  })
})

async function abortAndWait(controller, outcome, pid) {
  const started=performance.now(), budget=3500
  const expired=()=>Object.assign(new Error('取消后 3500 毫秒内未完成命令终态和进程退出'),{code:'TEST_CANCEL_DEADLINE'})
  const checkDeadline=()=>{if(performance.now()-started>=budget)throw expired()}
  let timer
  try {
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(expired()),budget)})
    controller.abort()
    const result=await Promise.race([outcome,deadline])
    // abort 的同步监听可能阻塞事件循环；迟到结果不能抢在定时回调前冒充按时完成。
    checkDeadline()
    assert.equal(result.status,'rejected','取消必须拒绝命令，不能接纳成功终态')
    while(isRunningProcess(pid)) {
      checkDeadline()
      await new Promise(resolve=>setTimeout(resolve,20))
    }
    checkDeadline()
    return result.error
  }finally{clearTimeout(timer)}
}

async function cancelReadyCommand(p,label,{cleanupGraceMs,ignoreAbort=false}={}) {
  const controller=new AbortController(),ready=path.join(p.root,label+'.pid')
  let ignored=0,pid
  if(ignoreAbort) {
    const subscribe=controller.signal.addEventListener
    controller.signal.addEventListener=function(type,...args) {
      if(type==='abort'){ignored++;return}
      return subscribe.call(this,type,...args)
    }
  }
  const outcome=runCommand(p.root,process.execPath,['-e',`require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setInterval(()=>{},1000)`],
    path.join(p.root,label+'.log'),10000,{signal:controller.signal,...(cleanupGraceMs===undefined?{}:{cleanupGraceMs})})
    .then(value=>({status:'fulfilled',value}),error=>({status:'rejected',error}))
  try {
    await waitForProcessState(()=>fs.existsSync(ready))
    pid=Number(fs.readFileSync(ready))
    if(ignoreAbort)assert.equal(ignored,1,'必须实际屏蔽 runCommand 的取消监听')
    return {error:await abortAndWait(controller,outcome,pid),controller}
  }finally{
    controller.abort()
    // 截止失败后先结束受控子进程，再等待命令收尾，避免又等到 10 秒执行超时。
    if(pid===undefined && fs.existsSync(ready))pid=Number(fs.readFileSync(ready))
    killOwnedGroup(pid)
    await outcome
  }
}

for(const shortened of [false,true])
  test('CI 取消监听失效必须被独立截止拒绝：'+(shortened?'短宽限':'正常取消'),async t=>{
    const p=fixture(t),started=performance.now()
    await assert.rejects(cancelReadyCommand(p,'ignored',{ignoreAbort:true,...(shortened?{cleanupGraceMs:100}:{})}),
      {code:'TEST_CANCEL_DEADLINE'})
    assert.ok(performance.now()-started<10000,'截止失败及受控进程收尾不能等到 10 秒执行超时')
  })

test('取消后的迟到超时回调不能覆盖先发生的取消，生产执行预算保持不变', async t => {
  const p=fixture(t),ready=path.join(p.root,'cancel-ready')
  const controller=new AbortController(),original=setTimeout
  let lateTimeout
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    if(ms===10000)lateTimeout=fn
    return original(fn,ms,...args)
  })
  const pending=runCommand(p.root,process.execPath,['-e',
    "process.on('SIGTERM',()=>{});require('node:fs').writeFileSync("+JSON.stringify(ready)+",'ready');setInterval(()=>{},1000)"],
    path.join(p.root,'cancel.log'),10000,{cleanupGraceMs:500,signal:controller.signal})
  const outcome=pending.then(()=>undefined,error=>error)
  await waitForProcessState(()=>fs.existsSync(ready))
  assert.equal(typeof lateTimeout,'function')
  controller.abort()
  lateTimeout() // Model an already queued callback, without shortening any execution timer.
  const error=await outcome,primary=error instanceof AggregateError?error.errors[0]:error
  assert.equal(primary.code,'IOS_CANCELLED')
})
