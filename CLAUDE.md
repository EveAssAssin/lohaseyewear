# CLAUDE.md

本檔案為 Claude Code 在此 repo 的工作準則。每個 session 會自動讀取,以下規則一律遵守。

## 專案簡介

LOHAS 樂活眼鏡官方網站,靜態網頁專案,透過 GitHub Pages 部署,正式網域為 `www.lohasglasses.com`(見根目錄 `CNAME`)。主要為 HTML 頁面搭配 `css/`、`js/`、`data/`、`images/`、`components/` 等資源。

## 鐵則(務必遵守)

1. **對外連結一律使用 `www.lohasglasses.com`**
   任何指向本站的對外連結、正式網址、範例網址,都用 `https://www.lohasglasses.com`,不要用其他網域、GitHub Pages 預設網址或裸網域。

2. **Supabase 只走 Dashboard**
   涉及 Supabase 的任何設定、資料表、政策(RLS)、金鑰、儲存桶等操作,一律引導使用者到 Supabase Dashboard 手動完成,不透過 CLI、SQL 腳本或程式自動改動線上專案設定。

3. **輸出一律使用繁體中文**
   所有回覆、說明、註解與溝通都用繁體中文。

4. **提供完整檔案,不給 patch/diff**
   需要修改檔案時,輸出「完整的檔案內容」讓使用者可以整份取代,不要只給片段 patch、diff 或「在第 N 行插入」這類局部指示。

5. **🚨 絕不用 PowerShell 改本專案的檔案內容**(2026-09-03 踩到)
   這裡所有檔案都是「UTF-8 無 BOM」,而 Windows PowerShell 5.1 的
   `Get-Content` 沒指定編碼時是用系統 ANSI(CP950)讀 —— 中文會被讀成
   亂碼,再用 `Set-Content -Encoding utf8` 寫回去就永久毀掉,而且
   **不會有任何錯誤訊息**。

   ```powershell
   # ✗ 絕對不要。這一行毀掉了 admin-portal.html 與 cloth-lab.html
   (Get-Content x.html -Raw) -replace 'a','b' | Set-Content x.html -Encoding utf8
   ```

   改檔案一律用 Edit / Write 工具。PowerShell 只拿來跑 git 與唯讀查詢。
   萬一已經寫壞:`git checkout <好的commit> -- <檔案>` 還原,再用 Edit
   重做,並且 `git diff <好的commit> HEAD -- <檔案>` 確認差異只剩該改的那幾行。

6. **🚨 這個 repo 不只我們在推 —— 動之前先 `git fetch`**(2026-09-03 一天內撞兩次)
   對方(商城/App 工程方)會**直接推 commit 到 `lohaseyewear`,也會直接部署
   Edge Function**,而且不一定會事先講。2026-09-03 就發生:

   - 兩邊同一天都改到 `cloth.html`,`?v=` 撞在一起
   - `cloth` 函式對方部署 v10、我方部署 v11

   最危險的是 **`?v=` 快取字串**:兩邊各改一半的話,只留一邊等於
   **另一邊的 JS 完全沒上線**,而本機 Ctrl+F5 看起來一切正常。
   衝突時要**合成一個新字串**(例:`20260903-birthday-store`),不要二選一。

   三條約定(雙方 2026-09-03 議定):
   1. 動共用檔案前先 `git fetch`
   2. 取代 Edge Function 前**一律先按 Download 抓線上那一份**,在它上面改 ——
      **不要貼 repo 的版本**。貼 repo 版會讓對方的改動安靜消失,沒有錯誤訊息
      (我方的 `UNLIMITED_ERPIDS` 白名單就是靠對方遵守這條才活下來的)
   3. 改完打一次自檢確認線上版本是新的(雙向都有 `code_version` 了)

---

## Edge Function 的金鑰與環境(踩過坑,務必先讀)

使用者**沒有 Supabase Secrets 權限**,金鑰多半填在程式碼裡的 `FALLBACK_*` 常數,
而那個值**只存在於線上部署的那一份** —— repo 裡永遠是空字串(公開 repo,不能放金鑰)。

**但 Secrets 確實有人在動。** 2026-08-19 對方(商城工程方)自行設定了
`SITE_API_KEY` 與 `SHOP_SITE_API_KEY`,並且**直接改了線上 `shop` 函式的程式碼**。
所以線上那一份與 repo 這一份可能不一致,而且不是使用者改的。

因此:**動任何 Edge Function 之前,先 Download 看線上實際長什麼樣**,
不要假設 repo 這份就是線上跑的那份。程式碼讀 `Deno.env.get(...) || FALLBACK_*`,
env 優先 —— Secret 一旦被設定,`FALLBACK_*` 就再也沒有作用,
但它仍然要留著填對的值(Secret 被刪掉時那是唯一的救命索)。

### 給部署步驟時,第一步一定要是「先按 Download」

```
1. 函式頁面右上角按 Download(下載的是含金鑰的線上版)
2. 貼上新版程式碼
3. 從下載的檔案複製金鑰,填回 FALLBACK_*
4. Deploy
```

2026-08-17 整份取代 `shop.ts` 時漏掉第 1 步,金鑰被洗掉,市集、商品頁、
客製文創同時中斷,而 git 全歷史都是空值、救不回來。

下載檔不要放進 repo 資料夾,會被 commit 到公開 repo。

### 各支函式打哪一台、用哪一把金鑰(不可互換)

| 函式 | 對接 | 金鑰(Secret 名稱) |
|---|---|---|
| `shop` | 商城**正式站** `www.lohaseyewear.com` | `SHOP_SITE_API_KEY` |
| `coupon-list` | 主後端**正式站** `lohas.realtime.tw` | `SITE_API_KEY` |
| `coupon-lock` | 主後端**正式站** | `SITE_API_KEY` |
| `member-auth` | 主後端**正式站** `lohas.realtime.tw` | `SITE_API_KEY` |
| `gift` | 主後端**正式站** | `SITE_API_KEY`(**無 FALLBACK**,只讀 Secret) |
| `store-sso-login` | — | 三把:`app` / `shop` / `shop-test`,由我方發給對方 |
| `shop-webhook` | — | 一把,由我方發給商城 |
| `auth-session` | Render 代理 → 即時互動正式站 | `PROXY_KEY` ＋ `SESSION_SECRET` |
| `cloth` | 官網資料表 ＋ 主後端**正式站**(查生日資格) | `SITE_API_KEY`(**無 FALLBACK**,只讀 Secret) |
| `cloth-admin` | 官網自己的資料表 | 不需金鑰;另有 `FALLBACK_LAB_KEY`(製作端簡易頁的通行碼) |
| `cloth-feed` | 供 App 抓眼鏡布紀錄 | `FALLBACK_APP_KEY` ＋ `FALLBACK_APP_KEY_OLD`(輪替用),與製作端那把**分開** |
| `bday-wall` | 主後端**正式站** | `SITE_API_KEY`(**無 FALLBACK**,只讀 Secret) |
| `ps-banner` | 被發文工作室後端呼叫,寫 `banners`(只寫首頁主打 `home_main`) | `PS_BANNER_KEY` / `FALLBACK_PS_BANNER_KEY`,由我方產生;**同一把**填在發文工作室「設定 → 自動發文 → 官網 Banner 金鑰」(系統管理員才看得到;Render 的 `SITE_BANNER_KEY` 有設的話優先) |

⚠ **吃 `SITE_API_KEY` 的是六支:`coupon-list`、`coupon-lock`、
`member-auth`、`gift`、`bday-wall`、`cloth`。** 這張表漏過兩次 ——
2026-08-26 漏了 `coupon-lock` 與 `gift`(症狀是票券鎖定與禮物中心
突然壞掉,而人會去查票券本身);2026-09-14 發現 `cloth` 那一格
寫著「不需金鑰」,但它 8/28 起就用這把去主後端查生日資格
(`/siteapi/cloth/eligible`)—— 輪替時漏掉它,症狀是
**所有人都被告知「不是您的生日月」**,然後去門市理論。

> 這一格會寫錯的原因:`cloth` 大部分的工作確實只碰官網自己的資料表,
> 「要不要金鑰」是看**有沒有對外呼叫**,不是看這支函式主要在做什麼。
> 判斷方式是 grep `Deno.env.get(` 與 `fetch(`,不要憑印象。

`SITE_API_KEY` 是 Secret(2026-08-19 由對方在我方 Supabase 設定),
所以**輪替時對方改 Secret,六支同時生效,我方不必重新部署**。
但 `coupon-list` / `coupon-lock` / `member-auth` 的 `FALLBACK_SITE_KEY`
仍留著舊值 —— 那是已外流的值躺在線上程式碼裡,輪替時應一併清成空字串。

填錯金鑰的症狀是「改完之後全部回未授權」,很容易誤判成網址給錯。

2026-08-22 對方查證後更正:**兩台正式站的金鑰目前是同一個值**
(先前說「不同值、不能互推」是依據一份沒跟著更新的內部紀錄)。
即便如此,**兩個變數名稱仍然維持分開** —— 值相同純屬現況,
任一站輪替金鑰時就會再度分開,合併會害兩支函式同時壞掉而查不出原因。

2026-08-19 起 Secret 拆成兩個名稱(上表),原因是三支函式原本共用 `SITE_API_KEY`
卻打不同環境 —— 任一邊切換環境就會把另一邊弄斷。
**`shop` 不做 `|| SITE_API_KEY` 備援**:變數沒設時要明確地壞掉,
而不是安靜地拿主後端那把去打商城。

`store-sso-login` 那把等同於「可為任意會員產生官網登入連結,不需要密碼」——
它的敏感度高於一般 API 金鑰,呼叫紀錄寫在 `sso_login_log`。

### 輪替金鑰:用 -old 槽,不要直接覆蓋

`store-sso-login`(三個 `-old` 槽)與 `cloth-feed`(`FALLBACK_APP_KEY_OLD`)
都能**同時接受新舊兩把**。直接覆蓋會製造一段「我方已換、對方還沒換」的空窗,
期間全部回 401 / 403。正確做法是兩次部署:

```
第一次  新的填正槽、舊的填 -old 槽 → 兩把都能用,對方不必配合時間
        (對方從容換)
第二次  確認沒人用舊的之後,清空 -old 槽
```

`store-sso-login` 的舊槽 label 會寫進 `sso_login_log`,
查 `key_label like '%-old'` 就知道還有誰在用舊的。

⚠ **但商城那兩把(`shop` / `shop-test`)從來沒出現在紀錄裡** ——
到 2026-08-25 為止,`sso_login_log` 裡清一色是 `app`。
所以那兩把**不能靠看紀錄判斷有沒有換好**,必須明確問商城。
清舊槽之前沒問到答案的話,商城跳官網會全斷,而且要等客人踩到才會發現。

