/**
 * lg-engrave：鏡你所想（glasses 系統）的鏡片刻圖送進加工中心（2026-12-09 Louis）
 *
 *   POST  header x-lg-key（glasses Render env LG_LAB_KEY；這裡只存 sha256 在 ext_feed_keys name=glasses_engrave）
 *   { action:'push', submission_id(uuid＝glasses 訂單 id), order_no, erpid?, member_name?, source:'market'|'draw',
 *     design_id?, design_name, svg_url, preview_url, placement{basis:'lens_front',lens,vx,vy,w,h,rot(順時針),lens_w,lens_h},
 *     store_erpid, store_name? }  → { ok, id, already }
 *   { action:'status', submission_id } → { ok, id, status, lab_started_at, done_at }
 *
 * 寫 cloth_designs product='lens'（CHECK 已含 lens、store_erpid 必填）；submission_id 唯一＝重送不會變兩件。
 * 網址只收 https 且網域在白名單（glasses 與官網自己的 Storage）——加工中心會直接 fetch svg_url 轉 DXF。
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';

const URL_OK = [/^https:\/\/jszjblbhjtdjafhzdjem\.supabase\.co\/storage\/v1\/object\/public\//, /^https:\/\/hqdmyxxrskvllkcedybl\.supabase\.co\/storage\/v1\/object\/public\//];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });

async function sha256(s: string) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, '0')).join('');
}
const num = (v: unknown, lo: number, hi: number) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x * 100) / 100)) : null; };
const str = (v: unknown, n: number) => (v == null ? null : String(v).slice(0, n));

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const key = req.headers.get('x-lg-key') || '';
  if (key.length < 32) return json({ error: 'bad_key' }, 403);
  const { data: k, error: ke } = await sb.from('ext_feed_keys').select('key_sha256').eq('name', 'glasses_engrave').maybeSingle();
  if (ke) return json({ error: 'key_lookup_failed' }, 500);
  if (!k || k.key_sha256 !== await sha256(key)) return json({ error: 'bad_key' }, 403);

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ error: 'bad_json' }, 400); }
  const sid = String(b.submission_id || '');
  if (!UUID.test(sid)) return json({ error: 'bad_submission_id' }, 400);

  if (b.action === 'status') {
    const { data, error } = await sb.from('cloth_designs').select('id,status,lab_started_at,done_at').eq('submission_id', sid).maybeSingle();
    if (error) return json({ error: 'fetch_failed' }, 500);
    return json({ ok: true, found: !!data, ...(data || {}) });
  }
  if (b.action !== 'push') return json({ error: 'bad_action' }, 400);

  const svg = String(b.svg_url || ''), prev = String(b.preview_url || '');
  if (!URL_OK.some((r) => r.test(svg)) || !URL_OK.some((r) => r.test(prev))) return json({ error: 'url_not_allowed' }, 400);
  const store = str(b.store_erpid, 20);
  if (!store) return json({ error: 'store_required' }, 400);
  const p = (b.placement || {}) as Record<string, unknown>;
  const placement = { basis: 'lens_front', lens: p.lens === 'L' ? 'L' : 'R', vx: num(p.vx, -40, 40), vy: num(p.vy, -40, 40), w: num(p.w, 1, 60), h: num(p.h, 1, 60), rot: num(p.rot, -180, 180), lens_w: num(p.lens_w, 10, 90), lens_h: num(p.lens_h, 10, 80) };
  if (placement.w == null) return json({ error: 'bad_placement' }, 400);
  const did = UUID.test(String(b.design_id || '')) ? String(b.design_id) : null;

  const { data: ex } = await sb.from('cloth_designs').select('id').eq('submission_id', sid).maybeSingle();
  if (ex) return json({ ok: true, id: ex.id, already: true });
  const { data, error } = await sb.from('cloth_designs').insert({
    product: 'lens', status: 'new', submission_id: sid, order_no: str(b.order_no, 40),
    erpid: str(b.erpid, 20), member_name: str(b.member_name, 40),
    source: b.source === 'market' ? 'market' : 'draw', design_id: did, design_name: str(b.design_name, 80) || '鏡片刻圖',
    svg_url: svg, preview_url: prev, placement, store_erpid: store, store_name: str(b.store_name, 40),
    note: str(b.note, 200), wall_hidden: true, allow_reuse: false,
  }).select('id').single();
  if (error) {
    if (String(error.code) === '23505') { const { data: d2 } = await sb.from('cloth_designs').select('id').eq('submission_id', sid).maybeSingle(); return json({ ok: true, id: d2 && d2.id, already: true }); }
    console.error('[lg-engrave] insert', error.message);
    return json({ error: 'insert_failed', message: error.message }, 500);
  }
  return json({ ok: true, id: data.id });
});
