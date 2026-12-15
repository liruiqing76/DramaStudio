function finalizePolishedImagePrompt(candidate, finishMeta = null, options = {}) {
  const minChars = Number(options.minChars) > 0 ? Number(options.minChars) : 20;
  const maxChars = Number(options.maxChars) > 0 ? Number(options.maxChars) : 800;

  if (finishMeta && finishMeta.finish_reason === 'length') return null;
  if (finishMeta && finishMeta.used_reasoning_fallback) return null;

  let text = String(candidate || '').trim();
  if (!text) return null;
  text = text
    .replace(/^```(?:text|markdown)?\s*/i, '')
    .replace(/\s*```$/, '')
    .replace(/^(?:PROMPT|提示词)\s*[：:]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length < minChars || text.length > maxChars) return null;
  if (/^(?:```|[{[])/.test(text)) return null;
  return text;
}

function fitQwenImagePrompt(candidate, maxChars = 800) {
  const text = String(candidate || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (text.length <= maxChars) return text;

  const sections = String(candidate || '')
    .split(/\n{2,}---\n{2,}/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const core = sections.length > 1 ? sections.slice(1).join(' ') : text;
  if (core.length <= maxChars) return core;

  const reserveTail = Math.min(180, Math.floor(maxChars * 0.25));
  const headBudget = Math.max(20, maxChars - reserveTail - 1);
  return `${core.slice(0, headBudget).trim()}…${core.slice(-reserveTail).trim()}`.slice(0, maxChars);
}

module.exports = {
  finalizePolishedImagePrompt,
  fitQwenImagePrompt,
};
