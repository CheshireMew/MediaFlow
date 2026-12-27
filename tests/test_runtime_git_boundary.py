"""Keep production task data outside the versioned delivery set, even with git add -f."""
from pathlib import Path
import subprocess

import pytest


ROOT = Path(__file__).resolve().parents[1]


def test_task_database_stays_out_of_git():
    if not (ROOT / ".git").exists():
        pytest.skip("Source archive has no Git index")
    paths = ["user_data/mediaflow.db" + suffix for suffix in ("", "-wal", "-shm", "-journal")]
    tracked = subprocess.check_output(["git", "ls-files", "-z", "--", *paths], cwd=ROOT)
    assert not tracked, "Remove runtime database files from the Git index"
    ignored = subprocess.check_output(["git", "check-ignore", "-z", "--stdin", "--no-index"],
                                      input=b"\0".join(p.encode() for p in paths) + b"\0", cwd=ROOT)
    assert set(ignored.rstrip(b"\0").decode().split("\0")) == set(paths)
