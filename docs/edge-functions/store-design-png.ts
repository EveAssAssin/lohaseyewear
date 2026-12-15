// ============================================================
// Edge Function: store-design-png
// 用途:替「只有 SVG、沒有 PNG」的刻圖補一張透明底 PNG。
//
// 為什麼需要:門市導覽器(左手)用 store-design-upload 上傳時只送 SVG,
//   image_url_png 一直是空的,`engrave` / `store-design-list` 回給左手的
//   images.png 就是空字串。
//
// 規則:
//   - 只填空的 image_url_png,已經有值的一律不碰;SVG、狀態、上下架都不動。
//   - PNG 的畫面範圍與 SVG 的 viewBox 完全相同(不裁邊)——
//     眼鏡布／眼鏡盒用 PNG 預覽、用 SVG 製作,範圍不同大小就會對不起來。
//   - 只讀我方 Storage 的檔案,不會去抓外部網址。
//
// 誰在叫:pg_cron `store-design-png`,每 5 分鐘,而且【有缺的才叫】。
// 部署:Verify JWT = OFF。不收任何參數、不回任何作品內容,
//   外人打它最多只是讓它提早補圖,所以不設金鑰。
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { initWasm, Resvg } from 'https://esm.sh/@resvg/resvg-wasm@2.6.2';

const LONG_SIDE = 1500;      // PNG 長邊像素
const PER_CALL  = 8;         // 一次最多補幾張(Edge Function 有 CPU 時間上限)
const MARK = '/storage/v1/object/public/';

let ready: Promise<void> | null = null;
function loadWasm() {
  if (!ready) {
    ready = initWasm(fetch('https://unpkg.com/@resvg/resvg-wasm@2.6.2/index_bg.wasm'))
      .catch((e: unknown) => { ready = null; throw e; });
  }
  return ready;
}

export function toPng(svg: string): Uint8Array {
  const vb = /viewBox="([^"]+)"/.exec(svg);
  const v = vb ? vb[1].trim().split(/[\s,]+/).map(Number) : [];
  const wide = !(v.length === 4 && v[3] > v[2]);
  const r = new Resvg(svg, { fitTo: { mode: wide ? 'width' : 'height', value: LONG_SIDE } });
  const img = r.render();
  // 全透明 = 轉換失敗,不可以拿空白圖去填
  const px = img.pixels;
  let ink = false;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 0) { ink = true; break; }
  if (!ink) { img.free(); r.free(); throw new Error('轉出來是空白圖'); }
  const png = img.asPng();
  img.free(); r.free();
  return png;
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json(405, { error: 'use POST' });

  const base = Deno.env.get('SUPABASE_URL') ?? '';
  const sb = createClient(base, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');

  const { data: rows, error } = await sb
    .from('engraving_designs')
    .select('id, icons_id, image_url_svg')
    .in('status', ['approved', 'pending'])
    .or('image_url_png.is.null,image_url_png.eq.')
    .like('image_url_svg', base + MARK + '%.svg')
    .order('icons_id', { ascending: false })
    .limit(40);
  if (error) {
    console.error('[store-design-png] 查詢失敗:', error.message);
    return json(500, { error: 'db' });
  }
  if (!rows || !rows.length) return json(200, { done: 0, failed: 0 });

  await loadWasm();

  let done = 0, failed = 0;
  for (const row of rows) {
    if (done >= PER_CALL) break;
    try {
      const rest = decodeURIComponent(row.image_url_svg.slice((base + MARK).length));
      const cut = rest.indexOf('/');
      const bucket = rest.slice(0, cut);
      const path = rest.slice(cut + 1).replace(/\.svg$/, '.png');

      const res = await fetch(row.image_url_svg);
      if (!res.ok) throw new Error('讀 SVG 失敗 HTTP ' + res.status);
      const png = toPng(await res.text());

      const up = await sb.storage.from(bucket)
        .upload(path, png, { contentType: 'image/png', cacheControl: '3600', upsert: true });
      if (up.error) throw new Error('上傳失敗:' + up.error.message);

      const url = sb.storage.from(bucket).getPublicUrl(path).data.publicUrl;
      const w = await sb.from('engraving_designs')
        .update({ image_url_png: url })
        .eq('id', row.id)
        .or('image_url_png.is.null,image_url_png.eq.');
      if (w.error) throw new Error('寫回失敗:' + w.error.message);
      done++;
    } catch (e) {
      failed++;
      console.error('[store-design-png] #' + row.icons_id, (e as Error).message);
    }
  }
  console.log('[store-design-png] 補好', done, '失敗', failed);
  return json(200, { done, failed });
});

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}
