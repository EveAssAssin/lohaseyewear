/* =============================================================
   ps-banner —— 發文工作室把「官網」那一格送上首頁主打輪播(2026-12-01)
   -------------------------------------------------------------
   呼叫方只有一個:發文工作室後端(sales-analysis-backend 的 ps-publish.ts),
   在排定的發布時間到了之後,跟 FB / IG 同一個佇列送過來。

   只做一件事:在 banners 新增一張 position = 'home_main' 的 Banner
   (輪播排第一張、立即顯示、可選結束時間)。
   ⚠ 使用者 2026-12-01 決定【只接首頁主打輪播】—— 其他四個單張位置
     不開放,所以 position 寫死在這裡,不從 body 讀。

   圖片:發文工作室先轉好 JPEG(桌機 1920×1080、手機 800×1000),
   這支把它【複製】到官網自己的 gallery-uploads/banners/,
   不直接引用對方的網址 —— 對方刪圖或搬家時官網首頁才不會破圖。
   來源網址只收 *.supabase.co 的 post-studio 公開路徑,不是任意網址。

   重送不會變兩張:呼叫方每次送都帶同一個 ref(發布時產生一次、存在
   ps_posts.publish_state.web.ref),檔名含 ref,寫入前先查有沒有
   已經存在的同名圖。逾時重試、服務重啟後補送都靠這一條。

   金鑰:Header x-ps-key。讀 Secret PS_BANNER_KEY,沒有才用 FALLBACK_PS_BANNER_KEY。
   repo 裡永遠是空字串(公開 repo);部署時把值填在線上那一份。
   空字串 = 本支停用(不是後門)。發文工作室那邊的同一把放 Render 環境變數 SITE_BANNER_KEY。

   GET 回 code_version(自檢用,不需金鑰)。
   ============================================================= */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

/* === ⚠ 金鑰填在這裡(只填在 Dashboard 線上那一份,repo 保持空字串) === */
const FALLBACK_PS_BANNER_KEY = '';

const PS_KEY = Deno.env.get('PS_BANNER_KEY') || FALLBACK_PS_BANNER_KEY;
const CODE_VERSION = '2026-12-01 · 首頁主打輪播(home_main)新增一張,圖複製到 gallery-uploads/banners/';

const POSITION = 'home_main';
const BUCKET = 'gallery-uploads';
const MAX_BYTES = 8 * 1024 * 1024;
/* 只收發文工作室的公開圖檔路徑 —— 這支用 service_role 去抓網址,不能變成任意抓取 */
const SRC_RE = /^https:\/\/[a-z0-9]{10,40}\.supabase\.co\/storage\/v1\/object\/public\/post-studio\/[\w\-./]+\.(jpe?g|png|webp)$/i;

const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-ps-key',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};
function reply(body: Record<string, unknown>, http = 200) {
  return new Response(JSON.stringify(body), { status: http, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });
}
function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const clip = (v: unknown, n: number) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, n) : null;
};

/* 連結只收本站 https 或站內路徑。用 new URL() 判斷,不要用字串比對
   (`/\evil.com` 會被瀏覽器正規化成 `//evil.com`,2026-08-25 踩過)。 */
function safeLink(v: unknown): string | null | 'bad' {
  const s = String(v ?? '').trim();
  if (!s) return null;
  try {
    const u = new URL(s, 'https://www.lohasglasses.com');
    if (u.protocol !== 'https:') return 'bad';
    return s.startsWith('/') ? u.pathname + u.search + u.hash : u.href;
  } catch { return 'bad'; }
}

