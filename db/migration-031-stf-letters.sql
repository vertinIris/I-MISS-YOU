-- migration-031: 私人信笺 + 公共频段慢速
-- 不改 017 / 027 / 028。可重复执行。
-- 信笺只在登录用户之间：寄信人看自己寄出的，收信人用显示名对上自己的 profiles.nickname。
-- 没有好友图、已读回执或人数计数。

CREATE TABLE IF NOT EXISTS public.stf_letters (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    sender_id        uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    sender_name      text NOT NULL CHECK (length(sender_name) BETWEEN 1 AND 60),
    recipient_name   text NOT NULL CHECK (length(recipient_name) BETWEEN 1 AND 60),
    body             text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
    created_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.stf_letters ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stf_letters_select ON public.stf_letters;
CREATE POLICY stf_letters_select
    ON public.stf_letters
    FOR SELECT
    TO authenticated
    USING (
        sender_id = auth.uid()
        OR recipient_name = (
            SELECT nickname FROM public.profiles WHERE id = auth.uid()
        )
    );

DROP POLICY IF EXISTS stf_letters_insert ON public.stf_letters;
CREATE POLICY stf_letters_insert
    ON public.stf_letters
    FOR INSERT
    TO authenticated
    WITH CHECK (sender_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.stf_channel_policy (
    id        integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    slow_ms   integer NOT NULL DEFAULT 2000 CHECK (slow_ms BETWEEN 1000 AND 60000)
);

INSERT INTO public.stf_channel_policy (id, slow_ms)
VALUES (1, 2000)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.stf_channel_policy ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stf_channel_policy_read ON public.stf_channel_policy;
CREATE POLICY stf_channel_policy_read
    ON public.stf_channel_policy
    FOR SELECT
    TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS stf_channel_policy_admin ON public.stf_channel_policy;
CREATE POLICY stf_channel_policy_admin
    ON public.stf_channel_policy
    FOR UPDATE
    TO authenticated
    USING (public.is_forum_admin())
    WITH CHECK (public.is_forum_admin());
