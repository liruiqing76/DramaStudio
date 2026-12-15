const express = require('express');
const response = require('../response');
const novelWritingService = require('../services/novelWritingService');

function routes(db, cfg, log) {
  const router = express.Router();

  router.post('/novels/write', async (req, res) => {
    try {
      const body = req.body || {};
      if (!String(body.premise || body.prompt || '').trim()) {
        return response.badRequest(res, '请提供小说梗概或故事方向');
      }
      const result = await novelWritingService.writeNovel(db, log, body);
      response.success(res, result);
    } catch (err) {
      log.error('novels write', { error: err.message });
      response.internalError(res, err.message);
    }
  });

  router.post('/novels/adapt', async (req, res) => {
    try {
      const chapters = req.body && req.body.chapters;
      if (!Array.isArray(chapters) || chapters.length === 0) {
        return response.badRequest(res, '请至少提供一章小说内容');
      }
      const result = await novelWritingService.adaptNovelToScripts(db, log, req.body || {});
      response.success(res, result);
    } catch (err) {
      log.error('novels adapt', { error: err.message });
      response.internalError(res, err.message);
    }
  });

  return router;
}

module.exports = routes;
