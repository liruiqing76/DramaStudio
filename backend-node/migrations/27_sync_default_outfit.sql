-- 27_sync_default_outfit.sql
-- 修复历史衣橱数据：已有默认造型但 characters.default_outfit_id 为空。
UPDATE characters
SET default_outfit_id = (
  SELECT o.id
  FROM character_outfits o
  WHERE o.character_id = characters.id
    AND o.is_default = 1
  ORDER BY o.id ASC
  LIMIT 1
)
WHERE default_outfit_id IS NULL
  AND EXISTS (
    SELECT 1
    FROM character_outfits o
    WHERE o.character_id = characters.id
      AND o.is_default = 1
  );
