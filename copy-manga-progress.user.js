// ==UserScript==
// @name         拷贝漫画阅读进度记忆
// @namespace    https://github.com/caimttth3-eng
// @version      1.4.1
// @description  记住每部漫画上次看到的章节（显示完整章节名），目录页自适应圆角标签点击直达；正文只保留最大话数，番外可记录；本地存储；菜单支持添加域名、导出/导入整站进度；兼容 PC 与 H5
// @author       caimttth3-eng
// @match        *://*.2026copy.com/*
// @match        *://2026copy.com/*
// @match        *://*.copymanga.com/*
// @match        *://*.copymanga.org/*
// @match        *://*.copymanga.net/*
// @match        *://*.copymanga.info/*
// @match        *://*.copymanga.site/*
// @match        *://*.copymanga.tv/*
// @match        *://*.mangacopy.com/*
// @match        *://*.copy20.com/*
// @match        *://*.2025copy.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// @license      MIT
// @homepageURL  https://github.com/caimttth3-eng/DDUserScript
// @supportURL   https://github.com/caimttth3-eng/DDUserScript/issues
// @downloadURL  https://raw.githubusercontent.com/caimttth3-eng/DDUserScript/main/copy-manga-progress.user.js
// @updateURL    https://raw.githubusercontent.com/caimttth3-eng/DDUserScript/main/copy-manga-progress.user.js
// ==/UserScript==

