export const MEDIA_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg',
};

export const mediaType = (path) => {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  return Object.hasOwn(MEDIA_TYPES, ext) ? MEDIA_TYPES[ext] : undefined;
};
export const isImage = (path) => mediaType(path)?.startsWith('image/') ?? false;

const MEBIBYTE = 1024 * 1024;
export const MAX_MEDIA_BYTES = 25 * MEBIBYTE;
// The JSON request also carries base64 overhead and the edited content.
export const MAX_SAVE_BYTES = 36 * MEBIBYTE;
export const mediaLimitMB = (bytes, locale) => (bytes / MEBIBYTE).toLocaleString(locale, { maximumSignificantDigits: 4 });
export const mediaMaxBytes = (site) => Number.isSafeInteger(site.mediaMaxBytes) && site.mediaMaxBytes > 0
  ? Math.min(site.mediaMaxBytes, MAX_MEDIA_BYTES) : MAX_MEDIA_BYTES;

export function matchesMediaType(bytes, type) {
  const at = (offset, text) => [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0));
  switch (type) {
    case 'image/jpeg': return at(0, '\xff\xd8');
    case 'image/png': return at(0, '\x89PNG\r\n\x1a\n');
    case 'image/gif': return at(0, 'GIF87a') || at(0, 'GIF89a');
    case 'image/webp': return at(0, 'RIFF') && at(8, 'WEBP');
    case 'image/avif': {
      if (bytes.length < 16 || !at(4, 'ftyp')) return false;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const size = view.getUint32(0);
      const header = size === 1 ? 16 : 8;
      const end = size === 1 ? Number(view.getBigUint64(8)) : size || bytes.length;
      if (end > bytes.length || end < header + 8 || (end - header) % 4 !== 0) return false;
      const brand = (offset) => at(offset, 'avif') || at(offset, 'avis');
      if (brand(header)) return true;
      // The four bytes after the major brand are the minor version.
      for (let offset = header + 8; offset < end; offset += 4) {
        if (brand(offset)) return true;
      }
      return false;
    }
    case 'video/mp4':
    case 'audio/mp4': return at(4, 'ftyp');
    case 'application/pdf': return at(0, '%PDF-');
    case 'video/webm': return at(0, '\x1a\x45\xdf\xa3');
    case 'audio/mpeg': return at(0, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
    case 'audio/ogg': return at(0, 'OggS');
    default: return false;
  }
}

// The same choices for files already on the site and for the browser's upload control.
export function mediaAccept(accept = '') {
  const tokens = accept.toLowerCase().split(',').map((token) => token.trim()).filter(Boolean);
  return Object.entries(MEDIA_TYPES).flatMap(([ext, type]) => {
    const suffix = `.${ext}`;
    return !tokens.length || tokens.includes(suffix) || tokens.includes(type) || tokens.includes(type.split('/')[0] + '/*') ? [suffix] : [];
  });
}
