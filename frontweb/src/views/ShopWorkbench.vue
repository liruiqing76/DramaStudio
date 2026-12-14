<template>
  <div class="shop-workbench">
    <!-- 顶栏 -->
    <header class="wb-header">
      <div class="wb-header-inner">
        <div class="wb-title">
          <span class="wb-logo">带货工作台</span>
          <span class="wb-sub">选品 → 文案 → 角色 → 分镜 → 生成 → 发布</span>
        </div>
        <div class="wb-actions">
          <el-button text @click="$router.push('/')">返回项目列表</el-button>
        </div>
      </div>
    </header>

    <main class="wb-main">
      <!-- 步骤条 -->
      <el-steps :active="step" finish-status="success" align-center class="wb-steps">
        <el-step title="选品" description="录入商品" />
        <el-step title="文案" description="AI 生成脚本" />
        <el-step title="角色" description="口播形象" />
        <el-step title="分镜" description="逐镜脚本" />
        <el-step title="生成" description="出成片" />
        <el-step title="发布" description="发布包" />
      </el-steps>

      <!-- ============ 1 选品 ============ -->
      <section v-show="step === 0" class="wb-panel">
        <div class="panel-grid">
          <div class="panel-card">
            <h3>商品信息</h3>
            <el-form :model="goodsForm" label-position="top" size="default">
              <el-form-item label="商品名称" required>
                <el-input v-model="goodsForm.title" placeholder="如：316不锈钢保温杯" />
              </el-form-item>
              <div class="form-row">
                <el-form-item label="到手价">
                  <el-input v-model="goodsForm.price" placeholder="39.9" />
                </el-form-item>
                <el-form-item label="原价（划线）">
                  <el-input v-model="goodsForm.orig_price" placeholder="89" />
                </el-form-item>
              </div>
              <div class="form-row">
                <el-form-item label="类目">
                  <el-input v-model="goodsForm.category" placeholder="家居/美妆/食品" />
                </el-form-item>
                <el-form-item label="佣金率">
                  <el-input v-model="goodsForm.commission_rate" placeholder="25%" />
                </el-form-item>
              </div>
              <el-form-item label="三个卖点（每行一个）">
                <el-input v-model="goodsForm.pointsText" type="textarea" :rows="3"
                          placeholder="12小时保温还能锁温&#10;316医用级不锈钢内胆&#10;一键开盖永远不漏水" />
              </el-form-item>
              <el-form-item label="商品图（本地路径或 URL，每行一个）">
                <el-input v-model="goodsForm.imagesText" type="textarea" :rows="2"
                          placeholder="D:/ai_code/ai_clip/samples/demo_product.jpg" />
              </el-form-item>
              <el-form-item label="配音音色（100 个中文神经音色）">
                <div class="voice-row">
                  <el-select v-model="goodsForm.voice" filterable placeholder="选择配音音色" style="flex:1">
                    <el-option-group label="女声">
                      <el-option v-for="v in voiceGroups.female" :key="v" :label="voiceLabel(v)" :value="v" />
                    </el-option-group>
                    <el-option-group label="男声">
                      <el-option v-for="v in voiceGroups.male" :key="v" :label="voiceLabel(v)" :value="v" />
                    </el-option-group>
                  </el-select>
                  <el-button size="default" :loading="previewing === goodsForm.voice" @click="tryVoice(goodsForm.voice)">
                    <el-icon><VideoPlay /></el-icon>&nbsp;试听
                  </el-button>
                </div>
              </el-form-item>
              <el-button type="primary" :loading="saving" @click="saveGoods">保存商品</el-button>
            </el-form>
          </div>

          <div class="panel-card">
            <h3>我的商品库 <span class="count">{{ goodsList.length }}</span></h3>
            <el-empty v-if="!goodsList.length" description="还没有商品，左边录入第一个" :image-size="80" />
            <div v-else class="goods-list">
              <div v-for="g in goodsList" :key="g.id" class="goods-item"
                   :class="{ active: form.goods_id === g.id }" @click="pickGoods(g)">
                <div class="goods-title">{{ g.title }}</div>
                <div class="goods-meta">
                  <span class="price">¥{{ g.price }}</span>
                  <span v-if="g.orig_price" class="orig">¥{{ g.orig_price }}</span>
                  <span class="cat">{{ g.category || '未分类' }}</span>
                </div>
                <div class="goods-sps">{{ (g.selling_points || []).join(' · ') }}</div>
                <el-button text size="small" class="goods-del" @click.stop="removeGoods(g)">删除</el-button>
              </div>
            </div>
          </div>
        </div>
        <div class="panel-foot">
          <el-button type="primary" size="large" :disabled="!form.goods_id" @click="step = 1">
            下一步：写文案
          </el-button>
        </div>
      </section>

      <!-- ============ 2 文案 ============ -->
      <section v-show="step === 1" class="wb-panel">
        <div class="panel-card wide">
          <h3>热点 + 脚本</h3>
          <el-form label-position="top">
            <div class="form-row">
              <el-form-item label="热点话题（蹭流量用，可留空）">
                <el-input v-model="hotForm.topic" placeholder="入冬的第一场雪" />
              </el-form-item>
              <el-form-item label="热度值">
                <el-input v-model="hotForm.heat" placeholder="774.3万" />
              </el-form-item>
            </div>
            <el-form-item label="开场钩子（留空自动生成）">
              <el-input v-model="hotForm.hook" placeholder="入冬第一场雪来了，天冷喝口热水才扛得住。" />
            </el-form-item>
            <div class="hot-line">
              <el-button size="small" :loading="loadingHot" @click="loadHotTopics">
                <el-icon><TrendCharts /></el-icon>一键拉今日热榜
              </el-button>
              <span v-if="hotSource" class="hot-source">来自 {{ hotSource === 'douyin' ? '抖音' : '头条' }} · {{ hotItems.length }} 条</span>
            </div>
            <div v-if="hotItems.length" class="hot-list">
              <div v-for="(it, i) in hotItems" :key="i" class="hot-chip"
                   :class="{ active: hotForm.topic === it.topic }"
                   @click="pickHot(it)">
                <span class="hot-rank">{{ i + 1 }}</span>
                <span class="hot-text">{{ it.topic }}</span>
                <span class="hot-heat">{{ it.heat }}</span>
              </div>
            </div>
          </el-form>
          <el-button type="primary" :loading="genScript" @click="doGenerateScript">
            {{ project ? '重新生成脚本' : '创建项目并生成脚本' }}
          </el-button>

          <template v-if="script.length">
            <el-divider />
            <h4>脚本（{{ script.length }} 段，可直接改）</h4>
            <div class="script-list">
              <div v-for="(s, i) in script" :key="i" class="script-row">
                <span class="seg-no">{{ i + 1 }}</span>
                <el-tag size="small" class="seg-layout">{{ s.layout }}</el-tag>
                <div class="seg-fields">
                  <el-input v-model="s.screen" size="small" placeholder="屏幕大字" />
                  <el-input v-model="s.speech" size="small" type="textarea" :rows="1"
                            placeholder="口播词" />
                </div>
              </div>
            </div>
            <el-button size="small" @click="saveScript">保存修改</el-button>
          </template>
        </div>
        <div class="panel-foot">
          <el-button @click="step = 0">上一步</el-button>
          <el-button type="primary" size="large" :disabled="!script.length" @click="step = 2">
            下一步：选角色
          </el-button>
        </div>
      </section>

      <!-- ============ 3 角色 ============ -->
      <section v-show="step === 2" class="wb-panel">
        <div class="panel-card wide">
          <h3>口播角色（可选）</h3>
          <p class="hint">带货视频可以不出人（商品图+口播），也可以挂一个数字人形象做封面/开场。</p>
          <el-empty v-if="!charList.length" description="角色库为空，可跳过这一步" :image-size="80" />
          <div v-else class="char-grid">
            <div v-for="c in charList" :key="c.id" class="char-item"
                 :class="{ active: form.character_id === c.id }" @click="pickChar(c)">
              <div class="char-avatar">
                <img v-if="c.image_url || c.local_path" :src="c.image_url || ('/static/' + c.local_path)" />
                <span v-else>{{ (c.name || '?')[0] }}</span>
              </div>
              <div class="char-name">{{ c.name }}</div>
            </div>
          </div>
        </div>
        <div class="panel-foot">
          <el-button @click="step = 1">上一步</el-button>
          <el-button type="primary" size="large" @click="step = 3">下一步：看分镜</el-button>
        </div>
      </section>

      <!-- ============ 4 分镜 ============ -->
      <section v-show="step === 3" class="wb-panel">
        <div class="panel-card wide">
          <h3>分镜预览</h3>
          <p class="hint">每段脚本对应一个镜头，版式决定画面构图。</p>
          <div class="board-grid">
            <div v-for="(s, i) in script" :key="i" class="board-card">
              <div class="board-head">
                <span class="board-no">镜头 {{ i + 1 }}</span>
                <el-tag size="small" :type="layoutType(s.layout)">{{ layoutName(s.layout) }}</el-tag>
              </div>
              <div class="board-screen">{{ s.screen }}</div>
              <div class="board-speech">{{ s.speech }}</div>
            </div>
          </div>
        </div>
        <div class="panel-foot">
          <el-button @click="step = 2">上一步</el-button>
          <el-button type="primary" size="large" @click="step = 4">下一步：生成成片</el-button>
        </div>
      </section>

      <!-- ============ 5 生成 ============ -->
      <section v-show="step === 4" class="wb-panel">
        <div class="panel-card wide">
          <h3>生成成片</h3>
          <p class="hint">
            渲染引擎在本地跑（PIL 出画面 + 中文配音 + ffmpeg 合成），一条 6 屏成片约 30 秒完成。
          </p>
          <el-alert type="info" :closable="false" show-icon
                    title="点「开始渲染」后，成片会出现在下面的输出目录，并记录到项目里。" />
          <div class="render-box">
            <el-button type="primary" size="large" :loading="rendering" @click="doRender">
              {{ rendering ? '渲染中…' : '开始渲染成片' }}
            </el-button>
            <div v-if="videoPath" class="render-result">
              <el-icon><CircleCheckFilled /></el-icon>
              <span>已生成：{{ videoPath }}</span>
            </div>
            <video v-if="videoUrl" :key="videoUrl" :src="videoUrl" controls
                   class="video-preview"></video>
          </div>
          <el-divider v-if="renderLog.length" />
          <pre v-if="renderLog.length" class="render-log">{{ renderLog.join('\n') }}</pre>
        </div>
        <div class="panel-foot">
          <el-button @click="step = 3">上一步</el-button>
          <el-button type="primary" size="large" :disabled="!videoPath" @click="step = 5">
            下一步：发布包
          </el-button>
        </div>
      </section>

      <!-- ============ 6 发布 ============ -->
      <section v-show="step === 5" class="wb-panel">
        <div class="panel-card wide">
          <h3>发布包</h3>
          <el-button type="primary" @click="doPublish">生成发布包</el-button>
          <template v-if="publishPack">
            <div class="pub-block">
              <div class="pub-label">标题</div>
              <div class="pub-value">{{ publishPack.title }}</div>
            </div>
            <div class="pub-block">
              <div class="pub-label">描述 / 话题</div>
              <pre class="pub-desc">{{ publishPack.desc }}</pre>
              <el-button size="small" @click="copyText(publishPack.desc)">复制描述</el-button>
            </div>
            <div class="pub-block">
              <div class="pub-label">发布检查清单</div>
              <ul class="pub-checklist">
                <li v-for="(c, i) in publishPack.checklist" :key="i">{{ c }}</li>
              </ul>
            </div>
          </template>
        </div>
        <div class="panel-foot">
          <el-button @click="step = 4">上一步</el-button>
          <el-button size="large" @click="resetAll">再做一个商品</el-button>
        </div>
      </section>
    </main>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { CircleCheckFilled, TrendCharts, VideoPlay } from '@element-plus/icons-vue'
