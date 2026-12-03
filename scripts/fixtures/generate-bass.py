"""Generate a deterministic original test-only bass track and isolated components.

Usage: python scripts/fixtures/generate-bass.py OUTPUT_DIRECTORY
No input samples or external services are used. Generated media is not production-cleared
or a substitute for the producer's ownership attestation and independent E9 labels.
"""
import hashlib
import json
import math
import pathlib
import struct
import sys
import wave

if len(sys.argv) != 2:
    raise SystemExit("Usage: python scripts/fixtures/generate-bass.py OUTPUT_DIRECTORY")
out = pathlib.Path(sys.argv[1]).resolve()
out.mkdir(parents=True, exist_ok=True)
rate, seconds, bpm = 44100, 64, 126
beat = 60 / bpm
names = ("drums", "bass", "lead", "mix")
writers = {}
hashes = {}
try:
    for name in names:
        path = out / (name + ".wav")
        if path.exists():
            raise SystemExit(f"Refusing to overwrite {path}")
    for name in names:
        w = wave.open(str(out / (name + ".wav")), "wb")
        w.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        writers[name] = w
    for start in range(0, rate * seconds, rate):
        buffers = {name: bytearray() for name in names}
        for i in range(start, min(start + rate, rate * seconds)):
            t = i / rate
            phase = t % beat
            # Deliberate full-arrangement drop at 32 seconds; sustained bass begins there.
            drop = t >= 32
            kick = math.sin(2 * math.pi * (55 * phase + 16 * (1 - math.exp(-phase * 22)))) * math.exp(-phase * 15)
            snarephase = (t - beat) % (2 * beat)
            snare = math.sin(2 * math.pi * 1800 * t) * math.exp(-snarephase * 45) * 0.12 if drop else 0
            drums = 0.35 * kick + snare
            bass = (0.26 * math.sin(2 * math.pi * 55 * t) * (0.65 + 0.35 * math.sin(2 * math.pi * 4 * t))) if drop else 0
            note = (110, 130.8128, 146.8324, 98)[int(t / (beat * 4)) % 4]
            lead = (0.09 if drop else 0.035) * math.sin(2 * math.pi * note * t) * math.exp(-phase * 3)
            values = {"drums": drums, "bass": bass, "lead": lead, "mix": drums + bass + lead}
            for name, value in values.items():
                buffers[name].extend(struct.pack("<h", round(max(-1, min(1, value)) * 32767)))
        for name in names:
            writers[name].writeframesraw(buffers[name])
finally:
    for writer in writers.values():
        writer.close()
for name in names:
    path = out / (name + ".wav")
    hashes[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
manifest = {"provenance": "Original procedural test-only synthesis; no third-party samples. Producer ownership approval and production clearance are not asserted.", "sample_rate_hz": rate, "channels": 1, "duration_seconds": seconds, "bpm": bpm, "designed_drop_seconds": 32, "components": hashes}
(out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
print(json.dumps(manifest, indent=2))
