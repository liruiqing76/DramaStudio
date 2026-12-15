const aiClient = require('./aiClient');
const { safeParseAIJSON } = require('../utils/safeJson');
const { looksLikeRefusal } = require('./oneClickValidation');

const NOVEL_PLAN_ATTEMPTS = 2;
const NOVEL_CHAPTER_ATTEMPTS = 2;
const NOVEL_PLAN_MAX_TOKENS = 3000;
const NOVEL_CHAPTER_MAX_TOKENS = 4096;
const PREVIOUS_TAIL_CHARS = 1000;

function text(value) {
  return value == null ? '' : String(value).trim();
}

function normalizeChapterCount(value) {
  return Math.max(1, Math.min(20, Number(value) || 1));
}

function normalizeWordsPerChapter(value) {
  return Math.max(800, Math.min(4000, Number(value) || 1200));
}

function buildPlanSystemPrompt(language, chapterCount, wordsPerChapter) {
  const isEn = String(language || '').toLowerCase() === 'en';
  if (isEn) {
    return `You are a senior serialized fiction architect. Create a complete novel outline before writing chapters.
Return ONLY JSON:
{"title":"","premise":"","theme":"","characters":[{"name":"","role":"","goal":"","flaw":""}],"chapters":[{"chapter":1,"title":"","goal":"","conflict":"","turning_point":"","hook":""}]}
Rules:
- Exactly ${chapterCount} chapters, each planned for about ${wordsPerChapter} words.
- Every chapter needs a goal, conflict, turning point and ending hook.
- Preserve character motivation and continuity across chapters.
- Do not add arbitrary twists without setup.`;
  }
  return `你是一位擅长长篇连载与短剧改编的资深小说架构师。必须先设计可改编的完整小说大纲，再开始写正文。
只返回 JSON：
{"title":"","premise":"","theme":"","characters":[{"name":"","role":"","goal":"","flaw":""}],"chapters":[{"chapter":1,"title":"","goal":"","conflict":"","turning_point":"","hook":""}]}
要求：
1. 恰好规划 ${chapterCount} 章，每章正文目标约 ${wordsPerChapter} 字。
2. 每章都必须有明确目标、冲突、转折和结尾钩子。
3. 人物动机、关系和信息差跨章连续，不能为了反转突然降智。
4. 每个反转必须在前文有线索，不允许凭空加入与主线无关的事件。
5. 内容必须适合后续改编成短剧：动作、对白、场景和冲突都能直接影视化。`;
}

function validateNovelPlan(plan, chapterCount) {
  const errors = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return ['大纲必须是 JSON 对象'];
  if (!text(plan.title)) errors.push('缺少小说标题');
  if (!text(plan.premise)) errors.push('缺少主线梗概');
  if (!Array.isArray(plan.characters) || plan.characters.length === 0) {
    errors.push('至少需要一个核心人物');
  }
  if (!Array.isArray(plan.chapters)) {
    errors.push('缺少 chapters 数组');
  } else {
    if (plan.chapters.length !== chapterCount) {
      errors.push(`章节数应为 ${chapterCount}，实际为 ${plan.chapters.length}`);
    }
    plan.chapters.forEach((chapter, index) => {
      if (!chapter || typeof chapter !== 'object') {
        errors.push(`第 ${index + 1} 章规划不是对象`);
        return;
      }
      for (const key of ['goal', 'conflict', 'turning_point', 'hook']) {
        if (!text(chapter[key])) errors.push(`第 ${index + 1} 章缺少 ${key}`);
      }
    });
  }
  return errors;
}