async function copyImage(src: string, path: string): Promise<string> {
  if (!SRC_RE.test(src)) throw new Error('圖片來源不是發文工作室的圖檔');
  const r = await fetch(src, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`讀不到圖(${r.status})`);
  const type = (r.headers.get('content-type') || '').split(';')[0].trim();
  if (!/^image\/(jpeg|png|webp)$/.test(type)) throw new Error(`圖片格式不對(${type || '未知'})`);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('圖片超過 8MB');
  const { error } = await db.storage.from(BUCKET).upload(path, buf, { contentType: type, cacheControl: '3600', upsert: true });
  if (error) throw new Error(`圖片存檔失敗:${error.message}`);
  return db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method === 'GET') return reply({ ok: true, code_version: CODE_VERSION, ready: !!PS_KEY });
  if (req.method !== 'POST') return reply({ error: '只接受 POST' }, 405);

  if (!PS_KEY) {
    console.error('[ps-banner] 金鑰未設定(PS_BANNER_KEY 或 FALLBACK_PS_BANNER_KEY),本支停用');
    return reply({ error: '介面尚未啟用' }, 403);
  }
  if (!sameSecret(req.headers.get('x-ps-key') || '', PS_KEY)) {
    console.warn('[ps-banner] 金鑰不符');
    return reply({ error: 'forbidden' }, 403);
  }

  let b: Record<string, any> = {};
  try { b = await req.json(); } catch { return reply({ error: 'body 不是 JSON' }, 400); }

  const postId = Number(b.ps_post_id);
  const ref = String(b.ref || '');
  if (!Number.isInteger(postId) || postId <= 0) return reply({ error: 'ps_post_id 不對' }, 400);
  if (!/^[a-z0-9]{8,32}$/.test(ref)) return reply({ error: 'ref 不對' }, 400);
  if (!b.image_url) return reply({ error: '沒有桌機版圖' }, 400);

  const link = safeLink(b.link_url);
  if (link === 'bad') return reply({ error: '連結只能是 https 網址或站內路徑(/ 開頭)' }, 400);

  let endAt: string | null = null;
  if (b.end_at) {
    const t = Date.parse(String(b.end_at));
    if (!Number.isFinite(t)) return reply({ error: '結束時間格式不對' }, 400);
    if (t <= Date.now()) return reply({ error: '結束時間已經過了' }, 400);
    endAt = new Date(t).toISOString();
  }

  const base = `banners/${POSITION}-ps${postId}-${ref}`;

  /* 重送:同一個 ref 已經寫過就直接回那一張,不再新增 */
  const { data: had, error: qErr } = await db.from('banners')
    .select('id, image_url, image_url_mobile')
    .eq('position', POSITION).like('image_url', `%/${base}.%`).limit(1);
  if (qErr) return reply({ error: `查詢失敗:${qErr.message}` }, 500);
  if (had && had.length) {
    console.log(`[ps-banner] 已存在,不重複新增 post=${postId} ref=${ref} id=${had[0].id}`);
    return reply({ ok: true, existed: true, ...had[0] });
  }

  let imageUrl: string, imageUrlMobile: string | null = null;
  try {
    const ext = (u: string) => (/\.png$/i.test(u) ? 'png' : /\.webp$/i.test(u) ? 'webp' : 'jpg');
    imageUrl = await copyImage(String(b.image_url), `${base}.${ext(String(b.image_url))}`);
    if (b.image_url_mobile) imageUrlMobile = await copyImage(String(b.image_url_mobile), `${base}-m.${ext(String(b.image_url_mobile))}`);
  } catch (e) {
    return reply({ error: String((e as Error)?.message || e) }, 400);
  }

  /* 輪播排第一張:比目前最前面那張再小 1 */
  const { data: first } = await db.from('banners').select('sort_order')
    .eq('position', POSITION).order('sort_order', { ascending: true }).limit(1);
  const sortOrder = first && first.length ? Number(first[0].sort_order || 0) - 1 : 0;

  const row = {
    position: POSITION,
    image_url: imageUrl,
    image_url_mobile: imageUrlMobile,
    title: clip(b.title, 120),
    subtitle: clip(b.subtitle, 300),
    cta_text: clip(b.cta_text, 30),
    link_url: link,
    is_active: true,
    sort_order: sortOrder,
    start_at: null,
    end_at: endAt,
  };
  const { data: ins, error: iErr } = await db.from('banners').insert(row).select('id, image_url, image_url_mobile').single();
  if (iErr) return reply({ error: `寫入失敗:${iErr.message}` }, 500);

  console.log(`[ps-banner] 新增 home_main id=${ins.id} post=${postId} ref=${ref} end_at=${endAt || '不結束'}`);
  return reply({ ok: true, existed: false, ...ins });
});
