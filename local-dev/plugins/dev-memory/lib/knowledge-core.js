// Project knowledge files and fingerprints.
// Портировано из материалов z03ps00 (lib/knowledge.mjs, MIT) через pi/lib/knowledge-core.mjs
// для DevDSH. Корень .ai-rules/knowledge/, id-схема 1.2,
// precedence 1.3, черновик 1.4 (proposals хранятся плоско, как их пишет модель),
// блок «## Knowledge Proposals» 1.5, queryKnowledge 1.7, каркас проекта (раздел 5).
// Сканирование отпечатка — async (большие выгрузки), записи/черновики — sync (мелкие JSON).
// Хост-нейтральный модуль: одинаков для Pi и DSH, только встроенные модули Node.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export const KNOWLEDGE_ROOT = '.ai-rules/knowledge';
export const KNOWLEDGE_SCHEMA_VERSION = 1;
export const ITEM_KINDS = new Set(['fact', 'rule', 'preference', 'assumption']);
export const ITEM_SCOPES = new Set(['configuration', 'project']);
export const ITEM_STATUSES = new Set(['active', 'disabled', 'superseded', 'stale']);
export const CONFIDENCE = new Set(['verified', 'high', 'medium', 'low', 'unknown']);
export const ACTIONS = new Set(['add', 'update', 'invalidate', 'disable']);
export const DRAFT_SOURCES = new Set(['user', 'user-assisted', 'analysis']);
export const EXCLUDED_DIRS = new Set(['.git', '.worktrees', '.desktop-build', '.dsh-build', '.next', '.venv', '__pycache__', 'coverage', '.ai-rules', '.pi', '.cursor', '.claude', 'node_modules', 'build', 'dist', 'release', '.idea', '.vscode']);
export const FINGERPRINT_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.py', '.ps1', '.psm1', '.xml', '.json', '.yaml', '.yml', '.txt']);
export const EMPTY_KNOWLEDGE_TEXT = 'Знаний по теме нет: опирайся на базовые правила и исходники, не выдумывай правило.';
export const SCAFFOLD_RECOMMENDED_ENV = Object.freeze({ EXPORT_PATH: 'src/cf', EXTENSIONS_PATH: 'src/cfe', RELEASE_PATH: 'build' });

export function knowledgeRoot(cwd) { return path.join(cwd, '.ai-rules', 'knowledge'); }
export function configurationPath(cwd) { return path.join(knowledgeRoot(cwd), 'configuration.json'); }
export function fingerprintPath(cwd) { return path.join(knowledgeRoot(cwd), 'fingerprint.json'); }
export function itemsDir(cwd) { return path.join(knowledgeRoot(cwd), 'items'); }
export function rulesDir(cwd, scope) { return path.join(knowledgeRoot(cwd), 'rules', scope); }
export function draftsDir(cwd) { return path.join(knowledgeRoot(cwd), 'drafts'); }
export function plansDir(cwd) { return path.join(knowledgeRoot(cwd), 'plans'); }

