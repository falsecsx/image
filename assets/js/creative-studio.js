import { modes, modelCapabilities, askManagedAgent, agentMessages, parseAgentReply, submitManagedMedia, checkManagedVideo, wait } from './creative-media.js?v=20261207-4';
import { openCreativeStorage, loadCreativeWorkspace, saveCreativeWorkspace } from './creative-storage.js';

const paramLabels = { aspect: '比例', resolution: '清晰度', count: '张数', duration: '时长', quality: '质量', format: '输出格式', background: '背景' };
const advancedParams = new Set(['quality', 'format', 'background']);
const sessionTaskLabels = { sending: '提交中', pending: '生成中', upscaling: '超分中', paused: '待查询' };
const worksPageSize = 24;
const displayParam = (name, value) => ({
  auto: '自动', low: '低', medium: '中', high: '高', xhigh: '超高', max: '极值',
  standard: '标准', hd: '高清', png: 'PNG', jpeg: 'JPEG', webp: 'WebP', transparent: '透明', opaque: '不透明'
}[value] || value) + (name === 'duration' ? ' 秒' : '');
const modePrompt = { image: '描述你想生成的画面…', video: '描述镜头、主体动作或画面变化…', agent: '聊聊创作想法，或请 Agent 拟一份生成方案…' };
const defaultMode = 'agent';
const mediaTypes = /^image\/(?:png|jpeg|webp|avif|gif)$/i;
const referenceSizeLimit = 20 * 1024 * 1024;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function safeMedia(src, kind = 'image') {
  if (!src) return '';
  try {
    const url = new URL(src, location.href);
    if (url.origin === location.origin && ['http:', 'https:'].includes(url.protocol) || url.protocol === 'https:' || url.protocol === 'blob:' && url.origin === location.origin) return url.href;
    if (kind === 'image' && /^data:image\/(?:png|jpeg|webp|gif|avif);base64,/i.test(src)) return src;
    if (kind === 'video' && /^data:video\/(?:mp4|webm|quicktime);base64,/i.test(src)) return src;
  } catch {}
  return '';
}

function asDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function button(label, handler, className) {
  const control = node('button', className, label);
  control.type = 'button';
  control.addEventListener('click', handler);
  return control;
}

