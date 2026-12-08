import React, { useEffect, useRef } from 'react';
import {
  DecayMetric,
  EchoDensityResult,
  OctaveBandResult,
  SpectralResult,
} from '../../dsp/analysis/types';

export function ImpulseWaveformCanvas({
  dataA,
  dataB,
  labelA = 'L',
  labelB = 'R',
  sampleRate,
  zoom = 1,
}: {
  dataA: Float32Array;
  dataB?: Float32Array;
  labelA?: string;
  labelB?: string;
  sampleRate: number;
  zoom?: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);

    const visibleSamples = Math.max(64, Math.floor(dataA.length / Math.max(1, zoom)));
    let maxPeak = 1e-6;
    for (let i = 0; i < visibleSamples; i++) {
      const a = Math.abs(dataA[i]);
      if (a > maxPeak) maxPeak = a;
      if (dataB && i < dataB.length) {
        const b = Math.abs(dataB[i]);
        if (b > maxPeak) maxPeak = b;
      }
    }

    // Center axis
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const drawSeries = (buf: Float32Array, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      const samplesPerPx = Math.max(1, visibleSamples / w);
      for (let x = 0; x < w; x++) {
        const s0 = Math.floor(x * samplesPerPx);
        const s1 = Math.min(visibleSamples, Math.max(s0 + 1, Math.floor((x + 1) * samplesPerPx)));
        let minV = 0;
        let maxV = 0;
        for (let i = s0; i < s1; i++) {
          const v = buf[i] / maxPeak;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
        const yTop = h / 2 - maxV * (h * 0.44);
        const yBot = h / 2 - minV * (h * 0.44);
        ctx.moveTo(x, yTop);
        ctx.lineTo(x, Math.max(yTop + 0.75, yBot));
      }
      ctx.stroke();
    };

    if (dataB) drawSeries(dataB, 'rgba(16, 185, 129, 0.55)');
    drawSeries(dataA, 'rgba(59, 130, 246, 0.9)');

    // Labels
    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`0 ms`, 6, h - 5);
    const durMs = (visibleSamples / sampleRate) * 1000;
    const endLabel = durMs >= 1000 ? `${(durMs / 1000).toFixed(2)}s` : `${durMs.toFixed(1)} ms`;
    ctx.fillText(endLabel, w - 50, h - 5);
    ctx.fillStyle = '#60a5fa';
    ctx.fillText(labelA, 6, 12);
    if (dataB) {
      ctx.fillStyle = '#34d399';
      ctx.fillText(labelB, 34, 12);
    }
    ctx.fillStyle = '#64748b';
    ctx.fillText(`peak ${maxPeak.toFixed(3)}`, w - 76, 12);
  }, [dataA, dataB, labelA, labelB, sampleRate, zoom]);

  return <canvas ref={ref} width={480} height={132} className="w-full h-32 rounded-lg border border-slate-800" />;
}

