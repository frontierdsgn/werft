# Email-only forms

On a fresh verification run, execute `node journeys/form-email-only.mjs <run>`.
It configures the fixture form for email only, triggers a team delivery rejection with an
oversized recipient list, then corrects the recipients and retries with the retained fields.
Check that Chromium reaches the thank-you page, the dev log shows both team messages and a
single visitor confirmation, and the editor has no submission. The Git branch should contain
one empty confirmation marker and the form posts should leave the site branch untouched.
