#!/usr/bin/env python3
"""Index Surge XT (.fxp) and Vital (.vital) factory & curated bass patches into library_assets.

Implements WFDJ-PRD.md v2.1 §8.5:
- Scans Surge XT and Vital patch directories.
- Indexes each patch as kind='preset', commercial_track='commercial_clear',
  active=true, audio_ready=true, with structured preset_ref JSONB and tags.
- Records and prints the exact count discovered & upserted.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Iterable
from dataclasses import asdict, dataclass
from pathlib import Path

DEFAULT_SURGE_ROOTS = (
    "/usr/share/surge-xt/patches_factory",
    "/usr/share/surge-xt/patches_3rdparty",
    "/studio/samples/presets/surge-xt",
)
DEFAULT_VITAL_ROOTS = (
    "/usr/share/vital/Factory",
    "/studio/samples/presets/vital",
)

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
    commercial_track: str = "commercial_clear"

    def to_preset_ref(self) -> dict[str, object]:
        return {
            "plugin": self.plugin,
            "name": self.name,
            "category": self.category,
            "path": self.path,
            "tags": self.tags,
        }


def _extract_tags(plugin: str, category: str, stem_name: str) -> list[str]:
    tokens = set()
    tokens.add(plugin.lower().replace(" ", "_"))
    for part in f"{category} {stem_name}".replace("-", " ").replace("_", " ").lower().split():
        cleaned = "".join(ch for ch in part if ch.isalnum())
        if cleaned and (cleaned in BASS_KEYWORDS or len(cleaned) >= 3):
            tokens.add(cleaned)
    return sorted(tokens)[:12]


def discover_presets(
    surge_roots: Iterable[str | Path] = DEFAULT_SURGE_ROOTS,
    vital_roots: Iterable[str | Path] = DEFAULT_VITAL_ROOTS,
) -> list[IndexedPreset]:
    """Scan local Surge XT and Vital patch roots and return normalized preset records."""
    found: list[IndexedPreset] = []
    seen_paths: set[str] = set()

    scan_plan: list[tuple[str, str, Iterable[str | Path]]] = [
        ("Surge XT", ".fxp", surge_roots),
        ("Vital", ".vital", vital_roots),
    ]

    for plugin, ext, roots in scan_plan:
        for raw_root in roots:
            root = Path(raw_root)
            if not root.is_dir():
                continue
            for file_path in sorted(root.rglob(f"*{ext}")):
                if not file_path.is_file():
                    continue
                norm_path = str(file_path.resolve())
                if norm_path in seen_paths:
                    continue
                seen_paths.add(norm_path)
                rel = file_path.relative_to(root)
                category = rel.parent.as_posix() if rel.parent != Path(".") else "Uncategorized"
                name = file_path.stem
                found.append(
                    IndexedPreset(
                        plugin=plugin,
                        name=name,
                        category=category,
                        path=norm_path,
                        tags=_extract_tags(plugin, category, name),
                    )
                )
    return found


def upsert_presets(presets: list[IndexedPreset], database_url: str) -> int:
    """Idempotently upsert discovered presets into library_assets (commercial_clear)."""
    import psycopg

    if not presets:
        return 0

    inserted_or_updated = 0
    with psycopg.connect(database_url, autocommit=False) as conn:
        with conn.cursor() as cur:
            for preset in presets:
                preset_ref_json = json.dumps(preset.to_preset_ref(), sort_keys=True)
                label = f"{preset.plugin}: {preset.category}/{preset.name}"
                # Idempotent lookup by preset_ref->>'path'
                cur.execute(
                    """
                    SELECT id FROM library_assets
                     WHERE kind = 'preset'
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
                            f"{preset.plugin} factory/curated synth preset (output audio is original)",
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
                            f"{preset.plugin} factory/curated synth preset (output audio is original)",
                        ),
                    )
                inserted_or_updated += 1
        conn.commit()
    return inserted_or_updated


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Index Surge XT and Vital presets into WFDJ library_assets."
    )
    parser.add_argument(
        "--surge-root",
        action="append",
        default=[],
        help="Additional Surge XT .fxp root directory (repeatable).",
    )
    parser.add_argument(
        "--vital-root",
        action="append",
        default=[],
        help="Additional Vital .vital root directory (repeatable).",
    )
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

    surge_roots = tuple(args.surge_root) if args.surge_root else DEFAULT_SURGE_ROOTS
    vital_roots = tuple(args.vital_root) if args.vital_root else DEFAULT_VITAL_ROOTS
    presets = discover_presets(surge_roots=surge_roots, vital_roots=vital_roots)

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
