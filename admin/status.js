// What visitors see of a page or post right now, decided in one place: its label, its colour and the
// sidebar's note all follow it. The stored status alone is not enough: a published entry whose
// dates have passed, or contradict each other, is not on the website.
import { isScheduled, isExpired, hasInvalidSchedule } from 'werft/content';
import { t } from './i18n.js';

// → 'draft' | 'pending' | 'published' | 'scheduled' | 'expired' | 'invalid', or a status of the theme's own.
export function effectiveStatus(entry, now = new Date()) {
  const status = entry?.status ?? 'published';
  if (status !== 'published') return status;
  if (hasInvalidSchedule(entry ?? {})) return 'invalid';
  if (isExpired(entry ?? {}, now)) return 'expired';
  return isScheduled(entry ?? {}, now) ? 'scheduled' : 'published';
}

export const statusLabel = (status) => ({
  draft: t('status.draft'), pending: t('status.pending'), published: t('status.published'),
  scheduled: t('status.scheduled'), expired: t('status.expired'), invalid: t('status.invalidSchedule'),
})[status] ?? status;

export const statusClass = (status) => `ve-tag ve-tag-${status}`;
