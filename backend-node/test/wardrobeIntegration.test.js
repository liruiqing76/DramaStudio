const test = require('node:test');
const assert = require('node:assert');

const { setupIdentityAnchorService } = require('../src/services/identityAnchorService');
const { setupOutfitService } = require('../src/services/outfitService');
const { resolveCharacterAppearanceText } = require('../src/utils/characterPrompt');

const logStub = { warn: () => {}, info: () => {}, error: () => {} };

test('衣橱锚点提取接受 generateText 返回的纯 JSON 字符串', async () => {
  const service = setupIdentityAnchorService(
    {},
    { warn: () => {}, info: () => {}, error: () => {} },
    {
      generateText: async () => JSON.stringify({
        hair_style: '黑色盘发',
        face_shape: '鹅蛋脸',
        body_type: '高挑修长',
        skin_tone: '冷白皮',
        signature_accessory: '银色耳环',
        clothing_style: '酒红色丝绒长裙',
      }),
    }
  );

  const anchors = await service.extractAnchors('黑色盘发、银色耳环，穿酒红色丝绒长裙');

  assert.deepStrictEqual(anchors, {
    hair_style: '黑色盘发',
    face_shape: '鹅蛋脸',
    body_type: '高挑修长',
    skin_tone: '冷白皮',
    signature_accessory: '银色耳环',
    clothing_style: '酒红色丝绒长裙',
    age_range: '',
  });
});

test('默认服装存在时用服装描述覆盖角色基础服装锚点', () => {
  const text = resolveCharacterAppearanceText(
    { appearance: '二十八岁女性，黑色短发，旧蓝色外套，左眉骨有旧疤' },
    {
      description: '酒红色丝绒长裙，金色刺绣',
      hair_style: '黑色盘发',
      face_shape: '鹅蛋脸',
      body_type: '高挑修长',
      skin_tone: '冷白皮',
      signature_accessory: '银色耳环',
    }
  );

  assert.match(text, /酒红色丝绒长裙/);
  assert.match(text, /黑色盘发/);
  assert.match(text, /银色耳环/);
  assert.doesNotMatch(text, /旧蓝色外套/);
});

test('没有默认服装时保留角色基础外貌', () => {
  const text = resolveCharacterAppearanceText({ appearance: '黑色短发，灰色风衣' }, null);
  assert.strictEqual(text, '黑色短发，灰色风衣');
});

test('衣橱服务能把 AI 提取锚点写回当前造型', async () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  const { runMigrationsAndEnsure } = require('../src/db/migrate');
  runMigrationsAndEnsure(db);
  const now = new Date().toISOString();
  const dramaId = Number(db.prepare(
    'INSERT INTO dramas (title, created_at, updated_at) VALUES (?, ?, ?)'
  ).run('衣橱测试', now, now).lastInsertRowid);
  const charId = Number(db.prepare(
    'INSERT INTO characters (drama_id, name, appearance, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(dramaId, '林昭', '黑色短发', now, now).lastInsertRowid);
  const outfitId = Number(db.prepare(
    `INSERT INTO character_outfits
     (character_id, drama_id, name, description, is_default, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 1, ?, ?)`
  ).run(charId, dramaId, '正式装', '酒红色长裙', now, now).lastInsertRowid);
  const service = setupOutfitService(
    db,
    logStub,
    {
      generateText: async () => JSON.stringify({
        hair_style: '黑色盘发',
        face_shape: '鹅蛋脸',
        body_type: '高挑修长',
        skin_tone: '冷白皮',
        signature_accessory: '银色耳环',
      }),
    }
  );

  const updated = await service.extractAnchors(outfitId, '酒红色长裙');

  assert.strictEqual(updated.hair_style, '黑色盘发');
  assert.strictEqual(updated.signature_accessory, '银色耳环');
  db.close();
});

test('首个造型自动成为默认时同步写入 characters.default_outfit_id', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  const { runMigrationsAndEnsure } = require('../src/db/migrate');
  runMigrationsAndEnsure(db);
  const now = new Date().toISOString();
  const dramaId = Number(db.prepare(
    'INSERT INTO dramas (title, created_at, updated_at) VALUES (?, ?, ?)'
  ).run('默认造型测试', now, now).lastInsertRowid);
  const charId = Number(db.prepare(
    'INSERT INTO characters (drama_id, name, appearance, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(dramaId, '林昭', '黑色短发', now, now).lastInsertRowid);
  const service = setupOutfitService(db, logStub);

  const outfit = service.create(charId, dramaId, { name: '日常装', description: '蓝色风衣' });
  const row = db.prepare('SELECT default_outfit_id FROM characters WHERE id = ?').get(charId);

  assert.strictEqual(outfit.is_default, true);
  assert.strictEqual(Number(row.default_outfit_id), Number(outfit.id));
  db.close();
});

test('三视图 completed 任务会写回衣橱的前/侧/背图片路径', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  const { runMigrationsAndEnsure } = require('../src/db/migrate');
  runMigrationsAndEnsure(db);
  const now = new Date().toISOString();
  const dramaId = Number(db.prepare(
    'INSERT INTO dramas (title, created_at, updated_at) VALUES (?, ?, ?)'
  ).run('三视图测试', now, now).lastInsertRowid);
  const charId = Number(db.prepare(
    'INSERT INTO characters (drama_id, name, appearance, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(dramaId, '林昭', '黑色短发', now, now).lastInsertRowid);
  let counter = 0;
  const service = setupOutfitService(
    db,
    logStub,
    {
      createAndGenerateImage: (_db, _log, body) => {
        counter += 1;
        const taskId = `outfit-task-${counter}`;
        db.prepare(
          `INSERT INTO async_tasks
           (id, type, status, progress, message, resource_id, result, created_at, updated_at, completed_at)
           VALUES (?, 'image_generation', 'completed', 100, '', '', ?, ?, ?, ?)`
        ).run(
          taskId,
          JSON.stringify({ local_path: `/storage/${counter}.png` }),
          now,
          now,
          now
        );
        return { id: counter, task_id: taskId, status: 'processing' };
      },
    }
  );
  const outfit = service.create(charId, dramaId, { name: '日常装', description: '蓝色风衣' });

  service.generateThreeViews(outfit.id, {});
  const synced = service.syncOutfitViews(outfit.id);

  assert.strictEqual(synced.status, 'completed');
  assert.ok(synced.outfit.front_image_path);
  assert.ok(synced.outfit.side_image_path);
  assert.ok(synced.outfit.back_image_path);
  db.close();
});
