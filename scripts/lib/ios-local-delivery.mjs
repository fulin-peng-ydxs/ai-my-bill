import { captureReadiness, assertReadinessManifest, writeReadiness, verifyReadiness } from './ios-push-readiness.mjs'
import { contentHash } from './ios-cache.mjs'
import { nativeEnvironment } from './ios-evidence-inputs.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID, sign, verify, createPublicKey } from 'node:crypto'
import { createPlan, requiredLocalFromPolicies, remoteSuite, digest, changeContents, deliveryMetadataPath } from './ios-ci-plan.mjs'
import { localGate } from './ios-local-gate.mjs'
import { resultsDirectory, executeGroup } from './ios-ci-run.mjs'
import { writeJson } from './ios-verification.mjs'
import { selection } from './ios-debug.mjs'
import { equivalentCaseInputs, equivalentSuiteInputs } from './ios-equivalent-evidence.mjs'
import { verifyManualAcceptance, manualRequirement, readManualAcceptance } from './ios-manual-acceptance.mjs'
import { errorMessage } from './ios-errors.mjs'
import { leaseArtifact, finishArtifact, registerResultBundles } from './ios-artifacts.mjs'
import { formalAttempts, formalFailureBarriers, recoveryFailureBarrier } from './ios-formal-failures.mjs'

export const notesRef = 'refs/notes/ios-local-evidence'
const read = file => {
  if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) throw new Error('本地配置或证据必须为普通文件。')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
export const git = (root, ...args) => execFileSync('git', args, {
  cwd: root, encoding: 'utf8', timeout: args[0] === 'push' ? 0 : 30000,
  killSignal:'SIGKILL', maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
}).trim()
const currentPublicationSource = root => ({
  head: git(root, 'rev-parse', 'HEAD'), branch: git(root, 'branch', '--show-current')
})

function assertPublicationSource(root, config, source) {
  if (git(root, 'rev-parse', 'HEAD') !== source.head || git(root, 'branch', '--show-current') !== source.branch ||
      (source.base && git(root, 'rev-parse', `refs/remotes/${config.remote}/${config.base}^{commit}`) !== source.base) ||
      (source.remote && git(root, 'remote', 'get-url', '--push', config.remote) !== source.remote))
    throw new Error('签发期间提交、基线、分支或远端已变化；拒绝使用旧准备。')
}

/** Push the fixed commit, never a HEAD that may change while Git establishes its connection. */
export function pushSourceBranch(root, config, { source = currentPublicationSource(root) } = {}) {
  const { branch, head } = source
  if (!branch || branch === config.base || !/^[a-f0-9]{40}$/.test(head ?? '')) throw new Error('请在功能分支推送已核实的完整提交，目标主线须通过 PR。')
  assertPublicationSource(root, config, source)
  const refspec = head + ':refs/heads/' + branch
  const output = git(root, 'push', '--porcelain', config.remote, refspec)
  const rows = output.split('\n').map(line => line.split('\t'))
    .filter(row => row[1] === refspec)
  if (rows.length !== 1 || ![' ', '*', '='].includes(rows[0][0]))
    throw new Error('无法确认源码推送结果；不重复请求可信核验，请核对远端分支。')
  const updated = rows[0][0] !== '='
  assertPublicationSource(root, config, source)
  // A raw commit refspec has no local branch for Git's --set-upstream inference.
  git(root, 'branch', '--set-upstream-to=' + config.remote + '/' + branch, branch)
  return { updated }
}