import { shopAPI } from '@/api/shop'
import { characterLibraryAPI } from '@/api/characterLibrary'

const step = ref(0)
const saving = ref(false)
const genScript = ref(false)
const rendering = ref(false)
const goodsList = ref([])
const charList = ref([])
const script = ref([])
const project = ref(null)
const videoPath = ref('')
const videoUrl = ref('')
const renderLog = ref([])
const publishPack = ref(null)

const goodsForm = reactive({
  title: '', price: '', orig_price: '', category: '',
  commission_rate: '', pointsText: '', imagesText: '',
  voice: 'zf_001',
})
const voiceGroups = ref({ female: [], male: [] })
const previewing = ref('')
const previewUrl = ref('')
const hotForm = reactive({ topic: '', heat: '', hook: '' })
const hotItems = ref([])
const hotSource = ref('')
const loadingHot = ref(false)
const form = reactive({ goods_id: null, character_id: null })

const layoutName = (l) => ({ hot: '热点开场', full: '全屏产品', split: '图文分屏', price: '价格特写' }[l] || l)
const layoutType = (l) => ({ hot: 'danger', full: 'warning', split: 'info', price: 'success' }[l] || '')

function voiceLabel(v) {
  const code = v.replace(/[^0-9]+/, '')
  const num = parseInt(code || '0', 10)
  const desc = num <= 10 ? '（自然/日常）' : num <= 40 ? '（情感/讲故事）' : '（活力/带货）'
  return `${v} ${desc}`
}

