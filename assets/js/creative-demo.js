import { modelCapabilities, resolveImageLayout, wait } from './creative-media.js?v=20261207-4';

// Fixture photos: Unsplash photo-1470770841072-f978cf4d019e and photo-1464822759023-fed622ff2c3b.
// The fallback video is MDN's public CC0 flower.mp4 sample.
const lake = '/assets/creative-demo-lake.jpg';
const mountain = '/assets/creative-demo-mountain.jpg';

export function demoOptions() {
  return [
    ['gpt-image-2.6', 'openai', 'image'],
    ['gpt-5.4-mini', 'openai', 'agent'],
    ['grok-imagine-video', 'grok', 'video'],
    ['seedance-2.0', 'openai', 'video']
  ].map(([model, platform, keyId]) => ({ ...modelCapabilities(model, platform), keyId, model, label: model }));
}

export async function submitDemo(option, prompt, values, references) {
  await wait(700);
  if (option.mode === 'video') {
    return { jobId: Date.now() + '-' + (prompt.includes('模拟失败') ? 'fail' : references.length ? 'reference' : 'text') };
  }
  if (prompt.includes('模拟失败')) throw new Error('模拟请求失败，可以修改提示词后重新生成');
  const { size } = await resolveImageLayout(option, values, references);
  const count = Number(values.count || 1);
  const primary = references.length || /山峰|云雾/.test(prompt) ? mountain : lake;
  const fixtures = [primary, primary === lake ? mountain : lake].slice(0, Math.min(2, count));
  const outputSize = prompt.includes('模拟低清') ? '480x320' : size;
  const samples = await Promise.all(fixtures.map(src => makeDemoImage(src, outputSize, values.format)));
  return {
    items: Array.from({ length: count }, (_, index) => ({ kind: 'image', src: samples[index % samples.length] }))
  };
}

export async function upscaleDemo(source, target, { onProgress, isCurrent } = {}) {
  onProgress?.('正在模拟超分…');
  await wait(450);
  if (isCurrent?.() === false) throw new DOMException('超分已取消', 'AbortError');
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = target.width;
  canvas.height = target.height;
  canvas.getContext('2d').drawImage(image, 0, 0, target.width, target.height);
  return { dataUrl: canvas.toDataURL('image/png'), ...target, method: 'canvas' };
}

async function makeDemoImage(src, size, format) {
  if (!size && (!format || format === 'auto')) return src;
  const image = new Image();
  image.src = src;
  await image.decode();
  const [width, height] = size ? size.split('x').map(Number) : [image.naturalWidth, image.naturalHeight];
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const drawWidth = image.naturalWidth * scale;
  const drawHeight = image.naturalHeight * scale;
  canvas.getContext('2d').drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
  return canvas.toDataURL('image/' + (format && format !== 'auto' ? format : 'jpeg'), .88);
}

async function makeDemoVideo(src) {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return null;
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 540;
  const ctx = canvas.getContext('2d');
  const stream = canvas.captureStream(24);
  let frame;
  try {
    const recorder = new MediaRecorder(stream, { videoBitsPerSecond: 1800000 });
    const chunks = [];
    const stopped = new Promise((resolve, reject) => {
      recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
      recorder.addEventListener('stop', () => resolve(new Blob(chunks, { type: recorder.mimeType })), { once: true });
      recorder.addEventListener('error', reject, { once: true });
    });
    const start = performance.now();
    function draw(now) {
      const progress = Math.min(1, (now - start) / 2400);
      const scale = Math.max(canvas.width / image.width, canvas.height / image.height) * (1 + progress * 0.10);
      const width = image.width * scale;
      const height = image.height * scale;
      ctx.drawImage(image, (canvas.width - width) * (0.45 + progress * 0.10), (canvas.height - height) / 2, width, height);
      if (progress < 1) frame = requestAnimationFrame(draw);
    }
    draw(start);
    recorder.start();
    await wait(2500);
    recorder.stop();
    const video = await stopped;
    return video.size ? video : null;
  } finally {
    cancelAnimationFrame(frame);
    stream.getTracks().forEach(track => track.stop());
  }
}

export async function checkDemo(jobId, reference) {
  const [startedAt, type] = jobId.split('-');
  const progress = Math.floor((Date.now() - Number(startedAt)) / 95);
  if (progress < 100) return { progress };
  if (type === 'fail') return { failed: '模拟上游生成失败。你可以编辑提示词后重新提交。' };
  const blob = await makeDemoVideo(reference?.src || lake).catch(() => null);
  return { items: [{ kind: 'video', ...(blob ? { blob } : { src: '/assets/creative-demo-motion.mp4' }), poster: reference?.src || lake }] };
}

export async function askDemo(prompt) {
  await wait(500);
  if (prompt.includes('模拟失败')) throw new Error('模拟 Agent 暂时不可用');
  const video = /视频|镜头|动起来/.test(prompt);
  const proposal = /生成|画|视频|修改|镜头/.test(prompt)
    ? { mode: video ? 'video' : 'image', prompt: prompt + (video ? '。镜头缓慢前移，画面平稳过渡，保留参考图色彩和主体。' : '。保留主体构图，增加自然光的层次，使用克制的色彩。') } : null;
  return {
    reply: proposal ? (video ? '可以让镜头慢慢推进，用轻微的景深变化突出主体。我整理了一份视频方案。' : '我把你的构思整理成了一份生成方案，可以先调整提示词，再确认生成。') : '可以先确定主体、光线和构图。你想保留上一张图的哪些元素？',
    proposal
  };
}
