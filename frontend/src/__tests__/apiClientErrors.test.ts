/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiClient } from "../api/client";
import { toast } from "../utils/toast";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("apiClient transport errors", () => {
  it('reads preview progress across split stream chunks and returns the final reference', async () => {
    const encoder = new TextEncoder();
    const media = { path: 'E:/cache/预览.mp4', name: '预览.mp4' };
    const bytes = encoder.encode([
      JSON.stringify({ event: 'progress', progress: { phase: 'converting', progress: 25 } }),
      JSON.stringify({ event: 'result', result: { source_ref: media, media_ref: media, remuxed: true } }),
    ].join('\n'));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new ReadableStream({
      start(controller) { for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7)); controller.close(); },
    }))));
    const onProgress = vi.fn();
    const result = await apiClient.resolveEditorPreviewMediaSource({ video_ref: media }, { onProgress });
    expect(onProgress).toHaveBeenCalledWith({ phase: 'converting', progress: 25 });
    expect(result.media_ref).toEqual(media);
  });

  it('reports stream conversion failures instead of opening the source', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"event":"error","message":"conversion failed"}\n')));
    await expect(apiClient.resolveEditorPreviewMediaSource({ video_ref: { path: 'E:/bad.wmv', name: 'bad.wmv' } }, { onProgress: vi.fn() }))
      .rejects.toThrow('conversion failed');
  });
  it("throws a typed HTTP error without owning user notifications", async () => {
    const toastSpy = vi.spyOn(toast, "error");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({
        code: "request_validation_failed",
        message: "Invalid request",
        details: { field: "steps" },
      }),
      { status: 422, headers: { "content-type": "application/json" } },
    )));

    const error = await apiClient.listTasks().catch((caught) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      endpoint: "/tasks/",
      kind: "http",
      status: 422,
      code: "request_validation_failed",
      details: { field: "steps" },
      message: "Invalid request",
    });
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it("accepts an analysis response that arrives after the regular request deadline", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockImplementation((_, init: RequestInit) => (
      new Promise((resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        setTimeout(() => resolve(Response.json({ type: "single", title: "我的交易系統" })), 36_400);
      })
    )));
    const pending = apiClient.analyzeUrl("https://youtu.be/K2OiWFYyP7Y");
    const result = expect(pending).resolves.toMatchObject({ type: "single", title: "我的交易系統" });
    await vi.advanceTimersByTimeAsync(36_400);
    await result;
  });

  it("distinguishes transport timeouts", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockImplementation((_, init: RequestInit) => (
      new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      })
    )));

    const pending = apiClient.listTasks().catch((caught) => caught);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(pending).resolves.toMatchObject({
      endpoint: "/tasks/",
      kind: "timeout",
    });
  });
});
