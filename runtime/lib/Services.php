<?php
namespace MiB;

/** Base class of generated event classes. */
class Events
{
}

/** Audit trail in the mc_audit table. */
class Audit
{
    public static function enabled(?Table $t = null)
    {
        $app = App::$i;
        if (!$app->setting('audit')) return false;
        return $t === null || !isset($t->def['audit']) || $t->def['audit'] !== false;
    }

    public static function log(Table $t, $action, array $keys, $old, $new)
    {
        if (!self::enabled($t)) return;
        $strip = function ($row) use ($t) {
            if ($row === null) return null;
            $out = [];
            foreach ($row as $k => $v) {
                if ($k === '__lk') continue;
                $f = $t->field($k);
                if ($f && ($t->isDbFile($f) || $f['editAs']['type'] === 'password' || Crypto::isEncrypted($f))) $v = '***';
                if (is_array($v)) $v = '***';
                $out[$k] = $v;
            }
            return json_encode($out, JSON_UNESCAPED_UNICODE | JSON_PARTIAL_OUTPUT_ON_ERROR);
        };
        self::write($t->name, $action, json_encode($keys, JSON_UNESCAPED_UNICODE), $strip($old), $strip($new));
    }

    public static function raw($action, $username)
    {
        if (!self::enabled()) return;
        self::write('', $action, '', null, null, $username);
    }

    private static function write($table, $action, $keys, $old, $new, $username = null)
    {
        try {
            $db = App::$i->db();
            $db->insert(Schema::t('audit'), [
                'ts' => $db->now(), 'username' => $username !== null ? $username : (string)userName(),
                'ip' => isset($_SERVER['REMOTE_ADDR']) ? $_SERVER['REMOTE_ADDR'] : '', 'table_name' => $table, 'action' => $action,
                'keys_json' => $keys, 'old_json' => $old, 'new_json' => $new,
            ], 'id');
        } catch (\Throwable $e) {
            error_log('[MiB-Crude] audit: ' . $e->getMessage());
        }
    }
}

/** Pessimistic record locking while a record is open in the edit page. */
class Locks
{
    const MINUTES = 10;

    public static function enabled()
    {
        return (bool)App::$i->setting('recordLocking');
    }

    /** Returns '' when the lock is taken by the current user, or the name of the holder. */
    public static function acquire(Table $t, array $keys)
    {
        if (!self::enabled()) return '';
        $db = App::$i->db();
        $tbl = Schema::t('locks');
        $k = json_encode($keys);
        $me = (string)userName();
        $row = $db->row('SELECT * FROM ' . $db->table($tbl) . ' WHERE ' . $db->q('table_name') . ' = ? AND ' . $db->q('keys_json') . ' = ?', [$t->name, $k]);
        if ($row) {
            $row = array_change_key_case($row, CASE_LOWER);
            if ($row['username'] !== $me && strtotime($row['ts']) > time() - self::MINUTES * 60) return $row['username'];
            $db->update($tbl, ['username' => $me, 'ts' => $db->now()], ['table_name' => $t->name, 'keys_json' => $k]);
            return '';
        }
        try { $db->insert($tbl, ['table_name' => $t->name, 'keys_json' => $k, 'username' => $me, 'ts' => $db->now()]); } catch (\Throwable $e) { return self::acquire($t, $keys); }
        return '';
    }

    public static function release(Table $t, array $keys)
    {
        if (!self::enabled()) return;
        $db = App::$i->db();
        $db->query('DELETE FROM ' . $db->table(Schema::t('locks')) . ' WHERE ' . $db->q('table_name') . ' = ? AND ' . $db->q('keys_json') . ' = ? AND ' . $db->q('username') . ' = ?',
            [$t->name, json_encode($keys), (string)userName()]);
    }
}

/** Mail via PHP mail() or a minimal SMTP client (STARTTLS/SSL + AUTH LOGIN). */
class Mailer
{
    public static function send($to, $subject, $body, $html = true)
    {
        $app = App::$i;
        $cfg = isset($app->config['mail']) ? $app->config['mail'] : [];
        $from = !empty($cfg['from']) ? $cfg['from'] : 'noreply@' . (isset($_SERVER['SERVER_NAME']) ? $_SERVER['SERVER_NAME'] : 'localhost');
        $headers = "From: $from\r\nMIME-Version: 1.0\r\nContent-Type: " . ($html ? 'text/html' : 'text/plain') . "; charset=UTF-8\r\n";
        $subj = '=?UTF-8?B?' . base64_encode($subject) . '?=';
        if (empty($cfg['smtpHost'])) return @mail($to, $subj, $body, $headers);
        $pw = isset($app->secrets['mail']['password']) ? $app->secrets['mail']['password'] : '';
        return self::smtp($cfg, $pw, $from, $to, $subj, $headers, $body);
    }

