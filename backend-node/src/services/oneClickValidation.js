/**
 * 一句话成片的「验收层」。
 *
 * 背景：编排层过去只判断「有没有返回值」，不判断「返回值是不是想要的东西」。
 * 实测事故：模型返回一段「无法生成剧本。原因说明：您提供的梗概显示为乱码…」的
 * 拒稿文本，被当成剧本一路走完 13 步，烧掉 25 分钟算力后产出一部「关于失败的短片」。
 *
 * 本模块的职责：在每一步产出之后、进入下一步之前，用内容特征判断产出是否可用。
 * 它不负责重试、不负责兜底，只负责给出明确的 ok/reason，让编排层能立刻失败。
 *
 * 设计原则：
 * 1. 宁可误杀可疑产出，也不要让拒稿文本流进下游（下游每一步都在花钱）。
 * 2. 判断依据是「结构标记」与「拒绝话术」的组合，而不是单一关键词，
 *    避免把正常剧本里恰好出现的「无法」二字误判。
 * 3. 每个失败原因都要能直接告诉用户下一步该做什么。
 */

/** 正常剧本应具备的结构标记（命中任一即认为有真实内容） */
const SCRIPT_STRUCTURE_MARKERS = [
  '【人物锚点】',
  '【本集场景】',
  '场景1',
  '场景 1',
  '镜头1',
  '镜头 1',
  '第一场',
  '人物：',
  '人物:',
];

/** 模型拒稿 / 无法完成任务时的典型话术 */
const REFUSAL_MARKERS = [
  '无法生成',
  '无法识别',
  '无法完成',
  '无法根据',
  '显示为乱码',
  '乱码或无效',
  '无效字符',
  '请重新提供',
  '请提供清晰',
  '请提供明确',
  '抱歉，我无法',
  '抱歉,我无法',
  '我不能生成',
  '作为AI',
  '作为 AI',
  '作为人工智能',
  'cannot generate',
  'unable to generate',
  'I cannot',
  'I am unable',
  'invalid characters',
  'garbled',
];

/** 判断文本是否更像一段「拒绝说明」而不是剧本 */
function looksLikeRefusal(text) {
  const s = String(text || '');
  if (!s.trim()) return { refusal: false, reason: '' };

  const hits = REFUSAL_MARKERS.filter((m) => s.includes(m));
  if (!hits.length) return { refusal: false, reason: '' };

  // 有明确剧本结构时，即使出现「无法」也认为是有内容的剧本
  const hasStructure = SCRIPT_STRUCTURE_MARKERS.some((m) => s.includes(m));
  if (hasStructure) return { refusal: false, reason: '' };

  return { refusal: true, hits };
}

/**
 * 校验剧本产出。
 * @returns {{ok:boolean, reason?:string, detail?:object}}
 */
function validateScript(content, { premise } = {}) {
  const s = String(content || '').trim();

  if (!s) {
    return { ok: false, reason: '剧本为空：模型没有返回任何内容' };
  }

  const refusal = looksLikeRefusal(s);
  if (refusal.refusal) {
    // 把模型自己给出的原因带出来，用户才知道要改什么
    const hint = String(s).replace(/\s+/g, ' ').slice(0, 180);
    return {
      ok: false,
      reason: `模型拒绝生成剧本（命中：${refusal.hits.slice(0, 3).join('、')}）。模型原话：${hint}`,
      detail: { kind: 'refusal', hits: refusal.hits },
    };
  }

  // 过短的内容几乎不可能是一集完整剧本。
  // 阈值取 60：真实库里合法剧本最短 139 字、平均 612 字，60 字以下基本是占位符或残句。
  if (s.length < 60) {
    return {
      ok: false,
      reason: `剧本内容过短（${s.length} 字），不足以支撑分镜生成。模型返回：${s.slice(0, 120)}`,
      detail: { kind: 'too_short', length: s.length },
    };
  }

  // 梗概本身是乱码时，模型即使硬写也会跑偏，提前拦下并给出可操作提示
  const premiseMojibake = detectMojibake(premise);
  if (premiseMojibake) {
    return {
      ok: false,
      reason: '故事梗概疑似乱码（出现连续问号），请用正常中文重新提交',
      detail: { kind: 'mojibake_premise', premise: String(premise || '').slice(0, 80) },
    };
  }

  return { ok: true };
}

