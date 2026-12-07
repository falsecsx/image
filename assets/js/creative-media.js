const imageCounts = Array.from({ length: 10 }, (_, index) => String(index + 1));
const gptImageQualities = ['auto', 'low', 'medium', 'high'];
const videoRatios = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3'];
export const modes = { image: '生图', video: '视频', agent: 'Agent' };

export function modelCapabilities(model, platform, descriptor = {}) {
  const name = model.toLowerCase();
  if (/^gpt-image(?:-|$)|^chatgpt-image-latest$/.test(name)) {
    if (platform !== 'openai') return null;
    const customImageSize = window.ImageRatio.isFlexibleOpenAIImageModel(name);
    return {
      mode: 'image', protocol: 'images', customImageSize, references: 4, count: imageCounts,
      aspect: customImageSize ? window.ImageRatio.ASPECT_VALUES : ['auto', '1:1', '3:2', '2:3'],
      resolution: customImageSize ? ['1K', '2K', '4K'] : ['1K'],
      quality: /^gpt-image-2\.5(?:-|$)/.test(name) ? [...gptImageQualities, 'xhigh', 'max'] : gptImageQualities,
      format: ['auto', 'png', 'jpeg', 'webp'],
      background: ['auto', 'transparent', 'opaque']
    };
  }
  if (/^grok-(?:imagine-)?image(?:-|$)/.test(name)) {
    return platform === 'grok' ? {
      mode: 'image', protocol: 'grok-images', aspect: ['auto', ...videoRatios], resolution: ['1K', '2K'], count: imageCounts, references: 1
    } : null;
  }
  if (/^grok-(?:imagine-)?video(?:-|$)/.test(name)) {
    return ['grok', 'composite'].includes(platform)
      ? { mode: 'video', protocol: 'grok', aspect: videoRatios, resolution: ['720p', '480p'], duration: ['5', '8', '10', '15'], references: 1 } : null;
  }
  if (/seedance/.test(name)) {
    return ['openai', 'composite'].includes(platform)
      ? { mode: 'video', protocol: 'seedance', aspect: videoRatios, resolution: ['720p', '480p'], duration: ['5', '8', '10', '12'], references: 1 } : null;
  }
  if (!['openai', 'grok', 'composite'].includes(platform) || /image|video|audio|tts|transcrib|realtime|embed|rerank|sora|veo/.test(name)) return null;
  if (descriptor.type === 'chat' || /^(?:gpt-|grok-|deepseek|claude-|qwen|glm-|kimi|minimax|gemini-)/.test(name)) {
    return { mode: 'agent', protocol: 'chat', references: 0 };
  }
  return null;
}

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function readResult(response, submitting = false) {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    const error = new Error(body?.error?.message || body?.message || '连接返回 HTTP ' + response.status);
    error.status = response.status;
    error.uncertain = submitting && (!body || response.status >= 500 || response.status === 408);
    throw error;
  }
  return body;
}

const json = payload => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
const videoPath = protocol => protocol === 'seedance' ? '/v1/contents/generations/tasks' : '/v1/videos/generations';

async function submit(request, path, init) {
  let response;
  try {
    response = await request(path, init);
  } catch (cause) {
    if (cause.definitive) throw cause;
    const error = new Error('连接中断，无法确认上游是否收到本次提交。请先核对 Sub2API 用量。', { cause });
    error.uncertain = true;
    throw error;
  }
  return readResult(response, true);
}

function videoSource(data) {
  return data.video?.url || data.content?.video_url || data.video_url || data.url
    || data.output?.video_url || data.data?.video_url || data.data?.url || '';
}

export async function resolveImageLayout(option, values, references) {
  const { aspect = 'auto', resolution = '1K' } = values;
  const ratios = window.ImageRatio;
  if (!option.customImageSize) {
    return { aspect, size: aspect === 'auto' ? '' : ratios.getLegacyCompatibleSize(aspect, option.model) };
  }
  const effectiveAspect = await ratios.resolveOpenAIAspect(aspect, resolution, references[0]?.src);
  const size = ratios.resolveImageSize({ aspect: effectiveAspect, resolution, model: option.model });
  return { aspect: effectiveAspect, size: ratios.normalizeOpenAIImageSize(size) };
}

