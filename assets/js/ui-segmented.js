/*
 * 把「图片比例 / 清晰度」等下拉框增强为点选按钮组。
 * 原 <select> 仍是唯一数据源（app.js 读写它的 value、重建 options），
 * 这里只负责：渲染按钮 → 点击时写回 select 并派发 change；
 * select 的 value 被代码改写或 options 重建时，按钮自动刷新。
 */
(function () {
  'use strict';

  // 选项太多（比如视频平台的分辨率列表）时保留下拉框，避免按钮铺满整块
  var MAX_SEGMENTS = 12;
  var valueDescriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  var indexDescriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');

  function optionLabel(option) {
    var text = (option.textContent || option.value || '').trim();
    var bracket = text.match(/\[(.+?)\]/);
    return bracket ? bracket[1] : text;
  }

  function ratioShape(value) {
    var match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(value || '');
    if (!match) return null;
    var w = Number(match[1]);
    var h = Number(match[2]);
    var scale = 14 / Math.max(w, h);
    var shape = document.createElement('i');
    shape.className = 'segmented-ratio-shape';
    shape.setAttribute('aria-hidden', 'true');
    shape.style.width = Math.max(5, Math.round(w * scale)) + 'px';
    shape.style.height = Math.max(5, Math.round(h * scale)) + 'px';
    return shape;
  }

  function enhance(select, options) {
    if (!select || select.dataset.segmented) return;
    select.dataset.segmented = 'true';
    var group = document.createElement('div');
    group.className = 'segmented-control' + (options.shapes ? ' has-shapes' : '');
    group.setAttribute('role', 'radiogroup');
    var label = select.id && document.querySelector('label[for="' + select.id + '"]');
    if (label) {
      if (!label.id) label.id = select.id + '-segmented-label';
      group.setAttribute('aria-labelledby', label.id);
    }
    select.insertAdjacentElement('afterend', group);

    function render() {
      var list = Array.prototype.slice.call(select.options || []);
      var usable = list.length > 0 && list.length <= MAX_SEGMENTS;
      group.hidden = !usable;
      select.classList.toggle('is-segmented', usable);
      if (!usable) return;
      var current = valueDescriptor.get.call(select);
      group.textContent = '';
      list.forEach(function (option) {
        var button = document.createElement('button');
        var checked = option.value === current;
        button.type = 'button';
        button.className = 'segmented-option' + (checked ? ' is-active' : '');
        button.setAttribute('role', 'radio');
        button.setAttribute('aria-checked', String(checked));
        button.tabIndex = checked ? 0 : -1;
        button.dataset.value = option.value;
        button.disabled = option.disabled || select.disabled;
        if (option.title) button.title = option.title;
        var shape = options.shapes && ratioShape(option.value);
        if (shape) button.appendChild(shape);
        var text = document.createElement('span');
        text.textContent = optionLabel(option);
        button.appendChild(text);
        group.appendChild(button);
      });
    }

    function choose(value) {
      if (value === valueDescriptor.get.call(select)) return;
      valueDescriptor.set.call(select, value);
      render();
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    group.addEventListener('click', function (event) {
      var button = event.target.closest('.segmented-option');
      if (button && !button.disabled) choose(button.dataset.value);
    });

    // 方向键在按钮组内切换（radiogroup 的标准键盘行为）
    group.addEventListener('keydown', function (event) {
      var keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
      if (!(event.key in keys)) return;
      var buttons = Array.prototype.filter.call(group.querySelectorAll('.segmented-option'), function (b) { return !b.disabled; });
      var index = buttons.indexOf(document.activeElement);
      if (index < 0 || !buttons.length) return;
      event.preventDefault();
      var next = buttons[(index + keys[event.key] + buttons.length) % buttons.length];
      choose(next.dataset.value);
      var focusTarget = group.querySelector('[data-value="' + CSS.escape(next.dataset.value) + '"]');
      if (focusTarget) focusTarget.focus();
    });

    // app.js 会直接改写 select.value / selectedIndex，拦截后同步按钮
    Object.defineProperty(select, 'value', {
      configurable: true,
      get: function () { return valueDescriptor.get.call(this); },
      set: function (value) { valueDescriptor.set.call(this, value); render(); }
    });
    Object.defineProperty(select, 'selectedIndex', {
      configurable: true,
      get: function () { return indexDescriptor.get.call(this); },
      set: function (value) { indexDescriptor.set.call(this, value); render(); }
    });
    select.addEventListener('change', render);
    new MutationObserver(render).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'selected'] });
    render();
  }

  function init() {
    enhance(document.getElementById('aspect'), { shapes: true });
    enhance(document.getElementById('resolution'), { shapes: false });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
