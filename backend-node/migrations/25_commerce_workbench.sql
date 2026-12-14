-- 25_commerce_workbench.sql
-- 带货工作台：商品库 + 带货项目（脚本/分镜/发布包）

-- 商品库（选品环节）
CREATE TABLE IF NOT EXISTS goods (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  title             TEXT NOT NULL,             -- 商品名
  price             TEXT,                      -- 到手价
  orig_price        TEXT,                      -- 原价（划线用）
  selling_points    TEXT,                      -- JSON 数组: ["卖点1","卖点2","卖点3"]
  category          TEXT,                      -- 类目（美妆/家居/食品...）
  commission_rate   TEXT,                      -- 佣金率（选品参考）
  image_paths       TEXT,                      -- JSON 数组: 商品图 local_path 列表
  notes             TEXT,                      -- 选品备注（受众/场景）
  status            TEXT NOT NULL DEFAULT 'active',  -- active / archived
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_goods_status ON goods(status);

-- 带货项目（一条带货视频 = 一个项目）
CREATE TABLE IF NOT EXISTS commerce_projects (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  goods_id          INTEGER NOT NULL REFERENCES goods(id) ON DELETE CASCADE,
  title             TEXT NOT NULL,             -- 项目名（默认=商品名+日期）
  hot_topic         TEXT,                      -- 热点话题（蹭流量用）
  hot_heat          TEXT,                      -- 热度值展示
  hook              TEXT,                      -- 开场钩子文案
  script_json       TEXT,                      -- 脚本 JSON: [{screen,speech,layout}]
  storyboard_id     INTEGER REFERENCES storyboards(id),   -- 挂到现有分镜体系
  character_id      INTEGER REFERENCES characters(id),    -- 口播角色（可选）
  video_path        TEXT,                      -- 成片 local_path
  publish_json      TEXT,                      -- 发布包 JSON: {title,tags,cover,desc}
  status            TEXT NOT NULL DEFAULT 'draft',
  -- draft / scripted / boarded / rendered / ready
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_commerce_goods ON commerce_projects(goods_id);
CREATE INDEX IF NOT EXISTS idx_commerce_status ON commerce_projects(status);
