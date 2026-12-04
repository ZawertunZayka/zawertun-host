<?php
function zh_net2ftp_csp(string $html): string
{
    if (!preg_match('/<(?:!doctype|html)\b/i', $html)) {
        return $html;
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
