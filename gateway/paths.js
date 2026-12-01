// Whether a path in the site's files is one the gateway and its storage drivers accept: relative to
// the site directory, its parts separated by single slashes, none of them empty, "." or "..", none
// named .git in any case, and no control characters. Every path has one spelling, so the checks on
// it (private files, roles) see the file git and GitHub would read or write.
const encoder = new TextEncoder();

export const validPath = (path) => typeof path === 'string'
  && !/[\u0000-\u001f\u007f-\u009f]/.test(path)
  && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' && encoder.encode(part).length <= 255);
