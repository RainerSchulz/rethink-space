/**
 * Bilder aus der CMS-Medienbibliothek (Supabase-Bucket „media“) in die Website holen.
 *
 * Das CMS speichert hochgeladene Bilder als Bucket-Pfad („uploads/…jpg“). Die
 * Website kennt aber nur eigene Dateien unter /Bilder/. Bisher blieb ein
 * getauschtes Bild deshalb einfach weg (setImages übersprang alles außerhalb
 * von /Bilder/). Jetzt wird es beim Übernehmen nach public/Bilder/cms/ geladen
 * und von dort eingebunden — content.yml committet es mit (git add -A).
 */

/** Eigener Website-Pfad: ohne Zeichen, mit denen man aus dem Attribut ausbrechen könnte, und ohne „..“. */
const OWN = /^\/Bilder\/(?!.*\.\.)[^"'<>\\?#\s][^"'<>\\?#]*$/;
export const isOwnImage = (src) => OWN.test(String(src ?? ''));

/**
 * Nur echte Pixelbilder kommen auf die Website. Eine .html- oder .svg-Datei unter /Bilder/cms/ liefe als eigene
 * Seite auf rethink.space und könnte dort Skripte ausführen, neben der Anmeldung des CMS unter /cms/.
 */
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|avif)$/;
export const MAX_BYTES = 25 * 1024 * 1024;

/** Erkennt das Bildformat am Anfang der Datei — die Endung allein sagt nichts über den Inhalt. */
export function isRasterImage(data) {
  const ascii = (from, to) => String.fromCharCode(...data.subarray(from, to));
  return (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) // JPEG
    || (data[0] === 0x89 && ascii(1, 4) === 'PNG')
    || (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP')
    || /^GIF8[79]a$/.test(ascii(0, 6))
    || /^ftyp(avif|avis|mif1)$/.test(ascii(4, 12));
}

/** Dateiname im Website-Ordner: nur harmlose Zeichen, Endung bleibt. */
export function localName(src) {
  const base = String(src).split(/[?#]/)[0].split('/').pop() || 'bild';
  const clean = base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return clean || 'bild';
}

/** Öffentliche Adresse eines Bucket-Pfads; fremde Server → null (der Lauf lädt nur aus dem eigenen Bucket). */
export function publicUrl(src, supabaseUrl) {
  if (!supabaseUrl) return null;
  const base = `${supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/public/media/`;
  const url = /^[a-z][a-z0-9+.-]*:/i.test(src) ? String(src) : base + String(src).replace(/^\/+/, '');
  // Aufgelöst vergleichen: „..“ im Pfad führte sonst aus dem Bucket heraus
  return URL.canParse(url) && new URL(url).href.startsWith(new URL(base).href) ? url : null;
}

/**
 * Bildpfad aus dem CMS in einen Website-Pfad verwandeln, bei Bedarf herunterladen.
 * @param {string} src
 * @param {{ supabaseUrl?: string, dir: string, dry?: boolean,
 *   exists: (file:string)=>boolean, write: (file:string, data:Uint8Array)=>void,
 *   fetchImpl?: typeof fetch }} o   dir = Pfad zu public/Bilder/cms
 * @returns {Promise<{ src: string|null, downloaded: boolean, note?: string }>}
 */
export async function resolveImage(src, { supabaseUrl, dir, dry = false, exists, write, fetchImpl = fetch }) {
  if (!src) return { src: null, downloaded: false, note: 'kein Bild angegeben' };
  if (isOwnImage(src)) return { src, downloaded: false };
  if (String(src).startsWith('/Bilder/')) return { src: null, downloaded: false, note: `${src}: ungültiger Bildpfad` };
  if (!supabaseUrl) return { src: null, downloaded: false, note: `${src}: SUPABASE_URL fehlt, Bild nicht geladen` };
  const url = publicUrl(src, supabaseUrl);
  if (!url) return { src: null, downloaded: false, note: `${src}: liegt nicht in der CMS-Medienbibliothek, Bild nicht geladen` };
  const name = localName(src);
  if (!IMAGE_EXT.test(name)) return { src: null, downloaded: false, note: `${src}: kein erlaubtes Bildformat (jpg, png, webp, gif, avif)` };
  const file = `${dir}/${name}`;
  const target = `/Bilder/cms/${name}`;
  if (exists(file)) return { src: target, downloaded: false };
  if (dry) return { src: target, downloaded: false, note: `${src} würde nach ${target} geladen` };
  const res = await fetchImpl(url);
  if (!res.ok) return { src: null, downloaded: false, note: `${src}: Download HTTP ${res.status}` };
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.length > MAX_BYTES) return { src: null, downloaded: false, note: `${src}: größer als 25 MB` };
  if (!isRasterImage(data)) return { src: null, downloaded: false, note: `${src}: Inhalt ist kein Bild` };
  write(file, data);
  return { src: target, downloaded: true };
}
