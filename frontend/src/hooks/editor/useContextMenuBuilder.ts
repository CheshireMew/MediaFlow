import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { createOpenSubtitleFolderMenuItem } from "../../components/ui/subtitleFileContextMenuItems";
import type { MediaReference } from "../../services/ui/mediaReference";
import { toSRT } from "../../utils/subtitleParser";
import type { ContextMenuItem } from "../../components/ui/ContextMenu";
import type { SubtitleSegment } from "../../types/task";
import { toast } from "../../utils/toast";
import { useSegmentProcessingActions } from "./useSegmentProcessingActions";
import { captureEditorDocumentVersion } from "./editorDocumentLoad";

type ContextMenuEvent = MouseEvent | React.MouseEvent;

interface ContextMenuState {
  position: { x: number; y: number };
  items: ContextMenuItem[];
  targetId?: string;
}

interface UseContextMenuBuilderArgs {
  regions: SubtitleSegment[];
  selectedIds: string[];
  video: MediaReference | null;
  subtitle: MediaReference | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  selectSegment: (id: string, multi?: boolean, range?: boolean) => void;
  addSegment: (seg: SubtitleSegment) => void;
  addSegments: (segs: SubtitleSegment[]) => void;
  updateSegments: (
    updates: Array<Pick<SubtitleSegment, "id"> & Partial<SubtitleSegment>>,
  ) => void;
  mergeSegments: (ids: string[]) => void;
  splitSegment: (time: number, id?: string) => void;
  deleteSegments: (ids: string[]) => void;
  setContextMenu: (menu: ContextMenuState | null) => void;
}

