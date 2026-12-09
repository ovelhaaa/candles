/**
 * Candles Unified DSP Runtime Kernel — M1.2
 *
 * Self-contained pure JS factory module with zero external imports or outer closures.
 * Safe to serialize via `createDspKernelModule.toString()` for AudioWorklet Blob execution
 * even after Vite production bundling and minification.
 *
 * Executed identically across:
 *   1. Node.js headless DSP test & benchmark harness
 *   2. Browser AudioWorkletProcessor (via AudioEngine / workletCode.ts)
 *   3. Deterministic offline IR renderer (AudioEngine.analyzeIR)
 *
 * Preserves legacy Jacobi 1-sample-per-hop graph semantics while introducing:
 *   - Safe fractional interpolation (Linear + boundary-guarded 4-pt Catmull-Rom Cubic)
 *   - Explicit per-primitive buffer sizing (`flexible` | `compact`) with safe out-of-loop resize
 *   - Post-CV parameter validation & UI parameter smoothing (never smoothing audio-rate CV)
 *   - Numerical overflow & internal-state fault recovery
 *   - Optional zero-hot-loop-overhead internal energy telemetry (`normal` | `diagnostic` | `offline`)
 *   - Zero per-sample closures/string lookups, cached filter coefficients, and exact specialized
 *     FDN matrix fast paths (identity, zero, permutation, hadamard4, householder8)
 */

