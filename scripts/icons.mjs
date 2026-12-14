import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const icons = join(root, 'src-tauri/icons');
const LIGHT = '#FFFFFF';
const DARK = '#0C0C0E';
const FILL = 0.63;
const MARK_W = 60;

const source = readFileSync(join(root, 'brand/logo/ondra-mark.svg'), 'utf8');
const inner = source.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const small = readFileSync(join(root, 'brand/logo/ondra-mark-small.svg'), 'utf8').match(/d="([^"]+)"/)[1];
const paint = inner.match(/fill="(url\(#[^)]+\))"/)[1];
const defs = inner.match(/<defs>[\s\S]*?<\/defs>/)[0];
const tiny = (fill) => `${fill.startsWith('url') ? defs : ''}<path fill-rule="evenodd" fill="${fill}" d="${small}"/>`;

const placed = (body, width, cx = 512, cy = 512) => {
  const k = width / MARK_W;
  return `<g transform="translate(${(cx - 32 * k).toFixed(2)} ${(cy - 32 * k).toFixed(2)}) scale(${k.toFixed(5)})">${body}</g>`;
};
const svg = (body, side = 1024) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}">${body}</svg>`;
const color = (hex) => {
  const n = hex.replace('#', '');
  return `srgb:${[0, 2, 4].map((i) => (parseInt(n.slice(i, i + 2), 16) / 255).toFixed(5)).join(',')},1.00000`;
};

const work = join(tmpdir(), `ondra-icons-${process.pid}`);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const render = (markup, size, file) => {
  const src = join(work, 'in.svg');
  writeFileSync(src, markup);
  execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), src, '-o', file]);
};

const doc = join(icons, 'Ondra.icon');
rmSync(doc, { recursive: true, force: true });
mkdirSync(join(doc, 'Assets'), { recursive: true });
writeFileSync(join(doc, 'Assets/symbol.svg'), svg(placed(inner, 1024 * FILL)));
writeFileSync(
  join(doc, 'icon.json'),
  JSON.stringify(
    {
      'fill-specializations': [
        { value: { solid: color(LIGHT) } },
        { appearance: 'dark', value: { solid: color(DARK) } },
      ],
      groups: [
        {
          layers: [
            {
              'fill-specializations': [{ appearance: 'tinted', value: { solid: color('#FFFFFF') } }],
              glass: false,
              'image-name': 'symbol.svg',
              name: 'symbol',
            },
          ],
          shadow: { kind: 'neutral', opacity: 0.5 },
          specular: true,
          translucency: { enabled: false, value: 0.5 },
        },
      ],
      'supported-platforms': { squares: 'shared' },
    },
    null,
    2,
  ) + '\n',
);

const tile = svg(`<rect x="100" y="100" width="824" height="824" rx="185" fill="${LIGHT}"/>${placed(inner, 824 * FILL)}`);
const base = join(work, 'icon-1024.png');
render(tile, 1024, base);
execFileSync('pnpm', ['exec', 'tauri', 'icon', base, '-o', icons], { cwd: root, stdio: 'inherit' });
for (const extra of ['android', 'ios', '64x64.png']) rmSync(join(icons, extra), { recursive: true, force: true });

execFileSync('xcrun', [
  'actool', doc, '--compile', work, '--platform', 'macosx', '--minimum-deployment-target', '13.0',
  '--app-icon', 'Ondra', '--output-partial-info-plist', join(work, 'partial.plist'),
  '--output-format', 'human-readable-text', '--errors', '--warnings',
], { stdio: 'inherit' });
copyFileSync(join(work, 'Assets.car'), join(icons, 'Assets.car'));
copyFileSync(join(work, 'Ondra.icns'), join(icons, 'icon.icns'));

render(svg(placed(tiny('#000000'), 38, 22, 22), 44), 44, join(icons, 'tray.png'));

const site = join(root, 'site/public');
if (existsSync(site)) {
  const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14.4" fill="${DARK}"/><g transform="translate(6.08 6.08) scale(0.81)">${tiny(paint)}</g></svg>`;
  writeFileSync(join(site, 'icon.svg'), favicon);
  render(favicon, 32, join(site, 'icon-32.png'));
  render(favicon.replace(' rx="14.4"', ''), 180, join(site, 'icon-180.png'));
}

rmSync(work, { recursive: true, force: true });
