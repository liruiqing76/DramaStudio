/**
 * 视频编辑服务：成片裁剪 + 多段拼接 + 可选 BGM。
 *
 * 为什么一条 filter_complex 而不是先裁剪再 concat demuxer：
 * 工作台成片与用户本地视频的分辨率/编码参数可能不同，concat demuxer
 * 要求所有输入参数一致，否则花屏；filter 里统一 scale+pad 后再 concat
 * 一条命令出片，精度和兼容性都更好。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const FFMPEG = process.env.SHOP_FFMPEG || 'C:/ffmpeg/bin/ffmpeg.exe';
const FFPROBE = process.env.SHOP_FFPROBE || 'C:/ffmpeg/bin/ffprobe.exe';
const STATIC_ROOT = process.env.SHOP_STATIC_ROOT
  || path.join(process.cwd(), 'data', 'storage');

function run(bin, args, timeoutMs = 600000) {
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn(bin, args, { windowsHide: true });
    child.stdout.on('data', (d) => chunks.push(d.toString()));
    child.stderr.on('data', (d) => chunks.push(d.toString()));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, log: chunks.join('') });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, log: `无法启动 ${bin}: ${e.message}` });
    });
  });
}

function probeDuration(file) {
  return run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', file], 30000)
    .then(({ code, log }) => {
      const d = parseFloat(log.trim());
      return code === 0 && d > 0 ? d : 0;
    });
}

/**
 * @param {{clips:[{path,start?,end?}], bgm?:string, bgm_volume?:number, name?:string}} body
 * @returns {Promise<{ok:boolean, videoPath?:string, videoUrl?:string, log:string, error?:string}>}
 */
async function edit(body) {
  const clips = Array.isArray(body.clips) ? body.clips.filter((c) => c && c.path) : [];
  if (!clips.length) return { ok: false, error: '没有可用的片段' };
  for (const c of clips) {
    if (!fs.existsSync(c.path)) return { ok: false, error: `片段不存在: ${c.path}` };
  }

  const args = [];
  clips.forEach((c) => args.push('-i', c.path));
  if (body.bgm && fs.existsSync(body.bgm)) args.push('-stream_loop', '-1', '-i', body.bgm);

  const n = clips.length;
  const parts = [];
  const concatLabels = [];
  clips.forEach((c, i) => {
    const spec = [];
    if (c.start != null && c.start !== '') spec.push(`start=${Number(c.start)}`);
    if (c.end != null && c.end !== '') spec.push(`end=${Number(c.end)}`);
    const trimSpec = spec.join(':');
    const trimV = trimSpec ? `trim=${trimSpec},setpts=PTS-STARTPTS` : 'setpts=PTS-STARTPTS';
    const trimA = trimSpec ? `atrim=${trimSpec},asetpts=PTS-STARTPTS` : 'asetpts=PTS-STARTPTS';
    parts.push(`[${i}:v]${trimV},scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920,setsar=1,format=yuv420p[v${i}]`);
    parts.push(`[${i}:a]${trimA},aresample=44100[a${i}]`);
    concatLabels.push(`[v${i}][a${i}]`);
  });

  let mapOut = ['-map', '[vout]', '-map', '[aout]'];
  if (body.bgm && fs.existsSync(body.bgm)) {
    const vol = Math.min(1, Math.max(0, Number(body.bgm_volume ?? 0.15)));
    parts.push(`${concatLabels.join('')}concat=n=${n}:v=1:a=1[catv][cata]`);
    parts.push(`[${n}:a]volume=${vol}[bgm]`);
    parts.push(`[cata][bgm]amix=inputs=2:duration=first:dropout_transition=2[aout]`);
    parts.push(`[catv]copy[vout]`);
    mapOut = ['-map', '[vout]', '-map', '[aout]'];
  } else {
    parts.push(`${concatLabels.join('')}concat=n=${n}:v=1:a=1[vout][aout]`);
  }

  fs.mkdirSync(STATIC_ROOT, { recursive: true });
  const outName = (body.name || 'edit').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  const outFile = path.join(STATIC_ROOT, `edit_${outName}_${Date.now()}.mp4`);

  const fullArgs = [
    '-y',
    ...args,
    '-filter_complex', parts.join(';'),
    ...mapOut,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart',
    outFile,
  ];

  const { code, log } = await run(FFMPEG, fullArgs);
  if (code !== 0 || !fs.existsSync(outFile)) {
    return { ok: false, error: 'ffmpeg 编辑失败', log: log.slice(-3000) };
  }
  return { ok: true, videoPath: outFile, videoUrl: `/static/${path.basename(outFile)}`, log: log.slice(-2000) };
}

/** 列出工作台成片 + 已导出的编辑成片，供前端编辑器选素材 */
function listAssets(db, getProject) {
  const items = [];
  try {
    const rows = db.prepare(
      "SELECT id, title, video_path, updated_at FROM commerce_projects WHERE video_path IS NOT NULL AND video_path != '' ORDER BY id DESC"
    ).all();
    for (const row of rows) {
      if (fs.existsSync(row.video_path)) {
        items.push({
          kind: 'project', id: row.id, title: row.title,
          path: row.video_path, url: `/static/${path.basename(row.video_path)}`,
          updated_at: row.updated_at,
        });
      }
    }
  } catch (e) { /* 空库时忽略 */ }
  try {
    for (const f of fs.readdirSync(STATIC_ROOT)) {
      if (f.startsWith('edit_') && f.endsWith('.mp4')) {
        const p = path.join(STATIC_ROOT, f);
        items.push({ kind: 'edit', title: f.replace(/^edit_/, '').replace(/_\d+\.mp4$/, ''), path: p, url: `/static/${f}` });
      }
    }
  } catch (e) { /* 目录不存在忽略 */ }
  return items;
}

module.exports = { edit, listAssets, probeDuration };
