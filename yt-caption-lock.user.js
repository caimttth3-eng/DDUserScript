// ==UserScript==
// @name         🔒 YouTube 字幕锁 + 评论译
// @name:zh-CN    🔒 YouTube 字幕锁 + 评论译
// @name:en      YouTube Caption Lock + Comment Translator
// @namespace    https://github.com/caimttth3-eng/DDUserScript
// @version      2.5.8
// @description  YouTube 字幕自动开并锁定在你选的语言，不会因为浏览器设置和 VPN 乱跳翻译；评论区跟着翻、原文变灰对照着看，Shorts 字幕能拖到不挡画面的位置，横屏内容点「16:9」后可用底部滑条手动放大（1–2.6×，自动避开左侧导航和右侧评论区，进出全屏后仍然对准当前这条）；刷 TikTok 时评论区同样翻译，右侧面板锁在「评论」，滑到下一条不会跳去「猜你喜欢」；右下角按钮随时换 9 种语言或关掉翻译
// @description:en  On YouTube captions auto-open in your language and stay put; comments are translated with originals greyed out; Shorts captions can be dragged aside; wide videos get a 16:9 button plus a manual 1-2.6x slider that fits left of the sidebar and right of the comments and holds after fullscreen. On TikTok comments are translated too and the side panel stays on Comments. A floating button switches 9 languages or turns translation off.
// @author       caimttth3-eng
// @license      MIT
// @homepageURL  https://github.com/caimttth3-eng/DDUserScript
// @supportURL   https://github.com/caimttth3-eng/DDUserScript/issues
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @match        https://www.tiktok.com/*
// @match        https://*.tiktok.com/*
// @run-at       document-start
// @grant        none
// @connect      translate.googleapis.com
// @noframes
// ==/UserScript==

/*
 * 想换目标语言，改 CONFIG 里的两项：
 *   字幕  TARGET:         zh-Hans 简体 / zh-Hant 繁体 / en / ja / ko
 *   评论  COMMENT_TARGET: zh-CN   简体 / zh-TW 繁体 / en / ja / ko
 * 字幕用的是 YouTube 翻译语言代码（BCP-47），评论走 Google 翻译的普通语言代码。
 *
 * 平台差异：YouTube 走字幕劫持 + 评论翻译 + Shorts 定位；TikTok 只跑评论翻译，
 * 选择器用 [data-e2e^="comment-level-"]（含回复层级），译文插在评论内容容器内。
 *
 * Shorts 字幕位置：默认贴画面底部 14%，按住字幕上下拖动即可调位置，松手自动记住；
 * 想重置就删掉 localStorage 里的 ytx-cap-bottom。
 * Shorts 16:9 放大：横屏视频被硬填充进 9:16 时，点右上角「16:9」按钮，
 * 画面按可用区（扣掉左侧导航和右侧评论区）铺开，底部滑条可手动调 1–2.6 倍，
 * 1× 正好铺满宽度、左右不留黑边，超过 1× 继续裁切放大；再点一次还原，滑到下一条自己退出。
 */
