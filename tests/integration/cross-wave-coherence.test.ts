/**
 * Cross-Wave Integration, Wiring & Coherence Test Suite (Waves 0–8).
 *
 * Verifies:
 * 1. All 19 `ttt-ci` job types wired in `buildWorkerHandlerRegistry` + Jev J8 wired in `ToolGateLoop`
 * 2. Zero legacy Phase-0 stubs remain under `src/`
 * 3. `dist/{bot,worker,watchdog}/main.js` exist and match `ops/systemd/*.service` `ExecStart`
 * 4. `pod/pyproject.toml` `[project.scripts]` all resolve to real Python callables + `pod/assets/still.png` valid PNG
 * 5. Every worker/learning/bot-emitted Slack `action_id` is registered in `src/bot/actions.ts` and routes cleanly
 * 6. `WFDJ_STUB=1` boot/`--once` smoke passes for `bot`, `worker`, and `watchdog`
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  REGISTERED_ACTION_IDS,
  REGISTERED_VIEW_CALLBACKS,
  handleButtonAction,
  handleModalSubmission,
} from '../../src/bot/actions.js';
import { startBot } from '../../src/bot/main.js';
import {
  BATCH_JOB_TYPES,
  INTERACTIVE_JOB_TYPES,
  JOB_SPECS,
  POD_JOB_TYPES,
  createLogger,
  createStubDbPool,
  loadBotConfig,
  loadWatchdogConfig,
  loadWorkerConfig,
} from '../../src/shared/index.js';
import { createWatchdogRuntime } from '../../src/watchdog/main.js';
import { createWorkerRuntime } from '../../src/worker/main.js';
import { buildGenerationCardBlocks } from '../../src/worker/handlers/packaging.js';
import { buildMakeOverrideCardBlocks } from '../../src/worker/handlers/make-plan.js';
import { buildToolGateSlackBlocks } from '../../src/worker/tool-gate-loop.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..', '..');

const SILENT_LOGGER = createLogger('test-coherence', {
  level: 'error',
  stream: () => undefined,
});

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('Cross-Wave Integration & Coherence (Waves 0–8)', () => {
  it('wires 100% of all 19 ttt-ci job types in buildWorkerHandlerRegistry and wires Jev J8 into ToolGateLoop', async () => {
    const cfg = loadWorkerConfig({ WFDJ_STUB: '1' });
    const runtime = createWorkerRuntime(cfg, { logger: SILENT_LOGGER });

    try {
      const registered = Object.keys(runtime.handlers).sort();
      const expectedTttCi = [...INTERACTIVE_JOB_TYPES, ...BATCH_JOB_TYPES].sort();

      assert.equal(expectedTttCi.length, 19);
      assert.equal(POD_JOB_TYPES.length, 2);
      assert.equal(Object.keys(JOB_SPECS).length, 21);
      assert.deepEqual(
        registered,
        expectedTttCi,
        'Worker handler registry must cover all 19 ttt-ci job types and zero pod job types',
      );

      for (const podType of POD_JOB_TYPES) {
        assert.equal(runtime.handlers[podType], undefined);
      }

      // Verify contracts/job-payloads.schema.json covers all 21 job types
      const payloadSchema = JSON.parse(
        readFileSync(join(REPO_ROOT, 'contracts', 'job-payloads.schema.json'), 'utf8'),
      ) as { $defs: Record<string, unknown> };
      for (const jt of Object.keys(JOB_SPECS)) {
        assert.ok(jt in payloadSchema.$defs, `Missing ${jt} in contracts/job-payloads.schema.json`);
      }

      // Verify Jev J8 evaluator is wired (NOT the default outage-only stub) by running a tool_gate tick
      const decidedUpdates: Array<{ status: string; decidedBy: string }> = [];
      const gatePool = createStubDbPool((sql, values) => {
        if (sql.includes('FROM tool_gate_requests') && sql.includes("status = 'pending'")) {
          return {
            rows: [
              {
                id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                job_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                generation_id: null,
                verb: 'project.revert',
                args_summary: { reason: 'undo bad edit' },
                project_diff: { tracks: 5 },
                status: 'pending',
                decided_by: null,
                jev_answers: null,
                reason: null,
                slack_message_ts: null,
                created_at: new Date(),
                decided_at: null,
                expires_at: new Date(Date.now() + 600_000),
              },
            ],
          };
        }
        if (sql.includes('UPDATE tool_gate_requests') && sql.includes('SET status = $2')) {
          decidedUpdates.push({
            status: String(values?.[1] ?? ''),
            decidedBy: String(values?.[2] ?? ''),
          });
        }
        return { rows: [] };
      });

      const j8Runtime = createWorkerRuntime(cfg, { pool: gatePool, logger: SILENT_LOGGER });
      try {
        const tickRes = await j8Runtime.toolGateLoop.tick();
        assert.equal(tickRes.processedCount, 1);
        assert.equal(decidedUpdates.length, 1);
        assert.equal(
          decidedUpdates[0]?.decidedBy,
          'jev',
          'ToolGateLoop must be wired to Jev J8 evaluator (decidedBy="jev")',
        );
      } finally {
        await j8Runtime.stop();
      }
    } finally {
      await runtime.stop();
    }
  });

  it('has retired all obsolete Phase-0 stubs and directories', () => {
    const retiredPaths = [
      'src/config.ts',
      'src/db/client.ts',
      'src/db',
      'src/slack/bot.ts',
      'src/slack/rubric.ts',
      'src/slack',
      'src/workers/queue-worker.ts',
      'src/workers',
      'src/jobs/export-dataset.ts',
      'src/jobs',
    ];
    for (const rel of retiredPaths) {
      assert.equal(
        existsSync(join(REPO_ROOT, rel)),
        false,
        `Legacy Phase-0 artifact should be deleted: ${rel}`,
      );
    }
  });

  it('verifies dist/{bot,worker,watchdog}/main.js exist and match ops/systemd/*.service ExecStart', () => {
    const services = [
      { unit: 'ops/systemd/wfdj-bot.service', distRel: 'dist/bot/main.js' },
      { unit: 'ops/systemd/wfdj-worker.service', distRel: 'dist/worker/main.js' },
      { unit: 'ops/systemd/wfdj-watchdog.service', distRel: 'dist/watchdog/main.js' },
    ];
    for (const svc of services) {
      const distPath = join(REPO_ROOT, svc.distRel);
      assert.equal(
        existsSync(distPath),
        true,
        `Compiled entrypoint missing (run npm run build): ${svc.distRel}`,
      );
      const unitContent = readFileSync(join(REPO_ROOT, svc.unit), 'utf8');
      assert.ok(
        unitContent.includes(`ExecStart=/usr/bin/node /opt/wfdj/app/${svc.distRel}`),
        `${svc.unit} ExecStart must point to /opt/wfdj/app/${svc.distRel}`,
      );
    }
  });

  it('verifies pod/pyproject.toml console scripts resolve to real Python callables and pod/assets/still.png is valid', () => {
    const pyprojectText = readFileSync(join(REPO_ROOT, 'pod', 'pyproject.toml'), 'utf8');
    const scriptsSectionMatch = /\[project\.scripts\]([\s\S]*?)(?:\r?\n\[|$)/.exec(pyprojectText);
    assert.ok(scriptsSectionMatch, 'Missing [project.scripts] in pod/pyproject.toml');

    const entries: Array<[string, string]> = [];
    for (const line of scriptsSectionMatch[1]!.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*"([^"]+)"/.exec(line);
      if (m) entries.push([m[1]!, m[2]!]);
    }
    assert.equal(entries.length, 6, 'Expected 6 console scripts in pod/pyproject.toml');

    const pyCode = `
import ast, importlib, os, sys
pod_root = ${JSON.stringify(join(REPO_ROOT, 'pod'))}
sys.path.insert(0, pod_root)
targets = ${JSON.stringify(entries)}
for name, spec in targets:
    mod_name, attr = spec.split(":", 1)
    try:
        mod = importlib.import_module(mod_name)
        fn = getattr(mod, attr, None)
        assert callable(fn), f"{name} -> {spec} is not callable"
    except ModuleNotFoundError as exc:
        if exc.name and exc.name.startswith("wfdj_pod"):
            raise
        mod_path = os.path.join(pod_root, *mod_name.split(".")) + ".py"
        assert os.path.isfile(mod_path), f"Missing module file {mod_path}"
        tree = ast.parse(open(mod_path, encoding="utf-8").read(), filename=mod_path)
        defs = {
            node.name for node in tree.body
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        }
        assert attr in defs, f"{name} -> {spec} missing def {attr} in {mod_path}"
print("OK:" + str(len(targets)))
`;
    const pyBin = process.platform === 'win32' ? 'python' : 'python3';
    const out = execFileSync(pyBin, ['-c', pyCode], { encoding: 'utf8' }).trim();
    assert.equal(out, 'OK:6');

    // Verify pod/assets/still.png exists, is a valid PNG, and is 1080x1920
    const stillPath = join(REPO_ROOT, 'pod', 'assets', 'still.png');
    assert.equal(existsSync(stillPath), true, 'pod/assets/still.png must exist');
    const st = statSync(stillPath);
    assert.ok(st.size > 100, 'pod/assets/still.png should be non-empty');
    const pngBuf = readFileSync(stillPath);
    assert.deepEqual(
      pngBuf.subarray(0, 8),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      'pod/assets/still.png must have valid PNG magic signature',
    );
    assert.equal(pngBuf.subarray(12, 16).toString('ascii'), 'IHDR');
    assert.equal(pngBuf.readUInt32BE(16), 1080);
    assert.equal(pngBuf.readUInt32BE(20), 1920);
  });

  it('ensures 100% of worker/learning/bot-emitted Slack action_ids are registered and route cleanly', async () => {
    const registeredSet = new Set<string>(REGISTERED_ACTION_IDS);
    const scanDirs = [
      join(REPO_ROOT, 'src', 'worker'),
      join(REPO_ROOT, 'src', 'learning'),
      join(REPO_ROOT, 'src', 'bot'),
    ];
    const emittedActionIds = new Set<string>();
    const actionIdLiteralRe = /action_id\s*:\s*['"]([a-z0-9_]+)['"]/g;

    for (const dir of scanDirs) {
      for (const file of walkTsFiles(dir)) {
        const text = readFileSync(file, 'utf8');
        let match: RegExpExecArray | null;
        while ((match = actionIdLiteralRe.exec(text)) !== null) {
          const id = match[1]!;
          if (id === 'value') continue; // Modal input element action_id
          emittedActionIds.add(id);
        }
      }
    }

    // Also inspect dynamic card builders directly
    const genCard = buildGenerationCardBlocks({
      generationId: '11111111-1111-4111-8111-111111111111',
      gear: 1,
      bpm: 126,
      camelot: '8A',
      hookText: 'Test hook',
      captionText: 'Test caption',
      qaSummary: 'PASS',
      soloSummary: '3.8s (ok)',
      borrowedSources: [],
      gate: {
        generationId: '11111111-1111-4111-8111-111111111111',
        gear: 1,
        status: 'held',
        deliverClipMp4: false,
        deliverClubWav: false,
        deliverFinishingAssets: false,
        finishingAssetUris: { projectUri: null, stemsExportUri: null },
        gear2FinishingExempt: false,
        holdReason: 'Official Sound draft',
        overrideReason: null,
        cardNote: null,
        ownedSounds: [],
        liveSoundUrls: [],
        unliveSounds: [],
        strikeGovernor: {
          platform: 'tiktok',
          strikeCount: 0,
          windowDays: 90,
          pauseThreshold: 2,
          status: 'clear',
          warning: false,
          paused: false,
          reason: null,
          strikePostIds: [],
          clearedAt: null,
        },
      },
      links: {},
    });
    const makeBlocks = [
      ...buildMakeOverrideCardBlocks({
        planningSessionId: '22222222-2222-4222-8222-222222222222',
        kind: 'unanswerable',
        message: 'Low answerability',
        candidates: [],
      }),
      ...buildMakeOverrideCardBlocks({
        planningSessionId: '33333333-3333-4333-8333-333333333333',
        kind: 'jev_degraded',
        message: 'Jev down',
        candidates: [],
      }),
    ];
    const gateBlocks = buildToolGateSlackBlocks(
      {
        id: '44444444-4444-4444-8444-444444444444',
        job_id: '55555555-5555-4555-8555-555555555555',
        generation_id: null,
        verb: 'project.clear',
        args_summary: {},
        project_diff: {},
        status: 'asked',
        decided_by: 'jev',
        jev_answers: null,
        reason: 'needs approval',
        slack_message_ts: null,
        created_at: new Date(),
        decided_at: null,
        expires_at: new Date(Date.now() + 600_000),
      },
      { decision: 'asked', decidedBy: 'jev', reason: 'needs approval' },
    );

    for (const blk of [...genCard.blocks, ...makeBlocks, ...gateBlocks]) {
      const rec = blk as { elements?: Array<{ action_id?: string }> };
      for (const el of rec.elements ?? []) {
        if (el.action_id) emittedActionIds.add(el.action_id);
      }
    }

    assert.ok(emittedActionIds.size >= 15, 'Should find all emitted Slack action IDs');
    const missing = [...emittedActionIds].filter((id) => !registeredSet.has(id));
    assert.deepEqual(
      missing,
      [],
      `Every emitted Slack action_id must be handled in src/bot/actions.ts (missing: ${missing.join(', ')})`,
    );

    // End-to-end cross-wave button routing checks (plain UUIDs, snake_case, and channels)
    const botCfg = loadBotConfig({ WFDJ_STUB: '1' });
    const pool = createStubDbPool((sql) => {
      if (sql.includes('UPDATE tool_gate_requests')) return { rows: [{ id: '44444444-4444-4444-8444-444444444444' }] };
      if (sql.includes('INSERT INTO goals')) return { rows: [{ id: '66666666-6666-4666-8666-666666666666' }] };
      if (sql.includes('INSERT INTO posts')) return { rows: [{ id: '77777777-7777-4777-8777-777777777777' }] };
      if (sql.includes('INSERT INTO post_stat_snapshots')) return { rows: [{ id: '88888888-8888-4888-8888-888888888888' }] };
      if (sql.includes('INSERT INTO jobs')) return { rows: [{ id: '99999999-9999-4999-8999-999999999999' }] };
      return { rows: [] };
    });
    const deps = { pool, config: botCfg, logger: SILENT_LOGGER };

    // 1. tool_gate_approve with plain UUID value in #wfdj-ops (Bryson ok, Grayson denied)
    const tgOk = await handleButtonAction(
      {
        actionId: 'tool_gate_approve',
        value: '44444444-4444-4444-8444-444444444444',
        teamId: botCfg.SLACK_TEAM_ID,
        userId: botCfg.SLACK_USER_BRYSON,
        channelId: botCfg.SLACK_CHANNEL_OPS,
      },
      deps,
    );
    assert.equal(tgOk.ok, true);

    // 2. lesson_approve with plain UUID value in #wfdj-brain
    const lesOk = await handleButtonAction(
      {
        actionId: 'lesson_approve',
        value: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        teamId: botCfg.SLACK_TEAM_ID,
        userId: botCfg.SLACK_USER_BRYSON,
        channelId: botCfg.SLACK_CHANNEL_BRAIN,
      },
      deps,
    );
    assert.equal(lesOk.ok, true);

    // 3. pop_start_gear2_sprint & pop_dismiss with snake_case { post_id } in #wfdj-stats
    const popStart = await handleButtonAction(
      {
        actionId: 'pop_start_gear2_sprint',
        value: JSON.stringify({ post_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
        teamId: botCfg.SLACK_TEAM_ID,
        userId: botCfg.SLACK_USER_GRAYSON,
        channelId: botCfg.SLACK_CHANNEL_STATS,
      },
      deps,
    );
    assert.equal(popStart.ok, true);

    const popDismiss = await handleButtonAction(
      {
        actionId: 'pop_dismiss',
        value: JSON.stringify({ post_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
        teamId: botCfg.SLACK_TEAM_ID,
        userId: botCfg.SLACK_USER_BRYSON,
        channelId: botCfg.SLACK_CHANNEL_STATS,
      },
      deps,
    );
    assert.equal(popDismiss.ok, true);

    // 4. post_confirm_human_deleted in #wfdj-ops (missing-video alert channel)
    const delOk = await handleButtonAction(
      {
        actionId: 'post_confirm_human_deleted',
        value: JSON.stringify({ postId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', status: 'deleted' }),
        teamId: botCfg.SLACK_TEAM_ID,
        userId: botCfg.SLACK_USER_BRYSON,
        channelId: botCfg.SLACK_CHANNEL_OPS,
      },
      deps,
    );
    assert.equal(delOk.ok, true);

    // 5. reconcile_link_generation in #wfdj-stats
    const linkOk = await handleButtonAction(
      {
        actionId: 'reconcile_link_generation',
        value: JSON.stringify({
          generationId: '11111111-1111-4111-8111-111111111111',
          tiktokVideoId: '7400000000000000001',
          shareUrl: 'https://www.tiktok.com/@wfdj/video/7400000000000000001',
        }),
        teamId: botCfg.SLACK_TEAM_ID,
        userId: botCfg.SLACK_USER_BRYSON,
        channelId: botCfg.SLACK_CHANNEL_STATS,
      },
      deps,
    );
    assert.equal(linkOk.ok, true);

    // 6. stats_enter_manual_submit modal callback registered and working
    assert.ok(REGISTERED_VIEW_CALLBACKS.includes('stats_enter_manual_submit'));
    assert.ok(REGISTERED_VIEW_CALLBACKS.includes('stats_edit_ocr_submit'));
    const manualRes = await handleModalSubmission(
      {
        callbackId: 'stats_enter_manual_submit',
        teamId: botCfg.SLACK_TEAM_ID,
        userId: botCfg.SLACK_USER_BRYSON,
        privateMetadata: JSON.stringify({
          scope: 'post',
          postId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          channelId: botCfg.SLACK_CHANNEL_STATS,
        }),
        values: {
          views: { value: { value: '12400' } },
          saves: { value: { value: '310' } },
        },
      },
      deps,
    );
    assert.equal(manualRes.ok, true);
  });

  it('passes WFDJ_STUB=1 smoke boot/once for bot, worker, and watchdog', async () => {
    // 1. Bot stub boot & stop
    const botHandle = await startBot({ WFDJ_STUB: '1', LOG_LEVEL: 'error' });
    assert.equal(botHandle.getSocketState(), 'stub');
    await botHandle.stop();
    assert.equal(botHandle.getSocketState(), 'disconnected');

    // 2. Worker stub runOnce & stop
    const workerRuntime = createWorkerRuntime(loadWorkerConfig({ WFDJ_STUB: '1', LOG_LEVEL: 'error' }), {
      logger: SILENT_LOGGER,
    });
    const launched = await workerRuntime.runOnce();
    assert.equal(launched, 0);
    await workerRuntime.stop();

    // 3. Watchdog stub runOnce & stop
    const watchdogRuntime = createWatchdogRuntime(
      loadWatchdogConfig({ WFDJ_STUB: '1', LOG_LEVEL: 'error' }),
      { logger: SILENT_LOGGER },
    );
    await watchdogRuntime.runOnce();
    await watchdogRuntime.stop();
  });
});
