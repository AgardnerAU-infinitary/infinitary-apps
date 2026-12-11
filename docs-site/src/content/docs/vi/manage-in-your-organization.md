---
source:
  start:
    "47b177deaedd7a2b"
  "#what-you-can-turn-off":
    "76b616b8e61f2914"
  "#allow-only-some-kinds-of-remote-connection":
    "7fd06f337df30086"
  "#ask-the-person-before-another-device-drives-a-computer":
    "afd182ab4ca0e4e3"
  "#download-the-samples":
    "de3629dc4331670d"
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
    "ee0604c45b0b09a0"
  "#what-the-address-answers":
    "e357a208edc3d7fc"
  "#how-each-computer-reads-it":
    "191d5d4a4676b70b"
  "#what-people-see-on-a-managed-computer":
    "85fb0dd13bc3fe8f"
  "#what-the-switches-leave-out":
    "526cad75fc76f61d"
  "#send-usage-errors-and-an-audit-log-to-your-collector":
    "f8a79c67f5187092"
  "#the-managed-settings-file":
    "79c91f2078ffd095"
  "#keep-the-collectors-token-out-of-the-file":
    "3e2e6bce455f7caa"
  "#what-arrives":
    "89c997088b75a360"
  "#the-audit-events":
    "4fdab5b94a3bacad"
  "#forward-audit-events-to-your-siem":
    "abc321695ed3b305"
  "#notice-a-computer-that-stops-reporting":
    "bab1f76afa9a90de"
  "#what-the-audit-log-leaves-out":
    "b8c39dcd133b423f"
title: Quản lý Infinitary trong tổ chức của bạn
description: Dành cho quản trị viên. Tắt trình duyệt của thủy thủ đoàn, quyền truy cập từ xa, Chẩn đoán và báo cáo mức sử dụng của riêng một người, hoặc yêu cầu sự đồng ý trước khi thiết bị khác điều khiển một máy tính, trên các máy tính bạn quản lý, bằng hồ sơ cấu hình Mac, Chính sách Nhóm của Windows hoặc một tệp chính sách, và gửi mức sử dụng, lỗi và nhật ký kiểm tra tới bộ thu thập của riêng bạn.
---

Trang này dành cho quản trị viên của các máy tính chạy Infinitary.
Chính sách bạn đặt sẽ tắt một số phần của Infinitary trên máy tính bạn quản lý, và cả người dùng máy lẫn các dự án nó làm việc đều không thể bật lại.
Infinitary không cần tài khoản hay máy chủ nào của chúng tôi cho việc này: mỗi máy tính đọc chính sách từ những nơi chỉ quản trị viên mới ghi được.

## Những gì bạn có thể tắt {#what-you-can-turn-off}

Mỗi cài đặt là một công tắc: `true` tắt phần của nó, còn `false`, hoặc bỏ trống, không tắt gì cả.

| Khóa | Những gì `true` tắt |
| --- | --- |
| `disableBrowser` | Trình duyệt của thủy thủ đoàn. Không tác vụ nào mở trang web trong trình duyệt riêng của nó, và tác vụ không có thẻ mục **Trình duyệt**. Trình duyệt đang mở sẽ đóng lại. |
| `disableRemoteAccess` | Mọi kết nối từ hoặc tới thiết bị khác. Điện thoại, máy tính bảng và máy tính khác không thể ghép nối hay kết nối, và Tailscale tích hợp, kết nối qua SSH, bản sao thuyền phó giữ trên máy tính khác cùng thông báo trên điện thoại đều dừng. Chỉ cửa sổ và dòng lệnh của chính máy tính này tới được thuyền phó của nó. |
| `disableDiagnostics` | Chẩn đoán. Infinitary không giữ và không gửi Chẩn đoán từ máy tính này hay từ các điện thoại đã ghép nối với nó, và quên ID cài đặt cùng các sự kiện đang chờ gửi. |
| `disableUsageConnection` | Báo cáo mức sử dụng của riêng người dùng. Không thể thêm hay sửa kết nối báo cáo nào trong Cài đặt, và kết nối đã lưu không gửi gì, trong khi **Gỡ bỏ** vẫn còn. Thiết lập báo cáo của công ty trong cài đặt được quản lý của Claude Code không phải kết nối này và vẫn tiếp tục báo cáo. |

Mỗi máy tính đọc chính sách của riêng nó.
Khi một tác vụ chạy trên một máy tính khác của cùng người đó, nó tuân theo chính sách nghiêm ngặt hơn trong hai máy, nên chính sách trên máy tính nơi thuyền phó ở cũng áp dụng cho công việc nó gửi đi nơi khác.
Chẩn đoán và kết nối báo cáo mức sử dụng chỉ gửi từ máy tính nơi thuyền phó ở, nên `disableDiagnostics` và `disableUsageConnection` áp dụng tại đó.

