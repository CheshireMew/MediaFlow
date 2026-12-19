import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Sidebar } from "../components/translator/Sidebar";
import { glossaryService } from "../services/domain";
import { initI18nWithNamespaces } from "../i18n";
import i18n from "../i18n";
import { useGlossary } from "../hooks/useGlossary";
import { useTranslatorStore } from "../stores/translatorStore";
import { StrictMode } from "react";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("loads saved terms on entry and can recover from a failed first read", async () => {
  useTranslatorStore.setState({ glossary: [] });
  const terms = [{ id: "saved", source: "MediaFlow", target: "媒体工作站", note: null, category: null }];
  const read = vi.spyOn(glossaryService, "listTerms").mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(terms);
  const { result } = renderHook(() => useGlossary(), { wrapper: StrictMode });
  await waitFor(() => expect(result.current.loadFailed).toBe(true));
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { await result.current.refreshGlossary(); });
  expect(result.current.loading).toBe(false);
  expect(result.current.loadFailed).toBe(false);
  expect(result.current.glossary).toEqual(terms);
});

it("refreshes after a mutation instead of reusing an older in-flight list", async () => {
  useTranslatorStore.setState({ glossary: [] });
  let release!: (terms: Awaited<ReturnType<typeof glossaryService.listTerms>>) => void;
  const oldRead = new Promise<Awaited<ReturnType<typeof glossaryService.listTerms>>>(resolve => { release = resolve; });
  const added = { id: "new", source: "Whisper", target: "语音识别" };
  const read = vi.spyOn(glossaryService, "listTerms").mockReturnValueOnce(oldRead).mockResolvedValueOnce([added]);
  vi.spyOn(glossaryService, "addTerm").mockResolvedValue(added);
  const { result } = renderHook(() => useGlossary());
  await act(async () => result.current.addTerm(added.source, added.target));
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.glossary).toEqual([added]);
  await act(async () => { release([]); await oldRead; });
  expect(result.current.glossary).toEqual([added]);
});

it("shows a failed glossary commit and keeps the user's input for retry", async () => {
  await initI18nWithNamespaces("zh", ["translator"]);
  const fetchRequest = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    code: "glossary_save_failed", message: "The glossary could not be saved", details: {},
  }), { status: 500, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchRequest);
  render(<Sidebar isOpen onClose={vi.fn()} glossary={[]}
    onAddTerm={async (source, target) => { await glossaryService.addTerm({ source, target }); }}
    onDeleteTerm={vi.fn()} />);
  const source = screen.getByRole("textbox", { name: i18n.t("glossary.sourcePlaceholder", { ns: "translator" }) });
  const target = screen.getByRole("textbox", { name: i18n.t("glossary.targetPlaceholder", { ns: "translator" }) });
  fireEvent.change(source, { target: { value: "source" } });
  fireEvent.change(target, { target: { value: "target" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: i18n.t("glossary.addTerm", { ns: "translator" }) })));
  expect(await screen.findByRole("alert")).toHaveTextContent(i18n.t("glossary.saveFailed", { ns: "translator" }));
  expect(source).toHaveValue("source");
  expect(target).toHaveValue("target");
  expect(String(fetchRequest.mock.calls[0][0])).toContain("/glossary/");
});
