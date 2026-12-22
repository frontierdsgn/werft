// The admin imports `werft` and `werft/…`, which its import map (admin/index.html) points at the
// copied lib/; for the tests that is lib/ itself. Import this file first, then the admin's modules
// with `await import(…)`: static imports are resolved before the hook is in place.
import { registerHooks } from 'node:module';

const lib = new URL('../lib/', import.meta.url);
registerHooks({
  resolve: (specifier, context, next) => next(/^werft(\/|$)/.test(specifier) ? new URL(`${specifier.slice(6) || 'index'}.js`, lib).href : specifier, context),
});