Phiên bản Infinitary không biết một khóa sẽ liệt kê khóa đó trong Cài đặt và không tắt gì vì nó.

## Chỉ cho phép một số loại kết nối từ xa {#allow-only-some-kinds-of-remote-connection}

Thay vì tắt mọi kết nối từ xa, `allowRemoteAccess` liệt kê các loại vẫn được cho phép, và mọi loại nó bỏ ra ngoài đều bị đóng theo cả hai chiều.

| Loại | Những gì nó cho phép |
| --- | --- |
| `phones` | Điện thoại và máy tính bảng: ghép nối chúng, kết nối của chúng, Tailscale tích hợp cho điện thoại ở xa máy tính, và thông báo trên điện thoại. |
| `computer-windows` | Cửa sổ của máy tính khác điều khiển thuyền phó này, và cửa sổ của máy tính này điều khiển thuyền phó của máy khác. |
| `work-computers` | Các máy tính khác chạy công việc: ghép nối chúng bằng liên kết, lệnh hoặc địa chỉ của chúng, tìm máy tính ở gần, Tailscale tích hợp, bản sao thuyền phó giữ ở đó, tiếp quản và di chuyển thuyền phó. |
| `this-computer-users` | Một tài khoản khác trên máy tính này chạy công việc. Nó kết nối qua loopback của chính máy tính, nên riêng loại này không mở gì ra mạng. |

```json
{ "allowRemoteAccess": ["phones", "work-computers"] }
```

Danh sách rỗng không cho phép loại nào, giống như `disableRemoteAccess`.
Khi nhiều nơi đặt danh sách, chỉ những loại mà nơi nào cũng liệt kê mới được cho phép, và `disableRemoteAccess` thắng mọi danh sách.
Nơi không đọc được thì không cho phép loại nào.
Kết nối thuộc một loại bị bỏ khỏi danh sách sẽ đóng ngay.

Mỗi mẫu đều có danh sách này: trong hồ sơ Mac, xóa `disableRemoteAccess` và hai dòng chú thích bao quanh danh sách; trên Windows, bật **Allow only some kinds of remote access** và ghi mỗi loại trên một dòng; với tệp, xóa `disableRemoteAccess` khỏi `managed-policy.json` và thêm `remote-access.json` vào `managed-policy.d`.
Trên Windows, đặt chính sách đó thành **Disabled**, hoặc bật nó mà không có dòng nào, không giới hạn gì, giống như **Not Configured**; để không cho phép loại nào, hãy bật **Turn off remote access** (`disableRemoteAccess`).

## Hỏi người dùng trước khi thiết bị khác điều khiển một máy tính {#ask-the-person-before-another-device-drives-a-computer}

Thêm một công tắc nữa, `requireLocalApproval`, giữ quyền truy cập từ xa bật nhưng hỏi trước.
Trên máy tính mà chính sách của chính nó đặt công tắc này thành `true`, không thiết bị nào khác điều khiển Infinitary ở đó cho đến khi người ngồi trước máy tính đó đồng ý:

- thuyền phó trên máy tính khác mở một cuộc trò chuyện của thủy thủ đoàn ở đó, gửi tin nhắn cho nó, sao chép tệp từ đó, hoặc cập nhật Infinitary ở đó;
- một cửa sổ trên máy tính khác, hoặc điện thoại hay máy tính bảng, điều khiển thuyền phó sống ở đó.

Người đó trả lời trong cửa sổ Infinitary trên máy tính đó, trong thông báo hệ thống có **Cho phép** và **Để sau**, hoặc, trên máy tính không có màn hình, bằng `work allow` và `work end` trong cửa sổ dòng lệnh.
Chương trình do thủy thủ đoàn khởi chạy không thể trả lời.
Một sự đồng ý ghi rõ thiết bị đã hỏi và kéo dài 8 giờ, trừ khi người đó kết thúc sớm hơn trong Cài đặt hoặc bằng `work end`.
Bản cập nhật lần nào cũng hỏi, ghi rõ phiên bản hiện có ở đó và phiên bản sẽ được cập nhật lên.
Trong terminal, `work allow --update` cho phép riêng lần cập nhật đó.
Trong khi máy tính chờ, tác vụ của thiết bị kia hiển thị **Đang chờ đồng ý trên** máy tính đó.
Sau **Để sau**, tác vụ do Infinitary tự đặt sẽ chuyển sang máy tính khác, còn tác vụ bạn đặt trên máy tính đó sẽ chờ trong Kho chờ cho đến khi bạn bắt đầu nó.

## Tải các mẫu {#download-the-samples}

Mỗi mẫu đặt cả năm công tắc thành `true`.
Xóa một khóa, hoặc đặt nó thành `false`, để giữ phần đó bật.

