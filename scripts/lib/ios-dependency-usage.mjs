import fs from 'node:fs'
import path from 'node:path'
import { createRequire, builtinModules } from 'node:module'
import { moduleLoads, dependencyAnalysisBudget } from './ios-dependency-loaders.mjs'

const require = createRequire(new URL('../../app/package.json', import.meta.url))
export const testPackages = new Set(['vitest', '@vitest/coverage-v8', 'jsdom'])
const testFile = file => /(?:\.(?:spec|test)\.[^/]+|\.d\.ts)$/.test(file) || /\/(?:__tests__|test-support|native-tests)\//.test(file)

/** Vite permits options on either side of root. Consume known option arities before
 * deciding which default configuration is active; unknown syntax retains all inputs.
 */
function viteConfig(args) {
  const required = new Set(['--config', '-c', '--base', '--logLevel', '-l', '--configLoader',
    '--filter', '-f', '--mode', '-m', '--target', '--outDir', '--assetsDir', '--assetsInlineLimit'])
  const optional = new Set(['--profile', '--debug', '-d', '--ssr', '--sourcemap', '--minify', '--manifest', '--ssrManifest'])
  const flags = new Set(['--clearScreen', '--no-clearScreen', '--emptyOutDir', '--no-emptyOutDir',
    '--watch', '--no-watch', '-w', '--app', '--no-app'])
  const positional = []
  let config
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--') {
      positional.push(...args.slice(index + 1))
      break
    }
    if (!arg.startsWith('-')) {
      positional.push(arg)
      continue
    }
    const equal = arg.indexOf('='), name = equal === -1 ? arg : arg.slice(0, equal)
    let value = equal === -1 ? undefined : arg.slice(equal + 1)
    if (required.has(name)) {
      value ??= args[++index]
      // Vite accepts an explicitly empty base; config and other required values stay mandatory.
      if (value === undefined || value === '' && name !== '--base' || value.startsWith('-'))
        throw new Error('构建配置或选项值缺失。')
    } else if (optional.has(name)) {
      if (value === undefined && args[index + 1] && !args[index + 1].startsWith('-')) value = args[++index]
    } else if (!flags.has(name) && !(name.startsWith('--no-') && optional.has('--' + name.slice(5)))) {
      throw new Error('未知 Vite 构建参数。')
    }
    if (name === '--config' || name === '-c') {
      if (config !== undefined) throw new Error('构建配置重复。')
      config = value
    }
  }
  if (positional[0] === 'build') positional.shift()
  if (positional.length > 1 || positional.some(value => !['.', './'].includes(value)))
    throw new Error('未知 Vite 构建根目录。')
  return config
}

