import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { verifyReleaseArchive } from '../lib/ios-release.mjs'
import { buildRelease } from '../lib/ios-release-build.mjs'
import { fixtureGit, releaseEnvironmentFixture } from './fixtures/ios-release.mjs'

for (const scenario of [
  { name: '命令行工具默认目录自动选择完整 Xcode', selected: '/Library/Developer/CommandLineTools', expected: '/Applications/Xcode.app/Contents/Developer' },
  { name: '空显式目录按未设置处理', developerDir: '', selected: '/Library/Developer/CommandLineTools', expected: '/Applications/Xcode.app/Contents/Developer' },
  { name: '显式自定义 Xcode 优先', developerDir: '/controlled/Custom Xcode.app/Contents/Developer', expected: '/controlled/Custom Xcode.app/Contents/Developer' },
  { name: '已有完整 Xcode 选择保持', selected: '/controlled/Selected Xcode.app/Contents/Developer' }
]) {
  test(`release 环境：${scenario.name}，预检与实际阶段一致且不污染进程环境`, async t => {
    const p = releaseEnvironmentFixture(t, scenario)
    const directory = await buildRelease(p.root, { team: 'EXAMPLE123', device: '00008120-0000000000000000', signing: 'personal' }, p)
    assert.equal(verifyReleaseArchive(directory).stage, 'candidate')
    assert.deepEqual(p.commands.map(call => call.program), ['npm', 'xcodebuild', process.execPath, process.execPath])
    for (const call of [...p.reads.filter(call => ['xcodebuild', 'xcrun'].includes(call.program)), ...p.commands])
      assert.equal(call.developerDir, scenario.expected, `${call.program} 使用与预检相同的环境`)
    assert.equal(p.reads.some(call => call.program === 'xcode-select'), !scenario.developerDir)
    assert.equal(process.env.DEVELOPER_DIR, scenario.developerDir)
  })
}

for (const scenario of [
  { name: '自动选择后归档失败', selected: '/Library/Developer/CommandLineTools', failArchive: true, expected: /controlled archive failure/, count: 2 },
  { name: '缺少完整 Xcode 时预检失败', selected: '/Library/Developer/CommandLineTools', applicationExists: false, expected: /requires Xcode/, count: 0 }
]) {
  test(`release 环境：${scenario.name}保留失败且不污染进程环境`, async t => {
    const p = releaseEnvironmentFixture(t, scenario)
    await assert.rejects(buildRelease(p.root, { team: 'EXAMPLE123', device: '00008120-0000000000000000', signing: 'personal' }, p), error => {
      assert.match(error.cause.message, scenario.expected)
      return true
    })
    assert.equal(p.commands.length, scenario.count)
    assert.equal(process.env.DEVELOPER_DIR, undefined)
    const base = path.join(p.root, '.local/ios/candidates', fixtureGit(p.root, 'rev-parse', 'HEAD'), '0.2.0-4-personal')
    const [name] = fs.readdirSync(base)
    assert.ok(name.startsWith('.pending-'))
    assert.equal(JSON.parse(fs.readFileSync(path.join(base, name, 'failed.json'), 'utf8')).status, 'failed')
  })
}
