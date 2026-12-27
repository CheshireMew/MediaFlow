import type { EditorPreviewProgress, EditorPreviewEvent } from '../types/generatedApi';
import type { EditorPreviewMediaResponse, EditorWaveformPeaksResponse } from "../types/api";

const WAVEFORM_HEADER_BYTES = 24;
const WAVEFORM_BINARY_VERSION = 1;

export async function parsePreviewStream(response: Response, onProgress?: (progress: EditorPreviewProgress) => void) {
  if (!response.body) throw new Error('The preview progress stream is unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let result: EditorPreviewMediaResponse | undefined;
  const accept = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as EditorPreviewEvent;
    if (event.event === 'error') throw new Error(event.message || 'Media preview preparation failed');
    if (event.event === 'result' && event.result?.media_ref?.path && event.result.source_ref?.path) {
      result = event.result;
    } else if (event.event === 'progress' && event.progress
      && ['probing', 'converting'].includes(event.progress.phase)
      && Number.isFinite(event.progress.progress)) {
      onProgress?.(event.progress);
    } else {
      throw new Error('Invalid media preview progress event');
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      lines.forEach(accept);
      if (done) break;
    }
    accept(pending);
    if (!result) throw new Error('Media preview stream ended without a result');
    return result;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function parseWaveformResponse(
  response: Response,
): Promise<EditorWaveformPeaksResponse> {
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength < WAVEFORM_HEADER_BYTES) {
    throw new Error("Waveform response is shorter than its binary header");
  }
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );
  const version = view.getUint16(4, true);
  const channels = view.getUint16(6, true);
  const duration = view.getFloat64(8, true);
  const pointCount = view.getUint32(16, true);
  const pointsPerSecond = view.getFloat32(20, true);
  if (
    magic !== "MFWF"
    || version !== WAVEFORM_BINARY_VERSION
    || channels !== 1
    || pointCount < 2
    || pointCount % 2 !== 0
    || !Number.isFinite(duration)
    || duration < 0
    || !Number.isFinite(pointsPerSecond)
    || pointsPerSecond < 0
    || buffer.byteLength !== WAVEFORM_HEADER_BYTES + pointCount * 4
  ) {
    throw new Error("Waveform response has an invalid binary contract");
  }
  return {
    duration,
    points_per_second: pointsPerSecond,
    peaks: [new Float32Array(buffer, WAVEFORM_HEADER_BYTES, pointCount)],
  };
}
