// `werft init [dir] [--project <name>]`: writes a minimal werft site that builds, checks and
// deploys as it is, never overwriting an existing file.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const PACKAGE_JSON = path.resolve(fileURLToPath(import.meta.url), '../../package.json');
const PROJECT_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

// Valid single-color grayscale PNG (8-bit, color type 0), used for the neutral example image so
// `ctx.img()`, `imageSize()` and `sharp` variants work out of the box without shipping an asset.
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([len, name, data, crc]);
}

function solidPng(width, height, shade = 229) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const row = Buffer.alloc(width + 1, shade);
  row[0] = 0; // filter type: none
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function defaultProjectName(dir) {
  const slug = path.basename(path.resolve(dir)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return PROJECT_PATTERN.test(slug) ? slug : 'werft-site';
}

export function validateProjectName(name) {
  const value = String(name ?? '').trim();
  if (!PROJECT_PATTERN.test(value)) {
    throw new Error(`Invalid project name "${value}": use lowercase letters, digits and hyphens.`);
  }
  return value;
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
// Built via a helper so package.test.js's static import scanner does not treat the generated
// site's relative imports as imports of this package.
const importLine = (what, spec) => `import ${what} from '${spec}';`;

function packageJson(project, pkg) {
  return json({
    name: project,
    private: true,
    type: 'module',
    scripts: {
      build: 'werft build',
      dev: 'werft dev',
      gate: 'werft check',
    },
    dependencies: {
      werft: `npm:${pkg.name}@^${pkg.version}`,
    },
  });
}

function werftConfig() {
  return `export default {
  name: 'Meine Website',
  theme: './theme/index.js',
  content: 'content',
  mediaDirs: ['assets/img'],
  output: '_site',
};
`;
}

function gitignore() {
  return `node_modules/
_site/
_site.*
.env*
.DS_Store
`;
}

function themeIndex() {
  return `import { fields } from 'werft';

const { string, markdown, picture, relation, optional, organization } = fields;

function menuList(items, ctx) {
  if (!items?.length) return ctx.html\`\`;
  return ctx.html\`<ul>\${items.map((item) => ctx.html\`<li>
    <a href="\${ctx.url(item.url)}"\${item.new_window ? ctx.raw(' target="_blank" rel="noopener"') : ''}>\${item.label}</a>
    \${menuList(item.items, ctx)}
  </li>\`)}</ul>\`;
}

export default {
  staticDir: 'theme/static',
  menus: {
    main: 'Hauptmenü',
  },
  settingsFields: [
    organization(),
  ],
  formFields: [
    string('title', 'Titel'),
    optional(string('button', 'Text der Schaltfläche')),
  ],
  blocks: {
    text: {
      label: 'Text',
      fields: [
        optional(string('heading', 'Überschrift')),
        markdown('body', 'Text'),
      ],
      render: (section, ctx) => ctx.html\`<section>
        \${section.heading ? ctx.html\`<h2>\${section.heading}</h2>\` : ''}
        \${ctx.md(section.body)}
      </section>\`,
    },
    image: {
      label: 'Bild',
      fields: [
        picture('image', 'Bild'),
      ],
      render: (section, ctx) => {
        if (!section.image?.src) return ctx.html\`\`;
        return ctx.html\`<figure>
          \${ctx.img(section.image, { sizes: '(min-width: 48em) 48rem, 100vw' })}
          \${section.image.caption ? ctx.html\`<figcaption>\${section.image.caption}</figcaption>\` : ''}
        </figure>\`;
      },
    },
    form: {
      label: 'Formular',
      fields: [
        optional(string('heading', 'Überschrift')),
        relation('form', 'Formular', 'forms'),
      ],
      render: (section, ctx) => {
        const form = ctx.form(section.form);
        if (!form) return ctx.html\`\`;
        return ctx.html\`<section>
          \${section.heading ? ctx.html\`<h2>\${section.heading}</h2>\` : ''}
          <form method="post" action="/api/werft/forms/\${section.form}" aria-label="\${form.title || section.form}">
            <label>Name <input name="name" type="text" autocomplete="name" required></label>
            <label>E-Mail <input name="email" type="email" autocomplete="email" required></label>
            <label>Nachricht <textarea name="nachricht" rows="5" required></textarea></label>
            <input name="_gotcha" tabindex="-1" autocomplete="off" hidden>
            <input name="_lang" type="hidden" value="\${ctx.lang}">
            <button type="submit">\${form.button || 'Absenden'}</button>
          </form>
        </section>\`;
      },
    },
  },
  renderPage(page, ctx) {
    const menu = ctx.menu('main');
    const title = ctx.settings.title || ctx.site.name;
    return ctx.html\`<!doctype html>
<html lang="\${ctx.lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  \${ctx.head()}
  <link rel="stylesheet" href="\${ctx.asset('style.css')}">
</head>
<body>
  <header>
    <a class="site-title" href="\${ctx.url('')}">\${title}</a>
    <nav aria-label="\${menu.label || 'Hauptmenü'}">\${menuList(menu.items, ctx)}</nav>
  </header>
  <main>
    <h1>\${page.title}</h1>
    \${ctx.blocks(page.sections)}
  </main>
  <footer>
    <p>\${title}</p>
  </footer>
</body>
</html>\`;
  },
};
`;
}

function themeCss() {
  return `*, *::before, *::after { box-sizing: border-box; }
body { font-family: system-ui, sans-serif; line-height: 1.6; max-width: 48rem; margin: 0 auto; padding: 1.5rem; }
header, footer { padding: 1rem 0; }
header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 1rem; border-bottom: 1px solid #ddd; }
footer { margin-top: 3rem; border-top: 1px solid #ddd; }
nav ul { display: flex; flex-wrap: wrap; gap: 1rem; list-style: none; margin: 0; padding: 0; }
main { margin-top: 2rem; }
figure { margin: 1.5rem 0; }
img { max-width: 100%; height: auto; display: block; }
form { display: grid; gap: 1rem; max-width: 32rem; }
label { display: grid; gap: 0.25rem; }
input, textarea, button { font: inherit; padding: 0.5rem; }
button { justify-self: start; padding: 0.5rem 1rem; }
`;
}

function cloudflareFunction() {
  return [
    importLine('{ pagesFunction }', 'werft/cloudflare'),
    importLine('site', '../../../werft.config.js'),
    importLine('theme', '../../../theme/index.js'),
    '',
    'export const onRequest = pagesFunction({ site, theme });',
    '',
  ].join('\n');
}

function gateWorkflow(project) {
  return `# The gate on every push to main and every pull request; a push to main deploys once it passed,
# as does a start by scheduled publishing (WERFT_DEPLOY_WORKFLOW).
name: gate
on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: gate-\${{ github.event.pull_request.number || github.sha }}
  cancel-in-progress: \${{ github.event_name == 'pull_request' }}
jobs:
  gate:
    name: gate
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 22
          cache: npm
      - run: npm ci --no-audit --no-fund
      - run: npm run gate
  deploy:
    needs: gate
    if: github.event_name != 'pull_request' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    environment: production
    # One deploy at a time, the others queue in order.
    concurrency:
      group: deploy-production
      cancel-in-progress: false
      queue: max
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 22
          cache: npm
      - run: npm ci --no-audit --no-fund
      - run: npm run build
      # Only the newest commit on main deploys: an older one whose gate finished late would
      # otherwise roll production back.
      - id: main
        run: echo "sha=$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)" >> "$GITHUB_OUTPUT"
        env:
          GH_TOKEN: \${{ github.token }}
      # From the site's root, so Wrangler compiles functions/ (the gateway) with the build.
      - if: steps.main.outputs.sha == github.sha
        run: npx wrangler pages deploy _site --project-name ${project} --branch main --commit-hash "$GITHUB_SHA"
        env:
          CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: \${{ vars.CLOUDFLARE_ACCOUNT_ID }}
`;
}

function skeletonFiles(project, pkg) {
  return [
    ['package.json', packageJson(project, pkg)],
    ['werft.config.js', werftConfig()],
    ['.gitignore', gitignore()],
    ['theme/index.js', themeIndex()],
    ['theme/static/style.css', themeCss()],
    ['assets/img/beispiel.png', solidPng(800, 450)],
    ['content/pages/index.json', json({
      title: 'Start',
      status: 'published',
      sections: [
        {
          type: 'text',
          heading: 'Willkommen',
          body: 'Diese Website wurde mit werft eingerichtet. Inhalte lassen sich in der Redaktion unter `/admin/` bearbeiten.',
        },
        {
          type: 'image',
          image: {
            src: 'assets/img/beispiel.png',
            alt: 'Neutrales Beispielbild',
            caption: 'Beispielbild – in der Redaktion ersetzbar.',
          },
        },
      ],
    })],
    ['content/pages/kontakt.json', json({
      title: 'Kontakt',
      status: 'published',
      sections: [
        {
          type: 'text',
          body: 'Schreiben Sie uns eine Nachricht über das Formular.',
        },
        {
          type: 'form',
          heading: 'Nachricht senden',
          form: 'kontakt',
        },
      ],
    })],
    ['content/pages/404.json', json({
      title: 'Seite nicht gefunden',
      status: 'published',
      sections: [
        {
          type: 'text',
          body: 'Diese Seite gibt es nicht. [Zur Startseite](index.html).',
        },
      ],
    })],
    ['content/forms/kontakt.json', json({
      title: 'Kontakt',
      button: 'Nachricht senden',
      receive: true,
      thanks: 'Vielen Dank, Ihre Nachricht ist angekommen.',
    })],
    ['content/settings/site.json', json({
      title: 'Meine Website',
      lang: 'de',
      search_visibility: 'index',
    })],
    ['content/settings/menus.json', json({
      main: {
        label: 'Hauptmenü',
        items: [
          { label: 'Start', url: 'index.html' },
          { label: 'Kontakt', url: 'kontakt.html' },
        ],
      },
    })],
    ['content/settings/redirects.json', json({
      redirects: [],
    })],
    ['functions/api/werft/[[path]].js', cloudflareFunction()],
    ['.github/workflows/gate.yml', gateWorkflow(project)],
  ];
}

export async function initSite({ dir = '.', project }) {
  const root = path.resolve(dir);
  const projectName = validateProjectName(project ?? defaultProjectName(root));
  const pkg = JSON.parse(await fs.readFile(PACKAGE_JSON, 'utf8'));
  const created = [];
  const skipped = [];
  for (const [rel, content] of skeletonFiles(projectName, pkg)) {
    const target = path.join(root, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      await fs.writeFile(target, content, { flag: 'wx' });
      created.push(rel);
    } catch (error) {
      if (error.code === 'EEXIST') skipped.push(rel);
      else throw error;
    }
  }
  return { root, project: projectName, created, skipped };
}

export function nextSteps({ dir = '.', project }) {
  const enter = dir !== '.' ? `cd ${dir} && ` : '';
  return `Next steps:
  1. Install dependencies and run the gate:
     ${enter}npm install && npm run gate
  2. Add the first administrator and commit the site to git:
     npx werft user add you@example.org
     git init -b main && git add -A && git commit -m "Initial site"
  3. Start locally:
     npm run dev
     Site: http://127.0.0.1:8787/   Admin: http://127.0.0.1:8787/admin/
  4. Cloudflare Pages deployment (optional):
     - Add Wrangler for deploys: npm install --save-dev wrangler
     - Create Cloudflare Pages project "${project}", turn off automatic production branch
       deployments, and exclude branches werft-submissions and werft-sessions from previews
     - Set Pages environment variables/secrets: WERFT_SECRET (npx werft secret), WERFT_REPO,
       GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY (or GITHUB_TOKEN), optional WERFT_DEPLOY_WORKFLOW=gate.yml
     - Install the werft-cms GitHub App on the repository (or configure a fine-grained token)
     - Create GitHub environment "production" (branch main) with secret CLOUDFLARE_API_TOKEN
       and variable CLOUDFLARE_ACCOUNT_ID`;
}
