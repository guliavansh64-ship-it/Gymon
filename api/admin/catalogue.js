/* Admin Exercise Catalogue & Workout / Training Plans CMS store (Modules 9 & 10).
 *
 * Bundled exercises under `catalogue/exercises/*.json` stay strictly read-only and keep their
 * Gym visual attribution (`catalogue/media/NOTICE.md`). Admin overrides, custom `ADM_...`
 * exercises, categories, workouts, and programs persist atomically in DATA_DIR/catalogue-admin.json.
 * User training files (`state-*.json`) are never read or touched here. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWrite } from '../durable.js';

const DEFAULT_CATALOGUE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../catalogue');

export const MEDIA_ATTRIBUTION = Object.freeze({
  provider: 'Gym visual',
  copyright: '© Aliaksandr Makatserchyk, Gym visual, gymvisual.com',
  licenseScope: 'Licensed strictly for use within the openGym / GymOn application; not covered by AGPL. Do not copy, hotlink, redistribute, or feed to AI systems.',
  noticePath: 'catalogue/media/NOTICE.md',
});

export const DIFFICULTY_LEVELS = Object.freeze([
  { id: 'beginner', name: 'Beginner', order: 1 },
  { id: 'intermediate', name: 'Intermediate', order: 2 },
  { id: 'advanced', name: 'Advanced', order: 3 },
]);

const VALID_DIFFICULTIES = new Set(DIFFICULTY_LEVELS.map(d => d.id));

export const DEFAULT_GOALS = Object.freeze([
  { id: 'strength', name: 'Strength', description: 'Maximal force and compound lift progression.', enabled: true },
  { id: 'hypertrophy', name: 'Muscle Growth', description: 'Structured hypertrophy and balanced volume.', enabled: true },
  { id: 'fat-loss', name: 'Fat Loss & Conditioning', description: 'Metabolic conditioning and calorie output.', enabled: true },
  { id: 'endurance', name: 'Endurance', description: 'Muscular stamina and aerobic capacity.', enabled: true },
  { id: 'mobility', name: 'Mobility & Recovery', description: 'Range of motion, posture, and active recovery.', enabled: true },
  { id: 'athletic', name: 'Athletic Performance', description: 'Power, speed, and functional movement.', enabled: true },
]);

// Cache read-only bundled exercises per resolved catalogueDir so multi-thousand file scans happen once lazily.
const BUNDLED_INDEX_CACHE = new Map();

function problem(code, message, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

const isRecord = v => !!v && typeof v === 'object' && !Array.isArray(v);
const cleanText = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const slugify = (v, max = 60) => cleanText(v, max).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max);
const titleCase = v => cleanText(v, 100).split(/\s+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

function actorName(admin) {
  if (typeof admin === 'string') return cleanText(admin, 80) || 'admin';
  if (isRecord(admin)) return cleanText(admin.username || admin.id || 'admin', 80) || 'admin';
  return 'admin';
}

function cleanStringArray(value, maxItems = 30, maxLen = 400) {
  if (typeof value === 'string') {
    return value.split(/\r?\n/).map(s => cleanText(s, maxLen)).filter(Boolean).slice(0, maxItems);
  }
  if (!Array.isArray(value)) return [];
  return value.map(s => cleanText(s, maxLen)).filter(Boolean).slice(0, maxItems);
}

function validateDifficulty(value, fallback = 'intermediate') {
  if (value === undefined || value === null || value === '') return fallback;
  const norm = cleanText(value, 30).toLowerCase();
  if (!VALID_DIFFICULTIES.has(norm)) {
    throw problem('invalid-difficulty', 'difficulty must be beginner, intermediate, or advanced', 400);
  }
  return norm;
}

function validateMediaUrl(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const raw = String(value).trim().slice(0, 500);
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw problem('invalid-media-url', 'media URL contains control characters', 400);
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.toString();
  } catch { /* fall through */ }
  throw problem('invalid-media-url', 'media URL must be a relative /path or http(s) URL', 400);
}

function validateTranslations(input, existing = {}) {
  if (input === undefined) return existing;
  if (!isRecord(input)) throw problem('invalid-translations', 'translations must be an object keyed by language code', 400);
  const next = isRecord(existing) ? structuredClone(existing) : {};
  for (const [rawLang, entry] of Object.entries(input)) {
    const lang = cleanText(rawLang, 16);
    if (!/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$/.test(lang)) {
      throw problem('invalid-language', `invalid language code: ${lang}`, 400);
    }
    if (entry === null) {
      delete next[lang];
      continue;
    }
    if (!isRecord(entry)) throw problem('invalid-translations', `translation for ${lang} must be an object`, 400);
    const prev = isRecord(next[lang]) ? next[lang] : {};
    const name = entry.name !== undefined ? cleanText(entry.name, 160) : (prev.name || '');
    const description = entry.description !== undefined ? cleanText(entry.description, 2000) : (prev.description || '');
    const instructions = entry.instructions !== undefined ? cleanStringArray(entry.instructions, 20, 400) : prev.instructions;
    next[lang] = {
      name,
      description,
      ...(Array.isArray(instructions) && instructions.length ? { instructions } : {}),
    };
  }
  return next;
}

