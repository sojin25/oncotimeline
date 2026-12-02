# GitHub Codespaces 版（ライブ AI）— 先生用の手順

1 つのポート（8080）で、画面・API・デモデータ（HAPI + Orthanc）がすべて動く。SIIM のキーは要らない。

## 事前（1 回だけ）

1. デモデータをリリースに上げる（先生の Mac で、ローカルの HAPI :8090 と Orthanc :8042 を起動した状態）。
   `bash deploy/seed/export.sh` → `deploy/seed/out/` に 4 ファイルができる（合計約 3.4 GB。1 ファイル 2 GiB 未満）。
   これをこのリポジトリのリリース（タグ `seed-v1`、**非公開リポジトリのリリース**）に 4 つとも添付する。
   `gh release create seed-v1 deploy/seed/out/seed-* -R sojin25/rsna-hackathon-tsukurad --title seed-v1 --notes "demo data"`
2. GitHub の Settings → Secrets and variables → **Codespaces** → New repository secret：
   名前 `ANTHROPIC_API_KEY`、値は使うキー（リポジトリ限定）。ファイルには書かれない。
3. GitHub の Settings → Codespaces → **Default idle timeout** を 240 分にする（既定 30 分で止まる）。

## 起動

4. リポジトリの **Code → Codespaces → ⋯ → New with options** で Machine type を **4-core** にして作成。
5. 作成後、自動で `postStartCommand` が走る。ターミナルのログに `[up] ready: https://…-8080.app.github.dev` が出るまで待つ
   （初回はイメージのビルドとデータの取り込みで 10〜20 分。2 回目以降は 1〜2 分）。
6. 下の「PORTS」タブの **OncoTimeline (8080)** を開く（Private のまま。自分の GitHub ログインでだけ開ける）。
   この通常モードでは右上の Settings が使える（審査員が自分のキーを貼れる）。

## 公開して見せる（ライブ AI の公開 URL）

7. ターミナルで `bash deploy/codespaces/up.sh public`（PUBLIC_MODE=1、LIVE_UNTIL=2026-12-04T18:00:00-06:00、全体の上限 30 ドル、
   Settings の API は 404、接続元ごとの回数の制限）。モードは記憶され、Codespace を再開しても保たれる。
8. PORTS タブで 8080 を右クリック → Port Visibility → **Public**。同じタブの URL をコピーして共有する。
   （通常モードのまま Public にしない。Settings が誰にでも開く。）
9. 通常モードへ戻す: `bash deploy/codespaces/up.sh normal`、ポートを Private に戻す。

## 終わるとき

10. 12 月 4 日 6:00 PM CT 以降は AI は止まる（控えの答えは出る）。使い終わったら
    github.com/codespaces で **Stop**、不要になれば **Delete**（データごと消える）。
    ポートを Public にしたまま放置しない。

## 費用

- Free プランは 1 か月 120 core-hours。4-core は 1 時間で 4 core-hours を使うので **約 30 時間**分。
- 超えた分は 4-core で約 $0.36/時間。有料で使うなら Settings → Billing → **Spending limit**（Codespaces）を先に設定する。
  上限が 0 のままだと、無料枠を使い切った時点で止まる。
- 保存領域（storage）にも課金がある。使わない Codespace は Delete。
- AI の費用は別。上限は通常 60 ドル、公開モードは 30 ドル（アプリ側の歯止め）。

## うまくいかないとき

- 取り込みで `WARNING: could not download release` → リリース `seed-v1` が無い、または添付が足りない。上げ直して `bash deploy/codespaces/up.sh`。
- ログ: `docker compose -f deploy/codespaces/docker-compose.yml logs -f backend`（キーは出ない）。
- 取り込みのやり直し: `docker compose -f deploy/codespaces/docker-compose.yml down -v && rm -rf deploy/codespaces/data && bash deploy/codespaces/up.sh`。

## 仕組み（メモ）

- `.devcontainer/` が Docker-in-Docker・Node・gh を入れ、起動のたびに `deploy/codespaces/up.sh` を実行する。
- `deploy/codespaces/docker-compose.yml`: HAPI・Orthanc・backend（uvicorn 1 ワーカー）・Caddy。公開するのは 8080 だけ。
  HAPI/Orthanc は Codespace の 127.0.0.1 にだけ開き、転送しない（`otherPortsAttributes: ignore`）。
- Caddy は backend と同じネットワークの中で動くので、backend から見て接続元は 127.0.0.1。だから自分の（Private な）Codespace では Settings が使え、
  公開モードでは `PUBLIC_MODE` が Settings を 404 にする。
- Caddy は `X-Forwarded-For` を右から読み、最初の非プライベート IP 1 つに上書きして backend へ渡す（`TRUST_PROXY=1`）。左側に偽の値を足しても無視される。
