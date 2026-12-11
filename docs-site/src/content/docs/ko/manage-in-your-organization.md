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
title: 조직에서 Infinitary 관리하기
description: 관리자용. 관리하는 컴퓨터에서 선원들의 브라우저, 원격 접근, 진단, 각 사람의 사용량 보고를 Mac 프로파일, Windows 그룹 정책 또는 정책 파일로 꺼요.
---

이 페이지는 Infinitary가 실행되는 컴퓨터의 관리자를 위한 거예요.
설정한 정책은 관리하는 컴퓨터에서 Infinitary의 일부를 끄고, 그 컴퓨터를 쓰는 사람도, 그 컴퓨터에서 작업하는 프로젝트도 다시 켤 수 없어요.
이를 위해 계정이나 저희 서버는 필요 없어요. 각 컴퓨터는 관리자만 쓸 수 있는 곳에서 정책을 읽어요.

## 끌 수 있는 것 {#what-you-can-turn-off}

각 설정은 스위치예요. `true`는 해당 부분을 끄고, `false`이거나 설정하지 않으면 아무것도 끄지 않아요.

| 키 | `true`가 끄는 것 |
| --- | --- |
| `disableBrowser` | 선원들의 브라우저. 어떤 작업도 자체 브라우저로 웹 페이지를 열지 않고, 작업에 **브라우저** 탭이 없어요. 이미 열린 브라우저는 닫혀요. |
| `disableRemoteAccess` | 다른 기기와 주고받는 모든 연결. 휴대폰, 태블릿, 다른 컴퓨터는 페어링하거나 연결할 수 없고, 내장 Tailscale, SSH 연결, 다른 컴퓨터에 둔 일등항해사의 사본, 휴대폰 알림이 멈춰요. 이 컴퓨터 자체의 창과 명령줄만 일등항해사에게 닿아요. |
| `disableDiagnostics` | 진단. Infinitary는 이 컴퓨터와 페어링된 휴대폰에서 진단을 보관하지도 보내지도 않고, 설치 ID와 전송을 기다리는 이벤트를 잊어요. |
| `disableUsageConnection` | 그 사람이 직접 설정하는 사용량 보고. 설정에서 보고 연결을 추가하거나 편집할 수 없고, 이미 저장된 연결은 아무것도 보내지 않지만, **제거**는 계속 제공돼요. Claude Code 관리형 설정에 있는 회사의 보고 설정은 이 연결이 아니며 계속 보고해요. |

각 컴퓨터는 자기 정책을 읽어요.
작업이 그 사람의 다른 컴퓨터에서 실행되면 두 컴퓨터의 정책 중 더 엄격한 쪽을 따르므로, 일등항해사가 있는 컴퓨터의 정책은 거기서 다른 곳으로 보내는 작업에도 적용돼요.
진단과 사용량 보고 연결은 일등항해사가 있는 컴퓨터에서만 보내므로, `disableDiagnostics`와 `disableUsageConnection`은 그 컴퓨터에 적용돼요.

키를 모르는 버전의 Infinitary는 그 키를 설정에 표시하고, 그 키에 대해서는 아무것도 끄지 않아요.

## 샘플 내려받기 {#download-the-samples}

각 샘플은 네 스위치를 모두 `true`로 설정해요.
해당 부분을 켜 두려면 키를 삭제하거나 `false`로 설정하세요.

- [Mac 구성 프로파일](/policy/infinitary.mobileconfig) (`infinitary.mobileconfig`)
- [Windows 관리 템플릿](/policy/Infinitary.admx) (`Infinitary.admx`)과 [영어 언어 파일](/policy/en-US/Infinitary.adml) (`en-US/Infinitary.adml`)
- [정책 파일](/policy/managed-policy.json) (`managed-policy.json`)과 그 `managed-policy.d` 폴더에 넣을 [정책 주소 파일](/policy/managed-policy.d/policy-address.json)

## 정책이 있는 곳 {#where-the-policy-lives}

Infinitary는 아래 중 정책이 있는 모든 곳을 시작할 때마다, 그리고 변경 후 30초 안에 다시, 재시작 없이 읽어요.
그 사람의 홈 폴더나 Infinitary 자체 데이터에 있는 것은 절대 정책으로 읽지 않아요.

| 컴퓨터 | 위치 | 쓰는 사람 |
| --- | --- | --- |
| Mac | `com.getinfinitary.infinitary`용 설정 페이로드가 있는 구성 프로파일로, macOS가 `/Library/Managed Preferences`에 보관해요 | 기기 관리 서비스, 또는 프로파일을 설치하는 관리자 |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary`와 `HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | 그룹 정책, 또는 관리 템플릿을 가져오거나 레지스트리 값을 설정하는 관리 도구 |
| Mac | `/Library/Application Support/Infinitary`의 `managed-policy.json` | 관리자 |
| Windows | `C:\ProgramData\Infinitary`의 `managed-policy.json` | 관리자 |
| Linux | `/etc/infinitary`의 `managed-policy.json` | 관리자 |

