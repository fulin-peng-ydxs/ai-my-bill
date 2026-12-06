import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { assertOwnedContainer } from './ios-cache.mjs'
import { readSession, hashPaths } from './ios-debug.mjs'
import { readState, requireActiveFull, finishPhases, writeJson, inputHash } from './ios-verification.mjs'
import { touchStageNames as touchStages, snapshotTouchInputs, readTouchInputs, touchStageInputs, touchStageCases } from './ios-touch-inputs.mjs'

export { touchStages }
const dataPaths = ['Library/OfflineLedger', 'Library/Preferences', 'Documents']
const hash = value => createHash('sha256').update(value).digest('hex')
const digest = value => hash(JSON.stringify(value))
const plain = file => {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('续验材料必须为受管普通文件。')
  return fs.readFileSync(file)
}
const read = file => JSON.parse(plain(file))
const exists = file => {
  try { fs.lstatSync(file); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}
const base = root => path.join(root, '.local/ios/tmp/ai-agent')
function owned(root, relative, pattern) {
  if (typeof relative !== 'string' || !pattern.test(relative)) throw new Error('续验来源路径无效。')
  const file = path.join(root, relative)
  if (fs.realpathSync(file) !== file || !file.startsWith(base(root) + '/')) throw new Error('续验来源越界。')
  return file
}
const fullPath = (root, relative) => owned(root, relative, /^\.local\/ios\/tmp\/ai-agent\/ios-full-[A-Za-z0-9]+$/)
const checkpointPath = (root, relative) => owned(root, relative,
  /^\.local\/ios\/tmp\/ai-agent\/native-[A-Za-z0-9]+\/touch-checkpoints\/(?:prepared|touch(?:-[a-z-]+)?)$/)
function dataset(container) {
  const file = path.join(container, 'Library/OfflineLedger/ledgerSQLite.db')
  plain(file)
  const database = new DatabaseSync(file, { readOnly: true })
  try {
    const row = database.prepare('SELECT dataset_id FROM ledger_meta WHERE singleton=1 AND initialized=1').get()
    if (typeof row?.dataset_id !== 'string' || !row.dataset_id) throw new Error('续验账本缺少数据集归属。')
    return row.dataset_id
  } finally { database.close() }
}

function treeFiles(directory) {
  const files = []; let size = 0
  function visit(relative) {
    const file = path.join(directory, relative), stat = fs.lstatSync(file)
    if (stat.isSymbolicLink() || fs.realpathSync(file) !== file) throw new Error('续验快照不能含链接。')
    if (stat.isDirectory()) for (const name of fs.readdirSync(file).sort()) visit(path.join(relative, name))
    else if (stat.isFile()) {
      size += stat.size
      if (size > 512 * 1024 * 1024 || files.length >= 32768) throw new Error('续验快照超过有界容量。')
      files.push([relative, hash(fs.readFileSync(file))])
    } else throw new Error('续验快照含未知文件类型。')
  }
  visit('')
  return files
}

/** A checkpoint certifies completed tests AND readback, never an unfinished case prefix. */
export function publishTouchCheckpoint(root, attemptDirectory, nativeDirectory, stage, sessionDirectory, container, app) {
  const attempt = requireActiveFull(root, 'ios-touch', attemptDirectory)
  if (inputHash(root) !== attempt.inputHash) throw new Error('执行期间源码变化，拒绝发布阶段检查点。')
  const session = readSession(base(root), sessionDirectory)
  assertOwnedContainer(session.context, container)
  const index = touchStages.indexOf(stage)
  owned(root, path.relative(root, nativeDirectory), /^\.local\/ios\/tmp\/ai-agent\/native-[A-Za-z0-9]+$/)
  if (index < 0)
    throw new Error('未知触摸续验阶段。')
  const previous = attempt.touchCheckpoint ?? (attempt.touchResume && {
    index: attempt.touchResume.index, stage: attempt.touchResume.stage,
    path: attempt.touchResume.checkpoint + '/checkpoint.json', hash: attempt.touchResume.checkpointHash
  })
  if (index !== (previous?.index ?? -1) + 1) throw new Error('阶段发布必须连续，拒绝覆盖或跳过未完成阶段。')
  const phases = finishPhases(attemptDirectory).filter(p => !p.coverage?.some(k => k.startsWith('check/')))
  if (!phases.length || phases.some(p => p.status !== 'passed')) throw new Error('失败阶段不能发布续验快照。')
  if (stage !== 'prepared') {
    const test = phases.findLast(p => p.stage === 'test' && path.basename(p.log ?? '') === stage + '.log')
    const checked = phases.at(-1)
    if (!test || checked.stage !== 'check' || path.basename(checked.log ?? '') !== stage + '-readback.log' ||
        checked.startedAt < test.finishedAt || !/\*\* TEST (?:EXECUTE )?SUCCEEDED \*\*/.test(plain(test.log).toString()) ||
        !/SQLITE.*VERIFIED/.test(plain(checked.log).toString()))
      throw new Error('阶段未完成实际测试及真实回读。')
  } else {
    const guards = plain(path.join(nativeDirectory, 'touch-guard-receipts.log')).toString().trim().split('\n')
    if (!phases.some(p => p.log?.endsWith('/touch-reject-ui.log') && p.expectedFailure === true) ||
        guards.join('\n') !== ['hosted', 'ui'].map(name =>
          name + ' -> owned-context-missing -> xcodebuild=65 -> businessRowsUnchanged').join('\n'))
      throw new Error('准备阶段缺少外部隔离拒绝及未写入业务的完整回读。')
  }
  const folder = path.join(nativeDirectory, 'touch-checkpoints')
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const target = path.join(folder, stage), temporary = path.join(folder, '.pending-' + randomUUID())
  if (fs.existsSync(target)) throw new Error('拒绝覆盖旧阶段快照。')
  fs.mkdirSync(temporary, { mode: 0o700 })
  try {
    for (const relative of dataPaths) {
      const source = path.join(container, relative)
      if (!exists(source)) continue
      treeFiles(source)
      fs.cpSync(source, path.join(temporary, 'data', relative), { recursive: true, errorOnExist: true, force: false })
    }
    const fixtures = {}
    for (const name of ['touch-fixture.json', 'touch-data-fixture.json', 'touch-guard-receipts.log']) {
      const file = path.join(nativeDirectory, name)
      if (fs.existsSync(file)) {
        const bytes = plain(file)
        fs.mkdirSync(path.join(temporary, 'fixtures'), { recursive: true, mode: 0o700 })
        fs.writeFileSync(path.join(temporary, 'fixtures', name), bytes, { flag: 'wx', mode: 0o600 })
        fixtures[name] = hash(bytes)
      }
    }
    const logs = Object.fromEntries(phases.flatMap(p => [p.log, p.report].filter(Boolean)).map(file => {
      if (!file.startsWith(base(root) + '/')) throw new Error('阶段日志越界。')
      return [path.relative(root, file), hash(plain(file))]
    }))
    const sourceInputs = snapshotTouchInputs(root, nativeDirectory, attempt.inputHash)
    const metadata = { schema: 2, stage, index, previous, attempt: path.relative(root, attemptDirectory), sourceInputs,
      input: attempt.inputHash, fingerprint: attempt.fingerprint, environment: attempt.environment,
      session: path.relative(root, sessionDirectory), runId: session.context.runId, simulatorId: session.context.simulatorId,
      appHash: hashPaths(app, ['.']), container, dataset: dataset(container), completedAt: Date.now(), phases, logs, fixtures,
      tree: treeFiles(path.join(temporary, 'data')) }
    fs.writeFileSync(path.join(temporary, 'checkpoint.json'), JSON.stringify(metadata), { flag: 'wx', mode: 0o600 })
    if (inputHash(root) !== attempt.inputHash) throw new Error('发布期间源码变化，保留未完成阶段。')
    fs.renameSync(temporary, target)
    // Anchor the complete publication in the active authority before it can be reused.
    const state = readState(root), active = requireActiveFull(root, 'ios-touch', attemptDirectory)
    const touchCheckpoint = { stage, index, path: path.relative(root, path.join(target, 'checkpoint.json')),
      hash: hash(plain(path.join(target, 'checkpoint.json'))) }
    state.attempts['ios-touch'] = { ...active, touchCheckpoint }
    state.history = state.history.map(row => row.run === attemptDirectory ? state.attempts['ios-touch'] : row)
    writeJson(path.join(base(root), 'ios-verification-state.json'), state)
    if (stage === 'touch-lifecycle' || stage === 'touch-query')
      createRequire(import.meta.url)('./ios-touch-query-context.cjs')(session, stage === 'touch-lifecycle')
    return metadata
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true })
    throw error
  }
}

