import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash, sign, verify, createPublicKey, randomUUID } from 'node:crypto'
import { verifyDevelopmentBuild, verifyReleaseArchive } from './ios-release.mjs'
import { writeJson } from './ios-verification.mjs'
import { runCommand } from './ios-processes.mjs'
import { referencedMarkdown } from './ios-markdown-inputs.mjs'
import { recordInstalledApplication } from './ios-renewal-cleanup.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const git = (root, ...args) => execFileSync('git', args, {
  cwd: root, encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'pipe']
}).trim()
const sha = value => /^[a-f0-9]{40}$/.test(value ?? '')
const digest = value => /^[a-f0-9]{64}$/.test(value ?? '')
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value

/** Production inputs are read from Git objects on both Mac and trusted CI. No PR code is executed.
 * Test/build-tool changes do not invalidate human feedback; unknown App files remain conservative.
 */
function productionFile(file, documentation = new Set()) {
  if (!file.startsWith('app/') && file !== 'config/ios-release.json') return false
  // Public files and the native App target are shipping inputs even when their names
  // contain .test/.spec or README. Test-name exemptions belong to source/test locations.
  if (file.startsWith('app/ios/App/App/public/')) return false // generated from app/public and dist
  if (file.startsWith('app/public/') || file.startsWith('app/ios/App/App/')) return true
  if (/\.md$/i.test(file)) return documentation.has(file)
  if (/\.(?:spec\.[^/]+|test\.[^/]+)$/.test(file) || /\/(?:__tests__|NativeTests|UITests|CapacityTests|native-tests|test-support|node_modules|dist|CapApp-SPM|xcuserdata)\//.test(file)) return false
  if (/\/xcschemes\/(?:Capacity|DictionaryTouch)\.xcscheme$/.test(file)) return false
  if (/^app\/(?:vitest|tsconfig\.tools|tsconfig\.test)/.test(file)) return false
  return true
}

const objectRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Only exact, directly declared developer scopes with a consistent lock graph can be omitted.
 * Global, shared, nested or unknown overrides remain production inputs.
 */
function productionOverrides(manifest, lock) {
  if (!objectRecord(manifest.overrides) || !objectRecord(lock?.packages) || ![2, 3].includes(lock.lockfileVersion))
    return manifest.overrides
  const root = lock.packages[''], entries = Object.entries(lock.packages)
  const retained = Object.entries(manifest.overrides).filter(([scope, rule]) => {
    if (!/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/.test(scope) ||
        typeof manifest.devDependencies?.[scope] !== 'string' ||
        manifest.dependencies?.[scope] !== undefined || manifest.optionalDependencies?.[scope] !== undefined ||
        root?.devDependencies?.[scope] !== manifest.devDependencies[scope] ||
        root?.dependencies?.[scope] !== undefined || root?.optionalDependencies?.[scope] !== undefined ||
        !objectRecord(rule) || !Object.keys(rule).length ||
        Object.values(rule).some(value => typeof value !== 'string' || !value.trim())) return true
    const parents = entries.filter(([location]) => location === `node_modules/${scope}` || location.endsWith(`/node_modules/${scope}`))
    if (!parents.length || parents.some(([, entry]) => entry?.dev !== true || entry.link === true)) return true
    return entries.some(([, entry]) => entry?.dev !== true && (entry?.name === scope ||
      ['dependencies', 'optionalDependencies', 'peerDependencies'].some(field =>
        Object.entries(entry?.[field] ?? {}).some(([name, version]) => name === scope ||
          (typeof version === 'string' && (version === `npm:${scope}` || version.startsWith(`npm:${scope}@`)))))))
  })
  return retained.length ? Object.fromEntries(retained) : undefined
}

function productionJson(file, text, context) {
  const value = JSON.parse(text)
  if (file === 'app/package.json') {
    const { name, version, dependencies, optionalDependencies, browserslist } = value
    const overrides = context ? productionOverrides(value, context()) : value.overrides
    return { name, version, dependencies, optionalDependencies, overrides, browserslist,
      scripts: Object.fromEntries(Object.entries(value.scripts ?? {}).filter(([name]) => ['prebuild', 'build', 'postbuild', 'native:sync', 'ios:build'].includes(name))) }
  }
  if (file === 'app/package-lock.json') {
    if (!value.packages || value.lockfileVersion < 2) throw new Error('无法区分运行依赖，拒绝忽略锁文件。')
    return { lockfileVersion: value.lockfileVersion, packages: Object.fromEntries(Object.entries(value.packages)
      .filter(([, entry]) => !entry.dev).map(([name, entry]) => [name, name === '' ? productionJson('app/package.json', JSON.stringify(entry), context) : entry])) }
  }
  return value
}

/** Modes participate too: symlinks/submodules and unparseable production manifests are rejected. */
export function productionIdentity(root, revision = 'HEAD') {
  const commit = git(root, 'rev-parse', revision + '^{commit}')
  if (!sha(commit)) throw new Error('生产源码身份无效。')
  const entries = git(root, 'ls-tree', '-r', '-z', commit).split('\0').filter(Boolean).map(row => {
    const match = /^(\d+) blob ([a-f0-9]{40})\t(.+)$/.exec(row)
    const file = row.slice(row.indexOf('\t') + 1)
    if (productionFile(file) && (!match || !['100644', '100755'].includes(match[1])))
      throw new Error('生产输入含链接或非普通文件。')
    return { file, mode: match?.[1], object: match?.[2] }
  })
  const documentation = referencedMarkdown(root, entries, productionFile)
  // Read the lock from the same immutable revision, never from the working tree.
  let lock
  const lockContext = () => {
    if (lock === undefined) {
      const entry = entries.find(entry => entry.file === 'app/package-lock.json')
      lock = entry ? JSON.parse(git(root, 'show', commit + ':app/package-lock.json')) : null
    }
    return lock
  }
  const rows = entries.flatMap(({ file, mode, object }) => {
    if (!productionFile(file, documentation)) return []
    if (!['100644', '100755'].includes(mode)) throw new Error('生产输入含链接或非普通文件。')
    let content = object
    if (['app/package.json', 'app/package-lock.json'].includes(file))
      content = hash(JSON.stringify(ordered(productionJson(file, git(root, 'show', commit + ':' + file), lockContext))))
    return [[file, mode, content]]
  })
  return { commit, input: hash(JSON.stringify(rows)) }
}

export function manualRequirement(root, base, head = 'HEAD') {
  const mergeBase = git(root, 'merge-base', base, head)
  const before = productionIdentity(root, mergeBase), current = productionIdentity(root, head)
  return { required: before.input !== current.input, ...current }
}

/** The signed record attests actual human feedback, not an automated claim of business success. */
export function verifyManualAcceptance(record, { input, signers, now = Date.now() }) {
  const p = record?.payload, key = p && signers[p.keyId]
  if (!key || !verify(null, Buffer.from(JSON.stringify(p)), createPublicKey(key), Buffer.from(record.signature ?? '', 'base64')))
    throw new Error('人工真机验收记录缺失或签名无效。')
  if (p.schema !== 1 || p.result !== 'passed' || p.productionInput !== input || !sha(p.source) ||
      !digest(p.artifactHash) || !digest(p.feedbackHash) || !digest(p.installationHash) ||
      !/^\d+\.\d+\.\d+$/.test(p.version ?? '') || !/^[1-9]\d*$/.test(p.build ?? '') ||
      !/^iPhone/.test(p.model ?? '') || !/^\d+\.\d+(?:\.\d+)?$/.test(p.os ?? '') || Number(p.os.split('.')[0]) < 27 ||
      !Array.isArray(p.scope) || !p.scope.length || p.scope.length > 40 || p.scope.some(s => typeof s !== 'string' || !s.trim() || s.length > 200) ||
      !Number.isSafeInteger(p.acceptedAt) || !Number.isSafeInteger(p.installedAt) || p.installedAt > p.acceptedAt ||
      p.installedAt <= 0 || p.acceptedAt > now || !digest(p.deviceHash))
    throw new Error('人工真机验收未通过、生产输入已变或记录不完整。')
  return p
}

const recordsDirectory = root => path.join(root, '.local/ios/acceptance')
const read = file => {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 1024 * 1024)
    throw new Error('验收记录必须是受管普通文件。')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** Preserve append order in one atomic ledger. A newer failure/pending/cancellation blocks old success. */
export function readManualAcceptance(root, requirement, signers) {
  if (!requirement.required) return undefined
  if (fs.existsSync(path.join(recordsDirectory(root), 'write.lock')))
    throw new Error('人工验收登记未完成，不能沿用旧成功。')
  const file = path.join(recordsDirectory(root), 'index.json')
  const rows = fs.existsSync(file) ? read(file) : []
  if (!Array.isArray(rows) || rows.length > 10000) throw new Error('人工验收索引无效。')
  const relevant = rows.filter(row => row.input === requirement.input)
  const latest = relevant.at(-1)
  if (!latest || !/^[a-f0-9-]{36}\.json$/.test(latest.file)) throw new Error('当前 App 生产改动尚无人工真机验收通过结论。')
  const record = read(path.join(recordsDirectory(root), latest.file))
  verifyManualAcceptance(record, { input: requirement.input, signers })
  git(root, 'merge-base', '--is-ancestor', record.payload.source, requirement.commit)
  if (productionIdentity(root, record.payload.source).input !== requirement.input) throw new Error('验收源码与当前生产内容不符。')
  const archive = verifyReleaseArchive(path.resolve(root, latest.candidate))
  if (archive.artifactHash !== record.payload.artifactHash) throw new Error('人工验收原安装包已丢失或变化。')
  return record
}

/** Called only after the operator has received explicit user feedback. Feedback text stays local. */
export function recordManualAcceptance(root, directory, feedback, installation, signer, privateKey) {
  directory = path.resolve(directory)
  const manifest = verifyReleaseArchive(directory), candidate = read(path.join(directory, 'candidate.json'))
  if (!['passed', 'failed', 'pending', 'cancelled'].includes(feedback.result) ||
      (feedback.result === 'passed' ? feedback.opened !== true : typeof feedback.opened !== 'boolean') ||
      typeof feedback.statement !== 'string' || !feedback.statement.trim() || !Array.isArray(feedback.scope) ||
      !feedback.scope.length || feedback.scope.some(x => typeof x !== 'string' || !x.trim() || x.length > 200))
    throw new Error('需要用户明确反馈、实际打开确认和验收范围，不能默认通过。')
  if (installation.status !== 'launched' || installation.artifactHash !== manifest.artifactHash ||
      installation.source !== manifest.source.commit || installation.deviceHash !== hash(candidate.deviceId) ||
      !Number.isSafeInteger(installation.completedAt) || installation.completedAt > Date.now() ||
      Date.parse(manifest.profileExpiresAt) <= Date.now()) throw new Error('缺少对应候选的有效安装启动记录。')
  const payload = { schema: 1, keyId: signer.keyId, result: feedback.result,
    productionInput: productionIdentity(root, manifest.source.commit).input, source: manifest.source.commit,
    artifactHash: manifest.artifactHash, version: manifest.version, build: String(manifest.build),
    model: feedback.model, os: feedback.os, scope: feedback.scope, feedbackHash: hash(feedback.statement),
    installationHash: hash(JSON.stringify(installation)), deviceHash: installation.deviceHash,
    installedAt: installation.completedAt, acceptedAt: Date.now() }
  const envelope = { payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64') }
  // Validate all fields, including negative records; only their result may be non-passing.
  const positive = { ...payload, result: 'passed' }
  verifyManualAcceptance({ payload: positive, signature: sign(null, Buffer.from(JSON.stringify(positive)), privateKey).toString('base64') },
    { input: payload.productionInput, signers: { [signer.keyId]: signer.publicKey } })
  const base = recordsDirectory(root)
  fs.mkdirSync(base, { recursive: true, mode: 0o700 })
  if (fs.realpathSync(base) !== base) throw new Error('验收目录不能是链接。')
  const lock = path.join(base, 'write.lock')
  fs.mkdirSync(lock) // A stale writer requires investigation; never overwrite another writer.
  let committed = false
  try {
    const file = randomUUID() + '.json', index = path.join(base, 'index.json')
    const rows = fs.existsSync(index) ? read(index) : []
    if (!Array.isArray(rows) || rows.length >= 10000) throw new Error('人工验收索引无效或超限。')
    fs.writeFileSync(path.join(base, file), JSON.stringify(envelope), { flag: 'wx', mode: 0o600 })
    // Private feedback is not part of the publishable record.
    fs.writeFileSync(path.join(base, file + '.feedback'), feedback.statement, { flag: 'wx', mode: 0o600 })
    writeJson(index, [...rows, { input: payload.productionInput, file, candidate: path.relative(root, directory) }])
    committed = true
    return envelope
  } finally { if (committed) fs.rmdirSync(lock) }
}

/** Real install/launch is explicit, bounded and never uninstalls or replaces the user's database. */
export async function installReviewCandidate(root, directory, signer, privateKey, command = runCommand) {
  return installSignedApp(root, directory, signer, privateKey, command, false)
}

/** 仅登记设备实际使用的开发包，既不创建验收尝试，也不覆盖已有的人工结论。 */
export async function installDevelopmentBuild(root, directory, signer, privateKey, command = runCommand) {
  return installSignedApp(root, directory, signer, privateKey, command, true)
}

function beginReview(root, directory, base, manifest, signer, privateKey) {
  // This is a machine pending state, never invented human feedback. A new install attempt
  // must block an older success even if the process is killed before producing an installation receipt.
  const index = path.join(base, 'index.json'), lock = path.join(base, 'write.lock')
  fs.mkdirSync(lock)
  let committed = false
  try {
    const rows = fs.existsSync(index) ? read(index) : []
    if (!Array.isArray(rows) || rows.length >= 10000) throw new Error('人工验收索引无效或超限。')
    const input = productionIdentity(root, manifest.source.commit).input
    const payload = { schema: 1, keyId: signer.keyId, kind: 'installation-attempt', result: 'pending',
      productionInput: input, source: manifest.source.commit, artifactHash: manifest.artifactHash, startedAt: Date.now() }
    const file = randomUUID() + '.json'
    fs.writeFileSync(path.join(base, file), JSON.stringify({ payload,
      signature: sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64') }), { flag: 'wx', mode: 0o600 })
    writeJson(index, [...rows, { input, file, candidate: path.relative(root, directory) }])
    committed = true
  } finally { if (committed) fs.rmdirSync(lock) }
}

async function installSignedApp(root, directory, signer, privateKey, command, development) {
  if (process.platform !== 'darwin') throw new Error('真机安装需要可信 Mac。')
  const verifyBuild = development ? verifyDevelopmentBuild : verifyReleaseArchive
  const manifest = verifyBuild(directory), candidate = read(path.join(directory, 'candidate.json'))
  if (Date.parse(manifest.profileExpiresAt) <= Date.now() || !/^[a-fA-F0-9-]{20,64}$/.test(candidate.deviceId ?? ''))
    throw new Error('签名已过期或目标设备无效。')
  const base = development ? path.join(root, '.local/ios/maintenance') : recordsDirectory(root)
  fs.mkdirSync(base, { recursive: true, mode: 0o700 })
  if (fs.realpathSync(base) !== base) throw new Error('安装记录目录不能为链接。')
  const run = fs.mkdtempSync(path.join(base, development ? 'dev-install-' : 'install-'))
  // 安装成功但启动失败时，设备可能已经换包。保留原登记和本次制品直到核实。
  const pending = path.join(base, path.basename(run) + '.json')
  const build = path.relative(root, directory)
  if (development) writeJson(pending, { build })
  else beginReview(root, directory, base, manifest, signer, privateKey)
  const startedAt = Date.now(), until = startedAt + 180000
  for (const [name, args] of [
    ['install', ['device', 'install', 'app', '--device', candidate.deviceId, path.join(directory, 'App.app')]],
    ['launch', ['device', 'process', 'launch', '--device', candidate.deviceId, '--terminate-existing', candidate.appId]]
  ]) {
    const file = path.join(run, name + '.json')
    await command(root, 'xcrun', ['devicectl', '--json-output', file, ...args], path.join(run, name + '.log'), Math.max(1, until - Date.now()))
    if (read(file).info?.outcome !== 'success') throw new Error('真机安装或启动没有成功回执。')
  }
  // The package must still be the exact installed package after asynchronous native operations.
  if (verifyBuild(directory).artifactHash !== manifest.artifactHash) throw new Error('安装期间候选变化。')
  const payload = { status: development ? 'development-launched' : 'launched', artifactHash: manifest.artifactHash, source: manifest.source.commit,
    deviceHash: hash(candidate.deviceId), startedAt, completedAt: Date.now() }
  const installation = { payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64'), keyId: signer.keyId }
  const file = path.join(run, 'installation.json')
  fs.writeFileSync(file, JSON.stringify(installation), { flag: 'wx', mode: 0o600 })
  recordInstalledApplication(root, { ...(development ? { kind: 'worktree', build } : { kind: 'candidate' }), deviceId: candidate.deviceId, appId: candidate.appId,
    artifactHash: manifest.artifactHash, startedAt, confirmedAt: payload.completedAt,
    proof: { file: path.relative(root, file), sha256: hash(fs.readFileSync(file)), publicKey: signer.publicKey } })
  if (development) fs.unlinkSync(pending)
  return file
}

export function readInstallation(file, signers) {
  const record = read(file), key = signers[record.keyId]
  if (!key || !verify(null, Buffer.from(JSON.stringify(record.payload)), createPublicKey(key), Buffer.from(record.signature ?? '', 'base64')))
    throw new Error('真机安装回执签名无效。')
  return record.payload
}
