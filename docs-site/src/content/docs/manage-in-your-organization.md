---
title: Manage Infinitary in your organization
description: For administrators. Turn off the crew's browser, remote access, Diagnostics and a person's own usage reporting on the computers you manage, with a Mac profile, Windows Group Policy or a policy file.
---

This page is for the administrator of computers that run Infinitary.
A policy you set turns parts of Infinitary off on a computer you manage, and neither the person using it nor the projects it works in can turn them back on.
Infinitary needs no account and no server of ours for this: each computer reads the policy from places only an administrator can write.

## What you can turn off

Each setting is a switch: `true` turns its part off, and `false`, or leaving it out, turns nothing off.

| Key | What `true` turns off |
| --- | --- |
| `disableBrowser` | The crew's browser. No task opens a web page in a browser of its own, and a task has no **Browser** tab. A browser already open closes. |
| `disableRemoteAccess` | Every connection from or to another device. Phones, tablets and other computers cannot pair or connect, and built-in Tailscale, connections over SSH, copies of the first mate kept on another computer, and phone notifications stop. Only this computer's own window and command line reach its first mate. |
| `disableDiagnostics` | Diagnostics. Infinitary keeps and sends no Diagnostics from this computer or the phones paired with it, and forgets its install ID and the events waiting to be sent. |
| `disableUsageConnection` | The person's own usage reporting. No reporting connection can be added or edited in Settings, and one already saved sends nothing, while **Remove** is still offered. A company reporting setup in Claude Code's managed settings is not this connection and keeps reporting. |

Each computer reads its own policy.
When a task runs on another of the person's computers, it follows the strictest of the two computers' policies, so a policy on the computer where the first mate lives also holds for work it sends elsewhere.
Diagnostics and the usage reporting connection send only from the computer where the first mate lives, so `disableDiagnostics` and `disableUsageConnection` apply there.

A version of Infinitary that does not know a key lists it in Settings and turns nothing off for it.

## Download the samples

Each sample sets all four switches to `true`.
Delete a key, or set it to `false`, to leave that part on.

- [Mac configuration profile](/policy/infinitary.mobileconfig) (`infinitary.mobileconfig`)
- [Windows administrative template](/policy/Infinitary.admx) (`Infinitary.admx`) and [its English language file](/policy/en-US/Infinitary.adml) (`en-US/Infinitary.adml`)
- [Policy file](/policy/managed-policy.json) (`managed-policy.json`) and a [policy address file](/policy/managed-policy.d/policy-address.json) for its `managed-policy.d` folder

## Where the policy lives

Infinitary reads every place below that holds a policy, on every start and again within 30 seconds of a change, with no restart.
Nothing in the person's home folder or in Infinitary's own data is ever read as a policy.

| Computer | Place | Who writes it |
| --- | --- | --- |
| Mac | A configuration profile with a settings payload for `com.getinfinitary.infinitary`, which macOS keeps in `/Library/Managed Preferences` | Your device management service, or an administrator who installs the profile |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary` and `HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | Group Policy, or any management tool that imports administrative templates or sets registry values |
| Mac | `managed-policy.json` in `/Library/Application Support/Infinitary` | An administrator |
| Windows | `managed-policy.json` in `C:\ProgramData\Infinitary` | An administrator |
| Linux | `managed-policy.json` in `/etc/infinitary` | An administrator |

Beside `managed-policy.json`, every `.json` file in a `managed-policy.d` folder is read too, so you can add a policy in pieces.

### On a Mac

Upload `infinitary.mobileconfig` to your device management service as a custom profile, and assign it to the Macs you manage.
The profile's settings payload has the type `com.getinfinitary.infinitary`, and its keys are the ones above, each `<true/>` or `<false/>`.
To try it on one Mac, open the file, then approve it in System Settings → **General** → **Device Management** with an administrator's password.
A profile installed for one account applies to that account only.

### On Windows

Copy `Infinitary.admx` into `C:\Windows\PolicyDefinitions` and `Infinitary.adml` into `C:\Windows\PolicyDefinitions\en-US`, or into your domain's central store.
The policies then appear under **Administrative Templates** → **Infinitary**, under both Computer Configuration and User Configuration.
**Enabled** writes the value `1`, which turns its part off, and **Disabled** writes `0`, which turns nothing off.
Without the templates, set each key yourself as a `REG_DWORD` of `1` under either policy key.

### On Linux, or as a file on any computer

