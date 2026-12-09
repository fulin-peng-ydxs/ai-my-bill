import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { uiScenarios, uiCases, nativeCases, selection,capacityScenarios,recoveryScenarios } from './ios-debug.mjs'
import { contentHash, generated } from './ios-cache.mjs'
import { scriptSkipPolicy } from './ios-test-reports.mjs'
import { assertNpmSources } from './ios-ci.mjs'
import { measurementInputs } from './ios-evidence-inputs.mjs'
import { relevantChange, suiteMeasurement } from './ios-measurement-scope.mjs'
import { equivalentSuiteInputs } from './ios-equivalent-evidence.mjs'
import { retiredStyleChanges } from './ios-retired-styles.mjs'
import { testOnlyDependencyChange } from './ios-dependency-inputs.mjs'
import { testOnlyAppChanges, linuxOnlyToolTest } from './ios-check-selection.mjs'
import { toolModules, selectedToolModules } from './ios-tool-modules.mjs'
import { withMeasuredPlanSource } from './ios-touch-inputs.mjs'
import { refineValidationSuites, latestDeliveryBaseline, validationInput, appearanceInput, appearanceTestChange, versionMetadataOnly, unusedTestSources } from './ios-validation-policy.mjs'
import { scriptTestFiles } from './ios-script-files.mjs'
import { swiftRoutingInput, swiftMethodRemainder } from './ios-swift-selection.mjs'

export const digest = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest('hex')
export const registryPath = 'config/ios-ci.json'
const deliveryMetadataInputs = ['DESIGN.md', 'AGENTS.md', 'README.md', 'agent-works/testing',
  'agent-works/architecture/environment-configuration.md']
export const deliveryMetadataPath = file => deliveryMetadataInputs.some(input =>
  file === input || file.startsWith(input + '/'))

/** 远端常规检查不启动模拟器，也不接管真机签名/安装。 */
export const remoteSuite = suite => ['secrets','quality','check','engineering','audit'].includes(suite.kind)

/** Routing and descriptions do not change an audit/lint execution. Common/tool
 * checks still bind their complete inputs because their tests consume that data.
 */
export function suitePlanMeasurement(root, suite, source, range) {
  if (suite.kind === 'secrets') {
    const files = [...new Set(git(root, 'ls-files', '-co', '--exclude-standard', '-z').split('\0').filter(Boolean))].sort()
    return digest([suite.name === 'secrets-history' ? source.commit : null, range ?? null, contentHash(root, files)])
  }
  if (suite.kind === 'audit') return contentHash(root, ['app/package-lock.json',
    'app/ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved',
    'scripts/lib/ios-audit.mjs'])
  if (suite.kind === 'quality') return contentHash(root, ['.github/workflows', '.github/actionlint.yaml',
    '.github/actionlint.yml', 'scripts/lib/ios-security.py'])
  // 文档是这些检查的执行输入；不能沿用故意排除交付说明的原生测量摘要。
  if (suite.kind === 'check' && ['document-contracts', 'design-contract'].includes(suite.check)) return digest([measurementInputs(root),
    contentHash(root, git(root, 'ls-files', '-co', '--exclude-standard', '-z').split('\0')
      .filter(file => /\.md$/i.test(file))), contentHash(root, ['.github/workflows']), range ?? null])
  if (registry(root).validationScope === 1 && remoteSuite(suite)) {
    if (suite.check === 'app-test-suite') return validationInput(root, 'app-tests')
    if (suite.check === 'app-engineering') return digest([validationInput(root, 'app-tests'),
      validationInput(root, 'production'), validationInput(root, 'native-driver')])
    if (suite.check === 'script-module' || ['script-tests', 'script-tests-macos'].includes(suite.check))
      return validationInput(root, 'scripts', suite.module ?? suite.check)
  }
  if (remoteSuite(suite)) return measurementInputs(root)
  return suiteMeasurement(root, suite)
}

const executionDefinition = ({ description, ...definition }) => definition
const git = (root, ...args) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    stdio: ['ignore', 'pipe', 'pipe']
  })

