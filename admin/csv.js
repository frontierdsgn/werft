// A table as CSV for Excel and other spreadsheets: semicolons (what German Excel expects), every
// cell quoted, and a byte order mark so Excel reads UTF-8. Escape formula prefixes, including
// after whitespace, and leading tabs or line breaks.
const cell = (value) => {
  const text = String(value ?? '');
  return `"${(/^(?:[\t\r\n]|\s*[=+\-@])/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
};

export const csv = (rows) => `﻿${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
