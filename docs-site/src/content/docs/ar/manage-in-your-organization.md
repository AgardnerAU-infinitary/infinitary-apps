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
title: إدارة Infinitary في مؤسستك
description: للمسؤولين. أوقف متصفح الطاقم والوصول عن بُعد والتشخيص وتقارير الاستخدام الخاصة بالشخص، أو اطلب موافقة قبل أن يتحكم جهاز آخر في حاسوب، على الحواسيب التي تديرها، بملف تعريف Mac أو نهج مجموعة Windows أو ملف سياسة، وأرسل الاستخدام والأخطاء وسجل التدقيق إلى مُجمِّعك الخاص.
---

هذه الصفحة لمسؤول الحواسيب التي تشغّل Infinitary.
السياسة التي تضبطها توقف أجزاء من Infinitary على حاسوب تديره، ولا يستطيع الشخص الذي يستخدمه إعادة تشغيلها، ولا المشاريع التي يعمل فيها.
لا يحتاج Infinitary لذلك إلى حساب ولا إلى خادم من خوادمنا: كل حاسوب يقرأ السياسة من أماكن لا يكتب فيها إلا مسؤول.

## ما يمكنك إيقافه {#what-you-can-turn-off}

كل إعداد مفتاح تشغيل: `true` يوقف الجزء الخاص به، و`false`، أو تركه، لا يوقف شيئًا.

| المفتاح | ما يوقفه `true` |
| --- | --- |
| `disableBrowser` | متصفح الطاقم. لا تفتح أي مهمة صفحة ويب في متصفح خاص بها، ولا يكون للمهمة تبويب **المتصفح**. ويُغلق أي متصفح مفتوح بالفعل. |
| `disableRemoteAccess` | كل اتصال من جهاز آخر أو إليه. لا تستطيع الهواتف والأجهزة اللوحية والحواسيب الأخرى الاقتران أو الاتصال، ويتوقف Tailscale المدمج والاتصالات عبر SSH ونسخ نائب القبطان المحفوظة على حاسوب آخر وإشعارات الهاتف. لا يصل إلى نائب القبطان إلا نافذة هذا الحاسوب وسطر أوامره. |
| `disableDiagnostics` | التشخيص. لا يحتفظ Infinitary بأي تشخيص ولا يرسله من هذا الحاسوب أو من الهواتف المقترنة به، وينسى معرّف التثبيت والأحداث المنتظرة للإرسال. |
| `disableUsageConnection` | تقارير الاستخدام الخاصة بالشخص. لا يمكن إضافة اتصال تقارير أو تعديله في الإعدادات، والاتصال المحفوظ من قبل لا يرسل شيئًا، بينما يبقى **إزالة** متاحًا. إعداد تقارير الشركة في الإعدادات المُدارة لـ Claude Code ليس هذا الاتصال، ويواصل إرسال التقارير. |

كل حاسوب يقرأ سياسته الخاصة.
عندما تعمل مهمة على حاسوب آخر من حواسيب الشخص، تتبع الأشد بين سياستي الحاسوبين، لذا فإن السياسة على الحاسوب الذي يقيم عليه نائب القبطان تسري أيضًا على العمل الذي يرسله إلى مكان آخر.
لا يرسل التشخيص واتصال تقارير الاستخدام إلا من الحاسوب الذي يقيم عليه نائب القبطان، لذا يسري `disableDiagnostics` و`disableUsageConnection` هناك.

الإصدار من Infinitary الذي لا يعرف مفتاحًا يسرده في الإعدادات ولا يوقف شيئًا بسببه.

## السماح ببعض أنواع الاتصال عن بُعد فقط {#allow-only-some-kinds-of-remote-connection}

بدل إيقاف كل اتصال عن بُعد، يسرد `allowRemoteAccess` الأنواع التي تبقى مسموحًا بها، وكل نوع يتركه خارجها يُغلق في الاتجاهين.

| النوع | ما يسمح به |
| --- | --- |
| `phones` | الهواتف والأجهزة اللوحية: اقترانها واتصالها وTailscale المدمج للهاتف البعيد عن الحاسوب وإشعارات الهاتف. |
| `computer-windows` | نافذة حاسوب آخر تتحكم في نائب القبطان هذا، ونافذة هذا الحاسوب تتحكم في نائب قبطان حاسوب آخر. |
| `work-computers` | الحواسيب الأخرى التي تشغّل العمل: اقترانها عبر رابط أو أمر أو عنوانها، والعثور على الحواسيب القريبة، وTailscale المدمج، ونسخ نائب القبطان المحفوظة هناك، وتولّي نائب القبطان ونقله. |
| `this-computer-users` | حساب آخر على هذا الحاسوب يشغّل العمل. يتصل عبر واجهة الاسترجاع (loopback) الخاصة بالحاسوب نفسه، لذا لا يفتح هذا النوع وحده شيئًا على الشبكة. |