2026-08-26 對方說明原因:商城那條路的入口只出現在商城「客製刻圖」的 CTA
(`SiteDesign` 那一頁),而該功能 2026-08-22 才切到正式站。
所以「極少被使用」是對的,不是走了別的入口 —— **等不到訊號是正常現象。**

金鑰是從三個地方送出來的,變數名不只一個:

| 送出的一端 | 對方的環境變數 | 我方的 label |
|---|---|---|
| 主後端 | `SITE_SSO_KEY` | `app` |
| 商城正式站 | `SITE_DESIGN_SSO_KEY` | `shop` |
| 商城測試站 | `SITE_DESIGN_SSO_KEY`(Render) | `shop-test` |

**2026-08-26 現況:`app` 與 `cloth-feed` 已交付新金鑰,
商城那兩把對方尚未更換 —— `-old` 槽必須保留,等對方來信說換好了才能清。**

**2026-08-27:`cloth-feed` 的輪替已走完,`FALLBACK_APP_KEY_OLD` 已清空。**
之後再部署 `cloth-feed` 時**只要填回 `FALLBACK_APP_KEY` 一格**,
舊槽保持空白(空字串會被 `sameSecret` 擋掉,不是後門)。
槽位留著是為了下次輪替直接有地方放。

2026-08-25 對方(黃總)來文:內部查證作業把五把金鑰讀出來並留在工作紀錄裡,
要求全部輪替。同一封信裡**沒有列到 `SHOP_SITE_API_KEY`** ——
但 8/22 對方說「兩台正式站的金鑰是同一個值」,若那句話還成立,
商城那把等於也外流了。此題已去信詢問,未回覆前不要當作只有五把。

## 上游 `officialWed/login` 實際回什麼(2026-08-27 量到)

```
erpid, erpname, mid, is_erp_bound        ← 就這四個,【沒有 mobile】
```

`auth-session` 有一行 log 會印出每次登入的欄位名(不印值),
搜尋 `上游 login 回傳欄位` 就看得到,不必再猜。

**影響:「用手機指定收禮人」對【未綁定門市的會員】無效。**
已綁定的人可以退而求其次去查 `member/list`(吃 client_id),
未綁定的人兩個來源都拿不到手機 —— 而那正是這個功能唯一要服務的人。

我方這一側全部做完了(`gifts.recipient_mid`、比對不再限有客編、
領取守門、綁定後搬移、手機簽進 session token),**只等對方在
`login` 回應加上 `mobile`**,加了當天就通,我方不必再改。

⚠ 手機一定要由伺服器端從登入回應取得並簽進 token。
前端說「我的手機是 09xx」就能領走指名給那支號碼的禮物 ——
那不是驗證,是宣稱。

## ⚠ 「改完」不等於「上線」(2026-09-02 踩到)

寫給對方的進度表上打勾之前,先問一句:**它現在在線上嗎?**

2026-08-27 在 `shop.ts` 加了 `claim_url`,commit、push 都做了,
然後在 8/28 給對方的信裡寫成「✅ 上線」。實際上**那支函式從頭到尾
沒有部署過** —— 對方照著那句話把接收端做完並部署,而我方根本沒在送。

靜態頁面(HTML/CSS/JS)push 完就是上線,Edge Function **不會**。
這個 repo 兩種東西混在一起,所以特別容易搞混:

| 改了什麼 | push 之後 |
|---|---|
| `*.html` / `css/` / `js/` | ✅ 直接上線(GitHub Pages) |
| `docs/edge-functions/*.ts` | ❌ **還要人去 Dashboard 貼上部署** |
| `docs/*.sql` | ❌ 還要人去 SQL Editor 執行 |

所以:動到 `docs/edge-functions/` 或 `docs/*.sql` 時,
**當下就要把檔案交出去並講清楚部署步驟**,不要留到後面才想起來。
給對方的清單也只寫「已部署」或「待部署」,不要寫「已完成」——
那個詞兩邊理解不同。

## 🚨 刻圖描圖與 DXF 的管線(2026-09-03 大修,每一格都有代價)

一張圖從客人上傳到師傅手上的 DXF,經過兩支程式:
`js/upload-design.js`(描圖)與 `js/dxf.js`(轉檔)。
這一天把兩支都修過一輪 —— **下面每個數字都是量出來的,不是調到好看為止。
要改請先讀理由,那些坑全部都不會報錯。**

### 一、描圖(upload-design.js)

實際順序:

```
裁切後的原圖(原生解析度)
  → ① 二值化(門檻看圖自動選 150/220,含 alpha 合成到白底)
  → 存 PNG(原生解析度,這是資料庫裡那一份)
  → ② 只有超出 1.20M～4.00M 這個區間才重新取樣;落在區間內【原封不動】
  → ③ 有取樣才再二值化一次(門檻 150);沒取樣就沒有這一步
  → ④ potrace 0.5.1(turdsize 1),失敗才 fallback imagetracer
```

**不是「先縮小再二值化」—— ① 在原生解析度做,② 之後才有 ③。**

| 環節 | 值 | 為什麼 |
|---|---|---|
| ① 門檻 | **看圖自動選 150 / 220** | 220 是為了照片/手繪 —— 寧可多收一點墨,免得淡鉛筆線被當成背景。但輸入若【本來就是黑白線稿】(上傳 SVG、或已去背的 PNG),圖上沒有淡線可救,220 只會把邊緣抗鋸齒的灰全吃成墨,筆畫每邊各胖半個像素、細節黏死(三隻貓實測 26.47% → 27.80%,左邊那隻的條紋糊成黑塊)。用【中間調佔比】分辨:線稿 0～3%(全來自邊緣)、照片/鉛筆稿數十%;小於 10% 就當線稿用 150 |
| ① alpha | **合成到白底** | 之前完全沒讀 alpha。透明像素是 rgba(0,0,0,0),亮度 0 → 被當成深色塗黑 → **上傳任何透明背景的 PNG 都變成一整片黑** |
| ② 尺寸 | **區間 1.20M～4.00M px,中間不動** | 見下面「為什麼不再一律縮小」。上限是【總像素】不是邊長 |
| ③ 門檻 | **150** | 只在有取樣時才跑。⚠ **不可以沿用 220**(會胖到細節黏死)、也【不要用中間值 128】—— 128 數學上對,對細線卻不公平:1 像素寬的線縮小後覆蓋率不到一半就被整條抹掉,而這類細線佔墨色的 22% |
| ④ turdsize | **1** | 描圖約在 1000～2000px、成品寬 90mm,一像素 0.09mm 上下。turdsize 2 丟掉約 0.13mm 見方以下的形狀,而雷射光點才 0.05mm —— **那個尺寸刻得出來**。三隻貓的貓毛就是這樣被吃掉的(輪廓 1010→689,降到 1 之後回到 1055) |

#### 為什麼不再一律縮小(2026-09-03 第四輪,推翻前三輪)

前三輪都在調門檻,想在「細線不見」和「線變胖」之間找折衷。**找不到,因為
問題不在門檻,在「必須縮小」這件事本身。**

`esm-potrace-wasm` **0.4.1 有一個沒寫在文件上的總像素上限(約 1.2M)**,
超過就拋 `offset is out of bounds`。所以每張圖都得先縮到 1095×1095 ——
那一步就是損失的來源。舊版 Kamumi 之所以比較好看,不是 imagetracer 比較強,
是**它沒有尺寸上限,直接描 1251 原生解析度**。

**0.5.1 沒有那個上限**(1.57M / 1.96M / 3.24M / 5.76M 全部通過,5.76M 只要 225ms)。
升上去之後同一張三隻貓:

| 版本 | 墨色% | 細節掉了 | 線變胖了 | 細線保住 |
|---|---|---|---|---|
| Kamumi 舊版(imagetracer @1251) | 26.84% | 1.55% | 2.96% | 93.0% |
| 0.4.1 縮到 1095 門檻 150 | 26.95% | 1.37% | 3.20% | 93.9% |
| **0.5.1 原生 1251 門檻 150** | 26.93% | **0.54%** | **2.29%** | **97.6%** |

三個指標同時贏,細節掉的量剩下舊版的三分之一。
而且**門檻 150 跟 128 結果一模一樣** —— 在原生解析度下門檻已經不重要了,
這正好反證前三輪是在調錯的東西。

⚠ **向量(SVG 上傳)刻意仍然用下限 1.20M 光柵化,不是上限。**
向量沒有「原生解析度」,拉高確實更準,但 DXF 會跟著變大,而
**我們沒辦法在程式裡驗證 EZCAD 讀不讀得動大檔**:

| 描圖尺寸 | 輪廓數 | DXF |
|---|---|---|
| 1095 | 1096 | 967 KB ← 先前線上,已知 EZCAD 讀得動 |
| 1251(點陣原生) | 1399 | 1153 KB(+19%) |
| 2000(向量若拉到上限) | 2065 | 1682 KB(+74%) |

點陣 +19% 可以接受;向量 +74% 在實機確認前不動。
(這條戒律的由來:先前整個「填滿 DXF」功能是建立在「EZCAD 會讀 HATCH」
這個**沒驗證過的假設**上,做完才發現開起來一片空白。)

**potrace 拋錯之後整個 WASM 實例就毀了**,同一頁後續每次描圖都跟著失敗。
`js/potrace-loader.js` 因此會在出錯時丟掉實例、重新載入一份;
`whenReady(ms)` 讓呼叫端【等】它,不要直接讀 `.ready` ——
那是問「這一刻好了沒」,客人手快時答案永遠是「還沒」,於是靜靜降級。

⚠ 每一頁都要載 `potrace-loader.js`。2026-09-03 之前 `market.html` 只載了
imagetracer、`market-about.html` 兩個都沒載(兩個都沒有時 SVG 會是空字串,
設計照樣上傳成功但**沒有線稿**,那張圖之後刻不了)。

### 二、轉 DXF(dxf.js)

| 環節 | 為什麼 |
|---|---|
| 解析 `transform` | potrace 產的檔案一定帶 `<g transform="translate(...) scale(0.1,-0.1)">`。不讀它會同時壞掉尺寸(要 90mm 給 524mm)與方向(上下顛倒),兩者都不報錯 |
| 支援 `Q`/`T` | imagetracer 大量使用二次貝茲。原本被當成未知指令跳過,**連筆尖位置都沒更新**,後面的線從錯的點畫出去 |
| 縮放基準 = **圖案外框** | 不是 viewBox。SVG 邊緣有留白時,要求 80mm 只會刻出 64mm |
| 簡化 **0.02 mm** | Douglas-Peucker。光點 0.05mm,偏差只有四成、看不出來;頂點數可砍 84%(45,860 → 7,177),否則 EZCAD 匯入很吃力 |
| 丟掉面積 < **1e-4 mm²** 的輪廓 | 描圖雜點。用點數擋不乾淨 —— 遇過「3 個點但頭尾重合」的針狀物 |
| 未知指令會 **warn** | 回傳 `warnings`,下載頁跳提示。Q 之所以能躲兩個月,就是因為它不說話 |

