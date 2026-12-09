/** Shared, per-analysis limits. Overrides may only tighten production budgets. */
export function dependencyAnalysisBudget(options = {}) {
  const defaults = { maxSteps: 2000000, maxDepth: 128, maxSource: 1048576, maxTotal: 16777216, maxMs: 5000 }
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !Object.hasOwn(defaults, key) && key !== 'now') ||
      options.now !== undefined && typeof options.now !== 'function') throw new Error('依赖分析预算无效。')
  const limits = Object.fromEntries(Object.entries(defaults).map(([key, ceiling]) => {
    const value = options[key] ?? ceiling
    if (!Number.isSafeInteger(value) || value <= 0 || value > ceiling) throw new Error('依赖分析预算无效。')
    return [key, value]
  }))
  const now = options.now ?? (() => performance.now()), started = now(), sources = new Map()
  let steps = 0, depth = 0, total = 0, exhausted = false
  const fail = reason => {
    exhausted = true
    throw Object.assign(new Error('依赖分析超出预算：' + reason), { code: 'IOS_DEPENDENCY_ANALYSIS_BUDGET' })
  }
  const step = (count = 1) => {
    if (exhausted) fail('已停止')
    steps += count
    if (steps > limits.maxSteps) fail('操作数')
    if ((steps & 127) === 0 || count === 0) {
      const elapsed = now() - started
      if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > limits.maxMs) fail('耗时')
    }
  }
  return {
    step,
    fileSize(size) {
      step(0)
      if (!Number.isSafeInteger(size) || size < 0 || size > limits.maxSource) fail('单文件体积')
    },
    source(file, text) {
      step(0)
      if (typeof text !== 'string') fail('源码格式')
      const size = Buffer.byteLength(text, 'utf8')
      if (size > limits.maxSource) fail('单文件体积')
      total += Math.max(0, size - (sources.get(file) ?? 0))
      sources.set(file, Math.max(size, sources.get(file) ?? 0))
      if (total > limits.maxTotal) fail('源码总体积')
    },
    enter() {
      step()
      if (++depth > limits.maxDepth) fail('求值深度')
    },
    leave() { depth-- },
    stats: () => ({ steps, total, exhausted })
  }
}

/** Resolve lexical loader bindings without reading dependencies or executing source.
 * Ambiguous writes/escaping loaders retain all test dependencies instead of guessing.
 */
