// Feature cli-check: `werft check` passes on the fixture site, fails with exit 1 and names the place
// after a broken link is added, and passes again once it is removed. Leaves the site as it was.
//   node journeys/cli-check.mjs <run-dir>
// The broken link is written into a copy of the site: the run's `werft dev` rebuilds the site itself
// on every file change, so only a copy shows whether `werft check` writes into the output.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { journey, expect } from './lib.mjs';

const j = await journey(process.argv[2], 'cli-check');
const copy = fs.mkdtempSync(path.join(path.dirname(j.run.site), 'cli-check-'));
fs.cpSync(j.run.site, copy, { recursive: true, verbatimSymlinks: true, filter: (from) => !from.includes(`${path.sep}.git`) });
const cli = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [path.join(j.run.checkout, 'bin/werft.js'), ...args], { cwd, encoding: 'utf8' });
  return { command: `werft ${args.join(' ')}`, cwd, status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const menus = path.join(copy, 'content/settings/menus.json');
const original = fs.readFileSync(menus, 'utf8');
// Every file of the copy's output directory with a hash of its content.
const output = path.join(copy, '_site');
const outputFiles = () => (fs.existsSync(output) ? fs.readdirSync(output, { recursive: true }) : []).filter((f) => fs.statSync(path.join(output, f)).isFile()).sort()
  .map((f) => `${f} ${crypto.createHash('sha256').update(fs.readFileSync(path.join(output, f))).digest('hex')}`);
try {
  await j.step('werft check passes on the site', async () => {
    const r = cli(j.run.site, 'check', '.');
    j.record('check-clean.json', r);
    expect(r.status === 0, `exit ${r.status}: ${r.stdout}${r.stderr}`);
  });
  const before = outputFiles();
  await j.step('a menu link to a missing page fails the check', async () => {
    const data = JSON.parse(original);
    data.main.items.push({ label: 'Fehlt', url: 'fehlt.html' });
    fs.writeFileSync(menus, `${JSON.stringify(data)}\n`);
    const r = cli(copy, 'check', '.');
    j.record('check-broken.json', r);
    const out = r.stdout + r.stderr;
    expect(r.status === 1 && out.includes('broken-link') && out.includes('fehlt.html') && out.includes('content/settings/menus.json'), `exit ${r.status}: ${out}`);
  });
  await j.step('the build output stayed as it was', async () => {
    const after = outputFiles();
    j.record('output-files.txt', `${after.length} files in _site, the same before and after: ${JSON.stringify(after) === JSON.stringify(before)}\n`);
    expect(before.length > 0 && JSON.stringify(after) === JSON.stringify(before) && !after.some((f) => fs.readFileSync(path.join(output, f.split(' ')[0]), 'utf8').includes('fehlt.html')),
      'werft check wrote into the output directory');
  });
} finally {
  fs.rmSync(copy, { recursive: true, force: true });
  await j.step('the site is as it was, the check passes on it', async () => {
    const r = cli(j.run.site, 'check', '.');
    j.record('check-restored.json', r);
    expect(r.status === 0, `exit ${r.status}`);
    expect(j.git('status', '--porcelain').trim() === '', `the site has uncommitted changes:\n${j.git('status', '--porcelain')}`);
  }).catch((e) => { process.exitCode = 1; console.error(e.message); });
  await j.done();
}