- [Hồ sơ cấu hình Mac](/policy/infinitary.mobileconfig) (`infinitary.mobileconfig`)
- [Mẫu quản trị Windows](/policy/Infinitary.admx) (`Infinitary.admx`) và [tệp ngôn ngữ tiếng Anh của nó](/policy/en-US/Infinitary.adml) (`en-US/Infinitary.adml`)
- [Tệp chính sách](/policy/managed-policy.json) (`managed-policy.json`), và cho thư mục `managed-policy.d` của nó, một [tệp địa chỉ chính sách](/policy/managed-policy.d/policy-address.json) và một [tệp danh sách truy cập từ xa](/policy/managed-policy.d/remote-access.json) cho phép điện thoại và công việc trên máy tính khác

## Chính sách nằm ở đâu {#where-the-policy-lives}

Infinitary đọc mọi nơi dưới đây có chứa chính sách, mỗi lần khởi động và lại trong vòng 30 giây sau khi có thay đổi, không cần khởi động lại.
Không có gì trong thư mục cá nhân của người dùng hay trong dữ liệu riêng của Infinitary được đọc như chính sách.

| Máy tính | Nơi | Ai ghi |
| --- | --- | --- |
| Mac | Hồ sơ cấu hình có phần cài đặt cho `com.getinfinitary.infinitary`, được macOS giữ trong `/Library/Managed Preferences` | Dịch vụ quản lý thiết bị của bạn, hoặc quản trị viên cài hồ sơ |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary` và `HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | Chính sách Nhóm, hoặc bất kỳ công cụ quản lý nào nhập mẫu quản trị hay đặt giá trị registry |
| Mac | `managed-policy.json` trong `/Library/Application Support/Infinitary` | Quản trị viên |
| Windows | `managed-policy.json` trong `C:\ProgramData\Infinitary` | Quản trị viên |
| Linux | `managed-policy.json` trong `/etc/infinitary` | Quản trị viên |

Bên cạnh `managed-policy.json`, mọi tệp `.json` trong thư mục `managed-policy.d` cũng được đọc, nên bạn có thể thêm chính sách theo từng phần.

### Trên máy Mac {#on-a-mac}

Tải `infinitary.mobileconfig` lên dịch vụ quản lý thiết bị của bạn dưới dạng hồ sơ tùy chỉnh, và gán nó cho các máy Mac bạn quản lý.
Phần cài đặt của hồ sơ có loại `com.getinfinitary.infinitary`, và các khóa của nó là những khóa ở trên, mỗi khóa là `<true/>` hoặc `<false/>`.
Để thử trên một máy Mac, hãy mở tệp, rồi phê duyệt nó trong Cài đặt hệ thống → **Cài đặt chung** → **Quản lý thiết bị** bằng mật khẩu quản trị viên.
Hồ sơ được cài cho một tài khoản chỉ áp dụng cho tài khoản đó.

### Trên Windows {#on-windows}

Sao chép `Infinitary.admx` vào `C:\Windows\PolicyDefinitions` và `Infinitary.adml` vào `C:\Windows\PolicyDefinitions\en-US`, hoặc vào kho trung tâm của miền.
Khi đó các chính sách xuất hiện dưới **Administrative Templates** → **Infinitary**, ở cả Computer Configuration lẫn User Configuration.
**Enabled** ghi giá trị `1`, tắt phần của nó, còn **Disabled** ghi `0`, không tắt gì cả.
Nếu không có các mẫu, hãy tự đặt mỗi khóa dưới dạng `REG_DWORD` có giá trị `1` dưới một trong hai khóa chính sách.

### Trên Linux, hoặc dưới dạng tệp trên bất kỳ máy tính nào {#on-linux-or-as-a-file-on-any-computer}

Đặt `managed-policy.json` vào thư mục dành cho hệ điều hành của máy tính, chẳng hạn trên Linux:

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

Tệp là một đối tượng JSON gồm các khóa ở trên, mỗi khóa là `true` hoặc `false`.
Chỉ để quản trị viên ghi được vào thư mục và các tệp trong đó, vì ai xóa được tệp chính sách thì gỡ được chính sách.
Trên Windows, hãy tự tạo `C:\ProgramData\Infinitary` và chỉ cho người dùng thông thường quyền đọc, vì nếu không, bất kỳ tài khoản nào cũng có thể tạo thư mục đó và sở hữu những gì bên trong.

## Giá trị nghiêm ngặt nhất được áp dụng {#the-strictest-value-wins}

