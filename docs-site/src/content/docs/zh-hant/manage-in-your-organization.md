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
title: 在你的組織中管理 Infinitary
description: 給管理員看的。透過 Mac 設定描述檔、Windows 群組原則或原則檔案，在你管理的電腦上關閉船員的瀏覽器、遠端存取、診斷，以及個人自己的用量回報。
---

這一頁寫給執行 Infinitary 的電腦的管理員。
你設定的原則會在你管理的電腦上關閉 Infinitary 的部分功能，使用這台電腦的人和它處理的專案都無法再把它們打開。
這不需要任何帳號，也不需要我們的伺服器：每台電腦都從只有管理員能寫入的地方讀取原則。

## 你可以關閉什麼 {#what-you-can-turn-off}

每項設定都是一個開關：`true` 會關閉對應的部分，`false` 或不寫這個鍵則不會關閉任何東西。

| 鍵 | `true` 關閉的內容 |
| --- | --- |
| `disableBrowser` | 船員的瀏覽器。任何任務都不會在自己的瀏覽器裡開啟網頁，任務也沒有 **瀏覽器** 分頁。已經開啟的瀏覽器會關閉。 |
| `disableRemoteAccess` | 和其他裝置之間的所有連線。手機、平板和其他電腦都無法配對或連線，內建的 Tailscale、透過 SSH 的連線、保存在另一台電腦上的大副副本和手機通知都會停止。只有這台電腦自己的視窗和命令列能連到它的大副。 |
| `disableDiagnostics` | 診斷。Infinitary 不會保留或傳送來自這台電腦或與它配對的手機的診斷，並會忘記它的安裝 ID 和等待傳送的事件。 |
| `disableUsageConnection` | 個人自己的用量回報。無法在設定中新增或編輯回報連線，已儲存的連線不再傳送任何內容，但仍提供 **移除**。Claude Code 受管理設定中的公司回報設定不屬於這種連線，會繼續回報。 |

每台電腦讀取自己的原則。
任務在這個人的另一台電腦上執行時，會遵循兩台電腦的原則中較嚴格的那一個，所以大副所在電腦上的原則，對它送到別處的工作同樣有效。
診斷和用量回報連線只從大副所在的電腦傳送，所以 `disableDiagnostics` 和 `disableUsageConnection` 在那台電腦上生效。

不認識某個鍵的 Infinitary 版本會在設定中列出它，但不會因它關閉任何東西。

## 下載範例 {#download-the-samples}

每個範例都把四個開關設為 `true`。
刪除某個鍵或把它設為 `false`，對應的部分就會保持開啟。

- [Mac 設定描述檔](/policy/infinitary.mobileconfig)（`infinitary.mobileconfig`）
- [Windows 系統管理範本](/policy/Infinitary.admx)（`Infinitary.admx`）和[它的英文語言檔](/policy/en-US/Infinitary.adml)（`en-US/Infinitary.adml`）
- [原則檔案](/policy/managed-policy.json)（`managed-policy.json`），以及放在它的 `managed-policy.d` 資料夾裡的[原則位址檔案](/policy/managed-policy.d/policy-address.json)

## 原則存放的位置 {#where-the-policy-lives}

Infinitary 會讀取下面每個存有原則的位置，每次啟動時讀取一次，位置有變更後 30 秒內再讀取一次，不必重新啟動。
這個人個人資料夾裡的任何東西，以及 Infinitary 自己的資料，都不會被當成原則讀取。

| 電腦 | 位置 | 由誰寫入 |
| --- | --- | --- |
| Mac | 一個設定描述檔，帶有針對 `com.getinfinitary.infinitary` 的設定承載資料，macOS 會把它保存在 `/Library/Managed Preferences` 中 | 你的裝置管理服務，或安裝這個描述檔的管理員 |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary` 和 `HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | 群組原則，或任何能匯入系統管理範本或設定登錄值的管理工具 |
| Mac | `/Library/Application Support/Infinitary` 中的 `managed-policy.json` | 管理員 |
| Windows | `C:\ProgramData\Infinitary` 中的 `managed-policy.json` | 管理員 |
| Linux | `/etc/infinitary` 中的 `managed-policy.json` | 管理員 |

