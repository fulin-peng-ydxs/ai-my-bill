import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { scriptTestFiles } from './ios-script-files.mjs'
import { assertScriptReport } from './ios-test-reports.mjs'
import { dependencyAnalysisBudget, moduleLoads } from './ios-dependency-loaders.mjs'
import { dependencyUsage } from './ios-dependency-usage.mjs'

const require = createRequire(new URL('../../app/package.json', import.meta.url))
const digest = text => createHash('sha256').update(text).digest('hex')
const safe = value => typeof value === 'string' && value.length > 0 && !value.startsWith('/') && !value.split('/').includes('..')

/** One registry owns modules. Unknown/new tests stay discoverable by the complete
 * runner; missing or unassigned files prevent change-based narrowing.
 */
export function toolModules(r) {
  if (!r.toolModules || typeof r.toolModules !== 'object' || Array.isArray(r.toolModules) || !Object.keys(r.toolModules).length)
    throw new Error('工具模块登记缺失。')
  const owners = new Set()
  for (const [name, module] of Object.entries(r.toolModules)) {
    const suite = r.suites['tools-' + name]
    if (!/^[a-z][a-z0-9-]*$/.test(name) || !suite || suite.kind !== 'check' || suite.check !== 'script-module' ||
        suite.module !== name || suite.runner !== 'linux' || !Array.isArray(module.tests) || !module.tests.length ||
        !Array.isArray(module.consumers) || !Array.isArray(module.entries) ||
        [...module.consumers, ...module.entries].some(file => !safe(file))) throw new Error('工具模块结构或套件绑定无效：' + name)
    for (const file of module.tests) {
      if (!safe(file) || !/^scripts\/tests\/ios-.*\.test\.mjs$/.test(file) || owners.has(file))
        throw new Error('工具模块测试文件无效或重复：' + file)
      owners.add(file)
    }
  }
  return r.toolModules
}

export function moduleTestFiles(root, r, name) {
  const modules = toolModules(r), actual = scriptTestFiles(root)
  if (!modules[name] || modules[name].tests.some(file => !actual.includes(file))) throw new Error('工具模块缺少真实测试文件。')
  return [...modules[name].tests].sort()
}

/** Static imports are a conservative addition to reviewed CLI/file/config
 * consumers. Analysis reads both sides as data, with a shared bounded budget.
 */
