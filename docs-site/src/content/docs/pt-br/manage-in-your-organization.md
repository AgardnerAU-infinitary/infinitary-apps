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
title: Gerenciar o Infinitary na sua organização
description: Para administradores. Desative o navegador da tripulação, o acesso remoto, o Diagnóstico e os relatórios de uso próprios de uma pessoa nos computadores que você gerencia, com um perfil do Mac, a Política de Grupo do Windows ou um arquivo de política.
---

Esta página é para o administrador de computadores que executam o Infinitary.
Uma política que você define desativa partes do Infinitary em um computador que você gerencia, e nem a pessoa que o usa nem os projetos em que ele trabalha podem reativá-las.
O Infinitary não precisa de nenhuma conta nem de nenhum servidor nosso para isso: cada computador lê a política de lugares que só um administrador pode gravar.

## O que você pode desativar {#what-you-can-turn-off}

Cada ajuste é um interruptor: `true` desativa a parte dele, e `false`, ou deixá-lo de fora, não desativa nada.

| Chave | O que `true` desativa |
| --- | --- |
| `disableBrowser` | O navegador da tripulação. Nenhuma tarefa abre uma página da web em um navegador próprio, e uma tarefa não tem a aba **Navegador**. Um navegador já aberto é fechado. |
| `disableRemoteAccess` | Toda conexão vinda de outro dispositivo ou para ele. Celulares, tablets e outros computadores não conseguem parear nem se conectar, e o Tailscale integrado, as conexões por SSH, as cópias do imediato mantidas em outro computador e os avisos no celular param. Só a própria janela e a linha de comando deste computador alcançam o imediato dele. |
| `disableDiagnostics` | O Diagnóstico. O Infinitary não guarda nem envia Diagnóstico deste computador nem dos celulares pareados com ele, e esquece seu ID de instalação e os eventos que aguardavam envio. |
| `disableUsageConnection` | Os relatórios de uso próprios da pessoa. Nenhuma conexão de relatórios pode ser adicionada ou editada nos Ajustes, e uma já salva não envia nada, enquanto **Remover** continua disponível. Uma configuração de relatórios da empresa nos ajustes gerenciados do Claude Code não é essa conexão e continua enviando relatórios. |

Cada computador lê a própria política.
Quando uma tarefa roda em outro dos computadores da pessoa, ela segue a mais rígida das políticas dos dois computadores, então uma política no computador onde o imediato mora também vale para o trabalho que ele manda para outro lugar.
O Diagnóstico e a conexão de relatórios de uso enviam só do computador onde o imediato mora, então `disableDiagnostics` e `disableUsageConnection` valem lá.

Uma versão do Infinitary que não conhece uma chave a lista nos Ajustes e não desativa nada por ela.

## Baixe os exemplos {#download-the-samples}

Cada exemplo define os quatro interruptores como `true`.
Exclua uma chave, ou defina-a como `false`, para deixar essa parte ativada.

- [Perfil de configuração do Mac](/policy/infinitary.mobileconfig) (`infinitary.mobileconfig`)
- [Modelo administrativo do Windows](/policy/Infinitary.admx) (`Infinitary.admx`) e [seu arquivo de idioma em inglês](/policy/en-US/Infinitary.adml) (`en-US/Infinitary.adml`)
- [Arquivo de política](/policy/managed-policy.json) (`managed-policy.json`) e um [arquivo de endereço da política](/policy/managed-policy.d/policy-address.json) para a pasta `managed-policy.d` dele

## Onde fica a política {#where-the-policy-lives}

O Infinitary lê cada lugar abaixo que contém uma política, a cada início e de novo até 30 segundos depois de uma mudança, sem reiniciar.
Nada na pasta pessoal da pessoa nem nos dados do próprio Infinitary é lido como política.