async function loadVoices() {
  try {
    const d = await shopAPI.listVoices()
    voiceGroups.value = d || { female: [], male: [] }
  } catch (e) {
    voiceGroups.value = { female: ['zf_001', 'zf_002'], male: ['zm_009', 'zm_010'] }
  }
}

const audioEl = new Audio()

async function tryVoice(voice) {
  if (!voice) return ElMessage.warning('先选一个音色')
  previewing.value = voice
  try {
    const d = await shopAPI.previewVoice(voice)
    if (d && d.url) {
      audioEl.src = d.url
      audioEl.play().catch(() => {})
      previewUrl.value = d.url
    } else {
      ElMessage.warning('试听生成失败')
    }
  } catch (e) {
    ElMessage.error('试听失败，稍后再试')
  } finally {
    previewing.value = ''
  }
}

async function loadGoods() {
  try {
    goodsList.value = (await shopAPI.listGoods({ status: 'active' })) || []
  } catch (e) {
    ElMessage.error('加载商品失败')
  }
}

async function loadChars() {
  try {
    charList.value = (await characterLibraryAPI.list()) || []
  } catch (e) {
    charList.value = []
  }
}

async function saveGoods() {
  if (!goodsForm.title.trim()) return ElMessage.warning('请填商品名称')
  saving.value = true
  try {
    const points = goodsForm.pointsText.split('\n').map(s => s.trim()).filter(Boolean)
    const imgs = goodsForm.imagesText.split('\n').map(s => s.trim()).filter(Boolean)
    const payload = {
      title: goodsForm.title.trim(),
      price: goodsForm.price, orig_price: goodsForm.orig_price,
      category: goodsForm.category, commission_rate: goodsForm.commission_rate,
      selling_points: points, image_paths: imgs, voice: goodsForm.voice || 'zf_001',
    }
    const created = await shopAPI.createGoods(payload)
    ElMessage.success('商品已保存')
    goodsForm.title = ''; goodsForm.pointsText = ''; goodsForm.imagesText = ''
    await loadGoods()
    pickGoods(created)
  } catch (e) {
    ElMessage.error('保存失败：' + (e.message || '未知错误'))
  } finally {
    saving.value = false
  }
}

