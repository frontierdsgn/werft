// Phone layout decisions shared by the editor (admin/editor.js, admin/visual-form.js) and tested
// in Node: below PHONE_BREAKPOINT pixels the sidebar is a full-screen list, an entry is its content
// panel with the page behind the "Vorschau" tab of the bottom bar, and image fields and pickers
// offer the camera.

export const PHONE_BREAKPOINT = 700;

export const isPhoneViewport = (width) => Number(width) <= PHONE_BREAKPOINT;

// The phone's first screen: the list of everything there is to edit, or the entry the address
// names (#page:kontakt), so the frequent tasks stay within two taps from the start. On a larger
// screen there is no list screen: the sidebar is a drawer beside the entry.
export function initialPhoneState({ width, hashOpen = null }) {
  return { phoneScreen: isPhoneViewport(width) && !hashOpen ? 'list' : 'edit', showPreview: false };
}

// The page's frame in the room it has: on a larger screen "Desktop" draws the page at least
// `desktop` pixels wide (where themes show their desktop layout) and scales it down to fit; the
// mobile view and a phone draw it at the room's own width.
export function frameMetrics({ width, height, mobile = false, phone = false, desktop = 1200 }) {
  if (!width || !height) return null;
  if (mobile || phone || width >= desktop) return { width, height, scale: 1 };
  const scale = width / desktop;
  return { width: desktop, height: height / scale, scale };
}

export const cameraUploadAvailable = ({ image, canMedia, accept }) =>
  Boolean(image && canMedia && Array.isArray(accept) && accept.length > 0);

// On a phone, non-typed lists inside a collapsed group (such as opening hours inside organization
// details) open their first entries so tapping the group reaches editable inputs in two taps.
export function autoOpenListCount({ phone, inCollapsed, typed, count }) {
  if (!phone || !inCollapsed || typed || !(count > 0)) return 0;
  return count <= 3 ? count : 1;
}

// Re-resolves a live image field after an async photo upload (e.g. when undo or a redraw rebuilt
// the form meanwhile). Returns null without mutating `root` if the entry, section or field is gone.
export function resolveImageTarget({ root, path, schemaAt }) {
  if (!root || !Array.isArray(path) || !path.length) return null;
  if (schemaAt(path)?.widget !== 'image') return null;
  const parentPath = path.slice(0, -1);
  const key = path.at(-1);
  let cursor = root;
  for (let i = 0; i < parentPath.length; i++) {
    const segment = parentPath[i];
    if (cursor == null || typeof cursor !== 'object') return null;
    if (typeof segment === 'number') {
      if (!Array.isArray(cursor) || segment < 0 || segment >= cursor.length) return null;
      cursor = cursor[segment];
    } else if (cursor[segment] == null) {
      if (schemaAt(parentPath.slice(0, i + 1))?.widget !== 'object') return null;
      cursor = {};
    } else {
      cursor = cursor[segment];
    }
  }
  if (cursor == null || typeof cursor !== 'object' || Array.isArray(cursor)) return null;
  const parentSchema = schemaAt(parentPath);
  const focusField = parentSchema?.fields?.find((f) => f.widget === 'focus' && (f.image ?? 'src') === key);
  return {
    parentPath,
    key,
    focusKey: focusField?.name ?? null,
    apply(targetRoot, value) {
      let holder = targetRoot;
      for (const segment of parentPath) {
        if (holder[segment] == null) holder[segment] = {};
        holder = holder[segment];
      }
      if (focusField?.name && holder[key] !== value) delete holder[focusField.name];
      holder[key] = value;
    },
  };
}
