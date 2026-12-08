import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { audioEngine } from './audio/AudioEngine';
import { useStore } from './store';

// Lightweight diagnostic bridge for automated browser verification on production builds
declare global {
  interface Window {
    __candlesRuntime?: {
      audioEngine: typeof audioEngine;
      useStore: typeof useStore;
    };
  }
}

if (typeof window !== 'undefined') {
  window.__candlesRuntime = { audioEngine, useStore };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