/** Same-head receipt updates have no PR source event; only those need an explicit metadata refresh. */
export function refreshPullRequest(root, config, {
  source = currentPublicationSource(root),
  github = args => execFileSync('gh', args, {
    cwd: root, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
} = {}) {
  const readiness = path.join(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'codex/push-readiness.json')
  const before = fs.existsSync(readiness) ? fs.readFileSync(readiness) : undefined
  try {
    assertPublicationSource(root, config, source)
    const { branch, head } = source
    const pulls = JSON.parse(github(['api', `repos/${config.repository}/pulls?state=open&base=${encodeURIComponent(config.base)}&head=${encodeURIComponent(config.repository.split('/')[0] + ':' + branch)}`]))
    assertPublicationSource(root, config, source)
    if (!Array.isArray(pulls)) throw new Error('PR 列表材料无效，未请求刷新。')
    if (!pulls.length) return false
    if (pulls.length !== 1) throw new Error('存在多个同源 PR，拒绝猜测回执消费目标。')
    if (!Number.isSafeInteger(pulls[0].number) || pulls[0].number <= 0 || !/^[a-f0-9]{40}$/.test(pulls[0].head?.sha ?? ''))
      throw new Error('PR 身份材料无效，未请求刷新。')
    // A new source push has not synchronized the existing PR yet. Only a
    // same-head metadata refresh needs the PR's base to match this snapshot.
    if (pulls[0].head.sha !== head) return false
    if (source.base && pulls[0].base?.sha !== source.base)
      throw new Error('PR 基线已变化或身份缺失；重新获取基线并核验，未请求刷新。')
    const metadata = JSON.parse(github(['api', `repos/${config.repository}`]))
    if (metadata.default_branch !== config.base) throw new Error('可信核验的目标主线必须为默认分支，未请求刷新。')
    assertPublicationSource(root, config, source)
    github(['workflow', 'run', 'local-evidence.yml', '--repo', config.repository,
      '--ref', config.base, '-f', 'pr_number=' + pulls[0].number])
    return true
  } catch (error) {
    // Invalidate only this unchanged derived cache so an explicit retry can refresh
    // again. Raw results, signed notes and failure ledgers remain untouched.
    try {
      if (before && fs.existsSync(readiness) && fs.readFileSync(readiness).equals(before)) fs.unlinkSync(readiness)
    } catch (invalidation) { throw new AggregateError([error, invalidation], '可信刷新失败且推送快验缓存失效处理失败') }
    throw error
  }
}

const catalogDirectory = root => path.join(root, '.local/ios/tmp/ai-agent/ios-ci-local-index')
const catalogEntries = formalAttempts
const definition = suite => { const { name, reasons, ...value } = suite; return digest(value) }
function diagnosticLease(root, directory) {
  if (process.env.GITHUB_ACTIONS === 'true' || !fs.existsSync(path.join(root, 'config/ios-artifacts.json'))) return
  return leaseArtifact(root, path.relative(root, directory))
}

/** Build a registration from its original plan and actual group terminal. */
function localResultEntries(root, directory, {
  runner, running = false, failed = false, notBefore = 0, plan
} = {}) {
  plan ??= read(path.join(directory, 'ci-plan.json'))
  if (plan.execution !== 'local') return []
  const entries = []
  for (const suite of plan.suites.filter(s => !remoteSuite(s) && (!runner || s.runner === runner))) {
    const receiptFile = path.join(directory, suite.name, 'receipt.json')
    const groupFile = path.join(directory, `group-${suite.runner}.json`)
    const group = fs.existsSync(groupFile) ? read(groupFile) : { status: 'failed', startedAt: Date.now() }
    const receipt = fs.existsSync(receiptFile) ? read(receiptFile) : undefined
    const passed = !failed && receipt?.status === 'passed' && group.status === 'passed'
    const completedAt = running || failed ? Date.now() : passed ? receipt.completedAt
      : Math.max(receipt?.completedAt ?? 0, group.completedAt ?? 0) || Date.now()
    entries.push({ suite: suite.name, input: plan.measurementInput, scopeInput: plan.measurementScopes?.[suite.name], directory: path.relative(root, directory),
      startedAt: Math.max(notBefore, receipt?.startedAt ?? group.startedAt ?? Date.now()),
      completedAt,
      order: process.hrtime.bigint().toString(),
      status: running ? 'running' : passed ? 'passed' : 'failed' })
  }
  return entries
}

export function rememberLocalResult(root, directory) {
  const entries = localResultEntries(root, directory)
  if (!entries.length) return
  const directoryPath = catalogDirectory(root)
  try { resultsDirectory(root, directoryPath, !fs.existsSync(directoryPath)) }
  catch (error) { if (error.code !== 'EEXIST') throw error; resultsDirectory(root, directoryPath) }
  // Independent complete files are atomically published: concurrent writers do not need a stale-prone lock.
  writeJson(path.join(directoryPath, 'attempt-' + randomUUID() + '.json'), { schema: 1, entries })
}

/** Publish an unfinished attempt before launch, preserve both execution and bookkeeping failures on exit. */
export async function executeLocalGroup(root, directory, group, options) {
  const artifact = diagnosticLease(root, directory)
  let primary, registration, plan
  const notBefore = Date.now()
  try {
    const directoryPath = catalogDirectory(root)
    try { resultsDirectory(root, directoryPath, !fs.existsSync(directoryPath)) }
    catch (error) { if (error.code !== 'EEXIST') throw error; resultsDirectory(root, directoryPath) }
    plan = read(path.join(directory, 'ci-plan.json'))
    const entries = localResultEntries(root, directory, { runner: group, running: true, notBefore, plan })
    if (entries.length) {
      registration = path.join(directoryPath, 'attempt-' + randomUUID() + '.json')
      writeJson(registration, { schema: 1, entries })
    }
    await executeGroup(root, directory, group, options)
  } catch (error) { primary = error }
  finally {
    if (artifact) {
      try { registerResultBundles(root, path.relative(root, directory), Boolean(primary)) }
      catch (error) { primary = primary ? new AggregateError([primary, error], '执行失败且附件登记失败') : error }
      try { finishArtifact(root, artifact, { failed: Boolean(primary) }) }
      catch (error) { primary = primary ? new AggregateError([primary, error], '执行失败且产物收尾失败') : error }
    }
    // Atomically finish this execution's own registration. A crash keeps running
    // blocking; a later attempt can never overwrite this attempt's failed terminal.
    if (registration) {
      try {
        if (digest(read(path.join(directory, 'ci-plan.json'))) !== digest(plan))
          throw new Error('专项执行期间计划改变，保留原未完成登记。')
        writeJson(registration, { schema: 1, entries: localResultEntries(root, directory, {
          runner: group, failed: Boolean(primary), notBefore, plan
        }) })
      }
      catch (error) {
        primary = primary ? new AggregateError([primary, error], '执行失败且本地证据登记失败') : error
        if (artifact) {
          try { finishArtifact(root, artifact, { failed: true }) }
          catch (failure) { primary = new AggregateError([primary, failure], '证据登记失败且产物失败状态保存失败') }
        }
      }
    }
  }
  if (primary) throw primary
}

/** Only required suites participate: unrelated evidence, including its failures, cannot block a documentation push. */
export function automaticLocalGate(root, base, options = {}) {
  const plan = createPlan(root, 'pull-request', { base })
  const directory = resultsDirectory(root, '.local/ios/tmp/ai-agent/ios-ci-gate-' + randomUUID(), true)
  const artifact = diagnosticLease(root, directory)
  let primary, result
  try {
    writeJson(path.join(directory, 'ci-plan.json'), plan)
    const requestedCases = [...new Set(plan.localRequired.filter(s => s.kind === 'ui').flatMap(s =>
      selection(s.case ? '--case' : '--scenario', s.case ?? s.scenario, []).cases))]
    if (requestedCases.length) equivalentCaseInputs(root, requestedCases)
    const rows = plan.localRequired.length ? catalogEntries(root) : []
    const directories = new Set(), missing = [], barriers = formalFailureBarriers(root, plan.localRequired, rows)
    for (const suite of plan.localRequired) {
      const accepted = equivalentSuiteInputs(root,suite)
      const entries = rows.filter(r => r.suite === suite.name &&
        (r.status !== 'passed' && (suite.kind !== 'environment' || !r.scopeInput || accepted.includes(r.scopeInput)) ||
          r.status === 'passed' && (r.scopeInput ? accepted.includes(r.scopeInput) : r.input === plan.measurementInput)))
        .sort((a, b) => b.startedAt - a.startedAt || b.completedAt - a.completedAt || (BigInt(b.order) > BigInt(a.order) ? 1 : -1))
      if (entries[0]?.status !== 'passed') {
        if (entries.length) barriers[suite.name] = Math.max(barriers[suite.name] ?? 0, entries[0].completedAt ?? entries[0].startedAt)
      }
      else directories.add(entries[0].directory)
      // Recovery remains mandatory inside ios-smoke. Its formal failure ledger cannot disappear
      // merely because the duplicated standalone execution has been consolidated.
      if (suite.name === 'native-sqlite' && suite.kind === 'full' && suite.mode === 'ios-smoke') {
        const time = recoveryFailureBarrier(rows)
        if (time) barriers[suite.name] = Math.max(barriers[suite.name] ?? 0, time)
      }
    }
    writeJson(path.join(directory, 'inputs.json'), [...directories])
    result = localGate(root, directory, path.join(directory, 'inputs.json'), { reuse: true, ...options, barriers })
    for (const row of result.suites.filter(s => s.status !== 'passed')) if (!missing.includes(row.suite)) missing.push(row.suite)
    if (missing.length) {
      result.status = 'incomplete'
      result.error = '必需本地专项缺失或最近尝试失败：' + missing.join(', ')
      writeJson(path.join(directory, 'local-readiness.json'), result)
    }
    return { directory, plan, result, missing }
  } catch (error) {
    primary = error
    throw error
  } finally {
    // Registration starts before any plan/index I/O. Ordinary failures must release
    // the active lease while preserving the primary error and the failed diagnostic.
    if (artifact) {
      try { finishArtifact(root, artifact, { failed: Boolean(primary) || result?.status !== 'passed' }) }
      catch (error) {
        throw primary ? new AggregateError([primary, error], '本地门禁和产物收尾均失败') : error
      }
    }
  }
}

// Capabilities are process-local and issued only by the real deep verifier. JSON cannot supply one.
const preparedGates = new WeakMap()
const requiredInputs = plan => plan.localRequired.map(({ reasons, ...suite }) => ({
  suite, input: plan.measurementScopes?.[suite.name] ?? plan.measurementInput
}))
export function prepareLocalGate(root, base, options = {}) {
  const { cache, readOnly = false, ...gateOptions } = options
  const probe = options.readEnvironment ?? nativeEnvironment
  // HEAD binds the publication, not the measurement. A new commit can reuse the
  // same adjudication only while every observed input/negative/owner stays exact.
  const identity = { base, verifier: contentHash(root, ['scripts/lib', 'scripts/ios-local.mjs',
    'scripts/ios-ci.mjs', 'config/ios-ci.json', 'app/package-lock.json', '.nvmrc']) }
  let environment, gate, manifest
  if (cache) {
    try {
      const saved = verifyReadiness(root, cache.file, identity, cache.publicKey)
      if (saved.gate?.result?.status !== 'passed') throw new Error('缓存不是完整通过。')
      if (saved.gate.environment && digest(probe()) !== digest(saved.gate.environment)) throw new Error('工具链变化。')
      const plan = createPlan(root, 'pull-request', { base })
      if (digest(requiredInputs(plan)) !== digest(requiredInputs(saved.gate.plan))) throw new Error('必需范围或执行输入变化。')
      gate = { ...saved.gate, plan, result: { ...saved.gate.result, plan: plan.id, source: plan.source } }
      environment = saved.gate.environment
      manifest = saved.manifest
    } catch { /* A miss revalidates raw evidence, never resets negatives or signs a guessed result. */ }
  }
  if (!gate) {
    if (readOnly) throw new Error('没有当前有效的深核缓存；运行 verify:local 核对实际缺项。状态查询不会扫描历史或启动设备。')
    const captured = captureReadiness(root, () => automaticLocalGate(root, base, {
      ...gateOptions, readEnvironment: () => (environment = probe())
    }))
    gate = captured.result
    // createPlan reads delivery documentation to bind the current source identity.
    // Recompute that identity on every hit rather than deep-scanning old reports
    // when documentation changes. Actual suite inputs are compared above, so a
    // document genuinely consumed by the App cannot disappear from validation.
    manifest = captured.manifest.filter(row => !deliveryMetadataPath(row.file))
    if (cache && gate.result.status === 'passed') writeReadiness(cache.file, identity, manifest,
      typeof cache.privateKey === 'function' ? cache.privateKey() : cache.privateKey, { gate: { ...gate, environment } })
  }
  preparedGates.set(gate, {root,base,manifest,digest:digest(gate),environment,probe})
  return gate
}
function consumePreparedGate(root, base, gate) {
  const prepared = preparedGates.get(gate)
  if (!prepared || prepared.root !== root || prepared.base !== base || prepared.digest !== digest(gate) ||
      gate.plan.source.commit !== git(root,'rev-parse','HEAD')) throw new Error('深度核验能力缺失、篡改或提交/基线失效。')
  assertReadinessManifest(root, prepared.manifest)
  if (prepared.environment && digest(prepared.probe()) !== digest(prepared.environment)) throw new Error('深度核验后工具链环境已改变。')
  return gate
}

/** Signed delivery metadata is separate from immutable measurements; neither reports nor commits are rewritten. */
export function sealEvidence(root, base, repository, keyId, privateKey, now = Date.now(), gateOptions = {}) {
  if (git(root, 'status', '--porcelain', '--untracked-files=normal')) throw new Error('发布回执要求干净提交；未提交修改不能绑定为 HEAD 成功。')
  const gate = gateOptions.prepared ? consumePreparedGate(root, base, gateOptions.prepared) : automaticLocalGate(root, base, gateOptions)
  if (gate.result.status !== 'passed' && !gateOptions.publishFailure) throw new Error(gate.result.error)
  const requirement = manualRequirement(root, base, gate.plan.source.commit)
  let manualAcceptance, manualError = gateOptions.manualError
  try {
    manualAcceptance = readManualAcceptance(root, requirement, { [keyId]: createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }) })
  } catch (error) { manualError = errorMessage(error) }
  if (manualError && !gateOptions.publishFailure) throw new Error(manualError)
  const payload = {
    schema: 1, repository, head: gate.plan.source.commit, base,
    tree: git(root, 'rev-parse', gate.plan.source.commit + '^{tree}'), keyId, issuedAt: now,
    previousNotesSha: gateOptions.previousNotesSha ?? null,
    status: manualError ? 'incomplete' : gate.result.status, completeCandidate: false,
    ...(manualAcceptance ? { manualAcceptance } : {}),
    suites: gate.result.suites.map(row => ({ name: row.suite, status: row.status,
      definition: definition(gate.plan.localRequired.find(s => s.name === row.suite)),
      input: row.measurementInput, reportHash: row.reportHash, host: row.host,
      environmentHash: row.environmentHash, completedAt: row.completedAt }))
  }
  return { payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64') }
}

/** The verifier reads policy and commit objects as data; it never runs a PR's code or accepts its claimed suite list. */
export function requiredLocalSuites(root, base, head) {
  const mergeBase = git(root, 'merge-base', base, head)
  const files = git(root, 'diff', '--no-renames', '--name-only', '-z', mergeBase, head, '--').split('\0').filter(Boolean)
  const baseRegistry = JSON.parse(git(root, 'show', base + ':config/ios-ci.json'))
  const headRegistry = JSON.parse(git(root, 'show', head + ':config/ios-ci.json'))
  return requiredLocalFromPolicies(baseRegistry, headRegistry, files, changeContents(root, files, mergeBase, head), root)
}

export function verifyEnvelope(envelope, { repository, head, base, tree, required, signers, previousNotesSha, manual, now = Date.now() }) {
  if (!required.length && !manual?.required) return { status: 'passed', applicable: false, suites: [] }
  const p = envelope?.payload
  const publicKey = p && signers[p.keyId]
  if (!publicKey || !verify(null, Buffer.from(JSON.stringify(p)), createPublicKey(publicKey),
    Buffer.from(envelope.signature ?? '', 'base64'))) throw new Error('本地回执缺失、签名无效或签名者未登记。')
  if (p.schema !== 1 || p.repository !== repository || p.head !== head || p.base !== base || p.tree !== tree ||
      p.status !== 'passed' || p.completeCandidate !== false || !Number.isSafeInteger(p.issuedAt) ||
      p.issuedAt > now + 60000 || p.issuedAt < now - 7 * 86400000 || !Array.isArray(p.suites))
    throw new Error('本地回执来源、提交、基线、状态或签发时间无效。')
  if (previousNotesSha !== undefined && p.previousNotesSha !== previousNotesSha) throw new Error('旧回执被重放或回执历史不连续。')
  if (new Set(p.suites.map(s => s.name)).size !== p.suites.length || p.suites.length !== required.length)
    throw new Error('本地回执套件重复或缺项。')
  for (const suite of required) {
    const row = p.suites.find(s => s.name === suite.name)
    if (!row || row.status !== 'passed' || row.definition !== definition(suite) || !/^[a-f0-9]{64}$/.test(row.input ?? '') ||
        !/^[a-f0-9]{64}$/.test(row.reportHash ?? '') || !/^[a-f0-9]{64}$/.test(row.host ?? '') ||
        !/^[a-f0-9]{64}$/.test(row.environmentHash ?? '') || !Number.isSafeInteger(row.completedAt) || row.completedAt <= 0 || row.completedAt > p.issuedAt)
      throw new Error('必需本地专项未验证或定义不符：' + suite.name)
  }
  if (manual?.required) verifyManualAcceptance(p.manualAcceptance, { input: manual.input, signers, now })
  return { status: 'passed', applicable: true, suites: required.map(s => s.name), manualAcceptance: manual?.required ? 'passed' : 'not-required' }
}

/** Git notes keep receipts outside the App tree. Normal fast-forward publication preserves previous note history. */
export function publishEnvelope(root, remote, envelope, signers = {}) {
  const observed = git(root, 'ls-remote', remote, notesRef).split(/\s/)[0]
  if ((observed || null) !== envelope.payload.previousNotesSha) throw new Error('回执历史已更新，重新核验并签发；不覆盖并发发布。')
  const privateRef = 'refs/notes/ios-local-publish-' + randomUUID()
  let primary
  try {
    if (observed) {
      git(root, 'fetch', '--no-tags', remote, notesRef + ':' + privateRef)
      try {
        const previous = readEnvelope(root, privateRef, envelope.payload.head)
        const { issuedAt: beforeTime, previousNotesSha: beforeParent, ...before } = previous.payload
        const { issuedAt: afterTime, previousNotesSha: afterParent, ...after } = envelope.payload
        const publicKey = signers[previous.payload.keyId]
        const parent = noteParent(root, privateRef, envelope.payload.head)
        if (publicKey && beforeParent === parent && digest(before) === digest(after) && beforeTime <= afterTime && beforeTime >= afterTime - 7 * 86400000 &&
            verify(null, Buffer.from(JSON.stringify(previous.payload)), createPublicKey(publicKey), Buffer.from(previous.signature, 'base64')))
          return { status: 'reused', issuedAt: previous.payload.issuedAt }
      } catch { /* Missing, malformed or untrusted notes are replaced by the new signed result, never accepted. */ }
    }
    const inputGit = (args, input) => execFileSync('git', args, {
      cwd: root, input, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe']
    }).trim()
    // Keep a flat, owned note tree. Git's automatic fanout must not look like a new receipt version.
    const entries = new Map()
    if (observed) for (const line of git(root, 'ls-tree', privateRef).split('\n').filter(Boolean)) {
      const match = /^100644 blob ([a-f0-9]{40})\t([a-f0-9]{40})$/.exec(line)
      if (!match) throw new Error('回执引用含非受管对象，拒绝覆盖。')
      entries.set(match[2], match[1])
    }
    if (entries.size > 10000) throw new Error('回执引用超过受管上限。')
    entries.set(envelope.payload.head, inputGit(['hash-object', '-w', '--stdin'], JSON.stringify(envelope)))
    const tree = inputGit(['mktree'], [...entries].sort(([a], [b]) => a.localeCompare(b)).map(([head, blob]) => `100644 blob ${blob}\t${head}\n`).join(''))
    const commit = inputGit(['commit-tree', tree, ...(observed ? ['-p', observed] : [])], 'Publish signed local verification result\n')
    git(root, 'update-ref', privateRef, commit)
    // The hook only exempts a notes-only push; mixed source/notes updates still require local validation.
    git(root, 'push', remote, privateRef + ':' + notesRef)
    return { status: 'published', issuedAt: envelope.payload.issuedAt }
  } catch (error) { primary = error; throw error }
  finally {
    try { git(root, 'update-ref', '-d', privateRef) }
    catch (error) { throw primary ? new AggregateError([primary, error], '回执发布及私有引用清理失败') : error }
  }
}

/** Other PRs may update the shared ref; bind the parent of this head's last note change, not the ref tip. */
export function noteParent(root, ref, head) {
  const version = git(root, 'log', '-1', '--format=%H', ref, '--', head)
  if (!version) throw new Error('回执缺少版本历史。')
  const parents = git(root, 'rev-list', '--parents', '-n', '1', version).split(/\s/)
  if (parents.length > 2) throw new Error('回执历史不允许混合合并。')
  return parents[1] ?? null
}

export function readEnvelope(root, ref, head) {
  const text = git(root, 'notes', '--ref=' + ref, 'show', head)
  if (Buffer.byteLength(text) > 65536) throw new Error('本地回执超过 64 KiB。')
  return JSON.parse(text)
}