// ─── Hook ───────────────────────────────────────────────────────
export function useContextMenuBuilder({
  regions,
  selectedIds,
  video,
  subtitle,
  videoRef,
  selectSegment,
  addSegment,
  addSegments,
  updateSegments,
  mergeSegments,
  splitSegment,
  deleteSegments,
  setContextMenu,
}: UseContextMenuBuilderArgs) {
  const { t } = useTranslation("editor");
  // Use ref to avoid re-creating callbacks when regions change
  const regionsRef = useRef(regions);
  regionsRef.current = regions;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const subtitleReferenceRef = useRef(subtitle);
  subtitleReferenceRef.current = subtitle;
  const { transcribeRegion, translateSegments } = useSegmentProcessingActions({
    video,
    addSegments,
  });

  const handleContextMenu = useCallback(
    (e: ContextMenuEvent, id: string, regionData?: { start: number; end: number }) => {
      const currentSelectedIds = selectedIdsRef.current;
      const existing = regionsRef.current.find((r) => String(r.id) === id);

      // ── Temporary region (drawn on waveform but not yet a segment) ──
      if (!existing && regionData) {
        setContextMenu({
          position: { x: e.clientX, y: e.clientY },
          targetId: id,
          items: [
            {
              label: t("contextMenu.insertBlank"),
              onClick: () => {
                const newId = String(Date.now());
                addSegment({
                  id: newId,
                  start: regionData.start,
                  end: regionData.end,
                  text: "",
                });
                setTimeout(() => selectSegment(newId, false, false), 50);
              },
            },
            {
              label: t("contextMenu.transcribeSelection"),
              onClick: async () => transcribeRegion(regionData, false),
            },
            {
              label: t("contextMenu.transcribeTranslateSelection"),
              onClick: async () => transcribeRegion(regionData, true),
            },
            { separator: true, label: "", onClick: () => {} },
            { label: t("contextMenu.cancel"), onClick: () => {} },
          ],
        });
        return;
      }

      // ── Existing segment context menu ───────────────────────────
      if (!currentSelectedIds.includes(id)) {
        selectSegment(id, false, false);
      }

      const targetSelectedIds = currentSelectedIds.includes(id) ? currentSelectedIds : [id];

      // Check continuity for merge
      const targetIdSet = new Set(targetSelectedIds);
      let firstIndex = -1;
      let lastIndex = -1;
      let selectedCount = 0;
      regionsRef.current.forEach((region, index) => {
        if (!targetIdSet.has(String(region.id))) return;
        if (firstIndex < 0) firstIndex = index;
        lastIndex = index;
        selectedCount++;
      });
      const isContinuous = selectedCount >= 2 && selectedCount === targetIdSet.size
        && lastIndex - firstIndex + 1 === selectedCount;

      const subtitlePath = subtitleReferenceRef.current?.path;

      const menu: ContextMenuItem[] = [
        {
          label: t("contextMenu.playSegment"),
          onClick: () => {
            const seg = regionsRef.current.find((r) => r.id === id);
            if (seg && videoRef.current) {
              videoRef.current.currentTime = seg.start;
              videoRef.current.play();
            }
          },
        },
        {
          label: t("contextMenu.translateSelection"),
          onClick: async () => {
            const selected = regionsRef.current.filter((r) =>
              targetIdSet.has(String(r.id)),
            );
            if (selected.length === 0) return;

            toast.info(t("contextMenu.translating"), 2000);

            try {
              const translated = await translateSegments(selected);
              if (translated.segments) {
                updateSegments(translated.segments);
                toast.success(t("contextMenu.translationComplete"));
              }
            } catch (error) {
              toast.error(t("contextMenu.translationFailed", {
                detail: error instanceof Error ? error.message : String(error),
              }));
            }
          },
        },
        { separator: true, label: "", onClick: () => {} },
        {
          label: t("contextMenu.copySelection"),
          onClick: async () => {
            const selected = regionsRef.current.filter((r) =>
              targetIdSet.has(String(r.id)),
            );
            if (selected.length === 0) return;
            const srtBlock = toSRT(selected);

            try {
              await navigator.clipboard.writeText(srtBlock);
              toast.success(t("contextMenu.copied", { count: selected.length }));
            } catch (error) {
              console.error("Copy failed", error);
              toast.error(t("contextMenu.copyFailed"));
            }
          },
        },
        {
          label: t("contextMenu.pasteReplace"),
          onClick: async () => {
            const isCurrent = captureEditorDocumentVersion();
            try {
              const text = await navigator.clipboard.readText();
              if (!text.trim()) {
                toast.error(t("contextMenu.clipboardEmpty"));
                return;
              }

              const { parseSRT } = await import("../../utils/subtitleParser");
              if (!isCurrent()) return;
              const parsed = parseSRT(text);

              let newTexts: string[];
              if (parsed.length > 0) {
                newTexts = parsed.map((p) => p.text);
              } else {
                newTexts = text
                  .split("\n")
                  .map((l) => l.trim())
                  .filter((l) => l);
              }

              const ids = targetSelectedIds.map(String);
              const count = Math.min(newTexts.length, ids.length);
              if (count === 0) {
                toast.error(t("contextMenu.clipboardInvalid"));
                return;
              }

              const updates = Array.from({ length: count }, (_, i) => ({
                id: ids[i],
                text: newTexts[i],
              }));
              updateSegments(updates);
              toast.success(t("contextMenu.replaced", { count }));
            } catch (err) {
              console.error("Paste failed", err);
              toast.error(t("contextMenu.clipboardReadFailed", {
                detail: err instanceof Error ? err.message : String(err),
              }));
            }
          },
        },
        createOpenSubtitleFolderMenuItem({
          label: t("contextMenu.openSubtitleFolder"),
          subtitlePath,
          onError: async (err) => {
            console.error("Failed to show subtitle in explorer", err);
            toast.error(t("contextMenu.openSubtitleFolderFailed", {
              detail: err instanceof Error ? err.message : String(err),
            }));
          },
        }),
        { separator: true, label: "", onClick: () => {} },
      ];

      if (isContinuous) {
        menu.push({
          label: t("contextMenu.mergeSegments", { count: targetSelectedIds.length }),
          onClick: () => mergeSegments(targetSelectedIds),
        });
      }

      menu.push({
        label: t("contextMenu.split"),
        onClick: () => {
          if (videoRef.current) splitSegment(videoRef.current.currentTime, id);
        },
      });

      menu.push({ separator: true, label: "", onClick: () => {} });

      menu.push({
        label: t("contextMenu.delete"),
        danger: true,
        onClick: () => {
          deleteSegments(targetSelectedIds);
        },
      });

      setContextMenu({
        position: { x: e.clientX, y: e.clientY },
        targetId: id,
        items: menu,
      });
    },
    [
      selectSegment,
      mergeSegments,
      splitSegment,
      deleteSegments,
      addSegment,
      updateSegments,
      setContextMenu,
      t,
      transcribeRegion,
      translateSegments,
      videoRef,
    ],
  );

  return { handleContextMenu };
}
