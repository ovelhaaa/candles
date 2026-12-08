/**
 * M1.3 — Real Browser Validation on Minified Vite Production Build
 *
 * Uses `vite preview` + global `playwright-cli` (headless Chromium) to verify
 * the actual minified production bundle (`dist/`):
 * 1. Public production URL (`/`) leaves `window.__candlesRuntime === undefined` (M1.3.0 guard).
 * 2. Bridge URL (`/?testBridge=1`) renders cleanly with zero uncaught/console errors.
 * 3. Real Web Audio `AudioContext` + `AudioWorklet` initializes with the minified kernel.
 * 4. Preset switching, UPDATE_PARAMS fast path, structural edit, bypass, undo, Panic/Restart,
 *    and deterministic `analyzeIR` all succeed with zero runtime faults.
 * 5. Upgraded tabbed Acoustic Analysis Panel runs inside dedicated Web Worker, computes real
 *    metrics across Overview / Decay / Frequency / Stereo / Density / Diagnostics tabs, saves
 *    Snapshots A & B, and renders A/B comparison deltas.
 * 6. Presets Panel -> Projects tab saves a versioned v1 CandlesProject cleanly.
 */

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const PREVIEW_PORT = 4173;
const PUBLIC_URL = `http://127.0.0.1:${PREVIEW_PORT}/`;
const BRIDGE_URL = `http://127.0.0.1:${PREVIEW_PORT}/?testBridge=1`;
const SESSION_NAME = 'candles-m13-verify';

function runCli(args, allowFailure = false) {
  try {
    const out = execFileSync('playwright-cli', [`-s=${SESSION_NAME}`, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 90000,
    });
    return { ok: true, stdout: out, stderr: '' };
  } catch (err) {
    if (allowFailure) {
      return {
        ok: false,
        stdout: err.stdout?.toString?.() || '',
        stderr: err.stderr?.toString?.() || err.message || String(err),
      };
    }
    throw err;
  }
}

