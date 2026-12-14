// 带货工作台服务：商品库 / 带货脚本生成 / 发布包
// 复用 aiClient 做 LLM 文案（失败自动降级模板），不依赖外部网络

const { safeParseAIJSON } = require('../utils/safeJson');
const aiClient = require('./aiClient');

function parseJsonColumn(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (_) {
    return null;
  }
}

function rowToGoods(row) {
  if (!row) return null;
  return {
    ...row,
    selling_points: parseJsonColumn(row.selling_points) || [],
    image_paths: parseJsonColumn(row.image_paths) || [],
    voice: row.voice || 'zf_001',
  };
}

// --------------------------------------------------------------- 商品库
function createGoods(db, log, body) {
  const title = String(body.title || '').trim();
  if (!title) throw new Error('商品名不能为空');
  const now = new Date().toISOString();
  const sps = Array.isArray(body.selling_points) ? body.selling_points : [];
  const imgs = Array.isArray(body.image_paths) ? body.image_paths : [];
  const info = db.prepare(
    `INSERT INTO goods (title, price, orig_price, selling_points, category,
       commission_rate, image_paths, notes, voice, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
  ).run([title, body.price || '', body.orig_price || '', JSON.stringify(sps),
     body.category || '', body.commission_rate || '', JSON.stringify(imgs),
     body.notes || '', body.voice || 'zf_001', now, now]);
  const id = info.lastInsertRowid;
  log && log.info && log.info('Goods created', { id, title });
  return getGoods(db, id);
}

function getGoods(db, id) {
  const row = db.prepare('SELECT * FROM goods WHERE id = ?').get([id]);
  return rowToGoods(row);
}

function listGoods(db, { keyword = '', status = 'active' } = {}) {
  let sql = 'SELECT * FROM goods';
  const conds = [];
  const args = [];
  if (status && status !== 'all') {
    conds.push('status = ?');
    args.push(status);
  }
  if (keyword) {
    conds.push('(title LIKE ? OR category LIKE ? OR notes LIKE ?)');
    const k = '%' + keyword + '%';
    args.push(k, k, k);
  }
  if (conds.length) sql += ' WHERE ' + conds.join(' AND ');
  sql += ' ORDER BY id DESC';
  return db.prepare(sql).all(...args).map(rowToGoods);
}

function updateGoods(db, log, id, body) {
  const cur = getGoods(db, id);
  if (!cur) return null;
  const next = { ...cur, ...body, id };
  if (Array.isArray(body.selling_points)) next.selling_points = body.selling_points;
  if (Array.isArray(body.image_paths)) next.image_paths = body.image_paths;
  db.prepare(
    `UPDATE goods SET title=?, price=?, orig_price=?, selling_points=?, category=?,
       commission_rate=?, image_paths=?, notes=?, voice=?, status=?, updated_at=? WHERE id=?`
  ).run([String(next.title || '').trim(), next.price || '', next.orig_price || '',
     JSON.stringify(next.selling_points || []), next.category || '',
     next.commission_rate || '', JSON.stringify(next.image_paths || []),
     next.notes || '', next.voice || 'zf_001', next.status || 'active',
     new Date().toISOString(), id]);
  return getGoods(db, id);
}

function deleteGoods(db, log, id) {
  const cur = getGoods(db, id);
  if (!cur) return false;
  db.prepare("UPDATE goods SET status='archived', updated_at=? WHERE id=?").run(
    [new Date().toISOString(), id]);
  return true;
}

const VOICE_LIST = require('../../data/voice_list.json');

function listVoices() {
  return VOICE_LIST;
}

// --------------------------------------------------------------- 带货脚本
// 6 段式脚本: 热点钩子→全屏产品→卖点x3→价格CTA; 版式与 ai_clip/product_mode 对齐
function buildTemplateScript(goods, hot) {
  const name = goods.title || '好物';
  const price = goods.price || '';
  const orig = goods.orig_price || '';
  const sps = (goods.selling_points || []).slice();
  while (sps.length < 3) sps.push(sps[sps.length - 1] || '品质看得见');

  const priceLine = price ? '现在只要' + price + '块' : '现在入手特别划算';
  let saveLine = '';
  if (orig && price) {
    const d = parseFloat(orig) - parseFloat(price);
    if (!isNaN(d) && d > 0) saveLine = '比原价省了' + Math.round(d) + '块';
  }

  const hook = hot && hot.topic
    ? (hot.topic + '上热搜了，' + name + '搭上这波正好。')
    : '这个价格我真的会回购到退休';

  const scenes = [
    { screen: hook, speech: hook + '所以' + name + '，真的可以看看。', layout: 'hot' },
    { screen: name, speech: name + '，长这样。', layout: 'full' },
  ];
  const speechWords = ['第一', '第二', '第三'];
  sps.slice(0, 3).forEach((sp, i) => {
    scenes.push({
      screen: sp,
      speech: speechWords[i] + '，' + sp + '。',
      layout: i % 2 === 0 ? 'split' : 'full',
    });
  });
  const tail = [priceLine, saveLine, '点左下角小黄车'].filter(Boolean).join('，');
  scenes.push({ screen: '点左下角小黄车', speech: tail + '。', layout: 'price' });
  return scenes;
}

async function generateScript(db, log, goodsId, hot, opts) {
  const goods = getGoods(db, goodsId);
  if (!goods) throw new Error('商品不存在: ' + goodsId);
  const fallback = buildTemplateScript(goods, hot || {});
  // LLM 增强: 可选, 失败静默用模板兜底
  try {
    const sps = (goods.selling_points || []).join('；');
    const userPrompt = [
      '你是抖音带货短视频编导。商品: ' + goods.title,
      price ? '价格: ' + goods.price + ' (原价' + (goods.orig_price || '无') + ')' : '',
      sps ? '卖点: ' + sps : '',
      hot && hot.topic ? '热点话题: #' + hot.topic + '# (热度' + (hot.heat || '高') + ')' : '',
      '',
      '生成 6 段带货口播脚本, 严格输出 JSON 数组, 每段 {"screen":"屏幕大字(10字内)","speech":"口播(20字内)","layout":"hot|full|split|price"}.',
      '第1段 layout=hot 是热点钩子, 最后一段 layout=price 是价格+行动指令.',
    ].filter(Boolean).join('\n');
    const raw = await aiClient.generateText(db, log, 'text', userPrompt,
      '你是短视频带货编导, 只输出 JSON 数组, 不要解释。', {
        scene_key: 'commerce_script',
        model: (opts && opts.model) || undefined,
        temperature: 0.8,
        min_max_tokens: 1200,
      });
    const parsed = safeParseAIJSON(raw, log);
    const arr = Array.isArray(parsed) ? parsed
      : (parsed && typeof parsed === 'object'
        ? parsed[Object.keys(parsed).find(k => Array.isArray(parsed[k])) || ''] : null);
    if (arr && arr.length >= 4) {
      return arr.slice(0, 8).map(s => ({
        screen: String(s.screen || '').slice(0, 30),
        speech: String(s.speech || '').slice(0, 80),
        layout: ['hot', 'full', 'split', 'price'].includes(s.layout) ? s.layout : 'split',
      }));
    }
  } catch (e) {
    log && log.warn && log.warn('LLM script failed, fallback template', { error: e.message });
  }
  return fallback;
}

// --------------------------------------------------------------- 项目
function createProject(db, log, body) {
  const goodsId = Number(body.goods_id);
  const goods = getGoods(db, goodsId);
  if (!goods) throw new Error('商品不存在: ' + body.goods_id);
  const title = String(body.title || '').trim() ||
    goods.title + ' ' + new Date().toISOString().slice(0, 10);
  const info = db.prepare(
    `INSERT INTO commerce_projects (goods_id, title, hot_topic, hot_heat, hook, status)
     VALUES (?, ?, ?, ?, ?, 'draft')`
  ).run([goodsId, title, (body.hot && body.hot.topic) || '',
     (body.hot && body.hot.heat) || '', (body.hot && body.hot.hook) || '']);
  return getProject(db, info.lastInsertRowid);
}

function rowToProject(row) {
  if (!row) return null;
  return {
    ...row,
    script: parseJsonColumn(row.script_json) || [],
    publish: parseJsonColumn(row.publish_json) || null,
  };
}

function getProject(db, id) {
  const row = db.prepare('SELECT * FROM commerce_projects WHERE id = ?').get([id]);
  return rowToProject(row);
}

function listProjects(db, { goods_id = 0, status = '' } = {}) {
  let sql = 'SELECT * FROM commerce_projects';
  const conds = [];
  const args = [];
  if (goods_id) { conds.push('goods_id = ?'); args.push(goods_id); }
  if (status) { conds.push('status = ?'); args.push(status); }
  if (conds.length) sql += ' WHERE ' + conds.join(' AND ');
  sql += ' ORDER BY id DESC';
  return db.prepare(sql).all(...args).map(rowToProject);
}

async function updateProjectScript(db, log, id, hot, opts) {
  const proj = getProject(db, id);
  if (!proj) return null;
  const script = await generateScript(db, log, proj.goods_id, hot || {
    topic: proj.hot_topic, heat: proj.hot_heat,
  }, opts);
  db.prepare(
    `UPDATE commerce_projects SET script_json=?, hot_topic=?, hot_heat=?,
       status='scripted', updated_at=? WHERE id=?`
  ).run([JSON.stringify(script), (hot && hot.topic) || proj.hot_topic || '',
     (hot && hot.heat) || proj.hot_heat || '', new Date().toISOString(), id]);
  return getProject(db, id);
}

function saveProjectScript(db, log, id, script) {
  if (!Array.isArray(script) || script.length === 0) {
    throw new Error('脚本不能为空');
  }
  const cur = getProject(db, id);
  if (!cur) return null;
  db.prepare(
    "UPDATE commerce_projects SET script_json=?, status='scripted', updated_at=? WHERE id=?"
  ).run([JSON.stringify(script), new Date().toISOString(), id]);
  return getProject(db, id);
}

function setProjectStoryboard(db, log, id, storyboardId) {
  const cur = getProject(db, id);
  if (!cur) return null;
  db.prepare(
    "UPDATE commerce_projects SET storyboard_id=?, status='boarded', updated_at=? WHERE id=?"
  ).run([storyboardId, new Date().toISOString(), id]);
  return getProject(db, id);
}

function setProjectCharacter(db, log, id, characterId) {
  const cur = getProject(db, id);
  if (!cur) return null;
  db.prepare(
    "UPDATE commerce_projects SET character_id=?, updated_at=? WHERE id=?"
  ).run([characterId, new Date().toISOString(), id]);
  return getProject(db, id);
}

function setProjectVideo(db, log, id, videoPath) {
  const cur = getProject(db, id);
  if (!cur) return null;
  db.prepare(
    "UPDATE commerce_projects SET video_path=?, status='rendered', updated_at=? WHERE id=?"
  ).run([videoPath, new Date().toISOString(), id]);
  return getProject(db, id);
}

// --------------------------------------------------------------- 发布包
function buildPublishPack(db, log, id) {
  const proj = getProject(db, id);
  if (!proj) return null;
  const goods = getGoods(db, proj.goods_id);
  const topic = proj.hot_topic || '';
  const name = goods ? goods.title : '';
  const price = goods ? goods.price : '';
  const first = (proj.script && proj.script[0] && proj.script[0].speech) || '';
  const tags = [
    topic ? '#' + topic : '',
    '#好物推荐', '#带货', '#性价比',
    goods && goods.category ? '#' + goods.category : '',
  ].filter(Boolean);
  const pack = {
    title: (first || name).slice(0, 30) + (price ? '｜' + price + '元拿下' : ''),
    desc: [
      first,
      goods ? name + '，现在只要' + price + '，点左下角小黄车。' : '',
      tags.join(' '),
    ].filter(Boolean).join('\n'),
    tags,
    cover_hint: (proj.script && proj.script[0] && proj.script[0].screen) || name,
    ai_label_required: true,
    checklist: [
      '勾选「AI 生成内容」标注',
      '挂车: 添加商品链接 (0粉可挂1件/500粉可视频挂车)',
      '发布后选平台热门 BGM (不要自带版权音乐)',
    ],
  };
  db.prepare(
    "UPDATE commerce_projects SET publish_json=?, status='ready', updated_at=? WHERE id=?"
  ).run([JSON.stringify(pack), new Date().toISOString(), id]);
  return { project: getProject(db, id), pack };
}

// --------------------------------------------------------------- 今日热榜
// 抖音热榜为主源（带货发抖音，话题要跟抖音对齐），头条热榜备源。
// 抓取失败不抛错：返回 {items:[], source:'none'}，前端显示"拉取失败可手填"。

const HOT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';

function formatHeat(n) {
  const v = Number(n) || 0;
  if (v >= 100000000) return (v / 100000000).toFixed(1) + '亿';
  if (v >= 10000) return (v / 10000).toFixed(1) + '万';
  return String(v);
}

async function fetchDouyinHot() {
  const res = await fetch('https://aweme.snssdk.com/aweme/v1/hot/search/list/', {
    headers: { 'User-Agent': HOT_UA },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error('douyin HTTP ' + res.status);
  const data = (await res.json()).data || {};
  const list = (data.word_list || []).map((w) => ({
    topic: w.word,
    heat: formatHeat(w.hot_value),
    source: 'douyin',
  }));
  if (!list.length) throw new Error('douyin empty');
  return list;
}

async function fetchToutiaoHot() {
  const res = await fetch('https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc', {
    headers: { 'User-Agent': HOT_UA },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error('toutiao HTTP ' + res.status);
  const data = (await res.json()).data || [];
  const list = data.slice(0, 20).map((item) => ({
    topic: item.Title,
    heat: formatHeat(item.HotValue),
    source: 'toutiao',
  }));
  if (!list.length) throw new Error('toutiao empty');
  return list;
}

async function getHotTopics() {
  const errors = [];
  for (const [source, fn] of [['douyin', fetchDouyinHot], ['toutiao', fetchToutiaoHot]]) {
    try {
      const items = await fn();
      return { items: items.slice(0, 20), source };
    } catch (err) {
      errors.push(source + ': ' + err.message);
    }
  }
  return { items: [], source: 'none', error: errors.join('; ') };
}

module.exports = {
  createGoods, getGoods, listGoods, updateGoods, deleteGoods,
  generateScript, buildTemplateScript,
  createProject, getProject, listProjects,
  updateProjectScript, saveProjectScript,
  setProjectStoryboard, setProjectCharacter, setProjectVideo,
  buildPublishPack,
  getHotTopics,
  listVoices,
};
