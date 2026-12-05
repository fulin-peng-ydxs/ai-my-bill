import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { generated } from './ios-cache.mjs'
import { caseMeasurements, swiftCaseInput } from './ios-execution-inputs.mjs'
import { swiftSelectionInput, swiftTestMethods } from './ios-swift-selection.mjs'

const swift = 'app/ios/App/UITests/DictionaryTouchTests.swift'
const parserFile = new URL('./ios-swift-selection.mjs', import.meta.url)
const loadedParser = fs.readFileSync(parserFile, 'utf8')
const sourcePath = name => /^(?:app\/|scripts\/|config\/|package\.json$|\.nvmrc$)/.test(name)
const digest = value => /^[a-f0-9]{64}$/.test(value ?? '')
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
  now = () => performance.now()
} = {}) {
  const targets = ids.filter(id => id.startsWith('DictionaryUITests/DictionaryTouchTests/'))
  if (!targets.length) return { cases: {}, projections: [] }
  const result = {}, projections = [], started = now(), withinBudget = () => {
    if (now() - started > 10000) throw new Error('Swift source comparison exceeded its budget')
  }
  const readGit = args => {
    withinBudget()
    return git ? git(args) : execFileSync('git', args, { cwd: root, encoding: 'utf8',
      timeout: Math.max(1, Math.ceil(10000 - (now() - started))), maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'] })
  }
  const empty = () => ({ cases: {}, projections: [] })
  let directory
  try {
    const text = fs.readFileSync(path.join(root, swift), 'utf8')
    if (Buffer.byteLength(text) > 1024 * 1024) return empty()
    if (fs.realpathSync(readGit(['rev-parse', '--show-toplevel']).trim()) !== fs.realpathSync(root)) return empty()
    const revisions = readGit(['log', '--format=%H', '--max-count=32', '--', swift]).trim().split('\n')
    if (revisions.some(id => !/^[a-f0-9]{40}$/.test(id))) return empty()
    const semantics = new Map(targets.map(id => [id, swiftSelectionInput(text, id.split('/').at(-1))]))
    const seen = new Map(targets.map(id => [id, new Map([[swiftCaseInput(text, id.split('/').at(-1)), current[id]]])]))
    const candidates = [], candidateKeys = new Set()
    for (const revision of revisions) {
      withinBudget()
      const entry = readGit(['ls-tree', revision, '--', swift]).trim()
      if (!/^100644 blob [a-f0-9]{40}\t/.test(entry)) continue
      const previous = readGit(['show', revision + ':' + swift])
      if (previous === text || Buffer.byteLength(previous) > 1024 * 1024) continue
      const eligible = targets.flatMap(id => {
        const name = id.split('/').at(-1)
        return swiftSelectionInput(previous, name) === semantics.get(id) ? [[id, swiftCaseInput(previous, name)]] : []
      })
      const affected = eligible.filter(([id, hash]) => !seen.get(id).has(hash)).map(([id, hash]) => {
        seen.get(id).set(hash, undefined)
        return id
      })
      const key = JSON.stringify(eligible)
      if (eligible.length && !candidateKeys.has(key) && (affected.length || candidates.length)) {
        candidateKeys.add(key)
        candidates.push({ previous, ids: affected, eligible, revision })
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
      const aliases = candidate.ids.length ? measure(directory, candidate.ids) : {}
      for (const [id, swiftHash] of candidate.eligible) {
        if (candidate.ids.includes(id)) {
          if (!digest(aliases[id])) return empty()
          seen.get(id).set(swiftHash, aliases[id])
        }
        const value = seen.get(id).get(swiftHash)
        if (!digest(value)) return empty()
        if (value !== current[id]) (result[id] ??= []).push(value)
      }
      projections.push({ revision: candidate.revision,
        swift: Object.fromEntries(candidate.eligible),
        cases: Object.fromEntries(candidate.eligible.map(([id, hash]) => [id, seen.get(id).get(hash)])) })
    }
    withinBudget()
    // No mixed snapshot: consume aliases only if current inputs still reproduce.
    fs.writeFileSync(path.join(directory, swift), text)
    const after = measure(root, targets)
    if (targets.some(id => after[id] !== current[id])) return empty()
    return immutable({ cases: Object.fromEntries(Object.entries(result).map(([id, values]) => [id, [...new Set(values)]])), projections })
  } catch { return empty() }
  finally { if (directory) fs.rmSync(directory, { recursive: true, force: true }) }
}


// This caches source comparisons only. Successes, failures, timestamps and seals
// are always read again by the existing consumers.
let comparison
export function semanticSwiftEvidence(root, ids, current, options) {
  const requested = ids.filter(id => id.startsWith('DictionaryUITests/DictionaryTouchTests/'))
  if (!requested.length) return { cases: {}, projections: [] }
  if (options) return compute(root, requested, current, options)
  try {
    if (fs.readFileSync(parserFile, 'utf8') !== loadedParser) return { cases: {}, projections: [] }
    const source = path.join(root, swift), stat = fs.lstatSync(source)
    if (!stat.isFile() || fs.realpathSync(source) !== source || stat.size > 1024 * 1024)
      return { cases: {}, projections: [] }
    const text = fs.readFileSync(source, 'utf8')
    const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10000,
      maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
    if (fs.realpathSync(git(['rev-parse', '--show-toplevel']).trim()) !== fs.realpathSync(root))
      return { cases: {}, projections: [] }
    const head = git(['rev-parse', 'HEAD']).trim(), index = git(['ls-files', '--stage', '-z'])
    if (!/^[a-f0-9]{40}$/.test(head)) return { cases: {}, projections: [] }
    if (comparison?.root === root && comparison.text === text && comparison.head === head && comparison.index === index &&
        requested.every(id => comparison.current[id] === current[id])) return comparison.evidence
    const methods = swiftTestMethods(text)
    if (!methods) return { cases: {}, projections: [] }
    const targets = methods.map(name => 'DictionaryUITests/DictionaryTouchTests/' + name)
    const allCurrent = caseMeasurements(root, targets)
    if (requested.some(id => current[id] !== allCurrent[id]))
      return { cases: {}, projections: [] }
    const evidence = compute(root, targets, allCurrent)
    comparison = { root, text, head, index, current: allCurrent, evidence }
    return evidence
  } catch { return { cases: {}, projections: [] } }
}

export function semanticSwiftInputs(root, ids, current, options) {
  return semanticSwiftEvidence(root, ids, current, options).cases
}
