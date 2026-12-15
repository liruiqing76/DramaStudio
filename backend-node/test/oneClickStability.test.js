const test = require('node:test');
const assert = require('node:assert');

const oneClickPipelineService = require('../src/services/oneClickPipelineService');

test('未设置 max_shots 时所有带首帧的分镜都进入视频阶段', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, image_url: `/img/${i + 1}.png` }));

  const selected = oneClickPipelineService._internal.selectShotsForVideo(rows, null);

  assert.strictEqual(selected.length, 12);
});

test('显式 max_shots 小于分镜数时明确失败，不静默丢弃后半段', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, image_url: `/img/${i + 1}.png` }));

  assert.throws(
    () => oneClickPipelineService._internal.selectShotsForVideo(rows, 8),
    /超过.*max_shots|max_shots.*小于/
  );
});
