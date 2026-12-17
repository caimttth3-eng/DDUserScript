// ==UserScript==
// @name         X 图片查看器（B站评论区式）
// @name:en      X Image Viewer (Bilibili-style)
// @namespace    https://github.com/caimttth3-eng/DDUserScript
// @version      5.5.3
// @description  按 B 站评论区看图逻辑重制：点开先"适应屏幕"，点图片在适应/100% 之间切换，滚轮缩放、放大后按住拖动、← → 切换多图，点空白或 Esc 关闭。多图贴文增强：支持背景图渲染的查看器、背景图/多图层命中，X 自身切不动时按本地图片序列兜底翻页；混合媒体推文翻到视频时自动交回 X 播放器；举报/菜单等浮层点击不再误弹图层。
// @match        https://x.com/*
// @match        https://twitter.com/*
// @match        https://mobile.twitter.com/*
// @grant        none
// @run-at       document-end
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  if (window.__xizi_v5) return;
  window.__xizi_v5 = true;

  // 只清理本脚本旧实例残留（必须先确认自己不是重复注入，否则会把正在用的图层删掉）
  document.querySelectorAll('#xizi-layer,#xizi-style').forEach(function (el) { el.remove(); });

  var MIN_Z = 0.1;          // 最小缩放（相对原图像素）
  var MAX_Z = 8;            // 最大缩放
  var FIT_PAD = 0.92;       // 适应屏幕时最多占视口的 92%
  var TAP_SLOP = 6;         // 按下到抬起位移小于 6px 才算"点击"
  var CLOSE_GUARD = 350;    // 关闭后短暂忽略 click，避免同一手势又把它打开
  var MIN_PIC_PX = 50;      // 可点击图片的最小边（px）

  var CSS = [
    '#xizi-layer{position:fixed;inset:0;z-index:2147483647;display:none;background:rgba(8,8,10,.94);',
    'touch-action:none;overscroll-behavior:contain;user-select:none;-webkit-user-select:none;}',
    '#xizi-layer.xizi-on{display:block;}',
    '#xizi-stage{position:absolute;inset:0;overflow:hidden;}',
    '#xizi-img{position:absolute;left:50%;top:50%;max-width:none;max-height:none;display:block;',
    'transform-origin:50% 50%;will-change:transform;opacity:0;',
    'transition:transform .16s ease-out,opacity .12s ease-out;-webkit-user-drag:none;}',
    '#xizi-img.xizi-ready{opacity:1;}',
    '#xizi-loading{position:absolute;left:0;right:0;top:50%;transform:translateY(-50%);text-align:center;',
    'color:rgba(255,255,255,.65);font:13px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;',
    'letter-spacing:.08em;pointer-events:none;}',
    '.xizi-ui{position:fixed;z-index:2;margin:0;padding:0;border:0;display:flex;align-items:center;justify-content:center;',
    'width:44px;height:44px;border-radius:50%;background:rgba(255,255,255,.1);color:#fff;',
    'font:600 18px/1 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;cursor:pointer;',
    'transition:background .15s;backdrop-filter:blur(6px);}',
    '.xizi-ui:hover{background:rgba(255,255,255,.22);}',
    '#xizi-close{top:16px;right:16px;font-size:18px;}',
    '#xizi-prev,#xizi-next{top:50%;margin-top:-22px;font-size:26px;}',
    '#xizi-prev{left:16px;}#xizi-next{right:16px;}',
    '#xizi-bar{position:fixed;z-index:2;left:50%;bottom:20px;transform:translateX(-50%);display:flex;',
    'align-items:center;gap:2px;padding:5px;border-radius:999px;background:rgba(0,0,0,.5);backdrop-filter:blur(8px);}',
    '#xizi-bar .xizi-ui{position:static;width:auto;min-width:34px;height:34px;padding:0 8px;border-radius:999px;',
    'background:transparent;font-size:16px;}',
    '#xizi-bar .xizi-ui:hover{background:rgba(255,255,255,.16);}',
    '#xizi-pct{min-width:58px;font-size:13px;font-variant-numeric:tabular-nums;}',
    '#xizi-hint{position:fixed;z-index:3;left:50%;top:22px;transform:translateX(-50%);padding:8px 14px;',
    'border-radius:999px;background:rgba(0,0,0,.6);color:rgba(255,255,255,.92);white-space:nowrap;',
    'font:12px/1.4 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;',
    'opacity:0;transition:opacity .3s;pointer-events:none;}',
    '#xizi-hint.xizi-show{opacity:1;}'
  ].join('');

  var isOpen = false;
  var z = 1, tx = 0, ty = 0, fitZ = 1;
  var nw = 0, nh = 0;
  var loadedSrc = '';
  var dragging = false, moved = false, downOnImage = false;
  var activePointer = null, pointers = {}, pinch = null;
  var downX = 0, downY = 0, startTx = 0, startTy = 0;
  var lastCloseAt = 0;
  var srcQueue = [], srcPos = 0;
  var transTimer = null;
  var navBusy = false;
  var watchTimer = null, missingCount = 0;
  var srcList = [], srcIdx = -1;   // 查看器里能收集到的图片序列，X 自己切不动时用它兜底

  var layer, stage, pic, pctEl, navPrev, navNext, loadingEl, hintEl;
  var hintShown = false, hintTimer = null;

  /* ---------------- 基础尺寸 ---------------- */

  function vw() {
    if (layer) { var w = layer.clientWidth; if (w) return w; }
    return window.innerWidth;
  }

  function vh() {
    if (layer) { var h = layer.clientHeight; if (h) return h; }
    return window.innerHeight;
  }

  function minZ() { return Math.min(MIN_Z, fitZ * 0.5); }

  function clampZ(v) { return Math.min(MAX_Z, Math.max(minZ(), v)); }

  /* ---------------- 变换 ---------------- */

  // 图片布局尺寸 = 原图像素；视觉尺寸 = 布局尺寸 × z。
  // 中心点固定在视口中心 + (tx, ty)，scale 以图片中心为原点，数学上最直观。
  function apply() {
    if (!pic) return;
    pic.style.transform =
      'translate(-50%,-50%) translate(' + tx + 'px,' + ty + 'px) scale(' + z + ')';
  }

  function updatePct() {
    if (!pctEl) return;
    // 适应屏幕时显示"适应"，放大后显示百分比，避免一打开就看到 28% 这种像出错的数字
    pctEl.textContent = Math.abs(z - fitZ) < 0.002 ? '适应' : Math.round(z * 100) + '%';
  }

  function syncCursor() {
    if (!pic) return;
    if (dragging && moved) pic.style.cursor = 'grabbing';
    else if (z > fitZ + 0.002) pic.style.cursor = 'grab';
    else pic.style.cursor = 'zoom-in';
  }

  // 拖动/滚轮时关掉过渡，点击缩放时保留，才有 B 站那种"顺滑放大"的手感
  function noTransition() {
    if (!pic) return;
    pic.style.transition = 'none';
    if (transTimer) clearTimeout(transTimer);
    transTimer = setTimeout(function () {
      transTimer = null;
      if (pic) pic.style.transition = '';
    }, 160);
  }

  // 点击缩放这种"一次性动作"要有过渡；拖动/滚轮则必须即时跟手
  function enableTransition() {
    if (!pic) return;
    if (transTimer) { clearTimeout(transTimer); transTimer = null; }
    pic.style.transition = 'transform .16s ease-out';
  }

  function recomputeFit() {
    if (!nw || !nh) return;
    // 不放大超过原图（避免糊），但保证整张图在屏幕内
    fitZ = Math.min(1, vw() * FIT_PAD / nw, vh() * FIT_PAD / nh);
  }

  // 放大后把图片约束在视口内：小的一边永远居中，大的一边拖到边缘为止
  function clampPan() {
    var maxX = Math.max(0, (nw * z - vw()) / 2);
    var maxY = Math.max(0, (nh * z - vh()) / 2);
    tx = Math.min(maxX, Math.max(-maxX, tx));
    ty = Math.min(maxY, Math.max(-maxY, ty));
  }

  // 以视口坐标 (cx, cy) 为锚点缩放
  function zoomAt(cx, cy, nz) {
    var q = nz / z;
    var ox = cx - vw() / 2;
    var oy = cy - vh() / 2;
    tx = ox - q * (ox - tx);
    ty = oy - q * (oy - ty);
    z = nz;
    clampPan();
    apply();
    updatePct();
    syncCursor();
  }

  function zoomStep(f) {
    if (!isOpen || !nw) return;
    enableTransition();
    zoomAt(vw() / 2, vh() / 2, clampZ(z * f));
  }

  function fitToScreen() {
    if (!isOpen || !nw) return;
    z = fitZ; tx = 0; ty = 0;
    enableTransition();
    apply(); updatePct(); syncCursor();
  }

  // B 站逻辑：点图 = 适应屏幕 ↔ 实际像素（本来就没被缩小的话就放大到 2 倍）
  function toggleZoom() {
    if (!nw) return;
    enableTransition();
    if (z > fitZ + 0.002) {
      fitToScreen();
      return;
    }
    // 已经是 1:1（没被缩小）才放大到 2 倍，否则一律回到 100% 实际像素
    z = clampZ(fitZ < 0.995 ? 1 : Math.min(MAX_Z, fitZ * 2));
    tx = 0; ty = 0;
    apply(); updatePct(); syncCursor();
  }

  /* ---------------- 打开/关闭图层 ---------------- */

  // 第一次打开给一句操作提示，之后不再出现
  function showHint() {
    if (hintShown || !hintEl) return;
    hintShown = true;
    hintEl.classList.add('xizi-show');
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = setTimeout(function () {
      hintTimer = null;
      if (hintEl) hintEl.classList.remove('xizi-show');
    }, 3000);
  }

  // srcOrEl 可以是字符串地址，也可以是 X 查看器里的图片元素
  function openViewer(srcOrEl) {
    ensureLayer();
    // 收走底层输入框焦点，否则在回复框里按方向键/空格会串到 X 的输入框
    try {
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    } catch (e) { /* 忽略 */ }
    isOpen = true;
    layer.classList.add('xizi-on');
    loadPic(srcOrEl);
    refreshSrcList();
    syncNav();
    showHint();
    startWatch();
  }

  function closeViewer() {
    if (!isOpen) return;
    isOpen = false;
    layer.classList.remove('xizi-on');
    pic.classList.remove('xizi-ready');
    dragging = false; moved = false; downOnImage = false;
    activePointer = null; pointers = {}; pinch = null;
    if (loadingEl) loadingEl.style.display = 'none';
    if (hintEl) hintEl.classList.remove('xizi-show');
    if (hintTimer) { clearTimeout(hintTimer); hintTimer = null; }
    lastCloseAt = Date.now();
    stopWatch();
  }

  function loadPic(srcOrEl) {
    var src = '';
    try {
      src = typeof srcOrEl === 'string'
        ? srcOrEl
        : (srcOrEl.currentSrc || srcOrEl.src || '');
    } catch (e) { src = ''; }
    if (!src) return;
    var list = variants(src);
    var first = list[0] || src;

    // 同一张图再次打开：X 的 img 是同一个元素，换 src 不会触发 load，
    // 这里直接把已解码的图重新"适应屏幕"一次，否则会黑屏。
    if (first && first === loadedSrc && pic.naturalWidth > 0) {
      onPicLoad();
      return;
    }

    srcQueue = list;
    srcPos = 0;
    nw = 0; nh = 0;
    z = 1; tx = 0; ty = 0; fitZ = 1;
    pic.classList.remove('xizi-ready');
    pic.style.width = '';
    pic.style.height = '';
    if (loadingEl) {
      loadingEl.textContent = '加载中…';
      loadingEl.style.display = 'block';
    }
    noTransition();
    apply();
    updatePct();
    pic.src = first;
  }

  function onPicLoad() {
    nw = pic.naturalWidth || 0;
    nh = pic.naturalHeight || 0;
    if (!nw || !nh) return;
    loadedSrc = pic.src;
    pic.style.width = nw + 'px';
    pic.style.height = nh + 'px';
    recomputeFit();
    z = fitZ; tx = 0; ty = 0;
    noTransition();
    apply();
    updatePct();
    syncCursor();
    if (loadingEl) loadingEl.style.display = 'none';
    pic.classList.add('xizi-ready');
    console.log('[XZoom] 图片就绪 ' + nw + 'x' + nh + '，适应比例 ' + fitZ.toFixed(3));
  }

  function onPicError() {
    if (srcPos + 1 < srcQueue.length) {
      srcPos++;
      pic.src = srcQueue[srcPos];
      return;
    }
    if (loadingEl) {
      loadingEl.textContent = '图片加载失败，点击空白处或按 Esc 关闭';
      loadingEl.style.display = 'block';
    }
  }

  function onResize() {
    if (!isOpen || !nw) return;
    var wasFit = Math.abs(z - fitZ) < 0.002;
    recomputeFit();
    if (wasFit) { z = fitZ; tx = 0; ty = 0; }
    clampPan();
    apply(); updatePct(); syncCursor();
  }

  /* ---------------- 指针：拖动 / 缩放 / 点击 ---------------- */

  function pointerList() {
    return Object.keys(pointers)
      .map(Number)
      .sort(function (a, b) { return a - b; })
      .map(function (id) { return pointers[id]; });
  }

  function startPinch() {
    var pts = pointerList();
    if (pts.length < 2) return;
    var a = pts[0], b = pts[1];
    pinch = {
      dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      z: z, tx: tx, ty: ty,
      m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    };
  }

  function movePinch() {
    var pts = pointerList();
    if (!pinch || pts.length < 2) return;
    var a = pts[0], b = pts[1];
    var m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    var d = Math.hypot(a.x - b.x, a.y - b.y);
    var nz = clampZ(pinch.z * (d / pinch.dist));
    var q = nz / pinch.z;
    // 起始中点下的像素，缩放/移动后仍落在当前中点
    var ux = pinch.m0.x - vw() / 2 - pinch.tx;
    var uy = pinch.m0.y - vh() / 2 - pinch.ty;
    z = nz;
    tx = (m.x - vw() / 2) - q * ux;
    ty = (m.y - vh() / 2) - q * uy;
    clampPan();
    apply(); updatePct(); syncCursor();
  }

  function onDown(e) {
    if (!isOpen) return;
    // 工具栏/关闭/切图按钮交给各自的 click 处理，不参与拖动
    if (e.target && e.target.closest && e.target.closest('.xizi-ui')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    e.preventDefault();
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    try { layer.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }

    if (Object.keys(pointers).length >= 2) {
      dragging = false;
      activePointer = null;
      moved = true;                 // 双指操作后松手不能当成"点击"
      startPinch();
      noTransition();
      return;
    }

    dragging = true;
    moved = false;
    downOnImage = (e.target === pic);
    activePointer = e.pointerId;
    downX = e.clientX; downY = e.clientY;
    startTx = tx; startTy = ty;
    noTransition();
  }

  function onMove(e) {
    if (!pointers[e.pointerId]) return;
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };

    if (pinch) { movePinch(); return; }
    if (!dragging || e.pointerId !== activePointer) return;

    var dx = e.clientX - downX;
    var dy = e.clientY - downY;
    if (!moved && Math.hypot(dx, dy) > TAP_SLOP) {
      moved = true;
      syncCursor();
    }
    // 适应屏幕状态下拖动无效（B 站也是：没放大时拖不动）
    if (!moved || z <= fitZ + 0.002) return;

    tx = startTx + dx;
    ty = startTy + dy;
    clampPan();
    noTransition();
    apply();
  }

  function onUp(e) {
    if (!pointers[e.pointerId]) return;
    delete pointers[e.pointerId];
    try {
      if (layer && layer.hasPointerCapture && layer.hasPointerCapture(e.pointerId)) {
        layer.releasePointerCapture(e.pointerId);
      }
    } catch (err) { /* 忽略 */ }

    var rest = Object.keys(pointers);

    if (pinch) {
      pinch = null;
      if (rest.length === 1) {
        // 双指变单指：以剩下那根手指为新起点继续拖，避免图片跳一下
        var only = pointers[rest[0]];
        dragging = true;
        moved = true;
        activePointer = Number(rest[0]);
        downX = only.x; downY = only.y;
        startTx = tx; startTy = ty;
      } else {
        dragging = false;
        activePointer = null;
      }
      syncCursor();
      return;
    }

    if (e.pointerId === activePointer) {
      dragging = false;
      activePointer = null;
      syncCursor();
      if (moved) return;
      // 轻点：点图片 = 缩放切换；点空白 = 关闭
      if (downOnImage) toggleZoom();
      else closeViewer();
    }
  }

  function onWheel(e) {
    if (!isOpen) return;
    e.preventDefault();
    if (!nw) return;
    noTransition();
    var nz = clampZ(z * (e.deltaY > 0 ? 1 / 1.12 : 1.12));
    if (nz === z) return;
    zoomAt(e.clientX, e.clientY, nz);
  }

  /* ---------------- 查看器定位（多图贴的关键部分） ---------------- */

  // X 的图片查看器根节点在不同版式/不同图片数量下不唯一，这里统一识别：
  // 老版是 [data-testid="photo-viewer"] / [data-testid="swipe-to-dismiss"]；
  // 新版改成全屏 [role="dialog"]（没有 data-testid，里面是 [role="group"]→[role="list"]→[role="listitem"] 轮播）。
  // [role="dialog"] / [aria-modal="true"] 同时被举报弹窗、登录框复用，所以只有"全屏铺开 + 里面真有媒体"
  // 才算图片查看器；举报弹窗是居中小窗，到不了 80%。
  function isViewerRoot(el) {
    if (!el || el.nodeType !== 1) return false;
    var tid = el.getAttribute('data-testid');
    if (tid === 'swipe-to-dismiss' || tid === 'photo-viewer') return true;
    if (el.getAttribute('role') !== 'dialog' && el.getAttribute('aria-modal') !== 'true') return false;
    var r = rectOf(el);
    var w = window.innerWidth, h = window.innerHeight;
    if (r.width < w * 0.8 || r.height < h * 0.8) return false;
    return !!el.querySelector('img[src*="pbs.twimg.com/media"], video');
  }

  var ROOT_SELS = [
    '[data-testid="swipe-to-dismiss"]',
    '[data-testid="photo-viewer"]',
    '[role="dialog"]',
    '[aria-modal="true"]'
  ];

  function viewerRoots() {
    var out = [];
    for (var i = 0; i < ROOT_SELS.length; i++) {
      var list = document.querySelectorAll(ROOT_SELS[i]);
      for (var j = 0; j < list.length; j++) {
        var el = list[j];
        if (!isViewerRoot(el)) continue;
        if (out.indexOf(el) === -1) out.push(el);
      }
    }
    return out;
  }

  function viewerRoot() {
    var r = viewerRoots();
    return r.length ? r[0] : null;
  }

  function inViewer(el) {
    var roots = viewerRoots();
    for (var i = 0; i < roots.length; i++) {
      if (roots[i].contains(el)) return true;
    }
    return false;
  }

  // 只有"真的在图片查看器里"才接管点击。
  // [role="dialog"] / [aria-modal="true"] 在 X 里被举报弹窗、登录弹窗、菜单全都复用，
  // 只按这些选择器判断会把举报弹窗里的一次普通点击当成"点图片"，直接弹出图层。
  function photoViewerOpen() {
    if (/\/photo\/\d+/.test(location.pathname)) return true;
    if (/\/video\/\d+/.test(location.pathname)) return false;
    // 地址没变时（就地弹出的查看器）按"存在真正的查看器根"判断
    return viewerRoots().length > 0;
  }

  // 点击落在"浮层 UI"里（举报弹窗、⋯ 菜单、确认面板、登录框等），一律放行。
  // 这些浮层的项目常常正好盖在底下的图片上，不排除的话点"举报原因"就会弹出图层。
  function inOtherDialog(el) {
    if (!el || !el.closest) return false;
    var d = el.closest('[role="dialog"], [aria-modal="true"]');
    // 图片查看器自己（含新版全屏 dialog）不算浮层 UI
    if (d) return !isViewerRoot(d);
    return !!el.closest(
      '[role="menu"], ' +
      '[data-testid*="Dropdown"], [data-testid*="dropdown"], ' +
      '[data-testid*="Sheet"], [data-testid*="Dialog"], [data-testid*="dialog"]'
    );
  }

  // 点击目标本身是控件（按钮/链接/菜单项/选项/可聚焦项）时，一律不接管。
  // 这是比"按浮层选择器排除"更普适的一道门：X 的举报项、菜单项、确认按钮都是 button，
  // 不管它挂在什么容器里，点它都不该被当成点图片。
  function isInteractiveUI(el) {
    if (!el || !el.closest) return false;
    var hit = el.closest(
      'button, a[href], [role="button"], [role="tab"], [role="menuitem"], ' +
      '[role="option"], [role="listbox"], [role="combobox"], [role="switch"], ' +
      '[role="checkbox"], [role="radio"], [tabindex]:not([tabindex="-1"])'
    );
    if (!hit) return false;
    // 图片查看器里包裹图片的透明容器也常常是 role="button"，这种要放行给下面的逻辑
    var inner = hit.querySelector && hit.querySelector('img[src*="pbs.twimg.com/media"]');
    if (inner && areaOf(inner) >= window.innerWidth * window.innerHeight * 0.15) return false;
    // 整屏大小的可点区域（查看器的滑动层）同样不算 UI
    var r2 = rectOf(hit);
    if (r2.width >= window.innerWidth * 0.95 && r2.height >= window.innerHeight * 0.95 &&
        hit.getAttribute('role') === 'button' && !/BUTTON|A/.test(hit.tagName)) return false;
    return true;
  }

  function isMediaUrl(s) {
    return /pbs\.twimg\.com\/media/.test(s || '');
  }

  function imgSrc(el) {
    try { return el.currentSrc || el.src || ''; } catch (e) { return ''; }
  }

  // 有些版式里可见画面是父容器的 background-image 画的，img 只是承载地址甚至不存在。
  function bgUrl(el) {
    var bi = '';
    try { bi = getComputedStyle(el).backgroundImage || ''; } catch (e) { return ''; }
    if (!bi || bi === 'none') return '';
    var m = /url\(["']?([^"')]+)["']?\)/.exec(bi);
    if (!m) return '';
    var u = m[1].split('"').join('');
    return isMediaUrl(u) ? u : '';
  }

  function rectOf(el) {
    if (!el || !el.getBoundingClientRect) return { width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 };
    return el.getBoundingClientRect();
  }

  function areaOf(el) {
    var r = rectOf(el);
    return r.width * r.height;
  }

  function isVideoRelated(img) {
    var src = imgSrc(img);
    if (/tweet_video_thumb|ext_tw_video|amplify_video|video_thumb|\.mp4/i.test(src)) return true;
    if (img.closest && img.closest('[data-testid="videoComponent"], [data-testid="videoPlayer"], [data-testid="videoPlayerContainer"], [data-testid="video"], video')) return true;
    return false;
  }

  function isCandidate(img) {
    if (!img || img.tagName !== 'IMG') return false;
    var src = imgSrc(img);
    if (!isMediaUrl(src)) return false;
    if (isVideoRelated(img)) return false;
    var cs = getComputedStyle(img);
    // 注意：X 的查看器图片常常是 opacity:0 —— 可见画面由父容器渲染，
    // img 只是用来承载地址。按 opacity 排除会把真正要看的那张图滤掉。
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    var r = rectOf(img);
    if (r.width < MIN_PIC_PX || r.height < MIN_PIC_PX) return false;
    return true;
  }

  function maxPicArea() {
    var imgs = document.querySelectorAll('img[src*="pbs.twimg.com"]');
    var max = 0;
    for (var i = 0; i < imgs.length; i++) {
      if (!isCandidate(imgs[i])) continue;
      var a = areaOf(imgs[i]);
      if (a > max) max = a;
    }
    return max;
  }

  // 元素祖先链的有效不透明度。多图贴里 X 常常把几张图同时留在 DOM 中、
  // 只靠外层容器的 opacity 切换当前那张；尺寸完全一样时只有这个信号能区分。
  // 注意只看祖先、不看元素自身 —— X 的查看器图片自身常常就是 opacity:0（画面由父层画）。
  function opacityOf(el) {
    var v = 1, node = el && el.parentElement;
    for (var i = 0; i < 4 && node && node.nodeType === 1; i++) {
      var cs = getComputedStyle(node);
      var o = parseFloat(cs.opacity || '1');
      if (isNaN(o)) o = 1;
      v *= o;
      node = node.parentElement;
    }
    return v;
  }

  // 查看器里所有可用图片，按"当前正在看"的可能性排序：
  // 1) 不透明度高（多图切换的可靠信号）
  // 2) 面积大
  // 3) 离视口中心近
  function viewerCandidates() {
    var roots = viewerRoots();
    var out = [];
    if (!roots.length) return out;
    var cx = vw() / 2, cy = vh() / 2;
    for (var i = 0; i < roots.length; i++) {
      var imgs = roots[i].querySelectorAll('img');
      for (var k = 0; k < imgs.length; k++) {
        var im = imgs[k];
        var s = imgSrc(im);
        if (!isMediaUrl(s) || isVideoRelated(im)) continue;
        var r = rectOf(im);
        if (r.width < MIN_PIC_PX || r.height < MIN_PIC_PX) continue;
        out.push({
          el: im,
          src: s,
          area: r.width * r.height,
          op: opacityOf(im),
          dist: Math.hypot((r.left + r.right) / 2 - cx, (r.top + r.bottom) / 2 - cy)
        });
      }
    }
    out.sort(function (a, b) {
      if (Math.abs(a.op - b.op) > 0.05) return b.op - a.op;
      if (a.area > b.area * 1.08) return -1;
      if (b.area > a.area * 1.08) return 1;
      return a.dist - b.dist;
    });
    return out;
  }

  function currentViewer() {
    var list = viewerCandidates();
    return list.length ? list[0] : null;
  }

  // X 桌面版切图会把地址换成 /photo/序号（视频是 /video/序号），这是比 DOM 更权威的进度信号
  function mediaIndex() {
    var m = /\/?(photo|video)\/(\d+)/.exec(location.pathname);
    return m ? parseInt(m[2], 10) : 0;
  }

  function photoIndex() { return mediaIndex(); }

  // 当前查看器翻到的是不是视频（混合媒体推文里视频和图片在同一个查看器里排队）
  function viewerShowsVideo() {
    if (/\/video\/\d+/.test(location.pathname)) return true;
    var roots = viewerRoots();
    for (var i = 0; i < roots.length; i++) {
      if (!roots[i].querySelector('video, [data-testid="videoPlayer"]')) continue;
      var v = roots[i].querySelector('video');
      if (v) {
        var r = rectOf(v);
        if (r.width >= 200 && r.height >= 200) return true;
      }
    }
    return false;
  }

  // 收集查看器里所有图片地址（含底部缩略图条 / 预加载的相邻图），按文档顺序去重。
  // 这是"X 自己切不动时"的本地兜底序列：只依赖一次点击能翻过去，不依赖某张图是否已解码。
  function collectViewerSrcs() {
    var roots = viewerRoots();
    var out = [], keys = [];
    if (!roots.length) return out;
    for (var i = 0; i < roots.length; i++) {
      var imgs = roots[i].querySelectorAll('img');
      for (var k = 0; k < imgs.length; k++) {
        var im = imgs[k];
        var s = imgSrc(im);
        if (!isMediaUrl(s) || isVideoRelated(im)) continue;
        var r = rectOf(im);
        if (r.width < 16 || r.height < 16) continue;
        var key = keyOfSrc(s);
        if (keys.indexOf(key) !== -1) continue;
        keys.push(key);
        out.push({ key: key, src: s });
      }
    }
    return out;
  }

  function refreshSrcList() {
    srcList = collectViewerSrcs();
    srcIdx = -1;
    var k = keyOfSrc(loadedSrc);
    for (var i = 0; i < srcList.length; i++) {
      if (srcList[i].key === k) { srcIdx = i; break; }
    }
    return srcList;
  }

  // 纯本地翻一张（不碰 X），保证界面上永远有反馈，不会"卡住不动"
  function localStep(dir) {
    if (srcList.length < 2) return false;
    var i = srcIdx;
    if (i < 0) i = 0;
    var n = i + dir;
    if (n < 0) n = srcList.length - 1;
    if (n >= srcList.length) n = 0;
    if (n === i) return false;
    var t = srcList[n];
    if (!t) return false;
    loadPic(t.src);
    srcIdx = n;
    return true;
  }

  function flashHint(text) {
    if (!hintEl) return;
    hintEl.textContent = text;
    hintEl.classList.add('xizi-show');
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = setTimeout(function () {
      hintTimer = null;
      if (hintEl) {
        hintEl.classList.remove('xizi-show');
        hintEl.textContent = '点击图片放大 · 滚轮缩放 · 拖动查看 · 点空白关闭';
      }
    }, 2200);
  }

  // 点击坐标处到底命中了哪张图：img → 元素自身 → 背景图 → 查看器当前图。
  // 注意：控件（按钮/视频）只记为"疑似"，等整条元素栈扫完再决定 —— 多图贴里
  // X 会给每张图外面套一层 role="button"，过早 return 会把真图也一起挡掉。
  function findPicAt(x, y) {
    var stack = document.elementsFromPoint
      ? document.elementsFromPoint(x, y)
      : [document.elementFromPoint(x, y)];
    var hitImg = null, hitBg = '', hasControl = false;

    for (var i = 0; i < stack.length; i++) {
      var el = stack[i];
      if (!el || el.nodeType !== 1) continue;

      if (el.tagName === 'IMG') {
        var s = imgSrc(el);
        if (isMediaUrl(s) && !isVideoRelated(el)) {
          var r = rectOf(el);
          if (r.width >= MIN_PIC_PX && r.height >= MIN_PIC_PX) { hitImg = el; break; }
        }
        continue;
      }

      if (!hitBg) {
        var b = bgUrl(el);
        if (b) {
          var rb = rectOf(el);
          if (rb.width >= MIN_PIC_PX && rb.height >= MIN_PIC_PX) hitBg = b;
        }
      }

      if (el.closest && el.closest('button, [role="button"], video, [data-testid*="video"]')) {
        hasControl = true;
      }
    }

    if (hitImg) {
      // 结构上确认不了归属，就用"它是不是屏幕上最大的那张图"兜底：
      // 查看器里的图一定最大；点黑边时命中的时间线缩略图则远小于它。
      if (!inViewer(hitImg) && areaOf(hitImg) < maxPicArea() * 0.6) return null;
      // 多图叠放时命中的是最上层那张（往往是隐藏的第 4 张），它的祖先不透明度很低，
      // 这种要换成查看器里当前真正可见的那张，否则会点 A 打开 B。
      if (opacityOf(hitImg) < 0.05) {
        var cv = currentViewer();
        if (cv && cv.src) return cv.src;
      }
      return imgSrc(hitImg);
    }

    if (hasControl && !hitBg) return null;
    if (hitBg) return hitBg;

    // 兜底：点在了查看器当前图的实际绘制区域内（多图贴里有透明层/自定义渲染时命中不到 img），
    // 也照样放大，避免"点了完全没反应"。
    // 但这条只对"确实点在查看器内部"的点击生效：浮层（举报/菜单）虽然也压在图上，
    // 它属于 body 层、不在查看器根内，不能借这条兜底把图层弹出来。
    var top = stack.length ? stack[0] : null;
    if (!top || !inViewer(top)) return null;

    var cur = currentViewer();
    if (cur) {
      var rc = rectOf(cur.el);
      if (x >= rc.left && x <= rc.right && y >= rc.top && y <= rc.bottom) return cur.src;
    }

    return null;
  }

  function keyOfSrc(s) {
    try { return new URL(s, location.href).pathname; } catch (e) { return s || ''; }
  }

  /* ---------------- 多图切换（复用 X 查看器自带的左右按钮） ---------------- */

  function findNav(dir) {
    var roots = viewerRoots();
    var re = dir > 0 ? /next|下一|后一张/i : /prev|previous|上一|前一张/i;
    for (var r = 0; r < roots.length; r++) {
      var root = roots[r];
      var btns = root.querySelectorAll('button,[role="button"],a');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        var label = (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('data-testid') || '');
        if (!label.replace(/\s+/g, ' ').trim()) continue;
        if (!re.test(label)) continue;
        var rect = rectOf(b);
        if (rect.width < 8 || rect.height < 8) continue;
        return b;
      }
    }
    return null;
  }

  function syncNav() {
    if (!navPrev || !navNext) return;
    navPrev.style.display = findNav(-1) ? 'flex' : 'none';
    navNext.style.display = findNav(1) ? 'flex' : 'none';
  }

  // 找不到 X 的箭头按钮时，直接把方向键送给 X 的查看器（临时放行我们自己的拦截）
  function sendKeyToX(dir) {
    window.__xiziBypass = true;
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: dir > 0 ? 'ArrowRight' : 'ArrowLeft',
        code: dir > 0 ? 'ArrowRight' : 'ArrowLeft',
        bubbles: true,
        cancelable: true
      }));
    } catch (e) { /* 忽略 */ }
    setTimeout(function () { window.__xiziBypass = false; }, 0);
  }

  // 直接点 X 的下一张/上一张按钮，再等查看器里"当前那张图"换成新地址后同步到我们的图层。
  // 多图贴的特征：几张图同时在 DOM 里且尺寸相同，切图只改 opacity ——
  // 所以这里比较的是"当前候选图"而不是"全页最大图"。
  // X 在最后一张 / 遇到视频 / 自己卡住时不会换图，2.4s 后改用本地图片序列兜底，
  // 保证箭头点了永远有反应（这就是"切到第四张就卡住"的修法）。
  function go(dir, keyboardOnly) {
    if (!isOpen || navBusy) return;
    refreshSrcList();
    var beforeKey = keyOfSrc(loadedSrc);
    var beforeIdx = photoIndex();

    navBusy = true;
    // keyboardOnly：方向键已经由 X 自己的查看器先处理过了（它的监听挂在 window 捕获上，比我们早），
    // 这里再点一次它的按钮就会一次跳两张，所以只等它换图、跟着同步，不再点。
    if (!keyboardOnly) {
      var btn = findNav(dir);
      if (btn) {
        try { btn.click(); } catch (err) { navBusy = false; return; }
      } else {
        sendKeyToX(dir);
      }
    }

    var t0 = Date.now();
    var timer = setInterval(function () {
      if (!isOpen || !navBusy) { clearInterval(timer); navBusy = false; return; }
      // 混合媒体推文里视频和图片排在同一条链上，翻到视频时 overlay 显示不了视频，
      // 直接把控制权交回 X 的播放器，避免黑屏卡死（这是这条推文报的问题）。
      if (viewerShowsVideo()) {
        clearInterval(timer);
        navBusy = false;
        console.log('[XZoom] 这一张是视频，已交回 X 播放器');
        closeViewer();
        return;
      }
      var cand = currentViewer();
      if (cand && cand.src && keyOfSrc(cand.src) !== beforeKey) {
        clearInterval(timer);
        navBusy = false;
        loadPic(cand.src);
        refreshSrcList();
        syncNav();
        return;
      }
      if (Date.now() - t0 > 2400) {
        clearInterval(timer);
        navBusy = false;
        if (viewerShowsVideo()) { closeViewer(); return; }
        if (localStep(dir)) {
          syncNav();
          flashHint('X 未响应，已按本地图片顺序切到下一张');
        } else if (photoIndex() !== beforeIdx) {
          flashHint('页面已翻页，这一张暂时加载不出来');
        } else {
          flashHint('这已经是最后一张（或该张为视频）');
        }
      }
    }, 100);
  }

  /* ---------------- 原图地址 ---------------- */

  function sizedUrl(src, name) {
    try {
      var u = new URL(src, location.href);
      if (!/^https?:$/.test(u.protocol)) return src;
      u.searchParams.set('name', name);
      return u.href;
    } catch (e) {
      return src;
    }
  }

  function variants(src) {
    var out = [];
    ['orig', '4096x4096', 'large'].forEach(function (n) {
      var u = sizedUrl(src, n);
      if (out.indexOf(u) === -1) out.push(u);
    });
    if (out.indexOf(src) === -1) out.push(src);
    return out;
  }

  /* ---------------- 构建图层 ---------------- */

  function mkBtn(text, title, id) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'xizi-ui';
    b.textContent = text;
    b.title = title;
    b.setAttribute('aria-label', title);
    if (id) b.id = id;
    return b;
  }

  function ensureLayer() {
    if (layer) return;

    var st = document.createElement('style');
    st.id = 'xizi-style';
    st.textContent = CSS;
    document.head.appendChild(st);

    layer = document.createElement('div');
    layer.id = 'xizi-layer';

    stage = document.createElement('div');
    stage.id = 'xizi-stage';

    pic = document.createElement('img');
    pic.id = 'xizi-img';
    pic.alt = '';
    pic.draggable = false;
    pic.addEventListener('load', onPicLoad);
    pic.addEventListener('error', onPicError);

    loadingEl = document.createElement('div');
    loadingEl.id = 'xizi-loading';
    loadingEl.textContent = '加载中…';
    loadingEl.style.display = 'none';

    hintEl = document.createElement('div');
    hintEl.id = 'xizi-hint';
    hintEl.textContent = '点击图片放大 · 滚轮缩放 · 拖动查看 · 点空白关闭';

    stage.appendChild(pic);
    stage.appendChild(loadingEl);
    layer.appendChild(hintEl);

    var closeBtn = mkBtn('✕', '关闭（Esc）', 'xizi-close');
    closeBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      closeViewer();
    });

    navPrev = mkBtn('‹', '上一张（←）', 'xizi-prev');
    navPrev.addEventListener('click', function (e) {
      e.stopPropagation();
      go(-1);
    });

    navNext = mkBtn('›', '下一张（→）', 'xizi-next');
    navNext.addEventListener('click', function (e) {
      e.stopPropagation();
      go(1);
    });

    var bar = document.createElement('div');
    bar.id = 'xizi-bar';
    var minus = mkBtn('−', '缩小（-）');
    var plus = mkBtn('+', '放大（+）');
    pctEl = mkBtn('适应', '回到适应屏幕（0）', 'xizi-pct');
    var one = mkBtn('1:1', '实际像素（100%）');

    minus.addEventListener('click', function (e) { e.stopPropagation(); zoomStep(1 / 1.3); });
    plus.addEventListener('click', function (e) { e.stopPropagation(); zoomStep(1.3); });
    pctEl.addEventListener('click', function (e) { e.stopPropagation(); fitToScreen(); });
    one.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!nw) return;
      z = clampZ(1); tx = 0; ty = 0;
      enableTransition();
      apply(); updatePct(); syncCursor();
    });

    [minus, pctEl, plus, one].forEach(function (b) { bar.appendChild(b); });

    layer.appendChild(stage);
    layer.appendChild(closeBtn);
    layer.appendChild(navPrev);
    layer.appendChild(navNext);
    layer.appendChild(bar);

    layer.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    layer.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('resize', onResize);

    document.body.appendChild(layer);
  }

  /* ---------------- 监听 X 查看器是否还在 ---------------- */

  function inPhotoRoute() {
    return /\/photo\/\d+/.test(location.pathname);
  }

  function startWatch() {
    stopWatch();
    missingCount = 0;
    watchTimer = setInterval(function () {
      if (!isOpen) { stopWatch(); return; }
      if (viewerRoots().length) { missingCount = 0; return; }
      // 多图贴切图时 X 会短暂重建查看器，放宽到 3 次（约 1.5s）再判定关闭；
      // 已经离开 /photo/ 路由则说明用户真的关了，立即同步关闭。
      if (!inPhotoRoute()) { closeViewer(); return; }
      if (++missingCount >= 3) closeViewer();
    }, 500);
  }

  function stopWatch() {
    if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
    missingCount = 0;
  }

  /* ---------------- 入口事件 ---------------- */

  document.addEventListener('click', function (e) {
    if (isOpen) return;                                  // 图层内交互自己处理
    if (Date.now() - lastCloseAt < CLOSE_GUARD) return;  // 刚关闭的那一下别再打开
    if (e.button !== 0) return;

    // 举报 / 菜单 / 登录这类弹窗里的点击一律放行，绝不能当成"点图片"
    if (inOtherDialog(e.target)) return;
    // 点的是按钮/菜单项/选项这类控件也一律放行（不依赖它挂在哪个容器里）
    if (isInteractiveUI(e.target)) return;

    // 只在真正打开的图片查看器里接管；时间线、弹窗、视频页都不碰
    if (!photoViewerOpen()) return;
    if (!viewerRoots().length) return;

    var src = findPicAt(e.clientX, e.clientY);
    if (!src) {
      console.log('[XZoom] 点到了查看器，但没定位到可放大的图片（黑边/控件/视频）');
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    openViewer(src);
  }, true);

  document.addEventListener('keydown', function (e) {
    if (window.__xiziBypass) return;   // sendKeyToX 转发给 X 的那一次，放行
    if (!isOpen) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault(); e.stopPropagation();
      closeViewer();
      return;
    }
    if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(-1, true); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); go(1, true); return; }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomStep(1.3); return; }
    if (e.key === '-') { e.preventDefault(); zoomStep(1 / 1.3); return; }
    if (e.key === '0') { e.preventDefault(); fitToScreen(); }
  }, true);

  console.log('[XZoom] v5.5.2（B 站式 · 兜底限定查看器内）已运行');
})();
