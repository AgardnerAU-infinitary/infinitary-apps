---
source:
  start:
    "b9aff79b75b72acb"
  "#what-you-can-turn-off":
    "76b616b8e61f2914"
  "#download-the-samples":
    "665023ecec23920c"
  "#where-the-policy-lives":
    "02e77818291fbab3"
  "#on-a-mac":
    "77341bfb9189d1cb"
  "#on-windows":
    "b0150aa7b6ea4162"
  "#on-linux-or-as-a-file-on-any-computer":
    "dfbfc48a86d72eba"
  "#the-strictest-value-wins":
    "e5dc282e07ab6033"
  "#serve-the-policy-from-your-own-address":
    "dfc2cc9c93ac7bb7"
  "#what-the-address-answers":
    "e357a208edc3d7fc"
  "#how-each-computer-reads-it":
    "191d5d4a4676b70b"
  "#what-people-see-on-a-managed-computer":
    "4ef91d6093e6c1c4"
  "#what-the-switches-leave-out":
    "526cad75fc76f61d"
title: 組織で Infinitary を管理する
description: 管理者向け。管理するコンピューターで、乗組員のブラウザ、リモートアクセス、診断、各自の使用量レポートを、Mac のプロファイル、Windows のグループ ポリシー、またはポリシーファイルでオフにします。
---

このページは、Infinitary が動くコンピューターの管理者向けです。
設定したポリシーは、管理するコンピューターで Infinitary の一部をオフにし、そのコンピューターを使う人も、そこで作業するプロジェクトも、それをオンに戻せません。
そのために必要なアカウントや私たちのサーバーはありません。各コンピューターは、管理者だけが書き込める場所からポリシーを読み取ります。

## オフにできるもの {#what-you-can-turn-off}

各設定はスイッチです。`true` はその部分をオフにし、`false` または省略した場合は何もオフにしません。

| キー | `true` でオフになるもの |
| --- | --- |
| `disableBrowser` | 乗組員のブラウザ。どのタスクも自分のブラウザで Web ページを開かず、タスクに **ブラウザ** タブはありません。すでに開いているブラウザは閉じます。 |
| `disableRemoteAccess` | ほかのデバイスとのすべての接続。スマートフォン、タブレット、ほかのコンピューターはペアリングも接続もできず、内蔵の Tailscale、SSH での接続、別のコンピューターに置いた一等航海士のコピー、スマートフォンへの通知も止まります。一等航海士に届くのは、このコンピューター自身のウインドウとコマンドラインだけです。 |
| `disableDiagnostics` | 診断。Infinitary はこのコンピューターからも、ペアリングしたスマートフォンからも診断を保存も送信もせず、インストール ID と送信待ちのイベントを消去します。 |
| `disableUsageConnection` | その人自身の使用量レポート。設定でレポート接続を追加も編集もできず、保存済みの接続は何も送りませんが、**削除** は引き続き表示されます。Claude Code の管理対象設定にある会社のレポート設定はこの接続ではなく、引き続き報告します。 |

各コンピューターは自分のポリシーを読み取ります。
タスクがその人の別のコンピューターで実行されるときは、2 台のコンピューターのポリシーのうち厳しいほうに従うので、一等航海士がいるコンピューターのポリシーは、そこからほかへ送る作業にも適用されます。
診断と使用量レポートの接続は一等航海士がいるコンピューターからだけ送るので、`disableDiagnostics` と `disableUsageConnection` はそのコンピューターに適用されます。

キーを知らないバージョンの Infinitary は、そのキーを設定に一覧表示し、それについては何もオフにしません。

## サンプルをダウンロードする {#download-the-samples}

各サンプルは 4 つのスイッチをすべて `true` にしています。
その部分をオンのままにするには、キーを削除するか `false` にします。

- [Mac の構成プロファイル](/policy/infinitary.mobileconfig)（`infinitary.mobileconfig`）
- [Windows の管理用テンプレート](/policy/Infinitary.admx)（`Infinitary.admx`）と[その英語の言語ファイル](/policy/en-US/Infinitary.adml)（`en-US/Infinitary.adml`）
- [ポリシーファイル](/policy/managed-policy.json)（`managed-policy.json`）と、その `managed-policy.d` フォルダー用の[ポリシーのアドレスのファイル](/policy/managed-policy.d/policy-address.json)

## ポリシーの置き場所 {#where-the-policy-lives}

Infinitary は、以下のうちポリシーがある場所をすべて、起動のたびに、また変更から 30 秒以内に、再起動なしで読み取ります。
その人のホームフォルダーや Infinitary 自身のデータにあるものが、ポリシーとして読まれることはありません。

