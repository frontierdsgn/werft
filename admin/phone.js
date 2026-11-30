// Phone layout decisions shared by the editor (admin/editor.js) and tested in Node:
// below PHONE_BREAKPOINT pixels the sidebar is a full-screen list, the form view is a single
// column with the preview behind a button, the on-page view stays desktop-only, and image pickers
// offer the camera.

export const PHONE_BREAKPOINT = 700;

export const isPhoneViewport = (width) => Number(width) <= PHONE_BREAKPOINT;

// Initial view, phone screen ('list' | 'edit') and preview visibility at editor start.
// On a phone without an explicit #visual/... hash, the editor opens in the form view on the
// full-screen list so the frequent tasks stay within two taps from the start.
export function initialPhoneState({ width, hashOpen = null, hashView = null, savedView = null }) {
  const phone = isPhoneViewport(width);
  if (!phone) {
    return {
      view: ['visual', 'form'].includes(hashView) ? hashView : savedView === 'visual' ? 'visual' : 'form',
      phoneScreen: 'edit',
      showPreview: Number(width) >= 1200,
    };
  }
  const view = hashView === 'visual' ? 'visual' : 'form';
  return {
    view,
    phoneScreen: hashOpen || view === 'visual' ? 'edit' : 'list',
    showPreview: false,
  };
}

// Dimensions for the live preview frame: 1200px scaled to fit beside the form on desktop,
// 1:1 viewport width on a phone so the preview reads at mobile size.
export function previewMetrics({ phone, stageWidth, stageHeight, desktopWidth = 1200 }) {
  if (!stageWidth || !stageHeight) return null;
  if (phone) return { width: stageWidth, height: stageHeight, scale: 1 };
  const scale = Math.min(1, stageWidth / desktopWidth);
  return { width: Math.max(desktopWidth, stageWidth), height: stageHeight / scale, scale };
}

export const desktopOnlyVisual = ({ phone, view }) => Boolean(phone && view === 'visual');

export const cameraUploadAvailable = ({ image, canMedia, accept }) =>
  Boolean(image && canMedia && Array.isArray(accept) && accept.length > 0);
