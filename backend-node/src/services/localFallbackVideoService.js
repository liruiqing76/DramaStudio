/**
 * 本地兜底视频：把分镜首帧图渲染成「缓慢推镜」短片（Ken Burns）。
 *
 * 用途：当远端视频模型（如 Agnes）持续 503/400 不可用时，一键成片流水线
 * 用它产出可拼接的 mp4，保证「一句话 → 成品片」不会因为模型抖动彻底失败。
 *
 * 仅依赖本机 ffmpeg（utils/ffmpegPath 已做多路径解析）。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { getFfmpegPath, hasLocalFfmpeg } = require('../utils/ffmpegPath');

/** storage 根目录（绝对路径） */
function getStorageRoot() {
  const loadConfig = require('../config').loadConfig;
  const cfg = loadConfig();
  const p = (cfg.storage && cfg.storage.local_path) || './data/storage';
  return path.isAbsolute(p) ? p : path.join(process.cwd(), p);
}

/** 画幅 + 分辨率 → 输出宽高（偶数，libx264 要求） */
function resolveSize(aspectRatio, resolution) {
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  const short = String(resolution || '720p').toLowerCase();
  const h = short.startsWith('1080') ? 1080 : short.startsWith('480') ? 480 : 720;
  const w = Math.round(h * 16 / 9);
  const ar = String(aspectRatio || '16:9').replace(/\s/g, '');
  if (ar === '9:16') return { width: even(h), height: even(Math.round(h * 16 / 9)) };
  if (ar === '1:1') return { width: even(h), height: even(h) };
  if (ar === '4:3') return { width: even(h), height: even(Math.round(h * 3 / 4)) };
  if (ar === '3:4') return { width: even(Math.round(h * 3 / 4)), height: even(h) };
  return { width: even(w), height: even(h) };
}

function isHttp(u) {
  return typeof u === 'string' && /^https?:\/\//i.test(u.trim());
}

/**
 * 把图片 URL / 相对路径解析成本机可读路径。
 * 1) 以 baseUrl 开头 → storage 下的相对路径
 * 2) 绝对路径且存在
 * 3) 相对路径（相对 storageRoot）
 * 4) 远程 URL → 下载到 tempDir
 */
