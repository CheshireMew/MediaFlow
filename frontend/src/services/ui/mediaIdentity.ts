import { getDesktopApi } from "../desktop/bridge";
import type { MediaReference } from "./mediaReference";

export async function verifyMediaSource(ref: MediaReference): Promise<MediaReference> {
  const inspect = getDesktopApi()?.inspectMedia;
  if (!inspect) return ref;
  const current = await inspect(ref.path);
  if (!current || (ref.file_version && current.file_version !== ref.file_version) ||
      (ref.size && ref.size !== current.size)) {
    throw new Error("Media changed or disappeared. Open the current file to use it.");
  }
  return { ...ref, ...current };
}