    private static function smtp($cfg, $pw, $from, $to, $subj, $headers, $body)
    {
        $port = !empty($cfg['smtpPort']) ? (int)$cfg['smtpPort'] : 587;
        $host = ($port === 465 ? 'ssl://' : '') . $cfg['smtpHost'];
        $s = @stream_socket_client("$host:$port", $errno, $err, 15);
        if (!$s) { error_log("[MiB-Crude] smtp: $err"); return false; }
        $read = function () use ($s) { $r = ''; while (($l = fgets($s, 515)) !== false) { $r .= $l; if (isset($l[3]) && $l[3] === ' ') break; } return $r; };
        $cmd = function ($c) use ($s, $read) { fwrite($s, $c . "\r\n"); return $read(); };
        $read();
        $cmd('EHLO localhost');
        if ($port === 587) { $cmd('STARTTLS'); stream_socket_enable_crypto($s, true, STREAM_CRYPTO_METHOD_TLS_CLIENT); $cmd('EHLO localhost'); }
        if (!empty($cfg['smtpUser'])) { $cmd('AUTH LOGIN'); $cmd(base64_encode($cfg['smtpUser'])); $cmd(base64_encode($pw)); }
        $cmd('MAIL FROM:<' . preg_replace('/.*<|>.*/', '', $from) . '>');
        foreach (array_map('trim', explode(',', $to)) as $rcpt) $cmd("RCPT TO:<$rcpt>");
        $cmd('DATA');
        $r = $cmd("To: $to\r\nSubject: $subj\r\n$headers\r\n" . str_replace("\n.", "\n..", $body) . "\r\n.");
        $cmd('QUIT');
        fclose($s);
        return strpos($r, '250') === 0;
    }
}

/** LDAP / Active Directory bind. Returns ['email','fullname','groups'=>[cn..],'groupMap'] or null. */
class Ldap
{
    public static function authenticate(array $cfg, $username, $password)
    {
        if (!function_exists('ldap_connect') || $password === '' || $username === '') return null;
        $uri = (preg_match('~^ldaps?://~', $cfg['host']) ? $cfg['host'] : 'ldap://' . $cfg['host']) . ':' . (int)$cfg['port'];
        $c = @ldap_connect($uri);
        if (!$c) return null;
        ldap_set_option($c, LDAP_OPT_PROTOCOL_VERSION, 3);
        ldap_set_option($c, LDAP_OPT_REFERRALS, 0);
        if (!empty($cfg['useTls']) && !@ldap_start_tls($c)) return null;
        $bindName = !empty($cfg['domain']) ? $cfg['domain'] . '\\' . $username : $username;
        if (!empty($cfg['bindDn']) && strpos($cfg['bindDn'], '%s') !== false) $bindName = str_replace('%s', self::esc($username, true), $cfg['bindDn']);
        if (!@ldap_bind($c, $bindName, $password)) return null;
        $info = ['email' => '', 'fullname' => $username, 'groups' => [], 'groupMap' => isset($cfg['groupMap']) ? $cfg['groupMap'] : []];
        if (!empty($cfg['baseDn'])) {
            $filter = str_replace('%s', self::esc($username, false), $cfg['userFilter'] ?: '(sAMAccountName=%s)');
            $sr = @ldap_search($c, $cfg['baseDn'], $filter, ['mail', 'displayName', 'cn', 'memberOf']);
            $e = $sr ? ldap_get_entries($c, $sr) : null;
            if ($e && $e['count'] > 0) {
                $u = $e[0];
                $info['email'] = isset($u['mail'][0]) ? $u['mail'][0] : '';
                $info['fullname'] = isset($u['displayname'][0]) ? $u['displayname'][0] : (isset($u['cn'][0]) ? $u['cn'][0] : $username);
                if (isset($u['memberof'])) for ($i = 0; $i < $u['memberof']['count']; $i++) {
                    if (preg_match('/^CN=([^,]+)/i', $u['memberof'][$i], $m)) $info['groups'][] = $m[1];
                }
            }
        }
        ldap_unbind($c);
        return $info;
    }

    private static function esc($s, $dn)
    {
        return function_exists('ldap_escape') ? ldap_escape($s, '', $dn ? LDAP_ESCAPE_DN : LDAP_ESCAPE_FILTER) : preg_replace('/[^A-Za-z0-9._@-]/', '', $s);
    }
}

/** OpenID Connect (authorization code + PKCE). Works with Okta, Entra ID, Google, Keycloak... */
class Oidc
{
    public static function provider($id)
    {
        foreach (App::$i->config['security']['providers']['oidc'] as $p) if ($p['id'] === $id && !empty($p['enabled'])) return $p;
        throw new HttpError(t('error.notfound'), 404);
    }

    private static function http($url, ?array $post = null, array $headers = [])
    {
        $opts = ['http' => ['method' => $post === null ? 'GET' : 'POST', 'timeout' => 15, 'ignore_errors' => true,
            'header' => implode("\r\n", array_merge($headers, $post === null ? [] : ['Content-Type: application/x-www-form-urlencoded']))]];
        if ($post !== null) $opts['http']['content'] = http_build_query($post);
        $r = @file_get_contents($url, false, stream_context_create($opts));
        $d = json_decode((string)$r, true);
        if (!is_array($d)) throw new HttpError('OIDC: risposta non valida da ' . parse_url($url, PHP_URL_HOST), 502);
        return $d;
    }

    private static function discovery(array $p)
    {
        return self::http(rtrim($p['issuer'], '/') . '/.well-known/openid-configuration');
    }

    public static function redirectUri()
    {
        $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
        $base = ($https ? 'https' : 'http') . '://' . $_SERVER['HTTP_HOST'] . strtok($_SERVER['REQUEST_URI'], '?');
        return $base . '?p=oidc&cb=1';
    }

