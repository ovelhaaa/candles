/**
 * Safe Restricted Mathematical Expression Parser & Evaluator — M1.1
 *
 * Replaces arbitrary `new Function(...)` execution with a deterministic,
 * sandboxed, bounded recursive-descent parser and AST evaluator.
 *
 * Supported syntax:
 *   - Numeric literals (integers, floats, scientific notation)
 *   - Variables: a, b, c, d
 *   - Constants: PI, E, TAU (also Math.PI, Math.E)
 *   - Operators: +, -, *, /, %, ^ (exponentiation), unary +, -, !
 *   - Comparisons: <, <=, >, >=, ==, !=
 *   - Ternary: cond ? expr1 : expr2
 *   - Parentheses: (...)
 *   - Whitelisted pure functions (bare or Math.<fn>):
 *     sin, cos, tan, asin, acos, atan, atan2, sinh, cosh, tanh,
 *     abs, sign, sqrt, cbrt, pow, exp, log, log2, log10,
 *     min, max, floor, ceil, round, trunc, clamp
 *
 * Security & Realtime guarantees:
 *   - Zero arbitrary JS execution (no eval, no Function, no property access, no loops)
 *   - Strict bounds: MAX_EXPR_LENGTH=512, MAX_AST_NODES=128, MAX_DEPTH=32
 *   - Non-finite results (NaN / Infinity) and division/modulo by zero return 0 safely
 */

export const MAX_EXPR_LENGTH = 512;
export const MAX_AST_NODES = 128;
export const MAX_AST_DEPTH = 32;

export type MathExprNode =
  | { type: 'num'; value: number }
  | { type: 'var'; index: 0 | 1 | 2 | 3 }
  | { type: 'unary'; op: '+' | '-' | '!'; arg: MathExprNode }
  | {
      type: 'binary';
      op: '+' | '-' | '*' | '/' | '%' | '^' | '<' | '<=' | '>' | '>=' | '==' | '!=';
      left: MathExprNode;
      right: MathExprNode;
    }
  | { type: 'ternary'; cond: MathExprNode; thenExpr: MathExprNode; elseExpr: MathExprNode }
  | { type: 'call'; fn: string; args: MathExprNode[] };

export interface CompiledMathExpr {
  ok: true;
  ast: MathExprNode;
  source: string;
}

export interface MathExprError {
  ok: false;
  error: string;
  source: string;
}

export type CompileMathExprResult = CompiledMathExpr | MathExprError;

const ALLOWED_FUNCTIONS: Record<string, { minArgs: number; maxArgs: number }> = {
  sin: { minArgs: 1, maxArgs: 1 },
  cos: { minArgs: 1, maxArgs: 1 },
  tan: { minArgs: 1, maxArgs: 1 },
  asin: { minArgs: 1, maxArgs: 1 },
  acos: { minArgs: 1, maxArgs: 1 },
  atan: { minArgs: 1, maxArgs: 1 },
  atan2: { minArgs: 2, maxArgs: 2 },
  sinh: { minArgs: 1, maxArgs: 1 },
  cosh: { minArgs: 1, maxArgs: 1 },
  tanh: { minArgs: 1, maxArgs: 1 },
  abs: { minArgs: 1, maxArgs: 1 },
  sign: { minArgs: 1, maxArgs: 1 },
  sqrt: { minArgs: 1, maxArgs: 1 },
  cbrt: { minArgs: 1, maxArgs: 1 },
  pow: { minArgs: 2, maxArgs: 2 },
  exp: { minArgs: 1, maxArgs: 1 },
  log: { minArgs: 1, maxArgs: 1 },
  log2: { minArgs: 1, maxArgs: 1 },
  log10: { minArgs: 1, maxArgs: 1 },
  min: { minArgs: 1, maxArgs: 8 },
  max: { minArgs: 1, maxArgs: 8 },
  floor: { minArgs: 1, maxArgs: 1 },
  ceil: { minArgs: 1, maxArgs: 1 },
  round: { minArgs: 1, maxArgs: 1 },
  trunc: { minArgs: 1, maxArgs: 1 },
  clamp: { minArgs: 3, maxArgs: 3 },
};

const CONSTANTS: Record<string, number> = {
  PI: Math.PI,
  E: Math.E,
  TAU: Math.PI * 2,
};