export function createDspKernelModule() {
  const MAX_EXPR_LENGTH = 512;
  const MAX_AST_NODES = 128;
  const MAX_AST_DEPTH = 32;
  const INTERPOLATOR_GUARD_SAMPLES = 8;
  const OVERFLOW_LIMIT = 1e6;

  // Normative runtime safety bounds (must stay in strict parity with src/dsp/params/parameterPolicy.ts)
  const RUNTIME_POLICY_CONSTANTS = {
    interpolatorGuardSamples: INTERPOLATOR_GUARD_SAMPLES,
    overflowLimit: OVERFLOW_LIMIT,
    nyquistRatio: 0.485,
    maxCutoffHz: 20000,
    minCutoffHz: 10,
    delayFeedback: [-0.9995, 0.9995],
    combFeedback: [-0.9995, 0.9995],
    combDamping: [0, 0.999],
    allpassGain: [-0.995, 0.995],
    biquadQ: [0.05, 30],
    biquadGainDb: [-36, 36],
    fdnDecay: [-1.5, 1.5],
    pitchSemitones: [-36, 36],
    pitchWindowMs: [2, 200],
    pitchMix: [0, 1],
    clampDrive: [0, 50],
    clampThreshold: [1e-4, 10.0],
    chorusRate: [0, 40],
    chorusDepthMs: [0, 19.5],
    phaserFeedback: [-0.98, 0.98],
    mixerGain: [-4, 4],
    audioOutGain: [0, 4],
  };

  const ALLOWED_FUNCTIONS = {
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

  const MATH_CONSTANTS = {
    PI: Math.PI,
    E: Math.E,
    TAU: Math.PI * 2,
  };

  const HADAMARD_4X4_REF = [
    [0.5, 0.5, 0.5, 0.5],
    [0.5, -0.5, 0.5, -0.5],
    [0.5, 0.5, -0.5, -0.5],
    [0.5, -0.5, -0.5, 0.5],
  ];

  const HOUSEHOLDER_8X8_REF = [
    [0.75, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25],
    [-0.25, 0.75, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25],
    [-0.25, -0.25, 0.75, -0.25, -0.25, -0.25, -0.25, -0.25],
    [-0.25, -0.25, -0.25, 0.75, -0.25, -0.25, -0.25, -0.25],
    [-0.25, -0.25, -0.25, -0.25, 0.75, -0.25, -0.25, -0.25],
    [-0.25, -0.25, -0.25, -0.25, -0.25, 0.75, -0.25, -0.25],
    [-0.25, -0.25, -0.25, -0.25, -0.25, -0.25, 0.75, -0.25],
    [-0.25, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25, 0.75],
  ];

  // Smoothing time constants (ms) for UI parameter updates (audio-rate CV is never smoothed)
  const SMOOTHING_MS_BY_TYPE = {
    delay: { delayMs: 12, feedback: 8 },
    modDelay: { delayMs: 12, feedback: 8 },
    allpass: { delayMs: 10, gain: 8 },
    comb: { delayMs: 10, feedback: 8, damping: 8 },
    lpf: { cutoff: 10 },
    hpf: { cutoff: 10 },
    damping: { cutoff: 10 },
    biquad: { freq: 10, q: 10, gain: 10 },
    fdn4: { decay: 8 },
    fdn8: { decay: 8 },
    pitchShift: { semitones: 10, mix: 6 },
    lfo: { depth: 8 },
    clamp: { threshold: 6, drive: 6 },
    mixer: { gain1: 6, gain2: 6, gain3: 6, gain4: 6, masterGain: 6 },
    audioOut: { gain: 6 },
    chorus: { depth: 8, mix: 6 },
    phaser: { depth: 8, feedback: 8, mix: 6 },
    tremolo: { depth: 6 },
    stereoWidth: { width: 6 },
    panner: { pan: 6 },
  };

  function tokenizeExpr(input) {
    const tokens = [];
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
      throw new Error('Disallowed character: ' + ch);
    }
    tokens.push({ kind: 'eof', text: '', pos: len });
    return tokens;
  }

  function compileSafeMathExpression(rawSource) {
    const source = typeof rawSource === 'string' ? rawSource.trim() : '';
    if (!source) return { ok: true, ast: { type: 'num', value: 0 }, source: '0' };
    if (source.length > MAX_EXPR_LENGTH) {
      return { ok: false, error: 'Expression exceeds max length', source };
    }
    let tokens;
    try {
      tokens = tokenizeExpr(source);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Tokenize error', source };
    }

    let cursor = 0;
    let nodeCount = 0;
    const peek = () => tokens[cursor];
    const consume = () => tokens[cursor++];

    function countNode(node) {
      nodeCount++;
      if (nodeCount > MAX_AST_NODES) throw new Error('Expression too complex');
      return node;
    }

    function parseTernary(depth) {
      if (depth > MAX_AST_DEPTH) throw new Error('Expression too deep');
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

    function parseComparison(depth) {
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
        const op = consume().text;
        const right = parseAdditive(depth + 1);
        left = countNode({ type: 'binary', op, left, right });
      }
      return left;
    }

    function parseAdditive(depth) {
      let left = parseMultiplicative(depth + 1);
      while (peek().kind === 'op' && (peek().text === '+' || peek().text === '-')) {
        const op = consume().text;
        const right = parseMultiplicative(depth + 1);
        left = countNode({ type: 'binary', op, left, right });
      }
      return left;
    }

    function parseMultiplicative(depth) {
      let left = parsePower(depth + 1);
      while (peek().kind === 'op' && (peek().text === '*' || peek().text === '/' || peek().text === '%')) {
        const op = consume().text;
        const right = parsePower(depth + 1);
        left = countNode({ type: 'binary', op, left, right });
      }
      return left;
    }

    function parsePower(depth) {
      const left = parseUnary(depth + 1);
      if (peek().kind === 'op' && peek().text === '^') {
        consume();
        const right = parsePower(depth + 1);
        return countNode({ type: 'binary', op: '^', left, right });
      }
      return left;
    }

    function parseUnary(depth) {
      if (depth > MAX_AST_DEPTH) throw new Error('Expression too deep');
      if (peek().kind === 'op' && (peek().text === '+' || peek().text === '-' || peek().text === '!')) {
        const op = consume().text;
        const arg = parseUnary(depth + 1);
        return countNode({ type: 'unary', op, arg });
      }
      return parsePrimary(depth + 1);
    }

    function parsePrimary(depth) {
      if (depth > MAX_AST_DEPTH) throw new Error('Expression too deep');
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

        const cleanName = raw.indexOf('Math.') === 0 ? raw.slice(5) : raw;
        if (peek().kind === 'punct' && peek().text === '(') {
          const spec = ALLOWED_FUNCTIONS[cleanName];
          if (!spec) throw new Error('Disallowed function: ' + raw);
          consume();
          const args = [];
          if (!(peek().kind === 'punct' && peek().text === ')')) {
            args.push(parseTernary(depth + 1));
            while (peek().kind === 'punct' && peek().text === ',') {
              consume();
              args.push(parseTernary(depth + 1));
            }
          }
          if (peek().kind !== 'punct' || peek().text !== ')') throw new Error('Expected )');
          consume();
          if (args.length < spec[0] || args.length > spec[1]) throw new Error('Invalid arg count for ' + cleanName);
          return countNode({ type: 'call', fn: cleanName, args });
        }
        if (Object.prototype.hasOwnProperty.call(MATH_CONSTANTS, cleanName)) {
          return countNode({ type: 'num', value: MATH_CONSTANTS[cleanName] });
        }
        throw new Error('Disallowed identifier: ' + raw);
      }
      if (tok.kind === 'punct' && tok.text === '(') {
        consume();
        const expr = parseTernary(depth + 1);
        if (peek().kind !== 'punct' || peek().text !== ')') throw new Error('Missing )');
        consume();
        return expr;
      }
      throw new Error('Unexpected token: ' + tok.text);
    }

    try {
      const ast = parseTernary(0);
      if (peek().kind !== 'eof') throw new Error('Unexpected trailing token: ' + peek().text);
      return { ok: true, ast, source };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Parse error', source };
    }
  }

  function evaluateSafeMathAst(node, a, b, c, d) {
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
      result = cond !== 0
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

  function clampVal(v, lo, hi) {
    if (!Number.isFinite(v)) return lo;
    return v < lo ? lo : v > hi ? hi : v;
  }

  function computeSmoothingCoeff(ms, sr) {
    if (ms <= 0 || sr <= 0) return 1.0;
    const tauSamples = (ms * 0.001) * sr;
    return 1.0 - Math.exp(-1.0 / (tauSamples < 1 ? 1 : tauSamples));
  }

  /**
   * Exact 2-point Linear interpolation on circular buffer `buffer` at `writePtr - delaySamples`.
   * Assumes delaySamples is already clamped to valid [minSafe, len - 1] bounds.
   */
  function readDelayLinearRaw(buffer, len, writePtr, delaySamples) {
    let p = writePtr - delaySamples;
    if (p < 0) p += len;
    if (p >= len) p -= len;
    const idx = p | 0;
    const frac = p - idx;
    const i1 = idx >= len ? idx - len : idx;
    if (frac === 0) return buffer[i1];
    const i2 = i1 + 1 >= len ? 0 : i1 + 1;
    return buffer[i1] + frac * (buffer[i2] - buffer[i1]);
  }

  /**
   * Safe 4-point Cubic Catmull-Rom interpolation on circular buffer `buffer` at `writePtr - delaySamples`.
   * Explicit Linear fallback when delaySamples lies in boundary margins so neither writePtr (unwritten)
   * nor stale wrapped samples can EVER be read.
   */
  function readDelayCubicSafeRaw(buffer, len, writePtr, delaySamples, writeBeforeRead) {
    const minD = writeBeforeRead ? 0 : 1;
    const maxD = len - 1;
    let d = Number.isFinite(delaySamples) ? delaySamples : minD;
    if (d < minD) d = minD;
    else if (d > maxD) d = maxD;

    let p = writePtr - d;
    if (p < 0) p += len;
    if (p >= len) p -= len;

    const idx = p | 0;
    const frac = p - idx;
    const i1 = idx >= len ? idx - len : idx;
    if (frac === 0) return buffer[i1];

    const cubicMin = writeBeforeRead ? 1 : 2;
    const cubicMax = len - 2;
    if (d < cubicMin || d > cubicMax || len < 4) {
      const i2Lin = i1 + 1 >= len ? 0 : i1 + 1;
      return buffer[i1] + frac * (buffer[i2Lin] - buffer[i1]);
    }

    const i0 = i1 === 0 ? len - 1 : i1 - 1;
    const i2 = i1 + 1 >= len ? 0 : i1 + 1;
    const i3 = i2 + 1 >= len ? 0 : i2 + 1;

    const y0 = buffer[i0];
    const y1 = buffer[i1];
    const y2 = buffer[i2];
    const y3 = buffer[i3];

    const a = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    const b = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const c = -0.5 * y0 + 0.5 * y2;
    return ((a * frac + b) * frac + c) * frac + y1;
  }

  function hasDynamicModForNode(nodeId, edges) {
    let hasModPort = false;
    let hasDelayCv = false;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (e.targetNodeId !== nodeId) continue;
      if (e.targetPortId === 'in-2') hasModPort = true;
      if (
        e.targetPortId === 'param-delayMs' ||
        e.targetPortId === 'param-windowMs' ||
        e.targetPortId === 'param-depth' ||
        e.targetPortId === 'param-t1' ||
        e.targetPortId === 'param-t2' ||
        e.targetPortId === 'param-t3' ||
        e.targetPortId === 'param-t4' ||
        e.targetPortId === 'param-g1' ||
        e.targetPortId === 'param-g2' ||
        e.targetPortId === 'param-g3' ||
        e.targetPortId === 'param-g4'
      ) {
        hasDelayCv = true;
      }
    }
    return hasModPort || hasDelayCv;
  }

  function getNumParam(params, key, fallback) {
    const v = params[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  }

  /**
   * Computes smart buffer capacity & diagnostic metadata for a DSP node (mirrors bufferPolicy.ts).
   */
  function computeBufferRequirement(nodeType, params, sampleRate, isModulated, profile) {
    const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
    let requestedDelayMs = 0;
    let modulationMarginMs = 0;

    if (nodeType === 'delay' || nodeType === 'modDelay') {
      const baseMs = clampVal(getNumParam(params, 'delayMs', nodeType === 'modDelay' ? 20 : 50), 0.1, 2000);
      requestedDelayMs = baseMs;
      if (profile === 'compact') {
        modulationMarginMs = isModulated ? Math.min(50, Math.max(15, baseMs * 0.25)) : 2;
      } else {
        const interactiveFloorMs = Math.min(2000, Math.max(baseMs * 1.5, baseMs + 50));
        const modHeadroomMs = isModulated ? 50 : 10;
        modulationMarginMs = Math.max(modHeadroomMs, interactiveFloorMs - baseMs);
      }
      const maxCapMs = Math.min(2050, requestedDelayMs + modulationMarginMs);
      modulationMarginMs = Math.max(0, maxCapMs - requestedDelayMs);
    } else if (nodeType === 'allpass') {
      const baseMs = clampVal(getNumParam(params, 'delayMs', 5), 0.1, 100);
      requestedDelayMs = baseMs;
      if (profile === 'compact') {
        modulationMarginMs = isModulated ? 15 : 2;
      } else {
        const targetMs = Math.min(115, Math.max(baseMs + (isModulated ? 25 : 15), 25));
        modulationMarginMs = targetMs - baseMs;
      }
    } else if (nodeType === 'comb') {
      const baseMs = clampVal(getNumParam(params, 'delayMs', 30), 0.1, 200);
      requestedDelayMs = baseMs;
      if (profile === 'compact') {
        modulationMarginMs = isModulated ? 20 : 2;
      } else {
        const targetMs = Math.min(220, Math.max(baseMs * 1.5, baseMs + (isModulated ? 30 : 20)));
        modulationMarginMs = targetMs - baseMs;
      }
    } else if (nodeType === 'multitap') {
      const taps = [
        ['t1', 'g1', 10],
        ['t2', 'g2', 25],
        ['t3', 'g3', 45],
        ['t4', 'g4', 70],
      ];
      let maxActiveMs = 1;
      for (let i = 0; i < taps.length; i++) {
        const g = getNumParam(params, taps[i][1], 0.1);
        const t = clampVal(getNumParam(params, taps[i][0], taps[i][2]), 0.1, 500);
        if (Math.abs(g) > 0 || isModulated) {
          if (t > maxActiveMs) maxActiveMs = t;
        }
      }
      requestedDelayMs = maxActiveMs;
      modulationMarginMs = profile === 'compact'
        ? (isModulated ? 30 : 2)
        : Math.min(520 - maxActiveMs, Math.max(40, maxActiveMs * 0.5));
    } else if (nodeType === 'pitchShift') {
      const winMs = clampVal(getNumParam(params, 'windowMs', 50), 2, 200);
      requestedDelayMs = winMs;
      modulationMarginMs = profile === 'compact'
        ? (isModulated ? 30 : 5)
        : Math.min(220 - winMs, Math.max(30, winMs * 0.5));
    } else if (nodeType === 'chorus') {
      const depthMs = clampVal(getNumParam(params, 'depth', 3.0), 0, 20);
      requestedDelayMs = 20 + depthMs;
      modulationMarginMs = profile === 'compact' ? (isModulated ? 15 : 2) : 25;
    } else {
      return null;
    }

    const requiredSamples = Math.max(4, Math.ceil(((requestedDelayMs + modulationMarginMs) / 1000) * sr));
    const capacitySamples = Math.max(16, requiredSamples + INTERPOLATOR_GUARD_SAMPLES);
    return {
      requestedDelayMs,
      modulationMarginMs,
      requiredSamples,
      interpolationGuardSamples: INTERPOLATOR_GUARD_SAMPLES,
      capacitySamples,
      allocatedBytes: capacitySamples * 2 * 4,
      profile,
    };
  }

  function resizeCircularBufferPreserveHistory(state, newCapacity) {
    if (!state || !state.bufferL || !state.bufferR) return;
    const oldLen = state.bufferL.length;
    if (oldLen === newCapacity) return;
    const nextL = new Float32Array(newCapacity);
    const nextR = new Float32Array(newCapacity);
    // Copy chronological history oldest -> newest up to min(oldLen, newCapacity)
    const copyCount = Math.min(oldLen, newCapacity);
    const oldPtr = state.ptr || 0;
    for (let k = 1; k <= copyCount; k++) {
      let srcIdx = oldPtr - k;
      if (srcIdx < 0) srcIdx += oldLen;
      const dstIdx = newCapacity - k;
      nextL[dstIdx] = state.bufferL[srcIdx];
      nextR[dstIdx] = state.bufferR[srcIdx];
    }
    state.bufferL = nextL;
    state.bufferR = nextR;
    state.ptr = 0;
    state.bufferCapacity = newCapacity;
  }

  function getRequiredOutputCount(nodeType) {
    if (nodeType === 'fdn4') return 4;
    if (nodeType === 'fdn8') return 8;
    return 1;
  }

  function makeIdentityMatrix(size) {
    const mat = [];
    for (let i = 0; i < size; i++) {
      const row = new Array(size);
      for (let j = 0; j < size; j++) row[j] = i === j ? 1 : 0;
      mat.push(row);
    }
    return mat;
  }

  /**
   * Exact-coefficient matrix fast-path classifier (M1.3.0 consolidation).
   * Uses strict IEEE-754 numeric equality (`===`) with zero tolerance so custom
   * matrices perturbed by 1e-7 or 1e-6 are NEVER silently approximated by a fast path.
   */
  function classifyMatrixFastPath(mat, size) {
    let allZero = true;
    for (let i = 0; i < size && allZero; i++) {
      for (let j = 0; j < size; j++) {
        if (mat[i][j] !== 0) { allZero = false; break; }
      }
    }
    if (allZero) return { kind: 'zero', perm: null, flat: null };

    let isId = true;
    for (let i = 0; i < size && isId; i++) {
      for (let j = 0; j < size; j++) {
        if (mat[i][j] !== (i === j ? 1 : 0)) { isId = false; break; }
      }
    }
    if (isId) return { kind: 'identity', perm: null, flat: null };

    const perm = new Int32Array(size);
    const used = new Uint8Array(size);
    let isPerm = true;
    for (let i = 0; i < size && isPerm; i++) {
      let col = -1;
      for (let j = 0; j < size; j++) {
        const v = mat[i][j];
        if (v === 1) {
          if (col !== -1 || used[j]) { isPerm = false; break; }
          col = j;
        } else if (v !== 0) {
          isPerm = false;
          break;
        }
      }
      if (col === -1) isPerm = false;
      else { perm[i] = col; used[col] = 1; }
    }
    if (isPerm) return { kind: 'permutation', perm, flat: null };

    if (size === 4) {
      let isHad = true;
      for (let i = 0; i < 4 && isHad; i++) {
        for (let j = 0; j < 4; j++) {
          if (mat[i][j] !== HADAMARD_4X4_REF[i][j]) { isHad = false; break; }
        }
      }
      if (isHad) return { kind: 'hadamard4', perm: null, flat: null };
    }

    if (size === 8) {
      let isHouse = true;
      for (let i = 0; i < 8 && isHouse; i++) {
        for (let j = 0; j < 8; j++) {
          if (mat[i][j] !== HOUSEHOLDER_8X8_REF[i][j]) { isHouse = false; break; }
        }
      }
      if (isHouse) return { kind: 'householder8', perm: null, flat: null };
    }

    const flat = new Float64Array(size * size);
    for (let i = 0; i < size; i++) {
      const row = mat[i];
      const off = i * size;
      for (let j = 0; j < size; j++) flat[off + j] = row[j];
    }
    return { kind: 'generic', perm: null, flat };
  }

  function extractNodeParams(node) {
    const flat = {};
    const params = node.parameters || {};
    const keys = Object.keys(params);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const entry = params[k];
      if (entry && typeof entry === 'object' && 'kind' in entry) {
        flat[k] = entry.value;
      } else {
        flat[k] = entry;
      }
    }
    return flat;
  }

  function getPrimaryInputPortKey(node) {
    const t = node.type;
    if (
      t === 'delay' ||
      t === 'modDelay' ||
      t === 'allpass' ||
      t === 'comb' ||
      t === 'lpf' ||
      t === 'hpf' ||
      t === 'damping' ||
      t === 'biquad' ||
      t === 'clamp' ||
      t === 'panner' ||
      t === 'mixer' ||
      t === 'fdn4' ||
      t === 'fdn8' ||
      t === 'math'
    ) {
      return 'in-1';
    }
    return 'in';
  }

  function createNodeTelemetry(nodeId, nodeType) {
    return {
      nodeId,
      nodeType,
      peak: 0,
      sumSq: 0,
      sampleCount: 0,
      windowAccum: 0,
      windowSamples: 0,
      windowEnergies: [],
      lastWindowEnergy: 0,
      prevWindowEnergy: 0,
      excessiveAmplitudeCount: 0,
      nonFiniteCount: 0,
      recoveryCount: 0,
    };
  }

  function ReverbDspKernel(options) {
    const opts = options || {};
    this.sampleRate = opts.sampleRate || 48000;
    this.onMessage = typeof opts.onMessage === 'function' ? opts.onMessage : null;
    this.getCurrentTime = typeof opts.getCurrentTime === 'function' ? opts.getCurrentTime : null;
    this.memoryProfile = opts.memoryProfile === 'compact' ? 'compact' : 'flexible';
    this.telemetryMode =
      opts.telemetryMode === 'diagnostic' || opts.telemetryMode === 'offline'
        ? opts.telemetryMode
        : 'normal';
    this.enableParamSmoothing = opts.enableParamSmoothing !== undefined ? Boolean(opts.enableParamSmoothing) : true;
    this.interpolationMode = opts.interpolationMode === 'linear' ? 'linear' : 'cubic';

    this.nodes = [];
    this.edges = [];
    this.compiledEdges = [];
    this.nodeInputBuffers = {};
    this.allInputPorts = [];
    this.state = {};
    this.audioFiles = {};
    this.audioInNode = null;
    this.audioOutNode = null;
    this.audioInPort = null;
    this.audioOutState = null;

    this.peakL = 0;
    this.peakR = 0;
    this.lastPeakPostTime = 0;
    this.sampleCounter = 0;
    this.generation = 0;

    this.faults = [];
    this.maxStoredFaults = 64;
    this.totalFaultCount = 0;

    this.bufferLimitStats = {};
    this.totalBufferLimitHits = 0;
    this.bufferLimitDirty = false;
    this.lastBufferLimitPostTime = -1;

    this.telemetry = {};
    this.telemetryWindowSamples = Math.max(128, Math.round(this.sampleRate * 0.25));

    this.lifecycleStats = {
      created: 0,
      reused: 0,
      reinitialized: 0,
      destroyed: 0,
      audioFilesCleaned: 0,
      paramUpdates: 0,
      graphRebuilds: 0,
      bufferResizes: 0,
      reallocationsDuringProcess: 0,
    };
  }

  ReverbDspKernel.prototype.setTelemetryMode = function (mode) {
    this.telemetryMode = mode === 'diagnostic' || mode === 'offline' ? mode : 'normal';
    this.telemetryWindowSamples = Math.max(128, Math.round(this.sampleRate * 0.25));
    if (this.telemetryMode !== 'normal') {
      for (let i = 0; i < this.nodes.length; i++) {
        const n = this.nodes[i];
        if (!this.telemetry[n.id]) {
          this.telemetry[n.id] = createNodeTelemetry(n.id, n.type);
        }
        n._telemetry = this.telemetry[n.id];
      }
    }
  };

  ReverbDspKernel.prototype.resetTelemetry = function () {
    this.telemetry = {};
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const t = createNodeTelemetry(n.id, n.type);
      this.telemetry[n.id] = t;
      n._telemetry = t;
    }
  };

  ReverbDspKernel.prototype.getTelemetrySnapshot = function () {
    const out = {};
    const keys = Object.keys(this.telemetry);
    for (let i = 0; i < keys.length; i++) {
      const id = keys[i];
      const t = this.telemetry[id];
      const rms = t.sampleCount > 0 ? Math.sqrt(t.sumSq / t.sampleCount) : 0;
      const lastW = t.lastWindowEnergy;
      const prevW = t.prevWindowEnergy;
      const ratio = prevW > 1e-14 ? lastW / prevW : lastW > 1e-10 ? Infinity : 0;
      out[id] = {
        nodeId: t.nodeId,
        nodeType: t.nodeType,
        peak: t.peak,
        rms,
        lastWindowEnergy: lastW,
        prevWindowEnergy: prevW,
        windowGrowthRatio: ratio,
        windowEnergies: t.windowEnergies.slice(0),
        excessiveAmplitudeCount: t.excessiveAmplitudeCount,
        nonFiniteCount: t.nonFiniteCount,
        recoveryCount: t.recoveryCount,
      };
    }
    return out;
  };

  ReverbDspKernel.prototype.setMemoryProfile = function (profile) {
    const next = profile === 'compact' ? 'compact' : 'flexible';
    if (next === this.memoryProfile) return;
    this.memoryProfile = next;
    // Resize delay buffers cleanly outside processBlock
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const s = this.state[n.id];
      if (!s) continue;
      const isMod = hasDynamicModForNode(n.id, this.edges);
      const req = computeBufferRequirement(n.type, n.params, this.sampleRate, isMod, this.memoryProfile);
      if (req && s.bufferL && s.bufferCapacity !== req.capacitySamples) {
        resizeCircularBufferPreserveHistory(s, req.capacitySamples);
        s.bufferReq = req;
        this.lifecycleStats.bufferResizes++;
      }
    }
  };

  ReverbDspKernel.prototype.recordFault = function (code, message, nodeId) {
    this.totalFaultCount++;
    if (this.faults.length < this.maxStoredFaults) {
      this.faults.push({
        code,
        message,
        nodeId,
        sampleIndex: this.sampleCounter,
      });
    }
    if (this.onMessage && this.totalFaultCount <= this.maxStoredFaults) {
      this.onMessage({
        type: 'RUNTIME_FAULT',
        code,
        message,
        nodeId,
        sampleIndex: this.sampleCounter,
      });
    }
  };

  /**
   * Throttled delay-buffer limit saturation counter (M1.3.0).
   * Called ONLY on the cold branch when dynamic CV/modulation pushes effective delay
   * beyond the allocated circular buffer capacity. Never resizes inside processBlock().
   */
  ReverbDspKernel.prototype.recordBufferLimitHit = function (nodeId, nodeType, param, requestedSamples, capacitySamples) {
    this.totalBufferLimitHits++;
    let entry = this.bufferLimitStats[nodeId];
    if (!entry) {
      entry = {
        nodeId,
        nodeType,
        param,
        hitCount: 0,
        maxRequestedSamples: requestedSamples,
        effectiveMaxSamples: capacitySamples - 1,
        capacitySamples,
        lastSampleIndex: this.sampleCounter,
      };
      this.bufferLimitStats[nodeId] = entry;
    }
    entry.hitCount++;
    entry.param = param;
    if (requestedSamples > entry.maxRequestedSamples) {
      entry.maxRequestedSamples = requestedSamples;
    }
    entry.effectiveMaxSamples = capacitySamples - 1;
    entry.capacitySamples = capacitySamples;
    entry.lastSampleIndex = this.sampleCounter;
    this.bufferLimitDirty = true;
  };

  ReverbDspKernel.prototype.getBufferLimitDiagnostics = function () {
    const keys = Object.keys(this.bufferLimitStats);
    const out = [];
    const sr = this.sampleRate || 48000;
    for (let i = 0; i < keys.length; i++) {
      const e = this.bufferLimitStats[keys[i]];
      out.push({
        nodeId: e.nodeId,
        nodeType: e.nodeType,
        param: e.param,
        hitCount: e.hitCount,
        maxRequestedSamples: e.maxRequestedSamples,
        maxRequestedMs: (e.maxRequestedSamples / sr) * 1000,
        effectiveMaxSamples: e.effectiveMaxSamples,
        effectiveMaxMs: (e.effectiveMaxSamples / sr) * 1000,
        capacitySamples: e.capacitySamples,
        lastSampleIndex: e.lastSampleIndex,
      });
    }
    return out;
  };

  ReverbDspKernel.prototype.resetBufferLimitDiagnostics = function () {
    this.bufferLimitStats = {};
    this.totalBufferLimitHits = 0;
    this.bufferLimitDirty = false;
    this.lastBufferLimitPostTime = -1;
  };

  /**
   * Read-only internal state & circular delay buffer energy inspector (M1.3.1-E).
   * Called strictly outside processBlock() by offline adaptive capture to ensure
   * energy still traveling inside delay lines / filters / feedback paths is never truncated early.
   */
  ReverbDspKernel.prototype.getInternalBufferEnergy = function () {
    let totalEnergy = 0;
    let peakAbs = 0;
    let bufferNodesChecked = 0;
    const keys = Object.keys(this.state);
    for (let k = 0; k < keys.length; k++) {
      const s = this.state[keys[k]];
      if (!s) continue;
      if (s.bufferL && s.bufferR) {
        bufferNodesChecked++;
        const bufL = s.bufferL;
        const bufR = s.bufferR;
        const len = bufL.length;
        for (let i = 0; i < len; i++) {
          const vl = bufL[i];
          const vr = bufR[i];
          totalEnergy += vl * vl + vr * vr;
          const al = vl < 0 ? -vl : vl;
          const ar = vr < 0 ? -vr : vr;
          if (al > peakAbs) peakAbs = al;
          if (ar > peakAbs) peakAbs = ar;
        }
      }
      if (typeof s.outL === 'number' && Number.isFinite(s.outL)) {
        totalEnergy += s.outL * s.outL;
      }
      if (typeof s.outR === 'number' && Number.isFinite(s.outR)) {
        totalEnergy += s.outR * s.outR;
      }
      if (s.outs && Array.isArray(s.outs)) {
        for (let m = 0; m < s.outs.length; m++) {
          const oL = s.outs[m].L;
          const oR = s.outs[m].R;
          if (Number.isFinite(oL)) totalEnergy += oL * oL;
          if (Number.isFinite(oR)) totalEnergy += oR * oR;
        }
      }
      if (typeof s.z1L === 'number' && Number.isFinite(s.z1L)) totalEnergy += s.z1L * s.z1L;
      if (typeof s.z1R === 'number' && Number.isFinite(s.z1R)) totalEnergy += s.z1R * s.z1R;
      if (typeof s.y1L === 'number' && Number.isFinite(s.y1L)) totalEnergy += s.y1L * s.y1L;
      if (typeof s.y2L === 'number' && Number.isFinite(s.y2L)) totalEnergy += s.y2L * s.y2L;
      if (typeof s.y1R === 'number' && Number.isFinite(s.y1R)) totalEnergy += s.y1R * s.y1R;
      if (typeof s.y2R === 'number' && Number.isFinite(s.y2R)) totalEnergy += s.y2R * s.y2R;
      if (Array.isArray(s.z1L)) {
        for (let p = 0; p < s.z1L.length; p++) {
          const vl = s.z1L[p];
          const vr = s.z1R[p];
          if (Number.isFinite(vl)) totalEnergy += vl * vl;
          if (Number.isFinite(vr)) totalEnergy += vr * vr;
        }
      }
    }
    return {
      totalEnergy,
      peakAbs,
      bufferNodesChecked,
    };
  };

  ReverbDspKernel.prototype.createNodeState = function (node, bufReq) {
    const sr = this.sampleRate;
    const bufferCapacity = bufReq ? bufReq.capacitySamples : 0;
    const outputCount = getRequiredOutputCount(node.type);

    const s = {
      nodeId: node.id,
      nodeType: node.type,
      sampleRate: sr,
      bufferCapacity,
      bufferReq: bufReq || null,
      outputCount,
      outL: 0,
      outR: 0,
    };

    const t = node.type;
    if (t === 'delay' || t === 'modDelay' || t === 'allpass' || t === 'comb' || t === 'pitchShift' || t === 'multitap') {
      s.bufferL = new Float32Array(bufferCapacity);
      s.bufferR = new Float32Array(bufferCapacity);
      s.ptr = 0;
      s.lastOutL = 0;
      s.lastOutR = 0;
      if (t === 'pitchShift') {
        // Initialize at 0.25 so both overlapping windows start at equal 0.5 weight (avoids impulse blind-spot)
        s.phase = 0.25;
      }
    } else if (t === 'lpf' || t === 'hpf' || t === 'biquad' || t === 'damping') {
      s.z1L = 0;
      s.z1R = 0;
      s.lastXL = 0;
      s.lastXR = 0;
      if (t === 'biquad') {
        s.x1L = 0; s.x2L = 0; s.y1L = 0; s.y2L = 0;
        s.x1R = 0; s.x2R = 0; s.y1R = 0; s.y2R = 0;
      }
    } else if (t === 'oscilloscope' || t === 'spectrum') {
      s.vizBuffer = new Float32Array(1024);
      s.vizPtr = 0;
      s.lastPostTime = 0;
    } else if (t === 'lfo' || t === 'tremolo') {
      s.phase = 0;
    } else if (t === 'clamp' || t === 'envelope') {
      s.env = 0;
    } else if (t === 'fdn4' || t === 'fdn8') {
      s.outs = [];
      for (let m = 0; m < outputCount; m++) {
        s.outs.push({ L: 0, R: 0 });
      }
    } else if (t === 'chorus') {
      s.phase1 = 0;
      s.phase2 = Math.PI / 2;
      s.phase3 = Math.PI;
      s.bufferL = new Float32Array(bufferCapacity);
      s.bufferR = new Float32Array(bufferCapacity);
      s.ptr = 0;
    } else if (t === 'phaser') {
      s.phase = 0;
      s.z1L = [0, 0, 0, 0, 0, 0, 0, 0];
      s.z1R = [0, 0, 0, 0, 0, 0, 0, 0];
    } else if (t === 'latency') {
      s.pingTriggered = false;
      s.pingActive = false;
      s.pingTimer = 0;
    }

    return s;
  };

  ReverbDspKernel.prototype.isStateCompatible = function (existing, node) {
    if (!existing) return false;
    const reqOut = getRequiredOutputCount(node.type);
    return (
      existing.nodeId === node.id &&
      existing.nodeType === node.type &&
      existing.sampleRate === this.sampleRate &&
      existing.outputCount === reqOut
    );
  };

  ReverbDspKernel.prototype.initNodeSmoothing = function (rtNode, prevSmoothed, snapImmediate) {
    const spec = SMOOTHING_MS_BY_TYPE[rtNode.type];
    const smoothCurr = {};
    const smoothTarget = {};
    const smoothCoeff = {};
    const smoothKeys = [];
    let activeCount = 0;

    if (spec) {
      const keys = Object.keys(spec);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const rawTarget = rtNode.params[k];
        if (typeof rawTarget !== 'number' || !Number.isFinite(rawTarget)) continue;
        smoothKeys.push(k);
        smoothTarget[k] = rawTarget;
        const coeff = this.enableParamSmoothing ? computeSmoothingCoeff(spec[k], this.sampleRate) : 1.0;
        smoothCoeff[k] = coeff;
        if (!snapImmediate && this.enableParamSmoothing && prevSmoothed && typeof prevSmoothed[k] === 'number' && Number.isFinite(prevSmoothed[k])) {
          smoothCurr[k] = prevSmoothed[k];
          if (Math.abs(rawTarget - prevSmoothed[k]) > 1e-7) activeCount++;
        } else {
          smoothCurr[k] = rawTarget;
        }
      }
    }

    rtNode._smoothKeys = smoothKeys;
    rtNode._smoothCurr = smoothCurr;
    rtNode._smoothTarget = smoothTarget;
    rtNode._smoothCoeff = smoothCoeff;
    rtNode._hasActiveSmoothing = activeCount > 0;
  };

  ReverbDspKernel.prototype.recomputeCachedCoeffs = function (rtNode) {
    const sr = this.sampleRate;
    const nyquistSafe = Math.max(100, Math.min(20000, sr * 0.485));
    const t = rtNode.type;
    const sp = rtNode._smoothCurr;
    const p = rtNode.params;
    const getBase = (k, defVal) => {
      if (sp && sp[k] !== undefined) return sp[k];
      const v = p[k];
      return typeof v === 'number' && Number.isFinite(v) ? v : defVal;
    };

    if (t === 'lpf') {
      const cutoff = clampVal(getBase('cutoff', 5000), 10, nyquistSafe);
      const dt = 1.0 / sr;
      const rc = 1.0 / (2 * Math.PI * cutoff);
      rtNode._cachedAlpha = dt / (rc + dt);
      rtNode._cachedCutoff = cutoff;
    } else if (t === 'hpf') {
      const cutoff = clampVal(getBase('cutoff', 100), 10, nyquistSafe);
      const dt = 1.0 / sr;
      const rc = 1.0 / (2 * Math.PI * cutoff);
      rtNode._cachedAlpha = rc / (rc + dt);
      rtNode._cachedCutoff = cutoff;
    } else if (t === 'damping') {
      const cutoff = clampVal(getBase('cutoff', 5000), 10, nyquistSafe);
      const ftype = p.filterType !== undefined ? p.filterType : 0;
      const dt = 1.0 / sr;
      const rc = 1.0 / (2 * Math.PI * cutoff);
      rtNode._cachedFilterType = ftype;
      rtNode._cachedAlpha = ftype === 0 ? dt / (rc + dt) : rc / (rc + dt);
      rtNode._cachedCutoff = cutoff;
    } else if (t === 'biquad') {
      const filterType = p.filterType !== undefined ? p.filterType : 0;
      const freq = clampVal(getBase('freq', 1000), 10, nyquistSafe);
      const Q = clampVal(getBase('q', 0.707), 0.05, 30);
      const dbGain = clampVal(getBase('gain', 0), -36, 36);
      computeBiquadInto(rtNode, filterType, freq, Q, dbGain, sr);
    } else if (t === 'envelope') {
      const attMs = clampVal(getBase('attack', 10), 0.1, 5000);
      const relMs = clampVal(getBase('release', 100), 0.1, 10000);
      rtNode._cachedAtt = Math.exp(-1.0 / (attMs * 0.001 * sr));
      rtNode._cachedRel = Math.exp(-1.0 / (relMs * 0.001 * sr));
    } else if (t === 'pitchShift') {
      const semi = clampVal(getBase('semitones', 12), -36, 36);
      const winMs = clampVal(getBase('windowMs', 50), 2, 200);
      const ratio = Math.pow(2, semi / 12.0);
      const winSamp = Math.max(4, (winMs * 0.001) * sr);
      rtNode._cachedPitchRatio = ratio;
      rtNode._cachedWinSamp = winSamp;
      rtNode._cachedPhaseInc = (1.0 - ratio) / winSamp;
    } else if (t === 'clamp') {
      rtNode._cachedCompAtt = 1.0 - Math.exp(-1.0 / (0.002 * sr)); // ~2ms attack
      rtNode._cachedCompRel = 1.0 - Math.exp(-1.0 / (0.04 * sr));  // ~40ms release
    }
  };

  function computeBiquadInto(target, filterType, freq, Q, dbGain, sr) {
    const A = Math.pow(10, dbGain / 40);
    const w0 = (2 * Math.PI * freq) / sr;
    const sinW0 = Math.sin(w0);
    const cosW0 = Math.cos(w0);
    const alpha = sinW0 / (2 * Q);

    let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
    if (filterType === 0) {
      const omc = 1 - cosW0;
      b0 = omc * 0.5; b1 = omc; b2 = b0;
      a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
    } else if (filterType === 1) {
      const opc = 1 + cosW0;
      b0 = opc * 0.5; b1 = -opc; b2 = b0;
      a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
    } else if (filterType === 2) {
      b0 = alpha; b1 = 0; b2 = -alpha;
      a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
    } else if (filterType === 3) {
      const sqrtA = Math.sqrt(Math.max(1e-6, A));
      const twoSqrtAAlpha = 2 * sqrtA * alpha;
      b0 = A * ((A + 1) - (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * A * ((A - 1) - (A + 1) * cosW0);
      b2 = A * ((A + 1) - (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = (A + 1) + (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * ((A - 1) + (A + 1) * cosW0);
      a2 = (A + 1) + (A - 1) * cosW0 - twoSqrtAAlpha;
    } else if (filterType === 4) {
      const sqrtA = Math.sqrt(Math.max(1e-6, A));
      const twoSqrtAAlpha = 2 * sqrtA * alpha;
      b0 = A * ((A + 1) + (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * A * ((A - 1) + (A + 1) * cosW0);
      b2 = A * ((A + 1) + (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = (A + 1) - (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * ((A - 1) - (A + 1) * cosW0);
      a2 = (A + 1) - (A - 1) * cosW0 - twoSqrtAAlpha;
    } else if (filterType === 5) {
      const safeA = Math.max(1e-6, A);
      b0 = 1 + alpha * safeA; b1 = -2 * cosW0; b2 = 1 - alpha * safeA;
      a0 = 1 + alpha / safeA; a1 = -2 * cosW0; a2 = 1 - alpha / safeA;
    } else if (filterType === 6) {
      b0 = 1; b1 = -2 * cosW0; b2 = 1;
      a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
    }

    if (!Number.isFinite(a0) || Math.abs(a0) < 1e-12) a0 = 1;
    const invA0 = 1.0 / a0;
    target._b0 = b0 * invA0;
    target._b1 = b1 * invA0;
    target._b2 = b2 * invA0;
    target._a1 = a1 * invA0;
    target._a2 = a2 * invA0;
  }

  ReverbDspKernel.prototype.compileNodeRuntimeFields = function (rtNode) {
    if (rtNode.type === 'math') {
      const expr = typeof rtNode.params.expression === 'string' ? rtNode.params.expression : '0';
      const compiled = compileSafeMathExpression(expr);
      if (compiled.ok) {
        rtNode.compiledAst = compiled.ast;
        rtNode.exprError = null;
      } else {
        rtNode.compiledAst = { type: 'num', value: 0 };
        rtNode.exprError = compiled.error;
        this.recordFault('MATH_EXPR_REJECTED', compiled.error, rtNode.id);
      }
    }
    if (rtNode.type === 'fdn4' || rtNode.type === 'fdn8') {
      const size = rtNode.type === 'fdn4' ? 4 : 8;
      const rawMat = rtNode.params.matrix;
      let valid = Array.isArray(rawMat) && rawMat.length === size;
      if (valid) {
        for (let r = 0; r < size; r++) {
          if (!Array.isArray(rawMat[r]) || rawMat[r].length !== size) { valid = false; break; }
          for (let c = 0; c < size; c++) {
            if (typeof rawMat[r][c] !== 'number' || !Number.isFinite(rawMat[r][c])) { valid = false; break; }
          }
          if (!valid) break;
        }
      }
      if (valid) {
        rtNode.safeMatrix = rawMat;
      } else {
        rtNode.safeMatrix = makeIdentityMatrix(size);
        this.recordFault('INVALID_MATRIX_FALLBACK', 'Invalid or non-finite matrix; falling back to identity.', rtNode.id);
      }
      const fast = classifyMatrixFastPath(rtNode.safeMatrix, size);
      rtNode._matKind = fast.kind;
      rtNode._matPerm = fast.perm;
      rtNode._matFlat = fast.flat;
    }
    this.recomputeCachedCoeffs(rtNode);
  };

  ReverbDspKernel.prototype.bindNodeFastPointers = function (rtNode) {
    const ports = this.nodeInputBuffers[rtNode.id] || {};
    rtNode._state = this.state[rtNode.id] || null;
    rtNode._ports = ports;
    rtNode._primaryPort = ports[rtNode.primaryInputKey] || null;
    rtNode._modPort = ports['in-2'] || null;
    rtNode._in1 = ports['in-1'] || null;
    rtNode._in2 = ports['in-2'] || null;
    rtNode._in3 = ports['in-3'] || null;
    rtNode._in4 = ports['in-4'] || null;

    if (rtNode.type === 'fdn4' || rtNode.type === 'fdn8') {
      const sz = rtNode.type === 'fdn4' ? 4 : 8;
      const arr = new Array(sz);
      for (let k = 0; k < sz; k++) arr[k] = ports['in-' + (k + 1)] || null;
      rtNode._inPorts = arr;
    } else if (rtNode.type === 'mixer' || rtNode.type === 'math') {
      rtNode._inPorts = [rtNode._in1, rtNode._in2, rtNode._in3, rtNode._in4];
    } else {
      rtNode._inPorts = null;
    }

    // Track ONLY actually connected param-* CV ports (zero string concatenation in hot loop!)
    const connectedPorts = rtNode._connectedTargetPorts || {};
    const getConnectedCv = (paramName) => (connectedPorts['param-' + paramName] ? ports['param-' + paramName] : null);

    rtNode._cvDelayMs = getConnectedCv('delayMs');
    rtNode._cvFeedback = getConnectedCv('feedback');
    rtNode._cvGain = getConnectedCv('gain');
    rtNode._cvDamping = getConnectedCv('damping');
    rtNode._cvCutoff = getConnectedCv('cutoff');
    rtNode._cvFreq = getConnectedCv('freq');
    rtNode._cvQ = getConnectedCv('q');
    rtNode._cvDecay = getConnectedCv('decay');
    rtNode._cvRate = getConnectedCv('rate');
    rtNode._cvDepth = getConnectedCv('depth');
    rtNode._cvMix = getConnectedCv('mix');
    rtNode._cvSemitones = getConnectedCv('semitones');
    rtNode._cvWindowMs = getConnectedCv('windowMs');
    rtNode._cvThreshold = getConnectedCv('threshold');
    rtNode._cvDrive = getConnectedCv('drive');
    rtNode._cvAttack = getConnectedCv('attack');
    rtNode._cvRelease = getConnectedCv('release');
    rtNode._cvWidth = getConnectedCv('width');
    rtNode._cvPan = getConnectedCv('pan');
    rtNode._cvStereoPhase = getConnectedCv('stereoPhase');
    rtNode._cvValue = getConnectedCv('value');
    rtNode._cvMinVal = getConnectedCv('minVal');
    rtNode._cvMaxVal = getConnectedCv('maxVal');
    rtNode._cvMasterGain = getConnectedCv('masterGain');
    rtNode._cvGain1 = getConnectedCv('gain1');
    rtNode._cvGain2 = getConnectedCv('gain2');
    rtNode._cvGain3 = getConnectedCv('gain3');
    rtNode._cvGain4 = getConnectedCv('gain4');
    rtNode._cvT1 = getConnectedCv('t1');
    rtNode._cvT2 = getConnectedCv('t2');
    rtNode._cvT3 = getConnectedCv('t3');
    rtNode._cvT4 = getConnectedCv('t4');
    rtNode._cvG1 = getConnectedCv('g1');
    rtNode._cvG2 = getConnectedCv('g2');
    rtNode._cvG3 = getConnectedCv('g3');
    rtNode._cvG4 = getConnectedCv('g4');

    rtNode._hasModIn = Boolean(connectedPorts['in-2']);
    rtNode._isFilterDynamic =
      rtNode._hasModIn ||
      Boolean(rtNode._cvCutoff || rtNode._cvFreq || rtNode._cvQ || rtNode._cvGain);
  };

  ReverbDspKernel.prototype.setGraph = function (graph, sampleRate, options) {
    const opts = options || {};
    const resetState = Boolean(opts.resetState);
    if (typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0) {
      this.sampleRate = sampleRate;
      this.telemetryWindowSamples = Math.max(128, Math.round(this.sampleRate * 0.25));
    }

    this.generation++;
    this.lifecycleStats.graphRebuilds++;

    const rawNodes = Array.isArray(graph && graph.nodes) ? graph.nodes : [];
    const rawEdges = Array.isArray(graph && graph.edges) ? graph.edges : [];

    // Preserve previous smoothed values for reused nodes
    const prevSmoothedById = {};
    for (let i = 0; i < this.nodes.length; i++) {
      prevSmoothedById[this.nodes[i].id] = this.nodes[i]._smoothCurr;
    }

    const activeIds = {};
    const rtNodes = [];

    for (let i = 0; i < rawNodes.length; i++) {
      const n = rawNodes[i];
      if (!n || typeof n.id !== 'string') continue;
      activeIds[n.id] = true;

      const params = extractNodeParams(n);
      const isMod = hasDynamicModForNode(n.id, rawEdges);
      const bufReq = computeBufferRequirement(n.type, params, this.sampleRate, isMod, this.memoryProfile);

      const rtNode = {
        id: n.id,
        type: n.type,
        bypassed: Boolean(n.bypassed),
        inputs: Array.isArray(n.inputs) ? n.inputs : [],
        outputs: Array.isArray(n.outputs) ? n.outputs : [],
        params,
        primaryInputKey: getPrimaryInputPortKey(n),
        compiledAst: null,
        exprError: null,
        safeMatrix: null,
        _matKind: 'generic',
        _matPerm: null,
        _matFlat: null,
        _connectedTargetPorts: {},
        _telemetry: null,
      };

      const existing = this.state[n.id];
      let reusedNode = false;
      if (!existing) {
        this.state[n.id] = this.createNodeState(rtNode, bufReq);
        this.lifecycleStats.created++;
      } else if (!resetState && this.isStateCompatible(existing, rtNode)) {
        reusedNode = true;
        // If new delay exceeds current buffer capacity, resize safely outside sample loop preserving history
        if (bufReq && existing.bufferL && bufReq.capacitySamples > existing.bufferCapacity) {
          resizeCircularBufferPreserveHistory(existing, bufReq.capacitySamples);
          existing.bufferReq = bufReq;
          this.lifecycleStats.bufferResizes++;
        } else if (bufReq && existing.bufferL && !existing.bufferReq) {
          existing.bufferReq = bufReq;
        }
        this.lifecycleStats.reused++;
      } else {
        this.state[n.id] = this.createNodeState(rtNode, bufReq);
        this.lifecycleStats.reinitialized++;
      }

      // Snap immediately on new nodes / resetState; smoothly glide on reused nodes
      this.initNodeSmoothing(rtNode, reusedNode ? prevSmoothedById[n.id] : null, !reusedNode || resetState);
      this.compileNodeRuntimeFields(rtNode);

      if (resetState || !this.telemetry[n.id]) {
        this.telemetry[n.id] = createNodeTelemetry(n.id, n.type);
      }
      rtNode._telemetry = this.telemetry[n.id];

      rtNodes.push(rtNode);
    }

    // Destroy orphan states, telemetry, and audio files
    const existingStateIds = Object.keys(this.state);
    for (let i = 0; i < existingStateIds.length; i++) {
      const sid = existingStateIds[i];
      if (!activeIds[sid]) {
        delete this.state[sid];
        delete this.telemetry[sid];
        this.lifecycleStats.destroyed++;
      }
    }

    const existingFileIds = Object.keys(this.audioFiles);
    for (let i = 0; i < existingFileIds.length; i++) {
      const fid = existingFileIds[i];
      if (!activeIds[fid]) {
        delete this.audioFiles[fid];
        this.lifecycleStats.audioFilesCleaned++;
      }
    }

    this.nodes = rtNodes;
    this.edges = rawEdges;
    this.audioInNode = null;
    this.audioOutNode = null;
    this.audioInPort = null;
    this.audioOutState = null;

    this.nodeInputBuffers = {};
    this.allInputPorts = [];
    const nodeById = {};

    for (let i = 0; i < rtNodes.length; i++) {
      const n = rtNodes[i];
      nodeById[n.id] = n;
      if (n.type === 'audioIn' && !this.audioInNode) this.audioInNode = n;
      if (n.type === 'audioOut' && !this.audioOutNode) this.audioOutNode = n;

      const portMap = {};
      const registerPort = (portId) => {
        if (!portMap[portId]) {
          const buf = { L: 0, R: 0 };
          portMap[portId] = buf;
          this.allInputPorts.push(buf);
        }
      };

      for (let p = 0; p < n.inputs.length; p++) {
        registerPort(n.inputs[p].id);
      }
      registerPort(n.primaryInputKey);
      if (n.type === 'audioIn') registerPort('in');

      this.nodeInputBuffers[n.id] = portMap;
    }

    // Pre-compile edges to direct state/port object references
    const compiledEdges = [];
    for (let i = 0; i < rawEdges.length; i++) {
      const e = rawEdges[i];
      const srcState = this.state[e.sourceNodeId];
      const tgtPortMap = this.nodeInputBuffers[e.targetNodeId];
      const tgtNode = nodeById[e.targetNodeId];
      if (!srcState || !tgtPortMap || !tgtNode) continue;

      let sourceOutIndex = -1;
      const sp = e.sourcePortId || 'out';
      if (srcState.outs && sp.indexOf('out-') === 0) {
        const parsed = parseInt(sp.slice(4), 10) - 1;
        if (parsed >= 0 && parsed < srcState.outs.length) sourceOutIndex = parsed;
      }

      const tp = e.targetPortId || 'in';
      if (!tgtPortMap[tp]) {
        const buf = { L: 0, R: 0 };
        tgtPortMap[tp] = buf;
        this.allInputPorts.push(buf);
      }
      tgtNode._connectedTargetPorts[tp] = true;

      const routing = e.routing || { source: 'both', target: 'both' };
      const scStr = routing.source || 'both';
      const tcStr = routing.target || 'both';
      // Integer codes for fast branch dispatch in hot loop: 0=both, 1=l, 2=r, 3=mono_sum
      const scCode = scStr === 'l' ? 1 : scStr === 'r' ? 2 : scStr === 'mono_sum' ? 3 : 0;
      const tcCode = tcStr === 'l' ? 1 : tcStr === 'r' ? 2 : 0;

      compiledEdges.push({
        sourceState: srcState,
        sourceOutSlot: sourceOutIndex >= 0 ? srcState.outs[sourceOutIndex] : null,
        sourceChannelCode: scCode,
        targetPort: tgtPortMap[tp],
        targetChannelCode: tcCode,
      });
    }
    this.compiledEdges = compiledEdges;

    // Bind fast direct object pointers on every runtime node
    for (let i = 0; i < rtNodes.length; i++) {
      this.bindNodeFastPointers(rtNodes[i]);
    }
    this.audioInPort = this.audioInNode ? this.nodeInputBuffers[this.audioInNode.id]['in'] : null;
    this.audioOutState = this.audioOutNode ? this.state[this.audioOutNode.id] : null;
  };

  /**
   * Lightweight parameter-only update: preserves ALL internal DSP states, smoothly ramps
   * UI-edited parameters, and safely resizes delay buffers if requested delay exceeds capacity.
   */
  ReverbDspKernel.prototype.updateParameters = function (nodesParamUpdates) {
    if (!Array.isArray(nodesParamUpdates)) return;
    this.lifecycleStats.paramUpdates++;

    const byId = {};
    for (let i = 0; i < this.nodes.length; i++) {
      byId[this.nodes[i].id] = this.nodes[i];
    }

    for (let i = 0; i < nodesParamUpdates.length; i++) {
      const upd = nodesParamUpdates[i];
      const rtNode = byId[upd.id];
      if (!rtNode) continue;
      const prevSmoothed = rtNode._smoothCurr;
      rtNode.params = extractNodeParams(upd);

      // Check if delay buffer needs safe expansion outside processBlock
      const s = rtNode._state;
      if (s && s.bufferL) {
        const isMod = hasDynamicModForNode(rtNode.id, this.edges);
        const req = computeBufferRequirement(rtNode.type, rtNode.params, this.sampleRate, isMod, this.memoryProfile);
        if (req && req.capacitySamples > s.bufferCapacity) {
          resizeCircularBufferPreserveHistory(s, req.capacitySamples);
          s.bufferReq = req;
          this.lifecycleStats.bufferResizes++;
        }
      }

      this.initNodeSmoothing(rtNode, prevSmoothed, false);
      this.compileNodeRuntimeFields(rtNode);
    }
  };

  ReverbDspKernel.prototype.resetAllStates = function () {
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const isMod = hasDynamicModForNode(n.id, this.edges);
      const bufReq = computeBufferRequirement(n.type, n.params, this.sampleRate, isMod, this.memoryProfile);
      this.state[n.id] = this.createNodeState(n, bufReq);
      n._state = this.state[n.id];
      this.initNodeSmoothing(n, null, true);
      this.compileNodeRuntimeFields(n);
      this.lifecycleStats.reinitialized++;
    }
    this.resetTelemetry();
    this.resetBufferLimitDiagnostics();

    // Re-bind compiled edge source pointers to fresh states
    const rawEdges = this.edges;
    const compiledEdges = [];
    for (let i = 0; i < rawEdges.length; i++) {
      const e = rawEdges[i];
      const srcState = this.state[e.sourceNodeId];
      const tgtPortMap = this.nodeInputBuffers[e.targetNodeId];
      if (!srcState || !tgtPortMap) continue;
      let sourceOutIndex = -1;
      const sp = e.sourcePortId || 'out';
      if (srcState.outs && sp.indexOf('out-') === 0) {
        const parsed = parseInt(sp.slice(4), 10) - 1;
        if (parsed >= 0 && parsed < srcState.outs.length) sourceOutIndex = parsed;
      }
      const tp = e.targetPortId || 'in';
      const routing = e.routing || { source: 'both', target: 'both' };
      const scStr = routing.source || 'both';
      const tcStr = routing.target || 'both';
      compiledEdges.push({
        sourceState: srcState,
        sourceOutSlot: sourceOutIndex >= 0 ? srcState.outs[sourceOutIndex] : null,
        sourceChannelCode: scStr === 'l' ? 1 : scStr === 'r' ? 2 : scStr === 'mono_sum' ? 3 : 0,
        targetPort: tgtPortMap[tp],
        targetChannelCode: tcStr === 'l' ? 1 : tcStr === 'r' ? 2 : 0,
      });
    }
    this.compiledEdges = compiledEdges;
    this.audioOutState = this.audioOutNode ? this.state[this.audioOutNode.id] : null;
  };

  ReverbDspKernel.prototype.setAudioFile = function (id, bufferL, bufferR, playing) {
    this.audioFiles[id] = {
      L: bufferL,
      R: bufferR,
      ptr: 0,
      playing: Boolean(playing),
    };
  };

  ReverbDspKernel.prototype.playAudioFile = function (id, playing, resetPtr) {
    if (this.audioFiles[id]) {
      this.audioFiles[id].playing = Boolean(playing);
      if (playing && resetPtr) {
        this.audioFiles[id].ptr = 0;
      }
    }
  };

  ReverbDspKernel.prototype.triggerLatencyPing = function (id) {
    const s = this.state[id];
    if (s) {
      s.pingTriggered = true;
      s.pingTimer = 0;
      s.pingActive = true;
    }
  };

  ReverbDspKernel.prototype.readLinear = function (buffer, writePtr, delaySamples, writeBeforeRead) {
    const len = buffer.length;
    if (len === 0) return 0;
    const minD = writeBeforeRead ? 0 : 1;
    const maxD = len - 1;
    let d = Number.isFinite(delaySamples) ? delaySamples : minD;
    if (d < minD) d = minD;
    else if (d > maxD) d = maxD;
    return readDelayLinearRaw(buffer, len, writePtr, d);
  };

  ReverbDspKernel.prototype.readCubicSafe = function (buffer, writePtr, delaySamples, writeBeforeRead) {
    const len = buffer.length;
    if (len === 0) return 0;
    return readDelayCubicSafeRaw(buffer, len, writePtr, delaySamples, Boolean(writeBeforeRead));
  };

  /**
   * Backwards-compatible `readCubic(buffer, readPtr)` signature (preserved for external callers).
   */
  ReverbDspKernel.prototype.readCubic = function (buffer, readPtr) {
    const len = buffer.length;
    if (len === 0 || !Number.isFinite(readPtr)) return 0;
    let p = readPtr % len;
    if (p < 0) p += len;

    const idx = Math.floor(p);
    const frac = p - idx;
    const i1 = idx % len;
    if (frac === 0) return buffer[i1];
    if (len < 4) {
      const i2Lin = (i1 + 1) % len;
      return buffer[i1] + frac * (buffer[i2Lin] - buffer[i1]);
    }
    const i0 = (i1 - 1 + len) % len;
    const i2 = (i1 + 1) % len;
    const i3 = (i1 + 2) % len;

    const y0 = buffer[i0];
    const y1 = buffer[i1];
    const y2 = buffer[i2];
    const y3 = buffer[i3];

    const a = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    const b = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const c = -0.5 * y0 + 0.5 * y2;
    return ((a * frac + b) * frac + c) * frac + y1;
  };

  ReverbDspKernel.prototype.recoverCorruptedState = function (node, s) {
    s.outL = 0;
    s.outR = 0;
    if (s.outs) {
      for (let m = 0; m < s.outs.length; m++) {
        s.outs[m].L = 0;
        s.outs[m].R = 0;
      }
    }
    if (s.bufferL) s.bufferL.fill(0);
    if (s.bufferR) s.bufferR.fill(0);
    if (s.z1L !== undefined) {
      if (Array.isArray(s.z1L)) s.z1L.fill(0);
      else s.z1L = 0;
    }
    if (s.z1R !== undefined) {
      if (Array.isArray(s.z1R)) s.z1R.fill(0);
      else s.z1R = 0;
    }
    if (s.x1L !== undefined) {
      s.x1L = 0; s.x2L = 0; s.y1L = 0; s.y2L = 0;
      s.x1R = 0; s.x2R = 0; s.y1R = 0; s.y2R = 0;
    }
    if (s.lastXL !== undefined) { s.lastXL = 0; s.lastXR = 0; }
    if (s.lastOutL !== undefined) { s.lastOutL = 0; s.lastOutR = 0; }
    if (s.env !== undefined) s.env = 0;
    if (node && node._telemetry) {
      node._telemetry.recoveryCount++;
    }
  };

  ReverbDspKernel.prototype.getMemoryStats = function () {
    let bufferBytes = 0;
    let audioFileBytes = 0;
    let activeStates = 0;
    const perNode = [];
    const stateKeys = Object.keys(this.state);
    for (let i = 0; i < stateKeys.length; i++) {
      activeStates++;
      const s = this.state[stateKeys[i]];
      let nodeBytes = 0;
      if (s.bufferL && s.bufferL.byteLength) nodeBytes += s.bufferL.byteLength;
      if (s.bufferR && s.bufferR.byteLength) nodeBytes += s.bufferR.byteLength;
      if (s.vizBuffer && s.vizBuffer.byteLength) nodeBytes += s.vizBuffer.byteLength;
      bufferBytes += nodeBytes;
      if (nodeBytes > 0) {
        perNode.push({
          nodeId: s.nodeId,
          nodeType: s.nodeType,
          capacitySamples: s.bufferCapacity || (s.vizBuffer ? s.vizBuffer.length : 0),
          allocatedBytes: nodeBytes,
          requestedDelayMs: s.bufferReq ? s.bufferReq.requestedDelayMs : 0,
          modulationMarginMs: s.bufferReq ? s.bufferReq.modulationMarginMs : 0,
        });
      }
    }
    const fileKeys = Object.keys(this.audioFiles);
    for (let i = 0; i < fileKeys.length; i++) {
      const f = this.audioFiles[fileKeys[i]];
      if (f.L && f.L.byteLength) audioFileBytes += f.L.byteLength;
      if (f.R && f.R.byteLength && f.R !== f.L) audioFileBytes += f.R.byteLength;
    }
    return {
      profile: this.memoryProfile,
      nodeCount: this.nodes.length,
      edgeCount: this.edges.length,
      activeStates,
      bufferBytes,
      audioFileBytes,
      totalBytes: bufferBytes + audioFileBytes,
      bufferResizes: this.lifecycleStats.bufferResizes,
      reallocationsDuringProcess: this.lifecycleStats.reallocationsDuringProcess,
      perNode,
    };
  };

  ReverbDspKernel.prototype.processBlock = function (inL, inR, outL, outR, numSamples) {
    const sr = this.sampleRate;
    const invSr = 1.0 / sr;
    const srMs = sr * 0.001;
    const nyquistSafe = Math.max(100, Math.min(20000, sr * 0.485));
    const nodes = this.nodes;
    const nodeCount = nodes.length;
    const edges = this.compiledEdges;
    const edgeCount = edges.length;
    const allPorts = this.allInputPorts;
    const allPortCount = allPorts.length;
    const audioInPort = this.audioInPort;
    const audioOutState = this.audioOutState;
    const useLinear = this.interpolationMode === 'linear';
    const telemetryEnabled = this.telemetryMode !== 'normal';
    const teleWinSize = this.telemetryWindowSamples;

    for (let i = 0; i < numSamples; i++) {
      this.sampleCounter++;

      const inSampleL = inL ? inL[i] : 0;
      const inSampleR = inR ? inR[i] : inSampleL;

      // 1. Reset pre-allocated per-port accumulators in place
      for (let p = 0; p < allPortCount; p++) {
        const port = allPorts[p];
        port.L = 0;
        port.R = 0;
      }

      if (audioInPort) {
        audioInPort.L = Number.isFinite(inSampleL) ? inSampleL : 0;
        audioInPort.R = Number.isFinite(inSampleR) ? inSampleR : 0;
      }

      // 2. Route previous-sample outputs along compiled edges (Jacobi per-sample semantics)
      for (let eIdx = 0; eIdx < edgeCount; eIdx++) {
        const edge = edges[eIdx];
        const outSlot = edge.sourceOutSlot;
        let srcL;
        let srcR;
        if (outSlot !== null) {
          srcL = outSlot.L;
          srcR = outSlot.R;
        } else {
          const sState = edge.sourceState;
          srcL = sState.outL;
          srcR = sState.outR;
        }

        let valL;
        let valR;
        const sc = edge.sourceChannelCode;
        if (sc === 0) {
          valL = srcL;
          valR = srcR;
        } else if (sc === 1) {
          valL = srcL;
          valR = srcL;
        } else if (sc === 2) {
          valL = srcR;
          valR = srcR;
        } else {
          const m = (srcL + srcR) * 0.5;
          valL = m;
          valR = m;
        }

        const tc = edge.targetChannelCode;
        const tp = edge.targetPort;
        if (tc === 0) {
          tp.L += valL;
          tp.R += valR;
        } else if (tc === 1) {
          tp.L += valL;
        } else {
          tp.R += valR;
        }
      }

      // 3. Evaluate every node (zero closures, zero string allocations, zero dictionary lookups)
      for (let nIdx = 0; nIdx < nodeCount; nIdx++) {
        const node = nodes[nIdx];
        const s = node._state;
        if (!s) continue;

        // Step active UI parameter smoothers only while converging
        if (node._hasActiveSmoothing) {
          const sk = node._smoothKeys;
          const sCurr = node._smoothCurr;
          const sTgt = node._smoothTarget;
          const sCoeff = node._smoothCoeff;
          let stillActive = false;
          for (let si = 0; si < sk.length; si++) {
            const k = sk[si];
            const diff = sTgt[k] - sCurr[k];
            if (diff > 1e-7 || diff < -1e-7) {
              sCurr[k] += sCoeff[k] * diff;
              stillActive = true;
            } else {
              sCurr[k] = sTgt[k];
            }
          }
          node._hasActiveSmoothing = stillActive;
          const nt = node.type;
          if (nt === 'lpf' || nt === 'hpf' || nt === 'damping' || nt === 'biquad' || nt === 'pitchShift') {
            this.recomputeCachedCoeffs(node);
          }
        }

        const primary = node._primaryPort;
        const xL = primary ? primary.L : 0;
        const xR = primary ? primary.R : 0;
        let yL = 0;
        let yR = 0;
        const t = node.type;

        // Explicit category-aware bypass handling
        if (node.bypassed && t !== 'audioIn' && t !== 'audioFile' && t !== 'audioOut') {
          if (t === 'fdn4' || t === 'fdn8') {
            const size = t === 'fdn4' ? 4 : 8;
            const inPorts = node._inPorts;
            for (let m = 0; m < size; m++) {
              const mp = inPorts[m];
              s.outs[m].L = mp ? mp.L : 0;
              s.outs[m].R = mp ? mp.R : 0;
            }
            s.outL = s.outs[0].L;
            s.outR = s.outs[0].R;
          } else if (t === 'mixer') {
            const inPorts = node._inPorts;
            let sumL = 0;
            let sumR = 0;
            for (let j = 0; j < 4; j++) {
              const mp = inPorts[j];
              if (mp) { sumL += mp.L; sumR += mp.R; }
            }
            s.outL = sumL;
            s.outR = sumR;
          } else if (t === 'lfo' || t === 'knob' || t === 'math' || t === 'envelope') {
            s.outL = 0;
            s.outR = 0;
          } else {
            s.outL = xL;
            s.outR = xR;
          }
          continue;
        }

        const p = node.params;
        const sp = node._smoothCurr;

        if (t === 'audioIn' || t === 'audioFile') {
          const file = this.audioFiles[node.id];
          if (file && file.playing && file.L && file.L.length > 0) {
            yL = file.L[file.ptr];
            yR = file.R ? file.R[file.ptr] : yL;
            file.ptr++;
            if (file.ptr >= file.L.length) file.ptr = 0;
          } else if (t === 'audioIn') {
            yL = xL;
            yR = xR;
          }
        } else if (t === 'lfo') {
          let rate = (p.rate !== undefined ? p.rate : 1.0) + (node._cvRate ? node._cvRate.L : 0);
          rate = clampVal(rate, 0, sr * 0.25);
          let depth = (sp.depth !== undefined ? sp.depth : (p.depth !== undefined ? p.depth : 1.0)) + (node._cvDepth ? node._cvDepth.L : 0);
          depth = clampVal(depth, -200, 200);
          s.phase += rate * invSr;
          s.phase -= Math.floor(s.phase);
          yL = Math.sin(s.phase * 6.283185307179586) * depth;
          yR = yL;
        } else if (t === 'delay' || t === 'modDelay') {
          const modIn = node._modPort;
          const modL = modIn ? modIn.L : 0;
          const modR = modIn ? modIn.R : 0;
          let baseDelayMs = (sp.delayMs !== undefined ? sp.delayMs : (p.delayMs !== undefined ? p.delayMs : (t === 'modDelay' ? 20 : 50)));
          if (node._cvDelayMs) baseDelayMs += node._cvDelayMs.L;
          let fb = (sp.feedback !== undefined ? sp.feedback : (p.feedback !== undefined ? p.feedback : 0));
          if (node._cvFeedback) fb += node._cvFeedback.L;
          fb = clampVal(fb, -0.9995, 0.9995);

          const bufL = s.bufferL;
          const bufR = s.bufferR;
          const len = bufL.length;
          const maxD = len - 1;
          const baseSamp = baseDelayMs * srMs;
          let dL = baseSamp + modL * srMs;
          let dR = baseSamp + modR * srMs;
          if (!Number.isFinite(dL) || dL < 1) dL = 1;
          else if (dL > maxD) {
            this.recordBufferLimitHit(node.id, t, 'delayMs', dL, len);
            dL = maxD;
          }
          if (!Number.isFinite(dR) || dR < 1) dR = 1;
          else if (dR > maxD) {
            this.recordBufferLimitHit(node.id, t, 'delayMs', dR, len);
            dR = maxD;
          }

          const ptr = s.ptr;
          if (useLinear) {
            yL = readDelayLinearRaw(bufL, len, ptr, dL);
            yR = readDelayLinearRaw(bufR, len, ptr, dR);
          } else {
            yL = readDelayCubicSafeRaw(bufL, len, ptr, dL, false);
            yR = readDelayCubicSafeRaw(bufR, len, ptr, dR, false);
          }

          bufL[ptr] = xL + yL * fb;
          bufR[ptr] = xR + yR * fb;
          s.ptr = ptr + 1 >= len ? 0 : ptr + 1;
        } else if (t === 'allpass') {
          const modIn = node._modPort;
          const modL = modIn ? modIn.L : 0;
          const modR = modIn ? modIn.R : 0;
          let baseDelayMs = (sp.delayMs !== undefined ? sp.delayMs : (p.delayMs !== undefined ? p.delayMs : 5));
          if (node._cvDelayMs) baseDelayMs += node._cvDelayMs.L;
          let g = (sp.gain !== undefined ? sp.gain : (p.gain !== undefined ? p.gain : 0.7));
          if (node._cvGain) g += node._cvGain.L;
          g = clampVal(g, -0.995, 0.995);

          const bufL = s.bufferL;
          const bufR = s.bufferR;
          const len = bufL.length;
          const maxD = len - 1;
          const baseSamp = baseDelayMs * srMs;
          let dL = baseSamp + modL * srMs;
          let dR = baseSamp + modR * srMs;
          if (!Number.isFinite(dL) || dL < 1) dL = 1;
          else if (dL > maxD) {
            this.recordBufferLimitHit(node.id, t, 'delayMs', dL, len);
            dL = maxD;
          }
          if (!Number.isFinite(dR) || dR < 1) dR = 1;
          else if (dR > maxD) {
            this.recordBufferLimitHit(node.id, t, 'delayMs', dR, len);
            dR = maxD;
          }

          const ptr = s.ptr;
          let delayedL;
          let delayedR;
          if (useLinear) {
            delayedL = readDelayLinearRaw(bufL, len, ptr, dL);
            delayedR = readDelayLinearRaw(bufR, len, ptr, dR);
          } else {
            delayedL = readDelayCubicSafeRaw(bufL, len, ptr, dL, false);
            delayedR = readDelayCubicSafeRaw(bufR, len, ptr, dR, false);
          }

          // Canonical Schroeder all-pass: H(z) = (-g + z^-D) / (1 - g z^-D)
          const vL = xL + g * delayedL;
          const vR = xR + g * delayedR;
          yL = -g * vL + delayedL;
          yR = -g * vR + delayedR;

          bufL[ptr] = vL;
          bufR[ptr] = vR;
          s.ptr = ptr + 1 >= len ? 0 : ptr + 1;
        } else if (t === 'comb') {
          const modIn = node._modPort;
          const modL = modIn ? modIn.L : 0;
          const modR = modIn ? modIn.R : 0;
          let baseDelayMs = (sp.delayMs !== undefined ? sp.delayMs : (p.delayMs !== undefined ? p.delayMs : 30));
          if (node._cvDelayMs) baseDelayMs += node._cvDelayMs.L;
          let damp = (sp.damping !== undefined ? sp.damping : (p.damping !== undefined ? p.damping : 0.2));
          if (node._cvDamping) damp += node._cvDamping.L;
          damp = clampVal(damp, 0, 0.999);
          let fb = (sp.feedback !== undefined ? sp.feedback : (p.feedback !== undefined ? p.feedback : 0.8));
          if (node._cvFeedback) fb += node._cvFeedback.L;
          fb = clampVal(fb, -0.9995, 0.9995);

          const bufL = s.bufferL;
          const bufR = s.bufferR;
          const len = bufL.length;
          const maxD = len - 1;
          const baseSamp = baseDelayMs * srMs;
          let dL = baseSamp + modL * srMs;
          let dR = baseSamp + modR * srMs;
          if (!Number.isFinite(dL) || dL < 1) dL = 1;
          else if (dL > maxD) {
            this.recordBufferLimitHit(node.id, t, 'delayMs', dL, len);
            dL = maxD;
          }
          if (!Number.isFinite(dR) || dR < 1) dR = 1;
          else if (dR > maxD) {
            this.recordBufferLimitHit(node.id, t, 'delayMs', dR, len);
            dR = maxD;
          }

          const ptr = s.ptr;
          let delayedL;
          let delayedR;
          if (useLinear) {
            delayedL = readDelayLinearRaw(bufL, len, ptr, dL);
            delayedR = readDelayLinearRaw(bufR, len, ptr, dR);
          } else {
            delayedL = readDelayCubicSafeRaw(bufL, len, ptr, dL, false);
            delayedR = readDelayCubicSafeRaw(bufR, len, ptr, dR, false);
          }

          const oneMinusDamp = 1.0 - damp;
          s.lastOutL = delayedL * oneMinusDamp + s.lastOutL * damp;
          s.lastOutR = delayedR * oneMinusDamp + s.lastOutR * damp;
          yL = delayedL;
          yR = delayedR;

          bufL[ptr] = xL + s.lastOutL * fb;
          bufR[ptr] = xR + s.lastOutR * fb;
          s.ptr = ptr + 1 >= len ? 0 : ptr + 1;
        } else if (t === 'biquad') {
          if (node._isFilterDynamic) {
            const modIn = node._modPort ? node._modPort.L : 0;
            const filterType = p.filterType !== undefined ? p.filterType : 0;
            let freq = (sp.freq !== undefined ? sp.freq : (p.freq !== undefined ? p.freq : 1000)) + (node._cvFreq ? node._cvFreq.L : 0) + modIn * 1000;
            freq = clampVal(freq, 10, nyquistSafe);
            let Q = (sp.q !== undefined ? sp.q : (p.q !== undefined ? p.q : 0.707)) + (node._cvQ ? node._cvQ.L : 0);
            Q = clampVal(Q, 0.05, 30);
            let dbGain = (sp.gain !== undefined ? sp.gain : (p.gain !== undefined ? p.gain : 0)) + (node._cvGain ? node._cvGain.L : 0);
            dbGain = clampVal(dbGain, -36, 36);
            computeBiquadInto(node, filterType, freq, Q, dbGain, sr);
          }
          const b0 = node._b0, b1 = node._b1, b2 = node._b2, a1 = node._a1, a2 = node._a2;
          yL = b0 * xL + b1 * s.x1L + b2 * s.x2L - a1 * s.y1L - a2 * s.y2L;
          s.x2L = s.x1L; s.x1L = xL; s.y2L = s.y1L; s.y1L = yL;
          yR = b0 * xR + b1 * s.x1R + b2 * s.x2R - a1 * s.y1R - a2 * s.y2R;
          s.x2R = s.x1R; s.x1R = xR; s.y2R = s.y1R; s.y1R = yR;
        } else if (t === 'fdn4') {
          let decay = (sp.decay !== undefined ? sp.decay : (p.decay !== undefined ? p.decay : 0.8));
          if (node._cvDecay) decay += node._cvDecay.L;
          decay = clampVal(decay, -1.5, 1.5);

          const inPorts = node._inPorts;
          const p0 = inPorts[0], p1 = inPorts[1], p2 = inPorts[2], p3 = inPorts[3];
          const x0L = p0 ? p0.L : 0, x1L = p1 ? p1.L : 0, x2L = p2 ? p2.L : 0, x3L = p3 ? p3.L : 0;
          const x0R = p0 ? p0.R : 0, x1R = p1 ? p1.R : 0, x2R = p2 ? p2.R : 0, x3R = p3 ? p3.R : 0;
          const outs = s.outs;
          const mk = node._matKind;

          if (mk === 'hadamard4') {
            // Exact normalized 4x4 Walsh-Hadamard butterfly: 0.5 * H4 * decay
            const scale = 0.5 * decay;
            const a0L = x0L + x1L, a1L = x0L - x1L, b0L = x2L + x3L, b1L = x2L - x3L;
            outs[0].L = (a0L + b0L) * scale;
            outs[1].L = (a1L + b1L) * scale;
            outs[2].L = (a0L - b0L) * scale;
            outs[3].L = (a1L - b1L) * scale;

            const a0R = x0R + x1R, a1R = x0R - x1R, b0R = x2R + x3R, b1R = x2R - x3R;
            outs[0].R = (a0R + b0R) * scale;
            outs[1].R = (a1R + b1R) * scale;
            outs[2].R = (a0R - b0R) * scale;
            outs[3].R = (a1R - b1R) * scale;
          } else if (mk === 'identity') {
            outs[0].L = x0L * decay; outs[0].R = x0R * decay;
            outs[1].L = x1L * decay; outs[1].R = x1R * decay;
            outs[2].L = x2L * decay; outs[2].R = x2R * decay;
            outs[3].L = x3L * decay; outs[3].R = x3R * decay;
          } else if (mk === 'zero') {
            outs[0].L = 0; outs[0].R = 0;
            outs[1].L = 0; outs[1].R = 0;
            outs[2].L = 0; outs[2].R = 0;
            outs[3].L = 0; outs[3].R = 0;
          } else if (mk === 'permutation') {
            const perm = node._matPerm;
            for (let m = 0; m < 4; m++) {
              const srcP = inPorts[perm[m]];
              outs[m].L = srcP ? srcP.L * decay : 0;
              outs[m].R = srcP ? srcP.R * decay : 0;
            }
          } else {
            const flat = node._matFlat;
            for (let m = 0; m < 4; m++) {
              const o = m * 4;
              const sumL = (flat[o] * x0L + flat[o + 1] * x1L + flat[o + 2] * x2L + flat[o + 3] * x3L) * decay;
              const sumR = (flat[o] * x0R + flat[o + 1] * x1R + flat[o + 2] * x2R + flat[o + 3] * x3R) * decay;
              outs[m].L = Number.isFinite(sumL) ? sumL : 0;
              outs[m].R = Number.isFinite(sumR) ? sumR : 0;
            }
          }
          yL = outs[0].L;
          yR = outs[0].R;
        } else if (t === 'fdn8') {
          let decay = (sp.decay !== undefined ? sp.decay : (p.decay !== undefined ? p.decay : 0.8));
          if (node._cvDecay) decay += node._cvDecay.L;
          decay = clampVal(decay, -1.5, 1.5);

          const inPorts = node._inPorts;
          const outs = s.outs;
          const mk = node._matKind;

          if (mk === 'householder8') {
            // Exact normalized 8x8 Householder: y_i = decay * (x_i - 0.25 * sum(x))
            let sumL = 0;
            let sumR = 0;
            for (let k = 0; k < 8; k++) {
              const pk = inPorts[k];
              if (pk) { sumL += pk.L; sumR += pk.R; }
            }
            const subL = 0.25 * sumL;
            const subR = 0.25 * sumR;
            for (let m = 0; m < 8; m++) {
              const pm = inPorts[m];
              const vL = pm ? pm.L : 0;
              const vR = pm ? pm.R : 0;
              outs[m].L = (vL - subL) * decay;
              outs[m].R = (vR - subR) * decay;
            }
          } else if (mk === 'identity') {
            for (let m = 0; m < 8; m++) {
              const pm = inPorts[m];
              outs[m].L = pm ? pm.L * decay : 0;
              outs[m].R = pm ? pm.R * decay : 0;
            }
          } else if (mk === 'zero') {
            for (let m = 0; m < 8; m++) { outs[m].L = 0; outs[m].R = 0; }
          } else if (mk === 'permutation') {
            const perm = node._matPerm;
            for (let m = 0; m < 8; m++) {
              const srcP = inPorts[perm[m]];
              outs[m].L = srcP ? srcP.L * decay : 0;
              outs[m].R = srcP ? srcP.R * decay : 0;
            }
          } else {
            const flat = node._matFlat;
            for (let m = 0; m < 8; m++) {
              const off = m * 8;
              let sumL = 0;
              let sumR = 0;
              for (let k = 0; k < 8; k++) {
                const pk = inPorts[k];
                if (pk) {
                  const c = flat[off + k];
                  sumL += c * pk.L;
                  sumR += c * pk.R;
                }
              }
              sumL *= decay;
              sumR *= decay;
              outs[m].L = Number.isFinite(sumL) ? sumL : 0;
              outs[m].R = Number.isFinite(sumR) ? sumR : 0;
            }
          }
          yL = outs[0].L;
          yR = outs[0].R;
        } else if (t === 'knob') {
          const val = (p.value !== undefined ? p.value : 0.5) + (node._cvValue ? node._cvValue.L : 0);
          const min = (p.minVal !== undefined ? p.minVal : 0) + (node._cvMinVal ? node._cvMinVal.L : 0);
          const max = (p.maxVal !== undefined ? p.maxVal : 1) + (node._cvMaxVal ? node._cvMaxVal.L : 0);
          yL = min + val * (max - min);
          yR = yL;
        } else if (t === 'math') {
          const a = node._in1 ? node._in1.L : 0;
          const b = node._in2 ? node._in2.L : 0;
          const c = node._in3 ? node._in3.L : 0;
          const d = node._in4 ? node._in4.L : 0;
          yL = node.compiledAst ? evaluateSafeMathAst(node.compiledAst, a, b, c, d) : 0;
          yR = yL;
        } else if (t === 'pitchShift') {
          let winSamp = node._cachedWinSamp;
          let phaseInc = node._cachedPhaseInc;
          if (node._cvSemitones || node._cvWindowMs) {
            const semi = clampVal(
              (sp.semitones !== undefined ? sp.semitones : (p.semitones !== undefined ? p.semitones : 12)) +
              (node._cvSemitones ? node._cvSemitones.L : 0),
              -36, 36
            );
            const winMs = clampVal(
              (p.windowMs !== undefined ? p.windowMs : 50) + (node._cvWindowMs ? node._cvWindowMs.L : 0),
              2, 200
            );
            const ratio = Math.pow(2, semi / 12.0);
            winSamp = Math.max(4, winMs * srMs);
            phaseInc = (1.0 - ratio) / winSamp;
          }
          let mix = (sp.mix !== undefined ? sp.mix : (p.mix !== undefined ? p.mix : 1.0));
          if (node._cvMix) mix += node._cvMix.L;
          mix = clampVal(mix, 0, 1);

          s.phase += phaseInc;
          s.phase -= Math.floor(s.phase);

          const phase1 = s.phase;
          let phase2 = phase1 + 0.5;
          if (phase2 >= 1.0) phase2 -= 1.0;

          const bufL = s.bufferL;
          const bufR = s.bufferR;
          const len = bufL.length;
          const maxD = len - 1;
          const ptr = s.ptr;

          // Strictly causal minDelay = 1.0 sample + fractional linear interpolation
          // (read before writing current sample at ptr so pitchShift has >= 1 sample intrinsic delay at mix=1)
          let d1 = 1.0 + phase1 * winSamp;
          let d2 = 1.0 + phase2 * winSamp;
          if (d1 > maxD) {
            this.recordBufferLimitHit(node.id, t, 'windowMs', d1, len);
            d1 = maxD;
          }
          if (d2 > maxD) {
            this.recordBufferLimitHit(node.id, t, 'windowMs', d2, len);
            d2 = maxD;
          }

          const s1L = readDelayLinearRaw(bufL, len, ptr, d1);
          const s2L = readDelayLinearRaw(bufL, len, ptr, d2);
          const s1R = readDelayLinearRaw(bufR, len, ptr, d1);
          const s2R = readDelayLinearRaw(bufR, len, ptr, d2);

          // Complementary triangular crossfade (fade1 + fade2 === 1.0 strictly, unity-bounded energy)
          const fade1 = 1.0 - Math.abs(phase1 * 2.0 - 1.0);
          const fade2 = 1.0 - Math.abs(phase2 * 2.0 - 1.0);

          const wetL = s1L * fade1 + s2L * fade2;
          const wetR = s1R * fade1 + s2R * fade2;

          yL = xL * (1.0 - mix) + wetL * mix;
          yR = xR * (1.0 - mix) + wetR * mix;

          bufL[ptr] = xL;
          bufR[ptr] = xR;
          s.ptr = ptr + 1 >= len ? 0 : ptr + 1;
        } else if (t === 'lpf') {
          let alpha = node._cachedAlpha;
          if (node._isFilterDynamic) {
            const modIn = node._modPort ? node._modPort.L : 0;
            const cutoff = clampVal(
              (sp.cutoff !== undefined ? sp.cutoff : (p.cutoff !== undefined ? p.cutoff : 5000)) +
              (node._cvCutoff ? node._cvCutoff.L : 0) + modIn * 1000,
              10, nyquistSafe
            );
            const rc = 1.0 / (6.283185307179586 * cutoff);
            alpha = invSr / (rc + invSr);
          }
          yL = s.z1L + alpha * (xL - s.z1L);
          yR = s.z1R + alpha * (xR - s.z1R);
          s.z1L = yL;
          s.z1R = yR;
        } else if (t === 'hpf') {
          let alpha = node._cachedAlpha;
          if (node._isFilterDynamic) {
            const modIn = node._modPort ? node._modPort.L : 0;
            const cutoff = clampVal(
              (sp.cutoff !== undefined ? sp.cutoff : (p.cutoff !== undefined ? p.cutoff : 100)) +
              (node._cvCutoff ? node._cvCutoff.L : 0) + modIn * 1000,
              10, nyquistSafe
            );
            const rc = 1.0 / (6.283185307179586 * cutoff);
            alpha = rc / (rc + invSr);
          }
          yL = alpha * (s.z1L + xL - s.lastXL);
          yR = alpha * (s.z1R + xR - s.lastXR);
          s.z1L = yL;
          s.z1R = yR;
          s.lastXL = xL;
          s.lastXR = xR;
        } else if (t === 'damping') {
          const ftype = node._cachedFilterType;
          let alpha = node._cachedAlpha;
          if (node._isFilterDynamic) {
            const modIn = node._modPort ? node._modPort.L : 0;
            const cutoff = clampVal(
              (sp.cutoff !== undefined ? sp.cutoff : (p.cutoff !== undefined ? p.cutoff : 5000)) +
              (node._cvCutoff ? node._cvCutoff.L : 0) + modIn * 1000,
              10, nyquistSafe
            );
            const rc = 1.0 / (6.283185307179586 * cutoff);
            alpha = ftype === 0 ? invSr / (rc + invSr) : rc / (rc + invSr);
          }
          if (ftype === 0) {
            yL = s.z1L + alpha * (xL - s.z1L);
            yR = s.z1R + alpha * (xR - s.z1R);
            s.z1L = yL;
            s.z1R = yR;
          } else {
            yL = alpha * (s.z1L + xL - s.lastXL);
            yR = alpha * (s.z1R + xR - s.lastXR);
            s.z1L = yL;
            s.z1R = yR;
            s.lastXL = xL;
            s.lastXR = xR;
          }
        } else if (t === 'multitap') {
          const t1 = (p.t1 !== undefined ? p.t1 : 10) + (node._cvT1 ? node._cvT1.L : 0);
          const g1 = (p.g1 !== undefined ? p.g1 : 0.5) + (node._cvG1 ? node._cvG1.L : 0);
          const t2 = (p.t2 !== undefined ? p.t2 : 25) + (node._cvT2 ? node._cvT2.L : 0);
          const g2 = (p.g2 !== undefined ? p.g2 : 0.3) + (node._cvG2 ? node._cvG2.L : 0);
          const t3 = (p.t3 !== undefined ? p.t3 : 45) + (node._cvT3 ? node._cvT3.L : 0);
          const g3 = (p.g3 !== undefined ? p.g3 : 0.15) + (node._cvG3 ? node._cvG3.L : 0);
          const t4 = (p.t4 !== undefined ? p.t4 : 70) + (node._cvT4 ? node._cvT4.L : 0);
          const g4 = (p.g4 !== undefined ? p.g4 : 0.05) + (node._cvG4 ? node._cvG4.L : 0);

          const bufL = s.bufferL;
          const bufR = s.bufferR;
          const len = bufL.length;
          const maxD = len - 1;
          const ptr = s.ptr;

          bufL[ptr] = xL;
          bufR[ptr] = xR;

          let accL = 0;
          let accR = 0;
          if (g1 !== 0) {
            const rawD1 = t1 * srMs;
            if (rawD1 > maxD) this.recordBufferLimitHit(node.id, t, 't1', rawD1, len);
            const d1 = clampVal(rawD1, 0, maxD);
            accL += readDelayLinearRaw(bufL, len, ptr, d1) * g1;
            accR += readDelayLinearRaw(bufR, len, ptr, d1) * g1;
          }
          if (g2 !== 0) {
            const rawD2 = t2 * srMs;
            if (rawD2 > maxD) this.recordBufferLimitHit(node.id, t, 't2', rawD2, len);
            const d2 = clampVal(rawD2, 0, maxD);
            accL += readDelayLinearRaw(bufL, len, ptr, d2) * g2;
            accR += readDelayLinearRaw(bufR, len, ptr, d2) * g2;
          }
          if (g3 !== 0) {
            const rawD3 = t3 * srMs;
            if (rawD3 > maxD) this.recordBufferLimitHit(node.id, t, 't3', rawD3, len);
            const d3 = clampVal(rawD3, 0, maxD);
            accL += readDelayLinearRaw(bufL, len, ptr, d3) * g3;
            accR += readDelayLinearRaw(bufR, len, ptr, d3) * g3;
          }
          if (g4 !== 0) {
            const rawD4 = t4 * srMs;
            if (rawD4 > maxD) this.recordBufferLimitHit(node.id, t, 't4', rawD4, len);
            const d4 = clampVal(rawD4, 0, maxD);
            accL += readDelayLinearRaw(bufL, len, ptr, d4) * g4;
            accR += readDelayLinearRaw(bufR, len, ptr, d4) * g4;
          }
          yL = accL;
          yR = accR;
          s.ptr = ptr + 1 >= len ? 0 : ptr + 1;
        } else if (t === 'clamp') {
          const modIn = node._modPort ? node._modPort.L : 0;
          const mode = p.mode !== undefined ? p.mode : 1;
          let drive = (sp.drive !== undefined ? sp.drive : (p.drive !== undefined ? p.drive : 1.0)) +
            (node._cvDrive ? node._cvDrive.L : 0) + modIn * 5;
          drive = clampVal(drive, 0, 50);
          let threshold = (sp.threshold !== undefined ? sp.threshold : (p.threshold !== undefined ? p.threshold : 1.0)) +
            (node._cvThreshold ? node._cvThreshold.L : 0);
          threshold = clampVal(threshold, 1e-4, 10.0);

          const drivenL = xL * drive;
          const drivenR = xR * drive;
          if (mode === 0) {
            yL = drivenL < -threshold ? -threshold : drivenL > threshold ? threshold : drivenL;
            yR = drivenR < -threshold ? -threshold : drivenR > threshold ? threshold : drivenR;
          } else if (mode === 1) {
            const invT = 1.0 / threshold;
            yL = Math.tanh(drivenL * invT) * threshold;
            yR = Math.tanh(drivenR * invT) * threshold;
          } else if (mode === 2) {
            // Stereo-linked 4:1 feed-forward compressor (fixes M1.1 gain reduction sign/magnitude)
            const absSig = Math.max(Math.abs(drivenL), Math.abs(drivenR));
            const coeff = absSig > s.env ? node._cachedCompAtt : node._cachedCompRel;
            s.env += coeff * (absSig - s.env);
            let gain = 1.0;
            if (s.env > threshold) {
              const ratio = 4.0;
              const dbEnv = 20.0 * Math.log10(s.env);
              const dbThresh = 20.0 * Math.log10(threshold);
              const targetDb = dbThresh + (dbEnv - dbThresh) / ratio;
              const gainReductionDb = targetDb - dbEnv; // strictly <= 0 dB
              gain = Math.pow(10.0, gainReductionDb * 0.05);
            }
            yL = drivenL * gain;
            yR = drivenR * gain;
          } else {
            yL = drivenL;
            yR = drivenR;
          }
        } else if (t === 'envelope') {
          let att = node._cachedAtt;
          let rel = node._cachedRel;
          if (node._cvAttack || node._cvRelease) {
            const attMs = clampVal((p.attack !== undefined ? p.attack : 10) + (node._cvAttack ? node._cvAttack.L : 0), 0.1, 5000);
            const relMs = clampVal((p.release !== undefined ? p.release : 100) + (node._cvRelease ? node._cvRelease.L : 0), 0.1, 10000);
            att = Math.exp(-1.0 / (attMs * srMs));
            rel = Math.exp(-1.0 / (relMs * srMs));
          }
          const envIn = Math.abs((xL + xR) * 0.5);
          s.env = envIn > s.env ? att * s.env + (1.0 - att) * envIn : rel * s.env + (1.0 - rel) * envIn;
          yL = s.env;
          yR = s.env;
        } else if (t === 'stereoWidth') {
          let width = (sp.width !== undefined ? sp.width : (p.width !== undefined ? p.width : 1.0));
          if (node._cvWidth) width += node._cvWidth.L;
          width = clampVal(width, 0, 4);
          const mid = (xL + xR) * 0.5;
          const side = (xL - xR) * 0.5 * width;
          yL = mid + side;
          yR = mid - side;
        } else if (t === 'panner') {
          const modIn = node._modPort ? node._modPort.L : 0;
          let pan = (sp.pan !== undefined ? sp.pan : (p.pan !== undefined ? p.pan : 0)) +
            (node._cvPan ? node._cvPan.L : 0) + modIn;
          pan = clampVal(pan, -1, 1);
          const angle = (pan + 1.0) * 0.7853981633974483; // pi/4
          const inputMono = (xL + xR) * 0.5 * 1.4142135623730951;
          yL = inputMono * Math.cos(angle);
          yR = inputMono * Math.sin(angle);
        } else if (t === 'chorus') {
          let rate = (p.rate !== undefined ? p.rate : 1.5) + (node._cvRate ? node._cvRate.L : 0);
          rate = clampVal(rate, 0, 40);
          let depthMs = (sp.depth !== undefined ? sp.depth : (p.depth !== undefined ? p.depth : 3.0)) + (node._cvDepth ? node._cvDepth.L : 0);
          depthMs = clampVal(depthMs, 0, 19.5);
          let mix = (sp.mix !== undefined ? sp.mix : (p.mix !== undefined ? p.mix : 0.5)) + (node._cvMix ? node._cvMix.L : 0);
          mix = clampVal(mix, 0, 1);

          s.phase1 += rate * invSr; s.phase1 -= Math.floor(s.phase1);
          s.phase2 += (rate * 1.1) * invSr; s.phase2 -= Math.floor(s.phase2);
          s.phase3 += (rate * 0.9) * invSr; s.phase3 -= Math.floor(s.phase3);

          const lfo1 = Math.sin(s.phase1 * 6.283185307179586);
          const lfo2 = Math.sin(s.phase2 * 6.283185307179586);
          const lfo3 = Math.sin(s.phase3 * 6.283185307179586);

          const baseDelaySamples = 20.0 * srMs;
          const depthSamples = depthMs * srMs;
          const bufL = s.bufferL;
          const bufR = s.bufferR;
          const len = bufL.length;
          const ptr = s.ptr;

          bufL[ptr] = xL;
          bufR[ptr] = xR;

          const dL1 = baseDelaySamples + lfo1 * depthSamples;
          const dR1 = baseDelaySamples + lfo2 * depthSamples;
          const dL2 = baseDelaySamples + lfo3 * depthSamples;
          const dR2 = baseDelaySamples + lfo1 * depthSamples;
          const maxChorusD = len - 1;
          if (dL1 > maxChorusD || dR1 > maxChorusD || dL2 > maxChorusD || dR2 > maxChorusD) {
            this.recordBufferLimitHit(node.id, t, 'depth', Math.max(dL1, dR1, dL2, dR2), len);
          }

          let wetL;
          let wetR;
          if (useLinear) {
            wetL = (readDelayLinearRaw(bufL, len, ptr, clampVal(dL1, 1, len - 1)) +
              readDelayLinearRaw(bufL, len, ptr, clampVal(dL2, 1, len - 1))) * 0.5;
            wetR = (readDelayLinearRaw(bufR, len, ptr, clampVal(dR1, 1, len - 1)) +
              readDelayLinearRaw(bufR, len, ptr, clampVal(dR2, 1, len - 1))) * 0.5;
          } else {
            wetL = (readDelayCubicSafeRaw(bufL, len, ptr, dL1, true) +
              readDelayCubicSafeRaw(bufL, len, ptr, dL2, true)) * 0.5;
            wetR = (readDelayCubicSafeRaw(bufR, len, ptr, dR1, true) +
              readDelayCubicSafeRaw(bufR, len, ptr, dR2, true)) * 0.5;
          }

          yL = xL * (1.0 - mix) + wetL * mix;
          yR = xR * (1.0 - mix) + wetR * mix;
          s.ptr = ptr + 1 >= len ? 0 : ptr + 1;
        } else if (t === 'tremolo') {
          let rate = (p.rate !== undefined ? p.rate : 4.0) + (node._cvRate ? node._cvRate.L : 0);
          rate = clampVal(rate, 0, 100);
          let depth = (sp.depth !== undefined ? sp.depth : (p.depth !== undefined ? p.depth : 0.8)) + (node._cvDepth ? node._cvDepth.L : 0);
          depth = clampVal(depth, 0, 1);
          const phaseOffset = (p.stereoPhase !== undefined ? p.stereoPhase : 0) + (node._cvStereoPhase ? node._cvStereoPhase.L : 0);

          s.phase += rate * invSr;
          s.phase -= Math.floor(s.phase);

          const lfoL = (Math.sin(s.phase * 6.283185307179586) + 1.0) * 0.5;
          let phaseR = s.phase + phaseOffset / 360.0;
          phaseR -= Math.floor(phaseR);
          const lfoR = (Math.sin(phaseR * 6.283185307179586) + 1.0) * 0.5;

          yL = xL * (1.0 - depth * (1.0 - lfoL));
          yR = xR * (1.0 - depth * (1.0 - lfoR));
        } else if (t === 'phaser') {
          let rate = (p.rate !== undefined ? p.rate : 0.5) + (node._cvRate ? node._cvRate.L : 0);
          rate = clampVal(rate, 0, 40);
          let depth = (sp.depth !== undefined ? sp.depth : (p.depth !== undefined ? p.depth : 0.8)) + (node._cvDepth ? node._cvDepth.L : 0);
          depth = clampVal(depth, 0, 1);
          let fb = (sp.feedback !== undefined ? sp.feedback : (p.feedback !== undefined ? p.feedback : 0.4)) + (node._cvFeedback ? node._cvFeedback.L : 0);
          fb = clampVal(fb, -0.98, 0.98);
          let mix = (sp.mix !== undefined ? sp.mix : (p.mix !== undefined ? p.mix : 0.5)) + (node._cvMix ? node._cvMix.L : 0);
          mix = clampVal(mix, 0, 1);

          s.phase += rate * invSr;
          s.phase -= Math.floor(s.phase);
          const lfo = (Math.sin(s.phase * 6.283185307179586) + 1.0) * 0.5;

          let currentFreq = 400.0 * Math.pow(10.0, lfo * depth);
          currentFreq = clampVal(currentFreq, 20, nyquistSafe);
          const tanHalf = Math.tan((Math.PI * currentFreq) * invSr);
          const a1 = (tanHalf - 1.0) / (tanHalf + 1.0);

          const zL = s.z1L;
          let valL = xL + zL[7] * fb;
          for (let st = 0; st < 4; st++) {
            const v = valL - a1 * zL[st];
            const o = a1 * v + zL[st];
            zL[st] = v;
            valL = o;
          }
          zL[7] = valL;

          const zR = s.z1R;
          let valR = xR + zR[7] * fb;
          for (let st = 0; st < 4; st++) {
            const v = valR - a1 * zR[st];
            const o = a1 * v + zR[st];
            zR[st] = v;
            valR = o;
          }
          zR[7] = valR;

          yL = xL * (1.0 - mix) + valL * mix;
          yR = xR * (1.0 - mix) + valR * mix;
        } else if (t === 'mixer') {
          let mG = (sp.masterGain !== undefined ? sp.masterGain : (p.masterGain !== undefined ? p.masterGain : 1.0));
          if (node._cvMasterGain) mG += node._cvMasterGain.L;
          mG = clampVal(mG, -4, 4);

          let sumL = 0;
          let sumR = 0;
          const p1 = node._in1;
          if (p1) {
            let g1 = (sp.gain1 !== undefined ? sp.gain1 : (p.gain1 !== undefined ? p.gain1 : 1.0));
            if (node._cvGain1) g1 += node._cvGain1.L;
            g1 = clampVal(g1, -4, 4);
            sumL += p1.L * g1;
            sumR += p1.R * g1;
          }
          const p2 = node._in2;
          if (p2) {
            let g2 = (sp.gain2 !== undefined ? sp.gain2 : (p.gain2 !== undefined ? p.gain2 : 1.0));
            if (node._cvGain2) g2 += node._cvGain2.L;
            g2 = clampVal(g2, -4, 4);
            sumL += p2.L * g2;
            sumR += p2.R * g2;
          }
          const p3 = node._in3;
          if (p3) {
            let g3 = (sp.gain3 !== undefined ? sp.gain3 : (p.gain3 !== undefined ? p.gain3 : 1.0));
            if (node._cvGain3) g3 += node._cvGain3.L;
            g3 = clampVal(g3, -4, 4);
            sumL += p3.L * g3;
            sumR += p3.R * g3;
          }
          const p4 = node._in4;
          if (p4) {
            let g4 = (sp.gain4 !== undefined ? sp.gain4 : (p.gain4 !== undefined ? p.gain4 : 1.0));
            if (node._cvGain4) g4 += node._cvGain4.L;
            g4 = clampVal(g4, -4, 4);
            sumL += p4.L * g4;
            sumR += p4.R * g4;
          }
          yL = sumL * mG;
          yR = sumR * mG;
        } else if (t === 'oscilloscope' || t === 'spectrum') {
          yL = xL;
          yR = xR;
          s.vizBuffer[s.vizPtr] = (xL + xR) * 0.5;
          s.vizPtr++;
          if (s.vizPtr >= s.vizBuffer.length) {
            s.vizPtr = 0;
            const now = this.getCurrentTime ? this.getCurrentTime() : this.sampleCounter * invSr;
            if (this.onMessage && now - s.lastPostTime > 0.03333333333333333) {
              this.onMessage({ type: 'VIZ_DATA', id: node.id, buffer: s.vizBuffer.slice(0) });
              s.lastPostTime = now;
            }
          }
        } else if (t === 'latency') {
          yL = xL;
          yR = xR;
          if (s.pingTriggered) {
            yL = 1.0;
            yR = 1.0;
            s.pingTriggered = false;
          } else if (s.pingActive) {
            s.pingTimer++;
            if (s.pingTimer > 0 && Math.max(Math.abs(xL), Math.abs(xR)) > 0.01) {
              const ms = (s.pingTimer * invSr) * 1000;
              if (this.onMessage) {
                this.onMessage({ type: 'LATENCY_RESULT', id: node.id, latencyMs: ms });
              }
              s.pingActive = false;
            } else if (s.pingTimer > sr * 5) {
              if (this.onMessage) {
                this.onMessage({ type: 'LATENCY_RESULT', id: node.id, latencyMs: -1 });
              }
              s.pingActive = false;
            }
          }
        } else if (t === 'audioOut') {
          let gain = (sp.gain !== undefined ? sp.gain : (p.gain !== undefined ? p.gain : 1.0));
          if (node._cvGain) gain += node._cvGain.L;
          gain = clampVal(gain, 0, 4);
          const limiter = p.limiter !== undefined ? p.limiter : 1;
          yL = xL * gain;
          yR = xR * gain;
          if (limiter === 1) {
            yL = Math.tanh(yL);
            yR = Math.tanh(yR);
          }
        }

        // Numerical safety guard: NaN / Infinity / Float32 overflow protection + localized recovery
        const absL = Math.abs(yL);
        const absR = Math.abs(yR);
        let corrupted = !Number.isFinite(yL) || !Number.isFinite(yR) || absL > OVERFLOW_LIMIT || absR > OVERFLOW_LIMIT;

        // Also check multi-output FDN slots for non-finite or overflow
        if (!corrupted && s.outs) {
          const outs = s.outs;
          for (let m = 0; m < outs.length; m++) {
            const oL = outs[m].L;
            const oR = outs[m].R;
            if (!Number.isFinite(oL) || !Number.isFinite(oR) || Math.abs(oL) > OVERFLOW_LIMIT || Math.abs(oR) > OVERFLOW_LIMIT) {
              corrupted = true;
              break;
            }
          }
        }

        if (corrupted) {
          const code = !Number.isFinite(yL) || !Number.isFinite(yR) ? 'NON_FINITE_OUTPUT' : 'NUMERICAL_OVERFLOW';
          if (node._telemetry) node._telemetry.nonFiniteCount++;
          this.recordFault(code, 'Node exceeded numerical safety bounds; internal state recovered to 0.', node.id);
          this.recoverCorruptedState(node, s);
          yL = 0;
          yR = 0;
        }

        if (t !== 'audioFile' || (this.audioFiles[node.id] && this.audioFiles[node.id].playing)) {
          s.outL = yL;
          s.outR = yR;
        } else {
          s.outL = 0;
          s.outR = 0;
        }

        // Optional diagnostic/offline internal energy telemetry (zero overhead in 'normal' mode)
        if (telemetryEnabled && node._telemetry) {
          const tel = node._telemetry;
          let mag = Math.max(Math.abs(s.outL), Math.abs(s.outR));
          let eSq = 0.5 * (s.outL * s.outL + s.outR * s.outR);
          if (s.outs) {
            const outs = s.outs;
            let sumO = 0;
            for (let m = 0; m < outs.length; m++) {
              const oL = outs[m].L;
              const oR = outs[m].R;
              const am = Math.max(Math.abs(oL), Math.abs(oR));
              if (am > mag) mag = am;
              sumO += 0.5 * (oL * oL + oR * oR);
            }
            eSq = sumO / outs.length;
          }
          if (mag > tel.peak) tel.peak = mag;
          if (mag > 10.0) tel.excessiveAmplitudeCount++;
          tel.sumSq += eSq;
          tel.sampleCount++;
          tel.windowAccum += eSq;
          tel.windowSamples++;
          if (tel.windowSamples >= teleWinSize) {
            tel.prevWindowEnergy = tel.lastWindowEnergy;
            tel.lastWindowEnergy = tel.windowAccum;
            tel.windowEnergies.push(tel.windowAccum);
            tel.windowAccum = 0;
            tel.windowSamples = 0;
          }
        }
      }

      let outSampleL = 0;
      let outSampleR = 0;
      if (audioOutState) {
        outSampleL = audioOutState.outL;
        outSampleR = audioOutState.outR;
      }
      if (!Number.isFinite(outSampleL)) {
        this.recordFault('NON_FINITE_FINAL_OUTPUT', 'Non-finite left output clamped to 0.');
        outSampleL = 0;
      }
      if (!Number.isFinite(outSampleR)) {
        this.recordFault('NON_FINITE_FINAL_OUTPUT', 'Non-finite right output clamped to 0.');
        outSampleR = 0;
      }

      const absOutL = outSampleL < 0 ? -outSampleL : outSampleL;
      const absOutR = outSampleR < 0 ? -outSampleR : outSampleR;
      if (absOutL > this.peakL) this.peakL = absOutL;
      if (absOutR > this.peakR) this.peakR = absOutR;

      if (outL) outL[i] = outSampleL;
      if (outR) outR[i] = outSampleR;
    }

    if (this.onMessage) {
      const now = this.getCurrentTime ? this.getCurrentTime() : this.sampleCounter * invSr;
      if (now - this.lastPeakPostTime >= 0.03333333333333333) {
        this.onMessage({ type: 'PEAK_DATA', peakL: this.peakL, peakR: this.peakR });
        this.peakL = 0;
        this.peakR = 0;
        this.lastPeakPostTime = now;
      }
      if (this.bufferLimitDirty && (this.lastBufferLimitPostTime < 0 || now - this.lastBufferLimitPostTime >= 0.25)) {
        this.onMessage({
          type: 'BUFFER_LIMIT_HIT',
          events: this.getBufferLimitDiagnostics(),
        });
        this.bufferLimitDirty = false;
        this.lastBufferLimitPostTime = now;
      }
    }
  };

  return {
    compileSafeMathExpression,
    evaluateSafeMathAst,
    ReverbDspKernel,
    RUNTIME_POLICY_CONSTANTS,
    computeBufferRequirement,
    classifyMatrixFastPath,
    readDelayLinearRaw,
    readDelayCubicSafeRaw,
  };
}
