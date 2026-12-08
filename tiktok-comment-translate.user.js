// ==UserScript==
// @name         🌐 TikTok 评论翻译
// @name:zh-CN    🌐 TikTok 评论翻译
// @name:en      TikTok Comment Translator
// @namespace    https://github.com/caimttth3-eng/DDUserScript
// @version      1.0.0
// @description  TikTok 评论区自动翻译：滚动到哪译到哪，长评论先展开再翻，译文独立成块、原文变灰，中文评论自动跳过，本地缓存复用，失败可点重试；右下角悬浮按钮切换 9 种语言或一键关闭
// @description:en  Auto-translate TikTok comments while scrolling: expands truncated comments before translating, renders the translation as a separate block, greys out the original, skips Chinese comments, reuses a local cache and lets you retry failures; a floating button switches between 9 languages or turns it off
// @author       caimttth3-eng
// @license      MIT
// @homepageURL  https://github.com/caimttth3-eng/DDUserScript
// @supportURL   https://github.com/caimttth3-eng/DDUserScript/issues
// @match        https://www.tiktok.com/*
// @match        https://*.tiktok.com/*
// @run-at       document-start
// @grant        none
// @connect      translate.googleapis.com
// @noframes
// ==/UserScript==

/*
 * 想换目标语言，改 CONFIG.COMMENT_TARGET，或在页面右下角按钮里直接选。
 * 语言代码用 Google 翻译的普通写法：zh-CN 简体 / zh-TW 繁体 / en / ja / ko ...
 */
