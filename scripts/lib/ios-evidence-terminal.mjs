import fs from 'node:fs'
import path from 'node:path'
import { errorMessage } from './ios-errors.mjs'

/** Both live originals and copied provenance use exactly the same command terminal contract. */
export function assertTerminalRecord(invocation, measured, result, mode, { requireCleanup = false } = {}) {
  if (invocation.scope !== 'invocation' || invocation.mode !== mode || invocation.status !== 'passed' ||
    invocation.cancelled || invocation.startedAt > measured.startedAt || invocation.finishedAt < result.completedAt ||
    !Number.isSafeInteger(invocation.finishedAt) || !Number.isSafeInteger(invocation.startedAt) ||
    invocation.startedAt <= 0 || invocation.finishedAt < invocation.startedAt || invocation.finishedAt > Date.now() ||
    !Number.isSafeInteger(measured.startedAt) || measured.startedAt <= 0 ||
    !Number.isSafeInteger(result.completedAt) || result.completedAt < measured.startedAt ||
    !Number.isSafeInteger(invocation.ownerPid) || invocation.ownerPid <= 1 ||
    measured.ownerPid !== undefined && measured.ownerPid !== invocation.ownerPid ||
    requireCleanup && (invocation.cleanupCompleted !== true ||
      invocation.cleanupErrors !== undefined && (!Array.isArray(invocation.cleanupErrors) || invocation.cleanupErrors.length > 0)))
    throw new Error('局部命令未完成、取消、失败或归属不符。')
  return invocation
}

/** Run every cleanup, retaining the main failure and all cleanup failures; publish only after this returns. */
export function completeInvocation(invocation, actions, { cancelled = false, now = Date.now } = {}) {
  const errors = []
  for (const action of actions) {
    try {
      action({ failed: errors.length > 0 || cancelled || invocation?.status !== 'passed' })
    }
    catch (error) {
      errors.push(errorMessage(error))
    }
  }
  return {
    ...invocation, status: errors.length || cancelled ? 'failed' : invocation?.status,
    cancelled: cancelled || invocation?.cancelled || false, cleanupCompleted: errors.length === 0,
    ...(errors.length ? { cleanupErrors: errors } : {}), finishedAt: now()
  }
}

/** Shared, read-only command terminal check; registration supplies the original link. */
export function assertEvidenceTerminal(root, measured, result, mode = 'debug run', options) {
  const read = file => {
    if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 1024 * 1024)
      throw new Error('局部命令登记必须为有界受管普通文件。')
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  if (!/^\.local\/ios\/tmp\/ai-agent\/ios-invocation-[A-Za-z0-9]+\/result.json$/.test(measured.invocation ?? ''))
    throw new Error('局部缺少受管命令终态。')
  const invocation = read(path.join(root, measured.invocation))
  assertTerminalRecord(invocation, measured, result, mode, options)
  const lock = path.join(root, '.local/ios/tmp/ai-agent/ios-command.lock/owner.json')
  if (fs.existsSync(lock)) {
    const owner = read(lock), startedAt = Date.parse(owner.startedAt)
    // A later command may legitimately reuse an OS PID; unknown old lock timestamps stay conservative.
    if (owner.pid === invocation.ownerPid && (!Number.isFinite(startedAt) || startedAt <= invocation.finishedAt))
      throw new Error('局部命令尚未完成收尾。')
  }
  return invocation
}