### 三、EZCAD

**EZCAD 不收 HATCH。** DXF 匯入只吃線條類實體,所以我方輸出封閉的
R12 POLYLINE(`70=1`),實心是在 EZCAD 裡開「填充」做的。
曾經做過 HATCH 填滿版,師傅開起來全空白,已移除
(`dxf.js` 的 `mode:'fill'` 還在但沒有入口)。

加工頁的「EZCAD模擬器」畫的是**掃描線**不是實心色塊 ——
線寬就是雷射光點(`SPOT_MM = 0.05`),線距大於光點時布色會露出來,
那正是師傅要判斷的事。用 canvas 不用 SVG:0.05mm 在畫面上只有 0.08 個像素,
SVG 會抗鋸齒成淡灰,把「實心」畫成「灰的」。

## 🚨 後台寫入一律走 `admin-write`(2026-09-07~09 搬完)

後台原本是**以 anon 身分直接打資料表**,所以每張後台要改的表都開著一條
`for all / public / true` 的 RLS 政策 —— 而 anon key 是公開的
(就在 GitHub 上的 `js/supabase.js`)。後台的「你是不是管理員」是
**前端查 `admins` 表**決定的,擋不住直接打 REST 的人。

現在十張表的寫入都收進 `admin-write` 這支 Edge Function
(service_role 執行,先驗 session token、再驗 `admins`):

```
member_status  site_settings  banners  featured_creators  news
categories  collabs  collab_packages  collab_designs  collab_customer_photos
engraving_designs  gallery_posts(只開審核那三欄)
```

前端只透過 `window.LohasAdminWrite(表, 動作, 資料, 單筆條件, 多筆條件)`。
**不要為了方便繞回 `client.from(表).update(...)`** —— 那些表的 anon 政策
已經收成只剩 SELECT,繞回去的症狀是 **HTTP 200、0 列、沒有錯誤訊息**。

### `engraving_designs` 的寫入路徑(2026-09-09 全部搬完並收好政策)

| 誰 | 走哪裡 |
|---|---|
| 後台(審核、定價、上下架、刪除) | `admin-write` |
| 客人送審 / 修改自己的作品 | `design` 的 `submit` / `update_own` |
| 客人上下架 / 移垃圾桶 | `design` 的 `set_show` |
| 舊作品認領與 icons.json 匯入 | `design` 的 `auto_creator` |
| 按讚 / 分享計數 | `design_like_inc` / `_dec` / `_share_inc`(SECURITY DEFINER) |
| **門市上傳** | **外部客戶端直接 INSERT(不在本 repo)** |

政策現況:**只剩 SELECT(全開)與 INSERT(限 `status='pending'`)**,
沒有 UPDATE 也沒有 DELETE。

`update_own` 刻意「先讀出來比對 creator_id,再決定要不要寫」,
而不是把擁有者條件塞進 `update` 的 where —— 後者影響 0 列且不報錯,
分不出「不是你的」與「這件不存在」。

### 🚨 刻圖市集:簽著作權聲明 → 直接上架,不再人工審核(2026-10-16 / 10-19)

客人送出(`submit`)或修改(`update_own`)前,`upload-design.js` 跳出〈刻圖作品著作權聲明〉:
閱讀 → 勾選「如有侵權願自行負擔全部法律責任」→ 手寫簽名。`design` 函式:

1. **沒簽、或聲明 `version` 對不上就拒收**(前端按鈕擋不住直接打 API 的人)。
   聲明條文前後端各一份(`upload-design.js` 的 `AGREEMENT`、`design.ts` 的 `AGREEMENT_TEXT`),
   **改條文 = 兩邊一起改並換 version**;存檔用的是伺服器那份全文。
2. 簽名、全文、簽署人(只取 token 的姓名)、時間寫進 **`design_agreements`**
   (`docs/design-agreements.sql`;RLS 開、**零政策**,anon 讀寫都不行;後台走 `admin-read`)。
   簽署紀錄寫不進去 → submit 撤回剛建的作品、update_own 不改作品。
3. **`autoList`:代替原本後台「審核通過」做的四件事** —— ERP 建檔取號(`create-erp-product`)、
   售價(沿用原價,沒有就 **1000**)、`approved` + `上架` + `reviewed_at`、推播與站內訊息。
4. 每人每天 **3 件**(台北時間,管理員不限)改在伺服器擋 —— 原本只有前端。

**仍然留在 `pending` 給人工(後台「刻圖審核」照舊能按通過)**:
ERP 建檔失敗;**曾被駁回(`rejected`)的作品重送**(駁回多半是侵權,改個名字就自動回市集等於駁回無效);
`set_show` 重新上架但**沒有簽署紀錄或沒有 ERP 編號**的舊作品。
前端看回應的 `listed` / `status` 決定顯示「已上架」或「專人確認後上架」。

後台審核卡片會標「已簽著作權聲明 · 簽署人 · 時間 · 看簽名」(簽名圖點了才讀)。

**自己上傳作品的人自動成為創作者(2026-12-10)**:會員中心沒有 `creator_info`
就把「我的刻圖設計」整區藏起來,而 10/19 之後沒人替上傳者建 —— 作品在市集上、本人管不了(當時 39 人)。
`design` 的 `submit` 呼叫 `ensureCreator`,`auto_creator` 也會替「名下有 `type='member'` 作品」的人建。
**已有 `creator_info` 的一律不動(含停用/待審)**;後台「刪除」的人會被建回來,要擋人請用「停用」。
門市代上傳(`store`)與舊站(`legacy`)刻意不算,營運未決定。既有的人用 `docs/creator-backfill-member.sql` 補。
⚠ 前台市集每件作品的「Creator」標章是寫死的(`market.js` 的 `DEFAULT_TIER`),不代表有 `creator_info`。
**同時上架上限 10 件(2026-12-12,營運決定:現有的保留,擋新的)**:`design` 的 `LISTED_LIMIT`,
`submit` / `update_own`(改的是沒上架的作品時)/ `set_show` 上架三條路都擋,回 `010`。
算的是 `is_show='上架'` 且 `approved`/`pending`;管理員不限;超過的人不會被下架,但要降到 10 件以下才能再上架。
`upload-design.js` 有預先檢查(每日 3 件與同時 10 件兩道),**都只在 `toMarket` 時做** —— 少了這個條件,到上限的人連眼鏡盒、付費眼鏡布都傳不了圖。
門市代上傳(直接 INSERT)擋不到。當時已達 10 件的有 13 人(最多 206 件)。

### 🚨 門市導覽器(左手設計)讀刻圖走 `store-design-*` 四支函式(2026-12-11 查到)

門市的「導覽器」是左手設計做的,**程式碼不在本 repo**,但它打的 API 在**我方 Supabase**:

| 函式 | 用途 |
|---|---|
| `store-design-list` | 全部「已通過＋上架」作品,依分類分組,`icons_id` 排序 |
| `store-design-by-member` | 用傳入的 `erpId` 比對 `creator_id`,回「上傳的」＋「收藏的」 |
| `store-design-detail` / `store-design-upload` | 單件 / 門市上傳 |

- 金鑰 `API_KEY` 直接寫在程式裡(不是 Secret),**所以這四支不能進 repo**;要改就照「先 Download」流程,改好的檔放桌面。
- `store-design-list` 原本一次讀完,**超過 1000 件就安靜地少掉最新的**;2026-12-11 部署 v1.9 改成分批(上架 1001 件時發現)。
- ⚠ `store-design-by-member` 用的是導覽器傳來的號碼。客人在官網上傳時 `creator_id` 是**官網會員編號(mid,1756…)**,
  導覽器若傳門市 ERP 客編就對不到 —— 「官網看得到幾十件、導覽器只有兩三張」先查這個。
  2026-12-11 部署 v1.8:每次查詢記一行 log(送來的 `erpId`、上傳件數、上架件數、收藏件數,不印姓名手機),
  到該函式的 Logs 搜尋 `[store-design-by-member] 查詢` 就知道導覽器送的是哪個號碼。
- 🚨 **左手清單實際打的是 `engrave`,不是 `store-design-list`**(2026-12-15 看呼叫紀錄確認:來源 IP 45.77.177.206,一天兩百多次)。
  `engrave` 不帶參數=全部上架、帶 `id`=單件(不看上下架)、帶 `erpId`=那個人的上傳＋收藏。12-11 只改了 `store-design-list`,
  所以上架 1001 件時最新的「複雜R」官網看得到、左手搜不到。2026-12-15 `engrave` 已改分批(v21),格式與金鑰不變;
  同樣內含金鑰,**不能進 repo**。`engrave-staging` 沒改,仍是舊版。
- **下架／垃圾桶的作品左手清單看不到,是規則不是故障**(2026-12-15 Louis 確認規則不變)。有人說「左手找不到某張圖」先查 `is_show`。
- **門市上傳只有 SVG,PNG 由 `store-design-png` 自動補**(2026-12-15):pg_cron `store-design-png` 每 5 分鐘檢查,
  有缺(7 天內建立、approved／pending)才叫;只填空的 `image_url_png`。既有 177 件已補完。原始碼 `docs/edge-functions/store-design-png.ts`。
  PNG 畫面範圍刻意與 SVG 相同、不裁邊(預覽用 PNG、製作用 SVG,範圍不同大小會對不起來)。
- ⚠ 更正:上面說「`creator_id` 1756… 是官網會員編號(mid)」不準。12-15 對 `cloth_designs`／`design_submissions` 的 erpid 與 mid,
  **1756… 與 28… 都是 ERP 客編**(新舊兩種號段),目前沒看到「編號對不上」的案例。
- 查導覽器實際打了什麼:Dashboard → Logs → Explorer(ClickHouse 語法,`FROM logs WHERE source = 'edge_logs'`,
  欄位在 `log_attributes['request.search']`,一定要加 `LIMIT`;時間範圍拉超過 24 小時會一律回空)。
  呼叫端 user agent 是 `Deno/…`(我方函式代查),看不到 referer/origin。

### `gallery_posts` 的寫入路徑(2026-09-10 全部搬完並收好政策)

| 誰 | 走哪裡 |
|---|---|
| 客人新增 / 修改 / 刪除自己的投稿 | `gallery` 的 `submit` / `update_own` / `delete_own` |
| 後台(審核、官方上傳、分享牆管理、創作者照片、聯名照片) | `admin-write` |