    public static function start($id)
    {
        $p = self::provider($id);
        $d = self::discovery($p);
        $state = bin2hex(random_bytes(16));
        $verifier = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        $_SESSION['mc_oidc'] = ['id' => $id, 'state' => $state, 'verifier' => $verifier, 'nonce' => bin2hex(random_bytes(8))];
        $challenge = rtrim(strtr(base64_encode(hash('sha256', $verifier, true)), '+/', '-_'), '=');
        redirect($d['authorization_endpoint'] . '?' . http_build_query([
            'response_type' => 'code', 'client_id' => $p['clientId'], 'redirect_uri' => self::redirectUri(),
            'scope' => !empty($p['scopes']) ? $p['scopes'] : 'openid email profile', 'state' => $state, 'nonce' => $_SESSION['mc_oidc']['nonce'],
            'code_challenge' => $challenge, 'code_challenge_method' => 'S256',
        ]));
    }

    public static function callback()
    {
        $s = isset($_SESSION['mc_oidc']) ? $_SESSION['mc_oidc'] : null;
        unset($_SESSION['mc_oidc']);
        if (!$s || !isset($_GET['state']) || !hash_equals($s['state'], (string)$_GET['state']) || empty($_GET['code'])) throw new HttpError(t('login.failed'), 400);
        $p = self::provider($s['id']);
        $d = self::discovery($p);
        $secret = isset(App::$i->secrets['oidc'][$p['id']]) ? App::$i->secrets['oidc'][$p['id']] : '';
        $tok = self::http($d['token_endpoint'], [
            'grant_type' => 'authorization_code', 'code' => $_GET['code'], 'redirect_uri' => self::redirectUri(),
            'client_id' => $p['clientId'], 'client_secret' => $secret, 'code_verifier' => $s['verifier'],
        ]);
        if (empty($tok['access_token'])) throw new HttpError(t('login.failed'), 401);
        $info = self::http($d['userinfo_endpoint'], null, ['Authorization: Bearer ' . $tok['access_token']]);
        $claim = !empty($p['usernameClaim']) ? $p['usernameClaim'] : 'email';
        $username = isset($info[$claim]) ? $info[$claim] : (isset($info['sub']) ? $info['sub'] : '');
        if ($username === '') throw new HttpError(t('login.failed'), 401);
        $groups = [];
        if (!empty($p['groupClaim']) && isset($info[$p['groupClaim']])) $groups = (array)$info[$p['groupClaim']];
        return [$username, ['email' => isset($info['email']) ? $info['email'] : '', 'fullname' => isset($info['name']) ? $info['name'] : $username,
            'groups' => $groups, 'groupMap' => isset($p['groupMap']) ? $p['groupMap'] : []]];
    }
}

/** Page layout from the designer: sections (cards/tabs) with ordered fields. */
class Layout
{
    /** @return array [['title'=>string,'fields'=>[field defs]], ...] */
    public static function sections(Table $t, $page, array $fields)
    {
        $def = isset($t->def['layout'][$page]) ? $t->def['layout'][$page] : null;
        if (!$def || empty($def['sections'])) return [['title' => '', 'fields' => $fields, 'blocks' => [], 'style' => 'card', 'columns' => 0]];
        $byName = [];
        foreach ($fields as $f) $byName[$f['name']] = $f;
        $out = [];
        foreach ($def['sections'] as $s) {
            // Field order of the section as placed in the page designer; blocks are HTML or PHP snippets.
            $list = [];
            foreach (isset($s['fields']) ? $s['fields'] : [] as $n) if (isset($byName[$n])) { $list[] = $byName[$n]; unset($byName[$n]); }
            $blocks = isset($s['blocks']) ? $s['blocks'] : [];
            if ($list || $blocks) $out[] = ['title' => $t->app->label(isset($s['title']) ? $s['title'] : '', ''), 'fields' => $list, 'blocks' => $blocks,
                'style' => isset($s['style']) ? $s['style'] : 'card', 'columns' => isset($s['columns']) ? (int)$s['columns'] : 0];
        }
        // Fields not placed by the designer go to the end: in the last step when the page is in steps
        if ($byName) {
            $last = null;
            foreach ($out as $i => $sec) if ($sec['style'] === 'step') $last = $i;
            if ($last !== null) $out[$last]['fields'] = array_merge($out[$last]['fields'], array_values($byName));
            else $out[] = ['title' => '', 'fields' => array_values($byName), 'blocks' => [], 'style' => 'card', 'columns' => 0];
        }
        return $out;
    }

    /** Free grid of the page designer (same blocks as the project pages): items with x/y/w/h on 12 columns, or null for the section layout. */
    public static function grid(Table $t, $page)
    {
        $g = isset($t->def['layout'][$page]['grid']) ? $t->def['layout'][$page]['grid'] : null;
        return is_array($g) && $g ? array_values($g) : null;
    }

    public static function cellStyle(array $it)
    {
        return 'grid-column:' . max(1, min(12, (int)(isset($it['x']) ? $it['x'] : 1))) . ' / span ' . max(1, min(12, (int)(isset($it['w']) ? $it['w'] : 12)))
            . ';grid-row:' . max(1, (int)(isset($it['y']) ? $it['y'] : 1)) . ' / span ' . max(1, (int)(isset($it['h']) ? $it['h'] : 2));
    }