export function ensureKnowledgeDirs(cwd) {
  for (const dir of [itemsDir(cwd), rulesDir(cwd, 'configuration'), rulesDir(cwd, 'project'), draftsDir(cwd), plansDir(cwd)]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

const hashText = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const hashBytes = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const now = () => new Date().toISOString();
const unique = (values) => [...new Set((Array.isArray(values) ? values : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))];
const normStatement = (value) => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

export function slug(value) {
  return String(value ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'item';
}

function normalizeRelPath(value) {
  return String(value ?? '').split('\\').join('/').replace(/^\.\//, '').replace(/\/$/, '');
}

export function versionMatches(range, version) {
  const r = String(range ?? '').trim();
  const v = String(version ?? '').trim();
  if (!r) return true;
  if (!v) return false;
  if (r === v) return true;
  const escaped = r.split('.').map((part) => (/^(?:x|X|\*)$/.test(part) ? '[^.]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('\\.');
  return new RegExp(`^${escaped}$`).test(v);
}

function pathOverlap(a, b) {
  const left = normalizeRelPath(a);
  const right = normalizeRelPath(b);
  if (!left || !right) return false;
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

// R132: идея revision/lock из кода z03ps00 @0a1a86f (MIT), без transaction/HEAD слоя.
// Протокол общий с DSH: только один writer, raw-byte revision canonical JSON.
function acquireKnowledgeLock(cwd) {
  const file = path.join(knowledgeRoot(cwd), '.write.lock');
  fs.mkdirSync(knowledgeRoot(cwd), { recursive: true });
  let fd;
  try { fd = fs.openSync(file, 'wx'); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Знания заняты другой операцией (.write.lock). Повторите команду после её завершения. После аварии: остановите все Pi/DSH проекта, проверьте изменения и только затем удалите .write.lock.');
    throw error;
  }
  try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: now() })); }
  catch (error) { fs.closeSync(fd); fs.unlinkSync(file); throw error; }
  return () => { fs.closeSync(fd); fs.unlinkSync(file); };
}

function withKnowledgeLock(cwd, action) {
  const release = acquireKnowledgeLock(cwd);
  try { return action(); } finally { release(); }
}

function canonicalRevision(cwd) {
  const root = knowledgeRoot(cwd);
  const entries = [];
  const collect = (file) => {
    if (!fs.existsSync(file)) return;
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error('Ревизия знаний не поддерживает символические ссылки.');
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) collect(path.join(file, name));
    } else if (stat.isFile() && file.endsWith('.json')) {
      entries.push([path.relative(root, file).split(path.sep).join('/'), hashBytes(fs.readFileSync(file))]);
    }
  };
  for (const file of [configurationPath(cwd), fingerprintPath(cwd), itemsDir(cwd), rulesDir(cwd, 'configuration'), rulesDir(cwd, 'project')]) collect(file);
  entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return `sha256:${hashText(JSON.stringify(entries))}`;
}

export function knowledgeRevision(cwd) { return withKnowledgeLock(cwd, () => canonicalRevision(cwd)); }

// 1.3 precedence: слой выше не удаляет нижний, конфликты показывает auditKnowledge.
export function precedenceOf(item) {
  if (item?.status !== 'active') return -1;
  const priority = Number(item.priority ?? 0) / 1000;
  if (item.kind === 'rule' && item.scope === 'project') return 900 + priority;
  if (item.kind === 'preference' && item.scope === 'project') return 850 + priority;
  if (item.kind === 'rule' && item.scope === 'configuration') return 700 + priority;
  if (item.kind === 'preference' && item.scope === 'configuration') return 650 + priority;
  if (item.kind === 'fact' && item.scope === 'configuration' && item.confidence === 'verified') return 500;
  if (item.kind === 'fact' && item.scope === 'configuration') return 400;
  if (item.kind === 'assumption') return 100;
  return 200;
}

// Плоское предложение (1.4/1.5) → { action, targetId, reason, item } с id по схеме 1.2.
export function normalizeProposal(input, context = {}) {
  const action = ACTIONS.has(input?.action) ? input.action : 'add';
  const kind = ITEM_KINDS.has(input?.kind) ? input.kind : 'assumption';
  let scope = ITEM_SCOPES.has(input?.scope) ? input.scope : (kind === 'fact' || kind === 'assumption' ? 'configuration' : 'project');
  if (kind === 'fact' || kind === 'assumption') scope = 'configuration';
  const topic = String(input?.topic ?? input?.title ?? 'general').trim() || 'general';
  const statement = String(input?.statement ?? '').trim();
  const id = input?.id ? String(input.id) : `${scope}.${kind}.${slug(topic)}.${hashText(statement || topic).slice(0, 10)}`;
  const confidence = CONFIDENCE.has(input?.confidence) ? input.confidence : (kind === 'fact' ? 'medium' : 'unknown');
  const sourceRoot = normalizeRelPath(context.configuration?.sourceRoot ?? '');
  const normalizeEvidencePath = (value) => {
    if (typeof value !== 'string' || !value.trim()) return undefined;
    let p = normalizeRelPath(value.trim());
    if (sourceRoot && sourceRoot !== '.' && !path.isAbsolute(sourceRoot) && p.startsWith(`${sourceRoot}/`)) p = p.slice(sourceRoot.length + 1);
    return p;
  };
  const evidence = Array.isArray(input?.evidence) ? input.evidence.filter((e) => e && typeof e === 'object').map((e) => ({
    type: String(e.type ?? 'note'),
    path: normalizeEvidencePath(e.path),
    line: Number.isFinite(e.line) ? Number(e.line) : undefined,
    note: typeof e.note === 'string' ? e.note : undefined,
  })) : [];
  const currentVersion = context.configuration?.version;
  const item = {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    id,
    kind,
    scope,
    topic,
    title: String(input?.title ?? topic).trim() || topic,
    statement,
    tags: unique(input?.tags),
    status: 'active',
    priority: Number.isFinite(input?.priority) ? Number(input.priority) : 0,
    confidence,
    provenance: {
      source: DRAFT_SOURCES.has(input?.provenance?.source) ? input.provenance.source : (DRAFT_SOURCES.has(context.source) ? context.source : 'analysis'),
      input: typeof input?.provenance?.input === 'string' ? input.provenance.input : context.input,
      evidence,
    },
    appliesTo: {
      configuration: String(input?.appliesTo?.configuration ?? context.configuration?.name ?? '').trim() || undefined,
      versionRange: String(input?.appliesTo?.versionRange ?? (scope === 'configuration' ? currentVersion : '') ?? '').trim() || undefined,
      subsystems: unique(input?.appliesTo?.subsystems),
      objects: unique(input?.appliesTo?.objects),
      paths: unique(input?.appliesTo?.paths).map(normalizeEvidencePath).filter(Boolean),
    },
    createdAt: input?.createdAt ?? now(),
    updatedAt: now(),
    lastVerified: input?.lastVerified ?? (confidence === 'verified' ? now() : undefined),
    fingerprintAtVerification: input?.fingerprintAtVerification ?? (confidence === 'verified' && scope === 'configuration' ? context.configuration?.fingerprint : undefined),
    supersedes: unique(input?.supersedes),
  };
  return { action, targetId: input?.targetId ? String(input.targetId) : undefined, reason: input?.reason ? String(input.reason) : undefined, item };
}

export function validateItem(item) {
  const errors = [];
  if (!item || typeof item !== 'object') return { ok: false, errors: ['запись должна быть объектом'] };
  if (!item.id || typeof item.id !== 'string') errors.push('нет id');
  if (!ITEM_KINDS.has(item.kind)) errors.push(`недопустимый kind: ${item.kind}`);
  if (!ITEM_SCOPES.has(item.scope)) errors.push(`недопустимый scope: ${item.scope}`);
  if (!ITEM_STATUSES.has(item.status)) errors.push(`недопустимый status: ${item.status}`);
  if (!item.statement || typeof item.statement !== 'string') errors.push('нет statement');
  if (!item.topic || typeof item.topic !== 'string') errors.push('нет topic');
  if (!CONFIDENCE.has(item.confidence)) errors.push(`недопустимый confidence: ${item.confidence}`);
  if ((item.kind === 'fact' || item.kind === 'assumption') && item.scope !== 'configuration') errors.push('fact и assumption всегда scope configuration');
  if (item.confidence === 'verified' && (item.provenance?.evidence?.length ?? 0) === 0) errors.push('verified требует evidence');
  return { ok: errors.length === 0, errors };
}

export function canonicalItemPath(cwd, item) {
  // Имя файла — id (1.2); только символы, безопасные для файловой системы.
  const file = `${String(item.id).replace(/[^\p{L}\p{N}._-]+/gu, '-')}.json`;
  if (item.kind === 'rule' || item.kind === 'preference') return path.join(rulesDir(cwd, item.scope), file);
  return path.join(itemsDir(cwd), file);
}

function writeCanonicalItemUnlocked(cwd, item) {
  const valid = validateItem(item);
  if (!valid.ok) throw new Error(`Некорректная запись знаний ${item?.id ?? ''}: ${valid.errors.join('; ')}`);
  ensureKnowledgeDirs(cwd);
  const file = canonicalItemPath(cwd, item);
  atomicWriteJson(file, item);
  return file;
}

export function writeCanonicalItem(cwd, item) { return withKnowledgeLock(cwd, () => writeCanonicalItemUnlocked(cwd, item)); }

function readJsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...readJsonFiles(p));
    else if (ent.name.endsWith('.json')) {
      const value = readJson(p);
      if (value && typeof value === 'object') out.push({ file: p, value });
    }
  }
  return out;
}

