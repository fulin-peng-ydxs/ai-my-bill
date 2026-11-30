import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { swiftCaseInput } from './ios-execution-inputs.mjs'

const require = createRequire(new URL('../../app/package.json', import.meta.url))

/** Scoped CSS can escape through Vue globals or process-wide at-rules; comments/strings are not selectors. */
function sharedStyle(style) {
  if (!style.scoped || style.src || style.lang && style.lang !== 'css') return true
  try {
    const root = require('postcss').parse(style.content)
    let global = false
    root.walkRules(rule => {
      const selector = rule.selector.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ')
      if (/:(?::v-)?global\b|\\/.test(selector)) global = true
    })
    root.walkAtRules(rule => {
      if (!['media', 'supports', 'container', 'keyframes', '-webkit-keyframes'].includes(rule.name.toLowerCase())) global = true
    })
    return global
  } catch {
    return true
  }
}
const entry = 'app/src/views/LedgerEntryPreferenceView.vue'
const ledger = 'app/src/views/LedgerView.vue'
const profile = 'app/src/views/ProfileView.vue'
const reports = 'app/src/views/ReportView.vue'
const dictionaries = ['app/src/views/me/dictionaries/DictionaryIndexView.vue', 'app/src/views/me/dictionaries/DictionaryDetailView.vue']
const routedPages = new Set([entry, ledger, profile, reports, ...dictionaries])