async function generateNovelPlan({
  db,
  log,
  body,
  chapterCount,
  wordsPerChapter,
  generateText,
}) {
  const systemPrompt = buildPlanSystemPrompt(body.language, chapterCount, wordsPerChapter);
  let userPrompt = [
    `小说标题：${text(body.title) || '未命名小说'}`,
    `故事梗概：${text(body.premise)}`,
    body.genre ? `类型：${text(body.genre)}` : '',
    body.style ? `风格：${text(body.style)}` : '',
    `计划章节：${chapterCount}`,
    `每章目标字数：${wordsPerChapter}`,
  ].filter(Boolean).join('\n\n');
  let lastErrors = [];

  for (let attempt = 0; attempt < NOVEL_PLAN_ATTEMPTS; attempt += 1) {
    let finishMeta = null;
    const raw = await generateText(db, log, 'text', userPrompt, systemPrompt, {
      scene_key: 'novel_writing_plan',
      temperature: 0.4,
      max_tokens: Math.min(NOVEL_PLAN_MAX_TOKENS, Math.max(1400, 700 + chapterCount * 220)),
      allow_truncated: true,
      onFinish: (meta) => { finishMeta = meta; },
    });
    if (finishMeta && (finishMeta.finish_reason === 'length' || finishMeta.used_reasoning_fallback)) {
      lastErrors = [finishMeta.used_reasoning_fallback ? '只返回了推理过程' : '小说大纲被截断'];
    } else {
      let parsed = null;
      try {
        parsed = safeParseAIJSON(raw, log);
      } catch (e) {
        lastErrors = [`JSON 解析失败：${e.message}`];
      }
      if (parsed) {
        lastErrors = validateNovelPlan(parsed, chapterCount);
        if (lastErrors.length === 0) return parsed;
      }
    }
    userPrompt += `\n\n上一次大纲未通过校验：${lastErrors.join('；')}。请修正后输出完整 JSON，不要解释。`;
  }
  throw new Error(`小说大纲生成失败：${lastErrors.join('；') || '模型未返回有效大纲'}`);
}

function parseChapterResponse(raw, fallbackChapter, fallbackTitle) {
  let parsed = null;
  try {
    parsed = safeParseAIJSON(raw, null);
  } catch (_) {
    return null;
  }
  if (Array.isArray(parsed)) parsed = parsed[0];
  if (parsed && Array.isArray(parsed.chapters)) parsed = parsed.chapters[0];
  if (!parsed || typeof parsed !== 'object') return null;
  const content = text(parsed.content || parsed.script || parsed.text || parsed.body);
  if (!content) return null;
  return {
    chapter: Number(parsed.chapter || parsed.index || fallbackChapter),
    title: text(parsed.title) || fallbackTitle,
    content,
  };
}

function buildChapterSystemPrompt(language, chapterNumber, wordsPerChapter) {
  const isEn = String(language || '').toLowerCase() === 'en';
  if (isEn) {
    return `You are writing chapter ${chapterNumber} of a serialized novel for later screen adaptation.
Target about ${wordsPerChapter} words. Follow the approved outline exactly.
Keep actions, dialogue, locations and information visible and concrete. End with the planned hook.
Do not add core characters or twists not established by the outline.
Return ONLY JSON: {"chapter":${chapterNumber},"title":"","content":""}.`;
  }
  return `你是连载小说作者，正在写第 ${chapterNumber} 章，之后会改编为短剧。
本章目标约 ${wordsPerChapter} 字，必须严格执行已确认大纲。
要求：
1. 使用具体动作、对白、场景和感官细节推进，避免角色只靠内心独白做决定。
2. 人物每一步行动都要有刺激、动机和后果，禁止突然降智。
3. 严格保持人物姓名、关系、已知信息与前文连续。
4. 不新增计划外核心人物或关键设定；反转必须有前文线索。
5. 结尾完成本章转折并留下大纲规定的钩子。
只返回 JSON：{"chapter":${chapterNumber},"title":"","content":""}`;
}

function buildChapterUserPrompt({ title, premise, plan, chapterPlan, chapterNumber, previousContent }) {
  const previousTail = text(previousContent).slice(-PREVIOUS_TAIL_CHARS);
  return [
    `小说标题：${title}`,
    `主线梗概：${premise}`,
    `完整大纲：\n${JSON.stringify(plan, null, 2)}`,
    `本章只执行第 ${chapterNumber} 章规划：\n${JSON.stringify(chapterPlan, null, 2)}`,
    previousTail
      ? `上一章结尾原文（仅用于衔接，不得复述）：\n${previousTail}`
      : '这是第一章，不需要承接上一章。',
  ].join('\n\n');
}

