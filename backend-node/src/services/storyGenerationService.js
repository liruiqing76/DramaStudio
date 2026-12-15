// 根据故事梗概 + 风格/类型/集数，调用文本模型生成扩展后的故事/剧本（JSON 数组格式）
const aiClient = require('./aiClient');
const promptI18n = require('./promptI18n');
const storyTemplateMatcher = require('./storyTemplateMatcher');
const { safeParseAIJSON } = require('../utils/safeJson');
const loadConfig = require('../config').loadConfig;
const { looksLikeRefusal } = require('./oneClickValidation');

const STORY_PLAN_ATTEMPTS = 2;
const STORY_SCRIPT_ATTEMPTS = 2;
const EPISODE_SCRIPT_MAX_TOKENS = 4096;
const EPISODE_CONTEXT_TAIL_CHARS = 900;

function cleanText(value) {
  return value == null ? '' : String(value).trim();
}

function parseGeneratedEpisodes(rawText, log) {
  let parsed = null;
  try {
    parsed = safeParseAIJSON(rawText, log);
  } catch (e) {
    log && log.warn && log.warn('Story JSON parse failed', { error: e.message });
    return { episodes: [], parsed: false };
  }

  let episodeList = null;
  if (Array.isArray(parsed)) {
    episodeList = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const arrKey = Object.keys(parsed).find((key) => Array.isArray(parsed[key]));
    if (arrKey) {
      episodeList = parsed[arrKey];
    } else if (parsed.content || parsed.episode) {
      episodeList = [parsed];
    }
  }

  if (!Array.isArray(episodeList)) return { episodes: [], parsed: true };
  const episodes = episodeList.map((ep, index) => {
    const number = Number(ep && ep.episode != null ? ep.episode : index + 1);
    return {
      episode: number,
      title: cleanText(ep && ep.title) || `Episode ${number}`,
      content: cleanText(ep && (ep.content || ep.script || ep.text || ep.body)),
    };
  }).filter((ep) => ep.content.length > 0);
  return { episodes, parsed: true };
}

function validateGeneratedEpisodes(episodes, episodeCount, isEn) {
  const errors = [];
  if (!Array.isArray(episodes) || episodes.length === 0) {
    return ['no valid episode content'];
  }
  if (episodes.length !== episodeCount) {
    errors.push(`expected ${episodeCount} episodes, got ${episodes.length}`);
  }
  const minChars = isEn ? 1000 : 500;
  episodes.forEach((ep, index) => {
    const length = cleanText(ep.content).length;
    if (looksLikeRefusal(ep.content).refusal) {
      errors.push(`episode ${index + 1} is a refusal, not a script`);
    }
    if (length < minChars) {
      errors.push(`episode ${index + 1} too short: ${length}/${minChars}`);
    }
  });
  return errors;
}