// Reviewed test implementations bound the navigation map. These are scope guards, not test evidence.
// A changed test falls back to the complete tree until its page map is reviewed; original reports stay immutable.
const reviewedCases = {
  "test00EightOriginalEntries": "d1368b5b7ddc6e1b1f1163c3eb900ad6be5ac1aa01bd2a14b5add7edf8213478",
  "test01CreateProduct": "077173a744d09bde5aef424cd4c2a3f170966aac4a74953db4ecb2f8d26c0bdc",
  "test02RenameProduct": "e65593f135c752d2ce58d49524d50d4e0f77c844c5c9c7b79e0c7eaaba19b37e",
  "test03CreateCategory": "20b6adda99f0cb75db2cd35343228204304ac4fa60ebfd3ee10dd426afe78da2",
  "test04CreateUnit": "a051fba3789f449741447e4b0b949b0c0782c44ce654a7fbd64c46ab9417f63e",
  "test05CreateFunding": "27fd6b5d7011d733f1ca9f62f29a366602413e900df1757e77ce6ad9c8ea11b7",
  "test06DisableCandidates": "899e5105e324f405760ec6b373c8aae7c44908d9ec06112f42ab1469e7fdecd3",
  "test07RestoreCandidates": "9d14eef177c1bb2c445cde2c927500ad8d58c49906ff3edf7679472bf4513024",
  "test08MergeCancel": "3d057569add4cbce10e4583a8c3ea07e5a02298b4e7e2df801c09bae7b23c764",
  "test09MergeConfirm": "fd7c348559d9c3bde20a58219e5b56e13d7dbc648bff90355adf3b7b2ce16be2",
  "test10RelaunchedMergeCandidates": "c3d2925f5780650a6bff28ab8179279013855ce4802f8c2d1e5a137715fa90f0",
  "test11ProductLastPage": "dfbff9fa32385af19017d5bf092d7585a2ee544fbf6236b4ab9f2e4047249deb",
  "test12MergeLastPageProduct": "d714250714b47751e4351da8e9e7cfdebab54f04b2887f398af94c24fe277227",
  "test13UnitLastPage": "2f68b7cd2bd0341a0af84ce56efa00cfa6958b76fd6c45cd02a34833262f8b8a",
  "test14DisableLastPageUnit": "0043e876fd0ad8ab6f9f72003b253f16801e1de0ea47d2c4482d3650b5bcea72",
  "test15ExpenseWriteReopen": "cf3dc6c1dd26d9d90886821ddede790ad869da98cfd7350e9478586b385440cb",
  "test16IncomeContinueEdit": "18401e768f377147c6636bacff4fdf315542cfa77829cde27354f2518ee04bce",
  "test17ExpenseTemplateUpsert": "6119c13de7eab02131d4c5e4bf571b621cd36f8b325ca8b66a0b9c11f14b3ab9",
  "test18ExpenseTemplateFill": "0eb5d84d45ca58ffb036452d5bd56388ff65e2a84673b907890bd1f46d7241a6",
  "test19DisableTemplateUnit": "08cba6a2a19f64ccb405fff349aa06b3d6e09634f07575473e237f64693de22e",
  "test20TemplateFallbackRemove": "c27461514095145630f9f566c34c44f1f42281fcbb04039f1b4df01ce88147b4",
  "test21IncomeTemplateCycle": "376578907cbb09c91e84f7ef6298a34cbe96fb685acc6be1356a6a341158281d",
  "test22PrepareDualDrafts": "891999c12c8501292b04fdc1250f9a198247815d6d90a6709e41851f5692ddf8",
  "test23SaveThemePreference": "32a2f8996800dd927346d039c16362eb7cfb9c8b18a4bffd891ad40b12391db2",
  "test24RelaunchPersonalState": "181be70467e6b720ebcf701298ce4973161080505395fd951a9f020ad5425f5c",
  "test25ResetPreferencesKeepsDrafts": "20b5f820b600a4ec7ba895d65d6dd05f60c2b9fddaae64bfee34f485eba4ffff",
  "test26AdjustmentCreate": "4b9cf2ec3fbb6656ca37ef11ac50c30504fc20b1d66057bef86b244614a5db5c",
  "test27AdjustmentLimits": "ae2e6584d1ef4e63be9110c736f75cdde4ac22d43f3785573c010f134c42b7a1",
  "test28SourceTrashRestore": "8759929dcbc056e168db6bdc04938ec66282f4c7e67749301ef3f5f7f0a93a24",
  "test29LinkedPurgeCancelConfirm": "5ee97ee2fc661341b24f4c5ab27863264996683aafecaa9fb375cc4b93d6dfba",
  "test30AutomaticCleanup": "8ca1e4ebe6e2c91f893560991cf037ae4a4f2607956993a6483bf0517084b688",
  "test31LedgerPagingSearch": "459a4b877efc2a599a1881a50c368ebb611fa3a46ae6a5be3334f4a773ccc466",
  "test32LedgerFilterReset": "d77588827ae016c507e9cb0afb981c7761f67d4b44cc1458f46cc190561f0a81",
  "test33LedgerEditReturn": "4ce5c8b2ed88c6d12a6af7ac5ff54639ca3cbe4084b867ef5550b2d4c248bf03",
  "test34LedgerUnicodeInput": "5693642b27e2d9adc480b508bc03f39b3b706af186981ea7982a76955c18099f",
  "test35LedgerUnicodePaste": "6305ad9d7b6ad402861caef423db5cd6517020214f0b2d32b62f4c241f490925",
  "test36ReportOverview": "21934e55b9f93d55782f677d4aacbb3241845e8b99ecfc253136729eb3759cb1",
  "test37ReportTimeGrains": "a42b9d77eba3249b9fedd8e065fdbd36154dcc70387788186f7c79f63a0b3fa2",
  "test38ReportDrillReturn": "3c022bd02046f5fd3273ba8aa7b833ca8b5493aee0d633b8d47fa506fbbd8891",
  "test39ReportComparison": "9ea9d7c315be5b3a69f54e2fd126f72fc7312e5b8d1ca772c2b648f25280e67a",
  "test37ReportTimeGrainsQuarterYear": "d4d1cfbf37dceaae7d3415c3b34cac6174420b903e12bdc3aaa24e2887f243c5",
  "test36ReportTimePreparation": "69e80fe12b4cadf0a5d3550a27b1faca2633e4c1ae9040fec4967d1b6feb4302",
  "test00PrepareReportApp": "382ec4533017ee5a80f2c163e57973ea0943e9602bcf2cfb43b41e2bc58fd216",
  "test40ExpenseDimensionGroups": "64a8400a4929dea469966185fb76df3b0d4e424f61c99e013db3db157e831cfd",
  "test41ExpenseDimensionAnalysis": "73449ff8c44e870ca32026a9705986119b321a8ce06c97ef7db2ad84734af6df",
  "test42IncomeDimensions": "4b82726b02650d3e76474f57945f985a4ac09ffef1168942ca4450db67e87d58",
  "test43QualityThresholdDrill": "d5eede32031d43a83b25f7d8209899afed421c4f862e7c20dfcc3f2766f78832",
  "test00PrepareDimensionReport": "382ec4533017ee5a80f2c163e57973ea0943e9602bcf2cfb43b41e2bc58fd216",
  "test40ExpensePaymentChannels": "e3cbacb556e6550ff18238e3d70bfe27e36c8201538c602216ce8478d462ce04",
  "test40ExpenseLocations": "f38ef4537c37470e8963739b3d9337bec572d1558f788586f2ca65d6b98047a6",
  "test41ExpenseFrequencyQuality": "0b6903bcbce46d4fd7a4c0e61679f2400853e9e4b8e5d8027ff232fcc0cf25c2",
  "test42IncomePayerName": "4b9f13d6e57e94564740a76c840f685fee5918510970a2ba47a6061d77449e07",
  "test42IncomeFrequency": "ec86c3ad815da93daaa8b0cb8d1d0a67e979b5529d183a04c8045b62422b1732",
  "test44DataCsv": "751bf8a9527e8919b28fa66fadab856ceec0faf8ac288652f12027a5405daa18",
  "test45DataBackupSave": "5f8ed5b58466d52b523af417ae5f5db348bd4a81ade011415fbfbd8a9db56973",
  "test46DataWrongPassword": "b3e85f5dcf90091ea516973ca5c03a9d3fccd95efb27d22e2b32b1f5b69aabc4",
  "test47DataRestorePreviewCancel": "856c43df4cd370f731ac0344f0bdf9df72ce841a6d58c5dd23576fbb9a127ff2",
  "test48DataRestoreConfirm": "06d98885b05cf1e7be2d1f55d3d910382e44bbc3715fa77cbc4d0f46f61d371b",
  "test49DataClearCancelConfirm": "f860f0a505fc3d82517b487e22246408b884335f762165c6db9cfe5feecb7b13",
  "test50DataExternalRestore": "370231e6c5f97adadc5ed840160152b607d84a18431c015ea55bae5429f90cad",
  "test45DataBackupCancel": "d15264a8860485373f42c7402845d04fa3eacbe2b7d21cd22f3afd46f6d8c46b",
  "test51IosKeyboardNavigation": "d92802c2905c7caa9b4c27a21975745bc10c65857a8947351028b0319ae58d14",
  "test52IosCandidatesAndDate": "757299942237e1a5d80ea858576283fb4d6bf461c752af6f5920c073a79f2116",
  "test53IosLandscapeCandidates": "548e3b72bf043dcc60ed514412998b07fd1e444b8338d9813fee6c43bf667657",
  "test54InternalSnapshotRecovery": "9315b4f917893a1c662f76ba35d4cb4a24db0d29dcfc91856083bafd116ce775",
  "test55StartupSnapshotRecovery": "382ec4533017ee5a80f2c163e57973ea0943e9602bcf2cfb43b41e2bc58fd216",
  "test00DebugKeyboardReady": "b07652a7828f03bf1f9b07e77612d09654f83cdf08b9cf8b086ec9d4d19507a8",
  "test16IncomeBSaveContinue": "02a1a30bde20a8cef299dfe57687749d42c83b2a4d8fbb5c6941dc737df6b782",
  "test16IncomeCFocusHandoff": "f8997c1eccf7e607e50c7e1b0e180c726f2c295900b71083f2818e438161b610"
}

