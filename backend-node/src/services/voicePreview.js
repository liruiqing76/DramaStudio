/**
 * 音色试听：用 kokoro 生成一句固定短文案，缓存成 mp3 供前端 <audio> 直接播。
 * 同一音色只合成一次（文件存在即复用），避免反复点试听吃 CPU。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PYTHON = process.env.SHOP_PYTHON || 'C:/Python311/python.exe';
const TTS_SCRIPT = process.env.SHOP_TTS_SCRIPT || 'D:/ai_code/ai_clip/kokoro_tts.py';
const FFMPEG = process.env.SHOP_FFMPEG || 'C:/ffmpeg/bin/ffmpeg.exe';
const STATIC_ROOT = process.env.SHOP_STATIC_ROOT
  || path.join(process.cwd(), 'data', 'storage');
const PREVIEW_TEXT = '这个价格我真的会回购到退休，点左下角小黄车。';

function run(bin, args, timeoutMs) {
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn(bin, args, { windowsHide: true });
    child.stdout.on('data', (d) => chunks.push(d.toString()));
    child.stderr.on('data', (d) => chunks.push(d.toString()));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, log: chunks.join('') }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, log: e.message }); });
  });
}

/**
 * @param {string} voice zf_001 / zm_009 ...
 * @returns {Promise<{ok:boolean,url?:string,error?:string}>}
 */
async function preview(voice) {
  if (!/^(zf|zm)_[0-9a-z]+$/.test(String(voice || ''))) {
    return { ok: false, error: '音色名不合法' };
  }
  fs.mkdirSync(STATIC_ROOT, { recursive: true });
  const mp3 = path.join(STATIC_ROOT, `voice_${voice}.mp3`);
  if (fs.existsSync(mp3) && fs.statSync(mp3).size > 5000) {
    return { ok: true, url: `/static/${path.basename(mp3)}`, cached: true };
  }
  const wav = path.join(STATIC_ROOT, `voice_${voice}.wav`);
  const t = await run(PYTHON, [TTS_SCRIPT, PREVIEW_TEXT, wav, voice, '1.05'], 120000);
  if (t.code !== 0 || !fs.existsSync(wav)) {
    return { ok: false, error: '配音合成失败: ' + t.log.slice(-400) };
  }
  const f = await run(FFMPEG, ['-y', '-i', wav, '-codec:a', 'libmp3lame', '-qscale:a', '5', mp3], 60000);
  try { fs.unlinkSync(wav); } catch (e) { /* 忽略 */ }
  if (f.code !== 0 || !fs.existsSync(mp3)) {
    // 转码失败退回直接播 wav
    return fs.existsSync(wav)
      ? { ok: true, url: `/static/${path.basename(wav)}` }
      : { ok: false, error: '音频转码失败' };
  }
  return { ok: true, url: `/static/${path.basename(mp3)}` };
}

module.exports = { preview, PREVIEW_TEXT };