`managed-policy.json` 옆의 `managed-policy.d` 폴더에 있는 모든 `.json` 파일도 읽으므로, 정책을 여러 조각으로 나눠 추가할 수 있어요.

### Mac에서 {#on-a-mac}

`infinitary.mobileconfig`를 기기 관리 서비스에 사용자 지정 프로파일로 올리고, 관리하는 Mac에 할당하세요.
프로파일의 설정 페이로드 유형은 `com.getinfinitary.infinitary`이고, 키는 위의 키이며 각각 `<true/>` 또는 `<false/>`예요.
Mac 한 대에서 시험해 보려면 파일을 연 다음, 시스템 설정 → **일반** → **기기 관리**에서 관리자 암호로 승인하세요.
한 계정에 설치한 프로파일은 그 계정에만 적용돼요.

### Windows에서 {#on-windows}

`Infinitary.admx`를 `C:\Windows\PolicyDefinitions`에, `Infinitary.adml`을 `C:\Windows\PolicyDefinitions\en-US`에 복사하거나, 도메인의 중앙 저장소에 복사하세요.
그러면 정책이 컴퓨터 구성과 사용자 구성 모두에서 **관리 템플릿** → **Infinitary** 아래에 나타나요.
**사용**은 값 `1`을 써서 해당 부분을 끄고, **사용 안 함**은 `0`을 써서 아무것도 끄지 않아요.
템플릿 없이 하려면 두 정책 키 중 하나 아래에 각 키를 값이 `1`인 `REG_DWORD`로 직접 설정하세요.

### Linux에서, 또는 어느 컴퓨터에서나 파일로 {#on-linux-or-as-a-file-on-any-computer}

`managed-policy.json`을 컴퓨터의 시스템에 맞는 폴더에 두세요. 예를 들어 Linux에서는 이렇게 해요.

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

이 파일은 위의 키로 이루어진 JSON 객체이고, 각 값은 `true` 또는 `false`예요.
정책 파일을 삭제할 수 있는 사람은 정책을 풀 수 있으므로, 폴더와 그 안의 파일은 관리자만 쓸 수 있게 하세요.
Windows에서는 `C:\ProgramData\Infinitary`를 직접 만들고 일반 사용자에게는 읽기 권한만 주세요. 그렇지 않으면 어떤 계정이든 그 폴더를 만들어 안의 내용을 소유할 수 있어요.

## 가장 엄격한 값이 우선해요 {#the-strictest-value-wins}

여러 곳에서 같은 키를 설정하면 가장 엄격한 값이 우선해요. 어느 한 곳이라도 끄면 그 부분은 꺼져요.
키를 `false`로 설정한 곳이 다른 곳에서 끈 것을 다시 켜는 일은 없으므로, 설정을 풀려면 그 설정이 있는 모든 곳에서 삭제하는 수밖에 없어요.

정책은 있지만 전체를 읽을 수 없는 곳, 예를 들어 올바른 JSON이 아닌 파일이나 형식이 잘못된 값은 모든 부분을 끈 것으로 간주돼요.
설정에서 그곳을 알려 주므로 어디를 고쳐야 할지 알 수 있어요.

## 직접 운영하는 주소에서 정책 제공하기 {#serve-the-policy-from-your-own-address}

매번 새 프로파일이나 파일을 보내는 대신, 나만 가진 키로 서명한 정책을 직접 운영하는 HTTPS 주소에서 제공할 수 있어요.
컴퓨터의 한 위치에서 세 가지 키로 주소를 지정해요.

| 키 | 담는 것 |
| --- | --- |
| `policyAddress` | 주소. `https`만 되고, 사용자 이름이나 암호는 넣지 않아요. |
| `policyKeys` | 정책에 서명할 수 있는 Ed25519 공개 키 1~4개, base64 형식. |
| `policyRefreshMinutes` | 주소를 다시 읽는 간격으로, 15~1440분이에요. 설정하지 않으면 60분이에요. |

각 샘플에 이 키들이 들어 있어요. Mac 프로파일에서는 이 키들을 감싼 주석 두 줄을 삭제하고, Windows에서는 **Read the policy from an address**(주소에서 정책 읽기)를 사용으로 설정하고, 파일을 쓸 때는 `policy-address.json`을 `managed-policy.d`에 추가하세요.
샘플 키의 개인 키는 아무도 갖고 있지 않아 그 정책은 절대 적용되지 않으므로, 샘플의 주소와 키를 내 것으로 바꾸세요.

### 주소가 응답하는 내용 {#what-the-address-answers}

주소는 base64 값 두 개로 된 JSON 객체로 응답해요. `policy`는 정책의 정확한 바이트이고, `signature`는 그 바이트의 Ed25519 서명이에요.
정책은 절대 줄어들지 않는 정수인 `serial`, 선택 사항인 시각 `expires`, 그리고 위의 스위치 중 원하는 것을 담은 JSON 객체예요.

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

