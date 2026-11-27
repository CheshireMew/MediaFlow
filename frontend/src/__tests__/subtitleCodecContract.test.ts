import { describe, expect, it } from "vitest";
import contract from "../../../contracts/subtitle-codec-contract.json";
import { formatSRTTime, parseSRT, toSRT } from "../utils/subtitleParser";
import { serializeEditorSubtitles } from "../hooks/editor/editorFileHelpers";
import { formatTranslatorTimestamp } from "../hooks/translator/translatorFileHelpers";

describe("shared subtitle codec contract", () => {
  for (const sample of contract.timestamps) {
    it(`formats ${sample.seconds} consistently across output entry points`, () => {
      expect(formatSRTTime(sample.seconds)).toBe(sample.expected);
      expect(formatTranslatorTimestamp(sample.seconds)).toBe(sample.expected);
    });
  }
  for (const sample of contract.parsing) {
    it(`parses ${sample.id}`, () => {
      expect(parseSRT(sample.input)).toEqual(sample.expected);
    });
  }
  it("uses continuous output numbers and retains multiline content beyond 24 hours", () => {
    const sample = contract.serialization;
    expect(toSRT(sample.segments)).toBe(sample.expected);
    expect(serializeEditorSubtitles(sample.segments)).toBe(sample.expected);
    expect(parseSRT(sample.expected).map(segment => segment.text))
      .toEqual(sample.segments.map(segment => segment.text));
  });
  it.each([NaN, Infinity, -Infinity])("rejects nonfinite timestamp %s", value => {
    expect(() => formatSRTTime(value)).toThrow("finite");
  });
});
