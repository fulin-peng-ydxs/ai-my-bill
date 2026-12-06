import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { ciProducerInput, withLegacyEncoding, legacyEncodingActive } from './ios-execution-inputs.mjs'

// This reviewed refactor changed execution ceilings, reporting and compiler reuse,
// not App/fixture assertions. Reverse that exact transition as data, then require
// the ORIGINAL frozen compatibility digests. Never refresh those digests or import
// historical modules. Unknown producer edits disable this view.
const transition = '9c63bd10c90fa71dd047611539f6b475f263f892'
const requireParser = createRequire(new URL('../../app/package.json', import.meta.url))
let ts
const sha = value => createHash('sha256').update(value).digest('hex')
const objects = new Map()
function gitObject(root, args) {
  const key = JSON.stringify([root,args])
  if (!objects.has(key)) {
    const raw = execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:5000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']})
    if (objects.size >= 256) objects.clear()
    objects.set(key,raw)
  }
  return objects.get(key)
}

function syntax(text, file) {
  ts ??= requireParser('typescript')
  const source = ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS)
  if (source.parseDiagnostics.length) throw new Error('未知执行生产者语法。')
  return {source,printer:ts.createPrinter({removeComments:true})}
}

function projection(file, text) {
  if (!file.endsWith('.mjs')) return text
  if (file === 'scripts/lib/ios-ci-run.mjs') return ciProducerInput(text.replace(
    "import { withMeasuredPlanSource } from './ios-touch-inputs.mjs'\n",'').replace('readCommonChecks, readOriginalFullCommon,','readCommonChecks,')
    .replace('{ measurementHost, measurementInputs }','{ measurementHost }'))
  if (file === 'scripts/lib/ios-execution-inputs.mjs') {
    text = text.replace(', nonCapacityProbeInput','')
      .replace("      if (!legacyView && !capacity && relative === 'app/native-tests/iosReviewProbe.ts')\n        scoped = nonCapacityProbeInput(root, scoped)\n",'')
      .replace("  const touch = !legacyView && suite.kind === 'full' && suite.mode === 'ios-touch'\n",'')
      .replace(" || !touch && file.startsWith('app/ios/App/UITests/')"," || file.startsWith('app/ios/App/UITests/')")
    const wrapper = `export function withLegacyEncoding(reader) {
  const previous = legacyView
  legacyView = true
  try {
    const value = reader()
    if (typeof value?.then === 'function') throw new Error('历史编码只允许同步只读消费。')
    return value
  } finally { legacyView = previous }
}`
    if (text.includes('withLegacyEncoding')) {
      if (!text.includes(wrapper)) throw new Error('历史编码作用域变化。')
      text = text.replace(wrapper,'').replace('let legacyView = false\n','')
        .replace('export const legacyEncodingActive = () => legacyView\n','')
    }
  }
  const {source,printer} = syntax(text,file)
  if (file === 'scripts/lib/ios-common-checks.mjs') {
    const statements = source.statements.filter(node =>
      !(ts.isFunctionDeclaration(node) && ['readCommonChecks','inspectCommonChecks','readOriginalFullCommon'].includes(node.name?.text)) &&
      !(ts.isImportDeclaration(node) && node.moduleSpecifier.text === './ios-touch-inputs.mjs'))
    return printer.printFile(ts.factory.updateSourceFile(source,statements))
  }
  if (file === 'scripts/lib/ios-capacity-scope.mjs') {
    return printer.printFile(ts.factory.updateSourceFile(source,source.statements.filter(node =>
      !(ts.isFunctionDeclaration(node) && node.name?.text === 'nonCapacityProbeInput'))))
  }
  if (file === 'scripts/lib/ios-equivalent-evidence.mjs') {
    const statements = source.statements.filter(node =>
      !(ts.isFunctionDeclaration(node) && ['equivalentCaseInputs','equivalentSuiteInputs'].includes(node.name?.text)) &&
      !(ts.isImportDeclaration(node) && node.moduleSpecifier.text === './ios-reviewed-success-view.mjs'))
    return printer.printFile(ts.factory.updateSourceFile(source,statements))
  }
  if (file === 'scripts/lib/ios-touch-checkpoints.mjs') {
    return printer.printFile(ts.factory.updateSourceFile(source,source.statements.filter(node =>
      !(ts.isFunctionDeclaration(node) && ['readTouchResume','validateTouchReuse'].includes(node.name?.text)))))
  }
  if (file !== 'scripts/lib/ios-ci-plan.mjs') return printer.printFile(source)
  for (const fn of source.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === 'suitePlanMeasurement')) {
    if (fn.parameters.map(parameter => parameter.name.getText(source)).join(',') !== 'root,suite,source,range' ||
        fn.parameters.some(parameter => parameter.initializer || parameter.dotDotDotToken)) throw new Error('测量元数据接口变化。')
    const visit = node => {
      if (ts.isCallExpression(node)) {
        const target = node.expression
        if (ts.isIdentifier(target)) {
          if (!['digest','git','contentHash','measurementInputs','suiteMeasurement','remoteSuite'].includes(target.text)) throw new Error('测量元数据含未知调用。')
          if (target.text === 'git' && node.arguments.slice(1).map(argument => ts.isStringLiteral(argument) ? argument.text : '').join(',') !==
              'ls-files,-co,--exclude-standard,-z') throw new Error('测量元数据不是只读 Git 查询。')
        } else if (!ts.isPropertyAccessExpression(target) || !['split','filter','sort'].includes(target.name.text)) throw new Error('测量元数据含未知方法。')
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment ||
          ts.isPostfixUnaryExpression(node) || ts.isAwaitExpression(node) || ts.isDeleteExpression(node)) throw new Error('测量元数据含写入行为。')
      ts.forEachChild(node,visit)
    }
    visit(fn.body)
  }
  const readerNames = new Set(['assertPlan','assertMeasuredPlan','suitePlanMeasurement'])
  const statements = source.statements.filter(node => {
    if (ts.isFunctionDeclaration(node) && readerNames.has(node.name?.text)) return false
    if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1 &&
        node.declarationList.declarations[0].name.getText(source) === 'executionDefinition') return false
    return !(ts.isImportDeclaration(node) && node.moduleSpecifier.text === './ios-touch-inputs.mjs' &&
      node.importClause?.namedBindings?.getText(source) === '{ withMeasuredPlanSource }')
  })
  const transformed = ts.transform(ts.factory.updateSourceFile(source,statements),[context => {
    const visit = node => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'createPlan') {
        const metadata = child => {
          if (ts.isObjectLiteralExpression(child) && child.properties.some(p => p.name?.getText(source) === 'measurementInput'))
            return ts.factory.updateObjectLiteralExpression(child,child.properties.filter(p =>
              !['measurementFormat','measurementScopes'].includes(p.name?.getText(source))))
          return ts.visitEachChild(child,metadata,context)
        }
        return ts.visitEachChild(node,metadata,context)
      }
      return ts.visitEachChild(node,visit,context)
    }
    return node => ts.visitNode(node,visit)
  }])
  try { return printer.printFile(transformed.transformed[0]) }
  finally { transformed.dispose() }
}