| コンピューター | 場所 | 書き込む人 |
| --- | --- | --- |
| Mac | `com.getinfinitary.infinitary` の設定ペイロードを持つ構成プロファイル。macOS が `/Library/Managed Preferences` に保管します | デバイス管理サービス、またはプロファイルをインストールする管理者 |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary` と `HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | グループ ポリシー、または管理用テンプレートを取り込むかレジストリ値を設定する管理ツール |
| Mac | `/Library/Application Support/Infinitary` の `managed-policy.json` | 管理者 |
| Windows | `C:\ProgramData\Infinitary` の `managed-policy.json` | 管理者 |
| Linux | `/etc/infinitary` の `managed-policy.json` | 管理者 |

`managed-policy.json` と同じ場所にある `managed-policy.d` フォルダー内の `.json` ファイルもすべて読み取るので、ポリシーを分割して追加できます。

### Mac の場合 {#on-a-mac}

`infinitary.mobileconfig` をカスタムプロファイルとしてデバイス管理サービスにアップロードし、管理する Mac に割り当てます。
プロファイルの設定ペイロードのタイプは `com.getinfinitary.infinitary` で、キーは上記のもの、値はそれぞれ `<true/>` か `<false/>` です。
1 台の Mac で試すには、ファイルを開き、システム設定 → **一般** → **デバイス管理** で管理者のパスワードを入力して承認します。
1 つのアカウントにインストールしたプロファイルは、そのアカウントにだけ適用されます。

### Windows の場合 {#on-windows}

`Infinitary.admx` を `C:\Windows\PolicyDefinitions` に、`Infinitary.adml` を `C:\Windows\PolicyDefinitions\en-US` にコピーするか、ドメインのセントラル ストアにコピーします。
するとポリシーが、コンピューターの構成とユーザーの構成の両方で **管理用テンプレート** → **Infinitary** の下に表示されます。
**有効** は値 `1` を書き込み、その部分をオフにします。**無効** は `0` を書き込み、何もオフにしません。
テンプレートを使わない場合は、どちらかのポリシーキーの下に、各キーを値 `1` の `REG_DWORD` として自分で設定します。

### Linux の場合、または任意のコンピューターでファイルとして置く場合 {#on-linux-or-as-a-file-on-any-computer}

`managed-policy.json` を、コンピューターのシステムに応じたフォルダーに置きます。たとえば Linux では次のとおりです。

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

ファイルは上記のキーからなる JSON オブジェクトで、値はそれぞれ `true` か `false` です。
ポリシーファイルを削除できる人はそのポリシーを解除できるので、フォルダーとそのファイルは管理者だけが書き込めるようにしてください。
Windows では `C:\ProgramData\Infinitary` を自分で作成し、標準ユーザーには読み取りだけを許可してください。そうしないと、どのアカウントでもそのフォルダーを作成し、中身を所有できてしまいます。

## 最も厳しい値が優先される {#the-strictest-value-wins}

複数の場所が同じキーを設定している場合は、最も厳しい値が優先されます。いずれかの場所がオフにすれば、その部分はオフです。
キーを `false` にした場所が、別の場所がオフにしたものをオンに戻すことはないので、設定を解除するには、それを設定しているすべての場所から削除するしかありません。

ポリシーがあるのに全体を読み取れない場所、たとえば正しい JSON ではないファイルや型の違う値は、すべての部分をオフにしたものとして扱われます。
設定にその場所が表示されるので、どこを直せばよいかがわかります。

## 自分のアドレスからポリシーを配信する {#serve-the-policy-from-your-own-address}

そのたびに新しいプロファイルやファイルを配る代わりに、自分だけが持つ鍵で署名したポリシーを、自分の HTTPS アドレスから配信できます。
コンピューター上の場所で、3 つのキーを使ってアドレスを指定します。

| キー | 内容 |
| --- | --- |
| `policyAddress` | アドレス。`https` のみで、ユーザー名やパスワードは含めません。 |
| `policyKeys` | ポリシーに署名できる Ed25519 公開鍵を、base64 で 1〜4 個。 |
| `policyRefreshMinutes` | アドレスを読み直す間隔。15〜1440 分で、省略すると 60 分です。 |