/** Re-read authority and original bytes. Failed/cancelled/incomplete stages cannot become success. */
export function readTouchResume(root, sourceInput, sessionDirectory, fingerprint, environment, depth = 0, sourceInputs,
  { allowClosed = false, verificationSource, verificationInput } = {}) {
  // Completed-result verification may reconstruct its ORIGINAL execution source.
  // This option cannot prepare/restore a device or bypass later failure checks.
  if (verificationSource && allowClosed !== true) throw new Error('历史源码视图仅供已结束结果只读核验。')
  const original = verificationSource && readTouchInputs(root, verificationSource, verificationInput)
  const context = { currentInput: original ? verificationInput : inputHash(root),
    current: touchStageInputs(original ? original.files : root), sources: new Map(),
    records: new Map(), published: new Map(), allowClosed: allowClosed === true }
  const binding = readResume(root, sourceInput, sessionDirectory, fingerprint, environment, depth, context, sourceInputs)
  const next = touchStages[binding.index + 1]
  if (next) {
    const unchanged = [...context.records.values()].filter(result => {
      if ((result.touchCheckpoint?.index ?? result.touchResume?.index) !== binding.index) return false
      const inputs = result.inputHash === context.currentInput ? context.current :
        [...context.sources.values()].find(source => source.descriptor.input === result.inputHash || source.input === result.inputHash)?.stages
      return inputs?.[next] === context.current[next]
    })
    if (Math.max(unchanged.length, ...unchanged.map(result => (result.retry ?? 0) + 1), 0) >= 2)
      throw new Error('同一失败阶段已完成初验及一次复验；无关输入变化不能重置次数。')
  }
  return binding
}