function buildStoryPlanSystemPrompt(isEn, episodeCount) {
  if (isEn) {
    return `You are a senior short-drama story architect. Before drafting the script, create a coherent causal plan.

Return ONLY a JSON object with this shape:
{
  "title": "",
  "core_conflict": "",
  "protagonist": {"name": "", "goal": "", "obstacle": "", "stakes": ""},
  "antagonist": {"name": "", "goal": ""},
  "relationships": [{"from": "", "to": "", "relation": "", "tension": ""}],
  "setups": [{"clue": "", "payoff": ""}],
  "episodes": [
    {"episode": 1, "goal": "", "conflict": "", "turning_point": "", "cliffhanger": ""}
  ]
}

Rules:
- Produce exactly ${episodeCount} episode plan item(s).
- Every major action must follow because / therefore / but causality.
- A twist must be supported by a setup or clue in the plan.
- Keep names, goals, relationships and clues stable across episodes.
- Do not use arbitrary classic tropes unless they serve this premise.
- Write all story content in English.`;
  }
  return `你是一位资深短剧故事架构师。写正文之前，必须先建立可验证的因果计划，不能靠临时堆砌反转。

只返回一个 JSON 对象，格式如下：
{
  "title": "",
  "core_conflict": "",
  "protagonist": {"name": "", "goal": "", "obstacle": "", "stakes": ""},
  "antagonist": {"name": "", "goal": ""},
  "relationships": [{"from": "", "to": "", "relation": "", "tension": ""}],
  "setups": [{"clue": "", "payoff": ""}],
  "episodes": [
    {"episode": 1, "goal": "", "conflict": "", "turning_point": "", "cliffhanger": ""}
  ]
}

硬性要求：
1. 必须恰好规划 ${episodeCount} 集。
2. 主角必须有明确目标、直接阻碍和失败代价。
3. 每个关键事件必须形成「因为→所以→但是」的因果链，禁止人物为了推动反转突然降智。
4. 反转必须有前文线索或信息差支撑；没有铺垫就不允许写反转。
5. 人物姓名、关系、目标、已知信息和伏笔必须跨集稳定。
6. 不要为了套模板强行加入与原始梗概无关的霸总、失忆、绝症、绑架等套路。
7. 全部故事内容使用中文。`;
}

function buildStoryPlanUserPrompt(premise, style, type, episodeCount) {
  const parts = [
    `故事梗概：\n${premise}`,
    `目标集数：${episodeCount}`,
  ];
  if (style) parts.push(`视觉/时代风格：${style}`);
  if (type) parts.push(`类型：${type}`);
  parts.push('请先完成故事计划，不要开始写完整对白和正文。');
  return parts.join('\n\n');
}

function validateStoryPlan(plan, episodeCount) {
  const errors = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    return ['输出必须是 JSON 对象'];
  }
  if (!cleanText(plan.core_conflict)) errors.push('缺少 core_conflict');
  if (!plan.protagonist || typeof plan.protagonist !== 'object') {
    errors.push('缺少 protagonist');
  } else {
    if (!cleanText(plan.protagonist.name)) errors.push('主角缺少姓名');
    if (!cleanText(plan.protagonist.goal)) errors.push('主角缺少明确目标');
    if (!cleanText(plan.protagonist.obstacle)) errors.push('主角缺少直接阻碍');
  }
  if (!Array.isArray(plan.episodes)) {
    errors.push('缺少 episodes 数组');
  } else {
    if (plan.episodes.length !== episodeCount) {
      errors.push(`分集计划数量应为 ${episodeCount}，实际为 ${plan.episodes.length}`);
    }
    plan.episodes.forEach((ep, index) => {
      if (!ep || typeof ep !== 'object') {
        errors.push(`第 ${index + 1} 集计划不是对象`);
        return;
      }
      if (!cleanText(ep.goal)) errors.push(`第 ${index + 1} 集缺少 goal`);
      if (!cleanText(ep.conflict)) errors.push(`第 ${index + 1} 集缺少 conflict`);
      const hasOutcome = ['turning_point', 'cliffhanger', 'resolution', 'payoff']
        .some((key) => cleanText(ep[key]));
      if (!hasOutcome) errors.push(`第 ${index + 1} 集缺少转折/结局规划`);
    });
  }
  return errors;
}