/**
 * 检测「问号化」的乱码：中文经过错误编码转换后通常变成连续 ? 。
 * 正常中文里几乎不会出现 4 个以上连续问号。
 */
function detectMojibake(text) {
  const s = String(text || '');
  if (!s.trim()) return false;
  const runs = s.match(/\?{4,}/g);
  if (!runs) return false;
  // 纯英文问句不受影响：要求问号占比较高才判定为乱码
  const qCount = (s.match(/\?/g) || []).length;
  return qCount >= 4 && qCount / s.length > 0.2;
}

/**
 * 校验分镜产出。
 * 分镜是从剧本派生的，如果剧本是拒稿文本，分镜会把「错误卡片」当场景来画。
 * 所以这里同时检查分镜数量、关键字段，以及内容里是否出现拒稿话术。
 */
function validateStoryboards(rows, { minCount = 1 } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length < minCount) {
    return {
      ok: false,
      reason: `分镜数量不足：期望至少 ${minCount} 个，实际 ${list.length} 个`,
      detail: { kind: 'too_few', count: list.length },
    };
  }

  const poisoned = [];
  for (const sb of list) {
    const text = [sb.title, sb.description, sb.action, sb.image_prompt, sb.video_prompt]
      .filter(Boolean)
      .join(' ');
    const refusal = looksLikeRefusal(text);
    if (refusal.refusal) poisoned.push({ id: sb.id, hits: refusal.hits });
  }

  if (poisoned.length) {
    const first = poisoned[0];
    return {
      ok: false,
      reason: `${poisoned.length} 个分镜的内容是「模型拒稿说明」而非剧情（如分镜 #${first.id} 命中：${first.hits.slice(0, 3).join('、')}）。请检查剧本是否生成成功。`,
      detail: { kind: 'poisoned_storyboards', poisoned },
    };
  }

  // 没有可用画面提示词的分镜，下游生图必然失败
  const noPrompt = list.filter((sb) => !String(sb.image_prompt || sb.polished_prompt || sb.description || '').trim());
  if (noPrompt.length === list.length) {
    return {
      ok: false,
      reason: '所有分镜都缺少画面提示词，无法生成首帧图',
      detail: { kind: 'no_prompt', count: noPrompt.length },
    };
  }

  return { ok: true };
}

/**
 * 校验首帧图是否真的可用（不只是「有 URL」）。
 * 检查项：文件存在、体积合理、能解出宽高。
 * 空白图/纯色图的体积会显著低于正常图片，用体积下限做粗筛。
 */
function validateImageFile(absPath, { fs, minBytes = 8 * 1024 } = {}) {
  if (!absPath) return { ok: false, reason: '图片路径为空' };
  if (!fs.existsSync(absPath)) return { ok: false, reason: `图片文件不存在：${absPath}` };
  const st = fs.statSync(absPath);
  if (st.size < minBytes) {
    return {
      ok: false,
      reason: `图片文件过小（${st.size} 字节），疑似空白图或下载失败`,
      detail: { kind: 'tiny_image', size: st.size },
    };
  }
  return { ok: true, size: st.size };
}

/**
 * 校验视频文件是否可用。
 * 除了存在性与体积，还用 ffprobe 确认能读出时长——编码损坏的 mp4 体积可能正常但无法播放。
 */
function validateVideoFile(absPath, { fs, probeDuration } = {}) {
  if (!absPath) return { ok: false, reason: '视频路径为空' };
  if (!fs.existsSync(absPath)) return { ok: false, reason: `视频文件不存在：${absPath}` };
  const st = fs.statSync(absPath);
  if (st.size < 4 * 1024) {
    return {
      ok: false,
      reason: `视频文件过小（${st.size} 字节），疑似生成失败`,
      detail: { kind: 'tiny_video', size: st.size },
    };
  }
  if (typeof probeDuration === 'function') {
    const dur = probeDuration(absPath);
    if (!dur || !Number.isFinite(dur) || dur <= 0) {
      return {
        ok: false,
        reason: '视频无法解析出有效时长，文件可能已损坏',
        detail: { kind: 'bad_video', size: st.size },
      };
    }
    return { ok: true, size: st.size, duration: dur };
  }
  return { ok: true, size: st.size };
}

module.exports = {
  validateScript,
  validateStoryboards,
  validateImageFile,
  validateVideoFile,
  detectMojibake,
  looksLikeRefusal,
  SCRIPT_STRUCTURE_MARKERS,
  REFUSAL_MARKERS,
};