type TokenKind = 'num' | 'ident' | 'op' | 'punct' | 'eof';
interface Token {
  kind: TokenKind;
  text: string;
  pos: number;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }

    // Number literal
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && input[i + 1] >= '0' && input[i + 1] <= '9')) {
      const start = i;
      let hasDot = false;
      while (i < len && ((input[i] >= '0' && input[i] <= '9') || (input[i] === '.' && !hasDot))) {
        if (input[i] === '.') hasDot = true;
        i++;
      }
      if (i < len && (input[i] === 'e' || input[i] === 'E')) {
        i++;
        if (i < len && (input[i] === '+' || input[i] === '-')) i++;
        const expStart = i;
        while (i < len && input[i] >= '0' && input[i] <= '9') i++;
        if (i === expStart) {
          throw new Error(`Invalid exponent at position ${start}`);
        }
      }
      tokens.push({ kind: 'num', text: input.slice(start, i), pos: start });
      continue;
    }

    // Identifier (allow Math.<name> as single scoped token only for Math prefix)
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = i;
      while (
        i < len &&
        ((input[i] >= 'a' && input[i] <= 'z') ||
          (input[i] >= 'A' && input[i] <= 'Z') ||
          (input[i] >= '0' && input[i] <= '9') ||
          input[i] === '_')
      ) {
        i++;
      }
      let ident = input.slice(start, i);
      if (ident === 'Math' && i < len && input[i] === '.') {
        i++; // consume '.'
        const subStart = i;
        while (
          i < len &&
          ((input[i] >= 'a' && input[i] <= 'z') ||
            (input[i] >= 'A' && input[i] <= 'Z') ||
            (input[i] >= '0' && input[i] <= '9') ||
            input[i] === '_')
        ) {
          i++;
        }
        const sub = input.slice(subStart, i);
        if (!sub) {
          throw new Error(`Expected identifier after 'Math.' at position ${start}`);
        }
        ident = `Math.${sub}`;
      }
      tokens.push({ kind: 'ident', text: ident, pos: start });
      continue;
    }

    // Two-char operators
    const two = input.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '==' || two === '!=' || two === '**') {
      tokens.push({ kind: 'op', text: two === '**' ? '^' : two, pos: i });
      i += 2;
      continue;
    }

    // Single-char operators
    if ('+-*/%^<>!'.includes(ch)) {
      tokens.push({ kind: 'op', text: ch, pos: i });
      i++;
      continue;
    }

    // Punctuation
    if ('(),?:'.includes(ch)) {
      tokens.push({ kind: 'punct', text: ch, pos: i });
      i++;
      continue;
    }

    throw new Error(`Disallowed character '${ch}' at position ${i}`);
  }

  tokens.push({ kind: 'eof', text: '', pos: len });
  return tokens;
}