```json
{ "allowRemoteAccess": ["phones", "work-computers"] }
```

القائمة الفارغة لا تسمح بأي نوع، تمامًا مثل `disableRemoteAccess`.
عندما تضبط عدة أماكن القائمة، لا يبقى مسموحًا به إلا الأنواع التي تسردها كل الأماكن، و`disableRemoteAccess` يتغلب على أي قائمة.
المكان الذي تتعذّر قراءته لا يسمح بأي نوع.
الاتصال من نوع يخرج من القائمة يُغلق فورًا.

كل مثال يحمل القائمة: في ملف تعريف Mac، احذف `disableRemoteAccess` وسطري التعليق المحيطين بالقائمة؛ وعلى Windows، فعّل **Allow only some kinds of remote access** وضع نوعًا واحدًا في كل سطر؛ ومع الملفات، احذف `disableRemoteAccess` من `managed-policy.json` وأضف `remote-access.json` إلى `managed-policy.d`.
على Windows، لا يقيّد ضبط تلك السياسة على **معطّل**، أو تفعيلها دون أي سطر، أي شيء، تمامًا مثل **غير مكوّن**؛ ولكي لا تسمح بأي نوع هناك، فعّل **Turn off remote access** (`disableRemoteAccess`).

## سؤال الشخص قبل أن يتحكم جهاز آخر في حاسوب {#ask-the-person-before-another-device-drives-a-computer}

مفتاح آخر، `requireLocalApproval`، يُبقي الوصول عن بُعد يعمل لكنه يسأل أولًا.
على حاسوب تضبطه سياسته الخاصة على `true`، لا يتحكم أي جهاز آخر في Infinitary هناك حتى يوافق الشخص الجالس عند ذلك الحاسوب:

- نائب القبطان على حاسوب آخر حين يفتح هناك محادثة للطاقم، أو يرسل إليها رسائل، أو ينسخ ملفًا منه، أو يحدّث Infinitary هناك؛
- نافذة على حاسوب آخر، أو هاتف أو جهاز لوحي، حين تتحكم في نائب القبطان الذي يعيش هناك.

يجيب الشخص في نافذة Infinitary على ذلك الحاسوب، أو في إشعار من النظام فيه **سماح** و**ليس الآن**، أو، على حاسوب بلا شاشة، بالأمرين `work allow` و`work end` في الطرفية.
لا يستطيع برنامج شغّله الطاقم أن يجيب.
تسمّي الموافقة الجهاز الذي طلبها وتدوم 8 ساعات، ما لم ينهِها الشخص قبل ذلك في الإعدادات أو بالأمر `work end`.
يسأل التحديث في كل مرة، ويسمّي الإصدار الموجود هناك والإصدار الذي سيصير إليه.
في الطرفية، يسمح الأمر `work allow --update` بذلك التحديث وحده.
وما دام الحاسوب ينتظر، تعرض مهمة الجهاز الآخر **بانتظار موافقة على** ذلك الحاسوب.
وبعد **ليس الآن** تنتقل المهمة التي وضعها Infinitary بنفسه إلى حاسوب آخر، أما المهمة التي وضعتها أنت على ذلك الحاسوب فتنتظر في المهام المؤجلة حتى تبدأها.

## تنزيل الأمثلة {#download-the-samples}

كل مثال يضبط المفاتيح الخمسة على `true`.
احذف مفتاحًا، أو اضبطه على `false`، لتُبقي ذلك الجزء يعمل.

- [ملف تعريف التهيئة لـ Mac](/policy/infinitary.mobileconfig) (`infinitary.mobileconfig`)
- [القالب الإداري لـ Windows](/policy/Infinitary.admx) (`Infinitary.admx`) و[ملف لغته الإنجليزية](/policy/en-US/Infinitary.adml) (`en-US/Infinitary.adml`)
- [ملف السياسة](/policy/managed-policy.json) (`managed-policy.json`)، ولمجلده `managed-policy.d` [ملف عنوان السياسة](/policy/managed-policy.d/policy-address.json) و[ملف قائمة الوصول عن بُعد](/policy/managed-policy.d/remote-access.json) الذي يسمح بالهواتف وبالعمل على حواسيب أخرى

