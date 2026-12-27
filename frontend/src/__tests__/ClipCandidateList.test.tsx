/* @vitest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ClipCandidateList } from "../components/editor/ClipCandidateList";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { count?: number }) =>
      values?.count === undefined ? key : `${key}:${values.count}`,
  }),
}));

const candidate = {
  id: "clip-1",
  start: 1,
  end: 4,
  title: "Opening",
  reason: "Strong hook",
  score: 90,
  selected: true,
};

function renderList(overrides: Partial<React.ComponentProps<typeof ClipCandidateList>> = {}) {
  const props: React.ComponentProps<typeof ClipCandidateList> = {
    candidates: [candidate],
    activeClipId: candidate.id,
    isDetecting: false,
    canDetect: true,
    canCreate: true,
    onDetect: vi.fn(),
    onCreateClip: vi.fn(),
    onClipClick: vi.fn(),
    onToggleSelected: vi.fn(),
    onDeleteClip: vi.fn(),
    ...overrides,
  };
  return { ...render(<ClipCandidateList {...props} />), props };
}

describe("ClipCandidateList export UX", () => {
  it("exposes manual clip creation as a visible toolbar action", () => {
    const { props } = renderList();

    fireEvent.click(screen.getByText("clips.createButton"));

    expect(props.onCreateClip).toHaveBeenCalledOnce();
  });

  it("shows completed output count and opens the actual output folder", () => {
    const onOpenOutput = vi.fn();
    renderList({
      exportTask: {
        status: "completed",
        progress: 100,
        message_code: "completed",
        message_params: {},
        outputCount: 3,
        onOpenOutput,
      },
    });

    expect(screen.getByText("clips.exportCompleted:3")).toBeInTheDocument();
    fireEvent.click(screen.getByText("clips.openOutputFolder"));
    expect(onOpenOutput).toHaveBeenCalledOnce();
  });

  it("treats paused and cancelled tasks as non-spinning states", () => {
    const { container, rerender, props } = renderList({
      exportTask: {
        status: "paused",
        progress: 45,
        message_code: "paused",
        message_params: {},
      },
    });
    expect(screen.getByText("clips.exportPaused")).toBeInTheDocument();
    expect(container.querySelector(".animate-spin")).toBeNull();

    rerender(
      <ClipCandidateList
        {...props}
        exportTask={{
          status: "cancelled",
          progress: 45,
          message_code: "cancelled",
          message_params: {},
        }}
      />,
    );
    expect(screen.getByText("clips.exportCancelled")).toBeInTheDocument();
    expect(container.querySelector(".animate-spin")).toBeNull();
  });
});
