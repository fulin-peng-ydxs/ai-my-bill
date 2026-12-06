"""Project fixture dependencies without executing fixture code; unknown syntax stays bound."""
import ast
import copy
import hashlib
import json
import re
import sys

UNKNOWN = object()
RE_MODULE = object()
ARGUMENT_CONTRACT = ast.dump(ast.parse('mode, container, simulator_id, receipt_file = sys.argv[1:]').body[0], include_attributes=False)


def evaluate(node, values):
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.Name):
        return values.get(node.id, UNKNOWN)
    if isinstance(node, (ast.Tuple, ast.List)):
        items = [evaluate(item, values) for item in node.elts]
        return UNKNOWN if any(item is UNKNOWN for item in items) else items
    if isinstance(node, ast.IfExp):
        test = evaluate(node.test, values)
        return UNKNOWN if test is UNKNOWN else evaluate(node.body if test else node.orelse, values)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
        value = evaluate(node.operand, values)
        return UNKNOWN if value is UNKNOWN else not value
    if isinstance(node, ast.BoolOp):
        result = UNKNOWN
        for item in node.values:
            value = evaluate(item, values)
            if value is UNKNOWN:
                return UNKNOWN
            result = value
            if isinstance(node.op, ast.And) and not value or isinstance(node.op, ast.Or) and value:
                return value
        return result
    if isinstance(node, ast.Compare) and len(node.ops) == 1:
        left, right = evaluate(node.left, values), evaluate(node.comparators[0], values)
        if left is UNKNOWN or right is UNKNOWN:
            return UNKNOWN
        op = node.ops[0]
        if isinstance(op, ast.Eq): return left == right
        if isinstance(op, ast.NotEq): return left != right
        if isinstance(op, ast.In): return left in right
        if isinstance(op, ast.NotIn): return left not in right
    if isinstance(node, ast.Subscript):
        value, key = evaluate(node.value, values), evaluate(node.slice, values)
        if value is not UNKNOWN and key is not UNKNOWN:
            try: return value[key]
            except (KeyError, IndexError, TypeError): return UNKNOWN
    if isinstance(node, ast.Call) and not node.keywords:
        args = [evaluate(arg, values) for arg in node.args]
        if any(arg is UNKNOWN for arg in args): return UNKNOWN
        if isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name) and values.get(node.func.value.id) is RE_MODULE and node.func.attr == 'fullmatch':
            if len(args) == 2 and all(isinstance(arg, str) and len(arg) < 256 for arg in args):
                return re.fullmatch(*args)
        if isinstance(node.func, ast.Name) and node.func.id == 'bool' and 'bool' not in values and len(args) == 1:
            return bool(args[0])
    return UNKNOWN


