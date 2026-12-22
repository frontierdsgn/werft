<?php
// werft publish receiver for PHP web space (IONOS and other shared hosting without Node).
// `werft publish` sends the built site here; this file writes it into its own directory.
// It only ever changes or deletes files it wrote itself, so other files in the web space stay.
//
// begin → stage … → commit: uploads wait in a folder of their own, and the site changes only once
// everything is there, within one request. An interrupted upload leaves the site as it was; the next
// one goes on with what was uploaded. The latest publish counts: one that began earlier is refused.
// put, delete and done, which change the site file by file, are for werft 0.10 and earlier.
//
// Install: copy this file into the web root, set the secret below to the value of
// WERFT_PUBLISH_SECRET (make one with `npx werft secret`), and set WERFT_PUBLISH_URL to this
// file's URL on the build host. Requires PHP 7.4 or newer.

const WERFT_PUBLISH_SECRET = 'replace-with-the-output-of-werft-secret';

const MANIFEST = __DIR__ . '/werft-publish-manifest.php';
const MAX_AGE = 300;
// Uploads by the hash of their content (no name or extension a server would run), and state.json.
const STAGE = '.werft-publish';

// A warning in the answer would go out before its status, and a failure would look like success.
@ini_set('display_errors', '0');

function reply(int $status, array $data): void {
  http_response_code($status);
  header('Content-Type: application/json; charset=utf-8');
  header('Cache-Control: no-store');
  echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
  exit;
}

function manifest(): array {
  return is_file(MANIFEST) ? (include MANIFEST) : [];
}

// A path the publisher may write: relative, no "..", not this file or its manifest, no code and no
// PHP configuration: hosts running PHP as CGI (IONOS among them) read a php.ini or .user.ini in the
// script's directory, whose auto_prepend_file would run any uploaded file as code. Apache's
// AddHandler and AddType act on every extension of a name, so x.php.html counts as code too.
function safe_path(string $path): bool {
  if ($path === '' || strlen($path) > 1024 || strpbrk($path, "\\\0:") !== false || $path[0] === '/') return false;
  foreach (explode('/', $path) as $segment) if ($segment === '' || $segment === '.' || $segment === '..') return false;
  if (in_array($path, [basename(__FILE__), basename(MANIFEST)], true) || strcasecmp(explode('/', $path)[0], STAGE) === 0) return false;
  $name = basename($path);
  return !preg_match('/\.(php\d*|phtml?|phar|pht|phps|cgi|fcgi|shtml?|stm)(\.|$)/i', $name) && !preg_match('/\.(pl|py|sh|ini)$/i', $name);
}

// .htaccess may only hold what werft writes there: redirects, its not-found pages, the redirect to
// https:// and security headers (werft.config.js `https` and `headers`), each line exactly in
// werft's shape. Anything else (handlers, php_value, Options, SetEnv, <If>, expressions) could make
// the server run uploaded files as code.
const SECURITY_HEADERS = ['Strict-Transport-Security', 'X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options', 'Permissions-Policy',
  'Content-Security-Policy', 'Content-Security-Policy-Report-Only', 'Cross-Origin-Opener-Policy', 'Cross-Origin-Resource-Policy', 'Cross-Origin-Embedder-Policy',
  'X-Permitted-Cross-Domain-Policies'];
const HTACCESS_LINES = ['<IfModule mod_rewrite.c>', '<IfModule mod_headers.c>', '</IfModule>', 'RewriteEngine On', 'RewriteCond %{HTTPS} !=on',
  'RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L]'];

