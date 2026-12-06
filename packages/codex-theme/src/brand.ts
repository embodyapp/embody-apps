import { readFileSync } from 'node:fs';

const fontLicenses = ['Outfit-OFL.txt', 'Plus-Jakarta-Sans-OFL.txt']
  .map(name => `/* ${readFileSync(new URL(`../fonts/${name}`, import.meta.url), 'utf8')} */`)
  .join('\n');

/** Self-contained brand CSS, including the licenses for its embedded fonts. */
export const brandCss = `${fontLicenses}\n` + readFileSync(new URL('../brand.css', import.meta.url), 'utf8')
  .replace(/url\('\.\/fonts\/([a-z-]+\.woff2)'\)/g, (_match, name: string) =>
    `url('data:font/woff2;base64,${readFileSync(new URL(`../fonts/${name}`, import.meta.url)).toString('base64')}')`);
