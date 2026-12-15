const test = require('node:test');
const assert = require('node:assert');

const { generateStory } = require('../src/services/storyGenerationService');

const logStub = { info: () => {}, warn: () => {}, error: () => {} };

function makePlan(overrides = {}) {
  return {
    title: '最后一封信',
    core_conflict: 'PLAN_UNIQUE_742',
    protagonist: {
      name: '林昭',
      goal: '找到父亲留下的信',
      obstacle: '继母提前封锁老宅',
      stakes: '错过唯一能洗清父亲冤屈的证据',
    },
    antagonist: {
      name: '周岚',
      goal: '销毁信件并保住继承权',
    },
    relationships: [
      { from: '林昭', to: '周岚', relation: '继母女', tension: '互不信任' },
    ],
    setups: [
      { clue: '生锈的铜钥匙', payoff: '打开书房暗格' },
    ],
    episodes: [
      {
        episode: 1,
        goal: '林昭潜入书房取信',
        conflict: '周岚突然回家并切断电源',
        turning_point: '林昭发现信封里不是父亲遗书',
        cliffhanger: '信纸上写着林昭自己的名字',
      },
    ],
    ...overrides,
  };
}

function makeEpisode() {
  return [{
    episode: 1,
    title: '雨夜遗信',
    content: '林昭握着生锈铜钥匙走进雨夜中的老宅。'.repeat(30),
  }];
}

test('plan_first 先制定故事计划，再把计划交给正文生成', async () => {
  const calls = [];
  const generateText = async (_db, _log, _service, userPrompt, systemPrompt, options) => {
    calls.push({ userPrompt, systemPrompt, options });
    if (calls.length === 1) return JSON.stringify(makePlan());
    return JSON.stringify(makeEpisode());
  };

  const out = await generateStory(
    {},
    logStub,
    { premise: '女孩雨夜回老宅寻找父亲遗信', episode_count: 1, plan_first: true, model: 'story-model-1' },
    { generateText }
  );

  assert.strictEqual(calls.length, 2, '应先生成计划，再生成完整剧本');
  assert.match(calls[1].userPrompt, /PLAN_UNIQUE_742/, '正文生成必须携带计划中的核心冲突');
  assert.match(calls[1].userPrompt, /生锈的铜钥匙/, '正文生成必须携带伏笔计划');
  assert.match(calls[1].systemPrompt, /故事计划是最高优先级/);
  assert.match(calls[1].systemPrompt, /禁止为了完成模板而硬塞反转/);
  assert.doesNotMatch(calls[1].systemPrompt, /单集六拍结构/, '计划模式不能继续注入强制六拍/反转指令');
  assert.ok((calls[0].options.temperature ?? 1) <= 0.45, '计划阶段应使用较低温度保持因果稳定');
  assert.strictEqual(calls[0].options.model, 'story-model-1');
  assert.strictEqual(calls[1].options.model, 'story-model-1');
  assert.strictEqual(out.plan.core_conflict, 'PLAN_UNIQUE_742');
  assert.strictEqual(out.episodes[0].title, '雨夜遗信');
});

test('plan_first 在计划缺少必要字段时重试一次', async () => {
  const calls = [];
  const generateText = async () => {
    calls.push(true);
    if (calls.length === 1) return '{}';
    if (calls.length === 2) return JSON.stringify(makePlan());
    return JSON.stringify(makeEpisode());
  };

  await generateStory(
    {},
    logStub,
    { premise: '女孩雨夜回老宅', episode_count: 1, plan_first: true },
    { generateText }
  );

  assert.strictEqual(calls.length, 3, '无效计划应重试一次，再进入正文生成');
});

test('plan_first 在正文过短或集数不足时带着修正要求重试一次', async () => {
  const calls = [];
  const generateText = async (_db, _log, _service, userPrompt) => {
    calls.push(userPrompt);
    if (calls.length === 1) return JSON.stringify(makePlan());
    if (calls.length === 2) {
      return JSON.stringify([{ episode: 1, title: '残稿', content: '内容太短。' }]);
    }
    return JSON.stringify(makeEpisode());
  };

  const out = await generateStory(
    {},
    logStub,
    { premise: '女孩雨夜回老宅', episode_count: 1, plan_first: true },
    { generateText }
  );

  assert.strictEqual(calls.length, 3, '残稿应触发一次正文重试');
  assert.match(calls[2], /上一次(?:正文|第 1 集)未通过校验/, '重试提示必须告诉模型哪里不合格');
  assert.ok(out.episodes[0].content.length >= 500);
});

test('plan_first 不再强制套用题材模板中的经典套路', async () => {
  const calls = [];
  const generateText = async (_db, _log, _service, _userPrompt, systemPrompt) => {
    calls.push(systemPrompt);
    if (calls.length === 1) return JSON.stringify(makePlan());
    return JSON.stringify(makeEpisode());
  };

  await generateStory(
    {},
    logStub,
    { premise: '霸总在雨夜发现自己被继母设计', episode_count: 1, plan_first: true },
    { generateText }
  );

  assert.doesNotMatch(calls[1], /至少使用其中 2 项/);
  assert.doesNotMatch(calls[1], /必须使用其中 2 项/);
});

test('plan_first 把超过长度门槛的拒稿说明仍当作失败并重试', async () => {
  const calls = [];
  const generateText = async () => {
    calls.push(true);
    if (calls.length === 1) return JSON.stringify(makePlan());
    if (calls.length === 2) {
      return JSON.stringify([{
        episode: 1,
        title: '无法生成剧本',
        content: '无法生成剧本。原因：当前梗概信息不足，请重新提供清晰的人物、目标和冲突。'.repeat(15),
      }]);
    }
    return JSON.stringify(makeEpisode());
  };

  await generateStory(
    {},
    logStub,
    { premise: '一个没有给出冲突的模糊想法', episode_count: 1, plan_first: true },
    { generateText }
  );

  assert.strictEqual(calls.length, 3, '拒稿说明不能因为字数够长就被当正文接收');
});