function buildBundledSummary(raw, parent = null) {
  const src = raw.variantOf && parent ? parent : raw;
  const id = String(raw.id);
  return {
    id,
    name: cleanText(src.name, 160),
    bodyPart: cleanText(src.bodyPart, 60),
    target: cleanText(src.target, 60),
    secondaryMuscles: Array.isArray(src.secondaryMuscles) ? src.secondaryMuscles.map(m => cleanText(m, 60)).filter(Boolean) : [],
    equipment: cleanText(src.equipment, 60),
    category: cleanText(src.category, 60),
    difficulty: VALID_DIFFICULTIES.has(String(src.difficulty || '').toLowerCase()) ? String(src.difficulty).toLowerCase() : 'intermediate',
    description: cleanText(src.description, 2000),
    instructions: Array.isArray(src.instructions) ? src.instructions.map(s => cleanText(s, 500)).filter(Boolean) : [],
    variantOf: raw.variantOf ? String(raw.variantOf) : null,
    femaleVariant: raw.femaleVariant ? String(raw.femaleVariant) : null,
    maleVariant: raw.maleVariant ? String(raw.maleVariant) : null,
    mediaPath: `/exercise-media/still/${id}.webp`,
    clipPath: `/exercise-media/clip/${id}.mp4`,
    bundled: true,
    mediaAttribution: MEDIA_ATTRIBUTION,
  };
}

function loadBundledIndex(catalogueDir) {
  const resolved = path.resolve(catalogueDir || DEFAULT_CATALOGUE_DIR);
  if (BUNDLED_INDEX_CACHE.has(resolved)) return BUNDLED_INDEX_CACHE.get(resolved);

  const exDir = path.join(resolved, 'exercises');
  const rawById = new Map();
  let files = [];
  try {
    files = fs.readdirSync(exDir).filter(f => /^\d{4,5}\.json$/.test(f)).sort();
  } catch {
    files = [];
  }

  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(exDir, file), 'utf8'));
      if (isRecord(parsed) && typeof parsed.id === 'string' && parsed.id) {
        rawById.set(parsed.id, parsed);
      }
    } catch { /* ignore unreadable bundled entry */ }
  }

  const byId = new Map();
  const primary = [];
  for (const [id, raw] of rawById) {
    const parent = raw.variantOf ? rawById.get(String(raw.variantOf)) || null : null;
    const summary = buildBundledSummary(raw, parent);
    byId.set(id, summary);
    if (!summary.variantOf) primary.push(summary);
  }

  primary.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const index = { catalogueDir: resolved, byId, primary };
  BUNDLED_INDEX_CACHE.set(resolved, index);
  return index;
}

function emptyStore() {
  return {
    schemaVersion: 1,
    updatedAt: null,
    exerciseOverrides: {},
    customExercises: [],
    categories: [],
    workouts: [],
    programs: [],
    goals: structuredClone(DEFAULT_GOALS),
  };
}

function normalizeStore(raw) {
  const base = emptyStore();
  if (!isRecord(raw)) return base;
  return {
    schemaVersion: Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : 1,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
    exerciseOverrides: isRecord(raw.exerciseOverrides) ? raw.exerciseOverrides : {},
    customExercises: Array.isArray(raw.customExercises) ? raw.customExercises.filter(isRecord) : [],
    categories: Array.isArray(raw.categories) ? raw.categories.filter(isRecord) : [],
    workouts: Array.isArray(raw.workouts) ? raw.workouts.filter(isRecord) : [],
    programs: Array.isArray(raw.programs) ? raw.programs.filter(isRecord) : [],
    goals: Array.isArray(raw.goals) && raw.goals.length ? raw.goals.filter(isRecord) : base.goals,
  };
}

