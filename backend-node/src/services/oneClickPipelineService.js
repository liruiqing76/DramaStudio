/**
 * 一键成片流水线（后端编排）。
 *
 * 目标：一句话（或一段剧本）进来，成品 mp4 出去；中途关掉页面/刷新前端也不影响，
 * 因为编排完全在后端跑，进度落在 pipelines / pipeline_steps 两张表里。
 *
 * 步骤（经典分镜模式，与前端 FilmCreate.vue 的一键流水线一一对应）：
 *   create_drama → story → save_episode → characters → scenes → props
 *   → storyboard → character_images → scene_images → prop_images
 *   → storyboard_images → storyboard_videos → merge
 *
 * 容错策略：
 *   - 角色/场景/道具（含其定妆图）为 optional，失败只标 skipped，不阻断出片；
 *   - 视频模型 5xx/429/超时属于可重试错误，按退避重试；仍失败或遇到 400（参数类）
 *     则用「首帧图 + ffmpeg 推镜」生成本地兜底片段，保证最终能合成出 mp4。
 *
 * 依赖通过 deps 注入，方便单测替换全部外部服务（见 test/oneClickPipeline.test.js）。
 */
const path = require('path');
const fs = require('fs');
const validation = require('./oneClickValidation');

const STORYBOARD_IMAGE_NEGATIVE_PROMPT = [
  'collage',
  'split panels',
  'grid',
  'subtitles',
  'watermark',
  'logo',
  'plastic skin',
  'over-sharpened HDR',
  'deformed hands',
  'extra fingers',
  'duplicate face',
  'inconsistent outfit',
].join(', ');

const STEP_DEFS = [
  { id: 'create_drama', title: '创建项目', optional: false },
  { id: 'story', title: '生成剧本', optional: false },
  { id: 'save_episode', title: '保存分集剧本', optional: false },
  { id: 'characters', title: '提取角色', optional: true },
  { id: 'scenes', title: '提取场景', optional: true },
  { id: 'props', title: '提取道具', optional: true },
  { id: 'storyboard', title: '生成分镜', optional: false },
  { id: 'character_images', title: '角色定妆图', optional: true },
  { id: 'scene_images', title: '场景四视图', optional: true },
  { id: 'prop_images', title: '道具图', optional: true },
  { id: 'storyboard_images', title: '分镜首帧图', optional: false },
  { id: 'storyboard_videos', title: '分镜视频', optional: false },
  { id: 'merge', title: '合成本片', optional: false },
];

const DEFAULTS = {
  prompt: '',
  script: '',
  title: '',
  genre: '',
  style: 'realistic',
  language: '中文',
  drama_id: null,
  episode_id: null,
  episode_number: 1,
  episode_count: 1,
  storyboard_count: 8,
  shot_duration: 5,
  aspect_ratio: '16:9',
  resolution: '720p',
  text_model: null,
  image_model: null,
  video_model: null,
  max_video_attempts: 2,
  max_shots: null,
  /** 分镜视频并发生成数；串行在 503 场景下会等满 video_timeout_ms × 分镜数 */
  video_concurrency: 3,
  /** 连续多少个分镜确认失败后熔断，其余分镜直接走本地兜底 */
  video_breaker_threshold: 2,
  local_fallback_video: true,
  burn_narration_subtitles: false,
  burn_dialogue_audio: false,
  watermark_text: '',
  merge_max_width: null,
  task_timeout_ms: 5 * 60 * 1000,
  image_timeout_ms: 10 * 60 * 1000,
  /**
   * 实测 Agnes 2.5 单镜耗时 15–18 分钟（排队高峰更久）。原来 6 分钟的超时会把
   * 已经成功生成、只是还没回写的任务误判为失败，进而触发兜底或整条流水线失败。
   * 这里放宽到 25 分钟，超时只作为真正的兜底信号。
   */
  video_timeout_ms: 25 * 60 * 1000,
  merge_timeout_ms: 8 * 60 * 1000,
  poll_interval_ms: 3000,
};

class PipelineCancelled extends Error {
  constructor() {
    super('pipeline cancelled');
    this.name = 'PipelineCancelled';
  }
}

