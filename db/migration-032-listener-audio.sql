-- migration-032 · 听众来稿音频
-- 可重复执行。只把 SQL 放进仓库，不要在生产库替用户跑。
-- 用户操作见本文件末尾注释，以及 PR 说明。
--
-- 不改 017 / 027 / 028 / 029 / 030 / 031。
-- 官方五首仍是浏览器合成，不进这张表。
-- 来稿复用 submissions（type = 音乐）和 storage.works 桶。

ALTER TABLE public.submissions
    ADD COLUMN IF NOT EXISTS audio_url TEXT,
    ADD COLUMN IF NOT EXISTS audio_path TEXT,
    ADD COLUMN IF NOT EXISTS audio_mime TEXT,
    ADD COLUMN IF NOT EXISTS duration_sec INTEGER,
    ADD COLUMN IF NOT EXISTS rights_declared BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.submissions
    DROP CONSTRAINT IF EXISTS submissions_duration_sec_range;
ALTER TABLE public.submissions
    ADD CONSTRAINT submissions_duration_sec_range
    CHECK (duration_sec IS NULL OR (duration_sec >= 0 AND duration_sec <= 7200));

ALTER TABLE public.submissions
    DROP CONSTRAINT IF EXISTS submissions_audio_rights;
ALTER TABLE public.submissions
    ADD CONSTRAINT submissions_audio_rights
    CHECK (
        audio_url IS NULL
        OR (
            rights_declared = TRUE
            AND type = '音乐'
            AND audio_mime IS NOT NULL
            AND audio_path IS NOT NULL
            AND audio_url LIKE 'https://lmlyfyjffaaddysiliht.supabase.co/storage/v1/object/public/works/audio/%'
        )
    );

CREATE INDEX IF NOT EXISTS idx_submissions_audio_visible
    ON public.submissions (created_at DESC)
    WHERE type = '音乐' AND audio_url IS NOT NULL AND is_hidden = FALSE;

-- 来稿音频：必须是已登录、非匿名、作者本人，并且勾过权利声明。
-- 没有 audio_url 的普通投稿（含访客来信）不受这条限制。
DROP POLICY IF EXISTS submissions_audio_author_only ON public.submissions;
CREATE POLICY submissions_audio_author_only
    ON public.submissions
    AS RESTRICTIVE
    FOR INSERT
    TO anon, authenticated
    WITH CHECK (
        audio_url IS NULL
        OR (
            (SELECT auth.uid()) IS NOT NULL
            AND author_id = (SELECT auth.uid())
            AND coalesce((SELECT auth.jwt() ->> 'is_anonymous'), 'false') <> 'true'
            AND rights_declared IS TRUE
            AND type = '音乐'
            AND audio_path LIKE ('audio/' || (SELECT auth.uid())::text || '/%')
        )
    );

-- 桶仍公开读，和现有图片一致。不假装能加密。
-- 图片继续走 submissions/，访客来信不受影响。
-- 音频只能写到 audio/<自己的 uid>/，匿名会话不行。
DROP POLICY IF EXISTS "works_auth_upload" ON storage.objects;
CREATE POLICY "works_auth_upload"
    ON storage.objects
    FOR INSERT
    TO authenticated
    WITH CHECK (
        bucket_id = 'works'
        AND (
            name LIKE 'submissions/%'
            OR (
                name LIKE ('audio/' || (SELECT auth.uid())::text || '/%')
                AND coalesce((SELECT auth.jwt() ->> 'is_anonymous'), 'false') <> 'true'
            )
        )
    );

-- 有这些列时才收紧类型和大小，避免老项目缺列时报错。
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'file_size_limit'
    ) THEN
        UPDATE storage.buckets
        SET file_size_limit = GREATEST(coalesce(file_size_limit, 0), 15728640)
        WHERE id = 'works';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'allowed_mime_types'
    ) THEN
        UPDATE storage.buckets
        SET allowed_mime_types = ARRAY[
            'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/svg+xml',
            'text/plain', 'text/markdown', 'application/json', 'text/csv',
            'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/wave', 'audio/x-wav'
        ]
        WHERE id = 'works';
    END IF;
END $$;

-- 用户需要在 Supabase SQL Editor 执行本文件一次。
-- 执行后：登录用户才能往 works/audio/<uid>/ 上传，来稿行必须 rights_declared = true。
-- 下架仍走已有的 delete_submission_with_token / moderate_submission，不要重跑 017。
