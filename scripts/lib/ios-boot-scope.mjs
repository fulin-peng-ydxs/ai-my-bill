import { createRequire } from 'node:module'

const require = createRequire(new URL('../../app/package.json', import.meta.url))

/** Exclude only an explicit Linux leaf in a group proven to contain no environment suite.
 * Keep the entire shared frame, imports, startup/ownership checks and finally cleanup.
 * Unknown syntax, dispatch, mutable/escaped routing bindings retain the complete producer.
 */
export function bootGroupInput(text) {
  try {
    const ts = require('typescript'), source = ts.createSourceFile('ci-producer.mjs', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    if (source.parseDiagnostics.length) return undefined
    const functions = source.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === 'executeGroup')
    if (functions.length !== 1 || functions[0].parameters[2]?.getText(source) !== 'group') return undefined
    const fn = functions[0], statements = fn.body?.statements ?? []
    const compact = node => {
      if (!node) return undefined
      const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, node.getText(source))
      let value = ''
      while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) value += scanner.getTokenText()
      return value
    }
    const declarations = statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : [])
    const suites = declarations.filter(node => node.name.getText(source) === 'suites')
    if (suites.length !== 1 || compact(suites[0].initializer) !== 'plan.suites.filter((s)=>executionGroup(s)===group)' ||
        !(suites[0].parent.flags & ts.NodeFlags.Const)) return undefined
    const loops = [], environment = [], leaves = []
    const prefix = "group==='linux'&&!suites.some(item=>item.kind==='environment')"
    const contains = (node, name) => {
      let found = false
      const visit = child => { if (ts.isIdentifier(child) && child.text === name) found = true; ts.forEachChild(child, visit) }
      visit(node); return found
    }
    const inspect = node => {
      if (ts.isForOfStatement(node) && compact(node.expression) === 'suites' && compact(node.initializer) === 'constsuite') loops.push(node)
      if (ts.isIfStatement(node) && compact(node.expression) === "suite.kind==='environment'") environment.push(node)
      // These bindings must remain local and immutable. Array aliases/unknown calls could change membership.
      if (ts.isIdentifier(node) && node.text === 'suites' && node !== suites[0].name &&
          !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        const parent = node.parent
        if (!(ts.isPropertyAccessExpression(parent) && parent.expression === node && ['some','length'].includes(parent.name.text)) &&
            !(ts.isForOfStatement(parent) && parent.expression === node)) throw new Error('Unknown suites alias')
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
          ['group','suites','suite'].some(name => contains(node.left, name))) throw new Error('Mutable routing')
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
          ['group','suites','suite'].some(name => contains(node.operand, name)) &&
          [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) throw new Error('Mutable routing')
      if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer) &&
          ['group','suites'].some(name => contains(node.initializer, name))) throw new Error('Mutable routing loop')
      if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) ||
          ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node)) && node.name &&
          ['group','suites'].some(name => contains(node.name, name)) && node !== suites[0] && node !== fn.parameters[2])
        throw new Error('Shadowed routing')
      // Reject capability references too: `(eval)(...)` and aliased constructors evade call-name checks.
      if (ts.isIdentifier(node) && ['eval','Function'].includes(node.text))
        throw new Error('Dynamic routing')
      if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) &&
          ['globalThis','global','window','self'].includes(node.expression.text)) throw new Error('Computed global routing')
      if (ts.isIfStatement(node) && ts.isBinaryExpression(node.expression) &&
          node.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        // The leftmost two conditions alone prove this branch cannot run for an environment group.
        let left = node.expression
        while (ts.isBinaryExpression(left) && left.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && compact(left) !== prefix)
          left = left.left
        if (compact(left) === prefix) leaves.push(node)
      }
      ts.forEachChild(node, inspect)
    }
    inspect(fn)
    if (loops.length !== 1 || environment.length !== 1 || environment[0].pos <= loops[0].pos ||
        environment[0].end >= loops[0].end || !leaves.every(node =>
      node.pos > loops[0].pos && node.end < loops[0].end && node.pos > environment[0].pos)) return undefined
    const transformed = ts.transform(source, [context => {
      const visit = node => leaves.includes(node) ? (node.elseStatement ? ts.visitNode(node.elseStatement, visit) : ts.factory.createEmptyStatement())
        : ts.visitEachChild(node, visit, context)
      return node => ts.visitNode(node, visit)
    }])
    try { return ts.createPrinter({ removeComments: true }).printFile(transformed.transformed[0]) }
    finally { transformed.dispose() }
  } catch { return undefined }
}

/** Only the CLI's proven debug-create route can exclude the App test body and full Shell runner.
 * Unknown dispatch, additional references or parse errors retain the complete input.
 */
export function bootProgramInput(text) {
  try {
    const ts = require('typescript')
    const source = ts.createSourceFile('ios-app.mjs', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    if (source.parseDiagnostics.length) return undefined
    const functions = source.statements.filter(ts.isFunctionDeclaration)
    const main = functions.filter(node => node.name?.text === 'main')
    const partial = functions.filter(node => node.name?.text === 'runPartial')
    if (main.length !== 1 || partial.length !== 1 || !partial[0].body) return undefined
    const statements = main[0].body?.statements ?? []
    const branch = (index, operator, value) => statements.find(node => {
      if (!ts.isIfStatement(node) || !ts.isBinaryExpression(node.expression)) return false
      const condition = node.expression, target = condition.left
      return condition.operatorToken.kind === operator && ts.isElementAccessExpression(target) &&
        ts.isIdentifier(target.expression) && target.expression.text === 'args' &&
        ts.isNumericLiteral(target.argumentExpression) && target.argumentExpression.text === String(index) &&
        ts.isStringLiteral(condition.right) && condition.right.text === value
    })
    const full = branch(0, ts.SyntaxKind.ExclamationEqualsEqualsToken, 'debug')
    const create = branch(1, ts.SyntaxKind.EqualsEqualsEqualsToken, 'create')
    const returns = node => node && !node.elseStatement && ts.isBlock(node.thenStatement) &&
      ts.isReturnStatement(node.thenStatement.statements.at(-1))
    if (!returns(full) || !returns(create) || statements.indexOf(full) >= statements.indexOf(create)) return undefined
    const references = [], shells = []
    const visit = node => {
      if (ts.isIdentifier(node) && node.text === 'runPartial') references.push(node)
      if (ts.isStringLiteral(node) && node.text === 'scripts/lib/ios-app-full.sh') shells.push(node)
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ['eval', 'Function'].includes(node.expression.text))
        throw new Error('Unknown dynamic CLI dispatch')
      ts.forEachChild(node, visit)
    }
    visit(source)
    const last = statements.at(-1)
    if (references.length !== 2 || !ts.isExpressionStatement(last) || !ts.isAwaitExpression(last.expression) ||
      !ts.isCallExpression(last.expression.expression) || last.expression.expression.expression.getText(source) !== 'runPartial' ||
      references[1].pos < last.pos || references[1].end > last.end || statements.indexOf(create) >= statements.length - 1)
      return undefined
    const inside = (node, parent) => node.pos >= parent.pos && node.end <= parent.end
    if (shells.length !== 2 || shells.some(node => !inside(node, full.thenStatement) && !inside(node, partial[0].body)))
      return undefined
    // Keep signatures, dispatch, boot, cancellation, ownership and cleanup byte-bound.
    return text.slice(0, partial[0].body.pos) + '{ /* App/UI test body, unreachable during debug create */ }' + text.slice(partial[0].body.end)
  } catch {
    return undefined
  }
}
