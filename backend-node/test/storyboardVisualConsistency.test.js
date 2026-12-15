const test = require('node:test');
const assert = require('node:assert');

const storyboardService = require('../src/services/episodeStoryboardService');
const promptI18n = require('../src/services/promptI18n');

const KNOWN_CHARACTERS = [
  { id: 11, name: '林昭', appearance: '二十八岁女性，黑色齐肩直发，左眉骨有旧疤，穿深蓝风衣' },
  { id: 12, name: '周岚', appearance: '五十岁女性，盘发，金丝眼镜，穿墨绿套装' },
  { id: 13, name: '陈默', appearance: '三十岁男性，短发，穿灰色大衣' },
];

test('single-shot sanitizer 删除一个分镜内部的切镜指令', () => {
  const action = '镜头1：林昭推开书房门，看到抽屉敞开。切镜到镜头2：她冲向书桌。';
  const cleaned = storyboardService.sanitizeSingleShotAction(action);

  assert.strictEqual(cleaned, '林昭推开书房门，看到抽屉敞开。');
  assert.doesNotMatch(cleaned, /切镜|镜头\s*2/);
});

test('single-shot sanitizer 在第二个镜头标题处截断', () => {
  const action = '林昭停在门前听里面动静。镜头2：周岚从楼梯口出现。';
  const cleaned = storyboardService.sanitizeSingleShotAction(action);

  assert.strictEqual(cleaned, '林昭停在门前听里面动静。');
});

test('single-shot sanitizer 保留正常单镜头动作', () => {
  const action = '林昭把铜钥匙插入锁孔，缓慢转动。';
  assert.strictEqual(storyboardService.sanitizeSingleShotAction(action), action);
});

test('storyboard 人物名统一映射到角色库，并从动作补全关键人物', () => {
  const normalized = storyboardService.normalizeStoryboardCharacters(
    ['周岚'],
    '林昭与周岚在书房对峙',
    KNOWN_CHARACTERS
  );

  assert.deepStrictEqual(normalized, [
    { id: 11, name: '林昭' },
    { id: 12, name: '周岚' },
  ]);
});

test('storyboard 人物不是纯对话提及时不强行加入画面', () => {
  const normalized = storyboardService.normalizeStoryboardCharacters(
    ['林昭'],
    '林昭独自推门，周岚的录音在手机里响起',
    KNOWN_CHARACTERS
  );

  assert.deepStrictEqual(normalized, [{ id: 11, name: '林昭' }]);
});

test('首帧提示词直接携带角色锚点、场景锚点，并清理低价值画质堆词', () => {
  const prompt = storyboardService.generateImagePrompt(
    {
      location: '老宅书房',
      time: '深夜',
      shot_type: '中景',
      angle: '平视',
      action: '林昭握紧铜钥匙站在书桌前',
      result: '她伸手打开抽屉',
      emotion: '紧张',
      scene_id: 3,
      characters: [{ id: 11, name: '林昭' }],
    },
    'photorealistic, ultra-detailed, 8k uhd, sharp focus, RAW photo, professional photography',
    {
      characters: KNOWN_CHARACTERS,
      scenes: {
        3: { prompt: '靠墙红木书柜，深色木地板，左侧窄窗透入冷蓝月光' },
      },
    }
  );

  assert.match(prompt, /左眉骨有旧疤/);
  assert.match(prompt, /靠墙红木书柜/);
  assert.match(prompt, /单幅电影画面/);
  assert.doesNotMatch(prompt, /8k uhd|RAW photo|ultra-detailed/i);
});

