import fs from 'node:fs'
import { previousCaseInputs, previousSuiteInput } from './ios-success-path-compat.mjs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { generated } from './ios-cache.mjs'
import { caseMeasurements, suiteMeasurement, swiftCaseInput } from './ios-execution-inputs.mjs'
import { isolatedInteraction, scopedSource, interactionCase } from './ios-scenario-dependencies.mjs'
import { selection } from './ios-debug.mjs'
import { semanticSwiftEvidence } from './ios-swift-evidence.mjs'
import { reviewedSuccessView } from './ios-reviewed-success-view.mjs'
import { validationProtocol } from './ios-validation-policy.mjs'
import { assertCapacityDelegation } from './ios-capacity-delegation.mjs'
export { assertCapacityDelegation } from './ios-capacity-delegation.mjs'

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const swift = 'app/ios/App/UITests/DictionaryTouchTests.swift'
const require = createRequire(new URL('../../app/package.json', import.meta.url))

/** Reconstruct the two reviewed v1 encodings from CURRENT inputs, never from a report's
 * claimed sources. The reconstructed scoped encoding must equal the production hasher.
 * Unknown producer revisions/policies cannot gain aliases. No reports or pins are rewritten.
 */
function legacyExecutions(root, kind) {
  const file = path.join(root, 'config/ios-measurement-v1.json')
  if (!fs.existsSync(file) || !isolatedInteraction(root)) return undefined
  const policy = JSON.parse(fs.readFileSync(file, 'utf8'))
  const ts = require('typescript'), source = policy.sources['scripts/lib/ios-measurement-scope.mjs'].content
  const parsed = ts.createSourceFile('legacy.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const common = parsed.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations])
    .find(node => node.name.getText(parsed) === 'common')?.initializer
  if (!common || !ts.isArrayLiteralExpression(common) || common.elements.some(node => !ts.isStringLiteral(node)))
    throw new Error('旧执行依赖清单不可解析，不能推断跨摘要等价。')
  const roots = [...common.elements.map(node => node.text), ...(kind === 'environment' ? ['scripts/lib/ios-boot-proof.mjs']
    : kind === 'ui' ? ['app/src','app/index.html','app/public','app/test-support','app/ios/App','scripts/fixtures',
      'scripts/normalize-capacitor-spm.mjs','scripts/verify-ios-resources.mjs','scripts/ios-storage-policy.mjs']
      : ['app/src','app/public','app/index.html','app/ios/App','app/native-tests','app/test-support','app/vitest.config.ts',
        'scripts/fixtures','scripts/lib/ios-ci-run.mjs','scripts/verify-ios-resources.mjs','scripts/normalize-capacitor-spm.mjs','scripts/ios-storage-policy.mjs'])]
  const scoped = [], coarse = []
  const visit = relative => {
    if (generated(relative) || relative.split('/').includes('__pycache__') || (kind !== 'environment' && /\.spec\.ts$/.test(relative)) ||
        (kind === 'native' && relative.startsWith('app/ios/App/UITests/')) ||
        (kind === 'ui' && (relative === swift || relative.startsWith('app/ios/App/CapacityTests/') ||
          relative.startsWith('app/ios/App/NativeTests/') && !relative.endsWith('/OwnedSimulatorTestContext.swift')))) return
    const absolute = path.join(root, relative)
    let stat
    try { stat = fs.lstatSync(absolute) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      coarse.push([relative,'missing']); scoped.push([relative,'missing']); return
    }
    if (stat.isSymbolicLink()) throw new Error('等价执行输入不能经符号链接。')
    if (stat.isDirectory()) { fs.readdirSync(absolute).sort().forEach(name => visit(relative+'/'+name)); return }
    if (!stat.isFile()) throw new Error('等价执行输入必须为普通文件。')
    const raw = policy.sources[relative] ? Buffer.from(policy.sources[relative].content) : fs.readFileSync(absolute)
    coarse.push([relative,stat.mode & 0o111,raw.toString('base64')])
    if (relative !== 'scripts/fixtures/ios_interaction.py')
      scoped.push([relative,stat.mode & 0o111,scopedSource(relative,raw,false).toString('base64')])
  }
  ;[...new Set(roots)].sort().forEach(visit)
  return { scoped:hash(scoped), coarse:hash(coarse) }
}

/** One bounded comparison snapshot per consumer operation, including both successes and
 * failure/cancellation/incomplete routing. Identities, baselines and timestamps stay original.
 */
export function equivalentCaseInputs(root, ids) {
  const modern = validationProtocol(root) === 1
  if (!modern) assertCapacityDelegation(root)
  const current = caseMeasurements(root, ids), output = Object.fromEntries(ids.map(id => [id,[current[id]]]))
  if (modern) return output
  const semantic = semanticSwiftEvidence(root, ids, current)
  for (const id of ids) if (semantic.cases[id]) output[id].push(...semantic.cases[id])
  const previous = previousCaseInputs(root, ids, current, () => equivalentCaseInputs(root, ids))
  if (previous) for (const id of ids) if (previous[id] && previous[id] !== current[id]) output[id].push(...[previous[id]].flat())
  const reviewed = reviewedSuccessView(root, () => equivalentCaseInputs(root, ids))
  if (reviewed) for (const id of ids) if (reviewed[id]) output[id].push(...reviewed[id])
  for (const kind of ['ui','native']) {
    const targets = ids.filter(id => (id.startsWith('NativeTests/') ? 'native' : 'ui') === kind && !interactionCase(id))
    if (!targets.length) continue
    const execution = legacyExecutions(root, kind)
    if (!execution) continue
    const text = kind === 'ui' ? fs.readFileSync(path.join(root,swift),'utf8') : undefined
    for (const id of targets) {
      const encode = value => kind === 'native' ? hash([1,id,value]) : hash([1,value,id,swiftCaseInput(text,id.split('/').at(-1))])
      if (encode(execution.scoped) === current[id]) {
        const historical = kind === 'ui' ? semantic.projections.filter(p => p.swift[id])
          .map(p => hash([1, execution.coarse, id, p.swift[id]])) : []
        output[id] = [...new Set([...output[id], encode(execution.coarse), ...historical])]
      }
    }
  }
  for (const id of ids) output[id] = [...new Set(output[id])]
  return output
}

export function equivalentSuiteInputs(root, suite) {
  const modern = validationProtocol(root) === 1 && ['ui', 'native'].includes(suite.kind)
  if (!modern) assertCapacityDelegation(root)
  const current = suiteMeasurement(root,suite)
  if (modern) return [current]
  const prior = previousSuiteInput(root, suite, current, () => equivalentSuiteInputs(root, suite))
  const reviewed = reviewedSuccessView(root, () => equivalentSuiteInputs(root, suite))
  const previous = [...(prior ? [prior].flat() : []), ...(reviewed ?? [])]
  if (suite.kind === 'ui') {
    const ids = selection(suite.case ? '--case' : '--scenario',suite.case ?? suite.scenario,[]).cases
    const measured = caseMeasurements(root, ids), semantic = semanticSwiftEvidence(root, ids, measured)
    const projections = semantic.projections.filter(p => ids.every(id => p.cases[id]))
    const versions = projections.map(p => Object.fromEntries(ids.map(id => [id, p.cases[id]])))
    const execution = legacyExecutions(root, 'ui'), text = fs.readFileSync(path.join(root, swift), 'utf8')
    if (execution && ids.every(id => hash([1, execution.scoped, id, swiftCaseInput(text, id.split('/').at(-1))]) === measured[id])) {
      versions.push(Object.fromEntries(ids.map(id => [id, hash([1, execution.coarse, id, swiftCaseInput(text, id.split('/').at(-1))])])))
      versions.push(...projections.map(p => Object.fromEntries(ids.map(id => [id, hash([1, execution.coarse, id, p.swift[id]])]))))
    }
    return [...new Set([current, ...previous,
      ...versions.map(values => hash([1, suite.case ?? suite.scenario, values]))])]
  }
  if (suite.kind !== 'environment' && !(suite.kind === 'full' && suite.mode === 'ios-smoke')) return [...new Set([current,...previous])]
  const execution = legacyExecutions(root,suite.kind === 'environment' ? 'environment' : 'native')
  return execution?.scoped === current ? [...new Set([current, ...previous,execution.coarse])] : [...new Set([current, ...previous])]
}