export function loadAllItems(cwd) {
  return [...readJsonFiles(itemsDir(cwd)), ...readJsonFiles(rulesDir(cwd, 'configuration')), ...readJsonFiles(rulesDir(cwd, 'project'))]
    .filter((r) => typeof r.value.id === 'string')
    .map((r) => ({ ...r.value, _file: r.file }));
}

export function findItem(cwd, id) { return loadAllItems(cwd).find((x) => x.id === id) ?? null; }
export function loadConfiguration(cwd) { return readJson(configurationPath(cwd)); }
export function loadFingerprint(cwd) { return readJson(fingerprintPath(cwd)); }
export function isInitialized(cwd) { return fs.existsSync(configurationPath(cwd)); }

function normalizeSourceRoot(cwd, sourceRoot) {
  const absolute = path.resolve(cwd, sourceRoot || '.');
  const rel = path.relative(cwd, absolute);
  if (rel && (rel.startsWith('..') || path.isAbsolute(rel))) throw new Error(`sourceRoot должен лежать внутри проекта: ${sourceRoot}`);
  return rel ? rel.split(path.sep).join('/') : '.';
}

/** Hash project sources and configuration, excluding generated trees. */
export async function scanFingerprint(sourceRoot) {
  const root = path.resolve(sourceRoot);
  const files = {};
  const walk = async (dir) => {
    let entries = [];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (ent.isDirectory()) { if (!EXCLUDED_DIRS.has(ent.name)) await walk(path.join(dir, ent.name)); continue; }
      if (!ent.isFile() || !FINGERPRINT_EXTS.has(path.extname(ent.name).toLowerCase())) continue;
      const abs = path.join(dir, ent.name);
      try { files[path.relative(root, abs).split(path.sep).join('/')] = hashBytes(await readFile(abs)); } catch { /* недоступный файл не входит в отпечаток */ }
    }
  };
  await walk(root);
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { schemaVersion: 1, algorithm: 'sha256', computedAt: now(), fingerprint: hashText(JSON.stringify(Object.entries(sorted))), files: sorted, fileCount: Object.keys(sorted).length };
}

export function diffFingerprint(oldFiles = {}, newFiles = {}) {
  const oldKeys = new Set(Object.keys(oldFiles ?? {}));
  const newKeys = new Set(Object.keys(newFiles ?? {}));
  const added = [...newKeys].filter((k) => !oldKeys.has(k)).sort();
  const removed = [...oldKeys].filter((k) => !newKeys.has(k)).sort();
  const modified = [...newKeys].filter((k) => oldKeys.has(k) && oldFiles[k] !== newFiles[k]).sort();
  return { added, removed, modified, changed: [...new Set([...added, ...removed, ...modified])].sort() };
}

function fingerprintDocument(scanned) {
  return { schemaVersion: 1, algorithm: 'sha256', computedAt: scanned.computedAt ?? now(), files: scanned.files ?? {} };
}

export async function initConfiguration(cwd, { name, version, family, sourceRoot = '.' } = {}) {
  if (!name?.trim() || !version?.trim()) throw new Error('Нужны имя конфигурации и версия: /config init <имя> :: <версия> [:: <sourceRoot>]');
  const storedRoot = normalizeSourceRoot(cwd, sourceRoot);
  const absRoot = path.resolve(cwd, storedRoot);
  if (!fs.existsSync(absRoot)) throw new Error(`Каталог исходников не найден: ${storedRoot}`);
  const release = acquireKnowledgeLock(cwd);
  try {
  ensureKnowledgeDirs(cwd);
  const previous = loadConfiguration(cwd);
  const scanned = await scanFingerprint(absRoot);
  const config = {
    schemaVersion: 1,
    name: name.trim(),
    family: (family || name).trim(),
    version: version.trim(),
    sourceRoot: storedRoot,
    fingerprint: scanned.fingerprint,
    fileCount: scanned.fileCount,
    initializedAt: previous?.initializedAt ?? now(),
    updatedAt: now(),
  };
  atomicWriteJson(configurationPath(cwd), config);
  atomicWriteJson(fingerprintPath(cwd), fingerprintDocument(scanned));
  return config;
  } finally { release(); }
}

