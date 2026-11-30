-- One-time setup for the prompted-party-test Supabase project, run after
-- `supabase db push`. The image-URL checks in the migrations hard-code the
-- production project's bucket URL (see BUGS.md BUG-019), so point them at the
-- test project's bucket instead. Never run this against production.
ALTER TABLE submissions DROP CONSTRAINT submissions_image_url_in_bucket;
ALTER TABLE submissions ADD CONSTRAINT submissions_image_url_in_bucket
  CHECK (image_url LIKE 'https://mwgwzkswfyskwaazatmd.supabase.co/storage/v1/object/public/game-images/%') NOT VALID;
ALTER TABLE duel_submissions DROP CONSTRAINT duel_submissions_image_url_in_bucket;
ALTER TABLE duel_submissions ADD CONSTRAINT duel_submissions_image_url_in_bucket
  CHECK (image_url IS NULL OR image_url LIKE 'https://mwgwzkswfyskwaazatmd.supabase.co/storage/v1/object/public/game-images/%') NOT VALID;
ALTER TABLE players DROP CONSTRAINT players_avatar_url_in_bucket;
ALTER TABLE players ADD CONSTRAINT players_avatar_url_in_bucket
  CHECK (avatar_url IS NULL OR avatar_url LIKE 'https://mwgwzkswfyskwaazatmd.supabase.co/storage/v1/object/public/game-images/%') NOT VALID;