## أين توجد السياسة {#where-the-policy-lives}

يقرأ Infinitary كل مكان مما يلي يحمل سياسة، عند كل بدء تشغيل ومرة أخرى خلال 30 ثانية من أي تغيير، دون إعادة تشغيل.
لا يُقرأ أي شيء في المجلد الشخصي للشخص أو في بيانات Infinitary نفسه على أنه سياسة أبدًا.

| الحاسوب | المكان | من يكتبه |
| --- | --- | --- |
| Mac | ملف تعريف تهيئة بحمولة إعدادات لـ `com.getinfinitary.infinitary`، يحفظه macOS في `/Library/Managed Preferences` | خدمة إدارة الأجهزة لديك، أو مسؤول يثبّت ملف التعريف |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary` و`HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | نهج المجموعة، أو أي أداة إدارة تستورد القوالب الإدارية أو تضبط قيم السجل |
| Mac | `managed-policy.json` في `/Library/Application Support/Infinitary` | مسؤول |
| Windows | `managed-policy.json` في `C:\ProgramData\Infinitary` | مسؤول |
| Linux | `managed-policy.json` في `/etc/infinitary` | مسؤول |

بجانب `managed-policy.json`، يُقرأ أيضًا كل ملف `.json` في مجلد `managed-policy.d`، لذا يمكنك إضافة السياسة على أجزاء.

### على Mac {#on-a-mac}

ارفع `infinitary.mobileconfig` إلى خدمة إدارة الأجهزة لديك بوصفه ملف تعريف مخصصًا، وعيّنه لحواسيب Mac التي تديرها.
نوع حمولة الإعدادات في ملف التعريف هو `com.getinfinitary.infinitary`، ومفاتيحها هي المذكورة أعلاه، كل منها `<true/>` أو `<false/>`.
لتجربته على حاسوب Mac واحد، افتح الملف، ثم وافق عليه في إعدادات النظام ← **عام** ← **إدارة الأجهزة** بكلمة سر مسؤول.
ملف التعريف المثبّت لحساب واحد لا يسري إلا على ذلك الحساب.

### على Windows {#on-windows}

انسخ `Infinitary.admx` إلى `C:\Windows\PolicyDefinitions` و`Infinitary.adml` إلى `C:\Windows\PolicyDefinitions\en-US`، أو إلى المخزن المركزي لنطاقك.
تظهر السياسات بعد ذلك تحت **القوالب الإدارية** ← **Infinitary**، في كل من تكوين الكمبيوتر وتكوين المستخدم.
**ممكّن** يكتب القيمة `1`، فيوقف الجزء الخاص به، و**معطّل** يكتب `0`، فلا يوقف شيئًا.
من دون القوالب، اضبط كل مفتاح بنفسك بوصفه `REG_DWORD` بقيمة `1` تحت أيٍّ من مفتاحي السياسة.

### على Linux، أو بوصفها ملفًا على أي حاسوب {#on-linux-or-as-a-file-on-any-computer}

ضع `managed-policy.json` في المجلد الخاص بنظام الحاسوب، كما على Linux:

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

الملف كائن JSON من المفاتيح المذكورة أعلاه، كل منها `true` أو `false`.
اجعل المجلد وملفاته قابلة للكتابة من المسؤولين فقط، لأن كل من يستطيع حذف ملف سياسة يستطيع رفعها.
على Windows، أنشئ `C:\ProgramData\Infinitary` بنفسك وامنح المستخدمين العاديين صلاحية القراءة فقط، إذ يمكن لأي حساب بخلاف ذلك أن ينشئ ذلك المجلد ويملك ما فيه.

## القيمة الأشد هي التي تسري {#the-strictest-value-wins}

عندما يضبط أكثر من مكان مفتاحًا واحدًا، تسري القيمة الأشد: يكون الجزء متوقفًا متى أوقفه أي مكان.
المكان الذي يضبط مفتاحًا على `false` لا يعيد أبدًا تشغيل ما أوقفه مكان آخر، لذا فالطريقة الوحيدة لرفع إعداد هي حذفه من كل مكان يضبطه.

المكان الذي يحمل سياسة لكن تتعذّر قراءتها كاملة، مثل ملف ليس JSON صالحًا أو قيمة من النوع الخطأ، يُعدّ كأنه يوقف كل الأجزاء.
تذكره الإعدادات، لترى أي مكان عليك إصلاحه.