export async function computeConfigurationCandidate(cwd, { version } = {}) {
  // До любого await: модель не должна привязать старый candidate к новой ревизии.
  const baseRevision = knowledgeRevision(cwd);
  const config = loadConfiguration(cwd);
  if (!config) throw new Error('Конфигурация не инициализирована: сначала /config init в режиме BUILD.');
  const scanned = await scanFingerprint(path.resolve(cwd, config.sourceRoot || '.'));
  const diff = diffFingerprint(loadFingerprint(cwd)?.files ?? {}, scanned.files);
  const candidate = { ...config, version: version?.trim() || config.version, fingerprint: scanned.fingerprint, fileCount: scanned.fileCount, updatedAt: now() };
  return { config, candidate, index: scanned.files, computedAt: scanned.computedAt, diff, baseRevision };
}

function saveConfigurationCandidate(cwd, candidate, files) {
  ensureKnowledgeDirs(cwd);
  atomicWriteJson(configurationPath(cwd), candidate);
  atomicWriteJson(fingerprintPath(cwd), fingerprintDocument({ files }));
}

// 1.4: плоские proposals (как пишет модель или хост без runtime); id вида draft-ГГГГММДД-ЧЧММСС-хххх.
function flatProposal(input) {
  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  return {
    action: ACTIONS.has(input?.action) ? input.action : 'add',
    kind: ITEM_KINDS.has(input?.kind) ? input.kind : undefined,
    scope: ITEM_SCOPES.has(input?.scope) ? input.scope : undefined,
    topic: text(input?.topic) ?? text(input?.title),
    title: text(input?.title),
    statement: text(input?.statement),
    confidence: CONFIDENCE.has(input?.confidence) ? input.confidence : undefined,
    tags: unique(input?.tags),
    evidence: Array.isArray(input?.evidence) ? input.evidence.filter((e) => e && typeof e === 'object') : [],
    appliesTo: input?.appliesTo && typeof input.appliesTo === 'object' ? input.appliesTo : {},
    targetId: input?.targetId ? String(input.targetId) : null,
    reason: input?.reason ? String(input.reason) : null,
    ...(input?.id ? { id: String(input.id) } : {}),
    ...(Array.isArray(input?.supersedes) ? { supersedes: unique(input.supersedes) } : {}),
    ...(Number.isFinite(input?.priority) ? { priority: Number(input.priority) } : {}),
  };
}

