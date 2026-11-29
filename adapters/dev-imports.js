// A fresh entry URL alone would still use cached layout and block modules.
function versioned(result, specifier, parentURL) {
  if (!parentURL || !result.url.startsWith('file:') ||
      !/^(?:\.{1,2}\/|\/|file:)/.test(specifier)) return result;
  const revision = new URL(parentURL).searchParams.get('werft-dev');
  const url = new URL(result.url);
  if (!revision || url.pathname.split('/').includes('node_modules')) return result;
  url.searchParams.set('werft-dev', revision);
  return { ...result, url: url.href };
}

export async function resolve(specifier, context, nextResolve) {
  return versioned(await nextResolve(specifier, context), specifier, context.parentURL);
}

export function resolveSync(specifier, context, nextResolve) {
  return versioned(nextResolve(specifier, context), specifier, context.parentURL);
}
