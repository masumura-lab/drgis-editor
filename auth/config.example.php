<?php
// さくらでは、GitHub Actions（.github/workflows/auth.yml）がこの形の config.php を作って置く。
// 手で置く場合も同じ形で、auth/ と同じフォルダに config.php として保存する。
return [
    'client_id' => 'Iv23li...',          // GitHub App の Client ID
    'client_secret' => '...',            // GitHub App の Client secret（公開しない）
    'origins' => ['https://masumura-lab.github.io'],  // エディタを置いている場所
];