## تقديم السياسة من عنوانك الخاص {#serve-the-policy-from-your-own-address}

بدل إرسال ملف تعريف أو ملف جديد في كل مرة، يمكنك تقديم السياسة من عنوان HTTPS خاص بك، موقّعة بمفتاح لا يملكه غيرك.
مكان على الحاسوب يحدد العنوان بثلاثة مفاتيح:

| المفتاح | ما يحمله |
| --- | --- |
| `policyAddress` | العنوان، `https` فقط، من دون اسم مستخدم أو كلمة سر فيه. |
| `policyKeys` | من مفتاح عام واحد إلى أربعة مفاتيح عامة من نوع Ed25519، بترميز base64، يجوز لها توقيع السياسة. |
| `policyRefreshMinutes` | كم مرة يُقرأ العنوان من جديد، من 15 إلى 1440 دقيقة؛ و60 عند تركه. |

كل مثال يحملها: في ملف تعريف Mac، احذف سطري التعليق المحيطين بها؛ وعلى Windows، فعّل **Read the policy from an address**؛ ومع الملفات، أضف `policy-address.json` إلى `managed-policy.d`.
على Windows، ضبطه على **معطّل** أو **غير مكوّن** لا يقرأ أي عنوان، وتظل كل سياسة أخرى ضبطتها سارية.
استبدل عنوان المثال ومفتاحه بعنوانك ومفتاحك، إذ لا أحد يملك النصف الخاص من مفتاح المثال، ولا تسري سياسته أبدًا.

### بماذا يردّ العنوان {#what-the-address-answers}

يردّ العنوان بكائن JSON من قيمتين بترميز base64: `policy`، وهي بايتات السياسة كما هي بالضبط، و`signature`، وهو توقيع Ed25519 لتلك البايتات.
السياسة كائن JSON يحمل `serial`، وهو عدد صحيح لا ينقص أبدًا، ووقت `expires` اختياريًا، وأيًّا من المفاتيح المذكورة أعلاه:

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

لإنشاء مفتاح وتوقيع سياسة باستخدام OpenSSL 3:

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

قدّم `answer.json` على العنوان، وأبقِ مفتاح التوقيع بعيدًا عن الحواسيب التي تديرها.
ثبّت مفتاحًا ثانيًا لتنتقل إلى مفتاح جديد من دون انقطاع.

### كيف يقرأه كل حاسوب {#how-each-computer-reads-it}

يقرأ كل حاسوب العنوان عند بدء تشغيل Infinitary، ثم كل `policyRefreshMinutes`، من دون أن يحمل الطلب ما يدل على الحاسوب أو الشخص.
يتصل مباشرة، من دون وكيل، ولا يتبع إعادة التوجيه.
لا يطبّق نسخة إلا إذا تحقق مفتاح مثبّت من توقيعها، ولم يكن رقمها التسلسلي أقل من آخر رقم طُبّق، ولم تنته صلاحيتها، ويحتفظ بآخر نسخة صالحة، تبقى سارية ما دام العنوان لا يمكن الوصول إليه، حتى `expires` الخاص بها.
قبل أول نسخة صالحة، وعندما يكون الرد سيئ التوقيع أو أقدم أو منتهي الصلاحية، يُعدّ العنوان متعذّر القراءة، وهذا يوقف كل الأجزاء.

للنشر على مراحل، امنح كل مجموعة من الحواسيب ملف تعريف أو ملفًا يحدد عنوانها الخاص.

## ما يراه الناس على حاسوب مُدار {#what-people-see-on-a-managed-computer}

تعرض الإعدادات ← **عام** قسم **مضبوط من مؤسستك**، على حاسوب تديره فقط، مع صف لكل مفتاح تضبطه والمكان الذي يأتي منه.
لا شيء هناك يمكن تغييره في التطبيق.
والمكان الذي تتعذّر قراءته، والمفاتيح أو القيم التي لا يعرفها هذا الإصدار، لكل منها صف خاص به.

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="الإعدادات، عام، وفيها «مضبوط من مؤسستك» بين «إعادة تعيين Infinitary» و«المشاركة»: «متصفحات المهام» و«الاتصالات من الأجهزة الأخرى» كلاهما «متوقف»، من ملف تعريف التهيئة." width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="الإعدادات، عام، وفيها «مضبوط من مؤسستك» بين «إعادة تعيين Infinitary» و«المشاركة»: «متصفحات المهام» و«الاتصالات من الأجهزة الأخرى» كلاهما «متوقف»، من ملف تعريف التهيئة." width="984" height="492" />