const pageCases = [
  {
    pages: [entry, profile, ...dictionaries], names: [
      'test00EightOriginalEntries', 'test01CreateProduct', 'test02RenameProduct', 'test03CreateCategory',
      'test04CreateUnit', 'test05CreateFunding', 'test06DisableCandidates', 'test07RestoreCandidates',
      'test08MergeCancel', 'test09MergeConfirm', 'test10RelaunchedMergeCandidates', 'test11ProductLastPage',
      'test12MergeLastPageProduct', 'test13UnitLastPage', 'test14DisableLastPageUnit',
    ]
  },
  {
    pages: [entry, ledger], names: [
      'test15ExpenseWriteReopen', 'test16IncomeContinueEdit', 'test00DebugKeyboardReady', 'test16IncomeBSaveContinue',
      'test16IncomeCFocusHandoff',
    ]
  },
  {
    pages: [entry, profile, ...dictionaries], names: [
      'test17ExpenseTemplateUpsert', 'test18ExpenseTemplateFill', 'test19DisableTemplateUnit', 'test20TemplateFallbackRemove',
      'test21IncomeTemplateCycle', 'test22PrepareDualDrafts', 'test23SaveThemePreference', 'test24RelaunchPersonalState',
      'test25ResetPreferencesKeepsDrafts',
    ]
  },
  {
    pages: [ledger, entry], names: [
      'test26AdjustmentCreate', 'test27AdjustmentLimits', 'test28SourceTrashRestore', 'test29LinkedPurgeCancelConfirm',
      'test30AutomaticCleanup', 'test31LedgerPagingSearch', 'test32LedgerFilterReset', 'test33LedgerEditReturn',
      'test34LedgerUnicodeInput', 'test35LedgerUnicodePaste',
    ]
  },
  {
    pages: [reports, ledger], names: [
      'test36ReportOverview', 'test37ReportTimeGrains', 'test38ReportDrillReturn', 'test39ReportComparison',
      'test37ReportTimeGrainsQuarterYear', 'test36ReportTimePreparation', 'test40ExpenseDimensionGroups', 'test41ExpenseDimensionAnalysis',
      'test42IncomeDimensions', 'test43QualityThresholdDrill', 'test40ExpensePaymentChannels', 'test40ExpenseLocations',
      'test41ExpenseFrequencyQuality', 'test42IncomePayerName', 'test42IncomeFrequency',
    ]
  },
  {
    pages: [reports], names: [
      'test00PrepareReportApp', 'test00PrepareDimensionReport',
    ]
  },
  {
    pages: [profile], names: [
      'test44DataCsv', 'test45DataBackupSave', 'test46DataWrongPassword', 'test47DataRestorePreviewCancel',
      'test48DataRestoreConfirm', 'test49DataClearCancelConfirm', 'test50DataExternalRestore', 'test45DataBackupCancel',
      'test54InternalSnapshotRecovery', 'test55StartupSnapshotRecovery',
    ]
  },
  {
    pages: [entry, ledger, profile], names: [
      'test51IosKeyboardNavigation', 'test52IosCandidatesAndDate', 'test53IosLandscapeCandidates',
    ]
  },
]

