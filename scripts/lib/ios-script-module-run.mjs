import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { moduleTestFiles } from './ios-tool-modules.mjs'
import { assertScriptReport } from './ios-test-reports.mjs'

const [name, directory, ...extra] = process.argv.slice(2), root = process.cwd()
if (!name || !directory || extra.length || fs.realpathSync(directory) !== directory) throw new Error('工具模块需要名称和真实报告目录。')
const r = JSON.parse(fs.readFileSync(path.join(root, 'config/ios-ci.json'), 'utf8'))
const files = moduleTestFiles(root, r, name), args = ['--test', '--test-reporter=tap', ...files]
const env = { ...process.env }; delete env.NODE_TEST_CONTEXT
const startedAt = Date.now(), child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = '', size = 0, failure
for (const [stream, output, capture] of [[child.stdout, process.stdout, true], [child.stderr, process.stderr, false]]) {
  stream.setEncoding('utf8')
  stream.on('data', text => {
    size += Buffer.byteLength(text)
    if (size > 16 * 1024 * 1024) { failure ??= new Error('工具模块输出超过上限。'); child.kill('SIGTERM'); return }
    output.write(text); if (capture) log += text
  })
}
child.once('error', error => { failure ??= error })
const exit = await new Promise(resolve => child.once('close', resolve))
fs.writeFileSync(path.join(directory, 'tools.tap'), log, { flag: 'wx', mode: 0o600 })
if (failure || exit !== 0) throw failure ?? new Error('工具模块执行未通过：' + exit)
assertScriptReport(root, log, process.platform)
fs.writeFileSync(path.join(directory, 'module.json'), JSON.stringify({ schema: 1, module: name, files,
  args: child.spawnargs.slice(1), platform: process.platform, exit, startedAt, completedAt: Date.now(),
  logHash: createHash('sha256').update(log).digest('hex') }), { flag: 'wx', mode: 0o600 })