// Added provenance may be derived for an old binding, but none of its original
// identity, checkpoint, result, timestamp or session fields may be replaced.
const sameBinding = (actual, expected) => {
  if (expected?.sourceInputs) return digest(actual) === digest(expected)
  const { sourceInputs, ...identity } = actual
  return digest(identity) === digest(expected)
}

function readResume(root, sourceInput, sessionDirectory, fingerprint, environment, depth, context, sourceInputs) {
  if (depth > touchStages.length) throw new Error('续验来源链过长。')
  const source = fullPath(root, path.relative(root, path.resolve(root, sourceInput)))
  const result = read(path.join(source, 'result.json')), state = readState(root)
  const authority = state.history.find(row => row.run === source)
  const session = readSession(base(root), sessionDirectory, context.allowClosed)
  if (result.mode !== 'ios-touch' || result.status !== 'failed' || result.cancelled ||
      digest(authority) !== digest(result) || result.fingerprint !== hash(result.inputHash + '\0' + environment) ||
      fingerprint !== hash(context.currentInput + '\0' + environment) ||
      result.environment !== environment || !Number.isSafeInteger(result.finishedAt))
    throw new Error('续验只承接当前输入与环境中已结束的权威失败，不修改旧失败锁。')
  if (!/^\.local\/ios\/tmp\/ai-agent\/ios-invocation-[A-Za-z0-9]+\/result.json$/.test(result.invocation ?? ''))
    throw new Error('续验来源缺少受管命令终态。')
  const invocation = read(path.join(root, result.invocation))
  if (invocation.mode !== 'ios-touch' || invocation.status !== 'failed' || invocation.cancelled ||
      invocation.ownerPid !== result.ownerPid || invocation.cleanupCompleted !== true || invocation.cleanupErrors?.length ||
      !Number.isSafeInteger(invocation.finishedAt) || invocation.finishedAt < result.finishedAt)
    throw new Error('来源未完成取消/进程清理，不能续验。')
  context.records.set(source, result)
  const nativeFile = result.timings?.findLast(p => !p.touchReusedFrom && p.log?.includes('/native-'))?.log
  if (!nativeFile) throw new Error('来源缺少受管原生目录。')
  const native = path.dirname(nativeFile)
  const anchors = new Map()
  for (let pointer = result.touchCheckpoint; pointer;) {
    if (anchors.size >= touchStages.length || pointer.index < 0 || touchStages[pointer.index] !== pointer.stage ||
        pointer.path !== path.posix.dirname(pointer.path) + '/checkpoint.json') throw new Error('阶段来源链无效。')
    checkpointPath(root, path.posix.dirname(pointer.path))
    const bytes = plain(path.join(root, pointer.path)), meta = JSON.parse(bytes)
    const ownerPath = fullPath(root, meta.attempt), owner = read(path.join(ownerPath, 'result.json'))
    if (hash(bytes) !== pointer.hash || meta.index !== pointer.index || meta.stage !== pointer.stage ||
        digest(state.history.find(row => row.run === ownerPath)) !== digest(owner) ||
        meta.input !== owner.inputHash || meta.fingerprint !== owner.fingerprint || meta.environment !== environment ||
        (meta.previous?.index ?? -1) !== pointer.index - 1 || anchors.has(pointer.path))
      throw new Error('阶段来源链与权威发布摘要不符。')
    anchors.set(pointer.path, pointer.hash)
    if (pointer.path === result.touchCheckpoint.path && Number.isSafeInteger(meta.completedAt) &&
        meta.completedAt < result.finishedAt && meta.phases.length && meta.phases.every(phase =>
          phase.status === 'passed' && result.timings.some(actual => digest(actual) === digest(phase))))
      context.published.set(source, { index: meta.index, completedAt: meta.completedAt })
    pointer = meta.previous
  }
  let selected = result.touchResume
  if (selected) {
    const inherited = readResume(root, selected.source, sessionDirectory, fingerprint, environment, depth + 1, context, selected.sourceInputs)
    if (inherited.index < selected.index) return inherited
    if (!sameBinding(inherited, selected)) throw new Error('继承的续验来源失效。')
    selected = inherited
  }
  for (const stage of touchStages.slice((selected?.index ?? -1) + 1)) {
    if (touchStages.indexOf(stage) > (result.touchCheckpoint?.index ?? -1)) break
    const directory = path.join(native, 'touch-checkpoints', stage)
    if (!fs.existsSync(directory)) break
    if (anchors.get(path.relative(root, path.join(directory, 'checkpoint.json'))) !== hash(plain(path.join(directory, 'checkpoint.json'))))
      throw new Error('旧阶段未被权威来源链绑定。')
    const meta = read(path.join(directory, 'checkpoint.json'))
    if (meta.index === result.touchCheckpoint.index &&
        (result.touchCheckpoint.path !== path.relative(root, path.join(directory, 'checkpoint.json')) ||
          result.touchCheckpoint.hash !== hash(plain(path.join(directory, 'checkpoint.json')))))
      throw new Error('阶段发布未被完整权威终态承接。')
    if (![1, 2].includes(meta.schema) || meta.stage !== stage || meta.index !== touchStages.indexOf(stage) ||
        meta.attempt !== path.relative(root, source) || meta.input !== result.inputHash ||
        meta.fingerprint !== result.fingerprint || meta.environment !== environment ||
        meta.session !== path.relative(root, sessionDirectory) || meta.runId !== session.context.runId ||
        meta.simulatorId !== session.context.simulatorId || meta.completedAt >= result.finishedAt ||
        meta.phases.some(p => p.status !== 'passed' || !result.timings.some(actual => digest(actual) === digest(p))) ||
        digest(treeFiles(path.join(directory, 'data'))) !== digest(meta.tree))
      throw new Error('续验阶段的归属、原始阶段或快照不符。')
    let provenance = meta.sourceInputs ?? sourceInputs
    if (meta.schema === 2 || result.inputHash !== context.currentInput) {
      const key = result.inputHash + ':' + digest(provenance ?? null)
      if (!context.sources.has(key)) {
        const original = readTouchInputs(root, provenance, result.inputHash)
        context.sources.set(key, { ...original, input: result.inputHash, stages: touchStageInputs(original.files) })
      }
      const original = context.sources.get(key)
      provenance = original.descriptor
      if (original.stages[stage] !== context.current[stage]) break
    }
    // A later failure inside this prefix forces that stage to run again. In particular,
    // an old checkpoint cannot erase a newer failed/cancelled local case.
    const cases = new Set(meta.phases.filter(p => p.stage === 'test' && !p.expectedFailure).flatMap(p =>
      [...plain(p.log).toString().matchAll(/Test Case '-\[(DictionaryUITests\.DictionaryTouchTests|NativeTests\.NativeSqliteTests) (\w+)\]' passed/g)]
        .map(match => 'case/' + match[1].replace('.', '/') + '/' + match[2])))
    const failures = [...Object.values(state.localFailures ?? {}), ...state.history.filter(row => row.status === 'failed')
      .map(row => ({ ...row, completedAt: row.finishedAt, required: row.failure?.required })),
    ...Object.entries(state.localAttempts ?? {}).filter(([, row]) => row.status !== 'passed').map(([run, row]) => ({
      run: path.join(root, run), environment: row.measurement?.environment,
      completedAt: row.completedAt ?? row.measurement?.startedAt,
      required: row.required?.length ? row.required : Object.keys(row.measurement?.cases ?? {}).map(id => 'case/' + id)
    }))]
    const newer = failures.some(failure => {
      if (failure.environment && failure.environment !== environment || failure.completedAt <= meta.completedAt) return false
      if ((failure.required ?? []).some(target => cases.has(target))) return true
      if (!(failure.required ?? []).includes('native-readback/DictionaryTouch/Release')) return false
      if (failure.mode === 'ios-touch') {
        const failed = failure.timings?.findLast(p => p.status === 'failed')
        // A failure between stages cannot undo its own already-published prefix.
        // Only a source in this fully validated ancestry has such a boundary;
        // unrelated/unknown readback failures continue to block conservatively.
        const published = context.published.get(failure.run)
        if (!failed && published && meta.index <= published.index && meta.completedAt <= published.completedAt)
          return false
        return !failed || meta.phases.some(p => path.basename(p.log ?? '') === path.basename(failed.log ?? ''))
      }
      const relative = path.relative(root, failure.run ?? '')
      const measured = state.localAttempts?.[relative]?.measurement
      if (measured?.runId && measured?.simulatorId &&
          (measured.runId !== meta.runId || measured.simulatorId !== meta.simulatorId)) return false
      const routed = measured?.cases
      // Durable targets route a missing result; unknown readback stays blocked.
      return !routed || Object.keys(routed).some(id => cases.has('case/' + id))
    })
    if (newer) break
    for (const [file, expected] of Object.entries(meta.logs))
      if (!file.startsWith('.local/ios/tmp/ai-agent/') || file.split('/').includes('..') ||
          hash(plain(path.join(root, file))) !== expected)
        throw new Error('续验原始日志已改变。')
    for (const [name, expected] of Object.entries(meta.fixtures))
      if (!['touch-fixture.json', 'touch-data-fixture.json', 'touch-guard-receipts.log'].includes(name) ||
          hash(plain(path.join(directory, 'fixtures', name))) !== expected) throw new Error('续验夹具材料损坏。')
    if (meta.schema === 2 || result.inputHash !== context.currentInput) {
      const original = context.sources.get(result.inputHash + ':' + digest(meta.sourceInputs ?? sourceInputs ?? null))
      const expectedCases = touchStageCases(original.files, stage)
      if (expectedCases) {
        const actual = meta.phases.filter(p => p.stage === 'test' && !p.expectedFailure &&
          (stage === 'prepared' || path.basename(p.log ?? '') === stage + '.log')).flatMap(p =>
          [...plain(p.log).toString().matchAll(/Test Case '-\[(DictionaryUITests\.DictionaryTouchTests|NativeTests\.NativeSqliteTests) (\w+)\]' passed/g)]
            .map(match => match[1].replace('.', '/') + '/' + match[2]))
        if (digest([...actual].sort()) !== digest([...expectedCases].sort())) throw new Error('阶段实际用例与原选择范围不符。')
      }
    }
    selected = { source: path.relative(root, source), resultHash: digest(result),
      checkpoint: path.relative(root, directory), checkpointHash: hash(plain(path.join(directory, 'checkpoint.json'))),
      stage, index: meta.index, session: meta.session, ...(provenance ? { sourceInputs: provenance } : {}) }
  }
  if (!selected) throw new Error('旧运行没有完成测试及回读的阶段快照，不能追认或拼接为通过。')
  return selected
}