function createDraftUnlocked(cwd, { source = 'analysis', input = '', proposals = [], meta = {}, baseRevision = canonicalRevision(cwd) } = {}) {
  if (!Array.isArray(proposals) || proposals.length === 0) throw new Error('Черновик без предложений не создаётся.');
  ensureKnowledgeDirs(cwd);
  const flat = proposals.map(flatProposal);
  const stamp = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`;
  const id = `draft-${date}-${hashText(`${stamp.getTime()}${JSON.stringify(flat)}${crypto.randomBytes(4).toString('hex')}`).slice(0, 4)}`;
  const draft = {
    schemaVersion: 1,
    id,
    status: 'pending',
    baseRevision,
    source: DRAFT_SOURCES.has(source) ? source : 'analysis',
    input: String(input ?? ''),
    createdAt: stamp.toISOString(),
    proposals: flat,
    meta: { configurationCandidate: meta?.configurationCandidate ?? null, fingerprintIndex: meta?.fingerprintIndex ?? null, diff: meta?.diff ?? null },
  };
  atomicWriteJson(path.join(draftsDir(cwd), `${id}.json`), draft);
  return draft;
}

export function createDraft(cwd, options) { return withKnowledgeLock(cwd, () => createDraftUnlocked(cwd, options)); }

export function loadDraft(cwd, draftId) {
  const id = String(draftId ?? '').trim();
  if (!/^draft-[a-z0-9-]+$/i.test(id)) return null;
  return readJson(path.join(draftsDir(cwd), `${id}.json`));
}

function saveDraft(cwd, draft) { atomicWriteJson(path.join(draftsDir(cwd), `${draft.id}.json`), draft); }

export function listDrafts(cwd, { status } = {}) {
  const dir = draftsDir(cwd);
  if (!fs.existsSync(dir)) return [];
  const drafts = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const draft = readJson(path.join(dir, ent.name));
    if (!draft?.id || (status && draft.status !== status)) continue;
    drafts.push(draft);
  }
  return drafts.sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0) || String(b.id).localeCompare(String(a.id)));
}

export function formatDraftChoice(draft) {
  const first = draft?.proposals?.[0] ?? {};
  const topic = String(first.topic || draft?.input || 'draft').replace(/\s+/g, ' ').trim().slice(0, 48) || 'draft';
  return `${draft?.id ?? 'draft'} · ${first.scope || '?'}/${first.kind || '?'} · ${topic}`;
}

function rejectDraftUnlocked(cwd, draftId) {
  const draft = loadDraft(cwd, draftId);
  if (!draft) throw new Error(`Черновик не найден: ${draftId}`);
  if (draft.status === 'applied') throw new Error(`Черновик ${draft.id} уже применён и не может быть отклонён.`);
  draft.status = 'rejected';
  draft.rejectedAt = now();
  saveDraft(cwd, draft);
  return draft;
}

export function rejectDraft(cwd, draftId) { return withKnowledgeLock(cwd, () => rejectDraftUnlocked(cwd, draftId)); }

const isEmptyValue = (value) => value === undefined || value === null || value === ''
  || (Array.isArray(value) && value.length === 0)
  || (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0);

/** Нормализованные предложения черновика в контексте текущей конфигурации; update дополняется полями целевой записи. */
export function normalizedProposals(cwd, draft) {
  const configuration = loadConfiguration(cwd);
  const canonical = loadAllItems(cwd);
  return (draft?.proposals ?? []).map((p) => {
    let input = p;
    if (p?.action === 'update' && p.targetId) {
      const existing = canonical.find((x) => x.id === p.targetId);
      if (existing) {
        const base = { kind: existing.kind, scope: existing.scope, topic: existing.topic, title: existing.title, statement: existing.statement, confidence: existing.confidence, tags: existing.tags, evidence: existing.provenance?.evidence, appliesTo: existing.appliesTo, priority: existing.priority };
        input = { ...base, ...Object.fromEntries(Object.entries(p).filter(([, value]) => !isEmptyValue(value))) };
      }
    }
    return normalizeProposal(input, { configuration, source: draft.source, input: draft.input });
  });
}

function updateExistingItem(cwd, existing, patch) {
  const next = { ...existing, ...patch, updatedAt: now() };
  delete next._file;
  const nextFile = writeCanonicalItemUnlocked(cwd, next);
  if (existing._file && existing._file !== nextFile && fs.existsSync(existing._file)) fs.rmSync(existing._file, { force: true });
  return next;
}

export function auditDraft(cwd, draftOrId) {
  const draft = typeof draftOrId === 'string' ? loadDraft(cwd, draftOrId) : draftOrId;
  if (!draft) return { ok: false, errors: ['черновик не найден'], warnings: [], proposals: [] };
  const errors = [];
  const warnings = [];
  if (!['pending', 'applied', 'rejected'].includes(draft.status)) errors.push(`недопустимый статус черновика: ${draft.status}`);
  if (draft.status === 'rejected') errors.push('отклонённый черновик нельзя применить');
  if (draft.status === 'pending') {
    if (!/^sha256:[a-f0-9]{64}$/.test(draft.baseRevision ?? '')) errors.push('у черновика нет ревизии исходных знаний; повторите исходную команду /learn, /rule add или /config analyze|update, чтобы пересоздать его');
    else if (draft.baseRevision !== canonicalRevision(cwd)) errors.push('черновик устарел: активные знания изменились; повторите исходную команду /learn, /rule add или /config analyze|update');
  }
  const canonical = loadAllItems(cwd);
  const proposals = normalizedProposals(cwd, draft);
  const mutationTargets = new Set();
  for (const [index, proposal] of proposals.entries()) {
    const label = `предложение ${index + 1}`;
    const { action, targetId, item } = proposal;
    for (const id of new Set([...(action !== 'add' && targetId ? [targetId] : []), ...(['add', 'update'].includes(action) ? item?.supersedes ?? [] : [])])) {
      if (mutationTargets.has(id)) errors.push(`${label}: повторное изменение записи ${id} в одном черновике`);
      mutationTargets.add(id);
    }
    if (action === 'add') {
      const valid = validateItem(item);
      if (!valid.ok) errors.push(...valid.errors.map((x) => `${label}: ${x}`));
      if (canonical.some((x) => x.id === item.id)) warnings.push(`${label}: id уже существует и будет пропущен: ${item.id}`);
    } else {
      const id = targetId || item?.id;
      if (!targetId) errors.push(`${label}: ${action} требует targetId`);
      const existing = canonical.find((x) => x.id === id);
      if (!existing) { errors.push(`${label}: целевая запись не найдена: ${id ?? '<нет>'}`); continue; }
      if (action === 'update') {
        const valid = validateItem(item);
        if (!valid.ok) errors.push(...valid.errors.map((x) => `${label}: ${x}`));
      }
    }
    if (item?.statement && action === 'add') {
      const duplicate = canonical.find((x) => x.status === 'active' && x.id !== item.id && normStatement(x.statement) === normStatement(item.statement));
      if (duplicate) warnings.push(`${label}: дублирует statement записи ${duplicate.id}`);
      if ((item.kind === 'rule' || item.kind === 'preference') && item.topic) {
        for (const other of canonical.filter((x) => x.status === 'active' && (x.kind === 'rule' || x.kind === 'preference') && String(x.topic).toLowerCase() === String(item.topic).toLowerCase() && normStatement(x.statement) !== normStatement(item.statement))) {
          warnings.push(`${label}: конфликт по теме с ${other.id} (precedence ${precedenceOf(other)})`);
        }
      }
    }
  }
  const candidate = draft.meta?.configurationCandidate;
  if (candidate) {
    if (!candidate.name || !candidate.version || !candidate.fingerprint) errors.push('кандидат конфигурации неполный (name, version, fingerprint)');
    if (!draft.meta?.fingerprintIndex || typeof draft.meta.fingerprintIndex !== 'object') errors.push('у кандидата конфигурации нет индекса отпечатка');
  }
  return { ok: errors.length === 0, errors, warnings, proposals };
}

// apply: add → новая запись; update → старая superseded + новая активна; invalidate → stale; disable → disabled.
function applyDraftUnlocked(cwd, draftId) {
  const draft = loadDraft(cwd, draftId);
  if (!draft) throw new Error(`Черновик не найден: ${draftId}`);
  if (draft.status === 'applied') return { draft, results: [], alreadyApplied: true };
  const preflight = auditDraft(cwd, draft);
  if (!preflight.ok) throw new Error(`Черновик не прошёл проверку: ${preflight.errors.join('; ')}`);
  const results = [];
  if (preflight.warnings.length) results.push({ action: 'warnings', warnings: preflight.warnings });
  for (const proposal of preflight.proposals) {
    const { action, targetId, item, reason } = proposal;
    if (action === 'add') {
      if (findItem(cwd, item.id)) { results.push({ action: 'skip', id: item.id, reason: 'уже существует' }); continue; }
      writeCanonicalItemUnlocked(cwd, item);
      for (const supersededId of item.supersedes ?? []) {
        const old = findItem(cwd, supersededId);
        if (old) updateExistingItem(cwd, old, { status: 'superseded', supersededBy: item.id });
      }
      results.push({ action: 'add', id: item.id });
      continue;
    }
    const existing = targetId ? findItem(cwd, targetId) : null;
    if (!existing) { results.push({ action: 'skip', id: targetId, reason: 'целевая запись не найдена' }); continue; }
    if (action === 'update') {
      const replacement = { ...item, id: item.id === existing.id ? `${existing.id}.v${Date.now().toString(36)}` : item.id, status: 'active', supersedes: unique([...(item.supersedes ?? []), existing.id]) };
      writeCanonicalItemUnlocked(cwd, replacement);
      for (const supersededId of replacement.supersedes) {
        const old = findItem(cwd, supersededId);
        if (old && old.id !== replacement.id) updateExistingItem(cwd, old, { status: 'superseded', supersededBy: replacement.id, supersededReason: reason || undefined });
      }
      results.push({ action: 'update', id: existing.id, replacedBy: replacement.id });
    } else if (action === 'invalidate') {
      updateExistingItem(cwd, existing, { status: 'stale', staleReason: reason || 'конфигурация изменилась' });
      results.push({ action: 'invalidate', id: existing.id });
    } else if (action === 'disable') {
      updateExistingItem(cwd, existing, { status: 'disabled', disabledReason: reason || 'отключено утверждённым черновиком' });
      results.push({ action: 'disable', id: existing.id });
    }
  }
  if (draft.meta?.configurationCandidate && draft.meta?.fingerprintIndex) {
    const before = loadConfiguration(cwd);
    const candidate = draft.meta.configurationCandidate;
    const carried = carryForwardVerifiedItems(cwd, { oldFingerprint: before?.fingerprint, newFingerprint: candidate.fingerprint, changedPaths: draft.meta?.diff?.changed ?? [], candidateVersion: candidate.version });
    saveConfigurationCandidate(cwd, { ...candidate, updatedAt: now() }, draft.meta.fingerprintIndex);
    if (carried.length) results.push({ action: 'carry-forward', ids: carried });
    results.push({ action: 'configuration-update', version: candidate.version, fingerprint: candidate.fingerprint });
  }
  draft.status = 'applied';
  draft.appliedAt = now();
  saveDraft(cwd, draft);
  return { draft, results, alreadyApplied: false };
}

export function applyDraft(cwd, draftId) { return withKnowledgeLock(cwd, () => applyDraftUnlocked(cwd, draftId)); }

export function disableItem(cwd, id, reason = 'отключено пользователем') {
  return withKnowledgeLock(cwd, () => {
  const existing = findItem(cwd, id);
  if (!existing) throw new Error(`Запись знаний не найдена: ${id}`);
  return updateExistingItem(cwd, existing, { status: 'disabled', disabledReason: reason });
  });
}

export function auditKnowledge(cwd) {
  const config = loadConfiguration(cwd);
  const items = loadAllItems(cwd);
  const active = items.filter((x) => x.status === 'active');
  const duplicates = [];
  const conflicts = [];
  const stale = items.filter((x) => x.status === 'stale').map((x) => x.id);
  const evidenceProblems = [];
  const byStatement = new Map();
  for (const item of active) {
    const key = normStatement(item.statement);
    if (key) {
      const prev = byStatement.get(key);
      if (prev) duplicates.push([prev.id, item.id]); else byStatement.set(key, item);
    }
    if (item.confidence === 'verified' && (item.provenance?.evidence?.length ?? 0) === 0) evidenceProblems.push(item.id);
    if (item.scope === 'configuration' && item.fingerprintAtVerification && config?.fingerprint && item.fingerprintAtVerification !== config.fingerprint) stale.push(item.id);
  }
  const byTopic = new Map();
  for (const item of active.filter((x) => x.kind === 'rule' || x.kind === 'preference')) {
    const key = String(item.topic ?? '').trim().toLowerCase();
    if (!key) continue;
    byTopic.set(key, [...(byTopic.get(key) ?? []), item]);
  }
  for (const [topic, list] of byTopic) {
    if (new Set(list.map((x) => normStatement(x.statement))).size > 1) {
      const sorted = [...list].sort((a, b) => precedenceOf(b) - precedenceOf(a));
      conflicts.push({ topic, winner: sorted[0].id, items: sorted.map((x) => ({ id: x.id, precedence: precedenceOf(x), statement: x.statement })) });
    }
  }
  const counts = { total: items.length, active: active.length, disabled: items.filter((x) => x.status === 'disabled').length, superseded: items.filter((x) => x.status === 'superseded').length, stale: stale.length, pendingDrafts: listDrafts(cwd, { status: 'pending' }).length };
  return { configuration: config, counts, duplicates, conflicts, stale: [...new Set(stale)], evidenceProblems };
}

function tokens(value) {
  return new Set(String(value ?? '').toLowerCase().split(/[^a-z0-9а-яё_.-]+/i).filter((x) => x.length > 1));
}

// 1.7: ранжирование по precedence и совпадению слов запроса; черновики не выдаются.
export function queryKnowledge(cwd, query, { limit = 12, scopes, kinds } = {}) {
  const q = tokens(query);
  const config = loadConfiguration(cwd);
  const scopeSet = Array.isArray(scopes) && scopes.length ? new Set(scopes.filter((s) => ITEM_SCOPES.has(s))) : null;
  const kindSet = Array.isArray(kinds) && kinds.length ? new Set(kinds.filter((k) => ITEM_KINDS.has(k))) : null;
  const needle = String(query ?? '').trim().toLowerCase();
  const scored = [];
  for (const item of loadAllItems(cwd).filter((x) => x.status === 'active')) {
    if (scopeSet && !scopeSet.has(item.scope)) continue;
    if (kindSet && !kindSet.has(item.kind)) continue;
    const fields = [item.topic, item.title, item.statement, ...(item.tags ?? []), ...(item.appliesTo?.subsystems ?? []), ...(item.appliesTo?.objects ?? []), ...(item.appliesTo?.paths ?? [])];
    const hay = tokens(fields.join(' '));
    // Сначала релевантность (слова запроса в topic/title/statement/tags/appliesTo), затем precedence.
    let match = 0;
    for (const t of q) if (hay.has(t)) match += 5;
    if (needle && fields.some((f) => String(f ?? '').toLowerCase().includes(needle))) match += 10;
    if (match === 0 && q.size > 0) continue;
    let score = match + Math.max(0, precedenceOf(item) / 100);
    if (item.confidence === 'verified') score += 1;
    if (item.fingerprintAtVerification && config?.fingerprint && item.fingerprintAtVerification !== config.fingerprint) score -= 8;
    scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score || precedenceOf(b.item) - precedenceOf(a.item));
  const size = Math.max(1, Math.min(Number(limit) || 12, 50));
  return scored.slice(0, size).map(({ item, score }) => { const { _file, ...rest } = item; return { ...rest, _score: Number(score.toFixed(2)), _precedence: precedenceOf(item) }; });
}

export function formatKnowledgeItem(item) {
  const evidence = (item.provenance?.evidence ?? []).map((e) => (e.path ? `${e.path}${e.line ? `:${e.line}` : ''}` : e.note)).filter(Boolean);
  return [
    `### ${item.id}`,
    `- scope/kind: ${item.scope}/${item.kind}; status: ${item.status}; confidence: ${item.confidence}; precedence: ${item._precedence ?? precedenceOf(item)}`,
    `- topic: ${item.topic}${item.title && item.title !== item.topic ? ` — ${item.title}` : ''}`,
    `- statement: ${item.statement}`,
    evidence.length ? `- evidence: ${evidence.join(', ')}` : '',
  ].filter(Boolean).join('\n');
}