function safe_content(string $path, string $data): bool {
  if (basename($path) !== '.htaccess') return true;
  foreach (preg_split('/\r?\n/', $data) as $line) {
    $line = trim($line);
    if ($line === '' || $line[0] === '#' || in_array($line, HTACCESS_LINES, true)) continue;
    if (preg_match('/^(Redirect|RedirectMatch|RedirectPermanent|RedirectTemp)\s/i', $line)) continue;
    if (preg_match('#^ErrorDocument\s+404\s+/(?:[A-Za-z0-9._~-]+/)*404\.html$#', $line)) continue;
    if (preg_match('#^Header always set ([A-Za-z-]+) "(?!expr=)[A-Za-z0-9 =;,:\'/._()*+-]{1,1024}"$#', $line, $m) && in_array($m[1], SECURITY_HEADERS, true)) continue;
    return false;
  }
  return true;
}

// Whether writing or deleting $path stays in this directory: no symbolic link on the way, so a link
// placed in the web space cannot redirect a write elsewhere.
function contained(string $path): bool {
  $root = realpath(__DIR__);
  for ($p = $path; $p !== '.'; $p = dirname($p)) if (is_link(__DIR__ . '/' . $p)) return false;
  for ($dir = dirname(__DIR__ . '/' . $path); !file_exists($dir); $dir = dirname($dir));
  $real = realpath($dir);
  return $real === $root || strpos($real, $root . '/') === 0;
}

function write_atomic(string $file, string $data): void {
  $dir = dirname($file);
  if (!is_dir($dir) && !mkdir($dir, 0755, true) && !is_dir($dir)) throw new RuntimeException("Cannot create $dir");
  $tmp = $dir . '/.werft-' . bin2hex(random_bytes(6));
  if (file_put_contents($tmp, $data) !== strlen($data) || !rename($tmp, $file)) { @unlink($tmp); throw new RuntimeException("Cannot write $file"); }
}

function write_manifest(array $files): void {
  write_atomic(MANIFEST, "<?php return " . var_export($files, true) . ";\n");
  if (function_exists('opcache_invalidate')) @opcache_invalidate(MANIFEST, true);
}

// One request changes anything at a time; a second one waits here for the first.
function lock(): void {
  static $handle;
  $dir = __DIR__ . '/' . STAGE;
  if (is_link($dir)) throw new RuntimeException(STAGE . ' is a symbolic link');
  if (!is_dir($dir) && !@mkdir($dir, 0700) && !is_dir($dir)) throw new RuntimeException("Cannot create $dir");
  if (!is_file("$dir/.htaccess")) write_atomic("$dir/.htaccess", "Require all denied\n");
  $handle = @fopen("$dir/lock", 'c');
  if (!$handle || !flock($handle, LOCK_EX)) throw new RuntimeException('Cannot lock the site for publishing.');
}

// { publish: the one under way, done: the last one that finished, result: its answer }
function state(): array {
  $file = __DIR__ . '/' . STAGE . '/state.json';
  $state = is_file($file) ? json_decode((string) file_get_contents($file), true) : null;
  return is_array($state) ? $state : [];
}
function write_state(array $state): void { write_atomic(__DIR__ . '/' . STAGE . '/state.json', json_encode($state)); }

function staged(string $hash): string { return __DIR__ . '/' . STAGE . '/' . $hash; }
function staged_hashes(): array {
  return array_values(preg_grep('/^[0-9a-f]{64}$/', scandir(__DIR__ . '/' . STAGE) ?: []));
}

function current_publish(array $request): void {
  if (!isset($request['publish']) || (state()['publish'] ?? null) !== $request['publish']) reply(409, ['message' => 'A newer publish has taken over; this one stops here.']);
}

// The order the site changes in: what pages refer to, then the pages and redirects, and last the
// build's own record, which tells the editor that a save is online.
function rank(string $path): int {
  if (preg_match('#(^|/)_werft/build\.json$#', $path)) return 2;
  return preg_match('#(\.html|(^|/)\.htaccess)$#', $path) ? 1 : 0;
}

function remove_published(string $path): bool {
  $removed = is_file(__DIR__ . '/' . $path) && unlink(__DIR__ . '/' . $path);
  for ($dir = dirname($path); $dir !== '.' && @rmdir(__DIR__ . '/' . $dir); $dir = dirname($dir));
  return $removed;
}