export async function submitManagedMedia(request, option, prompt, values, references) {
  const model = option.model;
  if (option.mode === 'image') {
    const params = { model, prompt, n: Number(values.count || 1) };
    if (option.protocol === 'grok-images') {
      if (values.aspect && values.aspect !== 'auto') params.aspect_ratio = values.aspect;
      params.resolution = (values.resolution || '1K').toLowerCase();
      params.response_format = 'url';
    } else {
      params.quality = values.quality || 'auto';
      const { size } = await resolveImageLayout(option, values, references);
      if (size) params.size = size;
      if (values.format && values.format !== 'auto') params.output_format = values.format;
      if (values.background && values.background !== 'auto') params.background = values.background;
    }
    let init = json(params);
    if (references.length) {
      const body = new FormData();
      for (const [name, value] of Object.entries(params)) body.set(name, value);
      for (const reference of references) {
        const blob = await fetch(reference.src).then(response => response.blob());
        body.append('image[]', blob, 'reference.' + (blob.type.split('/')[1] || 'png'));
      }
      init = { method: 'POST', body };
    }
    const result = await submit(request, references.length ? '/v1/images/edits' : '/v1/images/generations', init);
    const items = (Array.isArray(result.data) ? result.data : []).flatMap(item => {
      const format = item.output_format || result.output_format || params.output_format;
      const mime = ['jpeg', 'webp'].includes(format) ? 'image/' + format : 'image/png';
      const src = item.b64_json ? 'data:' + mime + ';base64,' + item.b64_json : item.url;
      return src ? [{ kind: 'image', src }] : [];
    });
    if (!items.length) throw new Error('接口已返回，响应里没有可显示的图片');
    return { items };
  }

  const reference = references[0]?.src;
  const duration = Number(values.duration || 5);
  const ratio = values.aspect || '16:9';
  const resolution = values.resolution || '720p';
  const payload = option.protocol === 'seedance'
    ? { model, duration, ratio, resolution, content: [{ type: 'text', text: prompt }, ...(reference ? [{ type: 'image_url', image_url: { url: reference }, role: 'first_frame' }] : [])] }
    : { model, prompt, duration, aspect_ratio: ratio, resolution, ...(reference ? { image: { url: reference } } : {}) };
  const result = await submit(request, videoPath(option.protocol), json(payload));
  const src = videoSource(result);
  if (src) return { items: [{ kind: 'video', src }] };
  const id = result.request_id || result.task_id || result.id || result.data?.id || result.data?.task_id;
  if (!id) {
    const error = new Error('网关未返回任务编号。请先核对 Sub2API 用量。');
    error.uncertain = true;
    throw error;
  }
  return { jobId: String(id) };
}

export async function checkManagedVideo(request, protocol, jobId) {
  const path = videoPath(protocol) + '/' + encodeURIComponent(jobId);
  const data = await readResult(await request(path));
  const status = String(data.status || data.data?.status || '').toLowerCase();
  if (['failed', 'error', 'expired', 'cancelled', 'canceled'].includes(status)) {
    return { failed: data.error?.message || data.message || '视频任务' + ({ expired: '已过期', cancelled: '已取消', canceled: '已取消' }[status] || '失败') };
  }
  const src = videoSource(data);
  if (src) return { items: [{ kind: 'video', src }] };
  if (['done', 'completed', 'succeeded', 'success'].includes(status) && protocol === 'grok') {
    const response = await request(path + '/content');
    if (!response.ok) await readResult(response);
    if (response.headers.get('Content-Type')?.includes('json')) {
      const url = videoSource(await readResult(response));
      if (url) return { items: [{ kind: 'video', src: url }] };
    } else {
      const blob = await response.blob();
      if (blob.size) return { items: [{ kind: 'video', blob }] };
    }
    return { failed: '任务已结束，网关未返回可播放的视频' };
  }
  const progress = Number.parseFloat(data.progress ?? data.data?.progress);
  return { progress: Number.isFinite(progress) ? Math.min(99, Math.max(0, progress)) : undefined };
}

const agentInstruction = '你是创作助手。用简体中文简洁回答。用户明确要求生成或修改图片、生成视频时，给出一个可执行的提示词方案，不要声称已经生成。严格返回 JSON 对象，字段 reply 为回复文字，proposal 为 null 或 {mode:"image"或"video",prompt:"完整生成提示词"}。';
export const agentMessages = messages => [{ role: 'system', content: agentInstruction }, ...messages];

export async function askManagedAgent(request, model, messages) {
  const result = await readResult(await request('/v1/chat/completions', json({ model, messages: agentMessages(messages) })));
  return parseAgentReply(result.choices?.[0]?.message?.content || '');
}

export function parseAgentReply(value) {
  const text = String(value || '').trim();
  if (!text) throw new Error('Agent 没有返回回复');
  const fence = String.fromCharCode(96).repeat(3);
  try {
    const decoded = text.startsWith(fence) && text.endsWith(fence) ? text.slice(text.indexOf('\n') + 1, -3).trim() : text;
    const parsed = JSON.parse(decoded);
    const proposal = parsed?.proposal;
    return {
      reply: typeof parsed?.reply === 'string' ? parsed.reply : '',
      proposal: ['image', 'video'].includes(proposal?.mode) && typeof proposal.prompt === 'string' && proposal.prompt.trim()
        ? { mode: proposal.mode, prompt: proposal.prompt.trim() } : null
    };
  } catch {
    return { reply: text, proposal: null };
  }
}
