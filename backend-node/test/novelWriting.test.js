const test = require('node:test');
const assert = require('node:assert');

const { writeNovel, adaptNovelToScripts } = require('../src/services/novelWritingService');

const logStub = { info: () => {}, warn: () => {}, error: () => {} };

function makeNovelPlan() {
  return {
    title: '雾港来信',
    premise: '年轻记者追查失踪父亲留下的最后一封信',
    theme: '真相与选择',
    characters: [
      { name: '林雾', role: '记者', goal: '找到父亲', flaw: '不信任任何人' },
    ],
    chapters: [
      {
        chapter: 1,
        title: '雨夜来信',
        goal: '林雾收到匿名信',
        conflict: '信里只有一个废弃码头地址',
        turning_point: '落款竟是失踪父亲',
        hook: '码头今晚有人等她',
      },
      {
        chapter: 2,
        title: '废弃码头',
        goal: '林雾前往码头寻找父亲',
        conflict: '陌生男人试图抢走信件',
        turning_point: '男人交出父亲留下的录音',
        hook: '录音里出现了林雾自己的声音',
      },
    ],
  };
}

test('writeNovel 先生成小说大纲，再逐章生成并携带上一章结尾', async () => {
  const calls = [];
  const generateText = async (_db, _log, _service, userPrompt, systemPrompt, options) => {
    calls.push({ userPrompt, systemPrompt, options });
    if (options.scene_key === 'novel_writing_plan') return JSON.stringify(makeNovelPlan());
    const chapter = options.scene_key === 'novel_writing_chapter'
      ? (calls.filter((x) => x.options.scene_key === 'novel_writing_chapter').length)
      : 0;
    return JSON.stringify({
      chapter,
      title: chapter === 1 ? '雨夜来信' : '废弃码头',
      content: (chapter === 1
        ? '第一章雨夜来信结尾唯一标记N1。'
        : '第二章废弃码头结尾唯一标记N2。').repeat(60),
    });
  };

  const out = await writeNovel(
    {},
    logStub,
    {
      title: '雾港来信',
      premise: '年轻记者追查失踪父亲留下的最后一封信',
      chapter_count: 2,
      words_per_chapter: 800,
    },
    { generateText }
  );

  assert.strictEqual(calls.length, 3);
  assert.strictEqual(out.chapters.length, 2);
  assert.match(calls[2].userPrompt, /N1/, '第二章需要携带上一章结尾保持连续性');
  assert.ok(calls.slice(1).every((c) => c.options.max_tokens <= 4096));
});

test('writeNovel 收到 finish_reason=length 时重写当前章节', async () => {
  const calls = [];
  const oneChapterPlan = {
    ...makeNovelPlan(),
    chapters: makeNovelPlan().chapters.slice(0, 1),
  };
  const generateText = async (_db, _log, _service, _prompt, _system, options) => {
    calls.push(options.scene_key);
    if (options.scene_key === 'novel_writing_plan') return JSON.stringify(oneChapterPlan);
    if (calls.length === 2) {
      if (options.onFinish) options.onFinish({ finish_reason: 'length' });
      return JSON.stringify({
        chapter: 1,
        title: '被截断',
        content: '这一章实际已经被截断。'.repeat(60),
      });
    }
    return JSON.stringify({
      chapter: 1,
      title: '雨夜来信',
      content: '第一章雨夜来信结尾唯一标记N1。'.repeat(60),
    });
  };

  const out = await writeNovel(
    {},
    logStub,
    {
      title: '雾港来信',
      premise: '年轻记者追查失踪父亲留下的最后一封信',
      chapter_count: 1,
      words_per_chapter: 800,
    },
    { generateText }
  );

  assert.strictEqual(calls.filter((x) => x === 'novel_writing_chapter').length, 2);
  assert.strictEqual(out.chapters[0].title, '雨夜来信');
});

test('adaptNovelToScripts 将已编辑章节逐章转换为分集剧本', async () => {
  const calls = [];
  const generateText = async (_db, _log, _service, userPrompt, _system, options) => {
    calls.push({ userPrompt, options });
    const number = calls.length;
    return JSON.stringify({
      episode: number,
      title: `改编第${number}集`,
      content: (`第${number}集改编剧本完整对白和动作。`).repeat(50),
    });
  };

  const out = await adaptNovelToScripts(
    {},
    logStub,
    {
      title: '雾港来信',
      chapters: [
        { index: 1, title: '雨夜来信', content: ('第一章小说原文NOVEL_ONE。').repeat(80) },
        { index: 2, title: '废弃码头', content: ('第二章小说原文NOVEL_TWO。').repeat(80) },
      ],
    },
    { generateText }
  );

  assert.strictEqual(calls.length, 2);
  assert.strictEqual(out.episodes.length, 2);
  assert.match(calls[0].userPrompt, /NOVEL_ONE/);
  assert.match(calls[1].userPrompt, /NOVEL_TWO/);
  assert.ok(calls.every((c) => c.options.max_tokens <= 4096));
});