async function writeChapter({
  db,
  log,
  body,
  plan,
  chapterPlan,
  chapterIndex,
  previousContent,
  wordsPerChapter,
  generateText,
}) {
  const chapterNumber = chapterIndex + 1;
  const systemPrompt = buildChapterSystemPrompt(body.language, chapterNumber, wordsPerChapter);
  let userPrompt = buildChapterUserPrompt({
    title: text(body.title) || plan.title,
    premise: text(body.premise) || plan.premise,
    plan,
    chapterPlan,
    chapterNumber,
    previousContent,
  });
  let lastErrors = [];
  const minChars = Math.max(400, Math.floor(wordsPerChapter * 0.45));

  for (let attempt = 0; attempt < NOVEL_CHAPTER_ATTEMPTS; attempt += 1) {
    lastErrors = [];
    let finishMeta = null;
    const raw = await generateText(db, log, 'text', userPrompt, systemPrompt, {
      scene_key: 'novel_writing_chapter',
      temperature: 0.65,
      max_tokens: NOVEL_CHAPTER_MAX_TOKENS,
      allow_truncated: true,
      onFinish: (meta) => { finishMeta = meta; },
    });
    if (finishMeta && (finishMeta.finish_reason === 'length' || finishMeta.used_reasoning_fallback)) {
      lastErrors = [finishMeta.used_reasoning_fallback ? '只返回了推理过程' : '章节正文达到输出上限后被截断'];
    } else {
      const chapter = parseChapterResponse(raw, chapterNumber, chapterPlan.title || `第${chapterNumber}章`);
      if (!chapter) {
        lastErrors = ['返回内容不是合法章节 JSON'];
      } else {
        if (chapter.content.length < minChars) lastErrors.push(`正文过短：${chapter.content.length}/${minChars}`);
        if (looksLikeRefusal(chapter.content).refusal) lastErrors.push('返回的是拒稿说明而不是小说正文');
        if (lastErrors.length === 0) return { ...chapter, chapter: chapterNumber };
      }
    }
    userPrompt += `\n\n上一次章节未通过校验：${lastErrors.join('；')}。请重写本章完整正文，不要续写半截 JSON，不要解释。`;
    log && log.warn && log.warn('Novel chapter validation failed', {
      chapter: chapterNumber,
      attempt: attempt + 1,
      errors: lastErrors,
    });
  }
  throw new Error(`第 ${chapterNumber} 章生成失败：${lastErrors.join('；') || '模型未返回有效正文'}`);
}

async function writeNovel(db, log, body = {}, deps = {}) {
  const title = text(body.title);
  const premise = text(body.premise || body.prompt || body.story);
  if (!premise) throw new Error('请提供小说梗概或故事方向');
  const chapterCount = normalizeChapterCount(body.chapter_count);
  const wordsPerChapter = normalizeWordsPerChapter(body.words_per_chapter);
  const generateText =
    typeof deps.generateText === 'function'
      ? deps.generateText
      : aiClient.generateText.bind(aiClient);

  const plan = await generateNovelPlan({
    db,
    log,
    body: { ...body, title: title || undefined, premise },
    chapterCount,
    wordsPerChapter,
    generateText,
  });

  const chapters = [];
  let previousContent = '';
  for (let index = 0; index < chapterCount; index += 1) {
    const chapter = await writeChapter({
      db,
      log,
      body: { ...body, title: title || plan.title, premise },
      plan,
      chapterPlan: plan.chapters[index],
      chapterIndex: index,
      previousContent,
      wordsPerChapter,
      generateText,
    });
    chapters.push({
      index: index + 1,
      ...chapter,
      word_count: chapter.content.replace(/\s+/g, '').length,
    });
    previousContent = chapter.content;
  }

  return {
    title: title || plan.title,
    premise,
    plan,
    chapters,
  };
}

