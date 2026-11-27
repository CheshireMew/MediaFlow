import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SegmentsTable } from "../components/translator/SegmentsTable";
import { useTranslator } from "../hooks/useTranslator";
import { useTranslatorStore } from "../stores/translatorStore";

vi.mock("../hooks/useTranslationTask", () => ({ useTranslationTask: () => ({}) }));
vi.mock("../hooks/useGlossary", () => ({ useGlossary: () => ({ glossary: [] }) }));
vi.mock("../hooks/useFileIO", () => ({ useFileIO: () => ({}) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const segments = (text: string) => [{ id: "1", start: 0, end: 1, text }];
function Workspace({ visible = true }: { visible?: boolean }) {
  const translator = useTranslator();
  return visible ? <SegmentsTable sourceSegments={translator.sourceSegments} targetSegments={translator.targetSegments}
    onUpdateTarget={translator.updateTargetSegment} onFileSelect={vi.fn()} /> : null;
}

beforeEach(() => useTranslatorStore.setState({ sourceSegments: segments("source"), targetSegments: segments("original") }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test.each(["source", "target"])("an unmounting row cannot flush its draft over a replacement %s", (changed) => {
  const { rerender } = render(<Workspace />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "old draft" } });
  act(() => {
    useTranslatorStore.setState({ ...(changed === "source" ? { sourceSegments: segments("new source") } : {}),
      targetSegments: segments("replacement") });
    rerender(<Workspace visible={false} />);
  });
  expect(useTranslatorStore.getState().targetSegments[0].text).toBe("replacement");
});

test("an unmounting row still saves the current document's draft", () => {
  const { rerender } = render(<Workspace />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "current draft" } });
  rerender(<Workspace visible={false} />);
  expect(useTranslatorStore.getState().targetSegments[0].text).toBe("current draft");
});