export function formatDraftSummary(draft, audit) {
  const lines = (draft?.proposals ?? []).map((p, i) => `${i + 1}. ${p.action}${p.targetId ? ` ${p.targetId}` : ''} [${p.scope ?? 'auto'}/${p.kind ?? '?'}] ${p.topic ?? ''}: ${p.statement || p.reason || ''}`);
  const warnings = audit?.warnings?.length ? `\nПредупреждения:\n${audit.warnings.map((x) => `- ${x}`).join('\n')}` : '';
  const errors = audit?.errors?.length ? `\nОшибки:\n${audit.errors.map((x) => `- ${x}`).join('\n')}` : '';
  const candidate = draft?.meta?.configurationCandidate ? `\nКандидат конфигурации: ${draft.meta.configurationCandidate.name} ${draft.meta.configurationCandidate.version}, изменённых файлов ${draft.meta.diff?.changed?.length ?? 0}` : '';
  return `Черновик ${draft?.id} (${draft?.status}, источник ${draft?.source})\n${lines.join('\n') || '- предложений нет'}${candidate}${warnings}${errors}`;
}

// /config update: автоматические invalidate для записей, чьи evidence/paths пересеклись с изменёнными файлами.
export function automaticInvalidations(cwd, changedPaths, { candidateVersion } = {}) {
  const changed = [...new Set(changedPaths ?? [])];
  const proposals = [];
  for (const item of loadAllItems(cwd).filter((x) => x.status === 'active')) {
    const evidencePaths = (item.provenance?.evidence ?? []).map((e) => e.path).filter(Boolean);
    const appliesPaths = item.appliesTo?.paths ?? [];
    const pathChanged = [...evidencePaths, ...appliesPaths].some((p) => changed.some((c) => pathOverlap(p, c)));
    const versionChanged = item.scope === 'configuration' && candidateVersion && item.appliesTo?.versionRange ? !versionMatches(item.appliesTo.versionRange, candidateVersion) : false;
    if (!pathChanged && !versionChanged) continue;
    const reasons = [];
    if (pathChanged) reasons.push('evidence или applicable path изменились в отпечатке конфигурации');
    if (versionChanged) reasons.push(`привязка к версии '${item.appliesTo.versionRange}' не включает ${candidateVersion}`);
    proposals.push({ action: 'invalidate', targetId: item.id, kind: item.kind, scope: item.scope, topic: item.topic, statement: item.statement, reason: reasons.join('; ') });
  }
  return proposals;
}