Khi có nhiều nơi cùng đặt một khóa, giá trị nghiêm ngặt nhất được áp dụng: một phần bị tắt khi bất kỳ nơi nào tắt nó.
Một nơi đặt khóa thành `false` không bao giờ bật lại những gì nơi khác đã tắt, nên cách duy nhất để gỡ một cài đặt là xóa nó khỏi mọi nơi đặt nó.

Một nơi có chứa chính sách nhưng không đọc được trọn vẹn, chẳng hạn một tệp không phải JSON hợp lệ hay một giá trị sai kiểu, được tính là tắt mọi phần.
Cài đặt nêu tên nơi đó, để bạn thấy cần sửa ở đâu.

## Cung cấp chính sách từ địa chỉ của riêng bạn {#serve-the-policy-from-your-own-address}

Thay vì gửi hồ sơ hay tệp mới mỗi lần, bạn có thể cung cấp chính sách từ một địa chỉ HTTPS của riêng mình, được ký bằng khóa chỉ bạn giữ.
Một nơi trên máy tính chỉ định địa chỉ bằng ba khóa:

| Khóa | Chứa |
| --- | --- |
| `policyAddress` | Địa chỉ, chỉ `https`, không có tên người dùng hay mật khẩu trong đó. |
| `policyKeys` | Từ một đến bốn khóa công khai Ed25519, dạng base64, được phép ký chính sách. |
| `policyRefreshMinutes` | Tần suất đọc lại địa chỉ, từ 15 đến 1440 phút; 60 nếu bỏ trống. |

Mỗi mẫu đều có chúng: trong hồ sơ Mac, xóa hai dòng chú thích bao quanh chúng; trên Windows, bật **Read the policy from an address**; với tệp, thêm `policy-address.json` vào `managed-policy.d`.
Trên Windows, đặt nó thành **Disabled** hoặc **Not configured** thì không đọc địa chỉ nào, và mọi chính sách khác bạn đặt vẫn được áp dụng.
Thay địa chỉ và khóa của mẫu bằng của bạn, vì không ai giữ nửa riêng tư của khóa mẫu và chính sách của nó không bao giờ được áp dụng.

### Địa chỉ trả lời gì {#what-the-address-answers}

Địa chỉ trả lời một đối tượng JSON gồm hai giá trị base64: `policy`, chính xác các byte của chính sách, và `signature`, chữ ký Ed25519 của các byte đó.
Chính sách là một đối tượng JSON chứa `serial`, một số nguyên không bao giờ giảm, thời điểm `expires` tùy chọn, và bất kỳ công tắc nào ở trên:

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

Để tạo khóa và ký chính sách bằng OpenSSL 3:

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

Cung cấp `answer.json` tại địa chỉ đó, và giữ khóa ký ngoài các máy tính bạn quản lý.
Ghim thêm khóa thứ hai để chuyển sang khóa mới mà không bị gián đoạn.

### Mỗi máy tính đọc nó thế nào {#how-each-computer-reads-it}

Mỗi máy tính đọc địa chỉ khi Infinitary khởi động, rồi cứ mỗi `policyRefreshMinutes` phút, và yêu cầu không chứa gì nêu tên máy tính hay người dùng.
Nó kết nối trực tiếp, không qua proxy, và không đi theo chuyển hướng.
Nó chỉ áp dụng một bản khi một khóa đã ghim xác minh được chữ ký, số serial không thấp hơn bản áp dụng gần nhất và bản đó chưa hết hạn, và nó giữ bản tốt gần nhất, bản này vẫn có hiệu lực khi không kết nối được tới địa chỉ, cho đến thời điểm `expires` của nó.
Trước bản tốt đầu tiên, và khi câu trả lời bị ký sai, cũ hơn hoặc đã hết hạn, địa chỉ được tính là không đọc được, tức là tắt mọi phần.

Để triển khai theo từng đợt, hãy cho mỗi nhóm máy tính một hồ sơ hoặc tệp chỉ định địa chỉ riêng của nhóm đó.

## Người dùng thấy gì trên máy tính được quản lý {#what-people-see-on-a-managed-computer}

Cài đặt → **Chung** hiển thị **Do tổ chức của bạn đặt**, chỉ trên máy tính bạn quản lý, với một hàng cho mỗi khóa bạn đặt và nơi nó đến từ đó.
Không có gì ở đó có thể thay đổi trong ứng dụng.
Một nơi không đọc được, và các khóa hay giá trị mà phiên bản này không biết, đều có một hàng riêng.

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="Cài đặt, Chung, với Do tổ chức của bạn đặt nằm giữa Đặt lại Infinitary và Chia sẻ: Trình duyệt tác vụ và Kết nối từ thiết bị khác đều hiển thị Tắt, từ hồ sơ cấu hình." width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="Cài đặt, Chung, với Do tổ chức của bạn đặt nằm giữa Đặt lại Infinitary và Chia sẻ: Trình duyệt tác vụ và Kết nối từ thiết bị khác đều hiển thị Tắt, từ hồ sơ cấu hình." width="984" height="492" />