政策現況:**只剩 `posts_select`(SELECT / true)**,寫入政策一條都沒有。
讀取刻意保持全開,後台要看得到待審核與已駁回的投稿
(收 `for all` 時差點又踩到 news 那個坑)。

⚠ `js/member.js` 已刪除 —— 它有一份「刪除投稿不比對擁有者」的程式,
但**沒有任何頁面載入它**。死程式碼一樣會被當成參考範本抄走。

`gallery` 與 `design` 的 `update_own` / `delete_own` 是同一個寫法:
**先讀出原列比對擁有者,再決定要不要寫**。不要改成把條件塞進 where。

### `creator_info` 的寫入路徑(2026-09-10 全部搬完並收好政策)

| 誰 | 走哪裡 |
|---|---|
| 創作者編輯自己的個人頁 | `creator` 的 `save_profile` |
| 後台(升級、建立、編輯、KOL 主圖、首頁曝光、停用、刪除) | `admin-write` |
| 舊作品認領時自動建立 | `design` 的 `auto_creator`(service_role) |

政策現況:**只剩 `creator_info_read_all`(SELECT / true)**。

🚨 **`creator` 函式只開創作者【自己可以改】的九個欄位。**
`status`、`is_homepage_featured`、`homepage_exposure_order`、
`featured_ig_post_url`、`kol_main_image_url` 都不收 ——
少了這道,創作者可以自己把 status 設成 active、自己上首頁主打。

⚠ `admin-write` 的 `creator_info` 白名單**刻意不開 `bank_*` 與
`account_holder`**:後台沒有改別人匯款帳戶的介面,開著只是留攻擊面。
匯款資料在 `payout_accounts`,走 `payout` 函式,那張表**一條政策都沒有**。

「首頁主打換人」原本是 `.eq('is_homepage_featured', true).neq('member_id', 這位)`
—— 非主鍵條件。做成專用動作 `creator_clear_homepage_featured`,
而且清「全部」而不是「除了這一位」:下一步就會把這一位設成 true,
結果相同,但**少一個客戶端參數就少一個破口**。

> 判斷「`creator` 函式有沒有真的寫過某一列」的小技巧:它寫的是
> **空字串**不是 null(`String(body.x || '')`)。欄位還是 `null`
> 就代表那條路沒被走過。這比看 `updated_at` 可靠 —— 那個欄位
> 在好幾張表上根本沒人維護。

⚠ **`auth-session` 的 token 多簽了 `nm`(姓名)** 給認領用。
姓名【只能】來自這裡,`design` 不從 body 讀 ——
前端說了算的話,任何人都能認領別人的無主作品。
舊 token 沒有 `nm` 照樣有效(同 `ph`),那些人下次登入就有了。

### ⚠ `engraving_designs.updated_at` 沒人維護,不要拿它判斷有沒有寫進去

2026-09-09 我方用它當「這次寫入有沒有生效」的依據,連續三次判成「沒寫進去」,
讓使用者白按兩輪、多開了一次 Console —— 實際上每次都寫成功了。

那個欄位存在,但**前端 payload 不含它,資料庫也沒有 trigger 去更新它**,
所以它永遠停在該列建立的時間。要判斷寫入有沒有生效,**看欄位值本身**
(改了什麼就查什麼),或看 `reviewed_at` 這種真的會被寫的欄位。

同理:任何拿 `updated_at` 排序「最近改過什麼」的功能在這張表上都是錯的。

### 白名單的四件事,加表時要一起想

`ALLOW` 裡每張表要同時定義:能動的**表**、能寫的**欄位**、能做的**動作**、
以及 match 只能用**哪一個鍵**。少了最後一項,`delete where true` 就是一個
合法請求。

**欄位一定要對著資料表實際欄位抄,不要憑印象寫。** 2026-09-08 就踩到:
`news` 的白名單少了 `excerpt`/`author`/`cta_buttons` 與首頁曝光那六欄、
又多了三個**資料表根本不存在**的欄位,結果編輯消息一存檔就被自己擋下。
查法(anon 讀得到的表):`select=*&limit=1` 拿一列回來看 key。

沒列在白名單的欄位是**大聲拒絕**,不是默默丟掉 —— 別改成跳過。
跳過的話畫面會說「儲存成功」而設定沒進去,要等客人回報才會發現。

`suspended_by` / `featured_by` / `author_id` **刻意不在白名單裡**:
由伺服器用驗過的身分填。原本是前端從 localStorage 送的,
等於稽核紀錄上寫誰都可以 —— 能被偽造的紀錄沒有意義。

### 🚨 判斷「有沒有人寫這張表」不能只 grep 字面表名(同一個盲點踩了三次)

2026-09-07 收政策時連續弄壞三個地方,三次都是同一個原因:

1. **變數表名** —— `saveSubtable(client, table, ...)` 寫的是
   `client.from(table)`,grep `from('collab_packages')` 只看得到 select。
   收掉政策後聯名編輯的儲存壞了。
2. **只查前端** —— `engraving_designs` 有 8 個**後台**寫入點
   (審核/定價/上架/刪除),只看客人端會以為沒人寫。
3. **資料庫 trigger** —— `auto_upgrade_to_creator` 是 trigger,
   `INSERT INTO creators`,**任何程式碼 grep 都看不到**。
   收掉 `creators_all` 之後刻圖審核通過會噴 `42501`。

2026-09-09 又栽了第四次(`js/upload-design.js` 用 `CONFIG.TABLE`),
所以**不要再靠「記得也要 grep 變數」** —— 記得是沒有用的,要換方法:

```bash
# 掃全站每一個 .from(...),再看後面四行有沒有接寫入動作。
# 這樣寫法是固定字串還是變數都跑不掉,一次列出全部。
for f in $(find js -name '*.js'); do
  grep -n "\.from(" "$f" | while IFS=: read -r n rest; do
    op=$(sed -n "${n},$((n+4))p" "$f" \
         | grep -o "\.\(insert\|update\|upsert\|delete\)(" | head -1)
    [ -z "$op" ] && continue
    tbl=$(printf '%s' "$rest" | sed -n "s/.*\.from(\([^)]*\)).*/\1/p")
    case "$tbl" in \'*) kind="   固定" ;; *) kind="⚠ 變數" ;; esac
    echo "$kind  $f:$n  from($tbl)  $op"
  done
done | sort
```

2026-09-09 這樣掃出全站 45 個寫入點,其中 10 個是變數表名。
⚠ 掃出來的結果會**把註解裡的範例也算進去**(那天有兩個誤判),
所以每一筆都要打開看一眼,不要照著清單直接改。

所以收政策之前四件都要做:

```
① 用上面那段掃全站的寫入點(固定與變數表名一起)
② 查 pg_trigger —— 誰寫這張表,該 trigger 函式是不是 SECURITY DEFINER
③ 查 pg_proc —— 有沒有函式(RPC)在寫這張表,同樣要看 prosecdef
④ 🚨 查【資料】,不是只查程式碼 —— 見下一段
```

### 🚨 ④ 寫入方可能根本不在這個 repo 裡(2026-09-09 差點踩到)

`engraving_designs` 有 92 筆 `type='store'`,最新一筆是前一天寫的,
而**這個 repo 裡沒有任何一行程式碼會產生它們** ——
門市那條上傳路徑是外部客戶端直接拿 anon key 打資料表。

程式碼掃得再乾淨都看不到這種寫入方。**只有資料看得到。**
所以收任何一張表的政策之前,先問:

```sql
-- 這張表最近是誰在寫?有沒有我方程式產生不出來的資料?
select type, count(*), max(created_at) from <表> group by type;
```

出現「我方解釋不了的來源」就是有外部寫入方,那條政策不能收 ——
收了對方會直接壞掉,而且**我方收不到任何錯誤**,要等人來反映。

`engraving_designs` 的 INSERT 因此刻意保留,只加了
`with check (status = 'pending')`,擋掉「直接塞一件 approved 進市集」。

trigger 函式要能在 RLS 之下寫入,必須是
`SECURITY DEFINER` + `set search_path = public`(2026-09-08 已把
`auto_upgrade_to_creator` 與 `auto_upgrade_to_creator_on_insert` 改過來)。

### 🚨 `for all` 政策不只是寫入 —— 它同時也在授予 SELECT

2026-09-09 收 `news` / `collabs` 的 `for all using(true)` 時踩到:
那條政策拿掉之後,剩下的 SELECT 政策是**有條件的**
(`news` 只給已發布、`collabs` 只給 active/upcoming/ended),
於是**草稿在後台的清單上消失了** —— 而後台是用 anon 直接讀這兩張表。

症狀是「清單少了東西」,沒有錯誤訊息。
`collabs` 那筆草稿聯名就這樣不見了十幾分鐘。

所以收 `for all` 之前一定要問:**剩下的 SELECT 政策夠不夠後台用?**
比對方式(不必開後台):

```
擁有者側:select status, count(*) from <表> group by status;   ← SQL Editor
anon  側:用 anon key 打 REST,同樣分組數一次
兩邊對不上的那些列,就是後台會看不到的東西
```

**2026-10-16 已收好**:後台讀 `news` / `collabs` 改走 `admin-read`
(`window.LohasAdminReadRows` / `LohasAdminReadOne`,白名單欄位照實際資料表抄),
原本補的兩條 `for select using(true)` 已刪除,anon 只剩前台用的條件式政策 ——
草稿只有後台看得到。⚠ 兩張表加欄位時,`admin-read` 的 `cols` 要跟著加,
否則後台編輯頁讀不到那一欄、存檔時會當成空的寫回去。
聯名的三張子表(`collab_packages` / `collab_designs` / `collab_customer_photos`)
讀取仍全開,後台照舊直接讀 —— 草稿聯名的方案與設計圖因此仍讀得到,影響小、尚未處理。

### 🚨 生日分享牆只能「隱藏」,不能刪除(2026-09-12)

`bday-wall` 那面牆的照片在**主後端(對方的系統)**,是樂活員工上傳的
生日相簿 —— 我方刪不掉,也不該刪。真的要從源頭移除得請後端團隊處理。

後台能做的是把 `item_id` 記進 `bday_wall_hidden`,由 `bday-wall` 過濾。
**介面上要把這件事寫明**,不然按下去的人會以為刪掉了。

兩個容易做錯的地方:

1. **過濾要在快取之外做。** `bday-wall` 有 5 分鐘快取;把過濾後的結果
   存進快取的話,按下隱藏最久要等 5 分鐘才生效 —— 而按的人會以為
   沒反應、再按一次。所以快取存**上游原始資料**,隱藏清單每次重讀。
2. **要存圖片與暱稱的快照。** 只存 `item_id` 的話,後台的「已隱藏」
   那一區會是一排編號,無從判斷要不要放回去;而且那筆若從上游消失
   就再也認不出來是什麼。

