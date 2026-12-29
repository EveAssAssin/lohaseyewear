/* =============================================================
   LOHAS · 眼鏡布製作單(簡易後台)
   -------------------------------------------------------------
   給製作端用的一頁。不需要會員帳號、不用進管理後台,
   輸入一次通行碼,那台裝置就記住。

   === 為什麼不是完全開放 ===
   這一頁列的是客人的作品與檔案。完全不設防的話,網址一旦被轉貼
   或被搜尋引擎收錄,誰都看得到 —— 這與註冊入口當初的顧慮相同:
   「只拿掉連結擋不住任何人」。
   通行碼不是強認證,但它讓「知道網址」與「進得去」分開。

   資料一律經 cloth-admin Edge Function(它比對通行碼)。
   通行碼進來時對方不會回傳姓名 —— 製作端要的是「刻什麼、刻在哪」,
   不是「誰」。

   依賴:LohasDxf
   ============================================================= */

(function (window, document) {
  'use strict';

  var CONFIG = {
    FN: 'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/cloth-admin',
    CODE_KEY: 'lohasClothLabCode'
  };

  /* area:'' = 全部,north = 台中以北,south = 台南以南,other = 其他
     ⚠ 記在 localStorage —— 兩個製作端各自固定看自己那一區,
     每次進來都要重選一次是每天都會重複的摩擦。 */
  /* ⚠ product 預設是空字串(全部)不是 'cloth' —— 製作端一天要把兩種
   都做完,預設只看一種的話,另一種會安靜地堆在看不到的地方。 */
  var State = { code: '', status: 'new', product: '', area: '', items: [], total: 0, busy: false };
  var el = {};

  /* ---------- 工具 ---------- */

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function show(n) { if (n) n.hidden = false; }
  function hide(n) { if (n) n.hidden = true; }

  function call(payload) {
    return fetch(CONFIG.FN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ code: State.code }, payload))
    })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (String(j.code) !== '200') {
          var e = new Error(j.message || '操作失敗');
          e.code = String(j.code);
          throw e;
        }
        return j.data || {};
      });
  }

  function fmtTime(s) {
    if (!s) return '';
    var d = new Date(s);
    if (isNaN(d)) return '';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  var SOURCE = { market: '刻圖市集', draw: '手繪' };
  var STATUS = { new: '待製作', done: '已完成', archived: '已封存', rejected: '已退件', withdrawn: '客人已撤回' };

  /* 「改回待製作」只在完成後這段時間內出現(誤按通常當天就會發現)。
     ⚠ 只是介面限制,cloth-admin 本身不擋 —— 那支函式要通行碼才打得到。 */
  var UNDO_DONE_HOURS = 24;
  var UNDO_DONE_MSG = '把這一件改回「待製作」?\n\n' +
    '· 給誤按「完成製作」時用\n' +
    '· 當時印出的製作單請收回,免得被當成已出貨\n' +
    '· App 若已經抓到「已完成」,不會跟著撤回,請另外通知 App 端';
  function canUndoDone(it) {
    if (it.status !== 'done' || !it.done_at) return false;
    var t = Date.parse(it.done_at);
    return !isNaN(t) && Date.now() - t < UNDO_DONE_HOURS * 3600 * 1000;
  }
  var PRODUCT = { cloth: '眼鏡布', case: '眼鏡盒', lens: '眼鏡鏡片' };
  /* 鏡你所想・鏡片刻圖(2026-12-09,glasses 系統經 edge function lg-engrave 送進來,product='lens')。
     placement = { basis:'lens_front', lens:'L'|'R', vx, vy(圖中心離鏡片中心 mm,從正面看右、上為正), w, h(mm), rot(順時針度), lens_w, lens_h }
     預覽圖(preview_url)就是給師傅的「位置圖」:鏡片輪廓＋5mm 格線＋圖案位置與尺寸。
     要等廠商做好的眼鏡寄回加工中心才刻。 */
  function isLens(it) { return !!(it && it.product === 'lens'); }
  function lensWidthMm(it) {
    var w = Number(it && it.placement && it.placement.w);
    return Number.isFinite(w) && w > 0 ? Math.round(w * 10) / 10 : 15;
  }

  /* 眼鏡盒的可雕刻範圍(mm)。盒蓋 16 × 7 cm(2026-10-04 營運更正,原以 16 × 6.5 抓):
     長邊兩端各留 2 cm、短邊上下各留約 1.25 cm(圓角與往下收的邊雷射打不到)。
     ⚠ 客人頁面(case.html)的虛線框就是這個範圍;placement.scale 是
       「圖寬佔範圍寬度的比例」,所以刻圖實際寬度 = scale × 120 mm。
     換盒款時這兩個數字要跟著換,css/case.css 的 .cs-plate 也要重量。 */
  var CASE_AREA_MM = { w: 120, h: 45 };
  var CASE_LID_MM = { w: 160, h: 70 };     // 盒蓋本身,EZCAD模擬器的畫布

  /* 眼鏡盒這一件的刻圖寬度(mm),由客人拉的大小算出來。
     眼鏡布沒有這個換算(布上的位置不是對著固定範圍量的),維持師傅手填、預設 90。 */
  function caseWidthMm(it) {
    var s = Number(it && it.placement && it.placement.scale);
    if (!Number.isFinite(s) || s <= 0) return 60;
    return Math.max(10, Math.min(CASE_AREA_MM.w, Math.round(s * CASE_AREA_MM.w)));
  }

  /* 付費客製眼鏡布(商城 2943,2026-10-09 建置,10-12 由 2884 改)。
     與生日眼鏡布同一張表、同一個 product = 'cloth',差別是【有商城訂單編號】。
     它的頁面(cloth-shop.html)跟眼鏡盒是同一套,所以位置是對著固定的
     刻圖範圍量的(placement.basis = 'cloth_plate'):90 × 90 mm,
     與生日眼鏡布的「圖最大 9 cm」一致。刻圖寬度 = scale × 90。 */
  var CLOTH_AREA_MM = { w: 90, h: 90 };
  function isPaidCloth(it) {
    return !!(it && it.order_no && (it.product || 'cloth') === 'cloth');
  }
  function isClothPlate(it) {
    return !!(it && it.placement && it.placement.basis === 'cloth_plate');
  }
  function clothPlateWidthMm(it) {
    var s = Number(it && it.placement && it.placement.scale);
    if (!Number.isFinite(s) || s <= 0) return 90;
    return Math.max(10, Math.min(CLOTH_AREA_MM.w, Math.round(s * CLOTH_AREA_MM.w)));
  }

  /* 模擬器的布色。只求師傅看得出深淺對比,不是色票 —— 實際顏色以手上那條布為準。
     2943 只有灰色、沒有規格(variant 是 null),所以付費眼鏡布預設畫灰色;
     名稱表留著給日後有顏色規格的商品用。 */
  var CLOTH_COLORS = { '卡其': '#cdb88f', '粉紅': '#e9c3c6', '灰色': '#a3a3a3', '咖啡': '#6e4f3a' };

  /* 退件原因。代碼與後端 cloth-admin 的 REJECT_CODES 必須一致 ——
     兩邊各寫一份的話，加了新原因卻只改一邊，師傅會選到一個後端不收的值，
     而錯誤訊息只會說「請選擇退件原因」，看不出是版本沒對上。

     ⚠ 這段文字【客人會直接看到】。所以寫的是「客人看得懂要怎麼改」，
       不是內部用語 —— 「路徑閉合失敗」對師傅精確，對客人等於沒說。 */
  var REJECT_REASONS = [
    { code: 'line_too_thin', label: '線條太細，雕刻後會斷掉' },
    { code: 'out_of_bounds', label: '圖案超出可雕刻範圍' },
    { code: 'low_quality',   label: '圖片解析度不足，刻出來會模糊' },
    { code: 'content',       label: '圖案內容不適合雕刻' },
    { code: 'other',         label: '其他（請說明）' }
  ];

  /* 把退件代碼與補充文字組成一句話。
     代碼查不到時退回補充文字，兩個都沒有才回一句籠統的 ——
     絕不回空字串：畫面上出現「已退件：」後面什麼都沒有，
     比講得含糊更讓人不知所措。 */
  function rejectText(it) {
    var label = '';
    for (var i = 0; i < REJECT_REASONS.length; i++) {
      if (REJECT_REASONS[i].code === it.reject_code) {
        label = REJECT_REASONS[i].label.replace('（請說明）', '');
        break;
      }
    }
    var extra = (it.reject_reason || '').trim();
    if (label && extra) return label + '－' + extra;
    if (label) return label;
    if (extra) return extra;
    return '此設計無法製作，請重新設計';
  }

  /* ---------- 列印製作單（80mm 熱感應）----------
     -----------------------------------------------------------------
     時機：師傅按下「完成製作」＝出貨，當下就印，單子跟著布一起寄到門市。
     門市收到後掃單上的 QR → 登錄到店 → 客人 App 出現取件按鈕。

     🚨 QR 裡放的是【這一筆的 id（cloth_designs.id）】，不是樂活那邊的 token。
       token 要等對方每日同步才存在，而這張單是按下完成的當下就要印。

     ⚠ 姓名是另外要的（action:'print'，一次一筆）——
       清單本身對製作端不給姓名。但這張單會跟著布到門市，
       門市需要姓名才找得到人。 */
  var PRINT_PREFIX = 'CLOTHARV:';

  /* 人看得懂的短碼：cloth_designs.id（UUID）的第一段，8 個 hex，印成 44A3-D287。
     -----------------------------------------------------------------
     🚨 2026-09-15 加的，起因是這台印表機印出來的 QR 門市刷不動。
       在那之前，單子上唯一的替代資訊是下面 .code 那一行
       ——【9px 的 36 字元 UUID】，店員打不出來，所以那批布就堆在門市，
       而客人手上最後一則訊息是「到店後會再通知您」，那則通知
       只在登錄到店之後才發，等於永遠不會來。

     ⚠ 長度 8 是算過的，不是挑好看的：樂活那側用前綴比對找這一筆，
       4 碼在幾百件的規模下幾乎一定碰撞（生日悖論），8 碼約 0.05%。
       而且 UUID 第一段剛好就是 8 碼，不必切在奇怪的位置。
       真正的保險在樂活那側 ——【命中多筆就拒絕，不取第一筆】。

     ⚠ QR 與 .code 那一行都【保留】。短碼是多一條路，不是替代品：
       印表機修好之後掃碼還是最快的，而且先前印出去的單子只有那兩樣。 */
  function shortOf(id) {
    var hex = String(id == null ? '' : id).replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (hex.length < 8) return hex;
    return hex.slice(0, 4) + '-' + hex.slice(4, 8);
  }

  /* 用 qrcodejs 在本頁畫出 QR，取 dataURL 帶進列印視窗。
     在本頁畫而不是在列印視窗畫：列印視窗要等外部腳本載完才有圖，
     而 print() 可能比它先執行 —— 那會印出一張空白的方框。 */
  function qrDataUrl(text) {
    if (typeof window.QRCode !== 'function') return '';
    var box = document.getElementById('labQrTmp');
    if (!box) return '';
    box.innerHTML = '';
    try {
      new window.QRCode(box, {
        text: text, width: 220, height: 220,
        correctLevel: window.QRCode.CorrectLevel.M
      });
      var c = box.querySelector('canvas');
      if (c) return c.toDataURL('image/png');
      var img = box.querySelector('img');
      return img ? img.src : '';
    } catch (e) { return ''; }
  }

  function printSlip(id) {
    if (typeof window.QRCode !== 'function') {
      LohasUI.alert('條碼元件沒有載入成功，現在列印會印出一張沒有 QR 的單子。\n請重新整理這一頁再試一次。');
      return;
    }
    call({ action: 'print', id: id })
      .then(function (d) {
        var qr = qrDataUrl(PRINT_PREFIX + d.id);
        if (!qr) { LohasUI.alert('QR 產生失敗，請重新整理後再試。'); return; }

        var w = window.open('', '_blank', 'width=380,height=640');
        if (!w) { LohasUI.alert('瀏覽器擋掉了列印視窗，請允許彈出視窗後再試。'); return; }

        var esc2 = function (x) { return esc(x == null ? '' : x); };
        /* 80mm 熱感應：可列印寬度約 72mm。
           字級刻意偏大 —— 這張單在門市是被快速掃過的，不是拿來細讀的。 */
        w.document.write(
          '<!DOCTYPE html><html lang="zh-TW"><head><meta charset="utf-8">' +
          '<title>眼鏡布製作單</title><style>' +
          '@page{size:80mm auto;margin:3mm}' +
          'body{width:72mm;margin:0;font-family:"Noto Sans TC",sans-serif;' +
          'font-size:12px;line-height:1.7;color:#000}' +
          'h1{font-size:15px;margin:0 0 4px;text-align:center}' +
          '.hr{border-top:1px dashed #000;margin:6px 0}' +
          '.big{font-size:16px;font-weight:700}' +
          '.qr{text-align:center;margin:8px 0 4px}' +
          '.qr img{width:46mm;height:46mm}' +
          '.code{text-align:center;font-size:9px;word-break:break-all;color:#333}' +
          /* 短碼要印得比什麼都大 —— 它存在的理由就是「QR 印壞時還讀得出來」，
             所以字級與粗細都刻意過頭，糊掉一點也還認得出 0/O、8/B。 */
          '.short{text-align:center;font-size:30px;font-weight:700;letter-spacing:3px;' +
          'margin:6px 0 2px;font-family:"Courier New",monospace}' +
          '.short-label{text-align:center;font-size:11px;color:#333}' +
          '.tip{margin-top:6px;text-align:center;font-size:11px;font-weight:700}' +
          '</style></head><body>' +
          /* 品項與顏色(2026-10-09)。眼鏡盒、付費眼鏡布也走這張單;
             顏色印大字 —— 門市拿到一包布,要能對著單子確認是不是客人選的那條。
             ⚠ 欄位要 cloth-admin 的 print 有 select 出來,舊版函式沒有時退回「眼鏡布」。 */
          '<h1>樂活 客製' + esc2(PRODUCT[d.product || 'cloth'] || '眼鏡布') + '</h1>' +
          '<div class="hr"></div>' +
          (d.variant ? '<div>顏　　色　<span class="big">' + esc2(d.variant) + '</span></div>' : '') +
          (d.order_no ? '<div>' + orderLabel(d.order_no) + '　' + esc2(d.order_no) + '</div>' : '') +
          '<div>取貨門市　<span class="big">' + esc2(d.store_name || '未指定') + '</span></div>' +
          '<div>客　　人　<span class="big">' + esc2(d.member_name || '（未提供）') + '</span></div>' +
          '<div>會員編號　' + esc2(d.erpid || '—') + '</div>' +
          '<div>作品名稱　' + esc2(d.design_name || '（未命名）') + '</div>' +
          '<div>完成時間　' + esc2(fmtTime(d.done_at) || fmtTime(new Date().toISOString())) + '</div>' +
          '<div class="hr"></div>' +
          '<div class="qr"><img src="' + qr + '" alt=""></div>' +
          '<div class="short-label">製作單編號</div>' +
          '<div class="short">' + esc2(shortOf(d.id)) + '</div>' +
          '<div class="code">' + esc2(PRINT_PREFIX + d.id) + '</div>' +
          '<div class="tip">門市收到後請掃描此碼登錄到店<br>' +
          '掃不動時，在門市系統「眼鏡布到店登錄」輸入上面的編號</div>' +
          '</body></html>'
        );
        w.document.close();
        /* 等圖片解碼完再列印。直接 print() 的話 QR 可能還沒畫出來，
           印出來會是一個空白方塊 —— 而那要到門市掃不動才會發現。 */
        w.onload = function () { w.focus(); w.print(); };
      })
      .catch(function (err) { LohasUI.alert(err.message); });
  }

  /* 產線分流:客人選的取貨門市在哪一區,這件就歸哪一條線。
     -----------------------------------------------------------------
     值是門市資料的 city 欄位原文(北區、台中區一、台南區…),
     與 js/store-data.js 的 REGION_MAP 同一組字串。

     ⚠ 兩張表要一起改。哪天總部新增一個區(例如「宜蘭區」),
     這裡沒跟上的話,那一區的件會安靜地掉進「其他」——
     不會報錯,只會有人某天問「怎麼一直沒收到宜蘭的布」。
     所以「其他」那一格永遠存在,而且有東西時會自己冒出來。 */
  var AREA_OF = {
    '北區': 'north', '新竹區': 'north', '台中區一': 'north', '台中區二': 'north',
    '台南區': 'south', '高雄區一': 'south', '高雄區二': 'south'
  };
  var AREA_LABEL = { north: '台中以北', south: '台南以南', other: '其他' };

  function areaOf(it) {
    return AREA_OF[String(it && it.store_city || '')] || 'other';
  }

  /* 取貨門市那一行。
     沒選的要明確講出來,而且要顯眼 —— 那件東西做好之後
     沒有人知道要送去哪,是要有人處理的,不是可以略過的空白。 */
  function storeHtml(it) {
    if (it.store_name) {
      return '<span class="lab-store"><i class="fa-solid fa-location-dot"></i>' +
             esc(it.store_name) + '</span>';
    }
    return '<span class="lab-store is-none"><i class="fa-solid fa-circle-question"></i>' +
           '未指定取貨門市</span>';
  }

  /* 座標翻成人看得懂的話。
     製作的人不需要知道 x=0.65,他需要知道「偏右下、約布寬的 22%」。 */
  function placeText(p, product) {
    if (!p) return '—';
    if (product === 'lens' || p.basis === 'lens_front') {
      var dx = Number(p.vx) || 0, dy = Number(p.vy) || 0;
      var lt = (p.lens === 'L' ? '左片(從正面看在左邊)' : '右片(從正面看在右邊)') +
        ',圖中心離鏡片中心 ' + (dx === 0 ? '左右置中' : (dx > 0 ? '往右 ' : '往左 ') + Math.abs(dx) + ' mm') +
        '、' + (dy === 0 ? '上下置中' : (dy > 0 ? '往上 ' : '往下 ') + Math.abs(dy) + ' mm') +
        ',圖寬 ' + lensWidthMm({ placement: p }) + ' mm(以位置圖為準)';
      var lr = Math.round(Number(p.rot) || 0);
      if (lr) lt += '　·　⟳ 順時針轉 ' + lr + '°(DXF 已含旋轉)';
      return lt;
    }
    var h = Number(p.x) < 0.4 ? '偏左' : Number(p.x) > 0.6 ? '偏右' : '置中';
    var v = Number(p.y) < 0.4 ? '偏上' : Number(p.y) > 0.6 ? '偏下' : '置中';
    var pct = Math.round(Number(p.scale || 0) * 100);
    // 眼鏡盒的位置是對著盒蓋上的雕刻範圍(120 × 40 mm)量的,不是布
    var t = product === 'case'
      ? h + v + ',寬約雕刻範圍的 ' + pct + '%'
      : p.basis === 'cloth_plate'
        // 付費眼鏡布:對著布中間 90 × 90 的刻圖範圍量的
        ? h + v + ',寬約刻圖範圍(9 cm)的 ' + pct + '%'
        : h + v + ',寬約布的 ' + pct + '%';

    /* 有轉過就要寫出來,而且要顯眼。
       DXF 已經幫他轉好了,但製作的人手上還有合成圖與實體布 ——
       不講的話他會以為是圖檔歪了,然後「好心」把它轉回正的。 */
    var rot = Math.round(Number(p.rot) || 0);
    if (rot) t += '　·　⟳ 順時針轉 ' + rot + '°(DXF 已含旋轉)';
    return t;
  }

  /* 縮圖走 Supabase 的圖片縮放,不要載原圖 ——
     製作端常常在手機或工廠的網路下開這一頁。 */
  function thumbUrl(u, px) {
    if (!u || u.indexOf('/storage/v1/object/public/') < 0) return u;
    px = px || 320;
    /* ⚠ width、height、resize 三個都要給。
       只給 width 的話 Supabase【不會等比縮放】—— 實測 926x926 的圖
       只給 width=320 會回 320x926,變成一條窄長的東西。
       resize=contain 才會把整張圖放進指定的方框裡。 */
    return u.replace('/storage/v1/object/public/', '/storage/v1/render/image/public/') +
           '?width=' + px + '&height=' + px + '&resize=contain&quality=70';
  }

  /* ---------- 呈現 ---------- */

  /* 鏡你所想的 order_no 是 ERP 訂單編號(88 開頭,2026-12-29 起印在卡片上);
     眼鏡盒、付費眼鏡布的是商城訂單編號。 */
  function orderLabel(no) { return /^88\d{8}$/.test(String(no)) ? 'ERP 訂單' : '商城訂單'; }

  function cardHtml(it) {
    var who = it.erpid ? '會員 ' + esc(it.erpid) : '（官網註冊會員）';
    return '' +
      '<div class="lab-card">' +
        '<img class="lab-thumb" src="' + esc(thumbUrl(it.preview_url)) + '"' +
          ' data-full="' + esc(it.preview_url) + '" alt="" loading="lazy">' +
        '<div class="lab-info">' +
          '<div class="lab-row">' +
            '<span class="lab-name">' + esc(it.design_name || '(未命名)') + '</span>' +
            /* 品項標在最前面。製作端兩種東西混在同一個列表裡,
               「這是布還是盒」要一眼看得出來 —— 看錯的代價是
               拿錯材料上機,而那時候東西已經刻下去了。
               ⚠ 舊資料沒有 product 欄位時當眼鏡布(它們本來就是)。 */
            '<span class="lab-tag is-product">' +
              (PRODUCT[it.product || 'cloth'] || esc(it.product)) + '</span>' +
            /* 付費眼鏡布:標「付費」與顏色。顏色決定師傅拿哪一條布,
               跟生日眼鏡布(只有一種)不同 —— 拿錯就是客人付了錢拿到別的顏色。 */
            (isPaidCloth(it)
              ? '<span class="lab-tag is-product">付費</span>' +
                (it.variant ? '<span class="lab-tag is-product">' + esc(it.variant) + '</span>' : '')
              : '') +
            '<span class="lab-tag">' + (SOURCE[it.source] || esc(it.source)) + '</span>' +
            '<span class="lab-tag' + (it.status === 'done' ? ' is-done' : '') + '">' +
              (STATUS[it.status] || esc(it.status)) + '</span>' +
            /* 2026-11-03:客人送出後在開始製作前可以改一次。
               改過的標出來(什麼時候改的);已經下載過＝開始製作,客人就不能再改了。 */
            ((Number(it.edit_count) || 0) > 0
              ? '<span class="lab-tag" style="background:#fff3e0;color:#b45309;border-color:#f3c98b">客人修改過 ' +
                esc(fmtTime(it.edited_at)) + '</span>' : '') +
            (it.status === 'new' && it.lab_started_at
              ? '<span class="lab-tag">已開始製作 ' + esc(fmtTime(it.lab_started_at)) + '</span>' : '') +
            /* 尺寸每張卡各自一個,不是全域設定 ——
               製作的人一次處理一件,全域的話得每下載一次改一次。

               ⚠ 這個數字是【刻圖本身的寬度】,不是眼鏡布的寬度。
               dxf.js 的 fromSvg(svg, {widthMm}) 是把圖縮放到這個值。

               原本寫「模擬刻在 ___ mm 的眼鏡布」、預設 150 ——
               那句話讀起來是布的尺寸,師傅照著填 150,
               出來的是一張【150mm 寬的刻圖】,在 150mm 的布上整片鋪滿。

               預設改成 90:客人端的上限就是 9 公分(見 cloth.js 的
               MAX_ART_MM),兩邊用同一個數字。 */
            /* 眼鏡盒:預設值由客人拉的大小換算(caseWidthMm),上限是雕刻範圍寬 120。 */
            (isLens(it)
              ? '<label class="lab-size" title="DXF 會把刻圖縮放到這個寬度。已依客人在鏡片上拉的大小算好">' +
                  '<span>刻圖寬度</span>' +
                  '<input type="number" data-w="' + esc(it.id) + '" value="' + lensWidthMm(it) + '" ' +
                    'min="2" max="60" step="0.5">' +
                  '<em>mm(鏡片 ' + esc(String((it.placement && it.placement.lens_w) || '?')) + '×' + esc(String((it.placement && it.placement.lens_h) || '?')) + ',位置看「看大圖」)</em>' +
                '</label>'
              : it.product === 'case'
              ? '<label class="lab-size" title="DXF 會把刻圖縮放到這個寬度。已依客人在盒蓋上拉的大小算好">' +
                  '<span>刻圖寬度</span>' +
                  '<input type="number" data-w="' + esc(it.id) + '" value="' + caseWidthMm(it) + '" ' +
                    'min="10" max="' + CASE_AREA_MM.w + '" step="1">' +
                  '<em>mm(雕刻範圍 ' + CASE_AREA_MM.w + '×' + CASE_AREA_MM.h + ')</em>' +
                '</label>'
              : isClothPlate(it)
              ? '<label class="lab-size" title="DXF 會把刻圖縮放到這個寬度。已依客人在布上拉的大小算好">' +
                  '<span>刻圖寬度</span>' +
                  '<input type="number" data-w="' + esc(it.id) + '" value="' + clothPlateWidthMm(it) + '" ' +
                    'min="10" max="' + CLOTH_AREA_MM.w + '" step="1">' +
                  '<em>mm(布寬 150,刻圖最大 ' + CLOTH_AREA_MM.w + ')</em>' +
                '</label>'
              : '<label class="lab-size" title="DXF 會把刻圖縮放到這個寬度(不是布的寬度)">' +
                  '<span>刻圖寬度</span>' +
                  '<input type="number" data-w="' + esc(it.id) + '" value="90" ' +
                    'min="10" max="150" step="1">' +
                  '<em>mm(布寬 150)</em>' +
                '</label>') +
          '</div>' +
          '<div class="lab-meta">位置:<b>' + esc(placeText(it.placement, it.product)) + '</b></div>' +
          (isLens(it)
            ? '<div class="lab-meta">' + (it.order_no
                ? orderLabel(it.order_no) + ' <b style="font-size:16px">' + esc(it.order_no) + '</b>'
                : 'ERP 訂單 <b>(還沒有單號)</b>') + '</div>'
            : '') +
          '<div class="lab-meta">' + who + '　·　' + esc(fmtTime(it.created_at)) +
            /* 短碼(2026-10-15):DXF 檔名就是用它,也和製作單上印的一樣 ——
               下載資料夾裡的檔案要靠它對回這張卡。 */
            '　·　編號 <b>' + esc(shortOf(it.id)) + '</b></div>' +
          '<div>' + storeHtml(it) + '</div>' +
          '<div class="lab-btns">' +
            '<a class="lab-file" data-svgdl="' + esc(it.id) + '" href="' + esc(it.svg_url) + '" download>' +
              '<i class="fa-solid fa-file-arrow-down"></i>SVG</a>' +
            /* 兩顆而不是一個切換:這兩個是【不同用途】,不是新舊版本。
               走線給切割/描邊,填滿給雕刻。做成切換的話,
               師傅得先記住自己現在切在哪一邊才敢按。 */
            '<button type="button" class="lab-file" data-dxf="' + esc(it.id) + '"' +
              ' data-mode="outline" title="每條輪廓一條封閉線(R12)。要刻成實心的話,' +
              '在雕刻軟體裡把它設成填充/掃描模式。">' +
              '<i class="fa-solid fa-vector-square"></i>DXF</button>' +
            /* ⚠ 這裡原本還有一顆「DXF 填滿」(R2000 HATCH)。
               2026-09-03 移除 —— 加工端的軟體開起來是【全空白】。
               檔案本身沒問題(ezdxf 驗過:0 錯誤、HATCH 64 條邊界、
               931 個頂點都在),是那套軟體的匯入只收線條類實體,
               HATCH 整個跳過。留著只會讓人下載到空白檔上機。

               dxf.js 的 mode:'fill' 沒有刪,還能用,只是沒有入口。
               要復活的話先確認軟體讀不讀 HATCH;若不讀,正解是改成
               把洞從外框布林減掉、輸出不巢狀的封閉輪廓,而不是 HATCH。 */
            /* 模擬的是【DXF 裡的幾何】,所以放在 DXF 旁邊而不是「看大圖」旁邊 ——
               「看大圖」給的是客人看到的合成圖,那是另一回事。 */
            '<button type="button" class="lab-file" data-sim="' + esc(it.id) + '"' +
              ' title="用 EZCAD 的方式(平行掃描線)預覽這個 DXF 填滿後的樣子">' +
              '<i class="fa-solid fa-fill-drip"></i>EZCAD模擬器</button>' +
            '<a class="lab-file" href="' + esc(it.preview_url) + '" target="_blank" rel="noopener">' +
              '<i class="fa-solid fa-eye"></i>看大圖</a>' +
            (it.status === 'new'
              ? '<span class="lab-done-wrap"><button type="button" class="lab-done" data-done="' +
                esc(it.id) + '">完 成 製 作</button></span>' +
                /* 退件：這張圖根本做不出來，退回請客人重新設計。
                   ⚠ 樣式用行內寫法，不動 cloth-lab.css —— 那個檔案帶版本號快取，
                     改它就要同時改 html 的 ?v=，多一個會忘記的步驟。 */
                '<button type="button" class="lab-file" data-reject="' + esc(it.id) + '" ' +
                  'style="color:#b4232a;border-color:#e6bcbe">' +
                  '<i class="fa-solid fa-rotate-left"></i>退件</button>'
              : '') +
            (it.status === 'done'
              ? /* 補印：師傅按完成時若沒印到（印表機沒開、紙用完），
                   沒有補印就只能整張單重來。 */
                '<button type="button" class="lab-file" data-print="' + esc(it.id) + '">' +
                  '<i class="fa-solid fa-print"></i>補印製作單</button>' +
                /* 改回待製作(2026-11-23):誤按「完成製作」時用。只在完成後 UNDO_DONE_HOURS 內給,
                   放太久的「已完成」多半是真的出貨了,不該讓人隨手改回去。 */
                (canUndoDone(it)
                  ? '<button type="button" class="lab-file" data-undo-done="' + esc(it.id) + '" ' +
                      'style="color:#b45309;border-color:#f3c98b">' +
                      '<i class="fa-solid fa-rotate-left"></i>改回待製作</button>'
                  : '')
              : '') +
            (it.status === 'rejected'
              ? '<span style="color:#b4232a;font-size:13px">已退件' +
                (it.rejected_at ? '（' + esc(fmtTime(it.rejected_at)) + '）' : '') +
                '：' + esc(rejectText(it)) +
                '　客人可重新設計，不佔用一年一件的額度。</span>'
              : '') +
          '</div>' +
        '</div>' +
      '</div>';
  }

  /* 依區域篩,並把件數標在分頁上。
     -----------------------------------------------------------------
     篩在前端做:清單本來就一次抓 100 筆,再為了分區多打一次
     沒有意義,而且切分頁會變成每次都要等網路。 */
  function visibleItems() {
    if (!State.area) return State.items;
    return State.items.filter(function (it) { return areaOf(it) === State.area; });
  }

  function renderAreaTabs() {
    if (!el.area) return;
    var counts = { '': State.items.length, north: 0, south: 0, other: 0 };
    State.items.forEach(function (it) { counts[areaOf(it)]++; });

    el.area.querySelectorAll('.lab-seg-btn').forEach(function (b) {
      var k = b.dataset.a;
      var n = counts[k] || 0;
      b.querySelector('em[data-n]').textContent = n ? n : '';
      b.classList.toggle('on', k === State.area);
      /* 「其他」平時藏著,有東西才出現 —— 但【正在看它的時候不能藏】,
         否則按下去之後那顆鈕自己消失,人會以為畫面壞了。 */
      if (k === 'other') b.hidden = !n && State.area !== 'other';
    });
  }

  function render() {
    renderAreaTabs();
    var items = visibleItems();

    if (!items.length) {
      el.list.innerHTML = '<div class="lab-empty">' +
        (State.area ? AREA_LABEL[State.area] + '目前沒有' : '目前沒有') +
        (STATUS[State.status] || '') + '的項目</div>';
      return;
    }
    el.list.innerHTML = items.map(cardHtml).join('');

    /* ⚠ 一次只抓 100 筆。超過的要講出來,不能安靜地少給 ——
       製作端看到清單見底會當成「做完了」,而那時候還有東西沒列出來。 */
    if (State.total > State.items.length) {
      el.list.innerHTML +=
        '<div class="lab-empty">還有 ' + (State.total - State.items.length) +
        ' 件沒有列出來(一次最多 100 件)。做完上面這些再重新整理就會出現。</div>';
    }

    // 縮放版取不到時退回原圖(用事件,不用內聯 onerror)
    el.list.querySelectorAll('.lab-thumb[data-full]').forEach(function (img) {
      img.addEventListener('error', function back() {
        img.removeEventListener('error', back);
        img.src = img.dataset.full;
      });
    });
  }

  function load() {
    hide(el.msg);
    el.list.innerHTML = '<div class="lab-empty">載入中…</div>';
    return call({ action: 'list', status: State.status, product: State.product, limit: 100 })
      .then(function (d) {
        State.items = d.items || [];
        /* 🚨 前端再篩一次。這【不是】主要機制,主要機制是上面那個
           product 參數(cloth-admin 交給資料庫篩)。

           留這一道的理由:函式那三行如果還沒部署,它會把 product
           整個忽略、回傳全部 —— 而畫面上「品項:眼鏡盒」是深色的、
           清單裡卻一排眼鏡布。那不是少篩了,是【畫面在說謊】,
           而製作端會照著做。

           ⚠ 它補不了筆數:總數仍然是伺服器算的。所以看到「眼鏡盒」
             那一頁是空的、而產線那排還有數字,就表示函式還沒補。 */
        var raw = d.items || [];
        var same = function (it) { return (it.product || 'cloth') === State.product; };
        if (State.product) State.items = raw.filter(same);
        State.total = Number(d.total || State.items.length);
        /* 2026-12-18:伺服器沒照品項篩的時候(回來的清單混著別的品項),往後翻頁把這個品項找齊。
           起因:cloth-admin 的品項白名單沒有 'lens',選「鏡你所想」時回的是全部品項的前 100 筆,
           待製作一多,鏡片刻圖就被擠到後面、師傅看不到。函式補上之後這段不會跑(清單不再混品項)。
           最多再翻 10 頁(每頁 200 筆);翻完總數改用實際找到的筆數,不然會顯示成全部品項的數字。 */
        var want = State.product, st = State.status;
        var mixed = want && raw.some(function (it) { return !same(it); });
        if (!mixed || raw.length >= Number(d.total || 0)) { render(); return; }
        var got = State.items.slice(), off = raw.length, all = Number(d.total || 0), pages = 0;
        var more = function () {
          if (off >= all || pages >= 10) return Promise.resolve();
          pages++;
          return call({ action: 'list', status: st, product: want, limit: 200, offset: off }).then(function (x) {
            var rows = x.items || [];
            got = got.concat(rows.filter(function (it) { return (it.product || 'cloth') === want; }));
            off += rows.length;
            return rows.length ? more() : null;
          });
        };
        return more().then(function () {
          if (State.product !== want || State.status !== st) return;   // 中途切了分頁:不要蓋掉新的清單
          State.items = got; State.total = got.length; render();
        });
      })
      .catch(function (e) {
        /* 通行碼被換掉時要退回輸入畫面,不要留在一個永遠載不出東西的列表。 */
        if (e.code === '403') { forget(); return; }
        el.list.innerHTML = '';
        el.msg.textContent = '載入失敗:' + e.message;
        el.msg.className = 'lab-msg is-err';
        show(el.msg);
      });
  }

  /* ---------- DXF ---------- */

  function widthMm(id) {
    var input = el.list.querySelector('[data-w="' + id + '"]');
    var v = Number(input && input.value);
    return Number.isFinite(v) && v > 0 ? v : 90;
  }

  /* =============================================================
     EZCAD模擬器
     -------------------------------------------------------------
     EZCAD 的「填充」不是把區域塗黑,是用固定間距的平行線在封閉輪廓
     內來回掃 —— 雷射本來就只能沿著線走。所以這裡也畫掃描線。

     為什麼不畫實心色塊:師傅要判斷的是「這個線間距蓋不蓋得到細節」,
     而實心圖【看不出那件事】。線距 0.4mm 的貓毛會斷成一截一截,
     畫成實心就完全看不出來,等到刻壞才知道。

     幾何來自 LohasDxf.fromSvg().rings —— 也就是【DXF 檔案裡的
     那一份】,不是原始 SVG。兩者差在縮放、旋轉與簡化,
     拿原圖來畫等於模擬了一個不存在的檔案。

     挖洞靠 clip-rule="evenodd",與 dxf.js 輸出封閉輪廓的語意一致。
     ============================================================= */
  /* 雷射光點的直徑(公釐)。掃描線的線寬就是它 ——
     線距小於光點時線會重疊,看起來實心;線距大於光點時中間會露出布色。
     0.05 是常見的光纖雷雕機規格,不同機台略有出入,
     但要改請改這裡,不要在 CSS 裡另外寫一個好看的值蓋掉。 */
  var SPOT_MM = 0.05;

  /* board:模擬的底材。眼鏡布是 150 × 150 的布;眼鏡盒是 160 × 70 的盒蓋,
     而且要照客人擺的位置放、畫出 120 × 45 的雕刻範圍(2026-10-04)——
     一律畫在布的正中間的話,師傅看不出盒子上的圖會不會太靠邊。 */
  var Sim = { rings: null, w: 0, h: 0, name: '', board: null, place: null };

  /* 為什麼用 canvas 而不是 SVG:
     -----------------------------------------------------------------
     光點只有 0.05mm。畫面上 150mm 的布若畫成 250px,那是 0.08 個像素 ——
     SVG 會把每一條線抗鋸齒成幾乎透明的灰,線距 0.05(實際上是實心)
     看起來卻是淡灰色,完全誤導。而且那是兩三千個 DOM 節點。

     canvas 可以自己決定解析度:下面用 20 px/mm,光點剛好 1 個像素,
     線距與光點的比例就能被誠實地畫出來 ——
     線距 0.05 時線與線相接(實心),線距 0.4 時中間露出布色。 */
  var PX_PER_MM = 20;
  var CLOTH_MM = 150;

  function boardFor(it) {
    if (isLens(it)) {
      var lp = it.placement || {};
      return { w: Number(lp.lens_w) || 55, h: Number(lp.lens_h) || 45, color: '#dfe8ec', name: '鏡片', area: null };
    }
    if (it && it.product === 'case') {
      return { w: CASE_LID_MM.w, h: CASE_LID_MM.h, color: '#a8794f', name: '盒蓋', area: CASE_AREA_MM };
    }
    /* 付費眼鏡布:布的正中間畫 90 × 90 的刻圖範圍,圖照客人擺的位置放;布色照他選的顏色。 */
    if (isClothPlate(it)) {
      /* 款式名稱(variant)來自 cloth-shop.html 的 styles[].name,兩邊要同一個字。
         卷軸鏡布(2944):卷軸含卷筒 150 × 152(商品照 378 × 382 px),
         刻圖範圍左右置中、離上緣約 21 mm(頁面上的框就在那裡,下方是 LOHAS 標誌)。 */
      if (it.variant === '卷軸鏡布') {
        return { w: CLOTH_MM, h: 152, color: '#ead9b5', name: '卷軸鏡布',
                 area: CLOTH_AREA_MM, areaY: 21 };
      }
      /* 科技布(2943)是 150 × 180(由商品照比例 318:381 推得),刻圖範圍在正中間 ——
         與 cloth-shop.html 的 plate 一致。實際尺寸若不同,兩邊要一起改。 */
      return { w: CLOTH_MM, h: 180, color: CLOTH_COLORS[it.variant] || CLOTH_COLORS['灰色'],
               name: it.variant || '布', area: CLOTH_AREA_MM };
    }
    return { w: CLOTH_MM, h: CLOTH_MM, color: '#ece5d7', name: '布', area: null };
  }

  function ringsPath() {
    var p = new Path2D();
    Sim.rings.forEach(function (r) {
      r.forEach(function (pt, i) {
        var x = pt[0], y = Sim.h - pt[1];          // DXF 的 Y 向上,畫布向下
        if (i) p.lineTo(x, y); else p.moveTo(x, y);
      });
      p.closePath();
    });
    return p;
  }

  function drawSim() {
    var stage = document.getElementById('simStage');
    if (!stage || !Sim.rings) return;

    var gap = Number(document.getElementById('simGap').value) || 0.05;
    var ang = Number(document.getElementById('simAng').value) || 0;
    var edge = document.getElementById('simEdge').checked;

    var B = Sim.board || boardFor(null);
    var NW = B.w * PX_PER_MM, NH = B.h * PX_PER_MM;   // 布 3000×3000、盒蓋 3200×1400
    var cv = stage.querySelector('canvas');
    if (!cv) {
      cv = document.createElement('canvas');
      cv.className = 'sim-canvas';
      stage.innerHTML = '';
      stage.appendChild(cv);
    }
    // ⚠ 每次都要設:布和盒蓋的比例不同,沿用上一件的畫布尺寸會把圖壓扁
    if (cv.width !== NW) cv.width = NW;
    if (cv.height !== NH) cv.height = NH;
    var cx = cv.getContext('2d');

    cx.setTransform(1, 0, 0, 1, 0, 0);
    cx.fillStyle = B.color;                        // 布色 / 木色
    cx.fillRect(0, 0, NW, NH);

    cx.save();
    cx.scale(PX_PER_MM, PX_PER_MM);

    /* 眼鏡盒:畫出雕刻範圍,圖照客人擺的位置放(x、y 是相對範圍的 0~1)。
       眼鏡布:維持置中(布上的位置不是對著固定範圍量的)。 */
    var ox = (B.w - Sim.w) / 2, oy = (B.h - Sim.h) / 2;
    if (B.area) {
      var ax = (B.w - B.area.w) / 2;
      var ay = B.areaY != null ? B.areaY : (B.h - B.area.h) / 2;   // 卷軸的範圍不在正中間
      cx.save();
      cx.setLineDash([1.2, 0.8]);
      cx.strokeStyle = 'rgba(255,255,255,.75)';
      cx.lineWidth = 0.25;
      cx.strokeRect(ax, ay, B.area.w, B.area.h);
      cx.restore();
      var px = Number(Sim.place && Sim.place.x), py = Number(Sim.place && Sim.place.y);
      if (!Number.isFinite(px)) px = 0.5;
      if (!Number.isFinite(py)) py = 0.5;
      ox = ax + B.area.w * px - Sim.w / 2;
      oy = ay + B.area.h * py - Sim.h / 2;
    }
    cx.translate(ox, oy);

    var path = ringsPath();

    cx.save();
    cx.clip(path, 'evenodd');                      // 挖洞:與 dxf.js 的封閉輪廓語意一致

    /* 掃描線。先在一個夠大的正方形裡畫滿水平線再整組旋轉 ——
       用對角線當邊長,轉任何角度都不會露出邊緣。 */
    var diag = Math.sqrt(Sim.w * Sim.w + Sim.h * Sim.h) + 2;
    var n = Math.ceil(diag / gap);
    cx.translate(Sim.w / 2, Sim.h / 2);
    cx.rotate(ang * Math.PI / 180);
    cx.strokeStyle = '#2b2620';
    cx.lineWidth = Math.min(gap, SPOT_MM);         // 線寬＝光點,不可超過線距
    cx.beginPath();
    var half = diag / 2;
    for (var i = 0; i <= n; i++) {
      var y = -half + i * gap;
      cx.moveTo(-half, y);
      cx.lineTo(half, y);
    }
    cx.stroke();
    cx.restore();

    if (edge) {
      cx.strokeStyle = '#c0392b';
      cx.lineWidth = 0.08;
      cx.stroke(path);
    }
    cx.restore();

    var cover = Math.min(1, SPOT_MM / gap) * 100;
    document.getElementById('simInfo').textContent =
      Sim.rings.length + ' 條輪廓 · ' + n.toLocaleString() + ' 條掃描線 · 覆蓋 ' +
      cover.toFixed(0) + '% · ' + Sim.w.toFixed(1) + '×' + Sim.h.toFixed(1) + ' mm' +
      ' · ' + B.name + ' ' + B.w + '×' + B.h + ' mm' +
      (B.area ? '(雕刻範圍 ' + B.area.w + '×' + B.area.h + ')' : '');
  }

  function openSim(id, btn) {
    var it = State.items.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!it || !window.LohasDxf) return;
    var label = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = '計算中…';

    fetch(it.svg_url)
      .then(function (r) { if (!r.ok) throw new Error('線稿檔取不到(' + r.status + ')'); return r.text(); })
      .then(function (svg) {
        var out = window.LohasDxf.fromSvg(svg, {
          widthMm: widthMm(it.id),
          rotateDeg: Number(it.placement && it.placement.rot) || 0,
          mode: 'outline',
        });
        Sim.rings = out.rings; Sim.w = out.widthMm; Sim.h = out.heightMm;
        Sim.name = it.design_name || '';
        Sim.board = boardFor(it);
        Sim.place = isLens(it) ? null : (it.placement || null);   // 鏡片的位置看位置圖,模擬器只看圖形本身
        document.getElementById('simTitle').textContent =
          'EZCAD模擬器　' + Sim.name;
        document.getElementById('simBack').hidden = false;
        document.body.style.overflow = 'hidden';
        drawSim();
      })
      .catch(function (e) { LohasUI.alert('模擬失敗:' + e.message); })
      .finally(function () { btn.disabled = false; btn.innerHTML = label; });
  }

  function closeSim() {
    var b = document.getElementById('simBack');
    if (!b || b.hidden) return;
    b.hidden = true;
    document.body.style.overflow = '';
    document.getElementById('simStage').innerHTML = '';   // 幾萬條線不要留在 DOM 裡
    Sim.rings = null;
  }

  function bindSim() {
    var back = document.getElementById('simBack');
    if (!back || back.dataset.bound) return;
    back.dataset.bound = '1';
    back.addEventListener('click', function (e) {
      // 點灰底或叉叉都關;點到框內不關
      if (e.target === back || e.target.closest('#simX')) closeSim();
    });
    ['simGap', 'simAng', 'simEdge'].forEach(function (k) {
      document.getElementById(k).addEventListener('change', drawSim);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeSim();
    });
  }

  /* 開始製作(2026-11-03)。第一次下載 SVG／DXF 時告訴伺服器 ——
     從這一刻起客人就不能再修改。伺服器回【目前】的圖檔:
     這張卡若是客人改之前載入的,換成新的再下載,不然會刻到舊的那張。
     ⚠ 伺服器沒回應時照樣讓他下載(不能因為這一步卡住產線),但會提醒一句。 */
  function ensureStart(it) {
    if (!it || it.status !== 'new') return Promise.resolve(it);
    return call({ action: 'start', id: it.id })
      .then(function (d) {
        if (d && d.svg_url && d.svg_url !== it.svg_url) {
          LohasUI.alert('⚠ 客人剛剛修改了這一件的設計,已換成最新的圖檔。\n請以這次下載的檔案為準。');
          it.svg_url = d.svg_url;
          if (d.preview_url) it.preview_url = d.preview_url;
          if (d.placement) it.placement = d.placement;
          if (d.design_name) it.design_name = d.design_name;
        }
        if (d) { it.lab_started_at = d.lab_started_at || it.lab_started_at; it.edit_count = d.edit_count; it.edited_at = d.edited_at; }
        return it;
      })
      .catch(function (e) {
        console.warn('[cloth-lab] 開始製作標記失敗', e);
        LohasUI.alert('提醒:沒辦法通知系統「已開始製作」,客人可能還能修改。\n刻之前請重新整理確認圖檔沒變。');
        return it;
      });
  }

  function downloadDxf(id, btn, mode) {
    var it = State.items.filter(function (x) { return String(x.id) === String(id); })[0];
    if (!it || !window.LohasDxf) return;

    var label = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = '轉換中…';

    ensureStart(it)
      .then(function () { return fetch(it.svg_url); })
      .then(function (r) {
        if (!r.ok) throw new Error('線稿檔取不到(' + r.status + ')');
        return r.text();
      })
      .then(function (svg) {
        /* ⚠ 旋轉一定要一起帶。客人在眼鏡布那一頁把圖轉了幾度,
           這裡不帶的話輸出的是【正的】—— 而那要等成品送到他手上
           才會被發現。 */
        var out = window.LohasDxf.fromSvg(svg, {
          widthMm: widthMm(it.id),
          rotateDeg: Number(it.placement && it.placement.rot) || 0,
          mode: mode === 'fill' ? 'fill' : 'outline',
        });
        /* ⚠ 轉檔時有沒完整還原的東西就一定要說。
           2026-09-03 之前這種情況是靜默的,結果 Q 指令壞了兩個月 ——
           檔案照樣下載得到、看起來也像那張圖,只是形狀不對。 */
        if (out.warnings && out.warnings.length) {
          LohasUI.alert('⚠ 這張圖有轉不完整的地方:\n\n' + out.warnings.join('\n') +
                '\n\n檔案還是會下載,但刻之前請先跟原圖比對一下。');
        }
        var blob = new Blob([out.dxf], { type: 'application/dxf' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        /* 🚨 檔名【只用英數字】(2026-10-15)。
           原本是「作品名稱-id」,作品名稱留中文。新竹 1756238207 打字「莅宸」——
           「莅」不在 Big5 裡,而 EZCAD 是用系統 Big5 處理路徑的舊軟體,
           檔名有 Big5 沒有的字就回「檔案無法開啟」;檔案內容本身完全正常。
           瀏覽器沒辦法判斷一個字在不在 Big5,所以乾脆不放中文:
           用卡片與製作單上印的短碼(shortOf),師傅一樣對得起來。
           檔名帶上模式 —— 兩個檔案放在同一個下載資料夾裡,
           少了這個就分不出哪個是哪個,而它們長得完全一樣。 */
        a.href = url;
        a.download = (it.product === 'case' ? 'case' : isLens(it) ? 'lens' : 'cloth') + '-' + shortOf(it.id) +
                     (out.mode === 'fill' ? '-fill' : '-outline') + '.dxf';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      })
      .catch(function (e) { LohasUI.alert('轉換失敗:' + e.message); })
      .finally(function () { btn.disabled = false; btn.innerHTML = label; });
  }

  /* ---------- 通行碼 ---------- */

  function enter() {
    var code = (el.code.value || '').trim();
    if (!code) { el.code.focus(); return; }
    if (State.busy) return;

    State.busy = true;
    el.enter.disabled = true;
    el.enter.textContent = '檢 查 中';
    hide(el.gateErr);

    State.code = code;
    call({ action: 'list', status: 'new', limit: 1 })
      .then(function () {
        try { localStorage.setItem(CONFIG.CODE_KEY, code); } catch (e) {}
        openList();
      })
      .catch(function (e) {
        State.code = '';
        el.gateErr.textContent = e.message;
        show(el.gateErr);
      })
      .finally(function () {
        State.busy = false;
        el.enter.disabled = false;
        el.enter.textContent = '進 入';
      });
  }

  function openList() {
    hide(el.gate);
    show(el.body);
    show(el.out);
    load();
  }

  function forget() {
    try { localStorage.removeItem(CONFIG.CODE_KEY); } catch (e) {}
    State.code = '';
    State.items = [];
    hide(el.body);
    hide(el.out);
    show(el.gate);
    el.code.value = '';
    el.gateErr.textContent = '通行碼已失效,請重新輸入。';
    show(el.gateErr);
  }

  /* ---------- 啟動 ---------- */

  /* =============================================================
     儀表板
     -------------------------------------------------------------
     ⚠ 它抓的是【全部】資料,不是上面兩排篩選之後的那 100 筆。
       算比例、算平均耗時如果只看子集,數字會是錯的而且看不出來。

     資料沿用既有的 cloth-admin `list` —— 它支援 limit/offset 並回傳
     total,分頁抓完就好。刻意【不新增 Edge Function 動作】:
     線上那份 cloth-admin 比 repo 新(它認得 rejected,repo 版不認),
     動它就得先 Download 再合併,而這個功能不需要付那個代價。
     ============================================================= */

  var DASH_PAGE = 200;          // list 動作的單次上限
  var DASH_MAX  = 5000;         // 保險絲:再多就不要一直打
  /* from / to 是 YYYY-MM-DD,空字串代表不限。
     快捷鍵(近 30 天…)也是換算成 from,不另外存一個 range ——
     兩套狀態並存的話,一定會出現「按了近 30 天但日期框還寫著上個月」
     這種畫面與數字對不起來的情況。 */
  var Dash = { rows: null, from: '', to: '', loading: false };

  function dashDays(a, b) {
    if (!a || !b) return null;
    var d = (new Date(b) - new Date(a)) / 86400000;
    return isFinite(d) && d >= 0 ? d : null;
  }

  function dashMonth(s) {
    if (!s) return '(無)';
    var d = new Date(s);
    if (isNaN(d)) return '(無)';
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  var SRC_LABEL = { market: '市集刻圖', draw: '手繪' };
  var ST_LABEL  = { 'new': '待製作', done: '已完成', rejected: '已退件', archived: '已封存', withdrawn: '客人已撤回' };

  /* 分頁把全部抓回來。
     ⚠ 不帶 status —— 帶了就只拿得到那一種,而儀表板要算的正是比例。 */
  function dashFetchAll() {
    var all = [];
    function next(offset) {
      return call({ action: 'list', limit: DASH_PAGE, offset: offset })
        .then(function (d) {
          var items = (d && d.items) || [];
          all = all.concat(items);
          var total = (d && d.total) || all.length;
          if (all.length < Math.min(total, DASH_MAX) && items.length === DASH_PAGE) {
            return next(offset + DASH_PAGE);
          }
          return { rows: all, total: total };
        });
    }
    return next(0);
  }

  /* 把時間戳換成台北時區的 YYYY-MM-DD。
     ⚠ 不能直接切 ISO 字串的前 10 碼 —— 那是 UTC 的日期。
       台北 9/1 早上 7 點在 UTC 是 8/31,照 UTC 切的話,
       選「9/1 到 9/30」會漏掉每天早上 8 點前送的件,
       而漏掉的量很小、看起來只是「那天比較少」。 */
  function dayKey(s) {
    if (!s) return '';
    var d = new Date(s);
    if (isNaN(d)) return '';
    return d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });  // YYYY-MM-DD
  }

  /* 起訖都是【含當天】。使用者說「9/1 到 9/30」時,
     心裡想的一定是包含 9/30 那一整天。 */
  function dashInRange(it) {
    if (!Dash.from && !Dash.to) return true;
    var k = dayKey(it.created_at);
    if (!k) return false;
    if (Dash.from && k < Dash.from) return false;
    if (Dash.to && k > Dash.to) return false;
    return true;
  }

  function rangeText() {
    if (!Dash.from && !Dash.to) return '全部';
    if (Dash.from && Dash.to) return Dash.from + ' ～ ' + Dash.to;
    if (Dash.from) return Dash.from + ' 起';
    return '至 ' + Dash.to;
  }

  /* 檔名用的區間字串。沒有選就用今天當日期戳。 */
  function rangeStamp() {
    if (Dash.from || Dash.to) {
      return (Dash.from || '開始').replace(/-/g, '') + '-' +
             (Dash.to || '今天').replace(/-/g, '');
    }
    return dashStamp();
  }

  function dashGroup(rows, keyFn, labelFn) {
    var m = {};
    rows.forEach(function (it) {
      var k = keyFn(it);
      if (k === null || k === undefined) return;
      k = String(k);
      if (!m[k]) {
        m[k] = { key: k, label: labelFn ? labelFn(it) : k, n: 0, done: 0, wait: 0, days: [] };
      }
      var g = m[k];
      g.n++;
      if (it.status === 'done') {
        g.done++;
        var d = dashDays(it.created_at, it.done_at);
        if (d !== null) g.days.push(d);
      } else if (it.status === 'new') {
        g.wait++;
      }
    });
    return Object.keys(m).map(function (k) { return m[k]; })
      .sort(function (a, b) { return b.n - a.n; });
  }

  function dashAvg(arr) {
    if (!arr.length) return null;
    var s = 0;
    arr.forEach(function (v) { s += v; });
    return s / arr.length;
  }

  function fmtDays(v) {
    if (v === null) return '—';
    if (v < 1) return (v * 24).toFixed(1) + ' 小時';
    return v.toFixed(1) + ' 天';
  }

  function kpiHtml(label, value, sub) {
    return '<div class="lab-kpi"><div class="lab-kpi-label">' + esc(label) + '</div>' +
           '<div class="lab-kpi-value">' + esc(String(value)) + '</div>' +
           (sub ? '<div class="lab-kpi-sub">' + esc(sub) + '</div>' : '') + '</div>';
  }

  function dashTable(title, cols, rows, note) {
    if (!rows.length) {
      return '<div class="lab-table-box"><h3>' + esc(title) + '</h3>' +
             '<p class="lab-table-empty">沒有資料</p></div>';
    }
    var head = cols.map(function (c) {
      return '<th' + (c.num ? ' class="num"' : '') + '>' + esc(c.t) + '</th>';
    }).join('');
    var body = rows.map(function (r) {
      return '<tr>' + cols.map(function (c) {
        return '<td' + (c.num ? ' class="num"' : '') + '>' + esc(String(c.v(r))) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    return '<div class="lab-table-box"><h3>' + esc(title) + '</h3>' +
           (note ? '<p class="lab-table-note">' + esc(note) + '</p>' : '') +
           '<div class="lab-table-scroll"><table class="lab-table">' +
           '<thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div></div>';
  }

  function renderDash() {
    var kpis = $('dashKpis'), tables = $('dashTables'), note = $('dashNote');
    if (!kpis || !tables || !note) return;

    if (Dash.loading) {
      note.textContent = '載入中…';
      kpis.innerHTML = ''; tables.innerHTML = '';
      return;
    }
    if (!Dash.rows) { note.textContent = ''; return; }

    // 客人撤回的不算工作量(2026-11-03),不然總件數與完成率會被拉低
    var rows = Dash.rows.filter(dashInRange)
      .filter(function (it) { return it.status !== 'withdrawn'; });
    var done = rows.filter(function (it) { return it.status === 'done'; });
    var waitN = rows.filter(function (it) { return it.status === 'new'; }).length;
    var rejN  = rows.filter(function (it) { return it.status === 'rejected'; }).length;
    var lead  = dashAvg(done.map(function (it) { return dashDays(it.created_at, it.done_at); })
                            .filter(function (v) { return v !== null; }));
    var members = {};
    rows.forEach(function (it) { if (it.erpid || it.mid) members[it.erpid || it.mid] = 1; });

    note.textContent = '共 ' + rows.length + ' 件(' + rangeText() + ')' +
      (Dash.rows.length >= DASH_MAX ? '　⚠ 已達 ' + DASH_MAX + ' 筆上限,較舊的沒有計入' : '');

    kpis.innerHTML =
      kpiHtml('總件數', rows.length) +
      kpiHtml('待製作', waitN) +
      kpiHtml('已完成', done.length,
              rows.length ? Math.round(done.length / rows.length * 100) + '%' : '') +
      kpiHtml('已退件', rejN) +
      kpiHtml('平均製作耗時', fmtDays(lead), '送單到完成') +
      kpiHtml('會員數', Object.keys(members).length, '有送過件的');

    var byStore = dashGroup(rows,
      function (it) { return it.store_erpid || it.store_name || '(未選門市)'; },
      function (it) { return it.store_name || it.store_erpid || '(未選門市)'; });
    var byCity  = dashGroup(rows, function (it) { return it.store_city || '(未填)'; });
    var byMonth = dashGroup(rows, function (it) { return dashMonth(it.created_at); })
      .sort(function (a, b) { return a.key < b.key ? 1 : -1; });
    var bySrc   = dashGroup(rows, function (it) { return it.source || '(未知)'; },
      function (it) { return SRC_LABEL[it.source] || it.source || '(未知)'; });
    var byMember = dashGroup(rows, function (it) { return it.erpid || it.mid || '(無編號)'; })
      .slice(0, 30);

    tables.innerHTML =
      dashTable('依門市', [
        { t: '門市',     v: function (r) { return r.label; } },
        { t: '件數',     num: 1, v: function (r) { return r.n; } },
        { t: '已完成',   num: 1, v: function (r) { return r.done; } },
        { t: '待製作',   num: 1, v: function (r) { return r.wait; } },
        { t: '平均耗時', num: 1, v: function (r) { return fmtDays(dashAvg(r.days)); } }
      ], byStore) +
      dashTable('依縣市', [
        { t: '縣市',     v: function (r) { return r.key; } },
        { t: '件數',     num: 1, v: function (r) { return r.n; } },
        { t: '已完成',   num: 1, v: function (r) { return r.done; } },
        { t: '平均耗時', num: 1, v: function (r) { return fmtDays(dashAvg(r.days)); } }
      ], byCity) +
      dashTable('依月份(送單月)', [
        { t: '月份',       v: function (r) { return r.key; } },
        { t: '送單',       num: 1, v: function (r) { return r.n; } },
        { t: '其中已完成', num: 1, v: function (r) { return r.done; } },
        { t: '平均耗時',   num: 1, v: function (r) { return fmtDays(dashAvg(r.days)); } }
      ], byMonth) +
      dashTable('依來源', [
        { t: '來源',     v: function (r) { return r.label; } },
        { t: '件數',     num: 1, v: function (r) { return r.n; } },
        { t: '已完成',   num: 1, v: function (r) { return r.done; } },
        { t: '平均耗時', num: 1, v: function (r) { return fmtDays(dashAvg(r.days)); } }
      ], bySrc) +
      dashTable('依會員(件數前 30)', [
        { t: '會員編號', v: function (r) { return r.key; } },
        { t: '件數',     num: 1, v: function (r) { return r.n; } },
        { t: '已完成',   num: 1, v: function (r) { return r.done; } }
      ], byMember,
        '眼鏡布是一年一件,同一個編號出現多次通常是退件重做或內部測試帳號。');
  }

  /* ===== 匯出 =====
     -------------------------------------------------------------
     兩種都給:
       CSV   零依賴、任何工具都讀得開,但只有一張表
       Excel 多工作表(明細＋五張統計各一頁),排產在看的人比較好用

     ⚠ Excel 用 SheetJS,而且是【按下去才載】。
       那支約 400KB —— 製作端多數時候只是看儀表板,
       沒有理由讓每個人開頁就多背一個函式庫。
       CDN 只用 cdnjs(這一頁的 qrcodejs 也是從那裡來的)。 */
  var XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  /* 含縮圖的版本用 ExcelJS(2026-11-27):SheetJS 免費版只能寫文字與數字,放不了圖片。
     一樣【按下去才載】,約 1MB。 */
  var EXCELJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js';
  var libLoading = {};

  function loadLib(url, globalName) {
    if (window[globalName]) return Promise.resolve(window[globalName]);
    if (libLoading[url]) return libLoading[url];
    libLoading[url] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = url;
      s.onload = function () {
        if (window[globalName]) resolve(window[globalName]);
        else { libLoading[url] = null; reject(new Error('Excel 元件載入失敗')); }
      };
      /* 載不到要講清楚是「載不到元件」,不是「匯出壞了」——
         公司網路擋 CDN 是很常見的情況,而那時 CSV 仍然可用。 */
      s.onerror = function () {
        libLoading[url] = null;
        reject(new Error('Excel 元件載入失敗(可能是網路擋掉了 CDN)。\n請改用「匯出 CSV」,內容一樣(CSV 沒有縮圖,只有圖片連結)。'));
      };
      document.head.appendChild(s);
    });
    return libLoading[url];
  }
  function loadXlsx()    { return loadLib(XLSX_URL, 'XLSX'); }
  function loadExcelJS() { return loadLib(EXCELJS_URL, 'ExcelJS'); }

  function downloadBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  /* 連結只收 https —— 網址最後會變成 Excel 裡可以點的超連結 */
  function safeLink(u) { return /^https:\/\//.test(u || '') ? u : ''; }

  function dashStamp() {
    var d = new Date();
    return String(d.getFullYear()) +
           String(d.getMonth() + 1).padStart(2, '0') +
           String(d.getDate()).padStart(2, '0');
  }

  /* 明細的欄位定義,CSV 與 Excel 共用一份 ——
     兩邊各寫一份的話,加了欄位只改一邊,而沒有人會發現。 */
  function detailCols() {
    return [
      ['會員編號', function (r) { return r.erpid || r.mid || ''; }],
      ['門市代號', function (r) { return r.store_erpid || ''; }],
      ['門市',     function (r) { return r.store_name || ''; }],
      ['縣市',     function (r) { return r.store_city || ''; }],
      ['來源',     function (r) { return SRC_LABEL[r.source] || r.source || ''; }],
      ['刻圖名稱', function (r) { return r.design_name || ''; }],
      ['狀態',     function (r) { return ST_LABEL[r.status] || r.status || ''; }],
      ['送單時間', function (r) { return fmtTime(r.created_at); }],
      ['完成時間', function (r) { return r.done_at ? fmtTime(r.done_at) : ''; }],
      ['製作天數', function (r) {
        var d = dashDays(r.created_at, r.done_at);
        /* Excel 要的是數字不是字串,不然沒辦法排序與加總。
           CSV 那一側會再轉成文字。 */
        return d === null ? '' : Number(d.toFixed(2));
      }],
      ['編號',     function (r) { return r.id || ''; }],
      /* 第三格 'link':兩種 Excel 都顯示成可以點的「開啟」,CSV 放網址本身 */
      ['預覽圖',   function (r) { return safeLink(r.preview_url); }, 'link']
    ];
  }
  /* 明細欄寬,順序跟 detailCols() 一樣 —— 加欄位時這裡也要加 */
  var DETAIL_WIDTHS = [12, 10, 16, 10, 10, 20, 9, 14, 14, 10, 38, 10];
  var STAT_WIDTHS = [20, 8, 9, 9, 14];

  /* 五張統計,兩種 Excel 共用。avg 給數字,讓 Excel 可以再排序 */
  function dashStatSheets(rows) {
    function sheet(name, keyTitle, groups) {
      var a = [[keyTitle, '件數', '已完成', '待製作', '平均製作天數']];
      groups.forEach(function (g) {
        var avg = dashAvg(g.days);
        a.push([g.label || g.key, g.n, g.done, g.wait,
                avg === null ? '' : Number(avg.toFixed(2))]);
      });
      return { name: name, aoa: a };
    }
    return [
      sheet('依門市', '門市', dashGroup(rows,
        function (it) { return it.store_erpid || it.store_name || '(未選門市)'; },
        function (it) { return it.store_name || it.store_erpid || '(未選門市)'; })),
      sheet('依縣市', '縣市', dashGroup(rows,
        function (it) { return it.store_city || '(未填)'; })),
      sheet('依月份', '月份', dashGroup(rows,
        function (it) { return dashMonth(it.created_at); })
        .sort(function (a, b) { return a.key < b.key ? 1 : -1; })),
      sheet('依來源', '來源', dashGroup(rows,
        function (it) { return it.source || '(未知)'; },
        function (it) { return SRC_LABEL[it.source] || it.source || '(未知)'; })),
      sheet('依會員', '會員編號', dashGroup(rows,
        function (it) { return it.erpid || it.mid || '(無編號)'; }))
    ];
  }

  function dashRowsNow() {
    return Dash.rows ? Dash.rows.filter(dashInRange) : [];
  }

  function dashXlsx() {
    if (!Dash.rows) { LohasUI.alert('資料還沒載入完成,請稍候'); return; }
    var rows = dashRowsNow();
    if (!rows.length) { LohasUI.alert('這個期間沒有資料'); return; }

    var btn = $('dashXlsx');
    if (btn) { btn.disabled = true; btn.textContent = '產生中…'; }

    loadXlsx().then(function (XLSX) {
      var wb = XLSX.utils.book_new();

      // 明細
      var cols = detailCols();
      var aoa = [cols.map(function (c) { return c[0]; })];
      rows.forEach(function (r) {
        aoa.push(cols.map(function (c) { return c[1](r); }));
      });
      var wsDetail = XLSX.utils.aoa_to_sheet(aoa);
      wsDetail['!cols'] = DETAIL_WIDTHS.map(function (w) { return { wch: w }; });
      // 連結欄:顯示「開啟」,點了開圖(網址本身太長,排產的人用不到)
      cols.forEach(function (c, ci) {
        if (c[2] !== 'link') return;
        rows.forEach(function (r, ri) {
          var url = c[1](r);
          if (!url) return;
          wsDetail[XLSX.utils.encode_cell({ r: ri + 1, c: ci })] =
            { t: 's', v: '開啟', l: { Target: url } };
        });
      });
      XLSX.utils.book_append_sheet(wb, wsDetail, '明細');

      dashStatSheets(rows).forEach(function (s) {
        var ws = XLSX.utils.aoa_to_sheet(s.aoa);
        ws['!cols'] = STAT_WIDTHS.map(function (w) { return { wch: w }; });
        XLSX.utils.book_append_sheet(wb, ws, s.name);
      });

      XLSX.writeFile(wb, '眼鏡布製作紀錄_' + rangeStamp() + '.xlsx');
    }).catch(function (err) {
      LohasUI.alert(err.message || 'Excel 匯出失敗');
    }).then(function () {
      if (btn) { btn.disabled = false; btn.textContent = '匯出 Excel'; }
    });
  }

  /* ===== 匯出 Excel(含縮圖)=====
     每一列第一格放一張 80×80 的合成圖縮圖,給要印出來或傳給別人看的時候用。
     ⚠ 每張圖都要先下載、畫成 JPEG 才放得進去 —— 件數多時會慢、檔案也大,
       所以超過 THUMB_WARN 件先問一聲。只要資料的話「匯出 Excel」快得多。
     ⚠ 圖讀不到(網路、圖被刪)那一格寫「(讀不到)」,不要讓整份匯出失敗;
       旁邊的「預覽圖」連結照樣可以點。 */
  var THUMB_PX = 160;      // 實際畫進 Excel 是 80×80,給兩倍免得高解析螢幕上糊掉
  var THUMB_SHOW = 80;
  var THUMB_WARN = 150;
  var THUMB_PARALLEL = 6;

  function thumbJpeg(url) {
    return new Promise(function (resolve) {
      if (!url) { resolve(null); return; }
      var img = new Image();
      var timer = setTimeout(function () { resolve(null); }, 20000);
      /* 要畫進 canvas 再取出來,圖片必須允許跨網域(Supabase 回 Access-Control-Allow-Origin: *)。
         沒有 crossOrigin 的話 toDataURL 會丟 SecurityError。 */
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        clearTimeout(timer);
        try {
          var c = document.createElement('canvas');
          c.width = c.height = THUMB_PX;
          var g = c.getContext('2d');
          g.fillStyle = '#fff';          // JPEG 沒有透明,先鋪白底
          g.fillRect(0, 0, THUMB_PX, THUMB_PX);
          var s = Math.min(THUMB_PX / img.naturalWidth, THUMB_PX / img.naturalHeight);
          var w = img.naturalWidth * s, h = img.naturalHeight * s;
          g.drawImage(img, (THUMB_PX - w) / 2, (THUMB_PX - h) / 2, w, h);
          resolve(c.toDataURL('image/jpeg', 0.85));
        } catch (e) { resolve(null); }
      };
      img.onerror = function () { clearTimeout(timer); resolve(null); };
      img.src = thumbUrl(url, THUMB_PX);
    });
  }

  /* 同時最多抓 n 張。一次全部丟出去的話,幾百個請求會把瀏覽器與 Supabase 一起塞住 */
  function mapLimit(list, n, fn) {
    var out = new Array(list.length), i = 0, workers = [];
    function worker() {
      if (i >= list.length) return Promise.resolve();
      var k = i++;
      return fn(list[k], k).then(function (v) { out[k] = v; return worker(); });
    }
    for (var w = 0; w < Math.min(n, list.length); w++) workers.push(worker());
    return Promise.all(workers).then(function () { return out; });
  }

  function dashXlsxImg() {
    if (!Dash.rows) { LohasUI.alert('資料還沒載入完成,請稍候'); return; }
    var rows = dashRowsNow();
    if (!rows.length) { LohasUI.alert('這個期間沒有資料'); return; }

    var btn = $('dashXlsxImg');
    var label = '匯出 Excel(含縮圖)';
    var ask = rows.length <= THUMB_WARN ? Promise.resolve(true) :
      LohasUI.confirm('這個期間有 ' + rows.length + ' 件。\n\n' +
        '含縮圖要把每一張圖下載下來放進檔案,幾百件大約要一兩分鐘,檔案也會比較大。\n' +
        '只要資料的話,用「匯出 Excel」比較快。\n\n要繼續嗎?');

    ask.then(function (ok) {
      if (!ok) return;
      if (btn) { btn.disabled = true; btn.textContent = '載入元件…'; }
      return loadExcelJS().then(function (ExcelJS) {
        var done = 0;
        return mapLimit(rows, THUMB_PARALLEL, function (r) {
          return thumbJpeg(r.preview_url).then(function (d) {
            done++;
            if (btn) btn.textContent = '縮圖 ' + done + ' / ' + rows.length;
            return d;
          });
        }).then(function (thumbs) {
          if (btn) btn.textContent = '產生檔案…';
          return buildImgBook(ExcelJS, rows, thumbs);
        });
      }).then(function (failed) {
        if (failed) {
          LohasUI.alert('已匯出。其中 ' + failed + ' 張縮圖讀不到,那幾格寫著「(讀不到)」,' +
                        '旁邊的「預覽圖」連結還是可以點。');
        } else {
          LohasUI.toast('已匯出 ' + rows.length + ' 件(含縮圖)', 'ok');
        }
      });
    }).catch(function (err) {
      LohasUI.alert(err.message || 'Excel 匯出失敗');
    }).then(function () {
      if (btn) { btn.disabled = false; btn.textContent = label; }
    });
  }

  function buildImgBook(ExcelJS, rows, thumbs) {
    var wb = new ExcelJS.Workbook();
    var cols = detailCols();
    var ws = wb.addWorksheet('明細', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [{ header: '縮圖', width: 13 }].concat(cols.map(function (c, i) {
      return { header: c[0], width: DETAIL_WIDTHS[i] || 12 };
    }));
    ws.getRow(1).font = { bold: true };

    var failed = 0;
    rows.forEach(function (r, ri) {
      var row = ws.addRow([''].concat(cols.map(function (c) {
        var v = c[1](r);
        if (c[2] === 'link') return v ? { text: '開啟', hyperlink: v } : '';
        return v;
      })));
      row.height = 64;   // 單位是 pt;80px 約 60pt,上下留一點
      row.alignment = { vertical: 'middle' };
      cols.forEach(function (c, ci) {
        if (c[2] === 'link' && c[1](r)) {
          row.getCell(ci + 2).font = { color: { argb: 'FF0563C1' }, underline: true };
        }
      });
      var d = thumbs[ri];
      if (d) {
        var id = wb.addImage({ base64: d, extension: 'jpeg' });
        ws.addImage(id, {
          tl: { col: 0.1, row: ri + 1.05 },     // 0 起算;第 0 列是標題
          ext: { width: THUMB_SHOW, height: THUMB_SHOW },
          editAs: 'oneCell'
        });
      } else if (r.preview_url) {
        row.getCell(1).value = '(讀不到)';
        failed++;
      }
    });

    dashStatSheets(rows).forEach(function (s) {
      var w = wb.addWorksheet(s.name);
      w.columns = STAT_WIDTHS.map(function (x) { return { width: x }; });
      s.aoa.forEach(function (a) { w.addRow(a); });
      w.getRow(1).font = { bold: true };
    });

    return wb.xlsx.writeBuffer().then(function (buf) {
      downloadBlob(new Blob([buf], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      }), '眼鏡布製作紀錄_含縮圖_' + rangeStamp() + '.xlsx');
      return failed;
    });
  }

  /* ===== 匯出 CSV =====
     ⚠ 開頭一定要有 BOM。少了它,Excel 在中文 Windows 上會用 CP950
       去讀 UTF-8,整份中文變亂碼 —— 而檔案本身是好的,
       所以會被當成「你給的檔壞掉了」。 */
  function csvCell(v) {
    var s = (v === null || v === undefined) ? '' : String(v);
    /* 前導 = + - @ 會被 Excel 當成公式(CSV 注入)。
       這幾欄是客人填的名字與店名,不能假設安全。 */
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function dashCsv() {
    if (!Dash.rows) { LohasUI.alert('資料還沒載入完成,請稍候'); return; }
    var rows = Dash.rows.filter(dashInRange);
    if (!rows.length) { LohasUI.alert('這個期間沒有資料'); return; }

    var cols = detailCols();
    var lines = [cols.map(function (c) { return csvCell(c[0]); }).join(',')];
    rows.forEach(function (r) {
      lines.push(cols.map(function (c) { return csvCell(c[1](r)); }).join(','));
    });

    /* ﻿ 就是 BOM。寫成跳脫而不是直接打那個字元 ——
       它是隱形的,編輯器整理空白時很容易把它清掉,
       而清掉之後唯一的症狀是「Excel 開起來中文變亂碼」。 */
    var blob = new Blob(['\uFEFF' + lines.join('\r\n')],
                        { type: 'text/csv;charset=utf-8;' });
    downloadBlob(blob, '眼鏡布製作紀錄_' + rangeStamp() + '.csv');
  }

  function loadDash(force) {
    if (Dash.rows && !force) { renderDash(); return; }
    Dash.loading = true;
    renderDash();
    dashFetchAll()
      .then(function (r) { Dash.rows = r.rows; Dash.loading = false; renderDash(); })
      .catch(function (err) {
        Dash.loading = false;
        var note = $('dashNote');
        if (note) note.textContent = '載入失敗:' + (err.message || '');
      });
  }

  function init() {
    el = {
      gate: $('labGate'), code: $('labCode'), enter: $('labEnter'), gateErr: $('labGateErr'),
      body: $('labBody'), status: $('labStatus'), area: $('labArea'),
      product: $('labProduct'),
      msg: $('labMsg'), list: $('labList'), out: $('labOut')
    };
    if (!el.gate) return;

    el.enter.addEventListener('click', enter);

    /* 檢視切換。儀表板是【點了才抓】—— 製作端多數時候不會用到它,
       開頁就抓全部只是讓站在機台旁邊的人多等。 */
    var views = $('labViews');
    if (views) {
      views.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('.lab-view-btn');
        if (!b) return;
        var isDash = b.getAttribute('data-v') === 'dash';
        var all = views.querySelectorAll('.lab-view-btn');
        for (var i = 0; i < all.length; i++) {
          all[i].classList.toggle('on', all[i] === b);
        }
        /* 工作清單那兩排篩選跟儀表板無關,一起藏起來 ——
           留著的話會讓人以為儀表板的數字受它們影響。 */
        var bar = document.querySelector('.lab-bar');
        if (bar) bar.hidden = isDash;
        if (el.list) el.list.hidden = isDash;
        if (el.msg) el.msg.hidden = isDash || !el.msg.textContent;
        var dash = $('labDash');
        if (dash) dash.hidden = !isDash;
        if (isDash) loadDash(false);
      });
    }

    /* 期間 = 快捷鍵 + 起訖日,共用同一組 from/to。
       按快捷鍵會把日期框一起填好 —— 讓畫面永遠說得出
       「現在看的是哪一段」,而不是只有按鈕上的一個詞。 */
    function syncRangeUi() {
      var f = $('dashFrom'), t = $('dashTo');
      if (f) f.value = Dash.from;
      if (t) t.value = Dash.to;
      var dr2 = $('dashRange');
      if (dr2) {
        var all2 = dr2.querySelectorAll('.lab-seg-btn');
        for (var i = 0; i < all2.length; i++) {
          // 只有「全部」在沒選日期時亮著;選了日期就沒有任何快捷鍵是亮的
          var isAll = !all2[i].getAttribute('data-r');
          all2[i].classList.toggle('on', isAll && !Dash.from && !Dash.to);
        }
      }
      renderDash();   // 期間只是前端篩選,不必重抓
    }

    var dr = $('dashRange');
    if (dr) {
      dr.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('.lab-seg-btn');
        if (!b) return;
        var n = Number(b.getAttribute('data-r') || 0);
        if (!n) {
          Dash.from = ''; Dash.to = '';
        } else {
          var today = new Date();
          var start = new Date(today.getTime() - (n - 1) * 86400000);  // 含今天
          Dash.from = start.toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
          Dash.to   = today.toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
        }
        syncRangeUi();
        // 快捷鍵按下去時,那顆自己要亮(syncRangeUi 只會亮「全部」)
        if (n) {
          var all3 = dr.querySelectorAll('.lab-seg-btn');
          for (var j = 0; j < all3.length; j++) all3[j].classList.toggle('on', all3[j] === b);
        }
      });
    }

    ['dashFrom', 'dashTo'].forEach(function (id) {
      var inp = $(id);
      if (!inp) return;
      inp.addEventListener('change', function () {
        Dash.from = $('dashFrom').value || '';
        Dash.to   = $('dashTo').value || '';
        /* 起訖顛倒就自動換過來 —— 比跳一個錯誤訊息好,
           使用者要的東西很清楚,沒有理由讓他重按一次。 */
        if (Dash.from && Dash.to && Dash.from > Dash.to) {
          var tmp = Dash.from; Dash.from = Dash.to; Dash.to = tmp;
        }
        syncRangeUi();
      });
    });

    var dclr = $('dashClear');
    if (dclr) {
      dclr.addEventListener('click', function () {
        Dash.from = ''; Dash.to = '';
        syncRangeUi();
      });
    }

    var drl = $('dashReload');
    if (drl) drl.addEventListener('click', function () { loadDash(true); });
    var dcsv = $('dashCsv');
    if (dcsv) dcsv.addEventListener('click', dashCsv);
    var dxls = $('dashXlsx');
    if (dxls) dxls.addEventListener('click', dashXlsx);
    var dxlsImg = $('dashXlsxImg');
    if (dxlsImg) dxlsImg.addEventListener('click', dashXlsxImg);
    el.code.addEventListener('keydown', function (e) { if (e.key === 'Enter') enter(); });
    el.out.addEventListener('click', forget);

    el.status.addEventListener('click', function (e) {
      var b = e.target.closest('.lab-seg-btn');
      if (!b) return;
      el.status.querySelectorAll('.lab-seg-btn').forEach(function (x) {
        x.classList.toggle('on', x === b);
      });
      State.status = b.dataset.s;
      load();
    });

    /* 換品項要【重新載入】—— 與換區域不同。
       區域是在同一批資料裡挑,品項是交給資料庫篩的條件:
       列表一次只抓 100 筆,在前端篩的話「眼鏡盒」那一頁看到的
       其實是「前 100 筆裡剛好是盒子的那幾件」,而總數還是全部的,
       數字與清單對不起來,也不會有任何錯誤。 */
    if (el.product) {
      el.product.addEventListener('click', function (e) {
        var b = e.target.closest('.lab-seg-btn');
        if (!b) return;
        el.product.querySelectorAll('.lab-seg-btn').forEach(function (x) {
          x.classList.toggle('on', x === b);
        });
        State.product = b.dataset.p || '';
        load();
      });
    }

    /* 換區域【不重新載入】—— 資料同一批,只是換一個看法。
       打一次網路只為了篩掉幾張卡,在工廠的網路下是白等。 */
    if (el.area) {
      el.area.addEventListener('click', function (e) {
        var b = e.target.closest('.lab-seg-btn');
        if (!b) return;
        State.area = b.dataset.a || '';
        try { localStorage.setItem('lohas_lab_area', State.area); } catch (err) { /* 無痕 */ }
        render();
      });
      try {
        var saved = localStorage.getItem('lohas_lab_area');
        if (saved && AREA_LABEL[saved] !== undefined || saved === '') State.area = saved || '';
      } catch (err) { /* 無痕 */ }
    }

    el.list.addEventListener('click', async function (e) {
      var dxf = e.target.closest('[data-dxf]');
      if (dxf) { downloadDxf(dxf.dataset.dxf, dxf, dxf.dataset.mode); return; }

      /* SVG 下載也算開始製作:先標記、拿到最新的網址再下載。 */
      var svgdl = e.target.closest('[data-svgdl]');
      if (svgdl) {
        var sit = State.items.filter(function (x) { return String(x.id) === String(svgdl.dataset.svgdl); })[0];
        if (sit && sit.status === 'new') {
          e.preventDefault();
          ensureStart(sit).then(function () {
            var a = document.createElement('a');
            a.href = sit.svg_url; a.download = ''; a.target = '_blank'; a.rel = 'noopener';
            document.body.appendChild(a); a.click(); a.remove();
            load();
          });
          return;
        }
      }

      var sim = e.target.closest('[data-sim]');
      if (sim) { bindSim(); openSim(sim.dataset.sim, sim); return; }

      var done = e.target.closest('[data-done]');
      if (done) {
        done.disabled = true;
        var doneId = done.dataset.done;
        call({ action: 'set_status', id: doneId, status: 'done' })
          .then(function () {
            /* 完成＝出貨，當下就印製作單，單子跟著布走。
               ⚠ 先印再重新載入清單：load() 會把這張卡重畫掉，
                 而列印是同步開視窗的，順序反了會抓不到剛才那一筆。 */
            printSlip(doneId);
            return load();
          })
          .catch(function (err) { LohasUI.alert(err.message); done.disabled = false; });
        return;
      }

      /* 退件。原因是必填 —— 客人看到的就是這段文字，
         沒有原因的退件等於「退回去但不告訴他要改什麼」，
         他只會原封不動再送一次，兩邊都白做。 */
      var pr = e.target.closest('[data-print]');
      if (pr) { printSlip(pr.dataset.print); return; }

      /* 改回待製作:cloth-admin 的 set_status 改成 new 時會一併清掉 done_at,
         統計的製作天數與 cloth-feed 的增量游標都不會被這筆汙染。 */
      var und = e.target.closest('[data-undo-done]');
      if (und) {
        if (!await LohasUI.confirm(UNDO_DONE_MSG)) return;
        und.disabled = true;
        call({ action: 'set_status', id: und.dataset.undoDone, status: 'new' })
          .then(function () { return load(); })
          .catch(function (err) { LohasUI.alert('改回失敗:' + err.message); und.disabled = false; });
        return;
      }

      var rej = e.target.closest('[data-reject]');
      if (rej) { openRejectForm(rej); return; }
    });

    /* 退件表單。刻意做成「就地展開」而不是彈窗：
       師傅是對著這張圖判斷的，跳出彈窗會把圖蓋住。 */
    function openRejectForm(btn) {
      var id = btn.dataset.reject;
      if (btn.parentNode.querySelector('[data-reject-form]')) { return; }

      var opts = REJECT_REASONS.map(function (r) {
        return '<option value="' + r.code + '">' + r.label + '</option>';
      }).join('');

      var box = document.createElement('div');
      box.setAttribute('data-reject-form', '1');
      box.style.cssText = 'flex:1 1 100%;margin-top:8px;padding:10px;border:1px solid #e6bcbe;'
        + 'border-radius:8px;background:#fff8f8';
      box.innerHTML =
        '<div style="font-size:13px;color:#b4232a;margin-bottom:6px">'
        + '退件原因（客人會看到這段文字）</div>'
        + '<select data-r-code style="width:100%;padding:6px;margin-bottom:6px">' + opts + '</select>'
        + '<textarea data-r-text rows="2" placeholder="補充說明（選「其他」時必填）"'
        + ' style="width:100%;padding:6px;box-sizing:border-box"></textarea>'
        + '<div style="margin-top:6px;display:flex;gap:8px">'
        + '<button type="button" data-r-ok class="lab-file" style="color:#b4232a;border-color:#e6bcbe">確定退件</button>'
        + '<button type="button" data-r-cancel class="lab-file">取消</button>'
        + '</div>';

      btn.parentNode.appendChild(box);

      box.querySelector('[data-r-cancel]').addEventListener('click', function () {
        box.remove();
      });

      box.querySelector('[data-r-ok]').addEventListener('click', function (ev) {
        var code = box.querySelector('[data-r-code]').value;
        var text = box.querySelector('[data-r-text]').value.trim();
        if (code === 'other' && text === '') {
          LohasUI.alert('選擇「其他」時請填寫說明，否則客人不知道要改什麼。');
          return;
        }
        ev.target.disabled = true;
        call({ action: 'set_status', id: id, status: 'rejected',
               reject_code: code, reject_reason: text })
          .then(load)
          .catch(function (err) { LohasUI.alert(err.message); ev.target.disabled = false; });
      });
    }

    // 這台裝置記過通行碼就直接進去
    var saved = '';
    try { saved = localStorage.getItem(CONFIG.CODE_KEY) || ''; } catch (e) {}
    if (saved) { State.code = saved; openList(); }
    else el.code.focus();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})(window, document);