    /** "Field" block of the list page grid: a filter on one field, placed where the designer wants (advanced search syntax s[field]). */
    public static function listFilter(Table $t, array $it)
    {
        $f = $t->field(isset($it['field']) ? $it['field'] : '');
        if (!$f || empty($f['show']['search'])) return '';
        $n = $f['name'];
        $c = isset($_GET['s'][$n]) && is_array($_GET['s'][$n]) ? $_GET['s'][$n] : [];
        $isLookup = (bool)$t->lookupDef($f);
        $def = $isLookup || in_array($f['type'], ['int', 'decimal', 'bool'], true) ? 'equals' : (in_array($f['type'], ['date', 'datetime'], true) ? 'between' : 'contains');
        $op = !empty($it['op']) && in_array($it['op'], ['contains', 'equals', 'notequals', 'starts', 'more', 'less', 'between'], true) ? $it['op'] : $def;
        $hidden = '';
        $walk = function ($a, $pre) use (&$walk, &$hidden, $n) {
            foreach ($a as $k => $v) {
                $key = $pre === '' ? (string)$k : $pre . '[' . $k . ']';
                if ($key === 's[' . $n . ']' || $key === 'page') continue;
                if (is_array($v)) $walk($v, $key); else $hidden .= '<input type="hidden" name="' . h($key) . '" value="' . h($v) . '">';
            }
        };
        $walk($_GET, '');
        $g = $_GET;
        unset($g['s'][$n]);
        if (empty($g['s'])) unset($g['s']);
        $label = $t->app->label(isset($it['title']) ? $it['title'] : '', '') ?: $t->fieldLabel($f);
        $html = '<form method="get" action="index.php" class="mc-fieldfilter h-100 d-flex flex-column justify-content-center">' . $hidden
            . '<label class="form-label small mb-1">' . h($label) . '</label><div class="input-group input-group-sm flex-nowrap">'
            . '<input type="hidden" name="s[' . h($n) . '][op]" value="' . h($op) . '">'
            . Controls::render($t, $f, isset($c['v']) ? $c['v'] : '', 'search', ['name' => 's[' . $n . '][v]'])
            . ($op === 'between' ? Controls::render($t, $f, isset($c['v2']) ? $c['v2'] : '', 'search', ['name' => 's[' . $n . '][v2]']) : '')
            . '<button class="btn btn-outline-primary" title="' . h(t('btn.search')) . '"><i class="bi bi-funnel"></i></button>'
            . ($c ? '<a class="btn btn-outline-secondary" title="' . h(t('list.clear')) . '" href="index.php?' . h(http_build_query($g)) . '"><i class="bi bi-x-lg"></i></a>' : '')
            . '</div></form>';
        return $html;
    }

    /** Non-field blocks of a table page grid: the same blocks (and markup) as the project pages. */
    public static function gridBlock(Table $t, array $it, $page)
    {
        if (in_array(isset($it['type']) ? $it['type'] : '', ['toolbar', 'datalist', 'field'], true)) return '';
        if ((isset($it['type']) ? $it['type'] : '') === 'snippet') return self::block($t, ['type' => 'snippet', 'event' => isset($it['event']) ? $it['event'] : ''], $page);
        $app = $t->app;
        $i = 0;
        $it = (new Reports($app))->resolveItem($it, $i);
        if (!$it) return '';
        $eq = Theme::flavor($app) === 'equation';
        $n = 0;
        $title = $app->label(isset($it['title']) ? $it['title'] : '', '');
        $bare = isset($it['card']) && !$it['card'];
        ob_start();
        include __DIR__ . '/../views/partials/dash_block.php';
        return ob_get_clean();
    }

    /** CSS, JavaScript and the mcPage helper of a table page grid (same as the project pages). */
    public static function gridAssets(Table $t, $page, array $grid)
    {
        $def = isset($t->def['layout'][$page]) ? $t->def['layout'][$page] : [];
        $app = $t->app;
        $items = [];
        foreach ($grid as $g) $items[] = ['id' => isset($g['id']) ? $g['id'] : '', 'type' => isset($g['type']) ? $g['type'] : ''];
        $name = $t->name . ':' . $page;
        ob_start();
        if (!empty($def['css'])) echo '<style>' . str_replace('</style', '<\/style', $def['css']) . '</style>';
        include __DIR__ . '/../views/partials/dash_script.php';
        return ob_get_clean();
    }

    public static function needsCharts(array $grid)
    {
        foreach ($grid as $g) if (in_array(isset($g['type']) ? $g['type'] : '', ['chart'], true)) return true;
        return false;
    }

    /** Free blocks of the page designer: HTML text or a PHP snippet event. */
    public static function block(Table $t, array $b, $page)
    {
        if (($b['type'] ?? '') === 'html') return Sanitizer::clean($t->app->label(isset($b['html']) ? $b['html'] : ''));
        if (($b['type'] ?? '') === 'snippet' && !empty($b['event'])) {
            ob_start();
            $t->app->event($t->name, $b['event'], [$page]);
            return ob_get_clean();
        }
        return '';
    }
}

/**
 * Pages of the application that are not tied to a table (login, registration, password, profile, home): split in blocks
 * (views/partials/sys/<page>_<block>.php) that the designer can rearrange on the free grid, together with the free blocks
 * (text, code, image, web page, button), page CSS and JavaScript. Without a design the blocks come out in the standard order.
 */