- عند إيقاف متصفح الطاقم، لا يكون للمهمة تبويب **المتصفح**، ويُقال لفرد الطاقم الذي يطلب متصفحًا إن مؤسستك أوقفته.
  تبقى تسجيلات الدخول إلى المواقع المحفوظة من قبل مسرودة في الإعدادات، ويبقى **إزالة** متاحًا.
- عند إيقاف الوصول عن بُعد، تقول الإعدادات ← **الأجهزة** إن مؤسستك أوقفته، ولا تتيح أي طريقة للاقتران.
  تبقى الأجهزة المقترنة مسرودة، وتتصل من جديد متى رُفعت السياسة، من دون اقتران من جديد.
  ويعرض iPhone أو iPad الخاص بالشخص هذا الحاسوب على أنه خارج المتناول.
- عند السماح ببعض أنواع الاتصال عن بُعد فقط، تسمّي الإعدادات ← **الأجهزة** الأنواع التي تسمح بها مؤسستك، ولا تعرض إلا إضافة تلك الأنواع.
  يظهر مفتاح **يمكنه التحكم في نائب القبطان** أو **يمكنه أخذ العمل** لحاسوب مقترن متوقفًا عندما يُستبعد نوعه، مع ذكر مؤسستك سببًا.
- عند إيقاف التشخيص، يعرض صفه في الإعدادات ← **عام** كلمة **متوقف**، مع المكان الذي يضبطه، بدل المفتاح.
- عند إيقاف تقارير الاستخدام، يعرض صفها في الإعدادات ← **الذكاء** كلمة **متوقف** بالطريقة نفسها، ولا يتيح إلا **إزالة** لاتصال محفوظ من قبل.
- عند اشتراط الموافقة، يسمّي صفها القاعدة، وتُدرج كل موافقة قائمة ومعها **إنهاء كل موافقة** بجانبها.