async function generateValidatedStoryPlan({
  db,
  log,
  cfg,
  premise,
  style,
  type,
  episodeCount,
  generateText,
  model,
}) {
  const isEn = promptI18n.isEnglish(cfg);
  const systemPrompt = buildStoryPlanSystemPrompt(isEn, episodeCount);
  let userPrompt = buildStoryPlanUserPrompt(premise, style, type, episodeCount);
  let lastErrors = [];

  for (let attempt = 0; attempt < STORY_PLAN_ATTEMPTS; attempt += 1) {
    let finishMeta = null;
    const raw = await generateText(db, log, 'text', userPrompt, systemPrompt, {
      scene_key: 'story_planning',
      model: model || undefined,
      temperature: 0.35,
      max_tokens: Math.min(6000, Math.max(1800, 800 + episodeCount * 260)),
      allow_truncated: true,
      onFinish: (meta) => { finishMeta = meta; },
    });
    if (finishMeta && (finishMeta.finish_reason === 'length' || finishMeta.used_reasoning_fallback)) {
      lastErrors = [finishMeta.used_reasoning_fallback
        ? '模型只返回了推理过程，没有最终计划'
        : '计划输出达到 max_tokens 后被截断'];
      userPrompt += `\n\n上一次计划未通过校验：${lastErrors.join('；')}。请压缩重复描述并重新输出完整 JSON，不要解释。`;
      log && log.warn && log.warn('Story plan validation failed', {
        attempt: attempt + 1,
        errors: lastErrors,
      });
      continue;
    }
    let parsed = null;
    try {
      parsed = safeParseAIJSON(raw, log);
    } catch (e) {
      lastErrors = [`JSON 解析失败：${e.message}`];
    }
    if (parsed) {
      lastErrors = validateStoryPlan(parsed, episodeCount);
      if (lastErrors.length === 0) return parsed;
    }
    userPrompt += `\n\n上一次计划未通过校验：${lastErrors.join('；')}。请修正后重新输出完整 JSON，不要解释。`;
    log && log.warn && log.warn('Story plan validation failed', {
      attempt: attempt + 1,
      errors: lastErrors,
    });
  }

  throw new Error(`故事计划生成失败：${lastErrors.join('；') || '模型未返回有效计划'}`);
}

function buildSingleEpisodePrompt(basePrompt, storyPlan, episodeIndex, previousContent) {
  const episodePlan = storyPlan.episodes[episodeIndex];
  const previousTail = cleanText(previousContent).slice(-EPISODE_CONTEXT_TAIL_CHARS);
  const continuityBlock = previousTail
    ? `\n\n【上一集结尾原文（只用于承接状态、动作与悬念，不得复述）】\n${previousTail}`
    : '';
  return `${basePrompt}

【本轮只生成第 ${episodeIndex + 1} 集】
必须执行的故事计划：
${JSON.stringify(episodePlan, null, 2)}

约束：
1. 只输出第 ${episodeIndex + 1} 集的 JSON 数组，数组中只能有 1 个对象。
2. 不得提前写后续集，不得复述上一集，不得擅自新增计划外核心人物或关键道具。
3. 开场承接上一集结尾；本集结束必须完成计划中的状态变化或悬念。
4. 每个关键动作都要有明确动机和直接后果；没有铺垫不得硬塞反转。${continuityBlock}`;
}

function buildPlanModeEpisodeSystemPrompt(isEn, episodeIndex, episodeCount) {
  if (isEn) {
    return `You are a senior short-drama screenwriter executing an approved story plan.

The story plan is the highest authority. Generate only episode ${episodeIndex + 1}/${episodeCount}.
Requirements:
- 600-1000 words, concrete actions and natural dialogue, no camera/shot formatting.
- Build a causal chain: goal -> obstacle -> choice -> consequence -> ending state.
- Do not sacrifice logic just to complete a template; do not force a twist when the plan gives no setup.
- Reuse planned names, relationships, clues and outcomes; do not invent new core characters or key props.
- Carry over the previous episode's ending state, then produce a clear state change or cliffhanger.
- Include exact character and scene anchor lines at the start so downstream extraction can reuse them.
- Return ONLY a JSON array containing exactly one object: {"episode": ${episodeIndex + 1}, "title": "", "content": ""}.`;
  }
  return `你是一位执行已确认故事计划的资深短剧编剧。

【最高优先级】故事计划是最高优先级。本次只写第 ${episodeIndex + 1}/${episodeCount} 集。

写作要求：
1. 正文约700～1000字，用中文；只写可见动作、表情与口语对白，禁止镜头编号和分镜格式。
2. 必须形成因果链：目标 → 阻碍 → 选择 → 直接后果 → 本集结束状态。
3. 禁止为了完成模板而硬塞反转；计划没有铺垫时，用阻碍升级、信息揭示或选择的代价推进。
4. 严格复用计划中的姓名、关系、线索与结果；禁止新增计划外核心人物或关键道具。
5. 第2集起必须承接上一集结尾状态，本集结尾必须产生明确的新变化或悬念。
6. 开头保留【人物锚点】和【本集场景】两行，供下游角色、场景和画面一致性复用。
7. 每个重要行动都必须有前一刺激和后一后果，禁止人物突然降智或凭空知道信息。

只返回纯 JSON 数组，数组中只能有 1 个对象：
[{"episode":${episodeIndex + 1},"title":"本集标题","content":"本集正文"}]`;
}