class SysPage
{
    /** A chart block was drawn: the layout loads the chart library (Theme::js). */
    public static $needsCharts = false;

    /** Design of a page ({items, css, js}) or null when the page keeps its standard look. */
    public static function def($page)
    {
        $d = isset(App::$i->config['syspages'][$page]) ? App::$i->config['syspages'][$page] : null;
        return is_array($d) && !empty($d['items']) && is_array($d['items']) ? $d : null;
    }

    /** HTML of one block of a page, with the variables of the view in scope. */
    public static function part($page, $block, array $vars)
    {
        $name = $page . '_' . $block;
        $file = __DIR__ . '/../views/partials/sys/' . $name . '.php';
        if (!preg_match('/^[a-z0-9_]+$/', $name) || !is_file($file)) return '';
        $render = static function ($__file, array $__vars) { extract($__vars); ob_start(); include $__file; return ob_get_clean(); };
        return $render($file, $vars);
    }

    /**
     * Prints a page. $order = its blocks in the standard order; $default (optional) prints the standard markup when the blocks need
     * wrappers; it receives a function that returns the HTML of a block.
     */
    public static function show($page, array $order, array $vars, $default = null)
    {
        $p = function ($block) use ($page, $vars) { return self::part($page, $block, $vars); };
        $def = self::def($page);
        if (!$def) {
            if ($default) $default($p); else foreach ($order as $b) echo $p($b);
            return;
        }
        $app = App::$i;
        self::draw($def, $order, $p, function ($it) use ($app) { return self::freeBlock($app, $it); }, 'sys:' . $page);
    }

    /**
     * Same for a page of a table (search, print, import): the design is the table's own layout (layout.<page>.grid, as for add/edit/view)
     * and the free blocks are those of the table pages, snippets included.
     */
    public static function showTable(Table $t, $page, array $order, array $vars, $default = null)
    {
        $p = function ($block) use ($page, $vars) { return self::part($page, $block, $vars); };
        $def = isset($t->def['layout'][$page]) ? $t->def['layout'][$page] : null;
        if (!is_array($def) || empty($def['grid']) || !is_array($def['grid'])) {
            if ($default) $default($p); else foreach ($order as $b) echo $p($b);
            return;
        }
        $def['items'] = $def['grid'];
        self::draw($def, $order, $p, function ($it) use ($t, $page) { return Layout::gridBlock($t, $it, $page); }, $t->name . ':' . $page);
    }

    /** The free grid: system blocks through $p, the others through $free; CSS and JavaScript of the page. */
    private static function draw(array $def, array $order, $p, $free, $name)
    {
        $app = App::$i;
        $items = array_values($def['items']);
        if (!empty($def['css'])) echo '<style>' . str_replace('</style', '<\/style', $def['css']) . '</style>';
        echo '<div class="mc-grid" id="mc-page">';
        foreach ($items as $it) {
            $type = isset($it['type']) ? $it['type'] : '';
            echo '<div class="mc-cell" data-block="' . h(isset($it['id']) ? $it['id'] : '') . '" data-type="' . h($type) . '" style="' . h(Layout::cellStyle($it)) . '">';
            if ($type === 'sys') echo isset($it['block']) && in_array($it['block'], $order, true) ? $p($it['block']) : '';
            elseif (in_array($type, ['html', 'code', 'image', 'frame', 'button', 'snippet', 'count', 'kpi', 'chart', 'report', 'list'], true)) { if ($type === 'chart') self::$needsCharts = true; echo $free($it); }
            echo '</div>';
        }
        echo '</div>';
        $gridItems = [];
        foreach ($items as $g) $gridItems[] = ['id' => isset($g['id']) ? $g['id'] : '', 'type' => isset($g['type']) ? $g['type'] : ''];
        $items = $gridItems;
        include __DIR__ . '/../views/partials/dash_script.php';
    }

    /** A free block of a system page (text, code, image, web page, button). */
    private static function freeBlock(App $app, array $it)
    {
        if ((isset($it['type']) ? $it['type'] : '') === 'snippet') return ''; // snippets need a table (its events)
        $eq = Theme::flavor($app) === 'equation';
        $n = 0;
        $i = 0;
        $it = (new Reports($app))->resolveItem($it, $i);
        if (!$it) return '';
        $title = $app->label(isset($it['title']) ? $it['title'] : '', '');
        $bare = isset($it['card']) && !$it['card'];
        ob_start();
        include __DIR__ . '/../views/partials/dash_block.php';
        return ob_get_clean();
    }
}