(function () {
  'use strict';

  const DATA_KEY = 'copy_manga_data_v2';
  const LEGACY_KEY = 'copy_manga_progress_v1';

  /* 内置放行域名（关键词命中即可）。本地 hosts 白名单仅在脚本已注入的站点上补充放行。 */
  const BUILTIN_HOST_RE = /(2026copy|2025copy|copymanga|mangacopy|copy20|manga2026|mangacopy\.cn)/i;

  /* ---------- 本地存储 ---------- */
  const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';

  function rawGet(key) {
    if (hasGM) return GM_getValue(key, '');
    return localStorage.getItem(key) || '';
  }
  function rawSet(key, val) {
    if (hasGM) GM_setValue(key, val);
    else localStorage.setItem(key, val);
  }

  // 结构：{ progress: { "<slug>": {chapterId,label,num,mode,updatedAt} }, hosts: ["example.com"] }
  function readAll() {
    let data = { progress: {}, hosts: [] };
    const raw = rawGet(DATA_KEY);
    if (raw) {
      try {
        const j = JSON.parse(raw);
        if (j && typeof j === 'object') {
          data.progress = j.progress || {};
          data.hosts = j.hosts || [];
        } else {
          data.progress = j;
        }
      } catch (e) { /* 损坏则重置 */ }
    }
    // 迁移旧版纯进度数据
    const legacy = rawGet(LEGACY_KEY);
    if (legacy) {
      try {
        const p = JSON.parse(legacy);
        if (p && typeof p === 'object') {
          for (const k in p) if (!data.progress[k]) data.progress[k] = p[k];
        }
      } catch (e) { }
    }
    return data;
  }

  function writeAll(data) {
    rawSet(DATA_KEY, JSON.stringify(data));
  }

  /* ---------- 域名放行 ---------- */
  function hostAllowed(hosts) {
    const h = location.hostname;
    if (BUILTIN_HOST_RE.test(h)) return true;
    return hosts.some(suf => h === suf || h.endsWith('.' + suf));
  }

  function normalizeHost(v) {
    let s = String(v || '').trim().toLowerCase();
    s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (s.startsWith('*.')) s = s.slice(2);
    s = s.replace(/^www\./, '');
    return s;
  }

  /* ---------- 路径解析（兼容 PC 与 H5） ----------
   * PC 目录:   /comic/<slug>
   * PC 阅读:   /comic/<slug>/chapter/<chapterId>
   * H5 目录:   /h5/details/comic/<slug>
   * H5 阅读:   /h5/comicContent/<slug>/<chapterId>
   */
  function parsePath() {
    const p = location.pathname;
    let m = p.match(/^\/comic\/([^/]+)(?:\/chapter\/([^/]+))?/);
    if (m) return { mode: 'pc', slug: m[1], chapterId: m[2] || null };
    m = p.match(/^\/h5\/details\/comic\/([^/]+)/);
    if (m) return { mode: 'h5', slug: m[1], chapterId: null };
    m = p.match(/^\/h5\/comicContent\/([^/]+)\/([^/]+)/);
    if (m) return { mode: 'h5', slug: m[1], chapterId: m[2] };
    return null;
  }

  function chapterUrl(path, slug, chapterId) {
    const base = location.origin;
    if (path.mode === 'h5') return base + '/h5/comicContent/' + slug + '/' + chapterId;
    return base + '/comic/' + slug + '/chapter/' + chapterId;
  }

  /* ---------- 章节名 / 话数解析 ----------
   * 标题格式：书名 - 章节名 - 站点名；面包屑：书名/章节名
   * 返回完整章节名 label，以及可比较的话数 num（番外等无序号章节为 null）
   */
  // 从章节名解析可比较的话数（番外等无序号章节为 null）
  function parseNum(name) {
    const m = String(name || '').match(/第?\s*(\d+(?:\.\d+)?)\s*[話话]/);
    return m ? parseFloat(m[1]) : null;
  }

  function extractChapter() {
    let name = '';
    const t = document.title || '';
    const parts = t.split(/\s+-\s+/);
    if (parts.length >= 3) name = parts[1].trim();

    const crumb = document.querySelector('h4.header, .breadcrumb, .crumb, .comicParticulars-title, h1, h2');
    if (!name && crumb) {
      const seg = crumb.textContent.split('/').pop();
      name = seg ? seg.trim() : '';
    }
    if (!name) name = t.trim();

    return { label: name, num: parseNum(name) };
  }

  // 是否允许用新记录覆盖旧记录
  // - 正文（有话数）之间：只保留更大话数，误点第一话不会回退
  // - 正文可覆盖旧番外；番外（无话数）以最近访问为准，可覆盖旧记录
  function shouldOverride(oldRec, num) {
    if (!oldRec) return true;
    if (num == null) return true;
    if (oldRec.num == null) return true;
    return num > oldRec.num + 1e-9;
  }

  /* ================= 阅读页：记录进度 ================= */
  function runReader(path) {
    if (!path.chapterId) return;
    const data = readAll();
    const oldRec = data.progress[path.slug] || null;

    const { label, num } = extractChapter();

    if (shouldOverride(oldRec, num)) {
      data.progress[path.slug] = {
        chapterId: path.chapterId,
        label: label || ('章节 ' + path.chapterId.slice(0, 4)),
        num: num,
        mode: path.mode,
        updatedAt: Date.now()
      };
      writeAll(data);
    }
  }

  /* ================= 详情页：小球 + 菜单 ================= */
  let ball = null;
  let menu = null;

  function buildMenu(path, rec) {
    if (menu) menu.remove();

    menu = document.createElement('div');
    menu.id = 'cm-progress-menu';
    Object.assign(menu.style, {
      position: 'fixed',
      left: '26px',
      top: '120px',
      minWidth: '180px',
      background: '#fff',
      borderRadius: '12px',
      boxShadow: '0 10px 30px rgba(0,0,0,.25)',
      padding: '8px',
      zIndex: '100000',
      fontFamily: 'system-ui, sans-serif',
      fontSize: '14px',
      color: '#333'
    });

    const itemStyle = {
      display: 'flex', alignItems: 'center', gap: '8px',
      padding: '10px 12px', borderRadius: '8px', cursor: 'pointer',
      whiteSpace: 'nowrap'
    };

    function addItem(icon, text, onClick) {
      const el = document.createElement('div');
      Object.assign(el.style, itemStyle);
      el.innerHTML = '<span>' + icon + '</span><span></span>';
      el.children[1].textContent = text;
      el.addEventListener('mouseenter', () => el.style.background = '#f2f3f5');
      el.addEventListener('mouseleave', () => el.style.background = 'transparent');
      el.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      menu.appendChild(el);
      return el;
    }

    // 1. 继续阅读（有记录才显示）
    if (rec && rec.chapterId) {
      addItem('▶', '继续阅读 ' + rec.label, () => {
        location.href = chapterUrl(path, path.slug, rec.chapterId);
      });
    }

    // 2. 添加域名
    addItem('➕', '添加域名', () => showHostInput());

    // 2b. 匹配规则说明
    addItem('❔', '匹配规则说明', showMatchHelp);

    // 3. 导出进度
    addItem('⬇', '导出进度（备份文件）', exportData);

    // 4. 导入进度
    addItem('⬆', '导入进度（恢复文件）', importData);

    // 5. 从线上浏览记录同步
    addItem('🔄', '从线上浏览记录同步', syncFromOnline);

    // 6. 关闭
    addItem('✕', '关闭菜单', closeMenu);

    document.body.appendChild(menu);
    return menu;
  }

  function showHostInput() {
    // 清掉普通条目，换成输入行
    menu.querySelectorAll('div').forEach(d => d.remove());

    const row = document.createElement('div');
    Object.assign(row.style, { display: 'flex', gap: '8px', padding: '6px 4px' });

    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = '例如 newexample.com';
    Object.assign(input.style, {
      flex: '1', padding: '8px 10px', border: '1px solid #ddd',
      borderRadius: '8px', fontSize: '14px', outline: 'none'
    });

    const ok = document.createElement('button');
    ok.textContent = '添加';
    Object.assign(ok.style, {
      border: 'none', borderRadius: '8px', padding: '8px 14px',
      background: '#ff7a59', color: '#fff', cursor: 'pointer', fontSize: '14px'
    });

    ok.addEventListener('click', () => {
      const host = normalizeHost(input.value);
      if (!host) return;
      const data = readAll();
      if (!data.hosts.includes(host)) {
        data.hosts.push(host);
        writeAll(data);
      }
      closeMenu();
      alert(
        '已把 ' + host + ' 存入本地白名单。\n\n' +
        '注意：浏览器只在脚本 @match 列出的站点注入脚本。若这是个全新域名，' +
        '还需在脚本头部 @match 区手动加上下面两行（油猴编辑脚本）：\n\n' +
        '// @match *://*.' + host + '/*\n' +
        '// @match *://' + host + '/*'
      );
    });

    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok.click(); });

    row.appendChild(input);
    row.appendChild(ok);
    menu.appendChild(row);
    input.focus();
  }

  function showMatchHelp() {
    alert(
      '域名匹配说明：\n\n' +
      '1. 脚本只在头部 @match 列出的站点注入（内置拷贝漫画相关域名已列好）。\n' +
      '2. 菜单「添加域名」把域名存入本地白名单，用于在已注入的站点上放行；' +
      '它不能让脚本自动跑到全新域名上。\n' +
      '3. 要在全新域名生效：油猴里编辑本脚本，在头部 @match 区加一行：\n' +
      '   // @match *://*.域名/*\n' +
      '   裸域再单独加一行：// @match *://域名/*'
    );
    closeMenu();
  }

  function exportData() {
    const data = readAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = '漫画进度备份_' + stamp + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    closeMenu();
  }

  function importData() {
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'application/json,.json';
    fileInput.addEventListener('change', () => {
      const f = fileInput.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const incoming = JSON.parse(reader.result);
          mergeImport(incoming);
        } catch (e) {
          alert('文件解析失败：不是有效的备份 JSON');
        }
      };
      reader.readAsText(f);
    });
    fileInput.click();
    closeMenu();
  }

  // 从线上账号浏览记录同步到本地：分页拉取历史，逐条合并（沿用只增不减规则）
  async function syncFromOnline() {
    const tok = (document.cookie.match(/token=([^;]+)/) || [])[1] || '';
    const data = readAll();
    const limit = 50;
    let offset = 0, total = 0, added = 0, updated = 0;

    try {
      while (true) {
        const resp = await fetch('/api/kb/web/browses?limit=' + limit + '&offset=' + offset + '&free_type=1', {
          headers: { 'authorization': 'Token ' + tok }
        });
        const json = await resp.json();
        const list = (json.results && json.results.list) || [];
        if (!list.length) break;

        for (const e of list) {
          const comic = e.comic || {};
          const slug = comic.path_word;
          const cid = e.last_chapter_id;
          const label = e.last_chapter_name || '';
          if (!slug || !cid) continue;
          const num = parseNum(label);
          const old = data.progress[slug];
          const rec = { chapterId: cid, label: label, num: num, mode: 'pc', updatedAt: Date.now() };
          if (!old) { data.progress[slug] = rec; added++; }
          else if (shouldOverride(old, num)) { data.progress[slug] = rec; updated++; }
          total++;
        }

        offset += list.length;
        if (list.length < limit) break;
      }
      writeAll(data);
      alert('线上同步完成：共 ' + total + ' 部，新增 ' + added + ' 部，更新 ' + updated + ' 部');
    } catch (err) {
      alert('线上同步失败：' + (err && err.message) + '（需先在本站点登录账号）');
    }
    closeMenu();
  }

  // 合并导入：进度只增不减（话数更大才覆盖），域名去重合并
  function mergeImport(incoming) {
    const data = readAll();
    const incProgress = incoming.progress || incoming; // 兼容纯进度对象
    const incHosts = incoming.hosts || [];

    if (incProgress && typeof incProgress === 'object') {
      for (const slug in incProgress) {
        const cur = data.progress[slug];
        const neu = incProgress[slug];
        if (!cur) {
          data.progress[slug] = neu;
        } else if (shouldOverride(cur, neu.num)) {
          data.progress[slug] = neu;
        }
      }
    }
    incHosts.forEach(h => {
      const nh = normalizeHost(h);
      if (nh && !data.hosts.includes(nh)) data.hosts.push(nh);
    });
    writeAll(data);
    alert('导入完成：共 ' + Object.keys(data.progress).length + ' 部漫画进度，' + data.hosts.length + ' 个域名白名单');
  }

  function closeMenu() {
    if (menu) { menu.remove(); menu = null; }
  }

  function placeMenuNear(anchor) {
    if (!menu || !anchor) return;
    const r = anchor.getBoundingClientRect();
    menu.style.left = Math.round(r.left) + 'px';
    menu.style.top = Math.round(r.bottom + 8) + 'px';
    menu.style.right = 'auto';
  }

  function toggleMenu(path, rec, anchor) {
    if (menu) { closeMenu(); return; }
    buildMenu(path, rec);
    placeMenuNear(anchor);
    // 点击菜单外部关闭
    setTimeout(() => {
      const onDoc = (e) => {
        if (menu && !menu.contains(e.target) && e.target !== ball) {
          closeMenu();
          document.removeEventListener('click', onDoc);
        }
      };
      document.addEventListener('click', onDoc);
    }, 0);
  }

  // 定位详情页书名标题元素（h6）
  function findTitleAnchor() {
    const box = document.querySelector('.comicParticulars-title');
    if (box) {
      const h = box.querySelector('h6');
      if (h && h.textContent.trim()) return h;
    }
    const h6s = [...document.querySelectorAll('h6')].filter(e => e.textContent.trim());
    return h6s[0] || null;
  }

  function runDetail(path) {
    const data = readAll();
    const rec = data.progress[path.slug];

    if (document.getElementById('cm-progress-ball')) return;

    let anchor = findTitleAnchor();

    ball = document.createElement('a');
    ball.id = 'cm-progress-ball';
    const labelText = rec ? rec.label : '';
    ball.title = rec ? ('上次看到 ' + rec.label + '，左键直达 / 右键菜单') : '阅读进度记忆 · 右键或点击打开菜单';
    ball.textContent = labelText || '⚙';
    ball.href = rec && rec.chapterId ? chapterUrl(path, path.slug, rec.chapterId) : '#';

    Object.assign(ball.style, {
      position: 'relative',
      marginLeft: '10px',
      maxWidth: '280px',
      padding: '6px 12px',
      borderRadius: '12px',
      background: rec
        ? 'linear-gradient(135deg,#ff6a6a,#ff9a56)'
        : 'linear-gradient(135deg,#6a8bff,#9a6aff)',
      color: '#fff',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      fontWeight: '700',
      fontSize: '14px',
      boxShadow: '0 4px 12px rgba(255,106,106,.4)',
      textDecoration: 'none',
      zIndex: '99999',
      cursor: 'pointer',
      lineHeight: '1.2',
      textAlign: 'center',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      verticalAlign: 'middle',
      transition: 'transform .15s ease, box-shadow .15s ease'
    });

    // 左键：有进度直达，无进度打开菜单
    ball.addEventListener('click', (e) => {
      if (rec && rec.chapterId) return; // 有记录，走默认跳转
      e.preventDefault();
      toggleMenu(path, rec, anchor);
    });
    // 右键：打开菜单
    ball.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleMenu(path, rec, anchor);
    });
    ball.addEventListener('mouseenter', () => {
      ball.style.transform = 'scale(1.08)';
    });
    ball.addEventListener('mouseleave', () => {
      ball.style.transform = '';
    });

    const style = document.createElement('style');
    style.textContent = `
      #cm-progress-ball::after{
        content:"";position:absolute;inset:-5px;border-radius:16px;
        border:2px solid rgba(255,154,86,.35);animation:cm-pulse 2s ease-out infinite;
        pointer-events:none;
      }
      @keyframes cm-pulse{
        0%{transform:scale(.95);opacity:.8;}
        70%{transform:scale(1.06);opacity:0;}
        100%{transform:scale(1.06);opacity:0;}
      }
    `;
    document.head.appendChild(style);

    // 附着到书名标题旁边；标题未就绪则轮询等待
    function attach(a) {
      a.style.display = 'inline-flex';
      a.style.alignItems = 'center';
      a.style.gap = '4px';
      a.appendChild(ball);
    }
    if (anchor) {
      attach(anchor);
    } else {
      let tries = 0;
      const timer = setInterval(() => {
        tries++;
        const a = findTitleAnchor();
        if (a) { anchor = a; attach(a); clearInterval(timer); }
        else if (tries > 30) { clearInterval(timer); document.body.appendChild(ball); }
      }, 100);
    }
  }

  /* ---------- 入口 ---------- */
  function main() {
    const data = readAll();
    if (!hostAllowed(data.hosts)) return;
    const path = parsePath();
    if (!path) return;
    if (path.chapterId) runReader(path);
    else runDetail(path);
  }

  main();
})();