function pickGoods(g) {
  form.goods_id = g.id
  if (g.voice) goodsForm.voice = g.voice
  ElMessage.success('已选：' + g.title)
}

async function removeGoods(g) {
  try {
    await shopAPI.deleteGoods(g.id)
    if (form.goods_id === g.id) form.goods_id = null
    await loadGoods()
    ElMessage.success('已归档')
  } catch (e) {
    ElMessage.error('删除失败')
  }
}

function pickChar(c) {
  form.character_id = c.id
}

async function loadHotTopics() {
  loadingHot.value = true
  try {
    const d = await shopAPI.hotTopics()
    hotItems.value = d.items || []
    hotSource.value = d.source || ''
    if (!hotItems.value.length) ElMessage.warning('热榜拉取失败，可手动填话题')
  } catch (e) {
    hotItems.value = []
    ElMessage.warning('热榜拉取失败：' + (e.message || ''))
  } finally {
    loadingHot.value = false
  }
}

function pickHot(it) {
  hotForm.topic = it.topic
  hotForm.heat = it.heat
  // 自动生成一个跟商品无关的通用钩子, 用户可改
  hotForm.hook = `${it.topic}上热搜了，赶紧看看怎么回事。`
}

async function doGenerateScript() {
  if (!form.goods_id) return ElMessage.warning('先选商品')
  genScript.value = true
  try {
    let proj = project.value
    if (!proj) {
      proj = await shopAPI.createProject({
        goods_id: form.goods_id,
        hot: { topic: hotForm.topic, heat: hotForm.heat, hook: hotForm.hook },
      })
      project.value = proj
    }
    const updated = await shopAPI.generateScript(proj.id, {
      hot: { topic: hotForm.topic, heat: hotForm.heat, hook: hotForm.hook },
    })
    script.value = updated.script || []
    ElMessage.success('脚本已生成，共 ' + script.value.length + ' 段')
  } catch (e) {
    ElMessage.error('生成失败：' + (e.message || '未知错误'))
  } finally {
    genScript.value = false
  }
}