/** Menu tree filtered by permissions, independent from the markup (used by every layout/theme). */
class Menu
{
    /** @return array [['kind'=>link|group|header|separator, 'label', 'icon', 'url', 'active', 'newWindow', 'items'=>[]], ...] */
    public static function tree(App $app, ?array $items = null)
    {
        $out = [];
        foreach ($items === null ? $app->config['menu'] : $items as $it) {
            $label = $app->label(isset($it['label']) ? $it['label'] : '', '');
            $icon = !empty($it['icon']) ? $it['icon'] : '';
            switch ($it['type']) {
                case 'group':
                    $sub = self::tree($app, isset($it['items']) ? $it['items'] : []);
                    // headers and separators alone are no content: a group whose items were all hidden by permissions disappears
                    if (!array_filter($sub, function ($s) { return $s['kind'] !== 'header' && $s['kind'] !== 'separator'; })) break;
                    $active = false;
                    foreach ($sub as $s) if (!empty($s['active'])) $active = true;
                    $out[] = ['kind' => 'group', 'label' => $label, 'icon' => $icon ?: 'folder', 'items' => $sub, 'active' => $active, 'id' => 'mg' . substr(md5(json_encode($it)), 0, 8)];
                    break;
                case 'separator':
                    $out[] = ['kind' => 'separator'];
                    break;
                case 'header':
                    $out[] = ['kind' => 'header', 'label' => $label];
                    break;
                case 'link':
                    // a link to a page of this application (index.php?p=ticket) is the current one on that page
                    $q = [];
                    if (!preg_match('~^[a-z][a-z0-9+.-]*:|^//~i', $it['url'])) parse_str((string)parse_url($it['url'], PHP_URL_QUERY), $q);
                    $here = isset($q['p']) && $q['p'] === $app->page && (!isset($q['t']) || (isset($_GET['t']) && $_GET['t'] === $q['t']));
                    $out[] = ['kind' => 'link', 'label' => $label, 'icon' => $icon ?: 'link-45deg', 'url' => $it['url'], 'newWindow' => !empty($it['newWindow']), 'active' => $here];
                    break;
                case 'table':
                    if (!$app->hasTable($it['table']) || !$app->security->can($it['table'], 'S')) break;
                    $t = $app->table($it['table']);
                    $page = isset($it['page']) ? $it['page'] : 'list';
                    if (!$t->enabled($page)) break;
                    $out[] = ['kind' => 'link', 'label' => $label !== '' ? $label : $t->caption(), 'icon' => $icon ?: (!empty($t->def['icon']) ? $t->def['icon'] : 'table'),
                        'url' => $app->url($page, ['t' => $it['table']]), 'active' => isset($_GET['t']) && $_GET['t'] === $it['table'], 'newWindow' => false];
                    break;
                case 'report':
                case 'chart':
                case 'dashboard':
                    $kind = $it['type'] . 's';
                    if (!isset($app->config[$kind][$it['ref']]) || !$app->security->can($it['type'] . ':' . $it['ref'], 'S')) break;
                    $param = ['report' => 'r', 'chart' => 'c', 'dashboard' => 'd'][$it['type']];
                    $out[] = ['kind' => 'link', 'label' => $label !== '' ? $label : $app->label($app->config[$kind][$it['ref']]['title'], $it['ref']),
                        'icon' => $icon ?: ['report' => 'file-earmark-bar-graph', 'chart' => 'bar-chart', 'dashboard' => 'speedometer2'][$it['type']],
                        'url' => $app->url($it['type'], [$param => $it['ref']]), 'active' => isset($_GET[$param]) && $_GET[$param] === $it['ref'], 'newWindow' => false];
                    break;
            }
        }
        return $out;
    }
}

/** CSS/JS of the page: default Bootstrap or the graphic theme imported from a purchased template. */
class Theme
{
    /** $key: 'pack' (application theme) or 'authPack' (login/landing pages theme). */
    public static function pack(App $app, $key = 'pack')
    {
        return isset($app->config['theme'][$key]['id']) ? $app->config['theme'][$key] : null;
    }

    /**
     * Options of the theme: the project's, then the user's choices (cookie mc_theme_<app>, set by the theme
     * customizer of the user menu) when the theme offers them; unknown values are ignored.
     */
    public static function options(App $app, $key = 'pack')
    {
        $pack = self::pack($app, $key);
        $o = $pack && isset($pack['options']) ? $pack['options'] : [];
        $mine = json_decode(isset($_COOKIE[self::cookie($app)]) ? (string)$_COOKIE[self::cookie($app)] : '', true);
        if (!is_array($mine) || !$pack) return $o;
        foreach (self::choices($app, $key) as $c) {
            if (!isset($mine[$c['key']])) continue;
            foreach ($c['values'] as $v) if ((string)$v['id'] === (string)$mine[$c['key']]) $o = array_merge($o, $v['set']);
        }
        return $o;
    }

    public static function choices(App $app, $key = 'pack')
    {
        $pack = self::pack($app, $key);
        return $pack && !empty($pack['choices']) ? $pack['choices'] : [];
    }

    public static function cookie(App $app)
    {
        return 'mc_theme_' . substr(md5($app->root), 0, 8);
    }

    private static function url(App $app, $path)
    {
        $f = $app->root . '/' . $path;
        return $path . (is_file($f) ? '?v=' . filemtime($f) : '');
    }

