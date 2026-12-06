import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { createExecutionDeadline } from './ios-execution-policy.mjs'
import { generated } from './ios-cache.mjs'
import { caseMeasurements, swiftCaseInput } from './ios-execution-inputs.mjs'
import { swiftSelectionInput, swiftTestMethods } from './ios-swift-selection.mjs'
import { selection } from './ios-debug.mjs'

const swift = 'app/ios/App/UITests/DictionaryTouchTests.swift'
const fixture = 'scripts/fixtures/dictionary-touch.py'
const parserFile = new URL('./ios-swift-selection.mjs', import.meta.url)
const loadedParser = fs.readFileSync(parserFile, 'utf8')
const pythonParser = new URL('./ios-touch-python-input.py', import.meta.url)
const loadedPythonParser = fs.readFileSync(pythonParser, 'utf8')
const sourcePath = name => /^(?:app\/|scripts\/|config\/|package\.json$|\.nvmrc$)/.test(name)
const digest = value => /^[a-f0-9]{64}$/.test(value ?? '')
const inputKey = (swiftHash, fixtureText) => JSON.stringify([swiftHash, fixtureText])

// Compare only the modes that the current local UI executor can actually invoke.
// A complete reconstruction of the original producer hash is still required.
function fixtureEquivalence(before, after, targets, withinBudget, cache) {
  if (before === after) return new Set(targets)
  if (!before || !after || fs.readFileSync(pythonParser, 'utf8') !== loadedPythonParser) return new Set()
  const modes = new Map()
  for (const id of targets) {
    let selected
    try {
      selected = id.endsWith('/test00DebugKeyboardReady')
        ? selection('--scenario', 'keyboard-ready', []) : selection('--case', id, [])
    } catch { continue }
    modes.set(id, ['wait-initialized', ...(selected.fixture
      ? ['debug-' + selected.fixture, 'debug-check-' + selected.fixture] : [])])
  }
  const names = [...new Set([...modes.values()].flat())], compare = source => {
    if (cache.has(source)) return cache.get(source)
    const results = new Map()
    for (let index = 0; index < names.length; index += 32) {
      withinBudget()
      const batch = names.slice(index, index + 32)
      const parsed = JSON.parse(execFileSync('python3', ['-B', pythonParser.pathname], {
        input: JSON.stringify({ source, modes: batch, companions: {} }), encoding: 'utf8', killSignal: 'SIGKILL',
        timeout: Math.ceil(withinBudget()),
        maxBuffer: 4 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe']
      }))
      if (parsed.projections?.length !== batch.length) return undefined
      batch.forEach((mode, offset) => results.set(mode, parsed.projections[offset]))
    }
    cache.set(source, results)
    return results
  }
  const old = compare(before), current = compare(after)
  if (!old || !current) return new Set()
  return new Set([...modes].filter(([, names]) => names.every(name =>
    old.get(name)?.ast && current.get(name)?.ast && JSON.stringify(old.get(name)) === JSON.stringify(current.get(name))))
    .map(([id]) => id))
}
const immutable = evidence => {
  for (const values of Object.values(evidence.cases)) Object.freeze(values)
  Object.freeze(evidence.cases)
  for (const projection of evidence.projections) {
    Object.freeze(projection.swift)
    Object.freeze(projection.cases)
    Object.freeze(projection)
  }
  Object.freeze(evidence.projections)
  return Object.freeze(evidence)
}

/** Old source is data only. Both the current execution inputs and the original
 * issuer must agree; lexical uncertainty never creates an equivalence. */
