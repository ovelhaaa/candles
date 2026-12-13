/**
 * M2.3 — Headless Chromium Dual-Engine Production Qualification (M2.3.23–M2.3.27)
 *
 * Uses the versioned `playwright` Node.js API (`import { chromium } from 'playwright'`)
 * running against a built-in static server hosting the actual minified Vite production
 * build (`dist/`) at BOTH `/` and `/candles/` (GitHub Pages base-path compatibility).
 *
 * Writes:
 *   - reports/m1_3_1_browser_verification.json
 *   - reports/m2_3_browser_parity.json
 *   - reports/m2_3_browser_benchmarks.json
 *   - reports/screenshots/*.png
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
};

function findChromiumExecutable() {
  const defaultPath = chromium.executablePath();
  if (defaultPath && fs.existsSync(defaultPath)) {
    return { executablePath: defaultPath, source: 'playwright_bundled' };
  }
  const fallbacks = [
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  for (const p of fallbacks) {
    if (fs.existsSync(p)) {
      return { executablePath: p, source: 'system_fallback' };
    }
  }
  return { executablePath: undefined, source: 'playwright_default_auto' };
}

function startStaticServer(distDir) {
  return new Promise((resolve, reject) => {
    const missingAssets = [];
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(reqUrl.pathname);

      if (pathname === '/candles') {
        res.writeHead(302, { Location: '/candles/' });
        res.end();
        return;
      }
      if (pathname.startsWith('/candles/')) {
        pathname = pathname.slice('/candles'.length);
      }
      if (pathname === '/' || pathname === '') {
        pathname = '/index.html';
      }

      const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
      const fullPath = path.join(distDir, safePath);
      if (!fullPath.startsWith(distDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        missingAssets.push(reqUrl.pathname);
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(fullPath).pipe(res);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, missingAssets });
    });
  });
}

async function selectPreset(page, presetName) {
  await page.locator('button[title="Presets"]').click();
  await page.waitForTimeout(150);
  const classicTabBtn = page.locator('[data-testid="presets-tab-classic"]');
  if (await classicTabBtn.isVisible().catch(() => false)) {
    await classicTabBtn.click().catch(() => {});
  }
  await page.waitForSelector('text=Built-in Presets', { timeout: 5000 });
  const presetBtn = page
    .locator('button', { has: page.locator(`div.font-semibold:text-is("${presetName}")`) })
    .first();
  await presetBtn.evaluate((el) => {
    el.scrollIntoView({ block: 'center' });
    el.click();
  });
  await page.waitForTimeout(260);
}

async function main() {
  const cwd = process.cwd();
  const distDir = path.resolve(cwd, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html not found. Run `npm run build` first.');
  }

  const screenshotDir = path.resolve(cwd, 'reports/screenshots');
  fs.mkdirSync(screenshotDir, { recursive: true });
  fs.mkdirSync(path.resolve(cwd, 'reports'), { recursive: true });

  const { server, port, missingAssets } = await startStaticServer(distDir);
  const baseUrl = `http://127.0.0.1:${port}`;
  const publicUrl = `${baseUrl}/`;
  const ghPagesUrl = `${baseUrl}/candles/`;
  const bridgeUrl = `${baseUrl}/?testBridge=1`;

  const execInfo = findChromiumExecutable();
  const launchOpts = {
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--autoplay-policy=no-user-gesture-required'],
  };
  if (execInfo.executablePath) {
    launchOpts.executablePath = execInfo.executablePath;
  }

  let browser;
  const startedAt = new Date().toISOString();
  const t0 = Date.now();

  try {
    browser = await chromium.launch(launchOpts);

    // ------------------------------------------------------------------
    // 1. Public Root URL `/` check
    // ------------------------------------------------------------------
    const publicCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const publicPage = await publicCtx.newPage();
    const publicConsoleErrors = [];
    const publicPageErrors = [];
    publicPage.on('pageerror', (e) => publicPageErrors.push(String(e)));
    publicPage.on('console', (msg) => {
      if (msg.type() === 'error') publicConsoleErrors.push(msg.text());
    });

    const publicFailedRequests = [];
    publicPage.on('response', (res) => {
      if (res.status() >= 400) publicFailedRequests.push(`${res.status()} ${res.url()}`);
    });
    await publicPage.goto(publicUrl, { waitUntil: 'networkidle' });
    await publicPage.waitForSelector('.react-flow', { timeout: 15000 });
    const rootFaviconStatus = await publicPage.evaluate(async () => {
      const r = await fetch('/favicon.svg');
      return r.status;
    });
    const publicBridgeHidden = await publicPage.evaluate(() => typeof window.__candlesRuntime === 'undefined');
    await publicCtx.close();

    // ------------------------------------------------------------------
    // 2. GitHub Pages Sub-path `/candles/` check (Workers + Causal AudioWorklet)
    // ------------------------------------------------------------------
    const ghCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ghPage = await ghCtx.newPage();
    const ghConsoleErrors = [];
    const ghPageErrors = [];
    const ghFailedRequests = [];
    ghPage.on('pageerror', (e) => ghPageErrors.push(String(e)));
    ghPage.on('console', (msg) => {
      if (msg.type() === 'error') ghConsoleErrors.push(msg.text());
    });
    ghPage.on('response', (res) => {
      if (res.status() >= 400) ghFailedRequests.push(`${res.status()} ${res.url()}`);
    });

    await ghPage.addInitScript(() => {
      try {
        localStorage.setItem('reverb_onboarding_seen', 'true');
      } catch {
        // ignore
      }
    });

    await ghPage.goto(`${ghPagesUrl}?testBridge=1`, { waitUntil: 'networkidle' });
    await ghPage.waitForSelector('.react-flow', { timeout: 15000 });
    const ghFaviconStatus = await ghPage.evaluate(async () => {
      const r = await fetch('/candles/favicon.svg');
      return r.status;
    });

    // Verify real Causal AudioWorklet + Compiler Worker under `/candles/`
    await selectPreset(ghPage, '4x4 FDN Reverb');
    await ghPage.locator('[data-testid="runtime-engine-select"]').selectOption('causal_topological_v1');
    await ghPage.locator('button[aria-label="Play Test Impulse"]').click();
    await ghPage.waitForFunction(() => {
      const ae = window.__candlesRuntime?.audioEngine;
      const st = ae?.getRuntimeStatus?.();
      return Boolean(ae?.workletNode && st && st.activeEngine === 'causal_topological_v1' && st.runtimeState === 'ACTIVE');
    }, { timeout: 15000 });
    const ghPagesCausalWorkletOk = await ghPage.evaluate(async () => {
      const { audioEngine } = window.__candlesRuntime;
      await audioEngine.resumeContext();
      let peak = 0;
      const fn = (l, r) => { peak = Math.max(peak, l, r); };
      audioEngine.peakListeners.push(fn);
      audioEngine.playTestImpulse();
      await new Promise((r) => setTimeout(r, 300));
      const idx = audioEngine.peakListeners.indexOf(fn);
      if (idx >= 0) audioEngine.peakListeners.splice(idx, 1);
      await audioEngine.suspendContext();
      return peak > 0;
    });

    // Verify Analysis Worker under `/candles/`
    await ghPage.locator('button[title="Acoustic Analysis"]').click();
    await ghPage.waitForSelector('[data-testid="analysis-panel"]', { timeout: 10000 });
    await ghPage.locator('[data-testid="analysis-panel"] select').nth(1).selectOption('1');
    await ghPage.locator('[data-testid="run-acoustic-analysis"]').click();
    await ghPage.waitForSelector('[data-testid="save-analysis-snapshot"]', { timeout: 30000 });
    const ghPagesWorkerOk = await ghPage.locator('[data-testid="save-analysis-snapshot"]').isVisible();
    await ghCtx.close();

    // ------------------------------------------------------------------
    // 3. Unavailable localStorage resilience check
    // ------------------------------------------------------------------
    const noStorageCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await noStorageCtx.addInitScript(() => {
      const blocked = () => {
        throw new DOMException('localStorage blocked in restricted context', 'SecurityError');
      };
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          return {
            getItem: blocked,
            setItem: blocked,
            removeItem: blocked,
            clear: blocked,
            key: blocked,
            length: 0,
          };
        },
      });
    });
    const noStoragePage = await noStorageCtx.newPage();
    const noStoragePageErrors = [];
    noStoragePage.on('pageerror', (e) => noStoragePageErrors.push(String(e)));
    await noStoragePage.goto(publicUrl, { waitUntil: 'networkidle' });
    await noStoragePage.waitForSelector('.react-flow', { timeout: 15000 });
    const unavailableStorageResilient = noStoragePageErrors.length === 0;
    await noStorageCtx.close();

    // ------------------------------------------------------------------
    // 4. Full End-to-End Qualification on `/?testBridge=1`
    // ------------------------------------------------------------------
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.addInitScript(() => {
      try {
        localStorage.setItem('reverb_onboarding_seen', 'true');
      } catch {
        // ignore
      }
    });

    await page.goto(bridgeUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__candlesRuntime), { timeout: 15000 });
    await page.waitForSelector('.react-flow', { timeout: 15000 });

    // 4a. Initialize Web Audio AudioContext + AudioWorklet (Legacy default)
    await page.locator('button[aria-label="Play Test Impulse"]').click();
    await page.waitForFunction(() => {
      const ae = window.__candlesRuntime?.audioEngine;
      return Boolean(ae && ae.ctx && ae.workletNode);
    }, { timeout: 15000 });

    // 4b. Legacy presets audio check
    const presetChecks = {};
    for (const presetName of ['Tape Echo', '4x4 FDN Reverb', 'Shimmer Reverb']) {
      await selectPreset(page, presetName);
      const peakInfo = await page.evaluate(async () => {
        const { audioEngine, useStore } = window.__candlesRuntime;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await audioEngine.resumeContext();
        let observedPeak = 0;
        const listener = (l, r) => { observedPeak = Math.max(observedPeak, l, r); };
        audioEngine.peakListeners.push(listener);
        audioEngine.playTestImpulse();
        await sleep(300);
        const idx = audioEngine.peakListeners.indexOf(listener);
        if (idx >= 0) audioEngine.peakListeners.splice(idx, 1);
        const st = useStore.getState();
        return {
          nodeCount: st.nodes.length,
          edgeCount: st.edges.length,
          observedPeak: Number(observedPeak.toFixed(6)),
        };
      });
      presetChecks[presetName] = peakInfo;
    }

    await selectPreset(page, '4x4 FDN Reverb');

    // 4c. Legacy runtime fast-path, structural edit, bypass, macro, panic/restart
    const runtimeChecks = await page.evaluate(async () => {
      const { audioEngine, useStore } = window.__candlesRuntime;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const out = {
        workletInitialized: Boolean(audioEngine.ctx && audioEngine.workletNode),
        sampleRate: audioEngine.ctx?.sampleRate || 0,
        contextState: audioEngine.ctx?.state || 'unknown',
        runtimeFaults: [],
      };
      const faultListener = (f) => out.runtimeFaults.push(f);
      audioEngine.faultListeners.push(faultListener);

      const paramCountBefore = audioEngine.syncStats.parametricUpdates;
      const structCountBefore = audioEngine.syncStats.structuralUpdates;
      const fdnNode = useStore.getState().nodes.find((n) => n.type === 'fdn4');
      if (fdnNode) {
        useStore.getState().updateNodeData(fdnNode.id, {
          params: {
            ...fdnNode.data.params,
            decay: { ...fdnNode.data.params.decay, value: 0.82 },
          },
        });
        await sleep(100);
      }
      out.paramUpdateUsedFastPath =
        audioEngine.syncStats.parametricUpdates > paramCountBefore &&
        audioEngine.syncStats.structuralUpdates === structCountBefore;

      const beforeCount = useStore.getState().nodes.length;
      useStore.getState().addNode('lpf', { x: 420, y: 420 });
      await sleep(80);
      const afterAddNodes = useStore.getState().nodes;
      const added = afterAddNodes[afterAddNodes.length - 1];
      useStore.getState().updateNodeData(added.id, { bypassed: true });
      await sleep(60);
      const bypassedOk = Boolean(useStore.getState().nodes.find((n) => n.id === added.id)?.data?.bypassed);
      useStore.getState().undo();
      await sleep(60);
      useStore.getState().undo();
      await sleep(60);
      out.structuralEditOk = afterAddNodes.length === beforeCount + 1;
      out.bypassToggleOk = bypassedOk;

      const fdnForMacro = useStore.getState().nodes.find((n) => n.type === 'fdn4');
      let macroOk = false;
      if (fdnForMacro) {
        useStore.getState().setNodes(
          useStore.getState().nodes.map((n) => ({ ...n, selected: n.id === fdnForMacro.id })),
        );
        useStore.getState().groupSelectedToMacro('Browser Test Macro');
        await sleep(100);
        const macroNode = useStore.getState().nodes.find((n) => n.type === 'macro');
        macroOk = Boolean(macroNode && Object.keys(useStore.getState().macros).length > 0);
        useStore.getState().undo();
        await sleep(80);
      }
      out.macroCreationOk = macroOk;

      await audioEngine.suspendContext();
      audioEngine.panic();
      await sleep(60);
      const suspended = audioEngine.ctx?.state === 'suspended';
      const stNow = useStore.getState();
      audioEngine.syncVisualGraph(stNow.nodes, stNow.edges, stNow.macros, { force: true, resetState: true });
      await audioEngine.resumeContext();
      await sleep(60);
      out.panicAndRestartOk = suspended && audioEngine.ctx?.state === 'running';

      const fIdx = audioEngine.faultListeners.indexOf(faultListener);
      if (fIdx >= 0) audioEngine.faultListeners.splice(fIdx, 1);
      return out;
    });

    // ------------------------------------------------------------------
    // 4d. M2.3 Dual-Engine Causal AudioWorklet Qualification & Benchmarks
    // ------------------------------------------------------------------
    await page.locator('[data-testid="runtime-engine-select"]').selectOption('causal_topological_v1');
    await page.waitForFunction(() => {
      const st = window.__candlesRuntime?.audioEngine?.getRuntimeStatus?.();
      return Boolean(st && st.activeEngine === 'causal_topological_v1' && st.runtimeState === 'ACTIVE');
    }, { timeout: 15000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(screenshotDir, 'm2-3-causal-active.png') });

    const causalPresetChecks = {};
    const browserBenchmarks = [];
    for (const presetName of ['Tape Echo', '4x4 FDN Reverb', 'Shimmer Reverb', 'Giant Space (FDN-8)']) {
      await selectPreset(page, presetName);
      await page.waitForFunction(() => {
        const st = window.__candlesRuntime?.audioEngine?.getRuntimeStatus?.();
        return Boolean(st && st.activeEngine === 'causal_topological_v1' && st.runtimeState === 'ACTIVE');
      }, { timeout: 15000 });

      const result = await page.evaluate(async () => {
        const { audioEngine } = window.__candlesRuntime;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await audioEngine.resumeContext();
        let observedPeak = 0;
        const listener = (l, r) => { observedPeak = Math.max(observedPeak, l, r); };
        audioEngine.peakListeners.push(listener);
        audioEngine.playTestImpulse();
        await sleep(350);
        const idx = audioEngine.peakListeners.indexOf(listener);
        if (idx >= 0) audioEngine.peakListeners.splice(idx, 1);
        const diag = await audioEngine.requestWorkletDiagnostics(3000);
        const status = audioEngine.getRuntimeStatus();
        return {
          observedPeak: Number(observedPeak.toFixed(6)),
          activeEngine: status.activeEngine,
          runtimeState: status.runtimeState,
          compileTimeMs: status.lastCompileTimeMs,
          prepareTimeMs: status.lastPrepareTimeMs,
          perf: diag?.performance ?? status.performance ?? null,
        };
      });

      causalPresetChecks[presetName] = {
        observedPeak: result.observedPeak,
        activeEngine: result.activeEngine,
        runtimeState: result.runtimeState,
        faultCount: result.perf?.faultCount ?? 0,
      };
      browserBenchmarks.push({
        presetName,
        engine: 'causal_topological_v1',
        sampleRate: result.perf?.sampleRate ?? 48000,
        quantumSize: result.perf?.quantumSize ?? 128,
        quantumBudgetMs: result.perf?.quantumBudgetMs ?? null,
        clockAvailable: result.perf?.clockAvailable ?? false,
        avgQuantumDurationMs: result.perf?.avgQuantumDurationMs ?? null,
        maxQuantumDurationMs: result.perf?.maxQuantumDurationMs ?? null,
        quantumBudgetFraction: result.perf?.quantumBudgetFraction ?? null,
        quantaProcessed: result.perf?.quantaProcessed ?? 0,
        compileTimeMs: result.compileTimeMs,
        prepareTimeMs: result.prepareTimeMs,
        memoryBytes: result.perf?.memoryBytes ?? 0,
        faultCount: result.perf?.faultCount ?? 0,
      });
    }

    // Load 4x4 FDN Reverb in Causal mode & verify:
    //   1. Hot parameter update in causal mode
    //   2. Algebraic cycle rejection retains last valid active plan & continues producing audio!
    await selectPreset(page, '4x4 FDN Reverb');
    await page.waitForFunction(() => {
      const st = window.__candlesRuntime?.audioEngine?.getRuntimeStatus?.();
      return Boolean(st && st.activeEngine === 'causal_topological_v1' && st.runtimeState === 'ACTIVE');
    }, { timeout: 15000 });

    const causalHotAndCycleCheck = await page.evaluate(async () => {
      const { audioEngine, useStore } = window.__candlesRuntime;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      await audioEngine.resumeContext();

      // Causal hot param update (change decay from default 0.8 to 0.73)
      const paramBefore = audioEngine.syncStats.parametricUpdates;
      const fdnNode = useStore.getState().nodes.find((n) => n.type === 'fdn4');
      if (fdnNode) {
        useStore.getState().updateNodeData(fdnNode.id, {
          params: { ...fdnNode.data.params, decay: { ...fdnNode.data.params.decay, value: 0.73 } },
        });
        await sleep(120);
      }
      const causalHotParamOk = audioEngine.syncStats.parametricUpdates > paramBefore;
      const revBeforeCycle = audioEngine.getRuntimeStatus().activePlanRevision;

      // Induce algebraic cycle by bypassing d1 inside 4x4 FDN Reverb
      const d1 = useStore.getState().nodes.find((n) => n.id === 'd1');
      if (d1) useStore.getState().updateNodeData(d1.id, { bypassed: true });
      await sleep(300);

      const statusOnCycle = audioEngine.getRuntimeStatus();
      // Verify retained last-valid causal plan STILL produces real audio when excited!
      let retainedPeak = 0;
      const listener = (l, r) => { retainedPeak = Math.max(retainedPeak, l, r); };
      audioEngine.peakListeners.push(listener);
      audioEngine.playTestImpulse();
      await sleep(300);
      const idx = audioEngine.peakListeners.indexOf(listener);
      if (idx >= 0) audioEngine.peakListeners.splice(idx, 1);

      return {
        causalHotParamOk,
        revBeforeCycle,
        activeEngineOnCycle: statusOnCycle.activeEngine,
        runtimeStateOnCycle: statusOnCycle.runtimeState,
        activePlanRevOnCycle: statusOnCycle.activePlanRevision,
        activeDiffersFromEditing: statusOnCycle.activeDiffersFromEditing,
        retainedPeak: Number(retainedPeak.toFixed(6)),
      };
    });

    await page.screenshot({ path: path.join(screenshotDir, 'm2-3-cycle-retained.png') });

    // Restore d1 active & verify recovery to ACTIVE
    await page.evaluate(async () => {
      const { useStore } = window.__candlesRuntime;
      const d1 = useStore.getState().nodes.find((n) => n.id === 'd1');
      if (d1) useStore.getState().updateNodeData(d1.id, { bypassed: false });
    });
    await page.waitForFunction(() => {
      const st = window.__candlesRuntime?.audioEngine?.getRuntimeStatus?.();
      return Boolean(st && st.runtimeState === 'ACTIVE' && !st.activeDiffersFromEditing);
    }, { timeout: 15000 });
    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.suspendContext();
    });

    // Open Performance Monitor & inspect real telemetry UI
    await page.locator('[data-testid="topbar-perf-button"]').click();
    await page.waitForSelector('[data-testid="performance-monitor"]', { timeout: 5000 });
    await page.waitForTimeout(200);
    const perfMonitorText = (await page.locator('[data-testid="performance-monitor"]').textContent()) || '';
    const perfMonitorOk = perfMonitorText.includes('Causal v1') && perfMonitorText.includes('Render-Quantum Budget');
    await page.screenshot({ path: path.join(screenshotDir, 'm2-3-perf-monitor.png') });
    await page.locator('[data-testid="topbar-perf-button"]').click();
    await page.waitForTimeout(150);

    // ------------------------------------------------------------------
    // 4e. Acoustic Analysis Panel — Legacy, Causal, Snapshots, Direct Legacy × Causal & Audible A/B
    // ------------------------------------------------------------------
    await page.locator('button[title="Acoustic Analysis"]').click();
    await page.waitForSelector('[data-testid="analysis-panel"]', { timeout: 10000 });
    const panel = page.locator('[data-testid="analysis-panel"]');

    // Ensure Legacy engine first for M1.3.1 parity checks
    // Select indices in AnalysisPanel: [0]=sampleRate, [1]=duration, [2]=channelMode, [3]=excitation, [4]=limiter, [5]=analysis-semantics-select
    await panel.locator('[data-testid="analysis-semantics-select"]').selectOption('legacy_jacobi_1sample');
    await panel.locator('select').nth(1).selectOption('30');
    await panel.locator('[data-testid="run-acoustic-analysis"]').click();
    await page.waitForTimeout(80);
    const cancelBtn = panel.locator('button:has-text("Cancel")');
    let cancelTriggered = false;
    if (await cancelBtn.isVisible().catch(() => false)) {
      await cancelBtn.click();
      cancelTriggered = true;
    }
    await page.waitForSelector('[data-testid="run-acoustic-analysis"]', { timeout: 10000 });

    // Run 3s Dual-Mono Legacy LTI reference analysis
    await panel.locator('select').nth(1).selectOption('3');
    await panel.locator('[data-testid="run-acoustic-analysis"]').click();
    await panel.locator('[data-testid="save-analysis-snapshot"]').waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-3-1-overview.png') });

    // Save Snapshot A (Legacy v2 Reproducible)
    await panel.locator('input[placeholder*="Snapshot label"]').fill('FDN Legacy Baseline A');
    await panel.locator('[data-testid="save-analysis-snapshot"]').click();
    await page.waitForTimeout(150);

    // Run 1s Causal analysis & save Causal v2 Reproducible snapshot (with compiledIR)
    await panel.locator('[data-testid="analysis-semantics-select"]').selectOption('causal_topological_v1');
    await panel.locator('select').nth(1).selectOption('1');
    await panel.locator('[data-testid="run-acoustic-analysis"]').click();
    await panel.locator('[data-testid="analysis-semantics-badge"]:has-text("CAUSAL v1")').waitFor({ state: 'visible', timeout: 30000 });
    await panel.locator('[data-testid="run-acoustic-analysis"]').waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForTimeout(150);
    await panel.locator('input[placeholder*="Snapshot label"]').fill('FDN Causal v2');
    await panel.locator('[data-testid="save-analysis-snapshot"]').click();
    await page.waitForTimeout(150);

    // Frequency tab: spectral coverage badge + all 5 spectrogram modes
    await panel.locator('[data-testid="analysis-tab-frequency"]').click();
    await page.waitForTimeout(200);
    const coverageBadgeText = (await panel.locator('[data-testid="spectral-coverage-badge"]').textContent())?.trim() || '';
    const stftModesTested = [];
    for (const mode of ['combinedEnergy', 'left', 'right', 'mid', 'side']) {
      await panel.locator('[data-testid="spectrogram-channel-select"]').selectOption(mode);
      await page.waitForTimeout(80);
      stftModesTested.push(mode);
    }
    await panel.locator('[data-testid="spectrogram-channel-select"]').selectOption('combinedEnergy');
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-3-1-frequency.png') });

    const visitedTabs = ['frequency'];
    for (const tabId of ['ir', 'decay', 'stereo', 'density', 'diagnostics']) {
      await panel.locator(`[data-testid="analysis-tab-${tabId}"]`).click();
      await page.waitForTimeout(120);
      visitedTabs.push(tabId);
    }

    // Stereo-matrix mode run (1s)
    await panel.locator('[data-testid="analysis-semantics-select"]').selectOption('legacy_jacobi_1sample');
    await panel.locator('select').nth(1).selectOption('1');
    await panel.locator('select').nth(2).selectOption('stereo-matrix');
    await panel.locator('[data-testid="run-acoustic-analysis"]').click();
    await panel.locator('[data-testid="analysis-tab-stereo"]').click();
    await page.waitForSelector('text=2x2 Transfer Matrix Crosstalk', { timeout: 30000 });
    const stereoMatrixRendered = await panel.locator('text=2x2 Transfer Matrix Crosstalk').isVisible();

    // Nonlinear mode (Output Limiter ON)
    await panel.locator('select').nth(2).selectOption('dual-mono');
    await panel.locator('select').nth(4).selectOption('on');
    await panel.locator('[data-testid="run-acoustic-analysis"]').click();
    await page.waitForSelector('text=NONLINEAR', { timeout: 30000 });
    const nonlinearBadgeVisible = await panel.locator('text=NONLINEAR').first().isVisible();
    const validityBadgeVisible = await panel.locator('[data-testid="measurement-validity-badge"]').isVisible();

    await panel.locator('[data-testid="analysis-tab-overview"]').click();
    await panel.locator('input[placeholder*="Snapshot label"]').fill('FDN Limiter ON B');
    await panel.locator('[data-testid="save-analysis-snapshot"]').click();
    await page.waitForTimeout(150);

    // Reset limiter to OFF and run Direct Legacy × Causal comparison + verify Audible A/B controls!
    await panel.locator('select').nth(4).selectOption('off');
    await panel.locator('[data-testid="compare-legacy-vs-causal"]').click();
    await page.waitForSelector('[data-testid="legacy-vs-causal-section"]', { timeout: 30000 });
    const legacyVsCausalCardVisible = await panel.locator('[data-testid="legacy-vs-causal-section"]').isVisible();
    const audibleAbControlsVisible = await panel.locator('[data-testid="audible-ab-controls"]').isVisible();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(screenshotDir, 'm2-3-legacy-vs-causal.png') });

    const exploratoryWarningVisible = await panel.locator('text=Exploratory Comparison Only').isVisible().catch(() => false);
    const snapshotSummary = await page.evaluate(() => {
      const snaps = window.__candlesRuntime.useStore.getState().analysisSnapshots;
      return {
        count: snaps.length,
        allV2Reproducible: snaps.every((s) => s.snapshotVersion === 2 && s.kind === 'reproducible' && Boolean(s.normalizedGraph)),
        hasCausalSnapshotWithIR: snaps.some((s) => s.provenance.temporalSemantics === 'causal_topological_v1' && Boolean(s.compiledIR)),
        editorNodeIdsBeforeRerun: window.__candlesRuntime.useStore.getState().nodes.map((n) => n.id),
      };
    });

    const rerunButtons = panel.locator('[data-testid^="rerun-snapshot-"]');
    const rerunBtnCount = await rerunButtons.count();
    let snapshotRerunOk = false;
    if (rerunBtnCount > 0) {
      await rerunButtons.last().click();
      await page.waitForTimeout(250);
      const noticeText = (await panel.locator('text=Re-ran "').first().textContent().catch(() => '')) || '';
      const editorIdsAfter = await page.evaluate(() =>
        window.__candlesRuntime.useStore.getState().nodes.map((n) => n.id),
      );
      snapshotRerunOk =
        noticeText.includes('sig: exact') &&
        JSON.stringify(editorIdsAfter) === JSON.stringify(snapshotSummary.editorNodeIdsBeforeRerun);
    }
    await page.screenshot({ path: path.join(screenshotDir, 'm1-3-1-compare.png') });

    await page.locator('button[aria-label="Close analysis panel"]').click();
    await page.waitForTimeout(150);

    // ------------------------------------------------------------------
    // 4f. Project Persistence, Pre-M2.3 Strict Legacy Load & Explicit Causal Migration Modal
    // ------------------------------------------------------------------
    await page.locator('button[title="Presets"]').click();
    await page.waitForSelector('button:has-text("Projects")', { timeout: 5000 });
    await page.locator('button:has-text("Projects")').click();
    await page.waitForTimeout(150);
    await page.locator('input[placeholder*="Project name"]').first().fill('M2.3 Qualified FDN Project');
    await page.locator('button:has-text("Save")').first().click();
    await page.waitForTimeout(200);
    const savedProjectVisible = await page.locator('text=M2.3 Qualified FDN Project').first().isVisible().catch(() => false);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-3-1-projects.png') });

    const importChecks = await page.evaluate(async () => {
      const { useStore } = window.__candlesRuntime;
      return {
        beforePreset: useStore.getState().currentPresetName,
        beforeNodeCount: useStore.getState().nodes.length,
      };
    });

    const fileInput = page.locator('input[type="file"][accept*=".json"]').first();
    await fileInput.setInputFiles({
      name: 'invalid_project.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, metadata: { name: 'Bad' }, graph: { nodes: [], edges: [] }, analysisSettings: { sampleRate: -500, durationSec: 99999 } }), 'utf8'),
    });
    await page.waitForTimeout(200);
    const invalidImportRejectedAtomically = await page.evaluate((before) => {
      const st = window.__candlesRuntime.useStore.getState();
      return st.currentPresetName === before.beforePreset && st.nodes.length === before.beforeNodeCount;
    }, importChecks);

    // Import pre-M2.3 legacy project (strip executionConfig & set legacy semantics) -> MUST load strictly as legacy!
    const validJsonText = await page.evaluate(() => {
      const raw = localStorage.getItem('candles_projects_v1');
      if (!raw) return null;
      const arr = JSON.parse(raw);
      return arr[0] ? JSON.stringify(arr[0], null, 2) : null;
    });
    let validImportReloadOk = false;
    let preM23LoadedStrictlyAsLegacy = false;
    if (validJsonText) {
      const modified = JSON.parse(validJsonText);
      modified.metadata.name = 'Imported Pre-M2.3 Legacy Project';
      modified.metadata.temporalSemantics = 'legacy_jacobi_1sample';
      delete modified.executionConfig;
      await fileInput.setInputFiles({
        name: 'pre_m23_legacy.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(modified), 'utf8'),
      });
      await page.waitForTimeout(300);
      const stAfter = await page.evaluate(() => {
        const st = window.__candlesRuntime.useStore.getState();
        return { name: st.currentPresetName, engine: st.runtimeEngine };
      });
      validImportReloadOk = stAfter.name === 'Imported Pre-M2.3 Legacy Project';
      preM23LoadedStrictlyAsLegacy = stAfter.engine === 'legacy_jacobi_1sample';
    }

    // Close presets drawer & test explicit Upgrade to Causal Migration Modal
    await page.evaluate(() => window.__candlesRuntime.useStore.getState().setPresetsOpen(false));
    await page.waitForTimeout(150);
    await page.locator('[data-testid="topbar-upgrade-causal-btn"]').click();
    await page.waitForSelector('[data-testid="causal-migration-modal"]', { timeout: 5000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(screenshotDir, 'm2-3-migration-modal.png') });
    await page.locator('[data-testid="migration-confirm-causal"]').click();
    await page.waitForFunction(() => {
      const st = window.__candlesRuntime?.useStore?.getState?.();
      return Boolean(st && st.runtimeEngine === 'causal_topological_v1');
    }, { timeout: 10000 });
    const explicitMigrationModalOk = await page.evaluate(
      () => window.__candlesRuntime.useStore.getState().runtimeEngine === 'causal_topological_v1',
    );

    // ------------------------------------------------------------------
    // 4g. Compiler Inspector Drawer (M2.3 Runtime Banner + Cycle Highlight)
    // ------------------------------------------------------------------
    await selectPreset(page, '4x4 FDN Reverb');
    await page.locator('[data-testid="topbar-compiler-button"]').click();
    await page.waitForSelector('[data-testid="compiler-inspector-drawer"]', { timeout: 10000 });
    const runtimeBannerText = (await page.locator('[data-testid="compiler-runtime-banner"]').textContent()) || '';
    const runtimeBannerVisible = runtimeBannerText.includes('Selected:') && runtimeBannerText.includes('Active Worklet:');

    const compilerTabsVisited = [];
    for (const tab of ['overview', 'schedule', 'resources', 'diagnostics']) {
      await page.locator(`[data-testid="compiler-tab-${tab}"]`).click();
      await page.waitForTimeout(120);
      compilerTabsVisited.push(tab);
    }
    await page.locator('[data-testid="compiler-tab-overview"]').click();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(screenshotDir, 'm2-1-compiler-inspector.png') });

    await page.evaluate(() => {
      const st = window.__candlesRuntime.useStore.getState();
      const d1 = st.nodes.find((n) => n.id === 'd1');
      if (d1) st.updateNodeData(d1.id, { bypassed: true });
    });
    await page.waitForTimeout(150);
    await page.locator('[data-testid="compiler-run-button"]').click();
    await page.waitForTimeout(150);
    await page.locator('[data-testid="compiler-tab-diagnostics"]').click();
    await page.waitForTimeout(150);
    const cycleItemVisible = await page.locator('[data-testid="compiler-algebraic-cycle-item"]').first().isVisible().catch(() => false);
    const canvasCycleTagCount = await page.locator('[data-testid^="algebraic-cycle-node-tag-"]').count();
    await page.screenshot({ path: path.join(screenshotDir, 'm2-1-compiler-cycle.png') });

    await page.evaluate(() => {
      const st = window.__candlesRuntime.useStore.getState();
      const d1 = st.nodes.find((n) => n.id === 'd1');
      if (d1) st.updateNodeData(d1.id, { bypassed: false });
      st.compileActiveGraph();
      st.setCompilerOpen(false);
    });
    await page.waitForTimeout(120);
    const compilerInspectorOk =
      runtimeBannerVisible &&
      compilerTabsVisited.length === 4 &&
      cycleItemVisible &&
      canvasCycleTagCount > 0;

    // ------------------------------------------------------------------
    // 4h. M3.1 Diffusion Designer & Diffusion Lab Presets Qualification
    // ------------------------------------------------------------------
    const nodeCountBeforeDesigner = await page.evaluate(
      () => window.__candlesRuntime.useStore.getState().nodes.length,
    );
    await page.locator('[data-testid="topbar-diffusion-button"]').click();
    await page.waitForSelector('[data-testid="diffusion-designer-panel"]', { timeout: 10000 });
    await page.locator('[data-testid="diffusion-generate-btn"]').click();
    await page.waitForTimeout(250);
    const nodeCountAfterGenerate = await page.evaluate(
      () => window.__candlesRuntime.useStore.getState().nodes.length,
    );
    const designerNonMutatingOnGenerate = nodeCountAfterGenerate === nodeCountBeforeDesigner;
    await page.screenshot({ path: path.join(screenshotDir, 'm3-1-diffusion-designer.png') });

    // Equal-Memory Lab tab
    await page.locator('[data-testid="diffusion-tab-equalMemory"]').click();
    await page.waitForTimeout(400);
    const eqMemText = (await page.locator('[data-testid="diffusion-designer-panel"]').textContent()) || '';
    const eqMemRendered = eqMemText.includes('KiB') && eqMemText.includes('Delay RAM');
    await page.screenshot({ path: path.join(screenshotDir, 'm3-1-diffusion-eqmem.png') });

    // Bounded Parameter Sweep & Pareto tab
    await page.locator('[data-testid="diffusion-tab-sweep"]').click();
    await page.waitForTimeout(200);
    await page.locator('[data-testid="diffusion-sweep-run-btn"]').click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="diffusion-designer-panel"]');
      const txt = el?.textContent || '';
      return txt.includes('FRONT') && txt.includes('JSON') && txt.includes('CSV');
    }, { timeout: 30000 });
    await page.waitForTimeout(200);
    const sweepText = (await page.locator('[data-testid="diffusion-designer-panel"]').textContent()) || '';
    const sweepParetoRendered = sweepText.includes('FRONT') && sweepText.includes('JSON') && sweepText.includes('CSV');
    await page.screenshot({ path: path.join(screenshotDir, 'm3-1-diffusion-sweep.png') });

    // Return to Generator tab & explicitly Insert into Graph + Undo check
    await page.locator('[data-testid="diffusion-tab-generator"]').click();
    await page.waitForTimeout(150);
    await page.locator('[data-testid="diffusion-insert-graph-btn"]').click();
    await page.waitForTimeout(250);
    const afterInsert = await page.evaluate(() => {
      const st = window.__candlesRuntime.useStore.getState();
      return { nodeCount: st.nodes.length, engine: st.runtimeEngine };
    });
    const insertSubgraphOk =
      afterInsert.nodeCount > nodeCountBeforeDesigner && afterInsert.engine === 'causal_topological_v1';
    await page.evaluate(() => {
      const st = window.__candlesRuntime.useStore.getState();
      st.undo();
      st.setDiffusionDesignerOpen(false);
    });
    await page.waitForTimeout(200);

    // Diffusion Lab 7 Experimental Presets tab + real Causal AudioWorklet check
    await page.locator('button[title="Presets"]').click();
    await page.waitForSelector('[data-testid="presets-tab-diffusion-lab"]', { timeout: 5000 });
    await page.locator('[data-testid="presets-tab-diffusion-lab"]').click();
    await page.waitForTimeout(200);
    const diffusionLabPresetCount = await page.locator('[data-testid^="diffusion-preset-"]').count();
    await page.screenshot({ path: path.join(screenshotDir, 'm3-1-diffusion-lab-drawer.png') });

    const diffusionLabChecks = {};
    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.resumeContext();
    });
    for (const presetId of ['m31-memory-constrained-reverb', 'm31-fdn4-diffusion-lab']) {
      if (!(await page.locator(`[data-testid="diffusion-preset-${presetId}"]`).isVisible().catch(() => false))) {
        await page.locator('button[title="Presets"]').click();
        await page.waitForSelector('[data-testid="presets-tab-diffusion-lab"]', { timeout: 5000 });
        await page.locator('[data-testid="presets-tab-diffusion-lab"]').click();
        await page.waitForTimeout(150);
      }
      await page.locator(`[data-testid="diffusion-preset-${presetId}"]`).click();
      await page.waitForFunction(() => {
        const st = window.__candlesRuntime?.audioEngine?.getRuntimeStatus?.();
        return Boolean(st && st.activeEngine === 'causal_topological_v1' && st.runtimeState === 'ACTIVE');
      }, { timeout: 15000 });

      const check = await page.evaluate(async () => {
        const { audioEngine, useStore } = window.__candlesRuntime;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await audioEngine.resumeContext();
        let observedPeak = 0;
        const listener = (l, r) => { observedPeak = Math.max(observedPeak, l, r); };
        audioEngine.peakListeners.push(listener);
        audioEngine.playTestImpulse();
        await sleep(350);
        const idx = audioEngine.peakListeners.indexOf(listener);
        if (idx >= 0) audioEngine.peakListeners.splice(idx, 1);
        const diag = await audioEngine.requestWorkletDiagnostics(3000);
        const status = audioEngine.getRuntimeStatus();
        return {
          presetName: useStore.getState().currentPresetName,
          activeEngine: status.activeEngine,
          runtimeState: status.runtimeState,
          observedPeak: Number(observedPeak.toFixed(6)),
          faultCount: diag?.performance?.faultCount ?? status.performance?.faultCount ?? 0,
          memoryBytes: diag?.performance?.memoryBytes ?? status.performance?.memoryBytes ?? 0,
        };
      });
      diffusionLabChecks[presetId] = check;
    }
    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.suspendContext();
    });
    await page.screenshot({ path: path.join(screenshotDir, 'm3-1-diffusion-lab-preset.png') });

    const allDiffusionLabAudioOk = Object.values(diffusionLabChecks).every(
      (c) => c.activeEngine === 'causal_topological_v1' && c.runtimeState === 'ACTIVE' && c.observedPeak > 0 && c.faultCount === 0,
    );
    const m31BrowserOk =
      rootFaviconStatus === 200 &&
      ghFaviconStatus === 200 &&
      publicFailedRequests.length === 0 &&
      ghFailedRequests.length === 0 &&
      designerNonMutatingOnGenerate &&
      eqMemRendered &&
      sweepParetoRendered &&
      insertSubgraphOk &&
      diffusionLabPresetCount === 7 &&
      allDiffusionLabAudioOk;

    // 4i. M3.2 True Stereo FDN Designer, Matrix Inspector, Energy Flow, Worker Sweep, TopBar Zero-Overlap & Stereo FDN Presets
    const topBarOverlapCount = await page.evaluate(() => {
      const header = document.querySelector('header');
      if (!header) return -1;
      const items = Array.from(header.querySelectorAll('button, select')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      let overlaps = 0;
      for (let i = 0; i < items.length; i++) {
        const a = items[i].getBoundingClientRect();
        for (let j = i + 1; j < items.length; j++) {
          const b = items[j].getBoundingClientRect();
          if (a.right > b.left + 1 && b.right > a.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1) {
            overlaps++;
          }
        }
      }
      return overlaps;
    });

    await page.locator('[data-testid="topbar-fdn-button"]').click();
    await page.waitForSelector('[data-testid="fdn-designer-panel"]', { timeout: 8000 });
    await page.waitForTimeout(300);

    const nodesBeforeFdnGen = await page.evaluate(() => window.__candlesRuntime.useStore.getState().nodes.length);
    await page.locator('[data-testid="fdn-generate-btn"]').click();
    await page.waitForTimeout(300);
    const nodesAfterFdnGen = await page.evaluate(() => window.__candlesRuntime.useStore.getState().nodes.length);
    const fdnDesignerNonMutating = nodesBeforeFdnGen === nodesAfterFdnGen;
    await page.screenshot({ path: path.join(screenshotDir, 'm3-2-fdn-designer.png') });

    // Matrix Inspector tab: edit cell A[0,0] explicitly (must NOT silently normalize), then Project Orthogonal
    await page.locator('[data-testid="fdn-tab-matrix"]').click();
    await page.waitForSelector('[data-testid="fdn-diag-ortho-err"]', { timeout: 5000 });
    await page.locator('[data-testid="fdn-matrix-edit-toggle"]').click();
    await page.waitForSelector('[data-testid="matrix-a-cell-0-0"]', { timeout: 5000 });
    await page.locator('[data-testid="matrix-a-cell-0-0"]').fill('1.35');
    await page.locator('[data-testid="matrix-a-cell-0-0"]').dispatchEvent('change');
    await page.waitForTimeout(250);
    const orthoErrAfterEditText = (await page.locator('[data-testid="fdn-diag-ortho-err"]').textContent())?.trim() || '';
    const orthoErrAfterEdit = Number.parseFloat(orthoErrAfterEditText);
    const customMatrixPreservedVerbatim = Number.isFinite(orthoErrAfterEdit) && orthoErrAfterEdit > 0.1;

    await page.locator('[data-testid="fdn-project-a-btn"]').click();
    await page.waitForTimeout(250);
    const orthoErrAfterProjText = (await page.locator('[data-testid="fdn-diag-ortho-err"]').textContent())?.trim() || '';
    const orthoErrAfterProj = Number.parseFloat(orthoErrAfterProjText);
    const explicitProjectRestoredOrthogonality = Number.isFinite(orthoErrAfterProj) && orthoErrAfterProj < 1e-4;
    await page.screenshot({ path: path.join(screenshotDir, 'm3-2-matrix-inspector.png') });

    // Restore family defaults
    await page.locator('[data-testid="fdn-restore-matrices-btn"]').click();
    await page.waitForTimeout(200);

    // Energy Flow tab: verify mono delay-line energy table renders
    await page.locator('[data-testid="fdn-tab-energy"]').click();
    await page.waitForSelector('[data-testid="fdn-energy-flow-table"]', { timeout: 5000 });
    const energyFlowRowCount = await page.locator('[data-testid="fdn-energy-flow-table"] tbody tr').count();
    await page.screenshot({ path: path.join(screenshotDir, 'm3-2-energy-flow.png') });

    // Experiments tab: Equal-Memory + Web Worker badge + Bounded Sweep
    await page.locator('[data-testid="fdn-tab-experiments"]').click();
    await page.waitForSelector('[data-testid="fdn-run-eq-btn"]', { timeout: 5000 });
    await page.locator('[data-testid="fdn-run-eq-btn"]').click();
    await page.waitForSelector('[data-testid="fdn-eq-table"]', { timeout: 45000 });
    const fdnEqTableRows = await page.locator('[data-testid="fdn-eq-table"] tbody tr').count();
    await page.waitForSelector('[data-testid="fdn-worker-badge"]', { timeout: 5000 });
    const fdnWorkerBadgeText = (await page.locator('[data-testid="fdn-worker-badge"]').textContent())?.trim() || '';

    await page.locator('[data-testid="fdn-run-sweep-btn"]').click();
    await page.waitForSelector('[data-testid="fdn-sweep-table"]', { timeout: 45000 });
    const fdnSweepTableRows = await page.locator('[data-testid="fdn-sweep-table"] tbody tr').count();
    await page.screenshot({ path: path.join(screenshotDir, 'm3-2-experiments.png') });

    // Close FDN Designer, open Presets -> Stereo FDN tab -> verify 7 presets & load Compact Stereo Tank + Stereo FDN-8 Hall
    await page.locator('[data-testid="fdn-designer-close"]').click();
    await page.waitForTimeout(150);

    await page.locator('button[title="Presets"]').click();
    await page.waitForSelector('[data-testid="presets-tab-stereo-fdn"]', { timeout: 5000 });
    await page.locator('[data-testid="presets-tab-stereo-fdn"]').click();
    await page.waitForTimeout(200);
    const stereoFdnPresetCount = await page.locator('[data-testid^="stereo-fdn-preset-"]').count();
    await page.screenshot({ path: path.join(screenshotDir, 'm3-2-stereo-fdn-presets.png') });

    const stereoFdnPresetChecks = {};
    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.resumeContext();
    });
    for (const presetId of ['m32-compact-stereo-tank', 'm32-dense-eight']) {
      if (!(await page.locator(`[data-testid="stereo-fdn-preset-${presetId}"]`).isVisible().catch(() => false))) {
        await page.locator('button[title="Presets"]').click();
        await page.waitForSelector('[data-testid="presets-tab-stereo-fdn"]', { timeout: 5000 });
        await page.locator('[data-testid="presets-tab-stereo-fdn"]').click();
        await page.waitForTimeout(150);
      }
      await page.locator(`[data-testid="stereo-fdn-preset-${presetId}"]`).click();
      await page.waitForFunction(() => {
        const st = window.__candlesRuntime?.audioEngine?.getRuntimeStatus?.();
        return Boolean(st && st.activeEngine === 'causal_topological_v1' && st.runtimeState === 'ACTIVE');
      }, { timeout: 15000 });

      const check = await page.evaluate(async () => {
        const { audioEngine, useStore } = window.__candlesRuntime;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await audioEngine.resumeContext();
        let observedPeak = 0;
        const listener = (l, r) => { observedPeak = Math.max(observedPeak, l, r); };
        audioEngine.peakListeners.push(listener);
        audioEngine.playTestImpulse();
        await sleep(350);
        const idx = audioEngine.peakListeners.indexOf(listener);
        if (idx >= 0) audioEngine.peakListeners.splice(idx, 1);
        const diag = await audioEngine.requestWorkletDiagnostics(3000);
        const status = audioEngine.getRuntimeStatus();
        return {
          presetName: useStore.getState().currentPresetName,
          activeEngine: status.activeEngine,
          runtimeState: status.runtimeState,
          observedPeak: Number(observedPeak.toFixed(6)),
          faultCount: diag?.performance?.faultCount ?? status.performance?.faultCount ?? 0,
          memoryBytes: diag?.performance?.memoryBytes ?? status.performance?.memoryBytes ?? 0,
        };
      });
      stereoFdnPresetChecks[presetId] = check;
    }
    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.suspendContext();
    });

    const allStereoFdnAudioOk = Object.values(stereoFdnPresetChecks).every(
      (c) => c.activeEngine === 'causal_topological_v1' && c.runtimeState === 'ACTIVE' && c.observedPeak > 0 && c.faultCount === 0,
    );
    const m32BrowserOk =
      topBarOverlapCount === 0 &&
      fdnDesignerNonMutating &&
      customMatrixPreservedVerbatim &&
      explicitProjectRestoredOrthogonality &&
      energyFlowRowCount === 4 &&
      fdnWorkerBadgeText.includes('WORKER') &&
      fdnEqTableRows >= 5 &&
      fdnSweepTableRows >= 4 &&
      stereoFdnPresetCount === 7 &&
      allStereoFdnAudioOk;

    // ------------------------------------------------------------------
    // 4j. M3.3 Frequency-Dependent Absorption Lab Presets & Calibration Designer
    // ------------------------------------------------------------------
    await page.locator('button[title="Presets"]').click();
    await page.waitForSelector('[data-testid="presets-tab-absorption-lab"]', { timeout: 5000 });
    await page.locator('[data-testid="presets-tab-absorption-lab"]').click();
    await page.waitForTimeout(220);
    const absorptionLabPresetCount = await page.locator('[data-testid^="absorption-preset-"]').count();
    await page.screenshot({ path: path.join(screenshotDir, 'm3-3-presets-lab.png') });

    const absorptionPresetChecks = {};
    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.resumeContext();
    });
    for (const presetId of ['m33-compact-signature-candidate', 'm33-dark-ambient']) {
      if (!(await page.locator(`[data-testid="absorption-preset-${presetId}"]`).isVisible().catch(() => false))) {
        await page.locator('button[title="Presets"]').click();
        await page.waitForSelector('[data-testid="presets-tab-absorption-lab"]', { timeout: 5000 });
        await page.locator('[data-testid="presets-tab-absorption-lab"]').click();
        await page.waitForTimeout(150);
      }
      await page.locator(`[data-testid="absorption-preset-${presetId}"]`).click();
      await page.waitForFunction(() => {
        const st = window.__candlesRuntime?.audioEngine?.getRuntimeStatus?.();
        return Boolean(st && st.activeEngine === 'causal_topological_v1' && st.runtimeState === 'ACTIVE');
      }, { timeout: 15000 });

      const check = await page.evaluate(async () => {
        const { audioEngine, useStore } = window.__candlesRuntime;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await audioEngine.resumeContext();
        let observedPeak = 0;
        const listener = (l, r) => { observedPeak = Math.max(observedPeak, l, r); };
        audioEngine.peakListeners.push(listener);
        audioEngine.playTestImpulse();
        await sleep(350);
        const idx = audioEngine.peakListeners.indexOf(listener);
        if (idx >= 0) audioEngine.peakListeners.splice(idx, 1);
        const diag = await audioEngine.requestWorkletDiagnostics(3000);
        const status = audioEngine.getRuntimeStatus();
        return {
          presetName: useStore.getState().currentPresetName,
          activeEngine: status.activeEngine,
          runtimeState: status.runtimeState,
          observedPeak: Number(observedPeak.toFixed(6)),
          faultCount: diag?.performance?.faultCount ?? status.performance?.faultCount ?? 0,
          memoryBytes: diag?.performance?.memoryBytes ?? status.performance?.memoryBytes ?? 0,
        };
      });
      absorptionPresetChecks[presetId] = check;
    }
    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.suspendContext();
    });

    const allAbsorptionLabAudioOk = Object.values(absorptionPresetChecks).every(
      (c) => c.activeEngine === 'causal_topological_v1' && c.runtimeState === 'ACTIVE' && c.observedPeak > 0 && c.faultCount === 0,
    );

    // Open FDN Designer -> Absorption & Calibration tab
    await page.locator('[data-testid="topbar-fdn-button"]').click();
    await page.waitForSelector('[data-testid="fdn-designer-panel"]', { timeout: 8000 });
    await page.locator('[data-testid="fdn-tab-absorption"]').click();
    await page.waitForSelector('[data-testid="absorption-calibration-tab"]', { timeout: 5000 });
    await page.waitForTimeout(250);

    const rt60PlotVisible = await page.locator('[data-testid="absorption-rt60-plot"]').isVisible();
    const perLinePlotVisible = await page.locator('[data-testid="absorption-perline-plot"]').isVisible();
    const stabilityCardVisible = await page.locator('[data-testid="absorption-stability-card"]').isVisible();

    // Switch to Advanced mode and verify topology selector renders
    await page.locator('[data-testid="absorption-view-advanced"]').click();
    await page.waitForTimeout(180);
    const advancedModeSelectorVisible = await page.locator('[data-testid="absorption-mode-select"]').isVisible();
    const advancedTopologySelectorVisible = await page.locator('[data-testid="absorption-topology-select"]').isVisible();
    await page.screenshot({ path: path.join(screenshotDir, 'm3-3-absorption-tab.png') });

    // Switch to THREE_BAND_RT60 and trigger real off-main-thread Worker calibration!
    await page.locator('[data-testid="absorption-mode-select"]').selectOption('THREE_BAND_RT60');
    await page.waitForTimeout(150);
    const canvasNodesBeforeCal = await page.evaluate(() => window.__candlesRuntime.useStore.getState().nodes.length);
    await page.locator('[data-testid="absorption-calibrate-btn"]').click();
    await page.waitForSelector('[data-testid="absorption-calibration-results"]', { timeout: 45000 });
    await page.waitForTimeout(250);
    const canvasNodesAfterCal = await page.evaluate(() => window.__candlesRuntime.useStore.getState().nodes.length);
    const calibrationNonMutatingUntilApply = canvasNodesBeforeCal === canvasNodesAfterCal;
    const calibrationResultsText = (await page.locator('[data-testid="absorption-calibration-results"]').textContent()) || '';
    const calibrationApplyBtnVisible = await page.locator('[data-testid="absorption-apply-calibrated-btn"]').isVisible();

    // Scroll calibration card into view for crystal-clear screenshot inspection
    await page.locator('[data-testid="absorption-calibration-card"]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(screenshotDir, 'm3-3-calibration-results.png') });

    await page.locator('[data-testid="fdn-designer-close"]').click();
    await page.waitForTimeout(150);

    const m33BrowserOk =
      absorptionLabPresetCount === 8 &&
      allAbsorptionLabAudioOk &&
      rt60PlotVisible &&
      perLinePlotVisible &&
      stabilityCardVisible &&
      advancedModeSelectorVisible &&
      advancedTopologySelectorVisible &&
      calibrationNonMutatingUntilApply &&
      calibrationResultsText.length > 20 &&
      calibrationApplyBtnVisible;

    // ------------------------------------------------------------------
    // 4k. M3.4 Advanced Modulation & Fractional Delay Browser Qualification
    // ------------------------------------------------------------------
    await page.locator('button[title="Presets"]').click();
    await page.waitForSelector('[data-testid="presets-tab-modulation-lab"]', { timeout: 6000 });
    await page.locator('[data-testid="presets-tab-modulation-lab"]').click();
    await page.waitForTimeout(200);

    const modLabPresetCount = await page.locator('[data-testid^="modulation-preset-"]').count();
    const modLabPendingVisible = await page.locator('text=LISTENING_QUALIFICATION_PENDING').first().isVisible();
    await page.screenshot({ path: path.join(screenshotDir, 'm3-4-mod-presets.png') });

    // Load 3 representative M3.4 LTV presets & verify real Causal AudioWorklet audio + 0 faults
    const modPresetChecks = {};
    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.resumeContext();
    });
    for (const presetId of [
      'm34-compact-signature-organic',
      'm34-compact-signature-drift',
      'm34-compact-signature-eco',
    ]) {
      const btn = page.locator(`[data-testid="modulation-preset-${presetId}"]`);
      if (!(await btn.isVisible().catch(() => false))) {
        await page.locator('button[title="Presets"]').click();
        await page.waitForSelector('[data-testid="presets-tab-modulation-lab"]', { timeout: 6000 });
        await page.locator('[data-testid="presets-tab-modulation-lab"]').click();
        await page.waitForTimeout(150);
      }
      await btn.click();
      await page.waitForFunction(() => {
        const st = window.__candlesRuntime?.audioEngine?.getRuntimeStatus?.();
        return Boolean(st && st.activeEngine === 'causal_topological_v1' && st.runtimeState === 'ACTIVE');
      }, { timeout: 15000 });

      const check = await page.evaluate(async () => {
        const { audioEngine, useStore } = window.__candlesRuntime;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await audioEngine.resumeContext();
        let observedPeak = 0;
        const listener = (l, r) => { observedPeak = Math.max(observedPeak, l, r); };
        audioEngine.peakListeners.push(listener);
        audioEngine.playTestImpulse();
        await sleep(320);
        const idx = audioEngine.peakListeners.indexOf(listener);
        if (idx >= 0) audioEngine.peakListeners.splice(idx, 1);
        const diag = await audioEngine.requestWorkletDiagnostics(3000);
        const status = audioEngine.getRuntimeStatus();
        return {
          presetName: useStore.getState().currentPresetName,
          activeEngine: status.activeEngine,
          runtimeState: status.runtimeState,
          observedPeak: Number(observedPeak.toFixed(6)),
          faultCount: diag?.performance?.faultCount ?? status.performance?.faultCount ?? 0,
          memoryBytes: diag?.performance?.memoryBytes ?? status.performance?.memoryBytes ?? 0,
        };
      });
      modPresetChecks[presetId] = check;
    }
    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.suspendContext();
    });

    const allModLabAudioOk = Object.values(modPresetChecks).every(
      (c) => c.activeEngine === 'causal_topological_v1' && c.runtimeState === 'ACTIVE' && c.observedPeak > 0 && c.faultCount === 0,
    );

    // Open FDN Designer -> Modulation tab
    await page.locator('[data-testid="topbar-fdn-button"]').click();
    await page.waitForSelector('[data-testid="fdn-designer-panel"]', { timeout: 8000 });
    await page.locator('[data-testid="fdn-tab-modulation"]').click();
    await page.waitForSelector('[data-testid="modulation-designer-tab"]', { timeout: 5000 });
    await page.waitForTimeout(220);

    // Activate Organic character so trajectory preview & pitch metrics populate
    await page.locator('[data-testid="mod-char-organic"]').click();
    await page.waitForTimeout(180);

    const modTrajectoryVisible = await page.locator('[data-testid="mod-trajectory-inspector"]').isVisible();
    const modTrajectoryBadgeText = (await page.locator('[data-testid="mod-trajectory-source-badge"]').textContent()) || '';
    const modResourcesCardVisible = await page.locator('[data-testid="mod-resources-safety-card"]').isVisible();

    // Verify ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL warning banner appears on opt-in
    await page.locator('[data-testid="mod-interp-select"]').first().selectOption('allpassExperimental');
    await page.waitForTimeout(150);
    const allpassBannerVisible = await page.locator('[data-testid="mod-allpass-experimental-banner"]').isVisible();
    await page.locator('[data-testid="mod-interp-select"]').first().selectOption('cubic');
    await page.waitForTimeout(150);

    // Run off-main-thread Worker LTV Analysis
    await page.locator('[data-testid="mod-run-analyze-btn"]').click();
    await page.waitForSelector('[data-testid="mod-analyze-results"]', { timeout: 45000 });
    await page.waitForTimeout(220);
    const modAnalyzeResultsVisible = await page.locator('[data-testid="mod-analyze-results"]').isVisible();
    await page.screenshot({ path: path.join(screenshotDir, 'm3-4-mod-designer.png') });

    // Run off-main-thread Worker 12-pt Pareto Sweep
    await page.locator('[data-testid="mod-run-sweep-btn"]').click();
    await page.waitForSelector('[data-testid="mod-sweep-table"]', { timeout: 60000 });
    await page.waitForTimeout(220);
    const modSweepRowCount = await page.locator('[data-testid="mod-sweep-table"] tbody tr').count();
    await page.locator('[data-testid="mod-sweep-results"]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(screenshotDir, 'm3-4-mod-sweep.png') });

    // Explicitly apply candidate to canvas
    await page.locator('[data-testid="mod-apply-canvas-btn"]').click();
    await page.waitForTimeout(200);
    const modApplyBtnWorked = await page.evaluate(() => {
      const nodes = window.__candlesRuntime.useStore.getState().nodes;
      return nodes.some((n) => n.type === 'stereoFdn' && Number(n.data?.params?.modulationEnabled?.value ?? 0) === 1);
    });

    await page.locator('[data-testid="fdn-designer-close"]').click();
    await page.waitForTimeout(150);

    const m34BrowserOk =
      modLabPresetCount === 7 &&
      modLabPendingVisible &&
      allModLabAudioOk &&
      modTrajectoryVisible &&
      modTrajectoryBadgeText.includes('THEORETICAL') &&
      modResourcesCardVisible &&
      allpassBannerVisible &&
      modAnalyzeResultsVisible &&
      modSweepRowCount >= 4 &&
      modApplyBtnWorked;

    // ------------------------------------------------------------------
    // 4l. M3.5 Signature Series, Musical Controls & Listening Qualification
    // ------------------------------------------------------------------
    await page.locator('button[title="Presets"]').click();
    await page.waitForSelector('[data-testid="presets-tab-signature-series"]', { timeout: 5000 });
    await page.locator('[data-testid="presets-tab-signature-series"]').click();
    await page.waitForTimeout(200);
    const sigSeriesPresetCount = await page.locator('[data-testid^="signature-preset-"]').count();
    await page.screenshot({ path: path.join(screenshotDir, 'm3-5-signature-presets.png') });

    const sigSeriesChecks = {};
    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.resumeContext();
    });
    for (const presetId of ['sig-v1-selective', 'sig-micro-16k', 'velvet-v1-standard', 'horizon-v1-balanced']) {
      if (!(await page.locator(`[data-testid="signature-preset-${presetId}"]`).isVisible().catch(() => false))) {
        await page.locator('button[title="Presets"]').click();
        await page.waitForSelector('[data-testid="presets-tab-signature-series"]', { timeout: 5000 });
        await page.locator('[data-testid="presets-tab-signature-series"]').click();
        await page.waitForTimeout(150);
      }
      await page.locator(`[data-testid="signature-preset-${presetId}"]`).click();
      await page.waitForFunction(() => {
        const st = window.__candlesRuntime?.audioEngine?.getRuntimeStatus?.();
        return Boolean(st && st.activeEngine === 'causal_topological_v1' && st.runtimeState === 'ACTIVE');
      }, { timeout: 15000 });

      const check = await page.evaluate(async () => {
        const { audioEngine, useStore } = window.__candlesRuntime;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await audioEngine.resumeContext();
        let observedPeak = 0;
        const listener = (l, r) => { observedPeak = Math.max(observedPeak, l, r); };
        audioEngine.peakListeners.push(listener);
        audioEngine.playTestImpulse();
        await sleep(350);
        const idx = audioEngine.peakListeners.indexOf(listener);
        if (idx >= 0) audioEngine.peakListeners.splice(idx, 1);
        const diag = await audioEngine.requestWorkletDiagnostics(3000);
        const status = audioEngine.getRuntimeStatus();
        return {
          presetName: useStore.getState().currentPresetName,
          activeEngine: status.activeEngine,
          runtimeState: status.runtimeState,
          observedPeak: Number(observedPeak.toFixed(6)),
          faultCount: diag?.performance?.faultCount ?? status.performance?.faultCount ?? 0,
          memoryBytes: diag?.performance?.memoryBytes ?? status.performance?.memoryBytes ?? 0,
        };
      });
      sigSeriesChecks[presetId] = check;
    }

    // Re-load Signature Selective and inspect Musical Controls in Properties drawer
    await page.locator('button[title="Presets"]').click();
    await page.waitForSelector('[data-testid="presets-tab-signature-series"]', { timeout: 5000 });
    await page.locator('[data-testid="presets-tab-signature-series"]').click();
    await page.waitForTimeout(150);
    await page.locator('[data-testid="signature-preset-sig-v1-selective"]').click();
    await page.waitForTimeout(300);

    await page.evaluate(() => {
      const st = window.__candlesRuntime.useStore.getState();
      const fdn = st.nodes.find((n) => n.type === 'stereoFdn');
      if (fdn) {
        st.setSelectedNode(fdn);
        st.setPropertiesOpen(true);
      }
    });
    await page.waitForSelector('[data-testid="properties-mode-musical"]', { timeout: 5000 });
    await page.locator('[data-testid="properties-mode-musical"]').click();
    await page.waitForSelector('[data-testid="musical-controls-panel"]', { timeout: 5000 });
    const musicalControlsVisible = await page.locator('[data-testid="musical-controls-panel"]').isVisible();
    const musicalMixLawVisible = await page.locator('[data-testid="musical-mix-law"]').isVisible();
    const musicalFreezeVisible = await page.locator('[data-testid="musical-control-freeze"]').isVisible();
    await page.locator('[data-testid="musical-control-freeze"]').click();
    await page.waitForTimeout(180);
    await page.locator('[data-testid="musical-control-freeze"]').click();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(screenshotDir, 'm3-5-musical-controls.png') });

    // Switch back to Advanced mode briefly to confirm non-breaking preservation
    await page.locator('[data-testid="properties-mode-advanced"]').click();
    await page.waitForTimeout(150);
    const advancedModeRestored = !(await page.locator('[data-testid="musical-controls-panel"]').isVisible().catch(() => false));
    await page.evaluate(() => {
      const st = window.__candlesRuntime.useStore.getState();
      st.setSelectedNode(null);
      st.setPropertiesOpen(false);
    });

    // Open Analysis Panel -> Listening tab (8 priority sessions, RMS match, Blind A/B/X, Reference Package export)
    await page.locator('button[title="Acoustic Analysis"]').click();
    await page.waitForSelector('[data-testid="analysis-tab-listening"]', { timeout: 5000 });
    await page.locator('[data-testid="analysis-tab-listening"]').click();
    await page.waitForSelector('[data-testid="listening-qualification-tab"]', { timeout: 5000 });
    const listeningBadgeText = (await page.locator('[data-testid="listening-status-badge"]').textContent())?.trim() || '';
    const listeningSessionCount = await page.locator('[data-testid="listening-session-select"] option').count();

    await page.locator('[data-testid="listening-blind-abx-toggle"]').click();
    await page.waitForTimeout(120);
    await page.locator('[data-testid="listening-render-session-btn"]').click();
    await page.waitForSelector('[data-testid="listening-ab-player"]', { timeout: 20000 });
    const listeningAbPlayerVisible = await page.locator('[data-testid="listening-ab-player"]').isVisible();
    const listeningSlotXVisible = await page.locator('[data-testid="listening-slot-x"]').isVisible();
    const refPackageExportBtnVisible = await page.locator('[data-testid="export-reference-package-btn"]').isVisible();
    await page.screenshot({ path: path.join(screenshotDir, 'm3-5-listening-qualification.png') });

    await page.evaluate(async () => {
      await window.__candlesRuntime.audioEngine.suspendContext();
      window.__candlesRuntime.useStore.getState().setAnalysisOpen(false);
    });

    const allSigSeriesAudioOk = Object.values(sigSeriesChecks).every(
      (c) => c.activeEngine === 'causal_topological_v1' && c.runtimeState === 'ACTIVE' && c.observedPeak > 0 && c.faultCount === 0,
    );
    const m35BrowserOk =
      sigSeriesPresetCount === 12 &&
      allSigSeriesAudioOk &&
      musicalControlsVisible &&
      musicalMixLawVisible &&
      musicalFreezeVisible &&
      advancedModeRestored &&
      listeningBadgeText === 'LISTENING_QUALIFICATION_PENDING' &&
      listeningSessionCount === 8 &&
      listeningAbPlayerVisible &&
      listeningSlotXVisible &&
      refPackageExportBtnVisible;

    await ctx.close();

    const allLegacyPresetsAudioActive = Object.values(presetChecks).every((p) => p.observedPeak > 0);
    const allCausalPresetsAudioActive = Object.values(causalPresetChecks).every(
      (p) => p.observedPeak > 0 && p.activeEngine === 'causal_topological_v1' && p.faultCount === 0,
    );
    const cycleRetentionOk =
      causalHotAndCycleCheck.causalHotParamOk &&
      causalHotAndCycleCheck.activeEngineOnCycle === 'causal_topological_v1' &&
      causalHotAndCycleCheck.activeDiffersFromEditing &&
      causalHotAndCycleCheck.activePlanRevOnCycle === causalHotAndCycleCheck.revBeforeCycle &&
      causalHotAndCycleCheck.retainedPeak > 0;

    const ok =
      publicBridgeHidden &&
      publicPageErrors.length === 0 &&
      publicConsoleErrors.length === 0 &&
      ghPageErrors.length === 0 &&
      ghConsoleErrors.length === 0 &&
      ghFailedRequests.length === 0 &&
      ghPagesWorkerOk &&
      ghPagesCausalWorkletOk &&
      unavailableStorageResilient &&
      pageErrors.length === 0 &&
      consoleErrors.length === 0 &&
      runtimeChecks.workletInitialized &&
      runtimeChecks.paramUpdateUsedFastPath &&
      runtimeChecks.structuralEditOk &&
      runtimeChecks.bypassToggleOk &&
      runtimeChecks.macroCreationOk &&
      runtimeChecks.panicAndRestartOk &&
      runtimeChecks.runtimeFaults.length === 0 &&
      allLegacyPresetsAudioActive &&
      allCausalPresetsAudioActive &&
      cycleRetentionOk &&
      perfMonitorOk &&
      coverageBadgeText.includes('FULL') &&
      stftModesTested.length === 5 &&
      visitedTabs.length === 6 &&
      stereoMatrixRendered &&
      nonlinearBadgeVisible &&
      validityBadgeVisible &&
      legacyVsCausalCardVisible &&
      audibleAbControlsVisible &&
      snapshotSummary.count >= 3 &&
      snapshotSummary.allV2Reproducible &&
      snapshotSummary.hasCausalSnapshotWithIR &&
      snapshotRerunOk &&
      savedProjectVisible &&
      invalidImportRejectedAtomically &&
      validImportReloadOk &&
      preM23LoadedStrictlyAsLegacy &&
      explicitMigrationModalOk &&
      compilerInspectorOk &&
      m31BrowserOk &&
      m32BrowserOk &&
      m33BrowserOk &&
      m34BrowserOk &&
      m35BrowserOk;

    const report = {
      schemaVersion: 1,
      milestone: 'M2.3',
      reportType: 'browser_verification',
      generatedAtIso: startedAt,
      elapsedMs: Date.now() - t0,
      playwrightRuntime: {
        driver: 'playwright_node_api',
        executableSource: execInfo.source,
        executablePath: execInfo.executablePath || 'default',
      },
      ok,
      overallStatus: ok ? 'PASS' : 'FAIL',
      compilerInspector: {
        status: compilerInspectorOk ? 'PASS' : 'FAIL',
        runtimeBannerVisible,
        compilerTabsVisited,
        cycleItemVisible,
        canvasCycleTagCount,
      },
      m23DualEngineQualification: {
        ghPagesCausalWorkletOk,
        causalPresetChecks,
        allCausalPresetsAudioActive,
        causalHotAndCycleCheck,
        cycleRetentionOk,
        perfMonitorOk,
        legacyVsCausalCardVisible,
        audibleAbControlsVisible,
        hasCausalSnapshotWithIR: snapshotSummary.hasCausalSnapshotWithIR,
        preM23LoadedStrictlyAsLegacy,
        explicitMigrationModalOk,
      },
      checks: {
        publicRoot: {
          url: publicUrl,
          publicBridgeHidden,
          pageErrors: publicPageErrors,
          consoleErrors: publicConsoleErrors,
        },
        githubPagesSubpath: {
          url: ghPagesUrl,
          workerAnalysisOk: ghPagesWorkerOk,
          causalWorkletOk: ghPagesCausalWorkletOk,
          failedRequests: ghFailedRequests,
          pageErrors: ghPageErrors,
          consoleErrors: ghConsoleErrors,
        },
        unavailableLocalStorage: {
          resilient: unavailableStorageResilient,
          pageErrors: noStoragePageErrors,
        },
        audioAndEditor: {
          presetChecks,
          allPresetsAudioActive: allLegacyPresetsAudioActive,
          runtimeChecks,
        },
        acousticAnalysisLab: {
          cancelTriggered,
          coverageBadgeText,
          stftModesTested,
          visitedTabs,
          stereoMatrixRendered,
          nonlinearBadgeVisible,
          validityBadgeVisible,
          exploratoryWarningVisible,
          legacyVsCausalCardVisible,
          audibleAbControlsVisible,
          snapshotSummary,
          snapshotRerunOk,
        },
        projectPersistence: {
          savedProjectVisible,
          invalidImportRejectedAtomically,
          validImportReloadOk,
          preM23LoadedStrictlyAsLegacy,
          explicitMigrationModalOk,
        },
        mainSessionErrors: {
          pageErrors,
          consoleErrors,
          missingStaticAssets: missingAssets,
        },
      },
      screenshots: [
        'reports/screenshots/m2-3-causal-active.png',
        'reports/screenshots/m2-3-cycle-retained.png',
        'reports/screenshots/m2-3-perf-monitor.png',
        'reports/screenshots/m2-3-legacy-vs-causal.png',
        'reports/screenshots/m2-3-migration-modal.png',
        'reports/screenshots/m1-3-1-overview.png',
        'reports/screenshots/m1-3-1-frequency.png',
        'reports/screenshots/m1-3-1-compare.png',
        'reports/screenshots/m1-3-1-projects.png',
        'reports/screenshots/m2-1-compiler-inspector.png',
        'reports/screenshots/m2-1-compiler-cycle.png',
      ],
    };

    const benchReport = {
      schemaVersion: 1,
      milestone: 'M2.3',
      reportType: 'browser_benchmarks',
      generatedAtIso: startedAt,
      status: allCausalPresetsAudioActive && browserBenchmarks.length === 4 ? 'PASS' : 'FAIL',
      environment: {
        driver: 'playwright_chromium_headless',
        executableSource: execInfo.source,
        clockAvailableInWorklet: browserBenchmarks.some((b) => b.clockAvailable),
        honestyNote:
          browserBenchmarks.some((b) => b.clockAvailable)
            ? 'performance.now() was available inside AudioWorkletGlobalScope; quantum timings reflect real browser AudioWorklet execution in headless Chromium (not hardware/MCU timing).'
            : 'performance.now() was NOT available inside AudioWorkletGlobalScope in this Chromium build; quantum durations are honestly reported as null (never fabricated).',
      },
      presets: browserBenchmarks,
    };

    const m31BrowserReport = {
      schemaVersion: 1,
      milestone: 'M3.1',
      reportType: 'browser_qualification',
      generatedAtIso: startedAt,
      elapsedMs: Date.now() - t0,
      ok: m31BrowserOk && ok,
      overallStatus: m31BrowserOk && ok ? 'PASS' : 'FAIL',
      faviconChecks: {
        rootFaviconStatus,
        ghPagesFaviconStatus: ghFaviconStatus,
        publicFailedRequests,
        ghFailedRequests,
      },
      diffusionDesigner: {
        nonMutatingOnGenerate: designerNonMutatingOnGenerate,
        equalMemoryTabRendered: eqMemRendered,
        boundedSweepAndParetoRendered: sweepParetoRendered,
        explicitInsertIntoGraphOk: insertSubgraphOk,
      },
      diffusionLabPresets: {
        listedPresetCount: diffusionLabPresetCount,
        liveCausalWorkletChecks: diffusionLabChecks,
        allDiffusionLabAudioOk,
      },
      historicalM23BrowserGateOk: ok,
      screenshots: [
        'reports/screenshots/m3-1-diffusion-designer.png',
        'reports/screenshots/m3-1-diffusion-eqmem.png',
        'reports/screenshots/m3-1-diffusion-sweep.png',
        'reports/screenshots/m3-1-diffusion-lab-drawer.png',
        'reports/screenshots/m3-1-diffusion-lab-preset.png',
      ],
    };

    const m32BrowserReport = {
      schemaVersion: 1,
      milestone: 'M3.2',
      reportType: 'browser_qualification',
      generatedAtIso: startedAt,
      elapsedMs: Date.now() - t0,
      ok: m32BrowserOk && ok,
      overallStatus: m32BrowserOk && ok ? 'PASS' : 'FAIL',
      routesVerified: ['/', '/candles/'],
      topBarZeroOverlap1440px: topBarOverlapCount === 0,
      topBarOverlapCount,
      fdnDesigner: {
        nonMutatingOnGenerate: fdnDesignerNonMutating,
        customMatrixPreservedVerbatim,
        orthoErrAfterEdit,
        explicitProjectRestoredOrthogonality,
        orthoErrAfterProj,
        energyFlowRowCount,
        workerBadgeText: fdnWorkerBadgeText,
        equalMemoryRowCount: fdnEqTableRows,
        sweepRowCount: fdnSweepTableRows,
      },
      stereoFdnLabPresets: {
        listedPresetCount: stereoFdnPresetCount,
        liveCausalWorkletChecks: stereoFdnPresetChecks,
        allStereoFdnAudioOk,
      },
      historicalM23AndM31BrowserGateOk: ok && m31BrowserOk,
      screenshots: [
        'reports/screenshots/m3-2-fdn-designer.png',
        'reports/screenshots/m3-2-matrix-inspector.png',
        'reports/screenshots/m3-2-energy-flow.png',
        'reports/screenshots/m3-2-experiments.png',
        'reports/screenshots/m3-2-stereo-fdn-presets.png',
      ],
    };

    const m33BrowserReport = {
      schemaVersion: 1,
      milestone: 'M3.3',
      reportType: 'browser_qualification',
      generatedAtIso: startedAt,
      elapsedMs: Date.now() - t0,
      ok: m33BrowserOk && ok,
      overallStatus: m33BrowserOk && ok ? 'PASS' : 'FAIL',
      routesVerified: ['/', '/candles/'],
      absorptionLabPresets: {
        listedPresetCount: absorptionLabPresetCount,
        liveCausalWorkletChecks: absorptionPresetChecks,
        allAbsorptionLabAudioOk,
      },
      absorptionCalibrationDesigner: {
        rt60PlotVisible,
        perLinePlotVisible,
        stabilityCardVisible,
        advancedModeSelectorVisible,
        advancedTopologySelectorVisible,
        calibrationNonMutatingUntilApply,
        calibrationApplyBtnVisible,
        workerCalibrationRendered: calibrationResultsText.length > 20,
      },
      historicalM23M31M32BrowserGateOk: ok && m31BrowserOk && m32BrowserOk,
      screenshots: [
        'reports/screenshots/m3-3-presets-lab.png',
        'reports/screenshots/m3-3-absorption-tab.png',
        'reports/screenshots/m3-3-calibration-results.png',
      ],
    };

    const m34BrowserReport = {
      schemaVersion: 1,
      milestone: 'M3.4',
      reportType: 'browser_qualification',
      generatedAtIso: startedAt,
      elapsedMs: Date.now() - t0,
      ok: m34BrowserOk && ok,
      overallStatus: m34BrowserOk && ok ? 'PASS' : 'FAIL',
      routesVerified: ['/', '/candles/'],
      listeningQualificationStatus: 'LISTENING_QUALIFICATION_PENDING',
      modulationLabPresets: {
        listedPresetCount: modLabPresetCount,
        listeningPendingBadgeVisible: modLabPendingVisible,
        liveCausalWorkletChecks: modPresetChecks,
        allModLabAudioOk,
      },
      modulationDesigner: {
        trajectoryVisible: modTrajectoryVisible,
        trajectoryBadgeText: modTrajectoryBadgeText.trim(),
        resourcesSafetyCardVisible: modResourcesCardVisible,
        allpassExperimentalBannerVerified: allpassBannerVisible,
        workerAnalyzeResultsVisible: modAnalyzeResultsVisible,
        workerSweepRowCount: modSweepRowCount,
        applyToCanvasOk: modApplyBtnWorked,
      },
      historicalM23M31M32M33BrowserGateOk: ok && m31BrowserOk && m32BrowserOk && m33BrowserOk,
      screenshots: [
        'reports/screenshots/m3-4-mod-presets.png',
        'reports/screenshots/m3-4-mod-designer.png',
        'reports/screenshots/m3-4-mod-sweep.png',
      ],
    };

    const m35BrowserReport = {
      schemaVersion: 1,
      milestone: 'M3.5',
      reportType: 'browser_qualification',
      generatedAtIso: startedAt,
      elapsedMs: Date.now() - t0,
      ok: m35BrowserOk && ok,
      status: m35BrowserOk && ok ? 'PASS' : 'FAIL',
      overallStatus: m35BrowserOk && ok ? 'PASS' : 'FAIL',
      routesVerified: ['/', '/candles/'],
      listeningQualificationStatus: 'LISTENING_QUALIFICATION_PENDING',
      signatureSeriesPresets: {
        listedPresetCount: sigSeriesPresetCount,
        liveCausalWorkletChecks: sigSeriesChecks,
        allSigSeriesAudioOk,
      },
      musicalControlsDrawer: {
        musicalControlsVisible,
        musicalMixLawVisible,
        musicalFreezeVisible,
        advancedModeRestored,
      },
      listeningQualificationTab: {
        statusBadgeText: listeningBadgeText,
        sessionCount: listeningSessionCount,
        abPlayerRendered: listeningAbPlayerVisible,
        blindAbxSlotXVisible: listeningSlotXVisible,
        refPackageExportBtnVisible,
      },
      historicalM23ToM34BrowserGateOk: ok && m31BrowserOk && m32BrowserOk && m33BrowserOk && m34BrowserOk,
      screenshots: [
        'reports/screenshots/m3-5-signature-presets.png',
        'reports/screenshots/m3-5-musical-controls.png',
        'reports/screenshots/m3-5-listening-qualification.png',
      ],
    };

    fs.writeFileSync(path.resolve(cwd, 'reports/m1_3_1_browser_verification.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.resolve(cwd, 'reports/m2_3_browser_parity.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.resolve(cwd, 'reports/m2_3_browser_benchmarks.json'), JSON.stringify(benchReport, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.resolve(cwd, 'reports/m3_1_browser_qualification.json'), JSON.stringify(m31BrowserReport, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.resolve(cwd, 'reports/m3_2_browser_qualification.json'), JSON.stringify(m32BrowserReport, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.resolve(cwd, 'reports/m3_3_browser_qualification.json'), JSON.stringify(m33BrowserReport, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.resolve(cwd, 'reports/m3_4_browser_qualification.json'), JSON.stringify(m34BrowserReport, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.resolve(cwd, 'reports/m3_5_browser_qualification.json'), JSON.stringify(m35BrowserReport, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({ ok: report.ok, overallStatus: report.overallStatus, m31BrowserOk, m32BrowserOk, m33BrowserOk, m34BrowserOk, m35BrowserOk, m35BrowserReport }, null, 2));

    if (!ok || !m31BrowserOk || !m32BrowserOk || !m33BrowserOk || !m34BrowserOk || !m35BrowserOk) {
      console.error('M2.3 / M3.1 / M3.2 / M3.3 / M3.4 / M3.5 browser qualification FAILED.');
      process.exitCode = 1;
    } else {
      console.log('M2.3 + M3.1 + M3.2 + M3.3 + M3.4 + M3.5 browser qualification PASSED on minified Vite production build (root `/` & `/candles/`).');
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
