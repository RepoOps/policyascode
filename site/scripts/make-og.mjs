// Renders public/og.png (1200x630) from SVG. Run once with: node scripts/make-og.mjs
// The favicon files (favicon.svg, .ico, .png, apple-touch-icon.png) match the header P mark
// and are not made here; check-page-rules.mjs checks that they exist and the head links them.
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

await sharp(Buffer.from(og)).png().toFile('public/og.png');
console.log('wrote og.png');
