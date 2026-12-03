import hashlib
import importlib.util
import json
import struct
import sys
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("index_surge", Path(__file__).parents[1] / "tools" / "index_surge.py")
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)


def test_native_manifest_enforces_rights_hash_and_paths(tmp_path):
    root = tmp_path / "presets"
    root.mkdir()
    state = root / "original.vstpreset"
    state.write_bytes(b"VST3" + struct.pack("<I", 1) + b"0" * 32 + struct.pack("<Q", 52) + b"test" + b"List" + struct.pack("<I", 1) + b"Comp" + struct.pack("<QQ", 48, 4))
    manifest = tmp_path / "manifest.json"
    entry = {"path": state.name, "plugin": "Vital", "name": "Original", "sha256": hashlib.sha256(state.read_bytes()).hexdigest(), "source": "original", "licence_note": "owner cleared", "load_evidence": "isolated REAPER test", "human_cleared": True}
    def write():
        manifest.write_text(json.dumps([entry]), encoding="utf-8")
    write()
    result = module.discover_presets(manifest, root)
    assert result[0].to_preset_ref()["path"] == str(state.resolve())
    for field, invalid in (("human_cleared", False), ("sha256", "0" * 64), ("path", "../raw.vital"), ("load_evidence", "")):
        previous = entry[field]
        entry[field] = invalid
        write()
        with pytest.raises(ValueError):
            module.discover_presets(manifest, root)
        entry[field] = previous


def test_renamed_raw_state_is_rejected(tmp_path):
    with pytest.raises(ValueError):
        module.validate_vst3_state(b"raw vital file" * 10)