⚠ 前台的 `total` 會扣掉隱藏數。上游同時在新增照片,所以隱藏一張之後
**總數不一定會變少** —— 驗證時要把上游的新增算進去,不要看到數字
沒下降就以為沒生效。

### 🚨 Storage 也一樣:瀏覽器只能【新增】檔案,不能刪、不能覆蓋(2026-12-15)

`gallery-uploads` 原本開著「任何人都能刪除 / 覆蓋」的政策(約 3 千個檔案),
原因是後台用瀏覽器直接刪圖、三處上傳用 `upsert: true`。程式已改掉:

- **刪圖**:`LohasAdminWrite(表, 'delete', null, id, null, { purgeFiles: true })`,
  由 `admin-write` 刪(只支援 `gallery_posts` / `engraving_designs`)。
  **前端不傳檔案路徑**,伺服器從資料列讀;只刪指定資料夾,而且檔案還被別的
  資料列(聯名頁、眼鏡布/眼鏡盒工單、結帳紀錄)用著就保留。
  客人投稿的圖片網址只驗「是自家 Storage」,沒有這兩道會被借刀刪掉 Banner。
- **上傳**:一律 `upsert: false`,檔名帶時間 + 亂數。寫成 `true` 在政策收掉之後會直接上傳失敗。
- INSERT 仍對所有人開放(兩個桶子都是),官網上傳靠它,不要收。

### 探測 RLS 不能用 API 回應判斷

**被 RLS 擋掉的 UPDATE / DELETE 回的是 200 / 204、0 列、沒有錯誤。**
拿 REST 回應判斷「這條政策收了沒」會得到相反的結論(2026-09-07 判錯兩次)。
**以 `pg_policies` 為準**,要驗行為就看**影響幾列**。
`supabase-js` 本身也不 throw,錯誤在 `.error` 裡。

### 收完政策一定要重測一次

寫入路徑換了(從 anon 直接寫 → 只能走 admin-write),**收政策前測過不算數**。
2026-09-07 就是收完沒重測,隔了幾小時才發現聯名儲存壞掉。

## 不要隨手改的東西

- **`js/register.js` 的 `NOT_READY`** — 2026-08-19 已對外開放(`false`)。
  `member-auth` 指向主後端**正式站**,所以**每一筆註冊都是真實會員、真的發簡訊、
  與 ERP 同步**,而正式站沒有測試站那條撈驗證碼的診斷路由(一律 404)。
  要測流程一律走 `register.html?internal=1`,用自己人的手機與 Email。
  **要再次關閉的話,`NOT_READY` 與 `login.html` 的「立即註冊」連結必須一起改** ——
  只拿掉連結擋不住任何人(網址會被分享、被收錄),只改旗標則會變成
  「連結點得到、進去說尚未開放」。改 `NOT_READY` 時 `register.html` 的
  `?v=` 版號也要跟著換,否則回訪者拿到的是快取裡的舊版。
- **`shop` 的 `ALLOW_MID_CHECKOUT`** — 2026-08-25 新增,預設 `false`。
  開啟後未綁定門市的會員可用官網會員編號(`mid`)當 `client_id` 下單,
  不再回 401。**開的順序:先跑 `docs/design-submissions-mid.sql`
  → `shop` 的旗標 → `js/design.js` 的同名旗標。**
  顛倒的話客人會等完產圖與上傳,才在最後一步被擋。
  商城已確認收得下 `mid`,但**營運端查不查得到那個客人是另一回事**,
  開之前要有人確認。
- **`shop` 的 `SHOP_BASE`** — 2026-08-22 已切至商城**正式站**
  (對方確認正式站為 v3.1.11,含 `placement` 白名單、`submission_id`、
  `items` 層合併、`site/entry` 建立登入狀態)。`SHOP_BASE_URL` 與
  `SHOP_SITE_API_KEY` 由對方在我方 Supabase 設定,**兩者綁環境,要換一起換**。

## 🚨 眼鏡布:一年一件,存檔後鎖定(2026-08-28)

眼鏡布是**年度生日禮**,一年一件,而且製作端會照存檔當下的樣子
做出實體 —— 所以存下去就不能再改。

**`cloth` 函式的 save 會擋本曆年重複送件(回 409)。這不是 bug,不要拿掉。**
前端那顆停用的按鈕只是介面,擋不住直接打 API 的人。

**例外:`UNLIMITED_ERPIDS` 白名單(2026-09-03 加)。**
目前只有內部人員的 `28095839`,用途是測試 —— 每改一次眼鏡布的流程
都要能重跑,受年度限制的話一年只能測一次。
`status` 的 `locked` 與 `save` 的 409 兩邊都吃這份名單,不可以只改一邊。
繞過時會留一行 log(`[cloth] 略過一年一件的限制 erpid=…`)——
這些人做出來的工單在製作端看起來與一般客人**完全一樣**,師傅會照做,
所以名單裡只放真的知道自己在做什麼的人。

幾個容易改壞的地方:

- **年界用台北時間算,不是 UTC。** 函式跑在 UTC 而 `created_at` 是
  timestamptz;台北 1/1 00:30 是 UTC 12/31 16:30,用 UTC 年界會算成去年,
  於是那個人在元旦凌晨可以存第二張。一年只發生一次、只影響 8 小時,
  出事了幾乎不可能重現。
- **查詢失敗時不可以當成「沒存過」。** 那會在資料庫抖一下的時候
  讓所有人都能再存一張,而且沒有痕跡。save 查不到就回 500 拒絕。
- **`mineOnly()` 是共用的,不要各寫一份。** 鎖定判斷與「我的眼鏡布」
  列表必須用完全相同的條件,否則遲早出現「列表看得到、
  鎖定判斷看不到」—— 那等於鎖定失效而且不會報錯。
- ⚠ **併發還沒杜絕**:沒有以「台北年份」為鍵的唯一索引
  (`created_at` 的時區轉換不是 immutable,要先加產生欄位)。
  速率限制讓窗口很窄但不是零。**不要把現況說成「不可能重複」。**

### 🚨 `cloth_designs` 有一條 CHECK:新資料一定要有 `store_erpid`(2026-09-14 對方加的)

```sql
check (store_erpid is not null or created_at < '2026-09-14 12:00:00+08')
```

**日後若多一條 insert `cloth_designs` 的路徑,那條路也要帶 `store_erpid`,
否則資料庫直接拒絕。** 目前有兩條:`cloth.ts` 的 `save`(眼鏡布),
以及 `shop-webhook` 的 `moveCaseToLab`(眼鏡盒付款完成後搬進加工中心,2026-10 起)
(`cloth-admin` 是 update,`cloth-feed` / `cloth-wall` 是 select)。

由來:9/6 有一件沒有取貨門市就進了加工後台,製作端拿到一張
**做得出來、卻不知道要送去哪裡**的工單,躺了八天。169 件裡只有 1 件 ——
不是常態失敗,是一條偶爾會通的旁路。`save` 的 `pickStore` 已經擋了
(回 `006`),但那道守衛從外面實測不了(要有效 session token),
所以改成讓資料庫保證「守衛失效也進不來」。

看到「儲存失敗」而 log 裡有 `cloth_designs_store_required`,
那是這條約束擋的 —— 代表門市那一段在某個環節掉了,不是資料庫壞掉。

⚠ 用 CHECK 而不是 `NOT NULL`,是為了留著 9/6 那一筆(現已退件)
給客人重做時對照;日期分界讓舊的留著、新的擋住。

前端 `cloth.js`:存檔前 `confirm` 提示(放在上傳與存檔**之前** ——
放後面等於圖已經送出去才問);已存檔時載入他那一張(用 `svg_url`
不是 `preview_url`,合成圖裡已經有那塊布,再疊一次會變成布中布),
顯示取貨門市,停用存檔鈕,但**編輯區照樣可以玩**。
`refreshSubmit()` 開頭要尊重 `locked`,少了它挑一張新圖就會把按鈕重新打開。

### 送出後:修改一次(對方做的)與撤回(我方做的)(2026-11-03)

- **修改一次**:對方(App 工程方)當天**直接部署**到線上 `cloth`,repo 原本沒有,
  是我方部署撤回前 Download 才發現的(已照線上補回 repo)。`save` 帶 `edit: true`,
  條件是 `new` + `lab_started_at` 空 + `edit_count < 1`,原內容存進 `edit_prev`。
  **官網前台目前沒有修改的入口**。`lab_started_at` 由誰、在什麼時候寫入,
  我方的 `cloth-lab.js` 裡**找不到**,要問對方。
- **撤回**:`withdraw` 動作 → 狀態 `withdrawn`(`docs/cloth-withdraw.sql` 加進狀態約束,
  並有 `withdrawn_at`)。條件是 `new` + `lab_started_at` 空 + **送出後 30 分鐘內**
  (`WITHDRAW_MINUTES`),只限生日眼鏡布。`thisYearOne` 排除 `withdrawn`,
  所以**不佔一年一件**(重做仍要過生日月)。
  不用「封存」:它會佔額度;不用「退件」:App 會推播叫客人重新設計。
  前端只在伺服器回 `withdraw_until` 時才顯示撤回鈕,不要自己算時間。

> 導入當下(2026-08-28)本年度只有 2 個人共 3 件,其中 1 人做了 2 件。
> 影響面接近零,但那也表示**這個鎖幾乎沒有被真實流量試過**。

## 🚨 客製眼鏡盒(2026-10-03 上線,付費商品,走商城金流)

和眼鏡布共用版面(`case.html` 的 body 是 `cl cs`,載 `cloth.css` + `case.css`)、
共用加工中心與 `cloth_designs`(`product = 'case'`),但**流程完全不同**:
眼鏡布是官網自己存檔的免費生日禮;眼鏡盒是推進商城購物車、客人刷卡付款。

### 一、改了要一起改的地方

| 東西 | 位置 | 一起改的 |
|---|---|---|
| 商城商品(2881「雷刻小物｜木紋眼鏡盒」NT$800) | `js/case.js` 的 `CHECKOUT.NID` | `shop.ts` 的 `CASE_NIDS` —— 只有在這裡的 nid 才走眼鏡盒的那套檢查與 `checkout` |
| 販售開關 | `js/case.js` 的 `CHECKOUT.OPEN`(false → 只有 `?test=1` 能結帳) | `custom.html` 的卡片改回「即將推出」(`<div class="cc-card cc-card--soon">`,刻意不是 `<a>`);換 `case.js` 的 `?v=` |
| 預覽底圖 | `images/case-base.jpg`(胡桃木盒正拍,1254²) | 換照片就要**重量**可雕刻範圍,量法寫在 `css/case.css` |
| 可雕刻範圍在底圖上的位置 | `css/case.css` 的 `.cs-plate`(19.7% / 36.3% / 60.7% / 22.8%,比例 = 實際 120 : 45) | `js/case.js` 的 `PLATE` —— **必須同一組數字**,否則合成圖(師傅與商城看的那張)位置會偏 |
| 「可雕刻範圍」標籤 | `.cs-plate-hint` 的 `top: 143%` | 也是對著底圖算的;手機版不顯示 |
| 實際尺寸 | 盒蓋 16 × 7 cm,雕刻範圍 **120 × 45 mm** | `js/cloth-lab.js` 的 `CASE_AREA_MM` / `CASE_LID_MM` |

