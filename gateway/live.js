// Whether a save is online: the commit of the build the host serves (its _werft/build.json) against
// the save and the branch head, and, while the save is not online, what the host says about the
// build that will bring it. One of these states:
//
//   online      the live build contains the save (since: when that build was made)
//   publishing  a build that contains it is under way
//   stopped     that build failed; reason: { kind: 'check' | 'deploy' | 'build' | null, job?, step?, url? }
//   waiting     not online, and the host cannot tell whether it is under way or stopped
//   unknown     the live build does not name its commit (built without git, or by an older werft)
//
// live: { commit, built_at } of the live build, or null. head: { sha, date } of the branch.
// contains(a, b): whether commit a is b or an ancestor of it. progress({ commit, date, included }):
// what the host knows about the build of `commit` (the live one when it contains the save, else the
// head, whose build brings the save), as { state, reason? }, or null when it knows nothing.
export async function liveStatus({ save, head, live, contains, progress }) {
  if (!/^[0-9a-f]{40,64}$/.test(live?.commit ?? '')) return { state: 'unknown', live: null, head: head.sha };
  const target = save ?? head.sha;
  const included = target === live.commit || live.commit === head.sha || await contains(target, live.commit).catch(() => false);
  const known = await progress?.(included ? { commit: live.commit, included } : { commit: head.sha, date: head.date, included });
  const state = known?.state ?? (included ? 'online' : 'waiting');
  return { state, live: { commit: live.commit, built_at: live.built_at ?? null }, head: head.sha, ...(state === 'online' && { since: live.built_at ?? null }), ...(known?.reason && { reason: known.reason }) };
}

// A run that has not been created yet this soon after its commit counts as under way.
const STARTING = 2 * 60 * 1000;

// progress() for a site deployed by its GitHub Actions workflow (WERFT_DEPLOY_WORKFLOW): the
// workflow's runs for the commit. For the live commit a run still going (a step after the upload,
// such as `werft publish` to web space) or failed counts; for the head, any run.
export function workflowProgress({ storage, workflow, now = () => Date.now() }) {
  return async ({ commit, date, included }) => {
    const runs = await storage.runs(workflow, commit);
    if (included && (!runs.length || runs.some((r) => r.conclusion === 'success'))) return null;
    if (runs.some((r) => r.status !== 'completed')) return { state: 'publishing' };
    const failed = runs.find((r) => ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion));
    if (failed) {
      const where = await storage.failure(failed.id).catch(() => null);
      return { state: 'stopped', reason: { kind: !where?.job ? null : where.job === 'deploy' ? 'deploy' : 'check', job: where?.job ?? null, step: where?.step ?? null, url: failed.url ?? null } };
    }
    if (included) return null;
    if (runs.some((r) => r.conclusion === 'success')) return { state: 'publishing' };
    return !runs.length && date && now() - Date.parse(date) < STARTING ? { state: 'publishing' } : null;
  };
}
