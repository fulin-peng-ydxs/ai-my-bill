import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { Socket } from 'node:net'
import os from 'node:os'

const owner = Number(process.env.MYBILL_LAUNCH_OWNER)
delete process.env.MYBILL_LAUNCH_OWNER
if (!Number.isSafeInteger(owner) || owner <= 1 || process.ppid !== owner || !process.connected) process.exit(1)
// process.ppid is a startup snapshot. A dedicated IPC channel tracks parent exit;
// the control/trace descriptors can remain open in another descendant.
const ownerLost = () => process.exit(1)
process.once('disconnect', ownerLost)
// Linux may lose the owner before Node's IPC listener is initialized. Read only
// this process's kernel parent, without ps or a task execution deadline.
const linux = os.type() === 'Linux'
const ownerPresent = () => {
  if (!linux) return true
  try { return Number(/^PPid:\s*(\d+)$/m.exec(fs.readFileSync('/proc/self/status', 'utf8'))?.[1]) === owner }
  catch { return false }
}
if (!ownerPresent()) ownerLost()
const ownerWatch = linux ? setInterval(() => { if (!ownerPresent()) ownerLost() }, 50) : undefined

// 换行是放行帧边界；不能等待父进程关闭双工流才启动，半帧/无帧 EOF 均拒绝。
const trace=(stage,details={})=>fs.writeSync(4,JSON.stringify({stage,pid:process.pid,uid:process.getuid(),euid:process.geteuid(),...details})+'\n')
trace('waiting')
const control = new Socket({ fd: 3, readable: true, writable: false })
let message = ''
try {
  for await (const data of control) {
    message += data.toString()
    trace('frame',{bytes:message.length})
    if (message.length > 16 || message.includes('\n')) break
  }
  if (!process.connected || !ownerPresent()) ownerLost()
  if (message !== 'GO\n') process.exitCode = 1
  else {
    clearInterval(ownerWatch)
    process.removeListener('disconnect', ownerLost)
    process.disconnect()
    trace('starting')
    const [program, ...args] = process.argv.slice(2)
    const child = spawn(program, args, { stdio: 'inherit', detached: false })
    trace('started',{toolPid:child.pid})
    child.once('error', (error) => { console.error(error.message); process.exitCode = 1 })
    child.once('exit', (code, signal) => { trace('exited',{code,signal});process.exitCode = signal ? 1 : code ?? 1 })
  }
} finally {
  clearInterval(ownerWatch)
  process.removeListener('disconnect', ownerLost)
  if (process.connected) process.disconnect()
}