/** 登记只描述现有执行器和场景，不接受任意 Shell，也不注册尚未实现的交付能力。 */
export function registry(root, document) {
  const r = document ?? JSON.parse(fs.readFileSync(path.join(root, registryPath), 'utf8'))
  if (r.validationScope !== undefined && r.validationScope !== 1) throw new Error('验证风险策略版本未知。')
  if (r.validationScope === 1 && (!Array.isArray(r.maintenancePerformancePaths) || !r.maintenancePerformancePaths.length ||
      r.maintenancePerformancePaths.some(file => typeof file !== 'string' || !file.startsWith('app/') || file.includes('..'))))
    throw new Error('维护发布性能影响范围无效。')
  if (r.schema !== 1 || !r.suites || !r.profiles || !Array.isArray(r.rules))
    throw new Error('CI 登记结构无效。')
  if (r.ciBootScope !== undefined && ![1, 2].includes(r.ciBootScope))
    throw new Error('CI 启动投影版本无效。')
  if (r.ciCheckScope !== undefined && ![1, 2, 3].includes(r.ciCheckScope))
    throw new Error('CI 常规选测版本无效。')
  if (r.ciCheckScope === 3) toolModules(r)
  scriptSkipPolicy(r)
  const names = Object.keys(r.suites)
  const validateNames = (values) => {
    if (
      !Array.isArray(values) ||
      !values.length ||
      new Set(values).size !== values.length ||
      values.some((n) => !names.includes(n))
    )
      throw new Error('CI 登记含未知、重复或空套件。')
  }
  for (const [name, s] of Object.entries(r.suites)) {
    if (
      !/^[a-z][a-z0-9-]*$/.test(name) ||
      !['linux', 'macos'].includes(s.runner) ||
      !s.description ||
      !['secrets', 'quality', 'check', 'engineering', 'full', 'ui', 'native', 'audit','scenario','installation','environment'].includes(s.kind) ||
      (s.kind === 'check' && (!['script-tests','script-tests-macos','document-contracts','design-contract','app-test-suite','app-engineering','script-module'].includes(s.check) ||
        s.check === 'script-tests-macos' && s.runner !== 'macos' ||
        ['document-contracts','design-contract','app-test-suite','app-engineering','script-module'].includes(s.check) && s.runner !== 'linux' ||
        s.check === 'script-module' && !r.toolModules?.[s.module])) ||
      (s.kind === 'engineering' && !['common', 'ios-build'].includes(s.mode)) ||
      (s.kind === 'full' && !['ios-smoke', 'ios-touch'].includes(s.mode)) ||
      (s.kind === 'ui' &&
        (s.case
          ? !uiCases.some((name) => s.case === 'DictionaryUITests/DictionaryTouchTests/' + name) ||
            Boolean(s.scenario)
          : !Object.hasOwn(uiScenarios, s.scenario))) ||
      (s.kind === 'native' && (!s.case || !nativeCases.some(name => s.case === 'NativeTests/NativeSqliteTests/' + name) || s.scenario)) ||
      (s.kind === 'scenario' && ![...recoveryScenarios,...capacityScenarios.filter(x=>/^scale-\d+$/.test(x))].includes(s.scenario)) ||
      ((['full', 'ui','native','scenario','installation','environment'].includes(s.kind) || s.mode === 'ios-build') && s.runner !== 'macos')
    )
      throw new Error('CI 套件定义无效：' + name)
  }
  for (const p of ['scripts','common', 'app', 'final']) validateNames(r.profiles[p])
  validateNames(r.changeBase)
  if (!r.changeBase.some(name => r.suites[name].kind === 'secrets') || !r.changeBase.some(name => r.suites[name].kind === 'quality'))
    throw new Error('CI 变更范围缺少必需 secret/quality 门禁。')
  validateNames(r.onDemandSuites)
  const onDemand = names.filter(name => (r.suites[name].kind === 'full' && r.suites[name].mode === 'ios-touch') ||
    r.suites[name].kind === 'installation' ||
    (r.suites[name].kind === 'scenario' && /^scale-\d+$/.test(r.suites[name].scenario)))
  if (JSON.stringify([...r.onDemandSuites].sort()) !== JSON.stringify(onDemand.sort()))
    throw new Error('CI 按需套件必须且仅包含完整触摸、容量和手动安装。')
  for (const rule of [...r.rules,...(r.unknownSource ? [r.unknownSource] : [])]) {
    if (
      !Array.isArray(rule.paths) ||
      !rule.paths.length ||
      (rule.exclude && !Array.isArray(rule.exclude)) ||
      [...rule.paths, ...(rule.exclude ?? [])].some(
        (p) => typeof p !== 'string' || p.startsWith('/') || p.includes('..')
      )
    )
      throw new Error('CI 影响路径无效。')
    validateNames(rule.suites)
  }
  for (const [name, values] of Object.entries(r.supersedes)) {
    validateNames([name])
    validateNames(values)
    if (
      values.some(
        (n) =>
          r.suites[n].runner !== r.suites[name].runner ||
          !(
            (r.suites[name].kind === 'engineering' && r.suites[n].kind === 'check' &&
              ['script-tests', 'script-tests-macos', 'script-module'].includes(r.suites[n].check)) ||
            (r.suites[name].kind === 'check' && r.suites[name].check === 'script-tests' &&
              r.suites[n].kind === 'check' && r.suites[n].check === 'script-module') ||
            (r.suites[name].mode === 'ios-touch' && r.suites[n].kind === 'ui')
          )
      )
    )
      throw new Error('CI 套件替代不能省略不同平台或未覆盖的门禁。')
  }
  const registeredCases = new Set(
    Object.values(r.suites)
      .filter((s) => s.kind === 'ui')
      .flatMap((s) => selection(s.case ? '--case' : '--scenario', s.case ?? s.scenario, []).cases)
  )
  if (
    uiCases.some((name) => !registeredCases.has('DictionaryUITests/DictionaryTouchTests/' + name))
  )
    throw new Error('UI 单用例或场景尚未登记，新增用例不能只由最终范围兜底。')
  const swift = fs.readFileSync(
    path.join(root, 'app/ios/App/UITests/DictionaryTouchTests.swift'),
    'utf8'
  )
  const discovered = [...swift.matchAll(/^\s*func\s+(test\w+)\s*\(/gm)].map((match) => match[1])
  if (discovered.some(name => !registeredCases.has('DictionaryUITests/DictionaryTouchTests/' + name)))
    throw new Error('Swift UI 新用例未接入局部选择器及套件登记。')
  // 固定候选的最小能力不由可编辑登记任意降级；变更专项和单套件不会生成完整候选。
  for (const [profile, required] of Object.entries({
    scripts: ['secrets', 'quality', 'script-linux', 'script-macos'],
    common: ['secrets','quality','common','ios-build','audit'],
    app: ['secrets', 'quality', 'common', 'ios-build', 'ios-smoke'],
    final: ['secrets', 'quality', 'common', 'ios-build', 'ios-smoke', 'ios-touch', 'audit','scale-10000','scale-100000']
  })) {
    const selected = selectSuites(r, profile)
    for (const key of required)
      if (
        !selected.some(
          (s) =>
            s.kind === key ||
            s.mode === key ||
            (s.kind === 'scenario' && s.scenario === key) ||
            (key === 'script-linux' && s.kind === 'check' && s.check === 'script-tests' && s.runner === 'linux') ||
            (key === 'script-macos' && s.kind === 'check' && ['script-tests','script-tests-macos'].includes(s.check) && s.runner === 'macos')
        )
      )
        throw new Error('CI 固定范围缺少必需门禁：' + profile + '/' + key)
  }
  return r
}

/** 与 Git 一致按删除+新增处理改名；本地改动和新文件参与选择，未知范围明确拒绝。 */
export function changedPaths(root, base, head) {
  for (const sha of [base, head]) {
    if (!/^[a-f0-9]{40}$/i.test(sha ?? '') || /^0+$/.test(sha))
      throw new Error('change 必须提供可核实的完整 base/head SHA。')
    git(root, 'cat-file', '-e', sha + '^{commit}')
  }
  const committed = git(root, 'diff', '--no-renames', '--name-only', '-z', base, head, '--')
  const working = git(root, 'diff', '--no-renames', '--name-only', '-z', head, '--')
  const added = git(root, 'ls-files', '--others', '--exclude-standard', '-z')
  return [...new Set((committed + working + added).split('\0').filter(Boolean))].sort()
}

/** 摘要不绑定绝对工作目录或主机；同一提交可在 Linux/macOS 对账，未提交输入仍受保护。 */
export function sourceIdentity(root) {
  const files = git(
    root,
    'ls-files',
    '-co',
    '--exclude-standard',
    '-z',
    '--',
    'app',
    'scripts',
    '.github',
    '.githooks',
    registryPath,
    'config/ios-release.json',
    'config/ios-release-baseline.json',
    'config/ios-simulator-performance.json',
    'config/ios-security-exceptions.json',
    'config/ios-artifacts.json',
    'package.json',
    '.nvmrc',
    ...deliveryMetadataInputs
  )
    .split('\0')
    .filter(Boolean)
  const hash = createHash('sha256')
  for (const file of [...new Set(files)].sort()) {
    hash.update(file + '\0')
    const absolute = path.join(root, file)
    let stat
    try {
      stat = fs.lstatSync(absolute)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      hash.update('missing')
      continue
    }
    if (!stat.isFile()) throw new Error('CI 输入不是普通文件：' + file)
    hash.update(String(stat.mode & 0o111) + '\0')
    hash.update(fs.readFileSync(absolute))
  }
  // 运行时消费的 App 源码即使被本机 Git 忽略也必须绑定；复用构建缓存的生成物排除规则。
  hash.update(
    contentHash(
      root,
      ['app/src', 'app/public', 'app/native-tests', 'app/test-support', 'app/ios/App'],
      generated
    )
  )
  return { commit: git(root, 'rev-parse', 'HEAD').trim(), hash: hash.digest('hex') }
}

/** 选中的专项可有多条理由；完整 touch 覆盖局部 UI，但局部不会反向替代完整。 */
export function selectSuites(r, profile, files = [], {execution, changes, root}={}) {
  if (!['release', 'change', 'pull-request', ...Object.keys(r.profiles), ...Object.keys(r.suites)].includes(profile))
    throw new Error('未知 CI 范围。')
  const change = ['release', 'change', 'pull-request'].includes(profile)
  const retired = change ? retiredStyleChanges(root, files, changes) : new Set()
  const dependencies = new Map(files.filter(file => ['app/package.json', 'app/package-lock.json'].includes(file) && changes?.has(file))
    .map(file => [file, testOnlyDependencyChange(file, changes.get(file).before, changes.get(file).after, { root, changes })]))
  // Capability is policy-local: an older base keeps its original requirements.
  const refineChecks = [2, 3].includes(r.ciCheckScope)
  const testsOnly = change && refineChecks && testOnlyAppChanges(files, changes, root, dependencies)
  const chosen = new Set(change ? r.changeBase : (r.profiles[profile] ?? [profile]))
  const reasons = Object.fromEntries([...chosen].map((n) => [n, [profile]]))
  if (change)
    for (const rule of r.rules) {
      const hits = files.filter(
        (file) =>
          rule.paths.some((pattern) => path.matchesGlob(file, pattern)) &&
          !(rule.exclude ?? []).some((pattern) => path.matchesGlob(file, pattern))
      )
      if (hits.length)
        for (const name of rule.suites) {
          const matched = remoteSuite(r.suites[name]) && r.suites[name].mode !== 'ios-build'
            ? hits : hits.filter(file => !retired.has(file) && relevantChange(r.suites[name], file, changes, root, dependencies, r.ciBootScope ?? 1))
          const relevant = refineChecks && r.suites[name].kind === 'check' && r.suites[name].runner === 'macos' &&
              ['script-tests', 'script-tests-macos'].includes(r.suites[name].check)
            ? matched.filter(file => !linuxOnlyToolTest(r, file, changes?.get(file))) : matched
          if (!relevant.length) continue
          const selected = testsOnly && name === 'app-common' ? 'app-tests' : name
          // A lowered/legacy registry cannot silently replace the full capability.
          if (!r.suites[selected] || selected === 'app-tests' &&
              (r.suites[selected].kind !== 'check' || r.suites[selected].check !== 'app-test-suite' || r.suites[selected].runner !== 'linux'))
            throw new Error('测试专属检查能力未登记。')
          chosen.add(selected)
          reasons[selected] = [...new Set([...(reasons[selected] ?? []), ...relevant])]
        }
    }
  const keyboardChange = change && changes?.get('app/ios/App/UITests/DictionaryTouchTests.swift')
  if (keyboardChange?.before != null && keyboardChange.after != null &&
      (swiftMethodRemainder(keyboardChange.before, 'test00DebugKeyboardReady') !== undefined ||
       swiftMethodRemainder(keyboardChange.after, 'test00DebugKeyboardReady') !== undefined) &&
      swiftRoutingInput(keyboardChange.before, 'test00DebugKeyboardReady') !==
      swiftRoutingInput(keyboardChange.after, 'test00DebugKeyboardReady')) {
    // This existing two-case suite actually runs the shared preparation and its
    // real readback. Keep readiness failures; do not rerun unrelated business groups.
    if (r.suites['ui-dictionary-2']?.kind !== 'ui' ||
        r.suites['ui-dictionary-2'].case !== 'DictionaryUITests/DictionaryTouchTests/test02RenameProduct')
      throw new Error('共享键盘前置缺少已登记的实际验证入口。')
    chosen.add('ui-dictionary-2')
    reasons['ui-dictionary-2'] = [...new Set([...(reasons['ui-dictionary-2'] ?? []),
      'app/ios/App/UITests/DictionaryTouchTests.swift'])]
  }
  if (change && r.unknownSource) {
    const fallback = r.unknownSource
    for (const file of files) {
      // 引用/设计检查不覆盖运行机制，不能取消 App 内未知资源的原生兜底。
      const known = r.rules.some(rule=>rule.suites.some(name=>
        ['full','ui','scenario','installation'].includes(r.suites[name].kind) ||
        r.suites[name].kind === 'engineering' && r.suites[name].mode === 'ios-build') &&
        rule.paths.some(pattern=>path.matchesGlob(file,pattern)) && !(rule.exclude ?? []).some(pattern=>path.matchesGlob(file,pattern)))
      if (!known && fallback.paths.some(pattern=>path.matchesGlob(file,pattern)) && !(fallback.exclude ?? []).some(pattern=>path.matchesGlob(file,pattern)))
        for (const name of fallback.suites) {
          if (!remoteSuite(r.suites[name]) && (retired.has(file) || !relevantChange(r.suites[name], file, changes, root, dependencies, r.ciBootScope ?? 1))) continue
          chosen.add(name);reasons[name]=[...(reasons[name] ?? []),'unknown:'+file]
        }
    }
  }
  if (change && r.ciCheckScope === 3 && root && changes) {
    const appInputs = files.filter(file => file.startsWith('app/'))
    const production = appInputs.some(file => !/\.spec\.ts$/.test(file) && file !== 'app/vitest.config.ts' && dependencies.get(file) !== true)
    // Preserve full/common producers and unresolved test-only fallbacks. Only an
    // App-triggered common route becomes this separate, non-candidate capability.
    if (chosen.has('app-common') && production && appInputs.every(file => changes.has(file) ||
        /\.(?:png|jpe?g|webp|heic|pdf|ttf|woff2?)$/i.test(file)) &&
        (profile === 'release' || reasons['app-common'].every(file => file.startsWith('app/')))) {
      const suite = r.suites['app-engineering']
      if (suite?.kind !== 'check' || suite.check !== 'app-engineering' || suite.runner !== 'linux') throw new Error('App 工程能力未登记。')
      chosen.delete('app-common'); chosen.add('app-engineering')
      reasons['app-engineering'] = reasons['app-common']; delete reasons['app-common']
    }
    const consumers = Object.values(toolModules(r)).flatMap(module => module.consumers)
    if (chosen.has('scripts') || chosen.has('app-engineering') || files.some(file =>
      !(testsOnly && file.startsWith('app/')) && consumers.some(glob => path.matchesGlob(file, glob)))) {
      const selected = selectedToolModules(root, r, files, changes, { testsOnly, triggered: chosen.has('scripts') || chosen.has('app-engineering') })
      if (selected.full) {
        chosen.add('scripts'); reasons.scripts = [...new Set([...(reasons.scripts ?? []), selected.reason])]
      } else {
        chosen.delete('scripts'); delete reasons.scripts
        for (const module of selected.modules) {
          const name = 'tools-' + module
          chosen.add(name); reasons[name] = [...files]
        }
      }
    }
  }
  const appearanceFiles = files.filter(file => appearanceInput(file) && !file.includes('/AppIcon.appiconset/') ||
    appearanceTestChange(file, changes?.get(file)))
  if (change && r.validationScope === 1 && appearanceFiles.length) {
    if (!r.suites['native-appearance']) throw new Error('原生外观能力未登记。')
    chosen.add('native-appearance'); reasons['native-appearance'] = appearanceFiles
  }
  if (profile === 'release') {
    chosen.add('dependency-audit'); reasons['dependency-audit'] = ['release'];
    chosen.add('secrets-history'); reasons['secrets-history'] = ['release'];
  }
  const unusedTests = profile === 'release' && r.validationScope === 1 ? unusedTestSources(root, files, changes) : new Set()
  const performanceFiles = profile === 'release' && r.validationScope === 1 ? files.filter(file =>
    !unusedTests.has(file) && (r.maintenancePerformancePaths.some(pattern => path.matchesGlob(file, pattern)) ||
      dependencies.has(file) && dependencies.get(file) !== true && !versionMetadataOnly(file, changes?.get(file)))) : []
  if (performanceFiles.length) {
    chosen.add('scale-10000'); reasons['scale-10000'] = performanceFiles
  }
  if (['release', 'pull-request'].includes(profile) || (profile==='change' && execution==='local'))
    for (const name of r.onDemandSuites) if (!(name === 'scale-10000' && performanceFiles.length)) chosen.delete(name)
  if (profile==='pull-request' || execution==='remote')
    for (const name of chosen) if(!remoteSuite(r.suites[name]))chosen.delete(name)
  for (const name of chosen) for (const covered of r.supersedes[name] ?? []) chosen.delete(covered)
  return consolidateRecovery(refineValidationSuites(Object.keys(r.suites)
    .filter((name) => chosen.has(name))
    .map((name) => ({ name, ...r.suites[name], reasons: reasons[name] })), files, changes, r.validationScope)
    .filter(s => !(profile === 'release' && s.mode === 'ios-build')))
}

/** Keep routing and the leaf's file set aligned. A named/full run has no change
 * proof, so retain every common-only file; a change run may omit only files
 * proven Linux-only on both sides. Missing/deleted files cannot be executed.
 */
export function requiredMacosTests(root, plan) {
  const r = registry(root), files = scriptTestFiles(root)
  const changes = plan.range ? changeContents(root, plan.files, plan.range.mergeBase ?? plan.range.base) : undefined
  const unknown = !changes || plan.files.some(file => !/\.md$/i.test(file) && !r.commonOnlyScriptFiles.includes(file))
  return files.filter(file => r.commonOnlyScriptFiles.includes(file) &&
    (unknown || plan.files.includes(file) && !linuxOnlyToolTest(r, file, changes.get(file))))
}

/** Fixed semantic coverage, not a registry waiver: ios-smoke requires all three paired recovery stages.
 * Applied after the base/head union as well, so neither policy can erase an uncovered requirement.
 */
export function consolidateRecovery(suites) {
  const native = suites.find(s => s.name === 'native-sqlite' && s.kind === 'full' && s.mode === 'ios-smoke' && s.runner === 'macos')
  if (!native) return suites
  return suites.filter(s => !(s.name === 'recovery' && s.kind === 'scenario' && s.scenario === 'interruption-all' && s.runner === native.runner))
}

/** Keep both policy requirements during a PR; an unmerged registry cannot waive its base's local checks. */
export function requiredLocalFromPolicies(baseRegistry, headRegistry, files, changes, root) {
  const selected = new Map()
  for (const r of [baseRegistry, headRegistry]) {
    for (const suite of selectSuites(r, 'change', files, { execution: 'local', changes, root }).filter(s => !remoteSuite(s))) {
      const { reasons, ...definition } = suite
      const prior = selected.get(suite.name)
      if (prior) {
        const { reasons: priorReasons, ...priorDefinition } = prior
        if (digest(definition) !== digest(priorDefinition)) throw new Error('本地套件定义变化须先完成受控策略升级，不能混用旧定义。')
      }
      selected.set(suite.name, suite)
    }
  }
  return consolidateRecovery([...selected.values()])
}

/** Read blobs as data only; the trusted base verifier never imports or executes PR code. */
export function changeContents(root, files, base, head) {
  const read = (revision, file) => {
    try { return git(root, 'show', revision + ':' + file).toString() }
    catch { return null }
  }
  return new Map(files.filter(file => /\.(?:[cm]?[jt]sx?|vue|css|json|sql|py|sh|html|swift|pbxproj)$/.test(file) ||
    ['scripts/ios-app.mjs', 'scripts/lib/ios-ci-run.mjs', 'app/ios/App/UITests/DictionaryTouchTests.swift'].includes(file))
    .map(file => {
      const absolute = path.join(root, file)
      const after = head ? read(head, file) : fs.existsSync(absolute) && fs.lstatSync(absolute).isFile() &&
        !fs.lstatSync(absolute).isSymbolicLink() ? fs.readFileSync(absolute, 'utf8') : null
      return [file, { before: read(base, file), after }]
    }))
}

export function createPlan(root, profile, { base, head, execution=profile==='pull-request'?'remote':'local', completedPlan } = {}) {
  if(!['local','remote'].includes(execution) || (profile==='pull-request' && execution!=='remote'))throw new Error('CI 执行位置无效。')
  assertNpmSources(JSON.parse(fs.readFileSync(path.join(root, 'app/package-lock.json'), 'utf8')))
  const r = registry(root),
    source = sourceIdentity(root)
  if (profile === 'release' && r.validationScope !== 1) throw new Error('维护发布需要已登记的新验证协议。')
  if(execution==='remote' && !['pull-request','change','scripts','common','dependency-audit'].includes(profile) && !(r.suites[profile] && remoteSuite(r.suites[profile])))
    throw new Error('远端仅运行常规检查；模拟器、完整候选及安装在本地执行。')
  head ??= source.commit
  if (head !== source.commit) throw new Error('被测 head 必须等于当前检出提交。')
  const delivery = profile === 'release' ? latestDeliveryBaseline(root, { completedPlan }) : undefined
  if (delivery) {
    if (execution !== 'local' || base && base !== delivery.commit) throw new Error('发布范围必须使用最新正式交付基线且仅在本机核验。')
    base = delivery.commit
  }
  let files = [], range = null
  if (['release', 'change', 'pull-request'].includes(profile)) {
    files = changedPaths(root, base, head)
    range = { base, head }
    if (profile === 'pull-request') {
      range.mergeBase = git(root, 'merge-base', base, head).trim()
      files = changedPaths(root, range.mergeBase, head)
    }
  }
  const changes = range ? changeContents(root, files, range.mergeBase ?? base) : undefined
  const selectedSuites = selectSuites(r, profile, files,{execution, changes, root})
  // PR already owns regular checks. Maintenance archives consume that actual
  // dual gate instead of running Linux's common suite again on the local Mac.
  const remoteCommon = profile === 'release' ? selectedSuites.filter(s => remoteSuite(s) &&
    !['dependency-audit', 'secrets-history'].includes(s.name)) : []
  const suites = profile === 'release' ? selectedSuites.filter(s => !remoteCommon.includes(s)) : selectedSuites
  const changing=['release','change','pull-request'].includes(profile)
  const localRequired=changing && execution==='remote'
    ? profile === 'pull-request'
      ? requiredLocalFromPolicies(JSON.parse(git(root, 'show', base + ':' + registryPath)), r, files, changes, root)
      : selectSuites(r,'change',files,{execution:'local',changes,root}).filter(s=>!remoteSuite(s)) : []
  const deferred=changing ? selectSuites(r,'change',files,{changes,root}).filter(s=>!suites.some(x=>x.name===s.name)) : []
  const plan = {
    schema: 1,
    measurementFormat: 2,
    profile,
    execution,
    source,
    range,
    ...(delivery ? { deliveryBaseline: delivery } : {}),
    ...(profile === 'release' ? { commonViaPr: true, remoteCommon } : {}),
    registryHash: digest(r),
    measurementInput: measurementInputs(root),
    measurementScopes: Object.fromEntries([...suites, ...localRequired]
      .map(s => [s.name, suitePlanMeasurement(root, s, source, range)])),
    files,
    suites,
    ...(changing ? {deferred,localRequired} : {})
  }
  return { ...plan, id: digest(plan) }
}

/** The network audit is an independent retry unit; it never repeats green Linux checks. */
export const executionGroup = suite => suite.kind === 'audit' ? 'audit' : suite.runner
export function executionMatrix(plan) {
  return { include: [...new Set(plan.suites.map(executionGroup))].map(group => ({
    group, runner: group === 'macos' ? 'xcode-27' : 'ubuntu-latest'
  })) }
}

/** 在执行和总对账时重新规划，不接受手填轻量范围、旧源码或删掉必跑项的计划。 */
export function assertPlan(root, plan) {
  const current = createPlan(root, plan.profile, {...(plan.range ?? {}),execution:plan.execution,
    ...(plan.profile === 'release' ? { completedPlan: plan } : {})})
  if (JSON.stringify(current) !== JSON.stringify(plan))
    throw new Error('CI 计划、源码、登记或变更范围已失效。')
  return current
}

/** Rebind delivery metadata without editing measured reports; legacy or changed execution inputs fail closed. */
export function assertMeasuredPlan(root, plan, suiteName) {
  if (plan.profile === 'release' && !suiteName) return assertPlan(root, plan)
  const { id, ...body } = plan
  const r = registry(root)
  if (plan.measurementFormat !== undefined && plan.measurementFormat !== 2)
    throw new Error('历史测量格式未知，不能推定兼容。')
  if (suiteName && plan.measurementFormat === undefined && r.suites[suiteName]?.kind === 'audit') {
    const suite = plan.suites.find(item => item.name === suiteName)
    const { reasons, name, ...definition } = suite ?? {}
    if (plan.schema !== 1 || plan.execution !== 'local' || id !== digest(body) || !suite ||
        digest(executionDefinition(definition)) !== digest(executionDefinition(r.suites[suiteName])))
      throw new Error('旧审计的原始输入、实际依赖或执行范围已失效。')
    if (!withMeasuredPlanSource(root, plan, source => suitePlanMeasurement(source, suite) === suitePlanMeasurement(root, suite)))
      throw Object.assign(new Error('旧审计的实际依赖或实现已变化。'), {code:'IOS_MEASUREMENT_CHANGED'})
    return plan
  }
  if (suiteName && plan.measurementFormat === 2 && remoteSuite(r.suites[suiteName] ?? {})) {
    const suite = plan.suites.find(s => s.name === suiteName)
    const { reasons, name, ...definition } = suite ?? {}
    if (plan.schema !== 1 || plan.execution !== 'local' || id !== digest(body) || !suite ||
        digest(executionDefinition(definition)) !== digest(executionDefinition(r.suites[suiteName])))
      throw new Error('历史常规检查的实际输入或执行范围已失效。')
    if (plan.measurementScopes?.[suiteName] !== suitePlanMeasurement(root, suite, sourceIdentity(root), plan.range))
      throw Object.assign(new Error('历史常规检查的实际输入已失效。'), {code:'IOS_MEASUREMENT_CHANGED'})
    git(root, 'cat-file', '-e', plan.source.commit + '^{commit}')
    return plan
  }
  // Legacy common plans lack an individual execution binding. Never retrofit a
  // fresh scoped digest into an old receipt to manufacture compatibility.
  if (suiteName && plan.measurementScopes && !remoteSuite(registry(root).suites[suiteName] ?? {})) {
    const suite = plan.suites.find(s => s.name === suiteName)
    const { reasons, name, ...definition } = suite ?? {}
    if (plan.schema !== 1 || plan.execution !== 'local' || id !== digest(body) || !suite ||
        digest(executionDefinition(definition)) !== digest(executionDefinition(r.suites[suiteName])) ||
        !equivalentSuiteInputs(root, suite).includes(plan.measurementScopes[suiteName]))
      throw new Error('历史专项的执行输入或定义已失效。')
    // Old scopes omitted Swift leaves. Recover them only from the verified
    // original whole-input tree, never by adding a new digest to the old report.
    if (suite.kind === 'full' && suite.mode === 'ios-touch' && plan.measurementFormat !== 2 &&
        plan.measurementInput !== measurementInputs(root) && !withMeasuredPlanSource(root, plan, source =>
          contentHash(source, ['app/ios/App/UITests']) === contentHash(root, ['app/ios/App/UITests'])))
      throw new Error('完整触摸的原始 UI 测试输入已变化。')
    git(root, 'cat-file', '-e', plan.source.commit + '^{commit}')
    return plan
  }
  if (plan.schema !== 1 || plan.execution !== 'local' || id !== digest(body) ||
      plan.registryHash !== digest(r) || plan.measurementInput !== measurementInputs(root) ||
      JSON.stringify(plan.suites) !== JSON.stringify(selectSuites(r, plan.profile, plan.files, { execution: 'local' })))
    throw new Error('历史测量的输入、登记或范围已失效；不能重写旧报告。')
  git(root, 'cat-file', '-e', plan.source.commit + '^{commit}')
  return plan
}