- Khi trình duyệt của thủy thủ đoàn bị tắt, tác vụ không có thẻ mục **Trình duyệt**, và thủy thủ nào xin trình duyệt sẽ được cho biết tổ chức của bạn đã tắt nó.
  Các đăng nhập trang web giữ từ trước vẫn được liệt kê trong Cài đặt, và **Gỡ bỏ** vẫn còn.
- Khi quyền truy cập từ xa bị tắt, Cài đặt → **Thiết bị** cho biết tổ chức của bạn đã tắt nó, và không có cách nào để ghép nối.
  Các thiết bị đã ghép nối vẫn được liệt kê, và kết nối lại khi chính sách được gỡ, không cần ghép nối lại.
  iPhone hoặc iPad của người dùng hiển thị máy tính này là ngoài tầm với.
- Khi chỉ một số loại kết nối từ xa được cho phép, Cài đặt → **Thiết bị** nêu tên các loại mà tổ chức của bạn cho phép và chỉ cho thêm những loại đó.
  Công tắc **Có thể điều khiển thuyền phó của bạn** hoặc **Có thể nhận công việc** của máy tính đã ghép nối hiển thị là tắt khi loại của nó bị bỏ ra ngoài, với lý do là tổ chức của bạn.
- Khi Chẩn đoán bị tắt, hàng của nó trong Cài đặt → **Chung** hiển thị **Tắt**, cùng nơi đặt nó, thay cho công tắc.
- Khi báo cáo mức sử dụng bị tắt, hàng của nó trong Cài đặt → **Trí tuệ** cũng hiển thị **Tắt** như vậy, và chỉ còn **Gỡ bỏ** cho kết nối đã lưu.
- Khi bắt buộc phải có sự đồng ý, hàng của nó nêu quy tắc, và mỗi sự đồng ý còn hiệu lực được liệt kê với **Kết thúc mọi sự đồng ý** bên cạnh.

