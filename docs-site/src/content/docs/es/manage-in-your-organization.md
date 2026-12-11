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
title: Administrar Infinitary en tu organización
description: Para administradores. Desactiva el navegador de la tripulación, el acceso remoto, los Diagnósticos y los informes de uso propios de una persona en las computadoras que administras, con un perfil de Mac, una directiva de grupo de Windows o un archivo de directiva.
---

Esta página es para quien administra computadoras que ejecutan Infinitary.
Una directiva que estableces desactiva partes de Infinitary en una computadora que administras, y ni la persona que la usa ni los proyectos en los que trabaja pueden volver a activarlas.
Infinitary no necesita para esto ninguna cuenta ni ningún servidor nuestro: cada computadora lee la directiva de lugares en los que solo un administrador puede escribir.

## Lo que puedes desactivar {#what-you-can-turn-off}

Cada ajuste es un interruptor: `true` desactiva su parte, y `false`, o dejarlo fuera, no desactiva nada.

| Clave | Lo que `true` desactiva |
| --- | --- |
| `disableBrowser` | El navegador de la tripulación. Ninguna tarea abre una página web en un navegador propio, y una tarea no tiene la pestaña **Navegador**. Un navegador ya abierto se cierra. |
| `disableRemoteAccess` | Toda conexión desde o hacia otro dispositivo. Los teléfonos, las tabletas y las demás computadoras no pueden vincularse ni conectarse, y se detienen el Tailscale integrado, las conexiones por SSH, las copias del primer oficial guardadas en otra computadora y las notificaciones al teléfono. Solo la ventana y la línea de comandos de esta computadora llegan a su primer oficial. |
| `disableDiagnostics` | Los Diagnósticos. Infinitary no guarda ni envía Diagnósticos desde esta computadora ni desde los teléfonos vinculados a ella, y olvida su ID de instalación y los eventos que esperan para enviarse. |
| `disableUsageConnection` | Los informes de uso propios de la persona. No se puede agregar ni editar ninguna conexión de informes en Configuración, y una ya guardada no envía nada, mientras **Quitar** se sigue ofreciendo. Una configuración de informes de la empresa en los ajustes administrados de Claude Code no es esta conexión y sigue informando. |

Cada computadora lee su propia directiva.
Cuando una tarea se ejecuta en otra de las computadoras de la persona, sigue la más estricta de las directivas de las dos computadoras, así que una directiva en la computadora donde vive el primer oficial también rige el trabajo que envía a otro lugar.
Los Diagnósticos y la conexión de informes de uso solo envían desde la computadora donde vive el primer oficial, así que `disableDiagnostics` y `disableUsageConnection` se aplican ahí.

Una versión de Infinitary que no conoce una clave la muestra en Configuración y no desactiva nada por ella.

## Descargar los ejemplos {#download-the-samples}

Cada ejemplo pone los cuatro interruptores en `true`.
Elimina una clave, o ponla en `false`, para dejar esa parte activada.

- [Perfil de configuración de Mac](/policy/infinitary.mobileconfig) (`infinitary.mobileconfig`)
- [Plantilla administrativa de Windows](/policy/Infinitary.admx) (`Infinitary.admx`) y [su archivo de idioma en inglés](/policy/en-US/Infinitary.adml) (`en-US/Infinitary.adml`)
- [Archivo de directiva](/policy/managed-policy.json) (`managed-policy.json`) y un [archivo de dirección de directiva](/policy/managed-policy.d/policy-address.json) para su carpeta `managed-policy.d`

## Dónde está la directiva {#where-the-policy-lives}

Infinitary lee cada lugar de los que siguen que contiene una directiva, en cada inicio y de nuevo en los 30 segundos siguientes a un cambio, sin reiniciar.
Nada en la carpeta personal de la persona ni en los datos propios de Infinitary se lee nunca como directiva.

| Computadora | Lugar | Quién lo escribe |
| --- | --- | --- |
| Mac | Un perfil de configuración con una carga de ajustes para `com.getinfinitary.infinitary`, que macOS guarda en `/Library/Managed Preferences` | Tu servicio de administración de dispositivos, o un administrador que instala el perfil |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary` y `HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | La directiva de grupo, o cualquier herramienta de administración que importe plantillas administrativas o establezca valores del registro |
| Mac | `managed-policy.json` en `/Library/Application Support/Infinitary` | Un administrador |
| Windows | `managed-policy.json` en `C:\ProgramData\Infinitary` | Un administrador |
| Linux | `managed-policy.json` en `/etc/infinitary` | Un administrador |

