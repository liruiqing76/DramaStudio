/**
 * 一句话成片（一键到底）编排逻辑验证。
 *
 * 用桩依赖替代真实 AI 调用，只验证流水线的编排正确性：
 * 建剧 → 剧本 → 存集 → 抽角色/场景/道具 → 分镜 → 定妆图/分镜图 → 分镜视频 → 合并，
 * 13 步状态机、进度、产物与兜底路径。另用一个用例验证「视频模型失败 → 本地首帧推镜」的真实 ffmpeg 渲染。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { getFfmpegPath } = require('../src/utils/ffmpegPath');
const oneClickPipelineService = require('../src/services/oneClickPipelineService');
const localFallbackVideoService = require('../src/services/localFallbackVideoService');
const dramaService = require('../src/services/dramaService');

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'drama-oneclick-'));
const logStub = { info: () => {}, warn: () => {}, error: (...a) => console.log('[warn]', ...a), debug: () => {} };
const now = () => new Date().toISOString();

function makeDb() {
  const Database = require('better-sqlite3');
  const db = new Database(path.join(TEST_ROOT, `test-${Math.random().toString(36).slice(2)}.db`));
  const { runMigrationsAndEnsure } = require('../src/db/migrate.js');
  runMigrationsAndEnsure(db);
  return db;
}

function completedTask(db, type) {
  const id = `task-${Math.random().toString(36).slice(2)}`;
  db.prepare(
    `INSERT INTO async_tasks (id, type, status, progress, message, resource_id, created_at, updated_at, completed_at)
     VALUES (?, ?, 'completed', 100, '', '', ?, ?, ?)`
  ).run(id, type, now(), now(), now());
  return id;
}

function stubDeps(db, {
  failVideo = false,
  imageUrl = null,
  onStoryboardOptions = null,
  onStoryOptions = null,
  onImageOptions = null,
  onVideoOptions = null,
} = {}) {
  const insert = (sql, ...args) => db.prepare(sql).run(...args);
  return {
    drama: {
      createDrama: dramaService.createDrama,
      saveEpisodes: dramaService.saveEpisodes,
      generateStoryboard: (db2, log, episodeId, opts) => {
        if (onStoryboardOptions) onStoryboardOptions(opts);
        for (let i = 1; i <= opts.storyboard_count; i += 1) {
          insert(
            `INSERT INTO storyboards (episode_id, storyboard_number, image_prompt, video_prompt, description, duration, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'done', ?, ?)`,
            episodeId, i, `画面 ${i}`, `镜头 ${i} 运动描述`, `分镜 ${i} 描述`, opts.video_duration || 5, now(), now()
          );
        }
        return { task_id: completedTask(db2, 'storyboard_generation') };
      },
      finalizeEpisode: (db2, log, episodeId, baseUrl, opts) => {
        const info = insert(
          `INSERT INTO video_merges (episode_id, drama_id, title, provider, model, status, task_id, merge_options, merged_url, duration, completed_at, created_at)
           VALUES (?, (SELECT drama_id FROM episodes WHERE id = ?), '第1集', 'ffmpeg', '', 'completed', NULL, ?, '/storage/merged.mp4', 10, ?, ?)`,
          episodeId, episodeId, JSON.stringify(opts), now(), now()
        );
        return { merge_id: Number(info.lastInsertRowid), task_id: null, scenes_count: 2, message: 'ok' };
      },
    },
    story: {
      generateStory: async (_db, _log, body) => {
        if (onStoryOptions) onStoryOptions(body);
        return {
          episodes: [
            { episode: 1, title: '第1集', content: '主角推门而入，环顾四周，深吸一口气，决定在这张桌上找到答案。'.repeat(3) },
          ],
        };
      },
    },
    characters: {
      generateCharacters: (db2, cfg, log, { drama_id }) => {
        insert(
          `INSERT INTO characters (drama_id, name, role, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
          drama_id, '林知夏', '主角', '短发、穿深蓝外套', now(), now()
        );
        return completedTask(db2, 'character_extraction');
      },
    },
    characterLibrary: {
      generateCharacterFourViewImage: (db2, log, cfg, id) => {
        db2.prepare('UPDATE characters SET image_url = ?, updated_at = ? WHERE id = ?').run(`/storage/c${id}.jpg`, now(), id);
        return { ok: true, image_generation: { id: 1 } };
      },
    },
    scenes: {
      extractBackgroundsForEpisode: (db2, cfg, log, episodeId) => {
        insert(
          `INSERT INTO scenes (drama_id, episode_id, location, prompt, created_at, updated_at)
           VALUES ((SELECT drama_id FROM episodes WHERE id = ?), ?, ?, ?, ?, ?)`,
          episodeId, episodeId, '老宅堂屋', '冷调、暖光', now(), now()
        );
        return completedTask(db2, 'scene_extraction');
      },
    },
    sceneService: {
      generateSceneFourViewImage: (db2, log, cfg, id) => {
        db2.prepare('UPDATE scenes SET image_url = ?, updated_at = ? WHERE id = ?').run(`/storage/s${id}.jpg`, now(), id);
        return { ok: true, image_generation: { id: 1 } };
      },
    },
    props: {
      extractPropsForEpisode: (db2, log, episodeId) => {
        insert(
          `INSERT INTO props (drama_id, episode_id, name, type, prompt, created_at, updated_at)
           VALUES ((SELECT drama_id FROM episodes WHERE id = ?), ?, ?, ?, ?, ?, ?)`,
          episodeId, episodeId, '铜钥匙', '道具', '古铜色、有磨损', now(), now()
        );
        return completedTask(db2, 'prop_extraction');
      },
    },
    propImage: {
      generatePropImage: (db2, log, id) => {
        db2.prepare('UPDATE props SET image_url = ?, updated_at = ? WHERE id = ?').run(`/storage/p${id}.jpg`, now(), id);
        return `task-prop-${id}`;
      },
    },
    images: {
      // 模拟真实 imageService.create：写 image_generations 记录，并在完成后回写 storyboards.image_url
      create: (db2, log, body) => {
        if (onImageOptions) onImageOptions(body);
        const url = imageUrl || `/storage/sb${body.storyboard_id}.jpg`;
        const row = insert(
          `INSERT INTO image_generations (storyboard_id, drama_id, prompt, status, image_url, created_at, updated_at, completed_at)
           VALUES (?, ?, ?, 'completed', ?, ?, ?, ?)`,
          body.storyboard_id, body.drama_id || 0, body.prompt || '', url, now(), now(), now()
        );
        db2.prepare('UPDATE storyboards SET image_url = ?, updated_at = ? WHERE id = ?').run(url, now(), body.storyboard_id);
        return { id: Number(row.lastInsertRowid), task_id: null, status: 'completed' };
      },
    },
    videos: {
      createGeneration: (db2, log, body) => {
        if (onVideoOptions) onVideoOptions(body);
        insert(
          `INSERT INTO video_generations (drama_id, storyboard_id, provider, model, prompt, status, video_url, duration, aspect_ratio, created_at, updated_at, completed_at, error_msg)
           VALUES (?, ?, 'stub', '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          body.drama_id, body.storyboard_id, body.prompt,
          failVideo ? 'failed' : 'completed',
          failVideo ? null : '/storage/v.mp4', 5, body.aspect_ratio || '16:9', now(), now(), now(),
          failVideo ? 'Agnes视频请求失败: 503' : null
        );
        const row = db2.prepare('SELECT id FROM video_generations ORDER BY id DESC LIMIT 1').get();
        return { id: row.id, task_id: null, status: failVideo ? 'failed' : 'processing' };
      },
    },
    // 视频模型失败时走真实本地兜底（见第二个用例）；本用例中直接用桩
    fallback: failVideo
      ? { buildFallbackClip: localFallbackVideoService.buildFallbackClip }
      : { buildFallbackClip: async () => ({ ok: false, error: 'should not be called' }) },
  };
}

function makeCfg() {
  return { storage: { local_path: TEST_ROOT, base_url: '/static/storage' } };
}

async function runHappyPath() {
  const db = makeDb();
  const cfg = makeCfg();
  let storyboardOptions = null;
  let storyOptions = null;
  const imageOptions = [];
  const videoOptions = [];
  const opts = {
    prompt: '深夜，女孩推开老宅的门，找到父亲留下的最后一封信。',
    episode_count: 1,
    storyboard_count: 2,
    shot_duration: 5,
    aspect_ratio: '16:9',
    resolution: '720p',
    image_model: 'test-strong-image',
    video_model: 'test-strong-video',
    text_model: 'test-strong-text',
    style: 'realistic',
    local_fallback_video: false,
    merge_timeout_ms: 20000,
    poll_interval_ms: 20,
  };
  const started = oneClickPipelineService.startPipeline(
    db,
    logStub,
    cfg,
    opts,
    stubDeps(db, {
      onStoryboardOptions: (value) => { storyboardOptions = value; },
      onStoryOptions: (value) => { storyOptions = value; },
      onImageOptions: (value) => { imageOptions.push(value); },
      onVideoOptions: (value) => { videoOptions.push(value); },
    })
  );
  const pipelineId = started.pipeline_id;
  assert.ok(pipelineId > 0, 'pipeline_id 应为正整数');
  assert.strictEqual(started.steps.length, 13, '应有 13 个步骤');

  const status = await new Promise((resolve) => {
    const tick = () => {
      const s = oneClickPipelineService.getStatus(db, pipelineId);
      if (s.status === 'completed' || s.status === 'failed') resolve(s);
      else setTimeout(tick, 30);
    };
    tick();
  });

  assert.strictEqual(status.status, 'completed', `流水线应完成：${status.error_msg || ''}`);
  assert.strictEqual(storyOptions.plan_first, true, '一键成片应先制定故事计划，再生成正文');
  assert.strictEqual(storyOptions.model, 'test-strong-text');
  assert.ok(imageOptions.length >= 2, '每个分镜首帧应提交生图');
  assert.match(imageOptions[0].negative_prompt, /collage|split panels|plastic skin/i);
  assert.strictEqual(imageOptions[0].model, 'test-strong-image');
  assert.ok(videoOptions.length >= 2);
  assert.strictEqual(videoOptions[0].model, 'test-strong-video');
  assert.strictEqual(storyboardOptions.video_clip_duration, 5, '单镜目标时长应保持为界面的 5 秒');
  assert.strictEqual(storyboardOptions.video_duration, 10, '全片规划时长应为 2 镜 × 5 秒 = 10 秒');
  assert.strictEqual(storyboardOptions.model, 'test-strong-text');
  assert.strictEqual(status.progress, 100);
  assert.ok(status.drama_id, '应创建剧集');
  assert.ok(status.episode_id, '应创建分集');

  const failed = status.steps.filter((s) => s.status === 'failed');
  assert.deepStrictEqual(failed.map((s) => s.step_id), [], `不应有失败步骤：${failed.map((s) => s.error_msg).join(';')}`);
  const completed = status.steps.filter((s) => s.status === 'completed');
  assert.strictEqual(completed.length, 13, '13 步都应完成');

  const out = status.steps.find((s) => s.step_id === 'storyboard_videos').output;
  assert.ok(out && out.with_video >= 1, '应至少有 1 个分镜视频');
  assert.ok(status.result && status.result.merged_url, '应返回成品视频地址');
  assert.ok(status.result.merged_url.endsWith('/storage/merged.mp4'), `成品地址应拼上存储基址，实际：${status.result.merged_url}`);

  const merged = status.steps.find((s) => s.step_id === 'merge').output;
  assert.strictEqual(merged.merge_id > 0, true);
  console.log('  一键成片产出：', status.result.merged_url);
  db.close();
}

async function runVideoFallback() {
  const db = makeDb();
  const cfg = makeCfg();
  // 造一张真实首帧图
  const imgPath = path.join(TEST_ROOT, 'frame.jpg');
  const ffmpeg = getFfmpegPath();
  const gen = spawnSync(ffmpeg, [
    '-y', '-f', 'lavfi', '-i', 'color=c=0x3366aa:s=640x360:r=24:d=1',
    '-frames:v', '1', imgPath,
  ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  assert.strictEqual(gen.status, 0, '造图失败: ' + gen.stderr?.slice(-200));

  const opts = {
    prompt: '测试一句话成片：视频模型不可用时的本地兜底。',
    storyboard_count: 1,
    local_fallback_video: true,
    max_video_attempts: 1,
    image_timeout_ms: 10000,
    poll_interval_ms: 20,
  };
  const started = oneClickPipelineService.startPipeline(db, logStub, cfg, opts, stubDeps(db, { failVideo: true, imageUrl: imgPath }));
  const pipelineId = started.pipeline_id;

  const status = await new Promise((resolve) => {
    const tick = () => {
      const s = oneClickPipelineService.getStatus(db, pipelineId);
      if (s.status === 'completed' || s.status === 'failed') resolve(s);
      else setTimeout(tick, 30);
    };
    tick();
  });

  assert.strictEqual(status.status, 'completed', `兜底流水线应完成：${status.error_msg || ''}`);
  const videoOut = status.steps.find((s) => s.step_id === 'storyboard_videos').output;
  assert.ok(videoOut, '应有分镜视频输出');
  assert.strictEqual(videoOut.from_fallback, 1, '视频模型失败时应走本地首帧推镜兜底');
  assert.strictEqual(videoOut.from_model, 0);
  assert.ok(status.result && status.result.merged_url, '兜底后仍应产出成品');
  db.close();
}

test('一句话成片：13 步全链路（桩依赖）', { timeout: 120000 }, async () => {
  await runHappyPath();
});

test('一句话成片：视频模型失败 → 本地首帧推镜兜底（真实 ffmpeg）', { timeout: 180000 }, async () => {
  await runVideoFallback();
});

test('一句话成片：缺少 prompt/script/drama_id 时拒绝启动', async () => {
  const db = makeDb();
  assert.throws(
    () => oneClickPipelineService.startPipeline(db, logStub, makeCfg(), {}),
    /缺少 prompt/
  );
  db.close();
});

/**
 * 熔断：多个分镜都遇到「非暂时性」视频失败时，不应为每个分镜各等满 video_timeout_ms。
 * 这里 3 个分镜、video_timeout_ms 很大（60s），但失败是立刻返回的（failed 行已存在），
 * 因此真正要验证的是：熔断后剩余分镜不再提交新的 video_generations 记录。
 */
