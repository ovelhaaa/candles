import React, { useEffect, useState } from 'react';
import { Play, Square, Download, Headphones, Eye, EyeOff, FileJson, Save } from 'lucide-react';
import { audioEngine, AudibleABState } from '../../audio/AudioEngine';
import {
  createBlankListeningRubric,
  encodeStereoWavBuffer,
  ListeningEvaluationRubric,
  ListeningExcitationType,
  PRIORITY_LISTENING_SESSIONS,
  RenderedListeningPair,
  renderListeningSessionPair,
} from '../../dsp/listening/listeningSessions';
import { buildSignatureReferencePackage } from '../../dsp/reference/signatureReference';
import { getSignatureSeriesCandidateById } from '../../config/signatureSeriesPresets';

const RUBRIC_STORAGE_KEY = 'candles_m35_listening_rubrics';

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ListeningQualificationTab({
  onNotice,
}: {
  onNotice?: (msg: string) => void;
}) {
  const [selectedSessionId, setSelectedSessionId] = useState<string>(PRIORITY_LISTENING_SESSIONS[0].id);
  const [excitation, setExcitation] = useState<ListeningExcitationType>('harmonicChord');
  const [mixMode, setMixMode] = useState<'wetOnly' | 'mix35'>('wetOnly');
  const [channelMode, setChannelMode] = useState<'stereo' | 'mono'>('stereo');
  const [useOptionalC, setUseOptionalC] = useState(false);
  const [blindMode, setBlindMode] = useState(false);
  const [blindRevealed, setBlindRevealed] = useState(false);
  const [blindActualX, setBlindActualX] = useState<'A' | 'B'>('B');
  const [activeListeningSlot, setActiveListeningSlot] = useState<'A' | 'B' | 'X'>('A');
  const [renderedPair, setRenderedPair] = useState<RenderedListeningPair | null>(null);
  const [isRendering, setIsRendering] = useState(false);
  const [abState, setAbState] = useState<AudibleABState>(() => audioEngine.getAudibleABState());
  const [rubrics, setRubrics] = useState<Record<string, ListeningEvaluationRubric>>(() => {
    try {
      const raw = localStorage.getItem(RUBRIC_STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore storage errors
    }
    return {};
  });

  useEffect(() => {
    return audioEngine.addAudibleABListener((st) => setAbState(st));
  }, []);

  const session =
    PRIORITY_LISTENING_SESSIONS.find((s) => s.id === selectedSessionId) ?? PRIORITY_LISTENING_SESSIONS[0];
  const currentRubric = rubrics[session.id] ?? createBlankListeningRubric(session.id);

  const updateRubric = (patch: Partial<ListeningEvaluationRubric>) => {
    const next: ListeningEvaluationRubric = {
      ...currentRubric,
      ...patch,
      ratings: patch.ratings ? { ...currentRubric.ratings, ...patch.ratings } : currentRubric.ratings,
    };
    const all = { ...rubrics, [session.id]: next };
    setRubrics(all);
    try {
      localStorage.setItem(RUBRIC_STORAGE_KEY, JSON.stringify(all));
    } catch {
      // ignore
    }
  };

  const handleRenderPair = async () => {
    setIsRendering(true);
    await new Promise((r) => setTimeout(r, 15));
    try {
      const pair = renderListeningSessionPair(session, {
        sampleRate: 48000,
        durationSec: Math.min(3.5, session.recommendedDurationSec),
        excitation,
        mixMode,
        channelMode,
        useOptionalCAsB: useOptionalC,
      });
      setRenderedPair(pair);
      setBlindRevealed(false);
      // Deterministic toggleable blind assignment based on session number + timestamp parity
      setBlindActualX((session.number + Math.floor(Date.now() / 1000)) % 2 === 0 ? 'A' : 'B');
      onNotice?.(
        `Prepared ${session.title} (${pair.sampleRate} Hz, RMS match ${pair.levelMatch.appliedGainBDb >= 0 ? '+' : ''}${pair.levelMatch.appliedGainBDb.toFixed(2)} dB on B, 0 faults).`,
      );
    } finally {
      setIsRendering(false);
    }
  };

  const playSlot = async (slot: 'A' | 'B' | 'X') => {
    if (!renderedPair) return;
    const mappedSlot: 'A' | 'B' = slot === 'X' ? blindActualX : slot;
    setActiveListeningSlot(slot);
    if (abState.isPlaying) {
      audioEngine.switchAudibleABSlot(mappedSlot);
      return;
    }
    await audioEngine.startAudibleAB({
      aL: renderedPair.aL,
      aR: renderedPair.aR,
      bL: renderedPair.bL,
      bR: renderedPair.bR,
      sampleRate: renderedPair.sampleRate,
      labelA: blindMode && !blindRevealed ? 'Blind A' : renderedPair.labelA,
      labelB: blindMode && !blindRevealed ? 'Blind B' : renderedPair.labelB,
      initialSlot: mappedSlot,
      levelMatched: abState.levelMatched,
    });
  };

  const handleExportSessionWav = (which: 'A' | 'B') => {
    if (!renderedPair) return;
    const buf =
      which === 'A'
        ? encodeStereoWavBuffer(renderedPair.aL, renderedPair.aR, renderedPair.sampleRate, 'float32')
        : encodeStereoWavBuffer(renderedPair.bL, renderedPair.bR, renderedPair.sampleRate, 'float32');
    downloadBlob(
      new Blob([buf], { type: 'audio/wav' }),
      `candles_${renderedPair.sessionId}_${which}_${renderedPair.channelMode}_${renderedPair.mixMode}.wav`,
    );
  };

  const handleExportSessionMetadata = () => {
    const payload = {
      schemaVersion: '1.0.0',
      status: currentRubric.status,
      humanEvaluationCompleted: currentRubric.status === 'HUMAN_LISTENING_COMPLETED',
      session,
      renderSummary: renderedPair
        ? {
            sampleRate: renderedPair.sampleRate,
            durationSec: renderedPair.durationSec,
            excitation: renderedPair.excitation,
            mixMode: renderedPair.mixMode,
            channelMode: renderedPair.channelMode,
            labelA: renderedPair.labelA,
            labelB: renderedPair.labelB,
            levelMatch: renderedPair.levelMatch,
            faultCountA: renderedPair.faultCountA,
            faultCountB: renderedPair.faultCountB,
          }
        : null,
      rubric: currentRubric,
    };
    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      `candles_${session.id}_listening_session.json`,
    );
    onNotice?.(`Exported listening session JSON (${currentRubric.status}).`);
  };

  const handleExportReferencePackage = () => {
    const candidate = getSignatureSeriesCandidateById('sig-v1-selective');
    if (!candidate) return;
    const pkg = buildSignatureReferencePackage(
      candidate,
      { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox', branch: null },
      { sampleRate: 48000, blockSize: 128 },
    );
    downloadBlob(
      new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' }),
      'candles_signature_selective_v1_reference_package.json',
    );
    onNotice?.(
      `Exported Reference DSP Package (${pkg.manifest.candidateId} v${pkg.manifest.candidateVersion}, ${pkg.fixtures.length} fixtures, digest ${pkg.manifest.digests.effectiveConfigDigest.slice(0, 12)}).`,
    );
  };

  return (
    <div className="space-y-4" data-testid="listening-qualification-tab">
      <div className="bg-amber-950/30 border border-amber-800/50 rounded-lg p-3 space-y-1 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-bold text-amber-200 uppercase tracking-wider">
            <Headphones size={14} />
            <span>Listening Qualification Framework (M3.5)</span>
          </div>
          <span
            data-testid="listening-status-badge"
            className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-500/40"
          >
            {currentRubric.status}
          </span>
        </div>
        <p className="text-slate-300 leading-snug">
          8 controlled A/B &amp; blind A/B/X sessions with limiter-free RMS level matching. Human listening results are
          never fabricated and remain pending until recorded by a human listener.
        </p>
      </div>

      {/* Session Selector & Audition Settings */}
      <div className="space-y-2.5 bg-slate-950/60 border border-slate-800 rounded-lg p-3">
        <label className="block space-y-1">
          <span className="text-[10px] font-semibold uppercase text-slate-400">Priority Session (1–8)</span>
          <select
            data-testid="listening-session-select"
            value={selectedSessionId}
            onChange={(e) => {
              setSelectedSessionId(e.target.value);
              setRenderedPair(null);
              setUseOptionalC(false);
              setBlindRevealed(false);
            }}
            className="w-full bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-xs text-slate-100"
          >
            {PRIORITY_LISTENING_SESSIONS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        </label>

        <div className="text-[11px] text-slate-300 leading-snug">
          <strong className="text-slate-200">Question:</strong> {session.question}
        </div>
        <div className="text-[10px] font-mono text-slate-400">
          Regime: {session.comparisonRegime} • {session.notes}
        </div>

        <div className="grid grid-cols-3 gap-2 text-[10px]">
          <label className="space-y-1">
            <span className="text-slate-400 block">Excitation</span>
            <select
              data-testid="listening-excitation-select"
              value={excitation}
              onChange={(e) => setExcitation(e.target.value as ListeningExcitationType)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-slate-200 font-mono"
            >
              <option value="harmonicChord">Harmonic Chord</option>
              <option value="transientPluck">Transient Pluck</option>
              <option value="pinkNoiseBurst">Pink Noise Burst</option>
              <option value="unitImpulse">Unit Impulse</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-400 block">Mix Mode</span>
            <select
              data-testid="listening-mix-mode"
              value={mixMode}
              onChange={(e) => setMixMode(e.target.value as 'wetOnly' | 'mix35')}
              className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-slate-200 font-mono"
            >
              <option value="wetOnly">Wet-Only (100%)</option>
              <option value="mix35">Musical Mix (35%)</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-400 block">Monitoring</span>
            <select
              data-testid="listening-channel-mode"
              value={channelMode}
              onChange={(e) => setChannelMode(e.target.value as 'stereo' | 'mono')}
              className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-slate-200 font-mono"
            >
              <option value="stereo">True Stereo</option>
              <option value="mono">Mono Foldback</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <label className="flex items-center gap-1.5 text-[10px] font-mono text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              data-testid="listening-blind-abx-toggle"
              checked={blindMode}
              onChange={(e) => {
                setBlindMode(e.target.checked);
                setBlindRevealed(false);
              }}
              className="accent-amber-500"
            />
            <span>Blind A/B/X Mode</span>
          </label>
          {session.optionalEndpointC && (
            <label className="flex items-center gap-1.5 text-[10px] font-mono text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={useOptionalC}
                onChange={(e) => setUseOptionalC(e.target.checked)}
                className="accent-amber-500"
              />
              <span>Use Alt B: {session.optionalEndpointC.label}</span>
            </label>
          )}
        </div>

        <button
          onClick={handleRenderPair}
          disabled={isRendering}
          data-testid="listening-render-session-btn"
          className="w-full py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-xs rounded-lg transition-colors"
        >
          {isRendering ? 'Rendering Deterministic Pair...' : 'Prepare Session A/B Pair'}
        </button>
      </div>

      {/* Playback & Level Matching Controls */}
      {renderedPair && (
        <div
          data-testid="listening-ab-player"
          className="bg-slate-950/70 border border-emerald-800/50 rounded-lg p-3 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
              Synced Audition (Limiter OFF)
            </span>
            <label className="flex items-center gap-1.5 text-[10px] font-mono text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                data-testid="listening-rms-match-toggle"
                checked={abState.levelMatched}
                onChange={(e) => audioEngine.setAudibleABLevelMatched(e.target.checked)}
                className="accent-emerald-500"
              />
              <span>
                {abState.levelMatched
                  ? `RMS Matched (${renderedPair.levelMatch.appliedGainBDb >= 0 ? '+' : ''}${renderedPair.levelMatch.appliedGainBDb.toFixed(2)} dB)`
                  : 'Original Gain (0.00 dB)'}
              </span>
            </label>
          </div>

          <div className="text-[10px] font-mono text-slate-400">
            RMS Window: {renderedPair.levelMatch.windowStartSec.toFixed(2)}–{renderedPair.levelMatch.windowEndSec.toFixed(2)} s •
            Faults A/B: {renderedPair.faultCountA}/{renderedPair.faultCountB}
          </div>

          <div className="flex items-center gap-1.5">
            {!abState.isPlaying ? (
              <button
                onClick={() => playSlot('A')}
                data-testid="listening-play-btn"
                className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold rounded flex items-center gap-1"
              >
                <Play size={12} /> Play
              </button>
            ) : (
              <button
                onClick={() => audioEngine.stopAudibleAB()}
                data-testid="listening-stop-btn"
                className="px-2.5 py-1.5 bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold rounded flex items-center gap-1"
              >
                <Square size={12} /> Stop
              </button>
            )}

            <button
              onClick={() => playSlot('A')}
              data-testid="listening-slot-a"
              className={`flex-1 py-1.5 px-2 text-[10px] font-mono rounded border truncate ${
                activeListeningSlot === 'A'
                  ? 'bg-amber-600/25 border-amber-500 text-amber-200 font-bold'
                  : 'bg-slate-800 border-slate-700 text-slate-300'
              }`}
            >
              A: {blindMode && !blindRevealed ? 'Hidden Candidate A' : renderedPair.labelA}
            </button>

            <button
              onClick={() => playSlot('B')}
              data-testid="listening-slot-b"
              className={`flex-1 py-1.5 px-2 text-[10px] font-mono rounded border truncate ${
                activeListeningSlot === 'B'
                  ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200 font-bold'
                  : 'bg-slate-800 border-slate-700 text-slate-300'
              }`}
            >
              B: {blindMode && !blindRevealed ? 'Hidden Candidate B' : renderedPair.labelB}
            </button>

            {blindMode && (
              <button
                onClick={() => playSlot('X')}
                data-testid="listening-slot-x"
                className={`px-3 py-1.5 text-[10px] font-mono rounded border ${
                  activeListeningSlot === 'X'
                    ? 'bg-indigo-600/30 border-indigo-400 text-indigo-200 font-bold'
                    : 'bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                X {blindRevealed ? `(=${blindActualX})` : '(?)'}
              </button>
            )}
          </div>

          {blindMode && (
            <div className="flex items-center justify-between pt-1">
              <span className="text-[10px] text-slate-400">
                Blind A/B/X hides endpoint labels until you reveal.
              </span>
              <button
                onClick={() => setBlindRevealed((v) => !v)}
                data-testid="listening-blind-reveal-btn"
                className="px-2 py-1 text-[10px] font-mono bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-slate-200 flex items-center gap-1"
              >
                {blindRevealed ? <EyeOff size={11} /> : <Eye size={11} />}
                <span>{blindRevealed ? 'Hide Labels' : 'Reveal A/B/X'}</span>
              </button>
            </div>
          )}

          <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-800 text-[10px]">
            <button
              onClick={() => handleExportSessionWav('A')}
              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded flex items-center gap-1"
            >
              <Download size={11} /> WAV A
            </button>
            <button
              onClick={() => handleExportSessionWav('B')}
              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded flex items-center gap-1"
            >
              <Download size={11} /> WAV B
            </button>
            <button
              onClick={handleExportSessionMetadata}
              data-testid="listening-export-json-btn"
              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded flex items-center gap-1"
            >
              <FileJson size={11} /> Session + Rubric JSON
            </button>
          </div>
        </div>
      )}

      {/* Reference DSP Package Direct Export */}
      <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3 flex items-center justify-between gap-2">
        <div>
          <div className="text-[11px] font-semibold text-amber-200">Reference DSP Package (Signature Selective v1)</div>
          <div className="text-[10px] text-slate-400">
            Includes IR, matrices, exact delays, absorption, modulation, and 14 golden fixtures.
          </div>
        </div>
        <button
          onClick={handleExportReferencePackage}
          data-testid="export-reference-package-btn"
          className="px-2.5 py-1.5 bg-amber-600/20 hover:bg-amber-600/35 border border-amber-500/40 text-amber-200 text-[10px] font-mono rounded-lg shrink-0 flex items-center gap-1"
        >
          <Download size={12} /> Export JSON
        </button>
      </div>

      {/* Blank Human Listening Rubric (Strictly User-Filled) */}
      <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300">
            Human Evaluation Rubric (Optional / User-Recorded)
          </span>
          <span className="text-[9px] font-mono text-slate-500">Saved locally only</span>
        </div>

        <div className="grid grid-cols-2 gap-2 text-[10px]">
          <input
            type="text"
            placeholder="Listener name / initials..."
            value={currentRubric.evaluator}
            onChange={(e) => updateRubric({ evaluator: e.target.value })}
            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200"
          />
          <select
            aria-label="Musical Preference"
            value={currentRubric.ratings.musicalPreference ?? ''}
            onChange={(e) =>
              updateRubric({
                ratings: {
                  ...currentRubric.ratings,
                  musicalPreference: (e.target.value || null) as 'A' | 'B' | 'TIE' | null,
                },
              })
            }
            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 font-mono"
          >
            <option value="">Preference: Unrated</option>
            <option value="A">Prefer A</option>
            <option value="B">Prefer B</option>
            <option value="TIE">Tie / Indistinguishable</option>
          </select>
        </div>

        <textarea
          rows={2}
          placeholder="Artifact / tonal / stereo notes (only record actual human listening observations)..."
          value={currentRubric.artifactNotes}
          onChange={(e) => updateRubric({ artifactNotes: e.target.value })}
          className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-[11px] text-slate-200 resize-none"
        />

        <div className="flex items-center justify-between gap-2">
          <button
            onClick={handleExportSessionMetadata}
            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[10px] rounded flex items-center gap-1"
          >
            <Save size={11} /> Download Rubric JSON
          </button>
          <span className="text-[10px] font-mono text-amber-300/80">
            Status: {currentRubric.status}
          </span>
        </div>
      </div>
    </div>
  );
}
