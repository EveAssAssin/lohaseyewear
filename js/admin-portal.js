/* =============================================================
   樂活管理後台 · admin-portal.js
   -------------------------------------------------------------
   依賴 (HTML 中需先載入):
   - LohasUtils    (utils.js)
   - LohasAuth     (auth.js)
   - LohasSupabase (supabase.js)
   - window.supabase (Supabase JS SDK from CDN)
   ============================================================= */

(function (window) {
  'use strict';

  const Utils = window.LohasUtils;
  const Auth = window.LohasAuth;
  const Supabase = window.LohasSupabase;

  if (!Utils || !Auth || !Supabase) {
    console.error('[admin-portal] 缺少依賴,請先載入 utils.js / auth.js / supabase.js');
    return;
  }

  const root = document.getElementById('ad');
  if (!root) return;


  /* =============================================================
     全域 State
     ============================================================= */

  const State = {
    member: null,        // 當前登入會員 (從 Auth.getStoredMember())
    isAdmin: false,      // 是否為 admin
    adminInfo: null,     // admins table 紀錄
    users: [],           // 會員列表 (cache)
    creatorIds: new Set(),    // 是 Creator 的 erpid set
    suspendedIds: new Set(),  // 被停權的 erpid set
    adminIds: new Set()       // 是 Admin 的 erpid set
  };

  function getSb() {
    if (!Supabase || !Supabase.getClient) return null;
    return Supabase.getClient();
  }

  /* 分批讀完整張清單(2026-12-11)。
     伺服器一次最多回 1000 筆,.limit(2000) 寫多高都一樣 —— 刻圖已有 1081 件,
     「刻圖管理」因此安靜地少了最舊的 81 件(畫面上寫「共 N / 1000 件」)。
     build(from, to) 要回傳一個已經接好 .range(from, to) 的查詢;
     排序請多加一個 id,分批時才不會因為同一個 created_at 重複或漏掉。 */
  async function fetchAllPages(build) {
    const BATCH = 1000;
    let all = [];
    for (let from = 0; from < 50000; from += BATCH) {
      const { data, error } = await build(from, from + BATCH - 1);
      if (error) return { data: all, error };
      all = all.concat(data || []);
      if (!data || data.length < BATCH) break;
    }
    return { data: all, error: null };
  }

  /* 後台寫入一律走 admin-write 函式,不要直接打表。
     =================================================================
     🚨 後台跟前台用的是【同一把公開的 anon key】(在 GitHub 上的
     js/supabase.js 裡)。所以後台能改的每一張表,都必須開一條
     `for all / public / true` 的 RLS 政策 —— 而那條政策擋不住
     任何直接打 REST 的人。「你是不是管理員」是前端查 admins 表
     決定的,對繞過前端的人完全沒有作用。

     實際後果(2026-09-05 盤點):
       member_status  任何人可以停權任何會員,或把自己解停權
       site_settings  任何人可以改掉全站頁尾的連結

     admin-write 走 service_role,而且在伺服器端驗兩道:
     有效 session token + admins 表且狀態正常。
     搬完之後那些表的 anon 寫入政策就能整條拿掉。

     ⚠ 不要為了少一次網路來回而改回直接打表。 */
  var ADMIN_WRITE_FN =
    'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/admin-write';
  var ADMIN_READ_FN =
    'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/admin-read';

  /* adminWrite(表, 動作, 資料, 單筆條件, 多筆條件)
       資料      物件 = 一筆;陣列 = 一批(upsert 用)
       單筆條件  delete / update 用
       多筆條件  陣列,delete 一次刪多筆用(聯名子表) */
  async function adminWrite(table, op, row, matchValue, matchValues) {
    const token = (window.LohasAuth && window.LohasAuth.getToken)
      ? window.LohasAuth.getToken() : '';
    const payload = { token: token, table: table, op: op };
    if (Array.isArray(row)) payload.rows = row;
    else if (row) payload.row = row;
    if (matchValue !== undefined && matchValue !== null) payload.match_value = matchValue;
    if (Array.isArray(matchValues)) payload.match_values = matchValues;

    const r = await fetch(ADMIN_WRITE_FN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = await r.json().catch(function () { return {}; });
    /* ⚠ 看 j.code,不要只看 r.ok —— 這些函式失敗時 HTTP 也可能是 200,
       只看 r.ok 會把「權限不足」當成成功。 */
    if (String(j.code) !== '200') {
      const e = new Error(j.message || ('操作失敗(HTTP ' + r.status + ')'));
      e.code = String(j.code);
      throw e;
    }
    return j.data || {};
  }

  /* adminRead(表, 條件, 選項) —— 讀取的入口,與 adminWrite 對稱。
     ⚠ 個資的讀取不能靠前端 .eq() 限制:那只是「前端自己挑」,
       anon key 是公開的,把條件拿掉就整張表都拿得到。
       所以要讀 cs_messages 這類表一律走這一支。 */
  async function adminRead(table, where, opt) {
    const o = opt || {};
    const token = (window.LohasAuth && window.LohasAuth.getToken)
      ? window.LohasAuth.getToken() : '';
    const payload = { token: token, table: table, where: where || [] };
    if (o.order_by) payload.order_by = o.order_by;
    if (o.ascending !== undefined) payload.ascending = o.ascending;
    if (o.orders) payload.orders = o.orders;   // 多欄排序 [{ col, ascending, nulls_first }]
    if (o.cols) payload.cols = o.cols;         // 只讀部分欄位(必須在白名單內)
    if (o.limit) payload.limit = o.limit;
    if (o.head) payload.head = true;

    const r = await fetch(ADMIN_READ_FN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = await r.json().catch(function () { return {}; });
    if (String(j.code) !== '200') {
      const e = new Error(j.message || ('查詢失敗(HTTP ' + r.status + ')'));
      e.code = String(j.code);
      throw e;
    }
    return j.data || { rows: [], count: null };
  }
  window.LohasAdminRead = adminRead;

  /* 回傳 supabase-js 那種 { data, error } 的形狀,讓原本寫成
     `const { data, error } = await client.from(表).select(...)` 的地方換過來時
     後面的程式不用改。最新消息與聯名(2026-10-12)在用 ——
     那兩張表的 anon 讀取只剩前台條件(已發布/上架中),後台讀草稿要走這裡。 */
  window.LohasAdminReadRows = async function (table, where, opt) {
    try {
      const d = await adminRead(table, where, Object.assign({ limit: 1000 }, opt || {}));
      return { data: d.rows || [], error: null };
    } catch (e) { return { data: null, error: e }; }
  };
  window.LohasAdminReadOne = async function (table, col, value) {
    const r = await window.LohasAdminReadRows(table, [{ col: col, op: 'eq', value: value }], { limit: 1 });
    return { data: r.data ? (r.data[0] || null) : null, error: r.error };
  };

  /* 開給同一頁的其他後台模組用(admin-portal-footer / -pegavision)。
     它們是各自獨立的 IIFE,但都在這一支之後載入。
     ⚠ 不要在那些檔案裡各寫一份 —— 三份呼叫器遲早會分岔,
       而分岔的樣子是「某一頁的後台寫入沒有驗管理員」。 */
  window.LohasAdminWrite = adminWrite;

  function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 從 File / Blob 拿副檔名 (Cropper.js 回傳的 Blob 沒有 name 屬性)
  function getExt(fileOrBlob) {
    if (!fileOrBlob) return 'jpg';
    if (fileOrBlob.name) {
      const e = fileOrBlob.name.split('.').pop()?.toLowerCase();
      if (e) return e;
    }
    // 從 mime type 取
    const mime = fileOrBlob.type || '';
    if (mime.includes('png')) return 'png';
    if (mime.includes('webp')) return 'webp';
    if (mime.includes('gif')) return 'gif';
    return 'jpg';
  }


  /* =============================================================
     1. Admin 身份檢查
     ============================================================= */

  async function verifyAdmin() {
    const member = Auth.getStoredMember();

    if (!member || !member.erpid) {
      // 沒登入 → 導 login
      Auth.requireLogin('admin-portal.html');
      return false;
    }

    // 強制把 erpid 轉成字串
    // (ERP API 可能回 number, 但 Supabase 的 member_id 欄位是 TEXT 型別)
    member.erpid = String(member.erpid);

    State.member = member;

    // 查 Supabase admins table
    const sb = getSb();
    if (!sb) {
      await LohasUI.alert('Supabase 設定錯誤,無法驗證 admin 身份');
      return false;
    }

    try {
      const { data, error } = await sb
        .from('admins')
        .select('member_id, display_name, role, status')
        .eq('member_id', member.erpid)
        .eq('status', 'active')
        .maybeSingle();

      if (error) {
        console.error('[admin 身份查詢失敗]', error);
        await LohasUI.alert('admin 身份驗證失敗');
        return false;
      }

      if (!data) {
        // 不是 admin → 導回會員平台
        await LohasUI.alert('您沒有後台管理權限,即將返回會員中心');
        window.location.href = 'member-portal.html';
        return false;
      }

      State.isAdmin = true;
      State.adminInfo = data;
      return true;

    } catch (err) {
      console.error('[verifyAdmin 例外]', err);
      await LohasUI.alert('身份驗證過程出錯');
      return false;
    }
  }

  function applyAdminUI() {
    const m = State.member;
    const ai = State.adminInfo;

    // sidebar admin user 區
    const adminAvatar = root.querySelector('.admin-avatar');
    const adminName = root.querySelector('.admin-name');
    const adminRole = root.querySelector('.admin-role');

    if (adminAvatar && m.name) {
      adminAvatar.textContent = m.name.slice(0, 1);
    }
    if (adminName) adminName.textContent = ai.display_name || m.name || '管理員';
    if (adminRole) adminRole.textContent = ai.role === 'super_admin' ? '超級管理員' : '管理員';
  }


  /* =============================================================
     2. Nav 切換 + Breadcrumb
     ============================================================= */

  const pageTitles = {
    'dashboard': '首頁',
    'review-designs': '刻圖審核',
    'review-uploads': '上傳審核',
    'cs-inbox': '客服收件匣',
    'bday-wall': '生日分享牆',
    'cm-banner': '首頁與分頁 Banner',
    'cm-news': '最新消息',
    'admin-upload': '樂活官方上傳',
    'manage-designs': '刻圖管理',
    'manage-shares': '分享牆管理',
    'cm-footer': '頁尾管理',
    'cm-categories': '分類管理',
    'cloth': '客製眼鏡布加工管理',
    'gift-work': '禮物中心加工管理',
    'users': '會員列表',
    'creators': '創作者管理',
    'ip': '授權聯名管理'
  };

  function goTo(page, opts) {
    opts = opts || {};

    // 「新增創作者個人頁」改成: 跳到 creators 頁 + 打開 Modal
    if (page === 'admin-grant-creator') {
      goTo('creators');  // 點亮創作者管理 + 顯示列表
      setTimeout(() => openCreatorModal(null), 100);  // 開新增 Modal
      return;
    }

    root.querySelectorAll('.nav-link').forEach(x => x.classList.remove('on'));
    const navLink = root.querySelector(`.nav-link[data-page="${page}"]`);
    if (navLink) navLink.classList.add('on');

    root.querySelectorAll('.content-page').forEach(p => {
      p.classList.toggle('on', p.dataset.page === page);
    });

    // 同步手機版 drawer active
    syncDrawerActive(page);

    Utils.setText('#breadcrumbCurrent', pageTitles[page] || '');

    // 進入頁面時觸發載入
    if (page === 'dashboard') { loadDashboard(); refreshReviewCounts(); }
    if (page === 'users') loadUsers();
    if (page === 'review-designs') { loadDesignReview(); refreshReviewCounts(); }
    if (page === 'review-uploads') { loadReviewUploads(); refreshReviewCounts(); }
    if (page === 'cs-inbox') loadCsInbox();
    if (page === 'bday-wall') loadBdayWall();
    if (page === 'cm-news') loadNews();
    if (page === 'cm-banner') loadBannerModule();
    if (page === 'admin-upload') { initAdminUpload(); }
    if (page === 'creators') loadCreatorsList();
    if (page === 'manage-designs') loadManageDesigns();
    if (page === 'manage-shares') loadManageShares();

    root.querySelector('.main').scrollTop = 0;
  }

  function bindNav() {
    root.querySelectorAll('.nav-link[data-page]').forEach(n => {
      n.addEventListener('click', () => goTo(n.dataset.page));
    });
    root.querySelectorAll('[data-jump]').forEach(a => {
      a.addEventListener('click', () => goTo(a.dataset.jump));
    });
    // 麵包屑「樂活管理後台」點擊跳首頁
    document.getElementById('csInboxReload')?.addEventListener('click', loadCsInbox);
    document.getElementById('bwReload')?.addEventListener('click', loadBdayWall);
    document.getElementById('adBcHome')?.addEventListener('click', e => {
      e.preventDefault();
      goTo('dashboard');
    });
  }


  /* =============================================================
     3. 儀表板 KPI (從 Supabase 統計)
     ============================================================= */

  async function loadDashboard() {
    const sb = getSb();
    if (!sb) return;

    // 待審核項目 (engraving_designs + gallery_posts 拆 photo/story)
    try {
      const [designs, photos, stories] = await Promise.all([
        sb.from('engraving_designs').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
        sb.from('gallery_posts').select('id', { count: 'exact', head: true }).eq('status', 'pending').eq('type', 'photo'),
        sb.from('gallery_posts').select('id', { count: 'exact', head: true }).eq('status', 'pending').eq('type', 'story')
      ]);

      const dCount = designs.count || 0;
      const pCount = photos.count || 0;
      const sCount = stories.count || 0;
      const total = dCount + pCount + sCount;

      // 套到 KPI (用 ID 選擇器更穩)
      Utils.setText('#kpiReviewTotal', total);
      Utils.setText('#kpiReviewBreakdown', `${dCount} 設計 · ${pCount} 照片 · ${sCount} 故事`);

      // 側邊欄 badge 也更新
      updateBadge('review-designs', dCount);
      updateBadge('review-uploads', pCount + sCount);

    } catch (err) {
      console.error('[儀表板 KPI 載入失敗]', err);
    }

    // 本月新刻圖上架 (vs 上月)
    try {
      const { thisMonth, lastMonth, lastMonthEnd } = monthRanges();

      const [thisM, lastM] = await Promise.all([
        sb.from('engraving_designs').select('type').eq('status', 'approved').gte('listed_at', thisMonth.toISOString()),
        sb.from('engraving_designs').select('id', { count: 'exact', head: true }).eq('status', 'approved').gte('listed_at', lastMonth.toISOString()).lt('listed_at', lastMonthEnd.toISOString())
      ]);

      // ⚠ 一定要看 .error。理由見底下「本月雷刻預約」那一段。
      if (thisM.error || lastM.error) {
        throw new Error((thisM.error || lastM.error).message);
      }

      const arr = thisM.data || [];
      const creatorCount = arr.filter(d => d.type === 'creator').length;
      const collabCount = arr.filter(d => d.type === 'collab').length;
      const storeCount = arr.filter(d => d.type === 'store').length;
      const memberCount = arr.filter(d => d.type === 'member' || !d.type).length;
      const totalDesigns = arr.length;
      const lastCount = lastM.count || 0;

      Utils.setText('#kpiNewDesigns', totalDesigns);
      Utils.setText('#kpiNewDesignsBreakdown', formatTrend(totalDesigns, lastCount, `Creator ${creatorCount} · Collab ${collabCount} · 門市 ${storeCount} · 官網 ${memberCount}`));
    } catch (err) {
      console.error('[本月新刻圖統計失敗]', err && err.message);
      Utils.setText('#kpiNewDesigns', '—');
      Utils.setText('#kpiNewDesignsBreakdown', '統計暫時取不到');
    }

    // 本月上傳照片 (gallery_posts created_at 在本月)
    try {
      const { thisMonth, lastMonth, lastMonthEnd } = monthRanges();

      const [thisM, lastM] = await Promise.all([
        sb.from('gallery_posts').select('id', { count: 'exact', head: true }).gte('created_at', thisMonth.toISOString()),
        sb.from('gallery_posts').select('id', { count: 'exact', head: true }).gte('created_at', lastMonth.toISOString()).lt('created_at', lastMonthEnd.toISOString())
      ]);

      // ⚠ 一定要看 .error。理由見底下「本月雷刻預約」那一段。
      if (thisM.error || lastM.error) {
        throw new Error((thisM.error || lastM.error).message);
      }

      const thisCount = thisM.count || 0;
      const lastCount = lastM.count || 0;

      Utils.setText('#kpiNewPhotos', thisCount);
      Utils.setText('#kpiNewPhotosTrend', formatTrend(thisCount, lastCount));
    } catch (err) {
      console.error('[本月上傳照片統計失敗]', err && err.message);
      Utils.setText('#kpiNewPhotos', '—');
      Utils.setText('#kpiNewPhotosTrend', '統計暫時取不到');
    }

    /* 本月雷刻預約。
       ⚠ 日期欄位是 ordered_at,不是 created_at。
       -----------------------------------------------------------------
       2026-09-03 之前這裡寫 created_at,而 engraving_orders 根本沒有那個欄位:
         column engraving_orders.created_at does not exist (42703)

       而且它【不會壞給你看】—— supabase-js 把錯誤放在 .error 而不是丟例外,
       所以下面的 try/catch 接不到,count 是 null、`|| 0` 之後變成 0,
       這張卡就永遠顯示 0。真的有預約也一樣。
       (member-portal.js 的創作數據一直是用 ordered_at,兩支對同一張表
        用了不同的欄位名,而錯的那一支不出聲。)

       所以除了改欄位名,也一定要看 .error。 */
    try {
      const { thisMonth, lastMonth, lastMonthEnd } = monthRanges();

      const [thisM, lastM] = await Promise.all([
        sb.from('engraving_orders').select('id', { count: 'exact', head: true }).gte('ordered_at', thisMonth.toISOString()),
        sb.from('engraving_orders').select('id', { count: 'exact', head: true }).gte('ordered_at', lastMonth.toISOString()).lt('ordered_at', lastMonthEnd.toISOString())
      ]);

      if (thisM.error || lastM.error) {
        throw new Error((thisM.error || lastM.error).message);
      }

      const thisCount = thisM.count || 0;
      const lastCount = lastM.count || 0;

      Utils.setText('#kpiNewOrders', thisCount);
      Utils.setText('#kpiNewOrdersTrend', formatTrend(thisCount, lastCount));
    } catch (err) {
      console.error('[本月雷刻統計失敗]', err && err.message);
      /* 查不到就明講,不要顯示 0 —— 0 是一個【看起來正常的數字】,
         沒有人會去懷疑它。 */
      Utils.setText('#kpiNewOrders', '—');
      Utils.setText('#kpiNewOrdersTrend', '統計暫時取不到');
    }

    // 載入 Dashboard 待審核小列表 (最早送審的前 4 筆)
    loadDashboardReviewList();

    // 載入最近活動 (#2)
    loadDashboardActivity();
  }

  // 本月 / 上月 / 上月底 時間區間
  function monthRanges() {
    const now = new Date();
    const thisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthEnd = thisMonth; // 本月開頭 = 上月結束
    return { thisMonth, lastMonth, lastMonthEnd };
  }

  // 格式化趨勢字串: 與上月比較
  function formatTrend(thisN, lastN, suffix) {
    let trend;
    if (lastN === 0 && thisN === 0) {
      trend = '— 與上月持平';
    } else if (lastN === 0) {
      trend = `↑ 上月 0 → 本月 ${thisN}`;
    } else if (thisN === 0) {
      trend = `↓ 上月 ${lastN} → 本月 0`;
    } else {
      const pct = Math.round(((thisN - lastN) / lastN) * 100);
      const sign = pct >= 0 ? '↑' : '↓';
      trend = `${sign} 比上月 ${pct >= 0 ? '+' : ''}${pct}%`;
    }
    return suffix ? `${trend} · ${suffix}` : trend;
  }

  function updateBadge(page, count) {
    const link = root.querySelector(`.nav-link[data-page="${page}"]`);
    if (!link) return;
    const badge = link.querySelector('.badge');
    if (!badge) return;
    if (count > 0) {
      badge.textContent = count;
      badge.style.display = '';
    } else {
      badge.style.display = 'none';
    }
    // 同步手機版 drawer
    syncDrawerBadge(page, count);
  }

  // 精準刷新所有審核相關計數 (sidebar badges + page-sub + review-tabs)
  async function refreshReviewCounts() {
    const sb = getSb();
    if (!sb) return;

    try {
      const [designs, photos, stories] = await Promise.all([
        sb.from('engraving_designs').select('id, type', { count: 'exact' }).eq('status', 'pending'),
        sb.from('gallery_posts').select('id', { count: 'exact', head: true }).eq('status', 'pending').eq('type', 'photo'),
        sb.from('gallery_posts').select('id', { count: 'exact', head: true }).eq('status', 'pending').eq('type', 'story')
      ]);

      const dCount = designs.count || 0;
      const pCount = photos.count || 0;
      const sCount = stories.count || 0;

      // sidebar 兩個 badge (上傳合併)
      updateBadge('review-designs', dCount);
      updateBadge('review-uploads', pCount + sCount);

      // 客服未讀 (會員發的未讀)
      try {
        const cs = await adminRead('cs_messages', [
          { col: 'sender', op: 'eq', value: 'member' },
          { col: 'is_read', op: 'eq', value: false },
        ], { head: true });
        setCsInboxBadge(cs.count || 0);
      } catch (e) { /* 靜默 */ }

      // page-sub 文字
      const designsSub = root.querySelector('#reviewDesignsSub');
      if (designsSub) designsSub.textContent = `${dCount} 件待審核 · 通過後自動上架創作者市集`;

      const uploadsSub = root.querySelector('#reviewUploadsSub');
      if (uploadsSub) uploadsSub.textContent = `${pCount + sCount} 件待審核 · 通過後將出現在靈感牆`;

      // 刻圖審核 review-tabs (按 type 分類)
      const designsByType = (designs.data || []).reduce((acc, d) => {
        const t = d.type || 'member';
        acc[t] = (acc[t] || 0) + 1;
        return acc;
      }, {});

      const tabsEl = root.querySelector('#designReviewTabs');
      if (tabsEl) {
        const allCount = dCount;
        const creatorCount = designsByType.creator || 0;
        const collabCount = designsByType.collab || 0;
        const memberCount = designsByType.member || 0;

        const setCount = (filter, n) => {
          const tab = tabsEl.querySelector(`.rtab[data-filter="${filter}"] .count`);
          if (tab) tab.textContent = n;
        };
        setCount('all', allCount);
        setCount('creator', creatorCount);
        setCount('collab', collabCount);
        setCount('member', memberCount);
      }

    } catch (err) {
      console.error('[計數刷新失敗]', err);
    }
  }

  async function loadDashboardReviewList() {
    const sb = getSb();
    if (!sb) return;

    const list = root.querySelector('.content-page[data-page="dashboard"] .review-list');
    if (!list) return;

    try {
      const [designsRes, uploadsRes] = await Promise.all([
        sb.from('engraving_designs').select('id, name, creator_id, designer_name, type, created_at').eq('status', 'pending').order('created_at', { ascending: true }).limit(3),
        sb.from('gallery_posts').select('id, title, customer_name, member_id, type, created_at').eq('status', 'pending').order('created_at', { ascending: true }).limit(3)
      ]);

      const items = [];
      (designsRes.data || []).forEach(d => items.push({
        type: 'design', id: d.id, title: d.name,
        by: d.designer_name ? `${d.creator_id} · ${d.designer_name}` : d.creator_id,
        role: d.type, time: d.created_at
      }));
      (uploadsRes.data || []).forEach(p => items.push({
        type: p.type === 'story' ? 'story' : 'photo',
        id: p.id,
        title: p.title || '未命名',
        by: p.customer_name || p.member_id,
        role: 'member',
        time: p.created_at
      }));

      // 按時間升序 (最舊的優先)
      items.sort((a, b) => new Date(a.time) - new Date(b.time));

      if (items.length === 0) {
        list.innerHTML = '<p style="text-align:center;padding:40px 0;color:var(--lohas-mute);font-size:12px">目前沒有待審核項目</p>';
        return;
      }

      const typeLabels = { design: '設 計', photo: '照 片', story: '故 事' };
      const grads = ['', 'g2', 'g3'];

      list.innerHTML = items.slice(0, 5).map((it, i) => {
        const grad = grads[i % grads.length];
        const rolePill = it.role === 'creator'
          ? '<span class="role-pill creator"><i class="fa-solid fa-star"></i>Creator</span>'
          : it.role === 'collab' || it.role === 'ip'
            ? '<span class="role-pill ip"><i class="fa-solid fa-crown"></i>Collab</span>'
            : '<span class="role-pill member">Member</span>';

        return `
          <div class="review-item" data-type="${it.type}" data-id="${it.id}">
            <div class="review-thumb ${grad}">${typeLabels[it.type]}</div>
            <div class="review-body">
              <div class="review-title">${escapeHtml(it.title)} ${rolePill}</div>
              <div class="review-meta">by <b>${escapeHtml(it.by)}</b> · ${formatTime(it.time)}</div>
            </div>
            <div class="review-actions">
              <button class="approve" data-act="approve"><i class="fa-solid fa-check"></i></button>
              <button class="reject" data-act="reject"><i class="fa-solid fa-xmark"></i></button>
            </div>
          </div>`;
      }).join('');

      // 綁定按鈕
      list.querySelectorAll('.review-item').forEach(item => {
        const type = item.dataset.type;
        const id = item.dataset.id;
        item.querySelector('[data-act="approve"]').addEventListener('click', e => {
          e.stopPropagation();
          quickApprove(type, id);
        });
        item.querySelector('[data-act="reject"]').addEventListener('click', e => {
          e.stopPropagation();
          openRejectModal(type, id);
        });
      });

    } catch (err) {
      console.error('[Dashboard 待審核列表載入失敗]', err);
    }
  }

  /**
   * #2 最近活動 - 混合 上傳 / 通過 / 升級 / 駁回 等真實事件
   * 從 engraving_designs / gallery_posts / creator_info 拼接
   */
  async function loadDashboardActivity() {
    const sb = getSb();
    if (!sb) return;
    const list = document.getElementById('activityList');
    if (!list) return;

    try {
      const [designs, gallery, creators] = await Promise.all([
        sb.from('engraving_designs')
          .select('id, name, creator_id, status, created_at')
          .order('created_at', { ascending: false })
          .limit(10),
        sb.from('gallery_posts')
          .select('id, title, customer_name, type, status, created_at')
          .order('created_at', { ascending: false })
          .limit(10),
        sb.from('creator_info')
          .select('member_id, display_name, status, created_at')
          .order('created_at', { ascending: false })
          .limit(5)
      ]);

      const events = [];

      // 刻圖事件
      (designs.data || []).forEach(d => {
        let type, text;
        if (d.status === 'pending') {
          type = 'upload';
          text = `<b>${maskName(d.name || '匿名')}</b> 上傳了刻圖設計`;
        } else if (d.status === 'approved') {
          type = 'approve';
          text = `<b>${maskName(d.name || '設計')}</b> 通過刻圖審核`;
        } else if (d.status === 'rejected') {
          type = 'reject';
          text = `<b>${maskName(d.name || '設計')}</b> 刻圖被駁回`;
        } else {
          return;
        }
        events.push({ type, time: d.created_at, text });
      });

      // 上傳事件
      (gallery.data || []).forEach(g => {
        const typeLabel = g.type === 'story' ? '故事' : '照片';
        let type, text;
        if (g.status === 'pending') {
          type = 'upload';
          text = `<b>${maskName(g.customer_name || '會員')}</b> 上傳了${typeLabel}`;
        } else if (g.status === 'approved') {
          type = 'approve';
          text = `<b>${maskName(g.customer_name || '會員')}</b> 的${typeLabel}通過審核`;
        } else if (g.status === 'rejected') {
          type = 'reject';
          text = `<b>${maskName(g.customer_name || '會員')}</b> 的${typeLabel}被駁回`;
        } else {
          return;
        }
        events.push({ type, time: g.created_at, text });
      });

      // 創作者事件
      (creators.data || []).forEach(c => {
        if (c.status === 'active' && c.created_at) {
          events.push({
            type: 'upgrade',
            time: c.created_at,
            text: `<b>${maskName(c.display_name || '會員')}</b> 升級為 Creator`
          });
        }
      });

      events.sort((a, b) => new Date(b.time) - new Date(a.time));
      const top = events.slice(0, 5);

      if (top.length === 0) {
        list.innerHTML = '<p class="empty-text" style="text-align:center;padding:40px 0;color:var(--lohas-mute);font-size:12px">尚無活動紀錄</p>';
        return;
      }

      const iconMap = {
        upload: '<i class="fa-solid fa-upload"></i>',
        approve: '<i class="fa-solid fa-check"></i>',
        reject: '<i class="fa-solid fa-xmark"></i>',
        upgrade: '<i class="fa-solid fa-star"></i>'
      };

      list.innerHTML = top.map(e => `
        <div class="activity-item">
          <div class="activity-icon ${e.type === 'upgrade' ? 'upload' : e.type}">${iconMap[e.type] || iconMap.upload}</div>
          <div class="activity-body">
            <div class="activity-text">${e.text}</div>
            <div class="activity-time">${formatTime(e.time)}</div>
          </div>
        </div>`).join('');

    } catch (err) {
      console.error('[最近活動載入失敗]', err);
      list.innerHTML = `<p class="empty-text" style="text-align:center;padding:40px 0;color:var(--lohas-mute);font-size:12px">載入失敗: ${err.message || ''}</p>`;
    }
  }

  function formatTime(timestamp) {
    if (!timestamp) return '';
    const d = new Date(timestamp);
    const diffH = (Date.now() - d) / 3600000;
    if (diffH < 1) return Math.max(1, Math.floor((Date.now() - d) / 60000)) + ' 分鐘前';
    if (diffH < 24) return Math.floor(diffH) + ' 小時前';
    const diffD = diffH / 24;
    if (diffD < 2) return '昨天';
    if (diffD < 7) return Math.floor(diffD) + ' 天前';
    return d.toISOString().slice(0, 10).replace(/-/g, '.');
  }


  /* =============================================================
     4. 會員列表
     ============================================================= */

  async function loadUsers() {
    const tbody = document.getElementById('usersTbody');
    if (!tbody) return;

    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:40px;color:var(--lohas-mute)">載入中...</td></tr>';

    try {
      const sb = getSb();

      // 1. 從 Supabase 多個表撈所有有資料的會員 ID
      const [creatorsRes, statusRes, adminsRes, postsRes] = await Promise.all([
        sb.from('creator_info').select('member_id, display_name, avatar_url, social_links, status'),
        sb.from('member_status').select('member_id, status'),
        sb.from('admins').select('member_id'),
        sb.from('gallery_posts').select('member_id')
      ]);

      State.creatorIds = new Set(
        (creatorsRes.data || []).filter(c => c.status === 'active').map(c => c.member_id)
      );
      State.suspendedIds = new Set(
        (statusRes.data || []).filter(s => s.status === 'suspended').map(s => s.member_id)
      );
      State.adminIds = new Set(
        (adminsRes.data || []).map(a => a.member_id)
      );

      // 統計每個會員的照片數
      const photoCount = {};
      (postsRes.data || []).forEach(p => {
        if (p.member_id) {
          photoCount[p.member_id] = (photoCount[p.member_id] || 0) + 1;
        }
      });

      // 蒐集所有 member_id (creator + status + admin + 上傳者)
      const allIds = new Set();
      (creatorsRes.data || []).forEach(c => c.member_id && allIds.add(c.member_id));
      (statusRes.data || []).forEach(s => s.member_id && allIds.add(s.member_id));
      (adminsRes.data || []).forEach(a => a.member_id && allIds.add(a.member_id));
      (postsRes.data || []).forEach(p => p.member_id && p.member_id !== 'OFFICIAL' && allIds.add(p.member_id));

      // 創作者 display_name 對應
      const creatorMap = {};
      (creatorsRes.data || []).forEach(c => {
        creatorMap[c.member_id] = c;
      });

      // 2. 整合 (對每個 id 從 creator_info 拿名字, 沒有的話顯示 ID)
      const merged = [...allIds].map(erpid => {
        const isAdmin = State.adminIds.has(erpid);
        const isCreator = State.creatorIds.has(erpid);
        const isSuspended = State.suspendedIds.has(erpid);
        const isVirt = erpid.startsWith('virt-');

        let role = 'member';
        if (isAdmin) role = 'admin';
        else if (isCreator) role = 'creator';
        if (isVirt) role = 'admin';  // 官方建立的創作者 = admin

        const photos = photoCount[erpid] || 0;
        const creatorInfo = creatorMap[erpid];
        const name = creatorInfo?.display_name || erpid;

        return {
          erpid,
          name,
          email: creatorInfo?.social_links?.email || '',
          mobile: '',
          avatar: name.slice(0, 1).toUpperCase(),
          avatar_url: creatorInfo?.avatar_url || '',
          role,
          status: isSuspended ? 'suspended' : 'active',
          uploads: photos > 0 ? `${photos} 張照片` : '—'
        };
      });

      State.users = merged;

      // 更新 KPI
      const total = merged.length;
      const creators = State.creatorIds.size;
      const official = merged.filter(u => u.erpid.startsWith('virt-')).length;
      const suspended = State.suspendedIds.size;

      const setKpi = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
      };
      setKpi('usersKpiTotal', total);
      setKpi('usersKpiTotalSub', `Member + Creator + Admin`);
      setKpi('usersKpiCreator', creators);
      setKpi('usersKpiCreatorSub', `含官方 ${official} 位`);
      setKpi('usersKpiOfficial', official);
      setKpi('usersKpiOfficialSub', `virt- 帳號`);
      setKpi('usersKpiSuspended', suspended);
      setKpi('usersKpiSuspendedSub', suspended === 0 ? '無' : '已停權');

      applyFilters();

    } catch (err) {
      console.error('[載入會員列表失敗]', err);
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:40px;color:var(--status-rejected)">載入失敗: ${escapeHtml(err.message)}</td></tr>`;
    }
  }

  function rolePillHtml(role) {
    const map = {
      member: '<span class="row-role-pill member">Member</span>',
      creator: '<span class="row-role-pill creator"><i class="fa-solid fa-star"></i>Creator</span>',
      ip: '<span class="row-role-pill ip"><i class="fa-solid fa-crown"></i>Collab</span>',
      admin: '<span class="row-role-pill admin"><i class="fa-solid fa-shield-halved"></i>Admin</span>'
    };
    return map[role] || map.member;
  }

  function statusPillHtml(status) {
    if (status === 'suspended') {
      return '<span class="row-status suspended"><i class="fa-solid fa-ban"></i>已停權</span>';
    }
    return '<span class="row-status active"><i class="fa-solid fa-circle"></i>正常</span>';
  }

  function actionsHtml(user) {
    if (user.status === 'suspended') {
      return `
        <button data-act="view" data-erpid="${escapeHtml(user.erpid)}"><i class="fa-regular fa-eye"></i>查看</button>
        <button data-act="restore" data-erpid="${escapeHtml(user.erpid)}"><i class="fa-solid fa-rotate-left"></i>恢復</button>`;
    }
    if (user.role === 'member') {
      return `
        <button data-act="view" data-erpid="${escapeHtml(user.erpid)}"><i class="fa-regular fa-eye"></i>查看</button>
        <button class="promote" data-act="promote" data-erpid="${escapeHtml(user.erpid)}" data-name="${escapeHtml(user.name)}"><i class="fa-solid fa-star"></i>升級為 Creator</button>`;
    }
    return `
      <button data-act="view" data-erpid="${escapeHtml(user.erpid)}"><i class="fa-regular fa-eye"></i>查看</button>
      <button data-act="suspend" data-erpid="${escapeHtml(user.erpid)}" data-name="${escapeHtml(user.name)}"><i class="fa-regular fa-circle-pause"></i>停權</button>`;
  }

  // 分頁狀態
  const PAGE_SIZE = 5;
  let UsersDisplayCount = PAGE_SIZE;
  let UsersFiltered = [];

  function renderUsers(users) {
    const tbody = document.getElementById('usersTbody');
    if (!tbody) return;

    UsersFiltered = users || [];

    if (UsersFiltered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:40px;color:var(--lohas-mute)">查無會員</td></tr>';
      updateUsersKPI();
      return;
    }

    // 切片: 只顯示前 N 位 (PAGE_SIZE 倍數)
    const visible = UsersFiltered.slice(0, UsersDisplayCount);

    tbody.innerHTML = visible.map(u => {
      const meta = [];
      if (u.erpid) meta.push(u.erpid);
      if (u.email) meta.push(u.email);
      if (u.mobile) meta.push(u.mobile);
      const metaText = meta.join(' · ');

      return `
        <tr>
          <td>
            <div class="user-cell">
              <div class="user-avatar ${u.role}">${escapeHtml(u.avatar)}</div>
              <div>
                <div class="user-info-name">${escapeHtml(u.name)}</div>
                <div class="user-info-id">${escapeHtml(metaText)}</div>
              </div>
            </div>
          </td>
          <td>${rolePillHtml(u.role)}</td>
          <td>${statusPillHtml(u.status)}</td>
          <td>${escapeHtml(u.uploads)}</td>
          <td><div class="row-actions">${actionsHtml(u)}</div></td>
        </tr>`;
    }).join('');

    // 加「顯示更多」row
    const remaining = UsersFiltered.length - UsersDisplayCount;
    if (remaining > 0) {
      tbody.innerHTML += `
        <tr class="users-load-more-row">
          <td colspan="5" style="text-align:center;padding:18px;background:var(--lohas-soft)">
            <button class="btn-load-more" id="usersLoadMoreBtn" type="button">
              <i class="fa-solid fa-chevron-down"></i>
              <span>顯示更多 (還有 ${remaining} 位)</span>
            </button>
          </td>
        </tr>`;
      document.getElementById('usersLoadMoreBtn')?.addEventListener('click', () => {
        UsersDisplayCount += PAGE_SIZE;
        renderUsers(UsersFiltered);
      });
    } else if (UsersFiltered.length > PAGE_SIZE) {
      // 已全部顯示, 顯示「收合」按鈕
      tbody.innerHTML += `
        <tr class="users-load-more-row">
          <td colspan="5" style="text-align:center;padding:18px;background:var(--lohas-soft)">
            <button class="btn-load-more" id="usersCollapseBtn" type="button">
              <i class="fa-solid fa-chevron-up"></i>
              <span>收合到前 ${PAGE_SIZE} 位</span>
            </button>
          </td>
        </tr>`;
      document.getElementById('usersCollapseBtn')?.addEventListener('click', () => {
        UsersDisplayCount = PAGE_SIZE;
        renderUsers(UsersFiltered);
        // 滾回會員列表頂部
        document.querySelector('.content-page[data-page="users"]')?.scrollIntoView({ behavior: 'smooth' });
      });
    }

    tbody.querySelectorAll('button[data-act]').forEach(btn => {
      btn.addEventListener('click', () => {
        handleUserAction(btn.dataset.act, btn.dataset.erpid, btn.dataset.name);
      });
    });

    // 更新 KPI
    updateUsersKPI();
  }

  function updateUsersKPI() {
    const cards = root.querySelectorAll('.content-page[data-page="users"] .kpi-card .kpi-value');
    if (cards.length < 4) return;

    cards[0].textContent = State.users.length.toLocaleString(); // 總會員
    cards[1].textContent = State.creatorIds.size; // Creator 總數

    const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0,0,0,0);
    // 本月升級的數字目前無法精準算 (需要看 creators.created_at), 顯示總數
    // TODO: 之後用 creators.created_at >= monthStart 算

    cards[3].textContent = State.suspendedIds.size; // 停權數
  }

  function applyFilters() {
    const q = (document.getElementById('userSearchInput')?.value || '').toLowerCase().trim();
    const roleFilter = document.getElementById('filterRole')?.value || '';
    const statusFilter = document.getElementById('filterStatus')?.value || '';

    let filtered = State.users;

    if (q) {
      filtered = filtered.filter(u =>
        (u.name || '').toLowerCase().includes(q) ||
        (u.erpid || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.mobile || '').toLowerCase().includes(q)
      );
    }
    if (roleFilter) filtered = filtered.filter(u => u.role === roleFilter);
    if (statusFilter) filtered = filtered.filter(u => u.status === statusFilter);

    // filter 變動時重置分頁回前 5 位
    UsersDisplayCount = PAGE_SIZE;
    renderUsers(filtered);
  }

  function bindUserFilters() {
    document.getElementById('userSearchInput')?.addEventListener('input', applyFilters);
    document.getElementById('filterRole')?.addEventListener('change', applyFilters);
    document.getElementById('filterStatus')?.addEventListener('change', applyFilters);
  }


  /* =============================================================
     5. 會員操作 (升級 / 停權 / 恢復)
     ============================================================= */

  async function handleUserAction(action, erpid, name) {
    if (action === 'promote') {
      await promoteToCreator(erpid, name);
    } else if (action === 'suspend') {
      await suspendUser(erpid, name);
    } else if (action === 'restore') {
      await restoreUser(erpid);
    } else if (action === 'view') {
      openUserViewModal(erpid);
    }
  }

  // ===== 查看會員 Modal =====
  async function openUserViewModal(erpid){
    const modal = document.getElementById('userViewModal');
    if(!modal) return;

    // 重置
    document.getElementById('uvm_loading').style.display = 'block';
    document.getElementById('uvm_content').style.display = 'none';
    document.getElementById('uvm_error').style.display = 'none';
    document.getElementById('uvm_creatorLinkBlock').style.display = 'none';

    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';

    try {
      const sb = getSb();

      // 1. 從 Supabase 撈會員身份相關資料
      const [creatorRes, statusRes, adminRes, photoRes, designRes] = await Promise.all([
        sb.from('creator_info').select('member_id, display_name, status, avatar_url, social_links').eq('member_id', erpid).maybeSingle(),
        sb.from('member_status').select('status, reason, suspended_at').eq('member_id', erpid).maybeSingle(),
        sb.from('admins').select('member_id, status').eq('member_id', erpid).maybeSingle(),
        sb.from('gallery_posts').select('id', { count: 'exact', head: true }).eq('member_id', erpid),
        sb.from('engraving_designs').select('id', { count: 'exact', head: true }).eq('creator_id', erpid)
      ]);

      const creatorInfo = creatorRes.data;
      const memberStatus = statusRes.data;
      const adminInfo = adminRes.data;
      const photoCount = photoRes.count || 0;
      const designCount = designRes.count || 0;

      // 2. 從 ERP 撈中文名/手機/email (容錯,失敗就用 Supabase 資料)
      let erpName = '', erpMobile = '', erpEmail = '', erpBirthday = '';
      try {
        const d = await lookupMember({ erpid: erpid });
        erpName = d.name || '';
        erpMobile = d.mobile || '';
        erpEmail = d.email || '';
        erpBirthday = d.birthday || '';
      } catch(e){ console.warn('[ERP 查詢失敗,使用 Supabase 資料]', e); }

      // 3. 整理顯示名稱 (優先序: ERP > creator_info.display_name > ERP ID)
      const displayName = erpName || creatorInfo?.display_name || erpid;

      // 4. 若 ERP 查到名字、且跟現有 display_name 不同 (空/null/錯誤值如 erpid 都會觸發),就更新
      //    這樣下次會員列表就能顯示正確名字
      if(erpName && erpName !== creatorInfo?.display_name){
        try {
          await adminWrite('creator_info', 'upsert', {
            member_id: erpid,
            display_name: erpName,
            status: creatorInfo?.status || 'pending'  // 沒記錄就建 pending,不誤升 creator
          });
          console.log('[補名字]', erpid, '→', erpName, '(原:', creatorInfo?.display_name || '無', ')');
        } catch(e){ console.warn('[補名字失敗]', e); }
      }

      // 填入資料
      document.getElementById('uvm_name').textContent = displayName;
      document.getElementById('uvm_erpid').textContent = erpid;
      document.getElementById('uvm_mobile').textContent = erpMobile || '—';
      document.getElementById('uvm_email').textContent = erpEmail || creatorInfo?.social_links?.email || '—';
      document.getElementById('uvm_birthday').textContent = erpBirthday || '—';

      // 身份
      const isAdmin = !!(adminInfo && adminInfo.status === 'active');
      const isCreator = !!(creatorInfo && creatorInfo.status === 'active');
      let roleHtml;
      if(isAdmin) roleHtml = '<span class="row-role-pill admin"><i class="fa-solid fa-shield-halved"></i>Admin</span>';
      else if(isCreator) roleHtml = '<span class="row-role-pill creator"><i class="fa-solid fa-star"></i>Creator</span>';
      else roleHtml = '<span class="row-role-pill member">Member</span>';
      document.getElementById('uvm_role').innerHTML = roleHtml;

      // 狀態
      const isSuspended = memberStatus && memberStatus.status === 'suspended';
      document.getElementById('uvm_status').innerHTML = isSuspended
        ? '<span class="row-status suspended"><i class="fa-solid fa-ban"></i>已停權</span>'
        : '<span class="row-status active"><i class="fa-solid fa-circle"></i>正常</span>';

      // 統計
      document.getElementById('uvm_photoCount').textContent = photoCount;
      document.getElementById('uvm_designCount').textContent = designCount;

      // 創作者頁連結 (只有 creator 才顯示)
      if(isCreator){
        const block = document.getElementById('uvm_creatorLinkBlock');
        const link = document.getElementById('uvm_creatorLink');
        link.href = `creator-public.html?id=${encodeURIComponent(erpid)}`;
        block.style.display = 'block';
      }

      document.getElementById('uvm_loading').style.display = 'none';
      document.getElementById('uvm_content').style.display = 'block';

    } catch(err) {
      console.error('[查看會員失敗]', err);
      document.getElementById('uvm_loading').style.display = 'none';
      const errEl = document.getElementById('uvm_error');
      errEl.textContent = '查詢失敗: ' + (err.message || err);
      errEl.style.display = 'block';
    }
  }

  function closeUserViewModal(){
    const modal = document.getElementById('userViewModal');
    if(modal) modal.style.display = 'none';
    document.body.style.overflow = '';
  }

  async function promoteToCreator(erpid, name) {
    // 若 name 等於 erpid (代表沒有真實姓名,只是 fallback),先去 ERP 撈
    let realName = name;
    if(name === erpid || !name){
      try {
        const d = await lookupMember({ erpid: erpid });
        if(d.name) realName = d.name;
      } catch(e){ console.warn('[ERP 查詢失敗,用 erpid 當名字]', e); }
    }

    if (!await LohasUI.confirm(`確定將「${realName}」升級為 Creator?\n\n升級後可以:\n· 上架刻圖設計\n· 享 $100/次 分潤\n· 編輯創作者個人頁`)) return;

    const sb = getSb();
    if (!sb) return await LohasUI.alert('Supabase 連線失敗');

    try {
      const { error } = await (async () => {
        try {
          await adminWrite('creator_info', 'upsert', {
            member_id: erpid, display_name: realName, status: 'active'
          });
          return {};
        } catch (e) { return { error: e }; }
      })();

      if (error) {
        console.error('[升級失敗]', error);
        await LohasUI.alert('升級失敗: ' + error.message);
        return;
      }

      LohasUI.toast(`「${realName}」已升級為 Creator`, 'ok');
      loadUsers(); // 重新載入

    } catch (err) {
      await LohasUI.alert('升級失敗: ' + err.message);
    }
  }

  // ===== 查詢會員 / 升級身份 Modal =====
  // 會員查詢改走 Edge Function:金鑰留在後端,前端只送 session token。
  // 該函式會再驗一次「呼叫者是不是 admins 表裡的人」,
  // 不能只靠這個頁面在前端擋 —— 前端擋得住 UI,擋不住直接打 API。
  const MEMBER_LOOKUP_FN =
    'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/member-lookup';

  // 回傳陣列(用姓名查可能多筆)。欄位已由後端統一為
  // { erpid, name, mobile, email, birthday }。
  async function lookupMembers(query) {
    const token = window.LohasAuth && window.LohasAuth.getToken
      ? window.LohasAuth.getToken() : '';
    if (!token) throw new Error('登入狀態已失效,請重新登入後再試');

    let res;
    try {
      res = await fetch(MEMBER_LOOKUP_FN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ token: token }, query)),
      });
    } catch (e) {
      throw new Error('無法連線到會員查詢服務,請稍後再試');
    }

    // 404 = 函式還沒部署。講清楚是設定問題,不要讓人以為是查無此會員
    if (res.status === 404) {
      throw new Error('會員查詢服務尚未部署(Edge Function: member-lookup),請聯繫技術窗口');
    }

    let json;
    try { json = await res.json(); }
    catch (e) { throw new Error('會員查詢服務回應異常(HTTP ' + res.status + ')'); }

    if (String(json.code) !== '200' || !json.data) {
      throw new Error(json.message || '查詢失敗');
    }
    return json.data.members || [];
  }

  // 手機與會員編號是唯一鍵,只會有一筆
  async function lookupMember(query) {
    const list = await lookupMembers(query);
    if (!list.length) throw new Error('查無此會員');
    return list[0];
  }

  // 查到的會員資料暫存
  let _foundMember = null;

  function openUserAddModal(){
    const modal = document.getElementById('userAddModal');
    if(!modal) return;
    document.getElementById('uam_mobile').value = '';
    const erpidInput = document.getElementById('uam_erpid');
    if(erpidInput) erpidInput.value = '';
    document.getElementById('uam_result').style.display = 'none';
    document.getElementById('uam_error').style.display = 'none';
    const saveB = document.getElementById('uam_saveBtn');
    saveB.disabled = true;
    saveB.style.opacity = '0.5';
    saveB.style.cursor = 'not-allowed';
    document.querySelector('input[name="uam_role"][value="member"]').checked = true;
    _foundMember = null;
    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
    setTimeout(() => document.getElementById('uam_mobile').focus(), 100);
  }

  function closeUserAddModal(){
    const modal = document.getElementById('userAddModal');
    if(modal) modal.style.display = 'none';
    document.body.style.overflow = '';
    _foundMember = null;
  }

  function showAddError(msg){
    const el = document.getElementById('uam_error');
    el.textContent = msg;
    el.style.display = 'block';
  }

  function clearAddError(){
    document.getElementById('uam_error').style.display = 'none';
  }

  // 查詢手機: 試打 /proxy/member/list 用 mobile 作 filter
  // (若不接受 mobile 參數,fallback 提示)
  async function searchByMobile(){
    clearAddError();
    const mobile = (document.getElementById('uam_mobile').value || '').trim().replace(/\D/g, '');  // 只保留數字
    if(!mobile) return showAddError('請輸入手機號碼');
    if(mobile.length < 9) return showAddError('手機號碼格式不正確 (至少 9 碼)');

    const searchBtn = document.getElementById('uam_searchBtn');
    searchBtn.disabled = true;
    const oldText = searchBtn.innerHTML;
    searchBtn.innerHTML = '查詢中...';

    try {
      // Edge Function 已經把上游回應收斂成 { erpid, name, mobile },
      // 不再需要在前端猜欄位名
      const m = await lookupMember({ mobile: mobile });
      _foundMember = { erpid: m.erpid, name: m.name, mobile: m.mobile || mobile };

      document.getElementById('uam_resultName').textContent = m.name || '(未知姓名)';
      document.getElementById('uam_resultMobile').textContent = m.mobile || mobile;
      document.getElementById('uam_resultErpid').textContent = m.erpid;
      document.getElementById('uam_result').style.display = 'block';
      const saveB = document.getElementById('uam_saveBtn');
      saveB.disabled = false;
      saveB.style.opacity = '1';
      saveB.style.cursor = 'pointer';

    } catch (err) {
      console.error('[手機查詢失敗]', err);
      showAddError(err.message || '查詢失敗,請稍後再試');
    } finally {
      searchBtn.disabled = false;
      searchBtn.innerHTML = oldText;
    }
  }

  // 查詢會員編號 (client_id): 打 /proxy/member/list 用 client_id
  async function searchByErpId(){
    clearAddError();
    const erpid = (document.getElementById('uam_erpid').value || '').trim();
    if(!erpid) return showAddError('請輸入會員編號');

    const searchBtn = document.getElementById('uam_searchErpBtn');
    searchBtn.disabled = true;
    const oldText = searchBtn.innerHTML;
    searchBtn.innerHTML = '查詢中...';

    try {
      const m = await lookupMember({ erpid: erpid });
      _foundMember = { erpid: m.erpid, name: m.name, mobile: m.mobile };

      document.getElementById('uam_resultName').textContent = m.name || '(未知姓名)';
      document.getElementById('uam_resultMobile').textContent = m.mobile || '—';
      document.getElementById('uam_resultErpid').textContent = m.erpid;
      document.getElementById('uam_result').style.display = 'block';
      const saveB = document.getElementById('uam_saveBtn');
      saveB.disabled = false;
      saveB.style.opacity = '1';
      saveB.style.cursor = 'pointer';

    } catch (err) {
      console.error('[會員編號查詢失敗]', err);
      showAddError(err.message || '查詢失敗,請稍後再試');
    } finally {
      searchBtn.disabled = false;
      searchBtn.innerHTML = oldText;
    }
  }

  async function searchByName(){
    clearAddError();
    const name = (document.getElementById('uam_name').value || '').trim();
    if(!name) return showAddError('請輸入會員名字');
    if(name.length < 2) return showAddError('名字至少 2 個字');

    const searchBtn = document.getElementById('uam_searchNameBtn');
    searchBtn.disabled = true;
    const oldText = searchBtn.innerHTML;
    searchBtn.innerHTML = '查詢中...';

    try {
      const list = await lookupMembers({ name: name });

      if(list.length === 0){
        showAddError('找不到符合的會員');
        return;
      }
      if(list.length > 1){
        showNameMatches(list);   // 同名同姓 → 列出選項讓使用者點選
        return;
      }
      fillFoundMember(list[0]);

    } catch (err) {
      console.error('[名字查詢失敗]', err);
      showAddError('查詢失敗,網路錯誤或 proxy 未開啟。錯誤:' + (err.message || err));
    } finally {
      searchBtn.disabled = false;
      searchBtn.innerHTML = oldText;
    }
  }

  // 把 ERP 回傳的會員資料填入結果區 (共用給 ERP/mobile/name 三種搜尋)
  function fillFoundMember(memberData){
    const foundErpid = memberData.client_id || memberData.erpid || memberData.erpId || '';
    const name       = memberData.name || memberData.erpname || memberData.erpName || '';
    const phone      = memberData.mobile || memberData.phone || '';

    _foundMember = { erpid: String(foundErpid), name, mobile: phone };

    document.getElementById('uam_resultName').textContent = name || '(未知姓名)';
    document.getElementById('uam_resultMobile').textContent = phone || '—';
    document.getElementById('uam_resultErpid').textContent = foundErpid;
    document.getElementById('uam_result').style.display = 'block';
    const saveB = document.getElementById('uam_saveBtn');
    saveB.disabled = false;
    saveB.style.opacity = '1';
    saveB.style.cursor = 'pointer';
  }

  // 多筆名字結果,列出選項讓使用者點選
  function showNameMatches(arr){
    // 把多筆結果渲染到結果區
    const html = arr.slice(0, 20).map((m, i) => {
      const erpid = m.client_id || m.erpid || m.erpId || '';
      const name = m.name || m.erpname || m.erpName || '';
      const mobile = m.mobile || m.phone || '';
      return `<button type="button" data-name-match-idx="${i}" style="display:block;width:100%;text-align:left;padding:10px 14px;background:#fff;border:1px solid #E8DED1;border-radius:6px;margin-bottom:6px;cursor:pointer;font-family:inherit;font-size:13px;color:#3D3026">
        <strong>${escapeHtml(name)}</strong>
        <span style="color:#7A6B5C;margin-left:8px">${escapeHtml(mobile)}</span>
        <span style="color:#9D8E7D;margin-left:8px;font-family:monospace;font-size:11px">${escapeHtml(erpid)}</span>
      </button>`;
    }).join('');

    const resultBox = document.getElementById('uam_result');
    resultBox.style.display = 'block';
    resultBox.innerHTML = `
      <div style="padding:14px 16px;background:#FAF7F2;border:1px solid #E8DED1;border-radius:8px;margin-bottom:18px">
        <div style="font-size:13px;color:#7A6B5C;margin-bottom:10px">
          找到 ${arr.length} 筆符合,請點選正確的會員:
          ${arr.length > 20 ? '<span style="color:#C44">(僅顯示前 20 筆,建議改用更精確的關鍵字)</span>' : ''}
        </div>
        ${html}
      </div>
    `;

    // 綁定點選事件
    resultBox.querySelectorAll('[data-name-match-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = +btn.dataset.nameMatchIdx;
        const picked = arr[idx];
        if(!picked) return;
        // 重新渲染結果區為標準格式
        rebuildResultBox();
        fillFoundMember(picked);
      });
    });
  }

  // 還原 uam_result 為原始結構 (用於從多筆選單回到單一結果顯示)
  function rebuildResultBox(){
    const resultBox = document.getElementById('uam_result');
    resultBox.innerHTML = `
      <div style="padding:14px 16px;background:#FAF7F2;border:1px solid #E8DED1;border-radius:8px;margin-bottom:18px">
        <div style="font-size:16px;font-weight:600;color:#50422D;margin-bottom:6px" id="uam_resultName">—</div>
        <div style="font-size:12px;color:#7A6B5C;margin-bottom:2px">手機:<span id="uam_resultMobile">—</span></div>
        <div style="font-size:12px;color:#7A6B5C">ERP ID:<span id="uam_resultErpid" style="font-family:monospace">—</span></div>
      </div>
    `;
  }

  async function saveNewUser(){
    if(!_foundMember){
      return showAddError('請先查詢會員資料');
    }
    const { erpid, name } = _foundMember;
    const role = document.querySelector('input[name="uam_role"]:checked')?.value || 'member';

    const sb = getSb();
    if(!sb) return await LohasUI.alert('Supabase 連線失敗');

    const saveBtn = document.getElementById('uam_saveBtn');
    saveBtn.disabled = true;
    const oldText = saveBtn.innerHTML;
    saveBtn.innerHTML = '處理中...';

    try {
      if(role === 'creator'){
        const { error } = await (async () => {
          try {
            await adminWrite('creator_info', 'upsert', {
              member_id: erpid, display_name: name, status: 'active'
            });
            return {};
          } catch (e) { return { error: e }; }
        })();

        if(error){
          console.error(error);
          showAddError('升級失敗:' + error.message);
          return;
        }
        LohasUI.toast(`已將「${name}」升級為 Creator`, 'ok');
      } else {
        try {
          await adminWrite('member_status', 'upsert', {
            member_id: erpid,
            status:    'active',
            reason:    '手動加入:' + name,
          });
        } catch (err) {
          console.error(err);
          showAddError('加入失敗:' + (err.message || err));
          return;
        }
        LohasUI.toast(`已加入會員「${name}」`, 'ok');
      }

      closeUserAddModal();
      loadUsers();
    } catch (err) {
      console.error(err);
      showAddError('處理失敗:' + (err.message || err));
    } finally {
      saveBtn.disabled = false;
      saveBtn.innerHTML = oldText;
    }
  }

  // 綁定事件
  document.addEventListener('DOMContentLoaded', () => {
    const addBtn = document.getElementById('usersAddBtn');
    if(addBtn) addBtn.addEventListener('click', openUserAddModal);

    const closeBtn = document.getElementById('userAddClose');
    if(closeBtn) closeBtn.addEventListener('click', closeUserAddModal);

    const cancelBtn = document.getElementById('uam_cancelBtn');
    if(cancelBtn) cancelBtn.addEventListener('click', closeUserAddModal);

    const searchBtn = document.getElementById('uam_searchBtn');
    if(searchBtn) searchBtn.addEventListener('click', searchByMobile);

    // 手機 input enter 觸發查詢
    const mobileInput = document.getElementById('uam_mobile');
    if(mobileInput) mobileInput.addEventListener('keydown', e => {
      if(e.key === 'Enter'){ e.preventDefault(); searchByMobile(); }
    });

    // 會員編號查詢
    const searchErpBtn = document.getElementById('uam_searchErpBtn');
    if(searchErpBtn) searchErpBtn.addEventListener('click', searchByErpId);
    const erpidInput = document.getElementById('uam_erpid');
    if(erpidInput) erpidInput.addEventListener('keydown', e => {
      if(e.key === 'Enter'){ e.preventDefault(); searchByErpId(); }
    });

    // 名字查詢
    const searchNameBtn = document.getElementById('uam_searchNameBtn');
    if(searchNameBtn) searchNameBtn.addEventListener('click', searchByName);
    const nameInput = document.getElementById('uam_name');
    if(nameInput) nameInput.addEventListener('keydown', e => {
      if(e.key === 'Enter'){ e.preventDefault(); searchByName(); }
    });

    const saveBtn = document.getElementById('uam_saveBtn');
    if(saveBtn) saveBtn.addEventListener('click', saveNewUser);

    // 查看 modal 的關閉
    const viewCloseBtn = document.getElementById('userViewClose');
    if(viewCloseBtn) viewCloseBtn.addEventListener('click', closeUserViewModal);
    const viewFooterCloseBtn = document.getElementById('uvm_closeBtn');
    if(viewFooterCloseBtn) viewFooterCloseBtn.addEventListener('click', closeUserViewModal);

    document.addEventListener('keydown', e => {
      if(e.key === 'Escape'){
        const addModal = document.getElementById('userAddModal');
        if(addModal && addModal.style.display === 'flex') closeUserAddModal();
        const viewModal = document.getElementById('userViewModal');
        if(viewModal && viewModal.style.display === 'flex') closeUserViewModal();
      }
    });
  });

  async function suspendUser(erpid, name) {
    const reason = await LohasUI.prompt(`停權「${name}」的原因:`);
    if (reason === null) return; // 取消
    if (!reason.trim()) return await LohasUI.alert('請輸入停權原因');

    try {
      /* ⚠ 不再送 suspended_by —— 那是「誰停的」,由伺服器用驗過的
         身分填。前端送等於稽核紀錄可以偽造(State.member 來自
         localStorage,想寫誰就寫誰)。 */
      await adminWrite('member_status', 'upsert', {
        member_id: erpid,
        status: 'suspended',
        reason: reason.trim(),
        suspended_at: new Date().toISOString(),
      });

      LohasUI.toast(`「${name}」已停權`, 'ok');
      loadUsers();
    } catch (err) {
      await LohasUI.alert('停權失敗: ' + (err.message || err));
    }
  }

  async function restoreUser(erpid) {
    if (!await LohasUI.confirm('確定恢復這個帳號?')) return;

    try {
      await adminWrite('member_status', 'update', { status: 'active' }, erpid);

      LohasUI.toast('已恢復', 'ok');
      loadUsers();
    } catch (err) {
      await LohasUI.alert('恢復失敗: ' + err.message);
    }
  }


  /* =============================================================
     6. 刻圖審核
     ============================================================= */

  async function loadDesignReview(statusFilter, sortOrder) {
    const grid = root.querySelector('.content-page[data-page="review-designs"] .review-grid');
    if (!grid) return;

    // 從 UI 抓篩選 (如果沒帶參數)
    const statusSelect = document.getElementById('reviewDesignsStatus');
    const sortSelect   = document.getElementById('reviewDesignsSort');
    const status = statusFilter || statusSelect?.value || 'pending';
    const sort   = sortOrder    || sortSelect?.value   || 'oldest';

    // 第一次載入時綁 listener
    if (statusSelect && !statusSelect._bound) {
      statusSelect._bound = true;
      statusSelect.addEventListener('change', () => loadDesignReview());
    }
    if (sortSelect && !sortSelect._bound) {
      sortSelect._bound = true;
      sortSelect.addEventListener('change', () => loadDesignReview());
    }

    grid.innerHTML = '<p class="empty-text" style="grid-column:1/-1;text-align:center;padding:60px;color:var(--lohas-mute)">載入中...</p>';
    bindDesignBulk(null, false);   // 重新載入時先收起批次工具列,清單出來再決定要不要顯示

    const sb = getSb();
    if (!sb) return;

    try {
      const { data, error } = await fetchAllPages((from, to) => sb
        .from('engraving_designs')
        .select('id, name, slogan, description, category, image_url, image_url_png, image_url_svg, type, creator_id, designer_name, reject_reason, reviewed_at, created_at')
        .eq('status', status)
        .order('created_at', { ascending: sort === 'oldest' })
        .order('id', { ascending: true })
        .range(from, to));

      if (error) {
        grid.innerHTML = `<p class="empty-text" style="grid-column:1/-1">載入失敗: ${escapeHtml(error.message)}</p>`;
        return;
      }

      const designs = data || [];

      // 更新「共 N 件」資訊
      const infoEl = root.querySelector('#reviewDesignsFilterInfo');
      if (infoEl) {
        infoEl.innerHTML = designs.length > 0
          ? `顯示 <b>1-${designs.length}</b> 共 ${designs.length} 件`
          : '共 0 件';
      }

      if (designs.length === 0) {
        const emptyText = status === 'rejected'
          ? '目前沒有已駁回的設計'
          : status === 'approved'
          ? '目前沒有審核通過的設計'
          : '目前沒有待審核設計';
        grid.innerHTML = '<p class="empty-text" style="grid-column:1/-1;text-align:center;padding:60px;color:var(--lohas-mute)">' + emptyText + '</p>';
        return;
      }

      const grads = ['', 'g2', 'g3', 'g4', 'g5', 'g6'];
      const isRejectedView = status === 'rejected';
      const isApprovedView = status === 'approved';

      grid.innerHTML = designs.map((d, i) => {
        const grad = grads[i % grads.length];
        const typeLabel = d.type === 'collab' ? '<i class="fa-solid fa-crown" style="color:#9D7E3F"></i>Collab'
          : d.type === 'creator' ? '<i class="fa-solid fa-star" style="color:#9D7E3F"></i>Creator'
          : d.type === 'store' ? '<i class="fa-solid fa-store" style="color:#9D7E3F"></i>門市 ' + escapeHtml(d.store_id || '')
          : 'Member';
        const rolePillCls = d.type === 'collab' ? 'ip'
          : d.type === 'creator' ? 'creator'
          : d.type === 'store' ? 'store'
          : 'member';
        const rolePillContent = d.type === 'collab' ? '<i class="fa-solid fa-crown"></i>Collab'
          : d.type === 'creator' ? '<i class="fa-solid fa-star"></i>Creator'
          : d.type === 'store' ? '<i class="fa-solid fa-store"></i>門市'
          : 'Member';

        const reviewImgUrl = d.image_url_png || d.image_url || d.image_url_svg || '';
        // position:relative 給右上角的批次勾選框定位用(同一個 style 屬性裡,不能另寫一個)
        const imgStyle = reviewImgUrl
          ? `style="position:relative;background-image:url('${escapeHtml(reviewImgUrl)}');background-size:cover;background-position:center"`
          : 'style="position:relative"';

        // 根據狀態切換按鈕
        const actions = isRejectedView
          ? `<div class="rcard-actions">
               <button class="approve" data-act="reopen" data-id="${d.id}">
                 <i class="fa-solid fa-rotate-left"></i>重 新 開 放
               </button>
               <button class="reject" data-act="delete" data-id="${d.id}" data-name="${escapeHtml(d.name)}"><i class="fa-solid fa-trash"></i>永 久 刪 除</button>
             </div>`
          : `<div class="rcard-actions">
               <button class="approve" data-act="approve"
                       data-id="${d.id}"
                       data-name="${escapeHtml(d.name)}"
                       data-category="${escapeHtml(d.category || '')}"
                       data-creator-id="${escapeHtml(d.creator_id || '')}">
                 <i class="fa-solid fa-pen-to-square"></i>開 始 審 核
               </button>
               <button class="reject" data-act="reject" data-id="${d.id}" data-name="${escapeHtml(d.name)}" data-by="${escapeHtml(d.designer_name ? d.creator_id + ' · ' + d.designer_name : d.creator_id)}"><i class="fa-solid fa-xmark"></i>駁 回</button>
             </div>`;

        // 駁回理由顯示
        const rejectInfo = isRejectedView && d.reject_reason
          ? `<div class="rcard-quote" style="color:#B05050;background:#FBEEEE;padding:6px 10px;border-radius:6px;margin-top:6px">
               <i class="fa-solid fa-circle-exclamation"></i> 駁回原因:${escapeHtml(d.reject_reason)}
             </div>`
          : '';

        /* 批次通過的勾選框(2026-10-22):只在待審核清單 */
        const pick = isRejectedView ? '' :
          `<label style="position:absolute;top:8px;right:8px;background:rgba(255,255,255,.92);border-radius:6px;padding:4px 6px;display:flex;cursor:pointer;z-index:2" title="勾選以批次通過">
             <input type="checkbox" data-pick="${d.id}"
                    data-name="${escapeHtml(d.name)}" data-category="${escapeHtml(d.category || '')}"
                    style="width:18px;height:18px;margin:0;cursor:pointer">
           </label>`;

        return `
          <div class="rcard" data-id="${d.id}">
            <div class="rcard-img ${grad}" ${imgStyle}>
              <span class="rcard-pill">${typeLabel}</span>
              ${pick}
            </div>
            <div class="rcard-info">
              <div class="rcard-title">${escapeHtml(d.name)}</div>
              <div class="rcard-by">by <b>${escapeHtml(d.creator_id)}</b>${d.designer_name ? ' · ' + escapeHtml(d.designer_name) : ''} <span class="role-pill ${rolePillCls}">${rolePillContent}</span></div>
              ${d.description ? `<div class="rcard-quote">${escapeHtml(d.description)}</div>` : ''}
              ${rejectInfo}
              <div class="rcard-meta"><i class="fa-regular fa-clock"></i>${isRejectedView ? '駁回於 ' + formatTime(d.reviewed_at || d.created_at) : '送審 ' + formatTime(d.created_at)}</div>
              ${actions}
            </div>
          </div>`;
      }).join('');

      // 著作權聲明的簽署紀錄(2026-10-16)—— 不擋畫面,讀到再補上去
      annotateAgreements(grid, designs);

      // 批次通過(2026-10-22):只在待審核
      bindDesignBulk(grid, !isRejectedView);

      // 綁定 開始審核 / 駁回
      grid.querySelectorAll('[data-act="approve"]').forEach(b => {
        b.addEventListener('click', () => openApproveModal({
          id:        b.dataset.id,
          name:      b.dataset.name,
          category:  b.dataset.category,
          creatorId: b.dataset.creatorId,
        }));
      });
      grid.querySelectorAll('[data-act="reject"]').forEach(b => {
        b.addEventListener('click', () => openRejectModal('design', b.dataset.id, { name: b.dataset.name, by: b.dataset.by }));
      });
      // 駁回模式: 重新開放 / 永久刪除
      grid.querySelectorAll('[data-act="reopen"]').forEach(b => {
        b.addEventListener('click', async () => {
          if (!await LohasUI.confirm('確定要把這筆刻圖重新開放審核?\n(狀態改回「待審核」,清空駁回原因)')) return;
          const sb = getSb();
          if (!sb) return;
          try {
            /* reviewed_by 不送 —— status 退回 pending 時由伺服器清成 null。
               前端送這個欄位會被白名單擋下(稽核欄位不接受前端指定)。 */
            await adminWrite('engraving_designs', 'update',
              { status: 'pending', reject_reason: null, reviewed_at: null },
              b.dataset.id);
            loadDesignReview();
            refreshReviewCounts && refreshReviewCounts();
          } catch (err) {
            await LohasUI.alert('重新開放失敗:' + err.message);
          }
        });
      });
      grid.querySelectorAll('[data-act="delete"]').forEach(b => {
        b.addEventListener('click', async () => {
          if (!await LohasUI.confirm(`確定要永久刪除「${b.dataset.name}」?\n\n⚠️ 無法復原`)) return;
          const sb = getSb();
          if (!sb) return;
          try {
            await adminWrite('engraving_designs', 'delete', null, b.dataset.id);
            loadDesignReview();
          } catch (err) {
            await LohasUI.alert('刪除失敗:' + err.message);
          }
        });
      });

    } catch (err) {
      console.error('[刻圖審核載入失敗]', err);
    }
  }

  /* ===== 刻圖審核:批次通過(2026-10-22)=====
     -----------------------------------------------------------------
     每一件做的事與單件「完成審核」(submitApproval)相同:
       ERP 建檔取號(autoCreateErp,同一件重複叫只建一次)→ 上架 → 通知客人。
     差別只在不開視窗:名稱、分類照客人填的,售價沿用原價、沒有就 1000
     (與 design 函式的自動上架同一個規則)。
     一件一件依序做,不並發 —— ERP 建檔是外部服務,一次丟一堆容易被擋或超額度。
     某一件失敗不中斷,最後列出來;失敗的留在待審核。 */
  const BULK_DEFAULT_PRICE = 1000;

  function bindDesignBulk(grid, enabled) {
    const bar = document.getElementById('reviewDesignsBulk');
    if (!bar) return;
    const all = document.getElementById('rdSelectAll');
    const cnt = document.getElementById('rdSelCount');
    const btn = document.getElementById('rdBulkApprove');
    const boxes = () => grid ? [...grid.querySelectorAll('input[data-pick]')] : [];

    bar.style.display = (enabled && boxes().length) ? 'flex' : 'none';
    if (!enabled || !grid) return;

    function refresh() {
      const list = boxes();
      const n = list.filter(b => b.checked).length;
      cnt.textContent = '已選 ' + n + ' 件';
      btn.disabled = n === 0;
      btn.querySelector('span').textContent = n ? '一次通過(' + n + ')' : '一次通過';
      all.checked = n > 0 && n === list.length;
      all.indeterminate = n > 0 && n < list.length;
    }
    grid.querySelectorAll('input[data-pick]').forEach(b => b.addEventListener('change', refresh));
    all.checked = false;
    all.onchange = () => { boxes().forEach(b => { b.checked = all.checked; }); refresh(); };
    btn.onclick = () => bulkApproveDesigns(boxes().filter(b => b.checked));
    refresh();
  }

  async function bulkApproveDesigns(picked) {
    if (!picked.length) return;
    if (!await LohasUI.confirm('確定一次通過 ' + picked.length + ' 件刻圖?\n\n' +
                 '· 每一件都會到 ERP 建檔、上架創作者市集、通知創作者\n' +
                 '· 售價沿用原價,沒有則 $' + BULK_DEFAULT_PRICE)) return;

    const btn = document.getElementById('rdBulkApprove');
    const label = btn.querySelector('span');
    btn.disabled = true;
    document.getElementById('rdSelectAll').disabled = true;

    // 原本有售價的沿用(下架再上架、重送的作品)
    const ids = picked.map(b => b.dataset.pick);
    const prices = {};
    try {
      const sb = getSb();
      const { data } = await sb.from('engraving_designs').select('id, price, creator_id').in('id', ids);
      (data || []).forEach(r => { prices[r.id] = r; });
    } catch (_) { /* 讀不到就全部用預設價 */ }

    const ok = [], fail = [];
    for (let i = 0; i < picked.length; i++) {
      const b = picked[i];
      const id = b.dataset.pick, name = b.dataset.name || '';
      label.textContent = '通過中 ' + (i + 1) + ' / ' + picked.length + '…';
      try {
        const r = await autoCreateErp({ designId: id, name });
        const row = prices[id] || {};
        const update = {
          name,
          category: b.dataset.category || null,
          price: Number(row.price) > 0 ? Number(row.price) : BULK_DEFAULT_PRICE,
          is_show: '上架',
          status: 'approved',
          reviewed_at: new Date().toISOString(),
        };
        if (r.bindingId) update.erp_number = r.bindingId;
        await adminWrite('engraving_designs', 'update', update, id);
        ok.push(name);
        // 通知失敗不影響通過(與單件相同)
        if (row.creator_id) {
          try { await sendApprovalNotice(row.creator_id, name, id); }
          catch (e) { console.warn('[批次通過] 通知失敗', id, e); }
        }
      } catch (e) {
        fail.push('「' + name + '」:' + (e.message || e));
      }
    }

    await LohasUI.alert('批次通過完成:成功 ' + ok.length + ' 件' +
          (fail.length ? '、失敗 ' + fail.length + ' 件(留在待審核)\n\n' + fail.join('\n') : ''));
    document.getElementById('rdSelectAll').disabled = false;
    loadDesignReview();
    loadDashboard && loadDashboard();
    refreshReviewCounts && refreshReviewCounts();
  }

  /* 審核卡片上標出「這件有沒有簽著作權聲明」(2026-10-16)。
     -----------------------------------------------------------------
     紀錄在 design_agreements(RLS 無政策,只能走 admin-read)。
     清單只讀簽署人與時間;簽名圖約 7 KB 一張,點「看簽名」才讀。
     重新送審會多一筆,這裡只顯示最新的那一筆。
     門市 / 聯名上傳不走客人送審,本來就沒有簽署,不顯示。 */
  async function annotateAgreements(grid, designs) {
    const ids = designs.map(d => d.id);
    if (!ids.length) return;
    let rows = [];
    try {
      for (let i = 0; i < ids.length; i += 400) {
        const d = await adminRead('design_agreements',
          [{ col: 'design_id', op: 'in', value: ids.slice(i, i + 400) }],
          { cols: ['id', 'design_id', 'signer_name', 'version', 'created_at'],
            order_by: 'created_at', ascending: false, limit: 1000 });
        rows = rows.concat(d.rows || []);
      }
    } catch (e) {
      console.warn('[刻圖審核] 簽署紀錄讀取失敗', e.message);
      return;
    }
    const latest = {};
    rows.forEach(r => { if (!latest[r.design_id]) latest[r.design_id] = r; });

    designs.forEach(d => {
      const meta = grid.querySelector(`.rcard[data-id="${d.id}"] .rcard-meta`);
      if (!meta) return;
      const a = latest[d.id];
      if (!a && d.type && d.type !== 'member') return;
      const el = document.createElement('div');
      el.className = 'rcard-meta';
      if (a) {
        el.innerHTML = '<i class="fa-solid fa-file-signature" style="color:#3c7a3c"></i>' +
          '已簽著作權聲明 · ' + escapeHtml(a.signer_name || '') + ' · ' + formatTime(a.created_at) +
          ' <a href="#" data-sign="' + escapeHtml(a.id) + '" style="margin-left:4px">看簽名</a>';
      } else {
        el.innerHTML = '<i class="fa-regular fa-file"></i>無簽署紀錄(聲明上線前送審)';
        el.style.color = 'var(--lohas-mute)';
      }
      meta.after(el);
    });

    grid.querySelectorAll('[data-sign]').forEach(link => {
      link.addEventListener('click', async e => {
        e.preventDefault();
        // 先開視窗再讀資料 —— await 之後才 window.open 會被瀏覽器當成彈出廣告擋掉
        const w = window.open('', '_blank', 'width=560,height=720');
        if (!w) { await LohasUI.alert('瀏覽器擋掉了視窗,請允許彈出視窗後再試'); return; }
        w.document.write('<p style="font-family:sans-serif;padding:20px">讀取中…</p>');
        try {
          const d = await adminRead('design_agreements',
            [{ col: 'id', op: 'eq', value: link.dataset.sign }],
            { cols: ['signer_name', 'erpid', 'version', 'agreement_text', 'action', 'signature_png', 'created_at'], limit: 1 });
          const r = (d.rows || [])[0];
          if (!r) { w.document.body.innerHTML = '<p style="padding:20px">找不到這筆紀錄</p>'; return; }
          const sig = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(r.signature_png || '') ? r.signature_png : '';
          w.document.open();
          w.document.write(
            '<!DOCTYPE html><html lang="zh-TW"><head><meta charset="utf-8"><title>著作權聲明簽署紀錄</title>' +
            '<style>body{font-family:"Noto Sans TC",sans-serif;padding:20px;color:#3b3222;line-height:1.7}' +
            'pre{white-space:pre-wrap;font:inherit;background:#faf6f0;border:1px solid #e8ded1;border-radius:8px;padding:12px}' +
            'img{max-width:100%;border:1px solid #ccc;border-radius:8px}</style></head><body>' +
            '<h3>著作權聲明簽署紀錄</h3>' +
            '<p>簽署人:<b>' + escapeHtml(r.signer_name || '') + '</b>(會員 ' + escapeHtml(r.erpid || '') + ')<br>' +
            '時間:' + escapeHtml(new Date(r.created_at).toLocaleString('zh-TW')) + '<br>' +
            '動作:' + (r.action === 'update_own' ? '修改後重新送審' : '新作品送審') + '　版本:' + escapeHtml(r.version || '') + '</p>' +
            '<pre>' + escapeHtml(r.agreement_text || '') + '</pre>' +
            '<p>簽名:</p>' + (sig ? '<img src="' + sig + '" alt="簽名">' : '<p>(簽名圖格式不正確)</p>') +
            '</body></html>');
          w.document.close();
        } catch (err) {
          w.document.body.innerHTML = '<p style="padding:20px">讀取失敗:' + escapeHtml(err.message) + '</p>';
        }
      });
    });
  }

  /* =============================================================
     刻圖審核 Modal - 填 erp_number + price + 編輯分類/名稱
     ============================================================= */
  async function openApproveModal({ id, name, category, creatorId }) {
    const modal = document.getElementById('approveDesignModal');
    if (!modal) {
      LohasUI.alert('審核 Modal 未載入');
      return;
    }

    document.getElementById('apDesignId').value     = id || '';
    document.getElementById('apName').value         = name || '';
    document.getElementById('apCategory').value     = category || '';
    document.getElementById('apPrice').value        = '1000';
    document.getElementById('apCreatorIdLabel').textContent = creatorId || '匿名';

    modal.hidden = false;

    // 載入該作品原本的 price(重新上架重審時帶回原售價)
    try {
      const sb = getSb();
      if (sb && id) {
        const { data: row } = await sb.from('engraving_designs')
          .select('price')
          .eq('id', id)
          .single();
        if (row) {
          if (row.price != null && row.price > 0) document.getElementById('apPrice').value = row.price;
        }
      }
    } catch (e) { /* 撈不到就維持空,不阻擋審核 */ }

    setTimeout(() => document.getElementById('apName').focus(), 50);
    refreshCsAdminBadges();   // 這張刻圖有未讀對話才亮紅點
  }

  function closeApproveModal() {
    const modal = document.getElementById('approveDesignModal');
    if (modal) modal.hidden = true;
  }

  // ===== 客服通知:刻圖審核通過時推播到會員 App =====
  // API: 左手客服聊天推播 CSLeftMessagePush (即時互動,明文 JSON,不用 AES)
  // 端點: lohas.realtime.tw/webapi/v010/message/CSLeftMessagePush
  // 走 BFF (Supabase Edge Function) 的 realtime host 轉發
  const NOTIFY_BFF_URL = 'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/lohas-api-proxy';
  const NOTIFY_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhxZG15eHhyc2t2bGxrY2VkeWJsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc1MzkxMDIsImV4cCI6MjA5MzExNTEwMn0.OsHmLXwgQvxxZ2MTCULxhYmDt3fMO6x9RXohn_eP1RM';

  // 發送 CSLeftMessagePush (即時互動明文 → 進「樂活訊息」,可帶 link)
  async function pushLohasMessage(clientId, title, message, link) {
    const payload = {
      method: 'CSLeftMessagePush',
      client_id: String(clientId),
      title: title,
      message: message,
      view_status: 2,
    };
    if (link) payload.link = link;

    const resp = await fetch(NOTIFY_BFF_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Authorization': 'Bearer ' + NOTIFY_ANON_KEY,
        'apikey': NOTIFY_ANON_KEY,
        'x-lohas-mode': localStorage.getItem('lohas_api_mode') || 'prod',
        'x-lohas-host': 'realtime',
      },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const t = await resp.text().catch(() => '');
      throw new Error('CSLeftMessagePush HTTP ' + resp.status + ' ' + t);
    }
    const result = await resp.json().catch(() => ({}));
    if (result && result.statecode != null && String(result.statecode) !== '0') {
      throw new Error('CSLeftMessagePush statecode=' + result.statecode + ' / ' + (result.message || ''));
    }
    return result;
  }

  // 發送 customerservicepush (左手 rsv 站 → 進「客服對話」,memberId 由 BFF 自動 AES 加密)
  async function pushCustomerService(memberId, title, message) {
    const payload = {
      method: 'customerservicepush',
      memberId: String(memberId),    // BFF 會 AES 加密
      message: message,
    };
    if (title) payload.title = title;
    // employeeErpId 不填 → 由系統指定人員發起

    const resp = await fetch(NOTIFY_BFF_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Authorization': 'Bearer ' + NOTIFY_ANON_KEY,
        'apikey': NOTIFY_ANON_KEY,
        'x-lohas-mode': localStorage.getItem('lohas_api_mode') || 'prod',
        'x-lohas-host': 'map',   // 走 map/rsv;BFF 看 method 在 RSV_METHODS 自動轉 rsv 站
      },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const t = await resp.text().catch(() => '');
      throw new Error('customerservicepush HTTP ' + resp.status + ' ' + t);
    }
    const result = await resp.json().catch(() => ({}));
    if (result && result.statecode != null && String(result.statecode) !== '0') {
      throw new Error('customerservicepush statecode=' + result.statecode + ' / ' + (result.message || ''));
    }
    return result;
  }

  // 審核通過:同時發兩支 (樂活訊息可跳單品 + 客服對話)
  async function sendApprovalNotice(memberErpId, designName, designId) {
    const link = designId
      ? 'https://www.lohasglasses.com/market.html?design=' + encodeURIComponent(designId)
      : 'https://www.lohasglasses.com/market.html';
    const title = '刻圖審核通過通知';
    const message = `恭喜!您的刻圖「${designName}」已通過審核並上架創作者市集,可至市集查看。`;

    // (1) App 推播 (進樂活訊息) (2) 站內寫一筆系統訊息到 cs_messages
    const results = await Promise.allSettled([
      pushLohasMessage(memberErpId, title, message, link),
      writeCsSystemMessage(memberErpId, message, designId),
    ]);
    results.forEach((r, i) => {
      const which = i === 0 ? 'App推播' : '站內訊息';
      if (r.status === 'fulfilled') console.log(`[審核通知·${which}] OK`);
      else console.warn(`[審核通知·${which}] 失敗:`, r.reason);
    });
    if (results.every(r => r.status === 'rejected')) {
      throw new Error('通知全部失敗');
    }
    return results;
  }

  // 審核駁回:App 推播 + 站內系統訊息
  async function sendRejectNotice(memberErpId, designName, reason, designId) {
    const title = '刻圖審核結果通知';
    const message = `您的刻圖「${designName}」未通過審核。\n原因:${reason}\n歡迎修改後重新投稿,如有疑問可直接在此留言給客服。`;

    const results = await Promise.allSettled([
      pushLohasMessage(memberErpId, title, message, 'https://www.lohasglasses.com/member-portal.html'),
      writeCsSystemMessage(memberErpId, message, designId),
    ]);
    results.forEach((r, i) => {
      const which = i === 0 ? 'App推播' : '站內訊息';
      if (r.status === 'fulfilled') console.log(`[駁回通知·${which}] OK`);
      else console.warn(`[駁回通知·${which}] 失敗:`, r.reason);
    });
    if (results.every(r => r.status === 'rejected')) {
      throw new Error('通知全部失敗');
    }
    return results;
  }

  // 寫一筆系統訊息到 cs_messages (sender=staff,會員會在該刻圖客服對話看到)
  async function writeCsSystemMessage(memberErpId, message, designId) {
    const sb = (window.LohasSupabase && window.LohasSupabase.getClient && window.LohasSupabase.getClient())
            || (window.Supabase && window.Supabase.client) || null;
    if (!sb) throw new Error('no supabase');
    /* sender 不送 —— 由 admin-write 寫死 'staff'。
       前端送這個欄位會被白名單擋下:「這則訊息是誰說的」
       不接受呼叫端指定。 */
    const row = { member_erpid: String(memberErpId), message: message, is_read: false };
    if (designId) row.design_id = String(designId);
    await window.LohasAdminWrite('cs_messages', 'insert', row);
    return true;
  }

  // ===== 客服對話視窗 (UI 框架,讀歷史 API 待接) =====
  // ===== 後台客服對話 (自建,讀寫 Supabase cs_messages) =====
  const csChat = { erpId: null, designId: null, name: '', ch: null, open: false };

  function csGetSb() {
    // 用後台現成的 getSb() (= Supabase.getClient()),跟其他正常查詢同一個 client
    try { if (typeof getSb === 'function') return getSb(); } catch (e) {}
    return (window.LohasSupabase && window.LohasSupabase.getClient && window.LohasSupabase.getClient())
        || (window.Supabase && window.Supabase.client) || null;
  }

  // 載入客服收件匣:依會員聚合,顯示最後一則 + 未讀數
  async function loadCsInbox() {
    const sb = csGetSb();
    const listEl = document.getElementById('csInboxList');
    if (!sb || !listEl) return;
    listEl.innerHTML = '<div class="empty-page"><div class="empty-page-title">載入中...</div></div>';
    try {
      /* 🚨 分兩條查詢,不是「抓最近 N 筆」。
         -----------------------------------------------------------
         只抓最近 N 筆的話,訊息累積到數萬則之後,
         一則三個月前沒回的客人問題會直接從清單上消失 ——
         而那正是收件匣最不能漏的東西。

         ① 未讀的(客人發的)——【不限時間】全部撈,那是要處理的
         ② 最近的一批 —— 給「最近在聊什麼」的脈絡

         兩條合併去重。未讀量本來就少,所以這樣既不會漏、
         payload 也有上限。 */
      const [unreadRes, recentRes] = await Promise.all([
        adminRead('cs_messages', [
          { col: 'sender', op: 'eq', value: 'member' },
          { col: 'is_read', op: 'eq', value: false }
        ], { order_by: 'created_at', ascending: false, limit: 500 }),
        adminRead('cs_messages', [],
          { order_by: 'created_at', ascending: false, limit: 400 })
      ]);

      const seen = {};
      const rows = [];
      (recentRes.rows || []).concat(unreadRes.rows || []).forEach(function (m) {
        if (seen[m.id]) return;
        seen[m.id] = 1;
        rows.push(m);
      });
      /* 合併之後順序亂了,要重新排 ——
         下面分組是靠「第一筆就是最後一則訊息」。 */
      rows.sort(function (a, b) {
        return new Date(b.created_at) - new Date(a.created_at);
      });

      /* 🚨 依【對話串】分組,不是依會員。
         -----------------------------------------------------------
         原本這裡是依 member_erpid 分組,點下去呼叫
         openCsChat(erpid, '') —— 而 openCsChat 開頭就擋
         「沒有刻圖編號無法對話」,所以每一筆點下去都會跳錯。

         資料上一串對話就是綁一件刻圖(cs_messages.design_id),
         後台也需要知道客人在問哪一件。所以照 design_id 分。

         沒有 design_id 的是系統通知(writeCsSystemMessage 可以不帶),
         那種點不開,標成唯讀。 */
      const byConv = {};
      rows.forEach(function (m) {
        const k = (m.design_id || '') + '|' + (m.member_erpid || '');
        if (!byConv[k]) {
          byConv[k] = {
            designId: m.design_id || '',
            erpid: m.member_erpid || '',
            last: m,           // rows 是時間新→舊,第一筆就是最後一則
            unread: 0
          };
        }
        // 會員發的未讀 = 後台要處理的
        if (m.sender === 'member' && !m.is_read) byConv[k].unread++;
      });

      const convs = Object.keys(byConv).map(function (k) { return byConv[k]; });
      // 未讀的排前面,其次照最後訊息時間
      convs.sort(function (a, b) {
        if ((b.unread > 0) !== (a.unread > 0)) return (b.unread > 0) ? 1 : -1;
        return new Date(b.last.created_at) - new Date(a.last.created_at);
      });

      const totalUnread = convs.reduce(function (s, c) { return s + c.unread; }, 0);
      setCsInboxBadge(totalUnread);

      if (!convs.length) {
        listEl.innerHTML = '<div class="empty-page"><i class="fa-regular fa-comments"></i><div class="empty-page-title">目前沒有客服訊息</div></div>';
        return;
      }

      /* 刻圖名稱不在 cs_messages 裡,另外查一次。
         engraving_designs 是公開可讀的(市集要用),所以直接查即可,
         不必為了一個名字擴大 admin-read 的白名單。 */
      const ids = convs.map(function (c) { return c.designId; }).filter(Boolean);
      const nameOf = {}, whoOf = {};
      if (ids.length) {
        try {
          /* designer_name 就是那位客人的姓名(門市上傳與官網上傳都會填)。
             多拿一個欄位就有姓名,不必再查一張表。 */
          const { data: ds } = await sb.from('engraving_designs')
            .select('id, name, designer_name').in('id', ids.slice(0, 300));
          (ds || []).forEach(function (x) {
            nameOf[x.id] = x.name;
            whoOf[x.id] = x.designer_name;
          });
        } catch (e) { /* 查不到就只顯示編號,不擋整個清單 */ }
      }

      /* 分頁:一次畫 PAGE 組,其餘按「看更多」再畫。
         數萬則訊息會聚成上千組對話,一次全部塞進 DOM 會讓這一頁卡住。 */
      csInbox.convs = convs;
      csInbox.nameOf = nameOf;
      csInbox.whoOf = whoOf;
      csInbox.shown = 0;
      renderCsInboxPage(true);
      return;
    } catch (e) {
      console.warn('[客服收件匣] 載入失敗:', e);
      listEl.innerHTML = '<div class="empty-page"><div class="empty-page-title">載入失敗</div></div>';
    }
  }

  /* =============================================================
     生日分享牆(bday-wall)
     -------------------------------------------------------------
     🚨 這些照片在【主後端】,不是我方資料庫。所以這一頁只能隱藏,
        不能刪除 —— 真的要從源頭移除得請後端團隊處理。
        介面上要把這件事講明,不然按下去的人會以為刪掉了。

     隱藏的做法:把 item_id 記進 bday_wall_hidden,
     bday-wall 函式讀那張表來過濾。同時存下圖片與暱稱的快照,
     否則「已隱藏」那一區只會是一排編號,無從判斷要不要取消。
     ============================================================= */
  var BDAY_WALL_FN =
    'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/bday-wall';
  var bwState = { items: [], hidden: [], busy: false };

  async function loadBdayWall() {
    const grid = document.getElementById('bwGrid');
    const hGrid = document.getElementById('bwHiddenGrid');
    const hTitle = document.getElementById('bwHiddenTitle');
    const msg = document.getElementById('bwMsg');
    if (!grid) return;

    grid.innerHTML = '<div class="empty-page"><div class="empty-page-title">載入中...</div></div>';
    if (hGrid) hGrid.innerHTML = '';
    if (hTitle) hTitle.hidden = true;

    try {
      /* 兩邊一起拿:
         ① 目前【看得到】的(bday-wall 已經過濾掉隱藏的)
         ② 已隱藏的清單(我方資料庫) */
      const [wallRes, hiddenRes] = await Promise.all([
        fetch(BDAY_WALL_FN, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: 60, offset: 0 })
        }).then(function (r) { return r.json(); }),
        adminRead('bday_wall_hidden', [], { order_by: 'created_at', ascending: false, limit: 200 })
      ]);

      if (String(wallRes.code) !== '200') {
        throw new Error(wallRes.message || '分享牆載入失敗');
      }
      bwState.items = (wallRes.data && wallRes.data.items) || [];
      bwState.hidden = hiddenRes.rows || [];

      if (msg) {
        msg.textContent = '目前顯示 ' + bwState.items.length + ' 張 · 已隱藏 ' +
                          bwState.hidden.length + ' 張';
      }

      grid.innerHTML = bwState.items.length
        ? bwState.items.map(function (it) { return bwCard(it, false); }).join('')
        : '<div class="empty-page"><i class="fa-solid fa-cake-candles"></i><div class="empty-page-title">目前沒有可顯示的照片</div></div>';

      if (hTitle) hTitle.hidden = !bwState.hidden.length;
      if (hGrid) {
        hGrid.innerHTML = bwState.hidden.map(function (h) {
          return bwCard({
            id: h.item_id, image_url: h.image_url,
            nickname: h.nickname, created_at: h.item_created_at
          }, true);
        }).join('');
      }
      bwBind();
    } catch (e) {
      console.warn('[生日分享牆] 載入失敗:', e);
      grid.innerHTML = '<div class="empty-page"><div class="empty-page-title">載入失敗:' +
                       escapeHtml(e.message || '') + '</div></div>';
    }
  }

  function bwCard(it, isHidden) {
    const when = it.created_at
      ? new Date(it.created_at).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' })
      : '';
    return '<div class="bw-card' + (isHidden ? ' is-hidden' : '') + '">' +
             '<div class="bw-thumb">' +
               (it.image_url
                 ? '<img src="' + escapeHtml(it.image_url) + '" alt="" loading="lazy">'
                 : '<span class="bw-noimg">無圖</span>') +
             '</div>' +
             '<div class="bw-meta">' +
               '<span class="bw-name">' + escapeHtml(it.nickname || '樂活壽星') + '</span>' +
               '<span class="bw-date">' + escapeHtml(when) + '</span>' +
             '</div>' +
             (isHidden
               ? '<button type="button" class="bw-btn bw-show" data-id="' + escapeHtml(it.id) + '">取消隱藏</button>'
               : '<button type="button" class="bw-btn bw-hide" data-id="' + escapeHtml(it.id) + '">隱 藏</button>') +
           '</div>';
  }

  function bwBind() {
    document.querySelectorAll('#bwGrid .bw-hide').forEach(function (b) {
      b.addEventListener('click', function () { bwHide(b.dataset.id, b); });
    });
    document.querySelectorAll('#bwHiddenGrid .bw-show').forEach(function (b) {
      b.addEventListener('click', function () { bwShow(b.dataset.id, b); });
    });
  }

  async function bwHide(id, btn) {
    const it = bwState.items.find(function (x) { return String(x.id) === String(id); });
    if (!it) return;
    if (!await LohasUI.confirm('確定隱藏「' + (it.nickname || '這張') + '」?\n\n' +
                 '隱藏後不會出現在生日禮頁面。\n' +
                 '⚠ 原始照片仍然在主後端,這裡只是不顯示 —— ' +
                 '要真正刪除請聯繫後端團隊。')) return;
    btn.disabled = true;
    try {
      /* upsert 而不是 insert:同一張被隱藏兩次(例如兩個分頁各按一次)
         不該報「已存在」的錯。 */
      await adminWrite('bday_wall_hidden', 'upsert', {
        item_id: String(it.id),
        image_url: it.image_url || null,
        nickname: it.nickname || null,
        item_created_at: it.created_at || null
      });
      await loadBdayWall();
    } catch (e) {
      await LohasUI.alert('隱藏失敗:' + e.message);
      btn.disabled = false;
    }
  }

  async function bwShow(id, btn) {
    if (!await LohasUI.confirm('取消隱藏?這張會重新出現在生日禮頁面。')) return;
    btn.disabled = true;
    try {
      await adminWrite('bday_wall_hidden', 'delete', null, String(id));
      await loadBdayWall();
    } catch (e) {
      await LohasUI.alert('取消隱藏失敗:' + e.message);
      btn.disabled = false;
    }
  }

  var csInbox = { convs: [], nameOf: {}, whoOf: {}, shown: 0, PAGE: 20 };

  function renderCsInboxPage(reset) {
    const listEl = document.getElementById('csInboxList');
    if (!listEl) return;
    const convs = csInbox.convs, nameOf = csInbox.nameOf, whoOf = csInbox.whoOf;
    if (reset) { listEl.innerHTML = ''; csInbox.shown = 0; }

    const slice = convs.slice(csInbox.shown, csInbox.shown + csInbox.PAGE);
    csInbox.shown += slice.length;

    const html = slice.map(function (c) {
        const t = new Date(c.last.created_at);
        const when = (t.getMonth() + 1) + '/' + t.getDate() + ' ' +
                     String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
      const preview = (c.last.sender === 'staff' ? '你:' : '') + (c.last.message || '');
      const title = c.designId
        ? (nameOf[c.designId] || '(未命名刻圖)')
        : '系統通知';
      const tag = c.designId ? '' : '<span class="cs-inbox-tag">無法回覆</span>';
      /* 姓名 + 會員編號。只有編號的話,客服要再查一次才知道在跟誰講話。 */
      const who = (c.designId && whoOf[c.designId]) ? whoOf[c.designId] : '';
      const whoLine = (who ? escapeHtml(who) + '　' : '') + '會員 ' + escapeHtml(c.erpid);
      return '<button type="button" class="cs-inbox-item' +
               (c.unread ? ' unread' : '') + (c.designId ? '' : ' is-readonly') + '"' +
               ' data-erpid="' + escapeHtml(c.erpid) + '"' +
               ' data-design="' + escapeHtml(c.designId) + '"' +
               ' data-name="' + escapeHtml(title) + '">' +
               '<div class="cs-inbox-avatar"><i class="fa-regular fa-user"></i></div>' +
               '<div class="cs-inbox-main">' +
                 '<div class="cs-inbox-top">' +
                   '<span class="cs-inbox-id">' + escapeHtml(title) + tag + '</span>' +
                   '<span class="cs-inbox-time">' + when + '</span>' +
                 '</div>' +
                 '<div class="cs-inbox-sub">' + whoLine + '</div>' +
                 '<div class="cs-inbox-preview">' + escapeHtml(preview.slice(0, 46)) + '</div>' +
               '</div>' +
               (c.unread ? '<span class="cs-inbox-dot">' + (c.unread > 99 ? '99+' : c.unread) + '</span>' : '') +
             '</button>';
    }).join('');

    /* 舊的「看更多」先拿掉,新卡片接在後面,再把按鈕放回最底下。 */
    const oldMore = listEl.querySelector('.cs-inbox-more');
    if (oldMore) oldMore.remove();
    listEl.insertAdjacentHTML('beforeend', html);

    const left = convs.length - csInbox.shown;
    if (left > 0) {
      listEl.insertAdjacentHTML('beforeend',
        '<button type="button" class="cs-inbox-more">還有 ' + left + ' 組對話 · 看更多</button>');
      listEl.querySelector('.cs-inbox-more')
        .addEventListener('click', function () { renderCsInboxPage(false); });
    }

    /* 只綁這一批新畫出來的,不要每次都重綁全部。 */
    listEl.querySelectorAll('.cs-inbox-item:not([data-bound])').forEach(function (btn) {
      btn.setAttribute('data-bound', '1');
      btn.addEventListener('click', function () {
        const did = btn.dataset.design;
        if (!did) {
          LohasUI.alert('這是系統自動發出的通知,沒有對應的刻圖,無法從這裡回覆。');
          return;
        }
        openCsChat(btn.dataset.erpid, did, btn.dataset.name);
      });
    });
  }

  function setCsInboxBadge(n) {
    const b = document.getElementById('badgeCsInbox');
    if (!b) return;
    b.textContent = n > 99 ? '99+' : String(n);
    b.style.display = n > 0 ? '' : 'none';
  }

  // 開對話 (用會員平台同款 cs-chat-panel 氣泡框,右下角彈出)
  async function openCsChat(erpId, designId, designName) {
    if (!erpId) { await LohasUI.alert('此作品沒有對應的會員編號,無法對話'); return; }
    if (!designId) { await LohasUI.alert('找不到刻圖編號,無法對話'); return; }
    csChat.erpId = String(erpId);
    csChat.designId = String(designId);

    let panel = document.getElementById('csChatPanel');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'csChatPanel';
      panel.className = 'cs-chat-panel';
      panel.innerHTML =
        '<div class="cs-chat-panel-head">' +
          '<div class="cs-chat-head-info">' +
            '<span class="cs-chat-avatar"><i class="fa-regular fa-message"></i></span>' +
            '<div class="cs-chat-head-text">' +
              '<div class="cs-chat-head-name" id="csChatTitle">客服對話</div>' +
              '<div class="cs-chat-head-meta" id="csChatMeta"></div>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="cs-chat-panel-btn" id="csPanelClose" title="關閉"><i class="fa-solid fa-xmark"></i></button>' +
        '</div>' +
        '<div class="cs-chat-stream" id="csChatStream"><div class="cs-chat-empty">載入中...</div></div>' +
        '<div class="cs-chat-foot">' +
          '<textarea id="csChatInput" class="cs-chat-input" rows="1" placeholder="輸入訊息..." maxlength="1000"></textarea>' +
          '<button type="button" class="cs-chat-send" id="csChatSend"><i class="fa-solid fa-paper-plane"></i></button>' +
        '</div>';
      document.body.appendChild(panel);

      document.getElementById('csPanelClose').addEventListener('click', closeCsChat);
      document.getElementById('csChatSend').addEventListener('click', sendCsMessage);
      document.getElementById('csChatInput').addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCsMessage(); }
      });
    }
    // 標題帶刻圖名 + 會員編號
    const title = document.getElementById('csChatTitle');
    if (title) title.textContent = designName ? (designName + ' 客服對話') : '客服對話';
    const meta = document.getElementById('csChatMeta');
    if (meta) meta.textContent = '會員編號 ' + csChat.erpId;
    csChat.open = true;
    requestAnimationFrame(function () { panel.classList.add('open'); });
    loadCsChatHistory();

    // Realtime: 該刻圖對話有新訊息即時顯示
    const sb = csGetSb();
    if (sb) {
      try {
        if (csChat.ch) sb.removeChannel(csChat.ch);
        csChat.ch = sb.channel('cs_admin_' + csChat.designId)
          .on('postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'cs_messages', filter: 'design_id=eq.' + csChat.designId },
            function () { loadCsChatHistory(); })
          .subscribe();
      } catch (e) { /* 靠手動刷新 */ }
    }
  }

  function closeCsChat() {
    const panel = document.getElementById('csChatPanel');
    if (panel) panel.classList.remove('open');
    csChat.open = false;
    const sb = csGetSb();
    if (sb && csChat.ch) { sb.removeChannel(csChat.ch); csChat.ch = null; }
  }

  async function loadCsChatHistory() {
    const sb = csGetSb();
    const stream = document.getElementById('csChatStream');
    if (!stream) return;
    if (!sb) { stream.innerHTML = '<div class="cs-chat-empty">系統未就緒</div>'; return; }
    if (!csChat.designId) { stream.innerHTML = '<div class="cs-chat-empty">找不到刻圖編號</div>'; return; }
    stream.innerHTML = '<div class="cs-chat-empty">讀取中...</div>';
    try {
      const d = await adminRead('cs_messages',
        [{ col: 'design_id', op: 'eq', value: csChat.designId }],
        { order_by: 'created_at', ascending: true, limit: 500 });
      renderCsMessages(d.rows || []);
      /* ⚠ 原本是非主鍵條件(design_id + sender + is_read)。
         admin-write 只允許用主鍵,所以先查出 id 再照主鍵一次改完。
         沒有未讀時 ids 是空的,直接跳過 —— 不要送空陣列。 */
      const un = await adminRead('cs_messages', [
        { col: 'design_id', op: 'eq', value: csChat.designId },
        { col: 'sender', op: 'eq', value: 'member' },
        { col: 'is_read', op: 'eq', value: false },
      ], { limit: 500 });
      const ids = (un.rows || []).map(function (r) { return r.id; });
      if (ids.length) {
        await adminWrite('cs_messages', 'update', { is_read: true }, null, ids);
      }
    } catch (e) {
      console.error('[客服對話] 載入失敗:', e);
      stream.innerHTML = '<div class="cs-chat-empty">載入失敗:' + escapeHtml(e.message || '') + '</div>';
    }
  }

  function renderCsMessages(list) {
    const stream = document.getElementById('csChatStream');
    if (!stream) return;
    if (!list || !list.length) {
      stream.innerHTML = '<div class="cs-chat-empty">尚無對話紀錄</div>';
      return;
    }
    stream.innerHTML = list.map(function (m) {
      const out = m.sender === 'staff';   // 後台視角:自己(staff)靠右
      const t = new Date(m.created_at);
      const hh = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
      return '<div class="cs-bubble ' + (out ? 'cs-bubble-out' : 'cs-bubble-in') + '">' +
               '<div class="cs-bubble-text">' + escapeHtml(m.message || '') + '</div>' +
               '<div class="cs-bubble-time">' + hh + '</div>' +
             '</div>';
    }).join('');
    stream.scrollTop = stream.scrollHeight;
  }

  async function sendCsMessage() {
    const sb = csGetSb();
    const input = document.getElementById('csChatInput');
    if (!sb || !input || !csChat.erpId || !csChat.designId) return;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    try {
      // sender 不送,由伺服器寫死 'staff'
      await adminWrite('cs_messages', 'insert', {
        member_erpid: csChat.erpId, design_id: csChat.designId, message: text, is_read: false
      });
      loadCsChatHistory();
    } catch (err) {
      await LohasUI.alert('送出失敗,請稍後再試');
      input.value = text;
    }
  }


  // 後台審核「與顧客對話」按鈕紅點:這張刻圖的對話有未讀(member 發的)才顯示
  async function refreshCsAdminBadges() {
    const sb = csGetSb();
    const btn = document.getElementById('apOpenChat');
    if (!sb || !btn) return;
    const did = document.getElementById('apDesignId')?.value;
    if (!did) { setCsChatBtnDot(0); return; }
    try {
      const { count } = await adminRead('cs_messages', [
        { col: 'design_id', op: 'eq', value: did },
        { col: 'sender', op: 'eq', value: 'member' },
        { col: 'is_read', op: 'eq', value: false },
      ], { head: true });
      setCsChatBtnDot(count || 0);
    } catch (e) { /* 靜默 */ }
  }

  function setCsChatBtnDot(n) {
    const btn = document.getElementById('apOpenChat');
    if (!btn) return;
    let dot = btn.querySelector('.cs-btn-dot');
    if (n > 0) {
      if (!dot) {
        dot = document.createElement('span');
        dot.className = 'cs-btn-dot';
        btn.appendChild(dot);
      }
      dot.textContent = n > 99 ? '99+' : String(n);
    } else if (dot) {
      dot.remove();
    }
  }


  // 綁定客服對話視窗按鈕 (只綁一次)
  (function bindCsChatOnce() {
    if (window.__csChatBound) return;
    window.__csChatBound = true;
    // 事件委派到 document,不依賴 DOMContentLoaded (避免 script 在事件後才載入而綁不到)
    document.addEventListener('click', function (e) {
      const openBtn = e.target.closest && e.target.closest('#apOpenChat');
      if (!openBtn) return;
      const did = document.getElementById('apDesignId')?.value;
      const name = document.getElementById('apName')?.value?.trim();
      let erpId = null;
      const d = (typeof mdState !== 'undefined' && mdState.designs)
        ? mdState.designs.find(x => String(x.id) === String(did)) : null;
      if (d && d.creator_id) {
        erpId = d.creator_id;
      } else {
        const label = document.getElementById('apCreatorIdLabel')?.textContent?.trim();
        if (label && label !== '--' && label !== '匿名') erpId = label;
      }
      openCsChat(erpId, did, name);
    });
  })();

  /* =============================================================
     刻圖審核 · 自動建 ERP 商品 (createProduct 開放接口)
     前端 → Supabase Edge Function create-erp-product → ERP
     成功回傳 bindingId,寫入 engraving_designs.erp_number
     ------------------------------------------------------------
     ★ 之後若因 ERP 開了 IP 白名單需改走 Render proxy,
       只需把 ERP_CREATE_BFF_URL 這一行改成 proxy 端點即可。
     ============================================================= */
  const ERP_CREATE_BFF_URL  = 'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/create-erp-product';
  const ERP_CREATE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhxZG15eHhyc2t2bGxrY2VkeWJsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc1MzkxMDIsImV4cCI6MjA5MzExNTEwMn0.OsHmLXwgQvxxZ2MTCULxhYmDt3fMO6x9RXohn_eP1RM';

  // 呼叫後端建 ERP 商品;成功回傳 { bindingId, isNew, reused },失敗 throw 帶 returnMsg
  // 註:ERP 零售價由後端固定 (ERP_DEFAULT_SELLPRICE=1000),前端不帶價格
  async function autoCreateErp({ designId, name }) {
    const res = await fetch(ERP_CREATE_BFF_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + ERP_CREATE_ANON_KEY,
        'apikey': ERP_CREATE_ANON_KEY,
      },
      body: JSON.stringify({ designId, name }),
    });
    let data = {};
    try { data = await res.json(); } catch (_) {}
    if (!res.ok || data.returnCode !== 'SUCCESS' || data.bindingId == null) {
      throw new Error(data.returnMsg || ('ERP 建檔失敗 (HTTP ' + res.status + ')'));
    }
    return { bindingId: String(data.bindingId), isNew: data.isNew, reused: data.reused };
  }

  async function submitApproval() {
    const id         = document.getElementById('apDesignId').value;
    const name       = document.getElementById('apName').value.trim();
    const category   = document.getElementById('apCategory').value.trim();
    const priceRaw   = document.getElementById('apPrice').value.trim();

    if (!id) return await LohasUI.alert('找不到設計 ID');
    if (!name) return await LohasUI.alert('名稱不可為空');
    if (!priceRaw) return await LohasUI.alert('請填寫 Price');

    const price = parseFloat(priceRaw);
    if (isNaN(price) || price < 0) return await LohasUI.alert('Price 必須是 >= 0 的數字');

    const submitBtn = document.getElementById('apSubmit');
    submitBtn.disabled = true;
    submitBtn.textContent = 'ERP 建檔中...';

    // 審核通過一律自動建檔取號(幂等;已建過的作品後端會沿用既有編號,不重複建)
    let erpNumber;
    try {
      const r = await autoCreateErp({ designId: id, name });
      erpNumber = r.bindingId;
    } catch (e) {
      await LohasUI.alert('ERP 自動建檔失敗,無法上架:\n' + e.message + '\n\n請稍後再試,或確認 ERP 設定 / 流量包額度。');
      submitBtn.disabled = false;
      submitBtn.textContent = '完成審核';
      return;
    }
    submitBtn.textContent = '送出中...';

    const sb = getSb();
    if (!sb) { submitBtn.disabled = false; submitBtn.textContent = '完成審核'; return; }

    try {
      const approveUpdate = {
        name:        name,
        category:    category || null,
        price:       price,
        is_show:     '上架',
        status:      'approved',
        reviewed_at: new Date().toISOString(),
      };
      // erp_number 只在有填時才寫入,空值不覆蓋(避免重新上架重審清掉原編號)
      if (erpNumber) approveUpdate.erp_number = erpNumber;

      // reviewed_by 由伺服器從驗過的身分填,見 admin-write
      await adminWrite('engraving_designs', 'update', approveUpdate, id);

      // 審核通過後,發客服通知給會員 (失敗不影響審核)
      try {
        const { data: row } = await sb.from('engraving_designs')
          .select('creator_id, name')
          .eq('id', id)
          .single();
        if (row && row.creator_id) {
          await sendApprovalNotice(row.creator_id, row.name || name, id);
        } else {
          console.warn('[客服通知] 此作品無 creator_id,略過通知');
        }
      } catch (notifyErr) {
        console.warn('[客服通知] 發送失敗(不影響審核):', notifyErr);
      }

      LohasUI.toast('已通過審核', 'ok');
      closeApproveModal();
      loadDesignReview();
      loadDashboard();
      refreshReviewCounts?.();

    } catch (err) {
      console.error('[審核失敗]', err);
      await LohasUI.alert('審核失敗: ' + err.message);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '完成審核';
    }
  }

  // 綁 modal 內按鈕 (只綁一次)
  (function bindApproveModalOnce(){
    if (window.__approveModalBound) return;
    window.__approveModalBound = true;

    document.addEventListener('DOMContentLoaded', () => {
      document.getElementById('apSubmit')?.addEventListener('click', submitApproval);
      document.getElementById('apCancel')?.addEventListener('click', closeApproveModal);
      document.getElementById('apClose')?.addEventListener('click', closeApproveModal);
      document.getElementById('approveDesignModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'approveDesignModal') closeApproveModal();
      });
      // 售價快捷按鈕
      document.querySelectorAll('#approveDesignModal .md-quick-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const p = btn.dataset.price;
          const input = document.getElementById('apPrice');
          if (input) {
            input.value = p;
            input.focus();
          }
        });
      });
    });
  })();


  /* =============================================================
     7. 照片 / 故事審核
     ============================================================= */

  async function loadPhotoReview(statusFilter) {
    return loadGalleryReview('photo', statusFilter);
  }

  async function loadStoryReview(statusFilter) {
    return loadGalleryReview('story', statusFilter);
  }

  /**
   * 合併版上傳審核 (#1) - 取代分開的 loadPhotoReview / loadStoryReview
   * 用 type filter (all/photo/story) + status filter (pending/approved/rejected)
   */
  async function loadReviewUploads(opts) {
    const page = root.querySelector(`.content-page[data-page="review-uploads"]`);
    if (!page) return;

    const grid = document.getElementById('reviewUploadsGrid');
    const subEl = document.getElementById('reviewUploadsSub');
    const statusSelect = document.getElementById('reviewUploadsStatus');
    const typeSelect = document.getElementById('reviewUploadsType');
    const refreshBtn = document.getElementById('reviewUploadsRefresh');

    // 第一次綁事件
    if (!page.dataset.bound) {
      page.dataset.bound = '1';
      statusSelect?.addEventListener('change', () => loadReviewUploads());
      typeSelect?.addEventListener('change', () => loadReviewUploads());
      refreshBtn?.addEventListener('click', () => loadReviewUploads());
    }

    const status = (opts && opts.status) || statusSelect?.value || 'pending';
    const typeF = (opts && opts.type) || typeSelect?.value || 'all';

    grid.innerHTML = '<p class="empty-text" style="grid-column:1/-1;text-align:center;padding:60px;color:var(--lohas-mute)">載入中...</p>';

    const sb = getSb();
    if (!sb) {
      grid.innerHTML = '<p class="empty-text" style="grid-column:1/-1">Supabase 未連線</p>';
      return;
    }

    try {
      let query = sb.from('gallery_posts')
        .select('id, title, topic, carrier, story, type, customer_name, member_id, image_urls, main_image_url, created_at, status')
        .eq('status', status);

      // 類型篩選
      if (typeF === 'photo') {
        // 只有照片 = type='photo' 或 type IS NULL (舊資料)
        query = query.or('type.eq.photo,type.is.null');
      } else if (typeF === 'story') {
        query = query.eq('type', 'story');
      }
      // typeF === 'all' 不篩

      query = query.order('created_at', { ascending: status === 'pending' });

      const { data, error } = await query;

      if (error) {
        grid.innerHTML = `<p class="empty-text" style="grid-column:1/-1">載入失敗: ${escapeHtml(error.message)}</p>`;
        return;
      }

      const posts = data || [];
      const statusLabel = status === 'pending' ? '待審核' : status === 'approved' ? '已通過' : '已駁回';
      const typeLabel = typeF === 'photo' ? '照片' : typeF === 'story' ? '故事' : '上傳';
      if (subEl) subEl.textContent = `${posts.length} 件${statusLabel} · ${typeLabel}`;

      if (posts.length === 0) {
        const emptyMsg = status === 'pending'
          ? `目前沒有待審核${typeLabel}`
          : `沒有${statusLabel}的${typeLabel}`;
        grid.innerHTML = `<p class="empty-text" style="grid-column:1/-1;text-align:center;padding:60px;color:var(--lohas-mute)">${emptyMsg}</p>`;
        return;
      }

      grid.innerHTML = posts.map(p => {
        const imgUrl = p.main_image_url || (p.image_urls && p.image_urls[0]) || '';
        const imgStyle = imgUrl
          ? `style="background-image:url('${escapeHtml(imgUrl)}');background-size:cover;background-position:center"`
          : '';
        const customerLabel = maskName(p.customer_name || '顧客');
        const meta = [p.topic, p.carrier].filter(Boolean).join(' · ');
        const isStory = p.type === 'story';

        let actionsHtml = '';
        if (status === 'pending') {
          actionsHtml = `
            <button class="approve" data-act="approve" data-id="${p.id}" data-type="${p.type || 'photo'}"><i class="fa-solid fa-check"></i>通 過</button>
            <button class="reject" data-act="reject" data-id="${p.id}" data-type="${p.type || 'photo'}" data-title="${escapeHtml(p.title || '')}" data-by="${escapeHtml(customerLabel)}"><i class="fa-solid fa-xmark"></i>駁 回</button>`;
        } else if (status === 'approved') {
          actionsHtml = `<button class="reject" data-act="revoke" data-id="${p.id}" data-type="${p.type || 'photo'}"><i class="fa-solid fa-undo"></i>取消通過</button>`;
        } else {
          actionsHtml = `<button class="approve" data-act="approve" data-id="${p.id}" data-type="${p.type || 'photo'}"><i class="fa-solid fa-check"></i>重新通過</button>`;
        }

        return `
          <div class="rcard" data-id="${p.id}">
            <div class="rcard-img" ${imgStyle}>
              <span class="rcard-pill">${isStory ? '<i class="fa-solid fa-book-open"></i>故事' : '<i class="fa-solid fa-camera"></i>照片'}</span>
              ${imgUrl ? '' : escapeHtml(p.title || '無圖')}
            </div>
            <div class="rcard-info">
              <div class="rcard-title">${escapeHtml(p.title || '未命名')}</div>
              <div class="rcard-by">by <b>${escapeHtml(customerLabel)}</b> <span class="role-pill member">Member</span></div>
              ${p.story ? `<div class="rcard-quote">${escapeHtml(p.story)}</div>` : ''}
              ${(status === 'rejected' && p.reject_reason) ? `<div class="rcard-quote" style="color:#B05050;background:#FBEEEE;padding:6px 10px;border-radius:6px;margin-top:6px"><i class="fa-solid fa-circle-exclamation"></i> 駁回原因:${escapeHtml(p.reject_reason)}</div>` : ''}
              <div class="rcard-meta">
                <i class="fa-regular fa-clock"></i>送審 ${formatTime(p.created_at)}
                ${meta ? ` · <i class="fa-regular fa-folder"></i> ${escapeHtml(meta)}` : ''}
              </div>
              <div class="rcard-actions">${actionsHtml}</div>
            </div>
          </div>`;
      }).join('');

      // 綁按鈕
      grid.querySelectorAll('[data-act="approve"]').forEach(b => {
        b.addEventListener('click', () => approveGalleryPost(b.dataset.id, b.dataset.type));
      });
      grid.querySelectorAll('[data-act="reject"]').forEach(b => {
        b.addEventListener('click', () => rejectGalleryPost(b.dataset.id, b.dataset.type, { title: b.dataset.title, by: b.dataset.by }));
      });
      grid.querySelectorAll('[data-act="revoke"]').forEach(b => {
        b.addEventListener('click', () => revokeGalleryPost(b.dataset.id, b.dataset.type));
      });

    } catch (err) {
      console.error(`[上傳審核載入失敗]`, err);
      grid.innerHTML = `<p class="empty-text" style="grid-column:1/-1">載入失敗: ${escapeHtml(err.message || err)}</p>`;
    }
  }

  async function loadGalleryReview(typeFilter, statusFilter) {
    const isStory = typeFilter === 'story';
    const pageKey = isStory ? 'review-stories' : 'review-photos';
    const tableLabel = isStory ? '故事' : '照片';
    const page = root.querySelector(`.content-page[data-page="${pageKey}"]`);
    if (!page) return;

    const grid = page.querySelector('.review-grid');
    const subEl = page.querySelector('.page-sub');
    const statusSelect = page.querySelector('select');
    const refreshBtn = page.querySelector(`#${isStory ? 'reviewStoriesRefresh' : 'reviewPhotosRefresh'}`);

    // 第一次載入時綁事件 (用 dataset 防重綁)
    if (!page.dataset.bound) {
      page.dataset.bound = '1';
      statusSelect?.addEventListener('change', () => loadGalleryReview(typeFilter, statusSelect.value));
      refreshBtn?.addEventListener('click', () => loadGalleryReview(typeFilter, statusSelect?.value));
    }

    const status = statusFilter || statusSelect?.value || 'pending';

    grid.innerHTML = '<p class="empty-text" style="grid-column:1/-1;text-align:center;padding:60px;color:var(--lohas-mute)">載入中...</p>';

    const sb = getSb();
    if (!sb) {
      grid.innerHTML = '<p class="empty-text" style="grid-column:1/-1">Supabase 未連線</p>';
      return;
    }

    try {
      const { data, error } = await sb
        .from('gallery_posts')
        .select('id, title, topic, carrier, story, type, customer_name, member_id, image_urls, main_image_url, created_at, status')
        .eq('type', typeFilter)
        .eq('status', status)
        .order('created_at', { ascending: status === 'pending' });

      if (error) {
        grid.innerHTML = `<p class="empty-text" style="grid-column:1/-1">載入失敗: ${escapeHtml(error.message)}</p>`;
        return;
      }

      const posts = data || [];
      const statusLabel = status === 'pending' ? '待審核' : status === 'approved' ? '已通過' : '已駁回';
      if (subEl) subEl.textContent = `${posts.length} 件${statusLabel} · ${tableLabel}`;

      if (posts.length === 0) {
        const emptyMsg = status === 'pending'
          ? `目前沒有待審核${tableLabel}`
          : `沒有${statusLabel}的${tableLabel}`;
        grid.innerHTML = `<p class="empty-text" style="grid-column:1/-1;text-align:center;padding:60px;color:var(--lohas-mute)">${emptyMsg}</p>`;
        return;
      }

      grid.innerHTML = posts.map(p => {
        const imgUrl = p.main_image_url || (p.image_urls && p.image_urls[0]) || '';
        const imgStyle = imgUrl
          ? `style="background-image:url('${escapeHtml(imgUrl)}');background-size:cover;background-position:center"`
          : '';
        const customerLabel = maskName(p.customer_name || '顧客');
        const meta = [p.topic, p.carrier].filter(Boolean).join(' · ');
        const isPending = p.status === 'pending';

        // 操作按鈕 (依狀態不同)
        let actionsHtml = '';
        if (status === 'pending') {
          actionsHtml = `
            <button class="approve" data-act="approve" data-id="${p.id}"><i class="fa-solid fa-check"></i>通 過</button>
            <button class="reject" data-act="reject" data-id="${p.id}" data-title="${escapeHtml(p.title || '')}" data-by="${escapeHtml(customerLabel)}"><i class="fa-solid fa-xmark"></i>駁 回</button>`;
        } else if (status === 'approved') {
          actionsHtml = `<button class="reject" data-act="revoke" data-id="${p.id}"><i class="fa-solid fa-undo"></i>取消通過</button>`;
        } else {
          actionsHtml = `<button class="approve" data-act="approve" data-id="${p.id}"><i class="fa-solid fa-check"></i>重新通過</button>`;
        }

        return `
          <div class="rcard" data-id="${p.id}">
            <div class="rcard-img" ${imgStyle}>
              <span class="rcard-pill">${isStory ? '<i class="fa-solid fa-book-open"></i>故事' : '<i class="fa-solid fa-camera"></i>照片'}</span>
              ${imgUrl ? '' : escapeHtml(p.title || '無圖')}
            </div>
            <div class="rcard-info">
              <div class="rcard-title">${escapeHtml(p.title || '未命名')}</div>
              <div class="rcard-by">by <b>${escapeHtml(customerLabel)}</b> <span class="role-pill member">Member</span></div>
              ${p.story ? `<div class="rcard-quote">${escapeHtml(p.story)}</div>` : ''}
              ${(status === 'rejected' && p.reject_reason) ? `<div class="rcard-quote" style="color:#B05050;background:#FBEEEE;padding:6px 10px;border-radius:6px;margin-top:6px"><i class="fa-solid fa-circle-exclamation"></i> 駁回原因:${escapeHtml(p.reject_reason)}</div>` : ''}
              <div class="rcard-meta">
                <i class="fa-regular fa-clock"></i>送審 ${formatTime(p.created_at)}
                ${meta ? ` · <i class="fa-regular fa-folder"></i> ${escapeHtml(meta)}` : ''}
              </div>
              <div class="rcard-actions">${actionsHtml}</div>
            </div>
          </div>`;
      }).join('');

      // 綁按鈕
      grid.querySelectorAll('[data-act="approve"]').forEach(b => {
        b.addEventListener('click', () => approveGalleryPost(b.dataset.id, typeFilter));
      });
      grid.querySelectorAll('[data-act="reject"]').forEach(b => {
        b.addEventListener('click', () => rejectGalleryPost(b.dataset.id, typeFilter, { title: b.dataset.title, by: b.dataset.by }));
      });
      grid.querySelectorAll('[data-act="revoke"]').forEach(b => {
        b.addEventListener('click', () => revokeGalleryPost(b.dataset.id, typeFilter));
      });

    } catch (err) {
      console.error(`[${tableLabel}審核載入失敗]`, err);
      grid.innerHTML = `<p class="empty-text" style="grid-column:1/-1">載入失敗: ${escapeHtml(err.message || err)}</p>`;
    }
  }

  async function approveGalleryPost(id, typeFilter) {
    if (!await LohasUI.confirm('確定通過? 通過後將立即顯示在靈感牆')) return;
    const sb = getSb();
    if (!sb) return;

    // reviewed_by / reviewed_at 由伺服器從驗過的身分填,見 admin-write
    try {
      await adminWrite('gallery_posts', 'update',
        { status: 'approved', reviewed_at: new Date().toISOString() }, id);
    } catch (err) { return await LohasUI.alert('通過失敗: ' + err.message); }

    // 立刻從 DOM 移除這張卡
    removeReviewCardFromDOM(id);
    setTimeout(() => {
      loadReviewUploads();
      loadDashboard?.(); refreshReviewCounts?.();
    }, 250);
  }

  async function rejectGalleryPost(id, typeFilter, info) {
    // 改用公版 #rejectModal (跟 design 駁回一致)
    openRejectModal(typeFilter, id, { name: info.title, by: info.by });
  }

  async function revokeGalleryPost(id, typeFilter) {
    if (!await LohasUI.confirm('取消通過? 此貼文將從靈感牆消失,變回待審核')) return;
    const sb = getSb();
    if (!sb) return;

    /* 退回待審核時,伺服器會把 reviewed_by 清成 null(status=pending 的規則)。 */
    try {
      await adminWrite('gallery_posts', 'update',
        { status: 'pending', reviewed_at: null }, id);
    } catch (err) { return await LohasUI.alert('取消失敗: ' + err.message); }

    removeReviewCardFromDOM(id);
    setTimeout(() => {
      loadReviewUploads();
      loadDashboard?.(); refreshReviewCounts?.();
    }, 250);
  }

  // 從 DOM 立刻移除卡片 (動畫消失) - 避免使用者按完按鈕還看到
  function removeReviewCardFromDOM(id) {
    const sels = [
      `.rcard[data-id="${id}"]`,
      `.review-item[data-id="${id}"]`
    ];
    sels.forEach(sel => {
      root.querySelectorAll(sel).forEach(el => {
        el.style.transition = 'opacity .2s, transform .2s';
        el.style.opacity = '0';
        el.style.transform = 'scale(0.95)';
        setTimeout(() => el.remove(), 200);
      });
    });
  }

  function maskName(name) {
    if (!name || name.length <= 1) return name;
    if (name.length === 2) return name[0] + '*';
    return name[0] + '*' + name.slice(-1);
  }

  async function quickApprove(type, id) {
    if (!await LohasUI.confirm('快速通過?')) return;
    const sb = getSb();
    if (!sb) return;

    const tableMap = {
      design: 'engraving_designs',
      photo: 'gallery_posts',
      story: 'gallery_posts'
    };
    const table = tableMap[type];
    if (!table) return;

    /* ⚠ table 是變數(依 type 決定 engraving_designs / gallery_posts)。
       admin-write 的白名單會驗表名,所以傳變數是安全的 ——
       但也因為是變數,grep 字面表名看不到這個寫入點。
       兩張表都必須在白名單裡,少一張這裡就會裂成兩條路。 */
    try {
      await adminWrite(table, 'update',
        { status: 'approved', reviewed_at: new Date().toISOString() }, id);
    } catch (err) { return await LohasUI.alert('通過失敗: ' + err.message); }
    LohasUI.toast('已通過', 'ok');
    loadDashboard(); refreshReviewCounts?.();
  }


  /* =============================================================
     8. 駁回 modal (整合所有審核類型)
     ============================================================= */

  let currentRejectTarget = null;

  function openRejectModal(type, id, info) {
    currentRejectTarget = { type, id };
    const modal = document.getElementById('rejectModal');
    if (info) {
      modal.querySelector('.info-t').textContent = info.name || '';
      const typeLabel = { design: '創作者作品', photo: '會員照片', story: '會員故事' }[type] || '';
      modal.querySelector('.info-m').textContent = `by ${info.by || ''} · ${typeLabel}`;
    }
    document.getElementById('reasonText').value = '';
    document.querySelectorAll('.preset').forEach(x => x.classList.remove('on'));
    modal.classList.add('show');
  }

  function closeReject() {
    document.getElementById('rejectModal').classList.remove('show');
    currentRejectTarget = null;
  }

  async function confirmReject() {
    if (!currentRejectTarget) return;
    const reason = document.getElementById('reasonText').value.trim();
    if (!reason) return await LohasUI.alert('請輸入駁回原因');

    const sb = getSb();
    if (!sb) return;

    // photo 跟 story 都寫到 gallery_posts
    const tableMap = {
      design: 'engraving_designs',
      photo: 'gallery_posts',
      story: 'gallery_posts'
    };
    const table = tableMap[currentRejectTarget.type];
    if (!table) return;

    const targetId = currentRejectTarget.id;
    const targetType = currentRejectTarget.type;

    // table 同上,是變數;reviewed_by 由伺服器填
    try {
      await adminWrite(table, 'update', {
        status: 'rejected',
        reject_reason: reason,
        reviewed_at: new Date().toISOString()
      }, targetId);
    } catch (err) { return await LohasUI.alert('駁回失敗: ' + err.message); }

    // 刻圖駁回 → 通知作者 (兩支:樂活訊息 + 客服對話),失敗不影響駁回
    if (targetType === 'design') {
      try {
        const { data: row } = await sb.from('engraving_designs')
          .select('creator_id, name')
          .eq('id', targetId)
          .single();
        if (row && row.creator_id) {
          await sendRejectNotice(row.creator_id, row.name || '您的刻圖', reason, targetId);
        }
      } catch (notifyErr) {
        console.warn('[駁回通知] 發送失敗(不影響駁回):', notifyErr);
      }
    }

    // 立刻從 DOM 移除這張卡 (避免使用者覺得駁回沒反應)
    const cardSelectors = [
      `.rcard[data-id="${targetId}"]`,
      `.review-item[data-id="${targetId}"]`
    ];
    cardSelectors.forEach(sel => {
      root.querySelectorAll(sel).forEach(el => {
        el.style.transition = 'opacity .2s, transform .2s';
        el.style.opacity = '0';
        el.style.transform = 'scale(0.95)';
        setTimeout(() => el.remove(), 200);
      });
    });

    closeReject();

    // 後台重新整理 (補完整資料)
    setTimeout(() => {
      if (targetType === 'design') loadDesignReview();
      if (targetType === 'photo' || targetType === 'story') loadReviewUploads();
      loadDashboard(); refreshReviewCounts?.();
    }, 250);
  }


  /* =============================================================
     9. 最新消息 (CRUD)
     ============================================================= */

  // ============================================
  // Banner 管理模組
  // ============================================
  const BANNER_POSITIONS = {
    home_main: { label: '首頁主打', aspect: '16:9', multi: true,  size: '建議 1920 × 1080 px',
                 mobileAspect: '4:5', mobileSize: '建議 800 × 1000 px' },
    home_hero: { label: '首頁 Hero', aspect: '16:9', multi: false, size: '建議 1920 × 1080 px',
                 mobileAspect: '4:5', mobileSize: '建議 800 × 1000 px' },
    engraving: { label: '雷刻頁',   aspect: '16:9', multi: false, size: '建議 1920 × 1080 px',
                 mobileAspect: '4:5', mobileSize: '建議 800 × 1000 px' },
    market:    { label: '刻圖市集頁',   aspect: '16:9', multi: false, size: '建議 1920 × 1080 px',
                 mobileAspect: '4:5', mobileSize: '建議 800 × 1000 px' },
    gallery:   { label: '靈感分享牆', aspect: '16:9', multi: false, size: '建議 1920 × 1080 px',
                 mobileAspect: '4:5', mobileSize: '建議 800 × 1000 px' }
  };

  let BannerState = {
    currentPos: 'home_main',
    list: [],
    editing: null,        // 當前編輯中的 banner
    imageFile: null,
    imageBase64: null,
    existingImageUrl: null,
    // 手機版圖
    imageMobileFile: null,
    imageMobileBase64: null,
    existingImageMobileUrl: null,
    removeMobileImage: false   // 標記是否要在 save 時清掉資料庫的 image_url_mobile
  };

  async function loadBannerModule() {
    bindBannerEvents();
    await loadBannerList('home_main');
  }

  function bindBannerEvents() {
    // tab 切換
    document.querySelectorAll('.banner-tab').forEach(tab => {
      if (tab.dataset.bannerBound) return;
      tab.dataset.bannerBound = '1';
      tab.addEventListener('click', async () => {
        document.querySelectorAll('.banner-tab').forEach(t => t.classList.remove('on'));
        tab.classList.add('on');
        const pos = tab.dataset.pos;
        await loadBannerList(pos);
      });
    });

    // modal close
    const closeBtn = document.getElementById('bannerModalClose');
    if (closeBtn && !closeBtn.dataset.bound) {
      closeBtn.dataset.bound = '1';
      closeBtn.addEventListener('click', closeBannerModal);
    }
    const cancelBtn = document.getElementById('bmCancelBtn');
    if (cancelBtn && !cancelBtn.dataset.bound) {
      cancelBtn.dataset.bound = '1';
      cancelBtn.addEventListener('click', closeBannerModal);
    }
    const overlay = document.getElementById('bannerEditModal');
    if (overlay && !overlay.dataset.bound) {
      overlay.dataset.bound = '1';
      overlay.addEventListener('click', e => {
        if (e.target.id === 'bannerEditModal') closeBannerModal();
      });
    }

    // save / delete
    const saveBtn = document.getElementById('bmSaveBtn');
    if (saveBtn && !saveBtn.dataset.bound) {
      saveBtn.dataset.bound = '1';
      saveBtn.addEventListener('click', saveBanner);
    }
    const delBtn = document.getElementById('bmDeleteBtn');
    if (delBtn && !delBtn.dataset.bound) {
      delBtn.dataset.bound = '1';
      delBtn.addEventListener('click', deleteBanner);
    }

    // 圖片上傳 (img-upload-wrap 風格)
    const wrap = document.getElementById('bmImageWrap');
    const preview = document.getElementById('bmImagePreview');
    const input = wrap?.querySelector('.img-upload-input');
    console.log('[Banner img bind]', { wrap: !!wrap, preview: !!preview, input: !!input, bound: wrap?.dataset?.bound });

    if (wrap && !wrap.dataset.bound) {
      wrap.dataset.bound = '1';
      preview?.addEventListener('click', () => {
        console.log('[Banner preview clicked]', !!input);
        input?.click();
      });

      input?.addEventListener('change', async e => {
        console.log('[Banner input change]', e.target.files?.length);

        // 依當前 position 套用 aspectRatio
        const cfg = BANNER_POSITIONS[BannerState.currentPos];
        let aspectRatio = 16/9;
        if (cfg.aspect === '21:9') aspectRatio = 21/9;

        let finalFile = file;
        if (window.LohasCropper) {
          const cropped = await window.LohasCropper.crop(file, {
            aspectRatio: aspectRatio,
            title: '裁切 Banner · ' + cfg.aspect
          });
          if (!cropped) { input.value = ''; return; }
          finalFile = cropped;
        }
        BannerState.imageFile = finalFile;
        const reader = new FileReader();
        reader.onload = ev => {
          BannerState.imageBase64 = ev.target.result;
          preview.innerHTML = '<img src="' + ev.target.result + '" alt="" />';
        };
        reader.readAsDataURL(finalFile);
        input.value = '';
      });
    }
  }

  async function loadBannerList(position) {
    BannerState.currentPos = position;
    const wrap = document.getElementById('bannerListWrap');
    if (!wrap) return;
    wrap.innerHTML = '<div class="empty-state">載入中...</div>';

    const sb = window.LohasSupabase?.getClient?.();
    if (!sb) { wrap.innerHTML = '<div class="empty-state">Supabase 未連線</div>'; return; }

    const { data, error } = await sb.from('banners')
      .select('*')
      .eq('position', position)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false });

    if (error) {
      wrap.innerHTML = '<div class="empty-state">載入失敗: ' + escapeHtml(error.message) + '</div>';
      return;
    }
    BannerState.list = data || [];
    renderBannerList();
  }

  function renderBannerList() {
    const wrap = document.getElementById('bannerListWrap');
    if (!wrap) return;
    const cfg = BANNER_POSITIONS[BannerState.currentPos];
    const list = BannerState.list;

    // 單張位置:已有 1 張時不再顯示「新增」——
    // 例外(2026-10-22):現有的都設了排程,就可以再加一張,用來預排下一檔
    // (前台單張位置取「時間內、排序最前」的那一張)
    const showAdd = cfg.multi || list.length === 0 ||
      list.every(b => b.start_at || b.end_at);

    /* 新增鈕在頁首右上(admin-portal.html 的 #bannerAddBtn),
       不在 wrap 裡,所以點擊不走下面 wrap 的事件委派,在這裡另外綁一次。 */
    const addBtn = document.getElementById('bannerAddBtn');
    if (addBtn) {
      addBtn.style.display = showAdd ? '' : 'none';
      if (!addBtn.dataset.bound) {
        addBtn.dataset.bound = '1';
        addBtn.addEventListener('click', () => openBannerEdit(null));
      }
    }

    if (list.length === 0) {
      wrap.innerHTML = `
        <div style="background:#FAF7F2;border:1px dashed #C9B98C;border-radius:10px;padding:40px 20px;text-align:center;color:var(--lohas-mute)">
          <i class="fa-regular fa-image" style="font-size:36px;opacity:0.4;display:block;margin-bottom:14px"></i>
          <p style="font-size:13px;letter-spacing:0.5px;margin:0 0 8px">尚未設定「${cfg.label}」Banner</p>
          <p style="font-size:11px;color:var(--lohas-mute);margin:0">${cfg.size} · 按右上「新增 Banner」</p>
        </div>`;
    } else {
      const cards = list.map(b => {
        const img = b.image_url
          ? `<div style="aspect-ratio:${cfg.aspect.replace(':','/')};background:url('${escapeHtml(b.image_url)}') center/cover;border-radius:8px"></div>`
          : `<div style="aspect-ratio:${cfg.aspect.replace(':','/')};background:#F4F1EC;border-radius:8px;display:flex;align-items:center;justify-content:center;color:#9D7E3F"><i class="fa-regular fa-image" style="font-size:32px"></i></div>`;
        /* 狀態跟前台的實際顯示一致(含排程,2026-10-22) */
        const live = bannerLiveState(b);
        const status = live === 'live'
          ? '<span class="creator-card-tag featured" style="background:#E8F5E0;color:#3D6B1E"><i class="fa-solid fa-eye"></i> 啟用中' +
              (b.end_at ? '(至 ' + fmtSched(b.end_at) + ')' : '') + '</span>'
          : live === 'scheduled'
          ? '<span class="creator-card-tag" style="background:#FFF4DC;color:#8A6200"><i class="fa-regular fa-clock"></i> 排程中 · ' +
              fmtSched(b.start_at) + ' 上架' + (b.end_at ? '、' + fmtSched(b.end_at) + ' 下架' : '') + '</span>'
          : live === 'ended'
          ? '<span class="creator-card-tag" style="background:#EEE;color:#888"><i class="fa-regular fa-clock"></i> 已結束(' + fmtSched(b.end_at) + ')</span>'
          : '<span class="creator-card-tag" style="background:#EEE;color:#888"><i class="fa-regular fa-eye-slash"></i> 已停用</span>';
        const mobileTag = b.image_url_mobile
          ? '<span class="creator-card-tag" style="background:#E8F0F8;color:#2A5A8C"><i class="fa-solid fa-mobile-screen"></i> 含手機圖</span>'
          : '';

        return `
          <div class="banner-card" style="background:#fff;border:1px solid var(--lohas-line);border-radius:12px;padding:14px;display:grid;grid-template-columns:180px 1fr auto;gap:16px;align-items:center;margin-bottom:12px" data-id="${escapeHtml(b.id)}">
            <div>${img}</div>
            <div style="min-width:0">
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:6px">
                ${status}
                ${mobileTag}
                ${cfg.multi ? `<span class="creator-card-tag">順序 ${b.sort_order || 0}</span>` : ''}
              </div>
              <div style="font-size:14px;font-weight:600;color:var(--lohas-brown);margin-bottom:4px">${escapeHtml(b.title || '(未填標題)')}</div>
              <div style="font-size:12px;color:var(--lohas-mute);margin-bottom:6px">${escapeHtml(b.subtitle || '')}</div>
              ${b.link_url ? `<div style="font-size:11px;color:var(--lohas-mute);font-family:monospace">→ ${escapeHtml(b.link_url)}</div>` : ''}
            </div>
            <div class="creator-card-actions" style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;align-items:center">
              <button class="btn" data-banner-edit-id="${escapeHtml(b.id)}"><i class="fa-regular fa-pen-to-square"></i>編輯</button>
              ${b.is_active
                ? `<button class="btn warn" data-banner-hide-id="${escapeHtml(b.id)}"><i class="fa-solid fa-eye-slash"></i>隱藏</button>`
                : `<button class="btn" data-banner-show-id="${escapeHtml(b.id)}"><i class="fa-solid fa-eye"></i>顯示</button>`}
              <button class="btn danger" data-banner-delete-id="${escapeHtml(b.id)}"><i class="fa-regular fa-trash-can"></i>刪除</button>
            </div>
          </div>`;
      }).join('');

      wrap.innerHTML = cards;
    }

    // event delegation: 綁在 wrap 上,只綁一次
    if (!wrap.dataset.delegationBound) {
      wrap.dataset.delegationBound = '1';
      wrap.addEventListener('click', (e) => {
        const editEl = e.target.closest('[data-banner-edit-id]');
        if (editEl) {
          console.log('[Banner] edit clicked', editEl.dataset.bannerEditId);
          openBannerEdit(editEl.dataset.bannerEditId);
          return;
        }
        const hideEl = e.target.closest('[data-banner-hide-id]');
        if (hideEl) {
          toggleBannerActive(hideEl.dataset.bannerHideId, false);
          return;
        }
        const showEl = e.target.closest('[data-banner-show-id]');
        if (showEl) {
          toggleBannerActive(showEl.dataset.bannerShowId, true);
          return;
        }
        const delEl = e.target.closest('[data-banner-delete-id]');
        if (delEl) {
          deleteBannerById(delEl.dataset.bannerDeleteId);
          return;
        }
      });
    }
  }

  // 切換 banner is_active
  async function toggleBannerActive(id, active) {
    const sb = getSb();
    if (!sb) return;
    try {
      const { error } = await (async () => {
        try { await adminWrite('banners', 'update', { is_active: active }, id); return {}; }
        catch (e) { return { error: e }; }
      })();
      if (error) { await LohasUI.alert('更新失敗: ' + error.message); return; }
      await loadBannerList(BannerState.currentPos);
    } catch (err) {
      await LohasUI.alert('更新失敗: ' + err.message);
    }
  }

  // 直接從列表刪 banner
  async function deleteBannerById(id) {
    const b = BannerState.list.find(x => String(x.id) === String(id));
    const label = b ? (b.title || '(未填標題)') : '';
    if (!await LohasUI.confirm('確定刪除「' + label + '」?\n\n此動作無法復原。')) return;
    const sb = getSb();
    if (!sb) return;
    try {
      const { error } = await (async () => {
        try { await adminWrite('banners', 'delete', null, id); return {}; }
        catch (e) { return { error: e }; }
      })();
      if (error) { await LohasUI.alert('刪除失敗: ' + error.message); return; }
      await loadBannerList(BannerState.currentPos);
    } catch (err) {
      await LohasUI.alert('刪除失敗: ' + err.message);
    }
  }

  // 保留 global wrapper 給之前 inline 用過的程式碼相容
  window.openBannerNew = () => openBannerEdit(null);
  window.openBannerEdit = (id) => openBannerEdit(id);

  /* ===== Banner 排程的小工具(2026-10-22)=====
     datetime-local 吃的是「本地時間、沒有時區」的字串(YYYY-MM-DDTHH:mm),
     資料庫存 timestamptz。後台都在台灣,本地時間就是台灣時間。 */
  function isoToLocalInput(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
           'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function localInputToIso(v) {
    if (!v) return null;
    const d = new Date(v);              // 沒有時區的字串 → 當成本地時間
    return isNaN(d.getTime()) ? null : d.toISOString();
  }
  function syncBannerSched() {
    const on = document.getElementById('bmSchedOn')?.checked;
    const f = document.getElementById('bmSchedFields');
    const h = document.getElementById('bmSchedHint');
    if (f) f.hidden = !on;
    if (h) h.hidden = !on;
  }
  function fmtSched(iso) {
    const d = new Date(iso);
    const p = n => String(n).padStart(2, '0');
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  /* 這張 Banner 現在在前台看不看得到,與前台的條件一致:
     is_active 而且 start_at <= 現在 < end_at(空的那一端不限)。 */
  function bannerLiveState(b) {
    const now = Date.now();
    if (!b.is_active) return 'off';
    if (b.start_at && new Date(b.start_at).getTime() > now) return 'scheduled';
    if (b.end_at && new Date(b.end_at).getTime() <= now) return 'ended';
    return 'live';
  }

  function openBannerEdit(id) {
    const modal = document.getElementById('bannerEditModal');
    if (!modal) return;

    BannerState.editing = id ? BannerState.list.find(b => b.id === id) : null;
    BannerState.imageFile = null;
    BannerState.imageBase64 = null;
    BannerState.existingImageUrl = null;
    // 重置手機圖 state
    BannerState.imageMobileFile = null;
    BannerState.imageMobileBase64 = null;
    BannerState.existingImageMobileUrl = null;
    BannerState.removeMobileImage = false;

    const cfg = BANNER_POSITIONS[BannerState.currentPos];
    document.getElementById('bannerModalTitle').textContent =
      (BannerState.editing ? '編輯' : '新增') + ' Banner — ' + cfg.label;
    // 注意:bmImageHint / bmAspectHint 都在 wrap 內,下方 wrapEl.innerHTML 會整個重寫,
    // 所以這裡先不設文字,等 wrapEl.innerHTML 重建時一起放正確的 hint。
    // 為了避免第二次打開時 element 已被刪掉導致 throw,改用條件設定。
    const _bmImageHint = document.getElementById('bmImageHint');
    if (_bmImageHint) _bmImageHint.textContent = '建議比例 ' + cfg.aspect + ' · ' + cfg.size;

    // 同步 aspect 到 wrap (給 cropper 用)
    const wrap = document.getElementById('bmImageWrap');
    if (wrap) wrap.dataset.aspect = cfg.aspect;

    // 顯隱排序 row
    document.getElementById('bmSortRow').style.display = cfg.multi ? '' : 'none';
    document.getElementById('bmDeleteBtn').style.display = BannerState.editing ? '' : 'none';

    // 填欄位
    const b = BannerState.editing || {};
    document.getElementById('bmTitle').value = b.title || '';
    document.getElementById('bmSubtitle').value = b.subtitle || '';
    document.getElementById('bmCtaText').value = b.cta_text || '';
    document.getElementById('bmLinkUrl').value = b.link_url || '';
    document.getElementById('bmIsActive').checked = b.is_active !== false;
    document.getElementById('bmSortOrder').value = b.sort_order != null ? b.sort_order : 0;

    // 排程(2026-10-22):有任一個時間就把開關打開
    const schedOn = document.getElementById('bmSchedOn');
    if (schedOn) {
      schedOn.checked = !!(b.start_at || b.end_at);
      document.getElementById('bmStartAt').value = isoToLocalInput(b.start_at);
      document.getElementById('bmEndAt').value = isoToLocalInput(b.end_at);
      syncBannerSched();
      if (!schedOn.dataset.bound) {
        schedOn.dataset.bound = '1';
        schedOn.addEventListener('change', syncBannerSched);
      }
    }

    // ====== 桌機版圖片上傳 ======
    const wrapEl = document.getElementById('bmImageWrap');
    if(wrapEl){
      const imgHtml = b.image_url
        ? '<img src="' + escapeHtml(b.image_url) + '" alt="" />'
        : '<span class="img-upload-placeholder"><i class="fa-solid fa-image"></i> 點擊上傳 (' + cfg.aspect + ')</span>';

      wrapEl.innerHTML =
        '<div class="img-upload-preview" id="bmImagePreview">' + imgHtml + '</div>' +
        '<input type="file" accept="image/*" class="img-upload-input">' +
        '<p class="editor-hint" id="bmImageHint">建議比例 ' + cfg.aspect + ' · ' + cfg.size + '</p>';

      BannerState.existingImageUrl = b.image_url || null;

      const newPreview = wrapEl.querySelector('.img-upload-preview');
      const newInput = wrapEl.querySelector('.img-upload-input');

      newPreview.addEventListener('click', () => newInput.click());

      newInput.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if(!file) return;

        // 用裁切器
        let aspectRatio = 16/9;
        if(cfg.aspect === '21:9') aspectRatio = 21/9;
        if(cfg.aspect === '16:7') aspectRatio = 16/7;

        let finalFile = file;
        if(window.LohasCropper){
          const cropped = await window.LohasCropper.crop(file, {
            aspectRatio: aspectRatio,
            title: '裁切 Banner · ' + cfg.aspect
          });
          if(!cropped){ newInput.value = ''; return; }
          finalFile = cropped;
        }
        BannerState.imageFile = finalFile;

        const reader = new FileReader();
        reader.onload = ev => {
          BannerState.imageBase64 = ev.target.result;
          newPreview.innerHTML = '<img src="' + ev.target.result + '" alt="" />';
        };
        reader.readAsDataURL(finalFile);
        newInput.value = '';
      });
    }

    // ====== 手機版圖片上傳 (依 position 不同,動態 aspect,選填) ======
    const mobileAspect = cfg.mobileAspect || '4:5';
    const mobileSize = cfg.mobileSize || '建議 800 × 1000 px';
    // 解析 aspect 字串為數字 (給 cropper 用)
    const mobileAspectParts = mobileAspect.split(':').map(Number);
    const mobileAspectRatio = mobileAspectParts[0] / mobileAspectParts[1];

    const wrapMobile = document.getElementById('bmImageMobileWrap');
    if(wrapMobile){
      // 同步 aspect 到 wrap (給樣式用)
      wrapMobile.dataset.aspect = mobileAspect;

      const imgHtmlMobile = b.image_url_mobile
        ? '<img src="' + escapeHtml(b.image_url_mobile) + '" alt="" />'
        : '<span class="img-upload-placeholder"><i class="fa-solid fa-mobile-screen"></i> 點擊上傳 (' + mobileAspect + ')</span>';

      wrapMobile.innerHTML =
        '<div class="img-upload-preview" id="bmImageMobilePreview">' + imgHtmlMobile + '</div>' +
        '<button type="button" class="img-upload-clear" id="bmImageMobileClearBtn" aria-label="移除手機版圖" style="display:' + (b.image_url_mobile ? 'flex' : 'none') + '"><i class="fa-solid fa-xmark"></i></button>' +
        '<input type="file" accept="image/*" class="img-upload-input">' +
        '<p class="editor-hint" id="bmImageMobileHint">選填 · 建議比例 ' + mobileAspect + ' · ' + mobileSize + ' · 未上傳時手機版會用上方桌機版圖</p>';

      BannerState.existingImageMobileUrl = b.image_url_mobile || null;

      const newPreviewM = wrapMobile.querySelector('.img-upload-preview');
      const newInputM = wrapMobile.querySelector('.img-upload-input');
      const newClearM = wrapMobile.querySelector('#bmImageMobileClearBtn');

      newPreviewM.addEventListener('click', () => newInputM.click());

      newInputM.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if(!file) return;

        let finalFile = file;
        if(window.LohasCropper){
          const cropped = await window.LohasCropper.crop(file, {
            aspectRatio: mobileAspectRatio,
            title: '裁切 Banner (手機版) · ' + mobileAspect
          });
          if(!cropped){ newInputM.value = ''; return; }
          finalFile = cropped;
        }
        BannerState.imageMobileFile = finalFile;
        BannerState.removeMobileImage = false;

        const reader = new FileReader();
        reader.onload = ev => {
          BannerState.imageMobileBase64 = ev.target.result;
          newPreviewM.innerHTML = '<img src="' + ev.target.result + '" alt="" />';
          if(newClearM) newClearM.style.display = 'flex';
        };
        reader.readAsDataURL(finalFile);
        newInputM.value = '';
      });

      // 點叉叉移除手機版圖
      if(newClearM){
        newClearM.addEventListener('click', async (e) => {
          e.stopPropagation();
          if(!await LohasUI.confirm('確定移除手機版圖?移除後,手機版會用桌機版圖顯示。')) return;
          BannerState.imageMobileFile = null;
          BannerState.imageMobileBase64 = null;
          BannerState.removeMobileImage = true;
          newPreviewM.innerHTML = '<span class="img-upload-placeholder"><i class="fa-solid fa-mobile-screen"></i> 點擊上傳 (' + mobileAspect + ')</span>';
          newClearM.style.display = 'none';
        });
      }
    }

    document.getElementById('bmHint').textContent = '';
    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
  }

  function closeBannerModal() {
    const modal = document.getElementById('bannerEditModal');
    if (modal) modal.style.display = 'none';
    document.body.style.overflow = '';
    // 保險:清掉任何可能殘留的全屏遮罩(cropper modal、舊 overlay)
    document.body.style.pointerEvents = '';
    document.body.style.removeProperty('pointer-events');
    // 若 cropper modal 還留在 is-open,強制關掉
    const cropModal = document.querySelector('.lohas-crop-modal.is-open');
    if (cropModal) {
      cropModal.classList.remove('is-open');
      cropModal.setAttribute('inert', '');
    }
    console.log('[Banner] modal closed, body styles reset');
  }

  async function saveBanner() {
    const sb = window.LohasSupabase?.getClient?.();
    if (!sb) return;
    const hint = document.getElementById('bmHint');
    const SUPABASE_BUCKET = window.LohasSupabase?.CONFIG?.STORAGE_BUCKET || 'gallery-uploads';

    hint.style.color = 'var(--lohas-mute)';
    hint.textContent = '儲存中...';

    let imageUrl = BannerState.existingImageUrl;
    let imageUrlMobile = BannerState.existingImageMobileUrl;

    // 有新桌機圖 → 上傳
    if (BannerState.imageFile) {
      try {
        hint.textContent = '上傳圖片中...';
        const ext = (BannerState.imageFile.name || '').split('.').pop()?.toLowerCase() || 'jpg';
        const filePath = `banners/${BannerState.currentPos}-${Date.now()}.${ext}`;
        const { error: upErr } = await sb.storage.from(SUPABASE_BUCKET)
          .upload(filePath, BannerState.imageFile, { cacheControl: '3600', upsert: false });
        if (upErr) { hint.style.color = 'var(--status-rejected)'; hint.textContent = '圖片上傳失敗: ' + upErr.message; return; }
        const { data: urlData } = sb.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
        imageUrl = urlData.publicUrl;
      } catch (err) {
        hint.style.color = 'var(--status-rejected)';
        hint.textContent = '上傳例外: ' + (err.message || err);
        return;
      }
    }

    // 有新手機圖 → 上傳
    if (BannerState.imageMobileFile) {
      try {
        hint.textContent = '上傳手機版圖片中...';
        const ext = (BannerState.imageMobileFile.name || '').split('.').pop()?.toLowerCase() || 'jpg';
        const filePath = `banners/${BannerState.currentPos}-mobile-${Date.now()}.${ext}`;
        const { error: upErr } = await sb.storage.from(SUPABASE_BUCKET)
          .upload(filePath, BannerState.imageMobileFile, { cacheControl: '3600', upsert: false });
        if (upErr) { hint.style.color = 'var(--status-rejected)'; hint.textContent = '手機版圖上傳失敗: ' + upErr.message; return; }
        const { data: urlData } = sb.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
        imageUrlMobile = urlData.publicUrl;
      } catch (err) {
        hint.style.color = 'var(--status-rejected)';
        hint.textContent = '手機版上傳例外: ' + (err.message || err);
        return;
      }
    }

    // 標記要移除手機圖 → 清為 null
    if (BannerState.removeMobileImage) {
      imageUrlMobile = null;
    }

    const payload = {
      position: BannerState.currentPos,
      image_url: imageUrl,
      image_url_mobile: imageUrlMobile,
      title: document.getElementById('bmTitle').value.trim() || null,
      subtitle: document.getElementById('bmSubtitle').value.trim() || null,
      cta_text: document.getElementById('bmCtaText').value.trim() || null,
      link_url: document.getElementById('bmLinkUrl').value.trim() || null,
      is_active: document.getElementById('bmIsActive').checked,
      sort_order: Number(document.getElementById('bmSortOrder').value) || 0
    };

    /* 排程(2026-10-22):開關關著 = 兩個時間都清掉(回到「勾了就顯示」)。 */
    const schedOn = document.getElementById('bmSchedOn')?.checked;
    payload.start_at = schedOn ? localInputToIso(document.getElementById('bmStartAt').value) : null;
    payload.end_at   = schedOn ? localInputToIso(document.getElementById('bmEndAt').value) : null;
    if (schedOn && !payload.start_at && !payload.end_at) {
      hint.style.color = 'var(--status-rejected)';
      hint.textContent = '已打開排程,請至少填開始或結束時間';
      return;
    }
    if (payload.start_at && payload.end_at && payload.end_at <= payload.start_at) {
      hint.style.color = 'var(--status-rejected)';
      hint.textContent = '結束時間要晚於開始時間';
      return;
    }

    hint.textContent = '寫入資料庫...';
    let error;
    /* 走 admin-write —— banners 的 anon 政策是無條件放行,
       任何人都能改掉首頁主視覺。理由見 adminWrite 上面那段。 */
    try {
      if (BannerState.editing) {
        await adminWrite('banners', 'update', payload, BannerState.editing.id);
      } else {
        await adminWrite('banners', 'insert', payload);
      }
    } catch (e) { error = e; }

    if (error) {
      hint.style.color = 'var(--status-rejected)';
      hint.textContent = '儲存失敗: ' + error.message;
      return;
    }

    hint.style.color = 'var(--status-approved)';
    hint.textContent = '✓ 已儲存';
    setTimeout(() => {
      closeBannerModal();
      loadBannerList(BannerState.currentPos);
    }, 600);
  }

  async function deleteBanner() {
    if (!BannerState.editing) return;
    if (!await LohasUI.confirm('確定刪除這個 Banner?')) return;
    const sb = window.LohasSupabase?.getClient?.();
    const { error } = await (async () => {
      try { await adminWrite('banners', 'delete', null, BannerState.editing.id); return {}; }
      catch (e) { return { error: e }; }
    })();
    if (error) { await LohasUI.alert('刪除失敗: ' + error.message); return; }
    closeBannerModal();
    loadBannerList(BannerState.currentPos);
  }


  async function loadNews() {
    const tbody = root.querySelector('.content-page[data-page="cm-news"] .news-table tbody');
    if (!tbody) return;

    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:40px">載入中...</td></tr>';

    const sb = getSb();
    if (!sb) return;

    try {
      // 走 admin-read:anon 讀不到草稿(2026-10-12 收掉 news 的全開讀取)
      const { data, error } = await window.LohasAdminReadRows('news', [],
        { orders: [{ col: 'created_at', ascending: false }] });

      if (error) {
        tbody.innerHTML = `<tr><td colspan="5">載入失敗: ${escapeHtml(error.message)}</td></tr>`;
        return;
      }

      const items = data || [];

      // 更新「共 N 篇」
      const infoEl = root.querySelector('#newsFilterInfo');
      if (infoEl) infoEl.innerHTML = `共 <b>${items.length}</b> 篇`;
      const filterInfo = root.querySelector('.content-page[data-page="cm-news"] .filter-info b');
      if (filterInfo) filterInfo.textContent = items.length;

      if (items.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:40px;color:var(--lohas-mute)">尚未建立任何消息</td></tr>';
        return;
      }

      const categoryLabels = {
        announcement: '系統公告',
        event: '活動優惠',
        creator: '創作者公告'
      };

      tbody.innerHTML = items.map(n => {
        const status = n.status;
        let statusHtml;
        if (status === 'published') {
          statusHtml = '<span class="news-status published"><i class="fa-solid fa-circle-check"></i>已發布</span>';
        } else if (status === 'scheduled') {
          const sd = n.scheduled_at ? new Date(n.scheduled_at).toLocaleDateString('zh-TW') : '';
          statusHtml = `<span class="news-status scheduled"><i class="fa-regular fa-clock"></i>已排程 ${sd}</span>`;
        } else {
          statusHtml = '<span class="news-status draft">草稿</span>';
        }

        const dateStr = n.published_at
          ? new Date(n.published_at).toLocaleDateString('zh-TW').replace(/\//g, '.')
          : '—';

        return `
          <tr>
            <td>${escapeHtml(n.title)}</td>
            <td>${escapeHtml(categoryLabels[n.category] || n.category)}</td>
            <td>${statusHtml}</td>
            <td>${dateStr}</td>
            <td>
              <div class="news-actions">
                <button data-act="edit-news" data-id="${n.id}" title="編輯"><i class="fa-regular fa-pen-to-square"></i></button>
                <button data-act="view-news" data-id="${n.id}" title="預覽"><i class="fa-regular fa-eye"></i></button>
                <button data-act="delete-news" data-id="${n.id}" title="刪除"><i class="fa-regular fa-trash-can"></i></button>
              </div>
            </td>
          </tr>`;
      }).join('');

      // 綁定按鈕
      tbody.querySelectorAll('[data-act="delete-news"]').forEach(btn => {
        btn.addEventListener('click', () => deleteNews(btn.dataset.id));
      });
      tbody.querySelectorAll('[data-act="edit-news"]').forEach(btn => {
        btn.addEventListener('click', () => LohasUI.alert('編輯消息 (待實作 modal)'));
      });
      tbody.querySelectorAll('[data-act="view-news"]').forEach(btn => {
        btn.addEventListener('click', () => LohasUI.alert('預覽消息 (待實作)'));
      });

    } catch (err) {
      console.error('[載入消息失敗]', err);
    }
  }

  async function deleteNews(id) {
    if (!await LohasUI.confirm('確定刪除這則消息?')) return;
    const sb = getSb();
    if (!sb) return;
      const { error } = await (async () => {
        try { await adminWrite('news', 'delete', null, id); return {}; }
        catch (e) { return { error: e }; }
      })();
    if (error) return await LohasUI.alert('刪除失敗: ' + error.message);
    loadNews();
  }

  async function createNews() {
    const title = await LohasUI.prompt('消息標題:');
    if (!title) return;
    const category = await LohasUI.prompt('分類 (announcement / event / creator):', 'announcement');
    if (!category) return;

    const sb = getSb();
    if (!sb) return;

    /* ⚠ 不再送 author_id —— 那是「誰建的」,由伺服器用驗過的身分填。
       State.member 來自 localStorage,前端送等於作者欄可以偽造。 */
    try {
      await adminWrite('news', 'insert', {
        title: title.trim(),
        category: category.trim(),
        status: 'draft',
      });
    } catch (e) { return await LohasUI.alert('建立失敗: ' + (e.message || e)); }
    LohasUI.toast('已建立草稿', 'ok');
    loadNews();
  }


  /* =============================================================
     10. 審核 tabs / preset / Modal 操作
     ============================================================= */

  function bindReviewTabs() {
    root.querySelectorAll('.rtab').forEach(t => {
      t.addEventListener('click', () => {
        root.querySelectorAll('.rtab').forEach(x => x.classList.remove('on'));
        t.classList.add('on');
      });
    });
  }

  function bindRejectModal() {
    document.getElementById('cancelReject')?.addEventListener('click', closeReject);
    document.getElementById('closeRejectX')?.addEventListener('click', closeReject);
    document.getElementById('confirmReject')?.addEventListener('click', confirmReject);

    const modal = document.getElementById('rejectModal');
    // 點背景不關閉 (避免誤觸,只能點 X 或 ESC)

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && modal?.classList.contains('show')) closeReject();
    });

    document.querySelectorAll('.preset').forEach(p => {
      p.addEventListener('click', () => {
        document.querySelectorAll('.preset').forEach(x => x.classList.remove('on'));
        p.classList.add('on');
        document.getElementById('reasonText').value = p.dataset.text;
      });
    });
  }


  /* =============================================================
     11. 登出
     ============================================================= */

  function bindLogout() {
    document.getElementById('logout-btn')?.addEventListener('click', async () => {
      if (!await LohasUI.confirm('確定要登出?')) return;
      Auth.logout();
    });

    // 新增消息按鈕
    document.getElementById('btnCreateNews')?.addEventListener('click', createNews);
  }


  /* =============================================================
     12. Init
     ============================================================= */

  async function init() {
    const isAdmin = await verifyAdmin();
    if (!isAdmin) return;

    applyAdminUI();
    bindNav();
    bindReviewTabs();
    bindRejectModal();
    bindUserFilters();
    bindLogout();

    // 填入今天日期
    fillDashboardDate();

    // 漢堡選單
    bindMobileMenu();

    // 預設開 dashboard
    loadDashboard(); refreshReviewCounts?.();
  }

  function bindMobileMenu() {
    // 1. 從 sidebar 動態複製 nav 結構到 drawer-body
    syncDrawerFromSidebar();

    // 2. 綁開關
    const burger = document.getElementById('adMobileBurger');
    const closeBtn = document.getElementById('adDrawerClose');
    const overlay = document.getElementById('adDrawerOverlay');
    const drawer = document.getElementById('adDrawer');

    if (burger && drawer && overlay) {
      burger.addEventListener('click', () => {
        drawer.classList.add('is-open');
        overlay.classList.add('is-open');
        document.body.style.overflow = 'hidden';
      });
      const closeIt = () => {
        drawer.classList.remove('is-open');
        overlay.classList.remove('is-open');
        document.body.style.overflow = '';
      };
      closeBtn?.addEventListener('click', closeIt);
      overlay.addEventListener('click', closeIt);

      // 點 drawer 內 nav 也關
      drawer.querySelectorAll('.drawer-item[data-page]').forEach(item => {
        item.addEventListener('click', () => {
          goTo(item.dataset.page);
          closeIt();
        });
      });
    }
  }

  // 把 sidebar 的 nav-section 動態 mirror 到 drawer-body
  function syncDrawerFromSidebar() {
    const drawerBody = document.getElementById('adDrawerBody');
    const sidebar = root.querySelector('.sidebar');
    if (!drawerBody || !sidebar) return;

    let html = '';
    sidebar.querySelectorAll('.nav-section').forEach(sec => {
      const label = sec.querySelector('.nav-section-label')?.textContent?.trim() || '';
      let groupHtml = `<div class="drawer-group">`;
      if (label) groupHtml += `<div class="drawer-group-label">${escapeHtml(label)}</div>`;

      sec.querySelectorAll('.nav-link[data-page]').forEach(link => {
        const page = link.dataset.page;
        const isOn = link.classList.contains('on');
        const iconEl = link.querySelector('i');
        const iconCls = iconEl?.className || 'fa-regular fa-circle';
        const text = link.querySelector('span')?.textContent?.trim() || '';
        const badge = link.querySelector('.badge');
        const badgeHtml = badge
          ? `<span class="drawer-badge" data-page-badge="${page}" data-count="${badge.textContent || '0'}">${escapeHtml(badge.textContent || '0')}</span>`
          : '';

        groupHtml += `
          <button class="drawer-item ${isOn ? 'on' : ''}" data-page="${page}">
            <i class="${iconCls}"></i>
            <span>${escapeHtml(text)}</span>
            ${badgeHtml}
            <i class="fa-solid fa-chevron-right drawer-arrow"></i>
          </button>`;
      });

      groupHtml += '</div>';
      html += groupHtml;
    });

    // 加最後一組: 登出
    html += `
      <div class="drawer-group">
        <button class="drawer-item drawer-logout" data-action="logout">
          <i class="fa-solid fa-arrow-right-from-bracket"></i>
          <span>登出</span>
          <i class="fa-solid fa-chevron-right drawer-arrow"></i>
        </button>
      </div>`;

    drawerBody.innerHTML = html;

    // 綁登出事件
    drawerBody.querySelector('[data-action="logout"]')?.addEventListener('click', async () => {
      if (!await LohasUI.confirm('確定要登出?')) return;
      if (window.LohasAuth?.logout) window.LohasAuth.logout();
      window.location.href = 'index.html';
    });
  }

  // 同步 active 狀態 (goTo 時呼叫)
  function syncDrawerActive(page) {
    const drawer = document.getElementById('adDrawer');
    if (!drawer) return;
    drawer.querySelectorAll('.drawer-item').forEach(item => {
      item.classList.toggle('on', item.dataset.page === page);
    });
  }

  // 同步 badge 數字 (refreshReviewCounts 後呼叫)
  function syncDrawerBadge(page, count) {
    const el = document.querySelector(`[data-page-badge="${page}"]`);
    if (!el) return;
    el.textContent = String(count);
    el.dataset.count = String(count);
  }

  function fillDashboardDate() {
    const el = document.getElementById('dashboardDate');
    if (!el) return;
    const now = new Date();
    const weekdays = ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'];
    el.textContent = `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 · ${weekdays[now.getDay()]}`;
  }

  document.addEventListener('DOMContentLoaded', init);


  /* =============================================================
     Export
     ============================================================= */

  window.LohasAdmin = {
    State,
    goTo,
    loadUsers,
    loadDashboard,
    loadDesignReview,
    loadNews,
    promoteToCreator,
    suspendUser,
    restoreUser,
    createNews,
    applyFilters,
    initAdminUpload,
    loadAdminUploadHistory,
    initGrantCreator
  };


  /* =============================================================
     #4 樂活官方上傳照片 (用靈感牆 3-slot 模組 + Supabase Storage)
     ============================================================= */

  const AdminUploadState = {
    images: [null, null, null],   // base64 預覽
    files: [null, null, null]     // 真檔
  };

  function initAdminUpload() {
    const submitBtn = document.getElementById('adminUploadSubmit');
    const resetBtn = document.getElementById('adminUploadReset');
    const fileInput = document.getElementById('adminUploadFileInput');
    const boxes = root.querySelectorAll('[data-admin-slot]');

    if (submitBtn && !submitBtn.dataset.bound) {
      submitBtn.dataset.bound = '1';
      submitBtn.addEventListener('click', adminUploadSubmit);
    }
    if (resetBtn && !resetBtn.dataset.bound) {
      resetBtn.dataset.bound = '1';
      resetBtn.addEventListener('click', adminUploadReset);
    }

    let activeSlot = null;

    boxes.forEach(box => {
      if (box.dataset.bound) return;
      box.dataset.bound = '1';
      box.addEventListener('click', () => {
        activeSlot = parseInt(box.dataset.adminSlot);
        fileInput?.click();
      });
    });

    if (fileInput && !fileInput.dataset.bound) {
      fileInput.dataset.bound = '1';
      fileInput.addEventListener('change', async e => {
        const file = e.target.files?.[0];
        if (!file || activeSlot === null) return;

        // 開裁切 (1:1 跟靈感牆統一)
        let finalFile = file;
        if (window.LohasCropper) {
          const cropped = await window.LohasCropper.crop(file, {
            aspectRatio: 1,
            title: '裁切照片 · 1:1'
          });
          if (!cropped) {
            // 使用者取消
            fileInput.value = '';
            return;
          }
          finalFile = cropped;
        }

        const reader = new FileReader();
        reader.onload = ev => {
          AdminUploadState.images[activeSlot] = ev.target.result;
          AdminUploadState.files[activeSlot] = finalFile;
          renderAdminUploadSlot(activeSlot);
        };
        reader.readAsDataURL(finalFile);
        fileInput.value = '';
      });
    }
  }

  function renderAdminUploadSlot(slot) {
    const box = root.querySelector(`[data-admin-slot="${slot}"]`);
    if (!box) return;
    const dataUrl = AdminUploadState.images[slot];
    if (!dataUrl) return;

    box.classList.add('has-image');
    box.style.backgroundImage = `url('${dataUrl}')`;
    box.style.backgroundSize = 'cover';
    box.style.backgroundPosition = 'center';
    // 替換內容為「移除」按鈕
    box.innerHTML = `
      ${slot === 0 ? '<span class="badge-main">首圖</span>' : ''}
      <button type="button" class="upload-remove-btn" data-remove-slot="${slot}" title="移除">
        <i class="fa-solid fa-xmark"></i>
      </button>`;

    box.querySelector('.upload-remove-btn')?.addEventListener('click', e => {
      e.stopPropagation();
      AdminUploadState.images[slot] = null;
      AdminUploadState.files[slot] = null;
      box.classList.remove('has-image');
      box.style.backgroundImage = '';
      const isMain = slot === 0;
      box.innerHTML = `
        ${isMain ? '<span class="badge-main">首圖</span>' : ''}
        <div class="upload-placeholder">
          <i class="fa-regular fa-image"></i>
          <p>${isMain ? '上傳首圖' : '上傳圖片'}</p>
          <span class="upload-hint">${isMain ? '點擊或拖曳圖片到這裡' : (slot === 1 ? '副圖二（選填）' : '副圖三（選填）')}</span>
        </div>`;
    });
  }

  function adminUploadReset() {
    ['adminUploadTitle', 'adminUploadStory'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    document.getElementById('adminUploadName').value = 'LOHAS 企劃部';
    document.getElementById('adminUploadTopic').selectedIndex = 0;
    document.getElementById('adminUploadCarrier').selectedIndex = 0;
    document.getElementById('adminUploadHint').textContent = '';

    AdminUploadState.images = [null, null, null];
    AdminUploadState.files = [null, null, null];

    // 重置 3 個 slot 視覺
    [0, 1, 2].forEach(slot => {
      const box = root.querySelector(`[data-admin-slot="${slot}"]`);
      if (!box) return;
      box.classList.remove('has-image');
      box.style.backgroundImage = '';
      const isMain = slot === 0;
      box.innerHTML = `
        ${isMain ? '<span class="badge-main">首圖</span>' : ''}
        <div class="upload-placeholder">
          <i class="fa-regular fa-image"></i>
          <p>${isMain ? '上傳首圖' : '上傳圖片'}</p>
          <span class="upload-hint">${isMain ? '點擊或拖曳圖片到這裡' : (slot === 1 ? '副圖二（選填）' : '副圖三（選填）')}</span>
        </div>`;
    });
  }

  async function adminUploadSubmit() {
    const sb = getSb();
    if (!sb) return await LohasUI.alert('Supabase 未連線');

    const customer_name = document.getElementById('adminUploadName').value.trim() || 'LOHAS 企劃部';
    const title = document.getElementById('adminUploadTitle').value.trim();
    const topic = document.getElementById('adminUploadTopic').value;
    const carrier = document.getElementById('adminUploadCarrier').value;
    const story = document.getElementById('adminUploadStory').value.trim();
    const hint = document.getElementById('adminUploadHint');

    if (!title) {
      hint.style.color = 'var(--status-rejected)';
      hint.textContent = '請填寫標題';
      return;
    }

    const files = AdminUploadState.files.filter(Boolean);
    if (files.length === 0) {
      hint.style.color = 'var(--status-rejected)';
      hint.textContent = '請至少上傳一張圖片';
      return;
    }

    hint.style.color = 'var(--lohas-mute)';
    hint.textContent = '上傳圖片中...';

    try {
      const SUPABASE_BUCKET = window.LohasSupabase?.CONFIG?.STORAGE_BUCKET || 'gallery-uploads';
      const uploadedUrls = [];

      for (const file of files) {
        const ext = getExt(file);
        const filePath = `public/${Date.now()}-${crypto.randomUUID()}.${ext}`;

        const { error: uploadError } = await sb.storage
          .from(SUPABASE_BUCKET)
          .upload(filePath, file, { cacheControl: '3600', upsert: false });

        if (uploadError) throw uploadError;

        const { data } = sb.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
        uploadedUrls.push(data.publicUrl);
      }

      // 寫入 gallery_posts
      const type = story.length >= 50 ? 'story' : 'photo';
      const payload = {
        title,
        topic: topic || null,
        carrier: carrier || null,
        story: story || null,
        type,
        customer_name,
        member_id: 'OFFICIAL',     // 官方標記 (gallery_posts.member_id NOT NULL)
        image_urls: uploadedUrls,
        main_image_url: uploadedUrls[0],
        status: 'approved'
      };

      hint.textContent = '寫入資料庫中...';

      await adminWrite('gallery_posts', 'insert', payload);

      hint.style.color = 'var(--status-approved)';
      hint.textContent = `✓ 已上傳並自動通過 (${uploadedUrls.length} 張圖片 · 類型: ${type === 'story' ? '故事' : '照片'})`;

      adminUploadReset();
      await LohasUI.alert(`✓ 上傳成功!\n\n已上傳 ${uploadedUrls.length} 張圖片並自動通過審核。\n類型: ${type === 'story' ? '故事' : '照片'}`);

    } catch (err) {
      hint.style.color = 'var(--status-rejected)';
      hint.textContent = '上傳失敗: ' + (err.message || err);
      console.error('[官方上傳失敗]', err);
    }
  }

  async function loadAdminUploadHistory() {
    const sb = getSb();
    const list = document.getElementById('adminUploadHistory');
    if (!sb || !list) return;

    list.innerHTML = '<p class="empty-text">載入中...</p>';

    const { data, error } = await sb
      .from('gallery_posts')
      .select('id, title, customer_name, type, main_image_url, image_urls, created_at')
      .eq('member_id', 'OFFICIAL')
      .order('created_at', { ascending: false })
      .limit(5);

    if (error) {
      list.innerHTML = `<p class="empty-text">載入失敗: ${escapeHtml(error.message)}</p>`;
      return;
    }

    if (!data || data.length === 0) {
      list.innerHTML = '<p class="empty-text" style="text-align:center;padding:30px 0;color:var(--lohas-mute)">尚無官方上傳紀錄</p>';
      return;
    }

    list.innerHTML = data.map(p => {
      const img = p.main_image_url || (p.image_urls && p.image_urls[0]) || '';
      const imgStyle = img ? `style="background-image:url('${escapeHtml(img)}')"` : '';
      const typeLabel = p.type === 'story' ? '故事' : '照片';
      return `
        <div class="admin-upload-row">
          <div class="admin-upload-thumb" ${imgStyle}></div>
          <div class="admin-upload-info">
            <div class="admin-upload-title">${escapeHtml(p.title || '未命名')}</div>
            <div class="admin-upload-meta">
              <i class="fa-regular fa-clock"></i> ${formatTime(p.created_at)}
              · ${typeLabel}
              · 由 ${escapeHtml(p.customer_name || '官方')} 上傳
            </div>
          </div>
        </div>`;
    }).join('');
  }


  /* =============================================================
     #3 新增創作者個人頁 (整套 copy 自會員平台 creator-page)
        - 介面跟會員平台 creator-page 一樣 (頭像/名稱/標籤/簡介/緣分/影片/聯絡)
        - 不綁會員: 用虛擬 member_id (virt-...) 占位
        - 預設名稱 LOHAS 企劃部
        - 可重複新增, 儲存後表單清空
     ============================================================= */

  const AGState = {
    avatarBase64: null,         // 頭像預覽 (base64)
    avatarFile: null,           // 頭像檔
    joiningPhotoBase64: null,   // 緣分照片預覽
    joiningPhotoFile: null,     // 緣分照片檔
    editMemberId: null,         // 編輯模式: 既有的 member_id
    existingAvatarUrl: null,    // 編輯模式: 原有頭像 URL (沒換才用)
    existingJoiningPhotoUrl: null,  // 編輯模式: 原有緣分照片 URL
    kolMainBase64: null,        // KOL 配鏡分享主圖預覽
    kolMainFile: null,          // KOL 主圖檔
    existingKolMainUrl: null    // 編輯模式: 原有 KOL 主圖 URL
  };

  function initGrantCreator() {
    const saveBtn = document.getElementById('agSaveBtn');
    const resetBtn = document.getElementById('agResetBtn');

    // 頭像上傳
    const avatarBtn = document.getElementById('agAvatarUploadBtn');
    const avatarInput = document.getElementById('agAvatarInput');

    if (avatarBtn && !avatarBtn.dataset.bound) {
      avatarBtn.dataset.bound = '1';
      avatarBtn.addEventListener('click', () => avatarInput?.click());
    }
    if (avatarInput && !avatarInput.dataset.bound) {
      avatarInput.dataset.bound = '1';
      avatarInput.addEventListener('change', async e => {
        const file = e.target.files?.[0];
        if (!file) return;

        // 1:1 裁切
        let finalFile = file;
        if (window.LohasCropper) {
          const cropped = await window.LohasCropper.crop(file, {
            aspectRatio: 1,
            title: '裁切頭像 · 1:1'
          });
          if (!cropped) { avatarInput.value = ''; return; }
          finalFile = cropped;
        }

        AGState.avatarFile = finalFile;
        const reader = new FileReader();
        reader.onload = ev => {
          AGState.avatarBase64 = ev.target.result;
          const ed = document.getElementById('agAvatar');
          if (ed) ed.innerHTML = `<img src="${ev.target.result}" alt="">`;
        };
        reader.readAsDataURL(finalFile);
        avatarInput.value = '';
      });
    }

    // 緣分照片上傳
    const joiningInput = document.getElementById('agJoiningPhotoInput');

    if (joiningInput && !joiningInput.dataset.bound) {
      joiningInput.dataset.bound = '1';
      joiningInput.addEventListener('change', async e => {
        const file = e.target.files?.[0];
        if (!file) return;

        // 4:5 裁切
        let finalFile = file;
        if (window.LohasCropper) {
          const cropped = await window.LohasCropper.crop(file, {
            aspectRatio: 4 / 5,
            title: '裁切緣分照片 · 4:5 直式'
          });
          if (!cropped) { joiningInput.value = ''; return; }
          finalFile = cropped;
        }

        AGState.joiningPhotoFile = finalFile;
        const reader = new FileReader();
        reader.onload = ev => {
          AGState.joiningPhotoBase64 = ev.target.result;
          const preview = document.getElementById('agJoiningPhotoPreview');
          if (preview) {
            preview.innerHTML = `<img src="${ev.target.result}" alt="" />`;
          }
          // 顯示 ✕ 按鈕
          const clearBtn = document.getElementById('agJoiningPhotoClear');
          if (clearBtn) clearBtn.style.display = 'flex';
        };
        reader.readAsDataURL(finalFile);
        joiningInput.value = '';
      });
    }

    // 緣分照片預覽框點擊觸發上傳
    const joiningPreview = document.getElementById('agJoiningPhotoPreview');
    if (joiningPreview && !joiningPreview.dataset.bound) {
      joiningPreview.dataset.bound = '1';
      joiningPreview.addEventListener('click', () => joiningInput?.click());
    }

    // 緣分照片 ✕ 移除按鈕
    const joiningClear = document.getElementById('agJoiningPhotoClear');
    if (joiningClear && !joiningClear.dataset.bound) {
      joiningClear.dataset.bound = '1';
      joiningClear.addEventListener('click', e => {
        e.stopPropagation();
        AGState.joiningPhotoFile = null;
        AGState.joiningPhotoBase64 = null;
        AGState.existingJoiningPhotoUrl = null;
        const preview = document.getElementById('agJoiningPhotoPreview');
        if (preview) {
          preview.innerHTML = '<span class="img-upload-placeholder"><i class="fa-regular fa-image"></i> 點擊上傳 (4:5)</span>';
        }
        joiningClear.style.display = 'none';
        if (joiningInput) joiningInput.value = '';
      });
    }

    // 顯示名稱變動時更新頭像 fallback initials
    const displayName = document.getElementById('agDisplayName');
    if (displayName && !displayName.dataset.bound) {
      displayName.dataset.bound = '1';
      displayName.addEventListener('input', () => {
        if (!AGState.avatarBase64) {
          const ed = document.getElementById('agAvatar');
          if (ed) ed.textContent = (displayName.value.trim().slice(0, 2) || 'LO').toUpperCase();
        }
      });
    }

    if (saveBtn && !saveBtn.dataset.bound) {
      saveBtn.dataset.bound = '1';
      saveBtn.addEventListener('click', agSubmit);
    }
    if (resetBtn && !resetBtn.dataset.bound) {
      resetBtn.dataset.bound = '1';
      resetBtn.addEventListener('click', agReset);
    }

    // 自訂區塊「新增區塊」按鈕
    const addCbBtn = document.getElementById('agAddCustomBlockBtn');
    if (addCbBtn && !addCbBtn.dataset.bound) {
      addCbBtn.dataset.bound = '1';
      addCbBtn.addEventListener('click', agAddCustomBlock);
    }

    // KOL 配鏡分享主圖上傳 (4:5 裁切)
    const kolInput = document.getElementById('agKolMainInput');
    if (kolInput && !kolInput.dataset.bound) {
      kolInput.dataset.bound = '1';
      kolInput.addEventListener('change', async e => {
        const file = e.target.files?.[0];
        if (!file) return;
        let finalFile = file;
        if (window.LohasCropper) {
          const cropped = await window.LohasCropper.crop(file, {
            aspectRatio: 4 / 5,
            title: '裁切 KOL 配鏡分享主圖 · 4:5 直式'
          });
          if (!cropped) { kolInput.value = ''; return; }
          finalFile = cropped;
        }
        AGState.kolMainFile = finalFile;
        const reader = new FileReader();
        reader.onload = ev => {
          AGState.kolMainBase64 = ev.target.result;
          const preview = document.getElementById('agKolMainPreview');
          if (preview) {
            preview.innerHTML = `<img src="${ev.target.result}" alt="" />`;
          }
          const clearBtn = document.getElementById('agKolMainClear');
          if (clearBtn) clearBtn.style.display = 'flex';
        };
        reader.readAsDataURL(finalFile);
        kolInput.value = '';
      });
    }
    const kolPreview = document.getElementById('agKolMainPreview');
    if (kolPreview && !kolPreview.dataset.bound) {
      kolPreview.dataset.bound = '1';
      kolPreview.addEventListener('click', () => kolInput?.click());
    }
    const kolClear = document.getElementById('agKolMainClear');
    if (kolClear && !kolClear.dataset.bound) {
      kolClear.dataset.bound = '1';
      kolClear.addEventListener('click', e => {
        e.stopPropagation();
        AGState.kolMainFile = null;
        AGState.kolMainBase64 = null;
        AGState.existingKolMainUrl = null;
        const preview = document.getElementById('agKolMainPreview');
        if (preview) {
          preview.innerHTML = '<span class="img-upload-placeholder"><i class="fa-regular fa-image"></i> 點擊上傳 (4:5)</span>';
        }
        kolClear.style.display = 'none';
        if (kolInput) kolInput.value = '';
      });
    }

    // 分享照片: input change 上傳 (+ 方框點擊由 renderCreatorPhotos 內 onclick 直接觸發)
    const photoInput = document.getElementById('agPhotoInput');
    if (photoInput && !photoInput.dataset.bound) {
      photoInput.dataset.bound = '1';
      photoInput.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        if (files.length === 0) return;
        e.target.value = '';
        await uploadPhotosForCreator(files);
      });
    }

    // 第一次 init 時更新 fallback
    if (displayName) {
      const ed = document.getElementById('agAvatar');
      if (ed && !AGState.avatarBase64) {
        ed.textContent = (displayName.value.trim().slice(0, 2) || 'LO').toUpperCase();
      }
    }
  }

  function agReset() {
    document.getElementById('agDisplayName').value = 'LOHAS 企劃部';
    ['agTagline','agBio','agJoiningStory','agEngravingQuote','agVideoUrl','agVideoTitle','agIg','agFeaturedIgUrl','agFb','agWebsite','agLine','agEmail'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    document.getElementById('agJoiningPhoto').value = '';

    // 清空 KOL 主圖
    AGState.kolMainFile = null;
    AGState.kolMainBase64 = null;
    AGState.existingKolMainUrl = null;
    const kp = document.getElementById('agKolMainPreview');
    if (kp) {
      kp.innerHTML = '<span class="img-upload-placeholder"><i class="fa-regular fa-image"></i> 點擊上傳 (4:5)</span>';
    }
    const kc = document.getElementById('agKolMainClear');
    if (kc) kc.style.display = 'none';

    // reset 分享區 (預設隱藏)
    const shareSec = document.getElementById('agShareSection');
    if (shareSec) shareSec.style.display = 'none';

    // 重置頭像
    AGState.avatarBase64 = null;
    AGState.avatarFile = null;
    AGState.editMemberId = null;
    AGState.existingAvatarUrl = null;
    AGState.existingJoiningPhotoUrl = null;
    const ed = document.getElementById('agAvatar');
    if (ed) ed.textContent = 'LO';

    // 重置緣分照片
    AGState.joiningPhotoBase64 = null;
    AGState.joiningPhotoFile = null;
    const preview = document.getElementById('agJoiningPhotoPreview');
    if (preview) {
      preview.innerHTML = '<span class="img-upload-placeholder"><i class="fa-regular fa-image"></i> 點擊上傳 (4:5)</span>';
    }
    const joiningClear = document.getElementById('agJoiningPhotoClear');
    if (joiningClear) joiningClear.style.display = 'none';

    document.getElementById('agAvatarInput').value = '';
    document.getElementById('agJoiningPhotoInput').value = '';

    // 清自訂區塊
    const cbList = document.getElementById('agCustomBlocksList');
    if (cbList) {
      cbList.innerHTML = '<p class="empty-text" style="padding:30px 20px;font-size:12px">點上方「新增區塊」加入自訂的圖文段落</p>';
    }

    // 還原 Modal 標題 (編輯/新增切換)
    const modalTitle = document.getElementById('agModalTitle');
    if (modalTitle) modalTitle.textContent = '新增創作者個人頁';

    const saveBtn = document.getElementById('agSaveBtn');
    if (saveBtn) saveBtn.innerHTML = '<i class="fa-solid fa-user-plus"></i><span>建立創作者</span>';

    const hint = document.getElementById('agHint');
    if (hint) hint.textContent = '';
  }

  async function agSubmit() {
    const sb = getSb();
    if (!sb) return await LohasUI.alert('Supabase 未連線');

    const display_name = document.getElementById('agDisplayName').value.trim();
    const tagline = document.getElementById('agTagline').value.trim();
    const bio = document.getElementById('agBio').value.trim();
    const joining_story = document.getElementById('agJoiningStory').value.trim();
    const video_url = document.getElementById('agVideoUrl').value.trim();
    const video_title = document.getElementById('agVideoTitle').value.trim();
    const ig = document.getElementById('agIg').value.trim();
    const featuredIgUrl = document.getElementById('agFeaturedIgUrl').value.trim();
    const fb = document.getElementById('agFb').value.trim();
    const website = document.getElementById('agWebsite').value.trim();
    const line = document.getElementById('agLine').value.trim();
    const email = document.getElementById('agEmail').value.trim();

    const hint = document.getElementById('agHint');

    if (!display_name) {
      hint.style.color = 'var(--status-rejected)';
      hint.textContent = '請填寫顯示名稱';
      return;
    }

    const isEdit = !!AGState.editMemberId;
    const confirmMsg = isEdit
      ? `確定要儲存對「${display_name}」的變更?`
      : `確定建立創作者「${display_name}」?`;
    if (!await LohasUI.confirm(confirmMsg)) return;

    hint.style.color = 'var(--lohas-mute)';
    hint.textContent = '處理中...';

    try {
      const SUPABASE_BUCKET = window.LohasSupabase?.CONFIG?.STORAGE_BUCKET || 'gallery-uploads';
      let avatar_url = AGState.existingAvatarUrl || null;          // 編輯模式: 沒換則保留
      let joining_photo_url = AGState.existingJoiningPhotoUrl || null;

      // 上傳頭像 (有新檔才上傳)
      if (AGState.avatarFile) {
        hint.textContent = '上傳頭像中...';
        const ext = getExt(AGState.avatarFile);
        const filePath = `creator-avatars/${Date.now()}-${crypto.randomUUID()}.${ext}`;
        const { error } = await sb.storage.from(SUPABASE_BUCKET).upload(filePath, AGState.avatarFile, { cacheControl: '3600', upsert: false });
        if (error) throw error;
        const { data } = sb.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
        avatar_url = data.publicUrl;
      }

      // 上傳緣分照片 (有新檔才上傳)
      if (AGState.joiningPhotoFile) {
        hint.textContent = '上傳緣分照片中...';
        const ext = getExt(AGState.joiningPhotoFile);
        const filePath = `creator-joining/${Date.now()}-${crypto.randomUUID()}.${ext}`;
        const { error } = await sb.storage.from(SUPABASE_BUCKET).upload(filePath, AGState.joiningPhotoFile, { cacheControl: '3600', upsert: false });
        if (error) throw error;
        const { data } = sb.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
        joining_photo_url = data.publicUrl;
      }

      // 對齊會員平台 saveCreatorInfo 的欄位 (social_links 是 JSONB)
      const social_links = {};
      if (ig) social_links.instagram = ig;
      if (fb) social_links.facebook = fb;
      if (website) social_links.website = website;
      if (line) social_links.line = line;
      if (email) social_links.email = email;

      // 收集自訂區塊 (內含上傳圖片到 Storage)
      hint.textContent = '處理自訂區塊圖片...';
      const customBlocks = await agCollectCustomBlocks(sb, SUPABASE_BUCKET);

      const memberId = isEdit ? AGState.editMemberId : ('virt-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8));

      const payload = {
        display_name,
        tagline: tagline || null,
        bio: bio || null,
        avatar_url: avatar_url,
        joining_photo_url: joining_photo_url,
        joining_story: joining_story || null,
        engraving_quote: document.getElementById('agEngravingQuote').value.trim() || null,
        video_url: video_url || null,
        video_title: video_title || null,
        social_links: social_links,
        custom_blocks: customBlocks,
        featured_ig_post_url: featuredIgUrl || null,
        status: 'active'
      };

      hint.textContent = '寫入資料庫中...';

      let error;
      try {
        if (isEdit) {
          await adminWrite('creator_info', 'update', payload, AGState.editMemberId);
        } else {
          payload.member_id = memberId;   // 新建才送 member_id
          await adminWrite('creator_info', 'insert', payload);
        }
      } catch (e) { error = e; }

      if (error) {
        hint.style.color = 'var(--status-rejected)';
        hint.textContent = (isEdit ? '儲存失敗: ' : '建立失敗: ') + error.message;
        console.error('[建立/編輯創作者失敗]', error);
        return;
      }

      // 用 memberId (新建) 或 AGState.editMemberId (編輯)
      const finalId = isEdit ? AGState.editMemberId : memberId;

      // 上傳 KOL 主圖 (如果有新檔)
      if (AGState.kolMainFile) {
        try {
          hint.style.color = 'var(--lohas-mute)';
          hint.textContent = '上傳 KOL 主圖中...';
          const ext = (AGState.kolMainFile.name || '').split('.').pop()?.toLowerCase() || 'jpg';
          const filePath = `creator-kol/${finalId}-${Date.now()}.${ext}`;
          const { error: upErr } = await sb.storage.from(SUPABASE_BUCKET)
            .upload(filePath, AGState.kolMainFile, { cacheControl: '3600', upsert: true });
          if (!upErr) {
            const { data: urlData } = sb.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
            const kolUrl = urlData.publicUrl;
            await adminWrite('creator_info', 'update', { kol_main_image_url: kolUrl }, finalId);
          } else {
            console.error('[KOL 主圖上傳失敗]', upErr);
          }
        } catch (err) {
          console.error('[KOL 主圖上傳例外]', err);
        }
      }

      hint.style.color = 'var(--status-approved)';
      // 顯示成功訊息 + 創作者網址
      const creatorUrl = `${window.location.origin}${window.location.pathname.replace('admin-portal.html', 'creator-public.html')}?id=${finalId}`;
      const successPrefix = isEdit ? '✓ 已儲存「' : '✓ 已建立創作者「';

      // 跳出 alert 提示 (手機 alert 太長會卡, 用簡短版)
      const alertMsg = isEdit
        ? `已儲存對「${display_name}」的變更`
        : `已建立創作者「${display_name}」\n\n網址已顯示在下方,可複製或開啟`;
      await LohasUI.alert(alertMsg);
      hint.innerHTML = `
        ${successPrefix}<b>${escapeHtml(display_name)}</b>」<br>
        <div class="ag-success-card">
          <div class="ag-success-label">創作者個人頁網址</div>
          <div class="ag-success-url-row">
            <a class="ag-success-url" href="${creatorUrl}" target="_blank" rel="noopener">${escapeHtml(creatorUrl)}</a>
            <div class="ag-success-btn-group">
              <button type="button" class="ag-copy-btn" data-url="${escapeHtml(creatorUrl)}">
                <i class="fa-regular fa-copy"></i>複製
              </button>
              <a class="ag-copy-btn" href="${creatorUrl}" target="_blank" rel="noopener" style="text-decoration:none">
                <i class="fa-solid fa-arrow-up-right-from-square"></i>開啟
              </a>
            </div>
          </div>
          <div class="ag-success-hint">創作者 ID: <code>${escapeHtml(finalId)}</code></div>
        </div>`;

      // 綁定「複製」按鈕
      hint.querySelector('.ag-copy-btn[data-url]')?.addEventListener('click', function() {
        const url = this.dataset.url;
        navigator.clipboard?.writeText(url).then(() => {
          const orig = this.innerHTML;
          this.innerHTML = '<i class="fa-solid fa-check"></i>已複製';
          setTimeout(() => { this.innerHTML = orig; }, 2000);
        }).catch(() => {
          // fallback
          const ta = document.createElement('textarea');
          ta.value = url;
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand('copy'); } catch (e) {}
          document.body.removeChild(ta);
          LohasUI.toast('已複製: ' + url, 'ok');
        });
      });

      // 儲存成功後 Modal 保持開啟 (使用者可看網址 / 繼續調)
      // 但背景列表要重新載入 (才會看到剛新增/編輯的項目)
      loadCreatorsList();

      // 滾到 hint 位置 (手機板 modal scroll 才看得到網址卡)
      setTimeout(() => {
        hint.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 300);

    } catch (err) {
      hint.style.color = 'var(--status-rejected)';
      hint.textContent = '失敗: ' + (err.message || err);
      console.error('[建立創作者失敗]', err);
    }
  }

  /* =============================================================
     創作者管理 · 列表 + 編輯 + 刪除
     ============================================================= */

  let CreatorsState = { items: [], filtered: [] };

  async function loadCreatorsList() {
    const sb = getSb();
    if (!sb) return;
    const list = document.getElementById('creatorsList');
    if (!list) return;

    list.innerHTML = '<p class="empty-text" style="text-align:center;padding:60px;color:var(--lohas-mute)">載入中...</p>';

    // 綁 filter (一次)
    const page = root.querySelector('.content-page[data-page="creators"]');
    if (page && !page.dataset.bound) {
      page.dataset.bound = '1';
      document.getElementById('creatorsSearchInput')?.addEventListener('input', applyCreatorsFilter);
      document.getElementById('creatorsFilterType')?.addEventListener('change', applyCreatorsFilter);
      document.getElementById('creatorsFilterStatus')?.addEventListener('change', applyCreatorsFilter);
      document.getElementById('creatorsAddBtn')?.addEventListener('click', () => openCreatorModal(null));
    }

    const { data, error } = await sb
      .from('creator_info')
      .select('member_id, display_name, tagline, bio, avatar_url, status, created_at, is_homepage_featured, homepage_exposure_order, featured_ig_post_url')
      .order('created_at', { ascending: false });

    if (error) {
      list.innerHTML = `<p class="empty-text" style="padding:40px">載入失敗: ${escapeHtml(error.message)}</p>`;
      return;
    }

    CreatorsState.items = data || [];

    // 載入本月精選
    await loadFeaturedCreator();

    applyCreatorsFilter();
  }


  // 本月精選 creator_id (放 state)
  let featuredCreatorId = null;

  async function loadFeaturedCreator() {
    const sb = getSb();
    if (!sb) return;
    const month = currentMonth();
    const { data } = await sb.from('featured_creators')
      .select('creator_id')
      .eq('featured_month', month)
      .maybeSingle();
    featuredCreatorId = data?.creator_id || null;
  }

  function currentMonth() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  /* ===========================================================
     精選設定 Modal — 整合 3 種精選 + IG 貼文 URL
       1. is_homepage_featured     首頁主打 IG (全站 1 位)
       2. homepage_exposure_order  首頁曝光 4 小 IG (1~4)
       3. 市集精選 = featured_creators 表 (原本邏輯)
     ※ IG 貼文 URL 存在 creator_info.featured_ig_post_url
     =========================================================== */

  function openFeaturedModal(creatorId) {
    const creator = (CreatorsState.items || []).find(c => c.member_id === creatorId);
    if (!creator) return LohasUI.alert('找不到此創作者');

    const isMarketFeatured = featuredCreatorId === creatorId;
    const isHpFeatured = creator.is_homepage_featured === true;
    const exposureOrder = creator.homepage_exposure_order;
    const currentUrl = creator.featured_ig_post_url || '';

    // 算現有曝光人數
    const currentExposed = (CreatorsState.items || []).filter(c => c.homepage_exposure_order != null);
    const exposureCount = currentExposed.length;

    // 已被別人佔的首頁主打
    const hpOwner = (CreatorsState.items || []).find(c => c.is_homepage_featured === true && c.member_id !== creatorId);

    // Modal HTML
    const html = `
      <div class="featured-modal-mask" id="featuredModalMask">
        <div class="featured-modal">
          <div class="featured-modal-h">
            <div>
              <div class="featured-modal-title">精選設定</div>
              <div class="featured-modal-sub">${escapeHtml(creator.display_name || creator.member_id)}</div>
            </div>
            <button type="button" class="featured-modal-x" id="featuredModalClose">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>

          <div class="featured-modal-body">

            <div class="featured-modal-section">
              <label class="featured-modal-label">
                <i class="fa-brands fa-instagram"></i> IG 貼文 URL
                <span class="featured-modal-hint">首頁主打 / 首頁曝光 會直接嵌入這則貼文</span>
              </label>
              <input type="url" id="featuredIgUrl" class="featured-modal-input"
                     placeholder="https://www.instagram.com/p/XXXXXXX/"
                     value="${escapeHtml(currentUrl)}">
              <div class="featured-modal-hint" style="margin-top:6px">
                打開 IG 貼文 → 直接複製整段網址貼進來。<br>
                支援 /p/ 與 /reel/ 兩種網址。
              </div>
            </div>

            <div class="featured-modal-section">
              <div class="featured-modal-label">勾選要顯示在哪裡</div>

              <label class="featured-modal-check">
                <input type="checkbox" id="featuredChkMarket" ${isMarketFeatured ? 'checked' : ''}>
                <div>
                  <div class="featured-modal-check-title">
                    <i class="fa-solid fa-star" style="color:#d4a017"></i> 市集精選
                  </div>
                  <div class="featured-modal-check-desc">
                    本月顯示在創作者刻圖市集首頁的 hero 區（全站 1 位）
                  </div>
                </div>
              </label>

              <label class="featured-modal-check ${hpOwner ? 'is-locked' : ''}">
                <input type="checkbox" id="featuredChkHomepage"
                       ${isHpFeatured ? 'checked' : ''}
                       ${hpOwner ? 'disabled' : ''}>
                <div>
                  <div class="featured-modal-check-title">
                    <i class="fa-solid fa-house" style="color:#d85a30"></i> 首頁主打 IG
                    ${hpOwner ? `<span class="featured-modal-warn">🔒 已被 ${escapeHtml(hpOwner.display_name || hpOwner.member_id)} 占用</span>` : ''}
                  </div>
                  <div class="featured-modal-check-desc">
                    ${hpOwner
                      ? '請先到該創作者的精選設定取消「首頁主打」，才能改設這位。'
                      : '首頁 IG 區大圖嵌入（全站 1 位）'}
                  </div>
                </div>
              </label>

              <label class="featured-modal-check ${exposureOrder == null && exposureCount >= 4 ? 'is-locked' : ''}">
                <input type="checkbox" id="featuredChkExposure"
                       ${exposureOrder != null ? 'checked' : ''}
                       ${exposureOrder == null && exposureCount >= 4 ? 'disabled' : ''}>
                <div>
                  <div class="featured-modal-check-title">
                    <i class="fa-solid fa-thumbtack" style="color:#1e6fbb"></i>
                    首頁曝光小 IG
                    ${exposureOrder != null
                      ? `<span class="featured-modal-tag">目前位置 ${exposureOrder} / 4</span>`
                      : exposureCount >= 4
                        ? '<span class="featured-modal-warn">🔒 已達 4 位上限</span>'
                        : `<span class="featured-modal-tag">目前 ${exposureCount} / 4</span>`}
                  </div>
                  <div class="featured-modal-check-desc">
                    首頁 IG 區右側 2×2 的 4 個小 IG（最多 4 位，自動分配 1~4 位置）
                  </div>
                </div>
              </label>

            </div>

          </div>

          <div class="featured-modal-foot">
            <button type="button" class="btn" id="featuredModalCancel">取消</button>
            <button type="button" class="action-btn-solid" id="featuredModalSave">
              <i class="fa-solid fa-floppy-disk"></i><span>儲存</span>
            </button>
          </div>
        </div>
      </div>
    `;

    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.appendChild(container.firstElementChild);

    const mask = document.getElementById('featuredModalMask');
    const close = () => mask && mask.remove();

    document.getElementById('featuredModalClose').onclick = close;
    document.getElementById('featuredModalCancel').onclick = close;
    mask.addEventListener('click', e => { if (e.target === mask) close(); });

    document.getElementById('featuredModalSave').onclick = async () => {
      const btn = document.getElementById('featuredModalSave');
      btn.disabled = true;
      btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>儲存中...</span>';

      const newUrl = (document.getElementById('featuredIgUrl').value || '').trim() || null;
      const wantMarket = document.getElementById('featuredChkMarket').checked;
      const wantHomepage = document.getElementById('featuredChkHomepage').checked;
      const wantExposure = document.getElementById('featuredChkExposure').checked;

      // 首頁主打 / 曝光需要有 IG URL
      if ((wantHomepage || wantExposure) && !newUrl) {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i><span>儲存</span>';
        return await LohasUI.alert('勾選「首頁主打」或「首頁曝光」需要先填 IG 貼文 URL');
      }

      try {
        await saveFeaturedSettings(creator, {
          ig_url: newUrl,
          market: wantMarket,
          homepage: wantHomepage,
          exposure: wantExposure,
        });
        close();
        applyCreatorsFilter();
      } catch (e) {
        await LohasUI.alert('儲存失敗：' + (e.message || '未知錯誤'));
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i><span>儲存</span>';
      }
    };
  }

  async function saveFeaturedSettings(creator, settings) {
    const sb = getSb();
    if (!sb) throw new Error('資料庫未連線');

    const creatorId = creator.member_id;

    // ===== 1. 更新 IG URL + 首頁主打狀態 =====
    // 若勾首頁主打 → 先把所有其他人的 is_homepage_featured 設 false
    /* ⚠ 原本是 .eq('is_homepage_featured', true).neq('member_id', ...) ——
       非主鍵條件。admin-write 只允許用主鍵,所以做成專用動作,
       而且清「全部」而不是「除了這一位」—— 下一步就會把這一位設成
       true,結果相同,但少一個客戶端參數就少一個破口。 */
    if (settings.homepage) {
      await adminWrite('creator_info', 'creator_clear_homepage_featured');
    }

    // 計算 homepage_exposure_order
    let exposureOrder = creator.homepage_exposure_order || null;
    if (settings.exposure && exposureOrder == null) {
      // 加入：找下一個可用 1~4
      const currentExposed = (CreatorsState.items || []).filter(c => c.homepage_exposure_order != null && c.member_id !== creatorId);
      const used = new Set(currentExposed.map(c => c.homepage_exposure_order));
      for (let i = 1; i <= 4; i++) {
        if (!used.has(i)) { exposureOrder = i; break; }
      }
      if (exposureOrder == null) throw new Error('首頁曝光已達 4 位上限');
    } else if (!settings.exposure) {
      exposureOrder = null;
    }

    // 寫入這位的設定
    const { data, error } = await (async () => {
      try {
        await adminWrite('creator_info', 'update', {
          featured_ig_post_url: settings.ig_url,
          is_homepage_featured: settings.homepage,
          homepage_exposure_order: exposureOrder,
        }, creatorId);
        return { data: [{ member_id: creatorId }] };
      } catch (e) { return { error: e }; }
    })();

    if (error) throw error;
    if (!data || data.length === 0) {
      throw new Error(
        '沒有任何資料被更新\n\n' +
        '可能原因：Supabase RLS 沒給 UPDATE 權限\n' +
        '或欄位未建立（需執行 SQL-creator-features.sql）'
      );
    }

    // 同步本地 state
    creator.featured_ig_post_url = settings.ig_url;
    creator.is_homepage_featured = settings.homepage;
    creator.homepage_exposure_order = exposureOrder;
    if (settings.homepage) {
      (CreatorsState.items || []).forEach(c => {
        if (c.member_id !== creatorId) c.is_homepage_featured = false;
      });
    }

    // ===== 2. 市集精選（沿用 featured_creators 表的原邏輯）=====
    const month = currentMonth();
    const wasMarketFeatured = featuredCreatorId === creatorId;
    if (settings.market && !wasMarketFeatured) {
      // 新增：先刪除本月已有的
      /* 走 admin-write。⚠ 不再送 featured_by —— 那是「誰設定的」,
         原本取自 localStorage 而且拿不到時退回字串 'admin',
         既可偽造又可能沒有意義。改由伺服器用驗過的身分填。 */
      await adminWrite('featured_creators', 'delete', null, month);
      await adminWrite('featured_creators', 'insert', {
        creator_id: creatorId,
        featured_month: month,
      });
      featuredCreatorId = creatorId;
    } else if (!settings.market && wasMarketFeatured) {
      // 取消
      await adminWrite('featured_creators', 'delete', null, month);
      featuredCreatorId = null;
    }
  }


  async function toggleFeaturedCreator(creatorId) {
    const sb = getSb();
    if (!sb) return;
    const month = currentMonth();

    // 如果已經是本月精選 → 取消
    if (featuredCreatorId === creatorId) {
      if (!await LohasUI.confirm(`取消本月精選「${creatorId}」?`)) return;
      try {
        await adminWrite('featured_creators', 'delete', null, month);
      } catch (e) {
        return await LohasUI.alert('取消失敗:' + (e.message || e));
      }
      featuredCreatorId = null;
      LohasUI.toast('已取消本月精選', 'ok');
      applyCreatorsFilter();
      return;
    }

    // 否則:設成本月精選(若該月已有人,先刪掉)
    if (!await LohasUI.confirm(`設定為本月 (${month}) 精選創作者?\n\n本月只能選一位,如已有其他精選會被取代`)) return;

    // 先刪除本月已有的(若存在)
    /* 走 admin-write。featured_by 由伺服器填,不再從 localStorage 取。 */
    try {
      await adminWrite('featured_creators', 'delete', null, month);
      await adminWrite('featured_creators', 'insert', {
        creator_id: creatorId,
        featured_month: month,
      });
    } catch (e) {
      return await LohasUI.alert('設定失敗:' + (e.message || e));
    }

    featuredCreatorId = creatorId;
    LohasUI.toast('已設為本月精選,將出現在創作者市集首頁', 'ok');
    applyCreatorsFilter();
  }

  function applyCreatorsFilter() {
    const list = document.getElementById('creatorsList');
    const sub = document.getElementById('creatorsListSub');
    if (!list) return;

    const q = (document.getElementById('creatorsSearchInput')?.value || '').trim().toLowerCase();
    const typeF = document.getElementById('creatorsFilterType')?.value || 'all';
    const statusF = document.getElementById('creatorsFilterStatus')?.value || 'all';

    let filtered = CreatorsState.items;

    if (q) {
      filtered = filtered.filter(c =>
        (c.display_name || '').toLowerCase().includes(q) ||
        (c.member_id || '').toLowerCase().includes(q)
      );
    }
    if (typeF === 'virt') {
      filtered = filtered.filter(c => (c.member_id || '').startsWith('virt-'));
    } else if (typeF === 'member') {
      filtered = filtered.filter(c => !(c.member_id || '').startsWith('virt-'));
    }
    if (statusF !== 'all') {
      filtered = filtered.filter(c => c.status === statusF);
    }

    CreatorsState.filtered = filtered;

    if (sub) sub.textContent = `共 ${filtered.length} 位${q || typeF !== 'all' || statusF !== 'all' ? ` (篩選自 ${CreatorsState.items.length} 位)` : '創作者'}`;

    if (filtered.length === 0) {
      list.innerHTML = '<p class="empty-text" style="text-align:center;padding:60px;color:var(--lohas-mute)">沒有符合的創作者</p>';
      return;
    }

    list.innerHTML = filtered.map(c => {
      const isVirt = (c.member_id || '').startsWith('virt-');
      const initials = (c.display_name || '?').slice(0, 2);
      const avatarHtml = c.avatar_url
        ? `<div class="creator-card-avatar" style="background-image:url('${escapeHtml(c.avatar_url)}')"></div>`
        : `<div class="creator-card-avatar">${escapeHtml(initials)}</div>`;
      const isSuspended = c.status !== 'active';
      const isMarketFeatured = featuredCreatorId === c.member_id;
      const isHpFeatured = c.is_homepage_featured === true;
      const exposureOrder = c.homepage_exposure_order;
      const hasAnyFeatured = isMarketFeatured || isHpFeatured || exposureOrder != null;

      const publicUrl = `${window.location.origin}${window.location.pathname.replace('admin-portal.html', 'creator-public.html')}?id=${c.member_id}`;

      return `
        <div class="creator-card ${isMarketFeatured ? 'is-featured' : ''}" data-id="${escapeHtml(c.member_id)}">
          ${avatarHtml}
          <div class="creator-card-body">
            <div class="creator-card-name-row">
              <span class="creator-card-name">${escapeHtml(c.display_name || '未命名')}</span>
              ${isMarketFeatured ? '<span class="creator-card-tag featured"><i class="fa-solid fa-star"></i>市集精選</span>' : ''}
              ${isHpFeatured ? '<span class="creator-card-tag featured"><i class="fa-solid fa-house"></i>首頁主打</span>' : ''}
              ${exposureOrder != null ? `<span class="creator-card-tag featured"><i class="fa-solid fa-thumbtack"></i>首頁曝光 ${exposureOrder}/4</span>` : ''}
              ${isVirt ? '<span class="creator-card-tag virt">樂活官方建立</span>' : '<span class="creator-card-tag">會員</span>'}
              ${isSuspended ? '<span class="creator-card-tag suspended">已隱藏</span>' : ''}
            </div>
            <div class="creator-card-meta">
              <code>${escapeHtml(c.member_id)}</code>
              ${c.tagline ? ` · ${escapeHtml(c.tagline)}` : ''}
              ${c.created_at ? ` · 建立 ${formatTime(c.created_at)}` : ''}
            </div>
          </div>
          <div class="creator-card-actions">
            <a class="btn" href="${publicUrl}" target="_blank" rel="noopener" title="開啟個人頁">
              <i class="fa-solid fa-arrow-up-right-from-square"></i>查看
            </a>
            <button class="btn ${hasAnyFeatured ? 'featured-on' : 'featured-off'}" data-act="open-featured-modal" data-id="${escapeHtml(c.member_id)}" title="設定精選 / 首頁顯示">
              <i class="fa-solid fa-star"></i>精選設定
            </button>
            <button class="btn" data-act="edit" data-id="${escapeHtml(c.member_id)}">
              <i class="fa-regular fa-pen-to-square"></i>編輯
            </button>
            <button class="btn ${isSuspended ? '' : 'warn'}" data-act="toggle-status" data-id="${escapeHtml(c.member_id)}" data-current="${c.status}">
              <i class="fa-solid ${isSuspended ? 'fa-eye' : 'fa-eye-slash'}"></i>${isSuspended ? '顯示' : '隱藏'}
            </button>
            <button class="btn danger" data-act="delete" data-id="${escapeHtml(c.member_id)}" data-name="${escapeHtml(c.display_name || '')}">
              <i class="fa-regular fa-trash-can"></i>刪除
            </button>
          </div>
        </div>`;
    }).join('');

    // 綁按鈕
    list.querySelectorAll('[data-act="edit"]').forEach(b => {
      b.addEventListener('click', () => editCreator(b.dataset.id));
    });
    list.querySelectorAll('[data-act="delete"]').forEach(b => {
      b.addEventListener('click', () => deleteCreator(b.dataset.id, b.dataset.name));
    });
    list.querySelectorAll('[data-act="toggle-status"]').forEach(b => {
      b.addEventListener('click', () => toggleCreatorStatus(b.dataset.id, b.dataset.current));
    });
    list.querySelectorAll('[data-act="open-featured-modal"]').forEach(b => {
      b.addEventListener('click', () => openFeaturedModal(b.dataset.id));
    });
  }

  async function deleteCreator(memberId, name) {
    if (!await LohasUI.confirm(`確定要刪除創作者「${name || memberId}」?\n\n此操作無法復原。`)) return;

    const sb = getSb();
    if (!sb) return;

    // 加 select() 才能拿到刪除後的 rows
    const { data, error } = await (async () => {
      try {
        await adminWrite('creator_info', 'delete', null, memberId);
        return { data: [{ member_id: memberId }] };
      } catch (e) { return { error: e }; }
    })();

    if (error) return await LohasUI.alert('刪除失敗: ' + error.message);

    // RLS 擋了會 silently 回 0 rows
    if (!data || data.length === 0) {
      await LohasUI.alert('刪除失敗: 沒有任何資料被刪除\n\n可能原因: Supabase RLS policy 沒給 DELETE 權限\n請聯繫管理員');
      return;
    }

    LohasUI.toast(`已刪除創作者「${name || memberId}」`, 'ok');

    // 動畫消失
    const card = document.querySelector(`.creator-card[data-id="${memberId}"]`);
    if (card) {
      card.style.transition = 'opacity .2s, transform .2s';
      card.style.opacity = '0';
      card.style.transform = 'scale(0.95)';
      setTimeout(() => loadCreatorsList(), 250);
    } else {
      loadCreatorsList();
    }
  }

  async function toggleCreatorStatus(memberId, current) {
    const isHiding = current === 'active';
    const newStatus = isHiding ? 'inactive' : 'active';
    const action = isHiding ? '隱藏' : '顯示';
    const tip = isHiding
      ? '隱藏後創作者個人頁網址將自動導向刻圖市集'
      : '顯示後將恢復公開可見';
    if (!await LohasUI.confirm(`確定要${action}此創作者?\n\n${tip}`)) return;

    const sb = getSb();
    if (!sb) return;

    try {
      await adminWrite('creator_info', 'update', { status: newStatus }, memberId);
    } catch (err) { return await LohasUI.alert('更新失敗: ' + err.message); }

    loadCreatorsList();
  }

  async function editCreator(memberId) {
    const sb = getSb();
    if (!sb) return;

    try {
      const { data, error } = await sb
        .from('creator_info')
        .select('*')
        .eq('member_id', memberId)
        .single();

      if (error || !data) {
        await LohasUI.alert('載入失敗: ' + (error?.message || '找不到資料'));
        return;
      }

      // 直接打開 Modal 並預填
      openCreatorModal(data);

    } catch (err) {
      console.error('[編輯創作者失敗]', err);
      await LohasUI.alert('載入失敗: ' + (err.message || err));
    }
  }

  // 統一的開 Modal 函式 (新增 + 編輯共用)
  function openCreatorModal(creatorData) {
    const overlay = document.getElementById('agModalOverlay');
    const title = document.getElementById('agModalTitle');
    if (!overlay || !title) return;

    // 確保事件已綁
    initGrantCreator();
    initAgModalHandlers();

    // 重置 + 預填
    agReset();
    if (creatorData) {
      // 編輯模式
      title.textContent = `編輯創作者:${creatorData.display_name || creatorData.member_id}`;
      prefillCreatorForm(creatorData);
    } else {
      // 新增模式
      title.textContent = '新增創作者個人頁';
    }

    overlay.style.display = 'flex';
    document.body.style.overflow = 'hidden';
  }

  function closeCreatorModal() {
    const overlay = document.getElementById('agModalOverlay');
    if (overlay) overlay.style.display = 'none';
    document.body.style.overflow = '';
    agReset();
  }

  function initAgModalHandlers() {
    const overlay = document.getElementById('agModalOverlay');
    const closeBtn = document.getElementById('agModalClose');
    if (overlay && !overlay.dataset.bound) {
      overlay.dataset.bound = '1';
      // 點背景不關閉 (避免誤觸,只能點 X / ESC / 底部關閉)
    }
    if (closeBtn && !closeBtn.dataset.bound) {
      closeBtn.dataset.bound = '1';
      closeBtn.addEventListener('click', closeCreatorModal);
    }
    // 底部右下「關閉」按鈕
    const closeBottom = document.getElementById('agModalCloseBottom');
    if (closeBottom && !closeBottom.dataset.bound) {
      closeBottom.dataset.bound = '1';
      closeBottom.addEventListener('click', closeCreatorModal);
    }
  }

  // ============================================
  // 創作者編輯區 - 分享照片上傳
  // ============================================
  async function uploadPhotosForCreator(files) {
    const sb = window.LohasSupabase?.getClient?.();
    if (!sb) { await LohasUI.alert('Supabase 未連線'); return; }
    const mid = AGState.editMemberId;
    const name = document.getElementById('agDisplayName').value.trim();
    if (!mid) { await LohasUI.alert('請先儲存創作者'); return; }

    const SUPABASE_BUCKET = window.LohasSupabase?.CONFIG?.STORAGE_BUCKET || 'gallery-uploads';

    // 加上傳中提示 (在 panel 標題下,不遮 list)
    const shareSec = document.getElementById('agShareSection');
    let tipEl = document.getElementById('agUploadingTip');
    if (!tipEl && shareSec) {
      tipEl = document.createElement('div');
      tipEl.id = 'agUploadingTip';
      tipEl.style.cssText = 'padding:8px 12px;margin:0 4px 10px;background:#FFFBEC;border:1px solid #F0D87A;border-radius:6px;font-size:12px;color:#50422D';
      const list = document.getElementById('agPhotosList');
      shareSec.insertBefore(tipEl, list);
    }
    if (tipEl) tipEl.textContent = `上傳中 (0/${files.length})…`;

    let done = 0;
    for (const file of files) {
      try {
        // 強制裁切成 4:5 (800x1000)
        let finalFile = file;
        if (window.LohasCropper) {
          const cropped = await window.LohasCropper.crop(file, {
            aspectRatio: 1,
            title: '裁切分享照片 · 1:1'
          });
          if (!cropped) { continue; }  // 使用者取消這張就跳過
          finalFile = cropped;
        }

        const ext = (finalFile.name || file.name || '').split('.').pop()?.toLowerCase() || 'jpg';
        const filePath = `creator-photos/${mid}/${Date.now()}-${crypto.randomUUID()}.${ext}`;
        const { error: upErr } = await sb.storage.from(SUPABASE_BUCKET)
          .upload(filePath, finalFile, { cacheControl: '3600', upsert: false });
        if (upErr) { console.error('[照片上傳失敗]', upErr); continue; }
        const { data: urlData } = sb.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
        const photoUrl = urlData.publicUrl;

        /* member_id 這裡是【指定別人】(那位創作者的 mid)——
           管理員動作才有這個能力,客人端那一支不開這個欄位。 */
        try {
          await window.LohasAdminWrite('gallery_posts', 'insert', {
            title: name + ' 的照片',
            type: 'photo',
            customer_name: name,
            member_id: mid,
            image_urls: [photoUrl],
            main_image_url: photoUrl,
            status: 'approved'
          });
        } catch (insErr) { console.error('[gallery_posts insert 失敗]', insErr); }
        done++;
        if (tipEl) tipEl.textContent = `上傳中 (${done}/${files.length})…`;
      } catch (err) {
        console.error('[上傳例外]', err);
      }
    }
    if (tipEl) tipEl.remove();
    await loadCreatorPhotos(mid);
  }

  async function loadCreatorPhotos(mid) {
    const sb = window.LohasSupabase?.getClient?.();
    if (!sb || !mid) return;
    const { data } = await sb.from('gallery_posts')
      .select('id, main_image_url, image_urls, title, created_at')
      .eq('member_id', mid)
      .eq('status', 'approved')
      .order('created_at', { ascending: false });
    renderCreatorPhotos(data || []);
  }

  function renderCreatorPhotos(photos) {
    const list = document.getElementById('agPhotosList');
    if (!list) return;
    const addTile = `<button type="button" class="ag-photo-add-tile" onclick="window.agTriggerPhotoUpload()">
        <i class="fa-solid fa-plus"></i>
        <span>新增照片</span>
      </button>`;

    let inner = '';
    photos.forEach(p => {
      const src = p.main_image_url || (p.image_urls && p.image_urls[0]) || '';
      inner += '<div class="ag-photo-thumb">' +
        '<img src="' + escapeHtml(src) + '">' +
        '<button type="button" onclick="window.agDeleteCreatorPhoto(\'' + p.id + '\')" aria-label="刪除">×</button>' +
        '</div>';
    });
    inner += addTile;

    list.innerHTML = '<div class="ag-photos-grid">' + inner + '</div>';
  }

  // + 方框點擊
  window.agTriggerPhotoUpload = function() {
    if (!AGState.editMemberId) {
      LohasUI.alert('請先儲存創作者後再上傳照片');
      return;
    }
    document.getElementById('agPhotoInput')?.click();
  };

  window.agDeleteCreatorPhoto = async function(id) {
    if (!await LohasUI.confirm('確定要刪除這張照片?(從前台立即消失)')) return;
    const sb = window.LohasSupabase?.getClient?.();
    if (!sb) return;
    try {
      await window.LohasAdminWrite('gallery_posts', 'delete', null, id);
    } catch (err) { await LohasUI.alert('刪除失敗: ' + err.message); return; }
    loadCreatorPhotos(AGState.editMemberId);
  };

  function prefillCreatorForm(c) {
    // 切換成編輯模式 (state)
    AGState.editMemberId = c.member_id;

    // 預填基本欄位
    document.getElementById('agDisplayName').value = c.display_name || '';
    document.getElementById('agTagline').value = c.tagline || '';
    document.getElementById('agBio').value = c.bio || '';
    document.getElementById('agJoiningStory').value = c.joining_story || '';
    document.getElementById('agEngravingQuote').value = c.engraving_quote || '';
    document.getElementById('agVideoUrl').value = c.video_url || '';
    document.getElementById('agVideoTitle').value = c.video_title || '';

    // 社群連結
    const sl = c.social_links || {};
    document.getElementById('agIg').value = sl.instagram || '';
    document.getElementById('agFeaturedIgUrl').value = c.featured_ig_post_url || '';
    document.getElementById('agFb').value = sl.facebook || '';
    document.getElementById('agWebsite').value = sl.website || '';
    document.getElementById('agLine').value = sl.line || '';
    document.getElementById('agEmail').value = sl.email || '';

    // 頭像
    if (c.avatar_url) {
      const ed = document.getElementById('agAvatar');
      if (ed) ed.innerHTML = `<img src="${escapeHtml(c.avatar_url)}" alt="">`;
      AGState.avatarBase64 = c.avatar_url;
      AGState.existingAvatarUrl = c.avatar_url;
    }

    // 緣分照片
    if (c.joining_photo_url) {
      const preview = document.getElementById('agJoiningPhotoPreview');
      if (preview) {
        preview.innerHTML = `<img src="${escapeHtml(c.joining_photo_url)}" alt="" />`;
      }
      const clearBtn = document.getElementById('agJoiningPhotoClear');
      if (clearBtn) clearBtn.style.display = 'flex';
      AGState.existingJoiningPhotoUrl = c.joining_photo_url;
    }

    // 自訂區塊
    const cbList = document.getElementById('agCustomBlocksList');
    if (cbList && Array.isArray(c.custom_blocks) && c.custom_blocks.length > 0) {
      cbList.innerHTML = '';
      c.custom_blocks.forEach((data, i) => {
        const wrapper = document.createElement('div');
        wrapper.innerHTML = agRenderCustomBlock(i, data);
        const blockEl = wrapper.firstElementChild;
        cbList.appendChild(blockEl);
        agBindCustomBlockEvents(blockEl);
      });
    }

    // 編輯模式: 改按鈕文字
    const saveBtn = document.getElementById('agSaveBtn');
    if (saveBtn) saveBtn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i><span>儲存變更</span>';

    // KOL 主圖
    if (c.kol_main_image_url) {
      const preview = document.getElementById('agKolMainPreview');
      if (preview) {
        preview.innerHTML = `<img src="${escapeHtml(c.kol_main_image_url)}" alt="" />`;
      }
      const clearBtn = document.getElementById('agKolMainClear');
      if (clearBtn) clearBtn.style.display = 'flex';
      AGState.existingKolMainUrl = c.kol_main_image_url;
    }

    // 「分享照片」區: 僅官方 (virt-) 創作者顯示
    const shareSec = document.getElementById('agShareSection');
    if (shareSec) {
      const isVirt = (c.member_id || '').startsWith('virt-');
      shareSec.style.display = isVirt ? '' : 'none';
      if (isVirt) {
        renderCreatorPhotos([]);  // 先顯示 + 方框
        if (c.member_id) loadCreatorPhotos(c.member_id);
      }
    }
  }


  function agAddCustomBlock() {
    const list = document.getElementById('agCustomBlocksList');
    if (!list) return;
    const empty = list.querySelector('.empty-text');
    if (empty) empty.remove();

    const idx = list.querySelectorAll('.custom-block').length;
    const wrapper = document.createElement('div');
    wrapper.innerHTML = agRenderCustomBlock(idx);
    const blockEl = wrapper.firstElementChild;
    list.appendChild(blockEl);
    agBindCustomBlockEvents(blockEl);
  }

  function agRenderCustomBlock(index, data) {
    data = data || {};
    const hasImage = !!data.image;
    return `
      <div class="custom-block" data-index="${index}">
        <div class="custom-block-h">
          <span class="custom-block-num">區塊 ${index + 1}</span>
          <button class="custom-block-remove" type="button" title="刪除此區塊">
            <i class="fa-solid fa-trash"></i>
          </button>
        </div>
        <div class="editor-row">
          <div class="editor-label">標題</div>
          <div><input class="editor-input cb-title" placeholder="請輸入區塊標題" value="${escapeHtml(data.title || '')}"/></div>
        </div>
        <div class="editor-row">
          <div class="editor-label">圖片</div>
          <div class="img-upload-wrap cb-photo-wrap" data-field="cb_image" data-aspect="4:5" style="max-width:200px">
            <div class="img-upload-preview cb-photo-preview">
              ${hasImage
                ? `<img src="${escapeHtml(data.image)}" alt="" />`
                : `<span class="img-upload-placeholder"><i class="fa-regular fa-image"></i> 選填 (4:5)</span>`}
            </div>
            <button type="button" class="img-upload-clear cb-photo-clear" aria-label="移除圖片" style="${hasImage ? 'display:flex' : 'display:none'}">
              <i class="fa-solid fa-xmark"></i>
            </button>
            <input type="file" class="img-upload-input cb-photo-input" accept="image/*">
            <input type="hidden" class="cb-image" value="${escapeHtml(data.image || '')}"/>
            <input type="hidden" class="cb-image-base64" value=""/>
            <p class="editor-hint">建議比例 4:5 · 建議尺寸 800 × 1000 px</p>
          </div>
        </div>
        <div class="editor-row">
          <div class="editor-label">內文</div>
          <div><textarea class="editor-area cb-text" placeholder="請輸入區塊內文(可空一行分段)">${escapeHtml(data.text || '')}</textarea></div>
        </div>
      </div>
    `;
  }

  function agBindCustomBlockEvents(blockEl) {
    // 刪除整個區塊
    blockEl.querySelector('.custom-block-remove')?.addEventListener('click', async () => {
      if (await LohasUI.confirm('確定要刪除此區塊?')) {
        blockEl.remove();
        agRenumberBlocks();
      }
    });

    // 圖片上傳 (4:5 裁切)
    const photoPreview = blockEl.querySelector('.cb-photo-preview');
    const photoInput = blockEl.querySelector('.cb-photo-input');
    const photoHidden = blockEl.querySelector('.cb-image');
    const photoBase64Hidden = blockEl.querySelector('.cb-image-base64');
    const photoClear = blockEl.querySelector('.cb-photo-clear');

    if (photoPreview && photoInput) {
      photoPreview.addEventListener('click', () => photoInput.click());
      photoInput.addEventListener('change', async e => {
        const file = e.target.files[0];
        if (!file || !file.type.startsWith('image/')) return;

        // 4:5 裁切
        let finalFile = file;
        if (window.LohasCropper) {
          const cropped = await window.LohasCropper.crop(file, {
            aspectRatio: 4 / 5,
            title: '裁切自訂區塊圖 · 4:5'
          });
          if (!cropped) { photoInput.value = ''; return; }
          finalFile = cropped;
        }

        const reader = new FileReader();
        reader.onload = ev => {
          photoPreview.innerHTML = `<img src="${ev.target.result}" alt="" />`;
          if (photoBase64Hidden) photoBase64Hidden.value = ev.target.result;
          // 顯示 ✕
          if (photoClear) photoClear.style.display = 'flex';
          photoInput._cbFile = finalFile;
        };
        reader.readAsDataURL(finalFile);
        photoInput.value = '';
      });
    }

    // ✕ 移除圖片 (但區塊保留)
    if (photoClear) {
      photoClear.addEventListener('click', e => {
        e.stopPropagation();
        photoPreview.innerHTML = '<span class="img-upload-placeholder"><i class="fa-regular fa-image"></i> 選填 (4:5)</span>';
        if (photoHidden) photoHidden.value = '';
        if (photoBase64Hidden) photoBase64Hidden.value = '';
        if (photoInput) {
          photoInput.value = '';
          photoInput._cbFile = null;
        }
        photoClear.style.display = 'none';
      });
    }
  }

  function agRenumberBlocks() {
    document.querySelectorAll('#agCustomBlocksList .custom-block').forEach((el, i) => {
      const num = el.querySelector('.custom-block-num');
      if (num) num.textContent = `區塊 ${i + 1}`;
    });
  }

  // 收集自訂區塊資料 (含上傳圖片到 Storage)
  async function agCollectCustomBlocks(sb, SUPABASE_BUCKET) {
    const blocks = [];
    const els = document.querySelectorAll('#agCustomBlocksList .custom-block');

    for (const el of els) {
      const title = el.querySelector('.cb-title')?.value || '';
      const text = el.querySelector('.cb-text')?.value || '';
      const photoInput = el.querySelector('.cb-photo-input');
      let image = el.querySelector('.cb-image')?.value || '';

      // 有新圖檔, 上傳到 Storage
      if (photoInput && photoInput._cbFile) {
        const file = photoInput._cbFile;
        const ext = getExt(file);
        const filePath = `creator-blocks/${Date.now()}-${crypto.randomUUID()}.${ext}`;
        const { error } = await sb.storage.from(SUPABASE_BUCKET).upload(filePath, file, { cacheControl: '3600', upsert: false });
        if (error) throw error;
        const { data } = sb.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
        image = data.publicUrl;
      }

      if (title || text || image) {
        blocks.push({ title, image, text });
      }
    }

    return blocks;
  }


  /* =============================================================
     刻圖管理 (manage-designs)
     - 全表列出 + 過濾 + 編輯 + 硬刪除
     ============================================================= */

  var mdState = {
    designs:        [],
    filtered:       [],
    editId:         null,
  };

  async function loadManageDesigns() {
    const sb = getSb();
    if (!sb) return;

    const grid = document.getElementById('mdGrid');
    if (!grid) return;
    grid.innerHTML = '<div class="md-empty">載入中...</div>';

    try {
      const { data, error } = await fetchAllPages((from, to) => sb.from('engraving_designs')
        .select('id, icons_id, legacy_id, name, slogan, keywords, designer_name, category, image_url, image_url_png, image_url_svg, status, type, creator_id, erp_number, price, is_show, like_count, share_count, collect_count, created_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to));

      if (error) throw error;

      mdState.designs = data || [];
      mdBindToolbar();
      mdApplyFilters();

    } catch (err) {
      console.error('[manage-designs] 載入失敗:', err);
      grid.innerHTML = '<div class="md-empty">載入失敗:' + err.message + '</div>';
    }
  }

  // 工具列只綁一次
  let mdToolbarBound = false;
  function mdBindToolbar() {
    if (mdToolbarBound) return;
    mdToolbarBound = true;

    document.getElementById('mdFilterStatus')?.addEventListener('change', mdApplyFilters);
    document.getElementById('mdFilterType')?.addEventListener('change', mdApplyFilters);
    document.getElementById('mdFilterShow')?.addEventListener('change', mdApplyFilters);
    document.getElementById('mdSearch')?.addEventListener('input', debounce(mdApplyFilters, 200));

    // 批次改價
    document.getElementById('mdBulkPriceBtn')?.addEventListener('click', mdBulkUpdatePrice);

    // 編輯 Modal
    document.getElementById('mdModalClose')?.addEventListener('click', mdCloseEditModal);
    document.getElementById('mdEditCancel')?.addEventListener('click', mdCloseEditModal);
    document.getElementById('mdEditSave')?.addEventListener('click', mdSaveEdit);
    document.getElementById('mdModalOverlay')?.addEventListener('click', e => {
      if (e.target.id === 'mdModalOverlay') mdCloseEditModal();
    });
  }

  function debounce(fn, ms) {
    let t;
    return function() { clearTimeout(t); t = setTimeout(() => fn.apply(this, arguments), ms); };
  }

  function mdApplyFilters() {
    const status = document.getElementById('mdFilterStatus')?.value || '';
    const type   = document.getElementById('mdFilterType')?.value || '';
    const show   = document.getElementById('mdFilterShow')?.value || '';
    const q      = (document.getElementById('mdSearch')?.value || '').toLowerCase().trim();

    mdState.filtered = mdState.designs.filter(d => {
      const showVal = d.is_show || '上架';  // NULL 視為上架
      const inTrash = showVal === '垃圾桶';

      // 垃圾桶篩選:只顯示垃圾桶的;其餘篩選一律排除垃圾桶
      if (show === 'trash') {
        if (!inTrash) return false;
      } else {
        if (inTrash) return false;  // 平常清單排除垃圾桶
        if (show === 'on'  && showVal !== '上架') return false;
        if (show === 'off' && showVal !== '下架') return false;
      }

      if (status && d.status !== status) return false;
      if (type && d.type !== type) return false;
      if (q) {
        const hay = [d.name, d.slogan, d.designer_name, d.category, d.keywords]
          .map(s => (s || '').toString().toLowerCase())
          .join(' ');
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });

    mdRenderTable();
    document.getElementById('mdCount').textContent =
      `共 ${mdState.filtered.length} / ${mdState.designs.length} 件`;
  }

  var _mdSvgFitCache = {};
  function mdFitSvgImages(scope){
    var imgs = (scope || document).querySelectorAll('img[data-svgfit="1"]');
    imgs.forEach(function(img){
      var url = img.getAttribute('src');
      if(!url) return;
      if(_mdSvgFitCache[url]){ if(_mdSvgFitCache[url]!=='skip') img.src = _mdSvgFitCache[url]; return; }
      fetch(url).then(function(r){ return r.text(); }).then(function(txt){
        var doc = new DOMParser().parseFromString(txt, 'image/svg+xml');
        var svg = doc.querySelector('svg');
        if(!svg){ _mdSvgFitCache[url]='skip'; return; }
        var holder = document.createElement('div');
        holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;opacity:0';
        document.body.appendChild(holder);
        holder.appendChild(svg);
        var bb;
        try { bb = svg.getBBox(); } catch(e){ bb = null; }
        if(!bb || !bb.width || !bb.height){ document.body.removeChild(holder); _mdSvgFitCache[url]='skip'; return; }
        var pad = Math.max(bb.width, bb.height) * 0.5;
        svg.setAttribute('viewBox', (bb.x-pad)+' '+(bb.y-pad)+' '+(bb.width+pad*2)+' '+(bb.height+pad*2));
        svg.removeAttribute('width');
        svg.removeAttribute('height');
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        var out = new XMLSerializer().serializeToString(svg);
        document.body.removeChild(holder);
        var dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(out);
        _mdSvgFitCache[url] = dataUrl;
        img.src = dataUrl;
      }).catch(function(){ _mdSvgFitCache[url]='skip'; });
    });
  }

  function mdRenderTable() {
    const container = document.getElementById('mdGrid');
    if (!container) return;

    if (!mdState.filtered.length) {
      container.innerHTML = '<div class="md-empty">沒有符合條件的設計</div>';
      return;
    }

    container.innerHTML = mdState.filtered.map(d => {
      const imgUrl = mdValidUrl(d.image_url_png) || mdValidUrl(d.image_url) || mdValidUrl(d.image_url_svg) || '';
      const statusLabel = { approved:'已通過', pending:'待審核', rejected:'已駁回' }[d.status] || d.status || '--';
      const typeLabel = { legacy:'舊官網', member:'官網上傳', store:'門市上傳' }[d.type] || d.type || '--';
      const designer = d.designer_name || '匿名';
      const isShow = d.is_show || '上架';
      const inTrash = isShow === '垃圾桶';
      const showOn = isShow === '上架';
      // 只有「已通過」且非垃圾桶的圖才能切上下架
      const showToggle = inTrash
        ? '<span class="md-switch disabled">垃圾桶</span>'
        : (d.status === 'approved'
          ? '<button class="md-switch ' + (showOn ? 'on' : 'off') + '" data-act="toggle-show" title="' + (showOn ? '點擊下架' : '點擊上架') + '">' +
              '<span class="md-switch-label">' + (showOn ? '上架' : '下架') + '</span>' +
              '<span class="md-switch-track"><span class="md-switch-thumb"></span></span>' +
            '</button>'
          : '<span class="md-switch disabled">—</span>');
      // 售價顯示
      const priceText = (d.price && Number(d.price) > 0)
        ? '<span class="md-card-price">$' + Number(d.price) + '</span>'
        : '<span class="md-card-price unset">未定價</span>';
      return (
        '<div class="md-card" data-id="' + escapeHtml(d.id) + '">' +
          // 頂部:狀態 pill + type + 上下架 toggle
          '<div class="md-card-top">' +
            '<div class="md-card-pills">' +
              '<span class="md-pill s-' + (d.status || 'pending') + '">' + statusLabel + '</span>' +
              '<span class="md-pill t-' + (d.type || 'member') + '">' + typeLabel + '</span>' +
            '</div>' +
            showToggle +
          '</div>' +
          // 圖片
          '<div class="md-card-cover">' + (imgUrl ? '<img class="md-cover-img"' + (/\.svg(\?|$)/i.test(imgUrl) ? ' data-svgfit="1"' : '') + ' src="' + escapeHtml(imgUrl) + '" alt="">' : '') + '</div>' +
          // 內文 (name + 售價 / by + 愛心)
          '<div class="md-card-body">' +
            '<div class="md-card-row">' +
              '<div class="md-card-name">' + escapeHtml(d.name || '(未命名)') + '</div>' +
              priceText +
            '</div>' +
            '<div class="md-card-row sub">' +
              '<div class="md-card-by">by ' + escapeHtml(designer) + (d.category ? ' · ' + escapeHtml(d.category) : '') + '</div>' +
              '<div class="md-card-likes"><i class="fa-regular fa-heart"></i>' + (d.like_count || 0) + '</div>' +
            '</div>' +
          '</div>' +
          // 底部按鈕 (垃圾桶:只剩永久刪除;一般:編輯+SVG+移至垃圾桶)
          '<div class="md-card-actions">' +
            (inTrash
              ? '<button class="md-act-btn danger" data-act="purge"><i class="fa-solid fa-trash-can"></i> 永久刪除</button>'
              : (
                '<button class="md-act-btn" data-act="edit"><i class="fa-solid fa-pen"></i> 編輯</button>' +
                (d.image_url_svg ? '<button class="md-act-btn" data-act="download-svg"><i class="fa-solid fa-file-arrow-down"></i> SVG</button>' : '') +
                /* 重新描圖:只有【有 PNG 可以重描】時才出現。
                   沒有 PNG 的話按了也只會失敗,不如不要給。 */
                ((mdValidUrl(d.image_url_png) || mdValidUrl(d.image_url))
                  ? '<button class="md-act-btn" data-act="retrace" title="用現在的描圖管線,從 PNG 重新產生 SVG"><i class="fa-solid fa-wand-magic-sparkles"></i> 重新描圖</button>'
                  : '') +
                '<button class="md-act-btn danger" data-act="delete"><i class="fa-solid fa-trash"></i> 刪除</button>'
              )
            ) +
          '</div>' +
        '</div>'
      );
    }).join('');

    // SVG 封面自動填滿
    mdFitSvgImages(container);

    // 點卡片
    container.querySelectorAll('.md-card').forEach(card => {
      card.addEventListener('click', e => {
        const act = e.target.closest('[data-act]')?.dataset?.act;
        const id  = card.dataset.id;
        if (act === 'edit')         { mdOpenEditModal(id); return; }
        if (act === 'delete')       { mdDeleteDesign(id); return; }
        if (act === 'purge')        { mdPurgeDesign(id); return; }
        if (act === 'toggle-show')  { mdToggleShow(id); return; }
        if (act === 'download-svg') { mdDownloadSvg(id); return; }
        if (act === 'retrace')      { mdRetrace(id, e.target.closest('[data-act]')); return; }
        // 垃圾桶的卡:點其他地方不開編輯
        const dd = mdState.designs.find(x => String(x.id) === String(id));
        if (dd && (dd.is_show || '上架') === '垃圾桶') return;
        // 點卡片其他地方 → 直接開編輯 Modal
        mdOpenEditModal(id);
      });
    });
  }


  async function mdDownloadSvg(id) {
    const d = mdState.designs.find(x => String(x.id) === String(id));
    if (!d || !d.image_url_svg) {
      await LohasUI.alert('此刻圖沒有 SVG 檔');
      return;
    }
    try {
      const res = await fetch(d.image_url_svg);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const safeName = (d.name || 'engraving').replace(/[\\/:*?"<>|]/g, '_').slice(0, 50);
      const filename = safeName + '.svg';

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('[mdDownloadSvg]', err);
      await LohasUI.alert('下載失敗:' + (err.message || err));
    }
  }


  /* ===== 重新描圖:從 PNG 重新產生 SVG =====
     ===================================================================
     為什麼需要這個(2026-09-03):

     刻圖市集上架中、有 SVG 的 472 張裡,有 45 張的 SVG 是
     【imagetracer 描的】—— 那是 potrace 失敗時的 fallback,品質明顯較差。
     它們會變成這樣不是因為圖不好,而是客人按上傳的那一刻 potrace 的 WASM
     還沒從 CDN 載完,於是靜靜降級(這個 bug 已在 potrace-loader.js 修掉,
     但【已經存下來的 SVG 不會自己變好】)。

     實例:楊承翰的「Domo」(戴螃蟹帽的貓)
         現在線上   14KB · 22 條路徑 · imagetracer
         重新描圖   49KB · 47 條路徑 · potrace     ← 條紋與鬍鬚回來了

     那 45 張【全部都有 PNG 可以重描】,所以這件事做得完。

     ⚠ 描圖用的是 upload-design.js 開出來的 traceImage —— 也就是客人上傳時
       走的【同一條管線】。不要在這裡自己寫一份:那條管線的每個常數都是
       量出來的、改過四輪,兩份會各自演化,而不一致不會有錯誤訊息。

     ⚠ 新的 SVG 存成【新檔案】,舊檔案一律保留不刪。
       這是在改線上資料,而覆蓋掉就沒有退路了。
       舊網址同時寫進 console 與 localStorage(mdRetraceHistory),要還原時
       把舊網址填回 image_url_svg 即可。 */

  // ⚠ 刻圖存在 engraving-uploads,【不是】LohasSupabase.CONFIG.STORAGE_BUCKET
  //   (那個是 gallery-uploads)。沿用那個常數會把 SVG 傳到錯的桶子,
  //   而上傳本身會成功 —— 錯誤要等到有人打開刻圖才看得出來。
  const MD_DESIGN_BUCKET = 'engraving-uploads';

  /* 從 SVG 內容判斷是誰描的。
     imagetracer 大量使用二次貝茲(Q),potrace 只產生三次貝茲(C) ——
     這是最可靠的指紋,比看檔名或時間準。 */
  function mdSvgProfile(text) {
    const ds = [...text.matchAll(/\sd="([^"]*)"/g)].map(m => m[1]).join('');
    const hasQ = /[Qq]/.test(ds);
    const hasC = /[Cc]/.test(ds);
    return {
      kb: Math.round(text.length / 1024),
      paths: (text.match(/<path/g) || []).length,
      tracer: hasQ ? 'imagetracer' : (hasC ? 'potrace' : '未知'),
    };
  }

  function mdRememberRetrace(entry) {
    try {
      const KEY = 'mdRetraceHistory';
      const list = JSON.parse(localStorage.getItem(KEY) || '[]');
      list.unshift(entry);
      localStorage.setItem(KEY, JSON.stringify(list.slice(0, 50)));
    } catch (e) {
      // 存不進去不影響重描本身,console 那一份才是主要紀錄
      console.warn('[mdRetrace] 歷史紀錄寫入失敗', e);
    }
  }

  async function mdRetrace(id, btn) {
    const d = mdState.designs.find(x => String(x.id) === String(id));
    if (!d) return;

    const srcUrl = mdValidUrl(d.image_url_png) || mdValidUrl(d.image_url);
    if (!srcUrl) { await LohasUI.alert('這張刻圖沒有 PNG,沒有東西可以重描。'); return; }
    if (/\.svg(\?|$)/i.test(srcUrl)) {
      await LohasUI.alert('這張的來源本身就是 SVG(向量),重新描圖只會把它降成點陣再描一次,反而更差。');
      return;
    }
    if (!window.LohasUploadDesign || !window.LohasUploadDesign.traceImage) {
      await LohasUI.alert('描圖模組沒有載入,請重新整理頁面再試。');
      return;
    }

    const sb = getSb();
    if (!sb) { await LohasUI.alert('資料庫連線失敗'); return; }

    const original = btn ? btn.innerHTML : '';
    const setBtn = (html, disabled) => {
      if (!btn) return;
      btn.innerHTML = html;
      btn.disabled = !!disabled;
    };

    try {
      setBtn('描圖中…', true);

      // 1. 先記下舊的長什麼樣,等一下拿來比 —— 沒有比較就看不出有沒有變好
      let before = null;
      if (d.image_url_svg) {
        try {
          const r = await fetch(d.image_url_svg);
          if (r.ok) before = mdSvgProfile(await r.text());
        } catch (e) {
          console.warn('[mdRetrace] 舊 SVG 讀不到,跳過比較', e);
        }
      }

      // 2. 抓 PNG,走跟客人上傳時完全同一條管線
      const res = await fetch(srcUrl);
      if (!res.ok) throw new Error('PNG 讀取失敗(HTTP ' + res.status + ')');
      const out = await window.LohasUploadDesign.traceImage(await res.blob());
      if (!out || !out.svgString) throw new Error('描圖沒有產生任何線稿');
      const after = mdSvgProfile(out.svgString);

      // 3. 把數字攤開讓人決定,不要默默覆蓋
      const msg = [
        '「' + (d.name || '未命名') + '」重新描圖完成',
        '',
        before
          ? '原本:' + before.paths + ' 條路徑 · ' + before.kb + 'KB · ' + before.tracer + ' 描的'
          : '原本:沒有 SVG',
        '現在:' + after.paths + ' 條路徑 · ' + after.kb + 'KB · potrace',
        '',
      ];
      if (before && after.paths < before.paths) {
        msg.push('⚠ 新的路徑數比舊的【少】,可能反而變差。', '建議先取消,把兩個 SVG 都下載下來看過再決定。', '');
      }
      msg.push('要用新的取代嗎?(舊檔案會保留,不會刪掉)');
      if (!await LohasUI.confirm(msg.join('\n'))) { setBtn(original, false); return; }

      setBtn('儲存中…', true);

      // 4. 存成新檔案,舊的不動
      const path = 'designs/retrace/' + d.id + '-' + Date.now() + '.svg';
      const { error: upErr } = await sb.storage
        .from(MD_DESIGN_BUCKET)
        .upload(path, new Blob([out.svgString], { type: 'image/svg+xml' }),
                { contentType: 'image/svg+xml', upsert: false });
      if (upErr) throw new Error('SVG 上傳失敗:' + upErr.message);

      const { data: pub } = sb.storage.from(MD_DESIGN_BUCKET).getPublicUrl(path);
      const newUrl = pub && pub.publicUrl;
      if (!newUrl) throw new Error('拿不到新 SVG 的公開網址');

      /* 5. 換掉欄位 —— 走 design 函式,不要直接打表。
         🚨 2026-09-05:原本這裡是
              sb.from('engraving_designs').update({image_url_svg}).eq('id', d.id)
            同一天稍晚把 UPDATE 政策縮成「只有 creator_id is null 的列」
            之後,這個 update 就變成【影響 0 列】—— 而 supabase-js 對
            「被 RLS 濾掉」不回錯誤,所以 updErr 是 null,
            畫面照樣顯示「完成 22 → 47」,SVG 也照樣傳上 Storage,
            只有資料庫那一行沒變。無聲。

         design 函式走 service_role,不受那條政策影響,而且它會檢查
         「到底改到幾列」,0 列會明確回 404。 */
      const fnRes = await fetch(
        'https://hqdmyxxrskvllkcedybl.supabase.co/functions/v1/design',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'retrace',
            token: (window.LohasAuth && window.LohasAuth.getToken)
              ? window.LohasAuth.getToken() : '',
            id: d.id,
            svg_url: newUrl,
          }),
        },
      );
      const fnJson = await fnRes.json().catch(() => ({}));
      if (String(fnJson.code) !== '200') {
        throw new Error('資料庫更新失敗:' + (fnJson.message || ('HTTP ' + fnRes.status)));
      }

      const record = {
        id: d.id, name: d.name || '', at: new Date().toISOString(),
        oldUrl: d.image_url_svg || null, newUrl: newUrl,
        oldPaths: before ? before.paths : null, newPaths: after.paths,
      };
      console.info('[mdRetrace] 完成', record);
      mdRememberRetrace(record);

      d.image_url_svg = newUrl;
      await LohasUI.alert('完成:' + (before ? before.paths + ' → ' : '') + after.paths + ' 條路徑。\n\n' +
            '舊檔案沒有刪除。要還原的話,舊網址在 Console 與 localStorage 的 mdRetraceHistory 裡。');
      mdRenderTable();

    } catch (err) {
      console.error('[mdRetrace]', err);
      await LohasUI.alert('重新描圖失敗:' + (err.message || err));
      setBtn(original, false);
    }
  }


  async function mdBulkUpdatePrice() {
    const targetCount = mdState.filtered.length;
    if (targetCount === 0) {
      await LohasUI.alert('目前篩選結果為 0 筆,無可改價的對象');
      return;
    }

    const input = await LohasUI.prompt(
      '批次修改售價\n\n' +
      '⚠️ 將套用到目前篩選結果共 ' + targetCount + ' 筆刻圖\n' +
      '(請先用上方的狀態 / 來源 / 搜尋篩出要改的範圍)\n\n' +
      '請輸入售價(元):\n' +
      '  輸入 0 = 全部設為「未定價」\n' +
      '  其他 = 全部設為該數字',
      '500'
    );
    if (input === null) return;
    const priceNum = parseInt(input.trim(), 10);
    if (isNaN(priceNum) || priceNum < 0) {
      await LohasUI.alert('請輸入有效的非負整數');
      return;
    }

    const finalPrice = priceNum === 0 ? null : priceNum;
    const displayPrice = priceNum === 0 ? '未定價' : '$' + priceNum;

    if (!await LohasUI.confirm('確定要把這 ' + targetCount + ' 筆刻圖售價全部設成「' + displayPrice + '」?')) return;

    const sb = getSb();
    if (!sb) return;

    const btn = document.getElementById('mdBulkPriceBtn');
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 處理中...'; }

    try {
      const ids = mdState.filtered.map(d => d.id);
      /* 一次改多筆 —— 走 admin-write 的 match_values。
         它會回實際改到幾列,對不上就講出來:篩選 40 筆只改到 3 筆
         是一個要看得見的事實,不是可以無聲吞掉的差異。 */
      const res = await adminWrite('engraving_designs', 'update',
        { price: finalPrice }, null, ids);
      if (res && typeof res.affected === 'number' && res.affected !== ids.length) {
        await LohasUI.alert('注意:預期改 ' + ids.length + ' 筆,實際改到 ' + res.affected + ' 筆。\n請重新整理確認。');
      }

      // 同步本地
      mdState.designs.forEach(d => {
        if (ids.includes(d.id)) d.price = finalPrice;
      });

      LohasUI.toast('已成功將 ' + targetCount + ' 筆刻圖售價設為「' + displayPrice + '」', 'ok');
      mdApplyFilters();

    } catch (err) {
      console.error('[mdBulkUpdatePrice]', err);
      await LohasUI.alert('批次改價失敗:' + (err.message || err));
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-tag"></i> 批次改價'; }
    }
  }


  async function mdToggleShow(id) {
    const d = mdState.designs.find(x => String(x.id) === String(id));
    if (!d) return;

    const currentShow = d.is_show || '上架';
    const newShow = currentShow === '上架' ? '下架' : '上架';

    const sb = getSb();
    if (!sb) return;

    try {
      await adminWrite('engraving_designs', 'update', { is_show: newShow }, id);

      d.is_show = newShow;
      mdApplyFilters();

      // 下架 → 通知會員 (出現在會員「我的刻圖」上方,看過關掉就不再出現)
      if (newShow === '下架' && d.creator_id) {
        try {
          await sb.from('member_notices').insert({
            member_erpid: String(d.creator_id),
            design_id: id,
            type: 'unlist',
            message: `您的刻圖「${d.name || '(未命名)'}」已被下架,如有疑問請聯繫客服。`,
            is_dismissed: false,
          });
        } catch (nErr) {
          console.warn('[manage-designs] 下架通知寫入失敗(不影響):', nErr);
        }
      }

    } catch (err) {
      console.error('[manage-designs] 切換上架失敗:', err);
      await LohasUI.alert('切換失敗:' + err.message);
    }
  }

  function mdValidUrl(u) {
    return (u && typeof u === 'string' && u.trim() !== '' && /^https?:\/\//.test(u)) ? u : '';
  }
  function mdOpenEditModal(id) {
    const d = mdState.designs.find(x => String(x.id) === String(id));
    if (!d) return;
    mdState.editId = id;

    document.getElementById('mdEditName').value     = d.name || '';
    document.getElementById('mdEditSlogan').value   = d.slogan || '';
    document.getElementById('mdEditCategory').value = d.category || '';
    document.getElementById('mdEditKeywords').value = d.keywords || '';
    document.getElementById('mdEditDesigner').value = d.designer_name || '';
    document.getElementById('mdEditErp').value      = d.erp_number || '';
    document.getElementById('mdEditCreator').value  = d.creator_id || '';
    document.getElementById('mdEditPrice').value    = d.price || '';

    document.getElementById('mdModalOverlay').hidden = false;
    setTimeout(() => document.getElementById('mdEditName').focus(), 50);
  }

  function mdCloseEditModal() {
    document.getElementById('mdModalOverlay').hidden = true;
    mdState.editId = null;
  }

  async function mdSaveEdit() {
    if (!mdState.editId) return;
    const sb = getSb();
    if (!sb) return;

    const saveBtn = document.getElementById('mdEditSave');
    saveBtn.disabled = true;
    saveBtn.textContent = '儲存中...';

    try {
      const priceRaw = document.getElementById('mdEditPrice').value.trim();
      const priceNum = priceRaw ? Math.max(0, parseInt(priceRaw, 10) || 0) : null;
      const erpVal = document.getElementById('mdEditErp').value.trim();

      const payload = {
        name:          document.getElementById('mdEditName').value.trim(),
        slogan:        document.getElementById('mdEditSlogan').value.trim(),
        category:      document.getElementById('mdEditCategory').value.trim(),
        keywords:      document.getElementById('mdEditKeywords').value.trim(),
        designer_name: document.getElementById('mdEditDesigner').value.trim(),
        erp_number:    erpVal || null,
        price:         priceNum,
      };

      if (!payload.name) {
        await LohasUI.alert('名稱不可為空');
        return;
      }

      await adminWrite('engraving_designs', 'update', payload, mdState.editId);

      // 同步本地資料
      const idx = mdState.designs.findIndex(x => String(x.id) === String(mdState.editId));
      if (idx >= 0) {
        Object.assign(mdState.designs[idx], payload);
      }

      LohasUI.toast('已儲存', 'ok');
      mdCloseEditModal();
      mdApplyFilters();

    } catch (err) {
      console.error('[manage-designs] 儲存失敗:', err);
      await LohasUI.alert('儲存失敗:' + err.message);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '儲存';
    }
  }

  // 軟刪除:移到垃圾桶 (is_show = '垃圾桶'),資料與圖檔都保留
  async function mdDeleteDesign(id) {
    const d = mdState.designs.find(x => String(x.id) === String(id));
    if (!d) return;

    if (!await LohasUI.confirm(`確定將「${d.name || '(未命名)'}」移至垃圾桶?\n\n· 會從市集下架\n· 可在「垃圾桶」篩選中找到\n· 資料與圖檔都保留`)) return;

    const sb = getSb();
    if (!sb) return;

    try {
      await adminWrite('engraving_designs', 'update', { is_show: '垃圾桶' }, id);

      d.is_show = '垃圾桶';
      mdApplyFilters();
      LohasUI.toast('已移至垃圾桶', 'ok');

    } catch (err) {
      console.error('[manage-designs] 移至垃圾桶失敗:', err);
      await LohasUI.alert('操作失敗:' + err.message);
    }
  }

  // 永久刪除:真的從資料庫 + Storage 移除 (只有垃圾桶內的才能用)
  async function mdPurgeDesign(id) {
    const d = mdState.designs.find(x => String(x.id) === String(id));
    if (!d) return;

    if (!await LohasUI.confirm(`確定永久刪除「${d.name || '(未命名)'}」?\n\n⚠️ 這個動作會永久刪除:\n· 資料庫紀錄\n· Storage 內的圖檔(PNG + SVG)\n\n無法復原!`)) return;

    const sb = getSb();
    if (!sb) return;

    try {
      // 1. 先刪 Storage 檔案 (從 URL 抓 path)
      const filesToDelete = [];
      [d.image_url, d.image_url_png, d.image_url_svg].forEach(url => {
        const path = mdExtractStoragePath(url);
        if (path) filesToDelete.push(path);
      });

      if (filesToDelete.length) {
        const { error: storageErr } = await sb.storage
          .from('engraving-uploads')
          .remove(filesToDelete);
        if (storageErr) {
          console.warn('[manage-designs] Storage 刪除部分失敗(資料庫照刪):', storageErr);
        }
      }

      // 2. 刪資料庫紀錄
      await adminWrite('engraving_designs', 'delete', null, id);

      // 2.5 連這張刻圖的客服對話一起刪 (避免孤兒對話 → 會員端紅點消不掉)
      /* ⚠ 原本是 .delete().eq('design_id', id) —— 非主鍵條件。
         同上:先查 id,再照主鍵刪(match_values 一次最多 200 筆,
         單一作品的對話不會到那個量)。 */
      try {
        const ms = await adminRead('cs_messages',
          [{ col: 'design_id', op: 'eq', value: id }], { limit: 200 });
        const msgIds = (ms.rows || []).map(function (r) { return r.id; });
        if (msgIds.length) {
          await adminWrite('cs_messages', 'delete', null, null, msgIds);
        }
      } catch (csErr) {
        console.warn('[manage-designs] 刪除對話失敗(不影響):', csErr);
      }

      // 3. 同步本地狀態
      mdState.designs = mdState.designs.filter(x => String(x.id) !== String(id));
      mdApplyFilters();
      LohasUI.toast('已永久刪除', 'ok');

    } catch (err) {
      console.error('[manage-designs] 永久刪除失敗:', err);
      await LohasUI.alert('刪除失敗:' + err.message);
    }
  }

  // 從完整 publicUrl 抓出 bucket 內的 path
  // 例如: https://xxx.supabase.co/storage/v1/object/public/engraving-uploads/designs/123/abc.png
  //   → designs/123/abc.png
  function mdExtractStoragePath(url) {
    if (!url || typeof url !== 'string') return null;
    const m = url.match(/\/engraving-uploads\/(.+)$/);
    return m ? m[1] : null;
  }


  /* =============================================================
     分享牆管理 (manage-shares)
     - 抓 gallery_posts (photo + story)
     - 編輯標題/故事/主題/承載物
     - 硬刪除 (Storage 圖檔也刪)
     ============================================================= */

  var msState = {
    posts:    [],
    filtered: [],
    editId:   null,
  };

  async function loadManageShares() {
    const sb = getSb();
    if (!sb) return;

    const grid = document.getElementById('msGrid');
    if (!grid) return;
    grid.innerHTML = '<div class="md-empty">載入中...</div>';

    try {
      const { data, error } = await sb.from('gallery_posts')
        .select('id, title, topic, carrier, story, type, image_urls, main_image_url, status, customer_name, member_id, reject_reason, created_at')
        .order('created_at', { ascending: false })
        .limit(2000);

      if (error) throw error;

      msState.posts = data || [];
      msBindToolbar();
      msApplyFilters();

    } catch (err) {
      console.error('[manage-shares] 載入失敗:', err);
      grid.innerHTML = '<div class="md-empty">載入失敗:' + err.message + '</div>';
    }
  }

  let msToolbarBound = false;
  function msBindToolbar() {
    if (msToolbarBound) return;
    msToolbarBound = true;

    document.getElementById('msFilterStatus')?.addEventListener('change', msApplyFilters);
    document.getElementById('msFilterType')?.addEventListener('change', msApplyFilters);
    document.getElementById('msSearch')?.addEventListener('input', debounce(msApplyFilters, 200));

    document.getElementById('msModalClose')?.addEventListener('click', msCloseEditModal);
    document.getElementById('msEditCancel')?.addEventListener('click', msCloseEditModal);
    document.getElementById('msEditSave')?.addEventListener('click', msSaveEdit);
    document.getElementById('msModalOverlay')?.addEventListener('click', e => {
      if (e.target.id === 'msModalOverlay') msCloseEditModal();
    });
  }

  function msApplyFilters() {
    const status = document.getElementById('msFilterStatus')?.value || '';
    const type   = document.getElementById('msFilterType')?.value || '';
    const q      = (document.getElementById('msSearch')?.value || '').toLowerCase().trim();

    msState.filtered = msState.posts.filter(p => {
      if (status && p.status !== status) return false;
      if (type && p.type !== type) return false;
      if (q) {
        const hay = [p.title, p.customer_name, p.story, p.topic]
          .map(s => (s || '').toString().toLowerCase())
          .join(' ');
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });

    msRenderGrid();
    document.getElementById('msCount').textContent =
      `共 ${msState.filtered.length} / ${msState.posts.length} 則`;
  }

  function msRenderGrid() {
    const container = document.getElementById('msGrid');
    if (!container) return;

    if (!msState.filtered.length) {
      container.innerHTML = '<div class="md-empty">沒有符合條件的分享</div>';
      return;
    }

    container.innerHTML = msState.filtered.map(p => {
      const imgUrl = mdValidUrl(p.main_image_url) || mdValidUrl((p.image_urls || [])[0]) || '';
      const statusLabel = { approved:'已通過', pending:'待審核', rejected:'已駁回' }[p.status] || p.status || '--';
      const typeLabel = { photo:'照片', story:'故事' }[p.type] || p.type || '--';
      const name = p.customer_name || '匿名';
      const excerpt = (p.story || '').replace(/\s+/g, ' ').trim().slice(0, 50);
      return (
        '<div class="md-card" data-id="' + escapeHtml(p.id) + '">' +
          '<div class="md-card-top">' +
            '<div class="md-card-pills">' +
              '<span class="md-pill s-' + (p.status || 'pending') + '">' + statusLabel + '</span>' +
              '<span class="md-pill t-' + (p.type || 'photo') + '">' + typeLabel + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="md-card-cover">' + (imgUrl ? '<img class="md-cover-img"' + (/\.svg(\?|$)/i.test(imgUrl) ? ' data-svgfit="1"' : '') + ' src="' + escapeHtml(imgUrl) + '" alt="">' : '') + '</div>' +
          '<div class="md-card-body">' +
            '<div class="md-card-row">' +
              '<div class="md-card-name">' + escapeHtml(p.title || '(未命名)') + '</div>' +
            '</div>' +
            (excerpt ? '<div class="md-card-slogan">' + escapeHtml(excerpt) + '</div>' : '') +
            '<div class="md-card-row sub">' +
              '<div class="md-card-by">by ' + escapeHtml(name) + (p.topic ? ' · ' + escapeHtml(p.topic) : '') + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="md-card-actions">' +
            '<button class="md-act-btn" data-act="edit"><i class="fa-solid fa-pen"></i> 編輯</button>' +
            '<button class="md-act-btn danger" data-act="delete"><i class="fa-solid fa-trash"></i> 刪除</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    container.querySelectorAll('.md-card').forEach(card => {
      card.addEventListener('click', e => {
        const act = e.target.closest('[data-act]')?.dataset?.act;
        const id  = card.dataset.id;
        if (act === 'edit')   { msOpenEditModal(id); return; }
        if (act === 'delete') { msDeletePost(id); return; }
        msOpenEditModal(id);
      });
    });
  }

  function msOpenEditModal(id) {
    const p = msState.posts.find(x => String(x.id) === String(id));
    if (!p) return;
    msState.editId = id;

    document.getElementById('msEditTitle').value   = p.title || '';
    document.getElementById('msEditStory').value   = p.story || '';
    document.getElementById('msEditTopic').value   = p.topic || '';
    document.getElementById('msEditCarrier').value = p.carrier || '';

    document.getElementById('msModalOverlay').hidden = false;
    setTimeout(() => document.getElementById('msEditTitle').focus(), 50);
  }

  function msCloseEditModal() {
    document.getElementById('msModalOverlay').hidden = true;
    msState.editId = null;
  }

  async function msSaveEdit() {
    if (!msState.editId) return;
    const sb = getSb();
    if (!sb) return;

    const saveBtn = document.getElementById('msEditSave');
    saveBtn.disabled = true;
    saveBtn.textContent = '儲存中...';

    try {
      const payload = {
        title:   document.getElementById('msEditTitle').value.trim(),
        story:   document.getElementById('msEditStory').value.trim(),
        topic:   document.getElementById('msEditTopic').value.trim(),
        carrier: document.getElementById('msEditCarrier').value.trim(),
      };

      if (!payload.title) { await LohasUI.alert('標題不可為空'); return; }

      await adminWrite('gallery_posts', 'update', payload, msState.editId);

      const idx = msState.posts.findIndex(x => String(x.id) === String(msState.editId));
      if (idx >= 0) Object.assign(msState.posts[idx], payload);

      LohasUI.toast('已儲存', 'ok');
      msCloseEditModal();
      msApplyFilters();

    } catch (err) {
      console.error('[manage-shares] 儲存失敗:', err);
      await LohasUI.alert('儲存失敗:' + err.message);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '儲存';
    }
  }

  async function msDeletePost(id) {
    const p = msState.posts.find(x => String(x.id) === String(id));
    if (!p) return;

    if (!await LohasUI.confirm(`確定刪除「${p.title || '(未命名)'}」?\n\n⚠️ 這個動作會永久刪除:\n· 資料庫紀錄\n· Storage 內所有圖檔\n\n無法復原`)) return;

    const sb = getSb();
    if (!sb) return;

    try {
      // 1. 刪 Storage 檔案 (image_urls 是 array)
      const allImages = [p.main_image_url, ...(p.image_urls || [])].filter(Boolean);
      const filesToDelete = allImages
        .map(url => msExtractStoragePath(url))
        .filter(Boolean);

      if (filesToDelete.length) {
        // gallery_posts 用的 bucket 名稱(可能是 gallery-uploads,猜測)
        const { error: storageErr } = await sb.storage
          .from('gallery-uploads')
          .remove(filesToDelete);
        if (storageErr) {
          console.warn('[manage-shares] Storage 刪除部分失敗(資料庫照刪):', storageErr);
        }
      }

      // 2. 刪資料庫紀錄
      await adminWrite('gallery_posts', 'delete', null, id);

      msState.posts = msState.posts.filter(x => String(x.id) !== String(id));
      msApplyFilters();
      LohasUI.toast('已刪除', 'ok');

    } catch (err) {
      console.error('[manage-shares] 刪除失敗:', err);
      await LohasUI.alert('刪除失敗:' + err.message);
    }
  }

  function msExtractStoragePath(url) {
    if (!url || typeof url !== 'string') return null;
    const m = url.match(/\/gallery-uploads\/(.+)$/);
    return m ? m[1] : null;
  }


  // ================================================================
  // 聯名活動 (IP 合作) 管理 - v2 (對齊 ag-modal + cropper + storage)
  // ================================================================
  (function initCollabManager(){
    const sb = function(){
      return window.LohasSupabase && window.LohasSupabase.getClient && window.LohasSupabase.getClient();
    };
    const SUPABASE_BUCKET = window.LohasSupabase?.CONFIG?.STORAGE_BUCKET || 'gallery-uploads';

    const $ = id => document.getElementById(id);
    const list = $('collabList');
    const modal = $('collabEditModal');
    if(!list || !modal) return;

    // ====== 編輯狀態 ======
    let currentCollab = null;
    let currentPackages = [];
    let currentDesigns = [];
    let currentPhotos = [];

    // 圖檔暫存 (新檔)
    const pendingFiles = {
      hero_image_url: null,
      story_image_url: null,
      creator_avatar_url: null,
      packages_group_photo_url: null,
      // 子表的圖檔用 row 內 _pendingFile 屬性
    };

    // 篩選狀態
    let filterText = '';
    let filterStatus = '';
    let filterCategory = '';
    let allCollabs = [];

    // ====== 工具 ======
    // 「已…」開頭的是成功訊息 → 右下角 toast,不擋流程;
    // 其餘(失敗、必填、格式錯誤…)照舊跳框,要按確定才關,免得漏看
    function toast(msg){
      if (/^(已|順序已)/.test(String(msg))) LohasUI.toast(msg, 'ok');
      else LohasUI.alert(msg);
    }
    function esc(s){
      return String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    function val(id){
      const el = $(id);
      if(!el) return null;
      if(el.type === 'checkbox') return el.checked;
      if(el.type === 'number') return el.value === '' ? null : Number(el.value);
      if(el.type === 'datetime-local') return el.value ? new Date(el.value).toISOString() : null;
      return el.value || null;
    }
    function setVal(id, v){
      const el = $(id);
      if(!el) return;
      if(el.type === 'checkbox'){ el.checked = !!v; return; }
      if(el.type === 'datetime-local' && v){
        try {
          // 用本地時區轉換 (不能用 toISOString,那會變 UTC,造成顯示時間少 8 小時)
          const d = new Date(v);
          const pad = n => String(n).padStart(2, '0');
          el.value = d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate())
                   + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
        } catch(e){ el.value = ''; }
        return;
      }
      el.value = v == null ? '' : v;
    }
    function getExt(file){
      if(!file) return 'jpg';
      const n = file.name || '';
      const m = n.match(/\.([a-z0-9]+)$/i);
      return m ? m[1].toLowerCase() : 'jpg';
    }

    // ====== Cropper + Storage upload ======
    async function cropImage(file, aspectStr){
      if(!window.LohasCropper) return file;
      let ratio = NaN;
      if(aspectStr){
        const parts = aspectStr.split(':');
        if(parts.length === 2){
          ratio = Number(parts[0]) / Number(parts[1]);
        }
      }
      const cropped = await window.LohasCropper.crop(file, {
        aspectRatio: isFinite(ratio) ? ratio : 1,
        title: '裁切圖片 · ' + (aspectStr || '1:1')
      });
      return cropped || null;
    }

    async function uploadFile(file, folder){
      if(!file) return null;
      const client = sb();
      if(!client) throw new Error('Supabase 未配置');
      const ext = getExt(file);
      const filePath = `${folder}/${Date.now()}-${crypto.randomUUID()}.${ext}`;
      const { error } = await client.storage.from(SUPABASE_BUCKET).upload(filePath, file, { cacheControl: '3600', upsert: false });
      if(error) throw error;
      const { data } = client.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
      return data.publicUrl;
    }

    // ====== 載入列表 ======
    async function loadList(){
      const client = sb();
      if(!client){ list.innerHTML = '<div class="empty-state">Supabase 未配置</div>'; return; }

      list.innerHTML = '<div class="empty-state">載入中...</div>';
      // 走 admin-read:anon 讀不到草稿(2026-10-12 收掉 collabs 的全開讀取)
      const { data, error } = await window.LohasAdminReadRows('collabs', [], {
        orders: [{ col: 'sort_order', ascending: true }, { col: 'created_at', ascending: false }]
      });

      if(error){
        list.innerHTML = '<div class="empty-state">載入失敗: ' + esc(error.message) + '</div>';
        return;
      }
      allCollabs = data || [];
      renderList();
    }

    function renderList(){
      // 更新副標計數
      const subEl = $('collabListSub');
      if(subEl) subEl.textContent = allCollabs.length + ' 個聯名活動';

      let arr = allCollabs;
      if(filterText){
        const q = filterText.toLowerCase();
        arr = arr.filter(c =>
          (c.brand_name || '').toLowerCase().includes(q) ||
          (c.slug || '').toLowerCase().includes(q) ||
          (c.hero_title || '').toLowerCase().includes(q)
        );
      }
      if(filterStatus) arr = arr.filter(c => c.status === filterStatus);
      if(filterCategory) arr = arr.filter(c => c.category === filterCategory);

      if(!arr.length){
        list.innerHTML = '<div class="empty-state">' + (allCollabs.length ? '沒有符合篩選的聯名' : '還沒有任何聯名活動,點右上「+ 新增聯名」開始建立') + '</div>';
        return;
      }

      const STATUS_LABEL = {
        draft: '草稿', upcoming: '即將推出', active: '進行中',
        ended: '已結束', archived: '封存'
      };
      const CAT_LABEL = {
        fashion: 'FASHION', character: 'CHARACTER', anime: 'ANIME'
      };

      list.innerHTML = arr.map(c => {
        const initials = (c.brand_name || '?').slice(0, 2);
        const avatarHtml = c.hero_image_url
          ? `<div class="creator-card-avatar" style="background-image:url('${esc(c.hero_image_url)}')"></div>`
          : `<div class="creator-card-avatar" style="background:${esc(c.theme_accent || '#F4F1EC')};color:${esc(c.theme_primary || '#50422D')}">${esc(initials)}</div>`;

        return `
          <div class="creator-card" data-id="${esc(c.id)}">
            ${avatarHtml}
            <div class="creator-card-body">
              <div class="creator-card-name-row">
                <span class="creator-card-name">${esc(c.brand_name || '未命名')}</span>
                <span class="creator-card-tag">${esc(CAT_LABEL[c.category] || c.category || '—')}</span>
                <span class="creator-card-tag ${c.status === 'active' ? 'featured' : c.status === 'draft' ? 'suspended' : ''}">${esc(STATUS_LABEL[c.status] || c.status)}</span>
                ${c.is_locked ? '<span class="creator-card-tag" style="background:#FFFBEC;color:#7A5A2B;border:1px solid #F0D87A"><i class="fa-solid fa-lock" style="font-size:10px"></i> 範例</span>' : ''}
              </div>
              <div class="creator-card-meta">
                <code>/collab.html?id=${esc(c.slug)}</code>
                ${c.hero_title ? ` · ${esc(c.hero_title)}` : ''}
                ${c.show_limit && c.limit_total ? ` · 限量 ${c.limit_total} 套` : ''}
              </div>
            </div>
            <div class="creator-card-actions">
              <a class="btn" href="collab.html?id=${esc(c.slug)}" target="_blank" rel="noopener" title="開啟前台">
                <i class="fa-solid fa-arrow-up-right-from-square"></i>查看
              </a>
              <button class="btn" data-act="edit-collab" data-id="${esc(c.id)}">
                <i class="fa-regular fa-pen-to-square"></i>編輯
              </button>
            </div>
          </div>
        `;
      }).join('');

      list.querySelectorAll('[data-act="edit-collab"]').forEach(btn => {
        btn.addEventListener('click', () => openEdit(btn.dataset.id));
      });
    }

    // ====== 新增 ======
    function openNew(){
      currentCollab = null;
      currentPackages = []; currentDesigns = []; currentPhotos = [];
      pendingFiles.hero_image_url = null;
      pendingFiles.story_image_url = null;
      pendingFiles.creator_avatar_url = null;
      pendingFiles.packages_group_photo_url = null;

      $('collabModalTitle').textContent = '新增聯名';
      $('collabDeleteBtn').style.display = 'none';
      // preview btn removed
      $('collabApplyTemplateBtn').style.display = '';  // 新增時顯示套公版

      // 清空 所有欄位
      ['cm_slug','cm_brand_name','cm_hero_title','cm_hero_subtitle','cm_hero_eyebrow',
       'cm_date_range_text','cm_launch_date_text','cm_available_stores',
       'cm_creator_name','cm_creator_subtitle','cm_interview_title','cm_interview_quote','cm_interview_full_link',
       'cm_start_date','cm_end_date','cm_story_paragraphs'].forEach(id => setVal(id, ''));

      setVal('cm_status', 'draft');
      setVal('cm_lifecycle_status', 'preorder');
      setVal('cm_category', 'character');
      setVal('cm_sort_order', 0);
      setVal('cm_show_countdown', false);
      setVal('cm_show_limit', false);
      setVal('cm_limit_total', '');
      setVal('cm_preorder_count', 0);
      setVal('cm_story_paragraphs', '');
      renderStoryBuilder([]);
      setVal('cm_theme_primary', '#7A2754');
      setVal('cm_theme_primary_picker', '#7A2754');
      setVal('cm_theme_accent', '#F8E4ED');
      setVal('cm_theme_accent_picker', '#F8E4ED');
      setVal('cm_theme_bg', '#FAF7F2');
      setVal('cm_theme_bg_picker', '#FAF7F2');

      updateSlugPreview();
      updateThemePreview();
      resetImagePreview('cm_hero_image_preview');
      resetImagePreview('cm_story_image_preview');
      resetImagePreview('cm_creator_avatar_preview', true);
      resetImagePreview('cm_packages_group_photo_preview');
      renderSubtables();

      modal.style.display = 'flex';
      document.body.style.overflow = 'hidden';
    }

    // ====== 編輯 ======
    async function openEdit(id){
      const client = sb();
      if(!client) return;

      const { data: c, error } = await window.LohasAdminReadOne('collabs', 'id', id);
      if(error || !c){ toast('載入失敗'); return; }

      currentCollab = c;
      pendingFiles.hero_image_url = null;
      pendingFiles.story_image_url = null;
      pendingFiles.creator_avatar_url = null;
      pendingFiles.packages_group_photo_url = null;

      $('collabModalTitle').textContent = '編輯:' + (c.brand_name || c.slug) + (c.is_locked ? ' 🔒 範例' : '');
      $('collabDeleteBtn').style.display = c.is_locked ? 'none' : '';
      $('collabApplyTemplateBtn').style.display = 'none';  // 編輯時不顯示

      setVal('cm_slug', c.slug);
      setVal('cm_status', c.status);
      setVal('cm_lifecycle_status', c.lifecycle_status || 'preorder');
      setVal('cm_category', c.category || 'character');
      setVal('cm_brand_name', c.brand_name);
      setVal('cm_sort_order', c.sort_order);
      setVal('cm_hero_title', c.hero_title);
      setVal('cm_hero_subtitle', c.hero_subtitle);
      setVal('cm_hero_eyebrow', c.hero_eyebrow);
      setVal('cm_show_countdown', c.show_countdown);
      setVal('cm_show_limit', c.show_limit);
      setVal('cm_start_date', c.start_date);
      setVal('cm_end_date', c.end_date);
      setVal('cm_date_range_text', c.date_range_text);
      setVal('cm_limit_total', c.limit_total);
      setVal('cm_preorder_count', c.preorder_count);
      setVal('cm_launch_date_text', c.launch_date_text);
      setVal('cm_available_stores', c.available_stores);
      // story_paragraphs (JSON array) → 餵給 builder
      renderStoryBuilder(c.story_paragraphs || []);
      setVal('cm_creator_name', c.creator_name);
      setVal('cm_creator_subtitle', c.creator_subtitle);
      setVal('cm_interview_title', c.interview_title);
      setVal('cm_interview_quote', c.interview_quote);
      setVal('cm_interview_full_link', c.interview_full_link);
      setVal('cm_theme_primary', c.theme_primary || '#7A2754');
      setVal('cm_theme_primary_picker', c.theme_primary || '#7A2754');
      setVal('cm_theme_accent', c.theme_accent || '#F8E4ED');
      setVal('cm_theme_accent_picker', c.theme_accent || '#F8E4ED');
      setVal('cm_theme_bg', c.theme_bg || '#FAF7F2');
      setVal('cm_theme_bg_picker', c.theme_bg || '#FAF7F2');

      updateSlugPreview();
      updateThemePreview();
      setImagePreview('cm_hero_image_preview', c.hero_image_url);
      setImagePreview('cm_story_image_preview', c.story_image_url);
      setImagePreview('cm_packages_group_photo_preview', c.packages_group_photo_url);
      setImagePreview('cm_creator_avatar_preview', c.creator_avatar_url, true);

      // 子表
      const [pkgRes, designRes, photoRes] = await Promise.all([
        client.from('collab_packages').select('*').eq('collab_id', id).order('sort_order'),
        client.from('collab_designs').select('*').eq('collab_id', id).order('sort_order'),
        client.from('collab_customer_photos').select('*').eq('collab_id', id).order('sort_order')
      ]);
      currentPackages = pkgRes.data || [];
      currentDesigns = designRes.data || [];
      currentPhotos = photoRes.data || [];
      renderSubtables();

      // preview btn removed

      modal.style.display = 'flex';
      document.body.style.overflow = 'hidden';
    }

    function closeModal(){
      modal.style.display = 'none';
      document.body.style.overflow = '';
    }

    // ====== Slug preview ======
    function updateSlugPreview(){
      const preview = $('cm_slug_preview');
      const slug = val('cm_slug');
      if(preview) preview.textContent = slug || 'xxx';
    }

    // ====== Image upload (Hero/Story/Avatar) ======
    function resetImagePreview(previewId, isCircle){
      const el = $(previewId);
      if(!el) return;
      const icon = isCircle ? 'fa-user' : 'fa-image';
      const txt = isCircle ? '' : ' 點擊上傳';
      el.innerHTML = `<span class="img-upload-placeholder"><i class="fa-solid ${icon}"></i>${txt}</span>`;
    }
    function setImagePreview(previewId, url){
      const el = $(previewId);
      if(!el) return;
      if(url){
        el.innerHTML = `<img src="${esc(url)}" alt="" />`;
      } else {
        el.innerHTML = `<span class="img-upload-placeholder"><i class="fa-solid fa-image"></i> 點擊上傳</span>`;
      }
      // 同步父 wrap 的叉叉按鈕
      const wrap = el.closest('.img-upload-wrap');
      if(wrap && wrap._updateClearBtn) wrap._updateClearBtn();
    }

    // ===== Story Builder (聯名故事段落) =====
    function renderStoryBuilder(paragraphs){
      const list = $('cm_story_list');
      if(!list) return;
      list.innerHTML = '';
      if(!paragraphs || !paragraphs.length){
        list.innerHTML = '<div class="story-empty">尚未新增段落,點下方「+ 新增段落」開始</div>';
        return;
      }
      paragraphs.forEach((p, idx) => {
        list.appendChild(makeStoryRow(p.type || 'p', p.text || '', idx, paragraphs.length));
      });
    }

    function makeStoryRow(type, text, idx, total){
      const row = document.createElement('div');
      row.className = 'story-row';
      row.dataset.type = type;
      row.innerHTML = `
        <select class="story-row-type">
          <option value="p"${type==='p'?' selected':''}>段落</option>
          <option value="quote"${type==='quote'?' selected':''}>引用</option>
        </select>
        <textarea class="story-row-text" rows="2" placeholder="${type==='quote'?'引用句(會顯示成斜體)':'段落內文'}">${escapeHtml(text)}</textarea>
        <div class="story-row-controls">
          <button type="button" class="story-row-btn" data-act="up" title="上移"${idx===0?' disabled':''}><i class="fa-solid fa-chevron-up"></i></button>
          <button type="button" class="story-row-btn" data-act="down" title="下移"${idx===total-1?' disabled':''}><i class="fa-solid fa-chevron-down"></i></button>
          <button type="button" class="story-row-btn danger" data-act="del" title="刪除"><i class="fa-solid fa-trash"></i></button>
        </div>
      `;
      // type change → 同步 dataset (套樣式)
      row.querySelector('.story-row-type').addEventListener('change', e => {
        row.dataset.type = e.target.value;
        const ta = row.querySelector('.story-row-text');
        if(ta) ta.placeholder = e.target.value === 'quote' ? '引用句(會顯示成斜體)' : '段落內文';
      });
      // 控制按鈕
      row.querySelectorAll('[data-act]').forEach(btn => {
        btn.addEventListener('click', () => handleStoryAction(row, btn.dataset.act));
      });
      return row;
    }

    function handleStoryAction(row, act){
      const list = $('cm_story_list');
      if(!list) return;
      if(act === 'del'){
        row.remove();
        // 沒了就顯示空狀態
        if(!list.querySelector('.story-row')){
          list.innerHTML = '<div class="story-empty">尚未新增段落,點下方「+ 新增段落」開始</div>';
        } else {
          refreshStoryRowButtons();
        }
      } else if(act === 'up'){
        const prev = row.previousElementSibling;
        if(prev && prev.classList.contains('story-row')) list.insertBefore(row, prev);
        refreshStoryRowButtons();
      } else if(act === 'down'){
        const next = row.nextElementSibling;
        if(next && next.classList.contains('story-row')) list.insertBefore(next, row);
        refreshStoryRowButtons();
      }
    }

    function refreshStoryRowButtons(){
      const rows = $('cm_story_list').querySelectorAll('.story-row');
      rows.forEach((row, idx) => {
        const upBtn = row.querySelector('[data-act="up"]');
        const downBtn = row.querySelector('[data-act="down"]');
        if(upBtn) upBtn.disabled = idx === 0;
        if(downBtn) downBtn.disabled = idx === rows.length - 1;
      });
    }

    function addStoryRow(type){
      const list = $('cm_story_list');
      if(!list) return;
      // 清空狀態
      const empty = list.querySelector('.story-empty');
      if(empty) empty.remove();
      const currentRows = list.querySelectorAll('.story-row');
      const newRow = makeStoryRow(type, '', currentRows.length, currentRows.length + 1);
      list.appendChild(newRow);
      refreshStoryRowButtons();
      // 自動 focus 新加的 textarea
      newRow.querySelector('.story-row-text')?.focus();
    }

    function collectStoryBuilder(){
      const list = $('cm_story_list');
      if(!list) return [];
      const rows = list.querySelectorAll('.story-row');
      return Array.from(rows).map(row => {
        const type = row.querySelector('.story-row-type')?.value || 'p';
        const text = row.querySelector('.story-row-text')?.value?.trim() || '';
        return { type, text };
      }).filter(p => p.text);
    }

    // ===== /Story Builder =====

    function bindMainImageUploads(){
      modal.querySelectorAll('.img-upload-wrap[data-field]').forEach(wrap => {
        if(wrap.dataset.bound) return;
        wrap.dataset.bound = '1';

        const field = wrap.dataset.field;
        const aspect = wrap.dataset.aspect || '1:1';
        const input = wrap.querySelector('.img-upload-input');
        const preview = wrap.querySelector('.img-upload-preview');

        if(!input || !preview) return;

        // preview 要 relative 給叉叉定位 (CSS 已 position:relative,但保險)
        if(getComputedStyle(preview).position === 'static') preview.style.position = 'relative';

        preview.addEventListener('click', () => input.click());

        // 加叉叉刪除按鈕到 preview 內
        let clearBtn = preview.querySelector('.img-upload-clear');
        if(!clearBtn){
          clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.className = 'img-upload-clear';
          clearBtn.innerHTML = '<i class="fa-solid fa-xmark"></i>';
          clearBtn.title = '移除圖片';
          clearBtn.style.cssText = 'position:absolute;top:6px;right:6px;width:26px;height:26px;background:rgba(0,0,0,0.65);color:#fff;border:none;border-radius:50%;cursor:pointer;font-size:12px;display:none;align-items:center;justify-content:center;z-index:5;padding:0';
          preview.appendChild(clearBtn);
        }

        clearBtn.addEventListener('click', e => {
          e.stopPropagation();
          e.preventDefault();
          pendingFiles[field] = null;
          if(currentCollab){
            currentCollab[field] = null;
          }
          preview.innerHTML = '<span class="img-upload-placeholder"><i class="fa-solid fa-image"></i> 點擊上傳</span>';
          // appendChild 一個新叉叉 (剛才 innerHTML 把它清掉了)
          preview.appendChild(clearBtn);
          clearBtn.style.display = 'none';
          input.value = '';
        });

        function updateClearBtn(){
          // setImagePreview / change handler 會 innerHTML 重設 preview,叉叉可能被清掉
          // 確保叉叉還在 preview 內
          if(!preview.contains(clearBtn)) preview.appendChild(clearBtn);
          const hasImg = !!preview.querySelector('img');
          clearBtn.style.display = hasImg ? 'flex' : 'none';
        }
        setTimeout(updateClearBtn, 50);

        input.addEventListener('change', async e => {
          const file = e.target.files?.[0];
          if(!file) return;

          const cropped = await cropImage(file, aspect);
          if(!cropped){ input.value = ''; return; }

          pendingFiles[field] = cropped;
          const reader = new FileReader();
          reader.onload = ev => {
            preview.innerHTML = `<img src="${ev.target.result}" alt="" />`;
            preview.appendChild(clearBtn);
            clearBtn.style.display = 'flex';
          };
          reader.readAsDataURL(cropped);
          input.value = '';
        });

        wrap._updateClearBtn = updateClearBtn;
      });
    }

    // ====== Theme preview ======
    function bindColorSync(textId, pickerId){
      const text = $(textId), picker = $(pickerId);
      if(!text || !picker) return;
      text.addEventListener('input', () => {
        if(/^#[0-9a-f]{6}$/i.test(text.value)){
          picker.value = text.value;
          updateThemePreview();
        }
      });
      picker.addEventListener('input', () => {
        text.value = picker.value.toUpperCase();
        updateThemePreview();
      });
    }
    function updateThemePreview(){
      const p = val('cm_theme_primary') || '#7A2754';
      const a = val('cm_theme_accent') || '#F8E4ED';
      const b = val('cm_theme_bg') || '#FAF7F2';
      const preview = $('themePreview');
      if(!preview) return;
      const hero = preview.querySelector('.tp-hero');
      if(hero){
        hero.style.background = `linear-gradient(180deg, ${a}, ${b})`;
        hero.style.color = p;
        hero.style.borderColor = p;
      }
    }

    // ====== 子表渲染 (含圖片上傳) ======
    function renderSubtables(){
      renderPkgList();
      renderDesignList();
      renderPhotoList();
    }

    function renderSubtableRow(item, idx, fields, type){
      const hasNew = !!item._pendingFile;
      const imgUrl = hasNew ? item._previewBase64 : (item.image_url || item.preview_image_url || '');
      const imgHtml = imgUrl
        ? `<img src="${esc(imgUrl)}" alt="" />`
        : `<span class="img-upload-placeholder"><i class="fa-solid fa-image"></i></span>`;
      const clearHtml = imgUrl
        ? `<button type="button" class="st-img-clear" data-action="clear-img" title="移除圖片" style="position:absolute;top:4px;right:4px;width:22px;height:22px;background:rgba(0,0,0,0.65);color:#fff;border:none;border-radius:50%;cursor:pointer;font-size:11px;display:flex;align-items:center;justify-content:center;z-index:5;padding:0"><i class="fa-solid fa-xmark"></i></button>`
        : '';

      const canUpload = !!currentCollab;
      const uploadBlocked = !canUpload ? ' subtable-img-disabled' : '';

      const inputs = fields.map(f => `
        <input type="text" class="st-input" placeholder="${esc(f.placeholder)}"
          data-field="${f.key}" value="${esc(item[f.key] || '')}" />
      `).join('');

      return `
        <div class="subtable-row-v2" data-idx="${idx}" data-type="${type}">
          <div class="subtable-img${uploadBlocked}" data-aspect="${type === 'photo' ? '1:1' : type === 'package' ? '1:1' : '1:1'}" style="position:relative">
            ${imgHtml}
            ${clearHtml}
            <input type="file" accept="image/*" class="subtable-file-input" ${canUpload ? '' : 'disabled'} />
            ${!canUpload ? '<span class="subtable-img-hint">先存基本資料</span>' : ''}
          </div>
          <div class="subtable-fields">${inputs}</div>
          <button class="st-del" data-action="del">✕</button>
        </div>
      `;
    }

    function renderPkgList(){
      const wrap = $('cm_pkgList');
      if(!currentPackages.length){
        wrap.innerHTML = '<div class="subtable-empty">尚未新增套餐內容</div>';
        return;
      }
      const fields = [
        { key: 'name', placeholder: '套餐名稱' },
        { key: 'meta', placeholder: '說明 / meta' }
      ];
      wrap.innerHTML = currentPackages.filter(p => !p._deleted).map((p, i) =>
        renderSubtableRow(p, i, fields, 'package')
      ).join('');
      bindSubtable(wrap, currentPackages, 'package-images');
    }

    function renderDesignList(){
      const wrap = $('cm_designList');
      if(!currentDesigns.length){
        wrap.innerHTML = '<div class="subtable-empty">尚未新增設計刻圖</div>';
        return;
      }
      const fields = [
        { key: 'label', placeholder: '設計標籤 (例: 坐著 · 招牌)' }
      ];
      // 設計用 preview_image_url 不是 image_url,要特別處理
      const adjusted = currentDesigns.filter(d => !d._deleted).map((d, i) => {
        const fakeItem = { ...d, image_url: d.preview_image_url };
        return renderSubtableRow(fakeItem, i, fields, 'design');
      });
      wrap.innerHTML = adjusted.join('');
      bindSubtable(wrap, currentDesigns, 'design-images');
    }

    function renderPhotoList(){
      const wrap = $('cm_photoList');
      const photos = currentPhotos.filter(p => !p._deleted);
      const addTile = `<button type="button" class="ag-photo-add-tile" onclick="window.cmTriggerPhotoUpload()"><i class="fa-solid fa-plus"></i><span>新增照片</span></button>`;

      let inner = '';
      photos.forEach((p, idx) => {
        const src = p.image_url || p._previewBase64 || '';
        if(src){
          inner += '<div class="ag-photo-thumb">' +
            '<img src="' + esc(src) + '">' +
            '<button type="button" onclick="window.cmDeletePhoto(' + idx + ')" aria-label="刪除">×</button>' +
            '</div>';
        }
      });
      inner += addTile;

      wrap.innerHTML = '<div class="ag-photos-grid">' + inner + '</div>';
    }

    // 全域 helpers (給 inline onclick 用)
    window.cmTriggerPhotoUpload = function(){
      $('cm_photoInput').click();
    };
    window.cmDeletePhoto = async function(idx){
      const photos = currentPhotos.filter(p => !p._deleted);
      const item = photos[idx];
      if(!item) return;
      if(!await LohasUI.confirm('確定刪除這張照片?分享牆上對應的照片也會一起刪除。')) return;

      const client = sb();
      if(!client) return;

      // 1. 刪 collab_customer_photos
      if(item.id){
        const { error: e1 } = await (async () => {
          try { await adminWrite('collab_customer_photos', 'delete', null, item.id); return {}; }
          catch (e) { return { error: e }; }
        })();
        if(e1){ await LohasUI.alert('刪除聯名照片失敗:' + e1.message); return; }
      }

      /* 2. 同步刪 gallery_posts。
         ⚠ 原本是 .delete().eq('main_image_url', ...) —— 用非主鍵當條件。
           admin-write 刻意【只允許用主鍵當條件】(不然 delete 可以帶
           任意條件,等於清空整張表是一個合法請求),所以改成
           先查出 id、再照主鍵刪。 */
      if(item.image_url){
        try {
          const { data: gp } = await client.from('gallery_posts')
            .select('id').eq('main_image_url', item.image_url);
          for(const g of (gp || [])){
            await window.LohasAdminWrite('gallery_posts', 'delete', null, g.id);
          }
        } catch(e2){ console.warn('[gallery_posts 刪除警告]', e2); }
      }

      // 3. 從 state 移除
      const realIdx = currentPhotos.indexOf(item);
      if(realIdx > -1) currentPhotos.splice(realIdx, 1);
      renderPhotoList();
      toast('已刪除');
    };

    function bindSubtable(wrap, arr, folder){
      // 文字 input 變化
      wrap.querySelectorAll('.st-input').forEach(inp => {
        inp.addEventListener('input', () => {
          const row = inp.closest('.subtable-row-v2');
          const idx = Number(row.dataset.idx);
          const liveArr = arr.filter(x => !x._deleted);
          const item = liveArr[idx];
          if(item) item[inp.dataset.field] = inp.value;
        });
      });

      // 刪除
      wrap.querySelectorAll('[data-action="del"]').forEach(btn => {
        btn.addEventListener('click', () => {
          const row = btn.closest('.subtable-row-v2');
          const idx = Number(row.dataset.idx);
          const liveArr = arr.filter(x => !x._deleted);
          const item = liveArr[idx];
          if(!item) return;
          if(item.id){ item._deleted = true; }
          else {
            const realIdx = arr.indexOf(item);
            if(realIdx > -1) arr.splice(realIdx, 1);
          }
          renderSubtables();
        });
      });

      // 圖片上傳
      wrap.querySelectorAll('.subtable-img').forEach(imgWrap => {
        if(imgWrap.dataset.bound) return;
        imgWrap.dataset.bound = '1';
        const input = imgWrap.querySelector('.subtable-file-input');
        const aspect = imgWrap.dataset.aspect || '1:1';

        imgWrap.addEventListener('click', e => {
          if(e.target.classList.contains('subtable-file-input')) return;
          // 點到清除按鈕不開檔案選擇器
          if(e.target.closest('.st-img-clear')) return;
          if(input.disabled) return;
          input.click();
        });

        // 清除圖片按鈕
        const clearBtn = imgWrap.querySelector('.st-img-clear');
        if(clearBtn){
          clearBtn.addEventListener('click', e => {
            e.stopPropagation();
            e.preventDefault();
            const row = imgWrap.closest('.subtable-row-v2');
            const idx = Number(row.dataset.idx);
            const liveArr = arr.filter(x => !x._deleted);
            const item = liveArr[idx];
            if(!item) return;
            // 清掉資料
            item._pendingFile = null;
            item._previewBase64 = null;
            item.image_url = null;
            item.preview_image_url = null;
            // 重 render 對應 list
            if(arr === currentPackages) renderPkgList();
            else if(arr === currentDesigns) renderDesignList();
            else if(arr === currentPhotos) renderPhotoList();
          });
        }

        input.addEventListener('change', async e => {
          const file = e.target.files?.[0];
          if(!file) return;

          const cropped = await cropImage(file, aspect);
          if(!cropped){ input.value = ''; return; }

          const row = imgWrap.closest('.subtable-row-v2');
          const idx = Number(row.dataset.idx);
          const liveArr = arr.filter(x => !x._deleted);
          const item = liveArr[idx];
          if(!item) return;

          item._pendingFile = cropped;
          item._uploadFolder = folder;

          const reader = new FileReader();
          reader.onload = ev => {
            item._previewBase64 = ev.target.result;
            renderSubtables();
          };
          reader.readAsDataURL(cropped);
          input.value = '';
        });
      });
    }

    // ====== 儲存 ======
    async function save(){
      const client = sb();
      if(!client){ toast('Supabase 未配置'); return; }

      let slug = val('cm_slug');
      if(!val('cm_brand_name')){ toast('品牌名稱必填'); return; }
      // 沒 slug 就自動生成
      if(!slug){
        slug = 'collab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
      }
      if(!/^[a-z0-9_-]+$/i.test(slug)){ toast('Slug 格式錯誤'); return; }

      // 從 story builder 收集 paragraphs
      const paragraphs = collectStoryBuilder();

      // 處理主圖上傳
      let heroUrl = currentCollab?.hero_image_url || null;
      let storyUrl = currentCollab?.story_image_url || null;
      let avatarUrl = currentCollab?.creator_avatar_url || null;
      let pkgGroupPhotoUrl = currentCollab?.packages_group_photo_url || null;

      const saveBtn = $('collabSaveBtn');
      saveBtn.disabled = true;
      saveBtn.textContent = '上傳圖片中...';

      try {
        if(pendingFiles.hero_image_url){
          heroUrl = await uploadFile(pendingFiles.hero_image_url, 'collab-hero');
        }
        if(pendingFiles.story_image_url){
          storyUrl = await uploadFile(pendingFiles.story_image_url, 'collab-story');
        }
        if(pendingFiles.creator_avatar_url){
          avatarUrl = await uploadFile(pendingFiles.creator_avatar_url, 'collab-avatar');
        }
        if(pendingFiles.packages_group_photo_url){
          pkgGroupPhotoUrl = await uploadFile(pendingFiles.packages_group_photo_url, 'collab-pkg-group');
        }

        saveBtn.textContent = '儲存中...';

        const payload = {
          slug,
          status: val('cm_status') || 'draft',
          lifecycle_status: val('cm_lifecycle_status') || 'preorder',
          category: val('cm_category') || 'character',
          sort_order: val('cm_sort_order') || 0,
          brand_name: val('cm_brand_name'),
          hero_title: val('cm_hero_title'),
          hero_subtitle: val('cm_hero_subtitle'),
          hero_eyebrow: val('cm_hero_eyebrow'),
          hero_image_url: heroUrl,
          show_countdown: val('cm_show_countdown'),
          show_limit: val('cm_show_limit'),
          start_date: val('cm_start_date'),
          end_date: val('cm_end_date'),
          date_range_text: val('cm_date_range_text'),
          limit_total: val('cm_limit_total'),
          preorder_count: val('cm_preorder_count') || 0,
          launch_date_text: val('cm_launch_date_text'),
          available_stores: val('cm_available_stores'),
          story_image_url: storyUrl,
          story_paragraphs: paragraphs,
          packages_group_photo_url: pkgGroupPhotoUrl,
          creator_name: val('cm_creator_name'),
          creator_subtitle: val('cm_creator_subtitle'),
          creator_avatar_url: avatarUrl,
          interview_title: val('cm_interview_title'),
          interview_quote: val('cm_interview_quote'),
          interview_full_link: val('cm_interview_full_link'),
          theme_primary: val('cm_theme_primary'),
          theme_accent: val('cm_theme_accent'),
          theme_bg: val('cm_theme_bg'),
          updated_at: new Date().toISOString()
        };

        let collabId = currentCollab && currentCollab.id;
        if(collabId){
          await adminWrite('collabs', 'update', payload, collabId);
        } else {
          /* ⚠ 新增之後要拿回整列 —— 下面要用 id 去存三張子表。
             admin-write 的 insert 回 { row, rows }。 */
          const d = await adminWrite('collabs', 'insert', payload);
          currentCollab = d.row;
          collabId = d.row.id;
        }

        // 子表上傳 + 儲存
        await saveSubtable(client, 'collab_packages', collabId, currentPackages,
          ['name', 'meta', 'image_url', 'sort_order'], 'collab-pkg');
        await saveSubtable(client, 'collab_designs', collabId, currentDesigns,
          ['label', 'preview_image_url', 'sort_order'], 'collab-design');
        await saveSubtable(client, 'collab_customer_photos', collabId, currentPhotos,
          ['image_url', 'caption', 'sort_order'], 'collab-photo');

        toast('已儲存');
        // 不關 modal,留在編輯頁繼續編
        if(collabId){
          // 重抓主資料 + 子表
          const { data: refreshed } = await window.LohasAdminReadOne('collabs', 'id', collabId);
          if(refreshed){
            currentCollab = refreshed;
            $('collabModalTitle').textContent = '編輯:' + (refreshed.brand_name || refreshed.slug) + (refreshed.is_locked ? ' 🔒 範例' : '');
            $('collabDeleteBtn').style.display = refreshed.is_locked ? 'none' : '';
          }
          const [pkgRes, dsRes, phRes] = await Promise.all([
            client.from('collab_packages').select('*').eq('collab_id', collabId).order('sort_order'),
            client.from('collab_designs').select('*').eq('collab_id', collabId).order('sort_order'),
            client.from('collab_customer_photos').select('*').eq('collab_id', collabId).order('sort_order')
          ]);
          currentPackages = pkgRes.data || [];
          currentDesigns = dsRes.data || [];
          currentPhotos = phRes.data || [];
          renderSubtables();
        }
        loadList(); // 背景刷新列表
      } catch(err){
        console.error(err);
        toast('儲存失敗:' + (err.message || err));
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = '儲存';
      }
    }

    async function saveSubtable(client, table, collabId, arr, allowedFields, uploadFolder){
      // 上傳新檔
      for(const row of arr){
        if(row._deleted) continue;
        if(row._pendingFile){
          const url = await uploadFile(row._pendingFile, uploadFolder);
          if(table === 'collab_designs'){
            row.preview_image_url = url;
          } else {
            row.image_url = url;
          }
          delete row._pendingFile;
          delete row._previewBase64;
          delete row._uploadFolder;
        }
      }

      // 刪除標記
      const toDelete = arr.filter(x => x._deleted && x.id).map(x => x.id);
      if(toDelete.length){
        /* 走 admin-write。⚠ 這裡是【變數表名】—— 2026-09-07 之前
           用 grep 找「誰在寫 collab_packages」完全看不到這一段,
           結果那兩張表的政策被誤收,聯名頁按儲存就壞了。 */
        await adminWrite(table, 'delete', null, null, toDelete);
      }

      // upsert
      const live = arr.filter(x => !x._deleted);
      const rows = live.map((row, i) => {
        const out = { collab_id: collabId, sort_order: i };
        allowedFields.forEach(f => { if(row[f] !== undefined) out[f] = row[f]; });
        // id: 既有用既有,新的用 crypto.randomUUID() (DB default 沒設時的 fallback)
        if(row.id) {
          out.id = row.id;
        } else if(typeof crypto !== 'undefined' && crypto.randomUUID) {
          out.id = crypto.randomUUID();
          row.id = out.id;  // 寫回 row 避免下次重複生
        }
        return out;
      }).filter(r => {
        return allowedFields.some(f => r[f]);
      });

      if(rows.length){
        // 一次送一整批,不要迴圈逐筆 —— 那會打 N 次函式
        await adminWrite(table, 'upsert', rows);
      }
    }

    // ====== 刪除 ======
    async function deleteCollab(){
      if(!currentCollab) return;
      if(currentCollab.is_locked){
        toast('這是範例聯名,不能刪除');
        return;
      }
      if(!await LohasUI.confirm('確定刪除「' + currentCollab.brand_name + '」?\n所有套餐 / 設計 / 客人照都會一起刪除,無法復原。')) return;

      const client = sb();
      try {
        await adminWrite('collabs', 'delete', null, currentCollab.id);
      } catch (e) { toast('刪除失敗:' + (e.message || e)); return; }
      toast('已刪除');
      closeModal();
      loadList();
    }

    // ====== 事件 ======
    $('collabNewBtn').addEventListener('click', openNew);
    $('collabModalClose').addEventListener('click', closeModal);
    $('collabCancelBtn').addEventListener('click', closeModal);

    // 快速套公版: 抓 DINU 範例的所有欄位填到當前表單
    $('collabApplyTemplateBtn').addEventListener('click', async () => {
      if(!await LohasUI.confirm('將載入 DINU 範例內容,目前已填的內容會被覆蓋。要繼續嗎?')) return;
      const client = sb();
      if(!client) return;

      // 抓 DINU 範例
      const { data: tpl, error } = await window.LohasAdminReadOne('collabs', 'slug', 'dinu');
      if(error || !tpl) { toast('範例載入失敗,請先跑 DINU SQL'); return; }

      // 抓子表
      const [pkgRes, dsRes] = await Promise.all([
        client.from('collab_packages').select('*').eq('collab_id', tpl.id).order('sort_order'),
        client.from('collab_designs').select('*').eq('collab_id', tpl.id).order('sort_order')
      ]);

      // 填欄位 (slug 要清空,因為要新建)
      setVal('cm_slug', '');
      setVal('cm_brand_name', tpl.brand_name);
      setVal('cm_hero_title', tpl.hero_title);
      setVal('cm_hero_subtitle', tpl.hero_subtitle);
      setVal('cm_hero_eyebrow', tpl.hero_eyebrow);
      setVal('cm_status', 'draft');  // 新建一律從 draft 開始
      setVal('cm_lifecycle_status', tpl.lifecycle_status || 'preorder');
      setVal('cm_category', tpl.category || 'character');
      setVal('cm_show_countdown', tpl.show_countdown);
      setVal('cm_show_limit', tpl.show_limit);
      setVal('cm_start_date', tpl.start_date);
      setVal('cm_end_date', tpl.end_date);
      setVal('cm_date_range_text', tpl.date_range_text);
      setVal('cm_limit_total', tpl.limit_total);
      setVal('cm_preorder_count', 0);  // 新建從 0 開始
      setVal('cm_launch_date_text', tpl.launch_date_text);
      setVal('cm_available_stores', tpl.available_stores);
      setVal('cm_creator_name', tpl.creator_name);
      setVal('cm_creator_subtitle', tpl.creator_subtitle);
      setVal('cm_interview_title', tpl.interview_title);
      setVal('cm_interview_quote', tpl.interview_quote);
      setVal('cm_interview_full_link', tpl.interview_full_link);
      setVal('cm_theme_primary', tpl.theme_primary);
      setVal('cm_theme_accent', tpl.theme_accent);
      setVal('cm_theme_bg', tpl.theme_bg);

      // 故事段落
      renderStoryBuilder(tpl.story_paragraphs || []);

      // 主題色 picker 同步
      ['cm_theme_primary', 'cm_theme_accent', 'cm_theme_bg'].forEach(id => {
        const text = $(id);
        const picker = $(id + '_picker');
        if(text && picker && /^#[0-9a-f]{6}$/i.test(text.value)) picker.value = text.value;
      });
      if(typeof updateThemePreview === 'function') updateThemePreview();

      // 子表 (移除 id, 讓它變成新資料)
      currentPackages = (pkgRes.data || []).map(p => {
        const { id, collab_id, created_at, ...rest } = p;
        return rest;
      });
      currentDesigns = (dsRes.data || []).map(d => {
        const { id, collab_id, created_at, ...rest } = d;
        return rest;
      });
      currentPhotos = [];  // 客人照不複製 (新建沒客人)

      renderSubtables();

      toast('已套用 DINU 範例,記得修改 Slug 與品牌名再儲存');
    });
    $('collabSaveBtn').addEventListener('click', save);
    $('collabDeleteBtn').addEventListener('click', deleteCollab);
    // preview btn removed

    function openPreview(){
      // 收集當前所有欄位 (跟 save 一致,但不上傳 + 不寫 DB)
      const previewData = {
        slug: val('cm_slug') || 'preview',
        status: val('cm_status') || 'draft',
        lifecycle_status: val('cm_lifecycle_status') || 'preorder',
        category: val('cm_category'),
        brand_name: val('cm_brand_name'),
        hero_eyebrow: val('cm_hero_eyebrow'),
        hero_title: val('cm_hero_title'),
        hero_subtitle: val('cm_hero_subtitle'),
        date_range_text: val('cm_date_range_text'),
        launch_date_text: val('cm_launch_date_text'),
        available_stores: val('cm_available_stores'),
        limit_total: val('cm_limit_total'),
        preorder_count: val('cm_preorder_count'),
        show_countdown: val('cm_show_countdown'),
        show_limit: val('cm_show_limit'),
        start_date: val('cm_start_date'),
        end_date: val('cm_end_date'),
        story_paragraphs: collectStoryBuilder(),
        creator_name: val('cm_creator_name'),
        creator_subtitle: val('cm_creator_subtitle'),
        interview_title: val('cm_interview_title'),
        interview_quote: val('cm_interview_quote'),
        interview_full_link: val('cm_interview_full_link'),
        theme_primary: val('cm_theme_primary') || '#7A2754',
        theme_accent: val('cm_theme_accent') || '#F8E4ED',
        theme_bg: val('cm_theme_bg') || '#FAF7F2',
        preorder_link: val('cm_preorder_link'),
        store_link: val('cm_store_link'),
        // 圖片用既有 URL,新上傳檔做 base64 preview
        hero_image_url: currentCollab?.hero_image_url || null,
        story_image_url: currentCollab?.story_image_url || null,
        creator_avatar_url: currentCollab?.creator_avatar_url || null,
        packages_group_photo_url: currentCollab?.packages_group_photo_url || null,
        // 子表用 currentCollab 帶過去 (modal 內已綁定到 state)
        packages: collectSubtable('packages'),
        designs: collectSubtable('designs'),
        customer_photos: collectSubtable('customer_photos'),
      };

      // 新上傳圖檔轉 dataURL 給預覽用
      const fileMap = [
        ['hero_image_url', 'news_cover_preview'], // 不對,collab 是別的 id
      ];

      // 用 localStorage (跨分頁可讀)
      try {
        localStorage.setItem('lohas_collab_preview', JSON.stringify(previewData));
        localStorage.setItem('lohas_collab_preview_ts', String(Date.now()));
      } catch(e){
        toast('預覽資料過大,無法暫存');
        return;
      }

      // 新分頁打開預覽
      window.open('collab.html?preview=1', '_blank');
    }

    function collectSubtable(name){
      const list = $('cm_' + name + '_list');
      if(!list) return [];
      const rows = list.querySelectorAll('.subtable-row-v2');
      return Array.from(rows).map(row => {
        const data = {};
        row.querySelectorAll('[data-field]').forEach(input => {
          data[input.dataset.field] = input.value || null;
        });
        return data;
      });
    }

    // Slug 即時 preview
    $('cm_slug').addEventListener('input', updateSlugPreview);

    // Story builder: + 新增段落 / 新增引用
    document.querySelectorAll('[data-add-story]').forEach(btn => {
      btn.addEventListener('click', () => addStoryRow(btn.dataset.addStory));
    });

    bindColorSync('cm_theme_primary', 'cm_theme_primary_picker');
    bindColorSync('cm_theme_accent', 'cm_theme_accent_picker');
    bindColorSync('cm_theme_bg', 'cm_theme_bg_picker');

    // 主圖上傳綁定 (modal 內,做 1 次)
    bindMainImageUploads();

    // 子表新增
    $('cm_addPkg').addEventListener('click', () => {
      currentPackages.push({ name:'', meta:'', image_url:'' });
      renderPkgList();
    });
    $('cm_addDesign').addEventListener('click', () => {
      currentDesigns.push({ label:'', preview_image_url:'' });
      renderDesignList();
    });
    // 客人照: input change → 上傳到 pending
    $('cm_photoInput').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if(files.length === 0) return;
      e.target.value = '';

      // 必須先有 collabId 才能上傳
      if(!currentCollab?.id){
        await LohasUI.alert('請先「儲存」聯名後,才能上傳客人分享照片');
        return;
      }
      const collabId = currentCollab.id;
      const brandName = currentCollab.brand_name || val('cm_brand_name') || '聯名活動';

      const client = sb();
      if(!client) return;

      const SUPABASE_BUCKET = window.LohasSupabase?.CONFIG?.STORAGE_BUCKET || 'gallery-uploads';

      // 加上傳中提示
      const wrap = $('cm_photoList');
      const tip = document.createElement('div');
      tip.style.cssText = 'padding:8px 12px;margin:0 0 10px;background:#FFFBEC;border:1px solid #F0D87A;border-radius:6px;font-size:12px;color:#50422D';
      tip.textContent = `上傳中 (0/${files.length})…`;
      wrap.parentElement.insertBefore(tip, wrap);

      let done = 0;
      for(const file of files){
        try {
          // 1. 裁切
          const cropped = await cropImage(file, '1:1');
          if(!cropped) continue;

          // 2. 上傳 storage
          const ext = (cropped.name || file.name || '').split('.').pop()?.toLowerCase() || 'jpg';
          const filePath = `collab-photo/${collabId}/${Date.now()}-${crypto.randomUUID()}.${ext}`;
          const { error: upErr } = await client.storage.from(SUPABASE_BUCKET)
            .upload(filePath, cropped, { cacheControl: '3600', upsert: false });
          if(upErr){ console.error('[客人照上傳失敗]', upErr); continue; }
          const { data: urlData } = client.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
          const photoUrl = urlData.publicUrl;

          // 3. 寫 collab_customer_photos
          const photoRow = {
            collab_id: collabId,
            image_url: photoUrl,
            caption: '',
            sort_order: currentPhotos.filter(p => !p._deleted).length
          };
          if(typeof crypto !== 'undefined' && crypto.randomUUID) photoRow.id = crypto.randomUUID();
          try {
            await adminWrite('collab_customer_photos', 'insert', photoRow);
          } catch (cpErr) {
            console.error('[collab_customer_photos insert 失敗]', cpErr); continue;
          }

          // 4. 同步寫 gallery_posts (分享牆)
          // member_id 用 collab- 前綴 + collabId,標示為聯名客人照
          const galleryPayload = {
            title: brandName + ' 客人分享',
            type: 'photo',
            customer_name: '匿名',
            member_id: 'collab-' + collabId,
            image_urls: [photoUrl],
            main_image_url: photoUrl,
            status: 'approved',
            topic: '授權聯名'
          };
          try {
            const gp = await window.LohasAdminWrite('gallery_posts', 'insert', galleryPayload);
            if(gp && gp.row) cpData._galleryPostId = gp.row.id;
          } catch(gpErr){
            console.error('[gallery_posts insert 失敗]', gpErr);
          }

          // 5. push 到 state
          currentPhotos.push(cpData);
          done++;
          tip.textContent = `上傳中 (${done}/${files.length})…`;
        } catch(err){
          console.error('[客人照例外]', err);
        }
      }

      tip.remove();
      renderPhotoList();
      toast(`已上傳 ${done} 張照片`);
    });

    // ESC 關閉
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && modal.style.display === 'flex') {
        closeModal();
      }
    });

    // 篩選綁定
    const searchInput = $('collabSearchInput');
    const filterStatusEl = $('collabFilterStatus');
    const filterCatEl = $('collabFilterCategory');
    if(searchInput){
      searchInput.addEventListener('input', () => {
        filterText = searchInput.value.trim();
        renderList();
      });
    }
    if(filterStatusEl){
      filterStatusEl.addEventListener('change', () => {
        filterStatus = filterStatusEl.value;
        renderList();
      });
    }
    if(filterCatEl){
      filterCatEl.addEventListener('change', () => {
        filterCategory = filterCatEl.value;
        renderList();
      });
    }

    // 切到這個 tab 時載入
    document.querySelectorAll('.nav-link[data-page="ip"]').forEach(btn => {
      btn.addEventListener('click', () => {
        setTimeout(loadList, 100);
      });
    });

    // 初次載入
    if(document.querySelector('.content-page[data-page="ip"]')?.classList.contains('active')){
      loadList();
    }
  })();

  // ================================================================
  // 最新消息管理 v2
  // ================================================================
  (function initNewsManager(){
    const sb = function(){
      return window.LohasSupabase && window.LohasSupabase.getClient && window.LohasSupabase.getClient();
    };
    const SUPABASE_BUCKET = window.LohasSupabase?.CONFIG?.STORAGE_BUCKET || 'gallery-uploads';

    const $ = id => document.getElementById(id);
    const list = $('newsList');
    const modal = $('newsEditModal');
    if(!list || !modal) return;

    let currentNews = null;
    const pendingFiles = { cover_image_url: null, homepage_image_url: null };

    let filterText = '', filterStatus = '', filterCategory = '';
    let allNews = [];

    const CAT_LABEL = {
      story: '品牌故事', event: '活動優惠', engraving: '雷刻服務',
      people: '人物誌', member: '會員專區', official: '官方公告'
    };
    const STATUS_LABEL = {
      draft: '草稿', published: '已發佈', scheduled: '已排程', archived: '已下架'
    };

    // 同上:「已…」開頭走 toast,其餘跳框
    function toast(msg){ if (/^(已|順序已)/.test(String(msg))) LohasUI.toast(msg, 'ok'); else LohasUI.alert(msg); }
    function esc(s){
      return String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    function val(id){
      const el = $(id);
      if(!el) return null;
      if(el.type === 'checkbox') return el.checked;
      if(el.type === 'number') return el.value === '' ? null : Number(el.value);
      if(el.type === 'datetime-local') return el.value ? new Date(el.value).toISOString() : null;
      return el.value || null;
    }
    function setVal(id, v){
      const el = $(id);
      if(!el) return;
      if(el.type === 'checkbox'){ el.checked = !!v; return; }
      if(el.type === 'datetime-local' && v){
        try {
          // 用本地時區轉換 (不能用 toISOString,那會變 UTC,造成顯示時間少 8 小時)
          const d = new Date(v);
          const pad = n => String(n).padStart(2, '0');
          el.value = d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate())
                   + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
        } catch(e){ el.value = ''; }
        return;
      }
      el.value = v == null ? '' : v;
    }
    function getExt(file){
      const m = (file.name || '').match(/\.([a-z0-9]+)$/i);
      return m ? m[1].toLowerCase() : 'jpg';
    }

    async function cropImage(file, aspectStr){
      if(!window.LohasCropper) return file;
      let ratio = NaN;
      if(aspectStr){
        const parts = aspectStr.split(':');
        if(parts.length === 2) ratio = Number(parts[0]) / Number(parts[1]);
      }
      const cropped = await window.LohasCropper.crop(file, {
        aspectRatio: isFinite(ratio) ? ratio : 1,
        title: '裁切圖片 · ' + (aspectStr || '1:1')
      });
      return cropped || null;
    }

    async function uploadFile(file, folder){
      if(!file) return null;
      const client = sb();
      if(!client) throw new Error('Supabase 未配置');
      const filePath = folder + '/' + Date.now() + '-' + crypto.randomUUID() + '.' + getExt(file);
      const { error } = await client.storage.from(SUPABASE_BUCKET).upload(filePath, file, { cacheControl: '3600', upsert: false });
      if(error) throw error;
      const { data } = client.storage.from(SUPABASE_BUCKET).getPublicUrl(filePath);
      return data.publicUrl;
    }

    function resetImagePreview(previewId){
      const el = $(previewId);
      if(!el) return;
      el.innerHTML = '<span class="img-upload-placeholder"><i class="fa-solid fa-image"></i> 點擊上傳</span>';
    }
    function setImagePreview(previewId, url){
      const el = $(previewId);
      if(!el) return;
      if(url){
        el.innerHTML = '<img src="' + esc(url) + '" alt="" />';
      } else {
        resetImagePreview(previewId);
      }
    }

    async function loadList(){
      const client = sb();
      if(!client){ list.innerHTML = '<div class="empty-state">Supabase 未配置</div>'; return; }

      list.innerHTML = '<div class="empty-state">載入中...</div>';
      // 走 admin-read:anon 讀不到草稿(2026-10-12 收掉 news 的全開讀取)
      const { data, error } = await window.LohasAdminReadRows('news', [], {
        orders: [
          { col: 'sort_order', ascending: true, nulls_first: false },
          { col: 'published_at', ascending: false, nulls_first: false },
          { col: 'created_at', ascending: false }
        ]
      });

      if(error){
        list.innerHTML = '<div class="empty-state">載入失敗: ' + esc(error.message) + '</div>';
        return;
      }
      allNews = data || [];
      renderList();
    }

    function renderList(){
      const subEl = $('newsListSub');
      if(subEl) subEl.textContent = allNews.length + ' 篇';

      let arr = allNews;
      if(filterText){
        const q = filterText.toLowerCase();
        arr = arr.filter(n =>
          (n.title || '').toLowerCase().includes(q) ||
          (n.slug || '').toLowerCase().includes(q)
        );
      }
      if(filterStatus) arr = arr.filter(n => n.status === filterStatus);
      if(filterCategory) arr = arr.filter(n => n.category === filterCategory);

      if(!arr.length){
        list.innerHTML = '<div class="empty-state">' + (allNews.length ? '沒有符合篩選的消息' : '還沒有任何消息,點右上「+ 新增消息」開始建立') + '</div>';
        return;
      }

      list.innerHTML = arr.map(n => {
        const cover = n.cover_image_url || n.homepage_image_url;
        const avatarHtml = cover
          ? '<div class="news-thumb" style="background-image:url(\'' + esc(cover) + '\');background-size:cover;background-position:center"></div>'
          : '<div class="news-thumb" style="background:#F4F1EC;color:#9D7E3F;display:flex;align-items:center;justify-content:center;font-size:18px"><i class="fa-regular fa-newspaper"></i></div>';

        const featuredTag = n.is_featured
          ? '<span class="creator-card-tag featured"><i class="fa-solid fa-star"></i> 本月精選</span>' : '';

        const dateStr = n.published_at ? new Date(n.published_at).toISOString().slice(0,10).replace(/-/g, '.') : '—';

        return '<div class="creator-card news-card-row" data-id="' + esc(n.id) + '">' +
          '<button class="btn news-drag-handle" type="button" title="拖曳排序" aria-label="拖曳排序" style="background:transparent;border:0;cursor:grab;padding:0 8px;font-size:14px;color:#C9BDA3"><i class="fa-solid fa-grip-vertical"></i></button>' +
          avatarHtml +
          '<div class="creator-card-body">' +
            '<div class="creator-card-name-row">' +
              '<span class="creator-card-name">' + esc(n.title || '未命名') + '</span>' +
              '<span class="creator-card-tag">' + esc(CAT_LABEL[n.category] || n.category) + '</span>' +
              (function(){
                let cls = '', label = STATUS_LABEL[n.status] || n.status, style = '';
                const t = n.published_at ? new Date(n.published_at) : null;
                const hm = d => (d.getMonth()+1) + '/' + d.getDate() + ' ' +
                  String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
                if(n.status === 'published') cls = 'featured';
                else if(n.status === 'draft'){
                  cls = 'suspended';
                  /* 防呆(2026-11-02):草稿卻填了發布時間 = 很可能以為會自動上架 */
                  if(t){
                    label = '⚠ 草稿,不會自動上架';
                    style = ' style="background:#FBEEEE;color:#B23B2E;border-color:#E8C4C0"';
                  }
                }
                else if(n.status === 'scheduled'){
                  cls = 'scheduled';
                  if(t && t > new Date()){
                    label = '⏰ ' + hm(t) + ' 自動上架';
                  } else {
                    label = '已發佈(排程到時)';
                    cls = 'featured';
                  }
                }
                return '<span class="creator-card-tag ' + cls + '"' + style + '>' + esc(label) + '</span>';
              })() +
              featuredTag +
            '</div>' +
            '<div class="creator-card-meta">' +
              '<code>/news-detail.html?id=' + esc(n.slug) + '</code>' +
              ' · ' + esc(dateStr) +
              (n.view_count ? ' · ' + n.view_count + ' 次瀏覽' : '') +
            '</div>' +
          '</div>' +
          '<div class="creator-card-actions">' +
            '<a class="btn" href="news-detail.html?id=' + esc(n.slug) + '" target="_blank" rel="noopener"><i class="fa-solid fa-arrow-up-right-from-square"></i>查看</a>' +
            (n.is_featured
              ? '<button class="btn featured-on" data-act="toggle-news-featured" data-id="' + esc(n.id) + '"><i class="fa-solid fa-star"></i>取消精選</button>'
              : '<button class="btn featured-off" data-act="toggle-news-featured" data-id="' + esc(n.id) + '"><i class="fa-regular fa-star"></i>設為精選</button>') +
            '<button class="btn" data-act="edit-news" data-id="' + esc(n.id) + '"><i class="fa-regular fa-pen-to-square"></i>編輯</button>' +
            (n.status === 'archived'
              ? '<button class="btn" data-act="show-news" data-id="' + esc(n.id) + '"><i class="fa-solid fa-eye"></i>顯示</button>'
              : '<button class="btn warn" data-act="hide-news" data-id="' + esc(n.id) + '"><i class="fa-solid fa-eye-slash"></i>隱藏</button>') +
            '<button class="btn danger" data-act="delete-news" data-id="' + esc(n.id) + '" data-title="' + esc(n.title || '') + '"><i class="fa-regular fa-trash-can"></i>刪除</button>' +
          '</div>' +
        '</div>';
      }).join('');

      list.querySelectorAll('[data-act="edit-news"]').forEach(btn => {
        btn.addEventListener('click', () => openEdit(btn.dataset.id));
      });

      // 綁拖曳排序
      bindNewsDrag();

      // 隱藏 (改 status='archived')
      list.querySelectorAll('[data-act="hide-news"]').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const id = btn.dataset.id;
          const sb = window.LohasSupabase?.getClient?.();
          if (!sb) return;
      const { error } = await (async () => {
            try { await adminWrite('news', 'update', { status: 'archived' }, id); return {}; }
            catch (e) { return { error: e }; }
          })();
          if (error) { toast('隱藏失敗: ' + error.message); return; }
          const item = allNews.find(x => x.id === id);
          if (item) item.status = 'archived';
          toast('已隱藏');
          renderList();
        });
      });

      // 顯示 (改回 published)
      list.querySelectorAll('[data-act="show-news"]').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const id = btn.dataset.id;
          const sb = window.LohasSupabase?.getClient?.();
          if (!sb) return;
      const { error } = await (async () => {
            try { await adminWrite('news', 'update', { status: 'published' }, id); return {}; }
            catch (e) { return { error: e }; }
          })();
          if (error) { toast('恢復失敗: ' + error.message); return; }
          const item = allNews.find(x => x.id === id);
          if (item) item.status = 'published';
          toast('已恢復顯示');
          renderList();
        });
      });

      // 刪除
      list.querySelectorAll('[data-act="delete-news"]').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const id = btn.dataset.id;
          const title = btn.dataset.title || '';
          if (!await LohasUI.confirm(`確定要刪除消息「${title}」?\n\n此操作無法復原。`)) return;
          const sb = window.LohasSupabase?.getClient?.();
          if (!sb) return;
      const { error } = await (async () => {
            try { await adminWrite('news', 'delete', null, id); return {}; }
            catch (e) { return { error: e }; }
          })();
          if (error) { toast('刪除失敗: ' + error.message); return; }
          allNews = allNews.filter(x => x.id !== id);
          toast('已刪除');
          renderList();
        });
      });

      // 設為精選 / 取消精選
      list.querySelectorAll('[data-act="toggle-news-featured"]').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const id = btn.dataset.id;
          const item = allNews.find(x => x.id === id);
          if (!item) return;

          const sb = window.LohasSupabase?.getClient?.();
          if (!sb) return;

          if (item.is_featured) {
            // 取消精選
      const { error } = await (async () => {
              try { await adminWrite('news', 'update', { is_featured: false }, id); return {}; }
              catch (e) { return { error: e }; }
            })();
            if (error) { toast('取消失敗: ' + error.message); return; }
            item.is_featured = false;
            toast('已取消精選');
          } else {
            // 設為精選: 先把其他全部設 false, 再把這篇設 true (確保只有一篇)
            /* ⚠ 這一步的條件不是主鍵(eq('is_featured', true)),所以
               admin-write 做成一個【不接受任何客戶端參數】的專用動作,
               條件寫死在伺服器 —— 開放任意條件的話,
               `update ... where 任意欄位` 就變成一個合法請求。 */
      const { error: e0 } = await (async () => {
              try { await adminWrite('news', 'news_clear_featured'); return {}; }
              catch (e) { return { error: e }; }
            })();
            if (e0) { toast('設定失敗: ' + e0.message); return; }
      const { error } = await (async () => {
              try { await adminWrite('news', 'update', { is_featured: true }, id); return {}; }
              catch (e) { return { error: e }; }
            })();
            if (error) { toast('設定失敗: ' + error.message); return; }
            // 同步 local state
            allNews.forEach(x => { x.is_featured = (x.id === id); });
            toast('已設為本月精選');
          }
          renderList();
        });
      });
    }

    // 拖曳排序: 把 allNews 順序重排,batch update sort_order
    function bindNewsDrag() {
      let dragId = null;
      const cards = list.querySelectorAll('.news-card-row');
      cards.forEach(card => {
        const handle = card.querySelector('.news-drag-handle');
        if (!handle) return;
        handle.style.cursor = 'grab';

        handle.addEventListener('mousedown', () => { card.setAttribute('draggable', 'true'); });
        handle.addEventListener('touchstart', () => { card.setAttribute('draggable', 'true'); }, { passive: true });
        card.addEventListener('mouseup', () => card.removeAttribute('draggable'));

        card.addEventListener('dragstart', (e) => {
          dragId = card.dataset.id;
          card.classList.add('news-dragging');
          e.dataTransfer.effectAllowed = 'move';
        });
        card.addEventListener('dragend', () => {
          card.classList.remove('news-dragging');
          card.removeAttribute('draggable');
          list.querySelectorAll('.news-drag-over').forEach(el => el.classList.remove('news-drag-over'));
        });
        card.addEventListener('dragover', (e) => {
          e.preventDefault();
          if (!dragId || dragId === card.dataset.id) return;
          card.classList.add('news-drag-over');
        });
        card.addEventListener('dragleave', () => card.classList.remove('news-drag-over'));
        card.addEventListener('drop', async (e) => {
          e.preventDefault();
          const targetId = card.dataset.id;
          if (!dragId || dragId === targetId) return;
          // 在 allNews 內把 dragId 移到 targetId 的位置
          const fromIdx = allNews.findIndex(x => String(x.id) === String(dragId));
          const toIdx = allNews.findIndex(x => String(x.id) === String(targetId));
          if (fromIdx < 0 || toIdx < 0) return;
          const moved = allNews.splice(fromIdx, 1)[0];
          allNews.splice(toIdx, 0, moved);
          dragId = null;
          // 立即重畫 (給使用者即時 feedback)
          renderList();
          // batch update sort_order 寫回 DB
          saveSortOrder();
        });
      });
    }

    async function saveSortOrder() {
      const client = sb();
      if (!client) return;
      // 依當前 allNews 順序設 sort_order: 0, 10, 20, 30... (用 10 為間距,日後 insert 不用全更新)
      const updates = allNews.map((n, i) => ({ id: n.id, sort_order: i * 10 }));
      try {
        // Supabase 沒 batch update, 逐一更新
        for (const u of updates) {
      const { error } = await (async () => {
            try { await adminWrite('news', 'update', { sort_order: u.sort_order }, u.id); return {}; }
            catch (e) { return { error: e }; }
          })();
          if (error) {
            console.error('[news sort_order update 失敗]', u.id, error);
          }
        }
        toast('順序已儲存');
      } catch (e) {
        console.error('[saveSortOrder]', e);
        toast('順序儲存失敗');
      }
    }

    /* ---------- 文章底部 CTA:自訂按鈕(2026-10-06)----------
       存在同一個 cta_buttons 陣列裡:固定按鈕是 'store' / 'student',
       自訂按鈕每顆是一段 JSON 文字 {"t":"custom","label":…,"url":…}。
       ⚠ 存成【文字】不是物件:這個欄位的型別(jsonb 或 text[])repo 裡查不到,
         文字在兩種型別都存得進去;物件在 text[] 會直接存檔失敗。
         讀的時候兩種都認(news-detail.js 的 renderCta 同一套規則)。
       ⚠ 連結只收站內路徑、http(s)、tel:、mailto: —— 這個網址會被印成
         文章頁上的 <a href>,放行 javascript: 等於讓後台能在前台埋程式。 */
    const NEWS_CTA_CUSTOM_MAX = 3;

    function newsCtaParseCustom(el) {
      let o = el;
      if (typeof el === 'string') {
        if (el.charAt(0) !== '{') return null;
        try { o = JSON.parse(el); } catch (e) { return null; }
      }
      if (!o || typeof o !== 'object' || o.t !== 'custom') return null;
      return { label: String(o.label || ''), url: String(o.url || '') };
    }

    function newsCtaUrlOk(u) {
      u = String(u || '').trim();
      if (!u) return false;
      if (/^(https?:\/\/|tel:|mailto:)/i.test(u)) return true;
      return !/^[a-z][a-z0-9+.-]*:/i.test(u) && !/^\/\//.test(u);   // 站內路徑:不能有其他協定、不能是 //別站
    }

    function newsCtaAddRow(label, url) {
      const list = document.getElementById('news_cta_custom_list');
      if (!list) return;
      if (list.children.length >= NEWS_CTA_CUSTOM_MAX) { toast('自訂按鈕最多 ' + NEWS_CTA_CUSTOM_MAX + ' 顆'); return; }
      const row = document.createElement('div');
      row.className = 'news-cta-custom-row';
      row.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap';
      const t = document.createElement('input');
      t.className = 'editor-input'; t.placeholder = '按鈕文字'; t.maxLength = 20;
      t.style.cssText = 'flex:1 1 140px;min-width:120px'; t.value = label || ''; t.dataset.ctaLabel = '1';
      const u = document.createElement('input');
      u.className = 'editor-input'; u.placeholder = '連結,例:cloth.html 或 https://…';
      u.style.cssText = 'flex:3 1 240px;min-width:180px'; u.value = url || ''; u.dataset.ctaUrl = '1';
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'btn'; del.textContent = '刪除';
      del.addEventListener('click', () => row.remove());
      row.appendChild(t); row.appendChild(u); row.appendChild(del);
      list.appendChild(row);
    }

    function newsCtaRenderCustom(ctaList) {
      const list = document.getElementById('news_cta_custom_list');
      if (!list) return;
      list.innerHTML = '';
      (Array.isArray(ctaList) ? ctaList : []).forEach(el => {
        const c = newsCtaParseCustom(el);
        if (c) newsCtaAddRow(c.label, c.url);
      });
    }

    /* 收集全部 CTA。回傳 { list, error };error 有值就不要存。 */
    function newsCtaCollect() {
      const out = [];
      if (document.getElementById('news_cta_store')?.checked) out.push('store');
      if (document.getElementById('news_cta_student')?.checked) out.push('student');
      const rows = document.querySelectorAll('#news_cta_custom_list .news-cta-custom-row');
      for (const row of rows) {
        const label = row.querySelector('[data-cta-label]').value.trim();
        const url = row.querySelector('[data-cta-url]').value.trim();
        if (!label && !url) continue;                       // 整列空白就當沒填
        if (!label) return { list: out, error: '自訂按鈕有一顆沒填按鈕文字' };
        if (!newsCtaUrlOk(url)) {
          return { list: out, error: '自訂按鈕「' + label + '」的連結格式不對(站內頁面如 cloth.html,或 https:// 開頭的網址)' };
        }
        out.push(JSON.stringify({ t: 'custom', label: label.slice(0, 20), url: url.slice(0, 500) }));
      }
      return { list: out, error: '' };
    }

    (function bindNewsCtaCustom() {
      const add = document.getElementById('news_cta_custom_add');
      if (add) add.addEventListener('click', () => newsCtaAddRow('', ''));
    })();

    function openNew(){
      currentNews = null;
      pendingFiles.cover_image_url = null;
      pendingFiles.homepage_image_url = null;

      $('newsModalTitle').textContent = '新增消息';
      $('newsDeleteBtn').style.display = 'none';
      const _pbtnNew = $('newsPreviewBtn');
      if (_pbtnNew) _pbtnNew.style.display = '';

      ['news_slug','news_title','news_excerpt','news_homepage_tag','news_homepage_subtitle',
       'news_author','news_published_at','news_content','news_homepage_link_url'].forEach(id => setVal(id, ''));
      setVal('news_status', 'draft');
      setVal('news_category', 'story');
      setVal('news_homepage_link_type', 'news_detail');
      // CTA checkbox 重置:門市預設勾、大學生預設不勾
      const ctaStore = document.getElementById('news_cta_store');
      const ctaStudent = document.getElementById('news_cta_student');
      if (ctaStore) ctaStore.checked = true;
      if (ctaStudent) ctaStudent.checked = false;
      newsCtaRenderCustom([]);
      // 隱藏首頁文字勾選重置
      const textHidden = document.getElementById('news_homepage_text_hidden');
      if (textHidden) textHidden.checked = false;
      updateLinkUrlVisibility();

      resetImagePreview('news_cover_preview');
      resetImagePreview('news_homepage_image_preview');
      updateSlugPreview();
      updateNewsStatusResult();

      modal.style.display = 'flex';
      document.body.style.overflow = 'hidden';
      bindImageUploads();
    }

    async function openEdit(id){
      const client = sb();
      if(!client) return;

      const { data: n, error } = await window.LohasAdminReadOne('news', 'id', id);
      if(error || !n){ toast('載入失敗'); return; }

      currentNews = n;
      pendingFiles.cover_image_url = null;
      pendingFiles.homepage_image_url = null;

      $('newsModalTitle').textContent = '編輯:' + (n.title || n.slug);
      $('newsDeleteBtn').style.display = '';
      const _pbtnEdit = $('newsPreviewBtn');
      if (_pbtnEdit) _pbtnEdit.style.display = '';

      setVal('news_slug', n.slug);
      // 選單裡已經沒有「已排程」(2026-11-02 防呆):排程的消息顯示成「發布」+ 未來時間
      setVal('news_status', n.status === 'scheduled' ? 'published' : n.status);
      setVal('news_category', n.category);
      setVal('news_title', n.title);
      setVal('news_excerpt', n.excerpt);
      setVal('news_published_at', n.published_at);
      setVal('news_author', n.author);
      setVal('news_homepage_tag', n.homepage_tag);
      setVal('news_homepage_subtitle', n.homepage_subtitle);
      setVal('news_content', n.content);
      setVal('news_homepage_link_type', n.homepage_link_type || 'news_detail');
      setVal('news_homepage_link_url', n.homepage_link_url);
      updateLinkUrlVisibility();

      // 載入 CTA 設定 (從 cta_buttons 陣列讀)
      // 舊資料相容:如果 cta_buttons 為 null/undefined,預設勾「store」(維持舊行為)
      const ctaList = Array.isArray(n.cta_buttons) ? n.cta_buttons : ['store'];
      const ctaStore = document.getElementById('news_cta_store');
      const ctaStudent = document.getElementById('news_cta_student');
      if (ctaStore) ctaStore.checked = ctaList.includes('store');
      if (ctaStudent) ctaStudent.checked = ctaList.includes('student');
      newsCtaRenderCustom(ctaList);
      // 載入「隱藏首頁文字」設定
      const textHidden = document.getElementById('news_homepage_text_hidden');
      if (textHidden) textHidden.checked = !!n.homepage_text_hidden;

      setImagePreview('news_cover_preview', n.cover_image_url);
      setImagePreview('news_homepage_image_preview', n.homepage_image_url);
      updateSlugPreview();
      updateNewsStatusResult();

      modal.style.display = 'flex';
      document.body.style.overflow = 'hidden';
      bindImageUploads();
    }

    /* ===== 發布狀態防呆(2026-11-02)=====
       選單只剩 草稿 / 發布 / 已下架。「發布」實際存成什麼,由發布時間決定:
         時間在未來 → scheduled(時間到自動上架)
         沒填 / 已過 → published(立即;沒填就補成現在,排序才正確)
       同一個函式給三個地方用:選單下方的即時說明、存檔、存檔後的提示 ——
       三處講的話必須一致,不然「畫面說會上架、實際存成草稿」又會再發生。 */
    function newsPublishOutcome(){
      const picked = val('news_status') || 'draft';
      const iso = val('news_published_at');
      const t = iso ? new Date(iso) : null;
      const fmt = d => (d.getMonth()+1) + '/' + d.getDate() + ' ' +
        String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
      if(picked === 'published'){
        if(t && t.getTime() > Date.now()){
          return { status: 'scheduled', publishedAt: iso, tone: 'sched',
                   text: '⏰ 將於 ' + fmt(t) + ' 自動上架(在那之前前台看不到)' };
        }
        return { status: 'published', publishedAt: iso || new Date().toISOString(), tone: 'live',
                 text: '✅ 存檔後立即上架,前台馬上看得到' };
      }
      if(picked === 'archived'){
        return { status: 'archived', publishedAt: iso, tone: 'off', text: '已下架:前台看不到' };
      }
      return { status: 'draft', publishedAt: iso, tone: t ? 'warn' : 'off',
               text: t ? '⚠ 草稿:就算時間到了也【不會】上架。要排程請把狀態改成「發布」'
                       : '草稿:前台看不到' };
    }
    function updateNewsStatusResult(){
      const el = $('news_status_result');
      if(!el) return;
      const o = newsPublishOutcome();
      el.textContent = o.text;
      el.style.color = o.tone === 'warn' ? '#b23b2e' : o.tone === 'sched' ? '#8a6200'
                     : o.tone === 'live' ? '#3d6b1e' : 'var(--lohas-mute)';
    }
    ['news_status', 'news_published_at'].forEach(id => {
      const el = $(id);
      if(el){ el.addEventListener('change', updateNewsStatusResult); el.addEventListener('input', updateNewsStatusResult); }
    });

    function closeModal(){
      modal.style.display = 'none';
      document.body.style.overflow = '';
    }

    function updateSlugPreview(){
      const preview = $('news_slug_preview');
      if(preview) preview.textContent = val('news_slug') || 'xxx';
    }

    function updateLinkUrlVisibility(){
      const type = val('news_homepage_link_type');
      const row = $('news_homepage_link_url_row');
      if(row) row.style.display = (type === 'custom') ? '' : 'none';
    }

    function bindImageUploads(){
      const wraps = modal.querySelectorAll('.img-upload-wrap[data-field]');
      console.log('[news] bindImageUploads 找到 wrap 數:', wraps.length, 'modal:', modal?.id);
      wraps.forEach(wrap => {
        if(wrap.dataset.newsBound) return;
        wrap.dataset.newsBound = '1';

        const field = wrap.dataset.field;
        const aspect = wrap.dataset.aspect || '16:9';
        const input = wrap.querySelector('.img-upload-input');
        const preview = wrap.querySelector('.img-upload-preview');
        if(!input || !preview) return;

        console.log('[news] 綁定圖片上傳:', field);

        preview.addEventListener('click', () => {
          console.log('[news] 點預覽,觸發 file input', field);
          input.click();
        });

        input.addEventListener('change', async e => {
          const file = e.target.files?.[0];
          console.log('[news] file change:', field, file?.name, file?.size);
          if(!file) return;

          if(!window.LohasCropper){
            console.error('[news] LohasCropper 沒載入!');
            toast('裁切工具未載入,請重整頁面');
            return;
          }

          console.log('[news] 開始裁切, aspect:', aspect);
          const cropped = await cropImage(file, aspect);
          console.log('[news] 裁切完成:', !!cropped, cropped?.size);
          if(!cropped){ input.value = ''; return; }

          pendingFiles[field] = cropped;
          console.log('[news] pendingFiles 已設定:', field, pendingFiles);

          const reader = new FileReader();
          reader.onload = ev => {
            preview.innerHTML = '<img src="' + ev.target.result + '" alt="" />';
          };
          reader.readAsDataURL(cropped);
          input.value = '';
        });
      });
    }

    async function save(){
      const client = sb();
      if(!client){ toast('Supabase 未配置'); return; }

      let slug = val('news_slug');
      if(!val('news_title')){ toast('標題必填'); return; }
      /* 2026-11-02 小編反映「排了時間卻沒上架」:狀態留在草稿,只填了發布時間。
         草稿不論時間到了沒都不會上架 —— 填了時間的草稿,存檔前問一次要不要改成發布。 */
      if((val('news_status') || 'draft') === 'draft' && val('news_published_at')){
        const when = new Date(val('news_published_at'));
        const future = when.getTime() > Date.now();
        const msg = future
          ? '狀態是「草稿」,時間到了也【不會】自動上架。\n\n要改成「發布」,在 ' + when.toLocaleString('zh-TW') + ' 自動上架嗎?\n(按「取消」= 維持草稿)'
          : '狀態是「草稿」,前台看不到。\n\n發布時間已經過了,要改成「發布」立即上架嗎?\n(按「取消」= 維持草稿)';
        if(await LohasUI.confirm(msg)){
          const sel = $('news_status');
          if(sel) sel.value = 'published';
          updateNewsStatusResult();
        }
      }
      // 實際要存的狀態與時間(「發布」+ 未來時間 → scheduled)
      const outcome = newsPublishOutcome();
      const status = outcome.status;
      // 沒 slug 就自動生成 (timestamp + 隨機)
      if(!slug){
        slug = 'news-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
      }
      if(!/^[a-z0-9_-]+$/i.test(slug)){ toast('Slug 格式錯誤'); return; }

      // 自訂 CTA 有錯要在「儲存中」與上傳圖片之前就擋,不然圖白傳一次
      const ctaResult = newsCtaCollect();
      if (ctaResult.error) { toast(ctaResult.error); return; }

      let coverUrl = currentNews?.cover_image_url || null;
      let homepageImgUrl = currentNews?.homepage_image_url || null;

      const saveBtn = $('newsSaveBtn');
      saveBtn.disabled = true;
      const saveBtnSpan = saveBtn.querySelector('span');
      if(saveBtnSpan) saveBtnSpan.textContent = '儲存中...';

      try {
        console.log('[news save] pendingFiles:', pendingFiles);
        console.log('[news save] currentNews:', currentNews);

        if(pendingFiles.cover_image_url){
          console.log('[news save] 上傳 cover 圖中...', pendingFiles.cover_image_url.size, 'bytes');
          coverUrl = await uploadFile(pendingFiles.cover_image_url, 'news-cover');
          console.log('[news save] cover 上傳成功:', coverUrl);
        } else {
          console.log('[news save] 沒有新的 cover 檔,沿用:', coverUrl);
        }
        if(pendingFiles.homepage_image_url){
          console.log('[news save] 上傳 homepage 圖中...');
          homepageImgUrl = await uploadFile(pendingFiles.homepage_image_url, 'news-homepage');
          console.log('[news save] homepage 上傳成功:', homepageImgUrl);
        }

        // CTA 按鈕(固定 + 自訂)已在上面檢查過
        const ctaButtons = ctaResult.list;

        const payload = {
          slug,
          status: status,
          category: val('news_category') || 'story',
          title: val('news_title'),
          excerpt: val('news_excerpt'),
          cover_image_url: coverUrl,
          content: val('news_content'),
          show_in_homepage: val('news_show_in_homepage'),
          homepage_tag: val('news_homepage_tag'),
          homepage_subtitle: val('news_homepage_subtitle'),
          homepage_image_url: homepageImgUrl,
          homepage_link_type: val('news_homepage_link_type') || 'news_detail',
          homepage_link_url: val('news_homepage_link_url'),
          homepage_text_hidden: !!document.getElementById('news_homepage_text_hidden')?.checked,
          cta_buttons: ctaButtons,
          // 立即發布但沒填時間 → 補成現在(列表依發布時間排序,空值會掉到最後)
          published_at: outcome.publishedAt,
          author: val('news_author'),
          updated_at: new Date().toISOString()
        };

        if(currentNews && currentNews.id){
      const { error } = await (async () => {
            try { await adminWrite('news', 'update', payload, currentNews.id); return {}; }
            catch (e) { return { error: e }; }
          })();
          if(error) throw error;
        } else {
      const { error } = await (async () => {
            try { await adminWrite('news', 'insert', payload); return {}; }
            catch (e) { return { error: e }; }
          })();
          if(error) throw error;
        }

        /* 講清楚存成了什麼(2026-11-02 防呆)—— 只說「已儲存」的話,
           小編不會發現自己存成了草稿 */
        toast(status === 'scheduled' ? '已儲存 · ' + outcome.text.replace(/^⏰\s*/, '')
            : status === 'published' ? '已儲存 · 已發布,前台已可看到'
            : status === 'archived'  ? '已儲存 · 已下架,前台看不到'
            : '已儲存成草稿 · 前台看不到');
        closeModal();
        loadList();
      } catch(err){
        console.error(err);
        toast('儲存失敗:' + (err.message || err));
      } finally {
        saveBtn.disabled = false;
        if(saveBtnSpan) saveBtnSpan.textContent = '儲存';
      }
    }

    async function deleteNews(){
      if(!currentNews) return;
      if(!await LohasUI.confirm('確定刪除「' + currentNews.title + '」?\n此操作無法復原。')) return;

      const client = sb();
      const { error } = await (async () => {
        try { await adminWrite('news', 'delete', null, currentNews.id); return {}; }
        catch (e) { return { error: e }; }
      })();
      if(error){ toast('刪除失敗:' + error.message); return; }
      toast('已刪除');
      closeModal();
      loadList();
    }

    $('newsAddBtn').addEventListener('click', openNew);
    $('newsModalClose').addEventListener('click', closeModal);
    $('newsCancelBtn').addEventListener('click', closeModal);
    $('newsSaveBtn').addEventListener('click', save);
    $('newsDeleteBtn').addEventListener('click', deleteNews);
    const _previewBtn = $('newsPreviewBtn');
    if (_previewBtn) _previewBtn.addEventListener('click', openNewsPreview);
    $('news_slug').addEventListener('input', updateSlugPreview);
    $('news_homepage_link_type').addEventListener('change', updateLinkUrlVisibility);

    function openNewsPreview(){
      const previewData = {
        slug: val('news_slug') || 'preview',
        status: 'published',  // 預覽強制當已發佈
        category: val('news_category') || 'story',
        title: val('news_title') || '(未命名標題)',
        excerpt: val('news_excerpt'),
        /* 剛選、還沒存檔上傳的圖用 blob 網址帶過去 ——
           只帶 currentNews 的話,預覽看到的是舊圖(或沒有圖)。
           blob 網址在後台這個分頁開著時,同網域的其他分頁讀得到。 */
        cover_image_url: pendingFiles.cover_image_url
          ? URL.createObjectURL(pendingFiles.cover_image_url) : (currentNews?.cover_image_url || null),
        homepage_image_url: pendingFiles.homepage_image_url
          ? URL.createObjectURL(pendingFiles.homepage_image_url) : (currentNews?.homepage_image_url || null),
        content: val('news_content'),
        show_in_homepage: val('news_show_in_homepage'),
        homepage_tag: val('news_homepage_tag'),
        homepage_subtitle: val('news_homepage_subtitle'),
        homepage_link_type: val('news_homepage_link_type') || 'news_detail',
        homepage_link_url: val('news_homepage_link_url'),
        homepage_text_hidden: !!document.getElementById('news_homepage_text_hidden')?.checked,
        cta_buttons: newsCtaCollect().list,
        published_at: val('news_published_at') || new Date().toISOString(),
        author: val('news_author'),
        view_count: currentNews?.view_count || 0,
      };

      try {
        sessionStorage.setItem('lohas_news_preview', JSON.stringify(previewData));
      } catch(e){
        toast('預覽資料過大');
        return;
      }
      window.open('news-detail.html?preview=1', '_blank');
    }

    bindImageUploads();

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && modal.style.display === 'flex') closeModal();
    });

    const searchInput = $('newsSearchInput');
    const filterStatusEl = $('newsFilterStatus');
    const filterCatEl = $('newsFilterCategory');
    if(searchInput){
      searchInput.addEventListener('input', () => {
        filterText = searchInput.value.trim();
        renderList();
      });
    }
    if(filterStatusEl){
      filterStatusEl.addEventListener('change', () => {
        filterStatus = filterStatusEl.value;
        renderList();
      });
    }
    if(filterCatEl){
      filterCatEl.addEventListener('change', () => {
        filterCategory = filterCatEl.value;
        renderList();
      });
    }

    document.querySelectorAll('.nav-link[data-page="cm-news"]').forEach(btn => {
      btn.addEventListener('click', () => setTimeout(loadList, 100));
    });

    if(document.querySelector('.content-page[data-page="cm-news"]')?.classList.contains('active')){
      loadList();
    }
  })();

})(window);
