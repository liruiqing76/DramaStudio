const test = require('node:test');
const assert = require('node:assert');

const promptI18n = require('../src/services/promptI18n');
const imageClient = require('../src/services/imageClient');
const {
  finalizePolishedImagePrompt,
  fitQwenImagePrompt,
} = require('../src/utils/visualPrompt');

test('图片润色结果拒绝截断、推理泄漏和超过模型硬上限的内容', () => {
  assert.strictEqual(
    finalizePolishedImagePrompt('正常的电影画面提示词，人物位置、光线和动作均完整。', {
      finish_reason: 'stop',
    })?.includes('正常'),
    true
  );
  assert.strictEqual(
    finalizePolishedImagePrompt('看似完整但实际被截断的提示词。', {
      finish_reason: 'length',
    }),
    null
  );
  assert.strictEqual(
    finalizePolishedImagePrompt('推理泄漏但没有最终答案。', {
      finish_reason: 'stop',
      used_reasoning_fallback: true,
    }),
    null
  );
  assert.strictEqual(finalizePolishedImagePrompt('长'.repeat(801), { finish_reason: 'stop' }), null);
});

test('图片润色提示词明确以参考图锁身份，只写紧凑锚点且禁止新增人物', () => {
  const prompt = promptI18n.getImagePolishPrompt({ app: { language: 'zh' } });

  assert.match(prompt, /参考图/);
  assert.match(prompt, /不要新增|禁止新增/);
  assert.doesNotMatch(prompt, /角色外貌\*\*必须完整描述/);
});

test('Qwen 文生图不注入参考图标签，避免挤掉正文后又被 800 字截断', () => {
  const refs = ['character-a.png'];

  assert.strictEqual(
    imageClient._internal.shouldInjectReferencePromptHeader(
      'dashscope',
      { provider: 'qwen_image' },
      'qwen-image-max',
      refs
    ),
    false
  );
  assert.strictEqual(
    imageClient._internal.shouldInjectReferencePromptHeader(
      'volcengine',
      { provider: 'volcengine' },
      'seedream-4',
      refs
    ),
    true
  );
});

test('Qwen 超长提示词优先保留核心描述和尾部约束', () => {
  const prompt = [
    '超长布局模板'.repeat(100),
    'CORE_MARK_8 ' + '角色核心描述'.repeat(100),
  ].join('\n\n---\n\n') + '\n\nGENDER_MARK_4 角色必须是亚洲人面孔。';

  const fitted = fitQwenImagePrompt(prompt, 800);

  assert.ok(fitted.length <= 800);
  assert.match(fitted, /CORE_MARK_8/);
  assert.match(fitted, /GENDER_MARK_4/);
});