/** Read sources as data on both sides of a change. No package script or PR module is executed. */
export function dependencyUsage({ root, changes, side = 'after', onUnknown = () => { }, analysisLimits } = {}, suppliedManifest) {
  const used = new Set(), unknown = () => ({ packages: new Set(testPackages), testScript: true })
  if (!root) return unknown()
  try {
    root = path.resolve(root)
    const budget = dependencyAnalysisBudget(analysisLimits)
    const ts = require('typescript'), { parse } = require('@vue/compiler-sfc')
    const text = file => {
      budget.step()
      if (changes?.has(file)) {
        const value = changes.get(file)[side]
        if (value != null) budget.source(file, value)
        return value
      }
      const absolute = path.join(root, file)
      if (!fs.existsSync(absolute)) return null
      if (fs.realpathSync(absolute) !== absolute) throw new Error('非普通构建输入。')
      const stat = fs.lstatSync(absolute)
      if (!stat.isFile()) return null
      budget.fileSize(stat.size)
      const value = fs.readFileSync(absolute, 'utf8')
      budget.source(file, value)
      return value
    }
    const manifest = suppliedManifest ?? JSON.parse(text('app/package.json'))
    budget.source('app/package.json', JSON.stringify(manifest))
    const lock = JSON.parse(text('app/package-lock.json') ?? '{}')
    const packages = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}), ...Object.keys(lock.packages ?? {}).map(file => file.split('node_modules/').at(-1))])
    const scripts = manifest.scripts ?? {}, visited = new Set(), scriptNames = new Set()
    const formats = new Map()
    const moduleFormat = file => {
      if (/\.(?:mjs|mts|vue)$/.test(file)) return 'module'
      if (/\.(?:cjs|cts)$/.test(file)) return 'commonjs'
      let directory = path.posix.dirname(file)
      while (true) {
        budget.step()
        const packageFile = directory === '.' ? 'package.json' : directory + '/package.json'
        if (!formats.has(packageFile)) {
          const raw = packageFile === 'app/package.json' ? manifest : text(packageFile)
          const value = typeof raw === 'string' ? JSON.parse(raw) : raw
          formats.set(packageFile, raw == null ? null : value?.type === 'module' ? 'module'
            : value?.type === 'commonjs' ? 'commonjs' : 'unknown')
        }
        const format = formats.get(packageFile)
        if (format !== null) return format
        if (directory === '.') return 'unknown'
        directory = path.posix.dirname(directory)
      }
    }
    let testScript = false
    const module = (from, specifier) => {
      const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
      if (testPackages.has(name)) used.add(name)
      if (!specifier.startsWith('.') && !specifier.startsWith('@/')) {
        if (!specifier.startsWith('node:') && !builtinModules.includes(specifier) && !packages.has(name))
          throw new Error('未知构建模块别名。')
        return
      }
      const raw = specifier.split(/[?#]/)[0], absolute = raw.startsWith('@/')
        ? path.join(root, 'app/src', raw.slice(2)) : path.resolve(root, path.dirname(from), raw)
      if (!absolute.startsWith(root + path.sep)) throw new Error('构建引用越界。')
      const base = path.relative(root, absolute).split(path.sep).join('/')
      const target = [base, ...['.ts', '.d.ts', '.js', '.mjs', '.cjs', '.vue', '.json', '/index.ts', '/index.js'].map(ext => base + ext)]
        .find(file => text(file) !== null)
      if (!target) throw new Error('构建依赖缺失：' + from + ' → ' + specifier)
      visit(target)
    }
    const visit = file => {
      budget.step()
      if (visited.has(file)) return
      if (visited.size >= 2000) throw new Error('构建依赖超过边界。')
      visited.add(file)
      const raw = text(file)
      if (raw === null) throw new Error('构建依赖缺失。')
      if (!/\.(?:[cm]?[jt]sx?|vue)$/.test(file)) return
      let sources = [raw]
      if (file.endsWith('.vue')) {
        const { descriptor, errors } = parse(raw, { filename: file })
        if (errors.length || descriptor.script?.src || descriptor.scriptSetup?.src) throw new Error('未知构建语法。')
        sources = [descriptor.script?.content, descriptor.scriptSetup?.content].filter(Boolean)
      }
      for (const source of [sources.join('\n')]) {
        const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
        if (tree.parseDiagnostics.length) throw new Error('未知构建语法。')
        // Triple-slash directives are source-file metadata, not AST child nodes.
        // Follow real declarations without treating ordinary comment/string text as imports.
        for (const reference of tree.referencedFiles)
          module(file, reference.fileName.startsWith('.') ? reference.fileName : './' + reference.fileName)
        for (const reference of tree.typeReferenceDirectives) {
          const name = reference.fileName
          if (name.startsWith('.')) module(file, name)
          else {
            const types = '@types/' + name.replace(/^@/, '').replace('/', '__')
            module(file, packages.has(types) ? types : name)
          }
        }
        for (const specifier of moduleLoads(ts, tree, { format: moduleFormat(file), budget })) module(file, specifier)
        const walk = node => {
          budget.step()
          if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
            if (!ts.isStringLiteral(node.moduleSpecifier)) throw new Error('未知构建导入。')
            module(file, node.moduleSpecifier.text)
          }
          if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
            if (!ts.isStringLiteralLike(node.moduleReference.expression)) throw new Error('未知构建导入。')
            module(file, node.moduleReference.expression.text)
          }
          // Type-only capability references are erased, but an import type still
          // resolves a real package during typechecking and remains a build input.
          if (ts.isImportTypeNode(node)) {
            if (!ts.isLiteralTypeNode(node.argument) || !ts.isStringLiteralLike(node.argument.literal))
              throw new Error('未知类型模块导入。')
            module(file, node.argument.literal.text)
          }
          if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL' &&
            node.arguments?.[0] && ts.isStringLiteralLike(node.arguments[0]) &&
            /^\..*\.(?:[cm]?[jt]sx?|vue)(?:[?#].*)?$/.test(node.arguments[0].text))
            module(file, node.arguments[0].text)
          ts.forEachChild(node, walk)
        }
        walk(tree)
      }
    }
    const script = name => {
      budget.step()
      if (scriptNames.has(name)) return
      scriptNames.add(name)
      if (name === 'test' || name === 'pretest' || name === 'posttest') {
        testScript = true
        for (const pkg of testPackages) used.add(pkg)
      }
      const command = scripts[name]
      if (command === undefined) return
      if (typeof command !== 'string' || !/^[\w@./:=,+ -]+(?:\s*&&\s*[\w@./:=,+ -]+)*$/.test(command)) throw new Error('未知构建命令。')
      for (const segment of command.split('&&')) {
        budget.step()
        const [program, ...args] = segment.trim().split(/\s+/)
        if (program === 'npm' && args[0] === 'run' && args[1]) {
          if (args.length !== 2) throw new Error('转发构建参数无法确认。')
          npmScript(args[1])
        } else if (program === 'node' && args[0] && !args[0].startsWith('-')) module('app/package.json', args[0].startsWith('.') ? args[0] : './' + args[0])
        else if (program === 'vite') {
          const config = viteConfig(args)
          if (config !== undefined) module('app/package.json', './' + config.replace(/^\.\//, ''))
          else {
            const file = ['js', 'mjs', 'ts', 'cjs', 'mts', 'cts'].map(ext => 'app/vite.config.' + ext)
              .find(file => text(file) !== null)
            if (file) visit(file)
          }
        } else if (!['tsc', 'vue-tsc', 'cap'].includes(program)) throw new Error('未知构建工具。')
      }
    }
    // npm invokes each selected entry's lifecycle hooks, including the native/probe roots.
    // Merely defining a hook for a nonexistent script does not make it a build entry.
    const npmScript = name => {
      if (scripts[name] === undefined) throw new Error('构建调用的 npm 脚本缺失。')
      for (const child of ['pre' + name, name, 'post' + name]) script(child)
    }
    for (const name of ['build', 'native:sync', 'ios:build', 'probe:bundle'])
      if (scripts[name] !== undefined) npmScript(name)
    for (const file of ['app/capacitor.config.ts'])
      if (text(file) !== null) visit(file)
    const files = new Set()
    const collect = directory => {
      if (!fs.existsSync(path.join(root, directory))) throw new Error('业务源码缺失。')
      for (const name of fs.readdirSync(path.join(root, directory))) {
        budget.step()
        const file = directory + '/' + name, stat = fs.lstatSync(path.join(root, file))
        if (stat.isSymbolicLink()) throw new Error('源码链接。')
        if (stat.isDirectory()) collect(file)
        else if (!testFile(file) && /\.(?:[cm]?[jt]sx?|vue)$/.test(file)) files.add(file)
      }
    }
    collect('app/src')
    for (const file of changes?.keys() ?? []) if (file.startsWith('app/src/') && !testFile(file)) files.add(file)
    for (const file of files) if (text(file) !== null) visit(file)
    budget.step(0)
    return { packages: used, testScript }
  } catch (error) {
    onUnknown(error)
    return unknown()
  }
}