function parseAdaptedEpisode(raw, fallbackEpisode, fallbackTitle) {
  let parsed = null;
  try {
    parsed = safeParseAIJSON(raw, null);
  } catch (_) {
    return null;
  }
  if (Array.isArray(parsed)) parsed = parsed[0];
  if (parsed && Array.isArray(parsed.episodes)) parsed = parsed.episodes[0];
  if (!parsed || typeof parsed !== 'object') return null;
  const content = text(parsed.content || parsed.script_content || parsed.script || parsed.text);
  if (!content) return null;
  return {
    episode: Number(parsed.episode || fallbackEpisode),
    title: text(parsed.title) || fallbackTitle,
    content,
  };
}

async function adaptOneChapter({
  db,
  log,
  title,
  chapter,
  chapterIndex,
  generateText,
}) {
  const episodeNumber = chapterIndex + 1;
  const chapterTitle = text(chapter.title) || `第${episodeNumber}章`;
  const source = text(chapter.content || chapter.script).slice(0, 8000);
  if (!source) throw new Error(`第 ${episodeNumber} 章内容为空`);
  const systemPrompt = `你是资深短剧改编编剧。请把一章小说改编为 1 集可直接分镜的短剧剧本。
规则：
1. 保留原章节的核心事件、人物动机、冲突结果和结尾钩子，不改变主线。
2. 输出约700～1000字中文剧本，包含可拍动作、表情、场景和对白，不输出镜头编号。
3. 删除无法影视化的长段心理独白和说明文，把情绪改写为动作、表情和道具。
4. 对白口语化，每句话推动人物关系或冲突。
5. 不新增原章节没有的核心人物和关键道具。
只返回 JSON 数组，且只能包含 1 集：
[{"episode":${episodeNumber},"title":"","content":"本集剧本正文"}]`;
  let userPrompt = `小说名称：${text(title) || '未命名小说'}
章节：${chapterTitle}

小说原文：
${source}`;
  let lastErrors = [];
  for (let attempt = 0; attempt < NOVEL_CHAPTER_ATTEMPTS; attempt += 1) {
    lastErrors = [];
    let finishMeta = null;
    const raw = await generateText(db, log, 'text', userPrompt, systemPrompt, {
      scene_key: 'novel_adapt_script',
      temperature: 0.5,
      max_tokens: NOVEL_CHAPTER_MAX_TOKENS,
      allow_truncated: true,
      onFinish: (meta) => { finishMeta = meta; },
    });
    if (finishMeta && (finishMeta.finish_reason === 'length' || finishMeta.used_reasoning_fallback)) {
      lastErrors = [finishMeta.used_reasoning_fallback ? '只返回了推理过程' : '剧本改编达到输出上限后被截断'];
    } else {
      const episode = parseAdaptedEpisode(raw, episodeNumber, chapterTitle);
      if (!episode) {
        lastErrors = ['返回内容不是合法分集剧本 JSON'];
      } else {
        if (episode.content.length < 400) lastErrors.push(`剧本过短：${episode.content.length}/400`);
        if (looksLikeRefusal(episode.content).refusal) lastErrors.push('返回的是拒稿说明');
        if (lastErrors.length === 0) return episode;
      }
    }
    userPrompt += `\n\n上一次改编未通过校验：${lastErrors.join('；')}。请重写当前一集完整 JSON，不要解释。`;
  }
  throw new Error(`第 ${episodeNumber} 集改编失败：${lastErrors.join('；') || '模型未返回有效剧本'}`);
}

async function adaptNovelToScripts(db, log, body = {}, deps = {}) {
  const chapters = Array.isArray(body.chapters) ? body.chapters : [];
  if (chapters.length === 0) throw new Error('至少提供一章小说内容');
  const generateText =
    typeof deps.generateText === 'function'
      ? deps.generateText
      : aiClient.generateText.bind(aiClient);
  const episodes = [];
  for (let index = 0; index < chapters.length; index += 1) {
    const episode = await adaptOneChapter({
      db,
      log,
      title: body.title,
      chapter: chapters[index],
      chapterIndex: index,
      generateText,
    });
    episodes.push({
      episode: index + 1,
      title: episode.title,
      script_content: episode.content,
      content: episode.content,
    });
  }
  return { title: text(body.title), episodes };
}

module.exports = {
  writeNovel,
  adaptNovelToScripts,
  validateNovelPlan,
};