Xem [Cài đặt](/vi/settings/#general) để biết phần còn lại của Chung, và [Những gì rời khỏi máy tính của bạn](/vi/what-leaves-your-computer/) để biết mỗi phần gửi gì.

## Những gì các công tắc không bao gồm {#what-the-switches-leave-out}

- Shell của một thủy thủ vẫn có thể chạy lệnh mở trình duyệt mặc định của người dùng, chẳng hạn `open` trên Mac hoặc `xdg-open` trên Linux.
- Các công cụ tải trang web và tìm kiếm web của chính Claude, và mọi lệnh mạng mà shell của thủy thủ chạy, vẫn hoạt động khi trình duyệt của thủy thủ đoàn bị tắt.
- Các liên kết và đăng nhập mà người dùng mở vẫn mở trong trình duyệt mặc định của họ.
- Ứng dụng iPhone và iPad không tự đọc chính sách nào: nó hiển thị máy tính đã tắt quyền truy cập từ xa là ngoài tầm với, mà không nêu tên chính sách.
- Khi quyền truy cập từ xa bị tắt, máy tính vẫn kết nối tới các nhà cung cấp AI bạn dùng và các máy chủ nơi lưu trữ dự án, và vẫn kiểm tra bản cập nhật.

## Gửi mức sử dụng, lỗi và nhật ký kiểm tra tới bộ thu thập của bạn {#send-usage-errors-and-an-audit-log-to-your-collector}

Infinitary gửi tới bộ thu thập OpenTelemetry của tổ chức bạn những gì bạn cần để vận hành nó trên nhiều máy tính: mức sử dụng của mọi nhà cung cấp AI, lỗi, nhịp tim và nhật ký kiểm tra về những gì thủy thủ đoàn đã làm bên ngoài các dự án của người dùng.
Nó không có cài đặt riêng cho việc này: nó đọc thiết lập báo cáo trong cài đặt được quản lý của Claude Code, tệp mà quản trị viên vốn đã dùng để thu thập báo cáo của chính Claude Code.
Nó tự đọc tệp đó, nên một máy tính không ai dùng hay đăng nhập Claude Code cũng gửi báo cáo.
Không gì trong cài đặt riêng của người dùng ghi đè được thiết lập này, và họ không thể gỡ bỏ nó trong ứng dụng.

Mỗi máy tính đọc cài đặt được quản lý của riêng nó và gửi lỗi, nhịp tim và sự kiện kiểm tra của riêng nó.
Máy tính nơi thuyền phó ở gửi mức sử dụng của mọi tác vụ, kể cả các tác vụ nó chạy trên những máy tính khác của người dùng.
Cài đặt → **Chung** nêu tên máy chủ của bộ thu thập trong **Do tổ chức của bạn đặt**.

### Tệp cài đặt được quản lý {#the-managed-settings-file}

Đặt tệp ở nơi Claude Code đọc cài đặt được quản lý trên mỗi hệ thống:

| Máy tính | Vị trí |
| --- | --- |
| Mac | `/Library/Application Support/ClaudeCode/managed-settings.json` |
| Windows | `C:\Program Files\ClaudeCode\managed-settings.json` |
| Linux | `/etc/claude-code/managed-settings.json` |

Infinitary đọc cùng các cài đặt đó khi dịch vụ quản lý thiết bị của bạn phân phối chúng theo một cách khác mà Claude Code đọc được, chẳng hạn hồ sơ cấu hình Mac cho `com.anthropic.claudecode` hoặc sổ đăng ký (registry) của Windows.
Tải một mẫu để bắt đầu:

- [Cài đặt được quản lý cho Mac hoặc Linux](/policy/claude-code/managed-settings.json) (`claude-code/managed-settings.json`)
- [Cài đặt được quản lý cho Windows](/policy/claude-code/windows/managed-settings.json) (`claude-code/windows/managed-settings.json`)

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "OTEL_METRICS_EXPORTER": "otlp",
    "OTEL_LOGS_EXPORTER": "otlp",
    "OTEL_EXPORTER_OTLP_PROTOCOL": "http/protobuf",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "https://otel.example.com:4318",
    "OTEL_LOG_TOOL_DETAILS": "1",
    "OTEL_RESOURCE_ATTRIBUTES": "department=engineering"
  },
  "otelHeadersHelper": "/usr/local/bin/otel-headers"
}
```

| Khóa | Tác dụng |
| --- | --- |
| `CLAUDE_CODE_ENABLE_TELEMETRY` | `1` bật báo cáo. |
| `OTEL_METRICS_EXPORTER` | `otlp` gửi số liệu sử dụng và nhịp tim. |
| `OTEL_LOGS_EXPORTER` | `otlp` gửi bản ghi của mỗi lần gọi AI, lỗi và nhật ký kiểm tra. Không có nó thì không lỗi hay sự kiện kiểm tra nào được gửi. |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf`, `http/json` hoặc `grpc`. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Địa chỉ bộ thu thập của bạn. Khóa riêng của từng loại tín hiệu, chẳng hạn `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, cũng dùng được. |
| `OTEL_LOG_TOOL_DETAILS` | `1` thêm địa chỉ đầy đủ, lệnh và dữ liệu đầu vào của tích hợp vào nhật ký kiểm tra, và thông báo lỗi vào lỗi. Bỏ khóa này đi để chỉ gửi trang web và tên. |
| `OTEL_RESOURCE_ATTRIBUTES` | Nhãn của riêng bạn, chẳng hạn một nhóm, trên mọi bản ghi. |
| `otelHeadersHelper` | Một lệnh in ra các tiêu đề (header) mà bộ thu thập của bạn yêu cầu, chẳng hạn một token. |

Ứng dụng khách của chính Claude Code đọc cùng tệp này và gửi báo cáo của riêng nó, nên công việc của mọi nhà cung cấp đều đến dưới cùng các tên.
Tệp cài đặt được quản lý dùng `policyHelper` khiến Infinitary không gửi gì, vì nó không bao giờ biết trình trợ giúp đó quyết định gì.

### Giữ token của bộ thu thập ngoài tệp {#keep-the-collectors-token-out-of-the-file}

Tệp cài đặt được quản lý phải đọc được bởi mọi tài khoản dùng máy tính, nên token ghi trong đó, chẳng hạn trong `OTEL_EXPORTER_OTLP_HEADERS`, có thể bị mọi tài khoản cục bộ đọc.
Thay vào đó hãy dùng `otelHeadersHelper`: một lệnh in ra một đối tượng JSON gồm các tiêu đề, chẳng hạn `{"Authorization": "Bearer …"}`.
Infinitary chạy nó giống như Claude Code, khi gửi lần đầu và lại sau mỗi 29 phút, nên lệnh có thể cấp một token ngắn hạn.
Hãy để lệnh lấy token từ nơi chỉ những tài khoản phù hợp đọc được, chẳng hạn dịch vụ quản lý thiết bị của bạn hoặc chứng chỉ của chính máy tính, thay vì từ một tệp mà mọi tài khoản đều đọc được.
Claude Code chỉ dùng tiêu đề của lệnh qua `http/protobuf` và `http/json`, nên nếu bạn dùng lệnh này, hãy giữ giao thức của các mẫu.

### Những gì được gửi đến {#what-arrives}

Mọi bản ghi đều mang `infinitary.computer` (`home` cho máy tính nơi thuyền phó ở, `work` cho máy tính chạy tác vụ của nó), tên máy tính dưới dạng `host.name`, tài khoản mà Infinitary chạy dưới dạng `user.name`, và email đăng nhập Claude Code của người dùng dưới dạng `user.email` nếu có.

- **Sử dụng**: các số liệu `claude_code.cost.usage` và `claude_code.token.usage` cùng một bản ghi log `claude_code.api_request` cho mỗi lần gọi AI, mỗi mục có `provider` riêng, giống cách Claude Code đặt tên cho mục của chính nó.
- **Lỗi**: một bản ghi log `infinitary.error` cho mỗi bước thất bại của thuyền phó hoặc một thủy thủ, mỗi tác vụ kết thúc thất bại và mỗi lần các tiến trình của chính Infinitary bị sập, kèm `error.source`, `error.kind`, vai trò, nhà cung cấp và mô hình.
  Khi bật `OTEL_LOG_TOOL_DETAILS`, nó thêm `message` của lỗi, với các khóa bị ẩn và cắt ở 1.000 ký tự.
- **Nhịp tim**: số liệu `infinitary.heartbeat` mỗi 5 phút, và `infinitary.report.waiting` ("Nhận ra máy tính ngừng gửi báo cáo" bên dưới).
- **Sự kiện kiểm tra**: các bản ghi log được nêu bên dưới.

### Các sự kiện kiểm tra {#the-audit-events}

Mỗi sự kiện kiểm tra là một bản ghi log có phần thân là tên của nó, giống các sự kiện của chính Claude Code, kèm `event.name` và `event.timestamp`.
Mỗi sự kiện còn mang:

| Trường | Chứa |
| --- | --- |
| `infinitary.audit.id` | Một mã cho mỗi sự kiện, giống nhau trên mọi bộ thu thập mà nó tới, để có thể bỏ bản lặp. |
| `infinitary.task.id`, `infinitary.task.key` | Tác vụ mà nó thuộc về. |
| `infinitary.role` | `firstmate` hoặc `crewmate`. |
| `infinitary.harness` | `pi`, `claude` hoặc `antigravity`. |

Các sự kiện, trường riêng của chúng, và những gì `OTEL_LOG_TOOL_DETAILS` thêm vào mỗi sự kiện:

- `infinitary.browser.page`: mỗi trang mà trình duyệt của thủy thủ đoàn đã mở hoặc bị từ chối.
  Sự kiện mang trang web dưới dạng `url.domain`, `browser.outcome` (`opened` hoặc `refused`) và, khi bị từ chối, lý do dưới dạng `browser.refusal`.
  Công tắc thêm địa chỉ đầy đủ dưới dạng `url.full`.
- `infinitary.browser.download`: mỗi lượt tải xuống, một lần khi bắt đầu và một lần khi kết thúc (`download.phase`).
  Sự kiện mang `url.domain`, `file.size`, `download.outcome` (`completed`, `cancelled`, `interrupted` hoặc `not-saved`) và, khi kết thúc một lượt đã hoàn tất, mã SHA-256 của tệp dưới dạng `file.hash.sha256`.
  Công tắc thêm `url.full` và tên tệp dưới dạng `file.name`.
- `infinitary.integration.call`: mỗi lần gọi tích hợp.
  Sự kiện mang `integration.kind`, `integration.connection`, `integration.action`, `integration.effect` (`reads`, `changes` hoặc `sends`), `integration.caller`, sự đồng ý đã cho phép nó chạy dưới dạng `integration.approval`, và `integration.outcome` (`ran`, `refused`, `unknown` hoặc `asked`).
  Công tắc thêm dữ liệu đầu vào của lần gọi dưới dạng `integration.input`, cắt ở 2.000 ký tự.
- `claude_code.tool_result` với `tool_name` `Bash`: mỗi lệnh shell mà thuyền phó hoặc một thủy thủ yêu cầu, giống cách Claude Code gửi lệnh của chính nó.
  Sự kiện mang `tool_use_id`, `success`, `duration_ms`, `tool_parameters` với tên chương trình dưới dạng `bash_command`, và mã thoát dưới dạng `infinitary.shell.exit_code` khi biết được.
  Công tắc thêm toàn bộ lệnh và mô tả của nó vào `tool_parameters` dưới dạng `full_command` và `description`, giống như `tool_input`, và thư mục tương đối so với dự án dưới dạng `infinitary.shell.folder`; lệnh được cắt ở 2.000 ký tự.
- `infinitary.shell.job_end`: một lệnh tiếp tục chạy trong nền, khi nó thoát.
  Sự kiện mang `tool_use_id`, `infinitary.shell.job_id`, `infinitary.shell.exit_code`, `success` và `duration_ms`.

Các khóa, token và mật khẩu mà Infinitary nhận ra được ẩn trước khi cắt bất cứ gì, và tên người dùng cùng mật khẩu trong một địa chỉ bị bỏ đi.
Một phiên trên Claude không gửi `claude_code.tool_result` nào của Infinitary: ứng dụng khách của chính Claude Code gửi một bản ghi cho mỗi lệnh của nó, theo cùng `OTEL_LOG_TOOL_DETAILS`.

### Chuyển tiếp sự kiện kiểm tra tới SIEM của bạn {#forward-audit-events-to-your-siem}

Bộ thu thập của bạn có thể gửi các sự kiện kiểm tra tới SIEM của bạn theo tên của chúng, và mọi thứ khác tới hệ thống quan sát (observability) của bạn.
[Ví dụ OpenTelemetry Collector](/policy/otel-collector.yaml) này (`otel-collector.yaml`), dành cho bản phân phối contrib của bộ thu thập, làm đúng việc đó:

```yaml
processors:
  filter/audit-events:
    error_mode: ignore
    logs:
      log_record:
        - >-
          not (body == "infinitary.browser.page"
          or body == "infinitary.browser.download"
          or body == "infinitary.integration.call"
          or body == "claude_code.tool_result"
          or body == "infinitary.shell.job_end")

