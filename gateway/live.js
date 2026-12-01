// Whether a save is online: the commit of the build the site serves (its _werft/build.json) against
// the save and the branch head, and what the host says about the builds under way. One of these
// states:
//
//   online      the live build contains the save (since: when that build was made)
//   publishing  a build that contains it is under way
//   stopped     that build failed; reason: { kind: 'check' | 'deploy' | 'build' | null, job?, step?, url? }
//   waiting     not online, and the host cannot tell whether it is under way or stopped
//   unknown     the live build does not name its commit (built without git, or by an older werft),
//               and nothing is known to be under way or stopped
//
// live: { commit, built_at } of the live build, or null; reread() reads it again. head: { sha, date }
// of the branch. contains(a, b): whether commit a is b or an ancestor of it.
// progress({ commit, date, included, since?, latest? }): what the host knows about the build of
// `commit`, as { state: 'passed' | 'publishing' | 'stopped', reason? }, or null when it knows nothing.
// confirm: the live build counts only once its run passed (PHP web space, uploaded after it).
// due: a scheduled entry is due since the live build, so the live build does not include it yet;
// since: ISO timestamp of the newest due event (defaults to live.built_at).
export async function liveStatus({ save, head, live, reread, contains, progress = async () => null, confirm = false, due = false, since = null }) {
  const target = save ?? head.sha;
  const marked = /^[0-9a-f]{40,64}$/.test(live?.commit ?? '');
  const scheduled = due && marked && live.commit === head.sha;
  const included = !scheduled && marked && (target === live.commit || live.commit === head.sha || await contains(target, live.commit).catch(() => false));
  // The live commit when it contains the save; else the head, whose build brings the save.
  let known = await progress(included
    ? { commit: live.commit, included }
    : { commit: head.sha, date: head.date, included, ...(scheduled && { latest: true, since: since ?? live.built_at ?? null }) });
  // A later save failed: the save's own run may still put it live (it was the newest commit when
  // its deploy began).
  if (!included && known?.state === 'stopped' && save && save !== head.sha) {
    if ((await progress({ commit: save, included }))?.state === 'publishing') known = { state: 'publishing' };
    else {
      // Its run may have put it live since the live build was read.
      const again = await reread?.();
      if (again?.commit && again.commit !== live?.commit) return liveStatus({ save, head, live: again, contains, progress, confirm, due, since });
    }
  }
  const state = !marked ? (['publishing', 'stopped'].includes(known?.state) ? known.state : 'unknown')
    : included ? (['publishing', 'stopped'].includes(known?.state) ? known.state : known?.state === 'passed' || !confirm ? 'online' : 'waiting')
      : known?.state === 'passed' ? 'publishing' : known?.state ?? 'waiting';
  return {
    state, live: marked ? { commit: live.commit, built_at: live.built_at ?? null } : null, head: head.sha,
    ...(state === 'online' && { since: live.built_at ?? null }), ...(state === 'stopped' && known?.reason && { reason: known.reason }),
  };
}

// A run that has not been created yet this soon after its commit counts as under way.
const STARTING = 2 * 60 * 1000;
const FAILED = ['failure', 'timed_out', 'startup_failure'];

// progress() for a site deployed by its GitHub Actions workflow (WERFT_DEPLOY_WORKFLOW), from the
// workflow's runs for the commit on the production branch: one passed, else one still going (or,
// given the commit's date, not created yet), else one failed, with its first failed job and step.
// With `latest` (a scheduled entry due since `since`, or a live commit whose later upload failed),
// the newest run since `since` decides instead of an earlier passed run.
export function workflowProgress({ storage, workflow, branch, now = () => Date.now() }) {
  const stopped = async (run) => {
    const where = await storage.failure(run.id).catch(() => null);
    return { state: 'stopped', reason: { kind: !where?.job ? null : where.job === 'deploy' ? 'deploy' : 'check', job: where?.job ?? null, step: where?.step ?? null, url: run.url ?? null } };
  };
  return async ({ commit, date, since, latest = false }) => {
    const all = await storage.runs(workflow, commit, branch);
    const sinceMs = since ? Date.parse(since) : NaN;
    const runs = Number.isNaN(sinceMs) ? all : all.filter((r) => !r.createdAt || Date.parse(r.createdAt) >= sinceMs);
    if (latest) {
      const recent = runs.find((r) => r.status !== 'completed' || r.conclusion === 'success' || FAILED.includes(r.conclusion));
      if (!recent) return !all.length && date && now() - Date.parse(date) < STARTING ? { state: 'publishing' } : null;
      if (recent.conclusion === 'success') return { state: 'passed' };
      if (recent.status !== 'completed') return { state: 'publishing' };
      return stopped(recent);
    }
    if (runs.some((r) => r.conclusion === 'success')) return { state: 'passed' };
    if (runs.some((r) => r.status !== 'completed')) return { state: 'publishing' };
    const failed = runs.find((r) => FAILED.includes(r.conclusion));
    if (failed) return stopped(failed);
    return !runs.length && date && now() - Date.parse(date) < STARTING ? { state: 'publishing' } : null;
  };
}