export function selectedToolModules(root, r, files, changes, { testsOnly = false, triggered = false } = {}) {
  const modules = toolModules(r), all = Object.keys(modules), selected = new Set()
  const full = reason => ({ full: true, modules: all, reason })
  if (!root || !changes) return triggered ? full('缺少可核实差异') : { full: false, modules: [] }
  const critical = file => file === 'package.json' || file === '.nvmrc' || file === 'config/ios-ci.json' ||
    file.startsWith('.github/') || file.startsWith('.githooks/') ||
    /^(?:scripts\/lib\/ios-(?:ci(?:-.+)?|tool-modules|script-files|script-module-run|verification|test-reports|common-checks|selected-checks|app-engineering|check-selection|checks|evidence-inputs|processes|process-scope)\.mjs|scripts\/toolchain\.sh)$/.test(file)
  try {
    const actual = scriptTestFiles(root), registered = all.flatMap(name => modules[name].tests)
    if (actual.length !== registered.length || actual.some(file => !registered.includes(file))) return full('新增、删除或未登记测试')
    if (!testsOnly && files.some(file => /^app\/src\/.*\.(?:ts|vue)$/.test(file) && !file.endsWith('.spec.ts')) &&
        ['before', 'after'].some(side => dependencyUsage({ root, changes, side, fileScope: true }).files === null))
      return full('App 构建消费关系未知')
    const budget = dependencyAnalysisBudget(), ts = require('typescript')
    const consumers = Object.fromEntries(all.map(name => [name, [...modules[name].consumers]]))
    // Release fixtures copy the current frozen files/sections as real inputs.
    // Read both policies so removing a pin cannot hide the old consumer.
    if (modules.release) for (const side of ['before', 'after']) {
      const file = 'config/ios-release-baseline.json', absolute = path.join(root, file)
      if (fs.realpathSync(absolute) !== absolute || !fs.lstatSync(absolute).isFile()) throw new Error('发布基线不是普通文件。')
      budget.fileSize(fs.statSync(absolute).size)
      const source = changes.has(file) ? changes.get(file)[side] : fs.readFileSync(absolute, 'utf8')
      budget.source(side + ':' + file, source)
      const policy = JSON.parse(source)
      if (!policy.files || Array.isArray(policy.files) || typeof policy.files !== 'object' ||
          !Array.isArray(policy.frozenSections)) throw new Error('发布消费者基线未知。')
      const paths = [...Object.keys(policy.files), ...policy.frozenSections.map(section => section.file)]
      if (paths.some(file => !safe(file))) throw new Error('发布消费者路径未知。')
      consumers.release.push(...paths)
    }
    const graph = side => {
      const edges = new Map()
      const text = file => {
        budget.step()
        const value = changes.has(file) ? changes.get(file)[side] : (() => {
          const absolute = path.join(root, file)
          if (!fs.existsSync(absolute)) return null
          const stat = fs.lstatSync(absolute)
          if (!stat.isFile() || fs.realpathSync(absolute) !== absolute) throw new Error('工具依赖不是普通文件。')
          budget.fileSize(stat.size)
          return fs.readFileSync(absolute, 'utf8')
        })()
        if (value !== null) budget.source(side + ':' + file, value)
        return value
      }
      const visit = file => {
        budget.step()
        if (edges.has(file)) return
        if (edges.size >= 1000) throw new Error('工具依赖过多。')
        const refs = []; edges.set(file, refs)
        const source = text(file)
        if (source === null) throw new Error('工具依赖缺失。')
        if (!/\.[cm]?js$/.test(file)) return
        const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
        if (tree.parseDiagnostics.length) throw new Error('工具依赖语法未知。')
        if (changes.has(file) && /\b(?:eval|Function)\s*\(|import\s*\.\s*meta\s*\.\s*glob\b/.test(source))
          throw new Error('工具加载包含未知执行或枚举。')
        // A changed loader that cannot be resolved must not look like an empty
        // static graph. Reviewed unchanged dynamic/file consumers stay explicit.
        const loads = changes.has(file) ? moduleLoads(ts, tree, { format: 'module', budget }) : []
        for (const imported of [...ts.preProcessFile(source, true, true).importedFiles,
          ...loads.map(fileName => ({ fileName }))]) {
          budget.step()
          if (!imported.fileName.startsWith('.')) continue
          const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), imported.fileName))
          // Locked npm packages are covered by the shared package/lockfile
          // fallback, including the existing security probe's relative require.
          if (base.startsWith('app/node_modules/')) continue
          if (!base.startsWith('scripts/')) throw new Error('工具导入跨出已知源码范围。')
          const target = [base, base + '.mjs', base + '.js', base + '.cjs', base + '/index.mjs'].find(file => text(file) !== null)
          if (!target) throw new Error('工具导入缺失。')
          refs.push(target); visit(target)
        }
      }
      for (const module of Object.values(modules)) for (const file of [...module.tests, ...module.entries]) visit(file)
      const reaches = (from, target, seen = new Set()) => {
        budget.step()
        if (from === target) return true
        if (seen.has(from)) return false
        seen.add(from)
        return (edges.get(from) ?? []).some(next => reaches(next, target, seen))
      }
      return reaches
    }
    const before = graph('before'), after = graph('after')
    for (const file of files) {
      if (/\.md$/i.test(file) && !file.startsWith('scripts/')) continue
      if (testsOnly && file.startsWith('app/')) continue
      if (critical(file)) return full('共享检查或工具链变化：' + file)
      const affected = all.filter(name => consumers[name].some(glob => path.matchesGlob(file, glob)) ||
        [...modules[name].tests, ...modules[name].entries].some(entry => before(entry, file) || after(entry, file)))
      if ((file.startsWith('scripts/') || file.startsWith('app/') || /^config\/ios-/.test(file)) &&
          (!changes.has(file) || changes.get(file).before === null || changes.get(file).after === null)) return full('新增、删除或缺源：' + file)
      if (file.startsWith('app/') && !testsOnly && (!affected.length || /(?:^app\/package|\/(?:vite|vitest|tsconfig|capacitor)\.)/.test(file)))
        return full('共享或未知 App 输入：' + file)
      if (file.startsWith('app/src/') && !/\.(?:ts|vue|css|sql|json|[cm]?js)$/.test(file)) return full('未知 App 资源类型：' + file)
      if (!affected.length && (file.startsWith('scripts/') || /^config\/ios-/.test(file))) return full('未登记工具消费者：' + file)
      for (const name of affected) selected.add(name)
    }
    budget.step(0)
    return selected.size === all.length ? full('覆盖全部模块') : { full: false, modules: [...selected].sort() }
  } catch { return full('依赖分析未知或超限') }
}

export function assertModuleReports(root, directory, receipt, r, name) {
  for (const file of ['module.log', 'tools.tap', 'module.json'])
    if (!receipt.reports.some(report => report.path === file)) throw new Error('工具模块原报告缺失。')
  const report = JSON.parse(fs.readFileSync(path.join(directory, 'module.json'), 'utf8'))
  const files = moduleTestFiles(root, r, name), log = fs.readFileSync(path.join(directory, 'tools.tap'), 'utf8')
  if (report.schema !== 1 || report.module !== name || report.platform !== receipt.platform || report.exit !== 0 ||
      JSON.stringify(report.files) !== JSON.stringify(files) ||
      JSON.stringify(report.args) !== JSON.stringify(['--test', '--test-reporter=tap', ...files]) ||
      report.logHash !== digest(log) || !Number.isSafeInteger(report.startedAt) || report.startedAt < receipt.startedAt ||
      !Number.isSafeInteger(report.completedAt) || report.completedAt < report.startedAt || report.completedAt > (receipt.completedAt ?? Date.now()))
    throw new Error('工具模块执行范围、原件或终态不符。')
  assertScriptReport(root, log, receipt.platform)
}
