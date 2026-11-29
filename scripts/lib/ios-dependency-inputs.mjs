import path from 'node:path'
import { dependencyUsage, testPackages } from './ios-dependency-usage.mjs'

// Only dependencies confined to test execution can be omitted. Unknown tools,
// compilers and native bundlers remain build inputs, even when marked dev.
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value

function buildManifest(value, usage) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('依赖清单无效。')
  const result = structuredClone(value)
  if (result.devDependencies)
    result.devDependencies = Object.fromEntries(Object.entries(result.devDependencies).filter(([name]) => !testPackages.has(name) || usage.packages.has(name)))
  if (result.scripts && !usage.testScript) delete result.scripts.test
  for (const name of ['devDependencies', 'scripts'])
    if (result[name] && !Object.keys(result[name]).length) delete result[name]
  return result
}

/** Resolve npm's nested/hoisted lock graph; shared test/build dependencies stay protected. */
function reachable(packages, roots) {
  const visited = new Set()
  const resolve = (from, name) => {
    let directory = from
    while (true) {
      const key = path.posix.join(directory, 'node_modules', name)
      if (path.posix.basename(directory) !== 'node_modules' && Object.hasOwn(packages, key)) return key
      if (!directory) return undefined
      directory = path.posix.dirname(directory)
      if (directory === '.') directory = ''
    }
  }
  const visit = key => {
    if (visited.has(key)) return
    const value = packages[key]
    if (!value || value.link) throw new Error('无法证明依赖图仅影响测试。')
    visited.add(key)
    const optional = { ...value.optionalDependencies }
    for (const [name, meta] of Object.entries(value.peerDependenciesMeta ?? {}))
      if (meta.optional) optional[name] ??= '*'
    for (const name of new Set([...Object.keys(value.dependencies ?? {}), ...Object.keys(value.optionalDependencies ?? {}), ...Object.keys(value.peerDependencies ?? {})])) {
      const child = resolve(key, name)
      if (child) visit(child)
      // npm can omit descendants of an optional platform binding from its lock.
      // The parent declaration stays hashed; any later materialized child is traversed and protected.
      else if (!Object.hasOwn(optional, name) && value.optional !== true)
        throw new Error('依赖图不完整：' + key + ' → ' + name)
    }
  }
  for (const name of roots) {
    const key = resolve('', name)
    if (!key) throw new Error('直接依赖缺失。')
    visit(key)
  }
  return visited
}

/** Build/native projection, separate from human acceptance's runtime projection. */
export function nativeDependencyInput(file, text, context = {}) {
  const value = JSON.parse(text)
  const usage = context.usage ?? dependencyUsage(context, file === 'app/package.json' ? value : undefined)
  if (file === 'app/package.json') return JSON.stringify(ordered(buildManifest(value, usage)))
  if (file !== 'app/package-lock.json' || value.lockfileVersion < 2 || !value.packages?.[''])
    throw new Error('无法识别依赖输入。')
  const packages = value.packages, root = packages['']
  const tests = Object.keys(root.devDependencies ?? {}).filter(name => testPackages.has(name) && !usage.packages.has(name))
  const buildRoots = new Set([...Object.keys(root.dependencies ?? {}), ...Object.keys(root.optionalDependencies ?? {}),
  ...Object.keys(root.devDependencies ?? {}).filter(name => !tests.includes(name))])
  const testGraph = reachable(packages, tests), buildGraph = reachable(packages, buildRoots)
  const result = {
    ...value, packages: Object.fromEntries(Object.entries(packages)
      .filter(([key, entry]) => !key || !entry.dev || !testGraph.has(key) || buildGraph.has(key))
      .map(([key, entry]) => [key, key ? entry : buildManifest(entry, usage)]))
  }
  return JSON.stringify(ordered(result))
}

export function testOnlyDependencyChange(file, before, after, context = {}) {
  if (!['app/package.json', 'app/package-lock.json'].includes(file) || before == null || after == null) return false
  try {
    return nativeDependencyInput(file, before, { ...context, side: 'before' }) === nativeDependencyInput(file, after, { ...context, side: 'after' })
  }
  catch {
    return false
  } // incomplete/unknown graphs retain every applicable native check
}
