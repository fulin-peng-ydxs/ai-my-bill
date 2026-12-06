import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { inputHash } from './ios-verification.mjs'
import { measurementInputs } from './ios-evidence-inputs.mjs'
import { swiftSelectionInput, swiftTestMethods } from './ios-swift-selection.mjs'

export const touchStageNames = ['prepared', 'touch', 'touch-paging', 'touch-entry', 'touch-personal',
  'touch-lifecycle', 'touch-query', 'touch-report', 'touch-dimensions', 'touch-data',
  'touch-recovery-snapshot', 'touch-recovery-startup']
const roots = ['app/src', 'app/index.html', 'app/public', 'app/native-tests', 'app/test-support', 'app/ios/App',
  'app/package.json', 'app/package-lock.json', 'app/capacitor.config.ts', 'app/vite.config.ts',
  'app/vitest.config.ts', 'app/tsconfig.json', 'app/tsconfig.tools.json',
  'scripts', 'config', 'package.json', '.nvmrc']
const limit = 64 * 1024 * 1024
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const digest = value => hash(JSON.stringify(value))
const uiFile = 'app/ios/App/UITests/DictionaryTouchTests.swift'
const nativeFile = 'app/ios/App/NativeTests/NativeSqliteTests.swift'
const fixtureFile = 'scripts/fixtures/dictionary-touch.py'
const shellFile = 'scripts/lib/ios-app-full.sh'
const queryContextFile = 'scripts/lib/ios-touch-query-context.cjs'
const ignored = relative => relative.split('/').some(part => ['node_modules', 'CapApp-SPM', 'xcuserdata', '.DS_Store', '.native-test', '.local', '.npmrc'].includes(part) || /^\.env(?:\.|$)/.test(part)) ||
  relative === 'app/dist' || relative === 'app/ios/App/App/public' || relative.startsWith('app/ios/App/App/public/') ||
  /\/(?:capacitor\.config\.json|config\.xml)$/.test(relative)
const plain = file => {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('阶段源码必须为普通文件。')
  return fs.readFileSync(file)
}
const safeName = name => typeof name === 'string' && name && !path.isAbsolute(name) &&
  path.posix.normalize(name) === name && !name.split('/').includes('..')

function collect(root) {
  const files = new Map(); let size = 0
  const visit = name => {
    if (ignored(name)) return
    const file = path.join(root, name)
    if (!fs.existsSync(file)) return
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink() || fs.realpathSync(file) !== file) throw new Error('阶段源码拒绝链接。')
    if (stat.isDirectory()) for (const child of fs.readdirSync(file).sort()) visit(name + '/' + child)
    else {
      const bytes = plain(file); size += bytes.length
      if (files.size >= 8192 || size > limit) throw new Error('阶段源码超过有界容量。')
      files.set(name, { bytes, mode: stat.mode & 0o111 })
    }
  }
  roots.forEach(visit)
  return files
}

function materialize(directory, files, prepareRoots = true) {
  for (const [name, value] of files) {
    if (!safeName(name)) throw new Error('阶段源码路径越界。')
    const target = path.join(directory, name)
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
    fs.writeFileSync(target, value.bytes, { flag: 'wx', mode: 0o600 | value.mode })
  }
  if (prepareRoots)
    for (const name of ['app/src', 'app/native-tests', 'app/test-support', 'app/ios/App', 'scripts/lib', 'scripts/tests'])
      fs.mkdirSync(path.join(directory, name), { recursive: true, mode: 0o700 })
}
const treeHash = files => digest([...files].sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => [name, value.mode, hash(value.bytes)]))

/** Read a verified original source in an isolated tree; never execute historical code or expose its stored snapshot for writes. */
export function withVerifiedSource(root, hint, expectedInput, reader) {
  const { files } = readTouchInputs(root, hint, expectedInput)
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-agent-evidence-source-')))
  try {
    materialize(directory, files)
    const value = reader(directory)
    if (typeof value?.then === 'function') throw new Error('原始源码消费必须同步完成。')
    return value
  } finally { fs.rmSync(directory, { recursive: true, force: true }) }
}