export async function mountCreativeStudio(host) {
  const root = document.getElementById('conversation-studio');
  if (!root) return;
  const query = new URLSearchParams(location.search);
  const embed = window.SUB2_CONNECT;
  let managed = Boolean(embed?.embedded);
  if (!managed && (query.get('view') === 'classic' || [...query.keys()].some(key => key.endsWith('-test')))) {
    document.documentElement.dataset.creativeView = 'classic';
    root.hidden = true;
    return;
  }
  const isDemo = !managed && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && query.get('preview') === '1';
  const demo = isDemo ? await import('./creative-demo.js?v=20261207-4') : null;
  const selector = name => root.querySelector(name);
  const input = selector('#creative-input');
  const topTitle = selector('.creative-top-title');
  const select = selector('#creative-model');
  const modelButton = selector('.creative-model-trigger');
  const modelPicker = selector('.creative-model-picker');
  const modelChoices = selector('.creative-model-choices');
  const compose = selector('.creative-composer');
  const submit = selector('.creative-submit');
  const timeline = selector('.creative-timeline');
  const welcome = selector('.creative-welcome');
  const scroll = selector('.creative-scroll');
  const sessions = selector('.creative-sessions');
  const attach = selector('.creative-attachments');
  const options = selector('.creative-options');
  const optionsButton = selector('.creative-parameters');
  const upload = selector('#creative-upload');
  const uploadButton = selector('.creative-attach');
  const linkStatus = selector('.creative-connection');
  const notice = selector('.creative-notice');
  const summary = selector('.creative-model-meta');
  const scrim = selector('.creative-scrim');
  const returnButton = document.getElementById('creative-return');
  const works = selector('.creative-works');
  const worksGrid = selector('.creative-works-grid');
  const worksToggle = selector('.creative-works-toggle');
  const mobile = matchMedia('(max-width: 720px)');
  let db;
  let owner;
  let epoch = 0;
  let workspace;
  let catalog = [];
  let connecting = Boolean(embed?.ready);
  let catalogLoading = true;
  let mode = defaultMode;
  let references = [];
  let reusedModel = null;
  let legacy = false;
  let submitBlocked = false;
  let resolveLegacySync = false;
  let catalogError = '';
  let worksFilter = 'all';
  let worksLimit = worksPageSize;
  let closeUpscale;
  const polling = new Set();
  const drafts = new Map();
  const rows = new Map();
  const sessionRows = new Map();
  const blobUrls = new WeakMap();
  const allBlobUrls = new Set();

  const selectedConversation = () => workspace?.conversations.find(item => item.id === workspace.active);
  const upscaleAccount = () => demo ? 'preview' : String(window.AuthGate?.getUser?.()?.id ?? '');
  const upscaleRun = demo ? demo.upscaleDemo : host.upscale;
  const autoUpscaleEnabled = () => workspace?.autoUpscale ?? Boolean(upscaleAccount() && workspace?.autoUpscaleAccounts?.includes(upscaleAccount()));
  const upscaleCostLabel = () => {
    if (demo) return '本地模拟 · 无费用';
    return '免费 · 浏览器处理';
  };
  const keyFor = item => JSON.stringify([item.keyId || '', item.model]);
  const currentOptions = () => catalog.filter(item => item.mode === mode);
  const selectedOption = () => currentOptions().find(item => keyFor(item) === select.value);
  const activeValues = () => {
    const option = selectedOption();
    const saved = workspace?.params[mode] || {};
    const values = Object.fromEntries(Object.keys(paramLabels).filter(name => option?.[name]?.length).map(name => [
      name, option[name].includes(saved[name]) ? saved[name] : option[name][0]
    ]));
    if (values.format === 'jpeg' && values.background === 'transparent') values.background = 'auto';
    return values;
  };

  function report(message = '', actions = false) {
    notice.replaceChildren(document.createTextNode(message));
    notice.hidden = !message;
    if (actions && managed && embed.userId) {
      const link = node('a', '', '管理 Key');
      link.href = embed.keysUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      notice.append(link);
      notice.append(button('刷新模型', () => loadManaged(true)));
    } else if (actions && managed) {
      notice.append(button('重新连接', () => embed.login ? embed.login() : location.reload()));
      if (embed.entry) {
        const link = node('a', '', '重新打开创作台');
        link.href = embed.entry;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        notice.append(link);
      }
    } else if (actions && !managed && !demo) {
      notice.append(button('打开设置', () => host.settings()));
    }
  }

  function save() {
    if (!db || !owner || !workspace) return Promise.resolve(false);
    const savingEpoch = epoch;
    return saveCreativeWorkspace(db, owner, workspace).then(() => true, () => {
      if (savingEpoch === epoch) report('无法保存本地会话，请检查浏览器存储空间。');
      return false;
    });
  }

  async function useOwner(next) {
    if (owner === next && workspace) return;
    if (owner !== undefined) {
      host.closePreview();
      if (legacy) showLegacy(false);
    }
    closeUpscale?.();
    closeUpscale = null;
    owner = next;
    workspace = null;
    const current = ++epoch;
    mode = defaultMode;
    references = [];
    reusedModel = null;
    input.value = '';
    drafts.clear();
    rows.clear();
    timeline.replaceChildren();
    worksGrid.replaceChildren();
    setWorks(false, false);
    submitBlocked = false;
    for (const url of allBlobUrls) URL.revokeObjectURL(url);
    allBlobUrls.clear();
    report();
    renderSessions();
    renderTimeline();
    let saved;
    try {
      if (!db) db = await openCreativeStorage();
      saved = await loadCreativeWorkspace(db, next);
    } catch {
      report('当前浏览器无法保存会话，刷新后需要重新开始。');
    }
    if (epoch !== current) return;
    workspace = saved || { conversations: [], active: null, selected: {}, params: {} };
    for (const conversation of workspace.conversations) {
      for (const turn of conversation.turns) {
        if (turn.state === 'sending') {
          turn.state = turn.mode === 'agent' ? 'failed' : 'uncertain';
          turn.message = turn.mode === 'agent' ? '上一条 Agent 请求已中断' : '上一条提交中断。请先核对用量，再决定是否重新生成。';
        }
        if (turn.state === 'upscaling') {
          turn.state = 'done';
          turn.upscaleNote = '自动超分已中断，已保留图片。';
        }
      }
    }
    save();
    renderSessions();
    renderTimeline(true);
    setMode(defaultMode, false);
    resumeJobs();
  }

  function showLegacy(show, history = false) {
    legacy = show;
    root.hidden = show;
    returnButton.hidden = !show;
    document.documentElement.dataset.creativeView = show ? 'classic' : 'creative';
    document.body.classList.toggle('creative-active', !show);
    const skip = document.querySelector('.skip-to-content');
    if (skip) skip.href = show ? '#main-content' : works.hidden ? '#creative-input' : '#creative-works-title';
    if (show) {
      closeModelPicker();
      closeParams();
    }
    if (show && history) host.history();
    if (!show && resolveLegacySync) {
      resolveLegacySync = false;
      refreshManual();
    }
  }

  function refreshManual() {
    if (connecting || managed || demo) return;
    try {
      catalog = host.options(mode);
      catalogError = '';
    } catch {
      catalog = [];
      catalogError = '当前平台配置无法读取，请打开设置检查。';
    }
    syncComposer();
  }

  async function loadManaged(refresh = false) {
    catalogLoading = true;
    syncComposer();
    try {
      await embed.ready;
      if (!embed.userId) {
        catalogError = embed.error || '请从 Sub2API 重新进入创作台。';
        return;
      }
      await useOwner('sub2:' + embed.userId);
      const entries = await embed.list({ refresh });
      catalog = entries.flatMap(key => key.models.flatMap(model => {
        const capability = modelCapabilities(model.id, key.platform, model);
        return capability ? [{
          ...capability, model: model.id, keyId: key.id,
          label: model.id + ' · ' + key.label + (key.group && key.group !== key.label ? ' / ' + key.group : '')
        }] : [];
      }));
      if (refresh) report();
      catalogError = '';
    } catch (error) {
      catalogError = error.message || '暂时无法读取模型目录';
      catalog = [];
    } finally {
      catalogLoading = false;
      syncComposer();
    }
  }

  function sessionTask(conversation) {
    return conversation.turns.findLast(turn => ['sending', 'pending', 'upscaling'].includes(turn.state))
      || conversation.turns.findLast(turn => turn.state === 'paused');
  }

  function updateSessionStatus(conversation) {
    const badge = sessionRows.get(conversation.id)?.querySelector('.creative-session-status');
    if (!badge) return;
    const task = sessionTask(conversation);
    badge.hidden = !task;
    badge.textContent = task ? sessionTaskLabels[task.state] : '';
    badge.dataset.state = task?.state || '';
  }

  function renderSessions() {
    sessions.replaceChildren();
    sessionRows.clear();
    if (!workspace?.conversations.length) {
      sessions.append(node('small', '', '暂无创作记录'));
      return;
    }
    for (const item of workspace.conversations) {
      const control = button('', () => {
        const task = sessionTask(item);
        openConversation(item.id, task);
        if (!task) {
          const sidebarButton = selector('.creative-topbar [data-creative-action="sidebar"]');
          (mobile.matches ? sidebarButton : sessionRows.get(item.id))?.focus();
        }
      });
      const symbol = node('i');
      symbol.dataset.lucide = 'message-square';
      control.append(symbol, node('span', 'creative-session-title', item.title), node('span', 'creative-session-status'));
      if (item.id === workspace.active) control.setAttribute('aria-current', 'true');
      sessions.append(control);
      sessionRows.set(item.id, control);
      updateSessionStatus(item);
    }
    window.lucide?.createIcons?.();
  }

  function openConversation(id, task) {
    if (!workspace) return;
    setWorks(false, false);
    drafts.set(workspace.active, { draft: input.value, references: references.slice(), mode, reusedModel });
    workspace.active = id;
    const saved = drafts.get(id);
    input.value = saved?.draft || '';
    references = saved?.references || [];
    reusedModel = saved?.reusedModel || null;
    setMode(saved?.mode || defaultMode);
    save();
    renderSessions();
    renderTimeline(!task);
    if (mobile.matches) setSidebar(false);
    if (task) {
      const section = rows.get(task.id)?.parentElement;
      section?.focus({ preventScroll: true });
      section?.scrollIntoView({ block: 'center' });
    }
  }

  function startFresh() {
    if (!workspace) return;
    const wasEmpty = !workspace.active;
    openConversation(null);
    drafts.delete(null);
    input.value = '';
    references = [];
    reusedModel = null;
    setMode(defaultMode);
    if (!wasEmpty) input.focus();
  }

  function renderTimeline(follow = false) {
    const conversation = selectedConversation();
    topTitle.textContent = conversation?.title || '创作工作台';
    welcome.hidden = Boolean(conversation?.turns.length);
    timeline.hidden = welcome.hidden === false;
    timeline.replaceChildren();
    rows.clear();
    for (const turn of conversation?.turns || []) timeline.append(renderTurn(turn));
    if (follow) requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; });
  }

  function renderTurn(turn) {
    const section = node('article', 'creative-turn');
    section.tabIndex = -1;
    const question = node('div', 'creative-request');
    question.append(node('header', '', modes[turn.mode] || '创作'), node('p', '', turn.prompt));
    section.append(question);
    const response = node('div', 'creative-response');
    section.append(response);
    rows.set(turn.id, response);
    updateTurnView(turn);
    return section;
  }

  function resultSource(item) {
    if (!item.blob) return safeMedia(item.src, item.kind);
    let url = blobUrls.get(item.blob);
    if (!url) {
      url = URL.createObjectURL(item.blob);
      blobUrls.set(item.blob, url);
      allBlobUrls.add(url);
    }
    return url;
  }

  function setWorks(open, focus = true) {
    if (open && !workspace) return;
    root.classList.toggle('is-showing-works', open);
    works.hidden = !open;
    worksToggle.setAttribute('aria-expanded', String(open));
    const skip = document.querySelector('.skip-to-content');
    if (skip && !legacy) skip.href = open ? '#creative-works-title' : '#creative-input';
    if (open) {
      if (mobile.matches) setSidebar(false);
      closeParams();
      closeModelPicker();
      worksFilter = 'all';
      worksLimit = worksPageSize;
      works.scrollTop = 0;
      renderWorks();
      if (focus) selector('#creative-works-title').focus();
    } else if (focus) worksToggle.focus();
  }

  function renderWorks() {
    if (works.hidden || !workspace) return;
    const active = workspace.active;
    const currentOnly = worksFilter === 'current';
    const saved = (workspace.upscaled || []).filter(work => !currentOnly || active && work.conversationId === active).map(work => ({
      item: { kind: 'image', ...work },
      title: work.title,
      createdAt: work.createdAt,
      conversation: workspace.conversations.find(conversation => conversation.id === work.conversationId),
      turnId: work.turnId
    }));
    const generated = workspace.conversations.filter(conversation => !currentOnly || conversation.id === active).flatMap(conversation =>
      conversation.turns.slice().reverse().flatMap(turn => (turn.items || []).filter(item => item.kind === 'image').map(item => ({
        item, title: turn.prompt, createdAt: turn.createdAt || 0, conversation, turnId: turn.id
      })))
    );
    const images = [...saved, ...generated].sort((a, b) => b.createdAt - a.createdAt);
    const cards = images.slice(0, worksLimit).map(({ item, title, conversation, turnId }) => {
      const card = node('article', 'creative-work');
      const source = resultSource(item);
      card.append(node('p', 'creative-work-title', title || '创作图片'));
      if (!source) {
        card.prepend(node('p', 'creative-media-error', '图片地址已不可用'));
        return card;
      }
      const error = node('p', 'creative-media-error', '图片暂时无法加载');
      error.hidden = true;
      const preview = imagePreview(source, title || '创作图片', error);
      const actions = node('div', 'creative-result-actions');
      const turn = conversation?.turns.find(entry => entry.id === turnId);
      actions.append(
        button('下载', () => downloadResult(source, item, actions)),
        button('超分', () => openUpscale(source, conversation, turn))
      );
      if (!demo && window.AuthGate) actions.append(button('上传云端', event => uploadToCloud(source, title, event.currentTarget, actions)));
      const original = safeMedia(item.originalSrc);
      if (original) actions.append(button('原图', () => host.preview(original)));
      if (turn) actions.append(button('回到会话', () => openConversation(conversation.id, turn)));
      card.prepend(preview);
      card.append(error, actions);
      return card;
    });
    worksGrid.replaceChildren(...cards);
    selector('.creative-works-count').textContent = images.length ? `${images.length} 张` : '';
    selector('.creative-works-empty').hidden = Boolean(images.length);
    selector('.creative-works-empty').textContent = currentOnly ? '当前会话暂无图片' : '生成或保存的图片会显示在这里';
    selector('.creative-works-more').hidden = worksLimit >= images.length;
    selector('[data-creative-action="works-all"]').setAttribute('aria-pressed', String(!currentOnly));
    selector('[data-creative-action="works-current"]').setAttribute('aria-pressed', String(currentOnly));
  }

  async function openUpscale(source, conversation, turn) {
    const openingEpoch = epoch;
    if (!workspace || openingEpoch !== epoch) return;
    const account = upscaleAccount();
    const isCurrent = () => epoch === openingEpoch && account === upscaleAccount();
    closeUpscale?.();
    closeUpscale = host.upscaleDialog({
      source, run: upscaleRun, costLabel: upscaleCostLabel(), isCurrent,
      async saveWork(image) {
        if (!isCurrent()) throw new Error('账号已切换，请重新打开超分工具');
        const work = {
          id: crypto.randomUUID(), ...image, createdAt: Date.now(), title: turn?.prompt || 'AI 超分',
          conversationId: conversation?.id, turnId: turn?.id
        };
        const collection = workspace.upscaled ||= [];
        collection.unshift(work);
        if (!await save()) {
          const index = collection.indexOf(work);
          if (index >= 0) collection.splice(index, 1);
          throw new Error('无法保存作品，请检查浏览器存储空间');
        }
        if (isCurrent()) renderWorks();
      }
    });
  }

  async function uploadToCloud(source, prompt, control, actions) {
    if (!await window.AuthGate?.requireAuth?.('云端图库')) return;
    const uploadEpoch = epoch;
    const user = window.AuthGate.getUser()?.id;
    const status = node('p', 'creative-media-error');
    status.setAttribute('role', 'status');
    actions.querySelector('[role="status"]')?.remove();
    actions.append(status);
    control.disabled = true;
    try {
      const blob = await host.readImage(source);
      if (uploadEpoch !== epoch || user !== window.AuthGate.getUser()?.id) return;
      const data = await asDataUrl(blob);
      if (uploadEpoch !== epoch || user !== window.AuthGate.getUser()?.id) return;
      const extension = blob.type === 'image/jpeg' ? 'jpg' : blob.type.split('/')[1] || 'png';
      const result = await window.CloudGallery.uploadImage(data, 'studio.' + extension, prompt);
      if (!result?.success) throw new Error(result?.error || '上传失败');
      control.textContent = '已上传';
      status.textContent = '已保存到云端图库';
    } catch (error) {
      status.textContent = error.message || '上传失败，请重试';
      control.disabled = false;
    }
  }

  function useResult(item, newMode) {
    const src = resultSource(item);
    if (!src) return report('这张图片已经无法读取。');
    setMode(newMode, false);
    references = [{ name: '会话结果', src }];
    renderReferences();
    if (!input.value.trim()) input.placeholder = newMode === 'video' ? '描述希望图片怎样动起来…' : '描述希望对这张图做哪些修改…';
    input.focus();
  }

  function reuseTurn(turn) {
    if (submitBlocked && !managed && !demo) {
      return report('请等当前请求结束后再复用设置。');
    }
    reusedModel = turn.model ? { mode: turn.mode, key: keyFor(turn), platformId: turn.platformId } : null;
    if (turn.params) workspace.params[turn.mode] = { ...workspace.params[turn.mode], ...turn.params };
    input.value = turn.prompt;
    references = turn.references?.slice() || [];
    setMode(turn.mode);
    if (managed && reusedModel) void loadManaged(true);
    input.focus();
    save();
  }

  function imagePreview(source, alt, error) {
    const preview = button('', () => host.preview(source), 'creative-result-preview');
    preview.setAttribute('aria-label', '查看大图');
    const media = node('img');
    media.alt = alt;
    media.loading = 'lazy';
    media.decoding = 'async';
    media.addEventListener('error', () => { error.hidden = false; });
    media.addEventListener('load', () => { error.hidden = true; });
    media.src = source;
    preview.append(media);
    return preview;
  }

  async function downloadResult(source, item, actions) {
    let url = source;
    let mime = item.blob?.type || source.match(/^data:([^;,]+)/)?.[1] || '';
    try {
      if (!source.startsWith('blob:') && !source.startsWith('data:')) {
        const response = await fetch(source, { credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        mime = blob.type;
        url = URL.createObjectURL(blob);
      }
      const anchor = node('a');
      anchor.href = url;
      if (!mime || mime === 'application/octet-stream') mime = new URL(source).pathname.split('.').pop() || '';
      anchor.download = item.kind === 'video' ? 'studio-video.' + (/webm/i.test(mime) ? 'webm' : 'mp4') : 'studio-image.' + (/jpeg|jpg/i.test(mime) ? 'jpg' : /webp/i.test(mime) ? 'webp' : 'png');
      anchor.click();
    } catch {
      if (!actions.querySelector('a')) {
        const original = node('a', '', '打开原始结果');
        original.href = source;
        original.target = '_blank';
        original.rel = 'noopener noreferrer';
        actions.append(original);
      }
    } finally {
      if (url !== source) setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  function drawResult(item, turn) {
    const card = node('div', 'creative-result');
    const source = resultSource(item);
    if (!source) return node('p', '', '结果地址不受支持');
    const playbackError = node('p', 'creative-media-error', '媒体暂时无法加载。');
    playbackError.hidden = true;
    let media;
    if (item.kind === 'video') {
      media = node('video');
      media.controls = true;
      media.playsInline = true;
      media.preload = 'metadata';
      const poster = safeMedia(item.poster);
      if (poster) media.poster = poster;
      media.addEventListener('error', () => { playbackError.hidden = false; });
      media.addEventListener('loadedmetadata', () => { playbackError.hidden = true; });
      media.src = source;
      card.append(media);
    } else {
      const preview = imagePreview(source, turn.prompt, playbackError);
      media = preview.firstElementChild;
      card.append(preview);
    }
    playbackError.append(button('重新加载', () => {
      playbackError.hidden = true;
      if (item.kind === 'video') media.load();
      else media.src = source;
    }));
    const actions = node('div', 'creative-result-actions');
    if (item.kind === 'image') {
      actions.append(
        button('继续修改', () => useResult(item, 'image')),
        button('转视频', () => useResult(item, 'video'))
      );
    }
    actions.append(button('下载', () => downloadResult(source, item, actions)));
    const menu = node('details', 'creative-result-menu');
    const trigger = node('summary', '', '更多');
    trigger.setAttribute('aria-label', '更多结果操作');
    const menuItems = node('div', 'creative-result-menu-items');
    const menuAction = (label, action) => button(label, event => {
      menu.open = false;
      trigger.focus({ preventScroll: true });
      action(event);
    });
    menuItems.append(menuAction('复用这次设置', () => reuseTurn(turn)));
    if (item.kind === 'image') {
      menuItems.append(menuAction('AI 超分', () => openUpscale(source, selectedConversation(), turn)));
      if (!demo && window.AuthGate) menuItems.append(menuAction('上传云端', event => uploadToCloud(source, turn.prompt, event.currentTarget, actions)));
      menuItems.append(menuAction('送入画布', () => host.canvas([{ src: source, url: source, name: '创作结果' }])));
      const original = safeMedia(item.originalSrc);
      if (original) {
        card.append(node('p', 'creative-upscale-note', item.method === 'ai' ? '已自动超分' : '已高速放大'));
        menuItems.append(menuAction('查看原图', () => host.preview(original)));
      }
    }
    menu.append(trigger, menuItems);
    actions.append(menu);
    card.append(playbackError, actions);
    return card;
  }

  function updateTurnView(turn) {
    const container = rows.get(turn.id);
    if (!container) return;
    container.replaceChildren();
    if (turn.reply) container.append(node('p', 'creative-agent-reply', turn.reply));
    const items = turn.items || [];
    if (items.length > 1 && items.every(item => item.kind === 'image')) {
      const grid = node('div', 'creative-result-grid');
      grid.append(...items.map(item => drawResult(item, turn)));
      container.append(grid);
    } else {
      for (const item of items) container.append(drawResult(item, turn));
    }
    if (turn.upscaleNote) container.append(node('p', 'creative-upscale-note', turn.upscaleNote));
    if (turn.proposal && !turn.applied) {
      const card = node('div', 'creative-result creative-proposal');
      const edit = node('textarea');
      edit.value = turn.proposal.prompt;
      edit.setAttribute('aria-label', '编辑 Agent 方案');
      const actions = node('div', 'creative-result-actions');
      actions.append(button('确认' + (turn.proposal.mode === 'video' ? '生成视频' : '生图'), () => {
        if (!edit.value.trim()) return report('请先填写方案提示词。');
        setMode(turn.proposal.mode, false);
        input.value = edit.value;
        references = turn.references.slice();
        renderReferences();
        submitTurn(turn);
      }, 'creative-confirm'));
      card.append(node('strong', '', modes[turn.proposal.mode] + '方案'), edit, actions);
      container.append(card);
    }
    if (!['sending', 'pending', 'paused', 'uncertain', 'failed'].includes(turn.state)) return;
    const task = node('div', 'creative-task');
    const messages = { sending: turn.mode === 'agent' ? 'Agent 正在回复…' : '正在提交生成任务…', pending: '正在生成视频…', paused: '暂时无法查询进度', uncertain: '暂时无法确认提交结果', failed: '生成失败' };
    task.append(node('p', '', turn.message || messages[turn.state]));
    if (turn.state === 'pending') {
      const progress = node('progress');
      progress.max = 100;
      progress.setAttribute('aria-label', '视频生成进度');
      if (turn.progress != null) progress.value = turn.progress;
      task.append(progress);
    }
    if (['failed', 'uncertain', 'paused'].includes(turn.state)) task.dataset.error = '';
    if (turn.state === 'paused' && turn.jobId) task.append(button('继续查询', async () => {
      const conversation = selectedConversation();
      const lookupEpoch = epoch;
      if (managed) await loadManaged(true);
      if (conversation && lookupEpoch === epoch) void pollTurn(turn, conversation, lookupEpoch);
    }));
    if (turn.state === 'failed') task.append(button('编辑后重试', () => reuseTurn(turn)));
    container.append(task);
    if (followPending() && ['sending', 'pending'].includes(turn.state)) scroll.scrollTop = scroll.scrollHeight;
  }

  function followPending() {
    return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 150;
  }

  function renderReferences() {
    attach.replaceChildren();
    attach.hidden = !references.length;
    references.forEach((item, index) => {
      const tile = node('div', 'creative-attachment');
      const preview = node('img');
      preview.src = safeMedia(item.src);
      preview.alt = item.name;
      const remove = button('×', () => {
        references.splice(index, 1);
        renderReferences();
      });
      remove.setAttribute('aria-label', '移除参考图 ' + item.name);
      tile.append(preview, remove);
      attach.append(tile);
    });
    const limit = selectedOption()?.references ?? (mode === 'agent' ? 0 : 4);
    uploadButton.disabled = !limit || references.length >= limit;
    uploadButton.title = limit ? '添加参考图（最多 ' + limit + ' 张）' : '当前模式不发送参考图，切换到生图或视频后仍可使用';
  }

  async function addFiles(files) {
    const limit = selectedOption()?.references ?? (mode === 'agent' ? 0 : 4);
    const capturedEpoch = epoch;
    const capturedConversation = workspace?.active;
    const available = files.slice(0, Math.max(0, limit - references.length));
    try {
      const accepted = await Promise.all(available.filter(file => mediaTypes.test(file.type) && file.size <= referenceSizeLimit)
        .map(async file => ({ name: file.name || '参考图', src: await asDataUrl(file) })));
      if (capturedEpoch !== epoch || workspace?.active !== capturedConversation) return;
      references.push(...accepted.slice(0, Math.max(0, limit - references.length)));
      renderReferences();
      if (accepted.length !== files.length) report('参考图须为 PNG、JPEG、WebP、AVIF 或 GIF，单张最大 20 MB，数量以当前模型为准。');
      else report();
    } catch {
      report('未能读取参考图片。');
    }
  }

  function renderParams(focus) {
    const option = selectedOption();
    const values = activeValues();
    const wasExpanded = options.querySelector('details')?.open;
    const scrollTop = options.scrollTop;
    const header = node('div', 'creative-options-heading');
    header.append(node('strong', '', '生成参数'), button('完成', () => {
      closeParams();
      optionsButton.focus();
    }));
    options.replaceChildren(header);
    const advanced = node('details', 'creative-advanced');
    const advancedControls = node('div', 'creative-advanced-controls');
    advanced.open = Boolean(wasExpanded);
    advanced.append(node('summary', '', '更多参数'), advancedControls);
    for (const [name, value] of Object.entries(values)) {
      const group = node('fieldset');
      group.append(node('legend', '', paramLabels[name]));
      const choices = node('div', 'creative-param-choices is-' + name);
      for (const choice of option[name]) {
        const control = button(displayParam(name, choice), () => {
          const next = { ...workspace.params[mode], ...values, [name]: choice };
          if (next.format === 'jpeg' && next.background === 'transparent') {
            if (name === 'background') next.format = 'png';
            else next.background = 'auto';
          }
          workspace.params[mode] = next;
          save();
          renderParams([name, choice]);
        });
        if (name === 'aspect') {
          const shape = node('span', 'creative-ratio-shape');
          shape.setAttribute('aria-hidden', 'true');
          const [width, height] = choice.split(':').map(Number);
          if (width && height) {
            shape.style.setProperty('--ratio-w', (20 * width / Math.max(width, height)) + 'px');
            shape.style.setProperty('--ratio-h', (20 * height / Math.max(width, height)) + 'px');
          } else shape.classList.add('is-auto');
          control.prepend(shape);
        }
        control.dataset.param = name;
        control.dataset.value = choice;
        control.setAttribute('aria-pressed', String(choice === value));
        choices.append(control);
      }
      group.append(choices);
      if (name === 'resolution' && option.customImageSize && values.resolution !== '1K') {
        const hint = values.aspect === 'auto'
          ? '自动比例优先沿用参考图，未添加参考图时使用 1:1。'
          : '输出尺寸按比例计算，并遵循模型的像素上限。';
        group.append(node('p', 'creative-param-hint', hint));
      }
      if (name === 'resolution' && mode === 'image') {
        const row = node('div', 'creative-auto-upscale');
        const label = node('label', '', '自动超分');
        const toggle = node('input');
        toggle.type = 'checkbox';
        toggle.id = 'creative-auto-upscale';
        toggle.checked = autoUpscaleEnabled();
        toggle.setAttribute('aria-describedby', 'creative-upscale-cost');
        const cost = node('small', '', upscaleCostLabel());
        cost.id = 'creative-upscale-cost';
        toggle.addEventListener('change', () => {
          if (!workspace) return;
          workspace.autoUpscale = toggle.checked;
          void save();
        });
        label.prepend(toggle);
        row.append(label, cost);
        group.append(row);
      }
      if (name === 'background' && values.format === 'jpeg') {
        group.append(node('p', 'creative-param-hint', '选择透明背景时，输出格式会切换为 PNG。'));
      }
      (advancedParams.has(name) ? advancedControls : options).append(group);
    }
    if (advancedControls.childElementCount) options.append(advanced);
    options.scrollTop = scrollTop;
    if (focus) [...options.querySelectorAll('button')].find(control => control.dataset.param === focus[0] && control.dataset.value === focus[1])?.focus({ preventScroll: true });
    optionsButton.hidden = !Object.keys(values).length;
    if (optionsButton.hidden) closeParams();
    summary.textContent = Object.entries(values).filter(([name]) => !advancedParams.has(name))
      .map(([name, value]) => name === 'count' ? value + ' 张' : displayParam(name, value)).join(' · ') || '参数';
  }

  function closeParams() {
    options.hidden = true;
    optionsButton.setAttribute('aria-expanded', 'false');
  }

  function closeModelPicker() {
    modelPicker.hidden = true;
    modelButton.setAttribute('aria-expanded', 'false');
  }

  function fitParams() {
    if (!options.hidden || !modelPicker.hidden) {
      compose.style.setProperty('--creative-options-space', Math.max(0, scroll.clientHeight - 8) + 'px');
    }
  }
  new ResizeObserver(fitParams).observe(scroll);

  function syncComposer() {
    const choices = currentOptions();
    select.replaceChildren();
    const reused = reusedModel?.mode === mode ? reusedModel : null;
    const preferred = reused?.key ?? workspace?.selected[mode];
    const matched = choices.find(choice => keyFor(choice) === preferred && (!reused?.platformId || choice.platformId === reused.platformId));
    // Multiple credentials require a choice. A single credential can use its first compatible model.
    const differentKeys = new Set(choices.map(choice => choice.keyId)).size;
    const staleManagedSelection = managed && Boolean(preferred) && !matched;
    const initial = matched || (!reused && !staleManagedSelection && differentKeys <= 1 ? choices[0] : null);
    if (!initial) {
      const label = connecting ? '正在连接…' : catalogLoading ? '正在读取模型…' : choices.length ? (reused ? '重新选择模型和 Key' : '选择模型和 Key') : '暂无可用模型';
      const blank = new Option(label, '');
      blank.disabled = Boolean(choices.length);
      select.append(blank);
    }
    for (const choice of choices) select.add(new Option(choice.label, keyFor(choice)));
    select.value = initial ? keyFor(initial) : '';
    select.disabled = catalogLoading || !choices.length;
    modelButton.disabled = select.disabled;
    const currentLabel = select.selectedOptions[0]?.textContent || '选择模型';
    modelButton.querySelector('.creative-model-name').textContent = initial?.model || currentLabel;
    modelButton.title = currentLabel;
    modelButton.setAttribute('aria-label', '模型和密钥，' + currentLabel);
    if (modelButton.disabled) closeModelPicker();
    if (!modelPicker.hidden) renderModelChoices();
    submit.disabled = submitBlocked || connecting || catalogLoading || !workspace || !initial;
    root.setAttribute('aria-busy', String(connecting || catalogLoading));
    linkStatus.textContent = connecting ? '正在连接…' : demo ? '本地模拟 · 无费用' : managed ? (embed.userId ? 'Sub2API' : '连接 Sub2API') : '手动配置';
    if (catalogError) report(catalogError, true);
    else if (!catalogLoading && (reused || staleManagedSelection && choices.length) && !initial) {
      report(managed ? '原模型或 Key 已不可用，请重新选择。' : '原模型或连接已不可用，请重新选择。', !choices.length);
    }
    else if (!catalogLoading && !choices.length && (managed || !host.configured(mode))) {
      report(managed ? '当前账号没有支持' + modes[mode] + '的可用 Key 或模型。' : '请先配置当前模式的 API Key 和模型。', true);
    }
    renderParams();
    renderReferences();
  }

  function setMode(next, clearNotice = true) {
    if (!(next in modes) || submitBlocked && !managed && !demo) return;
    mode = next;
    if (clearNotice) report();
    closeParams();
    closeModelPicker();
    input.placeholder = modePrompt[mode];
    for (const control of root.querySelectorAll('[data-creative-mode]')) control.setAttribute('aria-pressed', String(control.dataset.creativeMode === mode));
    if (!managed && !demo) refreshManual();
    else syncComposer();
  }

  function setSidebar(open) {
    if (mobile.matches) {
      root.classList.toggle('is-drawer-open', open);
      scrim.hidden = !open;
    } else {
      root.classList.toggle('is-collapsed', !open);
      scrim.hidden = true;
    }
    selector('.creative-topbar [data-creative-action="sidebar"]').setAttribute('aria-expanded', String(open));
  }

  async function applyAutoUpscale(turn, conversation, runEpoch, account, resolution) {
    const isCurrent = () => epoch === runEpoch && upscaleAccount() === account;
    if (!isCurrent()) return;
    turn.state = 'upscaling';
    turn.upscaleNote = '正在检查图片清晰度…';
    if (!await save()) {
      turn.state = 'done';
      turn.upscaleNote = '本地存储不可用，已保留原图并跳过自动超分。';
      return;
    }
    if (!isCurrent()) {
      turn.state = 'done';
      turn.upscaleNote = '账号已切换，已保留图片。';
      return;
    }
    updateTurnView(turn);
    updateSessionStatus(conversation);
    renderWorks();
    let failure = '';
    try {
      for (const item of turn.items) {
        if (!isCurrent()) break;
        if (item.kind !== 'image') continue;
        try {
          const original = safeMedia(item.src);
          if (!original) throw new Error('图片地址已不可用');
          let dimensions = item.width && item.height ? item : await window.ImageRatio.measureImageSource(original);
          let inputData = original.startsWith('data:') ? original : '';
          if (!dimensions?.width) {
            inputData ||= await asDataUrl(await host.readImage(original));
            dimensions = await window.ImageRatio.measureImageSource(inputData);
          }
          if (!dimensions?.width) throw new Error('无法读取原图尺寸');
          const target = window.ImageUpscaler.detectUpscaleNeed({
            sourceWidth: dimensions.width, sourceHeight: dimensions.height
          }, resolution, 'auto');
          if (!target.needed || !isCurrent()) continue;
          inputData ||= await asDataUrl(await host.readImage(original));
          if (!isCurrent()) break;
          const result = await upscaleRun(inputData, { width: target.targetWidth, height: target.targetHeight }, { isCurrent });
          if (!isCurrent()) break;
          const priorSource = item.src;
          item.originalSrc = inputData;
          item.src = result.dataUrl;
          item.method = result.method;
          if (!await save()) {
            item.src = priorSource;
            delete item.originalSrc;
            delete item.method;
            failure = '本地存储不可用，部分图片已保留原图。';
            break;
          }
        } catch (error) {
          failure = `${error.message || '自动超分失败'}，已保留原图。`;
        }
      }
    } finally {
      turn.state = 'done';
      turn.upscaleNote = isCurrent() ? failure : '账号已切换，已保留图片。';
    }
  }

  async function submitTurn(proposalTurn) {
    if (!workspace || submitBlocked || catalogLoading) return;
    if (submitBlocked || catalogLoading) return;
    const option = selectedOption();
    const prompt = input.value.trim();
    if (!prompt) { report('请先输入创作提示词。'); input.focus(); return; }
    if (!option) {
      if (reusedModel?.mode !== mode) report('请先选择当前模式的模型和 Key。', true);
      modelButton.focus();
      return;
    }
    if (mode !== 'agent' && references.length > (option.references || 0)) {
      report('该模型最多支持 ' + (option.references || 0) + ' 张参考图，请先移除多余素材。');
      return;
    }
    const values = activeValues();
    const runEpoch = epoch;
    const autoUpscale = mode === 'image' && values.resolution && autoUpscaleEnabled();
    const processingAccount = upscaleAccount();
    const jobReferences = mode === 'agent' ? [] : references.slice();
    let conversation = selectedConversation();
    if (!conversation) {
      conversation = { id: crypto.randomUUID(), title: Array.from(prompt).slice(0, 34).join(''), turns: [] };
      workspace.conversations.unshift(conversation);
      workspace.active = conversation.id;
      drafts.delete(null);
    }

    workspace.selected[mode] = keyFor(option);
    reusedModel = null;
    if (proposalTurn) {
      proposalTurn.applied = true;
      updateTurnView(proposalTurn);
    }
    const turn = {
      id: crypto.randomUUID(), mode, model: option.model, keyId: option.keyId, protocol: option.protocol,
      platformId: option.platformId, params: values, prompt, references: references.slice(), state: 'sending', createdAt: Date.now()
    };
    conversation.turns.push(turn);
    input.value = '';
    references = [];
    submitBlocked = true;
    closeParams();
    closeModelPicker();
    report();
    renderSessions();
    if (timeline.hidden) renderTimeline(true);
    else {
      timeline.append(renderTurn(turn));
      scroll.scrollTop = scroll.scrollHeight;
    }
    syncComposer();
    await save();
    if (epoch !== runEpoch) return;

    const request = (path, init) => embed.request(option.keyId, path, init);
    try {
      if (option.mode === 'agent') {
        const messages = conversation.turns.slice(-8).flatMap(previous => [
          { role: 'user', content: previous.prompt },
          ...(previous.reply ? [{ role: 'assistant', content: previous.reply }] : [])
        ]);
        const reply = demo ? await demo.askDemo(prompt) : managed ? await askManagedAgent(request, option.model, messages)
          : parseAgentReply(await host.ask(option.model, agentMessages(messages)));
        Object.assign(turn, reply, { state: 'done' });
      } else {
        const result = demo ? await demo.submitDemo(option, prompt, values, jobReferences)
          : managed ? await submitManagedMedia(request, option, prompt, values, jobReferences)
            : await host.generate(option, prompt, values, jobReferences);
        Object.assign(turn, result, { state: result.jobId ? 'pending' : 'done' });
        if (result.jobId) turn.pollStartedAt = Date.now();
        if (autoUpscale && result.items?.length) await applyAutoUpscale(turn, conversation, runEpoch, processingAccount, values.resolution);
      }
    } catch (error) {
      turn.state = error.uncertain || !demo && !managed && option.mode === 'video' && !error.status ? 'uncertain' : 'failed';
      turn.message = error.message || '请求失败';
      if ((error.status === 401 || error.status === 403) && managed && runEpoch === epoch) void loadManaged(true);
    } finally {
      if (runEpoch === epoch) {
        submitBlocked = false;
        await save();
        if (epoch === runEpoch) {
          updateTurnView(turn);
          updateSessionStatus(conversation);
          syncComposer();
          renderWorks();
        }
      }
    }
    if (turn.jobId && runEpoch === epoch) void pollTurn(turn, conversation, runEpoch);
  }

  async function pollTurn(turn, conversation, runEpoch) {
    if (polling.has(turn.id) || epoch !== runEpoch) return;
    polling.add(turn.id);
    turn.state = 'pending';
    turn.message = '';
    let failures = 0;
    const through = Date.now() + 10 * 60000;
    updateTurnView(turn);
    updateSessionStatus(conversation);
    save();
    try {
      while (epoch === runEpoch && turn.state === 'pending') {
        if (Date.now() >= through) {
          turn.state = 'paused';
          turn.message = '等待时间较长，任务编号已保留。';
          break;
        }
        try {
          const result = demo ? await demo.checkDemo(turn.jobId, turn.references[0])
            : await checkManagedVideo((path, init) => embed.request(turn.keyId, path, init), turn.protocol, turn.jobId);
          if (epoch !== runEpoch) return;
          failures = 0;
          if (result.items) Object.assign(turn, { items: result.items, state: 'done', message: '' });
          else if (result.failed) Object.assign(turn, { state: 'failed', message: result.failed });
          else turn.progress = result.progress;
        } catch (error) {
          if (epoch !== runEpoch) return;
          failures++;
          if (error.status === 401 || error.status === 403 || failures >= 3) {
            turn.state = 'paused';
            turn.message = '暂时无法查询，任务编号已保留。' + (error.status === 401 || error.status === 403 ? ' 请检查原 Key 的权限。' : '');
          }
        }
        if (turn.state === 'pending') {
          updateTurnView(turn);
          save();
          await wait(demo ? 950 : Math.min(12000, 3500 * (failures + 1)));
        }
      }
    } finally {
      polling.delete(turn.id);
      if (epoch === runEpoch) {
        updateTurnView(turn);
        updateSessionStatus(conversation);
        save();
      }
    }
  }

  function resumeJobs() {
    if (!demo && !embed?.userId) return;
    for (const conversation of workspace?.conversations || []) {
      for (const turn of conversation.turns) if (turn.jobId && turn.state === 'pending') void pollTurn(turn, conversation, epoch);
    }
  }

  function renderModelChoices() {
    const focusedKey = modelChoices.contains(document.activeElement) ? document.activeElement.dataset.modelChoice : null;
    modelChoices.replaceChildren(...currentOptions().map(choice => {
      const value = keyFor(choice);
      const selected = value === select.value;
      const control = button('', () => {
        select.value = value;
        closeModelPicker();
        select.dispatchEvent(new Event('change', { bubbles: true }));
        modelButton.focus();
      }, 'creative-model-choice');
      control.dataset.modelChoice = value;
      control.setAttribute('aria-pressed', String(selected));
      const description = node('span');
      description.append(node('strong', '', choice.model));
      if (choice.label !== choice.model) {
        const detail = choice.label.startsWith(choice.model + ' · ') ? choice.label.slice(choice.model.length + 3) : choice.label;
        description.append(node('small', '', detail));
      }
      const check = node('span', 'creative-model-choice-check', selected ? '✓' : '');
      check.setAttribute('aria-hidden', 'true');
      control.append(description, check);
      return control;
    }));
    if (focusedKey) {
      const focused = [...modelChoices.children].find(control => control.dataset.modelChoice === focusedKey);
      (focused || modelChoices.firstElementChild)?.focus();
    }
  }

  modelButton.addEventListener('click', () => {
    if (!modelPicker.hidden) return closeModelPicker();
    closeParams();
    renderModelChoices();
    modelPicker.hidden = false;
    modelButton.setAttribute('aria-expanded', 'true');
    fitParams();
    (modelChoices.querySelector('[aria-pressed="true"]') || modelChoices.firstElementChild)?.focus();
  });
  modelPicker.addEventListener('keydown', event => {
    const controls = [...modelChoices.children];
    const focusedIndex = controls.indexOf(document.activeElement);
    if (focusedIndex < 0) return;
    const nextIndex = {
      ArrowDown: Math.min(focusedIndex + 1, controls.length - 1),
      ArrowUp: Math.max(focusedIndex - 1, 0),
      Home: 0, End: controls.length - 1
    }[event.key];
    if (nextIndex === undefined) return;
    event.preventDefault();
    controls[nextIndex].focus();
  });

  for (const control of root.querySelectorAll('[data-creative-mode]')) control.addEventListener('click', () => setMode(control.dataset.creativeMode));
  for (const control of root.querySelectorAll('[data-creative-example]')) control.addEventListener('click', () => {
    setMode(control.dataset.creativeExample);
    input.value = control.dataset.prompt;
    input.focus();
  });
  root.addEventListener('click', event => {
    const control = event.target.closest('[data-creative-action]');
    if (!control) return;
    const action = control.dataset.creativeAction;
    if (action === 'sidebar') return setSidebar(mobile.matches ? !root.classList.contains('is-drawer-open') : root.classList.contains('is-collapsed'));
    if (action === 'works') return setWorks(works.hidden);
    if (action === 'back-to-chat') return setWorks(false);
    if (action === 'works-all' || action === 'works-current') {
      worksFilter = action === 'works-current' ? 'current' : 'all';
      worksLimit = worksPageSize;
      works.scrollTop = 0;
      return renderWorks();
    }
    if (action === 'works-more') {
      worksLimit += worksPageSize;
      return renderWorks();
    }
    if (action === 'new') return startFresh();
    if (action === 'settings') return submitBlocked && !managed && !demo ? report('请等当前请求结束后再修改连接配置。') : host.settings();
    if (action === 'gallery') return host.settings('cloud');
    if (action === 'prompts') return host.prompts();
    if (action === 'canvas') return host.canvas();
    if (action === 'upscale') {
      if (mobile.matches) setSidebar(false);
      return openUpscale();
    }
    if (action === 'classic') {
      if (managed) {
        window.open('?view=classic', '_blank', 'noopener,noreferrer');
        return;
      }
      if (mobile.matches) setSidebar(false);
      resolveLegacySync = true;
      setWorks(false, false);
      showLegacy(true);
      host.classic();
      return;
    }
    if (action === 'history') {
      if (managed) return report('旧历史属于生图站账号，请在生图站独立入口查看。');
      resolveLegacySync = true;
      return showLegacy(true, true);
    }
    if (action === 'attach') return upload.click();
    if (action === 'parameters') {
      if (!options.hidden) return closeParams();
      closeModelPicker();
      options.hidden = false;
      fitParams();
      options.scrollTop = 0;
      optionsButton.setAttribute('aria-expanded', 'true');
      options.querySelector('[aria-pressed="true"]')?.focus();
    }
  });
  upload.addEventListener('change', () => {
    void addFiles([...upload.files]);
    upload.value = '';
  });
  compose.addEventListener('dragover', event => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
  compose.addEventListener('drop', event => {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    void addFiles([...event.dataTransfer.files]);
  });
  input.addEventListener('paste', event => {
    const files = [...event.clipboardData.files];
    if (!files.length) return;
    event.preventDefault();
    void addFiles(files);
  });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    compose.requestSubmit();
  });
  compose.addEventListener('submit', event => {
    event.preventDefault();
    void submitTurn();
  });
  select.addEventListener('change', () => {
    if (!workspace) return;
    workspace.selected[mode] = select.value;
    if (reusedModel?.mode === mode) reusedModel = null;
    save();
    report();
    syncComposer();
  });
  document.addEventListener('click', event => {
    const path = event.composedPath();
    if (!options.hidden && !path.includes(options) && !path.includes(optionsButton)) closeParams();
    if (!modelPicker.hidden && !path.includes(modelPicker) && !path.includes(modelButton)) closeModelPicker();
    for (const menu of root.querySelectorAll('.creative-result-menu[open]')) {
      if (!path.includes(menu)) menu.open = false;
    }
  });
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!options.hidden) {
      closeParams();
      optionsButton.focus();
    } else if (!modelPicker.hidden) {
      closeModelPicker();
      modelButton.focus();
    } else if (event.target.closest('.creative-result-menu[open]')) {
      const menu = event.target.closest('.creative-result-menu[open]');
      menu.open = false;
      menu.querySelector('summary').focus();
    } else if (mobile.matches && root.classList.contains('is-drawer-open')) {
      setSidebar(false);
      selector('.creative-topbar [data-creative-action="sidebar"]').focus();
    }
  });
  mobile.addEventListener('change', () => setSidebar(!mobile.matches));
  returnButton.addEventListener('click', () => {
    showLegacy(false);
    (works.hidden ? input : worksToggle).focus({ preventScroll: true });
  });
  selector('.creative-works-history').hidden = managed;
  let billingAccount = upscaleAccount();
  document.addEventListener('auth:state-changed', () => {
    const account = upscaleAccount();
    if (account !== billingAccount) {
      closeUpscale?.();
      closeUpscale = null;
      billingAccount = account;
    }
    if (managed && workspace) renderParams();
  });
  window.CreativeWorkspace = {
    get active() { return !legacy; },
    setPrompt(content, settings = {}) {
      input.value = settings.mode === 'append' && input.value.trim() ? input.value.trim() + '\n\n' + content : content;
      if (settings.focus !== false) input.focus();
      return true;
    },
    async addReferences(sources) {
      const limit = selectedOption()?.references ?? 0;
      let added = 0;
      const warnings = [];
      for (const item of sources || []) {
        const src = safeMedia(item.url || item.dataUrl);
        if (!src || references.length >= limit) {
          warnings.push({ name: item.name, reason: '当前模式无法添加更多参考图' });
          continue;
        }
        references.push({ src, name: item.name || '参考图' });
        added++;
      }
      renderReferences();
      return { added, skipped: warnings.length, warnings };
    },
    refreshManual
  };

  showLegacy(false);
  setSidebar(!mobile.matches);
  syncComposer();
  try {
    await embed?.ready;
  } catch (error) {
    if (embed) embed.error = error.message || '暂时无法连接 Sub2API';
  }
  connecting = false;
  managed = Boolean(embed?.embedded);
  selector('.creative-works-history').hidden = managed;
  if (demo) {
    catalog = demo.demoOptions();
    await useOwner('local-preview');
    catalogLoading = false;
    syncComposer();
  } else if (managed) {
    await loadManaged();
  } else {
    const localOwner = () => 'standalone:' + (window.AuthGate?.getUser()?.id || 'guest');
    document.addEventListener('auth:state-changed', () => { void useOwner(localOwner()); });
    await useOwner(localOwner());
    catalogLoading = false;
    refreshManual();
  }
}
