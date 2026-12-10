/**
 * Shared Safe Math Expression Parser & Evaluator — Candles M2.2
 *
 * Pure recursive-descent parser & bounded AST evaluator with ZERO `eval` / `new Function`.
 * Exact mathematical parity with `src/dsp/runtime/reverbKernel.js`.
 * Produces JSON-serializable, typed `SafeMathAstNode` trees suitable for IR v2 storage
 * and future C++ code generation.
 */

export const SAFE_MATH_MAX_EXPR_LENGTH = 512;
export const SAFE_MATH_MAX_AST_NODES = 128;
export const SAFE_MATH_MAX_AST_DEPTH = 32;

export type SafeMathUnaryOp = '+' | '-' | '!';
export type SafeMathBinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '^'
  | '<'
  | '<='
  | '>'
  | '>='
  | '=='
  | '!=';

export type SafeMathFunctionName =
  | 'sin'
  | 'cos'
  | 'tan'
  | 'asin'
  | 'acos'
  | 'atan'
  | 'atan2'
  | 'sinh'
  | 'cosh'
  | 'tanh'
  | 'abs'
  | 'sign'
  | 'sqrt'
  | 'cbrt'
  | 'pow'
  | 'exp'
  | 'log'
  | 'log2'
  | 'log10'
  | 'min'
  | 'max'
  | 'floor'
  | 'ceil'
  | 'round'
  | 'trunc'
  | 'clamp';

export type SafeMathAstNode =
  | { type: 'num'; value: number }
  | { type: 'var'; index: 0 | 1 | 2 | 3 }
  | { type: 'unary'; op: SafeMathUnaryOp; arg: SafeMathAstNode }
  | { type: 'binary'; op: SafeMathBinaryOp; left: SafeMathAstNode; right: SafeMathAstNode }
  | { type: 'ternary'; cond: SafeMathAstNode; thenExpr: SafeMathAstNode; elseExpr: SafeMathAstNode }
  | { type: 'call'; fn: SafeMathFunctionName; args: SafeMathAstNode[] };

export interface SafeMathCompileResult {
  ok: boolean;
  ast?: SafeMathAstNode;
  error?: string;
  source: string;
}

const ALLOWED_FUNCTIONS: Record<SafeMathFunctionName, readonly [number, number]> = {
  sin: [1, 1],
  cos: [1, 1],
  tan: [1, 1],
  asin: [1, 1],
  acos: [1, 1],
  atan: [1, 1],
  atan2: [2, 2],
  sinh: [1, 1],
  cosh: [1, 1],
  tanh: [1, 1],
  abs: [1, 1],
  sign: [1, 1],
  sqrt: [1, 1],
  cbrt: [1, 1],
  pow: [2, 2],
  exp: [1, 1],
  log: [1, 1],
  log2: [1, 1],
  log10: [1, 1],
  min: [1, 8],
  max: [1, 8],
  floor: [1, 1],
  ceil: [1, 1],
  round: [1, 1],
  trunc: [1, 1],
  clamp: [3, 3],
};

const MATH_CONSTANTS: Record<string, number> = {
  PI: Math.PI,
  E: Math.E,
  TAU: Math.PI * 2,
};

interface ExprToken {
  kind: 'num' | 'ident' | 'op' | 'punct' | 'eof';
  text: string;
  pos: number;
}

function tokenizeExpr(input: string): ExprToken[] {
  const tokens: ExprToken[] = [];
  let i = 0;
  const len = input.length;
  while (i < len) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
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
        if (i === expStart) throw new Error('Invalid exponent');
      }
      tokens.push({ kind: 'num', text: input.slice(start, i), pos: start });
      continue;
    }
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
        i++;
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
        if (!sub) throw new Error('Expected identifier after Math.');
        ident = 'Math.' + sub;
      }
      tokens.push({ kind: 'ident', text: ident, pos: start });
      continue;
    }
    const two = input.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '==' || two === '!=' || two === '**') {
      tokens.push({ kind: 'op', text: two === '**' ? '^' : two, pos: i });
      i += 2;
      continue;
    }
    if ('+-*/%^<>!'.indexOf(ch) !== -1) {
      tokens.push({ kind: 'op', text: ch, pos: i });
      i++;
      continue;
    }
    if ('(),?:'.indexOf(ch) !== -1) {
      tokens.push({ kind: 'punct', text: ch, pos: i });
      i++;
      continue;
    }
    throw new Error(`Disallowed character: ${ch}`);
  }
  tokens.push({ kind: 'eof', text: '', pos: len });
  return tokens;
}

