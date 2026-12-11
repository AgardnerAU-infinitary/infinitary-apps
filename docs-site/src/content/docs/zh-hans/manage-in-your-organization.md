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
title: 在你的组织中管理 Infinitary
description: 面向管理员。通过 Mac 配置描述文件、Windows 组策略或策略文件，在你管理的电脑上关闭船员的浏览器、远程访问、诊断以及个人自己的用量报告。
---

本页面向运行 Infinitary 的电脑的管理员。
你设置的策略会在你管理的电脑上关闭 Infinitary 的部分功能，使用这台电脑的人和它所处理的项目都无法重新开启它们。
这不需要任何账户，也不需要我们的服务器：每台电脑都从只有管理员才能写入的位置读取策略。

## 你可以关闭什么 {#what-you-can-turn-off}

每项设置都是一个开关：`true` 会关闭对应的部分，`false` 或不写这个键则不关闭任何内容。

| 键 | `true` 关闭的内容 |
| --- | --- |
| `disableBrowser` | 船员的浏览器。任何任务都不会在自己的浏览器中打开网页，任务也没有“**浏览器**”标签页。已经打开的浏览器会关闭。 |
| `disableRemoteAccess` | 与其他设备之间的所有连接。手机、平板电脑和其他电脑都无法配对或连接，内置的 Tailscale、通过 SSH 的连接、保存在另一台电脑上的大副副本和手机通知都会停止。只有这台电脑自己的窗口和命令行能连到它的大副。 |
| `disableDiagnostics` | 诊断。Infinitary 不会保留或发送来自这台电脑或与它配对的手机的诊断，并会忘记它的安装 ID 和等待发送的事件。 |
| `disableUsageConnection` | 个人自己的用量报告。无法在设置中添加或编辑报告连接，已保存的连接不再发送任何内容，但仍提供“**移除**”。Claude Code 托管设置中的公司报告设置不属于这种连接，会继续报告。 |

每台电脑读取自己的策略。
任务在这个人的另一台电脑上运行时，会遵循两台电脑的策略中更严格的那一个，所以大副所在电脑上的策略，对它发往别处的工作同样有效。
诊断和用量报告连接只从大副所在的电脑发送，所以 `disableDiagnostics` 和 `disableUsageConnection` 在那台电脑上生效。

不认识某个键的 Infinitary 版本会在设置中列出它，但不会因它关闭任何内容。

## 下载示例 {#download-the-samples}

每个示例都把四个开关设为 `true`。
删除某个键或把它设为 `false`，就会让对应的部分保持开启。

- [Mac 配置描述文件](/policy/infinitary.mobileconfig)（`infinitary.mobileconfig`）
- [Windows 管理模板](/policy/Infinitary.admx)（`Infinitary.admx`）及[其英文语言文件](/policy/en-US/Infinitary.adml)（`en-US/Infinitary.adml`）
- [策略文件](/policy/managed-policy.json)（`managed-policy.json`），以及放在其 `managed-policy.d` 文件夹中的[策略地址文件](/policy/managed-policy.d/policy-address.json)

## 策略存放的位置 {#where-the-policy-lives}

Infinitary 会读取下面每个存有策略的位置，每次启动时读取一次，位置发生变化后 30 秒内再读取一次，无需重新启动。
这个人主文件夹中的任何内容，以及 Infinitary 自己的数据，都不会被当作策略读取。

| 电脑 | 位置 | 由谁写入 |
| --- | --- | --- |
| Mac | 一个配置描述文件，带有针对 `com.getinfinitary.infinitary` 的设置负载，macOS 会把它保存在 `/Library/Managed Preferences` 中 | 你的设备管理服务，或安装该描述文件的管理员 |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary` 和 `HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | 组策略，或任何能导入管理模板或设置注册表值的管理工具 |
| Mac | `/Library/Application Support/Infinitary` 中的 `managed-policy.json` | 管理员 |
| Windows | `C:\ProgramData\Infinitary` 中的 `managed-policy.json` | 管理员 |
| Linux | `/etc/infinitary` 中的 `managed-policy.json` | 管理员 |

除了 `managed-policy.json`，`managed-policy.d` 文件夹中的每个 `.json` 文件也会被读取，所以你可以分几部分添加策略。

### 在 Mac 上 {#on-a-mac}

把 `infinitary.mobileconfig` 作为自定义描述文件上传到你的设备管理服务，并把它分配给你管理的 Mac。
描述文件的设置负载类型为 `com.getinfinitary.infinitary`，其中的键就是上面那些，每个都是 `<true/>` 或 `<false/>`。
要在一台 Mac 上试用，请打开该文件，然后在“系统设置”→“**通用**”→“**设备管理**”中用管理员密码批准它。
为某个账户安装的描述文件只对该账户生效。

### 在 Windows 上 {#on-windows}

把 `Infinitary.admx` 复制到 `C:\Windows\PolicyDefinitions`，把 `Infinitary.adml` 复制到 `C:\Windows\PolicyDefinitions\en-US`，或者复制到你所在域的中央存储。
这些策略随后会出现在“**管理模板**”→“**Infinitary**”下，“计算机配置”和“用户配置”中都有。
“**已启用**”会写入值 `1`，关闭对应的部分；“**已禁用**”会写入 `0`，不关闭任何内容。
如果不用这些模板，也可以在任一策略注册表项下，自己把每个键设为值为 `1` 的 `REG_DWORD`。

### 在 Linux 上，或在任何电脑上用文件设置 {#on-linux-or-as-a-file-on-any-computer}

把 `managed-policy.json` 放到对应电脑系统的文件夹中，例如在 Linux 上：

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