export function validateTouchReuse(root, result, depth = 0, executionSource) {
  if (result.inputHash === inputHash(root)) executionSource = undefined
  if (!result.touchResume) {
    if (result.timings?.some(phase => phase.touchReusedFrom)) throw new Error('续验阶段缺少来源绑定。')
    return
  }
  if (depth > touchStages.length) throw new Error('续验来源链过长。')
  const binding = result.touchResume, source = fullPath(root, binding.source)
  const original = read(path.join(source, 'result.json'))
  const checked = readTouchResume(root, source, path.join(root, binding.session),
    hash((executionSource ? result.inputHash : inputHash(root)) + '\0' + result.environment),
    result.environment, 0, binding.sourceInputs, { allowClosed: true,
      ...(executionSource ? { verificationSource:executionSource,verificationInput:result.inputHash } : {}) })
  if (!sameBinding(checked, binding) || digest(original) !== binding.resultHash) throw new Error('续验来源绑定改变。')
  validateTouchReuse(root, original, depth + 1, binding.sourceInputs)
  const directory = checkpointPath(root, binding.checkpoint), meta = read(path.join(directory, 'checkpoint.json'))
  const expected = meta.phases.map(phase => ({ ...phase, touchReusedFrom: binding.checkpoint }))
  const actual = result.timings.filter(phase => phase.touchReusedFrom === binding.checkpoint)
  if (digest(actual) !== digest(expected)) throw new Error('续验改变或遗漏原始阶段与时间。')
}