/** Reconstruct an immutable plan's original whole-input binding before comparing
 * a narrower check. No historical module is imported and no receipt is rewritten.
 */
export function withMeasuredPlanSource(root, plan, reader) {
  const files = revisionFiles(root, plan.source?.commit)
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-agent-plan-source-')))
  try {
    materialize(directory, files, false)
    if (measurementInputs(directory) !== plan.measurementInput)
      throw new Error('无法完整重现历史计划输入，不追认旧检查。')
    const result = reader(directory)
    if (typeof result?.then === 'function') throw new Error('原计划消费必须同步完成。')
    return result
  } finally { fs.rmSync(directory, { recursive: true, force: true }) }
}

/** Snapshot source bytes once, separately from reports and synthetic ledger data. */
export function snapshotTouchInputs(root, native, expectedInput) {
  if (inputHash(root) !== expectedInput) throw new Error('执行期间源码变化，拒绝发布阶段源码。')
  const directory = path.join(native, 'touch-inputs')
  if (fs.existsSync(directory)) return readTouchInputs(root, {
    kind: 'snapshot', path: path.relative(root, directory), ...JSON.parse(plain(path.join(directory, 'source.json')))
  }, expectedInput).descriptor
  const temporary = path.join(native, '.touch-inputs-' + randomUUID())
  fs.mkdirSync(temporary, { mode: 0o700 })
  try {
    const files = collect(root)
    materialize(path.join(temporary, 'source'), files)
    if (inputHash(path.join(temporary, 'source')) !== expectedInput || inputHash(root) !== expectedInput)
      throw new Error('源码快照与原执行输入不符，拒绝发布。')
    const metadata = { schema: 1, input: expectedInput, tree: treeHash(files) }
    fs.writeFileSync(path.join(temporary, 'source.json'), JSON.stringify(metadata), { flag: 'wx', mode: 0o600 })
    fs.renameSync(temporary, directory)
    return { kind: 'snapshot', path: path.relative(root, directory), ...metadata }
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true })
    throw error
  }
}

function revisionFiles(root, revision, opaque) {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('历史源码版本无效。')
  const run = (args, input) => execFileSync('git', args, { cwd: root, input, timeout: 10000,
    maxBuffer: limit, stdio: ['pipe', 'pipe', 'pipe'] })
  const entries = run(['ls-tree', '-rz', '--full-tree', revision, '--', ...roots]).toString('utf8').split('\0').filter(Boolean).map(record => {
    const split = record.indexOf('\t'), [mode, type, object] = record.slice(0, split).split(' '), name = record.slice(split + 1)
    if (!safeName(name) || !['100644', '100755'].includes(mode) || type !== 'blob') throw new Error('历史源码包含未知对象或链接。')
    return { name, mode: mode === '100755' ? 0o111 : 0, object }
  }).filter(row => !ignored(row.name))
  if (!entries.length || entries.length > 8192) throw new Error('历史源码文件数量无效。')
  const bytes = run(['cat-file', '--batch'], entries.map(row => row.object).join('\n') + '\n')
  const files = new Map(); let offset = 0
  for (const row of entries) {
    const end = bytes.indexOf(10, offset), [object, type, count] = bytes.subarray(offset, end).toString().split(' '), size = Number(count)
    if (end < offset || object !== row.object || type !== 'blob' || !Number.isSafeInteger(size) || size < 0 ||
        bytes[end + size + 1] !== 10) throw new Error('历史 Git 对象读取不完整。')
    files.set(row.name, { bytes: bytes.subarray(end + 1, end + size + 1), mode: row.mode })
    offset = end + size + 2
  }
  if (offset !== bytes.length) throw new Error('历史 Git 对象含多余内容。')
  let opaqueSize = 0
  for (const [name, value] of Object.entries(opaque ?? {})) {
    if (!safeName(name) || !/^scripts\/lib\/(?:[^/]+\/)*__pycache__\/[^/]+\.py[co]$/.test(name) ||
        files.has(name) || typeof value !== 'string') throw new Error('历史非跟踪输入无效。')
    const decoded = Buffer.from(value, 'base64'); opaqueSize += decoded.length
    if (decoded.toString('base64') !== value || opaqueSize > 1024 * 1024) throw new Error('历史非跟踪输入超限或损坏。')
    files.set(name, { bytes: decoded, mode: 0 })
  }
  return files
}