export function moduleLoads(ts, tree, { format = 'unknown', budget = dependencyAnalysisBudget() } = {}) {
  budget.source(tree.fileName, tree.text)
  format = /\.(?:mjs|mts|vue)$/.test(tree.fileName) ? 'module'
    : /\.(?:cjs|cts)$/.test(tree.fileName) ? 'commonjs' : format
  if (!['module', 'commonjs', 'unknown'].includes(format)) throw new Error('构建模块格式未知。')
  const options = { noLib: true, noResolve: true, allowJs: true, allowNonTsExtensions: true, target: ts.ScriptTarget.Latest }
  const host = {
    getSourceFile: name => name === tree.fileName ? tree : undefined,
    getDefaultLibFileName: () => '', writeFile: () => {}, getCurrentDirectory: () => '/',
    getDirectories: () => [], fileExists: name => name === tree.fileName,
    readFile: name => name === tree.fileName ? tree.text : undefined,
    getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n'
  }
  const program = ts.createProgram([tree.fileName], options, host)
  if (program.getSourceFile(tree.fileName) !== tree) throw new Error('构建加载器作用域未绑定。')
  const checker = program.getTypeChecker()
  const writes = new Map()
  const kinds = new Map()
  const pending = new Set()
  const loads = []
  const globals = new Map(['require', 'module'].map(name => [name, { name, declarations: [] }]))
  const symbol = node => (ts.isExportSpecifier(node.parent)
    ? checker.getExportSpecifierLocalTargetSymbol(node.parent) : checker.getSymbolAtLocation(node)) ??
    (ts.isIdentifier(node) ? globals.get(node.text) : undefined)
  const appendWrite = (key, event) => {
    if (!writes.has(key)) writes.set(key, [])
    writes.get(key).push(event)
  }
  const assignment = node => ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  const scan = node => {
    budget.enter()
    try {
      if (assignment(node) && ts.isIdentifier(node.left)) {
        const key = symbol(node.left)
        if (key) appendWrite(key, { node, value: node.right, operator: node.operatorToken.kind })
      }
      if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
        const target = ts.isVariableDeclarationList(node.initializer)
          ? node.initializer.declarations[0]?.name : node.initializer
        if (target && ts.isIdentifier(target)) {
          const key = symbol(target)
          if (key) appendWrite(key, { node, value: node.expression, operator: 'iteration' })
        }
      }
      ts.forEachChild(node, scan)
    } finally {
      budget.leave()
    }
  }
  scan(tree)
  const imported = declaration => {
    if (ts.isImportEqualsDeclaration(declaration) && ts.isExternalModuleReference(declaration.moduleReference)) {
      const specifier = declaration.moduleReference.expression
      return specifier && ts.isStringLiteralLike(specifier) && ['node:module', 'module'].includes(specifier.text)
        ? 'module' : 'plain'
    }
    let parent = declaration
    while (parent && !ts.isImportDeclaration(parent)) parent = parent.parent
    if (!parent || !['node:module', 'module'].includes(parent.moduleSpecifier.text)) return 'plain'
    if (ts.isNamespaceImport(declaration) || ts.isImportClause(declaration)) return 'module'
    if (ts.isImportSpecifier(declaration)) {
      const name = (declaration.propertyName ?? declaration.name).text
      return name === 'createRequire' ? 'factory' : name === 'Module' ? 'module' : 'plain'
    }
    return 'plain'
  }
  const globalKind = name => name === 'require' ? 'loader' : name === 'module' ? 'module' : 'plain'
  const capability = value => ['module', 'loader', 'resolver', 'factory', 'import-meta'].includes(value)
  // Assignment both stores and returns a value. Share the result rules with the
  // wrapper timeline, and evaluate logical RHS values only when needed to decide.
  const assignmentValue = (operator, current, right) => {
    if (operator === ts.SyntaxKind.EqualsToken) return right()
    if (capability(current) && [ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken].includes(operator) ||
        current === 'undefined' && operator === ts.SyntaxKind.AmpersandAmpersandEqualsToken) return current
    if (current === 'undefined' && [ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken].includes(operator) ||
        capability(current) && operator === ts.SyntaxKind.AmpersandAmpersandEqualsToken) return right()
    const next = right()
    return current === 'plain' && next === 'plain' ? 'plain' : 'uncertain'
  }
  const transparent = node => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)
  const ambient = declaration => {
    for (let node = declaration; node && !ts.isSourceFile(node); node = node.parent) {
      if (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient) return true
    }
    return tree.isDeclarationFile
  }
  const wrapperBinding = declaration => {
    if (!ts.isVariableDeclaration(declaration) ||
        !ts.isVariableDeclarationList(declaration.parent) || declaration.parent.flags & ts.NodeFlags.BlockScoped)
      return false
    // var crosses ordinary blocks, but not a function, namespace or class static block.
    for (let scope = declaration.parent; scope; scope = scope.parent) {
      if (ts.isFunctionLike(scope) || ts.isModuleBlock(scope) || ts.isClassStaticBlockDeclaration(scope)) return false
      if (ts.isSourceFile(scope)) {
        if (ts.isForInStatement(declaration.parent.parent) || ts.isForOfStatement(declaration.parent.parent))
          throw new Error('构建加载器循环赋值无法确认。')
        return true
      }
    }
    return false
  }
  const executionScope = node => {
    for (let scope = node; scope; scope = scope.parent) {
      if (ts.isFunctionLike(scope) || ts.isModuleBlock(scope) ||
          ts.isClassStaticBlockDeclaration(scope) || ts.isSourceFile(scope)) return scope
    }
  }
  const wrapperPlans = new Map()
  const wrapperPlan = key => {
    if (wrapperPlans.has(key)) return wrapperPlans.get(key)
    const declarations = (key.declarations ?? []).filter(declaration => !ambient(declaration))
    let plan
    if (globalKind(key.name) !== 'plain' && (!declarations.length || declarations.some(wrapperBinding))) {
      const initializers = declarations.filter(declaration => ts.isVariableDeclaration(declaration) && declaration.initializer)
        .map(node => ({ node, value: node.initializer, operator: ts.SyntaxKind.EqualsToken }))
      plan = {
        // Function declarations replace a same-named CJS parameter at function entry.
        initial: declarations.some(ts.isFunctionDeclaration) ? 'plain' : format === 'commonjs' ? globalKind(key.name)
          : format === 'module' && declarations.some(wrapperBinding) ? 'undefined' : 'uncertain',
        events: [...initializers, ...(writes.get(key) ?? [])].sort((left, right) => left.node.end - right.node.end)
      }
      plan.states = [plan.initial]
      plan.deferred = plan.events.some(event => event.operator === 'iteration' || executionScope(event.node) !== tree)
    }
    wrapperPlans.set(key, plan)
    return plan
  }
  const directWrite = node => {
    if (ts.isVariableDeclaration(node)) return ts.isVariableStatement(node.parent.parent) && node.parent.parent.parent === tree
    let outer = node
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent
    return ts.isExpressionStatement(outer.parent) && outer.parent.parent === tree
  }
  const wrapperValue = (plan, reference) => {
    // Lexical position cannot prove when closures run. Unknown control flow never
    // uses a later plain value to erase the wrapper's earlier loader capability.
    if (plan.events.length && (executionScope(reference) !== tree || plan.deferred))
      throw new Error('构建加载器延迟执行时序无法确认。')
    let low = 0, high = plan.events.length
    const position = reference.getStart(tree)
    while (low < high) {
      budget.step()
      const middle = (low + high) >>> 1
      if (plan.events[middle].node.end <= position) low = middle + 1
      else high = middle
    }
    // Cache contiguous prefixes once. Self-reads consume an already computed prefix;
    // a cycle requiring an unfinished/future prefix is rejected, never cached as plain.
    if (plan.states.length <= low) {
      if (plan.computing) throw new Error('构建加载器赋值存在递归依赖。')
      plan.computing = true
      try {
        while (plan.states.length <= low) {
          budget.step()
          const event = plan.events[plan.states.length - 1]
          let value = plan.states.at(-1)
          if (!directWrite(event.node)) value = 'uncertain'
          else value = assignmentValue(event.operator, value, () => kind(event.value))
          plan.states.push(value)
        }
      } finally {
        plan.computing = false
      }
    }
    const value = plan.states[low]
    if (value === 'uncertain') throw new Error('构建加载器分支或复合赋值时序无法确认。')
    return value
  }
  const memberKind = (base, name) => {
    if (capability(base) && name === undefined) throw new Error('构建加载器存在计算属性。')
    if (base === 'import-meta') return name === 'resolve' ? 'resolver' : 'plain'
    if (base === 'module') return name === 'createRequire' ? 'factory'
      : name === 'require' ? 'loader' : name === 'Module' ? 'module' : 'plain'
    return base === 'loader' && name === 'resolve' ? 'resolver' : 'plain'
  }
  const bindingValue = declaration => {
    const pattern = declaration.parent, owner = pattern.parent
    const base = ts.isBindingElement(owner) ? bindingValue(owner)
      : owner.initializer ? kind(owner.initializer) : 'plain'
    if (capability(base) && (!ts.isObjectBindingPattern(pattern) || declaration.dotDotDotToken))
      throw new Error('构建加载器解构无法确认。')
    const property = declaration.propertyName ?? declaration.name
    const name = ts.isIdentifier(property) || ts.isStringLiteralLike(property) ? property.text : undefined
    const value = memberKind(base, name)
    if (declaration.initializer && kind(declaration.initializer) !== value &&
        (capability(value) || capability(kind(declaration.initializer))))
      throw new Error('构建加载器解构默认值存在歧义。')
    return value
  }
  const bindingKind = (key, reference) => {
    const plan = wrapperPlan(key)
    if (plan) return wrapperValue(plan, reference)
    if (kinds.has(key)) return kinds.get(key)
    // Ordinary self-updating variables are not loaders. Any concrete loader in the
    // same cycle creates mixed choices below and therefore falls back conservatively.
    if (pending.has(key)) return 'plain'
    pending.add(key)
    const values = []
    let runtimeDeclaration = false
    for (const declaration of key.declarations ?? []) {
      // Ambient declarations emit no binding and cannot shadow the real Node globals.
      if (ambient(declaration)) continue
      runtimeDeclaration = true
      if (ts.isVariableDeclaration(declaration)) {
        if (declaration.initializer) values.push(kind(declaration.initializer))
      } else if (ts.isBindingElement(declaration)) values.push(bindingValue(declaration))
      else values.push(imported(declaration))
    }
    for (const event of writes.get(key) ?? []) values.push(kind(event.value))
    const choices = new Set(values)
    if (choices.size > 1 && [...choices].some(capability))
      throw new Error('构建加载器存在不明确的赋值。')
    const result = choices.size > 1 ? 'plain' : values[0] ?? (runtimeDeclaration ? 'plain' : globalKind(key.name))
    pending.delete(key)
    kinds.set(key, result)
    return result
  }
  const evaluateKind = node => {
    if (transparent(node)) return kind(node.expression)
    // import.meta carries a resolver even when its object or method is aliased.
    // Ordinary objects named meta/resolve and non-loader fields such as url stay plain.
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) return 'import-meta'
    if (assignment(node)) return assignmentValue(node.operatorToken.kind,
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken ? undefined : kind(node.left), () => kind(node.right))
    if (ts.isIdentifier(node)) {
      const key = symbol(node)
      if (key) return bindingKind(key, node)
      return globalKind(node.text)
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const base = kind(node.expression)
      const name = ts.isPropertyAccessExpression(node) ? node.name.text
        : node.argumentExpression && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined
      return memberKind(base, name)
    }
    if (ts.isCallExpression(node)) {
      const callee = kind(node.expression)
      if (callee === 'factory') return 'loader'
      if (callee === 'loader' && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) &&
          ['node:module', 'module'].includes(node.arguments[0].text)) return 'module'
    }
    return 'plain'
  }
  const nodeValues = new WeakMap()
  const activeNodes = new WeakSet()
  const kind = node => {
    budget.step()
    if (nodeValues.has(node)) return nodeValues.get(node)
    if (activeNodes.has(node)) throw new Error('构建加载器求值存在循环。')
    budget.enter()
    activeNodes.add(node)
    try {
      const value = evaluateKind(node)
      if (value === 'uncertain') throw new Error('构建赋值表达式返回值无法确认。')
      nodeValues.set(node, value)
      return value
    } finally {
      activeNodes.delete(node)
      budget.leave()
    }
  }

  const reference = node => {
    const parent = node.parent
    if (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
        ts.isVariableDeclaration(parent) && parent.name === node ||
        ts.isParameter(parent) && parent.name === node || ts.isImportSpecifier(parent) ||
        ts.isNamespaceImport(parent) || ts.isImportClause(parent) ||
        ts.isPropertyAccessExpression(parent) && parent.name === node ||
        ts.isPropertyAssignment(parent) && parent.name === node ||
        ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) return false
    return true
  }
  const walk = node => {
    budget.enter()
    try {
      // Entire declare blocks are erased; only later runtime references consume loaders.
      if (node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)) return
      // Types do not transfer runtime loader capabilities. Class extends expressions
      // still execute, unlike interface heritage and class implements clauses.
      if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) ||
          ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node) ||
          ts.isExpressionWithTypeArguments(node) &&
            (node.parent.token === ts.SyntaxKind.ImplementsKeyword || ts.isInterfaceDeclaration(node.parent.parent)) ||
          (ts.isExportDeclaration(node) || ts.isExportSpecifier(node)) && node.isTypeOnly) return
      if (ts.isVariableDeclaration(node) &&
          node.parent.parent?.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        const exported = name => {
          if (ts.isIdentifier(name)) {
            if (capability(kind(name))) throw new Error('导出构建加载器无法在单模块内确认。')
          } else {
            for (const element of name.elements) {
              if (ts.isBindingElement(element)) exported(element.name)
            }
          }
        }
        exported(node.name)
      }
      if (ts.isCallExpression(node)) {
        const meta = ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'resolve' &&
          ts.isMetaProperty(node.expression.expression) && node.expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword
        const callee = kind(node.expression)
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword || meta || ['loader', 'resolver'].includes(callee)) {
          if (!node.arguments[0] || !ts.isStringLiteralLike(node.arguments[0])) throw new Error('动态构建依赖。')
          loads.push(node.arguments[0].text)
        }
      }
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && ['node:module', 'module'].includes(node.moduleSpecifier.text) &&
          (!node.exportClause || !ts.isNamedExports(node.exportClause) || node.exportClause.elements.some(item =>
            ['createRequire', 'Module'].includes((item.propertyName ?? item.name).text))))
        throw new Error('构建加载器跨模块转接无法确认。')
      if ((ts.isIdentifier(node) && reference(node)) || ts.isMetaProperty(node) || ts.isCallExpression(node) || assignment(node) ||
          ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const value = kind(node)
        // Parentheses and erased TS wrappers must not hide the actual consumer.
        // Discarded direct identifier assignments are tracked by the write scan;
        // returning a loader into an unknown branch/container/call is still escape.
        let outer = node
        while (transparent(outer.parent) && outer.parent.expression === outer) {
          budget.step()
          outer = outer.parent
        }
        const parent = outer.parent
        if (capability(value) &&
            !(ts.isCallExpression(parent) && parent.expression === outer ||
              ts.isVariableDeclaration(parent) && parent.initializer === outer ||
              assignment(parent) && ts.isIdentifier(parent.left) ||
              assignment(node) && ts.isIdentifier(node.left) && ts.isExpressionStatement(parent) ||
              (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
                parent.expression === outer && (value === 'module' || value === 'import-meta' || value === 'loader' && kind(parent) === 'resolver')))
          throw new Error('构建加载器逃逸，不能证明仅供测试：' + tree.fileName + ':' + node.getStart(tree))
      }
      ts.forEachChild(node, walk)
    } finally {
      budget.leave()
    }
  }
  walk(tree)
  budget.step(0)
  return loads
}