    /** <link> tags for <head>. */
    public static function css(App $app, $key = 'pack')
    {
        $pack = self::pack($app, $key);
        $h = '';
        if ($pack && !empty($pack['fonts'])) $h .= '<link rel="stylesheet" href="' . h($pack['fonts']) . '">' . "\n";
        if (!$pack || empty($pack['providesBootstrap'])) $h .= '<link rel="stylesheet" href="' . h($app->asset('vendor/bootstrap.min.css')) . '">' . "\n";
        // a user's theme choice may replace a stylesheet (Webarch colours)
        $swap = $pack ? self::options($app, $key) : [];
        $swap = isset($swap['cssSwap']) && is_array($swap['cssSwap']) ? $swap['cssSwap'] : [];
        if ($pack) foreach ($pack['css'] as $c) $h .= '<link rel="stylesheet" href="' . h(self::url($app, 'theme/' . $pack['id'] . '/' . (isset($swap[$c]) ? $swap[$c] : $c))) . '">' . "\n";
        foreach (['bootstrap-icons.min.css', 'dataTables.bootstrap5.min.css', 'responsive.bootstrap5.min.css', 'buttons.bootstrap5.min.css'] as $c) $h .= '<link rel="stylesheet" href="' . h($app->asset('vendor/' . $c)) . '">' . "\n";
        $h .= '<link rel="stylesheet" href="' . h($app->asset('app.css')) . '">' . "\n";
        if (!$pack || !empty($app->config['theme']['primaryOverride'])) $h .= '<style>:root{--mc-primary:' . h($app->config['theme']['primary']) . ';}</style>' . "\n";
        $h .= Pwa::head($app);
        if (is_file($app->root . '/custom/custom.css')) $h .= '<link rel="stylesheet" href="custom/custom.css?v=' . filemtime($app->root . '/custom/custom.css') . '">' . "\n";
        // jQuery early: page snippets imported from .phpr projects may load jQuery plugins.
        if (!$pack || empty($pack['providesJquery'])) $h .= '<script src="' . h($app->asset('vendor/jquery.min.js')) . '"></script>' . "\n";
        return $h;
    }

    /** Own look of a template family ('equation', 'mib'), '' otherwise. */
    public static function flavor(App $app, $key = 'pack')
    {
        $pack = self::pack($app, $key);
        return $pack && !empty($pack['flavor']) ? (string)$pack['flavor'] : '';
    }

    /** Classes for <body> from the flavor of the theme (' mc-eq'). */
    public static function bodyClass(App $app, $key = 'pack')
    {
        $f = self::flavor($app, $key);
        return $f === 'equation' ? ' mc-eq' : ($f === 'mib' ? ' mc-mib' : '');
    }

    /** Attributes for <html>: dark mode handling of the theme. */
    public static function htmlAttrs(App $app, $key = 'pack')
    {
        $pack = self::pack($app, $key);
        $theme = $app->config['theme'];
        $a = ' data-bs-theme="' . h($theme['mode'] === 'dark' ? 'dark' : 'light') . '" data-mode="' . h($theme['mode']) . '"';
        if ($pack && !empty($pack['dark']['attr'])) $a .= ' data-mc-dark-attr="' . h($pack['dark']['attr']) . '"';
        if ($pack && !empty($pack['dark']['bodyClass'])) $a .= ' data-mc-dark-class="' . h($pack['dark']['bodyClass']) . '"';
        return $a;
    }

    /** <script> tags before </body>. */
    public static function js(App $app, $t = null, $charts = false, array $libs = [])
    {
        $charts = $charts || SysPage::$needsCharts; // chart blocks of a system page
        $pack = self::pack($app);
        $s = '';
        if (in_array('map', $libs, true)) $s .= '<link rel="stylesheet" href="' . h($app->asset('vendor/leaflet.css')) . '">' . "\n";
        if ($pack && !empty($pack['providesJquery']) && !empty($pack['jsFirst'])) foreach ($pack['jsFirst'] as $j) $s .= '<script src="' . h(self::url($app, 'theme/' . $pack['id'] . '/' . $j)) . '"></script>' . "\n";
        if (!$pack || empty($pack['providesBootstrap'])) $s .= '<script src="' . h($app->asset('vendor/bootstrap.bundle.min.js')) . '"></script>' . "\n";
        if ($pack) foreach ($pack['js'] as $j) $s .= '<script src="' . h(self::url($app, 'theme/' . $pack['id'] . '/' . $j)) . '"></script>' . "\n";
        foreach (['dataTables.min.js', 'dataTables.bootstrap5.min.js', 'dataTables.responsive.min.js', 'responsive.bootstrap5.min.js', 'dataTables.buttons.min.js', 'buttons.bootstrap5.min.js', 'buttons.colVis.min.js'] as $j) {
            $s .= '<script src="' . h($app->asset('vendor/' . $j)) . '"></script>' . "\n";
        }
        $s .= '<script>window.MC = ' . json_encode(['lang' => $app->lang, 'flavor' => self::flavor($app), 'i18n' => ['total' => t('chart.total'),'confirmDelete' => t('confirm.delete'), 'confirmDeleteSel' => t('confirm.delete_sel'), 'noResults' => t('list.empty'), 'colvis' => t('dt.colvis'), 'all' => t('list.all'),
            'dt' => ['search' => t('dt.search'), 'lengthMenu' => t('dt.lengthMenu'), 'info' => t('dt.info'), 'infoEmpty' => t('dt.infoEmpty'), 'infoFiltered' => t('dt.infoFiltered'), 'zeroRecords' => t('list.empty'), 'emptyTable' => t('list.empty'), 'loadingRecords' => t('dt.loading'), 'processing' => t('dt.loading'),
            'paginate' => ['first' => '«', 'last' => '»', 'next' => '›', 'previous' => '‹']]]], JSON_UNESCAPED_UNICODE) . ';</script>' . "\n";
        if ($charts) $s .= '<script src="' . h($app->asset('vendor/echarts.min.js')) . '"></script><script src="' . h($app->asset('anychart-compat.js')) . '"></script>' . "\n";
        if (in_array('calendar', $libs, true)) $s .= '<script src="' . h($app->asset('vendor/fullcalendar.min.js')) . '"></script><script src="' . h($app->asset('vendor/fullcalendar-locales.min.js')) . '"></script>' . "\n";
        if (in_array('map', $libs, true)) $s .= '<script src="' . h($app->asset('vendor/leaflet.js')) . '"></script>' . "\n";
        $s .= '<script src="' . h($app->asset('vendor/qrcode.js')) . '"></script>' . "\n";
        $s .= '<script src="' . h($app->asset('app.js')) . '"></script>' . "\n";
        if ($t instanceof Table && !empty($t->def['jsFile'])) {
            $s .= '<script>window.MC.page = ' . json_encode(['type' => $app->page, 'table' => $t->name, 'proxy' => Compat::$proxy], JSON_UNESCAPED_UNICODE) . ';</script>'
                . '<script src="' . h($app->asset($t->def['jsFile'])) . '"></script><script src="' . h($app->asset('runner-compat.js')) . '"></script>' . "\n";
        }
        if (is_file($app->root . '/custom/custom.js')) $s .= '<script src="custom/custom.js?v=' . filemtime($app->root . '/custom/custom.js') . '"></script>' . "\n";
        return $s;
    }

