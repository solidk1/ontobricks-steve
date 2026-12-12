"""Run the app's own graph state code without a browser or workspace."""

import shutil
import subprocess
from pathlib import Path

import pytest


@pytest.mark.skipif(not shutil.which("node"), reason="Node.js is required")
def test_browse_graph_state():
    script = Path(__file__).with_name("browse-model.cjs")
    subprocess.run(["node", str(script)], check=True, timeout=20)
