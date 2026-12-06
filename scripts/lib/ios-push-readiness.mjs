import { createExecutionDeadline } from './ios-execution-policy.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, sign, verify, randomUUID } from 'node:crypto'
import { release } from 'node:os'

const hash = value => createHash('sha256').update(value).digest('hex')
const host = () => [process.version, process.platform, process.arch, release(), process.env.DEVELOPER_DIR ?? ''].join('/')
const localPath = file => typeof file === 'string' ? path.resolve(file) : file instanceof URL ? file.pathname : undefined
const generated = name => /^ios-ci-gate-/.test(name)
// Discovery watches authoritative producers, not unrelated diagnostics/GC directories.
const directoryNames = (root, file, rows) => rows.map(item => typeof item === 'string' ? item : item.name)
  .filter(name => !generated(name) && (file !== path.join(root, '.local/ios/tmp/ai-agent') ||
    /^(?:ios-(?:debug-|check-|full-|command-|ci-local-index$|verification-state\.json$|command\.lock$))/.test(name)))
  .sort()


/** Capture exactly the bytes and directory membership consulted by the synchronous deep verifier.
 * The manifest is a signed acceleration record, never a replacement measurement or failure ledger.
 */
export function captureReadiness(root, check) {
  const deadline = createExecutionDeadline()
  const original = Object.fromEntries(['readFileSync', 'openSync', 'closeSync', 'existsSync', 'readdirSync', 'writeFileSync', 'mkdirSync', 'statSync', 'lstatSync', 'realpathSync'].map(key => [key, fs[key]]))
  const descriptorHash = (fd, size) => {
    const digest = createHash('sha256'), buffer = Buffer.alloc(65536)
    for (let position=0; position<size;) {
      const count = fs.readSync(fd,buffer,0,Math.min(buffer.length,size-position),position)
      if (!count) throw new Error('深度核验期间文件变短。')
      digest.update(buffer.subarray(0,count)); position += count
    }
    return digest.digest('hex')
  }
  const reads = new Map(), descriptors = new Map(), created = new Set()
  let wholeFileRead = 0
  const excluded = file => {
    if (!file?.startsWith(root + path.sep) || file.includes('/.git/') ||
        /\/\.local\/ios\/maintenance\/artifacts\.json$/.test(file)) return true
    // Maintenance can publish thousands of short-lived files during reconciliation.
    // Membership depends on this path's ancestors, never on the number of writes.
    for (let parent = file; parent.startsWith(root + path.sep); parent = path.dirname(parent))
      if (created.has(parent)) return true
    return false
  }
  const record = (kind, file, value) => {
    deadline.remaining()
    if (!excluded(file)) {
      const key = kind + '\0' + file, old = reads.get(key)
      if (old && old.value !== value) throw new Error('深度核验期间输入发生变化，拒绝签发推送快验。')
      reads.set(key, { kind, file: path.relative(root, file), value })
    }
  }
  const missing = (file, error) => {
    if (['ENOENT','ENOTDIR'].includes(error?.code)) record('exists', localPath(file), false)
    throw error
  }
  const metadata = stat => JSON.stringify(['uid','gid','mode','dev','ino'].map(key => String(stat[key])))
  const directoryValue = (file, rows) => hash(JSON.stringify(directoryNames(root, file, rows)))
  try {
    for (const [method, kind] of [['statSync','stat'],['lstatSync','lstat']]) fs[method] = function(file, options) {
      let value
      try { value = original[method].call(fs, file, options) } catch(error) { return missing(file,error) }
      if (value) record(kind, localPath(file), metadata(value))
      else record('exists',localPath(file),false)
      return value
    }
    fs.realpathSync = function(file, options) {
      let value
      try { value = original.realpathSync.call(fs, file, options) } catch(error) { return missing(file,error) }
      record('realpath', localPath(file), String(value))
      return value
    }
    fs.realpathSync.native = function(file, options) {
      let value
      try { value = original.realpathSync.native.call(fs, file, options) } catch(error) { return missing(file,error) }
      record('realpath', localPath(file), String(value))
      return value
    }
    fs.readFileSync = function (file, options) {
      let bytes
      wholeFileRead++
      try { bytes = original.readFileSync.call(fs, file, options) }
      catch(error) { return missing(file,error) }
      finally { wholeFileRead-- }
      // Bind the bytes consumed by the verifier, not a second read after a concurrent replacement.
      if (typeof file !== 'number') record('file', localPath(file), hash(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)))
      return bytes
    }
    fs.openSync = function (file, flags, mode) {
      const resolved = localPath(file)
      let fd
      try { fd = original.openSync.call(fs, file, flags, mode) } catch(error) { return missing(file,error) }
      if (flags === 'r' || flags === fs.constants.O_RDONLY) {
        descriptors.set(fd, resolved)
        if (!excluded(resolved)) {
          const stat = fs.fstatSync(fd)
          record('stat',resolved,metadata(stat))
          if (stat.isFile() && !wholeFileRead) record('file',resolved,descriptorHash(fd,stat.size))
          else if (stat.isDirectory()) record('directory',resolved,directoryValue(resolved,original.readdirSync.call(fs,resolved)))
        }
      }
      return fd
    }
    fs.closeSync = function (fd) { descriptors.delete(fd); return original.closeSync.call(fs, fd) }
    fs.existsSync = function (file) {
      const found = original.existsSync.call(fs, file)
      record('exists', localPath(file), found)
      return found
    }
    fs.readdirSync = function (file, options) {
      let rows
      try { rows = original.readdirSync.call(fs, file, options) } catch(error) { return missing(file,error) }
      record('directory', localPath(file), directoryValue(localPath(file),rows))
      return rows
    }
    fs.mkdirSync = function (file, options) {
      const resolved = localPath(file)
      if (!original.existsSync.call(fs, file)) created.add(resolved)
      return original.mkdirSync.call(fs, file, options)
    }
    fs.writeFileSync = function (file, ...args) {
      if (typeof file !== 'number' && !original.existsSync.call(fs, file)) created.add(localPath(file))
      return original.writeFileSync.call(fs, file, ...args)
    }
    const result = check()
    if (result?.then) throw new Error('推送准备只支持同步深度核验。')
    const manifest = [...reads.values()].filter(row => !excluded(path.join(root, row.file)))
    // Final verification uses real filesystem reads, not another capture/hash of the same bytes.
    Object.assign(fs, original)
    assertReadinessManifest(root, manifest)
    return { result, manifest }
  } finally { Object.assign(fs, original) }
}

