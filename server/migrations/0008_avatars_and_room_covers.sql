-- 0008_avatars_and_room_covers.sql
-- 为个人头像裁剪上传与房间自定义封面图提供幂等扩展列

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS avatar_data_url TEXT NOT NULL DEFAULT '';

ALTER TABLE room_settings
    ADD COLUMN IF NOT EXISTS cover_image_url TEXT NOT NULL DEFAULT '';

ALTER TABLE folders
    ADD COLUMN IF NOT EXISTS cover_image_url TEXT NOT NULL DEFAULT '';
