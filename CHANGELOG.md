# Changelog

## [0.13.0](https://github.com/frontierdsgn/werft/compare/v0.12.0...v0.13.0) (2027-01-01)


### Features

* **theme:** let a theme keep the structure of its pages to administrators ([#267](https://github.com/frontierdsgn/werft/issues/267)) ([7bc88c2](https://github.com/frontierdsgn/werft/commit/7bc88c2ad53750a15e2ab824b9422b5911aacc10))

## [0.12.0](https://github.com/frontierdsgn/werft/compare/v0.11.0...v0.12.0) (2026-12-23)


### Features

* **theme:** add an announcement editors switch on and off ([#262](https://github.com/frontierdsgn/werft/issues/262)) ([8176015](https://github.com/frontierdsgn/werft/commit/817601522586ac933e5ca3b5fa25948d3a64e44a))

## [0.11.0](https://github.com/frontierdsgn/werft/compare/v0.10.1...v0.11.0) (2026-12-22)


### Features

* **editor:** introduce context-aware modules, revision restore and reliable saves ([#260](https://github.com/frontierdsgn/werft/issues/260)) ([58c9cae](https://github.com/frontierdsgn/werft/commit/58c9caec58f18800661c99b1467c7a5a03f65b47))

## [0.10.1](https://github.com/frontierdsgn/werft/compare/v0.10.0...v0.10.1) (2026-12-01)


### Bug Fixes

* **editor:** show the section's fields at the top of the panel on "Abschnitt bearbeiten" ([#247](https://github.com/frontierdsgn/werft/issues/247)) ([261b03f](https://github.com/frontierdsgn/werft/commit/261b03f0622ec801249d41ff05ce51a1b311af0b))

## [0.10.0](https://github.com/frontierdsgn/werft/compare/v0.9.0...v0.10.0) (2026-12-01)


### Features

* **editor:** say what changed before saving and mark it ([#243](https://github.com/frontierdsgn/werft/issues/243)) ([a197cfa](https://github.com/frontierdsgn/werft/commit/a197cfabb5977f24d42570576bf2fe3a0d1b9498))

## [0.9.0](https://github.com/frontierdsgn/werft/compare/v0.8.0...v0.9.0) (2026-12-01)


### Features

* **admin:** name pages as the navigation does and add new pages to it ([#242](https://github.com/frontierdsgn/werft/issues/242)) ([9c1ef0f](https://github.com/frontierdsgn/werft/commit/9c1ef0f9080f6712c2b1eed3e1bd191fc90a9504))

## [0.8.0](https://github.com/frontierdsgn/werft/compare/v0.7.0...v0.8.0) (2026-12-01)


### Features

* **admin:** show the password on the sign-in form ([#239](https://github.com/frontierdsgn/werft/issues/239)) ([789cfa2](https://github.com/frontierdsgn/werft/commit/789cfa2a8ab2fe772ee87eb83018622ff81f48b8))


### Bug Fixes

* **admin:** keep a list entry's toolbar open while the pointer moves to it ([#241](https://github.com/frontierdsgn/werft/issues/241)) ([51621e9](https://github.com/frontierdsgn/werft/commit/51621e9d6aeff1fcd25773f1e0cbe2cb624fae73))

## [0.7.0](https://github.com/frontierdsgn/werft/compare/v0.6.0...v0.7.0) (2026-12-01)


### ⚠ BREAKING CHANGES

* The npm package is `@phaseonebig/werft`. Install with `"werft": "npm:@phaseonebig/werft@^0.7.0"`, or keep installing from the git tag `github:frontierdsgn/werft#vX.Y.Z`.
* **gateway:** Send base64 `content` as a string on create and update. Use `from_path` only on update, with the current source SHA. Keep JSON control bodies within 64 KiB, passwords within 1024 UTF-8 bytes, and `/file-contents` batches to 200 distinct paths. Collection write permissions apply only to direct `.json` files. Use GET on read routes, with HEAD also supported for raw files. User names must be nonempty, single-line and at most 100 characters. New accounts and password-reset requests require valid email addresses. Commit messages must be nonempty and free of control characters. JSON forms keep strings and string array elements, convert booleans to text, and treat numbers and objects as empty.
* **editor:** one surface for page and content, in the Bühne look ([#226](https://github.com/frontierdsgn/werft/issues/226))
* **gateway:** The file API (`POST /api/werft/api/v1/repos/<owner>/<repo>/contents`) now refuses an `update`, or a `delete` of a file outside the media directories, that has no `sha` (the blob SHA of the version the client read), answering 409 "Der Stand hat sich inzwischen geändert. Bitte neu laden." instead of overwriting. werft's own editor already sends the SHA, so sites using it need no change. Scripts or other clients that save through the gateway must read the SHA from `git/trees/<branch>` or `file-contents` and send it. Malformed JSON bodies, request paths and history parameters now get 400 instead of 500. A non-list `files`, an unknown `operation`, invalid base64 and file/folder collisions get 422. An unchanged save on local git storage now creates an empty commit, as on GitHub.
* **forms:** take submissions only where a form opts in, redirect only within the site, guard the CSV ([#106](https://github.com/frontierdsgn/werft/issues/106))
* every page's and post's address changes to a folder (kontakt/ instead of kontakt.html); the old addresses redirect with 301. Themes must build every path to assets and media with ctx.url(), ctx.asset() or ctx.img(), since pages now sit in folders. `urls: 'html'` in werft.config.js keeps the old addresses. Fixes #58

### Features

* add consent-gated third-party embeds ([#189](https://github.com/frontierdsgn/werft/issues/189)) ([6d022e1](https://github.com/frontierdsgn/werft/commit/6d022e1714ff2c32a11da952812f7ed50c4ade01))
* add page templates and section rules ([#191](https://github.com/frontierdsgn/werft/issues/191)) ([c7cc237](https://github.com/frontierdsgn/werft/commit/c7cc2376eb32a4790f55835a3b7755fbe703b7af))
* add special opening hours and business details to organization ([#177](https://github.com/frontierdsgn/werft/issues/177)) ([2474564](https://github.com/frontierdsgn/werft/commit/2474564f62506a5172f65ac826ef450cb76ccaad))
* **admin:** texts per locale, German first ([#95](https://github.com/frontierdsgn/werft/issues/95)) ([a01b5cc](https://github.com/frontierdsgn/werft/commit/a01b5cc613eaee11d75d88686d23492cc5d9749d))
* **admin:** the admin in English, chosen per user ([#98](https://github.com/frontierdsgn/werft/issues/98)) ([22b4275](https://github.com/frontierdsgn/werft/commit/22b4275b098241b76f20c9cbb2e5eaead8cf38ef))
* **build:** HTTPS redirect and security headers for web space and Cloudflare Pages ([#107](https://github.com/frontierdsgn/werft/issues/107)) ([48a7a56](https://github.com/frontierdsgn/werft/commit/48a7a56054871ed064f0eda34253da78d10c0c81))
* check rendered pages for accessibility issues ([#181](https://github.com/frontierdsgn/werft/issues/181)) ([3188f16](https://github.com/frontierdsgn/werft/commit/3188f16734a6e98d95c08bc5de7610a0f8ea760c))
* **check:** validate content against the theme schema ([#175](https://github.com/frontierdsgn/werft/issues/175)) ([feb032b](https://github.com/frontierdsgn/werft/commit/feb032b51e95b6bf20310c23bb1d44d43dd64177))
* clean page addresses and pages below a parent page ([#97](https://github.com/frontierdsgn/werft/issues/97)) ([e1e704a](https://github.com/frontierdsgn/werft/commit/e1e704afc84159600d9396dbcf169c2a627149aa))
* **cli:** add werft init to scaffold a working site ([#192](https://github.com/frontierdsgn/werft/issues/192)) ([3a76530](https://github.com/frontierdsgn/werft/commit/3a7653071c08e6f5cbed0b3aed6b4b55819ddaa6))
* **dev:** rebuild and refresh on source changes ([#176](https://github.com/frontierdsgn/werft/issues/176)) ([c6340a0](https://github.com/frontierdsgn/werft/commit/c6340a01ebdbe559614ec174c6020270c0e836c4))
* **editor:** add help and site contact details ([#180](https://github.com/frontierdsgn/werft/issues/180)) ([f996406](https://github.com/frontierdsgn/werft/commit/f996406d04383007c51ee86500236f335fa5d444))
* **editor:** choose links in a dialog instead of typing an address ([#187](https://github.com/frontierdsgn/werft/issues/187)) ([d4425a4](https://github.com/frontierdsgn/werft/commit/d4425a45d67095890c86db75a3117f7083823f55))
* **editor:** one surface for page and content, in the Bühne look ([#226](https://github.com/frontierdsgn/werft/issues/226)) ([36119bf](https://github.com/frontierdsgn/werft/commit/36119bf4ccd75fb481ae485ec9affd23c5d42fc8))
* **editor:** show whether the last save is online ([#174](https://github.com/frontierdsgn/werft/issues/174)) ([5081288](https://github.com/frontierdsgn/werft/commit/50812886e4047f001d7fe8b183984a15c5227546))
* **editor:** support editing on a phone ([#194](https://github.com/frontierdsgn/werft/issues/194)) ([d7424e3](https://github.com/frontierdsgn/werft/commit/d7424e3012ac3ec222392936f38a2cce6075b785))
* enforce field limits in the editor and in werft check ([#190](https://github.com/frontierdsgn/werft/issues/190)) ([1a45af8](https://github.com/frontierdsgn/werft/commit/1a45af8d0f26d06c8b573724ad9973b990318d54))
* **forms:** add default form fields and rendering helpers ([#193](https://github.com/frontierdsgn/werft/issues/193)) ([0aa8cc3](https://github.com/frontierdsgn/werft/commit/0aa8cc3f01e14631fb673988d7c63e8de357ea1c))
* **forms:** send submissions by email without storing them ([#182](https://github.com/frontierdsgn/werft/issues/182)) ([c53fe3b](https://github.com/frontierdsgn/werft/commit/c53fe3b90cb1f55d8b69be7fddfb990ecce0646d))
* **gateway:** e-mail administrators when a save or scheduled entry did not go live ([#188](https://github.com/frontierdsgn/werft/issues/188)) ([9e3dd68](https://github.com/frontierdsgn/werft/commit/9e3dd6883beef462441abc7aeb2f817e5bccef7f))
* hide entries, patterns and sections after an end date ([#178](https://github.com/frontierdsgn/werft/issues/178)) ([dd9fe95](https://github.com/frontierdsgn/werft/commit/dd9fe957c8c603e232a997e60a99f953d9463c7b))
* let a theme open chosen settings and menus to editors ([#185](https://github.com/frontierdsgn/werft/issues/185)) ([82a2bfe](https://github.com/frontierdsgn/werft/commit/82a2bfe65099853b1b89e61c1e1c5e9b4346c4b3))
* manage documents and downloads in the editor ([#173](https://github.com/frontierdsgn/werft/issues/173)) ([af6babb](https://github.com/frontierdsgn/werft/commit/af6babbc64142f8644d9f85834ceb983161712bb))
* publish to npm as @frontierdsgn/werft and support patch releases from a release branch ([#183](https://github.com/frontierdsgn/werft/issues/183)) ([096b43e](https://github.com/frontierdsgn/werft/commit/096b43e1f262536b00a64d371e153d8039491979))
* several post types, taxonomies with listing pages, and pagination ([#99](https://github.com/frontierdsgn/werft/issues/99)) ([70aa136](https://github.com/frontierdsgn/werft/commit/70aa136849103a4603a0de4d6e3cd044e85c5a79))
* smoke-check a site gateway before updating werft ([#196](https://github.com/frontierdsgn/werft/issues/196)) ([77056bd](https://github.com/frontierdsgn/werft/commit/77056bdedc77a57afe3f78f2964aefb7e96486ab))
* structured data for post types and blocks ([#184](https://github.com/frontierdsgn/werft/issues/184)) ([e121d89](https://github.com/frontierdsgn/werft/commit/e121d898088e0a04dfa62414eb39e28862fe9c77))
* support menu sub-items ([#179](https://github.com/frontierdsgn/werft/issues/179)) ([08ff6db](https://github.com/frontierdsgn/werft/commit/08ff6dbd184fafd6df14d90dc8c65f315b1f3d27))


### Bug Fixes

* align Node routing and scheduled publishing with supported hosts ([#205](https://github.com/frontierdsgn/werft/issues/205)) ([b53b0f7](https://github.com/frontierdsgn/werft/commit/b53b0f7e2843da40fca5d8bc7dbb5aa4e7338e1a))
* build, check and form findings from the QA round ([#229](https://github.com/frontierdsgn/werft/issues/229)) ([f7df7ab](https://github.com/frontierdsgn/werft/commit/f7df7abc890d558dc3bc35a51b2b2d86f0165f5a))
* **build:** refuse an output folder that contains the site ([#201](https://github.com/frontierdsgn/werft/issues/201)) ([31c2e91](https://github.com/frontierdsgn/werft/commit/31c2e91aa1cf068624171f010797115be7aa2a36))
* **build:** skip a broken link in the static files instead of dropping them all ([#105](https://github.com/frontierdsgn/werft/issues/105)) ([1e2c47f](https://github.com/frontierdsgn/werft/commit/1e2c47fd434f4d3e2efbe421963c361d1454e058))
* **cli:** count build warnings in werft check ([#197](https://github.com/frontierdsgn/werft/issues/197)) ([4511cd1](https://github.com/frontierdsgn/werft/commit/4511cd1f67cdeb2eae28a92544a75932969a43b2))
* **cli:** honor --out in dev and serve ([#200](https://github.com/frontierdsgn/werft/issues/200)) ([ede0fde](https://github.com/frontierdsgn/werft/commit/ede0fde083b59467533f48e1dd03fee549e449d7))
* constrain Node redirects and request bodies ([#206](https://github.com/frontierdsgn/werft/issues/206)) ([0183631](https://github.com/frontierdsgn/werft/commit/018363112a5475cc524aec57cb0381cb252ab8bc))
* detect redirect loops in werft check ([#199](https://github.com/frontierdsgn/werft/issues/199)) ([c5a1013](https://github.com/frontierdsgn/werft/commit/c5a1013f76a6acaf2d48007dbccb6211cd6981ed))
* **editor:** findings from the QA round on the Bühne editor ([#233](https://github.com/frontierdsgn/werft/issues/233)) ([d4703d8](https://github.com/frontierdsgn/werft/commit/d4703d8f41c58fb50cce8abeee05aac83dbc62a2))
* **editor:** hide the "Abgelaufen" badge on sections that are not expired ([#186](https://github.com/frontierdsgn/werft/issues/186)) ([7f4146b](https://github.com/frontierdsgn/werft/commit/7f4146b29c5903acaf5f450237e7ccebba1b2dea))
* **editor:** keep overlay frames on their elements while the preview scrolls ([#234](https://github.com/frontierdsgn/werft/issues/234)) ([b6fc11f](https://github.com/frontierdsgn/werft/commit/b6fc11fede904adca924abe2c87c597b8f8368bf))
* **editor:** keep preview hover aligned during scrolling ([#235](https://github.com/frontierdsgn/werft/issues/235)) ([356f3cd](https://github.com/frontierdsgn/werft/commit/356f3cd8868c48f666d4f7d422fee8cf8010dfc8))
* **editor:** one overlay layer that scrolls with the page ([#236](https://github.com/frontierdsgn/werft/issues/236)) ([30447ad](https://github.com/frontierdsgn/werft/commit/30447ad8b86cb16e0e096eb21e76ef37b7b64708))
* enforce post permissions for contributors and authors ([#204](https://github.com/frontierdsgn/werft/issues/204)) ([34fff15](https://github.com/frontierdsgn/werft/commit/34fff159c83775d9e71d323fa48520ae8eda38d1))
* **forms:** take submissions only where a form opts in, redirect only within the site, guard the CSV ([#106](https://github.com/frontierdsgn/werft/issues/106)) ([10ed44e](https://github.com/frontierdsgn/werft/commit/10ed44ecabf5f0496d12f9bc3433e458baf7b6dd))
* **forms:** validate submissions and deletion requests ([#207](https://github.com/frontierdsgn/werft/issues/207)) ([3bd1e4f](https://github.com/frontierdsgn/werft/commit/3bd1e4f3eec2e2541c471bc170843707db439056))
* **gateway:** accept file paths in one spelling only ([#212](https://github.com/frontierdsgn/werft/issues/212)) ([fbbb3ed](https://github.com/frontierdsgn/werft/commit/fbbb3eda8a1a55a0647895bfe0b5ce9d2d40f7d9))
* **gateway:** findings from the QA round ([#231](https://github.com/frontierdsgn/werft/issues/231)) ([0025427](https://github.com/frontierdsgn/werft/commit/00254278de4951e26852e69dd7cac5797086e03d))
* **gateway:** validate requests and guard saves against stale edits ([#208](https://github.com/frontierdsgn/werft/issues/208)) ([3657a53](https://github.com/frontierdsgn/werft/commit/3657a53b5de482555347cf065b55f4bae1598f2d))
* **html:** escape apostrophes and check URLs in single-quoted attributes ([#237](https://github.com/frontierdsgn/werft/issues/237)) ([308680b](https://github.com/frontierdsgn/werft/commit/308680bef6b2618b51d8c8ea6f78884c621e61eb))
* make werft smoke handle real checkout layouts ([#210](https://github.com/frontierdsgn/werft/issues/210)) ([5b77713](https://github.com/frontierdsgn/werft/commit/5b77713eba35bcd1477249668b61155d94bf1518))
* **php:** refuse PHP configuration files and keep done from claiming foreign files ([#102](https://github.com/frontierdsgn/werft/issues/102)) ([fdc9b85](https://github.com/frontierdsgn/werft/commit/fdc9b8574338704dd30a503e1d1597f0469d6b80))
* **publish:** keep a restricted OPcache from breaking the PHP reply ([#224](https://github.com/frontierdsgn/werft/issues/224)) ([06a6e26](https://github.com/frontierdsgn/werft/commit/06a6e26fba0497d261f416d550452530d2241fcc))
* refresh gateway settings and tolerate missing build metadata ([#209](https://github.com/frontierdsgn/werft/issues/209)) ([f1b5eda](https://github.com/frontierdsgn/werft/commit/f1b5eda218cc164eca4a7738650a2d68779a25bb))
* refresh the PHP publish manifest after writes ([#202](https://github.com/frontierdsgn/werft/issues/202)) ([217dcf3](https://github.com/frontierdsgn/werft/commit/217dcf36a000cd35bafe0935ad7aebf9212cb772))
* report invalid dates without field limits ([#198](https://github.com/frontierdsgn/werft/issues/198)) ([71d928b](https://github.com/frontierdsgn/werft/commit/71d928b82a9f4179cddca938073cf74086daf22a))
* **update-sites:** hold back breaking upgrades ([#172](https://github.com/frontierdsgn/werft/issues/172)) ([d53c0d9](https://github.com/frontierdsgn/werft/commit/d53c0d9f9156bd7bb909525b18dc1aa645a1ea2f))
* validate AVIF uploads and honor theme settings overrides ([#211](https://github.com/frontierdsgn/werft/issues/211)) ([40f7ec2](https://github.com/frontierdsgn/werft/commit/40f7ec27549c1c708cc52da250231dfe4fd91339))
* validate user changes and handle session edge cases ([#203](https://github.com/frontierdsgn/werft/issues/203)) ([adc5b73](https://github.com/frontierdsgn/werft/commit/adc5b73add34e1067d113a3e2da8f1f3cf3c8907))


### Miscellaneous Chores

* publish to npm as @phaseonebig/werft ([#238](https://github.com/frontierdsgn/werft/issues/238)) ([93c7c5e](https://github.com/frontierdsgn/werft/commit/93c7c5e563b650f83feab053b1644507ae4ea8d0))

## [0.6.0](https://github.com/frontierdsgn/werft/compare/v0.5.0...v0.6.0) (2026-10-24)


### ⚠ BREAKING CHANGES

* werft no longer supports Node 20; sites and build hosts need Node 22 or newer. (Cloudflare Pages builds already use `NODE_VERSION=22` per the README.)

### Features

* a page with the slug 404 is the site's not-found page ([#75](https://github.com/frontierdsgn/werft/issues/75)) ([ef122a0](https://github.com/frontierdsgn/werft/commit/ef122a0af7d8d11bafd96878acc94a89f4ebcaf4))
* **admin:** "Mein Konto": every role changes its own name and password ([#86](https://github.com/frontierdsgn/werft/issues/86)) ([afa6b04](https://github.com/frontierdsgn/werft/commit/afa6b04cae7ef5acbc64e41fb589671363cbe840))
* **admin:** change a page's address, with a redirect from the old one ([#66](https://github.com/frontierdsgn/werft/issues/66)) ([d7050fc](https://github.com/frontierdsgn/werft/commit/d7050fc30736f25b334992326058e8ed86b1e0b0))
* **admin:** duplicate a page ([#74](https://github.com/frontierdsgn/werft/issues/74)) ([e1d89e3](https://github.com/frontierdsgn/werft/commit/e1d89e3eb3670d68879b8da962590ebaaf2c4e3a))
* **admin:** keep unsaved changes across a closed tab or a crash ([#73](https://github.com/frontierdsgn/werft/issues/73)) ([e3630de](https://github.com/frontierdsgn/werft/commit/e3630de84469da9901dd3db1d2e510e242ee83a2))
* **admin:** restore deleted pages and entries ([#80](https://github.com/frontierdsgn/werft/issues/80)) ([11d8603](https://github.com/frontierdsgn/werft/commit/11d8603f802b6823a1355f1d9ac82c18a19f6442))
* **admin:** search in the sidebar ([#84](https://github.com/frontierdsgn/werft/issues/84)) ([727edb6](https://github.com/frontierdsgn/werft/commit/727edb6dd9ec63caa19864f4714294e34ef1942c))
* **check:** werft check for broken links, missing media, alt texts and large files ([#70](https://github.com/frontierdsgn/werft/issues/70)) ([a7f22e9](https://github.com/frontierdsgn/werft/commit/a7f22e908fa5642405c320019cb09fb4ba87fe62))
* **cloudflare:** scheduled publishing starts the site's deploy workflow ([#94](https://github.com/frontierdsgn/werft/issues/94)) ([c43c686](https://github.com/frontierdsgn/werft/commit/c43c6863769aa12d751e5f3fe6700fb61909f30f))
* **editor:** scale large uploads down before they are saved ([#71](https://github.com/frontierdsgn/werft/issues/71)) ([26a7f33](https://github.com/frontierdsgn/werft/commit/26a7f33f6ef33f2f68d4cd8244903e1126945bb6))
* **forms:** e-mail a new submission, and confirm it to the visitor ([#72](https://github.com/frontierdsgn/werft/issues/72)) ([99deca5](https://github.com/frontierdsgn/werft/commit/99deca51ff2de64af60a631a7d658c48a0344361))
* **forms:** thank-you page and confirmation in the visitor's language ([#78](https://github.com/frontierdsgn/werft/issues/78)) ([ec1f409](https://github.com/frontierdsgn/werft/commit/ec1f4096a182fcdff24271e101162d4b7e29ee44))
* **gateway:** e-mail interface with memory and log drivers ([#64](https://github.com/frontierdsgn/werft/issues/64)) ([0970c84](https://github.com/frontierdsgn/werft/commit/0970c84d1fa74d9954d6abfd65ff6acfb1981386))
* **gateway:** mail drivers for Cloudflare Email Service, Brevo, Resend and SMTP ([#76](https://github.com/frontierdsgn/werft/issues/76)) ([4ae78c8](https://github.com/frontierdsgn/werft/commit/4ae78c817b15c4109b7df22211c0b5b3983aa5e5))
* **gateway:** optional two-factor sign-in with an authenticator app ([#93](https://github.com/frontierdsgn/werft/issues/93)) ([7201943](https://github.com/frontierdsgn/werft/commit/7201943c5e978e7435ce4d7b3e09725a060b8ad5))
* **gateway:** reset a forgotten password by e-mail ([#90](https://github.com/frontierdsgn/werft/issues/90)) ([9d33867](https://github.com/frontierdsgn/werft/commit/9d338670ab91103dc1364487c352b93ab3a6dc03))
* **gateway:** shareable preview links for drafts ([#92](https://github.com/frontierdsgn/werft/issues/92)) ([c04dc7d](https://github.com/frontierdsgn/werft/commit/c04dc7d751faa894e2e6ec7b5352e145d4087a5a))
* **gateway:** sign-out ends the session on the server ([#81](https://github.com/frontierdsgn/werft/issues/81)) ([6110132](https://github.com/frontierdsgn/werft/commit/61101321414f3dcd9dd68604e5349bdc455c0046))
* **gateway:** throttle failed sign-ins ([#69](https://github.com/frontierdsgn/werft/issues/69)) ([8b04f5c](https://github.com/frontierdsgn/werft/commit/8b04f5cad14f6c3281ceb26c63d08f3522bc1df9))
* **images:** responsive images with sizes made by the Node build ([#77](https://github.com/frontierdsgn/werft/issues/77)) ([93a1d7d](https://github.com/frontierdsgn/werft/commit/93a1d7d2cd2510465d592e1bbbfe35b2a105268a))
* **media:** search the library, replace an image everywhere, focal point, alt text hint ([#88](https://github.com/frontierdsgn/werft/issues/88)) ([b3e6556](https://github.com/frontierdsgn/werft/commit/b3e6556e54b29030e76c096fdc5721bd300d2172))
* site search with an index per language ([#68](https://github.com/frontierdsgn/werft/issues/68)) ([a65a227](https://github.com/frontierdsgn/werft/commit/a65a227dd5438fc6fcf9c29030825524122bfd6e))
* sites in several languages ([#24](https://github.com/frontierdsgn/werft/issues/24)) ([6319146](https://github.com/frontierdsgn/werft/commit/63191462aef3be18041d782ffe5ca54572230057))
* **theme:** ctx.asset() for theme stylesheets and scripts with a content hash ([#79](https://github.com/frontierdsgn/werft/issues/79)) ([9699ff0](https://github.com/frontierdsgn/werft/commit/9699ff0dfeb42d4fc054eea1dc6dde3fc779c680))
* **theme:** ctx.head() for title, canonical address and link previews ([#65](https://github.com/frontierdsgn/werft/issues/65)) ([2b3a946](https://github.com/frontierdsgn/werft/commit/2b3a94691777ef57c3d60178860baf47188737e4))
* **theme:** RSS feed of the newest posts, linked by ctx.head() ([#87](https://github.com/frontierdsgn/werft/issues/87)) ([27c9377](https://github.com/frontierdsgn/werft/commit/27c9377606585c763cbfcc328053ed617bdcf5d5))
* **theme:** site icon in the settings, written by ctx.head() ([#82](https://github.com/frontierdsgn/werft/issues/82)) ([1098a49](https://github.com/frontierdsgn/werft/commit/1098a493d1ba6d161e69e4ba351ca1285f3d34de))
* **theme:** structured data from the site settings ([#91](https://github.com/frontierdsgn/werft/issues/91)) ([41a3d11](https://github.com/frontierdsgn/werft/commit/41a3d11ec52bd8a57752f12f5d6b79ee4d305d71))
* **update-sites:** open a pull request per site and merge it on a green gate ([#23](https://github.com/frontierdsgn/werft/issues/23)) ([7430910](https://github.com/frontierdsgn/werft/commit/74309107d19417e78abaca2f0dac8b30deb837c2))
* **update-sites:** run the site's gate before pushing ([#20](https://github.com/frontierdsgn/werft/issues/20)) ([035ca3d](https://github.com/frontierdsgn/werft/commit/035ca3d664f0e4265c26a11c66651b3885f20cae))


### Bug Fixes

* **hooks:** run the pre-push gate without the hook's git environment ([#63](https://github.com/frontierdsgn/werft/issues/63)) ([2fa000d](https://github.com/frontierdsgn/werft/commit/2fa000db0e19450a5b4bd475b0b451cbbfda4a0c))


### Build System

* require Node 22 or newer ([#6](https://github.com/frontierdsgn/werft/issues/6)) ([dfd79f7](https://github.com/frontierdsgn/werft/commit/dfd79f76ca60bac60d24dc27a31cfa846bcc9a70))

## Changelog
