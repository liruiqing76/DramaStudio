const test = require('node:test');
const assert = require('node:assert');

const aiClient = require('../src/services/aiClient');

test('非流式解析只把最终 content 当正文，不把 reasoning_content 当答案', () => {
  const reasoningOnly = aiClient._internal.parseNonStreamCompletion({
    choices: [{
      finish_reason: 'length',
      message: {
        content: '',
        reasoning_content: '这里是模型的内部推理过程',
      },
    }],
    usage: { prompt_tokens: 100, completion_tokens: 800 },
  });

  assert.strictEqual(reasoningOnly.content, null);
  assert.strictEqual(reasoningOnly.reasoning_only, true);
  assert.strictEqual(reasoningOnly.finish_reason, 'length');
  assert.strictEqual(reasoningOnly.usage.completion_tokens, 800);
});

test('非流式解析保留最终正文与结束原因', () => {
  const parsed = aiClient._internal.parseNonStreamCompletion({
    choices: [{
      finish_reason: 'stop',
      message: { content: '[{"episode":1}]' },
    }],
  });

  assert.strictEqual(parsed.content, '[{"episode":1}]');
  assert.strictEqual(parsed.reasoning_only, false);
  assert.strictEqual(parsed.finish_reason, 'stop');
});

test('任务最低 token 需求不能突破用户配置的硬上限', () => {
  const resolved = aiClient._internal.resolveTextMaxTokens({
    requestedMaxTokens: 16384,
    settingsMaxTokens: 8192,
    minMaxTokens: 44000,
  });

  assert.strictEqual(resolved.finalMaxTokens, 8192);
  assert.strictEqual(resolved.cappedBySettings, true);
  assert.strictEqual(resolved.minimumBlockedBySettings, true);
});

test('没有配置硬上限时，任务最低 token 需求可以提升预算', () => {
  const resolved = aiClient._internal.resolveTextMaxTokens({
    requestedMaxTokens: 2048,
    settingsMaxTokens: null,
    minMaxTokens: 4096,
  });

  assert.strictEqual(resolved.finalMaxTokens, 4096);
  assert.strictEqual(resolved.raisedToMinimum, true);
});

test('文本客户端默认拒绝 finish_reason=length，只有显式允许的续写链路可接收', () => {
  assert.strictEqual(
    aiClient._internal.shouldRejectTruncatedOutput('length', { allow_truncated: false }),
    true
  );
  assert.strictEqual(
    aiClient._internal.shouldRejectTruncatedOutput('length', { allow_truncated: true }),
    false
  );
  assert.strictEqual(
    aiClient._internal.shouldRejectTruncatedOutput('stop', { allow_truncated: false }),
    false
  );
});