export function compileSafeMathExpression(rawSource: string): CompileMathExprResult {
  const source = typeof rawSource === 'string' ? rawSource.trim() : '';
  if (!source) {
    return { ok: true, ast: { type: 'num', value: 0 }, source: '0' };
  }
  if (source.length > MAX_EXPR_LENGTH) {
    return {
      ok: false,
      error: `Expression exceeds maximum length of ${MAX_EXPR_LENGTH} characters.`,
      source,
    };
  }

  let tokens: Token[];
  try {
    tokens = tokenize(source);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Tokenization error',
      source,
    };
  }

  let cursor = 0;
  let nodeCount = 0;

  const peek = () => tokens[cursor];
  const consume = () => tokens[cursor++];

  function countNode<T extends MathExprNode>(node: T): T {
    nodeCount++;
    if (nodeCount > MAX_AST_NODES) {
      throw new Error(`Expression exceeds maximum complexity (${MAX_AST_NODES} nodes).`);
    }
    return node;
  }

  function parseTernary(depth: number): MathExprNode {
    if (depth > MAX_AST_DEPTH) throw new Error('Expression nesting too deep.');
    const cond = parseComparison(depth + 1);
    if (peek().kind === 'punct' && peek().text === '?') {
      consume();
      const thenExpr = parseTernary(depth + 1);
      if (peek().kind !== 'punct' || peek().text !== ':') {
        throw new Error(`Expected ':' in ternary expression at position ${peek().pos}`);
      }
      consume();
      const elseExpr = parseTernary(depth + 1);
      return countNode({ type: 'ternary', cond, thenExpr, elseExpr });
    }
    return cond;
  }

  function parseComparison(depth: number): MathExprNode {
    let left = parseAdditive(depth + 1);
    while (
      peek().kind === 'op' &&
      (peek().text === '<' ||
        peek().text === '<=' ||
        peek().text === '>' ||
        peek().text === '>=' ||
        peek().text === '==' ||
        peek().text === '!=')
    ) {
      const op = consume().text as '<' | '<=' | '>' | '>=' | '==' | '!=';
      const right = parseAdditive(depth + 1);
      left = countNode({ type: 'binary', op, left, right });
    }
    return left;
  }

  function parseAdditive(depth: number): MathExprNode {
    let left = parseMultiplicative(depth + 1);
    while (peek().kind === 'op' && (peek().text === '+' || peek().text === '-')) {
      const op = consume().text as '+' | '-';
      const right = parseMultiplicative(depth + 1);
      left = countNode({ type: 'binary', op, left, right });
    }
    return left;
  }

  function parseMultiplicative(depth: number): MathExprNode {
    let left = parsePower(depth + 1);
    while (peek().kind === 'op' && (peek().text === '*' || peek().text === '/' || peek().text === '%')) {
      const op = consume().text as '*' | '/' | '%';
      const right = parsePower(depth + 1);
      left = countNode({ type: 'binary', op, left, right });
    }
    return left;
  }

  function parsePower(depth: number): MathExprNode {
    const left = parseUnary(depth + 1);
    if (peek().kind === 'op' && peek().text === '^') {
      consume();
      const right = parsePower(depth + 1);
      return countNode({ type: 'binary', op: '^', left, right });
    }
    return left;
  }

  function parseUnary(depth: number): MathExprNode {
    if (depth > MAX_AST_DEPTH) throw new Error('Expression nesting too deep.');
    if (peek().kind === 'op' && (peek().text === '+' || peek().text === '-' || peek().text === '!')) {
      const op = consume().text as '+' | '-' | '!';
      const arg = parseUnary(depth + 1);
      return countNode({ type: 'unary', op, arg });
    }
    return parsePrimary(depth + 1);
  }

  function parsePrimary(depth: number): MathExprNode {
    if (depth > MAX_AST_DEPTH) throw new Error('Expression nesting too deep.');
    const tok = peek();

    if (tok.kind === 'num') {
      consume();
      const val = Number(tok.text);
      if (!Number.isFinite(val)) {
        throw new Error(`Invalid numeric literal '${tok.text}'`);
      }
      return countNode({ type: 'num', value: val });
    }

    if (tok.kind === 'ident') {
      consume();
      const raw = tok.text;

      // Variables a, b, c, d
      if (raw === 'a') return countNode({ type: 'var', index: 0 });
      if (raw === 'b') return countNode({ type: 'var', index: 1 });
      if (raw === 'c') return countNode({ type: 'var', index: 2 });
      if (raw === 'd') return countNode({ type: 'var', index: 3 });

      const cleanName = raw.startsWith('Math.') ? raw.slice(5) : raw;

      // Function call
      if (peek().kind === 'punct' && peek().text === '(') {
        const spec = ALLOWED_FUNCTIONS[cleanName];
        if (!spec) {
          throw new Error(`Disallowed or unknown function '${raw}'`);
        }
        consume(); // '('
        const args: MathExprNode[] = [];
        if (!(peek().kind === 'punct' && peek().text === ')')) {
          args.push(parseTernary(depth + 1));
          while (peek().kind === 'punct' && peek().text === ',') {
            consume();
            args.push(parseTernary(depth + 1));
          }
        }
        if (peek().kind !== 'punct' || peek().text !== ')') {
          throw new Error(`Expected ')' after arguments to '${raw}'`);
        }
        consume(); // ')'
        if (args.length < spec.minArgs || args.length > spec.maxArgs) {
          throw new Error(
            `Function '${cleanName}' expects ${spec.minArgs === spec.maxArgs ? spec.minArgs : `${spec.minArgs}-${spec.maxArgs}`} argument(s), got ${args.length}`,
          );
        }
        return countNode({ type: 'call', fn: cleanName, args });
      }

      // Constant
      if (cleanName in CONSTANTS) {
        return countNode({ type: 'num', value: CONSTANTS[cleanName] });
      }

      throw new Error(`Disallowed or unknown identifier '${raw}'`);
    }

    if (tok.kind === 'punct' && tok.text === '(') {
      consume();
      const expr = parseTernary(depth + 1);
      if (peek().kind !== 'punct' || peek().text !== ')') {
        throw new Error(`Missing closing ')' at position ${peek().pos}`);
      }
      consume();
      return expr;
    }

    throw new Error(`Unexpected token '${tok.text || 'EOF'}' at position ${tok.pos}`);
  }

  try {
    const ast = parseTernary(0);
    if (peek().kind !== 'eof') {
      throw new Error(`Unexpected trailing token '${peek().text}' at position ${peek().pos}`);
    }
    return { ok: true, ast, source };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Parse error',
      source,
    };
  }
}