service:
  pipelines:
    logs/siem:
      receivers: [otlp]
      processors: [filter/audit-events, batch]
      exporters: [otlphttp/siem]
```

Bộ lọc chỉ giữ các sự kiện kiểm tra trong pipeline của SIEM, trong khi các pipeline khác vẫn nhận mọi bản ghi.
`claude_code.tool_result` cũng mang các công cụ khác mà ứng dụng khách của chính Claude Code báo cáo; để chỉ giữ các lệnh shell, hãy viết dòng đó thành `or (body == "claude_code.tool_result" and attributes["tool_name"] == "Bash")`.
Thay các địa chỉ trong ví dụ bằng địa chỉ của bạn, và đặt `SIEM_TOKEN` ở nơi bộ thu thập chạy.

### Nhận ra máy tính ngừng gửi báo cáo {#notice-a-computer-that-stops-reporting}

Mỗi máy tính gửi `infinitary.heartbeat` khi Infinitary khởi động và sau đó mỗi 5 phút, kèm `host.name`, `user.name`, phiên bản dưới dạng `infinitary.version`, mã băm của chính sách mà nó đọc dưới dạng `infinitary.policy.digest` và các phần mà chính sách tắt dưới dạng `infinitary.policy.on`.
Hãy đặt cảnh báo cho máy tính có nhịp tim ngừng lâu hơn thời gian bạn dự kiến một máy tính ngủ hoặc tắt, và cho mã băm khác với phần còn lại trong nhóm của nó, dấu hiệu cho thấy ai đó đã thay đổi hoặc gỡ bỏ chính sách.

Khi không liên lạc được với bộ thu thập, Infinitary giữ những gì nó định gửi trên máy tính trong tối đa 7 ngày hoặc 100 MB, gửi đi khi bộ thu thập phản hồi, rồi gửi một `infinitary.error` với `error.kind` `report_dropped` đếm những gì nó phải bỏ.
`infinitary.report.waiting` đếm các lô đang chờ, nên một khoảng trống theo sau là một đợt dồn dập nghĩa là có sự cố gián đoạn, không phải một máy tính đã im lặng.
Sau một phút gửi thất bại, Cài đặt → **Sử dụng** cho người dùng biết rằng báo cáo không tới được bộ thu thập của bạn.

### Những gì nhật ký kiểm tra không bao gồm {#what-the-audit-log-leaves-out}

- Các tiến trình con của một lệnh, chẳng hạn những gì một script khởi chạy: nhật ký ghi lại mỗi lệnh mà thuyền phó hoặc một thủy thủ yêu cầu.
- Mọi việc người dùng làm trong lúc họ nắm quyền điều khiển trình duyệt của thủy thủ đoàn, chẳng hạn đăng nhập vào một trang web.
- Lời nhắc (prompt), câu trả lời và tiêu đề tác vụ. Ứng dụng khách của chính Claude Code vẫn tuân theo `OTEL_LOG_USER_PROMPTS` như thường lệ.
- Máy tính có cài đặt được quản lý dùng `policyHelper`, và máy tính có cài đặt được quản lý không gửi log.
- Khung (frame) bên trong một trang, và việc chuyển tới `about:blank`.
- Lần gọi tích hợp bị từ chối trước khi được kiểm tra, chẳng hạn lần gọi cho một kết nối không tồn tại.
- Việc thoát của một lệnh nền bị dừng khi tác vụ của nó kết thúc.
- Các lần dùng Bí mật và các lần gộp: Bí mật giữ lịch sử sử dụng của riêng nó.
