from io import BytesIO
from pathlib import Path

from PIL import Image

from backend.application import watermark_preview_service


def test_watermark_preview_uses_short_temp_input_path(monkeypatch, tmp_path):
    temp_dir = tmp_path / "temp"
    user_data_dir = tmp_path / "user_data"
    temp_dir.mkdir()
    monkeypatch.setattr(watermark_preview_service.settings, "TEMP_DIR", temp_dir)
    monkeypatch.setattr(watermark_preview_service.settings, "USER_DATA_DIR", user_data_dir)
    monkeypatch.setattr(watermark_preview_service.time, "sleep", lambda *_args, **_kwargs: None)

    long_name = (
        "X 上的 CopyRebeldia Hoy una industria entera dejo de tener sentido "
        "un tio publico en GitHub un repo que convierte cualquier foto en un mundo 3D.png"
    )
    captured_input_paths: list[Path] = []

    def fake_process_watermark(input_path: str) -> str:
        path = Path(input_path)
        captured_input_paths.append(path)
        assert path.parent.parent == temp_dir
        assert path.name == "input.png"
        output_path = path.with_name("processed.png")
        Image.new("RGBA", (1, 1), (255, 255, 255, 255)).save(output_path)
        return str(output_path)

    monkeypatch.setattr(
        watermark_preview_service.WatermarkProcessor,
        "process_watermark",
        fake_process_watermark,
    )

    preview = watermark_preview_service.save_watermark_preview(
        long_name,
        BytesIO(b"fake-image"),
    )

    assert preview["width"] == 1
    assert preview["height"] == 1
    assert Path(preview["png_path"]).parent == user_data_dir / "watermarks"
    assert watermark_preview_service.get_latest_watermark_preview() == preview
    assert len(captured_input_paths) == 1
    assert long_name not in str(captured_input_paths[0])
    assert not captured_input_paths[0].parent.exists()

    another = watermark_preview_service.save_watermark_preview("second.png", BytesIO(b"image"))
    assert Path(preview["png_path"]).is_file()
    assert another["png_path"] != preview["png_path"]
    assert watermark_preview_service.get_latest_watermark_preview() == another
    import pytest
    Path(another["png_path"]).write_bytes(b"corrupt")
    with pytest.raises(OSError):
        watermark_preview_service.get_latest_watermark_preview()


def test_maintenance_requires_owned_unmodified_input(tmp_path):
    from scripts.cleanup_temp import candidates
    from backend.services.preview_temp import mark_input, remove_input
    other = tmp_path / "e1d5751a-9ce2-4b0b-bbfb-21ce23df2cf7_photo.psd"
    other.write_bytes(b"keep")
    folder = tmp_path / "watermark-preview-case"
    folder.mkdir()
    source = folder / "input.png"
    source.write_bytes(b"image")
    assert list(candidates(tmp_path)) == []
    mark_input(source)
    assert list(candidates(tmp_path)) == [source]
    source.write_bytes(b"replaced")
    assert list(candidates(tmp_path)) == []
    mark_input(source)
    extra = folder / "unrelated.txt"
    extra.write_bytes(b"keep")
    remove_input(source)
    assert other.is_file() and extra.is_file() and not source.exists()
