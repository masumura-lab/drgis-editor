<?php
// エディタが期限切れ前にトークンを更新する（GitHub App のユーザートークンは8時間で切れ、
// refresh token は6か月有効）。受け取った refresh token をそのまま GitHub に渡すだけで保存しない。
require __DIR__ . '/common.php';

$origin = (string)($_SERVER['HTTP_ORIGIN'] ?? '');
header('Cache-Control: no-store');
header('Content-Type: application/json; charset=utf-8');
if (in_array($origin, allowed_origins(), true)) {
    header('Access-Control-Allow-Origin: ' . $origin);
    header('Access-Control-Allow-Methods: POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type');
    header('Vary: Origin');
} else {
    http_response_code(403);
    exit(json_encode(['error' => 'origin_not_allowed']));
}
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }
if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); exit(json_encode(['error' => 'method'])); }

$in = json_decode((string)file_get_contents('php://input'), true);
$rt = is_array($in) ? (string)($in['refresh_token'] ?? '') : '';
if ($rt === '') { http_response_code(400); exit(json_encode(['error' => 'no_refresh_token'])); }
$t = token_payload(github_token(['grant_type' => 'refresh_token', 'refresh_token' => $rt]));
if (isset($t['error'])) http_response_code(400);
echo json_encode($t);