export function EdcDecayCanvas({
  timesSec,
  edcDbL,
  edcDbR,
  fitMetric,
  overlayTimesSec,
  overlayEdcDb,
}: {
  timesSec: Float32Array | number[];
  edcDbL: Float32Array | number[];
  edcDbR?: Float32Array | number[];
  fitMetric?: DecayMetric;
  overlayTimesSec?: number[];
  overlayEdcDb?: number[];
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);

    const maxTime = Math.max(
      0.01,
      timesSec.length > 0 ? timesSec[timesSec.length - 1] : 1,
      overlayTimesSec && overlayTimesSec.length > 0 ? overlayTimesSec[overlayTimesSec.length - 1] : 0,
    );
    const minDb = -70;
    const xOf = (t: number) => (t / maxTime) * w;
    const yOf = (db: number) => {
      const clamped = Math.max(minDb, Math.min(0, db));
      return ((0 - clamped) / (0 - minDb)) * (h - 24) + 12;
    };

    // Gridlines at 0, -10, -20, -35, -60 dB
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const db of [0, -10, -20, -35, -60]) {
      const y = yOf(db);
      ctx.strokeStyle = db === -60 ? '#334155' : '#1e293b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      ctx.fillStyle = '#64748b';
      ctx.fillText(`${db}dB`, 4, db === 0 ? y - 3 : y - 2);
    }

    const drawCurve = (ts: Float32Array | number[], vals: Float32Array | number[], color: string, dashed = false) => {
      if (ts.length === 0 || vals.length === 0) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = dashed ? 1.5 : 2;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      const len = Math.min(ts.length, vals.length);
      for (let i = 0; i < len; i++) {
        const x = xOf(ts[i]);
        const y = yOf(vals[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };

    if (edcDbR) drawCurve(timesSec, edcDbR, 'rgba(16, 185, 129, 0.55)');
    drawCurve(timesSec, edcDbL, '#3b82f6');
    if (overlayTimesSec && overlayEdcDb) {
      drawCurve(overlayTimesSec, overlayEdcDb, '#f59e0b', true);
    }

    // Regression line overlay
    if (
      fitMetric &&
      fitMetric.valid &&
      fitMetric.slopeDbPerSecond !== null &&
      fitMetric.interceptDb !== null &&
      fitMetric.timeRangeSec
    ) {
      const [t0, t1] = fitMetric.timeRangeSec;
      const y0 = fitMetric.slopeDbPerSecond * t0 + fitMetric.interceptDb;
      const y1 = fitMetric.slopeDbPerSecond * t1 + fitMetric.interceptDb;
      ctx.save();
      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(xOf(t0), yOf(y0));
      ctx.lineTo(xOf(t1), yOf(y1));
      ctx.stroke();
      ctx.restore();
    }

    ctx.fillStyle = '#94a3b8';
    ctx.fillText(`0s`, 32, h - 3);
    ctx.fillText(`${maxTime.toFixed(2)}s`, w - 42, h - 3);
  }, [timesSec, edcDbL, edcDbR, fitMetric, overlayTimesSec, overlayEdcDb]);

  return <canvas ref={ref} width={480} height={156} className="w-full h-40 rounded-lg border border-slate-800" />;
}

export function OctaveRt60Canvas({ bands }: { bands: OctaveBandResult[] }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);

    if (bands.length === 0) return;

    const values = bands.map((b) => (b.t20.valid ? b.t20.valueSec : b.t30.valid ? b.t30.valueSec : null));
    const maxRt = Math.max(1.0, ...values.filter((v): v is number => v !== null)) * 1.15;

    const padX = 28;
    const padBot = 22;
    const padTop = 16;
    const chartW = w - padX * 2;
    const chartH = h - padTop - padBot;
    const slotW = chartW / bands.length;

    ctx.strokeStyle = '#1e293b';
    ctx.beginPath();
    ctx.moveTo(padX, h - padBot);
    ctx.lineTo(w - padX, h - padBot);
    ctx.stroke();

    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    bands.forEach((b, idx) => {
      const val = values[idx];
      const cx = padX + idx * slotW + slotW / 2;
      const barW = Math.max(14, slotW * 0.56);

      if (val !== null) {
        const barH = Math.max(2, (val / maxRt) * chartH);
        const y = h - padBot - barH;
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(cx - barW / 2, y, barW, barH);
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'center';
        ctx.fillText(`${val.toFixed(2)}s`, cx, Math.max(11, y - 3));
      } else {
        ctx.fillStyle = '#475569';
        ctx.textAlign = 'center';
        ctx.fillText('N/A', cx, h - padBot - 6);
      }

      ctx.fillStyle = '#94a3b8';
      const fLabel = b.centerFreqHz >= 1000 ? `${b.centerFreqHz / 1000}k` : `${b.centerFreqHz}`;
      ctx.fillText(fLabel, cx, h - 6);
    });
    ctx.textAlign = 'left';
  }, [bands]);

  return <canvas ref={ref} width={480} height={148} className="w-full h-36 rounded-lg border border-slate-800" />;
}

