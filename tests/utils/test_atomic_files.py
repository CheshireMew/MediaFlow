
import pytest

from backend.core.task_control import TaskCancelRequested
from backend.utils import atomic_files


@pytest.mark.parametrize("failure", ["sync", "replace", "cancel"])
def test_failed_atomic_publication_preserves_target_and_cleans_staging(tmp_path, monkeypatch, failure):
    target = tmp_path / "document.srt"
    target.write_text("complete original", encoding="utf-8")

    def fail(*_args):
        raise OSError("controlled disk failure")

    def cancel():
        raise TaskCancelRequested("cancelled before publication")

    if failure != "cancel":
        monkeypatch.setattr(atomic_files.os, "fsync" if failure == "sync" else "replace", fail)
    with pytest.raises(TaskCancelRequested if failure == "cancel" else OSError):
        atomic_files.write_text_atomic(target, "replacement", checkpoint=cancel if failure == "cancel" else None)
    assert target.read_text(encoding="utf-8") == "complete original"
    assert list(tmp_path.iterdir()) == [target]


def test_empty_text_binary_and_json_use_the_same_complete_publication(tmp_path):
    text, binary, metadata = (tmp_path / name for name in ("empty.srt", "waveform.bin", "settings.json"))
    atomic_files.write_text_atomic(text, "")
    atomic_files.write_bytes_atomic(binary, b"\x00\x01\xff")
    atomic_files.write_json_atomic(metadata, {"language": "中文"}, checkpoint=None)
    assert text.read_bytes() == b""
    assert binary.read_bytes() == b"\x00\x01\xff"
    assert '中文' in metadata.read_text(encoding="utf-8")
    assert {path.name for path in tmp_path.iterdir()} == {text.name, binary.name, metadata.name}


def test_abandoned_output_and_failed_copy_leave_no_partial_files(tmp_path):
    target = tmp_path / "preview.mp4"
    with pytest.raises(RuntimeError, match="producer failed"):
        with atomic_files.atomic_output(target) as staged:
            staged.write_bytes(b"partial video")
            raise RuntimeError("producer failed")
    with pytest.raises(FileNotFoundError):
        atomic_files.copy_atomic(tmp_path / "missing", target)
    assert not list(tmp_path.iterdir())