function mergeExercise(base, override) {
  if (!isRecord(override)) {
    return {
      ...base,
      enabled: base.enabled !== false,
      translations: isRecord(base.translations) ? structuredClone(base.translations) : {},
      mediaStillUrl: base.mediaStillUrl ?? base.mediaPath ?? null,
      mediaVideoUrl: base.mediaVideoUrl ?? base.clipPath ?? null,
      updatedAt: base.updatedAt ?? null,
      updatedBy: base.updatedBy ?? null,
    };
  }
  return {
    ...base,
    enabled: override.enabled !== undefined ? override.enabled !== false : true,
    name: override.name || base.name,
    bodyPart: override.bodyPart || base.bodyPart,
    target: override.target || base.target,
    secondaryMuscles: Array.isArray(override.secondaryMuscles) ? [...override.secondaryMuscles] : [...base.secondaryMuscles],
    equipment: override.equipment || base.equipment,
    category: override.category || base.category,
    difficulty: override.difficulty || base.difficulty,
    description: override.description !== undefined ? override.description : base.description,
    instructions: Array.isArray(override.instructions) ? [...override.instructions] : [...base.instructions],
    translations: isRecord(override.translations) ? structuredClone(override.translations) : {},
    mediaStillUrl: override.mediaStillUrl !== undefined ? override.mediaStillUrl : base.mediaPath,
    mediaVideoUrl: override.mediaVideoUrl !== undefined ? override.mediaVideoUrl : base.clipPath,
    updatedAt: override.updatedAt || null,
    updatedBy: override.updatedBy || null,
  };
}

function sanitizeCustomExercise(raw) {
  return {
    id: String(raw.id),
    name: cleanText(raw.name, 160),
    bodyPart: cleanText(raw.bodyPart, 60),
    target: cleanText(raw.target, 60),
    secondaryMuscles: Array.isArray(raw.secondaryMuscles) ? raw.secondaryMuscles : [],
    equipment: cleanText(raw.equipment || 'body weight', 60),
    category: cleanText(raw.category || 'strength', 60),
    difficulty: VALID_DIFFICULTIES.has(raw.difficulty) ? raw.difficulty : 'intermediate',
    description: cleanText(raw.description, 2000),
    instructions: Array.isArray(raw.instructions) ? raw.instructions : [],
    variantOf: null,
    mediaPath: raw.mediaStillUrl || null,
    clipPath: raw.mediaVideoUrl || null,
    mediaStillUrl: raw.mediaStillUrl || null,
    mediaVideoUrl: raw.mediaVideoUrl || null,
    mediaAttribution: null,
    bundled: false,
    enabled: raw.enabled !== false,
    translations: isRecord(raw.translations) ? structuredClone(raw.translations) : {},
    createdAt: raw.createdAt || null,
    createdBy: raw.createdBy || null,
    updatedAt: raw.updatedAt || null,
    updatedBy: raw.updatedBy || null,
  };
}

function stripAuditFields(row) {
  if (!isRecord(row)) return row;
  const copy = { ...row };
  delete copy.createdBy;
  delete copy.updatedBy;
  return copy;
}