除了 `managed-policy.json`，`managed-policy.d` 資料夾中的每個 `.json` 檔案也會被讀取，所以你可以分成幾部分加入原則。

### 在 Mac 上 {#on-a-mac}

把 `infinitary.mobileconfig` 當作自訂描述檔上傳到你的裝置管理服務，並把它指派給你管理的 Mac。
描述檔的設定承載資料類型是 `com.getinfinitary.infinitary`，其中的鍵就是上面那些，每個都是 `<true/>` 或 `<false/>`。
要在一台 Mac 上試用，請打開這個檔案，然後在「系統設定」→ **一般** → **裝置管理** 中用管理員密碼核准它。
為某個帳號安裝的描述檔只對那個帳號生效。

### 在 Windows 上 {#on-windows}

把 `Infinitary.admx` 複製到 `C:\Windows\PolicyDefinitions`，把 `Infinitary.adml` 複製到 `C:\Windows\PolicyDefinitions\en-US`，或是複製到你網域的中央存放區。
這些原則接著會出現在 **系統管理範本** → **Infinitary** 底下，「電腦設定」和「使用者設定」裡都有。
**已啟用** 會寫入值 `1`，關閉對應的部分；**已停用** 會寫入 `0`，不會關閉任何東西。
如果不用這些範本，也可以在任一原則登錄機碼底下，自己把每個鍵設成值為 `1` 的 `REG_DWORD`。

### 在 Linux 上，或在任何電腦上用檔案設定 {#on-linux-or-as-a-file-on-any-computer}

把 `managed-policy.json` 放到對應電腦系統的資料夾中，例如在 Linux 上：

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

這個檔案是一個由上述鍵組成的 JSON 物件，每個鍵的值都是 `true` 或 `false`。
請讓這個資料夾和裡面的檔案只有管理員能寫入，因為任何能刪除原則檔案的人都能解除它。
在 Windows 上，請自己建立 `C:\ProgramData\Infinitary`，並只給標準使用者讀取權限，否則任何帳號都可能建立這個資料夾，並擁有裡面的內容。

## 最嚴格的值優先 {#the-strictest-value-wins}

當多個位置設定了同一個鍵時，最嚴格的值優先：只要有一個位置關閉了某個部分，它就是關閉的。
把某個鍵設為 `false` 的位置，永遠不會重新打開另一個位置關閉的東西，所以解除一項設定的唯一方法，是從每個設定了它的位置刪除它。

一個存有原則卻無法完整讀取的位置，例如不是有效 JSON 的檔案，或類型不對的值，會被當成關閉了每個部分。
設定會指出這個位置，讓你知道要修正哪裡。

## 從你自己的位址提供原則 {#serve-the-policy-from-your-own-address}

你可以從自己的 HTTPS 位址提供原則，並用只有你持有的金鑰簽署，不必每次都傳送新的描述檔或檔案。
電腦上的某個位置用三個鍵指定這個位址：

| 鍵 | 內容 |
| --- | --- |
| `policyAddress` | 位址，只能是 `https`，裡面不含使用者名稱或密碼。 |
| `policyKeys` | 一到四個可以簽署原則的 Ed25519 公開金鑰，以 base64 編碼。 |
| `policyRefreshMinutes` | 多久重新讀取一次位址，從 15 到 1440 分鐘；不寫時為 60。 |

每個範例都帶有這些鍵：在 Mac 描述檔中，刪除它們前後那兩行註解；在 Windows 上，啟用 **Read the policy from an address**；使用檔案時，把 `policy-address.json` 加到 `managed-policy.d`。
請把範例中的位址和金鑰換成你自己的，因為沒有人持有範例金鑰的私密金鑰，它的原則永遠不會生效。

### 位址回應什麼 {#what-the-address-answers}

