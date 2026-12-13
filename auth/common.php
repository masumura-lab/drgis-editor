<?php
// 災害復興GISデータ エディタのログイン中継（GitHub App のユーザー認証）
// GitHub は、ログインの最後の手順（code をトークンに換える）に秘密鍵（client secret）を求め、
// ブラウザから直接は呼べないため、この小さな中継をさくらに置く。トークンはここに保存しない。
declare(strict_types=1);

$CONFIG = @include __DIR__ . '/config.php';
if (!is_array($CONFIG) || empty($CONFIG['client_id']) || empty($CONFIG['client_secret'])) {
    http_response_code(500);
    header('Content-Type: text/plain; charset=utf-8');
    exit("ログインの設定（config.php）がありません。\n");
}

function allowed_origins(): array {
    global $CONFIG;
    return $CONFIG['origins'] ?? ['https://masumura-lab.github.io'];
}

function origin_of(string $url): string {
    $p = parse_url($url);
    if (!$p || empty($p['scheme']) || empty($p['host'])) return '';
    return $p['scheme'] . '://' . $p['host'] . (isset($p['port']) ? ':' . $p['port'] : '');
}

function allowed_return(string $url): bool {
    return $url !== '' && in_array(origin_of($url), allowed_origins(), true);
}

function self_url(string $file): string {
    $dir = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'])), '/');
    return 'https://' . $_SERVER['HTTP_HOST'] . $dir . '/' . $file;
}

// GitHub の token エンドポイントを呼ぶ（code の交換と refresh の両方）
function github_token(array $params): array {
    global $CONFIG;
    $params['client_id'] = $CONFIG['client_id'];
    $params['client_secret'] = $CONFIG['client_secret'];
    $ch = curl_init('https://github.com/login/oauth/access_token');
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => http_build_query($params),
        CURLOPT_HTTPHEADER => ['Accept: application/json', 'User-Agent: drgis-editor-auth'],
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 15,
    ]);
    $body = curl_exec($ch);
    $err = curl_error($ch);
    curl_close($ch);
    if ($body === false) return ['error' => 'network', 'error_description' => $err];
    $json = json_decode($body, true);
    return is_array($json) ? $json : ['error' => 'bad_response'];
}

// エディタに返す項目だけを残す
function token_payload(array $t): array {
    $out = [];
    foreach (['access_token', 'expires_in', 'refresh_token', 'refresh_token_expires_in', 'error', 'error_description'] as $k) {
        if (isset($t[$k])) $out[$k] = $t[$k];
    }
    return $out;
}