`placement.scale` 是「圖寬佔雕刻範圍寬的比例」,所以加工中心的刻圖寬度 = `scale × 120 mm`
(自動帶入,師傅可改)。`case.js` 的 `maxScale()` 寬高都擋(高 ≤ 45 mm),
範圍框也是真實比例 —— 圖沒超出框就等於刻得下。上傳裁切 2026-10-05 起是自由比例。EZCAD 模擬器畫在 160 × 70 的盒蓋上、照客人擺的位置放。

### 二、與太陽眼鏡不同的兩件事(都不會報錯)

- **`placement` 是另一套格式**:`{scale, x, y, rot, basis: 'case_plate'}`,相對盒蓋上的雕刻範圍,
  有旋轉、沒有左右。太陽眼鏡是 `{lens, scale, x, y, basis: 'product_image'}`。混用的話旋轉會被丟掉。
- **眼鏡盒一律帶 `main.design`**,即使沒有刻圖編號(自己畫/打字/上傳)。
  商城只對含 `main.design` 的訂單發 `design_order`,不帶的話付了錢也進不了加工中心。

### 三、結帳限制在【商城伺服器端】

`shop.ts` 對眼鏡盒多送 `main.checkout`:

```
{ payment: 'online_card', pickup_store_erpid: '<ERP 門市編號>', max_quantity: 1 }
```

商城(`lohasshopsite_php` 的 `app/Library/SiteCheckout.php`,PR #1/#2)據此:
付款方式只剩「樂活門市-線上信用卡付款」、結帳頁門市鎖定、數量上限 1,
購物車畫面 / 選付款方式 / 送出訂單三處都擋。
`cart/push` 回應有 `data.checkout` 才代表商城收到;`027` = checkout 不合法或門市對不到
(門市以 `store.store_id` 對 ERP 編號)。

**為什麼一定要線上刷卡**:官網在**付款完成**收到 `design_order` 才開始雷刻。
到門市才付款的話,通知要等取貨才來,盒子卻要先刻好才能取貨 —— 那一單永遠做不出來。

🚨 **2026-10-01 晚間～10-03 00:19,商城正式站所有購物車都沒有付款方式**(一般訂單也是)。
原因是 PR #1 把付款方式清單當陣列處理,但它是 Collection(`RTPaymentMethod::loadPaymentMethod()`
回 `->get()->keyBy('pmid')`),「不是陣列就當空的」把每一台購物車都清空了。
當時的邏輯測試用一般陣列,所以 25/25 通過。教訓:
**送給商城的 PHP 要用跟商城相同的資料型別測**,部署後**一定要在正式站看一台一般商品的購物車**
(只加入購物車、不付款)—— 只測眼鏡盒那一台會漏掉「改壞了別人」這種事。

### 四、付款完成之後

`shop-webhook` 收到 `design_order` → `moveCaseToLab` 寫一列 `cloth_designs`(`product='case'`)。
**狀態是 `new`(待製作),師傅馬上看得到**。要恢復人工確認就把那裡改回 `'hold'`
(後台「眼鏡盒待確認」頁與 `hold` 狀態都保留著)。`submission_id` 有 unique 約束,
商城重試不會變成兩個盒子;這條寫入路徑也受上面那條 `store_erpid` CHECK 約束。

### 五、其他

- 一年一件的限制**只算生日眼鏡布**(`cloth.ts` 的 `thisYearOne` 帶 `.eq('product','cloth')`
  與 `.is('order_no', null)`)。
- 分享牆:`cloth-wall` 帶 `product: 'case'`;`js/cloth-wall.js` 兩頁共用,
  依區塊的 `data-wall-product` 決定。沒有已完成的作品時整區隱藏。
- 刻圖費已含在售價內,頁面不要寫「另加刻圖費」。

## 🚨 付費客製眼鏡布(2026-10-09 建置,商城 **2943 科技布 / 2944 卷軸鏡布**,各 NT$200)

不限生日、要付錢的眼鏡布。**頁面與流程整套沿用眼鏡盒**,不是沿用生日眼鏡布:

| | 生日眼鏡布 `cloth.html` | 付費眼鏡布 `cloth-shop.html` |
|---|---|---|
| 程式 | `js/cloth.js` → `cloth` 的 save | `js/case.js`(與眼鏡盒共用)→ 商城 cart/push |
| 誰寫 `cloth_designs` | `cloth` 函式 | `shop-webhook` 的 `moveCaseToLab` |
| `product` / `order_no` | `'cloth'` / null | `'cloth'` / **商城訂單編號** |
| 位置格式 | 相對布 | `basis: 'cloth_plate'`,相對布中間 **90 × 90 mm** 的刻圖範圍 |
| 一年一件 | 是 | 否(一筆訂單一條,`max_quantity: 1`) |

**「付費」的判斷是 `order_no` 有值**,不是另開 product。這樣製作、製作單、
門市掃碼到店、App 取件都不用改 —— 那些地方本來就把它當眼鏡布。

### 🚨 商城商品不能有三層規格(2026-10-12 踩到,因此從 2884 換成 2943)

原本用 2884「創作眼鏡布」(卡其/粉紅/灰色/咖啡)。它的規格是
`517 創意小物顏色 → 525 款式 → 顏色`,**顏色在第三層**。商城給官網用的
`SiteCartApi`(`checkSpecification` / `hasStock`)只認第二層 sid,
送顏色就回「規格不屬於此商品」;送 525 則庫存是 0、也分不出顏色。
商城原生購物車用 `third_sid` / `third_sid_amount` 處理第三層,官網這條路沒有。
→ 改用沒有規格的 2943 / 2944(兩個獨立商品,頁面上選「款式」)。日後要賣多色款,**商品規格要設成兩層**(顏色直接掛在第一層底下),
或請商城讓 `SiteCartApi` 支援第三層。

改了要一起改的地方:

- `case.js` 讀頁面上的 `window.LOHAS_DESIGN_PAGE`(沒有就是眼鏡盒)。
  `cloth-shop.html` 那份設定的 `nid` 要同時在 `shop.ts` 的 **`PAID_PRODUCTS`**(2943 → `'cloth'`),
  否則送出去會被當成太陽眼鏡,付了錢也進不了加工中心。**改 nid 一定要重新部署 `shop`。**
- **款式**:`LOHAS_DESIGN_PAGE.styles = [{ key, name, nid, base, plate }]`,選哪款就推哪個 nid、
  換那一款的底圖與刻圖範圍(`case.js` 的 `applyStyle`)。款式名稱存成 `variant`,
  **加工中心 `boardFor` 用名稱分辨布**(`'卷軸鏡布'` → 卷軸,其他 → 科技布)——改名要兩邊一起改。
- 販售開關是各頁自己的 `LOHAS_DESIGN_PAGE.open`(`false` = 只有 `?test=1` 能結帳),
  不要回頭改 `case.js` 的 `CHECKOUT.OPEN` —— 那會同時關掉眼鏡盒。
- `cloth-shop.html` 的 HTML 是從 `case.html` 複製的 —— **改 `case.html` 的結構時這一頁要一起看**
  (芽芽教學的 `sel` 同理,不過這一頁沒掛教學)。
- 規格(顏色)的機制保留著:`variants: true` 時從商城規格讀、送 `main.sid` + `main.variant`,
  `variant` 存進 `design_submissions` 與 `cloth_designs`(`docs/cloth-paid.sql` 已跑),
  加工中心、後台與製作單都會印 —— 師傅靠它拿布。2943 沒有規格,所以是 `false`、`variant` 為 null。
- 預覽底圖:科技布 `images/cloth-shop-base.jpg`(600²,布佔 318 × 381 px ≈ 150 × 180 mm,範圍在正中間)、
  卷軸鏡布 `images/cloth-shop-scroll.jpg`(卷軸含卷筒 378 × 382 px ≈ 150 × 152 mm,範圍在 LOHAS 標誌上方)。
  刻圖範圍寫在各款的 `plate`,**換照片要重量**。
- 加工中心:`basis === 'cloth_plate'` 的刻圖寬度預設 `scale × 90`;
  EZCAD 模擬器:科技布畫 150 × 180 灰布、範圍在正中間;卷軸鏡布畫 150 × 152、範圍離上緣 21 mm
  (`cloth-lab.js` 的 `boardFor`)。兩款的實際尺寸都是由商品照比例推的,實測不同時 `boardFor` 與 `plate` 一起改。

**2026-10-12 開賣。** 兩款都用 `?test=1` 推過購物車(不付款):付款方式只剩線上刷卡、門市鎖定、數量 1。
客製中心第三張卡、header 與頁尾的「DIY 客製中心」(生日眼鏡布 / 客製眼鏡布 / 客製眼鏡盒)同一天換上。
要暫停販售:`cloth-shop.html` 的 `open` 改 `false`,`custom.html` 那張卡換回「即將推出」。

⚠ **商城購物車縮圖是空白的(已知,不擋下單)**:商城的 `RTCartData` 在一般模式下,
沒有規格的商品縮圖一律用主圖的「預設 iframe連結」(spinzam 360 旋轉照,第 266、339 行),
而 2943 / 2944 這一格沒填。補法是在商城後台填上 spinzam 連結
(**不要貼 jpg 網址**,iframe 只會顯示左上角一塊),或請商城比照第 400 行改成「空的就用圖片」。

## 2026-08-25 這一天加的東西(容易漏看)

- `cloth` 函式多了 `list` 動作(會員中心「客製眼鏡布」那一頁在用),
  只回自己的,`erpid` 與 `mid` 兩欄都比 —— 綁定門市之前存的那幾筆只有 `mid`。
- `cloth-feed` 多了 `status` 參數(`done` / `pending` / `all`)。
  **`pending` 是快照不是增量**,回應帶 `pending_is_snapshot: true`。
  增量說不出「有東西離開」,對方的製作中清單會只增不減。
- `design_submissions` 多了 `mid` 欄位,`erpid` 改為可空,
  並加了「兩者必有其一」的約束。**不要把 mid 塞進 erpid** ——
  `sso_login_log` 就是因為混了兩種編號,花了一整輪查詢才確認沒出事。