这个文件是一个由上述键组成的 JSON 对象，每个键的值为 `true` 或 `false`。
请让这个文件夹及其中的文件只有管理员可以写入，因为任何能删除策略文件的人都能解除它。
在 Windows 上，请自己创建 `C:\ProgramData\Infinitary`，并只给标准用户读取权限，否则任何账户都可能创建这个文件夹，并拥有其中的内容。

## 最严格的值生效 {#the-strictest-value-wins}

当多个位置设置了同一个键时，最严格的值生效：只要有一个位置关闭了某个部分，它就是关闭的。
把某个键设为 `false` 的位置，永远不会重新开启另一个位置关闭的内容，所以解除一项设置的唯一办法，是从每个设置了它的位置删除它。

一个存有策略却无法完整读取的位置，例如不是有效 JSON 的文件，或类型不对的值，会被视为关闭了每个部分。
设置会指出这个位置，方便你看清要修正哪里。

## 从你自己的地址提供策略 {#serve-the-policy-from-your-own-address}

你可以从自己的 HTTPS 地址提供策略，并用只有你持有的密钥签名，而不必每次都发送新的描述文件或文件。
电脑上的某个位置用三个键指定这个地址：

| 键 | 内容 |
| --- | --- |
| `policyAddress` | 地址，只能是 `https`，其中不含用户名或密码。 |
| `policyKeys` | 一到四个可以为策略签名的 Ed25519 公钥，采用 base64 编码。 |
| `policyRefreshMinutes` | 多久重新读取一次地址，从 15 到 1440 分钟；不写时为 60。 |

每个示例都带有这些键：在 Mac 描述文件中，删除它们前后那两行注释；在 Windows 上，启用“**Read the policy from an address**”；使用文件时，把 `policy-address.json` 添加到 `managed-policy.d`。
请把示例中的地址和密钥换成你自己的，因为没有人持有示例密钥的私钥部分，它的策略永远不会生效。

### 地址返回什么 {#what-the-address-answers}

这个地址返回一个包含两个 base64 值的 JSON 对象：`policy` 是策略的原始字节，`signature` 是这些字节的 Ed25519 签名。
策略是一个 JSON 对象，包含 `serial`（一个只增不减的整数）、可选的 `expires` 时间，以及上面的任意开关：

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

用 OpenSSL 3 生成密钥并为策略签名：

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

在这个地址提供 `answer.json`，并让签名密钥远离你管理的电脑。
固定第二个密钥，就能无缝切换到新密钥。

### 每台电脑如何读取 {#how-each-computer-reads-it}

每台电脑在 Infinitary 启动时读取这个地址，之后每隔 `policyRefreshMinutes` 读取一次，请求中不含任何能指明这台电脑或这个人的信息。
它直接连接，不经过代理，也不跟随重定向。
只有当某个固定的密钥验证了副本的签名、其序列号不低于上次应用的序列号且尚未过期时，它才会应用这个副本；它会保留最后一个有效副本，在地址无法访问时继续生效，直到其 `expires`。
在第一个有效副本到来之前，以及应答签名不对、较旧或已过期时，这个地址都被视为无法读取，也就是关闭了每个部分。

要分阶段推出，请给每组电脑一个指定其各自地址的描述文件或文件。

## 被管理的电脑上会看到什么 {#what-people-see-on-a-managed-computer}

只有在你管理的电脑上，设置 → “**通用**”才会显示“**由你的组织设置**”，你设置的每个键各占一行，并标明它来自哪个位置。
这里的任何内容都无法在应用中更改。
无法读取的位置，以及这个版本不认识的键或值，都会各自占一行。

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="设置的“通用”，“由你的组织设置”位于“重置 Infinitary”和“共享”之间：“任务浏览器”和“来自其他设备的连接”都显示“关闭”，来自配置描述文件。" width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="设置的“通用”，“由你的组织设置”位于“重置 Infinitary”和“共享”之间：“任务浏览器”和“来自其他设备的连接”都显示“关闭”，来自配置描述文件。" width="984" height="492" />

- 船员的浏览器关闭后，任务没有“**浏览器**”标签页，请求浏览器的船员会被告知你的组织已关闭它。
  之前保留的网站登录仍会列在设置中，并且仍提供“**移除**”。
- 远程访问关闭后，设置 → “**设备**”会说明你的组织已关闭它，并且不提供任何配对方式。
  已配对的设备仍会列出，策略解除后会重新连接，无需再次配对。
  这个人的 iPhone 或 iPad 会把这台电脑显示为无法联系。
- 诊断关闭后，它在设置 → “**通用**”中的那一行会显示“**关闭**”以及设置它的位置，取代开关。
- 用量报告关闭后，它在设置 → “**智能**”中的那一行同样显示“**关闭**”，对于已保存的连接只提供“**移除**”。

“通用”的其余内容请参阅[设置](/zh-hans/settings/#general)，每个部分发送什么请参阅[哪些内容会离开你的电脑](/zh-hans/what-leaves-your-computer/)。

## 这些开关不涵盖的内容 {#what-the-switches-leave-out}

- 船员的 shell 仍然可以运行打开这个人默认浏览器的命令，例如 Mac 上的 `open` 或 Linux 上的 `xdg-open`。
- 船员的浏览器关闭后，Claude 自己的网页获取和网页搜索工具，以及船员的 shell 运行的任何网络命令，都会继续工作。
- 这个人打开的链接和登录仍会在其默认浏览器中打开。
- iPhone 和 iPad 应用不读取自己的策略：它会把远程访问已关闭的电脑显示为无法联系，但不会提到策略。
- 远程访问关闭后，这台电脑仍会连接你使用的 AI 提供商和项目托管处，也仍会检查更新。
