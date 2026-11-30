-- BUG-010: two people joining a room with the same name at the same moment
-- both got a player row (the app checks, then inserts). Enforce one player
-- per name (case-insensitive) per room.
--
-- Production already holds duplicates from before this fix, which a plain
-- unique index would reject, so the index only covers players created from
-- now on. Older rows (all in finished/abandoned rooms) are left untouched.
CREATE UNIQUE INDEX IF NOT EXISTS players_room_id_lower_name_key
  ON public.players (room_id, lower(name))
  WHERE created_at >= '2026-11-30 21:00:00+00';
