-- =============================================================
-- 自己上傳作品的人補建 creator_info(2026-12-10)
-- -------------------------------------------------------------
-- 10/19 起簽完名直接上架,但沒有人替上傳者建 creator_info,
-- 會員中心因此把他們的「我的刻圖設計」整區藏起來 —— 作品在市集上,
-- 本人卻看不到也管不了。2026-12-10 查到 39 人。
--
-- 之後新上架的人由 design 函式自動建立(ensureCreator / auto_creator),
-- 這一支只補「已經存在」的那些人。
--
-- ⚠ 只補 type='member'(自己上傳)。門市代上傳(type='store')
--   與舊站作品(type='legacy')刻意不補,營運尚未決定。
-- ⚠ 已經有 creator_info 的人(不論狀態,含停用、待審)一律不動。
-- 在 Supabase Dashboard → SQL Editor 執行。重複執行不會多建。
-- =============================================================

-- ① 先看會補幾位(2026-12-10 預期 39)
select count(distinct d.creator_id) as 會補幾位
from engraving_designs d
where d.type = 'member'
  and coalesce(d.creator_id, '') <> ''
  and not exists (select 1 from creator_info c where c.member_id = d.creator_id);

-- ② 補建。顯示名稱取他最新一件作品上的作者名(那是最近一次登入時的姓名)
insert into creator_info (member_id, display_name, status)
select distinct on (d.creator_id)
       d.creator_id,
       coalesce(nullif(d.designer_name, ''), '創作者'),
       'active'
from engraving_designs d
where d.type = 'member'
  and coalesce(d.creator_id, '') <> ''
  and not exists (select 1 from creator_info c where c.member_id = d.creator_id)
order by d.creator_id, d.created_at desc;

-- ③ 再跑一次 ①,應該是 0