test('多集 plan_first 按集顺序生成，避免一次请求超大输出', async () => {
  const calls = [];
  const twoEpisodePlan = makePlan({
    episodes: [
      {
        episode: 1,
        goal: '第一集目标',
        conflict: '第一次冲突',
        turning_point: '第一集首次转折',
        cliffhanger: '第一集结尾悬念',
      },
      {
        episode: 2,
        goal: '第二集目标',
        conflict: '第二集冲突',
        turning_point: '第二集转折',
        cliffhanger: '最终结果',
      },
    ],
  });
  const generateText = async (_db, _log, _service, userPrompt, _systemPrompt, options) => {
    calls.push({ userPrompt, options });
    if (calls.length === 1) return JSON.stringify(twoEpisodePlan);
    if (calls.length === 2) {
      return JSON.stringify([{
        episode: 1,
        title: '第一集',
        content: ('第一集正文和结尾独有标记A7。').repeat(40),
      }]);
    }
    return JSON.stringify([{
      episode: 2,
      title: '第二集',
      content: ('第二集正文和结局独有标记B9。').repeat(40),
    }]);
  };

  const out = await generateStory(
    {},
    logStub,
    { premise: '两集悬疑故事', episode_count: 2, plan_first: true },
    { generateText }
  );

  assert.strictEqual(calls.length, 3, '应生成 1 次计划，再分别生成 2 集正文');
  assert.strictEqual(out.episodes.length, 2);
  assert.match(calls[2].userPrompt, /A7/, '第二集必须携带上一集结尾作为连续性锚点');
  assert.ok((calls[1].options.max_tokens || 0) <= 4096, '单集正文输出预算必须受控');
  assert.ok((calls[2].options.max_tokens || 0) <= 4096, '单集正文输出预算必须受控');
});

test('plan_first 收到 finish_reason=length 时丢弃截断结果并重试', async () => {
  const calls = [];
  const generateText = async (_db, _log, _service, _userPrompt, _systemPrompt, options) => {
    calls.push(true);
    if (calls.length === 1) return JSON.stringify(makePlan());
    if (calls.length === 2) {
      if (options.onFinish) options.onFinish({ finish_reason: 'length' });
      return JSON.stringify([{
        episode: 1,
        title: '被截断',
        content: '看起来很长但实际末尾缺失。'.repeat(40),
      }]);
    }
    return JSON.stringify(makeEpisode());
  };

  const out = await generateStory(
    {},
    logStub,
    { premise: '女孩雨夜回老宅', episode_count: 1, plan_first: true },
    { generateText }
  );

  assert.strictEqual(calls.length, 3, 'finish_reason=length 必须触发重写');
  assert.strictEqual(out.episodes[0].title, '雨夜遗信');
});

test('20 集模式不再请求 44000 token 的单次输出', async () => {
  const plan = makePlan({
    episodes: Array.from({ length: 20 }, (_, index) => ({
      episode: index + 1,
      goal: `目标${index + 1}`,
      conflict: `冲突${index + 1}`,
      turning_point: `转折${index + 1}`,
      cliffhanger: `悬念${index + 1}`,
    })),
  });
  const calls = [];
  const generateText = async (_db, _log, _service, _prompt, _system, options) => {
    calls.push(options);
    if (calls.length === 1) return JSON.stringify(plan);
    const number = calls.length - 1;
    return JSON.stringify([{
      episode: number,
      title: `第${number}集`,
      content: (`第${number}集完整正文。`).repeat(70),
    }]);
  };

  const out = await generateStory(
    {},
    logStub,
    { premise: '二十集长篇短剧', episode_count: 20, plan_first: true },
    { generateText }
  );

  assert.strictEqual(out.episodes.length, 20);
  assert.ok((calls[0].options?.max_tokens ?? calls[0].max_tokens) <= 6000);
  assert.ok(calls.slice(1).every((call) => (call.max_tokens || 0) <= 4096));
});

test('故事计划 finish_reason=length 时不接受半截计划', async () => {
  const calls = [];
  let planCalls = 0;
  const generateText = async (_db, _log, _service, _prompt, _system, options) => {
    calls.push(true);
    if (options.scene_key === 'story_planning') {
      planCalls += 1;
      if (options.onFinish) {
        options.onFinish({ finish_reason: planCalls === 1 ? 'length' : 'stop' });
      }
      return JSON.stringify(makePlan());
    }
    return JSON.stringify(makeEpisode());
  };

  await generateStory(
    {},
    logStub,
    { premise: '女孩雨夜回老宅', episode_count: 1, plan_first: true },
    { generateText }
  );

  assert.strictEqual(calls.length, 3, '被截断的计划必须重试，不能直接用于正文');
});

test('generateStory 默认启用计划优先，避免普通入口继续走无约束单次生成', async () => {
  const scenes = [];
  const generateText = async (_db, _log, _service, _prompt, _system, options) => {
    scenes.push(options.scene_key);
    if (options.scene_key === 'story_planning') return JSON.stringify(makePlan());
    return JSON.stringify(makeEpisode());
  };

  await generateStory(
    {},
    logStub,
    { premise: '普通入口生成故事', episode_count: 1 },
    { generateText }
  );

  assert.deepStrictEqual(scenes, ['story_planning', 'story_generation']);
});
