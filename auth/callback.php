<?php
// GitHub の承認後に戻ってくる。code をトークンに換え、URL の # の後ろに付けてエディタへ戻す
// （# の後ろはサーバに送られない。エディタは受け取ったらすぐ URL から消す）。
require __DIR__ . '/common.php';

$return = (string)($_COOKIE['drgis_auth_return'] ?? '');
setcookie('drgis_auth_return', '', ['expires' => time() - 3600, 'path' => dirname($_SERVER['SCRIPT_NAME']), 'secure' => true, 'httponly' => true, 'samesite' => 'Lax']);
if (!allowed_return($return)) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    exit("時間が経ちすぎたか、戻り先がわかりません。エディタからもう一度ログインしてください。\n");
}
$state = (string)($_GET['state'] ?? '');
if (isset($_GET['error'])) {
    $payload = ['error' => (string)$_GET['error'], 'error_description' => (string)($_GET['error_description'] ?? '')];
} else {
    $payload = token_payload(github_token([
        'code' => (string)($_GET['code'] ?? ''),
        'redirect_uri' => self_url('callback.php'),
    ]));
}
$payload['state'] = $state;
$frag = rtrim(strtr(base64_encode(json_encode($payload)), '+/', '-_'), '=');
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');
header('Location: ' . preg_replace('/#.*$/', '', $return) . '#drgis-auth=' . $frag, true, 302);
