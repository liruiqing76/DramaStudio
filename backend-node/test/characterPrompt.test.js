/**
 * 角色外貌锚定 prompt 注入单元测试。
 * 背景：分镜 image_prompt 无人物外貌描述导致生成人物不稳/不美（2026-11-12）。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const {
  parseStoryboardCharacterIds,
  characterAppearanceText,
  injectCharacterAppearance,
} = require('../src/utils/characterPrompt');

test('parseStoryboardCharacterIds: JSON 字符串/数组/对象混合解析', () => {
  assert.deepStrictEqual(parseStoryboardCharacterIds('[6]'), [6]);
  assert.deepStrictEqual(parseStoryboardCharacterIds('[6,7,8]'), [6, 7, 8]);
  assert.deepStrictEqual(parseStoryboardCharacterIds('["6", {"id": 8}, 7]'), [6, 8, 7]);
  assert.deepStrictEqual(parseStoryboardCharacterIds(null), []);
  assert.deepStrictEqual(parseStoryboardCharacterIds('not json'), []);
  // 去重
  assert.deepStrictEqual(parseStoryboardCharacterIds('[6,6,7]'), [6, 7]);
});

test('characterAppearanceText: appearance 优先，无则降级 identity_anchors', () => {
  assert.strictEqual(
    characterAppearanceText({ appearance: '十六岁少年，瘦削', identity_anchors: '{"face_shape":"x"}' }),
    '十六岁少年，瘦削'
  );
  const t = characterAppearanceText({
    appearance: null,
    identity_anchors: JSON.stringify({
      face_shape: 'youthful face',
      facial_features: 'resolute eyes',
      unique_marks: 'bruise on knee',
    }),
  });
  assert.ok(t.includes('youthful face') && t.includes('resolute eyes') && t.includes('bruise on knee'));
  assert.strictEqual(characterAppearanceText({ appearance: null, identity_anchors: null }), '');
  assert.strictEqual(characterAppearanceText(null), '');
});

test('injectCharacterAppearance: 无角色/空 prompt 原样返回', () => {
  const p = '室内轮滑赛道，photorealistic';
  assert.strictEqual(injectCharacterAppearance(p, []), p);
  assert.strictEqual(injectCharacterAppearance(p, [{ name: '林风', appearance: '' }]), p);
  assert.strictEqual(injectCharacterAppearance('', [{ name: '林风', appearance: 'x' }]), '');
});

test('injectCharacterAppearance: 注入角色外貌并标记锁定条款', () => {
  const p = '室内轮滑赛道，赛道中央空荡，photorealistic';
  const out = injectCharacterAppearance(p, [
    { name: '林风', appearance: '十六岁少年，身形单薄瘦削，肤色苍白' },
  ]);
  assert.ok(out.startsWith(p), '原 prompt 应保留在前');
  assert.ok(out.includes('人物外貌强制锁定'));
  assert.ok(out.includes('画面主体人物「林风」'));
  assert.ok(out.includes('十六岁少年'));
});

test('injectCharacterAppearance: 多角色逐条注入', () => {
  const out = injectCharacterAppearance('颁奖台，photorealistic', [
    { name: '林风', appearance: '十六岁少年' },
    { name: '陈浩', appearance: '四十岁严厉教练' },
    { name: '无名', appearance: '' }, // 无外貌的应跳过
  ]);
  assert.ok(out.includes('画面主体人物「林风」'));
  assert.ok(out.includes('画面主体人物「陈浩」'));
  assert.ok(!out.includes('无名'));
});

test('injectCharacterAppearance: 外貌超长截断', () => {
  const long = '很'.repeat(300);
  const out = injectCharacterAppearance('颁奖台', [{ name: '林风', appearance: long }], { maxCharsPerRole: 50 });
  assert.ok(out.length < 400, `应截断，实际 ${out.length}`);
  assert.ok(out.includes('…'));
});

test('injectCharacterAppearance: 已注入不重复', () => {
  const once = injectCharacterAppearance('颁奖台', [{ name: '林风', appearance: '十六岁少年' }]);
  const twice = injectCharacterAppearance(once, [{ name: '林风', appearance: '十六岁少年' }]);
  assert.strictEqual(once, twice);
});