async function requestSingleEpisodeFromPlan({
  db,
  log,
  cfg,
  storyPlan,
  generateText,
  basePrompt,
  systemPrompt,
  episodeIndex,
  previousContent,
  episodeCount,
  model,
}) {
  let prompt = buildSingleEpisodePrompt(basePrompt, storyPlan, episodeIndex, previousContent);
  let lastErrors = [];
  const isEn = promptI18n.isEnglish(cfg);
  const episodeSystemPrompt = buildPlanModeEpisodeSystemPrompt(isEn, episodeIndex, episodeCount);

  for (let attempt = 0; attempt < STORY_SCRIPT_ATTEMPTS; attempt += 1) {
    let finishMeta = null;
    const rawText = await generateText(db, log, 'text', prompt, episodeSystemPrompt, {
      scene_key: 'story_generation',
      model: model || undefined,
      temperature: 0.55,
      max_tokens: EPISODE_SCRIPT_MAX_TOKENS,
      allow_truncated: true,
      onFinish: (meta) => { finishMeta = meta; },
    });
    log && log.info && log.info('Story episode raw response', {
      episode: episodeIndex + 1,
      text_length: (rawText || '').length,
      finish_reason: finishMeta && finishMeta.finish_reason,
      attempt: attempt + 1,
    });

    const parsed = parseGeneratedEpisodes(rawText, log);
    const truncated =
      (finishMeta && finishMeta.finish_reason === 'length') ||
      (finishMeta && finishMeta.used_reasoning_fallback);
    if (truncated) {
      lastErrors = [finishMeta.used_reasoning_fallback
        ? '模型只返回了推理过程，没有最终正文'
        : '输出达到 max_tokens 后被截断'];
    } else if (parsed.episodes.length === 1) {
      const candidate = {
        ...parsed.episodes[0],
        episode: parsed.episodes[0].episode || episodeIndex + 1,
      };
      lastErrors = validateGeneratedEpisodes([candidate], 1, isEn);
      if (lastErrors.length === 0) return candidate;
    } else {
      lastErrors = [parsed.parsed
        ? `本轮必须只返回 1 集，实际解析到 ${parsed.episodes.length} 集`
        : '返回内容不是合法 JSON'];
    }

    prompt += `\n\n上一次第 ${episodeIndex + 1} 集未通过校验：${lastErrors.join('；')}。请只重写当前一集完整 JSON，不要续写半截文本，不要解释。`;
    log && log.warn && log.warn('Story episode validation failed', {
      episode: episodeIndex + 1,
      attempt: attempt + 1,
      errors: lastErrors,
    });
  }

  throw new Error(`第 ${episodeIndex + 1} 集生成失败：${lastErrors.join('；') || '模型未返回有效正文'}`);
}

