'use strict';
// Frame sizes, safe areas and themes for motion graphics.
// Shorts (9:16): the bottom 20% (title, channel name, comment bar) and the right edge (like/comment/share buttons) are
// covered by YouTube's player, so nothing important is drawn there. Long videos (16:9): a normal title-safe margin.

const SIZES = { '9:16': { W: 1080, H: 1920 }, '16:9': { W: 1920, H: 1080 } };

function layoutFor(W, H) {
  const tall = H > W;
  if (tall) {
    const x0 = 84, x1 = W - 168, y0 = 150, y1 = Math.round(H * 0.8) - 24;
    return { tall, W, H, x0, x1, y0, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, u: W / 1080 };
  }
  const x0 = 120, x1 = W - 120, y0 = 96, y1 = H - 110;
  return { tall, W, H, x0, x1, y0, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, u: H / 1080 };
}
const layoutOf = (c) => layoutFor(c.canvas.width, c.canvas.height);

// ---------------------------------------------------------------- themes
// The default is the look of the reference file. A theme can be saved per channel (Settings → Motion graphics).
const THEMES = {
  classic: { name: 'Classic (reference)', y: '#F6B319', ink: '#1B1A3A', paper: '#FFF6E0', red: '#E4432B', good: '#0E7C6B', mint: '#BFE3CF', mintLine: '#8CCBB0', burst: '#FBC746', deep: '#B3200C', night: '#1B1A3A', grid: '#4A4878', fill: '#2B2959', character: 'note' },
  ocean: { name: 'Ocean', y: '#3FC1C9', ink: '#132A3E', paper: '#F4F9F9', red: '#FC5185', good: '#1F8A70', mint: '#CDEFF1', mintLine: '#8FD3D8', burst: '#64D0D6', deep: '#C7244F', night: '#132A3E', grid: '#3B5873', fill: '#1E3D58', character: 'note' },
  saffron: { name: 'Saffron', y: '#FF9933', ink: '#20123A', paper: '#FFF8EE', red: '#D7263D', good: '#138808', mint: '#D9F2D0', mintLine: '#9FD38C', burst: '#FFB366', deep: '#9E1B2E', night: '#20123A', grid: '#4D3B6B', fill: '#33215A', character: 'note' },
  mono: { name: 'Clean mono', y: '#FFE14D', ink: '#111111', paper: '#FAFAFA', red: '#FF3B30', good: '#0A7D4F', mint: '#E8F5EE', mintLine: '#B5DCC6', burst: '#FFEA80', deep: '#C21807', night: '#151515', grid: '#444444', fill: '#262626', character: 'none' },
};
function theme(nameOrObj) {
  if (nameOrObj && typeof nameOrObj === 'object') return { ...THEMES.classic, ...nameOrObj };
  return { ...THEMES.classic, ...(THEMES[nameOrObj] || {}) };
}
// background + text colours for a scene: the reference changes the background every scene
const BGS = ['y', 'paper', 'night', 'red'];
function sceneColors(th, bgKey) {
  const key = BGS.includes(bgKey) ? bgKey : 'y';
  const dark = key === 'night' || key === 'red';
  const bgCol = key === 'paper' ? th.paper : key === 'night' ? th.night : th[key];
  return { key, bg: bgCol, text: dark ? th.paper : th.ink, accent: key === 'red' ? th.y : key === 'night' ? th.y : th.deep, soft: dark ? th.paper : th.ink, dark };
}

module.exports = { SIZES, layoutFor, layoutOf, THEMES, theme, BGS, sceneColors };