function carryForwardVerifiedItems(cwd, { oldFingerprint, newFingerprint, changedPaths = [], candidateVersion }) {
  if (!oldFingerprint || !newFingerprint || oldFingerprint === newFingerprint) return [];
  const carried = [];
  for (const item of loadAllItems(cwd).filter((x) => x.status === 'active' && x.scope === 'configuration' && x.confidence === 'verified')) {
    if (item.fingerprintAtVerification !== oldFingerprint) continue;
    if (item.appliesTo?.versionRange && candidateVersion && !versionMatches(item.appliesTo.versionRange, candidateVersion)) continue;
    const evidencePaths = (item.provenance?.evidence ?? []).map((e) => e.path).filter(Boolean);
    if ([...evidencePaths, ...(item.appliesTo?.paths ?? [])].some((p) => changedPaths.some((c) => pathOverlap(p, c)))) continue;
    updateExistingItem(cwd, item, { fingerprintAtVerification: newFingerprint, carriedForwardAt: now(), carriedForwardFromFingerprint: oldFingerprint });
    carried.push(item.id);
  }
  return carried;
}

// 1.5: последняя секция «## Knowledge Proposals» с fenced json-массивом.
export function parseKnowledgeProposals(text) {
  if (typeof text !== 'string') return { ok: false, errors: ['ответ модели не текст'] };
  const marker = '## Knowledge Proposals';
  const idx = text.lastIndexOf(marker);
  if (idx < 0) return { ok: false, errors: [`нет секции '${marker}'`] };
  const fenced = text.slice(idx + marker.length).match(/```json\s*([\s\S]*?)```/i);
  if (!fenced) return { ok: false, errors: ['нет блока ```json с массивом предложений'] };
  let value;
  try { value = JSON.parse(fenced[1]); } catch (error) { return { ok: false, errors: [`некорректный JSON: ${error.message}`] }; }
  if (!Array.isArray(value)) return { ok: false, errors: ['предложения должны быть массивом'] };
  const proposals = value.filter((p) => p && typeof p === 'object');
  if (proposals.length !== value.length) return { ok: false, errors: ['каждое предложение должно быть объектом'] };
  return { ok: true, proposals };
}