    /** Inline script for <head>: apply the remembered light/dark mode before the first paint. */
    public static function modeScript()
    {
        return "<script>(function(){try{var d=document.documentElement,m=localStorage.getItem('mc-theme')||d.getAttribute('data-mode');if(!m||m==='auto')m=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';d.setAttribute('data-bs-theme',m);var a=d.getAttribute('data-mc-dark-attr');if(a)d.setAttribute(a,m);var c=d.getAttribute('data-mc-dark-class');if(c)document.addEventListener('DOMContentLoaded',function(){document.body.classList.toggle(c,m==='dark')})}catch(e){}})()</script>";
    }
}

/** Custom buttons of a page (imported from .phpr projects or defined in the designer). */
class Buttons
{
    public static function html(Table $t, $page, $row, $keys = null)
    {
        $h = '';
        foreach (isset($t->def['buttons']) ? $t->def['buttons'] : [] as $b) {
            if (!in_array($page, $b['pages'], true) || (bool)(!empty($b['row'])) !== (bool)$row) continue;
            $label = $t->app->label(isset($b['label']) ? $b['label'] : '', '');
            $h .= '<button type="button" class="btn btn-sm ' . ($row ? 'btn-link px-1' : 'btn-outline-primary') . ' mc-cbtn" data-table="' . h($t->name) . '" data-btn="' . h($b['id']) . '"'
                . ($keys !== null ? " data-keys='" . h(json_encode($keys)) . "'" : '') . ' title="' . h($label) . '">'
                . (!empty($b['icon']) ? '<i class="bi bi-' . h($b['icon']) . '"></i> ' : '') . ($row && !empty($b['icon']) ? '' : h($label)) . '</button>';
        }
        return $h;
    }
}

/** Time-based one-time passwords (RFC 6238): 6 digits, 30 seconds, SHA-1, like the authenticator apps. */
class Totp
{
    const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

    public static function secret()
    {
        $s = '';
        $bytes = random_bytes(20);
        for ($i = 0; $i < 32; $i++) $s .= self::ALPHABET[ord($bytes[$i % 20]) % 32];
        return $s;
    }

    private static function base32($s)
    {
        $bits = '';
        foreach (str_split(strtoupper(preg_replace('/[^A-Za-z2-7]/', '', $s))) as $c) $bits .= str_pad(decbin(strpos(self::ALPHABET, $c)), 5, '0', STR_PAD_LEFT);
        $out = '';
        foreach (str_split($bits, 8) as $byte) if (strlen($byte) === 8) $out .= chr(bindec($byte));
        return $out;
    }

    public static function code($secret, $time = null)
    {
        $counter = (int)floor(($time === null ? time() : $time) / 30);
        $hash = hash_hmac('sha1', pack('N*', 0) . pack('N*', $counter), self::base32($secret), true);
        $o = ord($hash[19]) & 0xf;
        $n = ((ord($hash[$o]) & 0x7f) << 24) | (ord($hash[$o + 1]) << 16) | (ord($hash[$o + 2]) << 8) | ord($hash[$o + 3]);
        return str_pad((string)($n % 1000000), 6, '0', STR_PAD_LEFT);
    }

    /** Accepts the previous and next 30-second window too (clock drift). */
    public static function verify($secret, $code)
    {
        $code = preg_replace('/\D/', '', (string)$code);
        if (strlen($code) !== 6 || !$secret) return false;
        foreach ([-1, 0, 1] as $d) if (hash_equals(self::code($secret, time() + $d * 30), $code)) return true;
        return false;
    }

    public static function uri($secret, $account, $issuer)
    {
        return 'otpauth://totp/' . rawurlencode($issuer . ':' . $account) . '?secret=' . $secret . '&issuer=' . rawurlencode($issuer) . '&digits=6&period=30';
    }
}
