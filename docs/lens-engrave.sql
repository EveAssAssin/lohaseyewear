-- 鏡你所想・鏡片刻圖進加工中心（2026-12-09，已用 Supabase MCP 套用 migration lens_engrave_lab）
alter table public.cloth_designs drop constraint if exists cloth_designs_product_check;
alter table public.cloth_designs add constraint cloth_designs_product_check check (product = any (array['cloth','case','lens']));
-- 外部系統送件金鑰：只存 sha256；RLS 開、沒有 policy（只有 service role 的 edge function 讀得到）
create table if not exists public.ext_feed_keys (name text primary key, key_sha256 text not null, created_at timestamptz not null default now());
alter table public.ext_feed_keys enable row level security;
revoke all on public.ext_feed_keys from anon, authenticated;
-- insert into public.ext_feed_keys(name, key_sha256) values ('glasses_engrave', '<sha256 of LG_LAB_KEY>');
