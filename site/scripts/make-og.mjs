// Renders public/og.png (1200x630), public/favicon.png and
// public/apple-touch-icon.png from SVG. Run once with: node scripts/make-og.mjs
import sharp from 'sharp';

const mark = (x, y, s, stroke = '#7BC8A4') => `
  <g transform="translate(${x} ${y}) scale(${s / 28})">
    <rect x="1" y="1" width="26" height="26" rx="6" fill="none" stroke="${stroke}" stroke-width="2"/>
    <path d="M8 10l4 4-4 4M14 18h6" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </g>`;

const og = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#111418"/>
  ${mark(80, 80, 72)}
  <text x="172" y="130" font-family="Segoe UI, Arial, sans-serif" font-weight="700" font-size="40" fill="#F2F3F4">policyascode</text>
  <text x="80" y="300" font-family="Segoe UI, Arial, sans-serif" font-weight="700" font-size="76" fill="#FFFFFF">One POLICY.md for</text>
  <text x="80" y="390" font-family="Segoe UI, Arial, sans-serif" font-weight="700" font-size="76" fill="#FFFFFF">every AI agent.</text>
  <text x="80" y="480" font-family="Segoe UI, Arial, sans-serif" font-size="32" fill="#C9CDD2">What it may do and who approves. Free and open source.</text>
  <text x="80" y="560" font-family="Consolas, monospace" font-size="30" fill="#7BC8A4">npx policyascode</text>
</svg>`;

const icon = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 28 28">
  <rect x="1" y="1" width="26" height="26" rx="6" fill="#FFFFFF" stroke="#0B6E4F" stroke-width="2"/>
  <path d="M8 10l4 4-4 4M14 18h6" fill="none" stroke="#0B6E4F" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

await sharp(Buffer.from(og)).png().toFile('public/og.png');
await sharp(Buffer.from(icon(64)), { density: 300 }).resize(64, 64).png().toFile('public/favicon.png');
await sharp(Buffer.from(icon(180)), { density: 600 }).resize(180, 180).flatten({ background: '#FFFFFF' }).png().toFile('public/apple-touch-icon.png');
console.log('wrote og.png, favicon.png, apple-touch-icon.png');