async function generateValidatedScriptFromPlan({
  db,
  log,
  cfg,
  storyPlan,
  generateText,
  userPrompt,
  systemPrompt,
  episodeCount,
  model,
}) {
  const episodes = [];
  let previousContent = '';
  for (let index = 0; index < episodeCount; index += 1) {
    const episode = await requestSingleEpisodeFromPlan({
      db,
      log,
      cfg,
      storyPlan,
      generateText,
      basePrompt: userPrompt,
      systemPrompt,
      episodeIndex: index,
      previousContent,
      episodeCount,
      model,
    });
    episodes.push(episode);
    previousContent = episode.content;
  }
  return { episodes, plan: storyPlan };
}

async function generateValidatedScriptFromPlanLegacy({
  db,
  log,
  cfg,
  storyPlan,
  generateText,
  userPrompt,
  systemPrompt,
  episodeCount,
  model,
  minTokensNeeded,
}) {
  let prompt = userPrompt;
  let lastErrors = [];
  const isEn = promptI18n.isEnglish(cfg);

  for (let attempt = 0; attempt < STORY_SCRIPT_ATTEMPTS; attempt += 1) {
    const rawText = await generateText(db, log, 'text', prompt, systemPrompt, {
      scene_key: 'story_generation',
      model: model || undefined,
      temperature: 0.65,
      min_max_tokens: minTokensNeeded,
    });
    log && log.info && log.info('Story raw response', {
      text_length: (rawText || '').length,
      episode_count: episodeCount,
      text_preview: (rawText || '').slice(0, 200),
      attempt: attempt + 1,
    });

    const parsed = parseGeneratedEpisodes(rawText, log);
    if (parsed.episodes.length > 0) {
      lastErrors = validateGeneratedEpisodes(parsed.episodes, episodeCount, isEn);
      if (lastErrors.length === 0) {
        log && log.info && log.info('Story episodes parsed', { count: parsed.episodes.length });
        return { episodes: parsed.episodes, plan: storyPlan };
      }
    } else {
      lastErrors = [parsed.parsed ? 'JSON 中没有有效分集正文' : '返回内容不是合法 JSON'];
    }

    prompt += `\n\n上一次正文未通过校验：${lastErrors.join('；')}。请严格按计划重写完整 JSON 数组，保留所有集数与规定长度，不要输出解释。`;
    log && log.warn && log.warn('Story script validation failed', {
      attempt: attempt + 1,
      errors: lastErrors,
    });
  }

  throw new Error(`剧本生成失败：${lastErrors.join('；') || '模型未返回有效剧本'}`);
}