/** A synchronous data view, also used for negatives. Current readers still check
 * all raw reports, later failures, ownership and terminal state after this returns.
 */
export function reviewedSuccessView(root, reader, { rejected = () => {} } = {}) {
  if (legacyEncodingActive()) return undefined
  const git = (ref,file) => gitObject(root,['show',`${ref}:${file}`])
  let overrides
  try {
    const policy = fs.readFileSync(path.join(root,'scripts/lib/ios-success-path-compat.mjs'),'utf8')
    const start = policy.indexOf('const ceilingTransition = '), end = policy.indexOf('\nconst ceilingPolicy')
    if (start < 0 || end < 0) return undefined
    const pins = JSON.parse(policy.slice(start+26,end)), mapped = new Map()
    for (const [file,[blob,expected]] of Object.entries(pins)) {
      let original = git(transition+'^',file)
      const frozen = file.endsWith('ios-success-path-compat.mjs') ? original.replace(
        /("scripts\/lib\/ios-success-path-compat\.mjs": \[\s*"[a-f0-9]{40}",\s*")[a-f0-9]{64}(")/,'$1SELF$2') : original
      if (sha(frozen) !== expected) { rejected('frozen-policy:' + file); return undefined }
      const absolute = path.join(root,file)
      if (fs.realpathSync(absolute) !== absolute || !fs.lstatSync(absolute).isFile() || fs.statSync(absolute).size > 1024*1024) return undefined
      const actual = fs.readFileSync(absolute,'utf8'), reviewed = git(transition,file)
      if (projection(file,actual) !== projection(file,reviewed)) { rejected('producer:' + file); return undefined }
      mapped.set(absolute,gitObject(root,['cat-file','blob',blob]))
    }
    const executionPolicy = 'scripts/lib/ios-execution-policy.mjs'
    if (fs.readFileSync(path.join(root,executionPolicy),'utf8') !== git(transition,executionPolicy)) { rejected('execution-policy'); return undefined }
    overrides = mapped
    const scope = 'scripts/lib/ios-capacity-scope.mjs', actualScope = fs.readFileSync(path.join(root,scope),'utf8')
    const originalScope = git(transition,scope)
    if (projection(scope,actualScope) !== projection(scope,originalScope)) { rejected('capacity-scope'); return undefined }
    mapped.set(path.join(root,scope),originalScope)
    for (const file of ['scripts/lib/ios-cache.mjs','scripts/lib/ios-capacity.mjs']) {
      if (fs.readFileSync(path.join(root,file),'utf8') !== git(transition,file)) { rejected('producer:' + file); return undefined }
      mapped.set(path.join(root,file),git(transition+'^',file))
    }
    const checkpoints = 'scripts/lib/ios-touch-checkpoints.mjs'
    if (projection(checkpoints,fs.readFileSync(path.join(root,checkpoints),'utf8')) !== projection(checkpoints,git(transition,checkpoints))) {
      rejected('checkpoint-producer'); return undefined
    }
    mapped.set(path.join(root,checkpoints),git(transition+'^',checkpoints))
    overrides.absent = path.join(root,executionPolicy)
  } catch (error) { rejected(error.message); return undefined }
  const read = fs.readFileSync, exists = fs.existsSync
  try {
    fs.readFileSync = function(file,options) {
      const value = typeof file === 'string' && overrides.get(path.resolve(file))
      if (value === false || value === undefined) return read.call(this,file,options)
      return (typeof options === 'string' || options?.encoding) ? value : Buffer.from(value)
    }
    fs.existsSync = function(file) {
      return typeof file === 'string' && path.resolve(file) === overrides.absent ? false : exists.call(this,file)
    }
    return withLegacyEncoding(reader)
  } finally { fs.readFileSync = read; fs.existsSync = exists }
}