- `store-sso-login` 與 `ssologin.html` 的 `next` 檢查改用 `new URL()` 判斷 origin。
  原本的字串比對(開頭是 `/` 且不是 `//`)被 `/\evil.com` 繞過 ——
  瀏覽器把反斜線正規化成斜線。**不要改回字串比對。**
- 上傳模組與 `cloth.html` 的輸入框在手機上一律 16px。
  iOS 在 focus 字級 <16px 的輸入框時會放大整頁**而且不縮回去**。
  不要用 `maximum-scale=1` 解 —— 那會讓所有人都不能自己放大。

## 環境的現實

官網與 Supabase **只有一套環境,沒有測試站**。

2026-08-22 起**全部走正式站** —— 商城、主後端、票券、會員都是。
所以現在任何一次操作都是真的:真實會員、真的發簡訊、真的訂單。
綠界一直都是正式收款(測試站接的也是),這一點沒有改變。

因此:
- **一律只用內部人員的 ERP 客編**(28095839)。`erpId` 是全公司共用的編號,
  拿別人的客編呼叫 `store-sso-login`,換到的是那位真實客人的官網登入連結;
  拿別人的券呼叫 `coupon-lock`,會把對方的券鎖住 30 分鐘。
- **不結帳**。要驗到訂單階段必須另外約時間,並用小額品項。
- 測試產生的資料(`design_submissions`、`gifts`)以 SQL 手動清除,
  `shop-webhook` 依金鑰標籤標記來源。

新功能一律**先上線但關著**(像 `register.js` 的 `NOT_READY`、
分享牆的 `?wall=preview`),自己跑過一遍再開 ——
沒有測試站的情況下,那是唯一能避免「第一個踩到 bug 的是真客人」的辦法。

## 🚨 門市預約:舊版介面 × 樂活自建預約系統(2026-11-11 上線,預設開)

門市頁「立即預約 / 跟我預約」開 `js/booking-v2.js` 的三步彈窗(顧問與項目 → 一週時段 → 資料),
資料全部直接讀自建預約系統的公開 API(`market-backend-0544.onrender.com/api/booking/public`,
規格是 Louis 給的「預約系統_官網串接API_20261110.md」,不進 repo)。

- **顧問名單以預約系統為準**(使用者指定)。官網主後端的顧問資料只拿來補照片/職稱,
  用 `/staff` 回的 `erp`(人員 ERP 碼,2026-11-12 起)對,沒有才退回同門市姓名。
  對不到的人沒照片但照樣可約;主後端有、預約系統沒有的人不顯示。
- 項目只列該人員的(`/staff` 每人各有 id 與分鐘數);「不指定店員(最快有空)」用 `/stores` 的門市項目。
- **顯示的分鐘數一律用門市的**(使用者指定)。人員自己的分鐘數設得很亂(中壢店李明諺配鏡 15、取件 105),
  ⚠ 但那只是顯示 —— 預約系統排時段、實際保留的長度仍是人員自己的設定(`ownMinutes`)。
  真要一致得在預約系統後台改人員設定。
- 從某位顧問的「跟我預約」進來用 `staff-by-erp` 換成預約系統的人員。
- 身分:手機驗證碼(token 存 `bk_phone_token`,30 天),或**已登入會員用 `/member-session` 換 token**
  (2026-11-12 上線,`MEMBER_EXCHANGE_READY = true`):官網 `lohasSessionToken` 交給預約系統,
  對方在伺服器端打我方 auth-session 驗證、手機以官網為準。回 401(舊 token 沒手機、未綁定會員、過期)
  → `memberExchangeFailed`,畫面改走簡訊驗證。⚠ 真會員換 token 那段**還沒實測**(要真的登入的人)。
- 會員編號送 `/bookings` 的 `member_no`(1~20 位數字,門市在預約詳情看得到),不再寫進 `note`。
  轉換事件(GA `booking_complete`、OpenAI)照舊送。
- 開關:`?bk2=0` 退回直接開 `/book` 預約頁(記在 localStorage,`?bk2=1` 取消);`?oldbook=1` 是左手舊彈窗。
  商城取貨流程(`reserve.html`、商城 prefill)不走這裡。
- CORS 只開 `www.lohasglasses.com` 等三個網域,**本機會被擋**。本機預覽要經轉接
  (`window.LOHAS_BK_API` 指到轉接、`window.LOHAS_BK_PREVIEW=true` 讓驗證碼與送出都是假的)。