export function createAdminCatalogue({ dataDir, catalogueDir = DEFAULT_CATALOGUE_DIR, now = Date.now } = {}) {
  if (!dataDir) throw new Error('dataDir is required');
  const rootDir = path.resolve(dataDir);
  const storeFile = path.join(rootDir, 'catalogue-admin.json');
  let store = null;

  function loadStore() {
    if (store) return store;
    try {
      const parsed = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
      store = normalizeStore(parsed);
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        // Keep damaged files recoverable via backups module without crashing read-only catalogue lookups.
        store = emptyStore();
      } else {
        store = emptyStore();
      }
    }
    return store;
  }

  function persist() {
    const current = loadStore();
    current.updatedAt = now();
    fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
    atomicWrite(storeFile, JSON.stringify(current, null, 2), 0o600);
  }

  function bundledIndex() {
    return loadBundledIndex(catalogueDir);
  }

  function allMergedExercises({ includeVariants = false } = {}) {
    const idx = bundledIndex();
    const s = loadStore();
    const bundledList = includeVariants ? Array.from(idx.byId.values()) : idx.primary;
    const mergedBundled = bundledList.map(ex => mergeExercise(ex, s.exerciseOverrides[ex.id]));
    const customList = s.customExercises.map(sanitizeCustomExercise);
    return [...mergedBundled, ...customList].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  function getExercise(id) {
    const key = cleanText(id, 64);
    if (!key) return null;
    const s = loadStore();
    const custom = s.customExercises.find(ex => ex.id === key);
    if (custom) return sanitizeCustomExercise(custom);
    const bundled = bundledIndex().byId.get(key);
    if (!bundled) return null;
    return mergeExercise(bundled, s.exerciseOverrides[key]);
  }

  function listExercises({ q = '', muscle = '', bodyPart = '', target = '', equipment = '', difficulty = '', category = '', enabled = undefined, page = 1, limit = 50, includeVariants = false } = {}) {
    const needle = cleanText(q, 120).toLowerCase();
    const muscleNeedle = cleanText(muscle, 60).toLowerCase();
    const bodyPartNeedle = cleanText(bodyPart, 60).toLowerCase();
    const targetNeedle = cleanText(target, 60).toLowerCase();
    const equipNeedle = cleanText(equipment, 60).toLowerCase();
    const diffNeedle = cleanText(difficulty, 30).toLowerCase();
    const catNeedle = cleanText(category, 60).toLowerCase();
    const enabledFilter = enabled === true || enabled === 'true' ? true : (enabled === false || enabled === 'false' ? false : null);

    const filtered = allMergedExercises({ includeVariants }).filter(ex => {
      if (enabledFilter !== null && ex.enabled !== enabledFilter) return false;
      if (bodyPartNeedle && ex.bodyPart.toLowerCase() !== bodyPartNeedle) return false;
      if (targetNeedle && ex.target.toLowerCase() !== targetNeedle) return false;
      if (muscleNeedle) {
        const hit = ex.bodyPart.toLowerCase() === muscleNeedle
          || ex.target.toLowerCase() === muscleNeedle
          || ex.secondaryMuscles.some(m => m.toLowerCase() === muscleNeedle);
        if (!hit) return false;
      }
      if (equipNeedle && ex.equipment.toLowerCase() !== equipNeedle) return false;
      if (diffNeedle && ex.difficulty.toLowerCase() !== diffNeedle) return false;
      if (catNeedle && (ex.category || ex.bodyPart).toLowerCase() !== catNeedle) return false;
      if (needle) {
        const translated = Object.values(ex.translations || {}).map(t => `${t?.name || ''} ${t?.description || ''}`).join(' ');
        const hay = `${ex.id} ${ex.name} ${ex.bodyPart} ${ex.target} ${ex.equipment} ${ex.category} ${ex.secondaryMuscles.join(' ')} ${ex.description} ${translated}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });

    const parsedPage = Math.max(1, parseInt(page, 10) || 1);
    const parsedLimit = Math.max(1, Math.min(200, parseInt(limit, 10) || 50));
    const total = filtered.length;
    const pages = Math.max(1, Math.ceil(total / parsedLimit));
    const offset = (parsedPage - 1) * parsedLimit;
    return {
      items: filtered.slice(offset, offset + parsedLimit),
      total,
      page: parsedPage,
      limit: parsedLimit,
      pages,
      attribution: MEDIA_ATTRIBUTION,
    };
  }

  function createExercise(data, admin) {
    if (!isRecord(data)) throw problem('invalid-payload', 'exercise payload must be an object', 400);
    const name = cleanText(data.name, 160);
    const bodyPart = cleanText(data.bodyPart, 60);
    const target = cleanText(data.target, 60);
    if (!name) throw problem('missing-name', 'exercise name is required', 400);
    if (!bodyPart) throw problem('missing-body-part', 'exercise bodyPart is required', 400);
    if (!target) throw problem('missing-target', 'exercise target muscle is required', 400);

    const s = loadStore();
    let id;
    do {
      id = 'ADM_' + crypto.randomBytes(6).toString('hex').toUpperCase();
    } while (s.customExercises.some(ex => ex.id === id));

    const ts = now();
    const actor = actorName(admin);
    const created = {
      id,
      name,
      bodyPart,
      target,
      secondaryMuscles: cleanStringArray(data.secondaryMuscles, 20, 60),
      equipment: cleanText(data.equipment || 'body weight', 60) || 'body weight',
      category: cleanText(data.category || 'strength', 60) || 'strength',
      difficulty: validateDifficulty(data.difficulty, 'intermediate'),
      description: cleanText(data.description, 2000),
      instructions: cleanStringArray(data.instructions, 20, 500),
      mediaStillUrl: validateMediaUrl(data.mediaStillUrl) ?? null,
      mediaVideoUrl: validateMediaUrl(data.mediaVideoUrl) ?? null,
      enabled: data.enabled !== false,
      translations: validateTranslations(data.translations, {}),
      createdAt: ts,
      createdBy: actor,
      updatedAt: ts,
      updatedBy: actor,
    };
    s.customExercises.push(created);
    persist();
    return sanitizeCustomExercise(created);
  }

  function updateExercise(id, patch, admin) {
    if (!isRecord(patch)) throw problem('invalid-payload', 'exercise patch must be an object', 400);
    const key = cleanText(id, 64);
    if (!key) throw problem('exercise-not-found', 'exercise not found', 404);

    const s = loadStore();
    const actor = actorName(admin);
    const ts = now();
    const customIdx = s.customExercises.findIndex(ex => ex.id === key);

    if (customIdx >= 0) {
      const prev = s.customExercises[customIdx];
      const nextName = patch.name !== undefined ? cleanText(patch.name, 160) : prev.name;
      if (!nextName) throw problem('missing-name', 'exercise name cannot be empty', 400);
      const next = {
        ...prev,
        name: nextName,
        bodyPart: patch.bodyPart !== undefined ? (cleanText(patch.bodyPart, 60) || prev.bodyPart) : prev.bodyPart,
        target: patch.target !== undefined ? (cleanText(patch.target, 60) || prev.target) : prev.target,
        secondaryMuscles: patch.secondaryMuscles !== undefined ? cleanStringArray(patch.secondaryMuscles, 20, 60) : prev.secondaryMuscles,
        equipment: patch.equipment !== undefined ? (cleanText(patch.equipment, 60) || prev.equipment) : prev.equipment,
        category: patch.category !== undefined ? (cleanText(patch.category, 60) || prev.category) : prev.category,
        difficulty: patch.difficulty !== undefined ? validateDifficulty(patch.difficulty, prev.difficulty) : prev.difficulty,
        description: patch.description !== undefined ? cleanText(patch.description, 2000) : prev.description,
        instructions: patch.instructions !== undefined ? cleanStringArray(patch.instructions, 20, 500) : prev.instructions,
        mediaStillUrl: patch.mediaStillUrl !== undefined ? validateMediaUrl(patch.mediaStillUrl) : prev.mediaStillUrl,
        mediaVideoUrl: patch.mediaVideoUrl !== undefined ? validateMediaUrl(patch.mediaVideoUrl) : prev.mediaVideoUrl,
        enabled: patch.enabled !== undefined ? patch.enabled !== false : prev.enabled,
        translations: validateTranslations(patch.translations, prev.translations),
        updatedAt: ts,
        updatedBy: actor,
      };
      s.customExercises[customIdx] = next;
      persist();
      return sanitizeCustomExercise(next);
    }

    const bundled = bundledIndex().byId.get(key);
    if (!bundled) throw problem('exercise-not-found', `exercise ${key} not found`, 404);

    const prevOv = isRecord(s.exerciseOverrides[key]) ? s.exerciseOverrides[key] : {};
    const nextOv = { ...prevOv };
    if (patch.enabled !== undefined) nextOv.enabled = patch.enabled !== false;
    if (patch.name !== undefined) {
      const clean = cleanText(patch.name, 160);
      if (!clean) throw problem('missing-name', 'exercise name cannot be empty', 400);
      nextOv.name = clean;
    }
    if (patch.bodyPart !== undefined) nextOv.bodyPart = cleanText(patch.bodyPart, 60) || bundled.bodyPart;
    if (patch.target !== undefined) nextOv.target = cleanText(patch.target, 60) || bundled.target;
    if (patch.secondaryMuscles !== undefined) nextOv.secondaryMuscles = cleanStringArray(patch.secondaryMuscles, 20, 60);
    if (patch.equipment !== undefined) nextOv.equipment = cleanText(patch.equipment, 60) || bundled.equipment;
    if (patch.category !== undefined) nextOv.category = cleanText(patch.category, 60) || bundled.category;
    if (patch.difficulty !== undefined) nextOv.difficulty = validateDifficulty(patch.difficulty, bundled.difficulty);
    if (patch.description !== undefined) nextOv.description = cleanText(patch.description, 2000);
    if (patch.instructions !== undefined) nextOv.instructions = cleanStringArray(patch.instructions, 20, 500);
    if (patch.mediaStillUrl !== undefined) nextOv.mediaStillUrl = validateMediaUrl(patch.mediaStillUrl);
    if (patch.mediaVideoUrl !== undefined) nextOv.mediaVideoUrl = validateMediaUrl(patch.mediaVideoUrl);
    if (patch.translations !== undefined) nextOv.translations = validateTranslations(patch.translations, prevOv.translations);
    nextOv.updatedAt = ts;
    nextOv.updatedBy = actor;
    s.exerciseOverrides[key] = nextOv;
    persist();
    return mergeExercise(bundled, nextOv);
  }

  function toggleExercise(id, enabled, admin) {
    if (typeof enabled !== 'boolean') throw problem('invalid-enabled', 'enabled must be a boolean', 400);
    return updateExercise(id, { enabled }, admin);
  }

  function listCategories() {
    const s = loadStore();
    const all = allMergedExercises();
    const counts = new Map();
    const discovered = new Set();

    for (const ex of all) {
      const catId = slugify(ex.category || ex.bodyPart);
      if (!catId) continue;
      discovered.add(ex.category || ex.bodyPart);
      counts.set(catId, (counts.get(catId) || 0) + 1);
    }

    const byId = new Map();
    for (const label of discovered) {
      const id = slugify(label);
      if (!id || byId.has(id)) continue;
      byId.set(id, {
        id,
        name: titleCase(label),
        description: '',
        enabled: true,
        bundled: true,
        exerciseCount: counts.get(id) || 0,
      });
    }

    for (const saved of s.categories) {
      const id = slugify(saved.id || saved.name);
      if (!id) continue;
      const base = byId.get(id) || { id, bundled: false, exerciseCount: counts.get(id) || 0 };
      byId.set(id, {
        ...base,
        id,
        name: cleanText(saved.name || base.name || id, 80),
        description: cleanText(saved.description, 400),
        enabled: saved.enabled !== false,
        exerciseCount: counts.get(id) || 0,
        updatedAt: saved.updatedAt || null,
        updatedBy: saved.updatedBy || null,
      });
    }

    const items = Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
    return { items, total: items.length };
  }

  function saveCategory(cat, admin) {
    if (!isRecord(cat)) throw problem('invalid-payload', 'category must be an object', 400);
    const id = slugify(cat.id || cat.name, 60);
    const name = cleanText(cat.name || cat.id, 80);
    if (!id || !name) throw problem('invalid-category', 'category id or name is required', 400);

    const s = loadStore();
    const ts = now();
    const actor = actorName(admin);
    const idx = s.categories.findIndex(c => slugify(c.id || c.name) === id);
    const next = {
      id,
      name,
      description: cleanText(cat.description, 400),
      enabled: cat.enabled !== false,
      updatedAt: ts,
      updatedBy: actor,
    };
    if (idx >= 0) s.categories[idx] = next;
    else s.categories.push(next);
    persist();
    const live = listCategories().items.find(c => c.id === id);
    return live || next;
  }

  function listFilters() {
    const all = allMergedExercises();
    const s = loadStore();
    const bodyParts = new Set();
    const targets = new Set();
    const secondaryMuscles = new Set();
    const muscles = new Set();
    const equipment = new Set();
    const categories = new Set();

    for (const ex of all) {
      if (ex.bodyPart) { bodyParts.add(ex.bodyPart); muscles.add(ex.bodyPart); }
      if (ex.target) { targets.add(ex.target); muscles.add(ex.target); }
      for (const m of ex.secondaryMuscles || []) {
        secondaryMuscles.add(m);
        muscles.add(m);
      }
      if (ex.equipment) equipment.add(ex.equipment);
      if (ex.category) categories.add(ex.category);
    }
    for (const cat of s.categories) {
      if (cat.id) categories.add(cat.id);
    }

    const sorted = set => Array.from(set).sort((a, b) => a.localeCompare(b));
    return {
      bodyParts: sorted(bodyParts),
      targets: sorted(targets),
      secondaryMuscles: sorted(secondaryMuscles),
      muscles: sorted(muscles),
      equipment: sorted(equipment),
      categories: sorted(categories),
      difficulties: DIFFICULTY_LEVELS.map(d => d.id),
      difficultyLevels: DIFFICULTY_LEVELS,
      goals: s.goals.map(g => ({ ...g })),
    };
  }

  function normalizeWorkoutExercise(entry) {
    if (!isRecord(entry)) throw problem('invalid-workout-exercise', 'workout exercise entry must be an object', 400);
    const id = cleanText(entry.id, 64);
    if (!id) throw problem('invalid-workout-exercise', 'workout exercise id is required', 400);
    const sets = entry.sets !== undefined ? Number(entry.sets) : 3;
    const restSec = entry.restSec !== undefined ? Number(entry.restSec) : 60;
    if (!Number.isInteger(sets) || sets < 1 || sets > 50) throw problem('invalid-sets', 'sets must be an integer between 1 and 50', 400);
    if (!Number.isInteger(restSec) || restSec < 0 || restSec > 600) throw problem('invalid-rest', 'restSec must be an integer between 0 and 600', 400);
    const reps = entry.reps !== undefined && entry.reps !== null ? cleanText(entry.reps, 32) : '10';
    return {
      id,
      sets,
      reps: reps || '10',
      restSec,
      notes: cleanText(entry.notes, 500),
    };
  }

  function normalizeSchedule(schedule) {
    if (schedule === undefined || schedule === null) return [];
    if (!Array.isArray(schedule)) throw problem('invalid-schedule', 'workout schedule must be an array', 400);
    return schedule.slice(0, 31).map((day, idx) => {
      if (!isRecord(day)) return { day: idx + 1, title: cleanText(day, 80) || `Day ${idx + 1}`, exercises: [] };
      const exercises = Array.isArray(day.exercises) ? day.exercises.map(normalizeWorkoutExercise) : [];
      return {
        day: Number.isInteger(day.day) && day.day >= 1 ? day.day : idx + 1,
        title: cleanText(day.title || `Day ${idx + 1}`, 120),
        restDay: day.restDay === true,
        notes: cleanText(day.notes, 500),
        exercises,
      };
    });
  }

  function listWorkouts({ q = '', goal = '', difficulty = '', enabled = undefined } = {}) {
    const s = loadStore();
    const needle = cleanText(q, 120).toLowerCase();
    const goalNeedle = cleanText(goal, 60).toLowerCase();
    const diffNeedle = cleanText(difficulty, 30).toLowerCase();
    const enabledFilter = enabled === true || enabled === 'true' ? true : (enabled === false || enabled === 'false' ? false : null);

    const items = s.workouts.filter(w => {
      if (enabledFilter !== null && (w.enabled !== false) !== enabledFilter) return false;
      if (goalNeedle && cleanText(w.goal, 60).toLowerCase() !== goalNeedle) return false;
      if (diffNeedle && cleanText(w.difficulty, 30).toLowerCase() !== diffNeedle) return false;
      if (needle) {
        const hay = `${w.id} ${w.title} ${w.goal} ${(w.targetMuscles || []).join(' ')}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    }).map(w => structuredClone(w));

    return { items, total: items.length };
  }

  function getWorkout(id) {
    const key = cleanText(id, 64);
    const found = loadStore().workouts.find(w => w.id === key);
    return found ? structuredClone(found) : null;
  }

  function saveWorkout(data, admin) {
    if (!isRecord(data)) throw problem('invalid-payload', 'workout payload must be an object', 400);
    const title = cleanText(data.title, 160);
    if (!title) throw problem('missing-title', 'workout title is required', 400);

    const durationWeeks = data.durationWeeks !== undefined ? Number(data.durationWeeks) : 4;
    const daysPerWeek = data.daysPerWeek !== undefined ? Number(data.daysPerWeek) : 3;
    if (!Number.isInteger(durationWeeks) || durationWeeks < 1 || durationWeeks > 104) {
      throw problem('invalid-duration', 'durationWeeks must be an integer between 1 and 104', 400);
    }
    if (!Number.isInteger(daysPerWeek) || daysPerWeek < 1 || daysPerWeek > 7) {
      throw problem('invalid-days', 'daysPerWeek must be an integer between 1 and 7', 400);
    }

    let id = data.id ? cleanText(data.id, 64) : '';
    if (id && !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      throw problem('invalid-workout-id', 'workout id may only contain letters, numbers, hyphens, and underscores', 400);
    }
    const s = loadStore();
    const existingIdx = id ? s.workouts.findIndex(w => w.id === id) : -1;
    if (!id) id = 'wrk_' + crypto.randomBytes(6).toString('hex');

    const prev = existingIdx >= 0 ? s.workouts[existingIdx] : null;
    const ts = now();
    const actor = actorName(admin);
    const exercises = data.exercises !== undefined
      ? (Array.isArray(data.exercises) ? data.exercises.map(normalizeWorkoutExercise) : (() => { throw problem('invalid-exercises', 'exercises must be an array', 400); })())
      : (prev?.exercises || []);

    const record = {
      id,
      title,
      description: data.description !== undefined ? cleanText(data.description, 2000) : (prev?.description || ''),
      goal: cleanText(data.goal || prev?.goal || 'strength', 60).toLowerCase() || 'strength',
      difficulty: validateDifficulty(data.difficulty ?? prev?.difficulty, 'intermediate'),
      durationWeeks,
      daysPerWeek,
      targetMuscles: data.targetMuscles !== undefined ? cleanStringArray(data.targetMuscles, 20, 60) : (prev?.targetMuscles || []),
      exercises,
      schedule: data.schedule !== undefined ? normalizeSchedule(data.schedule) : (prev?.schedule || []),
      enabled: data.enabled !== undefined ? data.enabled !== false : (prev ? prev.enabled !== false : true),
      createdAt: prev?.createdAt || ts,
      createdBy: prev?.createdBy || actor,
      updatedAt: ts,
      updatedBy: actor,
    };

    if (existingIdx >= 0) s.workouts[existingIdx] = record;
    else s.workouts.push(record);
    persist();
    return structuredClone(record);
  }

  function deleteWorkout(id) {
    const key = cleanText(id, 64);
    const s = loadStore();
    const idx = s.workouts.findIndex(w => w.id === key);
    if (idx < 0) throw problem('workout-not-found', `workout ${key} not found`, 404);
    s.workouts.splice(idx, 1);
    // Keep program workoutIds clean when a workout template is deleted.
    for (const prog of s.programs) {
      if (Array.isArray(prog.workoutIds)) {
        prog.workoutIds = prog.workoutIds.filter(wId => wId !== key);
      }
    }
    persist();
    return { deleted: true, id: key };
  }

  function listPrograms({ q = '', goal = '', difficulty = '', enabled = undefined } = {}) {
    const s = loadStore();
    const needle = cleanText(q, 120).toLowerCase();
    const goalNeedle = cleanText(goal, 60).toLowerCase();
    const diffNeedle = cleanText(difficulty, 30).toLowerCase();
    const enabledFilter = enabled === true || enabled === 'true' ? true : (enabled === false || enabled === 'false' ? false : null);

    const items = s.programs.filter(p => {
      if (enabledFilter !== null && (p.enabled !== false) !== enabledFilter) return false;
      if (goalNeedle && cleanText(p.goal, 60).toLowerCase() !== goalNeedle) return false;
      if (diffNeedle && cleanText(p.difficulty, 30).toLowerCase() !== diffNeedle) return false;
      if (needle) {
        const hay = `${p.id} ${p.name} ${p.goal} ${p.description}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    }).map(p => structuredClone(p));

    return { items, total: items.length };
  }

  function getProgram(id) {
    const key = cleanText(id, 64);
    const found = loadStore().programs.find(p => p.id === key);
    return found ? structuredClone(found) : null;
  }

  function saveProgram(data, admin) {
    if (!isRecord(data)) throw problem('invalid-payload', 'program payload must be an object', 400);
    const name = cleanText(data.name, 160);
    if (!name) throw problem('missing-name', 'program name is required', 400);

    const weeks = data.weeks !== undefined ? Number(data.weeks) : 4;
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 104) {
      throw problem('invalid-weeks', 'weeks must be an integer between 1 and 104', 400);
    }

    let id = data.id ? cleanText(data.id, 64) : '';
    if (id && !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      throw problem('invalid-program-id', 'program id may only contain letters, numbers, hyphens, and underscores', 400);
    }
    const s = loadStore();
    const existingIdx = id ? s.programs.findIndex(p => p.id === id) : -1;
    if (!id) id = 'prg_' + crypto.randomBytes(6).toString('hex');

    const prev = existingIdx >= 0 ? s.programs[existingIdx] : null;
    const ts = now();
    const actor = actorName(admin);
    const workoutIds = data.workoutIds !== undefined
      ? Array.from(new Set(cleanStringArray(data.workoutIds, 100, 64)))
      : (prev?.workoutIds || []);

    const record = {
      id,
      name,
      goal: cleanText(data.goal || prev?.goal || 'strength', 60).toLowerCase() || 'strength',
      difficulty: validateDifficulty(data.difficulty ?? prev?.difficulty, 'intermediate'),
      weeks,
      description: data.description !== undefined ? cleanText(data.description, 2000) : (prev?.description || ''),
      workoutIds,
      enabled: data.enabled !== undefined ? data.enabled !== false : (prev ? prev.enabled !== false : true),
      createdAt: prev?.createdAt || ts,
      createdBy: prev?.createdBy || actor,
      updatedAt: ts,
      updatedBy: actor,
    };

    if (existingIdx >= 0) s.programs[existingIdx] = record;
    else s.programs.push(record);
    persist();
    return structuredClone(record);
  }

  function deleteProgram(id) {
    const key = cleanText(id, 64);
    const s = loadStore();
    const idx = s.programs.findIndex(p => p.id === key);
    if (idx < 0) throw problem('program-not-found', `program ${key} not found`, 404);
    s.programs.splice(idx, 1);
    persist();
    return { deleted: true, id: key };
  }

  function listGoals() {
    const s = loadStore();
    return {
      goals: s.goals.map(g => ({ ...g })),
      difficulties: DIFFICULTY_LEVELS,
    };
  }

  function publicContent() {
    const s = loadStore();
    const disabledIds = [];
    const overrides = {};
    for (const [id, ov] of Object.entries(s.exerciseOverrides)) {
      if (!isRecord(ov)) continue;
      if (ov.enabled === false) {
        disabledIds.push(id);
        continue;
      }
      const clean = stripAuditFields(ov);
      delete clean.enabled;
      overrides[id] = clean;
    }

    return {
      updatedAt: s.updatedAt,
      categories: listCategories().items.filter(c => c.enabled).map(stripAuditFields),
      customExercises: s.customExercises.filter(ex => ex.enabled !== false).map(ex => stripAuditFields(sanitizeCustomExercise(ex))),
      disabledExerciseIds: disabledIds.sort(),
      exerciseOverrides: overrides,
      workouts: s.workouts.filter(w => w.enabled !== false).map(stripAuditFields),
      programs: s.programs.filter(p => p.enabled !== false).map(stripAuditFields),
      goals: s.goals.filter(g => g.enabled !== false).map(g => ({ ...g })),
      difficulties: DIFFICULTY_LEVELS,
      attribution: MEDIA_ATTRIBUTION,
    };
  }

  function reload() {
    store = null;
    return loadStore();
  }

  return {
    listExercises,
    getExercise,
    createExercise,
    updateExercise,
    toggleExercise,
    listFilters,
    listCategories,
    saveCategory,
    listWorkouts,
    getWorkout,
    saveWorkout,
    deleteWorkout,
    listPrograms,
    getProgram,
    saveProgram,
    deleteProgram,
    listGoals,
    publicContent,
    reload,
  };
}
