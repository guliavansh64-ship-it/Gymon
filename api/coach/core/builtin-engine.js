/* Pure ESM rule-based AI Coach engine.
 *
 * Shared by both the backend adapter (api/coach/adapters/builtin.js) and the
 * frontend guest/offline-free adapter (frontend/src/lib/coach-builtin.js) so
 * every coaching task works locally, deterministically, and without any paid API.
 *
 * Keep this module pure ESM with zero Node-only imports.
 */
import {
  LIBRARY,
  LIB_BY_ID,
  equipmentAllows,
  isDumbbellLift,
  machineAllows,
  isStretch
} from './library.js';

export const ENGINE_VERSION = 'builtin-1.0';

const DEFAULT_DAYS = [
  [1],
  [1, 4],
  [1, 3, 5],
  [1, 2, 4, 5],
  [1, 2, 3, 4, 5],
  [1, 2, 3, 4, 5, 6],
  [0, 1, 2, 3, 4, 5, 6]
];

const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAY_FILL_ORDER = [1, 3, 5, 2, 4, 6, 0];

const clampInt = (v, lo, hi, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : (Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, n)) : fallback);
};

const lower = s => String(s || '').toLowerCase();

/** Extract JSON payload from a prompt's ```json ... ``` fence, or null if absent. */
export function extractPayload(prompt) {
  if (typeof prompt !== 'string') return null;
  const m = prompt.match(/```json\s*([\s\S]*?)```/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

/** Build the safe exercise pool from payload.library (falling back to LIBRARY if empty). */
function buildPool(P) {
  const offered = Array.isArray(P?.library) ? P.library : [];
  const enriched = [];
  const seen = new Set();
  for (const item of offered) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    const cat = LIB_BY_ID.get(item.id);
    enriched.push({
      id: item.id,
      n: item.n || cat?.n || item.id,
      bp: item.bp || cat?.bp || 'full body',
      tg: cat?.tg || null,
      eq: cat?.eq || (item.custom ? 'custom' : 'body weight'),
      custom: !!item.custom
    });
  }
  if (enriched.length) {
    const nonStretches = enriched.filter(e => !isStretch(e));
    return nonStretches.length ? nonStretches : enriched;
  }
  const eq = P?.coachProfile?.equipment || [];
  const noDb = P?.noDumbbells === true;
  const machines = Array.isArray(P?.machines) ? P.machines : null;
  const fallback = LIBRARY.filter(e =>
    !isStretch(e)
    && equipmentAllows(eq, e.id)
    && (!noDb || !isDumbbellLift(e.id))
    && machineAllows(machines, e.id)
  );
  return fallback.length ? fallback : LIBRARY.filter(e => !isStretch(e)).slice(0, 60);
}

/** Tokenize simple filter terms from dislikes/limitations text. */
function wordsFrom(text) {
  return lower(text)
    .split(/[^a-z0-9]+/)
    .filter(w => w.length >= 3 && !['the', 'and', 'for', 'with', 'not', 'don', 'dont', 'avoid', 'dislike', 'hate', 'bad', 'pain', 'sore', 'hurt', 'hurts', 'my'].includes(w));
}

function filterDislikedAndLimited(pool, profile, extraText) {
  const dislikeTerms = wordsFrom(profile?.dislikes);
  const limitText = lower(profile?.limitations);
  const noteText = lower(extraText);
  const avoidTerms = new Set(dislikeTerms);

  // Extract explicit "no X" / "avoid X" / "without X" from noteText
  const negMatches = noteText.matchAll(/\b(?:no|avoid|without|skip|drop|remove)\s+([a-z0-9-]{3,24})/g);
  for (const m of negMatches) {
    if (!['equipment', 'gym', 'weights', 'time', 'days', 'changes'].includes(m[1])) {
      avoidTerms.add(m[1]);
    }
  }

  const isAvoided = ex => {
    const name = lower(ex.n);
    for (const term of avoidTerms) {
      if (name.includes(term)) return true;
    }
    if (limitText.includes('knee') && /\b(jump|plyo|sissy|pistol)\b/.test(name)) return true;
    if (limitText.includes('shoulder') && /\b(behind neck|upright row|guillotine)\b/.test(name)) return true;
    if (limitText.includes('back') && /\b(good morning|hyperextension)\b/.test(name)) return true;
    return false;
  };

  const kept = pool.filter(e => !isAvoided(e));
  return kept.length >= Math.min(6, pool.length) ? kept : pool;
}

function pickFromPool(pool, spec, usedIds, likeTerms) {
  const candidates = pool.filter(e => !usedIds.has(e.id));
  if (!candidates.length) return null;

  let best = null;
  let bestScore = -1;

  for (let i = 0; i < candidates.length; i++) {
    const e = candidates[i];
    const name = lower(e.n);
    const bp = lower(e.bp);
    const tg = lower(e.tg);
    let score = 0;

    if (spec.bps && spec.bps.includes(bp)) score += 10;
    if (spec.tgs && spec.tgs.includes(tg)) score += 8;
    if (spec.keywords) {
      for (const kw of spec.keywords) {
        if (name.includes(kw)) { score += 6; break; }
      }
    }
    if (spec.avoidKeywords) {
      for (const kw of spec.avoidKeywords) {
        if (name.includes(kw)) { score -= 5; break; }
      }
    }
    for (const lt of likeTerms) {
      if (name.includes(lt) || bp.includes(lt) || tg.includes(lt)) score += 3;
    }
    // Slight preference for classic free-weight / bodyweight staples over niche variations
    if (['barbell', 'dumbbell', 'body weight', 'cable'].includes(lower(e.eq))) score += 2;
    if (name.length < 28) score += 1;
    // Deterministic tie-breaker: preserve earlier/higher-tier candidates
    if (score > bestScore) {
      bestScore = score;
      best = e;
    }
  }
  return best;
}

function backupsFor(pool, ex, routineIds) {
  const out = [];
  for (const cand of pool) {
    if (cand.id === ex.id || routineIds.has(cand.id) || cand.custom) continue;
    if (cand.bp === ex.bp && (cand.tg === ex.tg || !ex.tg)) {
      out.push(cand.id);
      if (out.length >= 2) break;
    }
  }
  return out;
}

function chooseWeekdays(daysPerWeek, preferredDays) {
  const want = clampInt(daysPerWeek, 1, 7, 3);
  const chosen = [];
  const seen = new Set();

  if (Array.isArray(preferredDays)) {
    for (const d of preferredDays) {
      const n = Number(d);
      if (Number.isInteger(n) && n >= 0 && n <= 6 && !seen.has(n)) {
        seen.add(n);
        chosen.push(n);
        if (chosen.length === want) break;
      }
    }
  }

  const defaults = DEFAULT_DAYS[want - 1] || WEEKDAY_FILL_ORDER;
  for (const d of [...defaults, ...WEEKDAY_FILL_ORDER]) {
    if (chosen.length >= want) break;
    if (!seen.has(d)) {
      seen.add(d);
      chosen.push(d);
    }
  }

  return chosen.sort((a, b) => a - b);
}

function buildWeekMap(daysPerWeek, preferredDays, routines) {
  const chosen = chooseWeekdays(daysPerWeek, preferredDays);
  const week = { 0: 'rest', 1: 'rest', 2: 'rest', 3: 'rest', 4: 'rest', 5: 'rest', 6: 'rest' };
  chosen.forEach((d, i) => {
    week[d] = routines[i % routines.length].id;
  });
  return { week, chosen };
}

function goalPreset(goal, exp) {
  const newLifter = exp === 'new';
  switch (goal) {
    case 'strength':
      return {
        prog: 'linear',
        main: { sets: newLifter ? 3 : 4, reps: 6, prog: 'linear', inc: 2.5 },
        acc: { sets: 3, reps: 8, prog: 'double', repsMin: 8, repsMax: 12, inc: 2.5 }
      };
    case 'muscle':
      return {
        prog: 'double',
        main: { sets: newLifter ? 3 : 4, reps: 8, prog: 'double', repsMin: 6, repsMax: 10, inc: 2.5 },
        acc: { sets: 3, reps: 10, prog: 'double', repsMin: 8, repsMax: 14, inc: 2.5 }
      };
    case 'fatloss':
      return {
        prog: 'double',
        main: { sets: 3, reps: 10, prog: 'double', repsMin: 8, repsMax: 12, inc: 2.5 },
        acc: { sets: 3, reps: 12, prog: 'double', repsMin: 10, repsMax: 15, inc: 2.5 }
      };
    case 'endurance':
      return {
        prog: 'steady',
        main: { sets: 3, reps: 14, prog: 'steady', inc: 2.5 },
        acc: { sets: 2, reps: 16, prog: 'steady', inc: 2.5 }
      };
    default:
      return {
        prog: 'linear',
        main: { sets: 3, reps: 8, prog: 'linear', inc: 2.5 },
        acc: { sets: 3, reps: 10, prog: 'double', repsMin: 8, repsMax: 12, inc: 2.5 }
      };
  }
}

const SLOTS_BY_TEMPLATE = {
  fullA: [
    { bps: ['upper legs'], tgs: ['quads', 'glutes'], keywords: ['squat', 'leg press', 'lunge'], why: 'Primary lower-body compound movement.', cue: 'Keep your torso braced and drive evenly through the mid-foot.' },
    { bps: ['chest'], tgs: ['pectorals'], keywords: ['bench press', 'push-up', 'chest press', 'floor press'], why: 'Horizontal pressing for chest, front delts, and triceps.', cue: 'Control the lowering phase and keep shoulder blades set.' },
    { bps: ['back'], tgs: ['lats', 'upper back'], keywords: ['row', 'pulldown', 'pull-up', 'chin-up'], why: 'Horizontal/vertical pulling to balance pressing volume.', cue: 'Initiate the pull by driving your elbows back.' },
    { bps: ['shoulders'], tgs: ['front delts', 'side delts'], keywords: ['overhead press', 'shoulder press', 'lateral raise'], why: 'Shoulder strength and upper-body stability.', cue: 'Avoid shrugging; press smoothly overhead.' },
    { bps: ['waist'], tgs: ['abs'], keywords: ['plank', 'crunch', 'dead bug', 'leg raise'], why: 'Trunk stability to support heavy compounds.', cue: 'Exhale gently and keep ribs stacked over your pelvis.' },
    { bps: ['upper arms'], tgs: ['biceps', 'triceps'], keywords: ['curl', 'pushdown', 'extension', 'dip'], why: 'Direct arm volume to finish the session.', cue: 'Keep elbows steady without swinging your torso.' }
  ],
  fullB: [
    { bps: ['upper legs'], tgs: ['hamstrings', 'glutes'], keywords: ['deadlift', 'romanian', 'hip thrust', 'glute bridge', 'leg curl'], why: 'Posterior-chain hinge pattern for hamstrings and glutes.', cue: 'Hinge at the hips with a neutral spine and soft knees.' },
    { bps: ['shoulders', 'chest'], tgs: ['front delts', 'pectorals'], keywords: ['incline', 'overhead press', 'shoulder press', 'arnold'], why: 'Upper-chest and vertical pressing strength.', cue: 'Brace your abs before pressing so your lower back stays neutral.' },
    { bps: ['back'], tgs: ['lats', 'upper back'], keywords: ['pulldown', 'pull-up', 'chin-up', 'row'], why: 'Lat and upper-back development.', cue: 'Pause briefly at full contraction before lowering with control.' },
    { bps: ['upper legs'], tgs: ['quads', 'glutes'], keywords: ['split squat', 'lunge', 'goblet', 'step-up', 'extension'], why: 'Unilateral leg stability and quad volume.', cue: 'Keep your front knee tracking over your toes.' },
    { bps: ['upper arms'], tgs: ['triceps', 'biceps'], keywords: ['pushdown', 'triceps', 'curl'], why: 'Balanced arm work.', cue: 'Use a controlled 2-second lowering tempo.' },
    { bps: ['lower legs', 'waist'], tgs: ['calves', 'abs'], keywords: ['calf', 'plank', 'crunch'], why: 'Lower-leg and core conditioning.', cue: 'Use a full range of motion with a brief pause at the bottom.' }
  ],
  push: [
    { bps: ['chest'], tgs: ['pectorals'], keywords: ['bench press', 'push-up', 'chest press'], why: 'Primary horizontal press for chest strength and size.', cue: 'Keep wrists stacked over elbows and control the descent.' },
    { bps: ['shoulders'], tgs: ['front delts'], keywords: ['overhead press', 'shoulder press', 'arnold'], why: 'Vertical pressing for anterior delts and triceps.', cue: 'Brace your core and press straight overhead.' },
    { bps: ['chest'], tgs: ['pectorals'], keywords: ['incline', 'fly', 'dip', 'push-up'], why: 'Secondary chest angle for full pectoral volume.', cue: 'Stretch comfortably at the bottom without losing shoulder position.' },
    { bps: ['shoulders'], tgs: ['side delts'], keywords: ['lateral raise', 'upright row'], why: 'Side-delt isolation for shoulder width.', cue: 'Lead with your elbows and stop around shoulder height.' },
    { bps: ['upper arms'], tgs: ['triceps'], keywords: ['pushdown', 'extension', 'skull', 'dip'], why: 'Direct triceps finisher.', cue: 'Lock your upper arms in place throughout each rep.' },
    { bps: ['waist'], tgs: ['abs'], keywords: ['plank', 'crunch', 'leg raise'], why: 'Core stability at the end of Push day.', cue: 'Move deliberately without momentum.' }
  ],
  pull: [
    { bps: ['back'], tgs: ['lats'], keywords: ['pulldown', 'pull-up', 'chin-up'], why: 'Vertical pulling to build lat width.', cue: 'Drive your elbows down toward your hips.' },
    { bps: ['back'], tgs: ['upper back'], keywords: ['row', 'pendlay'], why: 'Horizontal rowing for mid-back thickness and posture.', cue: 'Pull to your lower chest and squeeze your shoulder blades.' },
    { bps: ['back', 'shoulders'], tgs: ['rear delts', 'upper back'], keywords: ['rear delt', 'face pull', 'reverse fly', 'shrug'], why: 'Rear-delt and upper-back balance for shoulder health.', cue: 'Keep weight moderate and focus on scapular control.' },
    { bps: ['upper arms'], tgs: ['biceps'], keywords: ['curl', 'hammer', 'preacher'], why: 'Direct biceps work after compound pulls.', cue: 'Avoid swinging at the hips; control the negative.' },
    { bps: ['upper arms', 'lower arms'], tgs: ['biceps', 'forearms'], keywords: ['hammer', 'reverse curl', 'wrist curl'], why: 'Brachialis and grip strength.', cue: 'Keep wrists neutral and squeeze cleanly at the top.' },
    { bps: ['waist'], tgs: ['obliques', 'abs'], keywords: ['side bend', 'twist', 'dead bug', 'plank'], why: 'Core and anti-rotation work.', cue: 'Brace your midsection before each repetition.' }
  ],
  legs: [
    { bps: ['upper legs'], tgs: ['quads'], keywords: ['squat', 'leg press', 'hack'], why: 'Main knee-dominant compound for quad strength.', cue: 'Brace deeply and control the descent to comfortable depth.' },
    { bps: ['upper legs'], tgs: ['hamstrings', 'glutes'], keywords: ['romanian', 'deadlift', 'good morning', 'leg curl'], why: 'Hip-hinge or hamstring work to balance quad dominance.', cue: 'Push hips back and keep the bar or weights close.' },
    { bps: ['upper legs'], tgs: ['glutes', 'quads'], keywords: ['lunge', 'split squat', 'step-up', 'hip thrust'], why: 'Single-leg stability and glute development.', cue: 'Stay tall through your torso and control the bottom position.' },
    { bps: ['upper legs'], tgs: ['hamstrings', 'quads'], keywords: ['leg curl', 'leg extension', 'bridge'], why: 'Targeted lower-body isolation.', cue: 'Pause for a beat at peak contraction.' },
    { bps: ['lower legs'], tgs: ['calves'], keywords: ['calf'], why: 'Dedicated calf volume.', cue: 'Pause for 1 second at the bottom stretch on every rep.' },
    { bps: ['waist'], tgs: ['abs'], keywords: ['leg raise', 'crunch', 'plank'], why: 'Core work to finish Lower/Leg day.', cue: 'Keep lower back pressed smoothly without swinging.' }
  ],
  upper: [
    { bps: ['chest'], tgs: ['pectorals'], keywords: ['bench press', 'push-up', 'chest press'], why: 'Primary horizontal push.', cue: 'Plant feet firmly and lower with control.' },
    { bps: ['back'], tgs: ['upper back', 'lats'], keywords: ['row', 'pulldown', 'pull-up'], why: 'Primary back pull to balance chest work.', cue: 'Keep your chest proud and pull through your elbows.' },
    { bps: ['shoulders'], tgs: ['front delts', 'side delts'], keywords: ['overhead press', 'shoulder press', 'lateral raise'], why: 'Vertical press / shoulder work.', cue: 'Control the weight smoothly overhead.' },
    { bps: ['back'], tgs: ['lats', 'upper back'], keywords: ['pulldown', 'row', 'chin-up'], why: 'Second pulling angle for upper-back balance.', cue: 'Full stretch at the top, controlled pull.' },
    { bps: ['upper arms'], tgs: ['triceps'], keywords: ['pushdown', 'extension', 'dip'], why: 'Triceps accessory.', cue: 'Keep elbows tucked and steady.' },
    { bps: ['upper arms'], tgs: ['biceps'], keywords: ['curl'], why: 'Biceps accessory.', cue: 'Full extension at the bottom of each rep.' }
  ],
  cardioCore: [
    { bps: ['cardio', 'full body'], tgs: ['cardiovascular system'], keywords: ['burpee', 'mountain', 'jump', 'run', 'bike', 'row'], why: 'Conditioning and aerobic capacity.', cue: 'Maintain a steady, sustainable pace.' },
    { bps: ['waist'], tgs: ['abs'], keywords: ['plank', 'dead bug', 'crunch'], why: 'Core endurance.', cue: 'Keep breathing steadily while bracing.' },
    { bps: ['waist'], tgs: ['obliques'], keywords: ['twist', 'side plank', 'side bend'], why: 'Lateral core stability.', cue: 'Avoid twisting from the lower back; rotate smoothly.' },
    { bps: ['upper legs', 'back'], tgs: ['glutes', 'upper back'], keywords: ['bridge', 'row', 'squat'], why: 'Low-fatigue active recovery movement.', cue: 'Focus on crisp technique and smooth breathing.' }
  ]
};

function routineDefsForDays(daysPerWeek, goal, exp) {
  if (daysPerWeek === 1) {
    return [{ id: 'r1', name: 'Full body', emoji: 'figureStrength', key: 'fullA', why: 'Complete single-session full-body coverage.' }];
  }
  if (daysPerWeek === 2) {
    return [
      { id: 'r1', name: 'Full body A', emoji: 'figureStrength', key: 'fullA', why: 'Squat, horizontal press, pull, and core.' },
      { id: 'r2', name: 'Full body B', emoji: 'barbell', key: 'fullB', why: 'Hinge, vertical press, pulldown, and accessories.' }
    ];
  }
  if (daysPerWeek === 3) {
    if (goal === 'muscle' && exp === 'regular') {
      return [
        { id: 'r1', name: 'Push Day', emoji: 'barbell', key: 'push', why: 'Chest, shoulders, and triceps focus.' },
        { id: 'r2', name: 'Pull Day', emoji: 'pullup', key: 'pull', why: 'Back, rear delts, and biceps focus.' },
        { id: 'r3', name: 'Leg Day', emoji: 'legs', key: 'legs', why: 'Quads, hamstrings, glutes, calves, and core.' }
      ];
    }
    return [
      { id: 'r1', name: 'Full body A', emoji: 'figureStrength', key: 'fullA', why: 'Balanced lower and upper-body strength work.' },
      { id: 'r2', name: 'Full body B', emoji: 'barbell', key: 'fullB', why: 'Posterior-chain and vertical pressing emphasis.' },
      { id: 'r3', name: 'Full body C', emoji: 'dumbbell', key: 'fullA', why: 'Third weekly stimulus with varied accessories.' }
    ];
  }
  if (daysPerWeek === 4) {
    return [
      { id: 'r1', name: 'Upper A', emoji: 'barbell', key: 'upper', why: 'Horizontal push and pull focus.' },
      { id: 'r2', name: 'Lower A', emoji: 'legs', key: 'legs', why: 'Squat and posterior-chain work.' },
      { id: 'r3', name: 'Upper B', emoji: 'dumbbell', key: 'upper', why: 'Vertical press and upper-back balance.' },
      { id: 'r4', name: 'Lower B', emoji: 'legs', key: 'legs', why: 'Hinge, single-leg, and core stability.' }
    ];
  }
  if (daysPerWeek === 5) {
    return [
      { id: 'r1', name: 'Push', emoji: 'barbell', key: 'push', why: 'Chest, shoulders, and triceps.' },
      { id: 'r2', name: 'Pull', emoji: 'pullup', key: 'pull', why: 'Back, rear delts, and biceps.' },
      { id: 'r3', name: 'Legs', emoji: 'legs', key: 'legs', why: 'Quads, hamstrings, glutes, and calves.' },
      { id: 'r4', name: 'Upper', emoji: 'dumbbell', key: 'upper', why: 'Second weekly upper-body stimulus.' },
      { id: 'r5', name: 'Lower', emoji: 'legs', key: 'legs', why: 'Second weekly lower-body and core stimulus.' }
    ];
  }
  if (daysPerWeek === 6) {
    return [
      { id: 'r1', name: 'Push A', emoji: 'barbell', key: 'push', why: 'Heavy pressing and shoulders.' },
      { id: 'r2', name: 'Pull A', emoji: 'pullup', key: 'pull', why: 'Rows, pulldowns, and biceps.' },
      { id: 'r3', name: 'Legs A', emoji: 'legs', key: 'legs', why: 'Squat-focused lower body.' },
      { id: 'r4', name: 'Push B', emoji: 'dumbbell', key: 'push', why: 'Hypertrophy pressing angles and triceps.' },
      { id: 'r5', name: 'Pull B', emoji: 'pullup', key: 'pull', why: 'Lat width, rear delts, and arms.' },
      { id: 'r6', name: 'Legs B', emoji: 'legs', key: 'legs', why: 'Hinge, unilateral legs, and calves.' }
    ];
  }
  return [
    { id: 'r1', name: 'Push', emoji: 'barbell', key: 'push', why: 'Chest, shoulders, and triceps.' },
    { id: 'r2', name: 'Pull', emoji: 'pullup', key: 'pull', why: 'Back and biceps.' },
    { id: 'r3', name: 'Legs', emoji: 'legs', key: 'legs', why: 'Quads, hamstrings, and calves.' },
    { id: 'r4', name: 'Upper', emoji: 'dumbbell', key: 'upper', why: 'Upper-body volume and balance.' },
    { id: 'r5', name: 'Lower', emoji: 'legs', key: 'legs', why: 'Lower-body volume and posterior chain.' },
    { id: 'r6', name: 'Conditioning & Core', emoji: 'flame', key: 'cardioCore', why: 'Active conditioning and trunk endurance.' },
    { id: 'r7', name: 'Full body light', emoji: 'heart', key: 'fullB', why: 'Controlled technique and mobility-friendly volume.' }
  ];
}

function buildExerciseEntry(ex, slot, idx, preset, workingCaps) {
  const isTime = /\bplank\b|\bdead hang\b|\bwall sit\b|\bhold\b/i.test(ex.n);
  const base = idx < 2 ? preset.main : preset.acc;
  const entry = {
    id: ex.id,
    sets: base.sets,
    mode: isTime ? 'time' : 'reps',
    ...(isTime ? { sec: 45 } : { reps: base.reps }),
    prog: base.prog,
    ...(base.repsMin ? { repsMin: base.repsMin } : {}),
    ...(base.repsMax ? { repsMax: base.repsMax } : {}),
    ...(base.inc ? { inc: base.inc } : {}),
    why: slot.why,
    ...(slot.cue ? { note: slot.cue } : {})
  };
  const cap = workingCaps.get(ex.id);
  if (cap != null && cap > 0) entry.weight = cap;
  return entry;
}

function refineExistingPlan(P, pool, workingCaps) {
  const prev = P.refine.previous;
  const text = lower(P.refine.text);
  const profile = P.coachProfile || {};
  const wantDays = clampInt(profile.daysPerWeek, 1, 7, Object.keys(prev.week || {}).length || 3);
  const preset = goalPreset(profile.goal, profile.experience);

  const routines = (prev.routines || []).map((r, ri) => ({
    id: String(r.id || `r${ri + 1}`).slice(0, 40),
    name: String(r.name || `Routine ${ri + 1}`).slice(0, 40),
    emoji: r.emoji || 'figureStrength',
    prog: r.prog || preset.prog,
    why: r.why || 'Refined routine.',
    ex: (r.ex || []).map(e => ({ ...e }))
  })).slice(0, 7);

  if (!routines.length) return null;

  const shorter = /\b(shorter|quick|faster|less time|fewer sets|cut|trim|30 min|45 min)\b/.test(text);
  const longer = /\b(longer|more volume|more sets|harder|heavier)\b/.test(text);
  const swapOrDrop = /\b(swap|replace|remove|drop|avoid|no |without )\b/.test(text);

  for (const r of routines) {
    if (shorter) {
      r.ex = r.ex.map(e => ({ ...e, sets: Math.max(2, (e.sets || 3) - 1) }));
      if (r.ex.length > 4) r.ex = r.ex.slice(0, 4);
    } else if (longer) {
      r.ex = r.ex.map(e => ({ ...e, sets: Math.min(5, (e.sets || 3) + 1) }));
    }

    if (swapOrDrop) {
      const terms = wordsFrom(text);
      const inR = new Set(r.ex.map(x => x.id));
      r.ex = r.ex.map(e => {
        const name = lower(LIB_BY_ID.get(e.id)?.n || e.name || '');
        const hit = terms.some(t => t.length >= 4 && name.includes(t));
        if (!hit) return e;
        const bp = LIB_BY_ID.get(e.id)?.bp;
        const alt = pool.find(p => !inR.has(p.id) && (!bp || p.bp === bp)) || pool.find(p => !inR.has(p.id));
        if (!alt) return e;
        inR.add(alt.id);
        const cap = workingCaps.get(alt.id);
        return {
          ...e,
          id: alt.id,
          ...(cap != null ? { weight: cap } : { weight: undefined }),
          why: `Swapped in "${alt.n}" based on your refinement request.`
        };
      });
    }

    // Requested body-part additions (e.g. "more core", "more arms", "more glutes")
    const bodyAdditions = [
      [/\b(core|abs|abdominals|plank)\b/, 'waist', 'Added extra core work as requested.'],
      [/\b(arms|biceps|triceps)\b/, 'upper arms', 'Added direct arm work as requested.'],
      [/\b(glutes|butt|legs|quads|hamstrings)\b/, 'upper legs', 'Added extra lower-body work as requested.'],
      [/\b(chest|pecs)\b/, 'chest', 'Added extra chest work as requested.'],
      [/\b(back|lats)\b/, 'back', 'Added extra back work as requested.'],
      [/\b(shoulders|delts)\b/, 'shoulders', 'Added extra shoulder work as requested.'],
      [/\b(calves)\b/, 'lower legs', 'Added direct calf work as requested.'],
      [/\b(cardio|conditioning)\b/, 'cardio', 'Added conditioning work as requested.']
    ];
    for (const [re, bp, why] of bodyAdditions) {
      if (re.test(text) && r.ex.length < 10) {
        const inR = new Set(r.ex.map(x => x.id));
        const add = pool.find(p => p.bp === bp && !inR.has(p.id));
        if (add) {
          r.ex.push({
            id: add.id,
            sets: 3,
            mode: 'reps',
            reps: 12,
            prog: preset.acc.prog,
            why
          });
          break;
        }
      }
    }

    // Sanitize every exercise in refined routines
    const seenIds = new Set();
    r.ex = r.ex.filter(e => {
      if (!e.id || seenIds.has(e.id)) return false;
      seenIds.add(e.id);
      return true;
    }).map(e => {
      const clean = {
        id: e.id,
        sets: clampInt(e.sets, 1, 10, 3),
        mode: ['reps', 'time', 'cardio'].includes(e.mode) ? e.mode : 'reps',
        ...(e.why ? { why: e.why } : {}),
        ...(e.note ? { note: e.note } : {})
      };
      if (clean.mode === 'time') clean.sec = clampInt(e.sec, 5, 3600, 45);
      else if (clean.mode === 'cardio') {
        clean.min = clampInt(e.min, 1, 180, 20);
        clean.speed = typeof e.speed === 'number' && e.speed > 0 && e.speed <= 60 ? e.speed : 8;
      } else {
        let reps = clampInt(e.reps, 1, 100, 10);
        if (e.side && reps % 2) reps += 1;
        clean.reps = reps;
      }
      if (e.prog) clean.prog = e.prog;
      if (e.repsMin) clean.repsMin = e.repsMin;
      if (e.repsMax && (!clean.repsMin || e.repsMax >= clean.repsMin)) clean.repsMax = e.repsMax;
      if (e.side) clean.side = true;
      if (e.bodyweight != null) clean.bodyweight = !!e.bodyweight;
      const cap = workingCaps.get(clean.id);
      if (cap != null && clean.mode !== 'cardio') clean.weight = Math.min(cap, e.weight || cap);
      return clean;
    });
  }

  const { week } = buildWeekMap(wantDays, profile.preferredDays, routines);
  return {
    coach_contract: 1,
    opengym_plan: 1,
    name: prev.name || 'Refined plan',
    summary: `Updated your ${wantDays}-day plan based on your feedback ("${String(P.refine.text || '').slice(0, 100)}").`,
    basedOn: 'Refined from your previous plan and profile settings.',
    week,
    routines,
    customEx: Array.isArray(prev.customEx) ? prev.customEx : []
  };
}

function handleCreate(P) {
  const profile = P.coachProfile || {};
  const workingCaps = new Map((P.history?.workingWeights || []).map(w => [w.id, w.best]));
  const rawPool = buildPool(P);
  const extraText = [P.userNote, P.refine?.text, profile.notes].filter(Boolean).join(' ');
  const pool = filterDislikedAndLimited(rawPool, profile, extraText);

  if (P.refine?.previous) {
    const refined = refineExistingPlan(P, pool, workingCaps);
    if (refined) return refined;
  }

  const daysPerWeek = clampInt(profile.daysPerWeek, 1, 7, 3);
  const sessionMin = clampInt(profile.sessionMin, 10, 240, 60);
  const goal = profile.goal || 'general';
  const exp = profile.experience || 'regular';
  const preset = goalPreset(goal, exp);
  const likeTerms = [...wordsFrom(profile.likes), ...wordsFrom(extraText)];

  const maxEx = sessionMin <= 30 ? 3 : sessionMin <= 45 ? 4 : sessionMin <= 65 ? 5 : 6;
  const defs = routineDefsForDays(daysPerWeek, goal, exp);
  const globallyUsed = new Set();

  const routines = defs.map((def, idx) => {
    const slots = (SLOTS_BY_TEMPLATE[def.key] || SLOTS_BY_TEMPLATE.fullA).slice(0, maxEx);
    const inRoutine = new Set();
    const ex = [];

    for (let si = 0; si < slots.length; si++) {
      const slot = slots[si];
      // Prefer exercises not yet used globally across routines to create variety, then allow reuse across different days
      let picked = pickFromPool(pool, slot, new Set([...inRoutine, ...globallyUsed]), likeTerms)
        || pickFromPool(pool, slot, inRoutine, likeTerms)
        || pool.find(e => !inRoutine.has(e.id));
      if (!picked) break;
      inRoutine.add(picked.id);
      if (idx < 2) globallyUsed.add(picked.id);

      const entry = buildExerciseEntry(picked, slot, si, preset, workingCaps);
      if (sessionMin <= 35 && entry.sets > 2) entry.sets = 2;
      const subs = backupsFor(pool, picked, inRoutine);
      if (subs.length) entry.subs = subs;
      ex.push(entry);
    }

    // Guarantee at least 1 exercise per routine
    if (!ex.length && pool.length) {
      const first = pool[0];
      ex.push(buildExerciseEntry(first, { why: 'Core movement from your available equipment.' }, 0, preset, workingCaps));
    }

    return {
      id: def.id,
      name: def.name,
      emoji: def.emoji,
      prog: preset.prog,
      why: def.why,
      ex
    };
  });

  const { week } = buildWeekMap(daysPerWeek, profile.preferredDays, routines);
  const eqSummary = profile.equipment?.length ? profile.equipment.slice(0, 4).join(', ') : 'your available equipment';
  const goalLabel = {
    strength: 'strength',
    muscle: 'hypertrophy',
    fatloss: 'fat loss & muscle retention',
    endurance: 'muscular endurance',
    general: 'balanced fitness'
  }[goal] || 'general training';

  return {
    coach_contract: 1,
    opengym_plan: 1,
    name: `${daysPerWeek}-day ${goalLabel.split(' ')[0]} plan`,
    summary: `A ${daysPerWeek}-day ${goalLabel} plan built for ~${sessionMin}-minute sessions using ${eqSummary}. Compound movements come first while you are fresh, followed by balanced accessories.`,
    basedOn: P.history?.sessions
      ? `Built from your ${P.history.sessions} logged session(s) and profile answers.`
      : 'Built from your intake profile with conservative starting prescriptions.',
    week,
    routines,
    customEx: []
  };
}

function handleReview(P) {
  const plan = P.plan || { routines: [], week: {} };
  const routines = Array.isArray(plan.routines) ? plan.routines : [];
  const workouts = Array.isArray(P.window?.workouts) ? P.window.workouts : [];
  const agg = P.aggregates || {};
  const note = String(P.userNote || '').trim();
  const noteLower = lower(note);
  const pool = buildPool(P);

  if (!routines.length) {
    return {
      coach_contract: 1,
      nochange: true,
      reading: 'You do not have any routines in your plan yet. Create or import a plan first, log a few workouts, and then ask for a review.'
    };
  }

  const changes = [];
  const notes = [];
  const touchedEx = new Set(); // `${rid}:${exId}`
  const addedInRoutine = new Map(); // rid -> Set(exId)
  const declinedTypes = new Set((P.previouslyDeclined || []).map(d => d.type).filter(Boolean));

  const canAddTo = (rid, exId) => {
    const r = routines.find(x => x.id === rid);
    if (!r) return false;
    if ((r.ex || []).some(e => e.id === exId)) return false;
    if (addedInRoutine.get(rid)?.has(exId)) return false;
    return (r.ex || []).length + (addedInRoutine.get(rid)?.size || 0) < 20;
  };
  const markAdded = (rid, exId) => {
    if (!addedInRoutine.has(rid)) addedInRoutine.set(rid, new Set());
    addedInRoutine.get(rid).add(exId);
  };

  // Identify routine mentioned in userNote if any
  const mentionedRoutine = note
    ? routines.find(r => r.name && noteLower.includes(lower(r.name)))
    : null;
  const primaryRoutine = mentionedRoutine || routines[0];

  // 1. Explicit userNote handling
  if (note) {
    if (/\b(swap|replace|alternative|instead)\b/.test(noteLower)) {
      const targetEx = (primaryRoutine.ex || []).find(e => e.name && noteLower.includes(lower(e.name)))
        || (primaryRoutine.ex || [])[0];
      if (targetEx) {
        const bp = LIB_BY_ID.get(targetEx.id)?.bp;
        const alt = pool.find(p => p.id !== targetEx.id && canAddTo(primaryRoutine.id, p.id) && (!bp || p.bp === bp))
          || pool.find(p => p.id !== targetEx.id && canAddTo(primaryRoutine.id, p.id));
        if (alt) {
          touchedEx.add(`${primaryRoutine.id}:${targetEx.id}`);
          markAdded(primaryRoutine.id, alt.id);
          changes.push({
            id: `c${changes.length + 1}`,
            type: 'swap-exercise',
            target: { routineId: primaryRoutine.id, exId: targetEx.id },
            before: targetEx.name || targetEx.id,
            after: { id: alt.id },
            why: `Swaps ${targetEx.name || targetEx.id} for ${alt.n} as you asked in your note.`
          });
        }
      }
    } else if (/\b(remove|drop|delete)\b/.test(noteLower) && (primaryRoutine.ex || []).length >= 2) {
      const targetEx = (primaryRoutine.ex || []).find(e => e.name && noteLower.includes(lower(e.name)))
        || (primaryRoutine.ex || []).at(-1);
      if (targetEx) {
        touchedEx.add(`${primaryRoutine.id}:${targetEx.id}`);
        changes.push({
          id: `c${changes.length + 1}`,
          type: 'remove-exercise',
          target: { routineId: primaryRoutine.id, exId: targetEx.id },
          before: null,
          after: null,
          why: `Removes ${targetEx.name || targetEx.id} from ${primaryRoutine.name} as requested.`
        });
      }
    }

    // Adding a requested body part
    const addSpecs = [
      [/\b(core|abs|abdominals)\b/, 'waist', 'core'],
      [/\b(arms|biceps|triceps)\b/, 'upper arms', 'arm'],
      [/\b(glutes|legs|quads|hamstrings)\b/, 'upper legs', 'lower-body'],
      [/\b(chest|pecs)\b/, 'chest', 'chest'],
      [/\b(back|lats)\b/, 'back', 'back'],
      [/\b(shoulders|delts)\b/, 'shoulders', 'shoulder'],
      [/\b(calves)\b/, 'lower legs', 'calf']
    ];
    if (/\b(more|add|include|extra|focus)\b/.test(noteLower)) {
      for (const [re, bp, label] of addSpecs) {
        if (!re.test(noteLower)) continue;
        const cand = pool.find(p => p.bp === bp && canAddTo(primaryRoutine.id, p.id));
        if (cand) {
          markAdded(primaryRoutine.id, cand.id);
          changes.push({
            id: `c${changes.length + 1}`,
            type: 'add-exercise',
            target: { routineId: primaryRoutine.id },
            before: null,
            after: { id: cand.id, sets: 3, mode: 'reps', reps: 12, prog: 'double' },
            why: `Adds ${cand.n} to ${primaryRoutine.name} for extra ${label} volume as requested.`
          });
          break;
        }
      }
    }

    if (/\b(shorter|fewer sets|less volume|cut sets|deload|tired)\b/.test(noteLower)) {
      const targetEx = [...(primaryRoutine.ex || [])].reverse().find(e => (e.sets || 3) > 1 && !touchedEx.has(`${primaryRoutine.id}:${e.id}`));
      if (targetEx) {
        const cur = targetEx.sets || 3;
        touchedEx.add(`${primaryRoutine.id}:${targetEx.id}`);
        changes.push({
          id: `c${changes.length + 1}`,
          type: 'sets',
          target: { routineId: primaryRoutine.id, exId: targetEx.id },
          before: cur,
          after: cur - 1,
          why: `Reduces ${targetEx.name || targetEx.id} by one set to trim session length and fatigue as requested.`
        });
      }
    } else if (/\b(improve|optimise|optimize|review|upgrade)\b/.test(noteLower) && !changes.length) {
      // e.g. "Focus only on my routine X. Improve it..."
      const exList = primaryRoutine.ex || [];
      const lowSetEx = exList.find(e => (e.sets || 3) < 3);
      if (lowSetEx) {
        touchedEx.add(`${primaryRoutine.id}:${lowSetEx.id}`);
        changes.push({
          id: `c${changes.length + 1}`,
          type: 'sets',
          target: { routineId: primaryRoutine.id, exId: lowSetEx.id },
          before: lowSetEx.sets || 2,
          after: (lowSetEx.sets || 2) + 1,
          why: `Brings ${lowSetEx.name || lowSetEx.id} up to ${(lowSetEx.sets || 2) + 1} working sets for a fuller stimulus in ${primaryRoutine.name}.`
        });
      } else if (exList.length < 5) {
        const haveBps = new Set(exList.map(e => LIB_BY_ID.get(e.id)?.bp).filter(Boolean));
        const missingBp = ['back', 'chest', 'upper legs', 'shoulders', 'waist'].find(bp => !haveBps.has(bp));
        const cand = (missingBp && pool.find(p => p.bp === missingBp && canAddTo(primaryRoutine.id, p.id)))
          || pool.find(p => canAddTo(primaryRoutine.id, p.id));
        if (cand) {
          markAdded(primaryRoutine.id, cand.id);
          changes.push({
            id: `c${changes.length + 1}`,
            type: 'add-exercise',
            target: { routineId: primaryRoutine.id },
            before: null,
            after: { id: cand.id, sets: 3, mode: 'reps', reps: 10, prog: 'double' },
            why: `Adds ${cand.n} to round out movement balance in ${primaryRoutine.name}.`
          });
        }
      } else if (exList[0]) {
        const ex = exList[0];
        if (ex.prog !== 'double' && (ex.mode || 'reps') === 'reps') {
          touchedEx.add(`${primaryRoutine.id}:${ex.id}`);
          changes.push({
            id: `c${changes.length + 1}`,
            type: 'exercise-prog',
            target: { routineId: primaryRoutine.id, exId: ex.id },
            before: ex.prog || null,
            after: 'double',
            why: `Sets ${ex.name || ex.id} to add reps up to its ceiling before raising weight, making progress steadier.`
          });
        }
      }
    }
  }

  // 2. Evidence-driven review when workouts exist
  if (workouts.length > 0) {
    // Handle stalled exercises (stalls >= 2)
    const stalled = (agg.exercises || []).filter(e => e.stalls >= 2);
    for (const st of stalled) {
      if (changes.length >= 4) break;
      const r = routines.find(rt => (rt.ex || []).some(e => e.id === st.id));
      if (!r) continue;
      const planned = r.ex.find(e => e.id === st.id);
      if (!planned || touchedEx.has(`${r.id}:${planned.id}`)) continue;

      const bp = LIB_BY_ID.get(planned.id)?.bp;
      const alt = !declinedTypes.has('swap-exercise')
        ? (pool.find(p => p.id !== planned.id && canAddTo(r.id, p.id) && (!bp || p.bp === bp))
          || pool.find(p => p.id !== planned.id && canAddTo(r.id, p.id)))
        : null;

      if (alt) {
        touchedEx.add(`${r.id}:${planned.id}`);
        markAdded(r.id, alt.id);
        changes.push({
          id: `c${changes.length + 1}`,
          type: 'swap-exercise',
          target: { routineId: r.id, exId: planned.id },
          before: planned.name || planned.id,
          after: { id: alt.id },
          why: `${planned.name || st.name || planned.id} has stalled ${st.stalls} sessions in a row; swapping to ${alt.n} provides a fresh stimulus.`
        });
      } else if ((planned.sets || 3) >= 3) {
        const cur = planned.sets || 3;
        touchedEx.add(`${r.id}:${planned.id}`);
        changes.push({
          id: `c${changes.length + 1}`,
          type: 'sets',
          target: { routineId: r.id, exId: planned.id },
          before: cur,
          after: cur - 1,
          why: `${planned.name || st.name || planned.id} has stalled ${st.stalls} sessions running; dropping one set helps manage recovery.`
        });
      }
    }

    // Session duration check
    const targetMin = P.coachProfile?.sessionMin;
    if (changes.length < 4 && targetMin && agg.sessionMinutes?.median && agg.sessionMinutes.median > targetMin + 15) {
      const candidateRoutine = routines.find(r => (r.ex || []).length >= 3);
      const acc = candidateRoutine && [...candidateRoutine.ex].reverse().find(e => (e.sets || 3) >= 3 && !touchedEx.has(`${candidateRoutine.id}:${e.id}`));
      if (acc) {
        touchedEx.add(`${candidateRoutine.id}:${acc.id}`);
        changes.push({
          id: `c${changes.length + 1}`,
          type: 'sets',
          target: { routineId: candidateRoutine.id, exId: acc.id },
          before: acc.sets,
          after: acc.sets - 1,
          why: `Median session length (${agg.sessionMinutes.median} min) is running above your ${targetMin}-min target; trimming one accessory set saves time.`
        });
      }
    }

    // Progressing exercises hitting targets cleanly across >= 2 recent sessions
    if (changes.length < 3 && workouts.length >= 2) {
      const hitCounts = new Map();
      for (const w of workouts) {
        for (const en of w.entries || []) {
          if (en.compact) {
            const [d, t] = String(en.done || '0/0').split('/').map(Number);
            if (t > 0 && d >= t) hitCounts.set(en.id, (hitCounts.get(en.id) || 0) + 1);
          } else {
            const work = (en.sets || []).filter(s => !s.warmup);
            const done = work.filter(s => s.done);
            const targetReps = en.target?.reps || 0;
            if (work.length > 0 && done.length >= work.length && (!targetReps || done.every(s => (s.r || 0) >= targetReps))) {
              hitCounts.set(en.id, (hitCounts.get(en.id) || 0) + 1);
            }
          }
        }
      }
      for (const r of routines) {
        if (changes.length >= 3) break;
        for (const ex of r.ex || []) {
          if (changes.length >= 3) break;
          if (touchedEx.has(`${r.id}:${ex.id}`)) continue;
          const hits = hitCounts.get(ex.id) || 0;
          if (hits >= 2 && (ex.sets || 3) < 4) {
            const cur = ex.sets || 3;
            touchedEx.add(`${r.id}:${ex.id}`);
            changes.push({
              id: `c${changes.length + 1}`,
              type: 'sets',
              target: { routineId: r.id, exId: ex.id },
              before: cur,
              after: cur + 1,
              why: `You hit every target set on ${ex.name || ex.id} in ${hits} recent sessions, so adding one working set is a clean next step.`
            });
          }
        }
      }
    }
  }

  // Body-weight note when goal and series exist
  const bwSeries = P.bodyweight?.series || [];
  if (bwSeries.length >= 2 && P.bodyweight?.goal != null) {
    const first = bwSeries[0].w;
    const latest = bwSeries[bwSeries.length - 1].w;
    const delta = Math.round((latest - first) * 10) / 10;
    const unit = P.meta?.unit || 'kg';
    if (Math.abs(delta) < 0.3) {
      notes.push(`Body weight has held steady around ${latest} ${unit} (goal: ${P.bodyweight.goal} ${unit}). Adjust daily intake slightly if you want the scale moving.`);
    } else {
      notes.push(`Body weight moved ${delta > 0 ? '+' : ''}${delta} ${unit} over the review window (currently ${latest} ${unit}, goal ${P.bodyweight.goal} ${unit}).`);
    }
  }

  if (!changes.length) {
    if (!workouts.length) {
      return {
        coach_contract: 1,
        nochange: true,
        reading: 'No logged workouts in this review window yet. Train your current plan for a few sessions first so the Coach can evaluate progression, stalls, and volume.'
      };
    }
    return {
      coach_contract: 1,
      nochange: true,
      reading: `Reviewed ${workouts.length} recent session(s): your current volume, recovery, and progression look well matched to your plan right now. Keep logging sets and check back after a few more workouts.`
    };
  }

  return {
    coach_contract: 1,
    summary: `Found ${changes.length} targeted adjustment${changes.length === 1 ? '' : 's'} based on ${workouts.length ? `your last ${workouts.length} session(s)` : 'your request'}.`,
    evidence: {
      from: P.window?.from || null,
      to: P.window?.to || null,
      sessions: workouts.length
    },
    changes: changes.slice(0, 6),
    notes: notes.slice(0, 4)
  };
}

function handleDebrief(P) {
  const s = P.session;
  if (!s) {
    return {
      coach_contract: 1,
      summary: 'No workout session was found to debrief.',
      score: 5,
      highlights: [],
      watch: ['No logged workout data was available for this debrief.'],
      nextTime: ['Log your working sets and weights in a workout to get a full session breakdown.']
    };
  }

  const unit = P.meta?.unit || 'kg';
  const entries = Array.isArray(s.entries) ? s.entries : [];
  let doneSets = 0;
  let plannedSets = 0;
  let totalVol = 0;
  let rirSum = 0;
  let rirCount = 0;

  for (const en of entries) {
    const work = (en.sets || []).filter(x => !x.warmup);
    plannedSets += work.length;
    for (const x of work) {
      if (!x.done) continue;
      doneSets++;
      totalVol += (Number(x.w) || 0) * (Number(x.r) || 0);
      if (x.rir != null && Number.isFinite(Number(x.rir))) {
        rirSum += Number(x.rir);
        rirCount++;
      }
    }
  }
  totalVol = Math.round(totalVol);
  const prs = Number(s.prs) || 0;
  const minutes = s.minutes;
  const ratio = plannedSets > 0 ? doneSets / plannedSets : (doneSets > 0 ? 1 : 0);

  let score = 7;
  if (doneSets === 0) score = 4;
  else if (ratio >= 0.99) score = prs > 0 ? 9 : 8;
  else if (ratio >= 0.75) score = 7;
  else score = 6;

  // Compare with previous session of same routine if present
  const prevList = Array.isArray(P.previous) ? P.previous : [];
  const prev = prevList.length ? prevList[prevList.length - 1] : null;
  let prevVol = 0;
  if (prev) {
    for (const en of prev.entries || []) {
      for (const x of en.sets || []) {
        if (x.done && !x.warmup) prevVol += (Number(x.w) || 0) * (Number(x.r) || 0);
      }
    }
    prevVol = Math.round(prevVol);
    if (prevVol > 0 && totalVol > prevVol && ratio >= 0.95) score = Math.min(10, score + 1);
  }

  const highlights = [];
  highlights.push(
    plannedSets > 0
      ? `Completed ${doneSets} of ${plannedSets} planned working sets across ${entries.length} exercise(s).`
      : `Completed ${doneSets} working set(s).`
  );
  if (totalVol > 0) {
    const cmp = prevVol > 0 ? ` (${totalVol >= prevVol ? '+' : ''}${totalVol - prevVol} ${unit} vs last time)` : '';
    highlights.push(`Moved ${totalVol} ${unit} of total working volume${cmp}.`);
  }
  if (prs > 0) highlights.push(`Set ${prs} new personal record(s) in this session.`);
  if (minutes != null) highlights.push(`Finished in ${minutes} minutes.`);

  const watch = [];
  const stalled = (P.aggregates?.exercises || []).filter(e => e.stalls >= 2);
  for (const st of stalled.slice(0, 2)) {
    watch.push(`${st.name || 'One movement'} has stalled ${st.stalls} sessions in a row; consider a small rep reset or variation swap.`);
  }
  if (minutes != null && minutes > 80) {
    watch.push(`Session lasted ${minutes} minutes; watch rest timers so sessions do not drift too long.`);
  } else if (rirCount > 0 && rirSum / rirCount < 0.8) {
    watch.push('Most sets were pushed close to failure (low RIR); prioritize sleep and recovery before the next heavy day.');
  } else if (!prev) {
    watch.push('First logged session for this routine in the window, establishing your baseline numbers.');
  }

  const nextTime = [];
  if (ratio >= 0.99) {
    nextTime.push('All planned sets landed cleanly; add a small weight step or 1 rep on your lead compound lift next session.');
  } else {
    nextTime.push('Keep the same working weights next time and aim to complete every planned set cleanly.');
  }
  if (rirCount === 0) {
    nextTime.push('Log RIR/RPE on your top sets so future reviews can gauge fatigue more accurately.');
  } else {
    nextTime.push('Keep 1-2 reps in reserve on early sets to preserve bar speed for later work.');
  }

  const summary = `${s.name || 'Session'} on ${s.d || 'today'}: ${doneSets}${plannedSets ? '/' + plannedSets : ''} working sets completed${totalVol ? ` for ${totalVol} ${unit}` : ''}${minutes != null ? ` in ${minutes} minutes` : ''}. ${ratio >= 0.95 ? 'Solid execution from start to finish.' : 'Good effort getting the key work in despite a few missed sets.'}`;

  return {
    coach_contract: 1,
    summary,
    score,
    highlights: highlights.slice(0, 4),
    watch: watch.slice(0, 4),
    nextTime: nextTime.slice(0, 4)
  };
}

function handleAsk(P) {
  const q = String(P.question || '').trim();
  const ql = lower(q);
  const unit = P.meta?.unit || 'kg';
  const routines = P.plan?.routines || [];
  const workouts = P.window?.workouts || [];
  const goal = P.coachProfile?.goal || 'general';
  const lib = Array.isArray(P.library) ? P.library : [];
  const routineHits = Array.isArray(P.routineLibrary) ? P.routineLibrary : [];

  // 1. Pain / injury safety check first
  if (/\b(pain|hurt|hurts|injury|injured|pinch|pinches|sharp|ache|twinge)\b/.test(ql)) {
    return {
      coach_contract: 1,
      answer: 'Do not push through sharp or joint pain. Drop the load or swap to a pain-free range of motion or alternative movement today, and if the discomfort persists or feels acute, have a qualified healthcare or physiotherapy professional evaluate it before loading it again.'
    };
  }

  // 2. Body weight questions
  if (/\b(weight|weigh|scale|kg|lbs?|pound|gain|lose|bulk|cut)\b/.test(ql) && !/\b(barbell|dumbbell|lift|bench|squat|deadlift|rest)\b/.test(ql)) {
    const series = P.bodyweight?.series || [];
    const goalW = P.bodyweight?.goal;
    if (!series.length) {
      return {
        coach_contract: 1,
        answer: `You have no weigh-ins recorded in the last four weeks${goalW != null ? ` (your goal weight is ${goalW} ${unit})` : ''}. Logging a morning weigh-in 2-3 times per week gives a reliable trend alongside your training.`
      };
    }
    const latest = series[series.length - 1];
    const first = series[0];
    const diff = Math.round((latest.w - first.w) * 10) / 10;
    return {
      coach_contract: 1,
      answer: `Your latest weigh-in on ${latest.d} is ${latest.w} ${unit}${series.length > 1 ? ` (${diff >= 0 ? '+' : ''}${diff} ${unit} over the last ${series.length} weigh-ins)` : ''}${goalW != null ? `, toward your goal of ${goalW} ${unit}` : ''}. Track weekly averages rather than single-day fluctuations.`
    };
  }

  // 3. Running workout ("today" / "this exercise" / "these sets")
  if (P.today && /\b(today|this session|this workout|current|right now|next set|these sets|tired|short on time)\b/.test(ql)) {
    const entries = P.today.entries || [];
    const totalDone = entries.reduce((n, en) => n + (en.sets || []).filter(s => s.done && !s.warmup).length, 0);
    const totalLeft = entries.reduce((n, en) => n + (en.sets || []).filter(s => !s.done && !s.warmup).length, 0);
    const firstOpen = entries.find(en => (en.sets || []).some(s => !s.done && !s.warmup));
    return {
      coach_contract: 1,
      answer: `In today's ${P.today.name || 'workout'} you have completed ${totalDone} working set(s) with ${totalLeft} remaining${firstOpen ? ` (up next: ${firstOpen.name || 'your next lift'})` : ''}. If energy or time is tight, prioritize finishing the remaining compound sets cleanly and trim 1 set from accessories.`
    };
  }

  // 4. Rest intervals
  if (/\b(rest|recover|between sets|timer|how long)\b/.test(ql)) {
    const rec = goal === 'strength'
      ? '2 to 3 minutes between heavy compound sets, and 60 to 90 seconds on accessories'
      : goal === 'endurance'
        ? '45 to 75 seconds to keep cardiovascular and metabolic demand high'
        : '90 to 120 seconds for main compound lifts, and 60 to 90 seconds for isolation accessories';
    return {
      coach_contract: 1,
      answer: `For your ${goal} focus, aim for ${rec}. Rest long enough that your breathing settles and your target reps are limited by the target muscle rather than wind.`
    };
  }

  // 5. Routine / program suggestions with routineLibrary hits
  if (routineHits.length && /\b(routine|program|programme|plan|split|template|bodyweight|home|import)\b/.test(ql)) {
    const hit = routineHits[0];
    return {
      coach_contract: 1,
      answer: `A solid match from the library is "${hit.title}" (${hit.days} day(s)/week${hit.goal ? `, ${hit.goal} focus` : ''}). You can import it below to review its sessions before adding it to your plan.`,
      actions: [{ type: 'import', libraryId: hit.id }]
    };
  }

  // 6. Exercise alternatives / technique questions
  if (/\b(swap|alternative|instead|replace|how do i|how to|form|technique)\b/.test(ql)) {
    const qWords = wordsFrom(q);
    const matched = lib.find(e => qWords.some(w => w.length >= 4 && lower(e.n).includes(w)));
    if (matched) {
      const alts = lib.filter(e => e.id !== matched.id && e.bp === matched.bp).slice(0, 3).map(e => e.n);
      if (/\b(how do i|how to|form|technique)\b/.test(ql)) {
        return {
          coach_contract: 1,
          answer: `For ${matched.n}, set up a stable base, brace your core before starting each rep, control the lowering phase for about 2 seconds, and move through a smooth, pain-free range of motion.`,
          actions: [{ type: 'show', exId: matched.id }]
        };
      }
      return {
        coach_contract: 1,
        answer: alts.length
          ? `Good alternatives to ${matched.n} (${matched.bp}) from your available equipment include ${alts.join(', ')}. Keep a similar rep target and start conservatively on the first session.`
          : `Pick another ${matched.bp} movement from your equipment profile with a similar movement pattern, and match your current set and rep target.`
      };
    }
  }

  // 7. Progress / stalls / split / frequency / adherence
  if (/\b(progress|stall|plateau|overload|split|days|frequency|volume|sets)\b/.test(ql)) {
    const stalled = (P.aggregates?.exercises || []).filter(e => e.stalls >= 2);
    const stallText = stalled.length
      ? ` Right now ${stalled.map(s => s.name).filter(Boolean).slice(0, 2).join(' and ')} show repeated stalls — swapping the variation or dropping a set can help break through.`
      : '';
    return {
      coach_contract: 1,
      answer: `You currently have ${routines.length} routine(s) and ${workouts.length} recent session(s) in your log. Progress comes from hitting all planned reps with solid form before adding the smallest weight step (${unit}), or adding 1 rep per week within a rep range.${stallText}`
    };
  }

  // 8. General coaching answer grounded in their actual data
  const routineNames = routines.map(r => r.name).filter(Boolean).slice(0, 3).join(', ');
  const parts = [];
  if (routines.length) {
    parts.push(`Based on your current plan (${routineNames}) and ${workouts.length} recent session(s): stay consistent on your main compound lifts first and keep 1-2 reps in reserve on most working sets.`);
  } else {
    parts.push('Start by setting up a 2-4 day routine built around squat, hinge, push, pull, and core patterns so you can track progression session to session.');
  }
  if (q) {
    parts.push(`Regarding "${q.slice(0, 80)}": focus on repeatable technique, gradual progression in reps or load (${unit}), and adequate recovery between sessions.`);
  }
  return {
    coach_contract: 1,
    answer: parts.join(' ')
  };
}

function handleAdapt(P) {
  const today = P.today;
  const focus = P.focus || {};
  const entries = Array.isArray(today?.entries) ? today.entries : [];
  const idx = Number.isInteger(focus.entry) ? focus.entry : -1;
  const en = idx >= 0 ? entries[idx] : null;

  if (!en) {
    return { coach_contract: 1, nochange: true, reading: 'No active exercise was selected to adapt.' };
  }

  const openSets = (en.sets || []).filter(s => !s.warmup && !s.done);
  const doneSets = (en.sets || []).filter(s => !s.warmup && s.done);
  if (!openSets.length) {
    return { coach_contract: 1, nochange: true, reading: `All working sets for ${en.name || 'this exercise'} are already logged.` };
  }

  const reason = focus.reason || 'other';
  const noteLower = lower(P.userNote);
  const inSession = new Set(entries.map(e => e.id));
  const focusCat = LIB_BY_ID.get(en.id);
  const pool = buildPool(P);
  const swapTo = pool.find(e => !inSession.has(e.id) && focusCat && e.tg && e.tg === focusCat.tg)
    || pool.find(e => !inSession.has(e.id) && focusCat && e.bp === focusCat.bp)
    || pool.find(e => !inSession.has(e.id));

  const hasWeight = openSets.some(s => (Number(s.w) || 0) > 0);
  const isReps = (en.sets || []).some(s => s.r != null);
  const curReps = openSets.find(s => s.r > 0)?.r || en.target?.reps || 10;
  const changes = [];

  if (reason === 'pain') {
    if (swapTo) {
      changes.push({
        type: 'swap', entry: idx, exId: en.id, to: swapTo.id,
        why: `Swaps to ${swapTo.n} to spare the painful movement pattern while still training the muscle safely. Stop if any pain persists and get it checked.`
      });
    } else if (hasWeight) {
      changes.push({
        type: 'weight', entry: idx, exId: en.id, pct: -25,
        why: 'Reduces load by 25% for the remaining sets so you can test a pain-free range. If it still hurts, stop and get it looked at.'
      });
    } else {
      changes.push({
        type: 'skip', entry: idx, exId: en.id,
        why: 'Skips the remaining sets today rather than pushing through pain. If discomfort continues, consult a professional.'
      });
    }
  } else if (reason === 'busy') {
    if (!doneSets.length && entries.length > 1) {
      changes.push({
        type: 'move', entry: idx, exId: en.id, place: 'last',
        why: 'Moves this exercise to the end of the session so you can keep moving without waiting on equipment.'
      });
    } else if (swapTo) {
      changes.push({
        type: 'swap', entry: idx, exId: en.id, to: swapTo.id,
        why: `Swaps to ${swapTo.n} so you can finish the remaining sets right away on open equipment.`
      });
    } else {
      changes.push({
        type: 'rest', entry: idx, exId: en.id, rest: 90,
        why: 'Sets a crisp 90-second rest timer to keep the rest of the session moving.'
      });
    }
  } else if (reason === 'short') {
    if (openSets.length > 1) {
      changes.push({
        type: 'sets', entry: idx, exId: en.id, sets: Math.max(1, openSets.length - 1),
        why: 'Trims one remaining set to save time while still getting quality stimulus.'
      });
    } else {
      changes.push({
        type: 'rest', entry: idx, exId: en.id, rest: 45,
        why: 'Shortens rest to 45 seconds so you finish today on time.'
      });
    }
  } else if (reason === 'great') {
    if (hasWeight) {
      changes.push({
        type: 'weight', entry: idx, exId: en.id, pct: 5,
        why: 'You are feeling strong today, so a modest +5% bump challenges your open sets without overreaching.'
      });
    } else if (isReps) {
      changes.push({
        type: 'reps', entry: idx, exId: en.id, reps: Math.min(50, curReps + 2),
        why: 'Adds 2 reps per remaining set to capitalize on how strong you feel today.'
      });
    } else {
      changes.push({
        type: 'sets', entry: idx, exId: en.id, sets: Math.min(10, openSets.length + 1),
        why: 'Adds one extra set while energy and form are high.'
      });
    }
  } else if (reason === 'tired') {
    if (openSets.length > 1) {
      changes.push({
        type: 'sets', entry: idx, exId: en.id, sets: Math.max(1, openSets.length - 1),
        why: 'Trims one remaining set so you keep technique sharp and leave the gym feeling better.'
      });
    } else if (hasWeight) {
      changes.push({
        type: 'weight', entry: idx, exId: en.id, pct: -15,
        why: 'Lowers load by 15% for the remaining work so you complete the session cleanly.'
      });
    } else {
      changes.push({
        type: 'rest', entry: idx, exId: en.id, rest: 120,
        why: 'Extends rest to 2 minutes so you can recover properly between sets.'
      });
    }
  } else {
    // 'other' — inspect userNote
    if (/\b(swap|replace|busy|taken)\b/.test(noteLower) && swapTo) {
      changes.push({
        type: 'swap', entry: idx, exId: en.id, to: swapTo.id,
        why: `Swaps to ${swapTo.n} based on your note.`
      });
    } else if (/\b(heavy|hard|tired|less|cut|lighter)\b/.test(noteLower) && hasWeight) {
      changes.push({
        type: 'weight', entry: idx, exId: en.id, pct: -10,
        why: 'Reduces load by 10% for the remaining sets based on your note.'
      });
    } else if (openSets.length > 1) {
      changes.push({
        type: 'sets', entry: idx, exId: en.id, sets: Math.max(1, openSets.length - 1),
        why: 'Adjusts remaining volume by one set to match how today is going.'
      });
    } else {
      changes.push({
        type: 'rest', entry: idx, exId: en.id, rest: 90,
        why: 'Sets a steady 90-second rest interval for your remaining work.'
      });
    }
  }

  return {
    coach_contract: 1,
    summary: `Adjusted ${en.name || en.id} for today (${reason}) with ${changes.length} focused change.`,
    changes
  };
}

/**
 * Run the built-in Coach engine against either a prompt string or a payload object.
 */
export function runBuiltin(payloadOrPrompt) {
  if (typeof payloadOrPrompt === 'string') {
    const extracted = extractPayload(payloadOrPrompt);
    if (!extracted) return { coach_contract: 1, ok: true };
    return runBuiltin(extracted);
  }
  const P = payloadOrPrompt && typeof payloadOrPrompt === 'object' ? payloadOrPrompt : {};
  const task = P.task || 'create';
  if (task === 'review') return handleReview(P);
  if (task === 'debrief') return handleDebrief(P);
  if (task === 'ask') return handleAsk(P);
  if (task === 'adapt') return handleAdapt(P);
  return handleCreate(P);
}
