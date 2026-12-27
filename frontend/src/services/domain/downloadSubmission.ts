import type { AnalyzeResult } from "../../api/client";
import type { PipelineRequest } from "../../types/api";
import type { Task } from "../../types/task";
import type { DownloadHistoryItem } from "../../stores/downloaderStore";
import { createDownloadBatch, executionService, isDesktopRuntime } from "./executionService";
import { settingsService } from "./settingsService";
import i18n from "../../i18n";
import { enqueueExecutionTask } from "./executionFlow";

export type DownloadQueueItem = {
  url: string;
  title?: string;
  index?: number;
};

export type DownloadExtraInfo = Record<string, unknown> & {
  title?: string;
  direct_src?: string;
  media_kind?: "video" | "audio";
  suggested_filename?: string;
};

type QueueDownloadItemsOptions = {
  items: DownloadQueueItem[];
  playlistTitle?: string;
  extraInfo?: DownloadExtraInfo;
  onItemError?: (item: DownloadQueueItem, error: unknown) => void;
  downloadSubs: boolean;
  resolution: string;
  codec: string;
  lastAnalysis: AnalyzeResult | null;
  remoteTasksReady: boolean;
  addTask: (task: Task) => void;
  addToHistory: (item: DownloadHistoryItem) => void;
};

export function looksLikeXiaoyuzhouEpisode(url: string): boolean {
  return /^https?:\/\/(?:www\.)?xiaoyuzhoufm\.com\/episode\/[0-9a-f]{24}\/?(?:[?#].*)?$/i.test(
    url.trim(),
  );
}

function resolveDownloadFilename(
  item: DownloadQueueItem,
  itemCount: number,
  extraInfo: DownloadExtraInfo,
  lastAnalysis: AnalyzeResult | null,
) {
  if (itemCount === 1) {
    if (extraInfo.suggested_filename) {
      return extraInfo.suggested_filename;
    }
    if (lastAnalysis?.suggested_filename) {
      return lastAnalysis.suggested_filename;
    }
  }

  if (item.title) {
    return item.title;
  }

  if (itemCount === 1) {
    if (extraInfo.title) {
      return extraInfo.title;
    }
    if (lastAnalysis?.title) {
      return lastAnalysis.title;
    }
  }

  if (item.url.includes("douyin.com")) {
    return `Douyin_Video_${Date.now()}`;
  }

  return undefined;
}

function buildDownloadPipeline({
  item,
  itemCount,
  playlistTitle,
  extraInfo,
  downloadSubs,
  resolution,
  codec,
  lastAnalysis,
}: {
  item: DownloadQueueItem;
  itemCount: number;
  playlistTitle?: string;
  extraInfo: DownloadExtraInfo;
  downloadSubs: boolean;
  resolution: string;
  codec: string;
  lastAnalysis: AnalyzeResult | null;
}): PipelineRequest {
  const customFilename = resolveDownloadFilename(
    item,
    itemCount,
    extraInfo,
    lastAnalysis,
  );
  const isAudio = resolution === "audio" || extraInfo.media_kind === "audio"
    || lastAnalysis?.media_kind === "audio" || looksLikeXiaoyuzhouEpisode(item.url);

  return {
    pipeline_id: "downloader_tool",
    task_name: customFilename,
    steps: [
      {
        step_name: "download",
        params: {
          ...extraInfo,
          // Audio pages need to be resolved again by the backend so the original
          // episode URL remains available as the media request Referer.
          url: item.url,
          playlist_title: playlistTitle,
          playlist_items: item.index ? item.index.toString() : undefined,
          download_subs: isAudio ? false : downloadSubs,
          resolution: isAudio ? "audio" : resolution,
          codec,
          media_kind: isAudio ? "audio" : "video",
          filename: customFilename,
        },
      },
    ],
  };
}

export async function queueDownloadItems({
  items,
  playlistTitle,
  extraInfo,
  onItemError,
  downloadSubs,
  resolution,
  codec,
  lastAnalysis,
  remoteTasksReady,
  addTask,
  addToHistory,
}: QueueDownloadItemsOptions) {
  const downloadSettings = isDesktopRuntime()
    ? createDownloadBatch(await settingsService.getSettings())
    : undefined;

  if (!downloadSettings && !remoteTasksReady) {
    throw new Error(i18n.t("feedback.backendNotReady", { ns: "downloader" }));
  }

  for (const item of items) {
    try {
      const finalExtraInfo: DownloadExtraInfo = { ...(extraInfo ?? {}) };
      const pipeline = buildDownloadPipeline({
        item,
        itemCount: items.length,
        playlistTitle,
        extraInfo: finalExtraInfo,
        downloadSubs,
        resolution,
        codec,
        lastAnalysis,
      });
      const executionResult = downloadSettings
        ? await executionService.download(pipeline, downloadSettings)
        : await executionService.download(pipeline);
      const taskName = pipeline.task_name ?? undefined;
      const submission = enqueueExecutionTask({
        addTask,
        outcome: executionResult,
        descriptor: { type: "pipeline", name: taskName, request_params: pipeline },
      });
      addToHistory({
        id: submission.task_id,
        url: item.url,
        title: taskName || i18n.t("common:taskNames.unknownMedia"),
        timestamp: Date.now(),
      });
    } catch (error) {
      if (!onItemError) throw error;
      onItemError(item, error);
    }
  }
}
