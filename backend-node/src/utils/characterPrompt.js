/**
 * 分镜 prompt 角色外貌锚定工具。
 *
 * 背景（2026-11-12）：轮滑少年成片人物"丑/不稳/不像同一人"。
 * 根因 = 分镜 image_prompt 只写场景（个别段甚至写"赛道中央空荡"），
 * 从不带人物外貌描述，角色仅由 reference 参考图（定妆照）单边锚定；
 * 当模型对参考图权重不够时自由发挥 → 脸型/造型漂移、写实风堆砌词反而显脏。
 * 修复 = 把关联角色的 appearance（中文外貌）+ identity_anchors（结构化锚点）
 * 追加到分镜 prompt，文字与参考图双重锁定。
 *
 * 设计：纯函数、无 DB/IO，便于单测；imageService 在组装 finalPrompt 后调用。
 */

/**
 * 从 storyboards.characters（JSON 数组：角色 id 或对象）解析出 id 列表。
 * @returns {number[]}
 */
function parseStoryboardCharacterIds(characters) {
  if (!characters) return [];
  let arr;
  try {
    arr = typeof characters === 'string' ? JSON.parse(characters) : characters;
  } catch (_) {
    return [];
  }
  if (!Array.isArray(arr)) return [];
  const ids = [];
  for (const x of arr) {
    let id = null;
    if (typeof x === 'number') id = x;
    else if (typeof x === 'string' && /^\d+$/.test(x.trim())) id = Number(x.trim());
    else if (x && typeof x.id === 'number') id = x.id;
    else if (x && typeof x.id === 'string' && /^\d+$/.test(x.id.trim())) id = Number(x.id.trim());
    if (id != null && Number.isFinite(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * 取单角色的人外貌描述文本：优先 appearance（中文长描述），
 * 否则从 identity_anchors（JSON 锚点）拼核心外貌句。
 * @returns {string}
 */
function characterAppearanceText(c) {
  if (!c) return '';
  if (c.appearance && String(c.appearance).trim().length > 4) {
    return String(c.appearance).trim();
  }
  // identity_anchors：{"face_shape":..., "facial_features":..., "unique_marks":...}
  let anc = c.identity_anchors;
  if (typeof anc === 'string') { try { anc = JSON.parse(anc); } catch (_) { anc = null; } }
  if (anc && typeof anc === 'object') {
    const parts = [];
    if (anc.face_shape) parts.push(anc.face_shape);
    if (anc.facial_features) parts.push(anc.facial_features);
    if (anc.unique_marks) parts.push(anc.unique_marks);
    if (parts.length) return parts.join('；');
  }
  return '';
}

function resolveCharacterAppearanceText(character, outfit) {
  if (!outfit) return characterAppearanceText(character);
  const parts = [
    outfit.description,
    outfit.hair_style,
    outfit.face_shape,
    outfit.body_type,
    outfit.skin_tone,
    outfit.signature_accessory,
  ].map((value) => String(value || '').trim()).filter(Boolean);

  const seen = new Set(parts);
  const base = characterAppearanceText(character);
  for (const clause of base.split(/[，,。；;]/).map((s) => s.trim()).filter(Boolean)) {
    if (!/疤|痣|胎记|酒窝|牙缝/.test(clause) || seen.has(clause)) continue;
    seen.add(clause);
    parts.push(clause);
  }
  return parts.length ? parts.join('，') : base;
}

/**
 * 把角色外貌描述拼成追加到分镜 prompt 的条款。
 * @param {string} prompt - 原始/已润色分镜 prompt
 * @param {Array} characters - [{ id, name, appearance, identity_anchors }]
 * @param {object} [opts] - { maxCharsPerRole }
 * @returns {string} 追加后的 prompt（无可用角色时原样返回）
 */
function injectCharacterAppearance(prompt, characters, opts = {}) {
  const base = String(prompt || '').trim();
  if (!base || !Array.isArray(characters)) return base;
  const maxChars = opts.maxCharsPerRole && Number.isFinite(opts.maxCharsPerRole) ? opts.maxCharsPerRole : 120;
  const blocks = [];
  for (const c of characters) {
    const name = c && (c.name || c.character_name);
    const text = characterAppearanceText(c);
    if (!name || !text) continue;
    const clipped = text.length > maxChars ? text.slice(0, maxChars) + '…' : text;
    blocks.push(`画面主体人物「${name}」—— ${clipped}`);
  }
  if (!blocks.length) return base;
  const clause =
    '\n【人物外貌强制锁定（严格遵循角色参考图，不得偏离）：】\n' + blocks.join('\n');
  // 避免重复注入：若已含该标记则跳过
  if (base.includes('人物外貌强制锁定')) return base;
  return base + clause;
}

module.exports = {
  parseStoryboardCharacterIds,
  characterAppearanceText,
  resolveCharacterAppearanceText,
  injectCharacterAppearance,
};