export function evaluateSafeMathAst(
  node: MathExprNode,
  a: number,
  b: number,
  c: number,
  d: number,
): number {
  let result = 0;
  switch (node.type) {
    case 'num':
      result = node.value;
      break;
    case 'var':
      result = node.index === 0 ? a : node.index === 1 ? b : node.index === 2 ? c : d;
      break;
    case 'unary': {
      const v = evaluateSafeMathAst(node.arg, a, b, c, d);
      if (node.op === '-') result = -v;
      else if (node.op === '!') result = v === 0 ? 1 : 0;
      else result = v;
      break;
    }
    case 'binary': {
      const l = evaluateSafeMathAst(node.left, a, b, c, d);
      const r = evaluateSafeMathAst(node.right, a, b, c, d);
      switch (node.op) {
        case '+': result = l + r; break;
        case '-': result = l - r; break;
        case '*': result = l * r; break;
        case '/': result = r === 0 ? 0 : l / r; break;
        case '%': result = r === 0 ? 0 : l % r; break;
        case '^': result = Math.pow(l, r); break;
        case '<': result = l < r ? 1 : 0; break;
        case '<=': result = l <= r ? 1 : 0; break;
        case '>': result = l > r ? 1 : 0; break;
        case '>=': result = l >= r ? 1 : 0; break;
        case '==': result = l === r ? 1 : 0; break;
        case '!=': result = l !== r ? 1 : 0; break;
      }
      break;
    }
    case 'ternary': {
      const cond = evaluateSafeMathAst(node.cond, a, b, c, d);
      result = cond !== 0
        ? evaluateSafeMathAst(node.thenExpr, a, b, c, d)
        : evaluateSafeMathAst(node.elseExpr, a, b, c, d);
      break;
    }
    case 'call': {
      const fn = node.fn;
      if (fn === 'min') {
        let m = Infinity;
        for (let i = 0; i < node.args.length; i++) {
          const v = evaluateSafeMathAst(node.args[i], a, b, c, d);
          if (v < m) m = v;
        }
        result = m;
      } else if (fn === 'max') {
        let m = -Infinity;
        for (let i = 0; i < node.args.length; i++) {
          const v = evaluateSafeMathAst(node.args[i], a, b, c, d);
          if (v > m) m = v;
        }
        result = m;
      } else if (fn === 'clamp') {
        const v = evaluateSafeMathAst(node.args[0], a, b, c, d);
        const lo = evaluateSafeMathAst(node.args[1], a, b, c, d);
        const hi = evaluateSafeMathAst(node.args[2], a, b, c, d);
        result = Math.max(lo, Math.min(hi, v));
      } else {
        const x = evaluateSafeMathAst(node.args[0], a, b, c, d);
        const y = node.args.length > 1 ? evaluateSafeMathAst(node.args[1], a, b, c, d) : 0;
        switch (fn) {
          case 'sin': result = Math.sin(x); break;
          case 'cos': result = Math.cos(x); break;
          case 'tan': result = Math.tan(x); break;
          case 'asin': result = Math.asin(Math.max(-1, Math.min(1, x))); break;
          case 'acos': result = Math.acos(Math.max(-1, Math.min(1, x))); break;
          case 'atan': result = Math.atan(x); break;
          case 'atan2': result = Math.atan2(x, y); break;
          case 'sinh': result = Math.sinh(x); break;
          case 'cosh': result = Math.cosh(x); break;
          case 'tanh': result = Math.tanh(x); break;
          case 'abs': result = Math.abs(x); break;
          case 'sign': result = Math.sign(x); break;
          case 'sqrt': result = x < 0 ? 0 : Math.sqrt(x); break;
          case 'cbrt': result = Math.cbrt(x); break;
          case 'pow': result = Math.pow(x, y); break;
          case 'exp': result = Math.exp(x); break;
          case 'log': result = x <= 0 ? 0 : Math.log(x); break;
          case 'log2': result = x <= 0 ? 0 : Math.log2(x); break;
          case 'log10': result = x <= 0 ? 0 : Math.log10(x); break;
          case 'floor': result = Math.floor(x); break;
          case 'ceil': result = Math.ceil(x); break;
          case 'round': result = Math.round(x); break;
          case 'trunc': result = Math.trunc(x); break;
          default: result = 0;
        }
      }
      break;
    }
  }
  return Number.isFinite(result) ? result : 0;
}