async function generateStory(db, log, body, deps = {}) {
  const premise = (body.premise || body.prompt || body.text || '').trim();
  if (!premise) {
    throw new Error('请提供故事梗概');
  }
  const cfg = loadConfig();
  const style = body.style || body.genre || null;
  const type = body.type || null;
  const episodeCount = Math.max(1, Math.min(20, Number(body.episode_count) || 1));
  const generateText =
    typeof deps.generateText === 'function'
      ? deps.generateText
      : aiClient.generateText.bind(aiClient);
  const planFirst = body.plan_first !== false;

  let storyPlan = null;
  if (planFirst) {
    storyPlan = await generateValidatedStoryPlan({
      db,
      log,
      cfg,
      premise,
      style,
      type,
      episodeCount,
      generateText,
      model: body.model,
    });
  }

  let systemPrompt = promptI18n.getStoryExpansionSystemPrompt(cfg, episodeCount);

  // 题材模板注入：让剧本创作有骨架可依，而不是每次「随意写一个剧本」。
  // 匹配失败/模板异常时静默降级，绝不影响主流程。
  if (!storyPlan) {
    try {
      const template = storyTemplateMatcher.matchTemplate(premise, style, type);
      if (template) {
        const guidance = storyTemplateMatcher.buildTemplateGuidance(template);
        if (guidance) {
          systemPrompt += '\n' + guidance;
          log && log.info && log.info('Story template matched', {
            template_id: template.id,
            template_name: template.name,
          });
        }
      } else {
        log && log.info && log.info('Story template not matched, using generic prompts', {});
      }
    } catch (e) {
      log && log.warn && log.warn('Story template matching failed, fallback to generic', { error: e.message });
    }
  }

  let userPrompt = promptI18n.buildStoryExpansionUserPrompt(cfg, premise, style, type, episodeCount);
  if (storyPlan) {
    userPrompt += `\n\n【已确认的故事计划（正文必须执行，不得擅自改变主要人物、核心冲突和伏笔回收）】\n${JSON.stringify(storyPlan, null, 2)}`;
    userPrompt += '\n\n写作时请把每个计划节点展开为可见动作和对白；每个结果都必须能追溯到前面的原因，每个反转都必须回收计划中的线索。';
  }

  // 每集约 800 字（中文）≈ 1600 token，多留余量作为最低需求；
  // 不使用 max_tokens 硬上限，而是用 min_max_tokens 确保即使用户 AI 配置了小上限也能保证基本输出量。
  const minTokensNeeded = Math.max(2000, episodeCount * 2200);
  if (storyPlan) {
    return generateValidatedScriptFromPlan({
      db,
      log,
      cfg,
      storyPlan,
      generateText,
      userPrompt,
      systemPrompt,
      episodeCount,
      model: body.model,
      minTokensNeeded,
    });
  }

  // 注意：不使用 json_mode=true，因为 response_format:json_object 要求返回 JSON 对象而非数组，
  // 会导致模型将数组包成 {"episodes":[...]} 对象，破坏解析逻辑。依靠 prompt 本身约束格式即可。
  const rawText = await generateText(db, log, 'text', userPrompt, systemPrompt, {
    scene_key: 'story_generation',
    model: body.model || undefined,
    temperature: storyPlan ? 0.65 : 0.8,
    min_max_tokens: minTokensNeeded,
  });

  log && log.info && log.info('Story raw response', {
    text_length: (rawText || '').length,
    episode_count: episodeCount,
    text_preview: (rawText || '').slice(0, 200),
  });

  // 解析 JSON，支持多种 AI 返回格式
  let parsed = null;
  try {
    parsed = safeParseAIJSON(rawText, log);
  } catch (e) {
    log && log.warn && log.warn('Story JSON parse failed', { error: e.message });
  }

  // 规范化为集数数组，兼容以下常见 AI 输出格式：
  // 1. 直接数组 [{episode,title,content}, ...]
  // 2. 包装对象 { episodes: [...] } 或 { data: [...] }
  // 3. 单个对象 {episode:1, title, content}（只生成1集时）
  let episodeList = null;
  if (Array.isArray(parsed)) {
    episodeList = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const keys = Object.keys(parsed);
    // 找第一个 value 是数组的字段（如 episodes / data / items）
    const arrKey = keys.find(k => Array.isArray(parsed[k]));
    if (arrKey) {
      episodeList = parsed[arrKey];
    } else if (parsed.content || parsed.episode) {
      // 单集对象
      episodeList = [parsed];
    }
  }

  if (episodeList && episodeList.length > 0) {
    const result = episodeList.map((ep, i) => ({
      episode: Number(ep.episode ?? i + 1),
      title: (ep.title || `第${Number(ep.episode ?? i + 1)}集`).trim(),
      content: (ep.content || ep.script || ep.text || ep.body || '').trim(),
    })).filter(ep => ep.content.length > 0);

    if (result.length > 0) {
      log && log.info && log.info('Story episodes parsed', { count: result.length });
      return { episodes: result, plan: storyPlan };
    }
  }

  // 兜底：JSON 解析失败或返回纯文本，把整段文本当作第 1 集正文
  log && log.warn && log.warn('Story JSON parse gave no valid episodes, treating as plain text', {
    text_length: (rawText || '').length,
  });
  const fallbackContent = (rawText || '').trim();
  return {
    episodes: [{
      episode: 1,
      title: '第1集',
      content: fallbackContent,
    }],
    plan: storyPlan,
  };
}

module.exports = {
  generateStory,
};