test('复杂多人物镜头提示词控制在 800 字符内且保留动作与关键身份标记', () => {
  const prompt = storyboardService.generateImagePrompt(
    {
      location: '拥挤的地铁站台',
      time: '深夜',
      shot_type: '中景',
      angle: '平视',
      action: 'ACTION_UNIQUE_7 林昭抓住即将关闭的车门',
      emotion: '焦急',
      scene_id: 3,
      characters: [
        { id: 11, name: '林昭' },
        { id: 12, name: '周岚' },
        { id: 13, name: '陈默' },
      ],
    },
    'cinematic photorealistic, ultra-detailed, 8k uhd, RAW photo, professional cinematography, dramatic film lighting',
    {
      characters: [
        { id: 11, name: '林昭', appearance: 'KEYMARK_LZ 左眉骨旧疤，黑色齐肩直发，深蓝风衣，' + '外貌补充'.repeat(80) },
        { id: 12, name: '周岚', appearance: 'KEYMARK_ZL 金丝眼镜，盘发，墨绿套装，' + '外貌补充'.repeat(80) },
        { id: 13, name: '陈默', appearance: 'KEYMARK_CM 短发，灰色大衣，' + '外貌补充'.repeat(80) },
      ],
      scenes: {
        3: { prompt: 'SCENE_MARK_9 红木书柜与窄窗' + '场景细节'.repeat(120) },
      },
    }
  );

  assert.ok(prompt.length <= 800, `提示词应不超过 800 字符，实际 ${prompt.length}`);
  assert.match(prompt, /ACTION_UNIQUE_7/);
  assert.match(prompt, /KEYMARK_LZ/);
  assert.match(prompt, /SCENE_MARK_9/);
});

test('角色基础信息很长时仍优先保留后置的旧疤等辨识标记', () => {
  const prompt = storyboardService.generateImagePrompt(
    {
      location: '医院走廊',
      action: '林昭停在门口',
      scene_id: 3,
      characters: [{ id: 11, name: '林昭' }],
    },
    'cinematic',
    {
      characters: [{
        id: 11,
        name: '林昭',
        appearance: '二十八岁女性身高170cm体重52kg体型修长' + '基础信息补充'.repeat(30) + '左眉骨有旧疤，黑色短发',
      }],
      scenes: { 3: { prompt: '白色走廊，冷光' } },
    }
  );

  assert.match(prompt, /左眉骨有旧疤/);
  assert.ok(prompt.length <= 800);
});

test('分镜提示词禁止在单个视频片段里写内部多切镜', () => {
  const systemPrompt = promptI18n.getStoryboardSystemPrompt({});
  const userSuffix = promptI18n.getStoryboardUserPromptSuffix({}, 5);

  assert.match(systemPrompt, /禁止.*切镜|不得.*切镜/);
  assert.match(userSuffix, /分镜是一个连续镜头|禁止.*切镜/);
  assert.doesNotMatch(systemPrompt, /可包含内部多切镜|允许.*内部切镜/);
  assert.doesNotMatch(userSuffix, /可包含内部多切镜|允许.*内部切镜/);
});

test('分镜结果验收拒绝截断和严重偏离目标数量', () => {
  const rows = Array.from({ length: 4 }, (_, i) => ({ storyboard_number: i + 1 }));

  assert.strictEqual(
    storyboardService.validateStoryboardGenerationResult(rows, { targetCount: 4, truncated: false }).ok,
    true
  );
  assert.strictEqual(
    storyboardService.validateStoryboardGenerationResult(rows, { targetCount: 4, truncated: true }).ok,
    false
  );
  assert.strictEqual(
    storyboardService.validateStoryboardGenerationResult(
      rows.slice(0, 2),
      { targetCount: 4, truncated: false }
    ).ok,
    false
  );
});

test('分镜输出预算按镜头数缩放并封顶', () => {
  assert.strictEqual(storyboardService.computeStoryboardMaxTokens(1), 6144);
  assert.strictEqual(storyboardService.computeStoryboardMaxTokens(4), 6144);
  assert.strictEqual(storyboardService.computeStoryboardMaxTokens(10), 10000);
  assert.strictEqual(storyboardService.computeStoryboardMaxTokens(20), 16384);
  assert.strictEqual(storyboardService.computeStoryboardMaxTokens(100), 16384);
});