| Computador | Lugar | Quem grava |
| --- | --- | --- |
| Mac | Um perfil de configuração com um payload de ajustes para `com.getinfinitary.infinitary`, que o macOS guarda em `/Library/Managed Preferences` | Seu serviço de gerenciamento de dispositivos, ou um administrador que instala o perfil |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary` e `HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | A Política de Grupo, ou qualquer ferramenta de gerenciamento que importe modelos administrativos ou defina valores do registro |
| Mac | `managed-policy.json` em `/Library/Application Support/Infinitary` | Um administrador |
| Windows | `managed-policy.json` em `C:\ProgramData\Infinitary` | Um administrador |
| Linux | `managed-policy.json` em `/etc/infinitary` | Um administrador |

Ao lado de `managed-policy.json`, todo arquivo `.json` em uma pasta `managed-policy.d` também é lido, então você pode adicionar uma política em partes.

### Em um Mac {#on-a-mac}

Envie `infinitary.mobileconfig` ao seu serviço de gerenciamento de dispositivos como um perfil personalizado e atribua-o aos Macs que você gerencia.
O payload de ajustes do perfil tem o tipo `com.getinfinitary.infinitary`, e suas chaves são as de cima, cada uma `<true/>` ou `<false/>`.
Para testar em um Mac, abra o arquivo e depois aprove-o em Ajustes do Sistema → **Geral** → **Gerenciamento de Dispositivos** com a senha de um administrador.
Um perfil instalado para uma conta vale só para essa conta.

### No Windows {#on-windows}

Copie `Infinitary.admx` para `C:\Windows\PolicyDefinitions` e `Infinitary.adml` para `C:\Windows\PolicyDefinitions\en-US`, ou para o repositório central do seu domínio.
As políticas aparecem então em **Modelos Administrativos** → **Infinitary**, tanto em Configuração do Computador quanto em Configuração do Usuário.
**Habilitado** grava o valor `1`, que desativa a parte dele, e **Desabilitado** grava `0`, que não desativa nada.
Sem os modelos, defina cada chave você mesmo como um `REG_DWORD` de `1` em qualquer uma das duas chaves de política.

### No Linux, ou como arquivo em qualquer computador {#on-linux-or-as-a-file-on-any-computer}

Coloque `managed-policy.json` na pasta do sistema do computador, como no Linux:

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

O arquivo é um objeto JSON com as chaves de cima, cada uma `true` ou `false`.
Mantenha a pasta e seus arquivos graváveis só por administradores, porque qualquer pessoa que possa excluir um arquivo de política pode suspendê-la.
No Windows, crie `C:\ProgramData\Infinitary` você mesmo e dê aos usuários padrão só acesso de leitura, já que, caso contrário, qualquer conta pode criar essa pasta e ser dona do que estiver nela.

## O valor mais rígido vence {#the-strictest-value-wins}

Quando mais de um lugar define uma chave, o valor mais rígido vence: uma parte fica desativada quando qualquer lugar a desativa.
Um lugar que define uma chave como `false` nunca reativa o que outro lugar desativou, então a única forma de suspender um ajuste é excluí-lo de todos os lugares que o definem.

Um lugar que contém uma política mas não pode ser lido por inteiro, como um arquivo que não é JSON válido ou um valor do tipo errado, conta como desativando todas as partes.
Os Ajustes o mostram, para você ver qual lugar corrigir.

## Sirva a política do seu próprio endereço {#serve-the-policy-from-your-own-address}

Em vez de enviar um novo perfil ou arquivo a cada vez, você pode servir a política de um endereço HTTPS seu, assinada com uma chave que só você tem.
Um lugar no computador indica o endereço com três chaves:

| Chave | Contém |
| --- | --- |
| `policyAddress` | O endereço, só `https`, sem nome de usuário nem senha. |
| `policyKeys` | De uma a quatro chaves públicas Ed25519, em base64, que podem assinar a política. |
| `policyRefreshMinutes` | Com que frequência o endereço é lido de novo, de 15 a 1440 minutos; 60 se ficar de fora. |

Cada exemplo as traz: no perfil do Mac, exclua as duas linhas do comentário em volta delas; no Windows, habilite **Read the policy from an address**; com arquivos, adicione `policy-address.json` a `managed-policy.d`.
Troque o endereço e a chave do exemplo pelos seus, já que ninguém tem a metade privada da chave do exemplo e a política dele nunca vale.

### O que o endereço responde {#what-the-address-answers}