OpenSSL 3으로 키를 만들고 정책에 서명하려면 다음과 같이 하세요.

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

`answer.json`을 그 주소에서 제공하고, 서명 키는 관리하는 컴퓨터에 두지 마세요.
두 번째 키를 고정해 두면 공백 없이 새 키로 옮겨 갈 수 있어요.

### 각 컴퓨터가 읽는 방식 {#how-each-computer-reads-it}

각 컴퓨터는 Infinitary가 시작할 때, 그리고 그 뒤 `policyRefreshMinutes`마다 주소를 읽으며, 요청에는 컴퓨터나 사람을 알 수 있는 내용이 전혀 없어요.
프록시 없이 직접 연결하고, 리디렉션을 따르지 않아요.
고정한 키로 서명이 확인되고, 일련번호가 마지막으로 적용한 것보다 낮지 않고, 만료되지 않은 사본만 적용하며, 마지막으로 받은 올바른 사본을 보관해 주소에 닿을 수 없는 동안에도 `expires`까지 계속 적용해요.
첫 번째 올바른 사본을 받기 전, 그리고 응답의 서명이 잘못됐거나 더 오래됐거나 만료된 경우에는 주소를 읽을 수 없는 것으로 간주해 모든 부분을 꺼요.

단계적으로 배포하려면 컴퓨터 그룹마다 자기 주소를 지정한 프로파일이나 파일을 주세요.

## 관리되는 컴퓨터에서 보이는 것 {#what-people-see-on-a-managed-computer}

설정 → **일반**에는 관리하는 컴퓨터에서만 **조직에서 설정함**이 표시되고, 설정한 키마다 한 줄씩 그 키가 온 위치와 함께 나타나요.
그곳의 어떤 것도 앱에서 바꿀 수 없어요.
읽을 수 없는 위치, 그리고 이 버전이 모르는 키나 값은 각각 자기 줄을 따로 가져요.

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="설정의 일반에서 Infinitary 재설정과 공유 사이에 조직에서 설정함이 있는 화면. 작업 브라우저와 다른 기기에서의 연결이 모두 꺼짐이고, 구성 프로파일에서 설정됐어요." width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="설정의 일반에서 Infinitary 재설정과 공유 사이에 조직에서 설정함이 있는 화면. 작업 브라우저와 다른 기기에서의 연결이 모두 꺼짐이고, 구성 프로파일에서 설정됐어요." width="984" height="492" />

- 선원들의 브라우저가 꺼져 있으면 작업에 **브라우저** 탭이 없고, 브라우저를 요청한 선원은 조직이 이를 껐다는 안내를 받아요.
  예전부터 보관된 웹사이트 로그인은 설정에 계속 표시되고, **제거**도 계속 제공돼요.
- 원격 접근이 꺼져 있으면 설정 → **기기**에 조직이 이를 껐다고 표시되고, 페어링할 방법은 제공되지 않아요.
  페어링된 기기는 목록에 남고, 정책이 풀리면 다시 페어링하지 않고 다시 연결돼요.
  그 사람의 iPhone이나 iPad에는 이 컴퓨터가 연락 닿지 않음으로 표시돼요.
- 진단이 꺼져 있으면 설정 → **일반**의 해당 줄에 스위치 대신 **꺼짐**과 그것을 설정한 위치가 표시돼요.
- 사용량 보고가 꺼져 있으면 설정 → **지능**의 해당 줄에도 같은 방식으로 **꺼짐**이 표시되고, 이미 저장된 연결에는 **제거**만 제공돼요.

일반의 나머지 항목은 [설정](/ko/settings/#general)을, 각 부분이 보내는 내용은 [컴퓨터 밖으로 나가는 것](/ko/what-leaves-your-computer/)을 보세요.

## 스위치가 다루지 않는 것 {#what-the-switches-leave-out}

- 선원의 셸은 Mac의 `open`이나 Linux의 `xdg-open`처럼 그 사람의 기본 브라우저를 여는 명령을 여전히 실행할 수 있어요.
- Claude 자체의 웹 가져오기·웹 검색 도구, 그리고 선원의 셸이 실행하는 네트워크 명령은 선원들의 브라우저가 꺼져 있어도 계속 작동해요.
- 그 사람이 여는 링크와 로그인은 계속 기본 브라우저에서 열려요.
- iPhone과 iPad 앱은 자체 정책을 읽지 않아요. 원격 접근이 꺼진 컴퓨터를 정책은 언급하지 않고 연락 닿지 않음으로 표시해요.
- 원격 접근이 꺼져 있어도 컴퓨터는 사용하는 AI 제공업체와 프로젝트가 있는 호스트에 계속 연결하고, 업데이트도 계속 확인해요.
