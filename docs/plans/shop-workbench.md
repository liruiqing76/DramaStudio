# 带货工作台（嵌入 DramaStudio）— 实施计划

## DEFINE
小主要求: 一个从 选品→文案→角色→分镜→视频生成→发布 的全链路可视化工作台。
现有底座: DramaStudio (LocalMiniDrama) 已具备 角色库/分镜/场景/TTS/图生视频/合并成片。
结论: **不另起炉灶**, 在 DramaStudio 里新增「带货工作台」产品线, 复用全部生成引擎。

## 六步工作流
1. **选品**: 输入商品名/价格/卖点/素材图 → 存 goods 表; 可批量建多个品
2. **文案**: 由商品信息生成带货脚本(钩子+卖点+价格+CTA), 可编辑/多版本
3. **角色**: 复用 character_libraries 选数字人/口播角色(带货不需要多角色)
4. **分镜**: 由文案自动生成分镜(storyboards): 每镜=画面描述+口播词, 可编辑
5. **视频生成**: 复用 images→videos→merge 引擎出竖屏成片(1080x1920)
6. **发布**: 生成发布包 = 标题+话题#标签+商品链接位+封面, 复制即用

## 新增模块(最小, 不碰核心)
### 后端 (backend-node)
- `src/services/shopService.js`: goods CRUD + 带货脚本生成(模板, 可插LLM)
- `src/routes/shop.js`: /shop/goods, /shop/scripts, /shop/publish
- DB 新表: goods(id,title,price,orig_price,selling_points,images,status)
- 挂载到 index.js

### 前端 (frontweb)
- `src/views/ShopWorkbench.vue`: 六步向导(Steps)页面, 嵌入现有布局风格
- `src/api/shop.js`: API 封装
- router 加 /shop 路由, FilmList 头部加入口按钮

## 复用(不重写)
- 角色选择 → 调现有 characterLibrary API
- 分镜 → 复用 storyboards 表与生成逻辑
- 图生视频 → 复用 /api/v1/images, /api/v1/videos, /merge
- TTS → 复用 /api/v1/audio (ttsService)

## VERIFY
1. 后端: 新增接口 curl 冒烟(建品→出文案→出分镜)
2. 前端: vite build 通过; 页面打开无 console 报错
3. 全链路: 工作台走通 选品→文案→角色→分镜→生成→发布包
4. 重启 backend-node, 前端 dev 起服务验证

## 风险
- 视频生成耗时长(每镜 5-20s 生成), 工作台用异步任务+进度条(复用 taskService)
- LLM 文案可选: ai-gateway 模型可能失效, 模板兜底
- 不碰 DramaStudio 核心流程, 只加独立 shop 模块, 互不干扰
