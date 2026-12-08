/**
 * Explicit Stereo Channel Routing Specification — M1.1
 *
 * Defines unambiguous transformations for every combination of
 * sourceChannel ('both' | 'l' | 'r' | 'mono_sum') and
 * targetChannel ('both' | 'l' | 'r').
 *
 * Transformation matrix (src = [L, R]):
 *   source='both'     -> extracted = [L, R]
 *   source='l'        -> extracted = [L, L]  (Left duplicated to dual-mono)
 *   source='r'        -> extracted = [R, R]  (Right duplicated to dual-mono)
 *   source='mono_sum' -> extracted = [0.5*(L+R), 0.5*(L+R)]
 *
 * Destination injection (into accumulator [dstL, dstR]):
 *   target='both' -> dstL += extracted.L; dstR += extracted.R
 *   target='l'    -> dstL += extracted.L  (Right channel untouched)
 *   target='r'    -> dstR += extracted.R  (Left channel untouched)
 *
 * Key properties:
 *   - Left -> Right (source='l', target='r'): extracted=[L,L] -> dstL+=0, dstR+=L
 *   - Right -> Left (source='r', target='l'): extracted=[R,R] -> dstL+=R, dstR+=0
 *   - Stereo -> Left (source='both', target='l'): extracted=[L,R] -> dstL+=L, dstR+=0
 *   - Stereo -> Right (source='both', target='r'): extracted=[L,R] -> dstL+=0, dstR+=R
 *   - Mono Sum -> Stereo (source='mono_sum', target='both'): dstL+=(L+R)/2, dstR+=(L+R)/2
 *   - Fan-in: additive accumulation (+=), commutative & independent of edge order.
 */

import { ChannelRouting, SourceChannelMode, TargetChannelMode } from './types';

const VALID_SOURCE_MODES = new Set<SourceChannelMode>(['both', 'l', 'r', 'mono_sum']);
const VALID_TARGET_MODES = new Set<TargetChannelMode>(['both', 'l', 'r']);

export const DEFAULT_CHANNEL_ROUTING: ChannelRouting = {
  source: 'both',
  target: 'both',
};

export function normalizeChannelRouting(
  rawSource?: string | null,
  rawTarget?: string | null,
): { routing: ChannelRouting; invalidSource?: string; invalidTarget?: string } {
  let source: SourceChannelMode = 'both';
  let target: TargetChannelMode = 'both';
  let invalidSource: string | undefined;
  let invalidTarget: string | undefined;

  if (rawSource !== undefined && rawSource !== null && rawSource !== '') {
    if (VALID_SOURCE_MODES.has(rawSource as SourceChannelMode)) {
      source = rawSource as SourceChannelMode;
    } else {
      invalidSource = rawSource;
    }
  }

  if (rawTarget !== undefined && rawTarget !== null && rawTarget !== '') {
    if (VALID_TARGET_MODES.has(rawTarget as TargetChannelMode)) {
      target = rawTarget as TargetChannelMode;
    } else {
      invalidTarget = rawTarget;
    }
  }

  return {
    routing: { source, target },
    invalidSource,
    invalidTarget,
  };
}

export function applyChannelRouting(
  srcL: number,
  srcR: number,
  routing: ChannelRouting,
): { addL: number; addR: number } {
  let valL: number;
  let valR: number;

  if (routing.source === 'l') {
    valL = srcL;
    valR = srcL;
  } else if (routing.source === 'r') {
    valL = srcR;
    valR = srcR;
  } else if (routing.source === 'mono_sum') {
    const m = (srcL + srcR) * 0.5;
    valL = m;
    valR = m;
  } else {
    valL = srcL;
    valR = srcR;
  }

  if (routing.target === 'l') {
    return { addL: valL, addR: 0 };
  }
  if (routing.target === 'r') {
    return { addL: 0, addR: valR };
  }
  return { addL: valL, addR: valR };
}