export function compileSafeMathExpression(rawSource: string): SafeMathCompileResult {
  const source = typeof rawSource === 'string' ? rawSource.trim() : '';
  if (!source) return { ok: true, ast: { type: 'num', value: 0 }, source: '0' };
  if (source.length > SAFE_MATH_MAX_EXPR_LENGTH) {
    return { ok: false, error: 'Expression exceeds max length', source };
  }

  let tokens: ExprToken[];
  try {
    tokens = tokenizeExpr(source);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Tokenize error', source };
  }

  let cursor = 0;
  let nodeCount = 0;
  const peek = () => tokens[cursor];
  const consume = () => tokens[cursor++];

  function countNode<T extends SafeMathAstNode>(node: T): T {
    nodeCount++;
    if (nodeCount > SAFE_MATH_MAX_AST_NODES) throw new Error('Expression too complex');
    return node;
  }

  function parseTernary(depth: number): SafeMathAstNode {
    if (depth > SAFE_MATH_MAX_AST_DEPTH) throw new Error('Expression too deep');
    const cond = parseComparison(depth + 1);
    if (peek().kind === 'punct' && peek().text === '?') {
      consume();
      const thenExpr = parseTernary(depth + 1);
      if (peek().kind !== 'punct' || peek().text !== ':') throw new Error('Expected :');
      consume();
      const elseExpr = parseTernary(depth + 1);
      return countNode({ type: 'ternary', cond, thenExpr, elseExpr });
    }
    return cond;
  }

  function parseComparison(depth: number): SafeMathAstNode {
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
      const op = consume().text as SafeMathBinaryOp;
      const right = parseAdditive(depth + 1);
      left = countNode({ type: 'binary', op, left, right });
    }
    return left;
  }

  function parseAdditive(depth: number): SafeMathAstNode {
    let left = parseMultiplicative(depth + 1);
    while (peek().kind === 'op' && (peek().text === '+' || peek().text === '-')) {
      const op = consume().text as SafeMathBinaryOp;
      const right = parseMultiplicative(depth + 1);
      left = countNode({ type: 'binary', op, left, right });
    }
    return left;
  }

  function parseMultiplicative(depth: number): SafeMathAstNode {
    let left = parsePower(depth + 1);
    while (peek().kind === 'op' && (peek().text === '*' || peek().text === '/' || peek().text === '%')) {
      const op = consume().text as SafeMathBinaryOp;
      const right = parsePower(depth + 1);
      left = countNode({ type: 'binary', op, left, right });
    }
    return left;
  }

  function parsePower(depth: number): SafeMathAstNode {
    const left = parseUnary(depth + 1);
    if (peek().kind === 'op' && peek().text === '^') {
      consume();
      const right = parsePower(depth + 1);
      return countNode({ type: 'binary', op: '^', left, right });
    }
    return left;
  }

  function parseUnary(depth: number): SafeMathAstNode {
    if (depth > SAFE_MATH_MAX_AST_DEPTH) throw new Error('Expression too deep');
    if (peek().kind === 'op' && (peek().text === '+' || peek().text === '-' || peek().text === '!')) {
      const op = consume().text as SafeMathUnaryOp;
      const arg = parseUnary(depth + 1);
      return countNode({ type: 'unary', op, arg });
    }
    return parsePrimary(depth + 1);
  }

  function parsePrimary(depth: number): SafeMathAstNode {
    if (depth > SAFE_MATH_MAX_AST_DEPTH) throw new Error('Expression too deep');
    const tok = peek();
    if (tok.kind === 'num') {
      consume();
      const val = Number(tok.text);
      if (!Number.isFinite(val)) throw new Error('Invalid number');
      return countNode({ type: 'num', value: val });
    }
    if (tok.kind === 'ident') {
      consume();
      const raw = tok.text;
      if (raw === 'a') return countNode({ type: 'var', index: 0 });
      if (raw === 'b') return countNode({ type: 'var', index: 1 });
      if (raw === 'c') return countNode({ type: 'var', index: 2 });
      if (raw === 'd') return countNode({ type: 'var', index: 3 });

      const cleanName = raw.startsWith('Math.') ? raw.slice(5) : raw;
      if (peek().kind === 'punct' && peek().text === '(') {
        if (!Object.prototype.hasOwnProperty.call(ALLOWED_FUNCTIONS, cleanName)) {
          throw new Error(`Disallowed function: ${raw}`);
        }
        const fnName = cleanName as SafeMathFunctionName;
        const spec = ALLOWED_FUNCTIONS[fnName];
        consume();
        const args: SafeMathAstNode[] = [];
        if (!(peek().kind === 'punct' && peek().text === ')')) {
          args.push(parseTernary(depth + 1));
          while (peek().kind === 'punct' && peek().text === ',') {
            consume();
            args.push(parseTernary(depth + 1));
          }
        }
        if (peek().kind !== 'punct' || peek().text !== ')') throw new Error('Expected )');
        consume();
        if (args.length < spec[0] || args.length > spec[1]) {
          throw new Error(`Invalid arg count for ${cleanName}`);
        }
        return countNode({ type: 'call', fn: fnName, args });
      }
      if (Object.prototype.hasOwnProperty.call(MATH_CONSTANTS, cleanName)) {
        return countNode({ type: 'num', value: MATH_CONSTANTS[cleanName] });
      }
      throw new Error(`Disallowed identifier: ${raw}`);
    }
    if (tok.kind === 'punct' && tok.text === '(') {
      consume();
      const expr = parseTernary(depth + 1);
      if (peek().kind !== 'punct' || peek().text !== ')') throw new Error('Missing )');
      consume();
      return expr;
    }
    throw new Error(`Unexpected token: ${tok.text}`);
  }

  try {
    const ast = parseTernary(0);
    if (peek().kind !== 'eof') throw new Error(`Unexpected trailing token: ${peek().text}`);
    return { ok: true, ast, source };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Parse error', source };
  }
}

