// 带货工作台路由
const express = require('express');
const response = require('../response');
const shopService = require('../services/shopService');
const shopRenderer = require('../services/shopRenderer');
const shopEditor = require('../services/shopEditor');
const voicePreview = require('../services/voicePreview');

module.exports = function shopRoutes(db, log) {
  const r = express.Router();

  // ---- 商品库 ----
  r.get('/goods', (req, res) => {
    try {
      const list = shopService.listGoods(db, {
        keyword: req.query.keyword || '',
        status: req.query.status || 'active',
      });
      response.success(res, list);
    } catch (err) {
      log.error('List goods failed', { error: err.message });
      response.internalError(res, err.message || '获取商品列表失败');
    }
  });

  r.post('/goods', (req, res) => {
    try {
      const goods = shopService.createGoods(db, log, req.body || {});
      response.created(res, goods);
    } catch (err) {
      log.error('Create goods failed', { error: err.message });
      response.badRequest(res, err.message || '创建商品失败');
    }
  });

  r.get('/goods/:id', (req, res) => {
    try {
      const goods = shopService.getGoods(db, req.params.id);
      if (!goods) return response.notFound(res, '商品不存在');
      response.success(res, goods);
    } catch (err) {
      log.error('Get goods failed', { error: err.message });
      response.internalError(res, err.message || '获取商品失败');
    }
  });

  r.put('/goods/:id', (req, res) => {
    try {
      const goods = shopService.updateGoods(db, log, req.params.id, req.body || {});
      if (!goods) return response.notFound(res, '商品不存在');
      response.success(res, goods);
    } catch (err) {
      log.error('Update goods failed', { error: err.message });
      response.internalError(res, err.message || '更新商品失败');
    }
  });

  r.delete('/goods/:id', (req, res) => {
    try {
      const ok = shopService.deleteGoods(db, log, req.params.id);
      if (!ok) return response.notFound(res, '商品不存在');
      response.success(res, { deleted: true });
    } catch (err) {
      log.error('Delete goods failed', { error: err.message });
      response.internalError(res, err.message || '删除商品失败');
    }
  });

  // 今日热榜（抖音主源/头条备源），供文案步骤一键选话题
  r.get('/hot-topics', async (req, res) => {
    try {
      const out = await shopService.getHotTopics();
      response.success(res, out);
    } catch (err) {
      log.error('Hot topics failed', { error: err.message });
      response.internalError(res, err.message || '获取热榜失败');
    }
  });

  // 可用配音音色（kokoro v1.1 中文）
  r.get('/voices', (req, res) => {
    try {
      response.success(res, shopService.listVoices());
    } catch (err) {
      log.error('Voices failed', { error: err.message });
      response.internalError(res, err.message || '获取音色失败');
    }
  });

  // 音色试听：合成一句固定文案并缓存 mp3
  r.get('/voices/:voice/preview', async (req, res) => {
    try {
      const out = await voicePreview.preview(req.params.voice);
      if (!out.ok) return response.badRequest(res, out.error || '试听失败');
      response.success(res, out);
    } catch (err) {
      log.error('Voice preview failed', { error: err.message });
      response.internalError(res, err.message || '试听失败');
    }
  });

  // ---- 带货项目 ----
  r.get('/projects', (req, res) => {
    try {
      const list = shopService.listProjects(db, {
        goods_id: Number(req.query.goods_id) || 0,
        status: req.query.status || '',
      });
      response.success(res, list);
    } catch (err) {
      log.error('List projects failed', { error: err.message });
      response.internalError(res, err.message || '获取项目列表失败');
    }
  });

  r.post('/projects', (req, res) => {
    try {
      const proj = shopService.createProject(db, log, req.body || {});
      response.created(res, proj);
    } catch (err) {
      log.error('Create project failed', { error: err.message });
      response.badRequest(res, err.message || '创建项目失败');
    }
  });

  r.get('/projects/:id', (req, res) => {
    try {
      const proj = shopService.getProject(db, req.params.id);
      if (!proj) return response.notFound(res, '项目不存在');
      response.success(res, proj);
    } catch (err) {
      log.error('Get project failed', { error: err.message });
      response.internalError(res, err.message || '获取项目失败');
    }
  });

  // 生成/更新脚本 (POST /projects/:id/script)
  r.post('/projects/:id/script', async (req, res) => {
    try {
      const proj = await shopService.updateProjectScript(db, log, req.params.id,
        req.body.hot, req.body);
      if (!proj) return response.notFound(res, '项目不存在');
      response.success(res, proj);
    } catch (err) {
      log.error('Generate script failed', { error: err.message });
      response.internalError(res, err.message || '生成脚本失败');
    }
  });

  // 手动保存脚本
  r.put('/projects/:id/script', (req, res) => {
    try {
      const proj = shopService.saveProjectScript(db, log, req.params.id, req.body.script);
      if (!proj) return response.notFound(res, '项目不存在');
      response.success(res, proj);
    } catch (err) {
      log.error('Save script failed', { error: err.message });
      response.badRequest(res, err.message || '保存脚本失败');
    }
  });

  // 绑定分镜
  r.put('/projects/:id/storyboard', (req, res) => {
    try {
      const proj = shopService.setProjectStoryboard(db, log, req.params.id,
        req.body.storyboard_id);
      if (!proj) return response.notFound(res, '项目不存在');
      response.success(res, proj);
    } catch (err) {
      log.error('Bind storyboard failed', { error: err.message });
      response.internalError(res, err.message || '绑定分镜失败');
    }
  });

  // 绑定角色
  r.put('/projects/:id/character', (req, res) => {
    try {
      const proj = shopService.setProjectCharacter(db, log, req.params.id,
        req.body.character_id);
      if (!proj) return response.notFound(res, '项目不存在');
      response.success(res, proj);
    } catch (err) {
      log.error('Bind character failed', { error: err.message });
      response.internalError(res, err.message || '绑定角色失败');
    }
  });

  // 记录成片
  r.put('/projects/:id/video', (req, res) => {
    try {
      const proj = shopService.setProjectVideo(db, log, req.params.id, req.body.video_path);
      if (!proj) return response.notFound(res, '项目不存在');
      response.success(res, proj);
    } catch (err) {
      log.error('Set video failed', { error: err.message });
      response.internalError(res, err.message || '记录成片失败');
    }
  });

  // 真渲染：调本机 product_mode.py 出成片
  r.post('/projects/:id/render', async (req, res) => {
    try {
      const proj = shopService.getProject(db, req.params.id);
      if (!proj) return response.notFound(res, '项目不存在');
      const goods = shopService.getGoods(db, proj.goods_id);
      if (!goods) return response.badRequest(res, '项目关联的商品不存在');
      const script = Array.isArray(req.body.script) && req.body.script.length
        ? req.body.script
        : proj.script || [];
      if (!script.length) return response.badRequest(res, '还没有脚本，先生成文案');

      log.info('Render commerce video', { projectId: proj.id, goods: goods.title });
      const result = await shopRenderer.render({
        project: proj, goods, script,
        materials: Array.isArray(req.body.materials) ? req.body.materials : [],
        voice: goods.voice || 'zf_001',
      });
      if (!result.ok) {
        log.error('Render failed', { error: result.error });
        return response.internalError(res, result.error || '渲染失败');
      }
      const updated = shopService.setProjectVideo(db, log, proj.id, result.videoPath);
      // 成片已复制到 data/storage，前端可直接用 /static/<文件名> 播放
      const basename = require('path').basename(result.videoPath);
      const videoUrl = result.videoPath.includes(`${require('path').sep}storage${require('path').sep}`)
        ? `/static/${basename}`
        : '';
      response.success(res, {
        video_path: result.videoPath,
        video_url: videoUrl,
        project: updated,
        log: result.log,
      });
    } catch (err) {
      log.error('Render commerce video failed', { error: err.message });
      response.internalError(res, err.message || '渲染失败');
    }
  });

  // 视频编辑：裁剪/拼接/BGM（ffmpeg 一条 filter）
  r.post('/editor/edit', async (req, res) => {
    try {
      const result = await shopEditor.edit(req.body || {});
      if (!result.ok) return response.badRequest(res, (result.error || '编辑失败') + (result.log ? ' | ' + result.log.slice(-800) : ''));
      response.success(res, result);
    } catch (err) {
      log.error('Editor edit failed', { error: err.message });
      response.internalError(res, err.message || '视频编辑失败');
    }
  });

  // 编辑器素材列表（工作台成片 + 编辑产物）
  r.get('/editor/assets', (req, res) => {
    try {
      response.success(res, { items: shopEditor.listAssets(db) });
    } catch (err) {
      log.error('Editor assets failed', { error: err.message });
      response.internalError(res, err.message || '获取素材失败');
    }
  });

  // 生成发布包
  r.post('/projects/:id/publish', (req, res) => {
    try {
      const out = shopService.buildPublishPack(db, log, req.params.id);
      if (!out) return response.notFound(res, '项目不存在');
      response.success(res, out);
    } catch (err) {
      log.error('Build publish pack failed', { error: err.message });
      response.internalError(res, err.message || '生成发布包失败');
    }
  });

  return r;
};
