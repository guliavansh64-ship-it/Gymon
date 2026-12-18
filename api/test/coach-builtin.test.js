import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, sampleState, D } from './helpers.mjs';

const dir = tempData();
const cfg = await import('../coach/config.js');
const { adapterFor } = await import('../coach/adapters/index.js');
const payloadLib = await import('../coach/core/payload.js');
const { runPipeline } = await import('../coach/core/pipeline.js');
const { builtinIndex, compactEntry } = await import('../coach/core/routine-library.js');
const jobs = await import('../coach/jobs.js');

const HANDLE = 'h'.repeat(16);

test('config defaults enable the built-in free Coach out of the box with no API key', () => {
  const file = path.join(dir, 'coach.json');
  try { fs.unlinkSync(file); } catch { /* absent */ }
  cfg.reset();
  const c = cfg.load();
  assert.equal(c.enabled, true);
  assert.equal(c.provider, 'builtin');
  assert.equal(cfg.isEnabled(), true);
  assert.equal(cfg.isConnected(), true);
  assert.deepEqual(cfg.credentialFor('user-1'), { ok: true, auth: null, mode: 'instance' });
  const pub = cfg.publicConfig();
  assert.equal(pub.enabled, true);
  assert.equal(pub.provider, 'builtin');
});

test('builtin adapter metadata, check(), and testRun() pass without spawning or credentials', async () => {
  const adapter = adapterFor('builtin');
  assert.ok(adapter);
  assert.equal(adapter.spawns, false);
  const chk = await adapter.check();
  assert.equal(chk.ok, true);
  assert.equal(chk.version, 'builtin-1.0');

  const ping = await adapter.invoke({ prompt: 'Reply with {"coach_contract":1,"ok":true}' });
  assert.equal(ping.code, 0);
  assert.deepEqual(JSON.parse(ping.text), { coach_contract: 1, ok: true });

  cfg.reset();
  cfg.save({ enabled: true, provider: 'builtin' });
  const tr = await jobs.testRun();
  assert.equal(tr.ok, true);
  assert.equal(tr.version, 'builtin-1.0');
});

test('create: enforces exact daysPerWeek 1-7 and passes validatePlan for multiple equipment setups', async () => {
  const adapter = adapterFor('builtin');
  for (const daysPerWeek of [1, 2, 3, 4, 5, 6, 7]) {
    const S = sampleState({
      coach: {
        consent: { agreedAt: 1, version: 3 },
        profile: {
          goal: daysPerWeek % 2 ? 'muscle' : 'strength',
          experience: 'regular',
          daysPerWeek,
          preferredDays: daysPerWeek >= 3 ? [1, 3] : [1],
          sessionMin: daysPerWeek === 1 ? 35 : 60,
          equipment: daysPerWeek === 1 ? ['body weight'] : ['barbell', 'dumbbell', 'cable'],
          limitations: '',
          likes: '',
          dislikes: '',
          notes: ''
        },
        log: [], snapshots: [], chat: []
      }
    });
    const payload = payloadLib.build(S, { handle: HANDLE, kind: 'create' });
    const r = await runPipeline({ adapter, cfg: {}, kind: 'create', payload });
    assert.equal(r.ok, true, `daysPerWeek=${daysPerWeek}: ${JSON.stringify(r)}`);
    assert.equal(Object.keys(r.result.bundle.week).length, daysPerWeek);
    assert.ok(r.result.bundle.routines.length >= 1);
    for (const rt of r.result.bundle.routines) {
      assert.ok(rt.ex.length >= 1);
    }
  }
});

test('refine: updates previous plan based on user feedback while preserving daysPerWeek', async () => {
  const adapter = adapterFor('builtin');
  const S = sampleState({
    coach: {
      consent: { agreedAt: 1, version: 3 },
      profile: {
        goal: 'muscle',
        experience: 'regular',
        daysPerWeek: 4,
        preferredDays: [1, 2, 4, 5],
        sessionMin: 60,
        equipment: ['barbell', 'dumbbell', 'cable']
      },
      log: [], snapshots: [], chat: []
    }
  });
  const firstPayload = payloadLib.build(S, { handle: HANDLE, kind: 'create' });
  const first = await runPipeline({ adapter, cfg: {}, kind: 'create', payload: firstPayload });
  assert.equal(first.ok, true);

  const refinePayload = payloadLib.build(S, {
    handle: HANDLE,
    kind: 'create',
    refine: 'Make sessions shorter and add more core work',
    previous: first.result.bundle
  });
  const refined = await runPipeline({ adapter, cfg: {}, kind: 'create', payload: refinePayload });
  assert.equal(refined.ok, true, JSON.stringify(refined));
  assert.equal(Object.keys(refined.result.bundle.week).length, 4);
});

