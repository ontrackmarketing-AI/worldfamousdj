"""Root bootstrap fails closed before provider scope verification."""
import importlib.util
import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest

PATH = Path(__file__).parents[1] / "tools" / "verify_session_scope.py"
spec = importlib.util.spec_from_file_location("verify_session_scope", PATH)
module = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(module)


@pytest.mark.parametrize(("row", "target", "expected", "output"), [
    ((None, "starting", None, False, True), "", 0, "true"),
    (("target", "starting", True, False, True), "target", 1, ""),
    (("target", "starting", True, True, False), "target", 1, ""),
    (("target", "starting", True, True, True), "target", 0, "false"),
    (("target", "starting", True, True, True), "other", 1, ""),
    (("target", "stopping", True, True, True), "target", 1, ""),
])
def test_scope_verification(row, target, expected, output, monkeypatch, capsys):
    conn = MagicMock()
    cur = conn.__enter__.return_value.cursor.return_value.__enter__.return_value
    cur.fetchone.return_value = row
    monkeypatch.setattr(module.psycopg, "connect", lambda *args, **kwargs: conn)
    monkeypatch.setenv("DATABASE_URL_MUSIC", "fixture")
    monkeypatch.setattr(sys, "argv", ["verify_session_scope.py", "session", target])
    assert module.main() == expected
    assert capsys.readouterr().out.strip() == output