function nowIso() {
  return new Date().toISOString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJson(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (_) {
    return fallback;
  }
}

// ───────────────────────────── 依赖 ─────────────────────────────

function defaultDeps() {
  return {
    drama: () => require('./dramaService'),
    story: () => require('./storyGenerationService'),
    characters: () => require('./characterGenerationService'),
    characterLibrary: () => require('./characterLibraryService'),
    scenes: () => require('./backgroundExtractionService'),
    sceneService: () => require('./sceneService'),
    props: () => require('./propExtractionService'),
    propImage: () => require('./propImageGenerationService'),
    images: () => require('./imageService'),
    videos: () => require('./videoService'),
    fallback: () => require('./localFallbackVideoService'),
  };
}

function ensureDeps(deps) {
  const d = deps || defaultDeps();
  const resolved = {};
  for (const key of Object.keys(d)) {
    const v = d[key];
    resolved[key] = typeof v === 'function' && !v.length && !v.prototype ? v() : v;
  }
  return resolved;
}

// ───────────────────────────── 表操作 ─────────────────────────────

function insertPipeline(db, row) {
  const now = nowIso();
  const info = db.prepare(
    `INSERT INTO pipelines (drama_id, type, status, progress, config_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(row.drama_id ?? 0, row.type || 'one_click', 'pending', 0, JSON.stringify(row.config || {}), now, now);
  return info.lastInsertRowid;
}

function insertSteps(db, pipelineId) {
  const stmt = db.prepare(
    `INSERT INTO pipeline_steps (pipeline_id, step_id, status, retry_count, created_at)
     VALUES (?, ?, 'pending', 0, ?)`
  );
  for (const step of STEP_DEFS) {
    stmt.run(Number(pipelineId), step.id, nowIso());
  }
}

function updatePipeline(db, pipelineId, patch) {
  const fields = [];
  const params = [];
  for (const [k, v] of Object.entries(patch)) {
    fields.push(`${k} = ?`);
    params.push(v);
  }
  fields.push('updated_at = ?');
  params.push(nowIso());
  params.push(Number(pipelineId));
  db.prepare(`UPDATE pipelines SET ${fields.join(', ')} WHERE id = ?`).run(...params);
}

/** 往 pipelines.config_json 里写一个字段（例如 run 出来后才有 episode_id / result） */
function setConfigField(db, pipelineId, key, value) {
  const row = db.prepare('SELECT config_json FROM pipelines WHERE id = ?').get(Number(pipelineId));
  if (!row) return;
  const config = parseJson(row.config_json, {}) || {};
  config[key] = value;
  db.prepare('UPDATE pipelines SET config_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(config), nowIso(), Number(pipelineId));
}

function updateStep(db, pipelineId, stepId, patch) {
  const fields = [];
  const params = [];
  for (const [k, v] of Object.entries(patch)) {
    fields.push(`${k} = ?`);
    params.push(v);
  }
  if (!fields.length) return;
  params.push(Number(pipelineId), stepId);
  db.prepare(`UPDATE pipeline_steps SET ${fields.join(', ')} WHERE pipeline_id = ? AND step_id = ?`).run(...params);
}

function getPipelineRow(db, pipelineId) {
  return db.prepare('SELECT * FROM pipelines WHERE id = ?').get(Number(pipelineId));
}

function getStepRows(db, pipelineId) {
  return db.prepare('SELECT * FROM pipeline_steps WHERE pipeline_id = ? ORDER BY id ASC').all(Number(pipelineId));
}

// ───────────────────────────── 等待工具 ─────────────────────────────

/**
 * 轮询直到 predicate 返回真值；超时返回 {ok:false}。
 * 每轮都会检查流水线是否被取消。
 */
async function waitUntil(db, pipelineId, predicate, { timeoutMs = 300000, intervalMs = 3000, label = 'wait' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    if (isCancelled(db, pipelineId)) throw new PipelineCancelled();
    try {
      last = predicate();
    } catch (e) {
      last = null;
    }
    if (last) return { ok: true, value: last };
    if (Date.now() >= deadline) return { ok: false, label, value: last };
    await sleep(intervalMs);
  }
}

function isCancelled(db, pipelineId) {
  const row = db.prepare('SELECT status FROM pipelines WHERE id = ?').get(Number(pipelineId));
  return !!row && row.status === 'cancelled';
}

/** 异步任务轮询（角色/场景/道具/分镜/合成任务都是 async_tasks 里的 UUID 任务） */
async function waitTask(db, pipelineId, taskId, opts = {}) {
  if (taskId == null || taskId === '') return { ok: true, value: { status: 'completed' } };
  const id = String(taskId);
  const r = await waitUntil(db, pipelineId, () => {
    const row = db.prepare('SELECT status, error, message FROM async_tasks WHERE id = ? AND deleted_at IS NULL').get(id);
    // 任务记录已被清理（历史数据轮转）时视为已完成，由后续领域表校验兜底
    if (!row) return { status: 'completed' };
    if (row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled') return row;
    return null;
  }, opts);
  if (!r.ok) return { ok: false, error: `任务 ${id} 超时未结束` };
  if (r.value.status !== 'completed') {
    return { ok: false, error: r.value.error || r.value.message || `任务 ${id} 状态=${r.value.status}` };
  }
  return { ok: true, value: r.value };
}

// ───────────────────────────── 步骤实现 ─────────────────────────────

function deriveTitle(prompt) {
  const s = String(prompt || '').replace(/\s+/g, ' ').trim();
  if (!s) return '未命名短剧';
  return s.length > 18 ? `${s.slice(0, 18)}…` : s;
}

async function stepCreateDrama(ctx) {
  const { db, log, deps, opts } = ctx;
  if (opts.drama_id) {
    const drama = db.prepare('SELECT id, title FROM dramas WHERE id = ? AND deleted_at IS NULL').get(Number(opts.drama_id));
    if (!drama) throw new Error(`剧集 #${opts.drama_id} 不存在`);
    ctx.dramaId = drama.id;
    return { drama_id: drama.id, reused: true, title: drama.title };
  }
  const drama = deps.drama.createDrama(db, log, {
    title: opts.title || deriveTitle(opts.prompt),
    description: opts.prompt || null,
    genre: opts.genre || null,
    style: opts.style || 'realistic',
    metadata: { aspect_ratio: opts.aspect_ratio || '16:9' },
  });
  if (!drama || !drama.id) throw new Error('创建剧集失败');
  ctx.dramaId = drama.id;
  updatePipeline(db, ctx.pipelineId, { drama_id: drama.id });
  return { drama_id: drama.id, title: drama.title };
}

async function stepStory(ctx) {
  const { db, log, deps, opts } = ctx;
  if (opts.script && String(opts.script).trim()) {
    // 用户直接给的剧本也要验收：实测有人把模型拒稿文本当剧本贴进来，
    // 结果下游把「无法生成剧本」画成了 2 个分镜、烧掉一集的钱。
    const check = validation.validateScript(opts.script, { premise: opts.prompt, source: 'user_script' });
    if (!check.ok) {
      log.warn('OneClick: 用户剧本验收未通过', { reason: check.reason, detail: check.detail });
      throw new Error(check.reason);
    }
    return {
      source: 'user_script',
      episodes: [{ episode: 1, title: opts.episode_title || '第1集', content: String(opts.script) }],
    };
  }
  if (!opts.prompt || !String(opts.prompt).trim()) throw new Error('缺少 prompt（一句话梗概）或 script（剧本）');
  const out = await deps.story.generateStory(db, log, {
    premise: opts.prompt,
    style: opts.style,
    genre: opts.genre,
    type: opts.genre,
    episode_count: opts.episode_count || 1,
    model: opts.text_model || undefined,
    plan_first: true,
  });
  const episodes = (out && out.episodes) || [];
  if (!episodes.length || !String(episodes[0].content || '').trim()) {
    throw new Error('剧本生成失败（返回为空）');
  }

  // 验收：模型可能返回「无法生成剧本」这类拒稿说明而不是剧本。
  // 过去只判空，导致拒稿文本一路走完 13 步、烧掉 25 分钟后产出「关于失败的短片」。
  const check = validation.validateScript(episodes[0].content, { premise: opts.prompt });
  if (!check.ok) {
    log.warn('OneClick: 剧本验收未通过', { reason: check.reason, detail: check.detail });
    throw new Error(check.reason);
  }
  return { source: 'ai', episodes, validation: { ok: true, length: String(episodes[0].content).length } };
}

async function stepSaveEpisode(ctx, storyOut) {
  const { db, log, deps, opts } = ctx;
  const episodes = (storyOut && storyOut.episodes) || [];
  const payload = episodes.map((ep, i) => ({
    episode_number: Number(ep.episode) || i + 1,
    title: ep.title || `第${Number(ep.episode) || i + 1}集`,
    script_content: String(ep.content || ''),
    description: null,
    duration: 0,
  }));
  const ok = deps.drama.saveEpisodes(db, log, ctx.dramaId, { episodes: payload });
  if (!ok) throw new Error('保存分集剧本失败');
  const targetNumber = Number(opts.episode_number) || 1;
  const ep = db.prepare(
    'SELECT id, episode_number, title, script_content FROM episodes WHERE drama_id = ? AND deleted_at IS NULL ORDER BY episode_number ASC'
  ).all(ctx.dramaId).find((e) => Number(e.episode_number) === targetNumber)
    || db.prepare(
      'SELECT id, episode_number, title, script_content FROM episodes WHERE drama_id = ? AND deleted_at IS NULL ORDER BY episode_number ASC LIMIT 1'
    ).get(ctx.dramaId);
  if (!ep) throw new Error('分集记录未创建成功');
  ctx.episodeId = ep.id;
  opts.episode_id = ep.id; // 同步进内存 opts，完成时写回的 config_json 才不会被覆盖
  setConfigField(db, ctx.pipelineId, 'episode_id', ep.id);
  ctx.scriptContent = ep.script_content || '';
  return {
    episode_id: ep.id,
    episode_number: ep.episode_number,
    episodes_saved: payload.length,
    script_chars: (ep.script_content || '').length,
  };
}

async function stepCharacters(ctx) {
  const { db, log, deps, opts } = ctx;
  const before = db.prepare('SELECT count(*) n FROM characters WHERE drama_id = ? AND deleted_at IS NULL').get(ctx.dramaId).n;
  let taskId = null;
  try {
    taskId = deps.characters.generateCharacters(db, ctx.cfg, log, {
      drama_id: ctx.dramaId,
      episode_id: ctx.episodeId,
      outline: ctx.scriptContent,
      model: opts.text_model || undefined,
    });
  } catch (e) {
    throw new Error(`角色提取任务创建失败: ${e.message}`);
  }
  const r = await waitTask(db, ctx.pipelineId, taskId, { timeoutMs: opts.task_timeout_ms, intervalMs: opts.poll_interval_ms });
  if (!r.ok) throw new Error(r.error);
  const rows = db.prepare(
    'SELECT id, name FROM characters WHERE drama_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC, id ASC'
  ).all(ctx.dramaId);
  ctx.characterIds = rows.map((x) => x.id);
  return { task_id: taskId, characters: rows.length, created: rows.length - before };
}

async function stepScenes(ctx) {
  const { db, log, deps, opts } = ctx;
  let taskId = null;
  try {
    taskId = deps.scenes.extractBackgroundsForEpisode(
      db, ctx.cfg, log, ctx.episodeId, opts.text_model || undefined, opts.style, opts.language
    );
  } catch (e) {
    throw new Error(`场景提取任务创建失败: ${e.message}`);
  }
  const r = await waitTask(db, ctx.pipelineId, taskId, { timeoutMs: opts.task_timeout_ms, intervalMs: opts.poll_interval_ms });
  if (!r.ok) throw new Error(r.error);
  const rows = db.prepare(
    'SELECT id, location FROM scenes WHERE episode_id = ? AND deleted_at IS NULL ORDER BY id ASC'
  ).all(ctx.episodeId);
  ctx.sceneIds = rows.map((x) => x.id);
  return { task_id: taskId, scenes: rows.length };
}

async function stepProps(ctx) {
  const { db, log, deps, opts } = ctx;
  let taskId = null;
  try {
    taskId = deps.props.extractPropsForEpisode(db, log, ctx.episodeId, ctx.cfg);
  } catch (e) {
    throw new Error(`道具提取任务创建失败: ${e.message}`);
  }
  const r = await waitTask(db, ctx.pipelineId, taskId, { timeoutMs: opts.task_timeout_ms, intervalMs: opts.poll_interval_ms });
  if (!r.ok) throw new Error(r.error);
  const rows = db.prepare(
    'SELECT id, name FROM props WHERE episode_id = ? AND deleted_at IS NULL ORDER BY id ASC'
  ).all(ctx.episodeId);
  ctx.propIds = rows.map((x) => x.id);
  return { task_id: taskId, props: rows.length };
}

async function stepStoryboard(ctx) {
  const { db, log, deps, opts } = ctx;
  const storyboardCount = Math.max(1, Number(opts.storyboard_count) || 4);
  const shotDuration = Math.max(1, Number(opts.shot_duration) || 5);
  const out = await deps.drama.generateStoryboard(db, log, ctx.episodeId, {
    model: opts.text_model || undefined,
    style: opts.style,
    storyboard_count: storyboardCount,
    // 全片时长与单镜目标是两个不同概念：流程编排必须显式同时传入，
    // 否则分镜服务会把「每镜秒数」误当成「全片总秒数」再除以镜数。
    video_duration: storyboardCount * shotDuration,
    video_clip_duration: shotDuration,
    aspect_ratio: opts.aspect_ratio,
    include_narration: opts.include_narration !== false,
    universal_omni_storyboard: false,
  });
  const taskId = out && (out.task_id || out.taskId);
  if (taskId == null) throw new Error('分镜任务创建失败（无 task_id）');
  const r = await waitTask(db, ctx.pipelineId, taskId, { timeoutMs: opts.task_timeout_ms, intervalMs: opts.poll_interval_ms });
  if (!r.ok) throw new Error(r.error);
  const rows = db.prepare(
    'SELECT * FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL ORDER BY storyboard_number ASC, id ASC'
  ).all(ctx.episodeId);
  if (!rows.length) throw new Error('分镜生成失败（0 个分镜）');

  // 验收：剧本若被模型拒稿，分镜会把「错误提示卡片」当场景画出来。
  // 在花掉生图/生视频的钱之前，先确认分镜描述是剧情而不是拒稿说明。
  const check = validation.validateStoryboards(rows, { minCount: 1 });
  if (!check.ok) {
    log.warn('OneClick: 分镜验收未通过', { reason: check.reason, detail: check.detail });
    throw new Error(check.reason);
  }

  ctx.storyboards = rows;
  return { task_id: taskId, storyboards: rows.length, validation: { ok: true } };
}

/** 批量提交资产图任务，轮询领域表（image_url 出现=成功，error_msg 出现=失败） */
async function submitAndWaitAssetImages(ctx, targets, { kick, pollRow, label, timeoutMs }) {
  const { db, log, opts } = ctx;
  const submitted = [];
  for (const t of targets) {
    try {
      const rec = kick(t);
      if (rec) submitted.push({ target: t, rec });
    } catch (e) {
      log.warn(`OneClick: ${label} 提交失败`, { id: t.id, error: e.message });
      submitted.push({ target: t, rec: null, submitError: e.message });
    }
  }
  if (!submitted.length) return { submitted: 0, ok: 0, failed: 0, items: [] };

  const deadline = Date.now() + (timeoutMs || opts.image_timeout_ms);
  const settled = new Map();
  for (;;) {
    if (isCancelled(db, ctx.pipelineId)) throw new PipelineCancelled();
    for (const s of submitted) {
      const key = s.target.id;
      if (settled.has(key)) continue;
      if (s.submitError) {
        settled.set(key, { id: key, status: 'failed', error: s.submitError });
        continue;
      }
      const row = pollRow(s.target);
      if (!row) continue;
      if (row.image_url) settled.set(key, { id: key, status: 'completed', image_url: row.image_url });
      else if (row.error_msg) settled.set(key, { id: key, status: 'failed', error: row.error_msg });
    }
    if (settled.size >= submitted.length) break;
    if (Date.now() >= deadline) break;
    await sleep(opts.poll_interval_ms);
  }
  const items = Array.from(settled.values());
  return {
    submitted: submitted.length,
    ok: items.filter((x) => x.status === 'completed').length,
    failed: items.filter((x) => x.status === 'failed').length,
    timeout: submitted.length - items.length,
    items: items.slice(0, 6),
  };
}

async function stepCharacterImages(ctx) {
  const { db, deps, opts } = ctx;
  const rows = db.prepare(
    'SELECT id, name, polished_prompt, image_url FROM characters WHERE drama_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC, id ASC'
  ).all(ctx.dramaId);
  const targets = rows.filter((r) => !r.image_url).map((r) => ({ id: r.id, prompt: r.polished_prompt || r.name }));
  const stats = await submitAndWaitAssetImages(ctx, targets, {
    label: '角色定妆图',
    kick: (t) => {
      const out = deps.characterLibrary.generateCharacterFourViewImage(
        db,
        ctx.log,
        ctx.cfg,
        t.id,
        opts.image_model || undefined,
        opts.style
      );
      if (!out || !out.ok) throw new Error((out && out.error) || 'unknown');
      return out.image_generation || { ok: true };
    },
    pollRow: (t) => db.prepare('SELECT image_url, error_msg FROM characters WHERE id = ?').get(t.id),
    timeoutMs: opts.image_timeout_ms,
  });
  return { characters: rows.length, ...stats };
}

async function stepSceneImages(ctx) {
  const { db, deps, opts } = ctx;
  const rows = db.prepare(
    'SELECT id, location, polished_prompt, image_url FROM scenes WHERE episode_id = ? AND deleted_at IS NULL ORDER BY id ASC'
  ).all(ctx.episodeId);
  const targets = rows.filter((r) => !r.image_url).map((r) => ({ id: r.id, prompt: r.polished_prompt || r.location }));
  const stats = await submitAndWaitAssetImages(ctx, targets, {
    label: '场景四视图',
    kick: (t) => {
      const out = deps.sceneService.generateSceneFourViewImage(
        db,
        ctx.log,
        ctx.cfg,
        t.id,
        opts.image_model || undefined,
        opts.style
      );
      if (!out || !out.ok) throw new Error((out && out.error) || 'unknown');
      return out.image_generation || { ok: true };
    },
    pollRow: (t) => db.prepare('SELECT image_url, error_msg FROM scenes WHERE id = ?').get(t.id),
    timeoutMs: opts.image_timeout_ms,
  });
  return { scenes: rows.length, ...stats };
}

async function stepPropImages(ctx) {
  const { db, deps, opts } = ctx;
  const rows = db.prepare(
    'SELECT id, name, prompt, image_url FROM props WHERE episode_id = ? AND deleted_at IS NULL ORDER BY id ASC'
  ).all(ctx.episodeId);
  const targets = rows.filter((r) => !r.image_url).map((r) => ({ id: r.id, prompt: r.prompt || r.name }));
  const stats = await submitAndWaitAssetImages(ctx, targets, {
    label: '道具图',
    kick: (t) => {
      const taskId = deps.propImage.generatePropImage(db, ctx.log, t.id, {
        model: opts.image_model || undefined,
        style: opts.style,
      });
      return { task_id: taskId };
    },
    pollRow: (t) => db.prepare('SELECT image_url, error_msg FROM props WHERE id = ?').get(t.id),
    timeoutMs: opts.image_timeout_ms,
  });
  return { props: rows.length, ...stats };
}

async function stepStoryboardImages(ctx) {
  const { db, log, deps, opts } = ctx;
  const rows = db.prepare(
    'SELECT * FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL ORDER BY storyboard_number ASC, id ASC'
  ).all(ctx.episodeId);
  const targets = rows
    .map((sb) => ({
      id: sb.id,
      prompt: sb.polished_prompt || sb.image_prompt || sb.description || '',
    }))
    .filter((t) => t.prompt && !rows.find((r) => r.id === t.id).image_url);

  const created = [];
  for (const t of targets) {
    if (!t.prompt) continue;
    try {
      const rec = deps.images.create(db, log, {
        storyboard_id: t.id,
        drama_id: ctx.dramaId,
        prompt: t.prompt,
        model: opts.image_model || undefined,
        style: opts.style,
        aspect_ratio: opts.aspect_ratio,
        frame_type: undefined,
        reference_images: undefined,
        negative_prompt: STORYBOARD_IMAGE_NEGATIVE_PROMPT,
      });
      if (rec && rec.id) created.push({ storyboard_id: t.id, image_gen_id: rec.id });
    } catch (e) {
      log.warn('OneClick: 分镜图提交失败', { storyboard_id: t.id, error: e.message });
    }
  }

  const failed = [];
  if (created.length) {
    const deadline = Date.now() + opts.image_timeout_ms;
    const done = new Map();
    for (;;) {
      if (isCancelled(db, ctx.pipelineId)) throw new PipelineCancelled();
      for (const c of created) {
        if (done.has(c.image_gen_id)) continue;
        const ig = db.prepare('SELECT status, image_url, error_msg FROM image_generations WHERE id = ?').get(c.image_gen_id);
        if (!ig) continue;
        if (ig.status === 'completed' && ig.image_url) done.set(c.image_gen_id, 'ok');
        else if (ig.status === 'failed' || ig.status === 'cancelled') {
          done.set(c.image_gen_id, 'failed');
          failed.push({ storyboard_id: c.storyboard_id, error: ig.error_msg || ig.status });
        }
      }
      if (done.size >= created.length) break;
      if (Date.now() >= deadline) break;
      await sleep(opts.poll_interval_ms);
    }
  }

  const ready = db.prepare(
    'SELECT count(*) n FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL AND image_url IS NOT NULL AND image_url <> \'\''
  ).get(ctx.episodeId).n;
  const total = db.prepare(
    'SELECT count(*) n FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL'
  ).get(ctx.episodeId).n;
  if (ready === 0) throw new Error('分镜首帧图全部失败，无法继续出片');

  // 验收：image_url 有值不代表文件真的落地。空白图、下载失败、0 字节文件都会
  // 带着一个看似正常的 URL，直到生视频阶段才炸（甚至不炸，直接出黑屏）。
  // 这里逐张核对磁盘文件，把坏图提前剔掉并提示重试。
  const bad = [];
  for (const sb of rows) {
    if (!sb.image_url) continue;
    const abs = staticUrlToAbsPath(sb.image_url);
    if (!abs) continue; // 远程 URL 无法本地核对，跳过（不阻断流程）
    const chk = validation.validateImageFile(abs, { fs });
    if (!chk.ok) {
      bad.push({ storyboard_id: sb.id, reason: chk.reason });
      db.prepare('UPDATE storyboards SET image_url = NULL, updated_at = ? WHERE id = ?').run(nowIso(), sb.id);
    }
  }
  if (bad.length) {
    log.warn('OneClick: 首帧图验收剔除坏图', { count: bad.length, sample: bad.slice(0, 3) });
  }
  const usable = ready - bad.length;
  if (usable <= 0) {
    throw new Error(`分镜首帧图全部不可用（${bad.length} 张文件损坏或为空），请重试生图`);
  }
  return {
    total, ready, usable, submitted: created.length, failed: failed.length,
    bad_images: bad.length, bad_items: bad.slice(0, 5), failed_items: failed.slice(0, 5),
  };
}

/**
 * 把后端静态 URL（/static/xxx 或 http://host/static/xxx）还原成本机绝对路径。
 * 用于验收「文件是否真的存在」，而不是只看数据库里有没有 URL 字符串。
 *
 * 返回 null 表示「无法核对」——远程地址、或按约定拼出来但磁盘上找不到文件。
 * 这种情况应当跳过验收而不是判失败：验收层的职责是发现「明确坏了的东西」，
 * 不是对一切找不到的东西下结论。找不到就交给下游自然失败，避免误杀。
 */
function staticUrlToAbsPath(url) {
  const s = String(url || '').trim();
  if (!s) return null;
  let rel = s;
  const idx = rel.indexOf('/static/');
  if (idx >= 0) rel = rel.slice(idx + '/static/'.length);
  else if (/^https?:\/\//i.test(rel)) return null; // 远程资源不做本地核对
  rel = rel.replace(/^\//, '');
  if (!rel) return null;
  const loadConfig = require('../config').loadConfig;
  const cfg = loadConfig();
  const root = (cfg.storage && cfg.storage.local_path) || './data/storage';
  const storageRoot = path.isAbsolute(root) ? root : path.join(process.cwd(), root);
  const abs = path.join(storageRoot, rel.replace(/\//g, path.sep));
  return fs.existsSync(abs) ? abs : null;
}

function isTransientVideoError(msg) {
  const s = String(msg || '');
  if (!s) return true;
  if (/400|参数|invalid|not supported|不支持|内容审核|sensitive/i.test(s)) return false;
  return /50[0234]|429|timeout|超时|ECONN|fetch failed|network|限流|rate limit/i.test(s);
}

function selectShotsForVideo(rows, maxShots) {
  const available = (Array.isArray(rows) ? rows : []).filter((r) => r && r.image_url);
  const limit = Number(maxShots);
  if (Number.isFinite(limit) && limit > 0 && available.length > limit) {
    throw new Error(`可用首帧分镜 ${available.length} 个，超过 max_shots=${limit}；为保证故事完整，禁止静默丢弃后续分镜`);
  }
  return available;
}

async function stepStoryboardVideos(ctx) {
  const { db, log, deps, opts } = ctx;
  const rows = db.prepare(
    'SELECT * FROM storyboards WHERE episode_id = ? AND deleted_at IS NULL ORDER BY storyboard_number ASC, id ASC'
  ).all(ctx.episodeId);
  const shots = selectShotsForVideo(rows, opts.max_shots);
  if (!shots.length) throw new Error('没有可用首帧图的分镜，无法生成视频');

  const concurrency = Math.max(1, Math.min(Number(opts.video_concurrency) || 3, shots.length));
  const attempts = Math.max(1, Number(opts.max_video_attempts) || 1);
  // 上游连续失败时熔断：一旦有 N 个分镜确认「非暂时性失败/超时」，其余分镜不再等待模型，
  // 直接走本地兜底。避免 503 场景下每个分镜各等满 video_timeout_ms（串行时可达数十分钟）。
  const breakerThreshold = Math.max(1, Number(opts.video_breaker_threshold) || 2);
  let hardFailures = 0;
  let tripped = false;

  const results = new Array(shots.length);

  async function processShot(sb, index) {
    const duration = Number(sb.duration) || Number(opts.shot_duration) || 5;
    let doneRow = null;
    let lastError = null;

    if (!tripped) {
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        if (tripped) { lastError = lastError || '上游熔断，跳过模型生成'; break; }
        if (isCancelled(db, ctx.pipelineId)) throw new PipelineCancelled();
        let rec;
        try {
          rec = deps.videos.createGeneration(db, log, {
            drama_id: ctx.dramaId,
            storyboard_id: sb.id,
            prompt: sb.video_prompt || sb.polished_prompt || sb.image_prompt || sb.description || '',
            style: opts.style,
            aspect_ratio: opts.aspect_ratio,
            resolution: opts.resolution,
            duration,
            image_url: sb.image_url,
            first_frame_url: sb.image_url,
            model: opts.video_model || undefined,
          });
        } catch (e) {
          lastError = e.message;
          break;
        }
        const r = await waitUntil(db, ctx.pipelineId, () => {
          const row = db.prepare(
            'SELECT status, video_url, local_path, error_msg FROM video_generations WHERE id = ?'
          ).get(Number(rec.id));
          if (!row) return null;
          if (row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled') return row;
          return null;
        }, { timeoutMs: opts.video_timeout_ms, intervalMs: opts.poll_interval_ms, label: 'video' });

        if (r.ok && r.value.status === 'completed' && r.value.video_url) {
          doneRow = r.value;
          break;
        }
        lastError = r.ok ? (r.value.error_msg || `status=${r.value.status}`) : '视频生成超时';
        const transient = isTransientVideoError(lastError);
        if (!transient) break;
        if (attempt >= attempts) break;
        log.warn('OneClick: 视频失败，退避重试', { storyboard_id: sb.id, attempt, error: lastError });
        await sleep(2000 * attempt);
      }
    } else {
      lastError = '上游视频服务熔断，直接使用本地兜底';
    }

    if (doneRow) {
      const url = doneRow.local_path && ctx.baseUrl
        ? `${ctx.baseUrl.replace(/\/$/, '')}/${String(doneRow.local_path).replace(/^\//, '')}`
        : doneRow.video_url;
      db.prepare('UPDATE storyboards SET video_url = ?, local_path = ?, updated_at = ? WHERE id = ?')
        .run(url, doneRow.local_path || null, nowIso(), sb.id);
      results[index] = { storyboard_id: sb.id, source: 'model', url, local_path: doneRow.local_path || null };
      return;
    }

    // 记录硬失败并判断是否熔断
    hardFailures += 1;
    if (!tripped && hardFailures >= breakerThreshold) {
      tripped = true;
      log.warn('OneClick: 视频上游连续失败，触发熔断，剩余分镜改用本地兜底', {
        hardFailures, threshold: breakerThreshold,
      });
    }

    // 视频模型不可用 → 首帧推镜兜底
    if (!opts.local_fallback_video) {
      results[index] = { storyboard_id: sb.id, source: 'none', error: lastError };
      return;
    }
    try {
      const fb = await deps.fallback.buildFallbackClip({
        db,
        log,
        imageUrl: sb.image_url,
        durationSec: duration,
        aspectRatio: opts.aspect_ratio,
        resolution: opts.resolution,
        dramaId: ctx.dramaId,
        baseUrl: ctx.baseUrl,
        tag: `sb${sb.id}`,
      });
      if (fb.ok) {
        db.prepare('UPDATE storyboards SET video_url = ?, local_path = ?, updated_at = ? WHERE id = ?')
          .run(fb.url, fb.local_path, nowIso(), sb.id);
        results[index] = { storyboard_id: sb.id, source: 'fallback_kenburns', url: fb.url, local_path: fb.local_path, video_error: lastError };
      } else {
        results[index] = { storyboard_id: sb.id, source: 'none', error: lastError, fallback_error: fb.error };
      }
    } catch (e) {
      results[index] = { storyboard_id: sb.id, source: 'none', error: lastError, fallback_error: e.message };
    }
  }

  // 并发执行，带取消感知
  let cursor = 0;
  async function worker() {
    for (;;) {
      const i = cursor++;
      if (i >= shots.length) return;
      if (isCancelled(db, ctx.pipelineId)) throw new PipelineCancelled();
      await processShot(shots[i], i);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const okResults = results.filter(Boolean);
  let okCount = okResults.filter((r) => r.url).length;

  // 超时误判补救：上游视频服务排队较久时，轮询窗口结束后任务仍可能陆续完成。
  // 这里在判定失败前做一次「迟到的成功」复核，把已完成但尚未回写 storyboards 的结果认领回来。
  if (okCount === 0) {
    const recovered = [];
    for (const sb of shots) {
      const row = db.prepare(
        "SELECT video_url, local_path FROM video_generations WHERE storyboard_id = ? AND status = 'completed' AND video_url IS NOT NULL AND deleted_at IS NULL ORDER BY id DESC LIMIT 1"
      ).get(sb.id);
      if (!row) continue;
      const url = row.local_path && ctx.baseUrl
        ? `${ctx.baseUrl.replace(/\/$/, '')}/${String(row.local_path).replace(/^\//, '')}`
        : row.video_url;
      db.prepare('UPDATE storyboards SET video_url = ?, local_path = ?, updated_at = ? WHERE id = ?')
        .run(url, row.local_path || null, nowIso(), sb.id);
      recovered.push({ storyboard_id: sb.id, source: 'model_late', url });
    }
    if (recovered.length) {
      log.info('OneClick: 轮询超时后认领迟到的视频结果', { count: recovered.length });
      for (const r of recovered) {
        const idx = shots.findIndex((s) => s.id === r.storyboard_id);
        if (idx >= 0) results[idx] = r;
      }
      const merged = results.filter(Boolean);
      okResults.length = 0;
      okResults.push(...merged);
      okCount = okResults.filter((r) => r.url).length;
    }
  }

  if (okCount === 0) {
    // 把兜底失败的真实原因带出来，否则用户只能看到「都失败」这种无从下手的结论
    const firstErr = okResults.find((r) => r && r.error) || {};
    const fbErr = firstErr.fallback_error ? `；兜底失败：${firstErr.fallback_error}` : '';
    const modelErr = firstErr.error ? `；模型错误：${String(firstErr.error).slice(0, 160)}` : '';
    throw new Error(`所有分镜均无视频（模型与本地兜底都失败）${modelErr}${fbErr}`);
  }

  // 验收：有 video_url 不等于有可播放文件。模型偶尔返回 0 字节或编码损坏的 mp4，
  // 这种片段会在合成阶段把整条成片搞坏（或合成出无法播放的文件）。
  // 这里逐条核对磁盘文件，坏片段退回给兜底重做。
  let repaired = 0;
  for (const item of okResults) {
    if (!item.url) continue;
    const abs = staticUrlToAbsPath(item.local_path || item.url);
    if (!abs) continue;
    const chk = validation.validateVideoFile(abs, { fs });
    if (chk.ok) continue;
    log.warn('OneClick: 视频片段验收未通过，改用本地兜底', { storyboard_id: item.storyboard_id, reason: chk.reason });
    const sb = shots.find((s) => s.id === item.storyboard_id);
    if (!sb) continue;
    try {
      const fb = await deps.fallback.buildFallbackClip({
        db, log, imageUrl: sb.image_url, durationSec: Number(sb.duration) || Number(opts.shot_duration) || 5,
        aspectRatio: opts.aspect_ratio, resolution: opts.resolution, dramaId: ctx.dramaId, baseUrl: ctx.baseUrl,
        tag: `sb${sb.id}_repair`,
      });
      if (fb.ok) {
        db.prepare('UPDATE storyboards SET video_url = ?, local_path = ?, updated_at = ? WHERE id = ?')
          .run(fb.url, fb.local_path, nowIso(), sb.id);
        item.url = fb.url;
        item.local_path = fb.local_path;
        item.source = 'fallback_kenburns';
        item.repaired_from = chk.reason;
        repaired += 1;
      } else {
        item.url = null;
        item.error = `视频验收失败且兜底重做失败：${fb.error}`;
      }
    } catch (e) {
      item.url = null;
      item.error = `视频验收失败且兜底抛错：${e.message}`;
    }
  }

  const finalCount = okResults.filter((r) => r && r.url).length;
  if (finalCount === 0) {
    const firstErr = okResults.find((r) => r && r.error) || {};
    throw new Error(`所有分镜视频验收均不可用${firstErr.error ? `；${String(firstErr.error).slice(0, 160)}` : ''}`);
  }

  return {
    shots: shots.length,
    with_video: finalCount,
    from_model: okResults.filter((r) => r.source === 'model' || r.source === 'model_late').length,
    from_fallback: okResults.filter((r) => r.source === 'fallback_kenburns').length,
    repaired,
    breaker_tripped: tripped,
    items: okResults,
  };
}

async function stepMerge(ctx) {
  const { db, log, deps, opts } = ctx;
  const out = deps.drama.finalizeEpisode(db, log, ctx.episodeId, ctx.baseUrl, {
    burn_narration_subtitles: !!opts.burn_narration_subtitles,
    burn_dialogue_audio: !!opts.burn_dialogue_audio,
    watermark_text: opts.watermark_text || '',
  });
  if (!out) throw new Error('剧集不存在，无法合成');
  if (!out.merge_id) throw new Error(out.message || '没有可合成的视频片段');

  const r = await waitUntil(db, ctx.pipelineId, () => {
    const row = db.prepare('SELECT status, merged_url, duration, error_msg FROM video_merges WHERE id = ?').get(Number(out.merge_id));
    if (!row) return null;
    if (row.merged_url) return row;
    if (row.status === 'failed' || row.status === 'error') return row;
    return null;
  }, { timeoutMs: opts.merge_timeout_ms, intervalMs: opts.poll_interval_ms, label: 'merge' });

  if (!r.ok) throw new Error('合成超时（视频合并未完成）');
  const row = r.value;
  if (!row.merged_url) throw new Error(row.error_msg || '合成失败');
  const url = ctx.baseUrl && !/^https?:\/\//i.test(row.merged_url)
    ? `${ctx.baseUrl.replace(/\/$/, '')}/${String(row.merged_url).replace(/^\//, '')}`
    : row.merged_url;

  // 最后一道验收：成片必须真的可播放。前面每一步都可能是「假成功」，
  // 这里用 ffprobe 确认能读出时长——这是交付给用户的唯一凭证。
  const abs = staticUrlToAbsPath(row.merged_url);
  if (abs) {
    const chk = validation.validateVideoFile(abs, {
      fs,
      probeDuration: (p) => {
        try {
          const { getFfprobePath } = require('../utils/ffmpegPath');
          const { spawnSync } = require('child_process');
          const rr = spawnSync(getFfprobePath(), [
            '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', p,
          ], { encoding: 'utf8', timeout: 15000 });
          if (rr.status !== 0) return null;
          const d = parseFloat(String(rr.stdout || '').trim());
          return Number.isFinite(d) ? d : null;
        } catch (_) { return null; }
      },
    });
    if (!chk.ok) {
      log.error('OneClick: 成片验收未通过', { reason: chk.reason, url });
      throw new Error(`成片验收未通过：${chk.reason}`);
    }
    log.info('OneClick: 成片验收通过', { duration: chk.duration, size: chk.size });
  }

  ctx.result = {
    merge_id: out.merge_id,
    episode_id: ctx.episodeId,
    drama_id: ctx.dramaId,
    merged_url: url,
    duration: row.duration || null,
    scenes_count: out.scenes_count || null,
  };
  return ctx.result;
}

// ───────────────────────────── 编排 ─────────────────────────────

async function runStep(ctx, step, index) {
  const { db } = ctx;
  const total = STEP_DEFS.length;
  updateStep(db, ctx.pipelineId, step.id, {
    status: 'running',
    started_at: nowIso(),
    error_msg: null,
  });
  updatePipeline(db, ctx.pipelineId, { status: 'running', progress: Math.round((index / total) * 100) });

  const startedAt = Date.now();
  try {
    const fn = STEP_HANDLERS[step.id];
    const output = await fn(ctx);
    updateStep(db, ctx.pipelineId, step.id, {
      status: 'completed',
      finished_at: nowIso(),
      output_json: JSON.stringify({ ...output, duration_ms: Date.now() - startedAt }),
    });
    return { ok: true, output };
  } catch (e) {
    if (e instanceof PipelineCancelled) throw e;
    const status = step.optional ? 'skipped' : 'failed';
    updateStep(db, ctx.pipelineId, step.id, {
      status,
      finished_at: nowIso(),
      error_msg: String(e.message || e).slice(0, 500),
    });
    if (step.optional) return { ok: false, skipped: true, error: e.message };
    throw e;
  }
}

const STEP_HANDLERS = {
  create_drama: (ctx) => stepCreateDrama(ctx),
  story: async (ctx) => {
    const out = await stepStory(ctx);
    ctx.storyOut = out;
    return { source: out.source, episodes: out.episodes.length };
  },
  save_episode: (ctx) => stepSaveEpisode(ctx, ctx.storyOut),
  characters: (ctx) => stepCharacters(ctx),
  scenes: (ctx) => stepScenes(ctx),
  props: (ctx) => stepProps(ctx),
  storyboard: (ctx) => stepStoryboard(ctx),
  character_images: (ctx) => stepCharacterImages(ctx),
  scene_images: (ctx) => stepSceneImages(ctx),
  prop_images: (ctx) => stepPropImages(ctx),
  storyboard_images: (ctx) => stepStoryboardImages(ctx),
  storyboard_videos: (ctx) => stepStoryboardVideos(ctx),
  merge: (ctx) => stepMerge(ctx),
};

/**
 * 执行整条流水线（供后台任务调用，也可在测试里直接 await）。
 */
async function runPipeline(db, log, cfg, pipelineId, optsInput, depsInput) {
  const deps = ensureDeps(depsInput);
  const row = getPipelineRow(db, pipelineId);
  if (!row) throw new Error(`流水线 #${pipelineId} 不存在`);
  const opts = { ...DEFAULTS, ...parseJson(row.config_json, {}), ...(optsInput || {}) };
  const ctx = {
    db,
    log,
    cfg,
    deps,
    pipelineId,
    opts,
    dramaId: Number(opts.drama_id) || null,
    episodeId: null,
    baseUrl: (cfg && cfg.storage && cfg.storage.base_url) || '',
    scriptContent: '',
    storyOut: null,
    result: null,
  };

  const startedAt = nowIso();
  try {
    for (let i = 0; i < STEP_DEFS.length; i += 1) {
      const step = STEP_DEFS[i];
      if (isCancelled(db, pipelineId)) throw new PipelineCancelled();
      const r = await runStep(ctx, step, i);
      if (!r.ok && step.optional) {
        log.warn('OneClick: 可选步骤跳过', { step: step.id, error: r.error });
      }
    }
    updatePipeline(db, pipelineId, {
      status: 'completed',
      progress: 100,
      error_msg: null,
      config_json: JSON.stringify({ ...opts, result: ctx.result, started_at: startedAt, finished_at: nowIso() }),
    });
    log.info('OneClick: 流水线完成', { pipeline_id: pipelineId, merged_url: ctx.result && ctx.result.merged_url });
    return ctx.result;
  } catch (e) {
    if (e instanceof PipelineCancelled) {
      updatePipeline(db, pipelineId, { status: 'cancelled', error_msg: '已取消' });
      return null;
    }
    log.error('OneClick: 流水线失败', { pipeline_id: pipelineId, error: e.message });
    updatePipeline(db, pipelineId, { status: 'failed', error_msg: String(e.message || e).slice(0, 500) });
    return null;
  }
}

/**
 * 启动一键成片（立即返回，后台继续跑）。
 * @returns {{pipeline_id:number, drama_id:number|null, steps:Array<{id:string,title:string}>}}
 */
function startPipeline(db, log, cfg, body = {}, depsInput) {
  const opts = { ...DEFAULTS, ...body };
  if (!opts.prompt && !opts.script && !opts.drama_id) {
    throw new Error('缺少 prompt（一句话梗概）或 script（剧本正文）或 drama_id（已有项目）');
  }

  // pipelines.drama_id 是外键且 NOT NULL：剧集必须先落库，流水线才能建起来
  const deps = ensureDeps(depsInput || defaultDeps());
  let dramaId = opts.drama_id ? Number(opts.drama_id) : 0;
  if (dramaId) {
    const exists = db.prepare('SELECT id FROM dramas WHERE id = ? AND deleted_at IS NULL').get(dramaId);
    if (!exists) throw new Error(`剧集 #${dramaId} 不存在`);
  } else {
    const drama = deps.drama.createDrama(db, log, {
      title: opts.title || deriveTitle(opts.prompt),
      description: opts.prompt || null,
      genre: opts.genre || null,
      style: opts.style || 'realistic',
      metadata: { aspect_ratio: opts.aspect_ratio || '16:9' },
    });
    if (!drama || !drama.id) throw new Error('创建剧集失败');
    dramaId = Number(drama.id);
    opts.drama_id = dramaId;
  }

  const pipelineId = insertPipeline(db, {
    drama_id: dramaId,
    type: 'one_click',
    config: opts,
  });
  insertSteps(db, pipelineId);

  setImmediate(() => {
    runPipeline(db, log, cfg, pipelineId, opts, deps).catch((err) => {
      log.error('OneClick: runPipeline 异常', { pipeline_id: pipelineId, error: err.message });
      try {
        updatePipeline(db, pipelineId, { status: 'failed', error_msg: String(err.message || err).slice(0, 500) });
      } catch (_) {}
    });
  });

  return {
    pipeline_id: Number(pipelineId),
    drama_id: dramaId,
    steps: STEP_DEFS.map((s) => ({ id: s.id, title: s.title, optional: !!s.optional })),
  };
}

function cancelPipeline(db, log, pipelineId) {
  const row = getPipelineRow(db, pipelineId);
  if (!row) return null;
  if (row.status === 'completed' || row.status === 'failed') return row;
  updatePipeline(db, pipelineId, { status: 'cancelled', error_msg: '已取消' });
  return getPipelineRow(db, pipelineId);
}

/** 查询进度：流水线 + 各步骤 */
function getStatus(db, pipelineId) {
  const row = getPipelineRow(db, pipelineId);
  if (!row) return null;
  const config = parseJson(row.config_json, {});
  const steps = getStepRows(db, pipelineId).map((s) => ({
    step_id: s.step_id,
    title: (STEP_DEFS.find((d) => d.id === s.step_id) || {}).title || s.step_id,
    optional: !!(STEP_DEFS.find((d) => d.id === s.step_id) || {}).optional,
    status: s.status,
    retry_count: s.retry_count || 0,
    started_at: s.started_at || null,
    finished_at: s.finished_at || null,
    error_msg: s.error_msg || null,
    output: parseJson(s.output_json, null),
  }));
  return {
    pipeline_id: row.id,
    type: row.type,
    status: row.status,
    progress: row.progress,
    drama_id: row.drama_id || null,
    episode_id: config.episode_id || null,
    error_msg: row.error_msg || null,
    result: config.result || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    steps,
  };
}

function listPipelines(db, query = {}) {
  let sql = 'SELECT * FROM pipelines WHERE 1=1';
  const params = [];
  if (query.drama_id) {
    sql += ' AND drama_id = ?';
    params.push(Number(query.drama_id));
  }
  if (query.status) {
    sql += ' AND status = ?';
    params.push(query.status);
  }
  sql += ' ORDER BY id DESC LIMIT ?';
  params.push(Math.min(100, Number(query.limit) || 20));
  return db.prepare(sql).all(...params).map((row) => {
    const config = parseJson(row.config_json, {});
    return {
      pipeline_id: row.id,
      drama_id: row.drama_id || null,
      status: row.status,
      progress: row.progress,
      error_msg: row.error_msg || null,
      merged_url: (config.result && config.result.merged_url) || null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });
}

module.exports = {
  STEP_DEFS,
  DEFAULTS,
  startPipeline,
  runPipeline,
  getStatus,
  listPipelines,
  cancelPipeline,
  defaultDeps,
  // 便于单测
  _internal: { waitUntil, waitTask, isTransientVideoError, ensureDeps, selectShotsForVideo },
};