export function validateSafeMathAst(node: unknown, depth = 0, counter = { count: 0 }): boolean {
  if (!node || typeof node !== 'object' || depth > SAFE_MATH_MAX_AST_DEPTH) return false;
  counter.count++;
  if (counter.count > SAFE_MATH_MAX_AST_NODES) return false;
  const n = node as Record<string, unknown>;
  switch (n.type) {
    case 'num':
      return typeof n.value === 'number' && Number.isFinite(n.value);
    case 'var':
      return n.index === 0 || n.index === 1 || n.index === 2 || n.index === 3;
    case 'unary':
      return (
        (n.op === '+' || n.op === '-' || n.op === '!') &&
        validateSafeMathAst(n.arg, depth + 1, counter)
      );
    case 'binary':
      return (
        typeof n.op === 'string' &&
        ['+', '-', '*', '/', '%', '^', '<', '<=', '>', '>=', '==', '!='].includes(n.op) &&
        validateSafeMathAst(n.left, depth + 1, counter) &&
        validateSafeMathAst(n.right, depth + 1, counter)
      );
    case 'ternary':
      return (
        validateSafeMathAst(n.cond, depth + 1, counter) &&
        validateSafeMathAst(n.thenExpr, depth + 1, counter) &&
        validateSafeMathAst(n.elseExpr, depth + 1, counter)
      );
    case 'call': {
      if (typeof n.fn !== 'string' || !Object.prototype.hasOwnProperty.call(ALLOWED_FUNCTIONS, n.fn)) {
        return false;
      }
      if (!Array.isArray(n.args)) return false;
      const spec = ALLOWED_FUNCTIONS[n.fn as SafeMathFunctionName];
      if (n.args.length < spec[0] || n.args.length > spec[1]) return false;
      for (let i = 0; i < n.args.length; i++) {
        if (!validateSafeMathAst(n.args[i], depth + 1, counter)) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

export function evaluateSafeMathAst(
  node: SafeMathAstNode,
  a: number,
  b: number,
  c: number,
  d: number,
): number {
  let result = 0;
  if (node.type === 'num') {
    result = node.value;
  } else if (node.type === 'var') {
    result = node.index === 0 ? a : node.index === 1 ? b : node.index === 2 ? c : d;
  } else if (node.type === 'unary') {
    const v = evaluateSafeMathAst(node.arg, a, b, c, d);
    if (node.op === '-') result = -v;
    else if (node.op === '!') result = v === 0 ? 1 : 0;
    else result = v;
  } else if (node.type === 'binary') {
    const l = evaluateSafeMathAst(node.left, a, b, c, d);
    const r = evaluateSafeMathAst(node.right, a, b, c, d);
    if (node.op === '+') result = l + r;
    else if (node.op === '-') result = l - r;
    else if (node.op === '*') result = l * r;
    else if (node.op === '/') result = r === 0 ? 0 : l / r;
    else if (node.op === '%') result = r === 0 ? 0 : l % r;
    else if (node.op === '^') result = Math.pow(l, r);
    else if (node.op === '<') result = l < r ? 1 : 0;
    else if (node.op === '<=') result = l <= r ? 1 : 0;
    else if (node.op === '>') result = l > r ? 1 : 0;
    else if (node.op === '>=') result = l >= r ? 1 : 0;
    else if (node.op === '==') result = l === r ? 1 : 0;
    else if (node.op === '!=') result = l !== r ? 1 : 0;
  } else if (node.type === 'ternary') {
    const cond = evaluateSafeMathAst(node.cond, a, b, c, d);
    result =
      cond !== 0
        ? evaluateSafeMathAst(node.thenExpr, a, b, c, d)
        : evaluateSafeMathAst(node.elseExpr, a, b, c, d);
  } else if (node.type === 'call') {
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
      if (fn === 'sin') result = Math.sin(x);
      else if (fn === 'cos') result = Math.cos(x);
      else if (fn === 'tan') result = Math.tan(x);
      else if (fn === 'asin') result = Math.asin(Math.max(-1, Math.min(1, x)));
      else if (fn === 'acos') result = Math.acos(Math.max(-1, Math.min(1, x)));
      else if (fn === 'atan') result = Math.atan(x);
      else if (fn === 'atan2') result = Math.atan2(x, y);
      else if (fn === 'sinh') result = Math.sinh(x);
      else if (fn === 'cosh') result = Math.cosh(x);
      else if (fn === 'tanh') result = Math.tanh(x);
      else if (fn === 'abs') result = Math.abs(x);
      else if (fn === 'sign') result = Math.sign(x);
      else if (fn === 'sqrt') result = x < 0 ? 0 : Math.sqrt(x);
      else if (fn === 'cbrt') result = Math.cbrt(x);
      else if (fn === 'pow') result = Math.pow(x, y);
      else if (fn === 'exp') result = Math.exp(x);
      else if (fn === 'log') result = x <= 0 ? 0 : Math.log(x);
      else if (fn === 'log2') result = x <= 0 ? 0 : Math.log2(x);
      else if (fn === 'log10') result = x <= 0 ? 0 : Math.log10(x);
      else if (fn === 'floor') result = Math.floor(x);
      else if (fn === 'ceil') result = Math.ceil(x);
      else if (fn === 'round') result = Math.round(x);
      else if (fn === 'trunc') result = Math.trunc(x);
    }
  }
  return Number.isFinite(result) ? result : 0;
}
