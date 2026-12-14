-- Sicherheitsprüfung 14.12.2026 (Supabase Security Advisor und Durchsicht der Rechte).
-- Wiederholbar: alle Anweisungen lassen sich mehrfach ausführen.

-- 1. Fester search_path: sonst hängt vom Aufrufer ab, welche Objekte die Funktion findet.
--    Die Funktionen nennen auth.* ausgeschrieben, ein leerer Pfad genügt.
alter function public.cms_is_admin() set search_path = '';
alter function public.cms_social_posts_touch() set search_path = '';

-- 2. Trigger-Funktionen sind nicht über /rest/v1/rpc/ aufrufbar.
--    Trigger laufen weiter: beim Auslösen prüft Postgres das EXECUTE-Recht nicht.
--    cms_is_admin() bleibt ausführbar, die RLS-Regeln rufen sie mit den Rechten des Angemeldeten auf.
revoke execute on function public.cms_presence_owner() from public, anon, authenticated;
revoke execute on function public.contact_messages_handled() from public, anon, authenticated;
revoke execute on function public.cms_social_posts_touch() from public, anon, authenticated;

-- 3. Bucket „media“ ist öffentlich: nur Pixelbilder (kein HTML, kein SVG mit Skript), höchstens 25 MB.
update storage.buckets
   set file_size_limit = 26214400,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']
 where id = 'media';

-- 4. Auflisten des Buckets nur für Admins. Die öffentlichen Adressen (/object/public/media/…) gehen
--    ohne Regel weiter; bisher konnte aber jeder alle Dateinamen abrufen, auch unveröffentlichte.
drop policy if exists media_public_read on storage.objects;
drop policy if exists media_admin_read on storage.objects;
create policy media_admin_read on storage.objects
  for select to authenticated
  using (bucket_id = 'media' and public.cms_is_admin());
