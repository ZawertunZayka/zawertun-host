<?php
function zh_net2ftp_csp(string $html): string
{
    if (!preg_match('/<(?:!doctype|html)\b/i', $html)) {
        return $html;
    }
    $html = str_replace(["\r\n", "\r"], "\n", $html);
    if (isset($GLOBALS['net2ftp_globals']['password_encrypted'])) {
        $encrypted = (string) $GLOBALS['net2ftp_globals']['password_encrypted'];
        if ($encrypted !== '') $html = str_replace($encrypted, '', $html);
    }
    $standalone = ($_SERVER['HTTP_X_ZH_STANDALONE'] ?? '') === '1';
    if ($standalone) {
        $challenge = $_SERVER['HTTP_X_ZH_BRIDGE'] ?? '';
        if (!preg_match('/^[a-f0-9]{64}$/D', $challenge)) {
            http_response_code(403);
            return 'Brak sesji Net2FTP.';
        }
        // Keep the frame opaque. Its form data travels only to the same host's
        // parent, which determines the destination without trusting the frame.
        $source = file_get_contents(__DIR__ . '/frame.js');
        if (!$source) { http_response_code(503); return 'Brak modułu formularzy.'; }
        $script = str_replace('__PROOF__', $challenge, $source);
        $hash = base64_encode(hash('sha256', $script, true));
        // No reflected script, event handler, JavaScript URI or external library
        // is a source of trust. Only our packaged adapter receives a CSP hash.
        $html = preg_replace('~<script\b[^>]*>.*?</script\s*>~is', '', $html);
        $html = preg_replace_callback('~<[a-zA-Z][^>]*>~', static function ($tag) {
            $clean = preg_replace('~\son[a-z]+="[^"]*"~i', '', str_ireplace(' onclick="', ' data-zh-action="', $tag[0]));
            return str_ireplace(' href="javascript:', ' data-zh-action="', $clean);
        }, $html);
        header_remove('Content-Security-Policy');
        header("Content-Security-Policy: default-src 'none'; script-src 'sha256-$hash'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-downloads");
        return str_replace('<head>', '<head><script>'.$script.'</script>', $html);
    }
    $sources = [];
    if (preg_match_all('/<script\b([^>]*)>(.*?)<\/script\s*>/is', $html, $blocks, PREG_SET_ORDER)) {
        foreach ($blocks as $block) {
            if (preg_match('/\bsrc\s*=/i', $block[1])) {
                continue;
            }
            $sources[base64_encode(hash('sha256', $block[2], true))] = true;
        }
    }
    if (preg_match_all('/\son[a-z]+\s*=\s*(?:"([^"]*)"|\'([^\']*)\')/is', $html, $handlers, PREG_SET_ORDER)) {
        foreach ($handlers as $handler) {
            $code = html_entity_decode($handler[1] !== '' ? $handler[1] : $handler[2], ENT_QUOTES | ENT_HTML5, 'UTF-8');
            $sources[base64_encode(hash('sha256', $code, true))] = true;
        }
    }
    $hashes = implode(' ', array_map(static fn(string $hash): string => "'sha256-$hash'", array_keys($sources)));
    $scriptPolicy = "'self'" . ($hashes === '' ? '' : ' ' . $hashes . " 'unsafe-hashes'");
    $policy = "default-src 'self'; script-src $scriptPolicy; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-downloads";
    if (strlen($policy) > 7000) {
        http_response_code(500);
        return 'Strona menedżera plików przekracza limit polityki bezpieczeństwa przeglądarki.';
    }
    header_remove('Content-Security-Policy');
    header("Content-Security-Policy: $policy");
    return $html;
}
ob_start('zh_net2ftp_csp');
// The upstream file helpers refer to ext-ftp mode constants even for SFTP.
// The image does not need the plaintext FTP extension.
if (!defined('FTP_ASCII')) define('FTP_ASCII', 1);
if (!defined('FTP_BINARY')) define('FTP_BINARY', 2);

$password = @file_get_contents('/run/secrets/sftp-password');
if (!is_string($password) || trim($password) === '') {
    http_response_code(503);
    exit('Menedżer plików jest chwilowo niedostępny.');
}

$allowedStates = ['browse', 'newdir', 'newfile', 'upload', 'edit', 'rename', 'copymovedelete', 'chmod', 'view', 'findstring', 'calculatesize', 'logout', 'clearcookies', 'consent'];
$requestedState = $_POST['state'] ?? $_GET['state'] ?? 'browse';
if (!is_string($requestedState) || !in_array($requestedState, $allowedStates, true)) {
    http_response_code(404);
    exit;
}

if (($_SERVER['HTTP_X_ZH_STANDALONE'] ?? '') === '1') {
    $sub = $_POST['state2'] ?? '';
    if (!in_array($requestedState, ['browse', 'newdir', 'upload', 'edit', 'rename', 'copymovedelete'], true)
        || ($requestedState === 'copymovedelete' && $sub !== 'delete')
        || ($requestedState === 'browse' && !in_array($sub, ['','main'], true))) {
        http_response_code(403);
        exit('Ta operacja jest wyłączona.');
    }
    $_POST['textareaType'] = 'plain';
}
if (isset($_FILES['archive']) && array_filter((array) ($_FILES['archive']['name'] ?? []))) {
    http_response_code(403);
    exit('Rozpakowywanie archiwów jest wyłączone.');
}
unset($_FILES['archive']);
foreach (['protocol2','ftpserver2','ftpserverport2','username2','password2','password_encrypted2'] as $name) {
    unset($_POST[$name], $_GET[$name]);
}
$_POST['state'] = $requestedState;
$_POST['language'] = 'pl';
$_POST['state2'] = is_string($_POST['state2'] ?? $_GET['state2'] ?? null) ? ($_POST['state2'] ?? $_GET['state2']) : 'main';
$_POST['protocol'] = 'FTP-SSH';
$_POST['ftpserver'] = 'zh-sftp';
$_POST['ftpserverport'] = '2222';
$_POST['username'] = 'net2ftp';
$_POST['password'] = trim($password);
$_POST['directory'] = is_string($_POST['directory'] ?? $_GET['directory'] ?? null) ? ($_POST['directory'] ?? $_GET['directory']) : '/files';
unset($_POST['password_encrypted'], $_GET['password'], $_GET['password_encrypted'], $password);
