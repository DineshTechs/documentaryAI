'use strict';
// Fonts bundled with the app for motion graphics (nothing is downloaded): Poppins (Latin, Devanagari and ₹, the
// reference look) and Hind Bold as a second Devanagari font. All SIL Open Font License (licences next to the files).
const path = require('path');
const fs = require('fs');
const { GlobalFonts } = require('@napi-rs/canvas');

const DIR = path.resolve(__dirname, '..', '..', 'fonts', 'motion');
const FILES = [
  ['Poppins-Bold.ttf', 'Poppins'], ['Poppins-Medium.ttf', 'Poppins'], ['Poppins-Regular.ttf', 'Poppins'],
  ['Hind-Bold.ttf', 'Hind'],
];
let done = false;
function registerMotionFonts() {
  if (done) return true;
  const missing = [];
  for (const [file, family] of FILES) {
    const f = path.join(DIR, file);
    if (!fs.existsSync(f)) { missing.push(file); continue; }
    GlobalFonts.registerFromPath(f, family);
  }
  if (missing.length) throw new Error(`Motion fonts missing in fonts/motion/: ${missing.join(', ')}`);
  done = true;
  return true;
}
// the CSS font string used everywhere: Poppins first, Hind for any glyph Poppins lacks
const font = (size, weight = 700) => `${weight} ${Math.round(size)}px Poppins, Hind`;
module.exports = { registerMotionFonts, font, DIR };