(function () {
  'use strict';

  const IS_TT = /(^|\.)tiktok\.com$/.test(location.hostname);

  const CONFIG = {
    // 字幕（仅 YouTube）
    TARGET: 'zh-Hans',
    AUTO_OPEN: true,
    FALLBACK_CLICK: true,
    // 评论翻译（两个平台通用）
    TRANSLATE_COMMENTS: true,
    EXPAND_COMMENTS: true,  // 长评论先自动点“了解详情/阅读更多”展开再翻
    COMMENT_TARGET: 'zh-CN',
    CONCURRENCY: 2,        // 同时进行的翻译请求数
    MIN_GAP: 300,          // 两次请求最小间隔(ms)，太密会被 Google 限流
    LOCK_COMMENT_TAB: true, // TikTok：刷下一个视频时把右侧面板锁在「评论」，不让它跳去「猜你喜欢」
    DEBUG: false
  };

  const log = (...args) => { if (CONFIG.DEBUG) console.log('[评论译]', ...args); };

  /* ======================= 0. 平台差异 ======================= */

  const PLAT = {
    accent: IS_TT ? '#fe2c55' : '#3ea6ff',
    accentRgb: IS_TT ? '254,44,85' : '62,166,255',
    text: IS_TT ? 'var(--ui-text-1, #161823)' : 'var(--yt-spec-text-primary, #0f0f0f)',
    secondary: IS_TT ? 'var(--ui-text-2, #8a8a8a)' : 'var(--yt-spec-text-secondary, #909090)',
    btnBottom: IS_TT ? 132 : 84,
    menuBottom: IS_TT ? 166 : 118,
    textSel: IS_TT
      ? '[data-e2e^="comment-level-"]'
      : 'ytd-comment-view-model #content-text, ytd-comment-thread-renderer #content-text',
    moreRe: IS_TT
      ? /^(更多|展开|展开全文|See more|Read more|View more|Show more)$/i
      : /^(了解详情|阅读更多|展开|展开回复|显示更多|更多|read\s*more|show\s*more|show\s*less)$/i,
    skipReply: IS_TT   // TikTok 的“查看 N 条回复”不能点，YouTube 的“展开回复”可以点
  };

  const REPLY_RE = /回复|repl(y|ies)/i;

  /* ======================= 1. 字幕：强制翻译语言（仅 YouTube） ======================= */

  if (!IS_TT) {
    const isTimedText = (u) => typeof u === 'string' && u.indexOf('/api/timedtext') !== -1;

    function withTargetLang(url) {
      try {
        const u = new URL(url, location.href);
        if (u.pathname !== '/api/timedtext') return url;
        if (u.searchParams.get('tlang') === CONFIG.TARGET) return url;

        const src = (u.searchParams.get('lang') || '').toLowerCase();
        const tgt = CONFIG.TARGET.toLowerCase();
        const srcBase = src.split('-')[0];
        const tgtBase = tgt.split('-')[0];
        if (srcBase && srcBase === tgtBase) {
          if (!tgt.startsWith('zh') || src === 'zh' || src.startsWith('zh-')) return url;
        }

        u.searchParams.set('tlang', CONFIG.TARGET);
        log('字幕注入翻译 →', CONFIG.TARGET);
        return u.href;
      } catch (e) {
        return url;
      }
    }

    const rawOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      if (isTimedText(url)) url = withTargetLang(url);
      return rawOpen.call(this, method, url, ...rest);
    };

    const rawFetch = window.fetch;
    if (rawFetch) {
      window.fetch = function (input, init) {
        try {
          if (typeof input === 'string') {
            if (isTimedText(input)) input = withTargetLang(input);
          } else if (input && input.url && isTimedText(input.url)) {
            input = new Request(withTargetLang(input.url), input);
          }
        } catch (e) { /* 保留原请求 */ }
        return rawFetch.call(this, input, init);
      };
    }

    if (CONFIG.AUTO_OPEN) {
      try {
        localStorage.setItem('yt-html5-player-modules::subtitlesModuleData::module-enabled', 'true');
      } catch (e) { /* 忽略 */ }
    }

    const handledVideos = new Set();

    function hasCaptions(player) {
      try {
        const r = player.getPlayerResponse().captions.playerCaptionsTracklistRenderer;
        return !!(r && r.captionTracks && r.captionTracks.length);
      } catch (e) {
        return false;
      }
    }

    function ensureCaptions() {
      if (!CONFIG.FALLBACK_CLICK) return;
      const player = document.getElementById('movie_player');
      if (!player || !player.getPlayerResponse) return;

      let vid = '';
      try { vid = player.getPlayerResponse().videoDetails.videoId || ''; } catch (e) { /* 忽略 */ }
      if (!vid || handledVideos.has(vid)) return;
      if (!hasCaptions(player)) { log('该视频没有字幕轨道', vid); return; }
      handledVideos.add(vid);

      let tries = 0;
      const timer = setInterval(() => {
        tries++;
        const btn = document.querySelector('.ytp-subtitles-button');
        if (btn && !btn.disabled && btn.getAttribute('aria-pressed') !== 'true') {
          btn.click();
          log('点击 CC 按钮', vid);
        }
        if (tries >= 10) clearInterval(timer);
      }, 800);
    }

    document.addEventListener('yt-navigate-finish', () => setTimeout(ensureCaptions, 500), true);
    document.addEventListener('DOMContentLoaded', () => setTimeout(ensureCaptions, 900), true);
    setTimeout(ensureCaptions, 1500);
  }

  /* ======================= 2. 翻译请求队列 ======================= */

  const CACHE_KEY = 'ytx-tr-cache-v1';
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

  /* ======================= 3. 样式 ======================= */

  const STYLE_ID = 'ytx-tr-style';
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      /* 只有真的翻译出了译文，原文才变灰 */
      .ytx-tr-host {
        color: ${PLAT.secondary} !important;
      }
      .ytx-tr {
        display: block;
        width: 100%;
        box-sizing: border-box;
        margin: 6px 0 0 0;
        padding-left: 8px;
        border-left: 2px solid rgba(${PLAT.accentRgb},.45);
        font-family: inherit;
        font-size: 1.4rem;
        line-height: 1.65;
        color: ${PLAT.text};
        white-space: pre-wrap;
        word-break: break-word;
        cursor: pointer;
      }
      .ytx-tr:hover { opacity: .82; }
      .ytx-tr[data-fail="1"] { color: #e08a8a; border-left-color: rgba(224,138,138,.5); }
      .ytx-tr-badge {
        display: inline-block;
        margin-right: 6px;
        padding: 0 4px;
        border-radius: 3px;
        font-size: 1.1rem;
        color: ${PLAT.accent};
        border: 1px solid rgba(${PLAT.accentRgb},.4);
        vertical-align: 1px;
      }
      #ytx-toggle {
        position: fixed; right: 14px; bottom: ${PLAT.btnBottom}px; z-index: 2147483006;
        padding: 6px 10px; border-radius: 16px; cursor: pointer;
        font-size: 12px; line-height: 1;
        color: #ddd; background: rgba(32,32,32,.82);
        border: 1px solid rgba(255,255,255,.18);
        opacity: .72;
        font-family: inherit;
      }
      #ytx-toggle:hover { opacity: 1; }
      #ytx-menu {
        position: fixed; right: 14px; bottom: ${PLAT.menuBottom}px; z-index: 2147483007;
        display: none; min-width: 142px; padding: 6px;
        border-radius: 10px;
        background: rgba(28,28,28,.97);
        border: 1px solid rgba(255,255,255,.14);
        box-shadow: 0 8px 28px rgba(0,0,0,.5);
      }
      .ytx-item {
        display: block; width: 100%; padding: 7px 10px;
        border: 0; border-radius: 6px; background: transparent;
        color: #ddd; font-size: 12px; line-height: 1.2; text-align: left;
        cursor: pointer; font-family: inherit;
      }
      .ytx-item:hover { background: rgba(255,255,255,.12); }
      .ytx-item[data-current="1"] { color: ${PLAT.accent}; }
      .ytx-sep { height: 1px; margin: 5px 4px; background: rgba(255,255,255,.14); }
      /* Shorts：把字幕固定到画面下方，可上下拖动并记住位置 */
      #shorts-player .caption-window {
        top: auto !important;
        bottom: var(--ytx-cap-bottom, 14%) !important;
        left: 50% !important;
        right: auto !important;
        transform: translateX(-50%) !important;
        margin: 0 !important;
        transition: none !important;
      }
      /* Shorts：手动 16:9 放大 */
      #ytx-wide-btn {
        position: fixed; right: 14px; top: 76px; z-index: 2147483005;
        padding: 6px 10px; border-radius: 16px; cursor: pointer; display: none;
        font-size: 12px; line-height: 1; font-family: inherit;
        color: #ddd; background: rgba(32,32,32,.82);
        border: 1px solid rgba(255,255,255,.18);
        opacity: .78;
      }
      #ytx-wide-btn:hover { opacity: 1; }
      #ytx-wide-btn[data-on="1"] {
        color: ${PLAT.accent}; border-color: rgba(${PLAT.accentRgb},.6);
        background: rgba(20,30,45,.9); opacity: 1;
      }
      body.ytx-shorts #ytx-wide-btn { display: block; }
      #ytx-wide-bar {
        position: fixed; left: 50%; bottom: 92px; transform: translateX(-50%);
        z-index: 2147483006; display: none; align-items: center; gap: 8px;
        padding: 6px 10px; border-radius: 18px;
        background: rgba(20,20,20,.88); border: 1px solid rgba(255,255,255,.16);
        color: #ddd; font-size: 12px; font-family: inherit;
        box-shadow: 0 4px 18px rgba(0,0,0,.45);
      }
      body.ytx-wide #ytx-wide-bar { display: flex; }
      #ytx-wide-range {
        width: 170px; accent-color: ${PLAT.accent}; cursor: pointer;
      }
      #ytx-wide-val { min-width: 32px; text-align: right; color: ${PLAT.accent}; }
      #ytx-wide-mask {
        position: fixed; inset: 0; background: #000;
        z-index: 1; pointer-events: none;
      }
      /* 整层抬到黑幕之上（视频才能显示），再把挡在画面上的标题、按钮、头像隐藏掉 */
      body.ytx-wide ytd-shorts {
        position: relative !important;
        z-index: 2147483003 !important;
      }
      body.ytx-wide #reel-overlay-container,
      body.ytx-wide ytd-reel-player-overlay-renderer-cow {
        visibility: hidden !important;
      }
      body.ytx-wide #shorts-player .caption-window {
        position: fixed !important;
        top: auto !important;
        bottom: var(--ytx-wide-bottom, 24px) !important;
        left: var(--ytx-wide-left, 50%) !important;
        z-index: 2147483004 !important;
        max-width: calc(100vw - 32px) !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ======================= 4. 评论 DOM 适配 ======================= */

  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      io.unobserve(entry.target);
      handle(entry.target);
    }
  }, { rootMargin: IS_TT ? '300px 0px' : '240px 0px' });

  // YouTube：译文挂在 ytd-expander 外面，长评论被裁剪时译文不会被一起裁掉
  // TikTok：评论是 flex row(头像+内容) 套 flex column 的结构，译文必须放进 column 容器里，
  //         挂到外面会被当成第二个 flex item 挤成窄条
  function commentHost(textEl) {
    if (IS_TT) {
      return textEl.closest('div[class*="DivCommentContentWrapper"]') || textEl.parentElement;
    }
    const expander = textEl.closest('ytd-expander');
    if (expander && expander.parentElement) return expander;
    return textEl;
  }

  function createBox(textEl) {
    const box = document.createElement('div');
    box.className = 'ytx-tr';
    const host = commentHost(textEl);
    if (IS_TT) {
      // 紧跟文字节点，独占一行
      if (textEl.parentElement === host && textEl.nextSibling) host.insertBefore(box, textEl.nextSibling);
      else host.appendChild(box);
    } else {
      host.insertAdjacentElement('afterend', box);
    }
    return box;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function render(box, translated) {
    // YouTube 开启了 Trusted Types，不能用 innerHTML，这里全程 DOM 节点
    clear(box);
    const badge = document.createElement('span');
    badge.className = 'ytx-tr-badge';
    badge.textContent = '译';
    box.appendChild(badge);
    box.appendChild(document.createTextNode(translated));
  }

  function findBox(textEl) {
    if (IS_TT) return commentHost(textEl).querySelector('.ytx-tr');
    let next = commentHost(textEl).nextElementSibling;
    while (next) {
      if (next.classList && next.classList.contains('ytx-tr')) return next;
      next = next.nextElementSibling;
    }
    return null;
  }

  function removeBoxes(textEl) {
    if (IS_TT) {
      commentHost(textEl).querySelectorAll('.ytx-tr').forEach(b => b.remove());
      return;
    }
    let next = commentHost(textEl).nextElementSibling;
    while (next) {
      const after = next.nextElementSibling;
      if (next.classList && next.classList.contains('ytx-tr')) next.remove();
      next = after;
    }
  }

  function readText(el) {
    return (el.innerText || el.textContent || '').trim();
  }

  const wait = (ms) => new Promise(r => setTimeout(r, ms));

  // YouTube 找「了解详情 / 阅读更多」，TikTok 找评论截断的「更多」，都排除「查看 N 条回复」
  function findMoreButton(scope) {
    if (!scope) return null;
    const cands = IS_TT
      ? scope.querySelectorAll('button, div[role="button"]')
      : scope.querySelectorAll('#more, #more-button, .more-button, tp-yt-paper-button, yt-button-shape button');
    for (const c of cands) {
      if (!c || c.offsetParent === null) continue;
      const t = (c.innerText || c.textContent || '').trim();
      if (!t) continue;
      if (PLAT.skipReply && REPLY_RE.test(t)) continue;
      if (PLAT.moreRe.test(t)) return c;
    }
    return null;
  }

  function commentScope(textEl) {
    if (IS_TT) {
      return textEl.closest('div[class*="DivCommentItemWrapper"]') ||
        textEl.closest('div[class*="DivCommentContentWrapper"]') ||
        textEl.parentElement;
    }
    return textEl.closest('ytd-comment-view-model') ||
      textEl.closest('ytd-comment-thread-renderer') ||
      textEl.closest('ytd-expander');
  }

  async function expandComment(textEl, scope) {
    const btn = findMoreButton(scope);
    if (!btn) return textEl;
    const before = readText(textEl);
    try { btn.click(); } catch (e) { return textEl; }
    log('展开长评论', (btn.innerText || '').trim());
    for (let i = 0; i < 6; i++) {
      await wait(IS_TT ? 120 : 100);
      const cur = scope.querySelector(IS_TT ? PLAT.textSel : '#content-text');
      if (cur && (btn.offsetParent === null || !btn.isConnected || readText(cur).length > before.length)) return cur;
    }
    return scope.querySelector(IS_TT ? PLAT.textSel : '#content-text') || textEl;
  }

  async function handle(textEl) {
    if (!textEl || !CONFIG.TRANSLATE_COMMENTS) return;
    if (textEl.dataset.ytxDone || textEl.dataset.ytxBusy) return;
    textEl.dataset.ytxBusy = '1';
    try {
      let target = textEl;
      if (CONFIG.EXPAND_COMMENTS) {
        const scope = commentScope(textEl);
        if (scope) {
          try {
            const next = await expandComment(textEl, scope);
            if (next && next !== textEl) { textEl.dataset.ytxDone = '1'; target = next; }
          } catch (e) { /* 展开失败就按原文翻 */ }
        }
      }
      if (target.dataset.ytxDone || !CONFIG.TRANSLATE_COMMENTS) return;

      const text = readText(target);
      target.dataset.ytxKey = text;   // 避免展开后的文字变化又被当成新评论
      if (text.length < 2) { target.dataset.ytxDone = '1'; return; }
      target.dataset.ytxDone = '1';
      if (looksChinese(text)) return;
      translate(target, text, 0);
    } finally {
      delete textEl.dataset.ytxBusy;
    }
  }

  async function translate(textEl, text, attempt) {
    if (!CONFIG.TRANSLATE_COMMENTS) return;
    if (!textEl.isConnected) return;

    const key = hash(CONFIG.COMMENT_TARGET + '|' + text);
    const box = findBox(textEl) || createBox(textEl);
    // 节点被虚拟列表复用、文字已经换掉时，丢弃这次结果
    const stillCurrent = () => textEl.isConnected && readText(textEl) === text;

    if (cache[key]) {
      if (!stillCurrent()) { box.remove(); return; }
      render(box, cache[key]);
      textEl.classList.add('ytx-tr-host');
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
      if (skip) { box.remove(); textEl.classList.remove('ytx-tr-host'); return; }
      out = out.trim();
      if (!out || out === text) { box.remove(); textEl.classList.remove('ytx-tr-host'); return; }

      cache[key] = out;
      saveCache();
      render(box, out);
      textEl.classList.add('ytx-tr-host');
      log('已翻译评论', out.slice(0, 20) + '…');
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

  /* ======================= 5. 扫描与重扫 ======================= */

  // 页面切到后台时 IntersectionObserver 不回调，按位置兜底判断
  function inView(el) {
    const r = el.getBoundingClientRect();
    return r.top < window.innerHeight + 300 && r.bottom > -300;
  }

  let scanTimerFn = null;
  function scheduleScan() {
    if (scanTimerFn) return;
    scanTimerFn = setTimeout(() => { scanTimerFn = null; scan(); }, 400);
  }

  function scan() {
    if (!CONFIG.TRANSLATE_COMMENTS) return;
    const nodes = document.querySelectorAll(PLAT.textSel);
    for (const node of nodes) {
      const cur = readText(node);
      // 评论列表会复用节点，文字一变就按“新评论”重新处理
      if (node.dataset.ytxKey !== cur) {
        node.dataset.ytxKey = cur;
        delete node.dataset.ytxDone;
        delete node.dataset.ytxObs;
        node.classList.remove('ytx-tr-host');
        removeBoxes(node);
      }
      if (node.dataset.ytxDone) {
        // 译文框被平台重渲染弄丢了就按缓存补回来
        const key = hash(CONFIG.COMMENT_TARGET + '|' + cur);
        if (cache[key] && !findBox(node)) {
          render(createBox(node), cache[key]);
          node.classList.add('ytx-tr-host');
        }
        continue;
      }
      if (node.dataset.ytxObs) {
        // 已经挂上观察者；页面在后台时 IO 不回调，这里按位置兜底补一次
        if (!node.dataset.ytxDone && inView(node)) handle(node);
        continue;
      }
      node.dataset.ytxObs = '1';
      io.observe(node);
      if (inView(node)) handle(node);
    }
  }

  /* ======================= 6. 语言面板 ======================= */

  const LANGS = [
    { name: '简体中文', sub: 'zh-Hans', com: 'zh-CN' },
    { name: '繁體中文', sub: 'zh-Hant', com: 'zh-TW' },
    { name: 'English', sub: 'en', com: 'en' },
    { name: '日本語', sub: 'ja', com: 'ja' },
    { name: '한국어', sub: 'ko', com: 'ko' },
    { name: 'Español', sub: 'es', com: 'es' },
    { name: 'Français', sub: 'fr', com: 'fr' },
    { name: 'Deutsch', sub: 'de', com: 'de' },
    { name: 'Русский', sub: 'ru', com: 'ru' }
  ];

  function currentLang() {
    for (const l of LANGS) if (l.com === CONFIG.COMMENT_TARGET) return l;
    return LANGS[0];
  }

  let langBtn = null;
  let langMenu = null;

  function paintLang() {
    if (!langBtn) return;
    langBtn.textContent = CONFIG.TRANSLATE_COMMENTS ? ('译 · ' + currentLang().name + ' ▴') : '译 · 已关闭';
  }

  function resetAllComments() {
    document.querySelectorAll('.ytx-tr').forEach(b => b.remove());
    document.querySelectorAll(PLAT.textSel).forEach(n => {
      delete n.dataset.ytxDone;
      delete n.dataset.ytxObs;
      n.classList.remove('ytx-tr-host');
      delete n.dataset.ytxKey;   // 让下次扫描重新识别
    });
    scan();
  }

  // YouTube：关一次 CC 再开，强制重新拉带 tlang 的字幕
  function refreshCaptions() {
    if (IS_TT) return;
    const btn = document.querySelector('.ytp-subtitles-button');
    if (!btn || btn.getAttribute('aria-pressed') !== 'true') return;
    btn.click();
    setTimeout(() => { if (btn.getAttribute('aria-pressed') !== 'true') btn.click(); }, 450);
  }

  function applyLang(lang) {
    CONFIG.TARGET = lang.sub;
    CONFIG.COMMENT_TARGET = lang.com;
    try {
      localStorage.setItem('ytx-lang', lang.com);
      localStorage.setItem('ytx-tr-on', '1');
    } catch (e) { /* 忽略 */ }
    CONFIG.TRANSLATE_COMMENTS = true;
    paintLang();
    resetAllComments();
    refreshCaptions();
    log('切换语言', lang.name);
  }

  function toggleComments() {
    CONFIG.TRANSLATE_COMMENTS = !CONFIG.TRANSLATE_COMMENTS;
    try { localStorage.setItem('ytx-tr-on', CONFIG.TRANSLATE_COMMENTS ? '1' : '0'); } catch (e) { /* 忽略 */ }
    paintLang();
    if (!CONFIG.TRANSLATE_COMMENTS) {
      document.querySelectorAll('.ytx-tr').forEach(b => { b.style.display = 'none'; });
      document.querySelectorAll(PLAT.textSel).forEach(n => n.classList.remove('ytx-tr-host'));
    } else {
      resetAllComments();
    }
  }

  function fillLangMenu() {
    while (langMenu.firstChild) langMenu.removeChild(langMenu.firstChild);
    for (const lang of LANGS) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'ytx-item';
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
    sep.className = 'ytx-sep';
    langMenu.appendChild(sep);
    if (IS_TT) {
      const lock = document.createElement('button');
      lock.type = 'button';
      lock.className = 'ytx-item';
      lock.textContent = '锁定评论区：' + (CONFIG.LOCK_COMMENT_TAB ? '开' : '关');
      lock.addEventListener('click', (e) => {
        e.stopPropagation();
        CONFIG.LOCK_COMMENT_TAB = !CONFIG.LOCK_COMMENT_TAB;
        try { localStorage.setItem('ytx-lock-comment', CONFIG.LOCK_COMMENT_TAB ? '1' : '0'); } catch (err) { /* 忽略 */ }
        langMenu.style.display = 'none';
        if (CONFIG.LOCK_COMMENT_TAB && window.__ytxCommentTab) setTimeout(window.__ytxCommentTab.ensure, 120);
      });
      langMenu.appendChild(lock);
      const sep2 = document.createElement('div');
      sep2.className = 'ytx-sep';
      langMenu.appendChild(sep2);
    }
    const off = document.createElement('button');
    off.type = 'button';
    off.className = 'ytx-item';
    off.textContent = CONFIG.TRANSLATE_COMMENTS ? '关闭评论翻译' : '开启评论翻译';
    off.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleComments();
      langMenu.style.display = 'none';
    });
    langMenu.appendChild(off);
  }

  function makeToggle() {
    if (document.getElementById('ytx-toggle') || !document.body) return;
    try {
      const savedLang = localStorage.getItem('ytx-lang');
      const hit = LANGS.find(l => l.com === savedLang);
      if (hit) {
        CONFIG.TARGET = hit.sub;
        CONFIG.COMMENT_TARGET = hit.com;
      }
      if (localStorage.getItem('ytx-tr-on') === '0') CONFIG.TRANSLATE_COMMENTS = false;
    } catch (e) { /* 忽略 */ }
    langMenu = document.createElement('div');
    langMenu.id = 'ytx-menu';
    langMenu.style.display = 'none';
    langBtn = document.createElement('button');
    langBtn.id = 'ytx-toggle';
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

  /* ======================= 7. TikTok 评论区锁定 ======================= */

  if (IS_TT) {
    const COMMENT_TAB_RE = /^(评论|Comments?)$/i;

    function findCommentTab() {
      const items = document.querySelectorAll('[class*="tux-tabbar-item"]');
      for (const it of items) {
        if (COMMENT_TAB_RE.test((it.innerText || '').trim())) return it;
      }
      return null;
    }

    // 评论区还在（有评论主面板或任一条评论文本）就不动，说明当前选中的就是「评论」
    function commentPanelAlive() {
      return !!document.querySelector('div[class*="DivCommentMain"]') ||
        !!document.querySelector('[data-e2e="comment-level-1"]');
    }

    let lastTabKick = 0;
    function ensureCommentTab() {
      if (!CONFIG.LOCK_COMMENT_TAB) return;
      const tab = findCommentTab();
      if (!tab) return;
      if (commentPanelAlive()) return;
      const now = Date.now();
      if (now - lastTabKick < 600) return;   // 避免连点把页面点乱
      lastTabKick = now;
      try { tab.click(); } catch (e) { return; }
      log('把右侧面板拉回评论');
    }

    try {
      if (localStorage.getItem('ytx-lock-comment') === '0') CONFIG.LOCK_COMMENT_TAB = false;
    } catch (e) { /* 忽略 */ }

    window.__ytxCommentTab = { ensure: ensureCommentTab };
  }

  /* ======================= 8. Shorts 字幕位置（仅 YouTube） ======================= */

  if (!IS_TT) {
    const CAP_POS_KEY = 'ytx-cap-bottom';

    function capBottomPct() {
      try {
        const v = parseFloat(localStorage.getItem(CAP_POS_KEY));
        return isFinite(v) ? Math.min(80, Math.max(2, v)) : 14;
      } catch (e) { return 14; }
    }

    function setCapBottom(pct) {
      const player = document.getElementById('shorts-player');
      if (player) player.style.setProperty('--ytx-cap-bottom', pct + '%');
    }

    let capDrag = null;

    function capPointerDown(e) {
      const win = e.target && e.target.closest ? e.target.closest('.caption-window') : null;
      if (!win || !location.pathname.startsWith('/shorts')) return;
      const player = document.getElementById('shorts-player');
      if (!player || !player.contains(win)) return;
      const rect = player.getBoundingClientRect();
      if (!rect.height) return;
      capDrag = { startY: e.clientY, startBottom: capBottomPct(), height: rect.height, value: null };
      setCapBottom(capDrag.startBottom);
      document.addEventListener('pointermove', capPointerMove, true);
      document.addEventListener('pointerup', capPointerUp, true);
      e.preventDefault();
      e.stopPropagation();
    }

    function capPointerMove(e) {
      if (!capDrag) return;
      const delta = (capDrag.startY - e.clientY) / capDrag.height * 100;
      const v = Math.min(80, Math.max(2, capDrag.startBottom + delta));
      capDrag.value = v;
      setCapBottom(v.toFixed(1));
      e.preventDefault();
      e.stopPropagation();
    }

    function capPointerUp() {
      if (!capDrag) return;
      if (capDrag.value !== null) {
        try { localStorage.setItem(CAP_POS_KEY, capDrag.value.toFixed(1)); } catch (e) { /* 忽略 */ }
        log('记住字幕位置', capDrag.value.toFixed(1) + '%');
      }
      document.removeEventListener('pointermove', capPointerMove, true);
      document.removeEventListener('pointerup', capPointerUp, true);
      capDrag = null;
    }

    /* ---- Shorts 手动 16:9 放大：横屏内容被硬填充成 9:16 时，点按钮按 16:9 完整显示 ---- */
    const WIDE = { on: false, video: null, prevCss: '', timer: 0, base: null, applied: null, tfString: '', parent: null, next: null, src: '', scale: 1, pc: null, pcOverflow: '', sp: null, spCss: '', stage: null, stageCss: '', path: '' };

    // 页面上同时挂着多个 reel（当前条 + 预加载条），必须挑视口里那一条，不能按自身面积挑
    function viewScore(r) {
      const W = window.innerWidth, H = window.innerHeight;
      const ix = Math.max(0, Math.min(r.right, W) - Math.max(r.left, 0));
      const iy = Math.max(0, Math.min(r.bottom, H) - Math.max(r.top, 0));
      const cx = W / 2, cy = H / 2;
      const covers = (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) ? 1 : 0;
      return { vis: ix * iy, covers: covers };
    }

    function currentShortsVideo() {
      const player = document.getElementById('shorts-player');
      if (!player) return null;
      let best = null, bestScore = -1;
      for (const v of player.querySelectorAll('video')) {
        const r = v.getBoundingClientRect();
        if (r.width < 20 || r.height < 20) continue;
        const s = viewScore(r);
        let score = s.vis + s.covers * 1e9;
        // 同一条里 inPlayer/预览双 video 时，正在播的那个优先
        if (!v.paused) score += 1e8;
        if (score > bestScore) { best = v; bestScore = score; }
      }
      return best;
    }

    // 右侧评论面板的左边界：Shorts 桌面布局里评论和播放器并排，可用区必须把它扣掉，不能压到评论上
    function rightPanelLeft(box) {
      const sel = '#comments, ytd-comments, ytd-comment-section-renderer, ytd-comments-section-renderer, ytd-engagement-panel-section-list-renderer, #shorts-comments';
      let edge = 0;
      document.querySelectorAll(sel).forEach(function (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 180 && r.height > 180 &&
            r.left > box.l + box.w * 0.4 && r.left < box.l + box.w) {
          if (!edge || r.left < edge) edge = r.left;
        }
      });
      return Math.round(edge);
    }

    // 可用区域：Shorts 容器（视口内的 shorts 区域）扣掉右侧评论面板；容器缺失时才退到当前播放器列
    function shortsArea(stage) {
      const W = window.innerWidth, H = window.innerHeight;
      const box = { l: 0, t: 0, w: W, h: H };
      let rect = null;
      const host = document.getElementById('shorts-container') || document.querySelector('ytd-shorts');
      if (host) {
        const r = host.getBoundingClientRect();
        if (r.width > 120 && r.height > 120) rect = r;
      }
      if (!rect && stage && stage.parentElement) {
        const pr = stage.parentElement.getBoundingClientRect();
        if (pr.width > 120 && pr.height > 120) rect = pr;
      }
      if (rect) {
        box.l = Math.max(0, Math.round(rect.left));
        box.t = Math.max(0, Math.round(rect.top));
        box.w = Math.min(Math.round(rect.width), W - box.l);
        box.h = Math.min(Math.round(rect.height) || H, H - box.t);
      }
      const panel = rightPanelLeft(box);
      if (panel > 0 && panel - box.l > 260) {
        box.w = Math.min(box.w, panel - box.l - 8);
      }
      return box;
    }

    // 真正承载画面的是播放器整块容器；YouTube 有两种 DOM：ytd-reel-video-renderer，或 .reel-video-in-sequence
    function currentReel() {
      const sels = ['ytd-reel-video-renderer', '[class*="reel-video-in-sequence"]', '#short-video-container', '#shorts-player'];
      // 最稳的一条：从当前视频往上找它所属的那一条
      const v = currentShortsVideo();
      if (v) {
        for (const sel of sels) {
          const el = v.closest(sel);
          if (el) {
            const r = el.getBoundingClientRect();
            if (r.width > 50 && r.height > 50) return el;
          }
        }
      }
      for (const sel of sels) {
        const list = document.querySelectorAll(sel);
        let best = null, bestScore = -1;
        for (const el of list) {
          const r = el.getBoundingClientRect();
          if (r.width < 50 || r.height < 50) continue;
          const s = viewScore(r);
          const score = s.vis + s.covers * 1e9;
          if (score > bestScore) { best = el; bestScore = score; }
        }
        if (best && bestScore > 0) return best;
      }
      return null;
    }

    // 从「已经缩放的状态」反推未缩放的基准矩形：不用把 transform 摘掉，所以不会闪
    function measureBase(stage) {
      const w = stage.offsetWidth, h = stage.offsetHeight;
      if (w < 20 || h < 20) return null;
      const r = stage.getBoundingClientRect();
      let a = WIDE.applied;
      // transform 被平台改掉过，缓存就不可信了
      if (a && stage.style.transform !== WIDE.tfString) a = null;
      if (a) {
        return {
          l: r.left - a.dx - (w * (1 - a.k)) / 2,
          t: r.top - a.dy - (h * (1 - a.k)) / 2,
          w: w,
          h: h
        };
      }
      const keep = stage.style.transform;
      stage.style.transform = 'none';
      const r2 = stage.getBoundingClientRect();
      stage.style.transform = keep;
      if (r2.width < 20 || r2.height < 20) return null;
      return { l: r2.left, t: r2.top, w: r2.width, h: r2.height };
    }

    function applyWideLayout(force) {
      if (!WIDE.on) return;
      const W = window.innerWidth, H = window.innerHeight;
      const s = WIDE.scale || 1;
      let stage = WIDE.stage;
      if (!stage || !stage.isConnected) {
        stage = WIDE.stage = currentReel();
        WIDE.applied = null;
        WIDE.stageCss = stage ? (stage.getAttribute('style') || '') : '';
      }
      if (!stage) return;
      // 换了 video 元素（全屏重建、换条）就换成它所在的那一条
      const liveVideo = currentShortsVideo();
      if (liveVideo) WIDE.video = liveVideo;
      if (liveVideo && !stage.contains(liveVideo)) {
        const reel = currentReel();
        if (reel && reel !== stage) {
          stage = WIDE.stage = reel;
          WIDE.applied = null;
          WIDE.stageCss = stage.getAttribute('style') || '';
        }
      }
      // 每帧从当前 rect 反推「未缩放时的基准矩形」：
      // 打开/收起评论区、拉导航、F11 改视口都会让画面挪位，缓存一次就永远错下去
      // 平台在进全屏时会把播放器层的样式重写一遍（position/overflow/z-index 全丢），每帧补回来
      if (!WIDE.sp || !WIDE.sp.isConnected) WIDE.sp = document.getElementById('shorts-player');
      if (WIDE.sp) {
        WIDE.sp.style.position = 'relative';
        WIDE.sp.style.overflow = 'visible';
        WIDE.sp.style.zIndex = '2147483003';
      }
      if (!WIDE.pc || !WIDE.pc.isConnected) WIDE.pc = document.getElementById('player-container');
      if (WIDE.pc) WIDE.pc.style.overflow = 'visible';
      const base = measureBase(stage);
      if (!base) return;
      const area = shortsArea(stage);
      // 1× = 播放器宽度铺满可用区（左右不留黑边），往上继续放大裁切
      const k = Math.max(0.5, (area.w / base.w) * s);
      const cx = area.l + area.w / 2, cy = area.t + area.h / 2;
      const dx = cx - (base.l + base.w / 2), dy = cy - (base.t + base.h / 2);
      stage.style.transformOrigin = 'center center';
      stage.style.transform = 'translate(' + dx.toFixed(2) + 'px,' + dy.toFixed(2) + 'px) scale(' + k.toFixed(3) + ')';
      WIDE.applied = { dx: dx, dy: dy, k: k };
      WIDE.tfString = stage.style.transform;
      // 黑幕只铺在可用区，左右菜单和评论区保持原样可见
      const mask = document.getElementById('ytx-wide-mask');
      if (mask) {
        mask.style.left = area.l + 'px';
        mask.style.top = area.t + 'px';
        mask.style.width = area.w + 'px';
        mask.style.height = area.h + 'px';
      }
      document.documentElement.style.setProperty('--ytx-wide-bottom', Math.max(16, Math.round(H - (area.t + area.h)) + 18) + 'px');
      document.documentElement.style.setProperty('--ytx-wide-left', Math.round(area.l + area.w / 2) + 'px');
      const bar = document.getElementById('ytx-wide-bar');
      if (bar) bar.style.left = Math.round(area.l + area.w / 2) + 'px';
    }

    function wideOff() {
      WIDE.on = false;
      if (WIDE.timer) { clearInterval(WIDE.timer); WIDE.timer = 0; }
      if (WIDE.pc) {
        try { WIDE.pc.style.overflow = WIDE.pcOverflow || ''; } catch (e) { /* 忽略 */ }
      }
      if (WIDE.sp) {
        try { WIDE.sp.style.cssText = WIDE.spCss || ''; } catch (e) { /* 忽略 */ }
      }
      if (WIDE.stage) {
        try { WIDE.stage.style.cssText = WIDE.stageCss || ''; } catch (e) { /* 忽略 */ }
      }
      WIDE.video = null;
      WIDE.parent = null;
      WIDE.next = null;
      WIDE.src = '';
      WIDE.scale = 1;
      WIDE.base = null;
      WIDE.applied = null;
      WIDE.tfString = '';
      WIDE.pc = null;
      WIDE.sp = null;
      WIDE.stage = null;
      WIDE.stageCss = '';
      document.body.classList.remove('ytx-wide');
      const mask = document.getElementById('ytx-wide-mask');
      if (mask) mask.remove();
      document.documentElement.style.removeProperty('--ytx-wide-bottom');
      document.documentElement.style.removeProperty('--ytx-wide-left');
      const btn = document.getElementById('ytx-wide-btn');
      if (btn) btn.dataset.on = '0';
    }

    function ensureWideBar() {
      if (document.getElementById('ytx-wide-bar')) return;
      const bar = document.createElement('div');
      bar.id = 'ytx-wide-bar';
      const range = document.createElement('input');
      range.id = 'ytx-wide-range';
      range.type = 'range';
      range.min = '1';
      range.max = '2.6';
      range.step = '0.05';
      range.value = '1';
      const val = document.createElement('span');
      val.id = 'ytx-wide-val';
      val.textContent = '1×';
      range.addEventListener('input', function () {
        const v = Math.max(1, Math.min(2.6, parseFloat(range.value) || 1));
        WIDE.scale = v;
        val.textContent = (Math.round(v * 100) / 100).toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + '×';
        applyWideLayout();
      });
      // 拖动时别让事件冒到 Shorts 的手势层（只挡冒泡，不挡控件本身）
      bar.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
      bar.addEventListener('click', function (e) { e.stopPropagation(); });
      bar.appendChild(range);
      bar.appendChild(val);
      document.body.appendChild(bar);
    }

    function wideOn() {
      const v = currentShortsVideo();
      if (!v) return false;
      WIDE.video = v;
      WIDE.parent = v.parentElement;
      WIDE.next = v.nextSibling;
      WIDE.src = v.currentSrc;
      WIDE.prevCss = v.style.cssText || '';
      WIDE.base = null;
      WIDE.applied = null;
      WIDE.tfString = '';
      WIDE.scale = 1;
      WIDE.on = true;
      // 放开播放器容器的裁剪，放大的画面才能铺到整个可用区（超出可用区的部分由 Shorts 容器裁掉）
      WIDE.pc = document.getElementById('player-container');
      WIDE.pcOverflow = WIDE.pc ? (WIDE.pc.style.overflow || '') : '';
      if (WIDE.pc) WIDE.pc.style.overflow = 'visible';
      WIDE.sp = document.getElementById('shorts-player');
      WIDE.spCss = WIDE.sp ? (WIDE.sp.style.cssText || '') : '';
      if (WIDE.sp) {
        WIDE.sp.style.position = 'relative';
        WIDE.sp.style.overflow = 'visible';
        WIDE.sp.style.zIndex = '2147483003';
      }
      WIDE.stage = currentReel();
      WIDE.stageCss = WIDE.stage ? (WIDE.stage.style.cssText || '') : '';
      const r0 = WIDE.stage ? WIDE.stage.getBoundingClientRect() : null;
      WIDE.base = (r0 && r0.width > 20 && r0.height > 20)
        ? { l: r0.left, t: r0.top, w: r0.width, h: r0.height }
        : null;
      ensureWideBar();
      const range = document.getElementById('ytx-wide-range');
      if (range) range.value = '1';
      const valEl = document.getElementById('ytx-wide-val');
      if (valEl) valEl.textContent = '1×';
      document.body.classList.add('ytx-wide');
      if (!document.getElementById('ytx-wide-mask')) {
        const mask = document.createElement('div');
        mask.id = 'ytx-wide-mask';
        document.body.appendChild(mask);
      }
      WIDE.path = location.pathname;
      applyWideLayout(true);
      WIDE.timer = setInterval(function () {
        // 只有真的换到下一条（URL 变了）才自动还原；F11 全屏会重建播放器元素，不能当成换片
        if (WIDE.path !== location.pathname) { wideOff(); return; }
        // F11 全屏会重建播放器，元素被换掉就重新绑到新的那条上，不要退出放大
        if (!WIDE.video || !WIDE.video.isConnected) {
          const nv = currentShortsVideo();
          if (nv) { WIDE.video = nv; WIDE.src = nv.currentSrc; }
        }
        applyWideLayout();
      }, 800);
      log('16:9 放大：开');
      return true;
    }

    function ensureWideBtn() {
      const onShorts = location.pathname.startsWith('/shorts');
      const old = document.getElementById('ytx-wide-btn');
      if (!onShorts) {
        if (old) old.remove();
        if (WIDE.on) wideOff();
        document.body.classList.remove('ytx-shorts');
        return;
      }
      document.body.classList.add('ytx-shorts');
      let btn = old;
      if (!btn) {
        btn = document.createElement('button');
        btn.id = 'ytx-wide-btn';
        btn.type = 'button';
        btn.textContent = '16:9';
        btn.title = '横屏内容按 16:9 完整显示，再点一次还原';
        btn.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          if (WIDE.on) wideOff(); else wideOn();
          btn.dataset.on = WIDE.on ? '1' : '0';
        });
        document.body.appendChild(btn);
      }
      btn.dataset.on = WIDE.on ? '1' : '0';
    }

    function initShortsCaption() {
      ensureWideBtn();
      if (!location.pathname.startsWith('/shorts')) return;
      const player = document.getElementById('shorts-player');
      if (!player) return;
      setCapBottom(capBottomPct());
    }

    // F11 全屏、窗口缩放都会改视口尺寸。这里先把缩放摘掉再重排：
    // 平台是拿元素的 rect 判断「当前是哪一条」的，带着放大的 transform 去重排，
    // 它会按放大后的矩形算位置，把画面甩到下一条上（就是「视频被刷掉」）
    let wideViewTimer = 0;
    function onViewportChange() {
      if (!WIDE.on) return;
      if (WIDE.stage && WIDE.stage.isConnected) WIDE.stage.style.transform = 'none';
      WIDE.applied = null;
      clearTimeout(wideViewTimer);
      wideViewTimer = setTimeout(function () { if (WIDE.on) applyWideLayout(true); }, 260);
      // 全屏切换有动画，结束后再补一枪
      setTimeout(function () { if (WIDE.on) applyWideLayout(true); }, 700);
    }
    window.addEventListener('resize', onViewportChange, true);
    document.addEventListener('fullscreenchange', onViewportChange, true);
    document.addEventListener('webkitfullscreenchange', onViewportChange, true);

    // 点播放器的全屏按钮时，全屏元素会被提到顶层渲染，祖先上的 transform 不再生效，
    // 放大必然失效（画面会跳回原样）。这里先还原，退出全屏后按原倍数恢复。
    let preFsWide = null;
    document.addEventListener('fullscreenchange', function () {
      if (document.fullscreenElement) {
        if (WIDE.on) {
          preFsWide = WIDE.scale || 1;
          wideOff();
        }
        return;
      }
      if (preFsWide === null) return;
      const scaleBack = preFsWide;
      preFsWide = null;
      if (!location.pathname.startsWith('/shorts')) return;
      setTimeout(function () {
        if (!wideOn()) return;
        const range = document.getElementById('ytx-wide-range');
        const val = document.getElementById('ytx-wide-val');
        WIDE.scale = scaleBack;
        if (range) range.value = String(scaleBack);
        if (val) val.textContent = (Math.round(scaleBack * 100) / 100).toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + '×';
        applyWideLayout(true);
        const b = document.getElementById('ytx-wide-btn');
        if (b) b.dataset.on = '1';
      }, 400);
    }, true);

    window.__ytxShorts = {
      init: initShortsCaption,
      down: capPointerDown,
      off: wideOff,
      // 放大状态还该不该保留：URL 里没换视频就保留（F11 全屏会误触发导航事件）
      keep: function () { return WIDE.on && WIDE.path === location.pathname; }
    };
    document.addEventListener('pointerdown', capPointerDown, true);
    setInterval(initShortsCaption, 1500);
  }

  /* ======================= 8. 启动 ======================= */

  function boot() {
    injectStyle();
    makeToggle();
    scan();
    const mo = new MutationObserver(scheduleScan);
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    // 评论区滚动懒加载，定时兜底扫一遍
    setInterval(scan, 1500);
    if (IS_TT) {
      // 刷下一个视频时 TikTok 会把右侧面板切到「猜你喜欢」，这里持续把「评论」点回来
      setInterval(() => { if (window.__ytxCommentTab) window.__ytxCommentTab.ensure(); }, 800);
    }
    if (!IS_TT) {
      window.__ytxShorts && window.__ytxShorts.init();
    }
  }

  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot, { once: true });

  if (!IS_TT) {
    document.addEventListener('yt-navigate-finish', () => setTimeout(scan, 300), true);
    // 切到下一条 Shorts 时 URL 会变，借此退出 16:9 模式，避免沿用旧视频的定位
    document.addEventListener('yt-navigate-finish', () => setTimeout(() => {
      if (!window.__ytxShorts) return;
      if (window.__ytxShorts.keep()) { window.__ytxShorts.init(); return; }
      window.__ytxShorts.off();
      window.__ytxShorts.init();
    }, 500), true);
  }
})();