// Раздел 5: каркас проекта. Существующее не трогаем, ничего не удаляем, .dev.env не создаём.
function scaffoldProjectUnlocked(cwd) {
  const created = [];
  const existing = [];
  const dirs = ['src/cf', 'src/cfe', 'src/epf', 'src/erf', 'build/cf', 'build/cfe', 'build/epf', 'build/erf', 'docs/techtask',
    `${KNOWLEDGE_ROOT}/items`, `${KNOWLEDGE_ROOT}/rules/configuration`, `${KNOWLEDGE_ROOT}/rules/project`, `${KNOWLEDGE_ROOT}/drafts`, `${KNOWLEDGE_ROOT}/plans`];
  for (const rel of dirs) {
    const abs = path.join(cwd, ...rel.split('/'));
    if (fs.existsSync(abs)) { existing.push(rel); continue; }
    fs.mkdirSync(abs, { recursive: true });
    created.push(rel);
  }
  for (const [rel, text] of [
    ['docs/README.md', '# Документация проекта\n\nХраните здесь описание решений, инструкции и проверенные сведения о проекте. Исходные технические задания — в [techtask/](techtask/). Документацию можно коммитить; пароли, учётные данные и реальные `.env` сюда не копируйте.\n'],
    ['docs/techtask/README.md', '# Исходные технические задания\n\nПомещайте сюда полученные ТЗ и уточнения требований. Указывайте источник, дату и статус согласования; сохраняйте исходный документ, а выводы агента проверяйте отдельно. Не храните секреты и персональные данные.\n'],
  ]) {
    try { fs.writeFileSync(path.join(cwd, rel), text, { flag: 'wx' }); created.push(rel); }
    catch (error) { if (error.code === 'EEXIST') existing.push(rel); else throw error; }
  }
  const gitignore = path.join(cwd, '.gitignore');
  const current = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, 'utf8').replace(/^\uFEFF/, '') : '';
  const lines = current.split(/\r?\n/).map((line) => line.trim().replace(/\/+$/, ''));
  const gitignoreAdded = ['build/', '.dev.env'].filter((entry) => !lines.includes(entry.replace(/\/+$/, '')));
  if (gitignoreAdded.length) {
    const eol = current.includes('\r\n') ? '\r\n' : '\n';
    const prefix = current.length && !current.endsWith('\n') ? eol : '';
    fs.appendFileSync(gitignore, `${prefix}${gitignoreAdded.join(eol)}${eol}`);
  }
  return { created, existing, gitignore: { path: '.gitignore', added: gitignoreAdded }, recommended: { ...SCAFFOLD_RECOMMENDED_ENV } };
}

export function scaffoldProject(cwd) {
  for (const rel of ['docs', 'docs/techtask']) {
    let stat;
    try { stat = fs.lstatSync(path.join(cwd, rel)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Каркас не создан: ${rel} должен быть обычным каталогом внутри проекта, без символических ссылок.`);
  }
  return withKnowledgeLock(cwd, () => scaffoldProjectUnlocked(cwd));
}

export function formatScaffoldResult(result) {
  const env = Object.entries(result.recommended).map(([key, value]) => `${key}=${value}`).join(', ');
  return [
    result.created.length ? `Создано: ${result.created.join(', ')}.` : 'Новых каталогов нет.',
    result.existing.length ? `Уже было: ${result.existing.join(', ')}.` : '',
    result.gitignore.added.length ? `.gitignore дополнен: ${result.gitignore.added.join(', ')}.` : '.gitignore уже содержит build/ и .dev.env.',
    `Рекомендуемые значения .dev.env (файл не создаётся): ${env}.`,
  ].filter(Boolean).join('\n');
}