async function saveScript() {
  if (!project.value) return
  try {
    project.value = await shopAPI.saveScript(project.value.id, script.value)
    ElMessage.success('脚本已保存')
  } catch (e) {
    ElMessage.error('保存失败')
  }
}

async function doRender() {
  if (!project.value) return ElMessage.warning('先完成文案')
  rendering.value = true
  renderLog.value = ['→ 提交渲染任务…']
  try {
    const data = await shopAPI.renderVideo(project.value.id, { script: script.value })
    videoPath.value = data.video_path || ''
    videoUrl.value = data.video_url || ''
    renderLog.value.push('✓ 渲染完成: ' + videoPath.value)
    ElMessage.success('成片已生成')
  } catch (e) {
    renderLog.value.push('✗ ' + (e.message || '渲染失败'))
    ElMessage.error(e.message || '渲染失败')
  } finally {
    rendering.value = false
  }
}

async function doPublish() {
  if (!project.value) return
  try {
    const d = await shopAPI.buildPublish(project.value.id)
    publishPack.value = d.pack
    ElMessage.success('发布包已生成')
  } catch (e) {
    ElMessage.error('生成失败')
  }
}

async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t)
    ElMessage.success('已复制')
  } catch (e) {
    ElMessage.warning('复制失败，请手动选择')
  }
}

function resetAll() {
  step.value = 0
  project.value = null
  script.value = []
  videoPath.value = ''
  videoUrl.value = ''
  publishPack.value = null
  renderLog.value = []
  form.goods_id = null
  form.character_id = null
  hotForm.topic = ''; hotForm.heat = ''; hotForm.hook = ''
  loadGoods()
}

onMounted(() => {
  loadGoods()
  loadChars()
  loadVoices()
})
</script>

