/**
 * Candles Unified DSP Runtime Kernel — M1.1
 *
 * Self-contained pure JS factory module with zero external imports or closures.
 * Executed directly by:
 *   1. Node.js headless DSP test harness
 *   2. Browser AudioWorkletProcessor (via AudioEngine / workletCode.ts)
 *   3. OfflineAudioContext IR analysis
 *
 * Guarantees identical numeric execution across all environments.
 */

export function createDspKernelModule() {
  const MAX_EXPR_LENGTH = 512;
  const MAX_AST_NODES = 128;
  const MAX_AST_DEPTH = 32;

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

  const TWO_SEC_BUFFER_TYPES = {
    delay: true,
    modDelay: true,
    allpass: true,
    comb: true,
    pitchShift: true,
    multitap: true,
  };

  function getRequiredBufferCapacity(nodeType, sampleRate) {
    if (TWO_SEC_BUFFER_TYPES[nodeType]) return Math.max(16, Math.ceil(sampleRate * 2));
    if (nodeType === 'chorus') return Math.max(16, Math.ceil(sampleRate));
    return 0;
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

  function extractNodeParams(node) {
    // Supports normalized DspNode.parameters ({ kind, value }) as well as raw scalar fallback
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
    if (
      node.type === 'delay' ||
      node.type === 'modDelay' ||
      node.type === 'allpass' ||
      node.type === 'comb' ||
      node.type === 'lpf' ||
      node.type === 'hpf' ||
      node.type === 'damping' ||
      node.type === 'biquad' ||
      node.type === 'clamp' ||
      node.type === 'panner' ||
      node.type === 'mixer' ||
      node.type === 'fdn4' ||
      node.type === 'fdn8' ||
      node.type === 'math'
    ) {
      return 'in-1';
    }
    return 'in';
  }

  function ReverbDspKernel(options) {
    const opts = options || {};
    this.sampleRate = opts.sampleRate || 48000;
    this.onMessage = typeof opts.onMessage === 'function' ? opts.onMessage : null;
    this.getCurrentTime = typeof opts.getCurrentTime === 'function' ? opts.getCurrentTime : null;

    this.nodes = [];
    this.edges = [];
    this.compiledEdges = [];
    this.nodeInputBuffers = {};
    this.allInputPorts = [];
    this.state = {};
    this.audioFiles = {};
    this.audioInNode = null;
    this.audioOutNode = null;

    this.peakL = 0;
    this.peakR = 0;
    this.lastPeakPostTime = 0;
    this.sampleCounter = 0;
    this.generation = 0;

    this.faults = [];
    this.maxStoredFaults = 64;

    this.lifecycleStats = {
      created: 0,
      reused: 0,
      reinitialized: 0,
      destroyed: 0,
      audioFilesCleaned: 0,
      paramUpdates: 0,
      graphRebuilds: 0,
    };
  }

  ReverbDspKernel.prototype.recordFault = function (code, message, nodeId) {
    if (this.faults.length < this.maxStoredFaults) {
      this.faults.push({
        code,
        message,
        nodeId,
        sampleIndex: this.sampleCounter,
      });
    }
    if (this.onMessage) {
      this.onMessage({
        type: 'RUNTIME_FAULT',
        code,
        message,
        nodeId,
        sampleIndex: this.sampleCounter,
      });
    }
  };

  ReverbDspKernel.prototype.createNodeState = function (node) {
    const sr = this.sampleRate;
    const bufferCapacity = getRequiredBufferCapacity(node.type, sr);
    const outputCount = getRequiredOutputCount(node.type);

    const s = {
      nodeId: node.id,
      nodeType: node.type,
      sampleRate: sr,
      bufferCapacity,
      outputCount,
      outL: 0,
      outR: 0,
    };

    if (TWO_SEC_BUFFER_TYPES[node.type]) {
      s.bufferL = new Float32Array(bufferCapacity);
      s.bufferR = new Float32Array(bufferCapacity);
      s.ptr = 0;
      s.lastOutL = 0;
      s.lastOutR = 0;
      if (node.type === 'pitchShift') {
        s.phase = 0;
      }
    } else if (node.type === 'lpf' || node.type === 'hpf' || node.type === 'biquad' || node.type === 'damping') {
      s.z1L = 0;
      s.z1R = 0;
      s.lastXL = 0;
      s.lastXR = 0;
      if (node.type === 'biquad') {
        s.x1L = 0;
        s.x2L = 0;
        s.y1L = 0;
        s.y2L = 0;
        s.x1R = 0;
        s.x2R = 0;
        s.y1R = 0;
        s.y2R = 0;
      }
    } else if (node.type === 'oscilloscope' || node.type === 'spectrum') {
      s.vizBuffer = new Float32Array(1024);
      s.vizPtr = 0;
      s.lastPostTime = 0;
    } else if (node.type === 'lfo' || node.type === 'tremolo') {
      s.phase = 0;
    } else if (node.type === 'clamp' || node.type === 'envelope') {
      s.env = 0;
    } else if (node.type === 'fdn4' || node.type === 'fdn8') {
      s.outs = [];
      for (let m = 0; m < outputCount; m++) {
        s.outs.push({ L: 0, R: 0 });
      }
    } else if (node.type === 'chorus') {
      s.phase1 = 0;
      s.phase2 = Math.PI / 2;
      s.phase3 = Math.PI;
      s.bufferL = new Float32Array(bufferCapacity);
      s.bufferR = new Float32Array(bufferCapacity);
      s.ptr = 0;
    } else if (node.type === 'phaser') {
      s.phase = 0;
      s.z1L = [0, 0, 0, 0, 0, 0, 0, 0];
      s.z1R = [0, 0, 0, 0, 0, 0, 0, 0];
    } else if (node.type === 'latency') {
      s.pingTriggered = false;
      s.pingActive = false;
      s.pingTimer = 0;
    }

    return s;
  };

  ReverbDspKernel.prototype.isStateCompatible = function (existing, node) {
    if (!existing) return false;
    const reqBuf = getRequiredBufferCapacity(node.type, this.sampleRate);
    const reqOut = getRequiredOutputCount(node.type);
    return (
      existing.nodeId === node.id &&
      existing.nodeType === node.type &&
      existing.sampleRate === this.sampleRate &&
      existing.bufferCapacity === reqBuf &&
      existing.outputCount === reqOut
    );
  };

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
          if (!Array.isArray(rawMat[r]) || rawMat[r].length !== size) {
            valid = false;
            break;
          }
          for (let c = 0; c < size; c++) {
            if (typeof rawMat[r][c] !== 'number' || !Number.isFinite(rawMat[r][c])) {
              valid = false;
              break;
            }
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
    }
  };

  ReverbDspKernel.prototype.setGraph = function (graph, sampleRate, options) {
    const opts = options || {};
    const resetState = Boolean(opts.resetState);
    if (typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0) {
      this.sampleRate = sampleRate;
    }

    this.generation++;
    this.lifecycleStats.graphRebuilds++;

    const rawNodes = Array.isArray(graph && graph.nodes) ? graph.nodes : [];
    const rawEdges = Array.isArray(graph && graph.edges) ? graph.edges : [];

    // 1. Reconcile node states (Create / Reuse / Reinitialize)
    const activeIds = {};
    const rtNodes = [];

    for (let i = 0; i < rawNodes.length; i++) {
      const n = rawNodes[i];
      if (!n || typeof n.id !== 'string') continue;
      activeIds[n.id] = true;

      const rtNode = {
        id: n.id,
        type: n.type,
        bypassed: Boolean(n.bypassed),
        inputs: Array.isArray(n.inputs) ? n.inputs : [],
        outputs: Array.isArray(n.outputs) ? n.outputs : [],
        params: extractNodeParams(n),
        primaryInputKey: getPrimaryInputPortKey(n),
        compiledAst: null,
        exprError: null,
        safeMatrix: null,
      };
      this.compileNodeRuntimeFields(rtNode);
      rtNodes.push(rtNode);

      const existing = this.state[n.id];
      if (!existing) {
        this.state[n.id] = this.createNodeState(rtNode);
        this.lifecycleStats.created++;
      } else if (!resetState && this.isStateCompatible(existing, rtNode)) {
        this.lifecycleStats.reused++;
      } else {
        this.state[n.id] = this.createNodeState(rtNode);
        this.lifecycleStats.reinitialized++;
      }
    }

    // 2. Destroy orphan node states & orphan audio files
    const existingStateIds = Object.keys(this.state);
    for (let i = 0; i < existingStateIds.length; i++) {
      const sid = existingStateIds[i];
      if (!activeIds[sid]) {
        delete this.state[sid];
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

    // 3. Pre-allocate per-port input accumulator scratch objects (zero per-sample allocations!)
    this.nodeInputBuffers = {};
    this.allInputPorts = [];

    for (let i = 0; i < rtNodes.length; i++) {
      const n = rtNodes[i];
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
      // Always ensure primary input exists
      registerPort(n.primaryInputKey);
      if (n.type === 'audioIn') registerPort('in');

      this.nodeInputBuffers[n.id] = portMap;
    }

    // 4. Pre-compile edges to direct state/port object references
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
        if (parsed >= 0 && parsed < srcState.outs.length) {
          sourceOutIndex = parsed;
        }
      }

      const tp = e.targetPortId || 'in';
      if (!tgtPortMap[tp]) {
        const buf = { L: 0, R: 0 };
        tgtPortMap[tp] = buf;
        this.allInputPorts.push(buf);
      }

      const routing = e.routing || { source: 'both', target: 'both' };
      compiledEdges.push({
        sourceState: srcState,
        sourceOutIndex,
        sourceChannel: routing.source || 'both',
        targetPort: tgtPortMap[tp],
        targetChannel: routing.target || 'both',
      });
    }
    this.compiledEdges = compiledEdges;
  };

  /**
   * Lightweight parameter-only update: preserves ALL internal DSP states and topology.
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
      rtNode.params = extractNodeParams(upd);
      this.compileNodeRuntimeFields(rtNode);
    }
  };

  ReverbDspKernel.prototype.resetAllStates = function () {
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      this.state[n.id] = this.createNodeState(n);
      this.lifecycleStats.reinitialized++;
    }
    // Re-bind compiled edge sourceState pointers to fresh states!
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
      compiledEdges.push({
        sourceState: srcState,
        sourceOutIndex,
        sourceChannel: routing.source || 'both',
        targetPort: tgtPortMap[tp],
        targetChannel: routing.target || 'both',
      });
    }
    this.compiledEdges = compiledEdges;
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

  ReverbDspKernel.prototype.readCubic = function (buffer, readPtr) {
    const len = buffer.length;
    if (len === 0 || !Number.isFinite(readPtr)) return 0;
    let p = readPtr % len;
    if (p < 0) p += len;

    const idx = Math.floor(p);
    const frac = p - idx;
    const i0 = (idx - 1 + len) % len;
    const i1 = idx % len;
    const i2 = (idx + 1) % len;
    const i3 = (idx + 2) % len;

    const y0 = buffer[i0];
    const y1 = buffer[i1];
    const y2 = buffer[i2];
    const y3 = buffer[i3];

    const a = -y0 * 0.5 + 1.5 * y1 - 1.5 * y2 + y3 * 0.5;
    const b = y0 - 2.5 * y1 + 2.0 * y2 - y3 * 0.5;
    const c = -y0 * 0.5 + y2 * 0.5;
    const d = y1;

    return ((a * frac + b) * frac + c) * frac + d;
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
  };

  ReverbDspKernel.prototype.getMemoryStats = function () {
    let bufferBytes = 0;
    let audioFileBytes = 0;
    let activeStates = 0;
    const stateKeys = Object.keys(this.state);
    for (let i = 0; i < stateKeys.length; i++) {
      activeStates++;
      const s = this.state[stateKeys[i]];
      if (s.bufferL && s.bufferL.byteLength) bufferBytes += s.bufferL.byteLength;
      if (s.bufferR && s.bufferR.byteLength) bufferBytes += s.bufferR.byteLength;
      if (s.vizBuffer && s.vizBuffer.byteLength) bufferBytes += s.vizBuffer.byteLength;
    }
    const fileKeys = Object.keys(this.audioFiles);
    for (let i = 0; i < fileKeys.length; i++) {
      const f = this.audioFiles[fileKeys[i]];
      if (f.L && f.L.byteLength) audioFileBytes += f.L.byteLength;
      if (f.R && f.R.byteLength && f.R !== f.L) audioFileBytes += f.R.byteLength;
    }
    return {
      nodeCount: this.nodes.length,
      edgeCount: this.edges.length,
      activeStates,
      bufferBytes,
      audioFileBytes,
      totalBytes: bufferBytes + audioFileBytes,
    };
  };

  ReverbDspKernel.prototype.processBlock = function (inL, inR, outL, outR, numSamples) {
    const sr = this.sampleRate;
    const nyquistSafe = Math.min(20000, sr * 0.49);
    const nodes = this.nodes;
    const nodeCount = nodes.length;
    const edges = this.compiledEdges;
    const edgeCount = edges.length;
    const allPorts = this.allInputPorts;
    const allPortCount = allPorts.length;
    const audioInNode = this.audioInNode;
    const audioOutNode = this.audioOutNode;
    const audioInPort = audioInNode ? this.nodeInputBuffers[audioInNode.id]['in'] : null;

    for (let i = 0; i < numSamples; i++) {
      this.sampleCounter++;

      const inSampleL = inL ? inL[i] : 0;
      const inSampleR = inR ? inR[i] : inSampleL;

      // 1. Reset pre-allocated per-port accumulators in place
      for (let p = 0; p < allPortCount; p++) {
        allPorts[p].L = 0;
        allPorts[p].R = 0;
      }

      if (audioInPort) {
        audioInPort.L = Number.isFinite(inSampleL) ? inSampleL : 0;
        audioInPort.R = Number.isFinite(inSampleR) ? inSampleR : 0;
      }

      // 2. Route previous-sample outputs along compiled edges (Jacobi per-sample semantics)
      for (let eIdx = 0; eIdx < edgeCount; eIdx++) {
        const edge = edges[eIdx];
        const sState = edge.sourceState;
        let srcL;
        let srcR;
        if (edge.sourceOutIndex >= 0 && sState.outs) {
          const outSlot = sState.outs[edge.sourceOutIndex];
          srcL = outSlot.L;
          srcR = outSlot.R;
        } else {
          srcL = sState.outL;
          srcR = sState.outR;
        }

        let valL;
        let valR;
        const sc = edge.sourceChannel;
        if (sc === 'l') {
          valL = srcL;
          valR = srcL;
        } else if (sc === 'r') {
          valL = srcR;
          valR = srcR;
        } else if (sc === 'mono_sum') {
          const m = (srcL + srcR) * 0.5;
          valL = m;
          valR = m;
        } else {
          valL = srcL;
          valR = srcR;
        }

        const tc = edge.targetChannel;
        const tp = edge.targetPort;
        if (tc === 'l') {
          tp.L += valL;
        } else if (tc === 'r') {
          tp.R += valR;
        } else {
          tp.L += valL;
          tp.R += valR;
        }
      }

      // 3. Evaluate every node
      for (let nIdx = 0; nIdx < nodeCount; nIdx++) {
        const node = nodes[nIdx];
        const s = this.state[node.id];
        if (!s) continue;

        const ports = this.nodeInputBuffers[node.id];
        const primary = ports[node.primaryInputKey];
        let xL = primary ? primary.L : 0;
        let xR = primary ? primary.R : 0;
        let yL = 0;
        let yR = 0;

        const getCV = (paramName, defVal) => {
          let base = node.params[paramName] !== undefined ? node.params[paramName] : defVal;
          if (!Number.isFinite(base)) base = defVal;
          const cvPort = ports['param-' + paramName];
          const val = cvPort ? base + cvPort.L : base;
          return Number.isFinite(val) ? val : defVal;
        };

        // Explicit category-aware bypass handling
        if (node.bypassed && node.type !== 'audioIn' && node.type !== 'audioFile' && node.type !== 'audioOut') {
          if (node.type === 'fdn4' || node.type === 'fdn8') {
            const size = node.type === 'fdn4' ? 4 : 8;
            for (let m = 0; m < size; m++) {
              const mp = ports['in-' + (m + 1)];
              s.outs[m].L = mp ? mp.L : 0;
              s.outs[m].R = mp ? mp.R : 0;
            }
            s.outL = s.outs[0].L;
            s.outR = s.outs[0].R;
          } else if (node.type === 'mixer') {
            let sumL = 0;
            let sumR = 0;
            for (let j = 1; j <= 4; j++) {
              const mp = ports['in-' + j];
              if (mp) {
                sumL += mp.L;
                sumR += mp.R;
              }
            }
            s.outL = sumL;
            s.outR = sumR;
          } else if (node.type === 'lfo' || node.type === 'knob' || node.type === 'math' || node.type === 'envelope') {
            s.outL = 0;
            s.outR = 0;
          } else {
            // Single audio-path passthrough (state frozen)
            s.outL = xL;
            s.outR = xR;
          }
          continue;
        }

        const t = node.type;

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
          const rate = getCV('rate', 1.0);
          const depth = getCV('depth', 1.0);
          s.phase += rate / sr;
          s.phase = s.phase - Math.floor(s.phase);
          yL = Math.sin(s.phase * 2 * Math.PI) * depth;
          yR = yL;
        } else if (t === 'modDelay' || t === 'delay') {
          const modIn = ports['in-2'];
          const modL = modIn ? modIn.L : 0;
          const modR = modIn ? modIn.R : 0;
          const baseDelayMs = getCV('delayMs', t === 'modDelay' ? 20 : 50);
          const fb = getCV('feedback', 0);

          let delaySamplesL = (baseDelayMs / 1000.0) * sr + (modL / 1000.0) * sr;
          let delaySamplesR = (baseDelayMs / 1000.0) * sr + (modR / 1000.0) * sr;

          const maxD = s.bufferL.length - 1;
          if (delaySamplesL < 1) delaySamplesL = 1;
          if (delaySamplesR < 1) delaySamplesR = 1;
          if (delaySamplesL > maxD) delaySamplesL = maxD;
          if (delaySamplesR > maxD) delaySamplesR = maxD;

          let readPtrL = s.ptr - delaySamplesL;
          if (readPtrL < 0) readPtrL += s.bufferL.length;
          yL = this.readCubic(s.bufferL, readPtrL);

          let readPtrR = s.ptr - delaySamplesR;
          if (readPtrR < 0) readPtrR += s.bufferR.length;
          yR = this.readCubic(s.bufferR, readPtrR);

          s.bufferL[s.ptr] = xL + yL * fb;
          s.bufferR[s.ptr] = xR + yR * fb;
          s.ptr = (s.ptr + 1) % s.bufferL.length;
        } else if (t === 'allpass') {
          const modIn = ports['in-2'];
          const modL = modIn ? modIn.L : 0;
          const modR = modIn ? modIn.R : 0;
          const baseDelaySamples = (getCV('delayMs', 5) / 1000.0) * sr;

          let delaySamplesL = baseDelaySamples + (modL / 1000.0) * sr;
          let delaySamplesR = baseDelaySamples + (modR / 1000.0) * sr;

          const maxD = s.bufferL.length - 1;
          if (delaySamplesL < 1) delaySamplesL = 1;
          if (delaySamplesR < 1) delaySamplesR = 1;
          if (delaySamplesL > maxD) delaySamplesL = maxD;
          if (delaySamplesR > maxD) delaySamplesR = maxD;

          let readPtrL = s.ptr - delaySamplesL;
          if (readPtrL < 0) readPtrL += s.bufferL.length;
          const delayedL = this.readCubic(s.bufferL, readPtrL);

          let readPtrR = s.ptr - delaySamplesR;
          if (readPtrR < 0) readPtrR += s.bufferR.length;
          const delayedR = this.readCubic(s.bufferR, readPtrR);

          const g = getCV('gain', 0.7);
          const vL = xL + g * delayedL;
          const vR = xR + g * delayedR;
          yL = -g * vL + delayedL;
          yR = -g * vR + delayedR;

          s.bufferL[s.ptr] = vL;
          s.bufferR[s.ptr] = vR;
          s.ptr = (s.ptr + 1) % s.bufferL.length;
        } else if (t === 'comb') {
          const modIn = ports['in-2'];
          const modL = modIn ? modIn.L : 0;
          const modR = modIn ? modIn.R : 0;
          const baseDelaySamples = (getCV('delayMs', 30) / 1000.0) * sr;

          let delaySamplesL = baseDelaySamples + (modL / 1000.0) * sr;
          let delaySamplesR = baseDelaySamples + (modR / 1000.0) * sr;

          const maxD = s.bufferL.length - 1;
          if (delaySamplesL < 1) delaySamplesL = 1;
          if (delaySamplesR < 1) delaySamplesR = 1;
          if (delaySamplesL > maxD) delaySamplesL = maxD;
          if (delaySamplesR > maxD) delaySamplesR = maxD;

          let readPtrL = s.ptr - delaySamplesL;
          if (readPtrL < 0) readPtrL += s.bufferL.length;
          const delayedL = this.readCubic(s.bufferL, readPtrL);

          let readPtrR = s.ptr - delaySamplesR;
          if (readPtrR < 0) readPtrR += s.bufferR.length;
          const delayedR = this.readCubic(s.bufferR, readPtrR);

          const damp = getCV('damping', 0.2);
          const fb = getCV('feedback', 0.8);

          s.lastOutL = delayedL * (1 - damp) + s.lastOutL * damp;
          s.lastOutR = delayedR * (1 - damp) + s.lastOutR * damp;

          yL = delayedL;
          yR = delayedR;

          s.bufferL[s.ptr] = xL + s.lastOutL * fb;
          s.bufferR[s.ptr] = xR + s.lastOutR * fb;
          s.ptr = (s.ptr + 1) % s.bufferL.length;
        } else if (t === 'biquad') {
          const modIn = ports['in-2'] ? ports['in-2'].L : 0;
          const filterType = node.params.filterType !== undefined ? node.params.filterType : 0;
          let freq = getCV('freq', 1000) + modIn * 1000;
          if (freq < 20) freq = 20;
          if (freq > nyquistSafe) freq = nyquistSafe;
          let Q = getCV('q', 0.707);
          if (Q < 0.05) Q = 0.05;
          const dbGain = getCV('gain', 0);

          const A = Math.pow(10, dbGain / 40);
          const w0 = (2 * Math.PI * freq) / sr;
          const alpha = Math.sin(w0) / (2 * Q);
          const cosW0 = Math.cos(w0);

          let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
          if (filterType === 0) {
            b0 = (1 - cosW0) / 2; b1 = 1 - cosW0; b2 = (1 - cosW0) / 2;
            a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
          } else if (filterType === 1) {
            b0 = (1 + cosW0) / 2; b1 = -(1 + cosW0); b2 = (1 + cosW0) / 2;
            a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
          } else if (filterType === 2) {
            b0 = alpha; b1 = 0; b2 = -alpha;
            a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
          } else if (filterType === 3) {
            const sqrtA = Math.sqrt(Math.max(1e-6, A));
            b0 = A * ((A + 1) - (A - 1) * cosW0 + 2 * sqrtA * alpha);
            b1 = 2 * A * ((A - 1) - (A + 1) * cosW0);
            b2 = A * ((A + 1) - (A - 1) * cosW0 - 2 * sqrtA * alpha);
            a0 = (A + 1) + (A - 1) * cosW0 + 2 * sqrtA * alpha;
            a1 = -2 * ((A - 1) + (A + 1) * cosW0);
            a2 = (A + 1) + (A - 1) * cosW0 - 2 * sqrtA * alpha;
          } else if (filterType === 4) {
            const sqrtA = Math.sqrt(Math.max(1e-6, A));
            b0 = A * ((A + 1) + (A - 1) * cosW0 + 2 * sqrtA * alpha);
            b1 = -2 * A * ((A - 1) + (A + 1) * cosW0);
            b2 = A * ((A + 1) + (A - 1) * cosW0 - 2 * sqrtA * alpha);
            a0 = (A + 1) - (A - 1) * cosW0 + 2 * sqrtA * alpha;
            a1 = 2 * ((A - 1) - (A + 1) * cosW0);
            a2 = (A + 1) - (A - 1) * cosW0 - 2 * sqrtA * alpha;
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
          yL = (b0 * invA0) * xL + (b1 * invA0) * s.x1L + (b2 * invA0) * s.x2L - (a1 * invA0) * s.y1L - (a2 * invA0) * s.y2L;
          s.x2L = s.x1L; s.x1L = xL; s.y2L = s.y1L; s.y1L = yL;

          yR = (b0 * invA0) * xR + (b1 * invA0) * s.x1R + (b2 * invA0) * s.x2R - (a1 * invA0) * s.y1R - (a2 * invA0) * s.y2R;
          s.x2R = s.x1R; s.x1R = xR; s.y2R = s.y1R; s.y1R = yR;
        } else if (t === 'fdn4' || t === 'fdn8') {
          const size = t === 'fdn4' ? 4 : 8;
          const matrix = node.safeMatrix;
          const decay = getCV('decay', 0.8);

          for (let m = 0; m < size; m++) {
            let sumL = 0;
            let sumR = 0;
            const row = matrix[m];
            for (let k = 0; k < size; k++) {
              const pIn = ports['in-' + (k + 1)];
              if (pIn) {
                const coeff = row[k] * decay;
                sumL += coeff * pIn.L;
                sumR += coeff * pIn.R;
              }
            }
            s.outs[m].L = Number.isFinite(sumL) ? sumL : 0;
            s.outs[m].R = Number.isFinite(sumR) ? sumR : 0;
          }
          yL = s.outs[0].L;
          yR = s.outs[0].R;
        } else if (t === 'knob') {
          const val = getCV('value', 0.5);
          const min = getCV('minVal', 0);
          const max = getCV('maxVal', 1);
          yL = min + val * (max - min);
          yR = yL;
        } else if (t === 'math') {
          const a = ports['in-1'] ? ports['in-1'].L : 0;
          const b = ports['in-2'] ? ports['in-2'].L : 0;
          const c = ports['in-3'] ? ports['in-3'].L : 0;
          const d = ports['in-4'] ? ports['in-4'].L : 0;
          yL = node.compiledAst ? evaluateSafeMathAst(node.compiledAst, a, b, c, d) : 0;
          yR = yL;
        } else if (t === 'pitchShift') {
          const semitones = getCV('semitones', 12);
          const windowMs = Math.max(0.5, getCV('windowMs', 50));
          const mix = getCV('mix', 1.0);

          const pitchRatio = Math.pow(2, semitones / 12.0);
          const windowSamples = Math.max(1, (windowMs / 1000.0) * sr);
          const phaseInc = (1.0 - pitchRatio) / windowSamples;

          s.phase += phaseInc;
          s.phase = s.phase - Math.floor(s.phase);

          const phase1 = s.phase;
          const phase2 = (s.phase + 0.5) % 1.0;

          const maxD = s.bufferL.length - 1;
          const delay1 = Math.min(maxD, Math.max(0, phase1 * windowSamples));
          const delay2 = Math.min(maxD, Math.max(0, phase2 * windowSamples));

          s.bufferL[s.ptr] = xL;
          s.bufferR[s.ptr] = xR;

          let readPtr1 = s.ptr - Math.floor(delay1);
          if (readPtr1 < 0) readPtr1 += s.bufferL.length;
          let readPtr2 = s.ptr - Math.floor(delay2);
          if (readPtr2 < 0) readPtr2 += s.bufferL.length;

          const fade1 = 1.0 - Math.abs(phase1 * 2.0 - 1.0);
          const fade2 = 1.0 - Math.abs(phase2 * 2.0 - 1.0);

          const wetL = s.bufferL[readPtr1] * fade1 + s.bufferL[readPtr2] * fade2;
          const wetR = s.bufferR[readPtr1] * fade1 + s.bufferR[readPtr2] * fade2;

          yL = xL * (1.0 - mix) + wetL * mix;
          yR = xR * (1.0 - mix) + wetR * mix;

          s.ptr = (s.ptr + 1) % s.bufferL.length;
        } else if (t === 'lpf') {
          const modIn = ports['in-2'] ? ports['in-2'].L : 0;
          let cutoff = getCV('cutoff', 5000) + modIn * 1000;
          if (cutoff < 20) cutoff = 20;
          if (cutoff > nyquistSafe) cutoff = nyquistSafe;
          const dt = 1.0 / sr;
          const rc = 1.0 / (2 * Math.PI * cutoff);
          const alpha = dt / (rc + dt);

          yL = s.z1L + alpha * (xL - s.z1L);
          yR = s.z1R + alpha * (xR - s.z1R);
          s.z1L = yL;
          s.z1R = yR;
        } else if (t === 'hpf') {
          const modIn = ports['in-2'] ? ports['in-2'].L : 0;
          let cutoff = getCV('cutoff', 100) + modIn * 1000;
          if (cutoff < 20) cutoff = 20;
          if (cutoff > nyquistSafe) cutoff = nyquistSafe;
          const dt = 1.0 / sr;
          const rc = 1.0 / (2 * Math.PI * cutoff);
          const alpha = rc / (rc + dt);

          yL = alpha * (s.z1L + xL - s.lastXL);
          yR = alpha * (s.z1R + xR - s.lastXR);
          s.z1L = yL;
          s.z1R = yR;
          s.lastXL = xL;
          s.lastXR = xR;
        } else if (t === 'damping') {
          const modIn = ports['in-2'] ? ports['in-2'].L : 0;
          let cutoff = getCV('cutoff', 5000) + modIn * 1000;
          if (cutoff < 20) cutoff = 20;
          if (cutoff > nyquistSafe) cutoff = nyquistSafe;
          const ftype = node.params.filterType !== undefined ? node.params.filterType : 0;
          const dt = 1.0 / sr;
          const rc = 1.0 / (2 * Math.PI * cutoff);

          if (ftype === 0) {
            const alpha = dt / (rc + dt);
            yL = s.z1L + alpha * (xL - s.z1L);
            yR = s.z1R + alpha * (xR - s.z1R);
            s.z1L = yL;
            s.z1R = yR;
          } else {
            const alpha = rc / (rc + dt);
            yL = alpha * (s.z1L + xL - s.lastXL);
            yR = alpha * (s.z1R + xR - s.lastXR);
            s.z1L = yL;
            s.z1R = yR;
            s.lastXL = xL;
            s.lastXR = xR;
          }
        } else if (t === 'multitap') {
          const t1 = getCV('t1', 10), g1 = getCV('g1', 0.5);
          const t2 = getCV('t2', 25), g2 = getCV('g2', 0.3);
          const t3 = getCV('t3', 45), g3 = getCV('g3', 0.15);
          const t4 = getCV('t4', 70), g4 = getCV('g4', 0.05);

          s.bufferL[s.ptr] = xL;
          s.bufferR[s.ptr] = xR;

          const len = s.bufferL.length;
          const maxD = len - 1;
          const tapRead = (ms, g) => {
            let dSamp = Math.floor((ms / 1000.0) * sr);
            if (dSamp < 0) dSamp = 0;
            if (dSamp > maxD) dSamp = maxD;
            let rp = s.ptr - dSamp;
            if (rp < 0) rp += len;
            yL += s.bufferL[rp] * g;
            yR += s.bufferR[rp] * g;
          };
          yL = 0;
          yR = 0;
          tapRead(t1, g1);
          tapRead(t2, g2);
          tapRead(t3, g3);
          tapRead(t4, g4);

          s.ptr = (s.ptr + 1) % len;
        } else if (t === 'clamp') {
          const modIn = ports['in-2'] ? ports['in-2'].L : 0;
          const mode = node.params.mode !== undefined ? node.params.mode : 1;
          let drive = getCV('drive', 1.0) + modIn * 5;
          if (drive < 0) drive = 0;
          const threshold = Math.max(1e-6, getCV('threshold', 1.0));

          const applyClamp = (sig) => {
            const driven = sig * drive;
            if (mode === 0) {
              return Math.max(-threshold, Math.min(driven, threshold));
            } else if (mode === 1) {
              return Math.tanh(driven / threshold) * threshold;
            } else if (mode === 2) {
              const absSig = Math.abs(driven);
              const attack = 0.01;
              const release = 0.001;
              s.env = absSig > s.env
                ? s.env + attack * (absSig - s.env)
                : s.env + release * (absSig - s.env);
              let gain = 1.0;
              if (s.env > threshold) {
                const ratio = 4.0;
                const dbEnv = 20 * Math.log10(s.env);
                const dbThresh = 20 * Math.log10(threshold);
                const dbExcess = dbEnv - dbThresh;
                const targetDb = dbThresh + dbExcess / ratio;
                const makeupGain = dbThresh - targetDb;
                gain = Math.pow(10, makeupGain / 20);
              }
              return driven * gain;
            }
            return driven;
          };
          yL = applyClamp(xL);
          yR = applyClamp(xR);
        } else if (t === 'envelope') {
          const attackMs = Math.max(0.01, getCV('attack', 10));
          const releaseMs = Math.max(0.01, getCV('release', 100));
          const attack = Math.exp(-1.0 / (attackMs * 0.001 * sr));
          const release = Math.exp(-1.0 / (releaseMs * 0.001 * sr));
          const envIn = Math.abs((xL + xR) * 0.5);
          s.env = envIn > s.env
            ? attack * s.env + (1.0 - attack) * envIn
            : release * s.env + (1.0 - release) * envIn;
          yL = s.env;
          yR = s.env;
        } else if (t === 'stereoWidth') {
          const width = getCV('width', 1.0);
          const mid = (xL + xR) * 0.5;
          const side = (xL - xR) * 0.5 * width;
          yL = mid + side;
          yR = mid - side;
        } else if (t === 'panner') {
          const modIn = ports['in-2'] ? ports['in-2'].L : 0;
          let pan = getCV('pan', 0) + modIn;
          if (pan < -1) pan = -1;
          if (pan > 1) pan = 1;
          const angle = (pan + 1) * 0.25 * Math.PI;
          const gainL = Math.cos(angle);
          const gainR = Math.sin(angle);
          const inputMono = (xL + xR) * 0.5;
          yL = inputMono * gainL * 1.414;
          yR = inputMono * gainR * 1.414;
        } else if (t === 'chorus') {
          const rate = getCV('rate', 1.5);
          const depthMs = getCV('depth', 3.0);
          const mix = getCV('mix', 0.5);

          s.phase1 += rate / sr; s.phase1 -= Math.floor(s.phase1);
          s.phase2 += (rate * 1.1) / sr; s.phase2 -= Math.floor(s.phase2);
          s.phase3 += (rate * 0.9) / sr; s.phase3 -= Math.floor(s.phase3);

          const lfo1 = Math.sin(s.phase1 * 2 * Math.PI);
          const lfo2 = Math.sin(s.phase2 * 2 * Math.PI);
          const lfo3 = Math.sin(s.phase3 * 2 * Math.PI);

          const baseDelaySamples = 0.02 * sr;
          const depthSamples = (depthMs / 1000.0) * sr;
          const len = s.bufferL.length;

          s.bufferL[s.ptr] = xL;
          s.bufferR[s.ptr] = xR;

          const clampDelay = (d) => Math.max(1, Math.min(len - 1, d));
          const readL1 = s.ptr - clampDelay(baseDelaySamples + lfo1 * depthSamples);
          const readR1 = s.ptr - clampDelay(baseDelaySamples + lfo2 * depthSamples);
          const readL2 = s.ptr - clampDelay(baseDelaySamples + lfo3 * depthSamples);
          const readR2 = s.ptr - clampDelay(baseDelaySamples + lfo1 * depthSamples);

          const wetL = (this.readCubic(s.bufferL, readL1) + this.readCubic(s.bufferL, readL2)) * 0.5;
          const wetR = (this.readCubic(s.bufferR, readR1) + this.readCubic(s.bufferR, readR2)) * 0.5;

          yL = xL * (1 - mix) + wetL * mix;
          yR = xR * (1 - mix) + wetR * mix;
          s.ptr = (s.ptr + 1) % len;
        } else if (t === 'tremolo') {
          const rate = getCV('rate', 4.0);
          const depth = getCV('depth', 0.8);
          const phaseOffset = getCV('stereoPhase', 0);

          s.phase += rate / sr;
          s.phase -= Math.floor(s.phase);

          const lfoL = (Math.sin(s.phase * 2 * Math.PI) + 1) * 0.5;
          let phaseR = s.phase + phaseOffset / 360.0;
          phaseR -= Math.floor(phaseR);
          const lfoR = (Math.sin(phaseR * 2 * Math.PI) + 1) * 0.5;

          yL = xL * (1.0 - depth * (1.0 - lfoL));
          yR = xR * (1.0 - depth * (1.0 - lfoR));
        } else if (t === 'phaser') {
          const rate = getCV('rate', 0.5);
          const depth = getCV('depth', 0.8);
          const fb = getCV('feedback', 0.4);
          const mix = getCV('mix', 0.5);

          s.phase += rate / sr;
          s.phase -= Math.floor(s.phase);
          const lfo = (Math.sin(s.phase * 2 * Math.PI) + 1) * 0.5;

          const fMin = 400;
          const fMax = 4000;
          let currentFreq = fMin * Math.pow(fMax / fMin, lfo * depth);
          if (currentFreq > nyquistSafe) currentFreq = nyquistSafe;
          if (currentFreq < 20) currentFreq = 20;
          const w0 = (2 * Math.PI * currentFreq) / sr;
          const tanHalf = Math.tan(w0 * 0.5);
          const a1 = (tanHalf - 1) / (tanHalf + 1);

          const processAPF = (inSamp, z1Arr) => {
            let val = inSamp;
            for (let stage = 0; stage < 4; stage++) {
              const v = val - a1 * z1Arr[stage];
              const out = a1 * v + z1Arr[stage];
              z1Arr[stage] = v;
              val = out;
            }
            return val;
          };

          const wetL = processAPF(xL + s.z1L[7] * fb, s.z1L);
          const wetR = processAPF(xR + s.z1R[7] * fb, s.z1R);
          s.z1L[7] = wetL;
          s.z1R[7] = wetR;

          yL = xL * (1 - mix) + wetL * mix;
          yR = xR * (1 - mix) + wetR * mix;
        } else if (t === 'mixer') {
          const mG = getCV('masterGain', 1.0);
          yL = 0;
          yR = 0;
          for (let j = 1; j <= 4; j++) {
            const pIn = ports['in-' + j];
            if (pIn) {
              const g = getCV('gain' + j, 1.0);
              yL += pIn.L * g;
              yR += pIn.R * g;
            }
          }
          yL *= mG;
          yR *= mG;
        } else if (t === 'oscilloscope' || t === 'spectrum') {
          yL = xL;
          yR = xR;
          s.vizBuffer[s.vizPtr] = (xL + xR) * 0.5;
          s.vizPtr++;
          if (s.vizPtr >= s.vizBuffer.length) {
            s.vizPtr = 0;
            const now = this.getCurrentTime ? this.getCurrentTime() : this.sampleCounter / sr;
            if (this.onMessage && now - s.lastPostTime > 1.0 / 30.0) {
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
              const ms = (s.pingTimer / sr) * 1000;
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
          const gain = getCV('gain', 1.0);
          const limiter = node.params.limiter !== undefined ? node.params.limiter : 1;
          yL = xL * gain;
          yR = xR * gain;
          if (limiter === 1) {
            yL = Math.tanh(yL);
            yR = Math.tanh(yR);
          }
        }

        // Numerical fault guard (protects against NaN/Infinity without clipping finite internal states)
        if (!Number.isFinite(yL) || !Number.isFinite(yR)) {
          this.recordFault('NON_FINITE_OUTPUT', 'Node produced non-finite output; state reset to 0.', node.id);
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
      }

      let outSampleL = 0;
      let outSampleR = 0;
      if (audioOutNode && this.state[audioOutNode.id]) {
        outSampleL = this.state[audioOutNode.id].outL;
        outSampleR = this.state[audioOutNode.id].outR;
      }
      if (!Number.isFinite(outSampleL)) {
        this.recordFault('NON_FINITE_FINAL_OUTPUT', 'Non-finite left output clamped to 0.');
        outSampleL = 0;
      }
      if (!Number.isFinite(outSampleR)) {
        this.recordFault('NON_FINITE_FINAL_OUTPUT', 'Non-finite right output clamped to 0.');
        outSampleR = 0;
      }

      if (Math.abs(outSampleL) > this.peakL) this.peakL = Math.abs(outSampleL);
      if (Math.abs(outSampleR) > this.peakR) this.peakR = Math.abs(outSampleR);

      if (outL) outL[i] = outSampleL;
      if (outR) outR[i] = outSampleR;
    }

    const now = this.getCurrentTime ? this.getCurrentTime() : this.sampleCounter / sr;
    if (this.onMessage && now - this.lastPeakPostTime >= 1.0 / 30.0) {
      this.onMessage({ type: 'PEAK_DATA', peakL: this.peakL, peakR: this.peakR });
      this.peakL = 0;
      this.peakR = 0;
      this.lastPeakPostTime = now;
    }
  };

  return {
    compileSafeMathExpression,
    evaluateSafeMathAst,
    ReverbDspKernel,
  };
}