انظر [الإعدادات](/ar/settings/#general) لبقية قسم «عام»، و[ما يخرج من حاسوبك](/ar/what-leaves-your-computer/) لما يرسله كل جزء.

## ما لا تشمله المفاتيح {#what-the-switches-leave-out}

- ما زال بإمكان طرفية فرد الطاقم تشغيل أمر يفتح المتصفح الافتراضي للشخص، مثل `open` على Mac أو `xdg-open` على Linux.
- تبقى أدوات Claude نفسها لجلب صفحات الويب والبحث فيه، وأي أمر شبكة تشغّله طرفية فرد الطاقم، تعمل مع إيقاف متصفح الطاقم.
- تبقى الروابط وتسجيلات الدخول التي يفتحها الشخص تُفتح في متصفحه الافتراضي.
- تطبيق iPhone وiPad لا يقرأ سياسة خاصة به: يعرض الحاسوب الذي أُوقف وصوله عن بُعد على أنه خارج المتناول، من دون ذكر السياسة.
- عند إيقاف الوصول عن بُعد، يظل الحاسوب يصل إلى مزوّدي الذكاء الاصطناعي الذين تستخدمهم وإلى المستضيفات التي توجد عليها المشاريع، ويظل يتحقق من وجود تحديثات.

## إرسال الاستخدام والأخطاء وسجل التدقيق إلى مُجمِّعك {#send-usage-errors-and-an-audit-log-to-your-collector}

يرسل Infinitary إلى مُجمِّع OpenTelemetry الخاص بمؤسستك ما تحتاج إليه لتشغيله على حواسيب كثيرة: استخدام كل مزوّد ذكاء اصطناعي، والأخطاء، ونبضة دورية، وسجل تدقيق لما فعله الطاقم خارج مشاريع الشخص.
ليس له إعداد خاص به لهذا: فهو يقرأ إعداد التقارير في الإعدادات المُدارة لـ Claude Code، وهو الملف الذي يستخدمه المسؤول أصلًا لجمع تقارير Claude Code نفسه.
يقرأ ذلك الملف بنفسه، لذا يرسل التقارير أيضًا حاسوبٌ لا يستخدم فيه أحد Claude Code ولا يسجّل الدخول إليه.
لا شيء في إعدادات الشخص نفسه يتجاوزه، ولا يستطيع الشخص إزالته من التطبيق.

يقرأ كل حاسوب إعداداته المُدارة ويرسل أخطاءه ونبضته وأحداث التدقيق الخاصة به.
والحاسوب الذي يقيم عليه نائب القبطان يرسل استخدام كل مهمة، بما فيها المهام التي يشغّلها على حواسيب الشخص الأخرى.
تعرض الإعدادات ← **عام** مستضيف مُجمِّعك تحت **مضبوط من مؤسستك**.

### ملف الإعدادات المُدارة {#the-managed-settings-file}

ضع الملف حيث يقرأ Claude Code إعداداته المُدارة على كل نظام:

| الحاسوب | المكان |
| --- | --- |
| Mac | `/Library/Application Support/ClaudeCode/managed-settings.json` |
| Windows | `C:\Program Files\ClaudeCode\managed-settings.json` |
| Linux | `/etc/claude-code/managed-settings.json` |

يقرأ Infinitary الإعدادات نفسها عندما تسلّمها خدمة إدارة الأجهزة لديك بطريقة أخرى يقرؤها Claude Code، مثل ملف تعريف Mac لـ `com.anthropic.claudecode` أو سجل Windows.
نزّل مثالًا لتبدأ منه:

- [الإعدادات المُدارة لحاسوب Mac أو Linux](/policy/claude-code/managed-settings.json) (`claude-code/managed-settings.json`)
- [الإعدادات المُدارة لـ Windows](/policy/claude-code/windows/managed-settings.json) (`claude-code/windows/managed-settings.json`)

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

| المفتاح | ما يفعله |
| --- | --- |
| `CLAUDE_CODE_ENABLE_TELEMETRY` | `1` يشغّل التقارير. |
| `OTEL_METRICS_EXPORTER` | `otlp` يرسل أعداد الاستخدام والنبضة. |
| `OTEL_LOGS_EXPORTER` | `otlp` يرسل سجل كل استدعاء للذكاء الاصطناعي والأخطاء وسجل التدقيق. من دونه لا تُرسل أي أخطاء ولا أحداث تدقيق. |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` أو `http/json` أو `grpc`. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | عنوان مُجمِّعك. يعمل أيضًا المفتاح الخاص بكل إشارة، مثل `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`. |
| `OTEL_LOG_TOOL_DETAILS` | `1` يضيف إلى سجل التدقيق العناوين كاملة والأوامر ومدخلات التكاملات، ويضيف إلى الأخطاء رسائلها. اتركه لترسل المواقع والأسماء فقط. |
| `OTEL_RESOURCE_ATTRIBUTES` | تسميات خاصة بك، مثل فريق، على كل سجل. |
| `otelHeadersHelper` | أمر يطبع الترويسات التي يطلبها مُجمِّعك، مثل رمز وصول. |

يقرأ عميل Claude Code نفسه الملف ذاته ويرسل تقاريره الخاصة، لذا يصل عمل كل مزوّد بالأسماء نفسها.
ملف الإعدادات المُدارة الذي يستخدم `policyHelper` لا يُرسل شيئًا من Infinitary، لأن ما يقرره ذلك المساعد لا يعرفه Infinitary أبدًا.

### إبقاء رمز وصول المُجمِّع خارج الملف {#keep-the-collectors-token-out-of-the-file}

يجب أن يكون ملف الإعدادات المُدارة قابلًا للقراءة من كل حساب يستخدم الحاسوب، لذا فإن رمز الوصول المكتوب فيه، كما في `OTEL_EXPORTER_OTLP_HEADERS`، يستطيع كل حساب محلي قراءته.
استخدم `otelHeadersHelper` بدلًا من ذلك: أمرًا يطبع كائن JSON من الترويسات، مثل `{"Authorization": "Bearer …"}`.
يشغّله Infinitary كما يفعل Claude Code، عند أول إرسال ثم كل 29 دقيقة، لذا يستطيع أن يعطي رمز وصول قصير العمر.
اجعل الأمر يأخذ رمز وصوله من مكان لا تقرؤه إلا الحسابات المناسبة، مثل خدمة إدارة الأجهزة لديك أو شهادة الحاسوب نفسه، بدل ملف يستطيع كل حساب قراءته.
لا يستخدم Claude Code ترويسات الأمر إلا عبر `http/protobuf` و`http/json`، لذا أبقِ بروتوكول الأمثلة إن استخدمت أمرًا كهذا.

### ما يصل {#what-arrives}

يحمل كل سجل `infinitary.computer` (`home` للحاسوب الذي يقيم عليه نائب القبطان، و`work` لحاسوب يشغّل مهامه)، واسم الحاسوب بوصفه `host.name`، والحساب الذي يعمل Infinitary تحته بوصفه `user.name`، والبريد الإلكتروني الذي سجّل به الشخص الدخول إلى Claude Code بوصفه `user.email` حيث يوجد.

- **الاستخدام**: المقياسان `claude_code.cost.usage` و`claude_code.token.usage` وسجل `claude_code.api_request` لكل استدعاء للذكاء الاصطناعي، كل منها مع `provider` الخاص به، كما يسمّي Claude Code سجلاته.
- **الأخطاء**: سجل `infinitary.error` لكل خطوة تعذّرت لنائب القبطان أو لفرد من الطاقم، ولكل مهمة تنتهي متعذّرة، ولكل انهيار لعمليات Infinitary نفسه، مع `error.source` و`error.kind` والدور والمزوّد والنموذج.
  عند تشغيل `OTEL_LOG_TOOL_DETAILS`، يضيف `message` الخطأ، مع إخفاء المفاتيح والقطع عند 1,000 حرف.
- **النبضة**: المقياس `infinitary.heartbeat` كل 5 دقائق، و`infinitary.report.waiting` («ملاحظة حاسوب يتوقف عن إرسال التقارير» أدناه).
- **أحداث التدقيق**: السجلات المذكورة أدناه.

### أحداث التدقيق {#the-audit-events}

كل حدث تدقيق سجلٌ متنه اسمه، كأحداث Claude Code نفسه، مع `event.name` و`event.timestamp`.
ويحمل كل منها أيضًا:

| الحقل | يحمل |
| --- | --- |
| `infinitary.audit.id` | معرّف واحد لكل حدث، هو نفسه على كل مُجمِّع يصل إليه، لذا يمكن إسقاط التكرار. |
| `infinitary.task.id`، `infinitary.task.key` | المهمة التي ينتمي إليها. |
| `infinitary.role` | `firstmate` أو `crewmate`. |
| `infinitary.harness` | `pi` أو `claude` أو `antigravity`. |

الأحداث وحقولها الخاصة، وما يضيفه `OTEL_LOG_TOOL_DETAILS` إلى كل منها:

- `infinitary.browser.page`: كل صفحة فتحها متصفح الطاقم أو رُفضت.
  يحمل الموقع بوصفه `url.domain`، و`browser.outcome` (`opened` أو `refused`)، وعند الرفض سببه بوصفه `browser.refusal`.
  يضيف المفتاح العنوان كاملًا بوصفه `url.full`.
- `infinitary.browser.download`: كل تنزيل، مرة عند بدئه ومرة عند انتهائه (`download.phase`).
  يحمل `url.domain`، و`file.size`، و`download.outcome` (`completed` أو `cancelled` أو `interrupted` أو `not-saved`)، وعند انتهاء تنزيل اكتمل، بصمة SHA-256 للملف بوصفها `file.hash.sha256`.
  يضيف المفتاح `url.full` واسم الملف بوصفه `file.name`.
- `infinitary.integration.call`: كل استدعاء لتكامل.
  يحمل `integration.kind`، و`integration.connection`، و`integration.action`، و`integration.effect` (`reads` أو `changes` أو `sends`)، و`integration.caller`، والموافقة التي سمحت بتشغيله بوصفها `integration.approval`، و`integration.outcome` (`ran` أو `refused` أو `unknown` أو `asked`).
  يضيف المفتاح مدخلات الاستدعاء بوصفها `integration.input`، مقطوعة عند 2,000 حرف.
- `claude_code.tool_result` مع `tool_name` `Bash`: كل أمر طرفية طلبه نائب القبطان أو فرد من الطاقم، كما يرسل Claude Code أوامره.
  يحمل `tool_use_id`، و`success`، و`duration_ms`، و`tool_parameters` مع اسم البرنامج بوصفه `bash_command`، ورمز الخروج بوصفه `infinitary.shell.exit_code` حيث يُعرف.
  يضيف المفتاح إلى `tool_parameters` الأمر كاملًا ووصفه بوصفهما `full_command` و`description`، والشيء نفسه بوصفه `tool_input`، والمجلد نسبةً إلى المشروع بوصفه `infinitary.shell.folder`؛ ويُقطع الأمر عند 2,000 حرف.
- `infinitary.shell.job_end`: أمر استمر يعمل في الخلفية، عند خروجه.
  يحمل `tool_use_id`، و`infinitary.shell.job_id`، و`infinitary.shell.exit_code`، و`success`، و`duration_ms`.

المفاتيح ورموز الوصول وكلمات السر التي يتعرّف عليها Infinitary تُخفى قبل قطع أي شيء، ويُحذف اسم المستخدم وكلمة السر من أي عنوان.
الجلسة على Claude لا ترسل أي `claude_code.tool_result` من Infinitary: يرسل عميل Claude Code نفسه واحدًا لكل أمر من أوامره، وفق `OTEL_LOG_TOOL_DETAILS` نفسه.

### إعادة توجيه أحداث التدقيق إلى SIEM لديك {#forward-audit-events-to-your-siem}

يستطيع مُجمِّعك أن يرسل أحداث التدقيق إلى SIEM لديك بحسب أسمائها، وكل ما عداها إلى نظام المراقبة لديك.
هذا [المثال لـ OpenTelemetry Collector](/policy/otel-collector.yaml) (`otel-collector.yaml`)، لتوزيعة contrib من المُجمِّع، يفعل ذلك:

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

يُبقي المرشّح أحداث التدقيق وحدها في مسار SIEM، بينما تظل المسارات الأخرى تتلقى كل سجل.
يحمل `claude_code.tool_result` أيضًا الأدوات الأخرى التي يبلّغ عنها عميل Claude Code نفسه؛ ولتُبقي أوامر الطرفية وحدها، اكتب ذلك السطر بوصفه `or (body == "claude_code.tool_result" and attributes["tool_name"] == "Bash")`.
استبدل عناوين المثال بعناوينك، واضبط `SIEM_TOKEN` حيث يعمل المُجمِّع.

### ملاحظة حاسوب يتوقف عن إرسال التقارير {#notice-a-computer-that-stops-reporting}

يرسل كل حاسوب `infinitary.heartbeat` عند بدء تشغيل Infinitary ثم كل 5 دقائق، مع `host.name` و`user.name`، والإصدار بوصفه `infinitary.version`، وبصمة السياسة التي يقرؤها بوصفها `infinitary.policy.digest`، والأجزاء التي توقفها السياسة بوصفها `infinitary.policy.on`.
اضبط تنبيهًا لحاسوب تتوقف نبضته مدة أطول مما تتوقع أن يبقى فيها حاسوب نائمًا أو مطفأً، ولبصمة تختلف عن بقية مجموعتها، إذ تدل على سياسة غيّرها أحد أو أزالها.

عندما يتعذّر الوصول إلى مُجمِّعك، يحتفظ Infinitary على الحاسوب بما كان سيرسله مدة تصل إلى 7 أيام أو 100 ميغابايت، ويرسله حين يجيب المُجمِّع، ثم يرسل `infinitary.error` مع `error.kind` `report_dropped` يعدّ كل ما اضطر إلى إسقاطه.
يعدّ `infinitary.report.waiting` الدفعات المنتظرة، لذا فإن انقطاعًا تتبعه دفعة كبيرة يعني تعطّلًا، لا حاسوبًا صمت.
بعد دقيقة من الإرسال المتعذّر، تخبر الإعدادات ← **الاستخدام** الشخص بأن التقارير لا تصل إلى مُجمِّعك.

### ما لا يشمله سجل التدقيق {#what-the-audit-log-leaves-out}

- العمليات الفرعية لأمر ما، مثل ما يبدؤه سكربت: يسجّل السجل كل أمر طلبه نائب القبطان أو فرد من الطاقم.
- أي شيء يفعله الشخص وهو يتولى متصفح الطاقم، مثل تسجيل الدخول إلى موقع.
- الرسائل والردود وعناوين المهام. يتبع عميل Claude Code نفسه `OTEL_LOG_USER_PROMPTS` كالمعتاد.
- حاسوب تستخدم إعداداته المُدارة `policyHelper`، وحاسوب لا ترسل إعداداته المُدارة أي سجلات.
- إطار داخل صفحة، والانتقال إلى `about:blank`.
- استدعاء تكامل رُفض قبل أن يُفحص، مثل استدعاء لاتصال غير موجود.
- خروج أمر في الخلفية أُوقف عند انتهاء مهمته.
- استخدامات الأسرار وعمليات الدمج: تحتفظ الأسرار بسجل استخداماتها الخاص.