Put `managed-policy.json` in the folder for the computer's system, such as on Linux:

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

The file is a JSON object of the keys above, each `true` or `false`.
Keep the folder and its files writable by administrators only, because anyone who can delete a policy file can lift it.
On Windows, create `C:\ProgramData\Infinitary` yourself and give standard users read access only, since any account may otherwise create that folder and own what is in it.

## The strictest value wins

When more than one place sets a key, the strictest value wins: a part is off when any place turns it off.
A place that sets a key to `false` never turns back on what another place turned off, so the only way to lift a setting is to delete it from every place that sets it.

A place that holds a policy but cannot be read whole, such as a file that is not valid JSON or a value of the wrong type, counts as turning every part off.
Settings names it, so you can see which place to fix.

## Serve the policy from your own address

Instead of sending a new profile or file each time, you can serve the policy from an HTTPS address of your own, signed with a key only you hold.
A place on the computer names the address with three keys:

| Key | Holds |
| --- | --- |
| `policyAddress` | The address, `https` only, with no user name or password in it. |
| `policyKeys` | One to four Ed25519 public keys, in base64, that may sign the policy. |
| `policyRefreshMinutes` | How often the address is read again, from 15 to 1440 minutes; 60 when left out. |

Each sample carries them: in the Mac profile, delete the two lines of the comment around them; on Windows, enable **Read the policy from an address**; with files, add `policy-address.json` to `managed-policy.d`.
Replace the sample's address and key with your own, since no one holds the sample key's private half and its policy never applies.

### What the address answers

The address answers a JSON object of two base64 values: `policy`, the policy's exact bytes, and `signature`, the Ed25519 signature of those bytes.
The policy is a JSON object holding `serial`, a whole number that never goes down, an optional `expires` time, and any switch above:

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

To make a key and sign a policy with OpenSSL 3:

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

Serve `answer.json` at the address, and keep the signing key off the computers you manage.
Pin a second key to move to a new one without a gap.

### How each computer reads it

Each computer reads the address when Infinitary starts, then every `policyRefreshMinutes`, with nothing in the request that names the computer or the person.
It connects directly, without a proxy, and does not follow a redirect.
It applies a copy only when a pinned key verifies its signature, its serial is not lower than the last one applied and it has not expired, and it keeps the last good copy, which still applies while the address cannot be reached, until its `expires`.
Before the first good copy, and when an answer is badly signed, older or expired, the address counts as unreadable, which turns every part off.

To roll out in stages, give each group of computers a profile or file that names its own address.

## What people see on a managed computer

Settings → **General** shows **Set by your organization**, only on a computer you manage, with one row for each key you set and the place it comes from.
Nothing there can be changed in the app.
A place that cannot be read, and keys or values this version does not know, each get a row of their own.

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="Settings, General, with Set by your organization between Reset Infinitary and Sharing: Task browsers and Connections from other devices both read Off, from the configuration profile." width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="Settings, General, with Set by your organization between Reset Infinitary and Sharing: Task browsers and Connections from other devices both read Off, from the configuration profile." width="984" height="492" />

- With the crew's browser off, a task has no **Browser** tab, and a crewmate that asks for a browser is told your organization turned it off.
  Website sign-ins kept from before stay listed in Settings, with **Remove** still offered.
- With remote access off, Settings → **Devices** says your organization turned it off, and offers no way to pair.
  Paired devices stay listed, and connect again once the policy lifts, without pairing again.
  The person's iPhone or iPad shows this computer as out of reach.
- With Diagnostics off, its row in Settings → **General** reads **Off**, with the place that sets it, in place of the switch.
- With usage reporting off, its row in Settings → **Intelligence** reads **Off** in the same way, and offers only **Remove** for a connection already saved.

See [Settings](/settings/#general) for the rest of General, and [What leaves your computer](/what-leaves-your-computer/) for what each part sends.

## What the switches leave out

- A crewmate's shell can still run a command that opens the person's default browser, such as `open` on a Mac or `xdg-open` on Linux.
- Claude's own web fetch and web search tools, and any network command a crewmate's shell runs, keep working with the crew's browser off.
- Links and sign-ins the person opens keep opening in their default browser.
- The iPhone and iPad app reads no policy of its own: it shows a computer whose remote access is off as out of reach, without naming the policy.
- With remote access off, the computer still reaches the AI providers you use and the hosts where projects live, and still checks for updates.