// Puts the site into the state of $want (path → hash) from what is staged and what is there. Every
// check comes before the first change. Cut off in between, the same request again finishes it: the
// manifest names the files being replaced first, without a hash, so they stay werft's.
function commit_publish(array $want): array {
  $known = manifest();
  $move = $missing = [];
  foreach ($want as $path => $hash) {
    $path = (string) $path;
    if (!is_string($hash) || !preg_match('/^[0-9a-f]{64}$/', $hash) || !safe_path($path) || !contained($path)) reply(422, ['message' => "Refused: $path"]);
    $target = __DIR__ . '/' . $path;
    $exists = file_exists($target);
    if (($known[$path] ?? null) === $hash && is_file($target)) continue;
    $same = is_file($target) && hash_file('sha256', $target) === $hash;
    if ($exists && !$same && (!isset($known[$path]) || !is_file($target))) reply(409, ['message' => "$path exists and was not published by werft; remove it from the web space first."]);
    if (!$same && !is_file(staged($hash))) { $missing[] = $path; continue; }
    if (!safe_content($path, basename($path) === '.htaccess' ? (string) file_get_contents($same ? $target : staged($hash)) : '')) reply(422, ['message' => "Refused: $path"]);
    $move[$path] = $same ? null : $hash;
  }
  if ($missing) return ['missing' => $missing];
  $gone = array_filter(array_map('strval', array_keys(array_diff_key($known, $want))), fn($path) => safe_path($path) && contained($path));
  // A file that becomes a folder has to go first.
  $first = [];
  foreach ($move as $path => $hash) {
    for ($dir = dirname((string) $path); $dir !== '.'; $dir = dirname($dir)) {
      if (!is_file(__DIR__ . '/' . $dir)) continue;
      if (!in_array($dir, $gone, true)) reply(409, ['message' => "$dir exists and was not published by werft; remove it from the web space first."]);
      $first[$dir] = true;
    }
  }
  $written = count($move);
  $deleted = 0;
  if ($move) write_manifest(array_fill_keys(array_keys($move), '') + $known);
  foreach (array_keys($first) as $path) $deleted += (int) remove_published((string) $path);
  $paths = array_map('strval', array_keys($move));
  usort($paths, fn($a, $b) => rank($a) <=> rank($b) ?: strcmp($a, $b));
  // Several files can have the same content: the last one takes it.
  $uses = array_count_values(array_filter($move));
  foreach ($paths as $path) {
    $hash = $move[$path];
    if ($hash === null) continue;
    $target = __DIR__ . '/' . $path;
    if (--$uses[$hash] > 0) { write_atomic($target, (string) file_get_contents(staged($hash))); continue; }
    $dir = dirname($target);
    if (!is_dir($dir) && !mkdir($dir, 0755, true) && !is_dir($dir)) throw new RuntimeException("Cannot create $dir");
    if (!rename(staged($hash), $target)) throw new RuntimeException("Cannot write $target");
  }
  foreach ($gone as $path) $deleted += (int) remove_published($path);
  write_manifest($want);
  foreach (staged_hashes() as $hash) @unlink(staged($hash));
  return ['written' => $written, 'deleted' => $deleted];
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') reply(405, ['message' => 'POST only']);
if (strlen(WERFT_PUBLISH_SECRET) < 32 || strpos(WERFT_PUBLISH_SECRET, 'replace-with') === 0) reply(500, ['message' => 'Set WERFT_PUBLISH_SECRET in werft-publish.php.']);

// Signature: "t=<unix time>,s=<hex HMAC-SHA256 of '<t>\n<body>'>".
$body = file_get_contents('php://input');
$signature = $_SERVER['HTTP_X_WERFT_SIGNATURE'] ?? '';
if (!preg_match('/^t=(\d+),s=([0-9a-f]{64})$/', $signature, $m) || abs(time() - (int) $m[1]) > MAX_AGE
  || !hash_equals(hash_hmac('sha256', $m[1] . "\n" . $body, WERFT_PUBLISH_SECRET), $m[2])) reply(401, ['message' => 'Bad signature']);

$request = json_decode($body, true);
if (!is_array($request)) reply(400, ['message' => 'Bad request']);

try {
  $action = $request['action'] ?? '';
  if (in_array($action, ['begin', 'stage', 'commit', 'put', 'delete', 'done'], true)) lock();
  // A werft that changes files one by one: a staged publish under way would no longer fit.
  if (in_array($action, ['put', 'delete', 'done'], true) && isset(state()['publish'])) write_state([]);
  switch ($action) {
    case 'manifest':
      reply(200, ['files' => (object) manifest()]);
    case 'begin':
      $id = bin2hex(random_bytes(12));
      write_state(['publish' => $id]);
      reply(200, ['publish' => $id, 'files' => (object) manifest(), 'staged' => staged_hashes()]);
    case 'stage':
      current_publish($request);
      foreach ($request['files'] ?? [] as $file) {
        $path = (string) ($file['path'] ?? '');
        $data = base64_decode((string) ($file['content'] ?? ''), true);
        if (!safe_path($path) || $data === false || !safe_content($path, $data)) reply(422, ['message' => "Refused: $path"]);
        write_atomic(staged(hash('sha256', $data)), $data);
      }
      reply(200, ['staged' => count($request['files'] ?? [])]);
    case 'commit':
      // Asked again because the answer got lost on the way: the same answer.
      $state = state();
      if (isset($request['publish'], $state['done']) && $state['done'] === $request['publish']) reply(200, $state['result']);
      current_publish($request);
      if (!is_array($request['files'] ?? null) || !$request['files']) reply(422, ['message' => 'No files']);
      // Goes on when the publisher hangs up, for as long as the host lets it.
      ignore_user_abort(true);
      if (function_exists('set_time_limit')) @set_time_limit(300);
      $result = commit_publish($request['files']);
      if (!isset($result['missing'])) write_state(['done' => $request['publish'], 'result' => $result]);
      reply(200, $result);
    case 'put':
      $known = manifest();
      $written = 0;
      foreach ($request['files'] ?? [] as $file) {
        $path = (string) ($file['path'] ?? '');
        $data = base64_decode((string) ($file['content'] ?? ''), true);
        if (!safe_path($path) || $data === false || !safe_content($path, $data) || !contained($path)) reply(422, ['message' => "Refused: $path"]);
        $target = __DIR__ . '/' . $path;
        // A file werft did not publish is only taken over when it already has the same content.
        if (file_exists($target) && !isset($known[$path]) && (!is_file($target) || hash_file('sha256', $target) !== hash('sha256', $data))) {
          if ($written) write_manifest($known);
          reply(409, ['message' => "$path exists and was not published by werft; remove it from the web space first."]);
        }
        write_atomic($target, $data);
        $known[$path] = hash('sha256', $data);
        $written++;
      }
      // Recorded right away, so an interrupted publish can continue where it stopped.
      write_manifest($known);
      reply(200, ['written' => $written]);
    case 'delete':
      $known = manifest();
      $deleted = 0;
      foreach ($request['paths'] ?? [] as $path) {
        $path = (string) $path;
        if (!isset($known[$path]) || !safe_path($path) || !contained($path)) continue;
        $deleted += (int) remove_published($path);
      }
      reply(200, ['deleted' => $deleted]);
    case 'done':
      // Keeps only files this receiver wrote with that content, so the manifest never claims a file
      // werft did not publish (which a later put or delete would then change).
      $known = manifest();
      $files = [];
      foreach ($request['files'] ?? [] as $path => $hash) if (($known[(string) $path] ?? null) === $hash) $files[(string) $path] = $hash;
      write_manifest($files);
      reply(200, ['files' => count($files)]);
    default:
      reply(400, ['message' => 'Unknown action']);
  }
} catch (Throwable $e) {
  reply(500, ['message' => $e->getMessage()]);
}
