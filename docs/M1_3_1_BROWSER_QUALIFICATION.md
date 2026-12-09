# M1.3.1 Browser Qualification & CI Reliability

**Milestone:** M1.3.1 (M1.3.1-K & M1.3.1-L)  
**Driver:** Versioned `playwright` devDependency + Playwright Node.js API (`scripts/verify-browser.mjs`)  
**CI Workflow:** `.github/workflows/ci.yml` (`deploy.yml` preserved intact)

---

## 1. Root Cause of Prior CI Failure (Run `48159036540`)

In M1.3, `.github/workflows/ci.yml` installed `@playwright/cli` globally without version pinning (`npm install -g @playwright/cli`) and invoked CLI commands (`playwright-cli install chromium` / `playwright-cli ...`). An upstream CLI argument change caused CI to fail with:

```text
error: too many arguments: expected 0, received 1
```

---

## 2. Structural Fix (M1.3.1-K)

1. Added pinned `playwright` as a `devDependency` in `package.json`.
2. Rewrote `scripts/verify-browser.mjs` to use the stable Playwright Node.js API (`import { chromium } from 'playwright'`) with automatic fallback to pre-installed headless Chromium in local container environments and standard `npx playwright install --with-deps chromium` in GitHub Actions.
3. Built a lightweight in-process static HTTP server serving the actual minified Vite production build (`dist/`) simultaneously at:
   - Root path `/`
   - GitHub Pages sub-path `/candles/` (verifying relative asset resolution, Web Worker module loading, and zero 404s under `base: './'`).
4. Left `.github/workflows/deploy.yml` completely unchanged.

---

## 3. Verified Production Browser Qualification Scenarios

`npm run test:browser` executes and records all results to `reports/m1_3_1_browser_verification.json` plus screenshots in `reports/screenshots/`:

1. **Public `/` security guard:** Renders `.react-flow` with zero console/page errors and `window.__candlesRuntime === undefined`.
2. **GitHub Pages `/candles/` compatibility:** Loads cleanly, resolves all assets with zero 404s, and completes Web Worker acoustic analysis under `/candles/`.
3. **Unavailable `localStorage` resilience:** Simulates `SecurityError` on all `localStorage` methods and verifies zero uncaught `pageerror` exceptions.
4. **Live Web AudioWorklet:** Initializes `AudioContext` + `AudioWorklet` via real user gesture (`Play Test Impulse`), switches presets (`Tape Echo`, `4x4 FDN Reverb`, `Shimmer Reverb`) with active audio output, verifies `UPDATE_PARAMS` fast path, structural edits, bypass toggle, macro grouping, undo, and Panic/Restart recovery.
5. **Acoustic Analysis Lab (Web Worker):** Runs default LTI capture, verifies cancellation + stale-result rejection, runs `stereo-matrix` (2x2 matrix), runs nonlinear (`limiterMode = 'on'`) verifying `NONLINEAR` + validity caveat badge, switches all 5 STFT spectrogram modes (`combinedEnergy`, `left`, `right`, `mid`, `side`), verifies `FULL` spectral coverage badge, saves v2 Reproducible snapshots, and verifies isolated `Re-run` leaves the active editor graph untouched.
6. **Atomic Project Persistence:** Saves project, rejects malformed project JSON atomically without modifying open editor state, and imports a valid project round-trip cleanly.

---

## 4. Web Worker & Cooperative Fallback Robustness (M1.3.1-L)

`AcousticAnalysisClient` validates `AnalysisConfig` BEFORE spawning or posting, enforces concurrency = 1 with monotonic `jobId` stale-result rejection, cleanly terminates and respawns workers on cancellation/crash, and replaces synchronous main-thread blocking with a true cooperative chunked async fallback (`setTimeout(..., 0)` slice yielding with mid-run `AbortSignal` checks and an explicit 15-second fallback cap).