Junto a `managed-policy.json`, también se lee cada archivo `.json` de una carpeta `managed-policy.d`, así que puedes agregar una directiva por partes.

### En una Mac {#on-a-mac}

Sube `infinitary.mobileconfig` a tu servicio de administración de dispositivos como perfil personalizado, y asígnalo a las Mac que administras.
La carga de ajustes del perfil tiene el tipo `com.getinfinitary.infinitary`, y sus claves son las de arriba, cada una `<true/>` o `<false/>`.
Para probarlo en una sola Mac, abre el archivo y luego apruébalo en Ajustes del Sistema → **General** → **Gestión de dispositivos** con la contraseña de un administrador.
Un perfil instalado para una cuenta se aplica solo a esa cuenta.

### En Windows {#on-windows}

Copia `Infinitary.admx` en `C:\Windows\PolicyDefinitions` e `Infinitary.adml` en `C:\Windows\PolicyDefinitions\en-US`, o en el almacén central de tu dominio.
Las directivas aparecen entonces en **Plantillas administrativas** → **Infinitary**, tanto en Configuración del equipo como en Configuración de usuario.
**Habilitada** escribe el valor `1`, que desactiva su parte, y **Deshabilitada** escribe `0`, que no desactiva nada.
Sin las plantillas, establece tú mismo cada clave como un `REG_DWORD` de `1` bajo cualquiera de las dos claves de directiva.

### En Linux, o como archivo en cualquier computadora {#on-linux-or-as-a-file-on-any-computer}

Pon `managed-policy.json` en la carpeta del sistema de la computadora, por ejemplo en Linux:

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

El archivo es un objeto JSON con las claves de arriba, cada una `true` o `false`.
Deja que solo los administradores puedan escribir en la carpeta y sus archivos, porque cualquiera que pueda eliminar un archivo de directiva puede levantarla.
En Windows, crea tú mismo `C:\ProgramData\Infinitary` y da a los usuarios estándar solo acceso de lectura, ya que de lo contrario cualquier cuenta puede crear esa carpeta y ser dueña de lo que contiene.

## Gana el valor más estricto {#the-strictest-value-wins}

Cuando más de un lugar establece una clave, gana el valor más estricto: una parte está desactivada cuando cualquier lugar la desactiva.
Un lugar que pone una clave en `false` nunca vuelve a activar lo que otro lugar desactivó, así que la única forma de levantar un ajuste es eliminarlo de cada lugar que lo establece.

Un lugar que contiene una directiva pero no se puede leer entera, como un archivo que no es JSON válido o un valor del tipo equivocado, cuenta como si desactivara todas las partes.
Configuración lo nombra, para que veas qué lugar corregir.

## Servir la directiva desde tu propia dirección {#serve-the-policy-from-your-own-address}

En lugar de enviar un perfil o un archivo nuevo cada vez, puedes servir la directiva desde una dirección HTTPS propia, firmada con una clave que solo tú tienes.
Un lugar en la computadora nombra la dirección con tres claves:

| Clave | Contiene |
| --- | --- |
| `policyAddress` | La dirección, solo `https`, sin nombre de usuario ni contraseña. |
| `policyKeys` | De una a cuatro claves públicas Ed25519, en base64, que pueden firmar la directiva. |
| `policyRefreshMinutes` | Cada cuánto se vuelve a leer la dirección, de 15 a 1440 minutos; 60 si se deja fuera. |

Cada ejemplo las incluye: en el perfil de Mac, elimina las dos líneas del comentario que las rodea; en Windows, habilita **Read the policy from an address**; con archivos, agrega `policy-address.json` a `managed-policy.d`.
Reemplaza la dirección y la clave del ejemplo por las tuyas, ya que nadie tiene la mitad privada de la clave del ejemplo y su directiva nunca se aplica.

### Lo que responde la dirección {#what-the-address-answers}

