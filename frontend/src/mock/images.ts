// Mock slice images: an SVG data URL that shows the series name and the slice number.
export function mockSliceUrl(seriesUid: string, description: string, modality: string, index: number, total: number): string {
  const lesionScale = seriesUid.includes('pet2') ? 0.4 : 1;
  const wobble = Math.sin((index / Math.max(total, 1)) * Math.PI);
  const r = Math.round(10 + 34 * wobble * lesionScale);
  const hot = modality === 'PT' || modality === 'NM' ? '#f59e0b' : '#e2e8f0';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<rect width="512" height="512" fill="#0b1220"/>
<ellipse cx="256" cy="268" rx="${170 - Math.round(wobble * 12)}" ry="${130 + Math.round(wobble * 10)}" fill="#1e293b" stroke="#475569" stroke-width="3"/>
<ellipse cx="206" cy="260" rx="62" ry="80" fill="#0f172a" stroke="#334155" stroke-width="2"/>
<ellipse cx="306" cy="260" rx="62" ry="80" fill="#0f172a" stroke="#334155" stroke-width="2"/>
<circle cx="${Math.round(300 + wobble * 10)}" cy="${Math.round(230 + wobble * 12)}" r="${r}" fill="${hot}" fill-opacity="0.85"/>
<text x="20" y="38" fill="#e2e8f0" font-family="Inter, Arial, sans-serif" font-size="24" font-weight="700">${esc(description)}</text>
<text x="20" y="68" fill="#94a3b8" font-family="Inter, Arial, sans-serif" font-size="20">${esc(modality)} (mock image)</text>
<text x="20" y="494" fill="#e2e8f0" font-family="Inter, Arial, sans-serif" font-size="26" font-weight="700">Slice ${index + 1} / ${total}</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