function compute(root, ids, current, {
  git,
  measure = caseMeasurements,
  now = () => performance.now(),
  env = process.env
} = {}) {
  const targets = ids.filter(id => id.startsWith('DictionaryUITests/DictionaryTouchTests/'))
  if (!targets.length) return { cases: {}, projections: [] }
  const result = {}, projections = [], deadline = createExecutionDeadline(undefined, { now, env })
  const withinBudget = () => deadline.remaining()
  const readGit = args => {
    withinBudget()
    return git ? git(args) : execFileSync('git', args, { cwd: root, encoding: 'utf8',
      timeout: withinBudget(), killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'] })
  }
  const empty = () => ({ cases: {}, projections: [] })
  let directory
  try {
    const text = fs.readFileSync(path.join(root, swift), 'utf8')
    const currentFixture = fs.existsSync(path.join(root, fixture)) ? fs.readFileSync(path.join(root, fixture), 'utf8') : undefined
    if (Buffer.byteLength(text) > 1024 * 1024) return empty()
    if (fs.realpathSync(readGit(['rev-parse', '--show-toplevel']).trim()) !== fs.realpathSync(root)) return empty()
    const revisions = readGit(['log', '--format=%H', '--max-count=32', '--', swift, ...(currentFixture ? [fixture] : [])]).trim().split('\n')
    if (revisions.some(id => !/^[a-f0-9]{40}$/.test(id))) return empty()
    const semantics = new Map(targets.map(id => [id, swiftSelectionInput(text, id.split('/').at(-1))]))
    const seen = new Map(targets.map(id => [id, new Map([[inputKey(swiftCaseInput(text, id.split('/').at(-1)), currentFixture), current[id]]])]))
    const candidates = [], candidateKeys = new Set()
    const fixtures = new Map(), fixtureSources = new Map()
    for (const revision of revisions) {
      withinBudget()
      const entry = readGit(['ls-tree', revision, '--', swift]).trim()
      if (!/^100644 blob [a-f0-9]{40}\t/.test(entry)) continue
      const previous = readGit(['show', revision + ':' + swift])
      let previousFixture = currentFixture
      if (currentFixture) {
        const entry = readGit(['ls-tree', revision, '--', fixture]).trim()
        if (!/^100644 blob [a-f0-9]{40}\t/.test(entry)) continue
        previousFixture = readGit(['show', revision + ':' + fixture])
      }
      if (previous === text && previousFixture === currentFixture || Buffer.byteLength(previous) > 1024 * 1024 ||
          previousFixture && Buffer.byteLength(previousFixture) > 1024 * 1024) continue
      if (!fixtures.has(previousFixture)) fixtures.set(previousFixture,
        fixtureEquivalence(previousFixture, currentFixture, targets, withinBudget, fixtureSources))
      const unchanged = fixtures.get(previousFixture)
      const eligible = targets.flatMap(id => {
        const name = id.split('/').at(-1)
        return unchanged.has(id) && swiftSelectionInput(previous, name) === semantics.get(id) ? [[id, swiftCaseInput(previous, name)]] : []
      })
      const affected = eligible.filter(([id, hash]) => !seen.get(id).has(inputKey(hash, previousFixture))).map(([id, hash]) => {
        seen.get(id).set(inputKey(hash, previousFixture), undefined)
        return id
      })
      const key = JSON.stringify([eligible, previousFixture])
      if (eligible.length && !candidateKeys.has(key) && (affected.length || candidates.length)) {
        candidateKeys.add(key)
        candidates.push({ previous, previousFixture, ids: affected, eligible, revision })
      }
      if (candidates.length === 8) break
    }
    if (!candidates.length) return empty()
    directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-agent-swift-evidence-')))
    fs.chmodSync(directory, 0o700)
    const names = readGit(['ls-files', '-z']).split('\0').filter(name => name && sourcePath(name) &&
      !generated(name) && !name.split('/').includes('__pycache__'))
    if (names.length > 8192) return empty()
    let size = 0
    for (const name of names) {
      withinBudget()
      if (path.isAbsolute(name) || path.posix.normalize(name) !== name || name.split('/').includes('..')) return empty()
      const file = path.join(root, name)
      if (!fs.existsSync(file)) continue
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || fs.realpathSync(file) !== file || (size += stat.size) > 64 * 1024 * 1024) return empty()
      const target = path.join(directory, name)
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
      fs.writeFileSync(target, fs.readFileSync(file), { flag: 'wx', mode: 0o600 | (stat.mode & 0o111) })
    }
    // A missing untracked input, empty directory or alternate dependency graph
    // must not be silently treated as the current execution environment.
    const reproduced = measure(directory, targets)
    if (targets.some(id => !digest(current[id]) || reproduced[id] !== current[id])) return empty()
    for (const candidate of candidates) {
      withinBudget()
      fs.writeFileSync(path.join(directory, swift), candidate.previous)
      if (currentFixture) fs.writeFileSync(path.join(directory, fixture), candidate.previousFixture)
      const aliases = candidate.ids.length ? measure(directory, candidate.ids) : {}
      for (const [id, swiftHash] of candidate.eligible) {
        if (candidate.ids.includes(id)) {
          if (!digest(aliases[id])) return empty()
          seen.get(id).set(inputKey(swiftHash, candidate.previousFixture), aliases[id])
        }
        const value = seen.get(id).get(inputKey(swiftHash, candidate.previousFixture))
        if (!digest(value)) return empty()
        if (value !== current[id]) (result[id] ??= []).push(value)
      }
      projections.push({ revision: candidate.revision,
        swift: Object.fromEntries(candidate.eligible),
        cases: Object.fromEntries(candidate.eligible.map(([id, hash]) => [id, seen.get(id).get(inputKey(hash, candidate.previousFixture))])) })
    }
    withinBudget()
    // No mixed snapshot: consume aliases only if current inputs still reproduce.
    fs.writeFileSync(path.join(directory, swift), text)
    const after = measure(root, targets)
    if (targets.some(id => after[id] !== current[id])) return empty()
    return immutable({ cases: Object.fromEntries(Object.entries(result).map(([id, values]) => [id, [...new Set(values)]])), projections })
  } catch (error) {
    if (error.code === 'IOS_EXECUTION_TIMEOUT') throw error
    withinBudget()
    return empty()
  }
  finally { if (directory) fs.rmSync(directory, { recursive: true, force: true }) }
}


// This caches source comparisons only. Successes, failures, timestamps and seals
// are always read again by the existing consumers.
let comparison
function mergedComparisons(before, after) {
  const projections = new Map()
  for (const value of [...(before?.projections ?? []), ...after.projections]) {
    const prior = projections.get(value.revision)
    if (prior && Object.keys(value.cases).some(id => prior.cases[id] &&
        (prior.cases[id] !== value.cases[id] || prior.swift[id] !== value.swift[id])))
      throw new Error('Conflicting source comparison')
    projections.set(value.revision, { revision: value.revision,
      swift: { ...prior?.swift, ...value.swift }, cases: { ...prior?.cases, ...value.cases } })
  }
  return immutable({ cases: { ...before?.cases, ...after.cases }, projections: [...projections.values()] })
}
export function semanticSwiftEvidence(root, ids, current, options) {
  const deadline = createExecutionDeadline(undefined, {
    now: options?.now ?? (() => performance.now()), env: options?.env ?? process.env
  })
  deadline.remaining()
  const childOptions = { ...options, env: deadline.env }
  const requested = [...new Set(ids.filter(id => id.startsWith('DictionaryUITests/DictionaryTouchTests/')))]
  if (!requested.length) return { cases: {}, projections: [] }
  if (options && !options.memo) return compute(root, requested, current, childOptions)
  try {
    if (fs.readFileSync(parserFile, 'utf8') !== loadedParser ||
        fs.readFileSync(pythonParser, 'utf8') !== loadedPythonParser) return { cases: {}, projections: [] }
    const source = path.join(root, swift), stat = fs.lstatSync(source)
    if (!stat.isFile() || fs.realpathSync(source) !== source || stat.size > 1024 * 1024)
      return { cases: {}, projections: [] }
    const text = fs.readFileSync(source, 'utf8')
    const fixtureText = fs.existsSync(path.join(root, fixture)) ? fs.readFileSync(path.join(root, fixture), 'utf8') : undefined
    const git = options?.git ?? (args => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: deadline.remaining(), killSignal: 'SIGKILL',
      maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }))
    if (fs.realpathSync(git(['rev-parse', '--show-toplevel']).trim()) !== fs.realpathSync(root))
      return { cases: {}, projections: [] }
    const head = git(['rev-parse', 'HEAD']).trim(), index = git(['ls-files', '--stage', '-z'])
    if (!/^[a-f0-9]{40}$/.test(head)) return { cases: {}, projections: [] }
    let prior = options?.memo ? options.memo.comparison : comparison
    if (prior?.root !== root || prior.text !== text || prior.fixtureText !== fixtureText ||
        prior.head !== head || prior.index !== index || requested.some(id =>
          Object.hasOwn(prior.current, id) && prior.current[id] !== current[id])) prior = undefined
    const targets = requested.filter(id => !prior || !Object.hasOwn(prior.current, id))
    if (!targets.length) return prior.evidence
    if (!swiftTestMethods(text)) return { cases: {}, projections: [] }
    const measure = options?.measure ?? caseMeasurements
    const measured = measure(root, targets)
    if (targets.some(id => current[id] !== measured[id])) return { cases: {}, projections: [] }
    const computed = compute(root, targets, measured, childOptions)
    // An exhausted/unknown comparison is not a negative cache entry for unrelated requests.
    if (!computed.projections.length) return prior?.evidence ?? computed
    const evidence = mergedComparisons(prior?.evidence, computed)
    const next = { root, text, fixtureText, head, index,
      current: { ...prior?.current, ...measured }, evidence }
    if (options?.memo) options.memo.comparison = next
    else comparison = next
    return evidence
  } catch (error) {
    if (error.code === 'IOS_EXECUTION_TIMEOUT') throw error
    deadline.remaining()
    return { cases: {}, projections: [] }
  }
}

export function semanticSwiftInputs(root, ids, current, options) {
  return semanticSwiftEvidence(root, ids, current, options).cases
}