- 測試請用 Louis 給的測試手機(號碼見 Louis 2026-11-12 來信;不發簡訊、`/otp/send` 直接回 `test_code`、
  建的是測試單、不通知門市),**不要用真人手機反覆測**,測完要把測試單取消。
  2026-11-12 已在正式站走完一次:寄碼 → 驗證 → 建單(#521)→ 我的預約 → 取消,全部正常。
- **大學生專案(`student.html`,2026-11-12)用同一個彈窗的學生模式** `open({ student: true })`:
  多一步選門市(依官網地區分組,**只列官網門市據點有的店** —— 高應大店已歇業但預約系統還開著);
  項目:有「學生配鏡」就用它,沒有就退回該店/該人員的「配鏡」(`pickStudentSvc`),畫面一律顯示「學生配鏡」,
  留言第一行自動加【大學生專案】。2026-11-12 已請 Louis 在每間店與每位人員加「學生配鏡」(60 分),
  加了自動生效、不必改程式;加之前全部走「配鏡」。**不收身分證字號**(使用者決定),
  資格與一人一次由門市看學生證。舊的 student.lohasglasses.com 報名站不再從官網連過去。
- **預約來源與步驟事件(2026-12-15,市場部要求)**:送出預約多帶 `src_page` / `src_ref` / `src_utm`;
  進站第一頁由 `js/layout.js` 記進 `sessionStorage.lohas_landing`(`window.LohasLanding.get()`),同分頁有效、只記第一次。
  🚨 樂活 App 內不記也不送(Apple 5.1.2(i));網址只留 `erpid` / `id` 參數 —— 商城取貨會把姓名電話放在網址上。
  每一步送 `booking_step`(`1_store`~`6_confirm`),**不帶任何姓名電話**;沒選的 `service` 要明確給 `undefined`,省略的話 GTM 會沿用舊值。
- **學生方案 2026-12-24 異動**:助學專案 0 元(簡單生活+好事框或樂活經濟學)、最速配 700(簡單生活+任選框)、樂活配 1700(陽光有氧鏡片);
  任你配 2700 已取消,不再顯示(使用者 2026-12-24)。改價格要一起改四處:`student.html`(方案卡、常見問題、head)、`booking-v2.js` 的 `PRESETS.student`、主視覺 `images/student/hero-*-0.jpg`(字壓在圖上)。
- 「我的預約」`open({ mine: true })`:手機驗證後列出預約、可取消(`/mine`、`/bookings/{id}/cancel`)。
  學生頁的「預約查詢／取消」與預約完成畫面的「我的預約」都開這個。

## 2026 年終感謝祭一頁式活動頁(`yearend.html`,2026-11-21 建,**先上線但關著**)

- 需求書在桌面(`樂活眼鏡_2026年終感謝祭_一頁式行銷廣告製作需求.docx`),素材在行銷的 Drive「2026感謝祭」。
- **目前 `noindex` 且沒有任何連結指過去**。12/1 開跑前:拿掉 `<meta name="robots">`、header 加連結、首頁放 banner。
- 🚨 **活動規則一字不改**(需求書第十節):不寫虛構的限量/倒數/搶購;
  「兩人各自配鏡即享第二副 0 元」是錯的說法,須先完成第一副原價配鏡取得折價券。
  例外:2026-11-23 使用者指定把「原價配鏡指定全方案,贈 2,680 元配鏡折價券」全站改成
  **「原價方案配鏡，贈 $2,680 配鏡折價券」**(含活動規則區第一條、步驟 1、問答、預約彈窗),不要改回需求書原文。
- **中壢店、文化店、馬來西亞 SUBANG SS15 不參加這次活動**(使用者 2026-11-23):門市輪播、預約區選門市、問答門市清單、
  預約彈窗的選門市都不列。名單有兩份,改要一起改:`js/yearend.js` 的 `HIDE_STORE_ERPIDS`、`booking-v2.js` 的 `PRESETS.yearend.hideErpids`。
- 預約走 `booking-v2.js` 的 **`preset: "yearend"`**(與學生頁同一套活動模式,`PRESETS` 加一組就能開新活動):
  項目用「配鏡」,留言第一行加【2026 年終感謝祭】。來源只記在留言,`source` 照舊送 `web`(使用者決定)。
  `sessionStorage.lohas_booking_source` 設成 `yearend-2026`,`booking_complete` 會帶上。
- **人氣數字、顧客故事只放真實資料**:`js/yearend.js` 的 `CONFIG.reviewStats`(門市評價系統把在職顧問評價全部加總的快照,
  2026-11-21 = 52,715 則、5 星 52,182 則;要更新就重算並改日期)、`CONFIG.joined`(活動參加人數,等總部給,`null` 不顯示)、
  `CONFIG.stories`。**不要在前端每次載入都去加總評價** —— 那要打四十幾支 API,廣告流量一進來會把代理打爆。
- 「詢問活動」先開**芽芽小幫手預設問答**(`FAQ`),最後才導真人詢問(使用者:一上來就加 LINE 大多會滑掉)。
  **2026-11-26 起真人詢問是「到 FB 私訊詢問小編」**(`https://www.facebook.com/lohas.eyewear.tw/`,`CONFIG.fb`),不再導 LINE;
  按鈕 class 仍叫 `ye-*-line`、顏色 `--ye-line` 已改成 FB 藍。`yearend-yaya.html` 共用同一組 JS/CSS,要一起改。
  🚨 答案只照活動規範寫;「配鏡要多久」「度數限制」沒有正式資料,目前是保守答案,有正式說法改 `FAQ`。
- 好評浮窗只輪播**真實 5 星評價**(「X○○ 給 ○○店 ★★★★★」),**不寫時間、不編「誰剛配了」** —— 沒有那種資料。
- 情境 / 家人好友 / 口碑 / 門市四區是輪播(`initSlider`,原生 scroll-snap + 自動播放);情境卡先用插畫,有真人照換 `.ye-scene-art`。
- 「家人好友」區有兩人示意(使用者 2026-11-21 指定):「你」第一副 $2,680 → 折價券 → 「重要的人」$2,680 劃掉變 0 元,
  下方說明小字使用者要求刪除(2026-11-21);規則仍在主視覺下方小字與活動規則區。門市特色區「全台最大眼鏡店」「AI 數位驗光」使用者 2026-11-22 確認可用,不要再當成待確認。
  2026-11-22 使用者確認指定方案 **2,680 起**,左邊因此寫「$2,680 起」(第一副不一定剛好 2,680,不要拿掉「起」)。
- 人氣數字只留兩格(使用者 2026-11-22):評價數、5 星比例,捲進畫面會從 0 跳到真實數字(不做假的即時遞增)。🚨 使用者曾要「已參加活動人數隨機」——
  **不做**:活動未開跑前任何參加人數都是編的,屬不實廣告。只接受總部給的真實數字(`CONFIG.joined`)。
  口碑區用門市評價系統的真實評價(只取 5 星、姓名遮成「X○○」、同內容去重);門市照片用官網門市 API。
  ⚠ 門市清單的 `averageScore` 是空的,不能拿來篩評價。
- APP:iPhone `apps.apple.com/tw/app/id1442745225`;Android `play.google.com/store/apps/details?id=com.lohasglasses.app`
  (`CONFIG.appAndroid`,Android 手機會把 Google Play 排在前面)。
- 追蹤:按鈕都有 `data-ye-cta`,送 GA4 `yearend_cta`;頁面開啟送 `yearend_view`;廣告來源用網址 `utm_*`。

## 🚨 token 的正本是 `design/tokens.json`(2026-11-23 起,對外共用)

`css/lohas-tokens.css` 的 `:root` 變數區塊(`@tokens:start` ~ `@tokens:end` 之間)是**產生出來的**,不要手改。
要加或改 token:改 `design/tokens.json` → `node design/build.mjs` → 同時更新官網那支與 `design/v1/` 的各平台檔案。

- `design/v1/` 是**給商城 / App / 預約系統引用的固定版本**(說明頁 `https://www.lohasglasses.com/design/`)。
  **v1 只能新增 token**,改值或刪除會讓已經引用的平台畫面突然變掉 —— `build.mjs` 會擋下來,要改就出 v2。
- `design/v1/lohas-ui.js` / `.css` 是從 `js/`、`css/` 複製的;改了提示框要重跑 build,對外版本才會跟上。
- 對外約定寫在 `docs/串接現況.md` 第十節(雙方都會讀)。

## 設計 token 與 `LohasUI`(2026-11-23 起)

規範在 `docs/設計規範.md`,盤點數據在 `docs/UI盤點報告_20261123.md`(gitignore,只在本機)。
目前完成第 0～2 階段:`lohas-tokens.css` 補了字級/間距/動態/`--danger`/`--bg-cream`/`--z-dialog`;
後台 5 支 CSS 改用全域 token;**後台(`admin-portal*.js`)已經沒有原生 `alert/confirm/prompt`**。

- 後台新寫的提示一律用 `LohasUI`,不要再寫 `alert(` / `confirm(`。
- 🚨 `LohasUI.confirm` 回傳 Promise,**一定要 `await`**:少了它「取消」也會照樣執行,不會報錯。
  所在的函式要是 `async`;改既有的同步 handler 時,先確認 `e.preventDefault()` 之類的動作在第一個 `await` 之前。
- 成功訊息用 `LohasUI.toast(…, 'ok')`;失敗與要人看清楚的訊息用 `LohasUI.alert`。
- 2026-11-23 起**會員中心、加工中心(`cloth-lab`)、預約彈窗(`booking-v2`)也換掉了**。
  提示框樣式在獨立的 `css/lohas-ui.css`,由 `lohas-ui.js` 自動載入(跟著 JS 的 `?v=`),頁面只要載那支 JS。
  `booking-v2.js` 用 `ui()`:頁面沒載 `lohas-ui.js` 時退回原生視窗(`yearend-yaya.html` 就是這樣,刻意沒動)。
  還沒換的:`upload.js`、`upload-design.js`(被市集、眼鏡布等 6 頁共用)。

**第 3 階段 A(2026-11-23,畫面零差異)**:`admin-portal.html` 的 `style=""` 搬到 `css/admin-portal-ui.css`
(只剩 `display` 留在標籤上 —— JS 靠它切換顯示);後台 CSS 的字級/圓角改用同值 token。
- 新寫後台 HTML **不要再寫 `style=""`**,用 `admin-portal-ui.css` 的 `ad-*`(有名字的區塊)/ `adu-*`(單一屬性)。
- 會員中心同樣做完:`member-portal-ui.css`(`mp-*` / `mpu-*`),`member-portal.css` 的同值色碼/字級/圓角改用 token。
  GTM 的 iframe、裁切圖 `#cropImage` 與外框刻意沒搬。
  有意義的顏色也取了名(值不變):金色系 `--gold*`、`--c-line*`、`--err-line`、`--notify`、`--text-disabled`
  (全域),收藏愛心 `--mp-fav`(會員中心自己的)。
  會員中心的 `--lohas-line/text/sub/mute` 已接上全域 token(和後台一致,使用者 2026-11-23 同意,文字會略灰)。
  **其餘近似色刻意不歸併**:漸層 24 處是佔位圖配色;「即將付款」淡黃底、刪除 hover 淡粉紅是有意思的提示色,拉齊會失去意思。
- 後台也取了名:`admin-portal.css` 開頭的 `:root` 有 `--ad-*`(刪除紅、精選黃、會員彈窗、提示字…),
  共 72 處改用具名 token。⚠ 後台的 `--status-*` / `--lohas-tip` 定義在 `.ad` 上,**`.ad` 外面(掛在 body 的彈窗)讀不到**,
  所以只換了選擇器以 `.ad` 開頭的規則;`--ad-*` 因此刻意放 `:root`。
- 比對 hover 的可靠方法:把 `:hover` 規則複製成 `.__h` 插回同一支 CSS,給測試元素加 `__h` 再比計算值。
  讀規則文字比對不可靠(`var()` 寫的簡寫屬性拆開後是空值)。
- ⚠ 換成 token 的 CSS 只能給**有載 `lohas-tokens.css` 的頁面**用,否則 `var(--fs-*)` 沒有值、字級直接失效。
  目前 `admin-portal.css` / `member-portal.css` 都只有各自那一頁載入。
- 那支檔案的選擇器是 `.x.x.x`、而且**必須最後載入**:原本行內樣式比任何規則都優先,權重不夠就會被既有規則蓋掉。
- 驗證方法(要再做類似的搬移時照做):改前(`git show HEAD:`)與改後各做一份「去掉 script 的靜態頁」,
  同一個瀏覽器載入,逐一比對所有元素的 `getComputedStyle`;再另外查 `:hover/:focus` 規則 ——
  靜態比對抓不到狀態樣式(這次就抓到 `mdEditCreator` 點進去會變白底)。

## 對外文件

- `docs/串接現況.md` — 與商城共用的介面契約與現況,**公開**,雙方的工程與 AI 工具都會讀。
- `docs/給*.md`、`docs/回覆*.md`、`docs/廠商來文/` — 雙方往來信件,**已 gitignore**,
  不進 repo。裡面有雙方的檢討與內部推論,不該公開。

---

## 特約店家 LOGO → 我的刻圖設計（2026-09-30，App／芽芽工程方新增）

- 新 Edge Function **`partner-logo`**（`docs/edge-functions/partner-logo.ts`，verify_jwt OFF，**不需任何金鑰／Secret**）：
  特約負責人在樂活 App 芽芽「特約小幫手」做好店家 LOGO → 寵物服務給一張一次性票券 → 這支回頭去
  `https://lohas-pet.onrender.com/site/logo-ticket/<票券>` 拉（網址寫死）→ 存 `engraving-uploads/designs/<erpid>/partner-<單位>-<ms>.svg|.png`
  → `engraving_designs` 一列（description 帶 `[partner-unit:<nid>]`，同人同單位重做只更新圖）。GET 這支回 `code_version` 自檢。
- 🔒 **狀態是 `status='private'`、`is_show='私人'`，不是 approved**：所有公開挑選器都只撈 approved，所以別人看不到、
  也不佔名稱唯一索引。**新寫挑選器請繼續用 `.eq('status','approved')`，私人 LOGO 就不會漏出去。**
- 看得到的只有兩處：`member-portal.js`「我的刻圖設計」（標「私人」、不給編輯，編輯會送審變公開）、
  `design.js` 下單頁（`loadMyPrivate()` 只補【本人】的私人 LOGO 在最前面，讓他能拿去雕刻）。
- 雕刻格式：黑色、透明底；SVG 只含 `<path fill="#000000">`（寵物服務組的，函式用固定格式驗）、PNG 1024×1024。
- 副作用：插入時 `auto_upgrade_to_creator_on_insert` 會替這位負責人建一列 `creators`（既有觸發器，未改）。

### 芽芽教學（樂活 App 內，2026-10-04）
- `js/yaya-cloth-guide.js`（眼鏡布）、`js/yaya-case-guide.js`（眼鏡盒）、`js/yaya-custom-guide.js`（客製中心）：只在 `html.in-app` 出現，只框元素＋講話，不改頁面原本的 JS。
- **改到 case.html／cloth.html／custom.html 的元素 id 或 class 時**，請同步改這三支裡的 `sel`（找不到的站會自動跳過，不會壞，但那一步就不見了）。

## 鏡你所想・鏡片刻圖 → 加工中心（2026-12-09，App／glasses 工程方新增）

- 鏡你所想線上訂製（glasses 系統）最後一步可選「鏡片刻圖」；付款＋處方通過＋加工站工單建好後，glasses 呼叫
  edge function **`lg-engrave`**（verify_jwt=false，header `x-lg-key`＝glasses Render `LG_LAB_KEY`；這邊只存 sha256 在
  `ext_feed_keys` name=glasses_engrave）寫一列 `cloth_designs`：`product='lens'`、`submission_id`＝glasses 訂單 id（重送不重複）、
  `preview_url`＝位置圖、`svg_url`＝雕刻檔（只收 glasses／官網 Storage 網址）、`placement.basis='lens_front'`（vx/vy/w/h mm、rot 順時針）。
- `cloth_designs_product_check` 已加 `lens`（`docs/lens-engrave.sql`）。原始碼 `docs/edge-functions/lg-engrave.ts`。
- `cloth-lab.js`：`PRODUCT.lens='眼鏡鏡片'`、刻圖寬度預設＝placement.w、位置文字、EZCAD 模擬板＝鏡片大小、DXF 檔名 `lens-…`；
  `cloth-lab.html` 多「鏡片刻圖」篩選。⚠ `cloth-admin` 的 product 白名單加 `lens`：**repo 已改（2026-12-18）、線上待部署**（線上 v14 內含通行碼，要照「先按 Download」流程，只改白名單那一行與 code_version）。
  部署前由 `cloth-lab.js` 頂著：伺服器回來的清單混著別的品項時，自動往後翻頁（最多 10 頁×200 筆）把鏡片刻圖找齊，總數用實際筆數；函式補上後那段不會跑。
- 師傅要等廠商把做好的眼鏡寄回加工中心才刻（note 有寫）。