async function runBreaker() {
  const db = makeDb();
  const cfg = makeCfg();
  const imgPath = path.join(TEST_ROOT, 'frame-breaker.jpg');
  const ffmpeg = getFfmpegPath();
  const gen = spawnSync(ffmpeg, [
    '-y', '-f', 'lavfi', '-i', 'color=c=0x884422:s=640x360:r=24:d=1',
    '-frames:v', '1', imgPath,
  ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  assert.strictEqual(gen.status, 0, '造图失败: ' + gen.stderr?.slice(-200));

  const base = stubDeps(db, { failVideo: true, imageUrl: imgPath });
  // 每次 createGeneration 计数，用来断言熔断生效
  let created = 0;
  const deps = {
    ...base,
    videos: {
      createGeneration: (db2, log, body) => {
        created += 1;
        return base.videos.createGeneration(db2, log, body);
      },
    },
    fallback: { buildFallbackClip: async () => ({ ok: false, error: 'stub fallback disabled' }) },
  };

  const opts = {
    prompt: '熔断测试',
    storyboard_count: 4,
    local_fallback_video: false,   // 只看模型调用次数，兜底关闭
    max_video_attempts: 1,
    video_concurrency: 1,          // 串行，确保熔断判断有序
    video_breaker_threshold: 1,    // 第一个失败即熔断
    image_timeout_ms: 10000,
    video_timeout_ms: 60000,
    poll_interval_ms: 20,
  };
  const started = oneClickPipelineService.startPipeline(db, logStub, cfg, opts, deps);
  const pipelineId = started.pipeline_id;

  await new Promise((resolve) => {
    const tick = () => {
      const s = oneClickPipelineService.getStatus(db, pipelineId);
      if (s.status === 'completed' || s.status === 'failed') resolve(s);
      else setTimeout(tick, 30);
    };
    tick();
  });

  // 4 个分镜，阈值=1 → 只应为第 1 个分镜提交模型调用
  assert.strictEqual(created, 1, `熔断后不应继续提交模型调用，实际提交 ${created} 次`);
  db.close();
}

test('一句话成片：视频上游连续失败时熔断，不再为每个分镜重复调用', { timeout: 120000 }, async () => {
  await runBreaker();
});
