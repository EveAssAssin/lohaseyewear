/* =============================================================
   LOHAS · 客製文創落地頁 (design.html)
   -------------------------------------------------------------
   入口:design.html?nid=<商城商品編號>
        由商城商品頁的「客製文創」按鈕,經 store-sso-login 的
        reUrl + next 導進來。

   為什麼只收 nid、不收商品名稱與價格:
     網址上的東西使用者改得動。名稱與價格一律用 nid 回頭跟
     商城 API 取,任何人改網址都只能換到「另一個真實商品」,
     沒辦法偽造商品內容或價格。

   商城 API 需要 X-Site-Key,金鑰不能放前端,
   因此一律經 Supabase Edge Function `shop` 代理。

   依賴:window.LohasAuth / window.LohasSupabase
   ============================================================= */

(function (window, document) {
  'use strict';

  var Auth = window.LohasAuth;

  var CONFIG = {
    SHOP_FN: 'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/shop',

    /* 通用禮物商品(客製刻圖眼鏡・禮物)。
       B 路線送禮人買的就是這一件 —— 款式由收禮人領取後自己挑。
       售價與可客製的鏡框同為 990,收禮人挑哪一副都不必補差額。
       商城正式站 2026-08-24 建立。 */
    GIFT_PRODUCT_NID: 2929,

    /* 允許未綁定門市的會員直接下單(以官網會員編號 mid 當 client_id)。
       ⚠ 必須與 shop 函式的 ALLOW_MID_CHECKOUT 一致,而且【後端先開】——
         前端先開的話,客人會等完產圖與上傳,才在最後一步拿到 403,
         而那時圖都做完了。
       票券與禮物不在此列:那兩者以 ERP 客編為索引,各自另有守門。 */
    ALLOW_MID_CHECKOUT: false,

    /* 送禮的履約方式是否開放「宅配到府」。
       2026-08-27 先關掉,只留門市兌換 —— 宅配那條路要送禮人在商城
       結帳時填收件地址,而那一段還沒有走過一次。
       關著的時候整個選擇會被藏起來(見 applyFulfillOptions)。 */
    ALLOW_SHIP: false,
    GIFT_FN: 'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/gift',
    COUPON_FN: 'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/coupon-lock',
    TIMEOUT_MS: 15000,

    /* 票券模式的續鎖節奏。
       -----------------------------------------------------------
       對方鎖 30 分鐘,建議每 5–10 分鐘續一次,自鎖定起算最多 4 小時。

       EXTEND_EVERY 取 5 分鐘:抓在建議區間的下緣,萬一有一次呼叫失敗
       還有第二次機會,不會一次沒續到就直接讓客人的鎖過期。

       IDLE_STOP 是刻意加的 —— 只有【客人還在動】才續。
       分頁開著沒人在用卻一直續,會把券卡住到 4 小時上限,
       那段時間他連拿去門市都不能用。 */
    EXTEND_EVERY_MS: 5 * 60 * 1000,
    IDLE_STOP_MS: 10 * 60 * 1000,
    /* 對方的鎖定上限:自鎖定起算 4 小時,續到上限就不能再延。
       用本機經過時間對照這個值,不用對方回的 Unix 時間戳。 */
    LOCK_MAX_MS: 4 * 60 * 60 * 1000,
    /* 預設落點。以商品圖寬高為單位。
       y 用 0.5(垂直置中)而不是偏上:商品照一律是正面平放、鏡框大致
       置中,0.5 幾乎一定落在鏡框上;先前的 0.38 在造型款(例如翼形框)
       會落到鏡框上方的空白處 —— 客人沒調就送出的話,師傅收到的是一張
       刻在空氣中的圖。落在鏡框上再讓客人微調,比落在外面安全。 */
    DEF: { lens: 'right', scale: 0.12, x: 0.68, y: 0.5 },
    // 切到左鏡片時,水平位置以圖片中線鏡射
    LEFT_X: 0.32,
    // 刻圖先只顯示這麼多,其餘收在「展開全部」後面。
    // 目前有 300 張以上,全開會把右欄拉得又臭又長,選商品的人根本捲不到底。
    DESIGN_PREVIEW: 8
  };

  var State = {
    // 送禮模式:從刻圖市集帶著 design 進來,眼鏡要在這頁挑
    gift: false,
    /* 送禮的兩種做法:
         self       送禮人自己挑好鏡框與刻圖(A 路線)
         recipient  買一份通用禮物,款式由收禮人領取後自己挑(B 路線) */
    giftMode: 'self',
    frames: [],
    fulfillment: 'store',

    /* 挑選模式(B 路線):收禮人領到「通用禮物」之後,自己挑鏡框與刻圖。
       有值代表在挑選模式,值就是那份禮物的 id。 */
    pickGiftId: '',
    pickGift: null,

    /* 票券模式:App 票券頁點「使用」→ SSO → design.html?coupon_id=…
       coupon 有值代表已鎖到券,裡面含 lock_token 與可換分類。 */
    coupon: null,
    couponTimer: 0,
    lastActivity: 0,
    /* 鎖掉了之後 coupon 會被清成 null,但畫面仍然要停在票券模式
       (提示、送出鈕的狀態都不一樣),所以另外記一個旗標。 */
    couponWasLost: false,
    /* 送進購物車成功之後,lock_token 的所有權就交給商城了
       (它會拿去 redeem)。這時候絕對不能再 unlock ——
       解掉的話商城建立訂單時核銷會失敗,客人的券扣不掉、訂單也成立不了。 */
    couponHandedOff: false,

    nid: 0,
    product: null,
    specSid: null,
    specTitle: '',
    designs: [],
    design: null,
    designsExpanded: false,
    lens: CONFIG.DEF.lens,
    scale: CONFIG.DEF.scale,
    x: CONFIG.DEF.x,
    y: CONFIG.DEF.y,
    filter: ''
  };

  var el = {};

  /* ---------- 工具 ---------- */

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function money(n) { return Number(n || 0).toLocaleString(); }

  function show(n) { if (n) n.style.display = ''; }
  function hide(n) { if (n) n.style.display = 'none'; }

  function fail(msg) {
    hide(el.loading); hide(el.body);
    el.errorText.textContent = msg;
    show(el.error);
  }

  function shopCall(payload) {
    var ctrl = new AbortController();
    var to = setTimeout(function () { ctrl.abort(); }, CONFIG.TIMEOUT_MS);
    return fetch(CONFIG.SHOP_FN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    })
      .then(function (r) { clearTimeout(to); return r.json(); })
      .then(function (j) {
        if (String(j.code) !== '200' || !j.data) {
          throw new Error(j.message || '商品讀取失敗');
        }
        return j.data;
      })
      .catch(function (err) {
        clearTimeout(to);
        if (err.name === 'AbortError') throw new Error('連線逾時,請重新整理再試');
        if (err instanceof TypeError) throw new Error('目前無法連線到商城,請稍後再試。');
        throw err;
      });
  }

  /* ---------- 商品 ---------- */

  /**
   * @param {number} nid
   * @param {boolean} allowNonDesign
   *        略過「可客製」檢查。只有通用禮物商品會用到 ——
   *        那一件【刻意不勾可客製】,否則它會混進收禮人的鏡框清單裡,
   *        變成可以挑一份禮物來刻字。
   */
  function loadProduct(nid, allowNonDesign) {
    return shopCall({ action: 'product', nid: nid }).then(function (d) {
      var p = d.product;
      if (!p) throw new Error('查無這件商品,或商品已下架。');

      // 防呆:有人手動改網址,對不可文創的商品發起流程
      if (p.can_design === false && !allowNonDesign) {
        throw new Error('這件商品沒有開放客製文創。請回商城挑選標示「可文創」的款式。');
      }

      State.product = p;
      State.nid = nid;
      State.specSid = null;
      State.specTitle = '';
      el.productName.textContent = p.title || '(未命名商品)';

      var price = (p.offer_price != null && p.offer_price !== '')
        ? '<b>NT$' + money(p.offer_price) + '</b> <s>NT$' + money(p.price) + '</s>'
        : '<b>NT$' + money(p.price) + '</b>';
      el.productPrice.innerHTML = price +
        /* 不寫「另計」。商城 2026-08-12 來文:刻圖費多為 0 元且已含在商品
           售價內,未另設收費品項,plus_buy 的 engraving_fee 不會加進購物車。
           但原文是「多為」0 元,不保證每件都是,所以也不能寫成「不另收費」。
           一律以結帳金額為準,兩種情況都成立。 */
        '<span class="dz-price-note">刻圖費用以商城結帳金額為準</span>';

      // 手機版疊在預覽上的標示(桌機由 CSS 隱藏)
      el.stageMeta.innerHTML =
        '<span class="dz-stage-meta-name">' + esc(p.title || '') + '</span>' +
        '<span class="dz-stage-meta-price">NT$' +
        money(p.offer_price != null && p.offer_price !== '' ? p.offer_price : p.price) +
        '</span>';

      if (p.image) el.productImg.src = p.image;
      renderSpecs(p.specifications || []);
      return p;
    });
  }

  /* 規格樹最多三層,這裡只攤平成可點的葉節點 —— 第一版不做多層連動,
     因為眼鏡商品實務上就是「顏色」或「尺寸」單層居多。
     真的遇到多層,攤平後仍能選到正確的 sid,只是選項會多一點。 */
  function flattenSpecs(nodes, path, out) {
    (nodes || []).forEach(function (n) {
      var label = path ? path + ' / ' + n.title : n.title;
      if (n.children && n.children.length) {
        flattenSpecs(n.children, label, out);
      } else {
        out.push({ sid: n.sid, title: label, price: n.price, stock: n.stock, image: n.image });
      }
    });
    return out;
  }

  function renderSpecs(tree) {
    var leaves = flattenSpecs(tree, '', []);
    // 沒有規格時,那張卡就只剩品名價格 —— 手機版靠這個 class 把它整張收掉,
    // 資訊改用預覽上的說明條呈現
    el.productCard.classList.toggle('has-specs', leaves.length > 0);
    if (!leaves.length) { el.specs.innerHTML = ''; return; }

    el.specs.innerHTML =
      '<div class="dz-spec-label">規格</div>' +
      '<div class="dz-spec-list">' +
      leaves.map(function (s, i) {
        var out = Number(s.stock) === 0;
        return '<button class="dz-spec' + (out ? ' is-out' : '') + '" ' +
               'data-sid="' + s.sid + '" data-title="' + esc(s.title) + '"' +
               (out ? ' disabled' : '') + '>' +
               esc(s.title) + (out ? '<span class="dz-spec-out">缺貨</span>' : '') +
               '</button>';
      }).join('') +
      '</div>';

    el.specs.addEventListener('click', function (e) {
      var b = e.target.closest('.dz-spec');
      if (!b || b.disabled) return;
      el.specs.querySelectorAll('.dz-spec').forEach(function (x) { x.classList.remove('on'); });
      b.classList.add('on');
      State.specSid = Number(b.dataset.sid);
      State.specTitle = b.dataset.title;
      // 規格有自己的圖就換掉主視覺,客人才看得到自己選的顏色
      var leaf = leaves.find(function (s) { return String(s.sid) === b.dataset.sid; });
      if (leaf && leaf.image) el.productImg.src = leaf.image;
      refreshSubmit();
    });
  }

  /* ---------- 刻圖 ---------- */

  function loadDesigns() {
    var sb = window.LohasSupabase && window.LohasSupabase.getClient
      ? window.LohasSupabase.getClient() : null;
    if (!sb) { el.designGrid.innerHTML = '<p class="dz-empty">刻圖載入失敗</p>'; return; }

    /* 只列【上架中】的作品(2026-10-13):已核准但被創作者下架、或丟進垃圾桶的
       不能再被挑去刻(is_show 是 null 的舊資料視為上架,與 market.js 一致)。
       2026-12-10 改成分批讀:上架中的超過 1000 件,伺服器一次最多回 1000 筆,
       .limit() 拉多高都一樣,最舊的那些會挑不到。 */
    var BATCH = 1000, all = [];
    function page(from) {
      return sb.from('engraving_designs')
        .select('id, name, designer_name, category, image_url, image_url_png, image_url_svg')
        .eq('status', 'approved')
        .or('is_show.is.null,is_show.eq.上架')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, from + BATCH - 1)
        .then(function (res) {
          if (res.error) throw res.error;
          var rows = res.data || [];
          all = all.concat(rows);
          return (rows.length === BATCH && from < 20000) ? page(from + BATCH) : all;
        });
    }
    return page(0)
      .then(function (rows) {
        State.designs = rows;
        return loadMyPrivate(sb);
      })
      .then(function () {
        renderDesigns();
      })
      .catch(function () {
        el.designGrid.innerHTML = '<p class="dz-empty">刻圖載入失敗</p>';
      });
  }

  /* 自己的私人刻圖(2026-09-30,App 工程方加):特約店家負責人在樂活 App 做的店家 LOGO,
     官網 Edge Function partner-logo 存成 status='private'、is_show='私人' ——
     公開挑選器都只撈 approved,所以別人看不到;這裡只把【本人的】補在最前面,讓他能拿去雕刻。
     沒登入 / 沒客編 / 查不到都安靜略過(不影響一般刻圖)。 */
  function loadMyPrivate(sb) {
    var m = Auth && Auth.getStoredMember ? Auth.getStoredMember() : null;
    var erpid = m && m.erpid ? String(m.erpid) : '';
    if (!erpid) return Promise.resolve();
    return sb.from('engraving_designs')
      .select('id, name, designer_name, category, image_url, image_url_png, image_url_svg')
      .eq('creator_id', erpid)
      .eq('status', 'private')
      .neq('is_show', '垃圾桶')
      .order('created_at', { ascending: false })
      .limit(20)
      .then(function (r) {
        var mine = (r && r.data) || [];
        mine.forEach(function (d) { d.designer_name = (d.designer_name ? d.designer_name + '・' : '') + '只有你看得到'; });
        State.designs = mine.concat(State.designs);
      }, function () { /* 略過 */ });
  }

  function designUrl(d) {
    return [d.image_url_png, d.image_url, d.image_url_svg].filter(function (u) {
      return u && /^https?:\/\//.test(u);
    })[0] || '';
  }

  function renderDesigns() {
    var q = State.filter.trim().toLowerCase();
    var list = State.designs.filter(function (d) {
      if (!q) return true;
      return (d.name || '').toLowerCase().indexOf(q) >= 0 ||
             (d.designer_name || '').toLowerCase().indexOf(q) >= 0 ||
             (d.category || '').toLowerCase().indexOf(q) >= 0;
    });

    if (!list.length) {
      el.designGrid.innerHTML = '<p class="dz-empty">找不到符合的刻圖</p>';
      hide(el.more);
      return;
    }

    // 已選中的那張一定要在畫面上,否則收合後使用者會看不到自己選了什麼
    var shown = list;
    if (!State.designsExpanded && list.length > CONFIG.DESIGN_PREVIEW) {
      shown = list.slice(0, CONFIG.DESIGN_PREVIEW);
      if (State.design && !shown.some(function (d) { return d.id === State.design.id; })) {
        var picked = list.find(function (d) { return d.id === State.design.id; });
        if (picked) shown = [picked].concat(shown.slice(0, CONFIG.DESIGN_PREVIEW - 1));
      }
    }

    el.designGrid.innerHTML = shown.map(function (d) {
      var u = designUrl(d);
      var on = State.design && State.design.id === d.id ? ' on' : '';
      return '<button class="dz-design' + on + '" data-id="' + esc(d.id) + '" ' +
             'title="' + esc(d.name || '') + '">' +
             (u ? '<img src="' + esc(u) + '" alt="' + esc(d.name || '') + '" loading="lazy">'
                : '<i class="fa-regular fa-image"></i>') +
             '</button>';
    }).join('');

    if (list.length <= CONFIG.DESIGN_PREVIEW) {
      hide(el.more);
    } else {
      show(el.more);
      el.more.innerHTML = State.designsExpanded
        ? '<i class="fa-solid fa-chevron-up"></i> 收合'
        : '<i class="fa-solid fa-chevron-down"></i> 展開全部 ' + list.length + ' 張';
    }
  }

  function pickDesign(id) {
    var d = State.designs.find(function (x) { return String(x.id) === String(id); });
    if (!d) return;
    State.design = d;
    var u = designUrl(d);
    if (u) {
      el.overlay.src = u;
      show(el.overlay);
    }
    show(el.placeCard);
    renderDesigns();
    applyPlacement();
    refreshSubmit();
  }

  /* ---------- 位置 ---------- */

  /* 商品圖在舞台裡實際被畫出來的矩形。
     ---------------------------------------------------------------
     舞台是固定比例(桌機 1:1、手機 4:3),商品圖是 object-fit:contain,
     所以圖片通常不會填滿舞台,四周會有留白。

     疊層必須以【這個矩形】為基準,不能以舞台為基準 —— 否則同一組座標
     在不同裝置上會落在鏡框的不同位置。實測 1080x1080 的商品圖在 4:3 的
     舞台裡左右各留白 61px,x=0.2 在手機上是圖片的 10%、在桌機上是 20%,
     整整差一倍。客人在手機拉好的位置,師傅照桌機的合成圖去刻就是錯的。

     改成圖片基準之後,State.x / y / scale 才真的是「商品圖的比例」,
     payload 裡的 basis:'product_image' 也才名副其實。 */
  function imageRect() {
    var s = el.stage.getBoundingClientRect();
    var nw = el.productImg.naturalWidth  || 0;
    var nh = el.productImg.naturalHeight || 0;
    // 圖還沒載完就先用舞台代替,載完的 onload 會再算一次
    if (!nw || !nh || !s.width || !s.height) {
      return { x: 0, y: 0, w: s.width, h: s.height };
    }
    var k = Math.min(s.width / nw, s.height / nh);
    var w = nw * k, h = nh * k;
    return { x: (s.width - w) / 2, y: (s.height - h) / 2, w: w, h: h };
  }

  function applyPlacement() {
    if (!State.design) return;
    // 以商品圖的實際渲染矩形換算成像素定位(理由見 imageRect 的註解)
    var r = imageRect();
    el.overlay.style.width = (State.scale * r.w) + 'px';
    el.overlay.style.left  = (r.x + State.x * r.w) + 'px';
    el.overlay.style.top   = (r.y + State.y * r.h) + 'px';

    el.scaleVal.textContent = Math.round(State.scale * 100) + '%';
    el.xVal.textContent = Math.round(State.x * 100);
    el.yVal.textContent = Math.round(State.y * 100);
    el.scale.value = State.scale;
    el.x.value = State.x;
    el.y.value = State.y;
  }

  function setLens(lens) {
    if (lens === State.lens) return;
    State.lens = lens;
    // 換鏡片時把水平位置鏡射過去,使用者不用重調
    State.x = 1 - State.x;
    el.lens.querySelectorAll('.dz-lens-btn').forEach(function (b) {
      b.classList.toggle('on', b.dataset.lens === lens);
    });
    applyPlacement();
  }

  function resetPlacement() {
    State.lens = CONFIG.DEF.lens;
    State.scale = CONFIG.DEF.scale;
    State.x = CONFIG.DEF.x;
    State.y = CONFIG.DEF.y;
    el.lens.querySelectorAll('.dz-lens-btn').forEach(function (b) {
      b.classList.toggle('on', b.dataset.lens === CONFIG.DEF.lens);
    });
    applyPlacement();
  }

  /* ---------- 產出兩張圖 ----------
     為什麼是兩張,不是一張:

     · preview  給消費者看。購物車與訂單縮圖,可裁可縮,好看即可。
     · guide    給雕刻師傅看。滿版不裁、標明位置與哪一片鏡片。

     師傅的實際作業方式是「參考圖片的位置與大小,依經驗決定」(商城端回覆),
     所以位置資訊的載體是圖,不是數值 —— 而縮圖與雕刻參考的需求正好相反
     (縮圖會被壓縮裁切,雕刻參考不能裁)。同一張兼任兩者一定有一邊被犧牲,
     而且不會有人發現,因為圖「看起來有出現」。 */

  var IMG_PROXY = 'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/img-proxy';

  /* 商城 CDN(CloudFront)不回 CORS 標頭,直接畫進 canvas 會被汙染,
     toBlob() 會拋錯。走自家的 img-proxy 轉一手。
     只有【合成時】才繞這一圈 —— 畫面上顯示的商品圖仍然直連,
     這樣 proxy 掛掉時只有合成失敗,不會整頁沒圖。 */
  function proxied(url) {
    return url ? IMG_PROXY + '?url=' + encodeURIComponent(url) : '';
  }

  /* 把「能換哪些鏡框分類」正規化成數字陣列。
     來源可能是陣列,也可能是逗號分隔的字串(視哪一支 API 而定)。
     ⚠ 空字串要回空陣列,不要回 [NaN] —— 那會讓每一款鏡框都比不中。 */
  function toTidList() {
    for (var i = 0; i < arguments.length; i++) {
      var v = arguments[i];
      if (Array.isArray(v)) {
        var a = v.map(Number).filter(function (n) { return !isNaN(n); });
        if (a.length) return a;
      } else if (typeof v === 'string' && v.trim()) {
        var b = v.split(',').map(function (x) { return Number(String(x).trim()); })
                 .filter(function (n) { return !isNaN(n); });
        if (b.length) return b;
      }
    }
    return [];
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      /* ⚠ 只有【跨網域】的圖才設 crossOrigin —— 同網域(含 blob:/data:)
         本來就不會污染 canvas,設了沒有用處只有副作用:
         同一張圖若已被 <img> 標籤(沒有 crossOrigin)載入並快取,
         這次帶 CORS 的請求會重用那筆沒有 CORS 標頭的快取而失敗。
         症狀是「圖明明顯示得出來,卻報圖片載入失敗」,iOS Safari 尤其常見。
         2026-09-05 在 cloth.js 踩到,這裡是同一個寫法,一併修。 */
      try {
        if (/^https?:/i.test(src) &&
            new URL(src, location.href).origin !== location.origin) {
          img.crossOrigin = 'anonymous';
        }
      } catch (e) { /* 解析不出來就當同網域,頂多少設一個屬性 */ }
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('圖片載入失敗:' + src)); };
      img.src = src;
    });
  }

  function canvasToBlob(canvas) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (b) {
        b ? resolve(b) : reject(new Error('圖片輸出失敗'));
      }, 'image/png');
    });
  }

  /* 把刻圖畫到商品照上,輸出原始解析度的 canvas。
     幾何換算必須和畫面上的 CSS 完全一致,否則師傅拿到的位置是錯的:
       .dz-overlay { width: scale × 圖寬; transform: translate(-50%,-50%) }
     也就是 left/top 記的是【中心點】,寬度以商品圖寬度為單位。 */
  function drawComposite(product, design) {
    var W = product.naturalWidth, H = product.naturalHeight;
    var canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');

    ctx.drawImage(product, 0, 0, W, H);

    var dw = State.scale * W;
    var dh = dw * (design.naturalHeight / design.naturalWidth);
    var dx = State.x * W - dw / 2;
    var dy = State.y * H - dh / 2;

    // 對應 CSS 的 mix-blend-mode:multiply —— 雷刻是黑線,
    // 用相乘才像刻在鏡片上,而不是貼一張圖上去。
    ctx.globalCompositeOperation = 'multiply';
    ctx.drawImage(design, dx, dy, dw, dh);
    ctx.globalCompositeOperation = 'source-over';

    return { canvas: canvas, W: W, H: H, dx: dx, dy: dy, dw: dw, dh: dh };
  }

  /* 加工圖:合成圖 + 下方一條說明帶。
     不把字疊在商品照上 —— 照片是淺色底,字會讀不清楚,
     而這張圖的用途就是要讓人讀得清楚。 */
  function drawGuide(base) {
    var W = base.W, H = base.H;
    /* 說明帶高度。算法不是隨手抓的:標題落在 0.30×band,底下三行小字
       各佔 1.9×字級,而字級是 0.026×W —— 三行加起來約 6.3 個字級。
       band 太矮的話最後一行(現場判斷那句)會被切掉,而那句正是免責說明。 */
    var band = Math.max(280, Math.round(H * 0.28));
    var pad  = Math.round(W * 0.04);

    var canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H + band;
    var ctx = canvas.getContext('2d');

    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H + band);
    ctx.drawImage(base.canvas, 0, 0);

    // 刻圖範圍框。用洋紅色是因為商品照裡幾乎不會有這個顏色,
    // 一眼就分得出「哪些是刻圖、哪些是鏡框本來就有的紋路」。
    ctx.strokeStyle = '#E5007F';
    ctx.lineWidth = Math.max(2, Math.round(W * 0.003));
    ctx.setLineDash([ctx.lineWidth * 4, ctx.lineWidth * 3]);
    ctx.strokeRect(base.dx, base.dy, base.dw, base.dh);
    ctx.setLineDash([]);

    // 分隔線
    ctx.strokeStyle = '#DDD';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, H + 1); ctx.lineTo(W, H + 1); ctx.stroke();

    /* 左右是這件事最容易錯、錯了就報廢的地方,所以兩種說法都寫出來。

       ⚠ 判斷依據是【刻圖實際落在圖片的哪一側】,不是 State.lens。
       介面上那兩顆按鈕只寫「左鏡片 / 右鏡片」,沒有講明以配戴者還是
       以看圖者為準 —— 而現行實作是把「右鏡片」放在圖片右側(預設 x=0.68),
       等於採看圖者視角。照眼鏡業慣例(配戴者視角)去解讀那個標籤就會標反,
       而師傅照著標反的圖刻下去,那副眼鏡就報廢了。

       畫出來的位置不會騙人,所以從 x 反推。 */
    var onRight = State.x >= 0.5;
    var onPhoto = onRight ? '本圖右側鏡片' : '本圖左側鏡片';
    var wearer  = onRight ? '配戴者左眼側' : '配戴者右眼側';

    var y = H + Math.round(band * 0.30);
    var big = Math.round(W * 0.042);

    /* 先寫「本圖哪一側」再寫「配戴者哪一眼」:
       師傅手上有的是這張圖,能當場核對的也是這張圖。
       配戴者視角放後面當補充,順序反過來會讓人先記住錯的那個。 */
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#E5007F';
    ctx.font = '700 ' + big + 'px "Noto Sans TC", sans-serif';
    var head = '刻於 ' + onPhoto;
    // 寬度要在【還是大字】的時候量,換了字體再量會偏
    var headW = ctx.measureText(head).width;
    ctx.fillText(head, pad, y);

    ctx.fillStyle = '#111';
    ctx.font = '400 ' + Math.round(big * 0.72) + 'px "Noto Sans TC", sans-serif';
    ctx.fillText('(' + wearer + ')', pad + headW + big * 0.5, y);

    var small = Math.round(W * 0.026);
    ctx.fillStyle = '#555';
    ctx.font = '400 ' + small + 'px "Noto Sans TC", sans-serif';

    var lines = [
      '刻圖:' + (State.design.name || '(未命名)') +
        '　寬度約為商品圖寬的 ' + Math.round(State.scale * 100) + '%',
      '設計編號 ' + State.design.id + '　商品 nid ' + State.product.nid +
        '　產生於 ' + new Date().toLocaleString('zh-TW', { hour12: false }),
      '虛線框為客人指定的位置與大小,供參考;實際雷刻由現場判斷。'
    ];
    lines.forEach(function (t, i) {
      ctx.fillText(t, pad, y + Math.round(small * 1.9) * (i + 1) + small * 0.6);
    });

    return canvas;
  }

  function uploadPng(blob, name) {
    var sb = window.LohasSupabase && window.LohasSupabase.getClient();
    if (!sb) return Promise.reject(new Error('Supabase 未初始化'));
    var bucket = (window.LohasSupabase.CONFIG || {}).STORAGE_BUCKET || 'gallery-uploads';
    var path = 'design-previews/' + name;
    /* upsert 一定要 false:true 需要儲存桶開「任何人都能覆蓋檔案」的權限
       (2026-12-15 收掉)。檔名不重複由 buildImages 的 stamp 負責。 */
    return sb.storage.from(bucket)
      .upload(path, blob, { contentType: 'image/png', upsert: false })
      .then(function (res) {
        if (res.error) throw res.error;
        return sb.storage.from(bucket).getPublicUrl(path).data.publicUrl;
      });
  }

  /* 產出並上傳兩張圖,回傳 { preview_url, guide_url }。 */
  function buildImages() {
    // 加亂數:兩個人同一毫秒做同一張刻圖時,檔名才不會撞在一起
    var stamp = State.design.id + '-' + Date.now() + '-' +
                Math.random().toString(36).slice(2, 8);
    // 字型沒載完就畫,加工圖的中文會變成系統預設字體(甚至豆腐字)
    return Promise.all([
      loadImage(proxied(State.product.image)),
      loadImage(designUrl(State.design)),
      (document.fonts && document.fonts.ready) || Promise.resolve()
    ]).then(function (r) {
      var base = drawComposite(r[0], r[1]);
      return Promise.all([canvasToBlob(base.canvas), canvasToBlob(drawGuide(base))]);
    }).then(function (blobs) {
      return Promise.all([
        uploadPng(blobs[0], stamp + '-preview.png'),
        uploadPng(blobs[1], stamp + '-guide.png')
      ]);
    }).then(function (urls) {
      return { preview_url: urls[0], guide_url: urls[1] };
    });
  }

  /* 拖曳:滑鼠與觸控共用 pointer 事件,不必寫兩套 */
  function bindDrag() {
    var dragging = false;

    el.overlay.addEventListener('pointerdown', function (e) {
      dragging = true;
      el.overlay.setPointerCapture(e.pointerId);
      el.overlay.classList.add('is-dragging');
      e.preventDefault();
    });

    el.overlay.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      // 換算成「商品圖」的比例,不是舞台的 —— 與 applyPlacement 同一個基準,
      // 兩邊用不同基準的話,拖曳的手感會和實際存下來的數值對不上。
      var s = el.stage.getBoundingClientRect();
      var r = imageRect();
      if (!r.w || !r.h) return;
      State.x = Math.min(1, Math.max(0, (e.clientX - s.left - r.x) / r.w));
      State.y = Math.min(1, Math.max(0, (e.clientY - s.top  - r.y) / r.h));
      applyPlacement();
    });

    function end(e) {
      if (!dragging) return;
      dragging = false;
      try { el.overlay.releasePointerCapture(e.pointerId); } catch (_) {}
      el.overlay.classList.remove('is-dragging');
    }
    el.overlay.addEventListener('pointerup', end);
    el.overlay.addEventListener('pointercancel', end);
  }

  /* ---------- 送禮模式:選眼鏡 ----------
     只列 can_design 為 true 的商品。目前是 7 件造型太陽眼鏡,
     所以不做分類導覽 —— 直接列完比讓人點兩層分類快。 */
  /* 票券模式:只留這張券換得到的分類。
     -----------------------------------------------------------
     商品 API 有 tid 參數,但可換分類是【陣列】,而 tid 的多值語法
     我方沒有確認過 —— 猜錯的話會安靜地少列或多列商品,
     而客人挑了不能換的款式要到結帳才被拒絕。

     可客製商品目前只有個位數,在前端過濾成本可以忽略,
     而且比對的是商品自己回的 category_tid,不會有語法問題。
     空陣列依規格代表不限分類。 */
  function frameAllowed(p) {
    var want = State.coupon && State.coupon.category_tid;
    if (!want || !want.length) return true;
    var has = Array.isArray(p.category_tid) ? p.category_tid : [];
    return has.some(function (t) { return want.indexOf(Number(t)) >= 0; });
  }

  function loadFrames() {
    return shopCall({ action: 'products', can_design_only: 1, limit: 100 })
      .then(function (d) {
        // 缺貨的不給送,免得付了款出不了貨
        State.frames = (d.products || [])
          .filter(function (p) { return Number(p.stock) !== 0; })
          /* ⚠ 排除通用禮物商品。
             -----------------------------------------------------------
             2026-08-27 商城把 nid 2929 標成可客製,好讓 B 路線的
             cart/push 過得了 can_design 檢查。副作用是它會跟著出現在
             這份清單裡 —— 客人會在「選一副眼鏡」看到一個禮物盒,
             挑了之後被要求決定刻圖要刻在盒子的哪個位置。

             那個旗標現在同時代表兩件事(能不能客製、要不要列進來),
             我方無法只取其一,只能在這裡把它濾掉。
             商城若把檢查改成「有帶 design 才驗」,這一行就可以拿掉。 */
          .filter(function (p) { return Number(p.nid) !== CONFIG.GIFT_PRODUCT_NID; })
          .filter(frameAllowed);
        renderFrames();
      })
      .catch(function (err) {
        el.frames.innerHTML = '<p class="dz-empty">' + esc(err.message) + '</p>';
      });
  }

  function renderFrames() {
    if (!State.frames.length) {
      /* 票券模式下「沒有」的原因不同:不是沒商品,是這張券換不到 ——
         講「目前沒有可客製的眼鏡」會讓他以為網站壞了。 */
      el.frames.innerHTML = '<p class="dz-empty">' +
        (State.coupon
          ? '這張票券目前沒有可兌換的款式,請與門市確認。'
          : '目前沒有可客製的眼鏡') + '</p>';
      return;
    }
    el.frames.innerHTML = State.frames.map(function (p) {
      var on = State.product && State.product.nid === p.nid ? ' on' : '';
      var price = (p.offer_price != null && p.offer_price !== '') ? p.offer_price : p.price;
      return '<button class="dz-frame' + on + '" type="button" data-nid="' + p.nid + '">' +
        (p.image ? '<img src="' + esc(p.image) + '" alt="" loading="lazy">'
                 : '<span class="dz-frame-noimg"><i class="fa-regular fa-image"></i></span>') +
        '<span class="dz-frame-name">' + esc(p.title || '') + '</span>' +
        '<span class="dz-frame-price">NT$' + money(price) + '</span>' +
        '</button>';
    }).join('');
  }

  function pickFrame(nid) {
    el.frames.querySelectorAll('.dz-frame').forEach(function (b) {
      b.classList.toggle('on', String(b.dataset.nid) === String(nid));
    });
    loadProduct(Number(nid))
      .then(function () { refreshSubmit(); refreshScrollBtn(); })
      .catch(function (err) { showFormErr(err.message); });
  }

  /* ---------- 送禮模式:設定 ---------- */

  var FULFILL_NOTE = {
    store: '付款後對方會收到一張兌換券,帶去樂活門市現場配鏡雷刻。不需要地址,顏色尺寸也能到店再確認。',
    ship:  '你在商城結帳時填收件地址(可以填對方家),商品直接寄出。刻圖位置以這裡設定的為準。'
  };

  /* 宅配關閉時把整段選擇藏起來,並強制留在門市兌換。
     只藏按鈕不夠 —— State.fulfillment 若還是 ship,送出去的
     還是宅配單,而畫面上完全看不出來。 */
  function applyFulfillOptions() {
    if (CONFIG.ALLOW_SHIP) return;
    var wrap = document.getElementById('dzFulfillWrap');
    if (wrap) wrap.style.display = 'none';
    setFulfillment('store');
  }

  function setFulfillment(f) {
    // 旗標關著時一律當成門市兌換,不接受別的值
    if (!CONFIG.ALLOW_SHIP) f = 'store';
    State.fulfillment = f;
    el.fulfill.querySelectorAll('.dz-seg-btn').forEach(function (b) {
      b.classList.toggle('on', b.dataset.f === f);
    });
    el.fulfillNote.textContent = FULFILL_NOTE[f];
  }

  /* 對方的手機(選填)。
     -----------------------------------------------------------------
     不擋、不驗證真偽 —— 只在明顯不是手機時提醒一句。
     擋下來沒有意義:號碼對不對要等對方註冊才知道,
     而填錯的後果只是「那道保險沒生效」,領取連結照樣可用。 */
  function checkRecipPhone() {
    if (!el.recipPhone) return;
    var v = (el.recipPhone.value || '').replace(/\D/g, '');
    var bad = v.length > 0 && !/^09\d{8}$/.test(v);
    el.recipPhoneWarn.style.display = bad ? '' : 'none';
  }

  /* 送出時用的正規化。與 gift.ts / auth-session 的 normPhone 一致 ——
     一邊存 0912345678、另一邊比對 886912345678 的話永遠對不上。 */
  function recipPhoneValue() {
    if (!el.recipPhone) return '';
    var d = (el.recipPhone.value || '').replace(/\D/g, '');
    if (d.indexOf('8869') === 0 && d.length === 12) d = '0' + d.slice(3);
    return /^09\d{8}$/.test(d) ? d : '';
  }

  function showFormErr(msg) {
    el.formErr.textContent = msg;
    show(el.formErr);
    el.formErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function giftCall(payload) {
    var ctrl = new AbortController();
    var to = setTimeout(function () { ctrl.abort(); }, CONFIG.TIMEOUT_MS);
    return fetch(CONFIG.GIFT_FN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    })
      .then(function (r) { clearTimeout(to); return r.json(); })
      .then(function (j) {
        if (String(j.code) !== '200' || !j.data) throw new Error(j.message || '建立失敗');
        return j.data;
      })
      .catch(function (err) {
        clearTimeout(to);
        if (err.name === 'AbortError') throw new Error('連線逾時,請稍後再試');
        if (err instanceof TypeError) throw new Error('目前無法連線到禮物服務,請稍後再試。');
        throw err;
      });
  }

  function createGift() {
    var token = Auth && Auth.getToken ? Auth.getToken() : '';
    if (!token) {
      if (Auth && Auth.setRedirect) {
        Auth.setRedirect(location.pathname.split('/').pop() + location.search);
      }
      window.location.href = 'login.html';
      return;
    }

    hide(el.formErr);
    el.submit.disabled = true;
    el.submit.textContent = '產 生 預 覽 圖...';

    var recipPhone = recipPhoneValue();
    var m = Auth && Auth.getStoredMember ? Auth.getStoredMember() : null;

    /* 先產合成圖再建立禮物。
       ---------------------------------------------------------
       收禮人打開領取頁時,最該看到的是「刻上去的樣子」,不是型錄照。
       這裡用的是和「加入購物車」完全相同的 buildImages(),
       所以兩條路產出的圖一致,不會出現送禮看到一種、下單看到另一種。

       順帶產出的 guide_url 也一併存下 —— 門市兌換時加工人員要看它,
       而現在存的成本跟只存一張相同,等接上商城再回頭補就得重畫舊資料。 */
    /* B 路線沒有刻圖,也就沒有圖要產。
       硬跑 buildImages() 會在沒有 State.design 的情況下爆掉,
       而且那幾秒的等待對客人來說完全沒有意義。 */
    var byRecipient = State.giftMode === 'recipient';
    var imagesStep = byRecipient ? Promise.resolve({}) : buildImages();
    var giftImages = {};

    imagesStep.then(function (images) {
      giftImages = images || {};
      el.submit.textContent = '建 立 禮 物...';
      return giftCall({
        action: 'create',
        token: token,
        sender_name: (m && m.name) || '',
        design_id: byRecipient ? null : State.design.id,
        design_name: byRecipient ? null : State.design.name,
        design_image_url: byRecipient ? null : designUrl(State.design),
        preview_url: images.preview_url || null,
        guide_url: images.guide_url || null,
        product_nid: State.product.nid,
        product_sid: State.specSid,
        product_title: State.product.title,
        product_spec_title: State.specTitle,
        product_image: State.product.image,
        engrave_placement: byRecipient ? null : {
          lens: State.lens, scale: State.scale, x: State.x, y: State.y,
          basis: 'product_image'
        },
        message: (el.message.value || '').trim(),
        fulfillment: State.fulfillment,
        /* 填了手機就是 'member'(指定),沒填就是 'link'。
           ⚠ 兩者都會產生領取連結 —— mode 只影響「有沒有預先指定人」,
           不影響有沒有連結。禮物中心靠它顯示「指定 / 連結領取」。 */
        recipient_mode: recipPhone ? 'member' : 'link',
        recipient_key: recipPhone || null,
        recipient_label: (el.recipLabel.value || '').trim()
      });
    })
      .then(function (d) { return pushGiftToCart(d.gift, giftImages); })
      .catch(function (err) {
        showFormErr(err.message);
        el.submit.disabled = false;
        el.submit.textContent = '建 立 禮 物';
      });
  }

  /* 建立禮物之後,把它推進商城購物車讓送禮人付款。
     -----------------------------------------------------------
     這一段先前完全沒有 —— 禮物建立後就停在「待付款」,
     而付款入口從來沒接上。商城的 gift 區塊 2026-08-19 開通,
     這裡才補上。

     ⚠ 推不進購物車【不能當成建立失敗】:
     禮物已經在我方資料庫裡了,而且領取連結也已經產生。
     這時候跳一個「建立失敗」會讓送禮人以為要重來,
     再送一次就會多一份待付款的禮物。
     所以推失敗時仍然顯示成功畫面,只是多一句「稍後可在禮物中心付款」。 */
  function pushGiftToCart(g, images) {
    if (!g || !g.id) { onGiftCreated(g); return; }

    el.submit.textContent = '前 往 付 款...';

    /* main 自己組,不重用 buildPayload —— 那一支假設一定有刻圖
       (會讀 State.design.id),B 路線傳進去會直接爆。 */
    var main = { nid: State.product.nid, amount: 1 };
    if (State.specSid) main.sid = State.specSid;

    if (State.design) {
      main.design = {
        design_id: State.design.id,
        design_name: State.design.name,
        engraving_url: State.design.image_url_svg || null,
        preview_url: (images && images.preview_url) || null,
        guide_url: (images && images.guide_url) || null,
        placement: {
          lens: State.lens, scale: State.scale,
          x: State.x, y: State.y, basis: 'product_image'
        }
      };
    }

    return shopCall({
      action: 'cart_push',
      token: (window.LohasAuth && window.LohasAuth.getToken()) || '',
      main: main,
      gift: {
        is_gift: true,
        gift_id: g.id,
        fulfillment: State.fulfillment,
        /* 商城的訂購完成頁要用它放「複製領取連結」與「用 LINE 傳給對方」。
           付款完成後送禮人被導回那一頁,而在此之前那一頁不會提到領取連結 ——
           當下關掉視窗的人就找不回來了。
           提早交出去領不了:claim 硬性要求 status === 'paid'。 */
        claim_url: g.claim_url || ''
      }
    })
      .then(function (data) {
        if (!data || !data.cart_url) throw new Error('商城未回傳購物車網址');
        // 一次性 token 只有 60 秒,而且必須整頁導轉
        window.location.href = data.cart_url;
      })
      .catch(function (e) {
        console.warn('[design] 禮物推進購物車失敗', e && e.message);
        onGiftCreated(g, true);
      });
  }

  /* 走到這裡只有一種情況:禮物建好了,但推進購物車失敗。
     ---------------------------------------------------------------
     正常流程會直接導去商城購物車,不會經過這一頁。

     ⚠ 這裡【不能顯示成失敗】。禮物已經在資料庫裡、領取連結也產生了 ——
     講成失敗會讓送禮人再送一次,結果多一份待付款的禮物。
     所以講的是「已建立、還沒付款、去禮物中心付」。 */
  function onGiftCreated(g, pushFailed) {
    [el.giftModeCard, el.frameCard, el.designCard, el.placeCard, el.giftCard,
     el.submit, el.submitHint, el.note].forEach(hide);
    hide(el.formErr);

    el.resultText.textContent = pushFailed
      ? '禮物已經建立好了,但這次沒能帶你到付款頁面。' +
        '到會員專區的禮物中心可以找到它並完成付款 —— 不用重新建立一次。' +
        (State.fulfillment === 'store' ? '付款完成後對方才能領取。' : '')
      : '禮物已建立,目前狀態是「待付款」。到禮物中心完成付款後,對方就能領取。';

    if (g && g.claim_url) {
      el.claimUrl.value = g.claim_url;
      show(el.linkRow);
    }
    show(el.result);
    el.result.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ---------- 滑到底浮鈕 ----------
     刻圖展開後右欄會很長,「加入購物車」在最底部。
     行為比照刻圖市集:捲一段後浮出,到底後翻轉成「回到頂部」。 */
  var refreshScrollBtn = function () {};

  function bindScrollBtn() {
    var btn = el.scroll;
    var target = el.submit;
    if (!btn || !target) return;

    var label = btn.querySelector('.dz-scroll-label');

    function onScroll() {
      // 商品還沒載入時 #dzBody 是 display:none,rect 全為 0,
      // 這時算出來的 atBottom 是假的(會一載入就顯示「回到頂部」)。
      // 等版面真的存在再算。
      if (!target.offsetParent) return;

      btn.classList.toggle('show', window.scrollY > 240);
      var atBottom = target.getBoundingClientRect().top < window.innerHeight * 0.9;
      btn.classList.toggle('at-bottom', atBottom);
      if (label) label.textContent = atBottom ? '回到頂部' : '加入購物車';

      releaseSticky();
    }

    /* 手機版預覽是 sticky,會一路釘到 .dz-wrap 底部 ——
       也就是會蓋住最後的「加入購物車」。
       過了「刻在哪裡」之後已經沒有東西需要對照預覽,就讓它跟著捲走。 */
    function releaseSticky() {
      if (!el.left || !el.note) return;
      if (window.innerWidth > 900) {          // 桌機兩欄並排,不會互相遮蔽
        el.left.classList.remove('is-unstuck');
        return;
      }
      var pinnedBottom = 70 + el.stage.offsetHeight;   // 70 = 固定 header 高度
      el.left.classList.toggle('is-unstuck',
        el.note.getBoundingClientRect().top < pinnedBottom);
    }

    window.addEventListener('scroll', onScroll, { passive: true });
    // 展開刻圖、選規格都會改變頁面高度,連帶影響按鈕狀態
    window.addEventListener('resize', onScroll, { passive: true });
    refreshScrollBtn = onScroll;
    onScroll();

    btn.addEventListener('click', function () {
      if (btn.classList.contains('at-bottom')) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }

  /* ---------- 送出 ---------- */

  function refreshSubmit() {
    var needSpec = el.specs.querySelector('.dz-spec') && State.specSid == null;

    /* 票券模式:條件與挑選模式相同(都要選眼鏡 + 刻圖),
       多一個「鎖還在不在」—— 鎖掉了按下去一定失敗,不如先擋住。 */
    if (State.coupon || State.couponWasLost) {
      var cReady = !!State.coupon && !!State.design && !!State.product && !needSpec;
      el.submit.disabled = !cReady;
      el.submitHint.textContent = !State.coupon ? '票券的鎖定已結束,請回 App 重新點一次'
        : !State.product ? '請先選一副眼鏡'
        : !State.design ? '請選一張刻圖'
        : needSpec ? '請選擇規格'
        : '折抵金額與應付差額會在商城結帳頁顯示';
      return;
    }

    /* 挑選模式:收禮人挑鏡框與刻圖。條件與送禮模式相同(都要選眼鏡),
       差別只在文案 —— 他不是在送禮,是在決定自己要拿到什麼。 */
    if (State.pickGiftId) {
      var pickReady = !!State.design && !!State.product && !needSpec;
      el.submit.disabled = !pickReady;
      el.submitHint.textContent = !State.product ? '請先選一副眼鏡'
        : !State.design ? '請選一張刻圖'
        : needSpec ? '請選擇規格'
        : '確認後就會照這個樣子為你製作';
      return;
    }

    if (State.gift) {
      /* 讓對方自己挑(B 路線):沒有刻圖也沒有鏡框要選,
         商品固定是通用禮物商品,載到就可以送出。 */
      if (State.giftMode === 'recipient') {
        el.submit.disabled = !State.product;
        el.submitHint.textContent = State.product
          ? '建立後會出現在你的禮物中心,付款完成對方才能領取'
          : '正在準備…';
        return;
      }
      var ready = !!State.design && !!State.product && !needSpec;
      el.submit.disabled = !ready;
      el.submitHint.textContent = !State.product ? '請先選一副眼鏡'
        : !State.design ? '請選一張刻圖'
        : needSpec ? '請選擇規格'
        : '建立後會出現在你的禮物中心';
      return;
    }

    var ok = !!State.design && !needSpec;
    el.submit.disabled = !ok;
    el.submitHint.textContent = !State.design ? '請先選一張刻圖'
      : needSpec ? '請選擇規格'
      : '完成後會帶著這張設計回到商城結帳';
  }

  /* 產出要送進 cart/push 的內容。
     ⚠ 商城的 cart/push 正式規格尚未收到(手上是草案版,且沒有位置欄位),
     所以這一版先把 payload 準備好並存進 sessionStorage,
     等規格確認就把下面的 TODO 換成真正的呼叫。 */
  function buildPayload(images) {
    return {
      main: {
        nid: State.product.nid,
        sid: State.specSid,
        amount: 1,
        design: {
          design_id: State.design.id,
          design_name: State.design.name,
          // 純刻圖的向量檔,實際要進雕刻軟體的就是它
          engraving_url: State.design.image_url_svg || null,
          // 合成圖:給消費者看(購物車與訂單縮圖)
          preview_url: images.preview_url,
          // 加工圖:給師傅看位置。⚠ 商城端尚未新增此欄位,已於文件中提出
          guide_url: images.guide_url,
          placement: {
            lens: State.lens,
            scale: State.scale,
            x: State.x,
            y: State.y,
            basis: 'product_image'    // 座標基準:商品圖寬高的比例
          }
        }
      },
      plus_buy: [{ type: 'engraving_fee', amount: 1 }]
    };
  }

  /* 需要門市客編的動作,一律先過這一關。
     -----------------------------------------------------------
     這頁的每一條送出路徑(購物車、送禮、收禮人挑款)都需要客編,
     而後端對「token 有效但沒有客編」統一回 401 →
     前端會顯示「登入狀態已失效,請重新登入」。

     最糟的是時機:產圖與上傳要好幾秒,擋在後面等於讓人白等一輪,
     然後拿到一個假理由。所以在按下去的第一時間就講。

     這是文案層的守門,真正的權限判斷在 shop / gift Edge Function。 */
  function blockedByErp() {
    var Auth = window.LohasAuth;
    if (!Auth || !Auth.isErpBound || Auth.isErpBound()) return false;
    showFormErr(Auth.erpRequiredNote());
    return true;
  }

  function onSubmit() {
    // B 路線沒有刻圖,只要有商品就能送出
    var needDesign = !(State.gift && State.giftMode === 'recipient');
    if ((needDesign && !State.design) || !State.product) return;

    /* 哪些動作真的需要 ERP 客編:
         挑禮物(pick)  —— 不需要。它不碰商城,送禮人早就付過款了,
                          而 gift 函式那端認 claimed_by_mid。
                          ⚠ 2026-08-27 修:這裡原本把 pick 也算進去,
                          於是未綁定的收禮人按「完成挑選」什麼都不會發生。
         送禮(create)  —— 需要。gift 函式以客編為索引建立禮物。
         單純買一件    —— 看 ALLOW_MID_CHECKOUT 這個旗標。 */
    var needsErp = !State.pickGiftId &&
                   (State.gift || !CONFIG.ALLOW_MID_CHECKOUT);
    if (needsErp && blockedByErp()) return;
    if (State.pickGiftId) { submitPick(); return; }
    if (State.gift) { createGift(); return; }

    // 產圖 + 上傳要幾秒,期間必須擋住重複點擊 ——
    // 點兩下就會上傳兩組檔案,而且第二組會覆蓋第一組的 URL。
    var label = el.submit.textContent;
    el.submit.disabled = true;
    el.submit.textContent = '產 生 預 覽 圖...';

    /* 票券模式:產圖之前先確認鎖還在。
       -----------------------------------------------------------
       續一次鎖比「查詢鎖的狀態」多做的事只有延長時間,而那正是
       此刻想要的 —— 接下來還要產圖、上傳、送單,再多爭取 30 分鐘。

       擋在產圖【之前】是重點:產圖上傳要好幾秒,鎖早就掉了才發現的話,
       那幾秒是白等的。 */
    var ready = State.coupon
      ? couponCall({
          action: 'extend',
          token: (window.LohasAuth && window.LohasAuth.getToken()) || '',
          lock_token: State.coupon.lock_token
        }).catch(function (err) {
          if (['024', '025', '027'].indexOf(err.code) >= 0) {
            couponLost('票券的鎖定已結束,無法用它結帳。');
            var e = new Error('票券鎖定已結束');
            e.handled = true;
            throw e;
          }
          // 網路或上游暫時性問題:鎖多半還在,讓他繼續送,由後端做最終判斷
          return null;
        })
      : Promise.resolve(null);

    ready.then(buildImages).then(function (images) {
      var payload = buildPayload(images);
      /* 送出前先留一份。cart/push 失敗、或客人在商城那邊中途關掉時,
         至少還知道他做了什麼設定,不必從頭來過。 */
      try { sessionStorage.setItem('lohasDesignDraft', JSON.stringify(payload)); } catch (e) {}

      el.submit.textContent = '送 進 購 物 車...';
      var req = {
        action: 'cart_push',
        /* 不送 client_id。商城規格明訂會員編號必須由官網後端從 session 取得,
           不可接受前端傳入 —— 否則任何人都能把商品推進別人的購物車。
           shop 函式會拿這個 token 去 auth-session 換回編號,前端送什麼都不看。 */
        token: (window.LohasAuth && window.LohasAuth.getToken()) || '',
        main: payload.main
      };
      /* 票券:只帶 coupon_id 與 lock_token,不帶面額。
         折抵金額由商城向主後端核銷時取得 —— 前端送的金額不可信,
         而且兩邊各有一份就會有「哪一份才算數」的問題。 */
      if (State.coupon) {
        req.coupon = {
          coupon_id: State.coupon.coupon_id,
          lock_token: State.coupon.lock_token
        };
      }
      return shopCall(req);
    }).then(function (data) {
      /* cart_url 的一次性 token 只有 60 秒,而且必須【整頁導轉】——
         放進 iframe 的話,兩站不同註冊網域,瀏覽器的第三方 cookie 限制
         會讓商城那邊建立不了登入,客人會看到一個沒登入的購物車。 */
      if (!data || !data.cart_url) throw new Error('商城未回傳購物車網址');

      /* 券已經交給商城了(它會在建立訂單當下拿 lock_token 去核銷)。
         從這一刻起我方不再續鎖、也絕不能 unlock ——
         解掉的話商城核銷會失敗,客人的訂單成立不了。 */
      if (State.coupon) {
        State.couponHandedOff = true;
        stopKeepAlive();
      }
      window.location.href = data.cart_url;
    }).catch(function (e) {
      // handled = 已經在上面顯示過更精確的訊息,不要再蓋掉
      if (e && e.handled) { el.submit.disabled = false; el.submit.textContent = label; return; }
      console.error('[design] 送進購物車失敗', e);
      el.formErr.textContent = (e && e.message) || '送出失敗,請重試一次。';
      show(el.formErr);
      el.submit.disabled = false;
      el.submit.textContent = label;
    });
  }

  /* ---------- 啟動 ---------- */

  function init() {
    el = {
      loading: $('dzLoading'), error: $('dzError'), errorText: $('dzErrorText'),
      body: $('dzBody'),
      stage: $('dzStage'), productImg: $('dzProductImg'), overlay: $('dzOverlay'),
      stageMeta: $('dzStageMeta'),
      left: document.querySelector('.dz-left'), note: document.querySelector('.dz-note'),
      productCard: document.querySelector('.dz-card--product'),
      productName: $('dzProductName'), productPrice: $('dzProductPrice'), specs: $('dzSpecs'),
      designSearch: $('dzDesignSearch'), designGrid: $('dzDesignGrid'), more: $('dzMore'),
      scroll: $('dzScroll'),
      placeCard: $('dzPlaceCard'), lens: $('dzLens'),
      scale: $('dzScale'), x: $('dzX'), y: $('dzY'),
      scaleVal: $('dzScaleVal'), xVal: $('dzXVal'), yVal: $('dzYVal'),
      reset: $('dzReset'), submit: $('dzSubmit'), submitHint: $('dzSubmitHint'),
      designCard: document.querySelector('.dz-card--design'),
      // 送禮模式專用
      giftModeCard: $('dzGiftModeCard'), giftMode: $('dzGiftMode'),
      giftModeNote: $('dzGiftModeNote'),
      frameCard: $('dzFrameCard'), frames: $('dzFrames'),
      giftCard: $('dzGiftCard'), fulfill: $('dzFulfill'), fulfillNote: $('dzFulfillNote'),
      recipLabel: $('dzRecipLabel'), message: $('dzMessage'),
      recipPhone: $('dzRecipPhone'), recipPhoneWarn: $('dzRecipPhoneWarn'),
      formErr: $('dzFormErr'), noteText: $('dzNoteText'),
      result: $('dzResult'), resultText: $('dzResultText'),
      linkRow: $('dzLinkRow'), claimUrl: $('dzClaimUrl'), copy: $('dzCopy')
    };
    if (!el.body) return;

    var q = new URLSearchParams(location.search);
    State.gift = q.get('gift') === '1';
    var pickId = (q.get('pick') || '').trim();
    var couponId = (q.get('coupon_id') || '').trim();
    var nid = Number(q.get('nid') || 0);
    var presetDesign = (q.get('design') || '').trim();

    /* 票券模式排在最前面。
       這條路徑是 App 帶進來的,網址只有 coupon_id、不會有 nid ——
       排在 nid 判斷之後的話會先被「這個連結沒有指定商品」擋掉。 */
    if (couponId) {
      startCouponMode(couponId);
    } else if (pickId) {
      startPickMode(pickId);
    } else if (State.gift) {
      startGiftMode(presetDesign);
    } else if (!nid) {
      fail('這個連結沒有指定商品。請從商城的商品頁點「客製文創」進入。');
      return;
    } else {
      loadProduct(nid)
        .then(function () {
          hide(el.loading);
          show(el.body);
          applyPlacement();
          refreshScrollBtn();     // 版面出現了,重算浮鈕狀態
          return loadDesigns();
        })
        .then(function () { refreshScrollBtn(); })
        .catch(function (err) { fail(err.message); });
    }

    // 事件
    el.designGrid.addEventListener('click', function (e) {
      var b = e.target.closest('.dz-design');
      if (b) pickDesign(b.dataset.id);
    });
    el.designSearch.addEventListener('input', function () {
      State.filter = el.designSearch.value;
      // 換關鍵字就收回去,不然搜完還是一整片
      State.designsExpanded = false;
      renderDesigns();
    });
    el.more.addEventListener('click', function () {
      State.designsExpanded = !State.designsExpanded;
      renderDesigns();
      refreshScrollBtn();   // 展開後頁面變長,按鈕該重算
    });
    el.lens.addEventListener('click', function (e) {
      var b = e.target.closest('.dz-lens-btn');
      if (b) setLens(b.dataset.lens);
    });
    el.scale.addEventListener('input', function () {
      State.scale = parseFloat(el.scale.value); applyPlacement();
    });
    el.x.addEventListener('input', function () {
      State.x = parseFloat(el.x.value); applyPlacement();
    });
    el.y.addEventListener('input', function () {
      State.y = parseFloat(el.y.value); applyPlacement();
    });
    el.reset.addEventListener('click', resetPlacement);
    if (el.giftMode) {
      el.giftMode.addEventListener('click', function (e) {
        var b = e.target.closest('.dz-seg-btn');
        if (b) setGiftMode(b.dataset.g);
      });
    }

    el.submit.addEventListener('click', onSubmit);

    // 送禮模式的事件
    el.frames.addEventListener('click', function (e) {
      var b = e.target.closest('.dz-frame');
      if (b) pickFrame(b.dataset.nid);
    });
    el.fulfill.addEventListener('click', function (e) {
      var b = e.target.closest('.dz-seg-btn');
      if (b) setFulfillment(b.dataset.f);
    });
    if (el.recipPhone) el.recipPhone.addEventListener('input', checkRecipPhone);
    el.copy.addEventListener('click', function () {
      var url = el.claimUrl.value;
      var done = function () {
        el.copy.textContent = '已複製';
        setTimeout(function () { el.copy.textContent = '複製'; }, 1800);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done, function () { el.claimUrl.select(); });
      } else {
        el.claimUrl.select();
      }
    });

    bindDrag();
    bindScrollBtn();

    /* 疊層是以商品圖的渲染矩形定位的(見 imageRect),而那個矩形會在兩個
       時機改變:圖片載完(才知道原始尺寸)、視窗尺寸變動(舞台大小或
       比例跟著變,桌機 1:1 / 手機 4:3)。兩個時機都要重算,
       否則刻圖會停在舊的位置上。 */
    el.productImg.addEventListener('load', applyPlacement);
    window.addEventListener('resize', applyPlacement, { passive: true });
  }

  /* ---------- 挑選模式(B 路線) ----------
     A 買的是「客製刻圖眼鏡・禮物」通用商品,款式由收禮人自己決定。
     B 領取之後從禮物中心或領取頁進到這裡,挑鏡框、挑刻圖、拉位置。

     與送禮模式共用同一組介面 —— 那三塊本來就寫好了,差別只在:
       進入點     ?pick=<gift_id> 而不是 ?gift=1
       要怎麼送給對方那卡 不顯示(他不是在送禮)
       送出行為    呼叫 gift 的 pick 寫回,不建立新禮物、不打商城
                   (A 已經付過款了,這一步只是補上「要做哪一副」) */
  function startPickMode(giftId) {
    var token = Auth && Auth.getToken ? Auth.getToken() : '';
    if (!token) {
      if (Auth && Auth.setRedirect) {
        Auth.setRedirect(location.pathname.split('/').pop() + location.search);
      }
      window.location.href = 'login.html';
      return;
    }

    State.pickGiftId = giftId;

    /* ⚠ 2026-08-27 拿掉了「未綁定不能挑」的守門。
       pick 不呼叫商城,不需要客編 —— 未綁定的收禮人記在 claimed_by_mid,
       gift 函式那一端兩種身分都認。 */

    /* 先確認這份禮物真的是他的、而且還沒挑過。
       不先確認就把介面開出來的話,他挑完才被拒絕 —— 那時候圖都產完了。 */
    giftCall({ action: 'list', token: token })
      .then(function (d) {
        var g = (d.received || []).filter(function (x) {
          return String(x.id) === String(giftId);
        })[0];

        if (!g) throw new Error('查無這份禮物,可能不是給你的。');
        if (g.status !== 'claimed') {
          throw new Error('這份禮物目前的狀態無法挑選,到禮物中心看看最新狀況。');
        }
        if (g.design_id) {
          throw new Error('這份禮物已經挑選過了。');
        }

        State.pickGift = g;
        renderPickMode(g);
        return Promise.all([loadFrames(), loadDesigns()]);
      })
      .then(function () {
        refreshSubmit();
        refreshScrollBtn();
      })
      .catch(function (err) { fail(err.message); });
  }

  function renderPickMode(g) {
    document.querySelector('.dz-title').textContent = '挑一副你喜歡的';
    document.querySelector('.dz-sub').textContent =
      (g.sender_name ? g.sender_name + ' ' : '有人') +
      '送了你一副客製刻圖眼鏡,款式和刻圖由你決定。';
    el.submit.textContent = '完 成 挑 選';
    el.noteText.textContent =
      '此為示意畫面。實際雷刻位置會在門市與你再次確認,顏色與尺寸也可以到店再挑。';

    hide(el.loading);
    show(el.body);
    show(el.frameCard);
    hide(el.giftCard);          // 他不是在送禮,不需要「要怎麼送給對方」
    applyPlacement();
  }

  function submitPick() {
    var token = Auth && Auth.getToken ? Auth.getToken() : '';
    if (!token) { window.location.href = 'login.html'; return; }

    hide(el.formErr);
    el.submit.disabled = true;
    el.submit.textContent = '產 生 預 覽 圖...';

    /* 用的是與「加入購物車」完全相同的 buildImages(),
       所以門市拿到的圖與客人看到的一致。 */
    buildImages().then(function (images) {
      el.submit.textContent = '送 出 中...';
      return giftCall({
        action: 'pick',
        token: token,
        gift_id: State.pickGiftId,

        product_nid: State.product.nid,
        product_sid: State.specSid,
        product_title: State.product.title,
        product_spec_title: State.specTitle,
        product_image: State.product.image,

        design_id: State.design.id,
        design_name: State.design.name,
        design_image_url: designUrl(State.design),
        preview_url: images.preview_url,
        guide_url: images.guide_url,

        engrave_placement: {
          lens: State.lens, scale: State.scale, x: State.x, y: State.y,
          basis: 'product_image'
        }
      });
    })
      .then(function () { onPicked(); })
      .catch(function (err) {
        showFormErr(err.message);
        el.submit.disabled = false;
        el.submit.textContent = '完 成 挑 選';
      });
  }

  function onPicked() {
    [el.frameCard, el.designCard, el.placeCard, el.giftCard,
     el.submit, el.submitHint, el.note].forEach(hide);
    hide(el.formErr);

    document.querySelector('.dz-title').textContent = '挑好了';
    el.resultText.textContent =
      '我們已經記下你選的款式與刻圖。帶著你的會員編號或手機到任一樂活門市,' +
      '店員會現場為你配鏡並雷刻,顏色與尺寸可以到店再確認。';
    show(el.result);
    el.result.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* 送禮模式:刻圖已由市集帶進來,眼鏡要在這頁挑 */
  /* =============================================================
     票券模式(App 票券頁點「使用」進來)
     -------------------------------------------------------------
     動線:App 按「使用」→ 主後端驗券屬於本人 → store-sso-login
           → 開啟 design.html?coupon_id=…

     這一頁進來的第一件事是【鎖券】,不是挑東西 ——
     lock 的回傳同時決定了「這張券能換哪些鏡框」(category_tid),
     不鎖就不知道要顯示什麼。代價是客人只是看看也會佔住 30 分鐘,
     但離開時會 unlock,而且逾時自動釋放、券不會被消耗。
     ============================================================= */

  function couponCall(payload) {
    var ctrl = new AbortController();
    var to = setTimeout(function () { ctrl.abort(); }, CONFIG.TIMEOUT_MS);
    return fetch(CONFIG.COUPON_FN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    })
      .then(function (r) { clearTimeout(to); return r.json(); })
      .then(function (j) {
        if (String(j.code) !== '200') {
          var err = new Error(j.message || '票券服務暫時無法使用');
          err.code = String(j.code);
          err.reason = j.reason || '';
          throw err;
        }
        return j.data || {};
      })
      .catch(function (e) {
        clearTimeout(to);
        if (e.name === 'AbortError') throw new Error('連線逾時,請重試一次。');
        throw e;
      });
  }

  /* 鎖定會過期,而過期的處理方式跟「錯誤」不一樣:
     客人挑好的鏡框與刻圖要留著,只有券要重選。
     整頁換成錯誤畫面等於叫他從頭來一次。 */
  function couponLost(msg) {
    stopKeepAlive();
    State.coupon = null;
    State.couponWasLost = true;
    showFormErr(msg + ' 你挑好的款式都還留著,回 App 重新點一次票券即可繼續。');
    refreshSubmit();
  }

  function stopKeepAlive() {
    if (State.couponTimer) { clearInterval(State.couponTimer); State.couponTimer = 0; }
  }

  /* 只在客人還有動作時續鎖。
     沒有這個判斷的話,一個忘了關的分頁會把券一路續到 4 小時上限。 */
  function startKeepAlive() {
    stopKeepAlive();
    State.lastActivity = Date.now();

    ['pointerdown', 'keydown', 'input', 'wheel'].forEach(function (ev) {
      document.addEventListener(ev, function () { State.lastActivity = Date.now(); },
        { passive: true });
    });

    State.couponTimer = setInterval(function () {
      if (!State.coupon || State.couponHandedOff) { stopKeepAlive(); return; }
      if (Date.now() - State.lastActivity > CONFIG.IDLE_STOP_MS) return;   // 人不在,不續

      couponCall({
        action: 'extend',
        token: (window.LohasAuth && window.LohasAuth.getToken()) || '',
        lock_token: State.coupon.lock_token
      }).then(function (d) {
        State.coupon.expiresInMs = (Number(d.expires_in) || 1800) * 1000;

        /* 快到 4 小時上限時先講。做完才發現鎖過期,
           等於整段客製白做 —— 提前十分鐘他還來得及送出。

           ⚠ 用【本機經過的時間】判斷,不拿對方的 max_until 減 Date.now()。
             那是 Unix 時間戳,兩端時鐘有落差時會算出錯誤的剩餘量 ——
             差幾分鐘就會提早或根本不提醒。對方 8/22 來文特別提過這一點。
             上限是「自鎖定起算 4 小時」,鎖定那一刻是我方自己記的,
             用它算出來的經過時間不受任何時鐘落差影響。 */
        var used = Date.now() - State.coupon.lockedAt;
        if (used > CONFIG.LOCK_MAX_MS - 10 * 60 * 1000) {
          showFormErr('這張票券的鎖定即將到達時間上限,請盡快送出。');
        }
      }).catch(function (err) {
        // 024 已釋放 / 025 已逾時 / 027 已達上限 —— 都不必再續了
        if (['024', '025', '027'].indexOf(err.code) >= 0) {
          couponLost('票券的鎖定已結束。');
        }
        // 其他錯誤(網路、上游暫時性)不動作,下一輪再試
      });
    }, CONFIG.EXTEND_EVERY_MS);
  }

  /* 離開頁面時把券放掉,不要讓別人(或他自己在門市)等 30 分鐘。
     ⚠ 送進購物車成功之後不能放 —— 那把 token 已經交給商城去核銷了。 */
  function releaseOnLeave() {
    window.addEventListener('pagehide', function () {
      if (!State.coupon || State.couponHandedOff) return;
      try {
        var body = new Blob([JSON.stringify({
          action: 'unlock',
          token: (window.LohasAuth && window.LohasAuth.getToken()) || '',
          lock_token: State.coupon.lock_token
        })], { type: 'application/json' });
        // 用 sendBeacon:一般的 fetch 在頁面卸載時會被瀏覽器取消
        navigator.sendBeacon(CONFIG.COUPON_FN, body);
      } catch (e) { /* 放不掉也沒關係,逾時會自動釋放 */ }
    });
  }

  function startCouponMode(couponId) {
    var Auth = window.LohasAuth;
    var token = Auth && Auth.getToken ? Auth.getToken() : '';

    if (!token) {
      // 帶著 ?coupon_id= 一起回來,不然登入完會落在一張沒有券的空白頁
      if (Auth && Auth.setRedirect) {
        Auth.setRedirect('design.html' + location.search);
      }
      window.location.href = 'login.html';
      return;
    }

    /* 票券以客編為索引,官網註冊而未綁定門市的會員用不了。
       在鎖券之前就講,不要讓他等一趟往返才拿到「查無此券」。 */
    if (Auth.isErpBound && !Auth.isErpBound()) {
      fail(Auth.erpRequiredNote());
      return;
    }

    couponCall({ action: 'lock', token: token, coupon_id: Number(couponId) })
      .then(function (d) {
        State.coupon = {
          coupon_id: d.coupon_id || Number(couponId),
          lock_token: d.lock_token,
          /* 兩個欄位名都收,而且【兩種型別都收】。
             -----------------------------------------------------------
             主後端 2026-08-24 在鎖定紀錄新增了 site_category_tid,
             lock 回的仍是 category_tid —— 哪天統一成新名字,只認舊名的話
             會安靜地變成「不限分類」,客人挑到不能換的款式,要到 cart/push
             被伺服器擋下才知道。

             🚨 2026-09-07 修:原本兩個都要求 Array.isArray,而對方回信
             說明 site_category_tid 在 lockinfo 是【字串,逗號分隔】——
             也就是那條「退路」其實是假的,真的走到它會拿到 [],
             症狀跟只認舊名一模一樣。現在陣列與逗號字串都認得。 */
          category_tid: toTidList(d.category_tid, d.site_category_tid),

          /* 贈品型券(兌換一件商品)與折抵型券的語意不同。
             我方目前不依它改變介面 —— 折抵金額一律以商城結帳頁為準 ——
             但存下來,日後要顯示「這張券可換一支」時不必再改一次取值。 */
          is_gift: d.is_gift === true || d.is_gift === 1,
          /* ⚠ amount 不是折抵金額,不要拿去顯示。
             贈品型券(例如客製太陽眼鏡體驗券)的 amount 是票券中心的
             欄位設定值 —— 那張券的 amount 是 10,顯示成「折 10 元」
             會讓客人以為只折十塊。要顯示就用 title 與 redeem_content。
             實際折抵與應付差額一律以商城結帳頁為準。 */
          amount: d.amount,
          title: d.title || '票券',
          /* 時間一律以本機為準,不存對方的 Unix 時間戳。
             lockedAt 是「我方看到鎖定成功的那一刻」,
             用它算經過時間不受兩端時鐘落差影響。 */
          lockedAt: Date.now(),
          expiresInMs: (Number(d.expires_in) || 1800) * 1000
        };

        renderCouponMode(State.coupon);
        startKeepAlive();
        releaseOnLeave();

        return Promise.all([loadFrames(), loadDesigns()]);
      })
      .then(function () {
        refreshSubmit();
        refreshScrollBtn();
      })
      .catch(function (err) {
        /* 上游的訊息已經是給人看的中文(「此票券未開放在官網使用」
           「票券已過期」…),直接顯示比我方再翻譯一次準確。 */
        fail(err.message || '這張票券目前無法使用。');
      });
  }

  function renderCouponMode(c) {
    document.querySelector('.dz-title').textContent = '用「' + c.title + '」客製一副';
    document.querySelector('.dz-sub').textContent =
      '挑一副眼鏡與刻圖,右邊會即時看到成品的樣子。';
    el.submit.textContent = '用 票 券 結 帳';
    el.noteText.textContent =
      '此為示意畫面。實際雷刻位置會在門市與你再次確認,' +
      '票券折抵與應付差額以商城結帳頁為準。';

    hide(el.loading);
    show(el.body);
    show(el.frameCard);
    hide(el.giftCard);        // 他不是在送禮
    applyPlacement();
  }

  /* 送禮的兩種做法。
     -----------------------------------------------------------
     self       送禮人自己挑好鏡框與刻圖(A 路線)
     recipient  買一份通用禮物,款式由收禮人領取後自己挑(B 路線)

     這個選擇放在最上面、且問在「要怎麼送給對方」之前 ——
     它決定下面要不要挑鏡框與刻圖,先問才不會讓人挑完才發現白挑。 */
  /* 兩條路線的文案。
     -----------------------------------------------------------
     ⚠ 標題與副標【必須】跟著模式換。先前它們寫死在 startGiftMode 裡,
     於是切到「讓對方自己挑」之後,畫面上還寫著「把這張刻圖送給朋友」
     與「選一副眼鏡、決定刻圖位置」—— 而那條路線兩件事都不做,
     連刻圖都還不存在。送禮人會照著那句話找一個找不到的東西。 */
  var GIFT_MODE_COPY = {
    self: {
      title: '把這張刻圖送給朋友',
      sub:   '選一副眼鏡、決定刻圖位置,付款後拿到領取連結傳給對方。',
      note:  '此為示意畫面。實際雷刻位置會在門市與收禮人再次確認,金額以商城結帳為準。',
      hint:  '你先挑好鏡框與刻圖,對方領取後直接拿到成品。適合已經知道他喜歡什麼的時候。'
    },
    recipient: {
      title: '送一份客製刻圖眼鏡',
      sub:   '付款後拿到領取連結,傳給對方 —— 鏡框與刻圖由他自己挑。',
      note:  '鏡框、刻圖與雷刻位置都由收禮人挑選,並在門市確認,金額以商城結帳為準。',
      hint:  '你送的是一份「客製刻圖眼鏡」的禮物,鏡框與刻圖由對方自己挑。' +
             '不確定他的喜好時,這樣最安全。'
    }
  };

  function setGiftMode(mode) {
    State.giftMode = mode === 'recipient' ? 'recipient' : 'self';
    el.giftMode.querySelectorAll('.dz-seg-btn').forEach(function (b) {
      b.classList.toggle('on', b.dataset.g === State.giftMode);
    });
    var copy = GIFT_MODE_COPY[State.giftMode];
    el.giftModeNote.textContent = copy.hint;
    document.querySelector('.dz-title').textContent = copy.title;
    document.querySelector('.dz-sub').textContent = copy.sub;
    el.noteText.textContent = copy.note;

    if (State.giftMode === 'recipient') {
      /* 讓對方自己挑:這一頁就不需要鏡框、刻圖與位置了。
         商品固定是通用禮物商品,送禮人不必也不能選。 */
      hide(el.frameCard);
      hide(el.designCard);
      hide(el.placeCard);
      el.submit.textContent = '建 立 禮 物';

      /* 刻圖清掉,不然左邊還留著上一次選的圖疊在禮物商品照上 ——
         那會讓人以為自己送的是那張刻圖。 */
      State.design = null;

      loadProduct(CONFIG.GIFT_PRODUCT_NID, true)
        .then(function () { applyPlacement(); refreshSubmit(); })
        .catch(function (err) {
          /* 通用禮物商品拿不到就不能走這條路 —— 與其讓人填完才失敗,
             現在就講,並退回「我自己挑」。 */
          showFormErr('目前無法建立這種禮物(' + err.message + '),請改用「我自己挑好」。');
          setGiftMode('self');
        });
    } else {
      show(el.frameCard);
      show(el.designCard);
      show(el.placeCard);
      State.product = null;
      State.specSid = null;
      renderFrames();
      refreshSubmit();
    }
    refreshScrollBtn();
  }

  function startGiftMode(presetDesign) {
    // 標題、副標與說明都由 setGiftMode 依模式設定(見 GIFT_MODE_COPY),
    // 這裡不要再寫一份 —— 兩處各寫一份就是先前不同步的原因。
    el.submit.textContent = '建 立 禮 物';

    /* 還沒挑鏡框之前左邊是空的一大塊。放禮物盒那張當底 ——
       這一頁的主詞是「送禮」,空白框框只會讓人以為圖沒載出來。
       只在送禮模式設:一般客製(?nid=)進來時商品照馬上就到,
       在那裡放預設圖只會多閃一次。 */
    el.productImg.src = 'images/gift-hero.jpg';

    hide(el.loading);
    show(el.body);
    show(el.giftModeCard);
    show(el.frameCard);
    show(el.giftCard);
    setFulfillment('store');
    applyFulfillOptions();
    setGiftMode('self');
    applyPlacement();

    Promise.all([loadFrames(), loadDesigns()]).then(function () {
      if (presetDesign) pickDesign(presetDesign);
      refreshSubmit();
      refreshScrollBtn();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})(window, document);