/** Reviewed navigation only; a new/unclassified case keeps the full tree until explicitly mapped. */
export function uiPageSeeds(id, root) {
  const name = id.split('/').at(-1)
  if (root) {
    try {
      const source = fs.readFileSync(path.join(root, 'app/ios/App/UITests/DictionaryTouchTests.swift'), 'utf8')
      if (swiftCaseInput(source, name) !== reviewedCases[name]) return undefined
    } catch {
      return undefined
    }
  }
  return pageCases.find(group => group.names.includes(name))?.pages
}

/** A reviewed leaf-test update must not change every other case's scope guard. Unknown policy shapes stay byte-bound. */
export function uiScopePolicyInput(source, name) {
  try {
    const ts = require('typescript'), tree = ts.createSourceFile('policy.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    if (tree.parseDiagnostics.length) return source
    const declarations = tree.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations])
      .filter(node => ts.isIdentifier(node.name) && node.name.text === 'reviewedCases')
    if (declarations.length !== 1 || !ts.isObjectLiteralExpression(declarations[0].initializer)) return source
    const values = new Map()
    for (const property of declarations[0].initializer.properties) {
      if (!ts.isPropertyAssignment(property) || !ts.isStringLiteral(property.name) || !ts.isStringLiteral(property.initializer) || values.has(property.name.text)) return source
      values.set(property.name.text, property.initializer.text)
    }
    let references = 0, known = true
    const walk = node => {
      if (ts.isIdentifier(node) && node.text === 'reviewedCases' && node !== declarations[0].name) {
        references++
        if (!ts.isElementAccessExpression(node.parent) || node.parent.expression !== node ||
          !ts.isIdentifier(node.parent.argumentExpression) || node.parent.argumentExpression.text !== 'name') known = false
      }
      ts.forEachChild(node, walk)
    }
    walk(tree)
    if (!known || references !== 1 || !values.has(name)) return source
    const literal = declarations[0].initializer
    // For a scoped case its reviewed value already equals the actual Swift case hash,
    // which caseMeasurement binds separately. Other cases' guard data are not its inputs.
    return source.slice(0, literal.getStart(tree)) + '{}' + source.slice(literal.end)
  } catch {
    return source
  }
}

