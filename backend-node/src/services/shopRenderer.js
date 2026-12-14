/**
 * 带货渲染桥：把工作台项目落成 product_mode.py 的输入 JSON，
 * 调用本机 Python 渲染引擎出成片，再把路径写回项目。
 *
 * 为什么用子进程而不是在 Node 里重写渲染：
 * 画面合成(PIL)、中文配音(SAPI)、ffmpeg 滤镜链都在 product_mode.py 里验证过，
 * 复制一份到 Node 只会产生两套会漂移的实现。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PYTHON = process.env.SHOP_PYTHON || 'C:/Python311/python.exe';
const RENDERER = process.env.SHOP_RENDERER || 'D:/ai_code/ai_clip/product_mode.py';
const RENDER_OUT = process.env.SHOP_RENDER_OUT || 'D:/ai_code/ai_clip/out_shop';

/** 从脚本里拆出 CTA 与卖点顺序，保证渲染与工作台里看到的一致 */
function scriptToParts(script) {
  const rows = Array.isArray(script) ? script : [];
  const ctaRow = rows.find((r) => r.layout === 'price');
  const selling = rows
    .filter((r) => r.layout === 'split' || (r.layout === 'full' && r !== rows[1]))
    .map((r) => r.screen)
    .filter(Boolean);
  return {
    cta: (ctaRow && /小黄车|购物车|链接/.test(ctaRow.speech || '')
      ? '点左下角小黄车'
      : '点左下角小黄车'),
    selling,
  };
}

/**
 * @param {{project:object, goods:object, script:Array, materials:string[]}} opts
 * @returns {Promise<{ok:boolean, videoPath?:string, log:string, error?:string}>}
 */
function render(opts) {
  const { project, goods, script, materials, voice } = opts;
  const parts = scriptToParts(script);

  const payload = {
    product: {
      name: goods.title,
      price: goods.price,
      orig_price: goods.orig_price,
      selling_points: (goods.selling_points && goods.selling_points.length
        ? goods.selling_points
        : parts.selling),
      cta: parts.cta,
    },
    materials: (materials && materials.length ? materials : goods.image_paths || []),
    hot: project.hot_topic
      ? { topic: project.hot_topic, heat: project.hot_heat || '', hook: project.hook || '' }
      : undefined,
    variants: 1,
  };

  const safeName = String(goods.title || 'goods').replace(/[\\/:*?"<>|]/g, '_');
  const workDir = path.join(RENDER_OUT, safeName);
  fs.mkdirSync(workDir, { recursive: true });
  const inputFile = path.join(workDir, `project_${project.id}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(payload, null, 2), 'utf8');

  return new Promise((resolve) => {
    const chunks = [];
    const args = [RENDERER, '--input', inputFile, '--out', RENDER_OUT, '--variants', '1'];
    if (voice) args.push('--voice', voice);
    const child = spawn(PYTHON, args, {
      cwd: path.dirname(RENDERER),
      windowsHide: true,
    });
    child.stdout.on('data', (d) => chunks.push(d.toString()));
    child.stderr.on('data', (d) => chunks.push(d.toString()));
    const timer = setTimeout(() => child.kill(), 300000);
    child.on('close', (code) => {
      clearTimeout(timer);
      const log = chunks.join('');
      if (code !== 0) {
        return resolve({ ok: false, log, error: `渲染进程退出码 ${code}` });
      }
      // product_mode 输出到 <out>/<商品名>/v1.mp4
      const candidates = [
        path.join(RENDER_OUT, safeName, 'v1.mp4'),
        path.join(RENDER_OUT, safeName, 'v1-1.mp4'),
      ];
      const hit = candidates.find((p) => fs.existsSync(p));
      if (!hit) return resolve({ ok: false, log, error: '渲染完成但未找到输出文件' });

      // 复制到后端静态目录，前端可用 /static/<file> 直接预览
      let servePath = hit;
      try {
        const staticRoot = process.env.SHOP_STATIC_ROOT || path.join(process.cwd(), 'data', 'storage');
        fs.mkdirSync(staticRoot, { recursive: true });
        const target = path.join(staticRoot, `shop_${project.id}_${Date.now()}.mp4`);
        fs.copyFileSync(hit, target);
        servePath = target;
        chunks.push('已复制成片到静态目录: ' + target + '\n');
      } catch (e) {
        // 复制失败不阻塞主流程，仍返回原路径
      }
      resolve({ ok: true, videoPath: servePath, log });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, log: '', error: `无法启动渲染引擎: ${e.message}` });
    });
  });
}

module.exports = { render };