O endereço responde um objeto JSON com dois valores em base64: `policy`, os bytes exatos da política, e `signature`, a assinatura Ed25519 desses bytes.
A política é um objeto JSON com `serial`, um número inteiro que nunca diminui, um horário `expires` opcional e qualquer interruptor de cima:

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

Para criar uma chave e assinar uma política com o OpenSSL 3:

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

Sirva `answer.json` no endereço e mantenha a chave de assinatura fora dos computadores que você gerencia.
Fixe uma segunda chave para trocar por uma nova sem intervalo.

### Como cada computador a lê {#how-each-computer-reads-it}

Cada computador lê o endereço quando o Infinitary inicia, e depois a cada `policyRefreshMinutes`, sem nada na requisição que identifique o computador ou a pessoa.
Ele se conecta diretamente, sem proxy, e não segue redirecionamentos.
Ele só aplica uma cópia quando uma chave fixada verifica a assinatura dela, o serial dela não é menor que o da última aplicada e ela não expirou, e guarda a última cópia boa, que continua valendo enquanto o endereço não puder ser alcançado, até o `expires` dela.
Antes da primeira cópia boa, e quando uma resposta está mal assinada, é mais antiga ou expirou, o endereço conta como ilegível, o que desativa todas as partes.

Para implantar em etapas, dê a cada grupo de computadores um perfil ou arquivo que indique o próprio endereço.

## O que as pessoas veem em um computador gerenciado {#what-people-see-on-a-managed-computer}

Ajustes → **Geral** mostra **Definido pela sua organização**, só em um computador que você gerencia, com uma linha para cada chave que você define e o lugar de onde ela vem.
Nada ali pode ser alterado no app.
Um lugar que não pode ser lido, e chaves ou valores que esta versão não conhece, ganham cada um uma linha própria.

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="Ajustes, Geral, com Definido pela sua organização entre Redefinir o Infinitary e Compartilhamento: Navegadores das tarefas e Conexões de outros dispositivos mostram Desativado, vindos do perfil de configuração." width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="Ajustes, Geral, com Definido pela sua organização entre Redefinir o Infinitary e Compartilhamento: Navegadores das tarefas e Conexões de outros dispositivos mostram Desativado, vindos do perfil de configuração." width="984" height="492" />

- Com o navegador da tripulação desativado, uma tarefa não tem a aba **Navegador**, e um tripulante que pede um navegador ouve que sua organização o desativou.
  Os logins em sites guardados de antes continuam listados nos Ajustes, com **Remover** ainda disponível.
- Com o acesso remoto desativado, Ajustes → **Dispositivos** diz que sua organização o desativou e não oferece nenhuma forma de parear.
  Os dispositivos pareados continuam listados e se conectam de novo quando a política é suspensa, sem parear outra vez.
  O iPhone ou iPad da pessoa mostra este computador como fora de alcance.
- Com o Diagnóstico desativado, a linha dele em Ajustes → **Geral** mostra **Desativado**, com o lugar que o define, no lugar do interruptor.
- Com os relatórios de uso desativados, a linha deles em Ajustes → **Inteligência** mostra **Desativado** do mesmo jeito, e oferece só **Remover** para uma conexão já salva.

Veja [Ajustes](/pt-br/settings/#general) para o resto de Geral, e [O que sai do seu computador](/pt-br/what-leaves-your-computer/) para o que cada parte envia.

## O que os interruptores deixam de fora {#what-the-switches-leave-out}

- O shell de um tripulante ainda pode rodar um comando que abre o navegador padrão da pessoa, como `open` no Mac ou `xdg-open` no Linux.
- As ferramentas de busca e de leitura da web do próprio Claude, e qualquer comando de rede que o shell de um tripulante rode, continuam funcionando com o navegador da tripulação desativado.
- Os links e logins que a pessoa abre continuam abrindo no navegador padrão dela.
- O app do iPhone e do iPad não lê nenhuma política própria: ele mostra um computador com o acesso remoto desativado como fora de alcance, sem mencionar a política.
- Com o acesso remoto desativado, o computador continua alcançando os provedores de IA que você usa e os hosts onde ficam os projetos, e continua verificando se há atualizações.
