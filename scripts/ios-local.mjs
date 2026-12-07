import { nativeEnvironment } from './lib/ios-evidence-inputs.mjs'
import { captureReadiness, assertReadinessManifest, writeReadiness, verifyReadiness } from './lib/ios-push-readiness.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { git, prepareLocalGate, sealEvidence, publishEnvelope, notesRef, requiredLocalSuites, pushSourceBranch, refreshPullRequest } from './lib/ios-local-delivery.mjs'
import { registryBlock, registryDocumentation } from './lib/ios-ci-docs.mjs'
import { createSigner, loadSigner } from './lib/ios-local-signing.mjs'
import { createPlan, registry, remoteSuite } from './lib/ios-ci-plan.mjs'
import { resultsDirectory, reconcile } from './lib/ios-ci-run.mjs'
import { executeLocalGroup } from './lib/ios-local-delivery.mjs'
import { writeJson } from './lib/ios-verification.mjs'
import { errorMessage } from './lib/ios-errors.mjs'
import { installLocalHooks, managedHookOrigin } from './lib/ios-local-hooks.mjs'
import { manualRequirement, readManualAcceptance } from './lib/ios-manual-acceptance.mjs'

const root = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'))
const gitDirectory = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir')
const configFile = path.join(gitDirectory, 'codex/local-gate.json')
const readConfig = () => {
  if (!fs.existsSync(configFile)) throw new Error('尚未安装本地门禁：运行 npm run setup:local -- --base codex/offline-ios-app。')
  if (!fs.lstatSync(configFile).isFile() || fs.realpathSync(configFile) !== configFile) throw new Error('本地门禁配置不能为链接。')
  const c = JSON.parse(fs.readFileSync(configFile, 'utf8'))
  if (!/^[\w.-]+\/[\w.-]+$/.test(c.repository ?? '') || !/^[\w.-]+$/.test(c.remote ?? '') ||
      typeof c.remoteUrl !== 'string' || !c.remoteUrl || !/^[\w][\w./-]*$/.test(c.base ?? '') || c.base.includes('..')) throw new Error('本地门禁仓库/分支配置无效。')
  if (c.previousHooks && path.resolve(root, c.previousHooks) === path.join(root, '.githooks')) throw new Error('既有 hook 指向受管入口自身，拒绝递归。')
  return c
}
const gh = args => execFileSync('gh', args, { cwd: root, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const baseSha = (config, fetch = false) => {
  if (fetch) git(root, 'fetch', '--no-tags', config.remote, `refs/heads/${config.base}:refs/remotes/${config.remote}/${config.base}`)
  return git(root, 'rev-parse', `refs/remotes/${config.remote}/${config.base}^{commit}`)
}

/** Keep existing hooks in their original directory, propagating refusal before the managed hook runs. */
function previousHook(config, hook, args, input) {
  if (!config.previousHooks) return
  const file = path.resolve(root, config.previousHooks, hook)
  if (!fs.existsSync(file)) return
  try { fs.accessSync(file, fs.constants.X_OK) } catch { return }
  const child = spawnSync(file, args, { cwd: root, input, killSignal:'SIGKILL', stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'] })
  if (child.error || child.status !== 0) throw new Error('既有 Git hook 拒绝：' + hook)
}

function checkStagedRegistry() {
  const names = git(root, 'diff', '--cached', '--name-only', '-z').split('\0')
  if (!names.some(n => ['config/ios-ci.json', 'agent-works/testing/guide.md', 'scripts/lib/ios-ci-docs.mjs'].includes(n))) return
  const r = registry(root, JSON.parse(git(root, 'show', ':config/ios-ci.json')))
  const text = git(root, 'show', ':agent-works/testing/guide.md')
  const block = registryBlock(r, remoteSuite)
  if (!text.includes(block) || text.split('<!-- ios-ci-registry:start -->').length !== 2 || text.split('<!-- ios-ci-registry:end -->').length !== 2)
    throw new Error('暂存区的套件生成文档与登记不一致；生成并暂存后再提交。')
}

function assertPublicationIdentity(config, identity) {
  if (JSON.stringify(readinessIdentity(config)) !== JSON.stringify(identity))
    throw new Error('签发期间提交、基线、分支、远端或环境已变化；保留原记录，重新准备推送。')
}

function assertPublicationSourceIdentity(config, identity) {
  if ('environment' in identity) assertCleanPublication()
  if (Object.entries(publicationSourceIdentity(config)).some(([key, value]) => value !== identity[key]))
    throw new Error('签发期间提交、基线、分支或远端已变化；保留原记录，重新准备推送。')
}

function publishDeep(config, prepared, identity) {
  assertPublicationSourceIdentity(config, identity)
  const { head, base, tree } = identity
  const required = requiredLocalSuites(root, base, head)
  const manual = manualRequirement(root, base, head)
  let failureMessage, validUntil
  if (required.length || manual.required) {
    let manualAcceptance, manualError
    try { manualAcceptance = readManualAcceptance(root, manual, { [config.signer.keyId]: config.signer.publicKey }) }
    catch (error) { manualError = errorMessage(error) }
    const previousNotesSha = git(root, 'ls-remote', config.remote, notesRef).split(/\s/)[0] || null
    const envelope = sealEvidence(root, base, config.repository, config.signer.keyId, loadSigner(config.signer), Date.now(), {
      publishFailure: true, previousNotesSha, manualAcceptance, manualError, prepared
    })
    assertPublicationSourceIdentity(config, identity)
    if (envelope.payload.head !== head || envelope.payload.base !== base || envelope.payload.tree !== tree)
      throw new Error('签发记录与固定提交/基线不一致；拒绝发布。')
    const published = publishEnvelope(root, config.remote, envelope, { [config.signer.keyId]: config.signer.publicKey })
    assertPublicationSourceIdentity(config, identity)
    validUntil = published.issuedAt + 7 * 86400000
    if (envelope.payload.status !== 'passed') failureMessage = manualError || '本地专项缺失或失效：' + envelope.payload.suites.filter(s => s.status !== 'passed').map(s => s.name).join(', ')
  }
  if (failureMessage) {
    let publication
    try { refreshPullRequest(root, config, { source: identity }) } catch (error) { publication = error }
    const failure = new Error(failureMessage + '；运行 npm run verify:local，仅补缺失专项。')
    throw publication ? new AggregateError([failure, publication], '本地漏验且远端失败刷新受阻') : failure
  }
  return { validUntil }
}

const readinessFile = path.join(gitDirectory, 'codex/push-readiness.json')
function assertCleanPublication() {
  if (git(root, 'status', '--porcelain', '--untracked-files=normal')) throw new Error('推送快验要求干净提交。')
}
function publicationSourceIdentity(config) {
  const notes = spawnSync('git', ['rev-parse','--verify','--quiet',notesRef], {cwd:root,encoding:'utf8',timeout:30000})
  if (![0,1].includes(notes.status)) throw new Error('无法核对本地 notes 身份。')
  const remote = git(root, 'remote', 'get-url', '--push', config.remote)
  if (remote !== config.remoteUrl) throw new Error('签发远端与受管仓库不符。')
  const head = git(root, 'rev-parse', 'HEAD')
  // Earlier caches did not prove that a required same-head refresh had been requested.
  return { publicationProtocol: 2, head, tree: git(root, 'rev-parse', head + '^{tree}'),
    branch: git(root, 'branch', '--show-current'), base: baseSha(config), repository: config.repository,
    remote, keyId: config.signer.keyId,
    notes: notes.status === 0 ? notes.stdout.trim() : null }
}
function readinessIdentity(config) {
  assertCleanPublication()
  return { ...publicationSourceIdentity(config), environment: nativeEnvironment() }
}
function needsPublication(config, { base = baseSha(config), head = git(root, 'rev-parse', 'HEAD') } = {}) {
  return requiredLocalSuites(root, base, head).length > 0 || manualRequirement(root, base, head).required
}
const gateCache = (config, write = false) => config.signer?.publicKey ? {
  file: path.join(gitDirectory, 'codex/deep-readiness.json'), publicKey: config.signer.publicKey,
  ...(write ? {privateKey:()=>loadSigner(config.signer)} : {})
} : undefined

function preparePublication(config, preparedGate) {
  // Fetch and publish before opening the source push connection. A valid preparation is reused.
  baseSha(config, true)
  const source = publicationSourceIdentity(config)
  if (!needsPublication(config, source)) {
    assertPublicationSourceIdentity(config, source)
    return { prepared: false, refreshed: false, identity: source }
  }
  const identity = { ...source, environment: nativeEnvironment() }
  assertPublicationSourceIdentity(config, identity)
  let reused = false
  try {
    verifyReadiness(root, readinessFile, identity, config.signer.publicKey)
    reused = true
  } catch { /* A cache miss requires real reconciliation; it never clears a negative. */ }
  if (reused) {
    assertPublicationIdentity(config, identity)
    return { prepared: false, refreshed: false, identity }
  }
  assertPublicationSourceIdentity(config, identity)
  const gate = preparedGate ?? prepareLocalGate(root, identity.base, {cache:gateCache(config,true)})
  const prepared = captureReadiness(root, () => { fs.readFileSync(configFile); fs.readFileSync(path.join(root, 'config/ios-ci.json')); return publishDeep(config, gate, identity) })
  // Commit the preparation only after refreshing an existing same-head PR.
  // A push failure or process interruption cannot leave a reusable cache hiding an unsent request.
  const refreshed = refreshPullRequest(root, config, { source: identity })
  assertPublicationSourceIdentity(config, identity)
  const privateKey = loadSigner(config.signer)
  assertPublicationIdentity(config, identity)
  assertReadinessManifest(root, prepared.manifest)
  writeReadiness(readinessFile, identity, prepared.manifest, privateKey, {validUntil:prepared.result.validUntil})
  assertPublicationSourceIdentity(config, identity)
  return { prepared: true, refreshed, identity }
}

async function main() {
  if (process.env.GITHUB_ACTIONS === 'true') throw new Error('本地开发/签名入口不能在远端运行。')


  const [mode, ...args] = process.argv.slice(2)
  if (mode === 'setup') {
    if (args.length !== 2 || args[0] !== '--base' || !/^[\w][\w./-]*$/.test(args[1]) || args[1].includes('..'))
      throw new Error('用法：setup --base 已核实的目标分支。')
    let config
    if (fs.existsSync(configFile)) config = readConfig()
    else {
      const previous = spawnSync('git', ['config', '--path', '--get', 'core.hooksPath'], { cwd: root, encoding: 'utf8' })
      if (![0, 1].includes(previous.status)) throw new Error('无法读取已有 hooks 配置。')
      if (previous.stdout.trim() && managedHookOrigin(root, gitDirectory, previous.stdout.trim())) throw new Error('已有受管 hook 但缺少配置，先核对归属。')
      config = { schema: 1, base: args[1], remote: 'origin', repository: JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner'])).nameWithOwner,
        remoteUrl: git(root, 'remote', 'get-url', '--push', 'origin'),
        previousHooks: previous.stdout.trim() || path.join(gitDirectory, 'hooks'), signer: createSigner() }
      if (config.previousHooks === '.githooks') throw new Error('已有受管 hook 但缺少配置，先核对归属。')
      fs.mkdirSync(path.dirname(configFile), { recursive: true, mode: 0o700 })
      writeJson(configFile, config)
    }
    if (config.base !== args[1]) throw new Error('已安装门禁的目标分支不同，不能隐式切换。')
    baseSha(config, true)
    // Read-modify-write only the public signer map, preserving other authorized developers.
    let signers = {}
    const response = spawnSync('gh', ['api', `repos/${config.repository}/actions/variables/IOS_LOCAL_EVIDENCE_SIGNERS`], { cwd: root, encoding: 'utf8', timeout: 30000 })
    if (response.status === 0) signers = JSON.parse(JSON.parse(response.stdout).value)
    else if (!response.stdout.includes('"status":"404"') && !response.stdout.includes('"status": "404"')) throw new Error('无法读取远端公钥登记。')
    signers[config.signer.keyId] = config.signer.publicKey
    gh(['variable', 'set', 'IOS_LOCAL_EVIDENCE_SIGNERS', '--repo', config.repository, '--body', JSON.stringify(signers)])
    installLocalHooks(root, gitDirectory, configFile, config)
    console.log('本地 hook 与公钥登记已安装；私钥仅在本机钥匙串。')
    return
  }
  const config = readConfig()
  if (['pre-commit', 'post-commit', 'pre-push'].includes(mode)) {
    const input = mode === 'pre-push' ? fs.readFileSync(0, 'utf8') : undefined
    previousHook(config, mode, args, input)
    if (mode === 'pre-commit') { checkStagedRegistry(); console.log('提交轻量检查通过；未启动模拟器。'); return }
    if (mode === 'post-commit') {
      const base = baseSha(config), head = git(root, 'rev-parse', 'HEAD'), required = requiredLocalSuites(root, base, head)
      const manual = manualRequirement(root, base, head)
      writeJson(path.join(gitDirectory, 'codex/local-candidate.json'), {
        head, base, required: required.map(s => s.name), manual,
        status: required.length || manual.required ? 'pending-verification' : 'not-required'
      })
      console.log('提交已保存；本地专项：' + (required.map(s => s.name).join(', ') || '不适用') +
        '；人工真机验收：' + (manual.required ? '推送前必需' : '不适用') + '。未启动设备。')
      return
    }
    const updates = input.trim().split('\n').filter(Boolean).map(line => line.split(/\s+/))
    if (args[0] !== config.remote || args[1] !== config.remoteUrl || args[1] !== git(root, 'remote', 'get-url', '--push', config.remote)) throw new Error('推送目标与受管仓库不符。')
    if (updates.length && updates.every(row => row.length === 4 && row[2] === notesRef)) return
    if (updates.some(row => row[2] === 'refs/heads/' + config.base)) throw new Error('目标主线须通过 PR。')
    const live = updates.filter(row => !/^0{40}$/.test(row[1]))
    if (!live.length) return
    const head = git(root, 'rev-parse', 'HEAD')
    if (live.some(row => row.length !== 4 || !row[2].startsWith('refs/heads/') || row[1] !== head || row[2] === 'refs/heads/' + config.base))
      throw new Error('受管推送仅接受当前功能分支 HEAD；目标主线须通过 PR。')
    if (needsPublication(config)) verifyReadiness(root, readinessFile, readinessIdentity(config), config.signer.publicKey)
    console.log('推送前本地必需专项核验通过；没有重复测试。')
    return
  }
  if (args.length) throw new Error('该本地命令不接受额外参数。')
  if (mode === 'status') {
    const base = baseSha(config), manual = manualRequirement(root, base)
    let result
    try { result = prepareLocalGate(root, base, {cache:gateCache(config),readOnly:true}).result }
    catch (error) {
      result = {status:'not-verified',error:errorMessage(error),suites:requiredLocalSuites(root,base,git(root,'rev-parse','HEAD'))
        .map(suite=>({suite:suite.name,status:'unchecked'}))}
    }
    result.manualAcceptance = { required: manual.required, status: manual.required ? 'pending' : 'not-required' }
    try {
      readManualAcceptance(root, manual, { [config.signer.keyId]: config.signer.publicKey })
      if (manual.required) result.manualAcceptance.status = 'passed'
    } catch (error) {
      result.status = 'incomplete';
      result.manualAcceptance.error = errorMessage(error)
    }
    console.log(JSON.stringify(result, null, 2));
    return
  }
  if (mode === 'verify') {
    const base = baseSha(config, true)
    let gate = prepareLocalGate(root, base, {cache:gateCache(config,true)})
    let executed = false
    for (const name of gate.missing) {
      const coverage = gate.result.suites.find(row => row.suite === name)
      if (coverage?.proofs?.length) throw new Error('专项已有有效局部证据，不自动重复整组：' + name +
        '；仅补缺项及其必要前置：' + [...(coverage.missingCases ?? []), ...(coverage.missingPreparation ?? [])].join(', '))
      const plan = createPlan(root, name), directory = resultsDirectory(root, '.local/ios/tmp/ai-agent/ios-ci-local-' + randomUUID(), true)
      writeJson(path.join(directory, 'ci-plan.json'), plan)
      executed = true
      await executeLocalGroup(root, directory, 'macos')
      const result = reconcile(root, directory)
      if (result.status !== 'passed') throw new Error('本地专项未通过：' + name)
    }
    if (executed) gate = prepareLocalGate(root, base, {cache:gateCache(config,true)})
    if (gate.result.status !== 'passed') throw new Error(gate.result.error)
    readManualAcceptance(root, manualRequirement(root, base), { [config.signer.keyId]: config.signer.publicKey })
    if (!git(root, 'status', '--porcelain', '--untracked-files=normal')) preparePublication(config, gate)
    console.log('必需本地专项通过；有效证据已复用。'); return
  }
  if (mode === 'push') {
    const branch = git(root, 'branch', '--show-current')
    if (!branch || branch === config.base) throw new Error('请在功能分支推送，目标主线须通过 PR。')
    const { prepared, refreshed, identity } = preparePublication(config)
    const { updated } = pushSourceBranch(root, config, { source: identity })
    console.log(updated ? '功能分支推送完成；可信核验由 PR 事件自动触发，未重复请求。' :
      refreshed ? '源码未变；已请求本次记录更新的可信核验。' :
      prepared ? '源码未变；当前没有匹配本提交的 PR，未请求刷新。' : '源码及待刷新记录未变；未重复请求可信核验。')
    return
  }
  throw new Error('用法：ios-local setup --base BRANCH | status | verify | push。')
}
try { await main() } catch (error) { console.error(errorMessage(error)); process.exitCode = 1 }
