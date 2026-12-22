// Whether the last save is online (gateway/live.js), asked after a save until it is online or
// stopped, sooner at first, for at most LIVE_WATCH, and once more whenever the tab comes back into
// view; not while the tab is hidden. A save whose build failed stays in view in the banner above
// the page, until it is online or put away.
import { t, intlLocale } from './i18n.js';

const LIVE_WATCH = 15 * 60 * 1000;
const timeOf = (iso) => {
  const at = new Date(iso);
  const today = at.toDateString() === new Date().toDateString();
  return at.toLocaleString(intlLocale(), today ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
};

// banner: the element of the failed publish; onChange(): the state beside "Speichern" is drawn again.
export function liveWatch({ api, toast, el, button, banner, onChange }) {
  // { commit, titles, state, since, reason, shows, until, tries, timer, busy, dismissed }
  let live = null;

  // Names what was saved: the message may come while another entry is open.
  const stoppedText = () => {
    const titles = live?.titles ?? '';
    return ({ check: t('live.stopped.check', { titles }), deploy: t('live.stopped.deploy', { titles }), build: t('live.stopped.build', { titles }) }[live?.reason?.kind] ?? t('live.stopped.other', { titles }));
  };

  async function check() {
    const watched = live;
    if (!watched || watched.busy || document.hidden) return;
    clearTimeout(watched.timer);
    watched.busy = true;
    let status;
    try { status = await api(`/live?commit=${watched.commit}`); } catch { status = null; } finally { watched.busy = false; }
    if (live !== watched) return;
    const before = watched.state;
    if (status) Object.assign(watched, { state: status.state === 'unknown' ? null : status.state, since: status.since ?? null, reason: status.reason ?? null, shows: status.live?.built_at ?? null });
    if (watched.state === 'stopped' && before !== 'stopped') watched.dismissed = false;
    if (watched.state === 'online' && before !== 'online' && watched.since) toast(t('live.onlineToast', { time: timeOf(watched.since), titles: watched.titles }), false, true);
    onChange();
    drawBanner();
    // Also on `unknown`: the first build that names its commit may be the one this save started.
    if (['online', 'stopped'].includes(watched.state) || Date.now() > watched.until) return;
    watched.timer = setTimeout(check, Math.min(15, 3 * 2 ** watched.tries++) * 1000);
  }

  function retry() {
    if (!live) return;
    clearTimeout(live.timer);
    Object.assign(live, { state: null, tries: 0, until: Date.now() + LIVE_WATCH, dismissed: false });
    drawBanner();
    onChange();
    check();
  }

  // What stays saved, what the website shows meanwhile, and asking again once the cause is fixed.
  function drawBanner() {
    const show = live?.state === 'stopped' && !live.dismissed;
    banner.hidden = !show;
    if (!show) { banner.replaceChildren(); return; }
    banner.replaceChildren(el('span', { className: 've-banner-icon', ariaHidden: 'true' }, '!'),
      el('p', {}, el('strong', {}, stoppedText()), ' ', live.shows ? t('live.shows', { time: timeOf(live.shows) }) : t('live.showsEarlier')),
      Object.assign(button(t('live.retry'), null, retry, 've-tool'), { title: t('live.retryTitle') }),
      button(t('live.dismiss'), null, () => { live.dismissed = true; drawBanner(); }, 've-tool'));
  }

  // Not on the window's focus: it returns from the preview's frame on every click there.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });

  return {
    get state() { return live?.state ?? null; },
    get watching() { return !!live; },
    stoppedText,
    text() {
      if (!live?.state) return '';
      if (live.state === 'online') return live.since ? t('live.online', { time: timeOf(live.since) }) : '';
      return { publishing: t('live.publishing'), waiting: t('live.waiting'), stopped: t('live.stopped') }[live.state] ?? '';
    },
    watch(commit, titles) {
      if (!commit) return;
      clearTimeout(live?.timer);
      live = { commit, titles, state: null, until: Date.now() + LIVE_WATCH, tries: 0 };
      drawBanner();
      check();
    },
  };
}
