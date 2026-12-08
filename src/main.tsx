import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { audioEngine } from './audio/AudioEngine';
import { useStore } from './store';

// Diagnostic bridge: enabled in dev mode or when explicitly requested via `?testBridge=1`
// so public production builds do not unconditionally expose internal runtime handles on `window`.
declare global {
  interface Window {
    __candlesRuntime?: {
      audioEngine: typeof audioEngine;
      useStore: typeof useStore;
    };
  }
}

if (typeof window !== 'undefined') {
  const params = new URLSearchParams(window.location.search);
  const isDev = Boolean((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV);
  const enableTestBridge = isDev || params.get('testBridge') === '1';
  if (enableTestBridge) {
    window.__candlesRuntime = { audioEngine, useStore };
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
