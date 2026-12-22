// The example "Abschnitt hinzufügen" offers for each kind of section: the first one the site has, in
// the language being edited, else in the default language, else in another one.
// files: Map path → { data }; dirs: [{ lang, dir }], the languages' content folders in that order;
// skip(path): files that are no content of their own language (untranslated copies).
// → Map type → { section, lang }
export function sectionExamples(files, dirs, skip = () => false) {
  const found = new Map();
  for (const { lang, dir } of dirs) {
    for (const [path, f] of files) {
      if (!f.data?.sections || skip(path) || !['pages', 'patterns'].some((folder) => path.startsWith(`${dir}/${folder}/`))) continue;
      for (const s of f.data.sections) if (s.type !== 'pattern' && !found.has(s.type)) {
        const { unpublish_date: _, template_slot: __, ...section } = s;
        found.set(s.type, { section, lang });
      }
    }
  }
  return found;
}
