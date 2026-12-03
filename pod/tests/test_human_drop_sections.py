"""Human highlights take precedence without replacing analyzer sections."""
from wfdj_pod.db import InMemoryPodDatabase
from wfdj_pod.deconstruct import human_drop_sections


def test_only_active_matching_human_highlights_are_trusted():
    good = {"song_highlight_id": "h1", "kind": "drop", "actor_type": "curator", "actor_id": "U1",
            "highlight_label": "drop", "highlight_actor_type": "curator", "highlight_actor_id": "U1",
            "highlight_start_ms": 1000, "highlight_end_ms": 3000}
    candidates = [good, dict(good), dict(good, song_highlight_id="h2", active=False),
                  dict(good, song_highlight_id="h3", highlight_actor_type="agent"),
                  dict(good, song_highlight_id="h4", highlight_actor_id="U2"),
                  dict(good, song_highlight_id="h5", highlight_start_ms=-1)]
    result = human_drop_sections(candidates)
    assert len(result) == 1
    assert result[0]["metadata"]["song_highlight_id"] == "h1"


def test_late_slice_only_retry_keeps_analyzer_sections_and_deduplicates(monkeypatch):
    db = InMemoryPodDatabase()
    db.songs["song"] = {}
    db.song_sections["song"] = [
        {"source": "allin1", "label": "intro", "start_ms": 0, "end_ms": 5000},
        {"source": "drop_heuristic", "label": "drop", "start_ms": 1000, "end_ms": 4000},
        {"source": "drop_heuristic", "label": "drop", "start_ms": 6000, "end_ms": 7000},
        {"source": "human", "label": "drop", "start_ms": 8000, "end_ms": 9000, "metadata": {}},
    ]
    db.song_highlights["h1"] = {"song_id": "song", "label": "drop", "start_ms": 2000, "end_ms": 3000,
                                 "actor_type": "curator", "actor_id": "U1"}
    db.library_assets["a1"] = {"song_id": "song", "song_highlight_id": "h1", "kind": "drop",
                                "actor_type": "curator", "actor_id": "U1", "active": True}
    monkeypatch.setattr(db, "complete_job_succeeded", lambda *_args: None)
    def commit():
        db.write_deconstruct_outputs("song", "job", "worker", "session", [], None, [], [], None, [], {}, [], {})
    commit()
    commit()
    sections = db.song_sections["song"]
    assert len([s for s in sections if s.get("metadata", {}).get("song_highlight_id") == "h1"]) == 1
    assert any(s["source"] == "allin1" for s in sections)
    assert [s["start_ms"] for s in sections if s["source"] == "drop_heuristic"] == [6000]
    assert any(s["source"] == "human" and s["start_ms"] == 8000 for s in sections)
    db.library_assets["a1"]["active"] = False
    commit()
    assert not any(s.get("metadata", {}).get("song_highlight_id") == "h1" for s in db.song_sections["song"])
