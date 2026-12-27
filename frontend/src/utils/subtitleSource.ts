import type { SubtitleSegment } from "../types/task";
import { srtMilliseconds } from "./subtitleParser";

export function sameSubtitleTiming(left: SubtitleSegment, right: SubtitleSegment) {
  return srtMilliseconds(left.start) === srtMilliseconds(right.start)
    && srtMilliseconds(left.end) === srtMilliseconds(right.end);
}

export function sameSubtitleSource(left: SubtitleSegment[], right: SubtitleSegment[]) {
  return left.length === right.length && left.every((row, index) =>
    row.text === right[index]?.text && sameSubtitleTiming(row, right[index]));
}