export function SpectrumCanvas({
  freqHz,
  magDbL,
  magDbR,
  overlayFreqHz,
  overlayMagDb,
}: {
  freqHz: Float32Array | number[];
  magDbL: Float32Array | number[];
  magDbR?: Float32Array | number[];
  overlayFreqHz?: number[];
  overlayMagDb?: number[];
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);

    const fMin = 20;
    const fMax = 20000;
    const logMin = Math.log10(fMin);
    const logMax = Math.log10(fMax);
    const xOf = (f: number) => ((Math.log10(Math.max(fMin, Math.min(fMax, f))) - logMin) / (logMax - logMin)) * w;

    let maxDb = -60;
    for (let i = 0; i < magDbL.length; i++) {
      if (magDbL[i] > maxDb) maxDb = magDbL[i];
    }
    const topDb = Math.ceil(maxDb / 10) * 10 + 6;
    const botDb = topDb - 72;
    const yOf = (db: number) => ((topDb - Math.max(botDb, Math.min(topDb, db))) / (topDb - botDb)) * (h - 18) + 4;

    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const f of [50, 100, 250, 500, 1000, 2000, 4000, 8000, 16000]) {
      const x = xOf(f);
      ctx.strokeStyle = '#1e293b';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h - 14);
      ctx.stroke();
      ctx.fillStyle = '#64748b';
      const label = f >= 1000 ? `${f / 1000}k` : `${f}`;
      const labelX = Math.min(w - 22, x + 2);
      ctx.fillText(label, labelX, h - 3);
    }

    const drawLine = (fs: Float32Array | number[], ms: Float32Array | number[], color: string, dashed = false) => {
      if (fs.length === 0 || ms.length === 0) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      const len = Math.min(fs.length, ms.length);
      for (let i = 0; i < len; i++) {
        const x = xOf(fs[i]);
        const y = yOf(ms[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };

    if (magDbR) drawLine(freqHz, magDbR, 'rgba(16, 185, 129, 0.45)');
    drawLine(freqHz, magDbL, '#60a5fa');
    if (overlayFreqHz && overlayMagDb) {
      drawLine(overlayFreqHz, overlayMagDb, '#f59e0b', true);
    }
  }, [freqHz, magDbL, magDbR, overlayFreqHz, overlayMagDb]);

  return <canvas ref={ref} width={480} height={144} className="w-full h-36 rounded-lg border border-slate-800" />;
}

export function SpectrogramCanvas({ stft }: { stft: NonNullable<SpectralResult['stft']> }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);

    const { numFrames, numBins, magnitudesDb, minDb, maxDb } = stft;
    const span = Math.max(1, maxDb - minDb);
    const cellW = w / Math.max(1, numFrames);
    const cellH = (h - 14) / Math.max(1, numBins);

    for (let f = 0; f < numFrames; f++) {
      const rowOff = f * numBins;
      const x = f * cellW;
      for (let b = 0; b < numBins; b++) {
        const norm = Math.max(0, Math.min(1, (magnitudesDb[rowOff + b] - minDb) / span));
        const r = Math.round(norm < 0.5 ? norm * 120 : 60 + (norm - 0.5) * 390);
        const g = Math.round(norm < 0.35 ? norm * 90 : norm < 0.8 ? 31 + (norm - 0.35) * 360 : 193 + (norm - 0.8) * 310);
        const bl = Math.round(norm < 0.5 ? 25 + norm * 320 : Math.max(20, 185 - (norm - 0.5) * 260));
        ctx.fillStyle = `rgb(${Math.min(255, r)},${Math.min(255, g)},${Math.min(255, bl)})`;
        const y = h - 14 - (b + 1) * cellH;
        ctx.fillRect(x, y, Math.ceil(cellW), Math.ceil(cellH));
      }
    }

    ctx.fillStyle = '#94a3b8';
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('0s', 4, h - 3);
    const endT = stft.timesSec[stft.timesSec.length - 1] ?? 0;
    ctx.fillText(`${endT.toFixed(2)}s`, w - 38, h - 3);
    ctx.fillText('Nyquist', 4, 10);
  }, [stft]);

  return <canvas ref={ref} width={480} height={132} className="w-full h-32 rounded-lg border border-slate-800" />;
}

