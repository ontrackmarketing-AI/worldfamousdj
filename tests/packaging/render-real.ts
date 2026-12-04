import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildVideoPrepFiltergraph, generateAssSubtitles } from '../../src/worker/handlers/packaging.js';

const scratch = mkdtempSync(join(tmpdir(), 'wfdj-render-'));
const stillImagePath = resolve('pod/assets/still.png');
const ffmpegEnv = { ...process.env };
const ffmpeg = (args: string[]): Buffer => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args], { cwd: scratch, env: ffmpegEnv });

function probe(path: string) {
  const output = execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path], { cwd: scratch });
  return JSON.parse(output.toString()) as {
    streams: Array<{ codec_type: string; width?: number; height?: number; codec_name: string }>;
    format: { duration: string };
  };
}

try {
  if (process.platform === 'win32') {
    const windows = process.env.WINDIR ?? 'C:/Windows';
    copyFileSync(join(windows, 'Fonts', 'arialbd.ttf'), join(scratch, 'fixture-font.ttf'));
    writeFileSync(join(scratch, 'fonts.conf'), '<?xml version="1.0"?><fontconfig><dir prefix="relative">.</dir></fontconfig>');
    ffmpegEnv.FONTCONFIG_FILE = join(scratch, 'fonts.conf');
  }
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=1.5', 'club.wav']);
  ffmpeg([
    '-f', 'lavfi', '-i', 'color=red:size=320x568:rate=30:duration=1.5',
    '-f', 'lavfi', '-i', 'color=blue:size=320x568:rate=30:duration=1.5',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', 'fixture-broll.mp4',
  ]);
  writeFileSync(join(scratch, 'hook.txt'), "100% %{metadata:missing} 'drop' [now]");
  writeFileSync(join(scratch, 'captions.ass'), generateAssSubtitles([
    { word: 'ready', start_ms: 200, end_ms: 550 },
    { word: 'drop', start_ms: 750, end_ms: 1250 },
  ], 750));

  for (const mode of ['broll', 'still_waveform'] as const) {
    const full = `${mode}.mp4`;
    const preview = `${mode}-preview.mp4`;
    const render = buildVideoPrepFiltergraph({
      mode,
      audioInputPath: 'club.wav',
      videoInputPath: 'fixture-broll.mp4',
      stillImagePath,
      hookTextFilePath: 'hook.txt',
      fontFile: process.platform === 'win32' ? 'fixture-font.ttf' : undefined,
      assSubtitlePath: 'captions.ass',
      actionMs: 1500,
      dropStartMs: 750,
      brollDurationMs: 3000,
      audioDurationMs: 1500,
      fullOutputPath: full,
      previewOutputPath: preview,
    });
    ffmpeg(render.fullArgs);
    ffmpeg(render.previewArgs);

    for (const [path, width, height] of [[full, 1080, 1920], [preview, 720, 1280]] as const) {
      const metadata = probe(path);
      const video = metadata.streams.find((stream) => stream.codec_type === 'video');
      const audio = metadata.streams.find((stream) => stream.codec_type === 'audio');
      assert.deepEqual([video?.width, video?.height, video?.codec_name, audio?.codec_name], [width, height, 'h264', 'aac']);
      assert.ok(Math.abs(Number(metadata.format.duration) - 1.5) <= 0.12, `${path} duration ${metadata.format.duration}`);
      ffmpeg(['-i', path, '-f', 'null', '-']);
    }
    assert.ok(readFileSync(join(scratch, preview)).length < readFileSync(join(scratch, full)).length);

    if (mode === 'broll') {
      assert.equal(render.brollSeekMs, 750);
      const sampleCorner = (at: string) => ffmpeg([
        '-ss', at, '-i', full, '-frames:v', '1', '-vf', 'crop=2:2:0:0', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
      ]);
      const before = sampleCorner('0.65');
      const after = sampleCorner('0.85');
      assert.ok(before.length > 0 && before[0]! > before[2]!, 'red before the drop');
      assert.ok(after.length > 0 && after[2]! > after[0]!, 'blue after the drop');
    }
    process.stdout.write(`${mode} 1080×1920 and 720×1280 with AAC decoded successfully\n`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
