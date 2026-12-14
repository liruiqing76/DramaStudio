<template>
  <div class="editor-page">
    <header class="ed-header">
      <h2>视频编辑</h2>
      <p class="sub">裁剪片段 · 多段拼接 · 混入背景音乐，导出新成片</p>
    </header>

    <main class="ed-grid">
      <!-- 素材库 -->
      <aside class="panel-card assets">
        <h3>素材库 <span class="count">{{ assets.length }}</span></h3>
        <el-empty v-if="!assets.length" description="还没有成片，先去带货工作台生成" :image-size="80" />
        <div v-else class="asset-list">
          <div v-for="(a, i) in assets" :key="a.path" class="asset-item" @click="addClip(a)">
            <el-icon class="asset-icon"><Film /></el-icon>
            <div class="asset-info">
              <div class="asset-title">{{ a.title || ('素材 ' + (i + 1)) }}</div>
              <div class="asset-path">{{ a.path }}</div>
            </div>
            <el-tag size="small" :type="a.kind === 'project' ? 'success' : 'info'">
              {{ a.kind === 'project' ? '工作台' : '编辑产物' }}
            </el-tag>
          </div>
        </div>
        <el-divider />
        <h3>BGM（可选）</h3>
        <el-input v-model="bgmPath" placeholder="音乐文件本地路径，如 D:/music/bgm.mp3" />
        <div class="bgm-vol" v-if="bgmPath.trim()">
          <span>音量</span>
          <el-slider v-model="bgmVolume" :min="0" :max="60" style="flex:1" />
          <span class="vol-num">{{ bgmVolume }}%</span>
        </div>
      </aside>

      <!-- 时间线 -->
      <section class="panel-card timeline">
        <h3>时间线 <span class="count">{{ clips.length }} 段</span></h3>
        <el-empty v-if="!clips.length" description="从左边点素材加入时间线，按顺序拼接" :image-size="80" />
        <div v-else class="clip-list">
          <transition-group name="clip">
            <div v-for="(c, i) in clips" :key="c.uid" class="clip-item">
              <div class="clip-order">{{ i + 1 }}</div>
              <div class="clip-main">
                <div class="clip-title">{{ c.title }}</div>
                <div class="clip-times">
                  <span>起</span>
                  <el-input-number v-model="c.start" :min="0" :max="c.duration || 999" :step="0.5"
                                   size="small" controls-position="right" style="width:110px" />
                  <span>止</span>
                  <el-input-number v-model="c.end" :min="0" :max="c.duration || 999" :step="0.5"
                                   size="small" controls-position="right" style="width:110px" />
                  <span class="clip-len">原长 {{ fmtDur(c.duration) }} → 选用 {{ clipLen(c) }}</span>
                </div>
                <el-input v-model="c.path" size="small" class="clip-path" />
              </div>
              <div class="clip-ops">
                <el-button text size="small" :disabled="i === 0" @click="move(i, -1)">↑</el-button>
                <el-button text size="small" :disabled="i === clips.length - 1" @click="move(i, 1)">↓</el-button>
                <el-button text size="small" type="danger" @click="clips.splice(i, 1)">删</el-button>
              </div>
            </div>
          </transition-group>
        </div>
        <div class="tl-foot">
          <span class="total">总时长 ≈ {{ fmtDur(totalLen) }}</span>
          <el-button type="primary" size="large" :loading="exporting"
                     :disabled="!clips.length" @click="exportVideo">
            导出成片
          </el-button>
        </div>
        <el-alert v-if="exportLog" type="warning" :title="'ffmpeg 输出（最后 5 行）'" :closable="false"
                  style="margin-top:10px">
          <pre class="log-pre">{{ exportLog }}</pre>
        </el-alert>
      </section>

      <!-- 预览 -->
      <aside class="panel-card preview">
        <h3>成片预览</h3>
        <template v-if="resultUrl">
          <video :src="resultUrl" controls class="player" />
          <div class="result-path">{{ resultPath }}</div>
        </template>
        <el-empty v-else description="导出后在这里播放" :image-size="80" />
      </aside>
    </main>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { Film } from '@element-plus/icons-vue'
import { shopAPI } from '@/api/shop'

const assets = ref([])
const clips = ref([])
const bgmPath = ref('')
const bgmVolume = ref(15)
const exporting = ref(false)
const exportLog = ref('')
const resultUrl = ref('')
const resultPath = ref('')

let uid = 0

const totalLen = computed(() => clips.value.reduce((s, c) => s + clipLen(c), 0))

function clipLen(c) {
  const s = c.start ?? 0
  const e = c.end ?? c.duration ?? 0
  return Math.max(0, e - s)
}

function fmtDur(d) {
  if (!d) return '0s'
  return d >= 60 ? `${Math.floor(d / 60)}m${Math.round(d % 60)}s` : `${d.toFixed(1)}s`
}

async function loadAssets() {
  try {
    const d = await shopAPI.editorAssets()
    assets.value = (d && d.items) || []
  } catch (e) {
    assets.value = []
  }
}

