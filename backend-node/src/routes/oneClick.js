/**
 * 一句话成片（一键到底）路由。
 *
 * POST /api/one-click/pipelines          提交一句话 + 可选参数，立即返回 pipeline id（后台继续跑）
 * GET  /api/one-click/pipelines          最近的一键流水线
 * GET  /api/one-click/pipelines/:id      查询进度（含 13 步明细与最终产物）
 * POST /api/one-click/pipelines/:id/cancel  取消（当前等待步骤在下一轮轮询时中断）
 */
const response = require('../response');
const oneClickPipelineService = require('../services/oneClickPipelineService');

function routes(db, cfg, log) {
  const deps = oneClickPipelineService.defaultDeps({ db, log, cfg });

  /** 从请求体里收敛出 pipeline options：既接受 options 子对象，也接受平铺字段 */
  function buildOptions(body = {}) {
    const allowed = new Set([
      'drama_id', 'episode_id', 'episode_number', 'prompt', 'premise', 'script', 'title', 'genre',
      'style', 'aspect_ratio', 'resolution', 'language', 'episode_count', 'storyboard_count',
      'shot_duration', 'max_shots', 'video_model', 'image_model', 'burn_narration_subtitles',
      'burn_dialogue_audio', 'watermark_text', 'max_video_attempts', 'local_fallback_video',
      'merge_max_width', 'video_concurrency', 'video_breaker_threshold',
    ]);
    const out = {};
    const merge = (src) => {
      if (!src || typeof src !== 'object') return;
      for (const [k, v] of Object.entries(src)) {
        if (allowed.has(k) && v !== undefined && v !== null && v !== '') out[k] = v;
      }
    };
    merge(body.options);
    merge(body);
    // 兼容常见别名字段：premise / text / story / idea → prompt（流水线内部统一用 prompt）
    if (!out.prompt) out.prompt = out.premise || body.text || body.story || body.idea;
    for (const nk of ['episode_count', 'storyboard_count', 'shot_duration', 'max_shots', 'drama_id', 'episode_id', 'episode_number', 'max_video_attempts', 'video_concurrency', 'video_breaker_threshold']) {
      if (out[nk] !== undefined) out[nk] = Number(out[nk]);
    }
    return out;
  }

  return {
    start: (req, res) => {
      try {
        const options = buildOptions(req.body || {});
        if (!options.premise || !String(options.premise).trim()) {
          return response.badRequest(res, '缺少 premise（一句话/故事梗概）');
        }
        const out = oneClickPipelineService.startPipeline(db, log, cfg, options, deps);
        response.created(res, out);
      } catch (e) {
        log.error('one-click pipeline start failed', { error: e.message });
        response.internalError(res, e.message);
      }
    },

    list: (req, res) => {
      try {
        response.success(res, oneClickPipelineService.listPipelines(db, Number(req.query.limit) || 20));
      } catch (e) {
        response.internalError(res, e.message);
      }
    },

    status: (req, res) => {
      try {
        const item = oneClickPipelineService.getStatus(db, Number(req.params.id));
        if (!item) return response.notFound(res, 'Pipeline not found');
        response.success(res, item);
      } catch (e) {
        response.internalError(res, e.message);
      }
    },

    cancel: (req, res) => {
      try {
        const out = oneClickPipelineService.cancelPipeline(db, log, Number(req.params.id));
        if (!out) return response.notFound(res, 'Pipeline not found');
        response.success(res, out);
      } catch (e) {
        response.internalError(res, e.message);
      }
    },
  };
}

module.exports = routes;