export function assertReadinessManifest(root, manifest) {
  if (!Array.isArray(manifest) || !manifest.length || manifest.length > 100000) throw new Error('推送快验清单无效。')
  const deadline = createExecutionDeadline()
  for (const row of manifest) {
    deadline.remaining()
    const file = path.resolve(root, row.file)
    if (!file.startsWith(root + path.sep) || row.file.includes('..') || !['file', 'exists', 'directory', 'stat', 'lstat', 'realpath'].includes(row.kind)) throw new Error('推送快验路径无效。')
    const exists = fs.existsSync(file)
    if (row.kind === 'exists') {
      if (exists !== row.value) throw new Error('推送准备后新增或丢失输入：' + row.file)
      continue
    }
    if (['stat','lstat','realpath'].includes(row.kind)) {
      if (!exists) throw new Error('推送准备后归属材料缺失：' + row.file)
      const actual = row.kind === 'realpath' ? String(fs.realpathSync(file)) :
        JSON.stringify(['uid','gid','mode','dev','ino'].map(key => String(fs[row.kind+'Sync'](file)[key])))
      if (actual !== row.value) throw new Error('推送准备后归属或路径变化：' + row.file)
      continue
    }
    if (!exists || fs.realpathSync(file) !== file) throw new Error('推送准备后输入缺失或改为链接：' + row.file)
    if (row.kind === 'file' ? !fs.lstatSync(file).isFile() : !fs.lstatSync(file).isDirectory()) throw new Error('推送快验输入类型变化：' + row.file)
    const actual = row.kind === 'file' ? hash(fs.readFileSync(file)) :
      hash(JSON.stringify(directoryNames(root,file,fs.readdirSync(file))))
    if (actual !== row.value) throw new Error('推送准备后证据、失败登记或输入已变化：' + row.file)
  }
}

export function writeReadiness(file, identity, manifest, privateKey, {validUntil = Date.now() + 7 * 86400000, gate} = {}) {
  if (!Number.isSafeInteger(validUntil) || validUntil <= Date.now() || validUntil > Date.now() + 7 * 86400000) throw new Error('推送准备的签发期限无效。')
  const payload = { schema: 1, identity, host: host(), issuedAt: Date.now(), validUntil, manifest, ...(gate ? {gate} : {}) }
  const value = { payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64') }
  const temporary = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 })
  fs.renameSync(temporary, file)
}

/** No tests, AST traversal or historical report reconciliation takes place on the Git connection. */
export function verifyReadiness(root, file, identity, publicKey) {
  if (!fs.existsSync(file) || fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 32 * 1024 * 1024)
    throw new Error('缺少推送准备；先运行 npm run push:local，在建立 Git 连接前完成深度核验。')
  const { payload, signature } = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!verify(null, Buffer.from(JSON.stringify(payload)), publicKey, Buffer.from(signature ?? '', 'base64')) ||
      payload.schema !== 1 || !Number.isSafeInteger(payload.validUntil) || payload.validUntil <= Date.now() || payload.validUntil > payload.issuedAt + 7 * 86400000 || !Number.isSafeInteger(payload.issuedAt) || payload.issuedAt > Date.now() || Date.now() - payload.issuedAt >= 7 * 86400000 || payload.host !== host() || JSON.stringify(payload.identity) !== JSON.stringify(identity))
    throw new Error('推送准备的签名、源码、基线、仓库或环境已失效。')
  assertReadinessManifest(root, payload.manifest)
  return payload
}
