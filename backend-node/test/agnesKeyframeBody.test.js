const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { callAgnesVideoApi } = require('../src/services/videoClient');
const { _resetAgnesRateLimiter } = require('../src/utils/agnesRateLimiter');

const noopLog = { info() {}, warn() {}, error() {} };

/**
 * 回归测试：Agnes 2.5 keyframe 模式禁止传 aspect_ratio。
 *
 * 真凶 bug：videoClient 曾对所有模式无条件写 body.aspect_ratio，
 * 导致所有带首帧的分镜（keyframe 模式）请求被 Agnes 400 拒绝：
 *   "keyframe 模式不能设置 aspect_ratio，输出宽高比跟随输入图片"
 * 这就是"带首帧的分镜一个都出不来"的根因。
 *
 * 用本地 mock HTTP server 捕获真实请求体，直接验证发出的 body。
 */
async function withMockServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}/v1/videos`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

function makeConfig(baseUrl) {
  return {
    base_url: baseUrl,
    api_key: 'test-key',
    provider: 'Agnes',
    endpoint: '/videos',
  };
}

test('callAgnesVideoApi: keyframe 模式不发送 aspect_ratio（400 回归）', async () => {
  _resetAgnesRateLimiter();
  let captured = null;
  await withMockServer(
    (req, res) => {
      let chunks = '';
      req.on('data', (c) => (chunks += c));
      req.on('end', () => {
        captured = JSON.parse(chunks);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ video_id: 'task_test_123', status: 'queued' }));
      });
    },
    async (url) => {
      const config = makeConfig(url.replace('/v1/videos', ''));
      const result = await callAgnesVideoApi(config, noopLog, {
        prompt: '场景：街头。动作：主角奔跑。',
        model: 'agnes-video-2.5-flash',
        duration: 5,
        aspect_ratio: '16:9',
        // 用公网 URL 作为首帧，避免依赖本地文件
        first_frame_url: 'https://example.com/frame.jpg',
        files_base_url: '',
        storage_local_path: path.resolve(__dirname, '../data/storage'),
        video_gen_id: 1,
      });
      assert.ok(!result.error, `不应失败: ${result.error}`);
      assert.strictEqual(captured.mode, 'keyframe');
      assert.ok(captured.first_frame, '应带 first_frame');
      assert.strictEqual(
        captured.aspect_ratio,
        undefined,
        'keyframe 模式禁止发送 aspect_ratio（Agnes 2.5 会 400）'
      );
    }
  );
});

test('callAgnesVideoApi: text 模式仍发送 aspect_ratio', async () => {
  _resetAgnesRateLimiter();
  let captured = null;
  await withMockServer(
    (req, res) => {
      let chunks = '';
      req.on('data', (c) => (chunks += c));
      req.on('end', () => {
        captured = JSON.parse(chunks);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ video_id: 'task_test_456', status: 'queued' }));
      });
    },
    async (url) => {
      const config = makeConfig(url.replace('/v1/videos', ''));
      await callAgnesVideoApi(config, noopLog, {
        prompt: '场景：街头。动作：主角奔跑。',
        model: 'agnes-video-2.5-flash',
        duration: 5,
        aspect_ratio: '9:16',
        video_gen_id: 2,
      });
      assert.strictEqual(captured.mode, 'text');
      assert.strictEqual(captured.aspect_ratio, '9:16', 'text 模式应正常发送 aspect_ratio');
    }
  );
});