function clearRecoveryContext(session, checkpoint, metadata) {
  const stat = fs.lstatSync(session.file)
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 4096)
    throw new Error('恢复夹具上下文身份或权限不符。')
  const value = read(session.file), scenario = value.scenario
  if (typeof scenario !== 'string' || !scenario.startsWith('full-recovery-')) return false
  const match = /^full-recovery-6[45]:(\d+):(\d+):(\d+):[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.exec(scenario)
  if (!match || ['runId', 'simulatorId', 'appId', 'kind', 'schema', 'name', 'state']
    .some(key => value[key] !== session.context[key]))
    throw new Error('恢复夹具上下文与受管续验来源不符。')
  const counts = match.slice(1).map(Number)
  if (counts.some((count, index) => !Number.isSafeInteger(count) || count < (index === 0 ? 1 : 0) ||
      count > (index === 2 ? 2 : 1000000))) throw new Error('恢复夹具计数无效。')
  if (metadata.index >= 9) {
    const fixture = read(path.join(checkpoint, 'fixtures/touch-data-fixture.json'))
    const expected = [fixture.dataSource.ledger_entry.length, fixture.dataSource.expense_adjustment.length,
      Object.keys(fixture.drafts).length]
    if (counts.some((count, index) => count !== expected[index]))
      throw new Error('恢复夹具预置计数与阶段来源不符。')
  }
  // Before data preparation, this is obsolete execution input, not a reusable
  // recovery proof. Discard it; the later preparation must publish fresh counts.
  delete value.scenario
  const temporary = path.join(session.directory, '.recovery-context-' + randomUUID())
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
    fs.renameSync(temporary, session.file)
  } finally { fs.rmSync(temporary, { force: true }) }
  return true
}

