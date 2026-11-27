import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Sidebar } from "../components/translator/Sidebar";
import { glossaryService } from "../services/domain";
import { initI18nWithNamespaces } from "../i18n";
import i18n from "../i18n";

afterEach(() => vi.unstubAllGlobals());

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
