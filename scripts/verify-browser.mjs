/**
 * M1.2.14 — Real Browser Validation on Minified Vite Production Build
 *
 * Uses `vite preview` + global `playwright-cli` (headless Chromium) to verify
 * the actual minified production bundle (`dist/`):
 * 1. Page renders cleanly with zero uncaught errors or console errors.
 * 2. Real Web Audio `AudioContext` + `AudioWorklet` initializes with the minified
 *    `createDspKernelModule` serialized into the Worklet Blob (proving Vite
 *    minification did not break scope or serialization).
 * 3. Preset switching via the real Presets UI (Tape Echo, 4x4 FDN Reverb, Shimmer Reverb)
 *    initializes cleanly and responds to Test Impulse with real AudioWorklet output.
 * 4. Parametric update uses UPDATE_PARAMS (without rebuilding graph), structural edit +
 *    bypass toggle + undo work cleanly, and Panic + Restart cycle cleanly.
 * 5. Deterministic Acoustic Analysis (`analyzeIR`) completes cleanly in both programmatic
 *    and UI panel paths with bit-exact repeated outputs and zero runtime faults.
 */

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const PREVIEW_PORT = 4173;
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}/`;
const SESSION_NAME = 'candles-m12-verify';

function runCli(args, allowFailure = false) {
  try {
    const out = execFileSync('playwright-cli', [`-s=${SESSION_NAME}`, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60000,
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
    await waitForServer(PREVIEW_URL, 15000);
    runCli(['close'], true);

    runCli(['open', '--browser=chromium', PREVIEW_URL]);
    runCli(['resize', '1440', '900']);

    const verificationCode = `async (page) => {
      const pageErrors = [];
      const consoleErrors = [];
      page.on('pageerror', (e) => pageErrors.push(String(e)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });

      await page.waitForFunction(() => Boolean(window.__candlesRuntime), { timeout: 10000 });
      await page.waitForSelector('.react-flow', { timeout: 10000 });

      // Wait past OnboardingOverlay's 500ms mount timer and dismiss it cleanly
      await page.waitForTimeout(700);
      const onboardingBackdrop = page.locator('.z-\\\\[100\\\\] .bg-slate-950\\\\/80');
      if (await onboardingBackdrop.isVisible().catch(() => false)) {
        await onboardingBackdrop.click({ position: { x: 10, y: 10 } });
        await page.waitForTimeout(150);
      }
      // Ensure localStorage flag is set so overlay stays dismissed
      await page.evaluate(() => localStorage.setItem('reverb_onboarding_seen', 'true'));

      // Click Play Test Impulse button (real user gesture initializes AudioContext + AudioWorklet)
      await page.locator('button[aria-label="Play Test Impulse"]').click();
      await page.waitForFunction(() => {
        const ae = window.__candlesRuntime?.audioEngine;
        return Boolean(ae && ae.ctx && ae.workletNode);
      }, { timeout: 10000 });

      // Switch presets via the real Presets Panel UI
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

      // Verify parametric update, structural edit, bypass toggle, Panic/Restart, and deterministic analyzeIR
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

        // 1. Parameter update (must use UPDATE_PARAMS without structural rebuild)
        const paramCountBefore = audioEngine.syncStats.parametricUpdates;
        const structCountBefore = audioEngine.syncStats.structuralUpdates;
        const fdnNode = useStore.getState().nodes.find((n) => n.type === 'fdn4');
        if (fdnNode) {
          useStore.getState().updateNodeData(fdnNode.id, {
            params: {
              ...fdnNode.data.params,
              decay: { ...fdnNode.data.params.decay, value: 0.8 },
            },
          });
          await sleep(100);
        }
        out.paramUpdateUsedFastPath =
          audioEngine.syncStats.parametricUpdates > paramCountBefore &&
          audioEngine.syncStats.structuralUpdates === structCountBefore;

        // 2. Structural edit + bypass toggle + undo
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

        // 3. Panic & Restart
        await audioEngine.suspendContext();
        audioEngine.panic();
        await sleep(60);
        const suspended = audioEngine.ctx?.state === 'suspended';
        const stNow = useStore.getState();
        audioEngine.syncVisualGraph(stNow.nodes, stNow.edges, stNow.macros, { force: true, resetState: true });
        await audioEngine.resumeContext();
        await sleep(60);
        out.panicAndRestartOk = suspended && audioEngine.ctx?.state === 'running';

        // 4. Deterministic Acoustic Analysis (analyzeIR) on Shimmer Reverb (limiter OFF)
        const stShimmer = useStore.getState();
        const ir1 = await audioEngine.analyzeIR(stShimmer.nodes, stShimmer.edges, 2.0, stShimmer.macros, { disableLimiter: true });
        const ir2 = await audioEngine.analyzeIR(stShimmer.nodes, stShimmer.edges, 2.0, stShimmer.macros, { disableLimiter: true });
        let maxDiff = 0;
        for (let i = 0; i < Math.min(ir1.channelL.length, ir2.channelL.length); i++) {
          const d = Math.abs(ir1.channelL[i] - ir2.channelL[i]);
          if (d > maxDiff) maxDiff = d;
        }
        out.deterministicAnalysis = {
          rt60Run1: Number(ir1.rt60.toFixed(4)),
          rt60Run2: Number(ir2.rt60.toFixed(4)),
          peakL: Number(ir1.peakL.toFixed(6)),
          peakR: Number(ir1.peakR.toFixed(6)),
          exactBitMatch: maxDiff === 0,
          faultCount: ir1.faultCount,
          samples: ir1.channelL.length,
        };

        const fIdx = audioEngine.faultListeners.indexOf(faultListener);
        if (fIdx >= 0) audioEngine.faultListeners.splice(fIdx, 1);

        return out;
      });

      // 5. Real UI Analysis Panel click & RT60 render
      await page.locator('button[title="Acoustic Analysis"]').click();
      await page.waitForTimeout(100);
      await page.locator('button:has-text("Capture Impulse Response")').click();
      await page.waitForSelector('text=RT60 (Decay Time)', { timeout: 10000 });
      const rt60UiText = ((await page.locator('.text-emerald-400.font-mono').first().textContent()) || '').trim();

      const allPresetsAudioActive = Object.values(presetChecks).every((p) => p.observedPeak > 0);
      const ok =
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
        rt60UiText.endsWith('s');

      await page.evaluate(() => window.__candlesRuntime?.audioEngine?.suspendContext?.());
      await page.screenshot({ path: '.playwright-cli/m1-2-prod-verify.png', animations: 'disabled', timeout: 15000 }).catch(() => {});

      return JSON.stringify({
        ok,
        pageErrors,
        consoleErrors,
        uiAnalysisRt60Text: rt60UiText,
        presetChecks,
        runtimeChecks,
      });
    }`;

    const runRes = runCli(['run-code', verificationCode]);
    const parsed = parseEvalJson(runRes.stdout);

    console.log(JSON.stringify({ previewUrl: PREVIEW_URL, verification: parsed }, null, 2));

    if (!parsed || !parsed.ok) {
      console.error('Browser verification FAILED:', parsed || runRes.stdout);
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
