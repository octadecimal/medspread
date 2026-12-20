import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

interface InstallManifest {
  theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
}

it('provides a standalone install manifest with full-size launcher icons', () => {
  const webRoot = resolve(import.meta.dirname, '..');
  const html = readFileSync(resolve(webRoot, 'index.html'), 'utf8');
  const page = new DOMParser().parseFromString(html, 'text/html');
  const href = page.querySelector('link[rel="manifest"]')?.getAttribute('href');
  expect(href).toBe('/manifest.webmanifest');

  const assets = resolve(webRoot, 'public');
  const manifest = JSON.parse(readFileSync(resolve(assets, '.' + href), 'utf8')) as InstallManifest;
  expect(manifest).toMatchObject({
    name: 'Medspread',
    start_url: '/',
    display: 'standalone',
  });
  expect(manifest.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ sizes: '192x192', type: 'image/png' }),
    expect.objectContaining({ sizes: '512x512', type: 'image/png' }),
  ]));
  expect(manifest.icons.some(({ sizes, purpose = 'any' }) =>
    sizes === '512x512' && purpose.split(' ').includes('any'),
  )).toBe(true);

  expect(manifest.icons.some(({ purpose }) => purpose === 'maskable')).toBe(true);
  for (const rel of ['icon', 'apple-touch-icon']) {
    const icon = page.querySelector(`link[rel="${rel}"]`)?.getAttribute('href');
    expect(icon).toBeTruthy();
    expect(existsSync(resolve(assets, '.' + icon))).toBe(true);
  }

  for (const icon of manifest.icons) {
    const png = readFileSync(resolve(assets, '.' + icon.src));
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20)).toBe(icon.sizes);
  }
  expect(manifest.theme_color).toMatch(/^#[a-f0-9]{6}$/i);
  expect(page.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(manifest.theme_color);
});
