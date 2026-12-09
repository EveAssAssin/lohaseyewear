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
  })();

  /* ---------- 追蹤:按鈕點擊 ---------- */
  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-bg-cta]'); if (!a) return;
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: 'beauty_glasses_cta', cta: a.getAttribute('data-bg-cta') });
  });
})();
