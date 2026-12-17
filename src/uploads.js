'use strict';

// Photo rules: JPEG, PNG or WebP only, 5 MB each, up to 10 per request.
// The file type is decided from the file's first bytes (its "magic numbers"),
// never from the file name or the browser's claim about the type.

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_PHOTOS_PER_TICKET = 10;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function detectImage(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { mime: 'image/png', ext: '.png' };
  }
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

// Keep only the base name and drop characters that could confuse a browser or a file system.
function cleanFilename(name) {
  const base = String(name || 'photo').split(/[\\/]/).pop();
  const cleaned = base.replace(/[\u0000-\u001f<>"]/g, '').trim().slice(0, 120);
  return cleaned || 'photo';
}

// Accepts plain base64 or a data URL such as "data:image/png;base64,...".
function decodeBase64(data) {
  if (typeof data !== 'string' || data.length === 0) return null;
  const payload = data.includes(',') ? data.slice(data.indexOf(',') + 1) : data;
  const compact = payload.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return null;
  return Buffer.from(compact, 'base64');
}

module.exports = {
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_TICKET,
  detectImage,
  cleanFilename,
  decodeBase64,
};
