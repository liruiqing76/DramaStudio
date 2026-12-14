/**
 * 验收层单测。
 *
 * 这组用例的存在理由：实测事故中，模型返回「无法生成剧本…显示为乱码」的拒稿文本，
 * 被当成剧本走完全流程，烧掉 25 分钟后产出一部「关于失败的短片」。
 * 这些用例锁死「拒稿文本必须在第一步就被拦下」这个契约。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const v = require('../src/services/oneClickValidation');

/** 真实事故里的拒稿文本（节选自 episodes.script_content） */
const REAL_REFUSAL = `无法生成剧本。

**原因说明：**
您提供的故事梗概部分（\`?????,?????????????????????????\`）显示为乱码或无效字符，无法识别具体的剧情、人物或冲突。根据系统指令，我需要基于明确的"故事梗概"进行创作。

在缺乏具体情节、人物设定和核心矛盾的情况下，强行创作将导致：
1. **违背"前3秒必...`;

/** 正常剧本片段（含结构标记） */
const GOOD_SCRIPT = `【人物锚点】林川（男，28岁，短发凌乱，右耳戴黑色耳钉，身穿亮黄色雨衣）｜沈念（女，26岁，长直发，米色针织衫）
【本集场景】场景1：老旧居民楼楼道（深夜，声控灯忽明忽暗）

镜头1：暴雨如注，林川冲进单元门，手机显示超时3分钟。
镜头2：他抬头，看见门口站着三年未见的沈念。
镜头3：两人对视，雨水顺着雨衣滴落。`;

test('validateScript 拦下真实拒稿文本', () => {
  const r = v.validateScript(REAL_REFUSAL, { premise: '深夜，一名外卖骑手…' });
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /拒绝生成剧本/);
  assert.strictEqual(r.detail.kind, 'refusal');
});

test('validateScript 放行含结构标记的正常剧本', () => {
  const r = v.validateScript(GOOD_SCRIPT, { premise: '深夜，一名外卖骑手…' });
  assert.strictEqual(r.ok, true);
});

test('validateScript 不因正常剧本里出现「无法」而误杀', () => {
  // 剧情里出现「无法」是合法的，不能仅凭关键词判定
  const text = `${GOOD_SCRIPT}\n镜头4：他无法开口，只是把外卖递了过去。`;
  const r = v.validateScript(text, { premise: '外卖骑手' });
  assert.strictEqual(r.ok, true);
});

test('validateScript 拦下空内容与过短内容', () => {
  assert.strictEqual(v.validateScript('').ok, false);
  assert.strictEqual(v.validateScript('   ').ok, false);
  const short = v.validateScript('好', { premise: '测试' });
  assert.strictEqual(short.ok, false);
  assert.strictEqual(short.detail.kind, 'too_short');
});

test('validateScript 拦下乱码梗概', () => {
  // 梗概是正常剧本时，但 premise 本身是乱码 → 提前拦下，避免下游跑偏
  const r = v.validateScript(GOOD_SCRIPT, { premise: '?????,?????????????????????????' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.detail.kind, 'mojibake_premise');
});

test('detectMojibake 正确区分乱码与正常问句', () => {
  assert.strictEqual(v.detectMojibake('?????,?????????????????????????'), true);
  assert.strictEqual(v.detectMojibake('他真的会来吗？为什么？'), false); // 中文问号
  assert.strictEqual(v.detectMojibake('Is this real? Why?'), false); // 少量英文问号
  assert.strictEqual(v.detectMojibake(''), false);
});

test('validateStoryboards 拦下被拒稿污染的「错误卡片」分镜', () => {
  // 复现事故现场：分镜描述的是「显示无法生成剧本的红色弹窗」
  const rows = [
    {
      id: 1,
      description: '【镜头类型】特写\n【动作】画面中心显示一行乱码文本"?????,?????"，字体为白色像素风',
      image_prompt: '未知空间，深色背景前，特写，画面中心显示一行乱码文本',
    },
    {
      id: 2,
      description: '【动作】画面中出现红色的警告弹窗，文字显示"无法生成剧本"，下方列出三条失败原因',
      image_prompt: '画面中出现红色的警告弹窗，文字显示"无法生成剧本"',
    },
  ];
  const r = v.validateStoryboards(rows);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.detail.kind, 'poisoned_storyboards');
});

test('validateStoryboards 放行正常分镜', () => {
  const rows = [
    { id: 1, description: '林川冲进单元门，雨衣滴水', image_prompt: '年轻男子穿黄色雨衣冲进楼道' },
    { id: 2, description: '沈念站在门口', image_prompt: '黑长直女生站在门口，米色针织衫' },
  ];
  assert.strictEqual(v.validateStoryboards(rows).ok, true);
});

test('validateStoryboards 拦下数量不足与全无提示词', () => {
  assert.strictEqual(v.validateStoryboards([], { minCount: 1 }).ok, false);
  const noPrompt = v.validateStoryboards([{ id: 1, description: '' }]);
  assert.strictEqual(noPrompt.ok, false);
  assert.strictEqual(noPrompt.detail.kind, 'no_prompt');
});

test('validateImageFile 识别空白图与小文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocv-'));
  try {
    const tiny = path.join(dir, 'tiny.png');
    fs.writeFileSync(tiny, Buffer.alloc(100));
    const r = v.validateImageFile(tiny, { fs });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.detail.kind, 'tiny_image');

    const okFile = path.join(dir, 'ok.png');
    fs.writeFileSync(okFile, Buffer.alloc(20 * 1024));
    assert.strictEqual(v.validateImageFile(okFile, { fs }).ok, true);

    assert.strictEqual(v.validateImageFile(path.join(dir, 'nope.png'), { fs }).ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validateVideoFile 识别损坏视频（体积正常但读不出时长）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocv-'));
  try {
    const f = path.join(dir, 'bad.mp4');
    fs.writeFileSync(f, Buffer.alloc(10 * 1024));
    const r = v.validateVideoFile(f, { fs, probeDuration: () => null });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.detail.kind, 'bad_video');

    const ok = v.validateVideoFile(f, { fs, probeDuration: () => 9.0 });
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.duration, 9.0);

    const tiny = path.join(dir, 'tiny.mp4');
    fs.writeFileSync(tiny, Buffer.alloc(100));
    assert.strictEqual(v.validateVideoFile(tiny, { fs }).ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
