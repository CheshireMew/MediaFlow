"""List interrupted watermark inputs. Run python -m scripts.cleanup_temp --apply while stopped."""
import argparse
from contextlib import nullcontext

from backend.config import settings
from backend.runtime.desktop_control import own_runtime
from backend.services.preview_temp import owned_input, remove_input


def candidates(root):
    for folder in root.glob("watermark-preview-*"):
        path = owned_input(folder)
        if path is not None:
            yield path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with own_runtime(settings.RUNTIME_DIR) if args.apply else nullcontext():
        for path in candidates(settings.TEMP_DIR):
            print("Removing" if args.apply else "Would remove", path, path.stat().st_size, "bytes")
            if args.apply:
                remove_input(path)


if __name__ == "__main__":
    main()