/** Only the owned synthetic sandbox is replaced, while the App is stopped by the caller.
 * Rollback copies remain in this attempt if restoration itself fails. */
export function restoreTouchCheckpoint(root, attemptDirectory, nativeDirectory, container, app) {
  owned(root, path.relative(root, nativeDirectory), /^\.local\/ios\/tmp\/ai-agent\/native-[A-Za-z0-9]+$/)
  const attempt = requireActiveFull(root, 'ios-touch', attemptDirectory), binding = attempt.touchResume
  if (!binding) throw new Error('缺少活动续验许可。')
  const checked = readTouchResume(root, binding.source, path.join(root, binding.session), attempt.fingerprint, attempt.environment, 0, binding.sourceInputs)
  if (!sameBinding(checked, binding)) throw new Error('恢复前续验材料变化。')
  const directory = checkpointPath(root, binding.checkpoint), meta = read(path.join(directory, 'checkpoint.json'))
  const session = readSession(base(root), path.join(root, binding.session))
  assertOwnedContainer(session.context, container)
  if (hashPaths(app, ['.']) !== meta.appHash) throw new Error('已安装 App 与阶段快照不符，拒绝恢复。')
  if (dataset(container) !== meta.dataset) throw new Error('当前数据集与阶段快照不符，保留现场，不覆盖未知账本。')
  const rollback = path.join(nativeDirectory, 'touch-restore-rollback')
  fs.mkdirSync(rollback, { mode: 0o700 })
  const changed = []
  try {
    // Validate every source/destination before the first mutation.
    for (const relative of dataPaths) {
      const destination = path.join(container, relative)
      if (exists(destination)) treeFiles(destination)
      const parent = path.dirname(destination)
      if (fs.realpathSync(parent) !== parent) throw new Error('恢复目标父目录含链接。')
    }
    for (const relative of dataPaths) {
      const destination = path.join(container, relative), backup = path.join(rollback, relative)
      fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 })
      if (exists(destination)) fs.renameSync(destination, backup)
      changed.push(relative)
      const snapshot = path.join(directory, 'data', relative)
      if (fs.existsSync(snapshot)) fs.cpSync(snapshot, destination, { recursive: true, force: false, errorOnExist: true })
    }
    for (const name of Object.keys(meta.fixtures))
      fs.copyFileSync(path.join(directory, 'fixtures', name), path.join(nativeDirectory, name), fs.constants.COPYFILE_EXCL)
    for (const file of Object.keys(meta.logs)) {
      const destination = path.join(nativeDirectory, path.basename(file))
      if (!fs.existsSync(destination)) fs.copyFileSync(path.join(root, file), destination, fs.constants.COPYFILE_EXCL)
    }
    const phases = finishPhases(attemptDirectory)
    writeJson(path.join(attemptDirectory, 'timings.json'), [...phases,
      ...meta.phases.map(phase => ({ ...phase, touchReusedFrom: binding.checkpoint }))])
    if (!clearRecoveryContext(session, directory, meta) && binding.index >= 5)
      createRequire(import.meta.url)('./ios-touch-query-context.cjs')(session, binding.index === 5)
    fs.rmSync(rollback, { recursive: true })
    return meta.stage
  } catch (error) {
    const errors = [error]
    for (const relative of changed.reverse()) try {
      const destination = path.join(container, relative), backup = path.join(rollback, relative)
      fs.rmSync(destination, { recursive: true, force: true })
      if (fs.existsSync(backup)) fs.renameSync(backup, destination)
    } catch (rollbackError) { errors.push(rollbackError) }
    throw new AggregateError(errors, '续验恢复失败，保留原失败与补偿材料。')
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd(), [action, attempt, ...args] = process.argv.slice(2)
  try {
    const active = requireActiveFull(root, 'ios-touch', attempt)
    if (action === 'status') console.log(active.touchResume?.index ?? -1)
    else if (action === 'publish') console.log('TOUCH_STAGE_COMMITTED ' + publishTouchCheckpoint(root, attempt, ...args).stage)
    else if (action === 'restore') console.log('TOUCH_STAGE_RESTORED ' + restoreTouchCheckpoint(root, attempt, ...args))
    else throw new Error('未知续验操作。')
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
