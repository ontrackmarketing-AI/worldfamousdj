#!/usr/bin/env python3
"""Index human-cleared, verified native synth states from a private manifest.

Raw vendor patches cannot be loaded by the REAPER preset bridge and are not
indexed as executable assets. The manifest records rights and load evidence.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import struct
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

BASS_KEYWORDS = frozenset(
    {
        "bass",
        "sub",
        "wobble",
        "reese",
        "growl",
        "riddim",
        "dubstep",
        "808",
        "acid",
        "donk",
        "fm",
        "pluck",
        "lead",
        "pad",
        "chord",
        "stab",
        "fx",
        "riser",
    }
)


@dataclass(frozen=True)
class IndexedPreset:
    plugin: str
    name: str
    category: str
    path: str
    tags: list[str]
    sha256: str
    provenance: str
    licence_note: str
    verification: str
    commercial_track: str = "commercial_clear"

    def to_preset_ref(self) -> dict[str, object]:
        return {
            "plugin": self.plugin,
            "name": self.name,
            "category": self.category,
            "path": self.path,
            "tags": self.tags,
            "sha256": self.sha256,
            "provenance": self.provenance,
            "verification": self.verification,
        }


def _extract_tags(plugin: str, category: str, stem_name: str) -> list[str]:
    tokens = set()
    tokens.add(plugin.lower().replace(" ", "_"))
    for part in f"{category} {stem_name}".replace("-", " ").replace("_", " ").lower().split():
        cleaned = "".join(ch for ch in part if ch.isalnum())
        if cleaned and (cleaned in BASS_KEYWORDS or len(cleaned) >= 3):
            tokens.add(cleaned)
    return sorted(tokens)[:12]


def validate_vst3_state(data: bytes) -> None:
    """Check bounded VST3 container structure; this does not prove loadability."""
    if len(data) < 56 or len(data) > 64 * 1024 * 1024 or data[:4] != b"VST3":
        raise ValueError("invalid VST3 preset header or size")
    version = struct.unpack_from("<I", data, 4)[0]
    list_offset = struct.unpack_from("<Q", data, 40)[0]
    if version != 1 or list_offset < 48 or list_offset + 8 > len(data):
        raise ValueError("invalid VST3 preset version or list offset")
    if data[list_offset:list_offset + 4] != b"List":
        raise ValueError("invalid VST3 preset chunk list")
    count = struct.unpack_from("<I", data, list_offset + 4)[0]
    if not count or count > 4096 or list_offset + 8 + 20 * count > len(data):
        raise ValueError("invalid VST3 preset chunk count")
    for index in range(count):
        entry_offset = list_offset + 8 + 20 * index
        offset, size = struct.unpack_from("<QQ", data, entry_offset + 4)
        if offset < 48 or offset > list_offset or size > list_offset - offset:
            raise ValueError("invalid VST3 preset chunk bounds")


def discover_presets(manifest: Path, root: Path) -> list[IndexedPreset]:
    """Validate locally held, human-cleared native states and their provenance."""
    root = root.resolve(strict=True)
    data = json.loads(manifest.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise ValueError("preset manifest must be a list")
    found = []
    seen = set()
    for entry in data:
        if not isinstance(entry, dict):
            raise ValueError("invalid preset manifest entry")
        plugin = entry.get("plugin")
        if plugin not in {"Surge XT", "Vital"}:
            raise ValueError("preset requires a supported plugin")
        if entry.get("human_cleared") is not True and entry.get("vendor_factory_assured") is not True:
            raise ValueError("preset requires human clearance or documented vendor factory assurance")
        if "name" in entry and (not isinstance(entry["name"], str) or not entry["name"].strip()):
            raise ValueError("preset name must be nonempty")
        for field in ("path", "sha256", "source", "licence_note", "load_evidence"):
            if not isinstance(entry.get(field), str) or not entry[field].strip():
                raise ValueError(f"preset requires {field}")
        relative = Path(entry["path"])
        if relative.is_absolute() or ".." in relative.parts or relative.suffix.lower() != ".vstpreset":
            raise ValueError("preset must be a relative native .vstpreset path")
        path = (root / relative).resolve(strict=True)
        if not path.is_relative_to(root) or not path.is_file() or path in seen:
            raise ValueError("preset path must be unique and within the preset root")
        if path.stat().st_size > 64 * 1024 * 1024:
            raise ValueError("preset exceeds size limit")
        data = path.read_bytes()
        validate_vst3_state(data)
        digest = hashlib.sha256(data).hexdigest()
        if digest != entry["sha256"].lower():
            raise ValueError("preset SHA-256 mismatch")
        seen.add(path)
        category = relative.parent.as_posix() if relative.parent != Path(".") else "Uncategorized"
        found.append(IndexedPreset(plugin, entry.get("name") or path.stem, category, str(path),
                                  _extract_tags(plugin, category, path.stem), digest,
                                  entry["source"], entry["licence_note"], entry["load_evidence"]))
    return found


def upsert_presets(presets: list[IndexedPreset], database_url: str) -> int:
    """Idempotently upsert discovered presets into library_assets (commercial_clear)."""
    import psycopg

    inserted_or_updated = 0
    with psycopg.connect(database_url, autocommit=False) as conn:
        with conn.cursor() as cur:
            # Retire only obsolete rows created by this indexer for raw formats.
            cur.execute("""
                UPDATE library_assets SET audio_ready = false, active = false, updated_at = now()
                 WHERE kind = 'preset' AND actor_type = 'system' AND actor_id = 'index_surge'
                   AND lower(preset_ref ->> 'path') !~ '[.]vstpreset$'
            """)
            for preset in presets:
                preset_ref_json = json.dumps(preset.to_preset_ref(), sort_keys=True)
                label = f"{preset.plugin}: {preset.category}/{preset.name}"
                # Idempotent lookup by preset_ref->>'path'
                cur.execute(
                    """
                    SELECT id FROM library_assets
                     WHERE kind = 'preset'
                       AND actor_type = 'system' AND actor_id = 'index_surge'
                       AND preset_ref ->> 'path' = %s
                     LIMIT 1
                    """,
                    (preset.path,),
                )
                row = cur.fetchone()
                if row is not None:
                    cur.execute(
                        """
                        UPDATE library_assets
                           SET label = %s,
                               preset_ref = %s::jsonb,
                               commercial_track = 'commercial_clear',
                               audio_ready = true,
                               active = true,
                               licence_note = %s,
                               updated_at = now()
                         WHERE id = %s
                        """,
                        (
                            label,
                            preset_ref_json,
                            preset.licence_note,
                            row[0],
                        ),
                    )
                else:
                    cur.execute(
                        """
                        INSERT INTO library_assets (
                          kind, label, note, commercial_track, preset_ref,
                          audio_ready, active, actor_type, actor_id, licence_note
                        )
                        VALUES (
                          'preset', %s, %s, 'commercial_clear', %s::jsonb,
                          true, true, 'system', 'index_surge', %s
                        )
                        """,
                        (
                            label,
                            f"Tags: {', '.join(preset.tags)}",
                            preset_ref_json,
                            preset.licence_note,
                        ),
                    )
                inserted_or_updated += 1
        conn.commit()
    return inserted_or_updated


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Index Surge XT and Vital presets into WFDJ library_assets."
    )
    parser.add_argument("--manifest", type=Path, required=True, help="Private JSON preset manifest")
    parser.add_argument("--root", type=Path, default=Path("/studio/samples/presets"), help="Native preset root within the path jail")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Scan and print JSON summary without writing to Postgres.",
    )
    parser.add_argument(
        "--database-url",
        default=os.environ.get("DATABASE_URL") or os.environ.get("DATABASE_URL_MUSIC", ""),
        help="Postgres connection URL (defaults to DATABASE_URL / DATABASE_URL_MUSIC).",
    )
    args = parser.parse_args(argv)

    if not args.root.resolve().is_relative_to(Path("/studio/samples").resolve()):
        parser.error("preset root must be within /studio/samples")
    presets = discover_presets(args.manifest, args.root)

    summary = {
        "discovered": len(presets),
        "by_plugin": {
            "Surge XT": sum(1 for p in presets if p.plugin == "Surge XT"),
            "Vital": sum(1 for p in presets if p.plugin == "Vital"),
        },
        "dry_run": args.dry_run,
    }

    if args.dry_run:
        summary["sample"] = [asdict(p) for p in presets[:5]]
        print(json.dumps(summary, indent=2))
        return 0

    if not args.database_url:
        print(
            json.dumps({"error": "DATABASE_URL is required unless --dry-run is set"}),
            file=sys.stderr,
        )
        return 2

    upserted = upsert_presets(presets, args.database_url)
    summary["upserted"] = upserted
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