function addClip(a) {
  clips.value.push({
    uid: ++uid, title: a.title || a.path.split(/[\\/]/).pop(),
    path: a.path, start: 0, end: null, duration: null,
  })
  ElMessage.success('已加入时间线')
}

function move(i, dir) {
  const j = i + dir
  if (j < 0 || j >= clips.value.length) return
  const arr = clips.value
  ;[arr[i], arr[j]] = [arr[j], arr[i]]
}

async function exportVideo() {
  const payloadClips = clips.value.map((c) => ({
    path: c.path,
    start: c.start ?? null,
    end: c.end ?? null,
  }))
  for (const c of payloadClips) {
    if (!c.path.trim()) return ElMessage.warning('有片段路径为空')
  }
  exporting.value = true
  exportLog.value = ''
  try {
    const d = await shopAPI.editorEdit({
      clips: payloadClips,
      bgm: bgmPath.value.trim() || undefined,
      bgm_volume: bgmVolume.value / 100,
      name: 'timeline',
    })
    if (d && d.videoUrl) {
      resultUrl.value = d.videoUrl
      resultPath.value = d.videoPath || ''
      ElMessage.success('导出完成')
    } else {
      ElMessage.error((d && d.error) || '导出失败')
      if (d && d.log) exportLog.value = d.log.split('\n').slice(-5).join('\n')
    }
  } catch (e) {
    ElMessage.error('导出失败：' + (e.message || '未知错误'))
  } finally {
    exporting.value = false
  }
}

onMounted(loadAssets)
</script>

<style scoped>
.editor-page { padding: 24px 32px; max-width: 1400px; margin: 0 auto; }
.ed-header h2 { margin: 0; font-size: 24px; font-weight: 700; color: #1d1d1f; }
.ed-header .sub { margin: 4px 0 0; color: #86868b; font-size: 13px; }
.ed-grid { display: grid; grid-template-columns: 300px 1fr 320px; gap: 16px; margin-top: 16px; align-items: start; }
.panel-card { background: rgba(255,255,255,.85); backdrop-filter: blur(20px);
  border: 1px solid rgba(0,0,0,.06); border-radius: 16px; padding: 16px; }
.panel-card h3 { margin: 0 0 12px; font-size: 15px; font-weight: 650; color: #1d1d1f; }
.count { font-size: 12px; color: #86868b; font-weight: 500; margin-left: 4px; }
.asset-list { display: flex; flex-direction: column; gap: 8px; max-height: 420px; overflow: auto; }
.asset-item { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 10px;
  border: 1px solid rgba(0,0,0,.06); cursor: pointer; transition: all .15s; }
.asset-item:hover { background: rgba(0,113,227,.06); border-color: rgba(0,113,227,.35); }
.asset-icon { font-size: 20px; color: #0071e3; flex-shrink: 0; }
.asset-info { flex: 1; min-width: 0; }
.asset-title { font-size: 13px; font-weight: 600; color: #1d1d1f; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.asset-path { font-size: 11px; color: #86868b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bgm-vol { display: flex; align-items: center; gap: 10px; margin-top: 8px; font-size: 13px; color: #1d1d1f; }
.vol-num { width: 34px; text-align: right; font-variant-numeric: tabular-nums; }
.clip-list { display: flex; flex-direction: column; gap: 10px; max-height: 480px; overflow: auto; }
.clip-item { display: flex; align-items: center; gap: 12px; padding: 12px 14px;
  border: 1px solid rgba(0,0,0,.06); border-radius: 12px; background: rgba(255,255,255,.6); }
.clip-order { width: 26px; height: 26px; border-radius: 50%; background: #0071e3; color: #fff;
  display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 650; flex-shrink: 0; }
.clip-main { flex: 1; min-width: 0; }
.clip-title { font-size: 14px; font-weight: 600; color: #1d1d1f; margin-bottom: 6px; }
.clip-times { display: flex; align-items: center; gap: 8px; font-size: 13px; color: #3a3a3c; }
.clip-len { color: #86868b; font-size: 12px; margin-left: 6px; }
.clip-path { margin-top: 6px; }
.clip-ops { display: flex; flex-direction: column; gap: 0; }
.tl-foot { display: flex; justify-content: space-between; align-items: center; margin-top: 14px; }
.total { color: #86868b; font-size: 13px; }
.player { width: 100%; border-radius: 12px; background: #000; aspect-ratio: 9/16; object-fit: contain; }
.result-path { font-size: 11px; color: #86868b; margin-top: 8px; word-break: break-all; }
.log-pre { font-size: 11px; color: #6e6e73; white-space: pre-wrap; max-height: 120px; overflow: auto; margin: 0; }
.clip-move-enter-active, .clip-move-leave-active { transition: all .2s; }
.clip-move-enter-from, .clip-move-leave-to { opacity: 0; transform: translateY(-6px); }
@media (max-width: 1100px) { .ed-grid { grid-template-columns: 1fr; } }
</style>