La dirección responde un objeto JSON con dos valores en base64: `policy`, los bytes exactos de la directiva, y `signature`, la firma Ed25519 de esos bytes.
La directiva es un objeto JSON que contiene `serial`, un número entero que nunca baja, un momento `expires` opcional y cualquier interruptor de arriba:

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

Para crear una clave y firmar una directiva con OpenSSL 3:

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

Sirve `answer.json` en la dirección, y mantén la clave de firma fuera de las computadoras que administras.
Fija una segunda clave para pasar a una nueva sin interrupción.

### Cómo la lee cada computadora {#how-each-computer-reads-it}

Cada computadora lee la dirección cuando Infinitary se inicia, y luego cada `policyRefreshMinutes`, sin nada en la petición que nombre a la computadora o a la persona.
Se conecta directamente, sin proxy, y no sigue redirecciones.
Aplica una copia solo cuando una clave fijada verifica su firma, su número de serie no es menor que el último aplicado y no ha caducado, y conserva la última copia válida, que sigue aplicándose mientras no se pueda llegar a la dirección, hasta su `expires`.
Antes de la primera copia válida, y cuando una respuesta está mal firmada, es más antigua o ha caducado, la dirección cuenta como no legible, lo que desactiva todas las partes.

Para implementarla por etapas, da a cada grupo de computadoras un perfil o un archivo que nombre su propia dirección.

## Lo que ven las personas en una computadora administrada {#what-people-see-on-a-managed-computer}

Configuración → **General** muestra **Establecido por tu organización**, solo en una computadora que administras, con una fila por cada clave que estableces y el lugar del que viene.
Nada ahí se puede cambiar en la app.
Un lugar que no se puede leer, y las claves o valores que esta versión no conoce, tienen cada uno una fila propia.

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="Configuración, General, con Establecido por tu organización entre Restablecer Infinitary y Compartir: Navegadores de tareas y Conexiones desde otros dispositivos indican Desactivado, desde el perfil de configuración." width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="Configuración, General, con Establecido por tu organización entre Restablecer Infinitary y Compartir: Navegadores de tareas y Conexiones desde otros dispositivos indican Desactivado, desde el perfil de configuración." width="984" height="492" />

- Con el navegador de la tripulación desactivado, una tarea no tiene la pestaña **Navegador**, y a un tripulante que pide un navegador se le dice que tu organización lo desactivó.
  Los inicios de sesión en sitios web guardados de antes siguen en la lista de Configuración, con **Quitar** todavía disponible.
- Con el acceso remoto desactivado, Configuración → **Dispositivos** dice que tu organización lo desactivó, y no ofrece ninguna forma de vincular.
  Los dispositivos vinculados siguen en la lista, y se vuelven a conectar en cuanto se levanta la directiva, sin vincularse de nuevo.
  El iPhone o iPad de la persona muestra esta computadora como fuera de alcance.
- Con los Diagnósticos desactivados, su fila en Configuración → **General** indica **Desactivado**, con el lugar que lo establece, en lugar del interruptor.
- Con los informes de uso desactivados, su fila en Configuración → **Inteligencia** indica **Desactivado** de la misma forma, y solo ofrece **Quitar** para una conexión ya guardada.

Consulta [Configuración](/es/settings/#general) para el resto de General, y [Lo que sale de tu computadora](/es/what-leaves-your-computer/) para lo que envía cada parte.

## Lo que dejan fuera los interruptores {#what-the-switches-leave-out}

- La shell de un tripulante todavía puede ejecutar un comando que abra el navegador predeterminado de la persona, como `open` en una Mac o `xdg-open` en Linux.
- Las herramientas propias de Claude para obtener páginas y buscar en la web, y cualquier comando de red que ejecute la shell de un tripulante, siguen funcionando con el navegador de la tripulación desactivado.
- Los enlaces y los inicios de sesión que abre la persona se siguen abriendo en su navegador predeterminado.
- La app para iPhone y iPad no lee ninguna directiva propia: muestra una computadora con el acceso remoto desactivado como fuera de alcance, sin nombrar la directiva.
- Con el acceso remoto desactivado, la computadora sigue llegando a los proveedores de IA que usas y a los hosts donde se alojan los proyectos, y sigue buscando actualizaciones.