async function resolveImageToLocalPath(imageUrl, { baseUrl, storageRoot, tempDir, log }) {
  if (!imageUrl || typeof imageUrl !== 'string') return null;
  const u = imageUrl.trim();
  const base = baseUrl ? String(baseUrl).replace(/\/$/, '') : '';
  if (base && u.startsWith(base)) {
    const rel = u.slice(base.length).replace(/^\//, '');
    if (rel && !isHttp(rel)) {
      const p = path.join(storageRoot, rel.replace(/\//g, path.sep));
      if (fs.existsSync(p)) return p;
    }
  }
  if (path.isAbsolute(u) && fs.existsSync(u)) return u;

  /**
   * 后端静态资源统一挂在 /static 下（app.js 用 express.static 暴露 storage 目录），
   * 但磁盘上的真实路径不带这一层：/static/projects/x.png → storage/projects/x.png。
   * 少了这一步，兜底会在 storage 下找 storage/static/projects/...，必然失败。
   */
  const staticRel = u.replace(/^\/static\//, '');

  if (!isHttp(u)) {
    for (const candidate of [u, staticRel]) {
      const rel = String(candidate).replace(/^\//, '');
      if (!rel) continue;
      const p = path.join(storageRoot, rel.replace(/\//g, path.sep));
      if (fs.existsSync(p)) return p;
    }
    return null;
  }
  try {
    const res = await fetch(u, { method: 'GET' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error('empty body');
    const ext = /\.(png|jpe?g|webp)(\?|$)/i.test(u) ? (u.match(/\.(png|jpe?g|webp)/i) || ['.png'])[0].toLowerCase() : '.png';
    const dest = path.join(tempDir, `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    fs.writeFileSync(dest, buf);
    return dest;
  } catch (e) {
    if (log) log.warn('Fallback clip: image download failed', { url: u, error: e.message });
    return null;
  }
}

/**
 * 用 ffmpeg 把单张图渲染成带缓慢推镜的 mp4（含静音音轨，便于与其他片段 concat）。
 * @returns {{ok:boolean, error?:string}}
 */
function renderKenBurnsClip({ imagePath, outPath, durationSec = 5, width = 1280, height = 720, fps = 25 }) {
  if (!hasLocalFfmpeg()) return { ok: false, error: '本机未找到 ffmpeg' };
  if (!fs.existsSync(imagePath)) return { ok: false, error: `图片不存在: ${imagePath}` };
  const dur = Math.max(1, Math.min(30, Number(durationSec) || 5));
  const frames = Math.max(1, Math.round(dur * fps));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  // 先放大 2 倍再 zoompan，避免慢速推镜出现台阶抖动
  const bigW = width * 2;
  const bigH = height * 2;
  const filter = [
    `[0:v]scale=${bigW}:${bigH}:force_original_aspect_ratio=increase`,
    `crop=${bigW}:${bigH}`,
    `zoompan=z='min(zoom+0.0012,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`,
    'format=yuv420p[v]',
  ].join(',');
  const args = [
    '-y',
    '-loop', '1',
    '-i', imagePath,
    '-f', 'lavfi',
    '-i', `anullsrc=channel_layout=stereo:sample_rate=44100`,
    '-filter_complex', filter,
    '-map', '[v]',
    '-map', '1:a',
    '-t', String(dur),
    '-r', String(fps),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '23',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-shortest',
    outPath,
  ];
  const r = spawnSync(getFfmpegPath(), args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (r.error) return { ok: false, error: r.error.message };
  if (r.status !== 0) return { ok: false, error: (r.stderr || '').slice(-400) || `ffmpeg exit ${r.status}` };
  if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 1024) {
    return { ok: false, error: 'ffmpeg 输出为空' };
  }
  return { ok: true };
}

/**
 * 生成兜底片段并落到 storage，返回可直接写进 storyboards.video_url 的相对/绝对 URL。
 * @returns {Promise<{ok:boolean, local_path?:string, url?:string, error?:string}>}
 */
async function buildFallbackClip(opts) {
  const {
    log,
    imageUrl,
    durationSec = 5,
    aspectRatio = '16:9',
    resolution = '720p',
    dramaId = 0,
    tag = 'shot',
    db = null,
    baseUrl: baseUrlOpt,
    storageRoot: rootOpt,
    tempDir: tempOpt,
  } = opts || {};
  const loadConfig = require('../config').loadConfig;
  const cfg = loadConfig();
  const baseUrl = String(baseUrlOpt || (cfg.storage && cfg.storage.base_url) || '').replace(/\/$/, '');
  const storageRoot = rootOpt || getStorageRoot();
  const tempDir = tempOpt || path.join(storageRoot, 'temp');
  fs.mkdirSync(tempDir, { recursive: true });

  if (!hasLocalFfmpeg()) return { ok: false, error: '本机未找到 ffmpeg' };
  const imagePath = await resolveImageToLocalPath(imageUrl, { baseUrl, storageRoot, tempDir, log });
  if (!imagePath) return { ok: false, error: '首帧图不可用（下载/定位失败）' };

  let relDir = 'projects/unassigned/videos';
  try {
    const storageLayout = require('./storageLayout');
    const sub = db && storageLayout.getProjectStorageSubdir
      ? storageLayout.getProjectStorageSubdir(db, dramaId)
      : null;
    if (sub) relDir = `${sub}/videos`;
  } catch (_) {}

  const { width, height } = resolveSize(aspectRatio, resolution);
  const fileName = `kb_${tag}_${Date.now()}.mp4`;
  const outPath = path.join(storageRoot, relDir.replace(/\//g, path.sep), fileName);
  const r = renderKenBurnsClip({ imagePath, outPath, durationSec, width, height });
  if (!r.ok) return { ok: false, error: r.error };

  const rel = `${relDir}/${fileName}`.replace(/\\/g, '/');
  return { ok: true, local_path: rel, url: baseUrl ? `${baseUrl}/${rel}` : rel };
}

module.exports = {
  resolveSize,
  resolveImageToLocalPath,
  renderKenBurnsClip,
  buildFallbackClip,
  getStorageRoot,
};