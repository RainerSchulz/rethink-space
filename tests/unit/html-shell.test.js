/**
 * Feature: HTML-Shells halten den Coding Guide ein
 *
 * Regel #1: Eine HTML-Datei enthält nur Markup — kein <style>, kein
 * style="…", kein Inline-Script außer dem Vite-Entry (JSON-LD ist Daten).
 * Regel #2: Nur index.html (Weiterleitung) im Root, alle Seiten unter
 * pages/<name>/index.html. Header/Footer identisch, Links und Bilder
 * existieren, SEO-Kopfdaten vollständig, keine Drittanbieter.
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'fs';
import { resolve, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';
import { PAGES } from '../../vite.pages.js';
import { splitRegion } from '../../scripts/lib/bands.mjs';

/** Zeilen einer Seite ohne den vom CMS verwalteten Kachel-Bereich. */
function handLines(html) {
  const parts = splitRegion(html);
  return (parts ? parts.before + parts.after : html).split('\n').length;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SITE = 'https://rethink.space';
// Seiten unter pages/. Die Startseite steht nicht dabei: sie liegt als
// index.html in der Wurzel, damit die Adresse rethink.space/ und nicht
// rethink.space/pages/landing/ lautet.
const EXPECTED_PAGES = [
  'lunar-habitato', 'dual-use', 'founders-journal', 'about',
  'legal-notice', 'privacy', '404',
];

const pageDirs = readdirSync(join(ROOT, 'pages')).filter((d) => statSync(join(ROOT, 'pages', d)).isDirectory());
// Die Startseite wird mitgeprüft: für sie gelten dieselben Shell-Regeln,
// nur ihre Adresse ist die Wurzel.
const pages = [
  { slug: 'landing', file: 'index.html', url: `${SITE}/`, html: readFileSync(join(ROOT, 'index.html'), 'utf8') },
  ...pageDirs.map((slug) => ({
    slug,
    file: `pages/${slug}/index.html`,
    url: `${SITE}/pages/${slug}/`,
    html: readFileSync(join(ROOT, 'pages', slug, 'index.html'), 'utf8'),
  })),
];

const between = (html, tag) => {
  const m = html.match(new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`));
  return m ? m[0] : null;
};

describe('Feature: Seitenbestand (Muster FORGE: pages/<name>/index.html)', () => {
  it('im Root liegt nur index.html', () => {
    const rootHtml = readdirSync(ROOT).filter((f) => f.endsWith('.html'));
    expect(rootHtml).toEqual(['index.html']);
  });

  it('root index.html IST die Startseite (keine Weiterleitung mehr)', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    expect(html, 'die Wurzel darf nicht weiterleiten').not.toMatch(/http-equiv="refresh"/);
    expect(html, 'die Startseite muss indexierbar sein').not.toMatch(/<meta name="robots" content="noindex">/);
    expect(html).toContain('<link rel="canonical" href="https://rethink.space/">');
    expect(html).toContain('<div class="moonscape">');
  });

  it('der Mond ist ein echtes Bild (im CMS austauschbar), Größe und Lage legt allein .moon fest', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    // genau ein Bild in .moon, aus /Bilder/ — das erste Bild der Seite (Bild nach Position 0 im CMS)
    const moon = /<div class="moon"><img class="moon-img[^"]*" src="(\/Bilder\/[^"]+)" alt="[^"]*" decoding="async"( hidden)?( width="\d+" height="\d+")?><\/div>/.exec(html);
    expect(moon, '<div class="moon"><img …></div> fehlt oder ist umgebaut').not.toBeNull();
    expect(html.indexOf('<img')).toBe(html.indexOf(moon[0]) + '<div class="moon">'.length);
    // kein Hintergrundbild mehr im CSS: sonst änderte das CMS ein Bild, das niemand sieht
    const css = readFileSync(join(ROOT, 'src/site/site.css'), 'utf8');
    expect(css).not.toMatch(/url\("\/Bilder\/moon/);
  });

  it('genau die erwarteten Seiten liegen unter pages/', () => {
    expect([...pageDirs].sort()).toEqual([...EXPECTED_PAGES].sort());
  });

  it('jede Seite besteht nur aus index.html (kein css/, kein js/)', () => {
    for (const slug of pageDirs) expect(readdirSync(join(ROOT, 'pages', slug)), slug).toEqual(['index.html']);
  });

  it('vite.pages.js kennt jede Seite und den Root-Redirect', () => {
    const inputs = Object.values(PAGES);
    expect(inputs).toContain('index.html');
    for (const slug of pageDirs) expect(inputs, slug).toContain(`pages/${slug}/index.html`);
    expect(inputs, 'die Startseite fehlt').toContain('index.html');
    for (const p of inputs) expect(existsSync(join(ROOT, p)), p).toBe(true);
  });
});

describe.each(pages)('Feature: Shell-Regeln für $file', ({ slug, file, html, url }) => {
  it('enthält kein <style> und keine style-Attribute', () => {
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle="/i);
  });

  it('einziges Script ist der Vite-Entry; JSON-LD ist als Daten erlaubt', () => {
    const scripts = html.match(/<script[\s\S]*?<\/script>/gi) || [];
    const entries = scripts.filter((s) => s === '<script type="module" src="/src/site/main.js"></script>');
    const others = scripts.filter((s) => !entries.includes(s));
    expect(entries).toHaveLength(1);
    for (const s of others) {
      expect(s).toMatch(/^<script type="application\/ld\+json">/);
      expect(() => JSON.parse(s.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''))).not.toThrow();
    }
    expect(html).not.toMatch(/\son[a-z]+="/i);
  });

  it('lädt keine Schriften oder Skripte von Drittanbietern', () => {
    expect(html).not.toMatch(/fonts\.googleapis|fonts\.gstatic|cdn\./i);
  });

  it('verlinkt das Stylesheet im <head> (kein Aufblitzen ohne CSS)', () => {
    const headHtml = between(html, 'head');
    expect(headHtml).toContain('<link rel="stylesheet" href="/src/site/site.css">');
    expect(headHtml.indexOf('rel="stylesheet"')).toBeLessThan(headHtml.indexOf('type="module"'));
  });

  it('hat vollständige, übersetzbare Kopfdaten (Titel, Description, Canonical, Open Graph)', () => {
    expect(html).toMatch(/<html lang="en">/);
    expect(html).toContain('<meta property="og:locale" content="en_US">');
    expect(html).toMatch(/<title data-i18n="[a-z.-]+">/);
    expect(html).toMatch(/<meta name="description" data-i18n-content="[a-z.-]+" content="[^"]+">/);
    expect(html).toContain(`<link rel="canonical" href="${url}">`);
    expect(html).toContain(`<meta property="og:url" content="${url}">`);
    expect(html).toMatch(/<meta property="og:title" data-i18n-content="[a-z.-]+" content="[^"]+">/);
    expect(html).toMatch(/<meta property="og:image" content="[^"]+">/);
    expect(html).toMatch(/<meta http-equiv="Content-Security-Policy"/);
    expect(html).toContain("connect-src 'self' https://bdkvdufrdkxezutktzlt.supabase.co https://helix.stacktrix.de;"); // Chat (nur das eigene Supabase-Projekt, kein *.supabase.co) und Kontaktformular (helix)
    expect(html).toMatch(/<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/);
  });

  it('Barrierefreiheit: Skip-Link, fokussierbares main#main, benannte Navigationen', () => {
    const headHtml = between(html, 'header');
    expect(headHtml).toContain('<a class="skip-link" href="#main" data-i18n="common.skip">');
    expect(html).toContain('<main id="main" tabindex="-1">');
    expect(html).toMatch(/<nav class="nav" id="site-nav" aria-label="[^"]+" data-i18n-aria-label="nav\.main">/);
  });

  it('jede Kachel ist ein Link mit Ziel und Pfeil-Label (wie FORGE: Kacheln immer klickbar)', () => {
    expect(html).not.toMatch(/<(div|section|article|li) class="(card|card-media|pillar)[" ]/);
    const tiles = [...html.matchAll(/<a class="(card|card-media|pillar)[" ][^>]*>([\s\S]*?)<\/a>/g)];
    for (const [tag, cls, inner] of tiles) {
      expect(tag, cls).toMatch(/href="\/pages\/[a-z0-9-]+\/"/);
      expect(inner, `${cls} ohne Pfeil-Label`).toMatch(/class="arrow-link"|class="body"/);
    }
  });

  it('keine Bilder mit eingebrannter Wortmarke (Regel 10: Wortmarke nur im Logo)', () => {
    const used = [...html.matchAll(/["'](\/Bilder\/[^"']+)["']/g)].map((m) => m[1]);
    const branded = used.filter((p) => /\/2026-09-Re-Think-|\/2026-09-Re-Dual-Use\./.test(p));
    expect(branded, `${file}: Originale mit Schriftzug – zugeschnittene Fassung (…-clean/…-wide) verwenden: ${branded.join(', ')}`).toHaveLength(0);
  });

  it('Bücher (Founder auf About): schlichte Zeilen ohne Link, je Zeile im CMS entfernbar', () => {
    if (slug !== 'about') return;
    // data-cms-row = Titel-Schlüssel (ausgeblendet per hidden) — das Markup bleibt, gezählt wird es deshalb auch ausgeblendet
    const items = [...html.matchAll(/<li data-cms-row="(people\.books\.[a-z0-9-]+\.title)"(?: hidden)?><div class="book"><span class="t" data-i18n="([^"]+)"[^>]*>[^<]+<\/span><span class="m" data-i18n="[^"]+">[^<]+<\/span><\/div><\/li>/g)];
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items.length, 'jede Buchzeile braucht data-cms-row und Titel-Schlüssel').toBe([...html.matchAll(/class="book"/g)].length);
    for (const [, row, titleKey] of items) expect(titleKey, 'data-cms-row muss der Titel-Schlüssel der Zeile sein').toBe(row);
    const list = html.slice(html.indexOf('<ul class="books">'), html.indexOf('</ul>', html.indexOf('<ul class="books">')));
    expect(list, 'Buchzeilen verlinken nicht (auch nicht auf Amazon)').not.toMatch(/<a\b|amazon/i);
  });

  it('404 ist noindex, alle anderen Seiten sind indexierbar', () => {
    const noindex = /<meta name="robots" content="noindex">/.test(html);
    expect(noindex).toBe(slug === '404');
  });

  it('enthält keine Reste der alten Doppelsprach-Spans', () => {
    expect(html).not.toMatch(/class="(de|en)"/);
  });

  // Gezählt wird das von Hand gepflegte Markup. Den Kachel-Bereich
  // (<!-- cms:bands -->) schreibt das CMS; er wächst mit jeder Kachel und würde
  // sonst ab einer bestimmten Anzahl das Veröffentlichen blockieren.
  it('bleibt unter 300 Zeilen (ohne den Kachel-Bereich des CMS)', () => {
    expect(handLines(html)).toBeLessThan(300);
  });

  it('alle internen Links zeigen auf vorhandene Seiten', () => {
    const links = [...html.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]).filter((h) => !h.startsWith('//'));
    const missing = links.filter((h) => {
      const m = h.match(/^\/pages\/([a-z0-9-]+)\/(?:#([a-z0-9-]+))?$/);
      if (m) {
        const target = join(ROOT, 'pages', m[1], 'index.html');
        if (!existsSync(target)) return true;
        // Sprungadresse (Kacheln auf About → #band-founder): das Ziel muss es auf der Seite geben
        return Boolean(m[2]) && !readFileSync(target, 'utf8').includes(`id="${m[2]}"`);
      }
      return !existsSync(join(ROOT, 'public', h)) && !existsSync(join(ROOT, h));
    });
    expect(missing, `Fehlende Ziele in ${file}: ${missing.join(', ')}`).toHaveLength(0);
  });

  it('alle Bilder liegen in public/ (Portrait ausgenommen: lädt portrait.js mit Fallback)', () => {
    const missing = [...html.matchAll(/\ssrc="\/(Bilder\/[^"]+)"/g)]
      .map((m) => m[1])
      .filter((p) => !existsSync(join(ROOT, 'public', p)));
    expect(missing, `Fehlende Bilder in ${file}: ${missing.join(', ')}`).toHaveLength(0);
  });
});

describe('Feature: Header und Footer sind auf allen Seiten identisch', () => {
  const ref = pages.find((p) => p.slug === 'landing'); // die Startseite in der Wurzel

  it('Header identisch', () => {
    const refHeader = between(ref.html, 'header');
    expect(refHeader).not.toBeNull();
    for (const p of pages) expect(between(p.html, 'header'), p.file).toBe(refHeader);
  });

  it('Footer identisch', () => {
    const refFooter = between(ref.html, 'footer');
    expect(refFooter).not.toBeNull();
    for (const p of pages) expect(between(p.html, 'footer'), p.file).toBe(refFooter);
  });

  it('Logo ist immer ein Home-Link', () => {
    for (const p of pages) expect(p.html, p.file).toMatch(/<a class="logo" href="\/"/);
  });
});

describe('Feature: Kontaktformular', () => {
  const html = readFileSync(join(ROOT, 'pages/about/index.html'), 'utf8'); // Kontakt als Kachel auf About (27.11.2026)

  it('hat einen Honigtopf, der für Menschen unsichtbar und nicht anspringbar ist', () => {
    expect(html).toMatch(/<p class="trap" aria-hidden="true">/);
    expect(html).toMatch(/<input type="text" name="website" tabindex="-1" autocomplete="off">/);
  });

  it('meldet Zustände über role="status", damit sie vorgelesen werden', () => {
    expect(html).toMatch(/<p class="form-status[^"]*" hidden role="status" tabindex="-1"/);
  });
});

describe('Feature: Bänder klappen auf, statt zu verlinken', () => {
  // Seiten mit Bändern und ihrer Mindestzahl. Die Anzahl selbst legt seit
  // 29.09.2026 das CMS fest (Kacheln hinzufügen/löschen), deshalb zählt der Test
  // sie aus dem Markup — mit Untergrenze, damit ein versehentlich geleerter
  // Bereich <!-- cms:bands --> nicht still durchgeht. Die Fläche ist
  // ausdrücklich kein Link — nur "Learn more" öffnet den Bereich darunter.
  const BAND_PAGES = [['lunar-habitato', 2], ['dual-use', 1], ['founders-journal', 1], ['about', 3]];
  // Obergrenze: redaktionell großzügig, fängt aber einen Fehler, der Kacheln
  // vervielfacht. Seit der Kachel-Bereich nicht mehr in die 300-Zeilen-Regel
  // zählt, ist sie die einzige Bremse. Das CMS prüft dieselbe Zahl beim Anlegen
  // (rethink-cms src/bands.js MAX_BANDS) — wer sie ändert, ändert beide.
  const MAX_BANDS = 12;

  for (const [slug, min] of BAND_PAGES) {
    describe(`/pages/${slug}/`, () => {
      const html = readFileSync(join(ROOT, `pages/${slug}/index.html`), 'utf8');
      const count = [...html.matchAll(/<div class="band-group">/g)].length;

      it('hat den vom CMS verwalteten Bereich genau einmal', () => {
        expect(html.split('<!-- cms:bands -->')).toHaveLength(2);
        expect(html.split('<!-- /cms:bands -->')).toHaveLength(2);
        expect(html.indexOf('<!-- cms:bands -->')).toBeLessThan(html.indexOf('<!-- /cms:bands -->'));
      });

      it(`${min} bis ${MAX_BANDS} Bänder, jedes mit eigenem Bild (Regel 10: keine zwei gleichen Motive)`, () => {
        expect(count).toBeGreaterThanOrEqual(min);
        expect(count).toBeLessThanOrEqual(MAX_BANDS);
        // Kacheln ohne Bild (band--plain, im CMS so angelegt) zählen mit, haben aber kein Bild
        const srcs = [...html.matchAll(/<img class="band-media[^"]*" src="([^"]+)"/g)].map((m) => m[1]);
        const plain = [...html.matchAll(/<div class="band band--plain">/g)].length;
        expect(srcs.length + plain).toBe(count);
        expect(new Set(srcs).size, `doppelte Bilder: ${srcs.join(', ')}`).toBe(srcs.length);
      });

      it('Bänder mit Bild und Überschrift', () => {
        // Zusatzklassen erlaubt (z. B. band-media--top für hochformatige Motive)
        const plain = [...html.matchAll(/<div class="band band--plain">/g)].length;
        expect([...html.matchAll(/<img class="band-media[^"]*" src="\/Bilder\/[^"]+" alt="[^"]*" loading="lazy">/g)]).toHaveLength(count - plain);
        expect([...html.matchAll(/class="band-h"/g)]).toHaveLength(count);
      });

      it('das Band selbst ist kein Link — nur der Knopf ist bedienbar', () => {
        const groups = [...html.matchAll(/<div class="band-group">([\s\S]*?)<div class="band-panel"/g)].map((m) => m[1]);
        expect(groups).toHaveLength(count);
        for (const g of groups) expect(g, 'Band darf kein <a> enthalten').not.toMatch(/<a\b/);
      });

      it('jeder Knopf gehört über aria-controls zu einem vorhandenen Bereich', () => {
        const ids = [...html.matchAll(/<div class="band-panel" id="([^"]+)" hidden>/g)].map((m) => m[1]);
        const controls = [...html.matchAll(/<button class="arrow-link band-toggle" type="button" aria-expanded="false" aria-controls="([^"]+)"/g)].map((m) => m[1]);
        expect(controls).toHaveLength(count);
        expect([...controls].sort()).toEqual([...ids].sort());
      });

      it('alle Bereiche starten zugeklappt (hidden steht im Markup)', () => {
        expect([...html.matchAll(/<div class="band-panel" id="[^"]+" hidden>/g)]).toHaveLength(count);
      });

      it('genau eine <h1> auf der Seite (das erste Band)', () => {
        expect([...html.matchAll(/<h1\b/g)]).toHaveLength(1);
      });
    });
  }
});

describe('Feature: Suchmaschinen-Dateien in public/', () => {
  it('sitemap.xml listet jede indexierbare Seite genau einmal', () => {
    const xml = readFileSync(join(ROOT, 'public/sitemap.xml'), 'utf8');
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    const expected = [`${SITE}/`, ...EXPECTED_PAGES.filter((s) => s !== '404').map((s) => `${SITE}/pages/${s}/`)];
    expect([...locs].sort()).toEqual([...expected].sort());
  });

  it('robots.txt verweist auf die Sitemap und sperrt die 404-Seite', () => {
    const txt = readFileSync(join(ROOT, 'public/robots.txt'), 'utf8');
    expect(txt).toContain(`Sitemap: ${SITE}/sitemap.xml`);
    expect(txt).toContain('Disallow: /pages/404/');
  });

  it('Favicon, Manifest und OG-Bild existieren', () => {
    for (const f of ['favicon.svg', 'site.webmanifest', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'og-image.jpg']) {
      expect(existsSync(join(ROOT, 'public', f)), f).toBe(true);
    }
  });
});

describe('Feature: Zeilengrenze zählt nur das von Hand gepflegte Markup', () => {
  it('Kacheln aus dem CMS zählen nicht mit, der Rest schon', () => {
    const hand = Array.from({ length: 10 }, (_, i) => `<p>${i}</p>`).join('\n');
    const bands = Array.from({ length: 500 }, (_, i) => `<div>${i}</div>`).join('\n');
    const page = `${hand}\n<!-- cms:bands -->\n${bands}\n<!-- /cms:bands -->\n${hand}`;
    expect(handLines(page)).toBeLessThan(30);
    expect(handLines(`${hand}\n${bands}`)).toBeGreaterThan(500);
  });
});