各サンプルにこれらが含まれています。Mac のプロファイルでは、それらを囲むコメントの 2 行を削除します。Windows では **Read the policy from an address**（アドレスからポリシーを読み取る）を有効にします。ファイルの場合は `policy-address.json` を `managed-policy.d` に追加します。
サンプルの鍵の秘密鍵は誰も持っておらず、そのポリシーが適用されることはないので、サンプルのアドレスと鍵は自分のものに置き換えてください。

### アドレスが返すもの {#what-the-address-answers}

アドレスは、base64 の 2 つの値からなる JSON オブジェクトを返します。`policy` はポリシーのバイト列そのもの、`signature` はそのバイト列の Ed25519 署名です。
ポリシーは、決して減らない整数 `serial`、省略できる日時 `expires`、そして上記の任意のスイッチを含む JSON オブジェクトです。

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

OpenSSL 3 で鍵を作り、ポリシーに署名するには次のようにします。

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

`answer.json` をそのアドレスで配信し、署名用の鍵は管理するコンピューターに置かないでください。
2 つ目の鍵を固定しておけば、途切れることなく新しい鍵に移行できます。

### 各コンピューターの読み取り方 {#how-each-computer-reads-it}

各コンピューターは、Infinitary の起動時と、その後 `policyRefreshMinutes` ごとにアドレスを読み取ります。リクエストには、コンピューターや人を特定するものは何も含まれません。
プロキシを使わずに直接接続し、リダイレクトはたどりません。
コピーを適用するのは、固定した鍵で署名を検証でき、シリアルが最後に適用したものより小さくなく、有効期限が切れていない場合だけです。最後の正しいコピーは保持され、アドレスに届かない間も `expires` まで適用され続けます。
最初の正しいコピーを得るまでと、応答の署名が正しくない、古い、または期限切れの場合は、アドレスは読み取れないものとして扱われ、すべての部分がオフになります。

段階的に展開するには、コンピューターのグループごとに、それぞれのアドレスを指定したプロファイルやファイルを配布します。

## 管理対象のコンピューターで表示されるもの {#what-people-see-on-a-managed-computer}

設定 → **一般** には、管理対象のコンピューターでだけ **組織による設定** が表示され、設定した各キーとその出どころが 1 行ずつ並びます。
そこにあるものはアプリでは変更できません。
読み取れない場所や、このバージョンが知らないキーや値は、それぞれ専用の行に表示されます。

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="設定の一般で、Infinitary をリセットと共有の間に組織による設定がある画面。タスクのブラウザーとほかのデバイスからの接続はどちらもオフで、出どころは構成プロファイルです。" width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="設定の一般で、Infinitary をリセットと共有の間に組織による設定がある画面。タスクのブラウザーとほかのデバイスからの接続はどちらもオフで、出どころは構成プロファイルです。" width="984" height="492" />

- 乗組員のブラウザがオフのときは、タスクに **ブラウザ** タブがなく、ブラウザを求めた乗組員には組織がオフにしたことが伝えられます。
  以前から保存されている Web サイトのサインインは設定に表示されたままで、**削除** も引き続き使えます。
- リモートアクセスがオフのときは、設定 → **デバイス** に組織がオフにしたことが表示され、ペアリングする方法は表示されません。
  ペアリング済みのデバイスは一覧に残り、ポリシーが解除されると、ペアリングし直さずに再接続します。
  その人の iPhone や iPad では、このコンピューターは連絡がつかないと表示されます。
- 診断がオフのときは、設定 → **一般** のその行に、スイッチの代わりに **オフ** と、それを設定した場所が表示されます。
- 使用量レポートがオフのときは、設定 → **インテリジェンス** のその行に同じように **オフ** と表示され、保存済みの接続には **削除** だけが表示されます。

一般のそのほかの項目は[設定](/ja/settings/#general)を、各部分が送るものは[コンピューターから送られるもの](/ja/what-leaves-your-computer/)を参照してください。

## スイッチの対象外のもの {#what-the-switches-leave-out}

- 乗組員のシェルは、Mac の `open` や Linux の `xdg-open` など、その人の既定のブラウザを開くコマンドを引き続き実行できます。
- Claude 自身の Web 取得ツールと Web 検索ツール、乗組員のシェルが実行するネットワークコマンドは、乗組員のブラウザがオフでも動作します。
- その人が開くリンクやサインインは、引き続きその人の既定のブラウザで開きます。
- iPhone と iPad のアプリは独自のポリシーを読み取りません。リモートアクセスがオフのコンピューターは、ポリシーには触れずに、連絡がつかないと表示します。
- リモートアクセスがオフでも、コンピューターは使用中の AI プロバイダーやプロジェクトのホストに引き続き接続し、アップデートも引き続き確認します。
