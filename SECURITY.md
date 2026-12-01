# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub:
[Report a vulnerability](https://github.com/frontierdsgn/werft/security/advisories/new) (Security
tab → "Report a vulnerability"). Do not open a public issue.

You get an acknowledgement within 7 days. We fix the problem in a private security advisory,
release the fix, publish the advisory and credit you unless you prefer otherwise.

## Supported versions

Only the latest minor release (the newest `v0.y.z` tag) receives security fixes. A fix ships as a
patch release of that minor (`v0.y.z+1`) without unrelated breaking changes, even when `main`
already holds some. It is a GitHub release, an npm version of `@frontierdsgn/werft` and, for a
vulnerability, a published security advisory that names the npm package and the patched version.

## How a fix reaches your site

The maintainers move the sites in the frontierdsgn organization. Any other site takes the update
itself:

- Depend on the npm package under the name `werft`, as in the README's
  [Install](README.md#install): `"werft": "npm:@frontierdsgn/werft@^0.y.z"`. That range takes the
  patch releases of the minor; `npm audit` reports advisories for the alias, and
  `npm install werft@npm:@frontierdsgn/werft@^0.y.z` moves the site to a fix.
- Let Dependabot or Renovate open the update, with werft excluded from any cooldown or minimum
  release age, so the fix arrives the day it is released and never as an older version. Dependabot
  (`.github/dependabot.yml`):

  ```yaml
  version: 2
  updates:
    - package-ecosystem: npm
      directory: /
      schedule:
        interval: daily
      cooldown:
        default-days: 7
        exclude: ["werft", "@frontierdsgn/werft"]
  ```

  Renovate (`renovate.json`):

  ```json
  { "packageRules": [{ "matchPackageNames": ["werft", "@frontierdsgn/werft"], "minimumReleaseAge": "0 days" }] }
  ```

  Whether Dependabot and Renovate read the `npm:` alias for version updates and alerts has not been
  tested with werft. Check it on GitHub under Insights → Dependency graph: the alias should be
  listed as `@frontierdsgn/werft`.
- Watch the releases: on [github.com/frontierdsgn/werft](https://github.com/frontierdsgn/werft),
  Watch → Custom → Releases. Published advisories are listed under
  [Security advisories](https://github.com/frontierdsgn/werft/security/advisories).

A site on a git tag (`"werft": "github:frontierdsgn/werft#v0.y.z"`) keeps working and moves with
`npm install werft@github:frontierdsgn/werft#vX.Y.Z`. Dependabot opens version updates for the
tag (exclude werft from the cooldown, or it may propose an older tag), but whether an advisory
raises an alert for a git dependency is not documented, so watch the releases.
