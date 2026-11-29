export const MEDIA_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg',
};

export const mediaType = (path) => {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  return Object.hasOwn(MEDIA_TYPES, ext) ? MEDIA_TYPES[ext] : undefined;
};
export const isImage = (path) => mediaType(path)?.startsWith('image/') ?? false;

// The same choices for files already on the site and for the browser's upload control.
export function mediaAccept(accept = '') {
  const tokens = accept.toLowerCase().split(',').map((token) => token.trim()).filter(Boolean);
  return Object.entries(MEDIA_TYPES).flatMap(([ext, type]) => {
    const suffix = `.${ext}`;
    return !tokens.length || tokens.includes(suffix) || tokens.includes(type) || tokens.includes(type.split('/')[0] + '/*') ? [suffix] : [];
  });
}