<style scoped>
.shop-workbench {
  min-height: 100vh;
  background: linear-gradient(180deg, #f7f8fb 0%, #eef0f6 100%);
  color: #1d1d1f;
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', Arial, sans-serif;
}
.wb-header {
  position: sticky; top: 0; z-index: 10;
  background: rgba(255, 255, 255, 0.78);
  backdrop-filter: saturate(180%) blur(20px);
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}
.wb-header-inner {
  max-width: 1180px; margin: 0 auto; padding: 16px 24px;
  display: flex; align-items: center; justify-content: space-between;
}
.wb-title { display: flex; align-items: baseline; gap: 14px; }
.wb-logo { font-size: 22px; font-weight: 700; letter-spacing: -0.3px; }
.wb-sub { font-size: 13px; color: #86868b; }
.wb-main { max-width: 1180px; margin: 0 auto; padding: 28px 24px 60px; }
.wb-steps { margin-bottom: 28px; }
.wb-steps :deep(.el-step__title) { font-size: 14px; }
.wb-panel { animation: fadeUp .28s ease; }
@keyframes fadeUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
.panel-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
.panel-card {
  background: #fff; border-radius: 18px; padding: 24px;
  box-shadow: 0 1px 2px rgba(0,0,0,.04), 0 8px 24px rgba(0,0,0,.05);
}
.panel-card.wide { max-width: 900px; margin: 0 auto; }
.panel-card h3 { margin: 0 0 16px; font-size: 17px; font-weight: 650; }
.panel-card h4 { font-size: 15px; margin: 16px 0 12px; }
.count {
  display: inline-block; margin-left: 8px; padding: 1px 9px;
  background: #f0f1f5; border-radius: 10px; font-size: 12px; color: #6e6e73;
}
.form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.panel-foot { display: flex; justify-content: center; gap: 12px; margin-top: 24px; }

/* 商品列表 */
.goods-list { display: flex; flex-direction: column; gap: 10px; max-height: 520px; overflow-y: auto; }
.goods-item {
  position: relative; padding: 14px 16px; border-radius: 14px;
  background: #fafbfd; border: 1.5px solid transparent; cursor: pointer;
  transition: all .18s ease;
}
.goods-item:hover { background: #f2f4f9; }
.goods-item.active { border-color: #0a84ff; background: #f0f7ff; }
.goods-title { font-weight: 600; font-size: 15px; margin-bottom: 6px; }
.goods-meta { display: flex; align-items: baseline; gap: 8px; font-size: 13px; }
.voice-row { display: flex; gap: 8px; width: 100%; align-items: center; }
.price { color: #ff3b30; font-weight: 650; font-size: 16px; }
.orig { color: #aeaeb2; text-decoration: line-through; font-size: 12px; }
.cat { color: #86868b; }
.goods-sps { margin-top: 6px; font-size: 12px; color: #6e6e73; line-height: 1.5; }
.goods-del { position: absolute; right: 8px; top: 8px; }

/* 脚本 */
.script-list { display: flex; flex-direction: column; gap: 10px; margin-bottom: 14px; }
.script-row {
  display: flex; align-items: flex-start; gap: 10px;
  padding: 12px; background: #fafbfd; border-radius: 12px;
}
.seg-no {
  width: 24px; height: 24px; flex: none; display: grid; place-items: center;
  background: #1d1d1f; color: #fff; border-radius: 50%; font-size: 12px;
}
.seg-layout { flex: none; }
.seg-fields { flex: 1; display: flex; flex-direction: column; gap: 6px; }

/* 角色 */
.char-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 14px; }
.char-item {
  text-align: center; padding: 12px; border-radius: 14px; cursor: pointer;
  border: 1.5px solid transparent; background: #fafbfd; transition: all .18s;
}
.char-item:hover { background: #f2f4f9; }
.char-item.active { border-color: #0a84ff; background: #f0f7ff; }
.char-avatar {
  width: 72px; height: 72px; margin: 0 auto 8px; border-radius: 50%;
  overflow: hidden; display: grid; place-items: center;
  background: #e8ebf2; font-size: 26px; color: #86868b;
}
.char-avatar img { width: 100%; height: 100%; object-fit: cover; }
.char-name { font-size: 13px; font-weight: 550; }

/* 分镜 */
.board-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; }
.board-card {
  border-radius: 14px; padding: 16px; background: #fafbfd;
  border: 1px solid rgba(0,0,0,.04);
}
.board-head { display: flex; justify-content: space-between; margin-bottom: 10px; }
.board-no { font-size: 12px; color: #86868b; }
.board-screen { font-size: 18px; font-weight: 700; line-height: 1.35; margin-bottom: 8px; }
.board-speech { font-size: 13px; color: #6e6e73; line-height: 1.6; }

/* 热榜选择 */
.hot-line { margin-bottom: 12px; display: flex; align-items: center; gap: 10px; }
.hot-source { font-size: 12px; color: #86868b; }
.hot-list { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; max-height: 168px; overflow-y: auto; }
.hot-chip {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 5px 10px; border-radius: 16px; cursor: pointer;
  background: #f2f4f9; border: 1px solid transparent; font-size: 12px;
  transition: all .15s;
}
.hot-chip:hover { background: #e8ecf5; }
.hot-chip.active { background: #f0f7ff; border-color: #0a84ff; }
.hot-rank {
  width: 16px; height: 16px; display: grid; place-items: center;
  border-radius: 50%; background: #e8ebf2; font-size: 10px; color: #6e6e73; font-weight: 600;
}
.hot-chip:nth-child(-n+3) .hot-rank { background: #ff3b30; color: #fff; }
.hot-text { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hot-heat { color: #ff9500; font-size: 11px; font-weight: 600; }

/* 生成 */
.hint { color: #86868b; font-size: 13px; margin: 0 0 16px; line-height: 1.6; }
.render-box { margin-top: 18px; display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.render-result { display: flex; align-items: center; gap: 6px; color: #34c759; font-size: 13px; }
.video-preview {
  width: 240px; border-radius: 14px; background: #000;
  box-shadow: 0 4px 16px rgba(0,0,0,.15);
}
.render-log {
  background: #1d1d1f; color: #d1d1d6; padding: 16px; border-radius: 12px;
  font-size: 12px; line-height: 1.7; max-height: 240px; overflow-y: auto;
  white-space: pre-wrap; word-break: break-all;
}

/* 发布 */
.pub-block { margin-top: 20px; }
.pub-label { font-size: 12px; color: #86868b; margin-bottom: 8px; text-transform: uppercase; letter-spacing: .4px; }
.pub-value { font-size: 17px; font-weight: 600; }
.pub-desc {
  background: #fafbfd; padding: 14px; border-radius: 12px;
  font-size: 14px; line-height: 1.7; white-space: pre-wrap; margin: 0 0 10px;
}
.pub-checklist { margin: 0; padding-left: 20px; font-size: 14px; line-height: 1.9; color: #3a3a3c; }
</style>
