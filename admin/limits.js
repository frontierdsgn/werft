// Shared editor helpers for field limits: localized messages, live character/list counters,
// and collecting blocking errors before saving. Uses lib/schema.js's validateField/validateFields
// and visibleLength so the editor and `werft check` enforce the exact same rules.
import { t, intlLocale, fieldText } from './i18n.js';

export const LIMIT_KINDS = new Set([
  'required', 'maxLength', 'recommendedLength', 'pattern',
  'min', 'max', 'minDate', 'maxDate', 'date', 'minItems', 'maxItems',
  'duplicateFieldName', 'reservedFieldName', 'scheduleOrder', 'embed',
]);

const finite = (n) => typeof n === 'number' && Number.isFinite(n);

function formatDateLocal(detail) {
  if (typeof detail?.ms === 'number' && Number.isFinite(detail.ms)) {
    const d = new Date(detail.ms);
    return detail.dateOnly
      ? d.toLocaleDateString(intlLocale(), { dateStyle: 'medium', timeZone: 'UTC' })
      : d.toLocaleString(intlLocale(), { dateStyle: 'medium', timeStyle: 'short' });
  }
  return String(detail?.min ?? detail?.max ?? '');
}

export function limitMessage(detail, fallback = '') {
  switch (detail?.kind) {
    case 'required': return t('limit.required');
    case 'maxLength': return t('limit.maxLength', { max: detail.max, count: detail.length });
    case 'recommendedLength': return t('limit.recommendedLength', { max: detail.recommended, count: detail.length });
    case 'pattern': return detail.hint ? fieldText(detail.hint) : t('limit.pattern');
    case 'min': return t('limit.min', { min: detail.min });
    case 'max': return t('limit.max', { max: detail.max });
    case 'minDate': return t('limit.minDate', { date: formatDateLocal(detail) });
    case 'maxDate': return t('limit.maxDate', { date: formatDateLocal(detail) });
    case 'scheduleOrder': return t('limit.scheduleOrder');
    case 'date': return t('limit.date');
    case 'minItems': return t('limit.minItems', { min: detail.min });
    case 'maxItems': return t('limit.maxItems', { max: detail.max, count: detail.count });
    case 'reservedFieldName': return t('limit.reservedFieldName');
    case 'duplicateFieldName': return t('limit.duplicateFieldName', { name: detail.name });
    default: return fallback;
  }
}

export function lengthStatus(value, field, countLength) {
  if (!field) return null;
  if (field.widget && !['string', 'text', 'richtext'].includes(field.widget)) return null;
  const hasMax = finite(field.maxLength) && field.maxLength >= 0;
  const hasRec = finite(field.recommendedLength) && field.recommendedLength >= 0;
  if (!hasMax && !hasRec) return null;
  const len = countLength(value, field);
  if (hasMax && len > field.maxLength) return { text: t('limit.over', { count: len - field.maxLength }), state: 'error' };
  if (hasRec && len > field.recommendedLength) {
    const over = t('limit.recommendedOver', { count: len - field.recommendedLength });
    return { text: hasMax ? `${over} · ${t('limit.remaining', { count: field.maxLength - len })}` : over, state: 'warning' };
  }
  if (hasMax) return { text: t('limit.remaining', { count: field.maxLength - len }), state: 'ok' };
  return { text: t('limit.recommendedRemaining', { count: field.recommendedLength - len }), state: 'ok' };
}

export function listStatus(count, field) {
  if (!field) return null;
  const hasMin = finite(field.minItems) && field.minItems > 0;
  const hasMax = finite(field.maxItems) && field.maxItems >= 0;
  if (!hasMin && !hasMax) return null;
  const text = hasMin && hasMax ? t('limit.itemsRange', { count, min: field.minItems, max: field.maxItems })
    : hasMax ? t('limit.itemsMax', { count, max: field.maxItems })
    : t('limit.itemsMin', { count, min: field.minItems });
  const state = (hasMax && count > field.maxItems) || (hasMin && count < field.minItems) ? 'error' : 'ok';
  return { text, state };
}

export function fieldIssues(value, field, validateField, { partial = false, includeEmpty = true } = {}) {
  if (!field) return { errors: [], warnings: [] };
  const errors = [];
  const warnings = [];
  validateField(value, field, (path, message, detail) => {
    if ((path.length !== 1 && detail?.kind !== 'duplicateFieldName') || !LIMIT_KINDS.has(detail?.kind)) return;
    if (!includeEmpty && (detail.kind === 'required' || (detail.kind === 'minItems' && detail.count === 0))) return;
    const issue = { path, message: limitMessage(detail, message), detail, severity: detail.severity ?? 'error' };
    if (issue.severity === 'warning') warnings.push(issue);
    else errors.push(issue);
  }, { partial, path: [field.name] });
  return { errors, warnings };
}

export function collectSaveErrors(entries, validateFields) {
  const errors = [];
  for (const entry of entries) {
    if (!entry.fields || entry.data == null) continue;
    validateFields(entry.data, entry.fields, (fieldPath, message, detail) => {
      if (!LIMIT_KINDS.has(detail?.kind) || (detail.severity === 'warning' && detail.kind !== 'scheduleOrder')) return;
      errors.push({
        path: entry.path,
        source: entry.source,
        lang: entry.lang,
        entry: entry.entryTitle,
        fieldPath: detail.controlPath ?? fieldPath,
        fieldLabel: fieldText(detail.field?.label) || String(fieldPath.at(-1) ?? ''),
        message: detail.kind === 'scheduleOrder' ? `${t('status.invalidSchedule')}. ${limitMessage(detail, message)}` : limitMessage(detail, message),
        detail,
      });
    }, { partial: !!entry.partial, embeds: entry.embeds });
  }
  return errors;
}

export function saveBlockedMessage(errors, preferredPath) {
  const first = errors.find((e) => e.path === preferredPath) ?? errors[0];
  return {
    first,
    text: t('limit.saveBlocked', {
      entry: first.entry,
      field: first.fieldLabel,
      reason: first.message,
      more: errors.length - 1,
    }),
  };
}
