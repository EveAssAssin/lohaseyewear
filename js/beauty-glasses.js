/* =============================================================
   美妝眼鏡一頁式主題頁(beauty-glasses.html,2026-12-09)
   只做三件事:鏡邊色票、染色色票、變色的室內/戶外示意。
   照片是 3D 工具後台(lohas-glasses-backend)的實拍照,複製在 images/beauty-glasses/。
   🚨 說明文字照設計稿抄,不自己編:設計稿上沒讀到的(玫蔥、六種框線)caption 留空,只顯示名稱。
   ============================================================= */
(function () {
  'use strict';
  var IMG = 'images/beauty-glasses/';

  var EDGE = {
    glitter: [
      { id: 'gold',   name: '金蔥', cap: '暖金細閃，最經典的華麗' },
      { id: 'silver', name: '銀蔥', cap: '冷冽銀光，低調卻吸睛' },
      { id: 'rose',   name: '玫蔥', cap: '' }
    ],
    border: [
      { id: 'B1', name: '栗木棕', cap: '' },
      { id: 'B2', name: '水月灰', cap: '' },
      { id: 'B3', name: '玄月黑', cap: '' },
      { id: 'B4', name: '丹夜紅', cap: '' },
      { id: 'B5', name: '月光杏', cap: '' },
      { id: 'B6', name: '海藍晶', cap: '' }
    ]
  };
  var EDGE_FILE = { glitter: 'glitter-', border: 'border-' };

  // 染色(檔名、名稱、hex 對照 3D 工具後台的 tint-colors)
  var TINT = [
    { id: 'pink',        name: '月花粉',       hex: '#e8a0b0', cap: '上深下淺的粉，像月光落在花瓣上' },
    { id: 'pink-rev',    name: '月花粉（上淺）', hex: '#e8a0b0', cap: '反過來的漸層，粉色從下方升起', rev: true },
    { id: 'gray',        name: '玄川灰',       hex: '#9e9ea8', cap: '沉穩的灰，日常最百搭' },
    { id: 'purple',      name: '幻月紫',       hex: '#b08ec0', cap: '帶點夢幻的淡紫，柔和不張揚' },
    { id: 'purple-gray', name: '冷灰紫',       hex: '#a090a8', cap: '灰調裡透出一抹紫，冷靜有個性' },
    { id: 'violet',      name: '玉月紫晶',     hex: '#9880c8', cap: '飽和的紫晶色，存在感最強' },
    { id: 'tea',         name: '杏茶初光',     hex: '#c09060', cap: '溫暖的茶杏色，像午後第一道光' },
    { id: 'blue',        name: '天水青',       hex: '#80a8c8', cap: '清透的青藍，乾淨又有空氣感' },
    { id: 'mauve',       name: '夕月映',       hex: '#c090a0', cap: '帶灰的玫瑰色，像黃昏的月' }
  ];
  // 變色(lens-colors)
  var LENS = [
    { id: 'pink',   name: '禾羽粉', hex: '#e882a0' },
    { id: 'gray',   name: '冰光灰', hex: '#555555' },
    { id: 'amber',  name: '秋光黃', hex: '#c49a30' },
    { id: 'blue',   name: '冰川藍', hex: '#2a6ea8' },
    { id: 'purple', name: '冰晶紫', hex: '#7046a8' }
  ];

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  /* ---------- 捲動特效的開關(2026-12-10) ----------
     一律開(只有網址加 ?motion=0 或瀏覽器太舊沒有 IntersectionObserver 才不開)。
     開的時候 <main> 加 .bg-motion,所有捲動版面的 CSS 都掛在它底下 —— 沒開就是原本的版面。 */
  var MAIN = $('.bg');
  // 2026-12-10 使用者決定:不管系統的「減少動態效果」,一律開特效。
  // 原因:Windows 關掉「顯示動畫」(公司電腦、省電模式很常見)就會被瀏覽器當成 reduce,
  // 那些客人只看得到靜態版,而這頁的重點就是特效;畫面是跟著客人自己的捲動在動。
  // ?motion=0 可以強制看靜態版(測試用)。
  var MOTION = !!MAIN && 'IntersectionObserver' in window && !/[?&]motion=0\b/.test(location.search);
  if (MOTION) MAIN.classList.add('bg-motion');
  var NARROW = matchMedia('(max-width: 900px)');
  // 捲動時要更新的東西,一幀只算一次
  var subs = [], queued = false;
  function onScroll(fn) { subs.push(fn); }
  function runScroll() { queued = false; for (var i = 0; i < subs.length; i++) subs[i](); }
  function reqScroll() { if (!queued) { queued = true; requestAnimationFrame(runScroll); } }
  // 黏住的區塊從哪裡開始黏(全站 header 70;CSS 的 --bg-top)
  function topOff() { return parseFloat(getComputedStyle(MAIN).getPropertyValue('--bg-top')) || 70; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function capHTML(name, cap) { return '<b>' + esc(name) + '</b>' + esc(cap || ''); }
  function press(list, el) { $$('[aria-pressed]', list).forEach(function (b) { b.setAttribute('aria-pressed', String(b === el)); }); }
  function swatch(i, src, name) {
    return '<button type="button" class="bg-swatch" data-i="' + i + '" aria-pressed="' + (i === 0) + '">' +
      '<img src="' + src + '" alt="" width="64" height="64" loading="lazy"><span>' + esc(name) + '</span></button>';
  }

  /* ---------- 鏡緣:金蔥 / 框線 ---------- */
  (function () {
    var list = $('[data-bg-edge-list]'), img = $('[data-bg-edge-img]'), cap = $('[data-bg-edge-cap]');
    if (!list) return;
    var kind = 'glitter';
    function show(i) {
      var it = EDGE[kind][i];
      img.src = IMG + EDGE_FILE[kind] + it.id + '.jpg';
      img.alt = it.name + (kind === 'glitter' ? '鏡邊' : '框線鏡邊');
      cap.innerHTML = capHTML(kind === 'border' ? it.name + '框線' : it.name, it.cap);
    }
    function render() {
      list.innerHTML = EDGE[kind].map(function (it, i) {
        return swatch(i, IMG + EDGE_FILE[kind] + it.id + '.jpg', it.name);
      }).join('');
      show(0);
    }
    $$('[data-bg-edge-tab]').forEach(function (t) {
      t.addEventListener('click', function () {
        kind = t.getAttribute('data-bg-edge-tab');
        $$('[data-bg-edge-tab]').forEach(function (x) { x.setAttribute('aria-selected', String(x === t)); });
        render();
      });
    });
    list.addEventListener('click', function (e) {
      var b = e.target.closest('.bg-swatch'); if (!b) return;
      press(list, b); show(+b.getAttribute('data-i'));
    });
    render();
  })();

  /* ---------- 手工染色 ---------- */
  (function () {
    var list = $('[data-bg-tint-list]'), img = $('[data-bg-tint-img]'), cap = $('[data-bg-tint-cap]');
    if (!list) return;
    list.innerHTML = TINT.map(function (t, i) { return swatch(i, IMG + 'tint-' + t.id + '.jpg', t.name); }).join('');
    list.addEventListener('click', function (e) {
      var b = e.target.closest('.bg-swatch'); if (!b) return;
      var t = TINT[+b.getAttribute('data-i')];
      press(list, b);
      img.src = IMG + 'tint-' + t.id + '.jpg'; img.alt = t.name + '染色鏡片';
      cap.innerHTML = capHTML(t.name, t.cap);
    });

    /* 捲動版:九個色名一個一個捲上來,捲到哪一色就「代按」那一顆色票(照片、說明、3D 都跟著換),
       區塊背景跟著色系變(CSS 的 --tint)。自己點色票 → 捲到那一色,兩邊保持一致。 */
    var track = $('[data-bg-tint-track]'), sec = $('#color');
    if (!MOTION || !track) return;
    track.innerHTML = TINT.map(function (t, i) {
      return '<li data-i="' + i + '" style="--c:' + t.hex + '"><b>' + esc(t.name) + '</b><p>' + esc(t.cap) + '</p></li>';
    }).join('');
    track.hidden = false;
    var items = $$('li', track), swatches = $$('.bg-swatch', list), cur = 0, byScroll = false, lock = -1, lockT = 0;
    function mark(i) {
      sec.style.setProperty('--tint', TINT[i].hex);
      items.forEach(function (li, k) { li.classList.toggle('is-active', k === i); });
    }
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (!e.isIntersecting) return;
        var i = +e.target.getAttribute('data-i');
        if (lock >= 0 && Date.now() < lockT && i !== lock) return;   // 點色票後自動捲動的途中,不要一路換過去
        lock = -1;
        if (i === cur) return;
        cur = i; byScroll = true; swatches[i].click(); byScroll = false;
      });
    }, { rootMargin: NARROW.matches ? '-60% 0px -36% 0px' : '-46% 0px -46% 0px' });   // 手機:鏡片黏在上半部,下半部那一行算「目前這一色」
    items.forEach(function (li) { io.observe(li); });
    list.addEventListener('click', function (e) {
      var b = e.target.closest('.bg-swatch'); if (!b) return;
      var i = +b.getAttribute('data-i'); mark(i);
      if (byScroll) return;
      cur = i; lock = i; lockT = Date.now() + 1500;
      var r = items[i].getBoundingClientRect(), y = r.top + r.height / 2 - innerHeight * (NARROW.matches ? .62 : .5);
      scrollTo({ top: scrollY + y, behavior: 'smooth' });
    });
    mark(0);
  })();

  /* ---------- 變色:室內 / 戶外 ----------
     只有「戶外變色」與「染色」的實拍照,沒有疊在一起的照片,所以:
       戶外 → 顯示變色照(有加染色就在說明寫上)
       室內 → 有染色顯示染色照;沒染色顯示一片透明鏡片(CSS 畫的)
     說明一律標「畫面為示意」。 */
  (function () {
    var stage = $('[data-bg-pc-stage]'), img = $('[data-bg-pc-img]'), cap = $('[data-bg-pc-cap]');
    var lensEl = $('[data-bg-pc-lens]'), tintEl = $('[data-bg-pc-tint]');
    if (!stage) return;
    var S = { where: 'out', lens: 0, tint: -1 };
    function chip(i, name, hex, on, grad) {
      var bg = hex ? (grad ? 'linear-gradient(180deg,' + hex + ',#fff)' : hex) : '#fff';
      return '<button type="button" class="bg-chip" data-i="' + i + '" aria-pressed="' + on + '"><i style="background:' + bg + '"></i>' + esc(name) + '</button>';
    }
    lensEl.innerHTML = LENS.map(function (l, i) { return chip(i, l.name, l.hex, i === S.lens); }).join('');
    tintEl.innerHTML = chip(-1, '無染色', '', true) + TINT.map(function (t, i) { return chip(i, t.name, t.hex, false, true); }).join('');
    function draw() {
      var l = LENS[S.lens], t = S.tint >= 0 ? TINT[S.tint] : null, src = '', txt;
      if (S.where === 'out') {
        src = IMG + 'lens-' + l.id + '.jpg';
        txt = l.name + '變色' + (t ? '＋' + t.name + '染色' : '') + '・戶外陽光下';
      } else if (t) {
        src = IMG + 'tint-' + t.id + '.jpg';
        txt = t.name + '染色・室內・變色只在戶外出現';
      } else {
        txt = '室內是清透的無色鏡片・' + l.name + '變色只在戶外出現';
      }
      stage.classList.toggle('is-clear', !src);
      if (src) img.src = src;
      cap.textContent = txt + '（畫面為示意）';
    }
    $$('[data-bg-pc-where]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.where = b.getAttribute('data-bg-pc-where');
        $$('[data-bg-pc-where]').forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); });
        draw();
      });
    });
    lensEl.addEventListener('click', function (e) {
      var b = e.target.closest('.bg-chip'); if (!b) return; press(lensEl, b); S.lens = +b.getAttribute('data-i'); draw();
    });
    tintEl.addEventListener('click', function (e) {
      var b = e.target.closest('.bg-chip'); if (!b) return; press(tintEl, b); S.tint = +b.getAttribute('data-i'); draw();
    });
    draw();

    /* 捲動版:進度(0～1)寫在 #photochromic 的 bgP 給 3D 讀;過一半就代按「戶外」、退回來代按「室內」。
       --sun 給 CSS 做背景的暖光。室內/戶外按鈕在捲動版藏起來(捲動就是開關) */
    var track = $('[data-bg-pc-track]'), sec = $('#photochromic');
    if (!MOTION || !track) return;
    track.hidden = false;
    var tabs = $$('[data-bg-pc-where]'), steps = $$('.bg-pc-step', track);
    onScroll(function () {
      var r = track.getBoundingClientRect(), a = innerHeight * (NARROW.matches ? .8 : .58);
      var p = clamp((a - r.top) / r.height, 0, 1), s = clamp((p - .28) / .44, 0, 1);
      sec.bgP = p;
      sec.style.setProperty('--sun', (s * s * (3 - 2 * s)).toFixed(3));
      var w = p >= .5 ? 'out' : 'in';
      steps.forEach(function (el) { el.classList.toggle('is-active', el.getAttribute('data-pc') === w); });
      if (w !== S.where) tabs.filter(function (b) { return b.getAttribute('data-bg-pc-where') === w; })[0].click();
    });
  })();

  /* ================= 其他捲動特效(只在 .bg-motion 時) ================= */
  if (MOTION) (function () {
    /* 黏住的區塊:捲過了幾成 → el.bgP 與 CSS 的 --p(拆解圖、鑽進鏡片、橫向畫廊用) */
    $$('[data-bg-pin]').forEach(function (el) {
      onScroll(function () {
        var r = el.getBoundingClientRect(), top = topOff(), span = r.height - (innerHeight - top);
        var p = span > 0 ? clamp((top - r.top) / span, 0, 1) : 0;
        el.bgP = p; el.style.setProperty('--p', p.toFixed(4));
      });
    });

    /* 橫向畫廊:黏住的高度 = 一個畫面 + 卡片要橫移的距離;往下捲多少,卡片就往左移多少 */
    $$('[data-bg-hscroll]').forEach(function (el) {
      var stick = el.firstElementChild, track = $('.bg-works', el), dist = 0;
      function measure() {
        // 左右各留 (畫面寬 − 卡片寬)/2:第一張從正中間出發、最後一張停在正中間(3D 依離中心多遠決定轉幾度)
        var card = track.firstElementChild, side = Math.max(20, (stick.clientWidth - card.offsetWidth) / 2);
        track.style.paddingLeft = track.style.paddingRight = side + 'px';
        dist = Math.max(0, track.scrollWidth - stick.clientWidth);
        el.style.height = (innerHeight - topOff() + dist) + 'px';
      }
      measure(); addEventListener('resize', function () { measure(); reqScroll(); }); addEventListener('load', measure);
      onScroll(function () { track.style.transform = 'translate3d(' + (-(el.bgP || 0) * dist).toFixed(1) + 'px,0,0)'; });
    });

    /* 景深視差:亮點分前中後三層,捲動時離得越近的動得越快 */
    $$('[data-bg-glints]').forEach(function (box, bi) {
      var s = 9 + bi * 31; function rnd() { s = (s * 16807) % 2147483647; return s / 2147483647; }
      var layers = [{ f: .1, n: 9, a: 6, b: 10 }, { f: .28, n: 7, a: 10, b: 16 }, { f: .55, n: 4, a: 16, b: 26 }].map(function (o, li) {
        var L = document.createElement('div'); L.className = 'bg-glints-l bg-glints-l' + li;
        for (var k = 0; k < o.n; k++) {
          var g = document.createElement('i');
          g.style.left = (rnd() * 100).toFixed(1) + '%'; g.style.top = (rnd() * 100).toFixed(1) + '%';
          g.style.setProperty('--s', (o.a + rnd() * (o.b - o.a)).toFixed(1) + 'px');
          g.style.animationDelay = (-rnd() * 5).toFixed(2) + 's';
          L.appendChild(g);
        }
        box.appendChild(L); o.L = L; return o;
      });
      onScroll(function () {
        var r = box.getBoundingClientRect(); if (r.bottom < -200 || r.top > innerHeight + 200) return;
        var c = r.top + r.height / 2 - innerHeight / 2;
        layers.forEach(function (o) { o.L.style.transform = 'translate3d(0,' + (-c * o.f).toFixed(1) + 'px,0)'; });
      });
    });

    /* 大字填色:標題捲進畫面時由淡轉深(中文標題)、由左往右揭開(英文大字)。--r 0～1 */
    var heads = $$('.bg-h2, .bg-en');
    onScroll(function () {
      var vh = innerHeight;
      heads.forEach(function (h) {
        var r = h.getBoundingClientRect(); if (r.bottom < -80 || r.top > vh + 80) return;
        h.style.setProperty('--r', clamp((vh * .92 - r.top) / (vh * .36), 0, 1).toFixed(3));
      });
    });

    /* 照片揭幕:照片與展示框捲進畫面時由下往上掀開,裡面的畫面同時從放大縮回 */
    var rvSel = '.bg-cards3 .bg-card, .bg-work .bg-arch, .bg-shot--wide, .bg-figure .bg-arch, .bg-figure .bg-halo, .bg-gem-v, .bg-legs figure, .bg-leg3d, .bg-end-card';
    var rvIO = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('is-in'); rvIO.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -12% 0px' });
    $$(rvSel).forEach(function (el) {
      var sib = Array.prototype.indexOf.call(el.parentNode.children, el);
      el.classList.add('bg-rv'); el.style.setProperty('--d', ((sib % 4) * .09).toFixed(2) + 's');
      rvIO.observe(el);
    });

    addEventListener('scroll', reqScroll, { passive: true });
    addEventListener('resize', reqScroll);
    runScroll();
    if (/[?&]debug3d\b/.test(location.search)) window.__bgScroll = runScroll;   // 除錯用
  })();
  else if (subs.length) { addEventListener('scroll', reqScroll, { passive: true }); runScroll(); }

  /* ---------- 鏡腳縮圖列的左右箭頭(12-10 使用者:不要捲軸橫桿,改箭頭) ----------
     一次捲一張卡片寬;捲到頭的那一側箭頭隱藏。觸控板與手指滑動照樣能捲,箭頭會跟著更新。 */
  (function () {
    var strip = $('.bg-legs'), wrap = strip && strip.parentNode; if (!strip || !wrap.classList.contains('bg-legs-wrap')) return;
    var prev = $('.bg-legs-nav--prev', wrap), next = $('.bg-legs-nav--next', wrap);
    function step() { var f = $('figure', strip); return f ? f.getBoundingClientRect().width + parseFloat(getComputedStyle(strip).columnGap || 20) : strip.clientWidth * .8; }
    function upd() {
      var max = strip.scrollWidth - strip.clientWidth - 2;
      prev.disabled = strip.scrollLeft <= 2;
      next.disabled = strip.scrollLeft >= max;
    }
    wrap.addEventListener('click', function (e) {
      var b = e.target.closest('[data-bg-legs-step]'); if (!b) return;
      strip.scrollBy({ left: step() * +b.getAttribute('data-bg-legs-step'), behavior: 'smooth' });
    });
    strip.addEventListener('scroll', upd, { passive: true });
    addEventListener('resize', upd);
    upd();
  })();

  /* ---------- 三扇窗的手電筒:滑鼠就是光源,照到哪裡亮哪裡(2026-12-10 使用者要求) ----------
     每扇窗用「自己座標系」裡的滑鼠位置畫光,所以光圈滑過窗與窗之間的空隙時是連續的。
     只認滑鼠(pointerType === 'mouse'),手機手指拖過不會留下一團光。 */
  (function () {
    var wrap = $('.bg-cards3'); if (!wrap) return;
    var zone = wrap.closest('section') || wrap, cards = $$('.bg-card', wrap), px = 0, py = 0, raf = 0;
    function paint() {
      raf = 0;
      var w = wrap.getBoundingClientRect();
      wrap.style.setProperty('--mx', (px - w.left).toFixed(1) + 'px');
      wrap.style.setProperty('--my', (py - w.top).toFixed(1) + 'px');
      cards.forEach(function (c) {
        var r = c.getBoundingClientRect();
        c.style.setProperty('--mx', (px - r.left).toFixed(1) + 'px');
        c.style.setProperty('--my', (py - r.top).toFixed(1) + 'px');
      });
    }
    zone.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'mouse') return;
      px = e.clientX; py = e.clientY;
      if (!raf) raf = requestAnimationFrame(paint);
      wrap.classList.add('is-lit');
    });
    zone.addEventListener('pointerleave', function () { wrap.classList.remove('is-lit'); });
    addEventListener('scroll', function () { if (wrap.classList.contains('is-lit') && !raf) raf = requestAnimationFrame(paint); }, { passive: true });
  })();

  /* ---------- 追蹤:按鈕點擊 ---------- */
  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-bg-cta]'); if (!a) return;
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: 'beauty_glasses_cta', cta: a.getAttribute('data-bg-cta') });
  });
})();
