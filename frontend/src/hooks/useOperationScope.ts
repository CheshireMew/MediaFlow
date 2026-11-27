import { useCallback, useLayoutEffect, useRef } from "react";

/** An async result belongs to one committed document version and one command. */
export function useOperationScope(version: unknown, onInvalidated?: () => void) {
  const invalidated = useRef(onInvalidated);
  useLayoutEffect(() => { invalidated.current = onInvalidated; }, [onInvalidated]);
  const owner = useRef({ version, mounted: false, generation: 0, controller: null as AbortController | null });
  useLayoutEffect(() => {
    const current = owner.current;
    current.version = version;
    current.mounted = true;
    return () => {
      current.mounted = false;
      if (current.controller) {
        current.controller.abort();
        current.controller = null;
        invalidated.current?.();
      }
    };
  }, [version]);

  return useCallback(() => {
    const current = owner.current;
    current.controller?.abort();
    const controller = new AbortController();
    current.controller = controller;
    const generation = ++current.generation;
    const captured = current.version;
    const ownsLatest = () => current.mounted && current.generation === generation;
    return {
      signal: controller.signal,
      isCurrent: () => ownsLatest() && !controller.signal.aborted && current.version === captured,
      ownsLatest,
      finish: () => { if (current.controller === controller) current.controller = null; },
    };
  }, []);
}