/** Legacy reports are accepted only after reconstructing their entire original
 * fingerprint. Never execute old code, rewrite reports, or refresh issuer pins.
 */
export function readTouchInputs(root, hint, expectedInput) {
  if (hint?.kind === 'snapshot') {
    if (!/^\.local\/ios\/tmp\/ai-agent\/native-[A-Za-z0-9]+\/touch-inputs$/.test(hint.path ?? '')) throw new Error('阶段源码快照越界。')
    const directory = path.join(root, hint.path)
    if (fs.realpathSync(directory) !== directory) throw new Error('阶段源码快照包含链接。')
    const metadata = JSON.parse(plain(path.join(directory, 'source.json'))), files = collect(path.join(directory, 'source'))
    if (metadata.schema !== 1 || metadata.input !== expectedInput || hint.input !== expectedInput ||
        metadata.tree !== hint.tree || metadata.tree !== treeHash(files) || inputHash(path.join(directory, 'source')) !== expectedInput)
      throw new Error('阶段源码原件或输入损坏。')
    return { files, descriptor: hint }
  }
  const current = collect(root), opaque = hint?.opaque ?? Object.fromEntries([...current].filter(([name]) =>
    /^scripts\/lib\/(?:[^/]+\/)*__pycache__\/[^/]+\.py[co]$/.test(name)).map(([name, value]) => [name, value.bytes.toString('base64')]))
  if (hint && hint.kind !== 'git') throw new Error('阶段源码来源格式无效。')
  const revisions = hint ? [hint.revision] : execFileSync('git', ['rev-list', '--max-count=32', 'HEAD'], {
    cwd: root, encoding: 'utf8', timeout: 10000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'pipe']
  }).trim().split('\n')
  const until = Date.now() + 30000
  for (const revision of revisions) {
    if (Date.now() > until) throw new Error('历史源码重现超过预算。')
    const files = revisionFiles(root, revision, opaque)
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-agent-touch-input-')))
    try {
      materialize(directory, files)
      if (inputHash(directory) === expectedInput) return { files, descriptor: { kind: 'git', revision, opaque } }
    } finally { fs.rmSync(directory, { recursive: true, force: true }) }
  }
  throw new Error('无法完整重现旧执行输入，不追认历史阶段。')
}

// Metadata consumers and independent capacity/release tools cannot change a
// completed page action. Unknown runtime helpers remain shared dependencies.
const consumer = name => /^scripts\/lib\/ios-(?:touch-(?:checkpoints|inputs)|swift-(?:selection|evidence)|ci(?:[-.]|$)|local-|formal-|equivalent-|success-path-|manual-|measurement-|evidence-inputs|execution-|ui-(?:dependencies|preparation|readback)|release|artifact|security|signing|install-gate|dependency-|coverage|simulator-performance|capacity|scale|boot-(?:scope|proof)|.*test-fixture)/.test(name)

