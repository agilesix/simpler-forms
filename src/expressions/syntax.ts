import type { Model, Program } from "@typespec/compiler";
import {
  type AliasStatementNode,
  type Node,
  SyntaxKind,
} from "@typespec/compiler/ast";

/**
 * An expression's syntax: a node, and the arguments bound to the template parameters of the
 * alias it's read from. Diagnostics point at it.
 */
export interface Syntax {
  node: Node;
  bindings: Bindings;
}

/** The syntax of each template argument of an alias, by parameter name. */
type Bindings = ReadonlyMap<string, Syntax>;

/**
 * The syntax `syntax` stands for: the syntax of the argument a template parameter is bound to,
 * or the value of an alias it references, with the alias's parameters bound to its arguments.
 * Repeats until the syntax is neither.
 */
export function expand(program: Program, syntax: Syntax): Syntax {
  for (let current = syntax, depth = 0; depth < 32; depth++) {
    const { node, bindings } = current;
    if (node.kind !== SyntaxKind.TypeReference) return current;
    const bound =
      node.target.kind === SyntaxKind.Identifier && !node.arguments.length
        ? bindings.get(node.target.sv)
        : undefined;
    if (bound) {
      current = bound;
      continue;
    }
    const alias = aliasOf(program, node.target);
    if (!alias) return current;
    const positional = node.arguments.filter((a) => !a.name);
    const next = new Map<string, Syntax>();
    alias.templateParameters.forEach((param, i) => {
      const argument =
        node.arguments.find((a) => a.name?.sv === param.id.sv)?.argument ??
        positional[i]?.argument;
      if (argument) next.set(param.id.sv, { node: argument, bindings });
      else if (param.default)
        next.set(param.id.sv, { node: param.default, bindings: next });
    });
    current = { node: alias.value, bindings: next };
  }
  return syntax;
}

/**
 * The syntax of each of a template instance's arguments, in parameter order, matched by name
 * or position. Empty when the syntax doesn't reference `model`'s template.
 */
export function argumentSyntax(
  program: Program,
  model: Model,
  syntax: Syntax | undefined,
): (Syntax | undefined)[] {
  if (!syntax) return [];
  const { node, bindings } = expand(program, syntax);
  if (node.kind !== SyntaxKind.TypeReference) return [];
  const target = node.target;
  const referenced =
    target.kind === SyntaxKind.Identifier ? target.sv : target.id.sv;
  const declaration = model.node;
  if (
    referenced !== model.name ||
    declaration?.kind !== SyntaxKind.ModelStatement
  )
    return [];
  const positional = node.arguments.filter((a) => !a.name);
  return declaration.templateParameters.map((param, i) => {
    const argument = (
      node.arguments.find((a) => a.name?.sv === param.id.sv) ?? positional[i]
    )?.argument;
    return argument && { node: argument, bindings };
  });
}

/** The syntax of each value of a tuple, or empty when the syntax isn't a tuple of `count`. */
export function tupleSyntax(
  program: Program,
  syntax: Syntax | undefined,
  count: number,
): (Syntax | undefined)[] {
  if (!syntax) return [];
  const { node, bindings } = expand(program, syntax);
  return node.kind === SyntaxKind.TupleExpression &&
    node.values.length === count
    ? node.values.map((value) => ({ node: value, bindings }))
    : [];
}

/**
 * The text of a `::type` route such as `Form.applicant::type.name`, which expressions report
 * as an error, or undefined when the syntax isn't one. Aliases and template parameters in the
 * route are replaced by what they stand for, so `alias org = Form.applicant;` makes
 * `org::type.name` a route.
 */
export function typeRouteOf(
  program: Program,
  syntax: Syntax,
): string | undefined {
  const segs = segments(program, syntax, 0);
  return segs?.some((s) => s.selector === "::")
    ? segs.map((s) => s.selector + s.name).join("")
    : undefined;
}

interface Segment {
  selector: "" | "." | "::";
  name: string;
  node: Node;
}

/** The segments of a route, with aliases and bound parameters replaced. */
function segments(
  program: Program,
  syntax: Syntax,
  depth: number,
): Segment[] | undefined {
  if (depth > 32) return undefined;
  const { node, bindings } = syntax;
  const inner = (next: Syntax) => segments(program, next, depth + 1);
  switch (node.kind) {
    case SyntaxKind.TypeReference:
      return node.arguments.length
        ? undefined
        : inner({ node: node.target, bindings });
    case SyntaxKind.MemberExpression: {
      const alias = aliasOf(program, node);
      if (alias)
        return alias.templateParameters.length
          ? undefined
          : inner({ node: alias.value, bindings: new Map() });
      const base = inner({ node: node.base, bindings });
      return (
        base && [...base, { selector: node.selector, name: node.id.sv, node }]
      );
    }
    case SyntaxKind.Identifier: {
      const bound = bindings.get(node.sv);
      if (bound) return inner(bound);
      const alias = aliasOf(program, node);
      if (alias)
        return alias.templateParameters.length
          ? undefined
          : inner({ node: alias.value, bindings: new Map() });
      return [{ selector: "", name: node.sv, node }];
    }
    default:
      return undefined;
  }
}

/**
 * The alias a reference names, read from the compiler's name resolution, or undefined when it
 * names something else or the compiler doesn't expose its resolver.
 */
function aliasOf(program: Program, node: Node): AliasStatementNode | undefined {
  const resolver = (program as ProgramWithResolver).resolver;
  const symbol = resolver?.getNodeLinks(node)?.resolvedSymbol;
  const declaration = symbol?.declarations?.[0];
  return declaration?.kind === SyntaxKind.AliasStatement
    ? declaration
    : undefined;
}

/** The compiler's name resolver, which `Program` has but doesn't declare. */
interface ProgramWithResolver extends Program {
  resolver?: {
    getNodeLinks(node: Node): {
      resolvedSymbol?: { declarations?: readonly Node[] };
    };
  };
}