這個位址回應一個包含兩個 base64 值的 JSON 物件：`policy` 是原則的原始位元組，`signature` 是這些位元組的 Ed25519 簽章。
原則是一個 JSON 物件，包含 `serial`（一個只增不減的整數）、選用的 `expires` 時間，以及上面的任何開關：

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

用 OpenSSL 3 產生金鑰並簽署原則：

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

在這個位址提供 `answer.json`，並讓簽署金鑰遠離你管理的電腦。
固定第二把金鑰，就能無縫換成新的金鑰。

### 每台電腦怎麼讀取 {#how-each-computer-reads-it}

每台電腦在 Infinitary 啟動時讀取這個位址，之後每隔 `policyRefreshMinutes` 讀取一次，要求中不含任何能指出這台電腦或這個人的資訊。
它直接連線，不經過 Proxy，也不跟隨重新導向。
只有在某把固定的金鑰驗證了副本的簽章、它的序號不低於上次套用的序號，而且尚未過期時，它才會套用這個副本；它會保留最後一個有效副本，在位址無法連線時繼續生效，直到它的 `expires`。
在第一個有效副本到來之前，以及回應的簽章不對、較舊或已過期時，這個位址都會被當成無法讀取，也就是關閉了每個部分。

要分階段推出，請給每組電腦一個指定各自位址的描述檔或檔案。

## 受管理的電腦上會看到什麼 {#what-people-see-on-a-managed-computer}

只有在你管理的電腦上，設定 → **一般** 才會顯示 **由你的組織設定**，你設定的每個鍵各佔一列，並標出它來自哪個位置。
這裡的任何內容都無法在 App 中更改。
無法讀取的位置，以及這個版本不認識的鍵或值，都會各自佔一列。

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="設定的「一般」，「由你的組織設定」位於「重設 Infinitary」和「分享」之間：「任務瀏覽器」和「來自其他裝置的連線」都顯示「關閉」，來自設定描述檔。" width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="設定的「一般」，「由你的組織設定」位於「重設 Infinitary」和「分享」之間：「任務瀏覽器」和「來自其他裝置的連線」都顯示「關閉」，來自設定描述檔。" width="984" height="492" />

- 船員的瀏覽器關閉後，任務沒有 **瀏覽器** 分頁，要求使用瀏覽器的船員會被告知你的組織已關閉它。
  之前保留的網站登入仍會列在設定中，而且仍提供 **移除**。
- 遠端存取關閉後，設定 → **裝置** 會說明你的組織已關閉它，並且不提供任何配對方式。
  已配對的裝置仍會列出，原則解除後會重新連線，不必再次配對。
  這個人的 iPhone 或 iPad 會把這台電腦顯示為連絡不上。
- 診斷關閉後，它在設定 → **一般** 中的那一列會顯示 **關閉** 以及設定它的位置，取代開關。
- 用量回報關閉後，它在設定 → **智慧等級** 中的那一列同樣顯示 **關閉**，對已儲存的連線只提供 **移除**。

「一般」的其他內容請看 [設定](/zh-hant/settings/#general)，每個部分會傳送什麼請看 [哪些東西會離開你的電腦](/zh-hant/what-leaves-your-computer/)。

## 這些開關沒有涵蓋的內容 {#what-the-switches-leave-out}

- 船員的 shell 仍然可以執行打開這個人預設瀏覽器的指令，例如 Mac 上的 `open` 或 Linux 上的 `xdg-open`。
- 船員的瀏覽器關閉後，Claude 自己的網頁擷取和網頁搜尋工具，以及船員的 shell 執行的任何網路指令，都會繼續運作。
- 這個人打開的連結和登入仍會在他的預設瀏覽器中開啟。
- iPhone 和 iPad App 不會讀取自己的原則：它會把遠端存取已關閉的電腦顯示為連絡不上，但不會提到原則。
- 遠端存取關閉後，這台電腦仍會連到你使用的 AI 供應商和專案所在處，也仍會檢查更新。
