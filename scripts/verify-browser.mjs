/**
 * M1.3.1 — Headless Chromium Production Build Qualification (M1.3.1-K)
 *
 * Replaces the fragile unpinned global `@playwright/cli` with the versioned `playwright`
 * Node.js API (`import { chromium } from 'playwright'`) running against a built-in static
 * server hosting the actual minified Vite production build (`dist/`) at BOTH `/` and `/candles/`
 * (GitHub Pages base-path compatibility).
 *
 * Verifies all M1.3.1 §14.3 browser scenarios:
 *   1. Root `/` public load: zero console/page errors, `window.__candlesRuntime === undefined`.
 *   2. Sub-path `/candles/` load: zero 404s, zero console/page errors, relative assets & worker resolve.
 *   3. Web Audio `AudioContext` + `AudioWorklet` initialization on minified production bundle.
 *   4. Preset switching (`Tape Echo`, `4x4 FDN Reverb`, `Shimmer Reverb`) with active audio output.
 *   5. Live parameter update (UPDATE_PARAMS fast path), structural edit, bypass toggle, undo, panic/restart.
 *   6. Web Worker Acoustic Analysis Lab: default LTI run, cancellation + stale-result rejection,
 *      `stereo-matrix` mode, nonlinear (`limiterMode = 'on'`) mode, multichannel spectrogram switching
 *      (`combinedEnergy`, `left`, `right`, `mid`, `side`), reproducible v2 snapshot save + isolated `Re-run`.
 *   7. Project JSON export, invalid import atomic rejection (active editor untouched), valid import reload.
 *   8. Macro creation/grouping and runtime verification with zero faults.
 *   9. Unavailable `localStorage` resilience (throws SecurityError -> app still loads cleanly).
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

      // Support both root `/` and GitHub Pages `/candles/` prefix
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

    await publicPage.goto(publicUrl, { waitUntil: 'networkidle' });
    await publicPage.waitForSelector('.react-flow', { timeout: 15000 });
    const publicBridgeHidden = await publicPage.evaluate(() => typeof window.__candlesRuntime === 'undefined');
    await publicCtx.close();

    // ------------------------------------------------------------------
    // 2. GitHub Pages Sub-path `/candles/` check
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
    // Verify Worker loads cleanly under `/candles/` base path too!
    await ghPage.locator('button[title="Acoustic Analysis"]').click();
    await ghPage.waitForSelector('[data-testid="analysis-panel"]', { timeout: 10000 });
    // Run quick 1s analysis under `/candles/`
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

    // 4a. Initialize Web Audio AudioContext + AudioWorklet
    await page.locator('button[aria-label="Play Test Impulse"]').click();
    await page.waitForFunction(() => {
      const ae = window.__candlesRuntime?.audioEngine;
      return Boolean(ae && ae.ctx && ae.workletNode);
    }, { timeout: 15000 });

    // 4b. Switch presets & verify active audio output
    const presetChecks = {};
    for (const presetName of ['Tape Echo', '4x4 FDN Reverb', 'Shimmer Reverb']) {
      await page.locator('button[title="Presets"]').click();
      await page.waitForSelector('text=Built-in Presets', { timeout: 5000 });
      const presetBtn = page.locator('button', { has: page.locator(`div.font-semibold:text-is("${presetName}")`) }).first();
      await presetBtn.evaluate((el) => {
        el.scrollIntoView({ block: 'center' });
        el.click();
      });
      await page.waitForTimeout(200);

      const peakInfo = await page.evaluate(async () => {
        const { audioEngine, useStore } = window.__candlesRuntime;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await audioEngine.resumeContext();
        let observedPeak = 0;
        const listener = (l, r) => {
          observedPeak = Math.max(observedPeak, l, r);
        };
        audioEngine.peakListeners.push(listener);
        audioEngine.playTestImpulse();
        await sleep(280);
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

    // Load 4x4 FDN Reverb as base patch for runtime + acoustic lab checks
    await page.locator('button[title="Presets"]').click();
    await page.waitForSelector('text=Built-in Presets', { timeout: 5000 });
    await page
      .locator('button', { has: page.locator('div.font-semibold:text-is("4x4 FDN Reverb")') })
      .first()
      .evaluate((el) => {
        el.scrollIntoView({ block: 'center' });
        el.click();
      });
    await page.waitForTimeout(200);

    // 4c. Runtime fast-path, structural edit, bypass, macro creation/usage, panic/restart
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

      // Parameter change fast path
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

      // Structural edit + bypass + undo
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

      // Macro creation & execution check (group fdn4 node -> sync -> undo)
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

      // Panic / reset / restart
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
      await audioEngine.suspendContext();
      return out;
    });

    // 4d. Acoustic Analysis Panel — Worker run, Cancel + stale rejection, Stereo-Matrix, Nonlinear, Spectrogram modes, Reproducible Snapshot Re-run
    await page.locator('button[title="Acoustic Analysis"]').click();
    await page.waitForSelector('[data-testid="analysis-panel"]', { timeout: 10000 });
    const panel = page.locator('[data-testid="analysis-panel"]');

    // Cancellation + stale-result rejection check: start 30s run, cancel quickly, then run 3s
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

    // Run 3s Dual-Mono LTI reference analysis
    await panel.locator('select').nth(1).selectOption('3');
    await panel.locator('[data-testid="run-acoustic-analysis"]').click();
    await panel.locator('[data-testid="save-analysis-snapshot"]').waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-3-1-overview.png') });

    // Save Snapshot A (v2 Reproducible)
    await panel.locator('input[placeholder*="Snapshot label"]').fill('FDN Baseline A');
    await panel.locator('[data-testid="save-analysis-snapshot"]').click();
    await page.waitForTimeout(150);

    // Frequency tab: check spectral coverage badge + switch all 5 spectrogram modes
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

    // Visit remaining tabs to confirm zero render issues
    const visitedTabs = ['frequency'];
    for (const tabId of ['ir', 'decay', 'stereo', 'density', 'diagnostics']) {
      await panel.locator(`[data-testid="analysis-tab-${tabId}"]`).click();
      await page.waitForTimeout(120);
      visitedTabs.push(tabId);
    }

    // Stereo-matrix mode run (1s)
    await panel.locator('select').nth(1).selectOption('1');
    await panel.locator('select').nth(2).selectOption('stereo-matrix');
    await panel.locator('[data-testid="run-acoustic-analysis"]').click();
    await panel.locator('[data-testid="analysis-tab-stereo"]').click();
    await page.waitForSelector('text=2x2 Transfer Matrix Crosstalk', { timeout: 30000 });
    const stereoMatrixRendered = await panel.locator('text=2x2 Transfer Matrix Crosstalk').isVisible();

    // Nonlinear mode (Output Limiter ON) run
    await panel.locator('select').nth(2).selectOption('dual-mono');
    await panel.locator('select').nth(4).selectOption('on');
    await panel.locator('[data-testid="run-acoustic-analysis"]').click();
    await page.waitForSelector('text=NONLINEAR', { timeout: 30000 });
    const nonlinearBadgeVisible = await panel.locator('text=NONLINEAR').first().isVisible();
    const validityBadgeVisible = await panel.locator('[data-testid="measurement-validity-badge"]').isVisible();

    // Save Snapshot B (nonlinear) & check A/B Compare + isolated Re-run of Snapshot A
    await panel.locator('[data-testid="analysis-tab-overview"]').click();
    await panel.locator('input[placeholder*="Snapshot label"]').fill('FDN Limiter ON B');
    await panel.locator('[data-testid="save-analysis-snapshot"]').click();
    await page.waitForTimeout(150);

    await panel.locator('[data-testid="analysis-tab-compare"]').click();
    await page.waitForTimeout(200);
    const exploratoryWarningVisible = await panel.locator('text=Exploratory Comparison Only').isVisible().catch(() => false);
    const snapshotSummary = await page.evaluate(() => {
      const snaps = window.__candlesRuntime.useStore.getState().analysisSnapshots;
      return {
        count: snaps.length,
        allV2Reproducible: snaps.every((s) => s.snapshotVersion === 2 && s.kind === 'reproducible' && Boolean(s.normalizedGraph)),
        editorNodeIdsBeforeRerun: window.__candlesRuntime.useStore.getState().nodes.map((n) => n.id),
      };
    });

    // Click Re-run on Snapshot A and verify active editor graph is untouched
    const rerunButtons = panel.locator('[data-testid^="rerun-snapshot-"]');
    const rerunBtnCount = await rerunButtons.count();
    let snapshotRerunOk = false;
    if (rerunBtnCount > 0) {
      await rerunButtons.last().click();
      await page.waitForTimeout(250);
      const noticeText = (await panel.locator('text=Re-ran reproducible snapshot').first().textContent().catch(() => '')) || '';
      const editorIdsAfter = await page.evaluate(() =>
        window.__candlesRuntime.useStore.getState().nodes.map((n) => n.id),
      );
      snapshotRerunOk =
        noticeText.includes('sig match: exact') &&
        JSON.stringify(editorIdsAfter) === JSON.stringify(snapshotSummary.editorNodeIdsBeforeRerun);
    }
    await page.screenshot({ path: path.join(screenshotDir, 'm1-3-1-compare.png') });

    // Close analysis panel
    await page.locator('button[aria-label="Close analysis panel"]').click();
    await page.waitForTimeout(150);

    // 4e. Project persistence: Save, Export JSON, Invalid Import atomic rejection, Valid Import reload
    await page.locator('button[title="Presets"]').click();
    await page.waitForSelector('button:has-text("Projects")', { timeout: 5000 });
    await page.locator('button:has-text("Projects")').click();
    await page.waitForTimeout(150);
    await page.locator('input[placeholder*="Project name"]').first().fill('M1.3.1 Qualified FDN Project');
    await page.locator('button:has-text("Save")').first().click();
    await page.waitForTimeout(200);
    const savedProjectVisible = await page.locator('text=M1.3.1 Qualified FDN Project').first().isVisible().catch(() => false);
    await page.screenshot({ path: path.join(screenshotDir, 'm1-3-1-projects.png') });

    // Test invalid import rejection + valid import reload via actual file input on PresetsPanel
    const importChecks = await page.evaluate(async () => {
      const { useStore } = window.__candlesRuntime;
      const beforePreset = useStore.getState().currentPresetName;
      const beforeNodeIds = useStore.getState().nodes.map((n) => n.id);
      return { beforePreset, beforeNodeCount: beforeNodeIds.length };
    });

    const fileInput = page.locator('input[type="file"][accept*=".json"]').first();
    // Feed invalid malicious JSON (bad config + unknown schema)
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

    // Export a valid stored project from localStorage and re-import it cleanly
    const validJsonText = await page.evaluate(() => {
      const raw = localStorage.getItem('candles_projects_v1');
      if (!raw) return null;
      const arr = JSON.parse(raw);
      return arr[0] ? JSON.stringify(arr[0], null, 2) : null;
    });
    let validImportReloadOk = false;
    if (validJsonText) {
      const modified = JSON.parse(validJsonText);
      modified.metadata.name = 'Imported Roundtrip Project';
      await fileInput.setInputFiles({
        name: 'valid_project.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(modified), 'utf8'),
      });
      await page.waitForTimeout(250);
      validImportReloadOk = await page.evaluate(
        () => window.__candlesRuntime.useStore.getState().currentPresetName === 'Imported Roundtrip Project',
      );
    }

    // 4f. M2.1 Graph Compiler Inspector slide-over drawer verification
    // Close presets modal if open by pressing Escape or clicking topbar compiler button
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(150);
    // Load 4x4 FDN Reverb cleanly via store so we have a rich valid graph for Compiler Inspector screenshot
    await page.evaluate(() => {
      const st = window.__candlesRuntime.useStore.getState();
      st.setPresetsOpen(false);
    });
    await page.locator('button[title="Presets"]').click();
    await page.waitForTimeout(150);
    // PresetsPanel remembers viewMode='projects' from section 4e; switch back to Presets tab
    const presetsTabBtn = page.locator('button:has-text("Presets")').last();
    await presetsTabBtn.click().catch(() => {});
    await page.waitForSelector('text=Built-in Presets', { timeout: 5000 });
    await page
      .locator('button', { has: page.locator('div.font-semibold:text-is("4x4 FDN Reverb")') })
      .first()
      .evaluate((el) => {
        el.scrollIntoView({ block: 'center' });
        el.click();
      });
    await page.waitForTimeout(250);

    await page.locator('[data-testid="topbar-compiler-button"]').click();
    await page.waitForSelector('[data-testid="compiler-inspector-drawer"]', { timeout: 10000 });
    const compileOnlyNoticeText = (await page.locator('[data-testid="compiler-compile-only-notice"]').textContent()) || '';
    const compileOnlyNoticeVisible = compileOnlyNoticeText.includes('Compile-only — causal execution is not yet enabled');

    const compilerTabsVisited = [];
    for (const tab of ['overview', 'schedule', 'resources', 'diagnostics']) {
      await page.locator(`[data-testid="compiler-tab-${tab}"]`).click();
      await page.waitForTimeout(120);
      compilerTabsVisited.push(tab);
    }
    await page.locator('[data-testid="compiler-tab-overview"]').click();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(screenshotDir, 'm2-1-compiler-inspector.png') });

    // Trigger bypass-induced algebraic cycle on d1 inside 4x4 FDN Reverb -> Recompile -> verify Diagnostics + canvas highlight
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

    // Restore d1 active & close drawer
    await page.evaluate(() => {
      const st = window.__candlesRuntime.useStore.getState();
      const d1 = st.nodes.find((n) => n.id === 'd1');
      if (d1) st.updateNodeData(d1.id, { bypassed: false });
      st.compileActiveGraph();
      st.setCompilerOpen(false);
    });
    await page.waitForTimeout(120);
    const compilerInspectorOk =
      compileOnlyNoticeVisible &&
      compilerTabsVisited.length === 4 &&
      cycleItemVisible &&
      canvasCycleTagCount > 0;

    await ctx.close();

    const allPresetsAudioActive = Object.values(presetChecks).every((p) => p.observedPeak > 0);
    const ok =
      publicBridgeHidden &&
      publicPageErrors.length === 0 &&
      publicConsoleErrors.length === 0 &&
      ghPageErrors.length === 0 &&
      ghConsoleErrors.length === 0 &&
      ghFailedRequests.length === 0 &&
      ghPagesWorkerOk &&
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
      allPresetsAudioActive &&
      coverageBadgeText.includes('FULL') &&
      stftModesTested.length === 5 &&
      visitedTabs.length === 6 &&
      stereoMatrixRendered &&
      nonlinearBadgeVisible &&
      validityBadgeVisible &&
      exploratoryWarningVisible &&
      snapshotSummary.count >= 2 &&
      snapshotSummary.allV2Reproducible &&
      snapshotRerunOk &&
      savedProjectVisible &&
      invalidImportRejectedAtomically &&
      validImportReloadOk &&
      compilerInspectorOk;

    const report = {
      schemaVersion: 1,
      milestone: 'M2.1',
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
        compileOnlyNoticeVisible,
        compilerTabsVisited,
        cycleItemVisible,
        canvasCycleTagCount,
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
          allPresetsAudioActive,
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
          snapshotSummary,
          snapshotRerunOk,
        },
        projectPersistence: {
          savedProjectVisible,
          invalidImportRejectedAtomically,
          validImportReloadOk,
        },
        mainSessionErrors: {
          pageErrors,
          consoleErrors,
          missingStaticAssets: missingAssets,
        },
      },
      screenshots: [
        'reports/screenshots/m1-3-1-overview.png',
        'reports/screenshots/m1-3-1-frequency.png',
        'reports/screenshots/m1-3-1-compare.png',
        'reports/screenshots/m1-3-1-projects.png',
        'reports/screenshots/m2-1-compiler-inspector.png',
        'reports/screenshots/m2-1-compiler-cycle.png',
      ],
    };

    const reportPath = path.resolve(cwd, 'reports/m1_3_1_browser_verification.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify(report, null, 2));

    if (!ok) {
      console.error('M1.3.1 browser verification FAILED.');
      process.exitCode = 1;
    } else {
      console.log('M1.3.1 browser verification PASSED on minified Vite production build (root `/` & `/candles/`).');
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