export function EchoDensityCanvas({
  density,
  overlayTimesSec,
  overlayNed,
}: {
  density: EchoDensityResult;
  overlayTimesSec?: number[];
  overlayNed?: number[];
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);

    const maxT = Math.max(0.05, density.timesSec[density.timesSec.length - 1] ?? 1);
    const maxY = Math.max(1.3, density.peakNed * 1.1);
    const xOf = (t: number) => (t / maxT) * w;
    const yOf = (v: number) => h - 16 - (Math.max(0, Math.min(maxY, v)) / maxY) * (h - 24);

    // Gaussian reference line NED = 1.0
    ctx.save();
    ctx.strokeStyle = '#334155';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(0, yOf(1.0));
    ctx.lineTo(w, yOf(1.0));
    ctx.stroke();
    ctx.restore();

    // Mixing threshold line
    ctx.save();
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(0, yOf(density.mixingThreshold));
    ctx.lineTo(w, yOf(density.mixingThreshold));
    ctx.stroke();
    ctx.restore();

    const draw = (ts: Float32Array | number[], vals: Float32Array | number[], color: string, dashed = false) => {
      if (ts.length === 0) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      const len = Math.min(ts.length, vals.length);
      for (let i = 0; i < len; i++) {
        const x = xOf(ts[i]);
        const y = yOf(vals[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };

    draw(density.timesSec, density.ned, '#a78bfa');
    if (overlayTimesSec && overlayNed) {
      draw(overlayTimesSec, overlayNed, '#f59e0b', true);
    }

    // Mixing time marker
    if (density.mixingTimeMs !== null) {
      const mx = xOf(density.mixingTimeMs / 1000);
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(mx, 4);
      ctx.lineTo(mx, h - 16);
      ctx.stroke();
    }

    ctx.fillStyle = '#94a3b8';
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('NED=1.0 (Gaussian)', 4, yOf(1.0) - 3);
    ctx.fillText('0s', 4, h - 3);
    ctx.fillText(`${maxT.toFixed(2)}s`, w - 38, h - 3);
  }, [density, overlayTimesSec, overlayNed]);

  return <canvas ref={ref} width={480} height={144} className="w-full h-36 rounded-lg border border-slate-800" />;
}

export function StereoCorrCanvas({
  timesSec,
  corr,
}: {
  timesSec: Float32Array;
  corr: Float32Array;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);

    const maxT = Math.max(0.05, timesSec[timesSec.length - 1] ?? 1);
    const xOf = (t: number) => (t / maxT) * w;
    const yOf = (c: number) => ((1 - Math.max(-1, Math.min(1, c))) / 2) * (h - 20) + 6;

    // 0 line
    ctx.strokeStyle = '#334155';
    ctx.beginPath();
    ctx.moveTo(0, yOf(0));
    ctx.lineTo(w, yOf(0));
    ctx.stroke();

    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < timesSec.length; i++) {
      const x = xOf(timesSec[i]);
      const y = yOf(corr[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = '#64748b';
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('+1', 4, 12);
    ctx.fillText('0', 4, yOf(0) - 2);
    ctx.fillText('-1', 4, h - 14);
    ctx.fillText(`${maxT.toFixed(2)}s`, w - 38, h - 3);
  }, [timesSec, corr]);

  return <canvas ref={ref} width={480} height={132} className="w-full h-32 rounded-lg border border-slate-800" />;
}