def prepare_projection(tree):
    # These constructs can resolve dependencies from runtime text. Bind the entire
    # fixture instead of claiming a narrower graph; the caller also binds companions.
    if any(isinstance(node, ast.Name) and node.id in {'eval', 'exec', '__import__', 'globals', 'locals', 'getattr', 'setattr'}
           or isinstance(node, ast.Import) and any(alias.name in {'importlib', 'builtins'} for alias in node.names)
           or isinstance(node, ast.ImportFrom) and any(alias.name == '*' for alias in node.names)
           for node in ast.walk(tree)):
        return None
    if any(isinstance(node, (ast.Global, ast.Nonlocal, ast.ClassDef, ast.NamedExpr, ast.Delete, ast.Match)) for node in ast.walk(tree)):
        return None
    functions = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))]
    for function in functions:
        defaults = [*function.args.defaults, *filter(None, function.args.kw_defaults)]
        try:
            for value in defaults: ast.literal_eval(value)
        except (ValueError, TypeError):
            return None
        if function.decorator_list or function.returns or any(arg.annotation for arg in ast.walk(function.args) if isinstance(arg, ast.arg)):
            return None
    definitions = {node.name: node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))}
    if len(definitions) != sum(isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) for node in tree.body):
        return None

    # A module may be aliased before its attributes are replaced. Such writes
    # disable constant regex reasoning rather than assuming the stdlib binding.
    module_aliases = {alias.asname or alias.name.split('.')[0] for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
    for _ in range(8):
        added = {target.id for node in ast.walk(tree) if isinstance(node, ast.Assign) and isinstance(node.value, ast.Name) and node.value.id in module_aliases for target in node.targets if isinstance(target, ast.Name)}
        if added <= module_aliases: break
        module_aliases |= added
    else:
        return None
    for node in ast.walk(tree):
        if isinstance(node, (ast.Attribute, ast.Subscript)) and isinstance(node.ctx, ast.Store) and any(isinstance(name, ast.Name) and name.id in module_aliases for name in ast.walk(node)):
            return None

    return definitions


def project(source, mode, tree=None, prepared=UNKNOWN):
    tree = ast.parse(source) if tree is None else tree
    definitions = prepare_projection(tree) if prepared is UNKNOWN else prepared
    if definitions is None:
        return {'fallback': True, 'source': source}
    values = {name: UNKNOWN for name in definitions}

    def statements(nodes, environment):
        output = []
        for original in nodes:
            if isinstance(original, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                continue
            # Branch projections replace fields only on their own nodes. Deep-copying
            # entire nested branches for every mode made bounded analysis quadratic.
            node = copy.copy(original)
            if isinstance(node, ast.Import):
                for alias in node.names:
                    environment[alias.asname or alias.name.split('.')[0]] = RE_MODULE if alias.name == 're' else UNKNOWN
            elif isinstance(node, ast.ImportFrom):
                for alias in node.names: environment[alias.asname or alias.name] = UNKNOWN
            if isinstance(node, ast.Assign):
                # Recognize only the actual CLI argument contract, not an arbitrary
                # assignment to a same-named local or a rewritten argument parser.
                if ast.dump(node, include_attributes=False) == ARGUMENT_CONTRACT:
                    environment['mode'] = mode
                else:
                    value = evaluate(node.value, environment)
                    for target in node.targets:
                        for name in ast.walk(target):
                            if isinstance(name, ast.Name): environment[name.id] = value if isinstance(target, ast.Name) else UNKNOWN
                    if value is None or isinstance(value, (bool, str, int)):
                        node.value = ast.Constant(value=value)
                    elif value == []:
                        node.value = ast.List(elts=[], ctx=ast.Load())
            elif isinstance(node, (ast.AnnAssign, ast.AugAssign, ast.For, ast.AsyncFor, ast.While)):
                for name in ast.walk(node):
                    if isinstance(name, ast.Name) and isinstance(name.ctx, ast.Store): environment[name.id] = UNKNOWN
            if isinstance(node, ast.If):
                value = evaluate(node.test, environment)
                if value is not UNKNOWN:
                    output.extend(statements(node.body if value else node.orelse, environment))
                    continue
                left, right = environment.copy(), environment.copy()
                node.body = statements(node.body, left)
                node.orelse = statements(node.orelse, right)
                for name in left.keys() | right.keys():
                    a, b = left.get(name, UNKNOWN), right.get(name, UNKNOWN)
                    environment[name] = a if a is not UNKNOWN and a == b else UNKNOWN
            elif isinstance(node, ast.Try):
                # Exceptions can interrupt assignments; do not propagate their
                # values into later statements or exception handlers.
                node.body = statements(node.body, environment.copy())
                node.handlers = [copy.copy(handler) for handler in original.handlers]
                for handler in node.handlers: handler.body = statements(handler.body, environment.copy())
                node.orelse = statements(node.orelse, environment.copy())
                node.finalbody = statements(node.finalbody, environment.copy())
                for name in ast.walk(original):
                    if isinstance(name, ast.Name) and isinstance(name.ctx, ast.Store): environment[name.id] = UNKNOWN
            elif isinstance(node, (ast.With, ast.AsyncWith)):
                node.body = statements(node.body, environment)
            output.append(node)
        return output

    body = statements(tree.body, values)
    reached = set()
    pending = [node.id for item in body for node in ast.walk(item) if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load)]
    while pending:
        name = pending.pop()
        if name in reached or name not in definitions: continue
        reached.add(name)
        pending.extend(node.id for node in ast.walk(definitions[name]) if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load))
    selected = ast.Module(body=body + [definitions[name] for name in sorted(reached)], type_ignores=[])
    imports = {node.module for node in ast.walk(selected) if isinstance(node, ast.ImportFrom) and node.module}
    imports |= {alias.name for node in ast.walk(selected) if isinstance(node, ast.Import) for alias in node.names}
    resources = sorted({node.value for node in ast.walk(selected) if isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value.startswith('app/test-support/')})
    if any(isinstance(node, ast.Name) and node.id == '__file__' for node in ast.walk(selected)):
        resources.append('*test-support*')
    encoded = ast.dump(selected, include_attributes=False)
    return {'ast': hashlib.sha256(encoded.encode()).hexdigest(), 'imports': sorted(imports), 'resources': resources}


def main():
    data = json.load(sys.stdin)
    if len(data['source']) > 1024 * 1024 or len(data['modes']) > 32:
        raise ValueError('fixture dependency input exceeds budget')
    companions = data.get('companions', {})
    if len(companions) > 128 or sum(len(value) for value in companions.values()) > 8 * 1024 * 1024:
        raise ValueError('fixture companion input exceeds budget')
    graph = {}
    for name, source in companions.items():
        try:
            tree = ast.parse(source)
            imports = {node.module for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.module}
            imports |= {alias.name for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
            resources = {node.value for node in ast.walk(tree) if isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value.startswith('app/test-support/')}
            if any(isinstance(node, ast.Name) and node.id == '__file__' for node in ast.walk(tree)): resources.add('*test-support*')
            dynamic = any(isinstance(node, ast.Name) and node.id in {'eval', 'exec', '__import__', 'importlib'} or
                          isinstance(node, ast.Import) and any(alias.name in {'importlib', 'builtins'} for alias in node.names)
                          for node in ast.walk(tree))
            reads = set()
            for node in ast.walk(tree):
                if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute) or node.func.attr != 'run_path': continue
                # The existing baseline guard uses this exact sibling-file loader.
                # Unknown loaders keep all inputs; never execute the inspected file.
                expected = ast.parse('runpy.run_path(str(Path(__file__).with_name("ios_data_management.py")))', mode='eval').body
                if ast.dump(node, include_attributes=False) == ast.dump(expected, include_attributes=False):
                    reads.add('scripts/fixtures/ios_data_management.py')
                else: dynamic = True
            graph[name] = {'imports': sorted(imports), 'resources': sorted(resources), 'files': sorted(reads), 'dynamic': dynamic}
        except SyntaxError:
            graph[name] = {'dynamic': True, 'imports': []}
    parsed = ast.parse(data['source'])
    prepared = prepare_projection(parsed)
    print(json.dumps({'projections': [project(data['source'], mode, parsed, prepared) for mode in data['modes']],
                      'graph': graph, 'stdlib': sorted(sys.stdlib_module_names)}, separators=(',', ':')))


if __name__ == '__main__':
    main()