function definitions(files) {
  const shell = files.get(shellFile)?.bytes.toString('utf8'), ui = files.get(uiFile)?.bytes.toString('utf8')
  if (!shell || !ui) return undefined
  const first = shell.indexOf('    if (( TOUCH_RESUME_INDEX < 1 )); then')
  if (first < 0) return undefined
  const output = [{ source: shell.slice(0, first), cases: ['NativeTests/NativeSqliteTests/testBundledEntryAndNativeSqliteBridge'], guard: true }], spans = []
  const methods = swiftTestMethods(ui)
  if (!methods) return undefined
  for (let index = 1; index <= 9; index++) {
    const start = shell.indexOf(`    if (( TOUCH_RESUME_INDEX < ${index} )); then`)
    const ending = `    checkpoint_touch ${touchStageNames[index]}\n    fi`
    const end = shell.indexOf(ending, start)
    if (start < first || end < start) return undefined
    const source = shell.slice(start, end + ending.length)
    spans.push([start, end + ending.length])
    const only = [...source.matchAll(/-only-testing:DictionaryUITests\/DictionaryTouchTests\/(\w+)/g)].map(match => match[1])
    const skip = [...source.matchAll(/-skip-testing:DictionaryUITests\/DictionaryTouchTests\/(\w+)/g)].map(match => match[1])
    const cases = only.length ? only : methods.filter(name => !skip.includes(name))
    if (!cases.length || new Set(cases).size !== cases.length || cases.some(name => !methods.includes(name))) return undefined
    output.push({ source, cases: cases.map(name => 'DictionaryUITests/DictionaryTouchTests/' + name) })
  }
  const start = shell.indexOf('    for RECOVERY_CASE in 64 65; do'), end = shell.indexOf('    done', start)
  if (start < 0 || end < start) return undefined
  spans.push([start, end + 8])
  for (const [method, number] of [['test54InternalSnapshotRecovery', 64], ['test55StartupSnapshotRecovery', 65]])
    output.push({ source: shell.slice(start, end + 8).replaceAll('${RECOVERY_CASE}', String(number)),
      cases: ['DictionaryUITests/DictionaryTouchTests/' + method] })
  let residual = '', previous = 0
  for (const [start, end] of spans.sort(([a], [b]) => a - b)) {
    if (start < previous) return undefined
    residual += shell.slice(previous, start); previous = end
  }
  residual += shell.slice(previous)
  return { stages: output, shared: residual }
}

export function touchStageCases(files, stage) {
  return definitions(files)?.stages[touchStageNames.indexOf(stage)]?.cases
}