test('review: returns nochange when unlogged, and valid change-sets for stalls or userNote', async () => {
  const adapter = adapterFor('builtin');
  const emptyS = sampleState({ workouts: [] });
  const pEmpty = payloadLib.build(emptyS, { handle: HANDLE, kind: 'review' });
  const rEmpty = await runPipeline({ adapter, cfg: {}, kind: 'review', payload: pEmpty });
  assert.equal(rEmpty.ok, true);
  assert.equal(rEmpty.nochange, true);

  // User note requesting core addition + shorter session
  const pNote = payloadLib.build(sampleState(), { handle: HANDLE, kind: 'review', note: 'Add more core work and make it shorter' });
  const rNote = await runPipeline({ adapter, cfg: {}, kind: 'review', payload: pNote });
  assert.equal(rNote.ok, true, JSON.stringify(rNote));
  assert.ok(rNote.result.changes.length >= 1);

  // Repeated stalls trigger a valid swap or volume adjustment
  const stalledS = sampleState({
    workouts: [
      { id: 'w1', d: D('2026-07-10'), name: 'Full body A', start: 1, end: 3600001, entries: [{ id: '0001', target: { sets: 3, reps: 10 }, sets: [{ w: 20, r: 6, done: true }, { w: 20, r: 6, done: true }, { w: 20, r: 5, done: true }] }] },
      { id: 'w2', d: D('2026-07-15'), name: 'Full body A', start: 1, end: 3600001, entries: [{ id: '0001', target: { sets: 3, reps: 10 }, sets: [{ w: 20, r: 6, done: true }, { w: 20, r: 6, done: true }, { w: 20, r: 5, done: true }] }] }
    ]
  });
  const pStall = payloadLib.build(stalledS, { handle: HANDLE, kind: 'review' });
  const rStall = await runPipeline({ adapter, cfg: {}, kind: 'review', payload: pStall });
  assert.equal(rStall.ok, true, JSON.stringify(rStall));
  assert.ok(rStall.result.changes.length >= 1);
});

test('debrief: reads session stats and produces valid debrief output', async () => {
  const adapter = adapterFor('builtin');
  const S = sampleState();
  const payload = payloadLib.build(S, { handle: HANDLE, kind: 'debrief', workoutId: 'w1' });
  const r = await runPipeline({ adapter, cfg: {}, kind: 'debrief', payload });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.result.score >= 1 && r.result.score <= 10);
  assert.ok(r.result.summary.length > 0);
  assert.ok(r.result.highlights.length >= 1);
  assert.ok(r.result.nextTime.length >= 1);
});

test('ask: answers questions about rest, bodyweight, today session, pain, and routineLibrary', async () => {
  const adapter = adapterFor('builtin');
  const S = sampleState({
    targetW: 78,
    bodyweight: [{ d: D('2026-07-10'), w: 80.5 }, { d: D('2026-07-20'), w: 79.8 }]
  });
  const today = {
    name: 'Full body A',
    minutes: 15,
    entries: [{ id: '0025', target: { sets: 3, reps: 8, weight: 60 }, sets: [{ w: 60, r: 8, done: true }, { w: 60, r: 8, done: false }] }]
  };
  const routines = builtinIndex().slice(0, 2).map(compactEntry);

  for (const [note, checkActions] of [
    ['How long should I rest between sets?', false],
    ['What is my bodyweight trend?', false],
    ['How is today session going right now?', false],
    ['My shoulder hurts during pressing', false],
    ['Can you suggest a bodyweight routine from the library?', true],
    ['What is a good alternative to bench press?', false]
  ]) {
    const payload = payloadLib.build(S, { handle: HANDLE, kind: 'ask', note, today, routines });
    const r = await runPipeline({ adapter, cfg: {}, kind: 'ask', payload });
    assert.equal(r.ok, true, `note="${note}": ${JSON.stringify(r)}`);
    assert.ok(r.result.answer.length > 10);
    if (checkActions && r.result.actions) {
      assert.equal(r.result.actions[0].type, 'import');
    }
  }
});

test('adapt: handles all adapt reasons cleanly and passes validateAdapt', async () => {
  const adapter = adapterFor('builtin');
  const S = sampleState();
  const today = {
    name: 'Full body A',
    minutes: 12,
    entries: [
      { id: '0025', target: { sets: 3, reps: 8, weight: 60 }, sets: [{ w: 60, r: 8, done: false }, { w: 60, r: 8, done: false }, { w: 60, r: 8, done: false }] },
      { id: '0043', target: { sets: 3, reps: 8, weight: 80 }, sets: [{ w: 80, r: 8, done: false }, { w: 80, r: 8, done: false }] }
    ]
  };
  for (const reason of payloadLib.ADAPT_REASONS) {
    const payload = payloadLib.build(S, {
      handle: HANDLE,
      kind: 'adapt',
      today,
      focus: { entry: 0, reason },
      note: reason === 'other' ? 'Feels a bit heavy today' : ''
    });
    const r = await runPipeline({ adapter, cfg: {}, kind: 'adapt', payload });
    assert.equal(r.ok, true, `reason=${reason}: ${JSON.stringify(r)}`);
    assert.ok(r.result.changes.length >= 1);
  }
});