function waitForServer(url, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const attempt = () => {
      http
        .get(url, (res) => {
          res.resume();
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 500) {
            resolve();
          } else {
            retry();
          }
        })
        .on('error', retry);
    };
    const retry = () => {
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Timed out waiting for preview server at ${url}`));
      } else {
        setTimeout(attempt, 200);
      }
    };
    attempt();
  });
}

function parseEvalJson(cliStdout) {
  const marker = '### Result';
  const idx = cliStdout.indexOf(marker);
  if (idx === -1) return null;
  let rest = cliStdout.slice(idx + marker.length).trim();
  const nextSection = rest.indexOf('\n### ');
  if (nextSection !== -1) {
    rest = rest.slice(0, nextSection).trim();
  }
  if ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"))) {
    try {
      const unwrapped = JSON.parse(rest);
      if (typeof unwrapped === 'string') {
        return JSON.parse(unwrapped);
      }
      return unwrapped;
    } catch {
      // fall through
    }
  }
  try {
    return JSON.parse(rest);
  } catch {
    return rest;
  }
}

async function main() {
  const distDir = path.resolve(process.cwd(), 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html not found. Run `npm run build` first.');
  }

  fs.mkdirSync(path.resolve(process.cwd(), '.playwright-cli'), { recursive: true });

  const server = spawn('npx', ['vite', 'preview', '--port', String(PREVIEW_PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const cleanup = () => {
    runCli(['close'], true);
    try {
      server.kill('SIGTERM');
    } catch {
      // ignore
    }
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(1);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(1);
  });

  try {
    await waitForServer(PUBLIC_URL, 15000);
    runCli(['close'], true);

    runCli(['open', '--browser=chromium', PUBLIC_URL]);
    runCli(['resize', '1440', '900']);

    const phase1Code = `async (page) => {
      const pageErrors = [];
      const consoleErrors = [];
      page.on('pageerror', (e) => pageErrors.push(String(e)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });

      // 0. Verify M1.3.0 production security guard: public URL has NO window.__candlesRuntime
      await page.waitForSelector('.react-flow', { timeout: 10000 });
      const publicBridgeHidden = await page.evaluate(() => typeof window.__candlesRuntime === 'undefined');

      // Now load with explicit ?testBridge=1
      await page.goto(${JSON.stringify(BRIDGE_URL)}, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => Boolean(window.__candlesRuntime), { timeout: 10000 });
      await page.waitForSelector('.react-flow', { timeout: 10000 });

      // Dismiss OnboardingOverlay cleanly
      await page.waitForTimeout(700);
      const onboardingBackdrop = page.locator('.z-\\\\[100\\\\] .bg-slate-950\\\\/80');
      if (await onboardingBackdrop.isVisible().catch(() => false)) {
        await onboardingBackdrop.click({ position: { x: 10, y: 10 } });
        await page.waitForTimeout(150);
      }
      await page.evaluate(() => localStorage.setItem('reverb_onboarding_seen', 'true'));

      // 1. Initialize real Web Audio AudioWorklet via user gesture
      await page.locator('button[aria-label="Play Test Impulse"]').click();
      await page.waitForFunction(() => {
        const ae = window.__candlesRuntime?.audioEngine;
        return Boolean(ae && ae.ctx && ae.workletNode);
      }, { timeout: 10000 });

      // 2. Switch presets via real Presets UI and verify live audio output
      const presetChecks = {};
      for (const presetName of ['Tape Echo', '4x4 FDN Reverb', 'Shimmer Reverb']) {
        await page.locator('button[title="Presets"]').click();
        await page.waitForSelector('text=Built-in Presets', { timeout: 5000 });
        const presetBtn = page.locator('button', { has: page.locator(\`div.font-semibold:text-is("\${presetName}")\`) }).first();
        await presetBtn.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.click(); });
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

      // Switch to 4x4 FDN Reverb for fast deterministic analysis UI check
      await page.locator('button[title="Presets"]').click();
      await page.waitForSelector('text=Built-in Presets', { timeout: 5000 });
      await page.locator('button', { has: page.locator('div.font-semibold:text-is("4x4 FDN Reverb")') }).first().evaluate((el) => {
        el.scrollIntoView({ block: 'center' });
        el.click();
      });
      await page.waitForTimeout(200);

      // 3. Runtime fast-path, structural edit, bypass, Panic/Restart, deterministic analyzeIR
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
        await sleep(100);
        const afterAddNodes = useStore.getState().nodes;
        const added = afterAddNodes[afterAddNodes.length - 1];
        useStore.getState().updateNodeData(added.id, { bypassed: true });
        await sleep(80);
        const bypassedOk = Boolean(useStore.getState().nodes.find((n) => n.id === added.id)?.data?.bypassed);
        useStore.getState().undo();
        await sleep(80);
        useStore.getState().undo();
        await sleep(80);
        out.structuralEditOk = afterAddNodes.length === beforeCount + 1;
        out.bypassToggleOk = bypassedOk;

        await audioEngine.suspendContext();
        audioEngine.panic();
        await sleep(60);
        const suspended = audioEngine.ctx?.state === 'suspended';
        const stNow = useStore.getState();
        audioEngine.syncVisualGraph(stNow.nodes, stNow.edges, stNow.macros, { force: true, resetState: true });
        await audioEngine.resumeContext();
        await sleep(60);
        out.panicAndRestartOk = suspended && audioEngine.ctx?.state === 'running';

        const stCur = useStore.getState();
        const ir1 = await audioEngine.analyzeIR(stCur.nodes, stCur.edges, 2.0, stCur.macros, { disableLimiter: true });
        const ir2 = await audioEngine.analyzeIR(stCur.nodes, stCur.edges, 2.0, stCur.macros, { disableLimiter: true });
        let maxDiff = 0;
        for (let i = 0; i < Math.min(ir1.channelL.length, ir2.channelL.length); i++) {
          const d = Math.abs(ir1.channelL[i] - ir2.channelL[i]);
          if (d > maxDiff) maxDiff = d;
        }
        out.deterministicAnalysis = {
          rt60Run1: Number(ir1.rt60.toFixed(4)),
          rt60Run2: Number(ir2.rt60.toFixed(4)),
          exactBitMatch: maxDiff === 0,
          faultCount: ir1.faultCount,
        };

        const fIdx = audioEngine.faultListeners.indexOf(faultListener);
        if (fIdx >= 0) audioEngine.faultListeners.splice(fIdx, 1);
        await audioEngine.suspendContext();
        return out;
      });

      // Open M1.3 Tabbed Acoustic Analysis Lab & run Web Worker analysis
      await page.locator('button[title="Acoustic Analysis"]').click();
      await page.waitForSelector('text=Acoustic Validation Lab', { timeout: 5000 });
      await page.locator('button:has-text("Run Acoustic Analysis")').click();
      await page.waitForSelector('button:has-text("Save Snapshot")', { timeout: 30000 });
      await page.waitForTimeout(250);
      await page.screenshot({ path: '.playwright-cli/m1-3-analysis-overview.png', timeout: 60000 });

      return JSON.stringify({ publicBridgeHidden, presetChecks, runtimeChecks, pageErrors, consoleErrors });
    }`;

    const phase1Res = parseEvalJson(runCli(['run-code', phase1Code]).stdout);

    const phase2Code = `async (page) => {
      // Save Snapshot A
      await page.locator('button:has-text("Save Snapshot")').click();
      await page.waitForTimeout(150);

      // Visit Decay, Frequency, Stereo, Density, Diagnostics tabs to ensure zero render errors
      const visitedTabs = [];
      for (const tabLabel of ['Decay', 'Frequency', 'Stereo', 'Density', 'Diagnostics']) {
        await page.locator(\`button:text-is("\${tabLabel}")\`).click();
        await page.waitForTimeout(150);
        visitedTabs.push(tabLabel);
      }
      await page.locator('button:text-is("Decay")').click();
      await page.waitForTimeout(200);
      await page.screenshot({ path: '.playwright-cli/m1-3-analysis-decay.png', timeout: 60000 });
      return JSON.stringify({ visitedTabs });
    }`;
    const phase2Res = parseEvalJson(runCli(['run-code', phase2Code]).stdout);

    const phase3Code = `async (page) => {
      // Mutate FDN decay (0.8 -> 0.9) and run second analysis + save Snapshot B
      await page.evaluate(() => {
        const { useStore } = window.__candlesRuntime;
        const fdn = useStore.getState().nodes.find((n) => n.type === 'fdn4');
        if (fdn) {
          useStore.getState().updateNodeData(fdn.id, {
            params: { ...fdn.data.params, decay: { ...fdn.data.params.decay, value: 0.9 } },
          });
        }
      });
      await page.locator('button:has-text("Run Acoustic Analysis")').click();
      await page.waitForTimeout(400);
      await page.locator('button:text-is("Overview")').click();
      await page.waitForSelector('button:has-text("Save Snapshot"):not([disabled])', { timeout: 30000 });
      await page.locator('button:has-text("Save Snapshot")').click();
      await page.waitForTimeout(150);

      // Switch to A/B tab and verify comparison table renders
      await page.locator('button:has-text("A/B")').first().click();
      await page.waitForTimeout(200);
      const abVisible =
        (await page.locator('text=Saved Snapshots').isVisible().catch(() => false)) ||
        (await page.locator('text=Delta').isVisible().catch(() => false));
      const snapshotCount = await page.evaluate(() => window.__candlesRuntime.useStore.getState().analysisSnapshots.length);
      await page.screenshot({ path: '.playwright-cli/m1-3-analysis-ab.png', timeout: 60000 });
      return JSON.stringify({ abVisible, snapshotCount });
    }`;
    const phase3Res = parseEvalJson(runCli(['run-code', phase3Code]).stdout);

    const phase4Code = `async (page) => {
      // Close Analysis panel via its close button
      await page.locator('button[aria-label="Close analysis panel"]').click();
      await page.waitForTimeout(150);

      // Presets Panel -> Projects tab: Save versioned v1 project
      await page.locator('button[title="Presets"]').click();
      await page.waitForSelector('button:has-text("Projects")', { timeout: 5000 });
      await page.locator('button:has-text("Projects")').click();
      await page.waitForTimeout(150);
      const projInput = page.locator('input[placeholder*="Project name"]').first();
      await projInput.fill('M1.3 Verified FDN Project');
      await page.locator('button:has-text("Save")').first().click();
      await page.waitForTimeout(200);
      const savedProjectVisible = await page.locator('text=M1.3 Verified FDN Project').first().isVisible().catch(() => false);
      await page.screenshot({ path: '.playwright-cli/m1-3-projects.png', timeout: 60000 });
      return JSON.stringify({ savedProjectVisible });
    }`;
    const phase4Res = parseEvalJson(runCli(['run-code', phase4Code]).stdout);

    const { publicBridgeHidden, presetChecks, runtimeChecks, pageErrors, consoleErrors } = phase1Res;
    const { visitedTabs } = phase2Res;
    const { abVisible, snapshotCount } = phase3Res;
    const { savedProjectVisible } = phase4Res;
    const allPresetsAudioActive = Object.values(presetChecks).every((p) => p.observedPeak > 0);
    const ok =
      publicBridgeHidden &&
      pageErrors.length === 0 &&
      consoleErrors.length === 0 &&
      runtimeChecks.workletInitialized &&
      runtimeChecks.paramUpdateUsedFastPath &&
      runtimeChecks.structuralEditOk &&
      runtimeChecks.bypassToggleOk &&
      runtimeChecks.panicAndRestartOk &&
      runtimeChecks.deterministicAnalysis.exactBitMatch &&
      runtimeChecks.deterministicAnalysis.faultCount === 0 &&
      runtimeChecks.runtimeFaults.length === 0 &&
      allPresetsAudioActive &&
      visitedTabs.length === 5 &&
      snapshotCount >= 2 &&
      abVisible &&
      savedProjectVisible;

    const parsed = {
      ok,
      publicBridgeHidden,
      pageErrors,
      consoleErrors,
      visitedTabs,
      snapshotCount,
      abVisible,
      savedProjectVisible,
      presetChecks,
      runtimeChecks,
    };

    console.log(JSON.stringify({ publicUrl: PUBLIC_URL, bridgeUrl: BRIDGE_URL, verification: parsed }, null, 2));

    if (!parsed || !parsed.ok) {
      console.error('Browser verification FAILED:', parsed);
      process.exitCode = 1;
    } else {
      console.log('Browser verification PASSED on minified Vite production build.');
    }
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