/** Fail closed on unresolved imports or syntax. Global Vue styles/normal scripts remain shared inputs. */
export function uiSourceScope(root, id, onUnknown = () => { }) {
  const seeds = uiPageSeeds(id, root)
  if (!seeds) return undefined
  try {
    const ts = require('typescript'), { parse } = require('@vue/compiler-sfc')
    const files = new Set(), globals = new Map(), visited = new Set(), moduleVisits = new Set()
    const printer = ts.createPrinter({ removeComments: true })
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'app/package.json'), 'utf8'))
    const packages = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {})])
    const sourceRoot = path.join(root, 'app/src')
    if (!fs.existsSync(sourceRoot)) return undefined
    const plain = relative => {
      const file = path.join(root, relative)
      if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('非普通源文件。')
      return fs.readFileSync(file, 'utf8')
    }
    const resolve = (from, specifier) => {
      if (!specifier.startsWith('.') && !specifier.startsWith('@/')) {
        const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
        if (specifier.startsWith('node:') || packages.has(name)) return undefined
        throw new Error('未知模块别名。')
      }
      const raw = specifier.split(/[?#]/)[0]
      const base = raw.startsWith('@/') ? path.join(root, 'app/src', raw.slice(2)) : path.resolve(root, path.dirname(from), raw)
      if (!base.startsWith(sourceRoot + path.sep)) throw new Error('未知源码边界。')
      const found = [base, ...['.ts', '.tsx', '.d.ts', '.js', '.vue', '.json', '/index.ts', '/index.js'].map(ext => base + ext)]
        .find(file => fs.existsSync(file) && fs.lstatSync(file).isFile())
      if (!found) throw new Error('源码依赖缺失：' + from + ' → ' + specifier)
      return path.relative(root, found).split(path.sep).join('/')
    }
    const dependencies = (node, follow) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        if (!ts.isStringLiteral(node.moduleSpecifier)) throw new Error('未知导入。')
        follow(node.moduleSpecifier.text)
      }
      if (ts.isImportTypeNode(node)) {
        if (!ts.isLiteralTypeNode(node.argument) || !ts.isStringLiteral(node.argument.literal)) throw new Error('未知类型导入。')
        follow(node.argument.literal.text)
      }
      if (ts.isImportEqualsDeclaration(node)) {
        if (!ts.isExternalModuleReference(node.moduleReference) || !ts.isStringLiteral(node.moduleReference.expression))
          throw new Error('未知模块别名。')
        follow(node.moduleReference.expression.text)
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL' &&
        node.arguments?.length && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[0].text.startsWith('.'))
        follow(node.arguments[0].text)
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && ['Worker', 'SharedWorker'].includes(node.expression.text) &&
        !(node.arguments?.[0] && ts.isNewExpression(node.arguments[0]) && ts.isIdentifier(node.arguments[0].expression) &&
          node.arguments[0].expression.text === 'URL' && ts.isStringLiteralLike(node.arguments[0].arguments?.[0])))
        throw new Error('未知 Worker 依赖。')
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
        if (node.arguments.length !== 1 || !ts.isStringLiteralLike(node.arguments[0])) throw new Error('动态依赖无法确定。')
        follow(node.arguments[0].text)
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ['glob', 'globEager'].includes(node.expression.name.text)) throw new Error('动态资源集合保持全量绑定。')
      ts.forEachChild(node, child => dependencies(child, follow))
    }
    // Router imports evaluate even when their page is never mounted. Keep eager
    // imports/hoisted options and their dependencies without binding that page's
    // template, instance setup body or local styles to every UI case.
    const visitModule = relative => {
      if (!relative.endsWith('.vue')) { visit(relative); return }
      if (visited.has(relative) || moduleVisits.has(relative)) return
      moduleVisits.add(relative)
      const { descriptor, errors } = parse(plain(relative), { filename: relative })
      if (errors.length || descriptor.script?.src || descriptor.scriptSetup?.src) throw new Error('未知组件语法。')
      if (descriptor.script) { visit(relative); return }
      const tree = ts.createSourceFile(relative, descriptor.scriptSetup?.content ?? '', ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
      if (tree.parseDiagnostics.length) throw new Error('源码解析失败。')
      const surface = []
      const follow = specifier => {
        const target = resolve(relative, specifier)
        if (target) visitModule(target)
      }
      for (const reference of tree.referencedFiles)
        follow(reference.fileName.startsWith('.') ? reference.fileName : './' + reference.fileName)
      if (tree.typeReferenceDirectives.length) throw new Error('组件类型引用保持完整绑定。')
      for (const statement of tree.statements) {
        if (ts.isImportDeclaration(statement)) {
          if (!ts.isStringLiteral(statement.moduleSpecifier)) throw new Error('未知导入。')
          surface.push(printer.printNode(ts.EmitHint.Unspecified, statement, tree))
          follow(statement.moduleSpecifier.text)
        } else if (ts.isExportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)) {
          throw new Error('未知组件模块转接。')
        }
      }
      const hoisted = node => {
        if (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)) return
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
            ['defineOptions', 'defineProps', 'defineEmits', 'withDefaults'].includes(node.expression.text) && node.arguments.length) {
          surface.push(node.expression.text + ':' + node.arguments.map(arg => printer.printNode(ts.EmitHint.Unspecified, arg, tree)).join(','))
          for (const argument of node.arguments) dependencies(argument, follow)
        }
        ts.forEachChild(node, hoisted)
      }
      hoisted(tree)
      if (surface.length) globals.set(relative, [...(globals.get(relative) ?? []), { module: surface }])
    }
    const visit = relative => {
      if (visited.has(relative)) return
      visited.add(relative)
      const raw = plain(relative)
      files.add(relative)
      let scripts = [raw]
      if (relative.endsWith('.vue')) {
        const { descriptor, errors } = parse(raw, { filename: relative })
        if (errors.length || descriptor.script?.src || descriptor.scriptSetup?.src) throw new Error('未知组件语法。')
        scripts = [descriptor.script?.content, descriptor.scriptSetup?.content].filter(Boolean)
        for (const style of descriptor.styles) if (style.src) visit(resolve(relative, style.src))
      } else if (!/\.[cm]?[jt]sx?$/.test(relative)) {
        // Styles may contain relative imports/assets; hashing every non-code asset below keeps them protected.
        return
      }
      for (const script of scripts) {
        const tree = ts.createSourceFile(relative, script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
        if (tree.parseDiagnostics.length) throw new Error('源码解析失败。')
        const follow = specifier => {
          const target = resolve(relative, specifier)
          if (target) {
            if (relative === 'app/src/router/index.ts' && routedPages.has(target)) visitModule(target)
            else visit(target)
          }
        }
        for (const reference of tree.referencedFiles)
          follow(reference.fileName.startsWith('.') ? reference.fileName : './' + reference.fileName)
        dependencies(tree, follow)
      }
    }
    const scan = directory => {
      for (const name of fs.readdirSync(path.join(root, directory)).sort()) {
        const relative = directory + '/' + name, stat = fs.lstatSync(path.join(root, relative))
        if (stat.isSymbolicLink()) throw new Error('源码链接。')
        if (stat.isDirectory()) scan(relative)
        else if (relative.endsWith('.vue')) {
          const { descriptor, errors } = parse(plain(relative), { filename: relative })
          if (errors.length || descriptor.script?.src || descriptor.scriptSetup?.src) throw new Error('未知组件语法。')
          // Non-setup scripts can execute at import time; unscoped CSS affects inactive pages too.
          if (descriptor.script) visit(relative)
          const styles = descriptor.styles.filter(sharedStyle)
          if (styles.length) globals.set(relative, styles.map(style => ({ content: style.content, src: style.src, attrs: style.attrs })))
          for (const style of descriptor.styles) if (style.src) visit(resolve(relative, style.src))
        } else if (relative.endsWith('.d.ts')) visit(relative) // ambient contracts can affect Vue macros without a direct import
        else if (!/\.(?:[cm]?[jt]sx?|map)$/.test(relative)) files.add(relative)
      }
    }
    scan('app/src')
    for (const file of ['app/src/main.ts', entry, ...seeds]) visit(file)
    return { files, globals, caseName: id.split('/').at(-1) }
  } catch (error) {
    onUnknown(error)
    return undefined
  }
}
