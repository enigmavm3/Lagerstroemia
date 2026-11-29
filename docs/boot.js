/* 觀微閣首頁：首屏腳本（約 3 KB，不依賴 three）
   1. 「豁然開朗」的觸發：撥開到一定程度（scene.js 回報）、往下捲、按提示、鍵盤聚焦內容、停留不動數秒
   2. three 與場景延後載入；載入失敗、沒有 WebGL、效能太差 → 靜態版（直接是清朗畫面）
   3. 三句話與邀請卡進場、靜態版的背景切換（夜空 → 小徑 → 樓閣）
   場景沒接手前就觸發散霧 → 用 CSS 版散霧（海報霧淡出、標題浮現），之後場景直接從清朗狀態接手。 */
(function (w, d) {
  'use strict';
  var G = w.GWG, R = G && G.root;
  if (!R) return;
  var C = R.classList;
  var THREE_URL = 'three-0.149.0.min.js';   // 由 scripts/build_public_site.py 的 THREE_JS_URL 帶入
  var IDLE_AFTER = 4500, MIN_FOG = 6500;   // 最後一次動作後 4.5 秒、且開場至少 6.5 秒，才自動散霧
  var last = Date.now();
  G.revealed = C.contains('is-open');

  G.reveal = function (why) {
    if (G.revealed) return;
    G.revealed = true; G.why = why;
    if (G.scene) G.scene.reveal(why); else C.add('is-open');
  };
  G.poke = function () { last = Date.now(); };
  G.fail = function (why) {           // 回到靜態版（保留目前捲動位置）
    G.failed = why || true; G.mode = 'static';
    C.remove('is-3d'); C.add('is-static', 'is-open', 'pv-more');
    G.revealed = true;
    if (G.scene && G.scene.destroy) G.scene.destroy();
  };

  /* ---------- 觸發條件 ---------- */
  if (G.mode === 'fx') {
    var hint = R.querySelector('.gw-hint');
    if (hint) hint.addEventListener('click', function () { G.reveal('tap'); });
    R.querySelector('.gw-main').addEventListener('focusin', function (e) {
      if (e.target !== hint) G.reveal('focus');
    });
    ['pointermove', 'touchstart', 'touchmove', 'wheel', 'keydown'].forEach(function (t) {
      w.addEventListener(t, G.poke, { passive: true });
    });
    w.addEventListener('scroll', function () {
      G.poke();
      if (!G.revealed && w.scrollY > w.innerHeight * 0.22) G.reveal('scroll');
    }, { passive: true });
    (function tick() {
      if (G.revealed || (w.GWG_TEST && w.GWG_TEST.noIdle)) return;
      var now = Date.now();
      if (now - G.t0 > MIN_FOG && now - last > IDLE_AFTER && !d.hidden) { G.reveal('idle'); return; }
      setTimeout(tick, 300);
    })();
  }

  /* ---------- 三句話、邀請卡進場；靜態版的背景切換 ---------- */
  var steps = [].slice.call(R.querySelectorAll('.gw-step, .gw-arrive'));
  function sceneOf(el) { return el.classList.contains('gw-arrive') ? 'arrive' : 'path'; }
  if ('IntersectionObserver' in w) {
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) e.target.classList.add('is-in'); });
    }, { rootMargin: '-28% 0px -28% 0px' });
    steps.forEach(function (s) { io.observe(s); });
    var cur = 'sky', so = new IntersectionObserver(function () {
      var mid = w.innerHeight / 2, pick = 'sky';
      steps.forEach(function (s) { if (s.getBoundingClientRect().top < mid) pick = sceneOf(s); });
      if (pick !== cur) {
        cur = pick; R.setAttribute('data-scene', pick);
        if (pick !== 'sky' && !G.scene) C.add('pv-more');   // 場景還沒接手時，背景圖改用 CSS 海報
      }
    }, { threshold: [0, .25, .5, .75, 1] });
    steps.forEach(function (s) { so.observe(s); });
  } else {
    steps.forEach(function (s) { s.classList.add('is-in'); });
  }

  G.booted = true;   // 內嵌腳本在 load 時檢查：沒跑到這裡就回到無 JS 的清朗畫面

  /* ---------- 延後載入 three 與場景 ---------- */
  if (G.mode === 'static') { C.add('pv-more'); return; }
  function load(src, ok, bad) {
    var s = d.createElement('script');
    s.src = src; s.async = true; s.onload = ok; s.onerror = bad;
    d.head.appendChild(s);
  }
  function start() {
    if (G.started) return; G.started = true;
    load(THREE_URL, function () {
      if (!w.THREE) return G.fail('three');
      load('scene.js', null, function () { G.fail('scene'); });
    }, function () { G.fail('three'); });
  }
  // 首屏畫好之後才載：load 後（或最慢 1.2 秒）＋閒置
  function soon() { (w.requestIdleCallback || function (f) { setTimeout(f, 60); })(start, { timeout: 600 }); }
  if (d.readyState === 'complete') soon(); else w.addEventListener('load', soon);
  setTimeout(start, 1200);
  // 撐不到：9 秒還沒接手就先確保內容看得到（散霧照常可用 CSS 版）
  setTimeout(function () { if (!G.scene && !G.revealed && G.mode === 'fx') G.reveal('timeout'); }, 9000);
})(window, document);
