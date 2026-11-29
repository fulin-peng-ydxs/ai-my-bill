import { createRequire } from 'node:module'

const require = createRequire(new URL('../../app/package.json', import.meta.url))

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