const fixtureModes = source => [...new Set([...source.matchAll(/python3 scripts\/fixtures\/dictionary-touch\.py\s+"?([a-z][a-z0-9-]*)/g)].map(match => match[1]))].sort()

const fixtureAnalysisCache = new Map()
function fixtureAnalysis(files, sources) {
  const modes = [...new Set(sources.flatMap(fixtureModes))].sort()
  const fixture = files.get(fixtureFile)?.bytes.toString('utf8')
  if (!fixture || !modes.length) return undefined
  const companions = Object.fromEntries([...files].filter(([name]) => name.startsWith('scripts/fixtures/') && name.endsWith('.py'))
    .sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => [name, value.bytes.toString('utf8')]))
  const key = digest([fixture, modes, companions])
  if (fixtureAnalysisCache.has(key)) return fixtureAnalysisCache.get(key)
  try {
    const analysis = JSON.parse(execFileSync('python3', ['-B', fileURLToPath(new URL('./ios-touch-python-input.py', import.meta.url))], {
      input: JSON.stringify({ source: fixture, modes, companions }), encoding: 'utf8', timeout: 5000, maxBuffer: 4 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe']
    }))
    if (analysis.projections.length !== modes.length) return undefined
    const result = { ...analysis, modes: new Map(modes.map((mode, index) => [mode, analysis.projections[index]])) }
    if (fixtureAnalysisCache.size >= 4) fixtureAnalysisCache.delete(fixtureAnalysisCache.keys().next().value)
    fixtureAnalysisCache.set(key, result)
    return result
  } catch { return undefined }
}

function fixtureInputs(files, source, analysis) {
  const modes = fixtureModes(source), projected = modes.map(mode => analysis?.modes.get(mode))
  if (!modes.length || projected.some(value => !value || value.fallback)) return [...files]
  const rows = [[fixtureFile, { bytes: Buffer.from(JSON.stringify([modes, projected])), mode: files.get(fixtureFile).mode }]]
  const imported = [...new Set([...projected.flatMap(value => value.imports),
    ...[...source.matchAll(/scripts\/fixtures\/[\w-]+\.py/g)].map(match => match[0]).filter(name => name !== fixtureFile)])],
    visited = new Set(), stdlib = new Set(analysis.stdlib)
  const resources = new Set(projected.flatMap(value => value.resources))
  while (imported.length) {
    const name = imported.pop()
    if (visited.has(name)) continue
    visited.add(name)
    const module = name.startsWith('scripts/fixtures/') ? name : 'scripts/fixtures/' + name.replaceAll('.', '/') + '.py'
    if (files.has(module)) {
      const dependency = analysis.graph[module]
      if (!dependency || dependency.dynamic) return [...files]
      rows.push([module, files.get(module)])
      imported.push(...dependency.imports)
      imported.push(...dependency.files ?? [])
      for (const resource of dependency.resources ?? []) resources.add(resource)
    } else if (!stdlib.has(name.split('.')[0])) throw new Error('阶段夹具依赖缺失：' + name)
  }
  for (const resource of resources) {
    if (resource === '*test-support*') {
      rows.push(...[...files].filter(([name]) => name.startsWith('app/test-support/')))
      continue
    }
    if (!safeName(resource) || !files.has(resource)) throw new Error('阶段夹具资源缺失。')
    rows.push([resource, files.get(resource)])
  }
  return rows
}

/** Hash real executor/fixture dependencies and reachable Swift bodies. Prefixes
 * are cumulative because each checkpoint contains the preceding ledger state.
 */
export function touchStageInputs(rootOrFiles, describe) {
  const files = typeof rootOrFiles === 'string' ? collect(rootOrFiles) : rootOrFiles
  const definition = definitions(files)
  if (!definition) return Object.fromEntries(touchStageNames.map(name => [name, treeHash(files)]))
  const stages = definition.stages
  const analysis = fixtureAnalysis(files, stages.map(stage => stage.source))
  const shared = [...files].filter(([name]) => {
    if (name === uiFile || name === nativeFile || name === shellFile || name === queryContextFile || name.startsWith('scripts/tests/') ||
        name.startsWith('scripts/fixtures/') || name.startsWith('app/test-support/') || /\.spec\.ts$/.test(name)) return false
    if (name.startsWith('app/')) return !name.includes('/CapacityTests/') && !name.includes('/CapacityColdTests/') &&
      !name.includes('/__tests__/') && (['app/src/', 'app/public/', 'app/native-tests/', 'app/ios/App/'].some(prefix => name.startsWith(prefix)) ||
        ['app/index.html', 'app/package.json', 'app/package-lock.json', 'app/capacitor.config.ts', 'app/vite.config.ts',
          'app/tsconfig.json', 'app/tsconfig.tools.json'].includes(name))
    if (name.startsWith('scripts/lib/')) return !consumer(name) && name !== 'scripts/lib/ios-touch-python-input.py'
    return ['.nvmrc', 'scripts/ios-app.mjs', 'scripts/ios-app.sh', 'scripts/toolchain.sh',
      'scripts/normalize-capacitor-spm.mjs', 'scripts/verify-ios-resources.mjs', 'scripts/ios-storage-policy.mjs',
      'config/ios-release.json', 'config/ios-release-baseline.json'].includes(name)
  })
  const global = digest([treeHash(new Map(shared)), definition.shared]), output = {}; let previous = ''
  for (let index = 0; index < stages.length; index++) {
    const stage = stages[index]
    const swift = stage.cases.map(id => {
      const file = id.startsWith('NativeTests/') ? nativeFile : uiFile
      return [id, swiftSelectionInput(files.get(file)?.bytes.toString('utf8') ?? '', id.split('/').at(-1))]
    })
    if (stage.guard) swift.push(['ui-guard', swiftSelectionInput(files.get(uiFile).bytes.toString('utf8'), 'setUpWithError')])
    const fixture = treeHash(new Map(fixtureInputs(files, stage.source, analysis)))
    if (describe) describe({ stage: touchStageNames[index], global, source: hash(stage.source), swift, fixture,
      files: index === 0 ? shared.map(([name, value]) => [name, hash(value.bytes)]) : undefined })
    const queryContext = index === 6 ? (files.has(queryContextFile) ? treeHash(new Map([[queryContextFile, files.get(queryContextFile)]])) : 'legacy') : undefined
    previous = digest([1, global, previous, stage.source, swift, fixture, ...(index === 6 ? [queryContext] : [])])
    output[touchStageNames[index]] = previous
  }
  return output
}
