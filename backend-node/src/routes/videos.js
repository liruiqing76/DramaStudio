const response = require('../response');
const videoService = require('../services/videoService');
const taskService = require('../services/taskService');
const videoClient = require('../services/videoClient');
const videoMergeService = require('../services/videoMergeService');
const { normalizeAspectRatioForApi } = videoClient;

function routes(db, log) {
  return {
    list: (req, res) => {
      try {
        const query = { ...req.query };
        const { items, total, page, pageSize } = videoService.list(db, query);
        response.successWithPagination(res, items, total, page, pageSize);
      } catch (err) {
        log.error('videos list', { error: err.message });
        response.internalError(res, err.message);
      }
    },
    create: (req, res) => {
      try {
        // 落库 + 异步生成的细节下沉到 service，一键成片流水线复用同一套逻辑
        const created = videoService.createGeneration(db, log, req.body || {});
        const item = videoService.getById(db, created.id);
        response.created(res, item || created);
      } catch (err) {
        log.error('videos create', { error: err.message });
        response.internalError(res, err.message);
      }
    },
    get: (req, res) => {
      try {
        const item = videoService.getById(db, req.params.id);
        if (!item) return response.notFound(res, '记录不存在');
        response.success(res, item);
      } catch (err) {
        log.error('videos get', { error: err.message });
        response.internalError(res, err.message);
      }
    },
    delete: (req, res) => {
      try {
        const ok = videoService.deleteById(db, log, req.params.id);
        if (!ok) return response.notFound(res, '记录不存在');
        response.success(res, { message: '删除成功' });
      } catch (err) {
        log.error('videos delete', { error: err.message });
        response.internalError(res, err.message);
      }
    },
    fromImage: (req, res) => {
      try {
        const task = taskService.createTask(db, log, 'video_generation', req.params.image_gen_id);
        response.success(res, { task_id: task.id });
      } catch (err) {
        log.error('videos fromImage', { error: err.message });
        response.internalError(res, err.message);
      }
    },
    /**
     * 按剧集自动串接所有分镜视频并合成一条成片。
     *
     * 用于「一键成片」：前端分镜视频是逐条异步生成的，本接口先收集本集所有
     * 已完成的视频片段，再复用 finalizeEpisode 同款 videoMergeService（ffmpeg
     * concat）合成单一 mp4。dsh-agnes-media 插件能「出完整视频」正是因为它
     * 把「逐镜生成 → 拼接成片」做成了同一条自动链，此前这里是空实现（只 return []）。
     */
    episodeBatch: async (req, res) => {
      try {
        const body = req.body || {};
        const episodeId = Number(req.params.episode_id || body.episode_id || 0);
        if (!episodeId) return response.badRequest(res, '缺少 episode_id');

        const ep = db.prepare('SELECT * FROM episodes WHERE id = ? AND deleted_at IS NULL').get(episodeId);
        if (!ep) return response.notFound(res, '剧集不存在');

        const baseUrl = body.base_url || (req.protocol && req.get ? `${req.protocol}://${req.get('host')}` : '');

        // 收集本集已完成且有视频地址的分镜，按分镜序号排序
        const rows = db.prepare(
          `SELECT id, storyboard_number, video_url, local_path, duration
             FROM storyboards
            WHERE episode_id = ? AND deleted_at IS NULL
              AND COALESCE(video_url, '') <> ''
            ORDER BY storyboard_number ASC, id ASC`
        ).all(episodeId);

        const scenes = [];
        for (const sb of rows) {
          let url = sb.video_url;
          // 相对/本地路径需转成后端可访问的静态 URL（与 dramaService.finalizeEpisode 一致）
          if (sb.local_path && !/^https?:\/\//i.test(url)) {
            try {
              const cfg = require('../config').loadConfig();
              let staticBase = cfg.storage?.base_url || '';
              if (!staticBase && baseUrl) staticBase = baseUrl + '/static';
              staticBase = String(staticBase).replace(/\/$/, '');
              url = `${staticBase}/${String(sb.local_path).replace(/^\//, '')}`;
            } catch (_) {}
          }
          if (!/^https?:\/\//i.test(url) && !sb.local_path) continue;
          scenes.push({
            scene_id: sb.id,
            video_url: url,
            duration: Number(sb.duration) || 5,
            order: scenes.length,
          });
        }

        if (scenes.length === 0) {
          return response.success(res, {
            episode_id: episodeId, merge_id: null, task_id: null,
            scenes_count: 0, message: '本集暂无可合成的视频片段',
          });
        }

        const drama = ep.drama_id
          ? db.prepare('SELECT title FROM dramas WHERE id = ? AND deleted_at IS NULL').get(ep.drama_id)
          : null;
        const title = drama && drama.title
          ? `${drama.title} - 第${ep.episode_number ?? episodeId}集`
          : null;

        const created = videoMergeService.create(db, log, {
          episode_id: episodeId,
          drama_id: ep.drama_id,
          title,
          scenes,
          provider: 'ffmpeg',
          merge_options: {
            burn_narration_subtitles: !!body.burn_narration_subtitles,
            burn_dialogue_audio: !!body.burn_dialogue_audio,
          },
        });
        db.prepare('UPDATE episodes SET status = ? WHERE id = ?').run('processing', episodeId);
        setImmediate(() => {
          videoMergeService.processVideoMerge(db, log, created.merge_id, baseUrl).catch((err) => {
            log.error('episodeBatch processVideoMerge failed', { merge_id: created.merge_id, error: err.message });
          });
        });
        response.created(res, {
          episode_id: episodeId,
          merge_id: created.merge_id,
          task_id: created.task_id,
          scenes_count: scenes.length,
        });
      } catch (err) {
        log.error('videos episode batch', { error: err.message });
        response.internalError(res, err.message);
      }
    },
  };
}

module.exports = routes;
