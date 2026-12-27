import threading


class ClipBatchProgress:
    """Count rendered work independent of worker start or completion order."""
    def __init__(self, callback, total):
        self.callback = callback
        self.values = [0.0] * total
        self.lock = threading.Lock()
        self.completed = 0
        self.total = 0.0

    def _update(self, index, value, code, params):
        delta = max(0.0, value - self.values[index - 1])
        self.values[index - 1] += delta
        self.total += delta
        self.callback(0.9 * self.total / len(self.values), code, params)

    def for_clip(self, index):
        if not self.callback:
            return None

        def report(value, code, params=None):
            with self.lock:
                self._update(index, min(99.0, float(value)), code, params or {})

        if callable(getattr(self.callback, "checkpoint", None)):
            report.checkpoint = self.callback.checkpoint
        return report

    def finish(self, index):
        if self.callback:
            with self.lock:
                self.completed += 1
                self._update(index, 100.0, "clip_exporting",
                             {"current": self.completed, "total": len(self.values)})