(function () {
  'use strict';

  const CONFIG = {
    COMMENT_TARGET: 'zh-CN',
    EXPAND_COMMENTS: true, // 长评论先点「更多 / See more」展开再翻
    CONCURRENCY: 2,        // 同时进行的翻译请求数
    MIN_GAP: 300,          // 两次请求最小间隔(ms)
    DEBUG: false
  };

  const log = (...a) => { if (CONFIG.DEBUG) console.log('[TikTok译]', ...a); };

  /* ======================= 通用：翻译请求队列 ======================= */

  const CACHE_KEY = 'tkt-tr-cache-v1';
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { cache = {}; }

  let cacheTimer = null;
  function saveCache() {
    clearTimeout(cacheTimer);
    cacheTimer = setTimeout(() => {
      try {
        const keys = Object.keys(cache);
        if (keys.length > 2000) keys.slice(0, keys.length - 2000).forEach(k => delete cache[k]);
        localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
      } catch (e) { /* 忽略 */ }
    }, 600);
  }

  function hash(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    return 'c' + h;
  }

  const queue = [];
  let active = 0;
  let lastAt = 0;

  function schedule(fn) {
    return new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      pump();
    });
  }

  function pump() {
    if (active >= CONFIG.CONCURRENCY) return;
    const job = queue.shift();
    if (!job) return;
    const wait = Math.max(0, CONFIG.MIN_GAP - (Date.now() - lastAt));
    active++;
    setTimeout(async () => {
      lastAt = Date.now();
      try { job.resolve(await job.fn()); }
      catch (e) { job.reject(e); }
      finally { active--; pump(); }
    }, wait);
  }

  async function requestTranslate(text) {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=' +
      encodeURIComponent(CONFIG.COMMENT_TARGET) + '&dt=t&q=' + encodeURIComponent(text);
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const src = String(data && data[2] || '').toLowerCase();
    const out = (data && data[0] || []).map(p => (p && p[0]) || '').join('');
    return { text: out, src };
  }

  // 长评论按句子切开，避免单次请求过长
  function splitText(text, max) {
    max = max || 800;
    if (text.length <= max) return [text];
    const parts = [];
    let rest = text;
    while (rest.length > max) {
      let cut = -1;
      for (const mark of ['. ', '! ', '? ', '。', '！', '？', '\n']) {
        const i = rest.lastIndexOf(mark, max);
        if (i > cut) cut = i + (mark === '. ' || mark === '! ' || mark === '? ' ? 1 : 0);
      }
      if (cut < 200) cut = max;
      parts.push(rest.slice(0, cut + 1));
      rest = rest.slice(cut + 1);
    }
    if (rest.trim()) parts.push(rest);
    return parts;
  }

  const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;
  function looksChinese(text) {
    const visible = text.replace(/\s/g, '');
    if (!visible) return false;
    const cjk = (text.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) || []).length;
    return cjk >= visible.length * 0.3;
  }

  /* ======================= TikTok 评论 DOM ======================= */

  const TEXT_SEL = '[data-e2e="comment-level-1"]';
  // 只点评论截断用的「更多」，不点「查看 N 条回复」，也不点 TikTok 自带的 See translation
  const EXPAND_RE = /^(更多|展开|展开全文|See more|Read more|View more|Show more)$/i;
  const REPLY_RE = /回复|repl(y|ies)/i;

  const STYLE_ID = 'tkt-tr-style';
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .tkt-tr-host { color: var(--ui-text-2, #8a8a8a) !important; }
      .tkt-tr {
        display: block;
        width: 100%;
        box-sizing: border-box;
        margin: 4px 0 0;
        padding-left: 6px;
        border-left: 2px solid rgba(254,44,85,.45);
        font-family: inherit;
        font-size: 14px;
        line-height: 1.5;
        color: var(--ui-text-1, #161823);
        white-space: pre-wrap;
        word-break: break-word;
        cursor: pointer;
      }
      .tkt-tr:hover { opacity: .82; }
      .tkt-tr[data-fail="1"] { color: #e08a8a; border-left-color: rgba(224,138,138,.5); }
      .tkt-tr-badge {
        display: inline-block;
        margin-right: 5px;
        padding: 0 4px;
        border-radius: 3px;
        font-size: 11px;
        color: #fe2c55;
        border: 1px solid rgba(254,44,85,.4);
        vertical-align: 1px;
      }
      #tkt-toggle {
        position: fixed; right: 12px; bottom: 132px; z-index: 2147483000;
        padding: 6px 10px; border-radius: 16px; cursor: pointer;
        font-size: 12px; line-height: 1; font-family: inherit;
        color: #eee; background: rgba(22,24,35,.86);
        border: 1px solid rgba(255,255,255,.18);
        opacity: .74;
      }
      #tkt-toggle:hover { opacity: 1; }
      #tkt-menu {
        position: fixed; right: 12px; bottom: 166px; z-index: 2147483001;
        display: none; min-width: 146px; padding: 6px;
        border-radius: 10px;
        background: rgba(24,24,24,.97);
        border: 1px solid rgba(255,255,255,.14);
        box-shadow: 0 8px 28px rgba(0,0,0,.5);
      }
      .tkt-item {
        display: block; width: 100%; padding: 7px 10px;
        border: 0; border-radius: 6px; background: transparent;
        color: #ddd; font-size: 12px; line-height: 1.2; text-align: left;
        cursor: pointer; font-family: inherit;
      }
      .tkt-item:hover { background: rgba(255,255,255,.12); }
      .tkt-item[data-current="1"] { color: #fe2c55; }
      .tkt-sep { height: 1px; margin: 5px 4px; background: rgba(255,255,255,.14); }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      io.unobserve(entry.target);
      handle(entry.target);
    }
  }, { rootMargin: '300px 0px' });

  // 译文插在评论内容容器内部、紧跟文字节点，容器是 flex column，能占满整行
  function mountHost(textEl) {
    return textEl.closest('div[class*="DivCommentContentWrapper"]') || textEl.parentElement;
  }

  function createBox(textEl) {
    const box = document.createElement('div');
    box.className = 'tkt-tr';
    const host = mountHost(textEl);
    if (textEl.parentElement === host && textEl.nextSibling) {
      host.insertBefore(box, textEl.nextSibling);
    } else {
      host.appendChild(box);
    }
    return box;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function render(box, translated) {
    clear(box);
    const badge = document.createElement('span');
    badge.className = 'tkt-tr-badge';
    badge.textContent = '译';
    box.appendChild(badge);
    box.appendChild(document.createTextNode(translated));
  }

  function findBox(textEl) {
    return mountHost(textEl).querySelector('.tkt-tr');
  }

  function removeBoxes(textEl) {
    mountHost(textEl).querySelectorAll('.tkt-tr').forEach(b => b.remove());
  }

  function readText(el) {
    return (el.innerText || el.textContent || '').trim();
  }

  const wait = (ms) => new Promise(r => setTimeout(r, ms));

  // 「更多」按钮只在评论被截断时出现，点完会消失
  function findExpand(scope) {
    if (!scope) return null;
    const btns = scope.querySelectorAll('button, div[role="button"]');
    for (const b of btns) {
      if (!b || b.offsetParent === null) continue;
      const t = (b.innerText || b.textContent || '').trim();
      if (!t) continue;
      if (REPLY_RE.test(t)) continue;
      if (EXPAND_RE.test(t)) return b;
    }
    return null;
  }

  async function expandComment(textEl, scope) {
    const btn = findExpand(scope);
    if (!btn) return textEl;
    const before = readText(textEl);
    try { btn.click(); } catch (e) { return textEl; }
    log('展开长评论', (btn.innerText || '').trim());
    for (let i = 0; i < 6; i++) {
      await wait(120);
      const cur = scope.querySelector(TEXT_SEL);
      if (cur && (btn.offsetParent === null || !btn.isConnected || readText(cur).length > before.length)) return cur;
    }
    return scope.querySelector(TEXT_SEL) || textEl;
  }

  async function handle(textEl) {
    if (!textEl || !CONFIG.TRANSLATE_COMMENTS) return;
    if (textEl.dataset.tktDone || textEl.dataset.tktBusy) return;
    textEl.dataset.tktBusy = '1';
    try {
      let target = textEl;
      if (CONFIG.EXPAND_COMMENTS) {
        const scope = textEl.closest('div[class*="DivCommentItemWrapper"]') ||
          textEl.closest('div[class*="DivCommentContentWrapper"]') ||
          textEl.closest('div[class*="DivCommentObjectWrapper"]');
        if (scope) {
          try {
            const next = await expandComment(textEl, scope);
            if (next && next !== textEl) {
              textEl.dataset.tktDone = '1';
              target = next;
            }
          } catch (e) { /* 展开失败就按原文翻 */ }
        }
      }
      if (target.dataset.tktDone || !CONFIG.TRANSLATE_COMMENTS) return;

      const text = readText(target);
      target.dataset.tktKey = text;
      if (text.length < 2) { target.dataset.tktDone = '1'; return; }
      target.dataset.tktDone = '1';
      if (looksChinese(text)) return;
      translate(target, text, 0);
    } finally {
      delete textEl.dataset.tktBusy;
    }
  }

  async function translate(textEl, text, attempt) {
    if (!CONFIG.TRANSLATE_COMMENTS) return;
    if (!textEl.isConnected) return;

    const key = hash(CONFIG.COMMENT_TARGET + '|' + text);
    const box = findBox(textEl) || createBox(textEl);
    const stillCurrent = () => textEl.isConnected && readText(textEl) === text;

    if (cache[key]) {
      if (!stillCurrent()) { box.remove(); return; }
      render(box, cache[key]);
      textEl.classList.add('tkt-tr-host');
      return;
    }

    try {
      let out = '';
      let skip = false;
      for (const part of splitText(text)) {
        const r = await schedule(() => requestTranslate(part));
        if (r.src && CJK.test(CONFIG.COMMENT_TARGET) && (r.src === 'zh' || r.src.startsWith('zh-'))) { skip = true; break; }
        out += r.text;
      }
      if (!stillCurrent()) { box.remove(); return; }
      if (skip) { box.remove(); textEl.classList.remove('tkt-tr-host'); return; }
      out = out.trim();
      if (!out || out === text) { box.remove(); textEl.classList.remove('tkt-tr-host'); return; }

      cache[key] = out;
      saveCache();
      render(box, out);
      textEl.classList.add('tkt-tr-host');
      log('已翻译', out.slice(0, 20) + '…');
    } catch (e) {
      log('翻译失败', e && e.message);
      if (attempt < 1) {
        setTimeout(() => translate(textEl, text, attempt + 1), 1600);
      } else if (stillCurrent()) {
        box.dataset.fail = '1';
        box.textContent = '翻译失败（网络不可达），点击重试';
        box.onclick = () => {
          box.removeAttribute('data-fail');
          box.onclick = null;
          translate(textEl, text, 0);
        };
      }
    }
  }

  /* ======================= 扫描与重扫 ======================= */

  let scanTimer = null;
  function scan() {
    if (!CONFIG.TRANSLATE_COMMENTS) return;
    const nodes = document.querySelectorAll(TEXT_SEL);
    for (const node of nodes) {
      const cur = readText(node);
      // TikTok 评论列表会复用节点，文字一变就按新评论重新处理
      if (node.dataset.tktKey !== cur) {
        node.dataset.tktKey = cur;
        delete node.dataset.tktDone;
        delete node.dataset.tktObs;
        node.classList.remove('tkt-tr-host');
        removeBoxes(node);
      }
      if (node.dataset.tktDone) {
        const key = hash(CONFIG.COMMENT_TARGET + '|' + cur);
        if (cache[key] && !findBox(node)) {
          render(createBox(node), cache[key]);
          node.classList.add('tkt-tr-host');
        }
        continue;
      }
      if (node.dataset.tktObs) continue;
      node.dataset.tktObs = '1';
      io.observe(node);
    }
  }

  let scanTimerFn = null;
  function scheduleScan() {
    if (scanTimerFn) return;
    scanTimerFn = setTimeout(() => { scanTimerFn = null; scan(); }, 400);
  }

  /* ======================= 语言面板 ======================= */

  const LANGS = [
    { name: '简体中文', com: 'zh-CN' },
    { name: '繁體中文', com: 'zh-TW' },
    { name: 'English', com: 'en' },
    { name: '日本語', com: 'ja' },
    { name: '한국어', com: 'ko' },
    { name: 'Español', com: 'es' },
    { name: 'Français', com: 'fr' },
    { name: 'Deutsch', com: 'de' },
    { name: 'Русский', com: 'ru' }
  ];

  let langBtn = null;
  let langMenu = null;

  function currentLang() {
    for (const l of LANGS) if (l.com === CONFIG.COMMENT_TARGET) return l;
    return LANGS[0];
  }

  function paintLang() {
    if (!langBtn) return;
    langBtn.textContent = CONFIG.TRANSLATE_COMMENTS ? ('译 · ' + currentLang().name + ' ▴') : '译 · 已关闭';
  }

  function resetAllComments() {
    document.querySelectorAll('.tkt-tr').forEach(b => b.remove());
    document.querySelectorAll(TEXT_SEL).forEach(n => {
      delete n.dataset.tktDone;
      delete n.dataset.tktObs;
      delete n.dataset.tktKey;
      n.classList.remove('tkt-tr-host');
    });
    scan();
  }

  function applyLang(lang) {
    CONFIG.COMMENT_TARGET = lang.com;
    CONFIG.TRANSLATE_COMMENTS = true;
    try {
      localStorage.setItem('tkt-lang', lang.com);
      localStorage.setItem('tkt-tr-on', '1');
    } catch (e) { /* 忽略 */ }
    paintLang();
    resetAllComments();
    log('切换语言', lang.name);
  }

  function toggleComments() {
    CONFIG.TRANSLATE_COMMENTS = !CONFIG.TRANSLATE_COMMENTS;
    try { localStorage.setItem('tkt-tr-on', CONFIG.TRANSLATE_COMMENTS ? '1' : '0'); } catch (e) { /* 忽略 */ }
    paintLang();
    if (!CONFIG.TRANSLATE_COMMENTS) {
      document.querySelectorAll('.tkt-tr').forEach(b => { b.style.display = 'none'; });
      document.querySelectorAll(TEXT_SEL).forEach(n => n.classList.remove('tkt-tr-host'));
    } else {
      resetAllComments();
    }
  }

  function fillLangMenu() {
    while (langMenu.firstChild) langMenu.removeChild(langMenu.firstChild);
    for (const lang of LANGS) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'tkt-item';
      item.textContent = lang.name;
      if (CONFIG.TRANSLATE_COMMENTS && lang.com === CONFIG.COMMENT_TARGET) item.dataset.current = '1';
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        applyLang(lang);
        langMenu.style.display = 'none';
      });
      langMenu.appendChild(item);
    }
    const sep = document.createElement('div');
    sep.className = 'tkt-sep';
    langMenu.appendChild(sep);
    const off = document.createElement('button');
    off.type = 'button';
    off.className = 'tkt-item';
    off.textContent = CONFIG.TRANSLATE_COMMENTS ? '关闭评论翻译' : '开启评论翻译';
    off.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleComments();
      langMenu.style.display = 'none';
    });
    langMenu.appendChild(off);
  }

  function makeToggle() {
    if (document.getElementById('tkt-toggle') || !document.body) return;
    try {
      const saved = localStorage.getItem('tkt-lang');
      const hit = LANGS.find(l => l.com === saved);
      if (hit) CONFIG.COMMENT_TARGET = hit.com;
      if (localStorage.getItem('tkt-tr-on') === '0') CONFIG.TRANSLATE_COMMENTS = false;
    } catch (e) { /* 忽略 */ }

    langMenu = document.createElement('div');
    langMenu.id = 'tkt-menu';
    langMenu.style.display = 'none';
    langBtn = document.createElement('button');
    langBtn.id = 'tkt-toggle';
    langBtn.type = 'button';
    paintLang();

    langBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (langMenu.style.display === 'block') { langMenu.style.display = 'none'; return; }
      fillLangMenu();
      langMenu.style.display = 'block';
    });
    document.addEventListener('click', (e) => {
      if (!langMenu || langMenu.style.display !== 'block') return;
      if (e.target === langBtn || langMenu.contains(e.target)) return;
      langMenu.style.display = 'none';
    }, true);

    document.body.appendChild(langMenu);
    document.body.appendChild(langBtn);
  }

  /* ======================= 启动 ======================= */

  function boot() {
    injectStyle();
    makeToggle();
    scan();
    const mo = new MutationObserver(scheduleScan);
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    // TikTok 评论区在弹层里滚动懒加载，定时兜底扫一遍
    setInterval(scan, 1500);
  }

  // 脚本可被手动关闭
  CONFIG.TRANSLATE_COMMENTS = true;

  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot, { once: true });
})();
