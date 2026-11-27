/** JSON semantics with structural sharing for immutable store snapshots. */
export function createJsonSnapshotNormalizer() {
  const normalizedObjects = new WeakMap<object, unknown>();
  const active = new WeakSet<object>();

  function normalize(value: unknown): unknown {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'bigint') throw new TypeError('Workspace state cannot contain BigInt');
    if (typeof value !== 'object') return undefined;
    if (active.has(value)) throw new TypeError('Workspace state cannot contain a circular reference');
    if (normalizedObjects.has(value)) return normalizedObjects.get(value);
    active.add(value);
    try {
      let normalized: unknown;
      if (Array.isArray(value)) {
        const children = Array.from(value, child => normalize(child) ?? null);
        normalized = children.every((child, index) => Object.is(child, value[index])) ? value : children;
      } else if (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) {
        if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
          const serialized = JSON.stringify(value);
          normalized = serialized === undefined ? undefined : JSON.parse(serialized);
        } else {
          const entries: Array<[string, unknown]> = [];
          let unchanged = true;
          for (const [key, child] of Object.entries(value)) {
            const next = normalize(child);
            if (next === undefined) { unchanged = false; continue; }
            unchanged &&= Object.is(next, child);
            entries.push([key, next]);
          }
          normalized = unchanged ? value : Object.fromEntries(entries);
        }
      } else {
        const serialized = JSON.stringify(value);
        normalized = serialized === undefined ? undefined : JSON.parse(serialized);
      }
      normalizedObjects.set(value, normalized);
      return normalized;
    } finally {
      active.delete(value);
    }
  }
  return normalize;
}
