<?php
// エディタの「GitHubでログイン」から来る。戻り先と state を確かめて GitHub の承認画面へ送る。
require __DIR__ . '/common.php';

$return = (string)($_GET['return'] ?? '');
$state = (string)($_GET['state'] ?? '');
if (!allowed_return($return) || !preg_match('/^[A-Za-z0-9_-]{16,128}$/', $state)) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    exit("戻り先が正しくありません。\n");
}
// 戻り先は GitHub から帰ってきたときに使う（10分だけ有効）
setcookie('drgis_auth_return', $return, [
    'expires' => time() + 600, 'path' => dirname($_SERVER['SCRIPT_NAME']),
    'secure' => true, 'httponly' => true, 'samesite' => 'Lax',
]);
$q = http_build_query([
    'client_id' => $CONFIG['client_id'],
    'redirect_uri' => self_url('callback.php'),
    'state' => $state,
]);
header('Cache-Control: no-store');
header('Location: https://github.com/login/oauth/authorize?' . $q, true, 302);
