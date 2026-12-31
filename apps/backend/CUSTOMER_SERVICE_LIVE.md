# Customer Service: quitar el modo de prueba (LIVE)

**Para:** Andrés, en el proyecto de Supabase de producción.
**Cuándo:** cuando Customer Service ya esté montado ahí (migraciones, Edge Functions, secretos y
automatización de correo) y exista el dominio de producción en Vercel.

Hasta este paso todo sigue en modo de prueba: ningún cliente real recibe correos.

## Qué está en modo de prueba

Son cuatro interruptores. Ninguno es un botón de la app: dos son secretos de las Edge Functions, uno
es una columna de la base y el otro es la dirección de la app.

| Qué | Dónde | En prueba | En LIVE |
|---|---|---|---|
| Desvío de los correos al cliente | secreto `CUSTOMER_SERVICE_TEST_RECIPIENT` | Todo correo para un cliente llega a ese buzón con el asunto `[TEST for cliente@…]`. Los avisos a quien mandó la propuesta también. | Se borra el secreto. |
| Envío real | secreto `CUSTOMER_SERVICE_CUSTOMER_EMAILS` | No existe. | `LIVE` |
| Botones del correo (página del cliente) | secreto `CUSTOMER_SERVICE_PUBLIC_APP_URL` | `http://localhost:5173`: solo funcionan en una computadora con la app corriendo. | `https://<dominio de producción>` |
| "Cancel proposal" | columna `valtrim.service_scheduling_settings.test_mode` | `true`: el botón se ve y la base permite cancelar una propuesta enviada. | `false`: el botón desaparece y la base lo impide. |

Una visita confirmada se mueve o se cancela con "Move visit" y "Cancel visit" en los dos modos (bloque
Reschedule, 27 nov 2026): no depende de `test_mode`.

Cómo se decide a quién va un correo:

- Si existe `CUSTOMER_SERVICE_TEST_RECIPIENT`, el correo va a ese buzón, aunque también esté `LIVE`. La
  excepción son las direcciones de `CUSTOMER_SERVICE_TEST_ALLOWED_RECIPIENTS` (exactas, o `@dominio`): les
  llega de verdad, con `[TEST]` en el asunto (1 dic 2026, para probar con correos del equipo). Al borrar el
  buzón de prueba en el paso 3, esa lista deja de usarse; conviene borrarla también.
- Si no existe, el correo va al cliente solo cuando `CUSTOMER_SERVICE_CUSTOMER_EMAILS=LIVE`.
- Sin ninguno de los dos, no sale ningún correo.
- **Candados (27 nov 2026):** con `LIVE`, el servidor además revisa dos cosas. Si alguna falla, no sale
  ningún correo (ni al cliente ni los avisos internos) y el aviso de la app dice cuál falta:
  - `CUSTOMER_SERVICE_PUBLIC_APP_URL` es `https` y no es `localhost` (ni `127.0.0.1` ni `.local`);
  - `test_mode` está apagado en la base. Si no se puede leer, cuenta como encendido.

  Así no puede salir un correo real con botones rotos, ni con "Cancel proposal" todavía disponible.

## Para configurar producción sin riesgos (1 dic 2026)

Para quien configure los secretos, por ejemplo Leon:

- **El repositorio es público.** Los valores van directo en Supabase (Edge Functions → Secrets) o en Vault,
  en el proyecto de **producción**. Nunca en GitHub, en un archivo del repo ni por chat.
- **Secretos nuevos para producción.** No copiar los de los enlaces ni los de Outlook del proyecto de Leon.
  La clave de Mistral no se guarda otra vez: Customer Service usa `MISTRAL_API_KEY`, que producción ya
  tiene. `API_KEY_MISTRAL_IA` es opcional y, si existe, va primero (22 dic 2026).
- **Guardar secretos no publica nada.** También hacen falta las migraciones y las funciones, en el orden de
  "Las tareas automáticas quedan activas". **`dev/andres` va al final**: cada push a esa rama publica la app
  en Vercel Production.
- **No correr `db push` de esta rama en el proyecto de Leon.** Sus migraciones tienen números nuevos
  (`20270108…`) y Supabase intentaría aplicarlas otra vez.
- **Mapa del Calendar (vista Día), opcional:** `VITE_GOOGLE_MAPS_BROWSER_KEY` y `VITE_GOOGLE_MAPS_MAP_ID` van
  en Vercel (Environment Variables), no en Supabase. Es una clave distinta de la de Routes, limitada al
  dominio de la app y a Maps JavaScript API. Sin ella, la vista Día solo avisa que falta la clave.
- **No encender sin acordarlo con Andrés:** `CUSTOMER_SERVICE_TEST_RECIPIENT`,
  `CUSTOMER_SERVICE_CUSTOMER_EMAILS=LIVE` ni la lectura de Outlook. Antes de que producción lea una carpeta,
  pausar la importación del proyecto de Leon que lea la misma.

## Antes de empezar

- [x] **Bloque Reschedule terminado** (27 nov 2026): "Move visit" y "Cancel visit" funcionan también en
      LIVE.
- [ ] **El buzón de Anelda conectado** para leer las requests nuevas. Si las requests van a seguir
      llegando a otro buzón, ese.
- [ ] **Sin datos de prueba en producción.** Las migraciones de datos de prueba ya no hacen nada en
      esta rama y tienen un número nuevo (`20270108…`). No uses `migration repair` con los números
      anteriores: esos archivos ya no existen y el historial dejaría de coincidir.
- [ ] **Primero la base y las Edge Functions, después el frontend.** El inicio de sesión lee
      `app_users.customer_service_access`: si el frontend se publica antes que la migración
      `20270108131800`, nadie puede entrar.
- [ ] **No romper la sincronización automática con Google Calendar** (commit `b1147ac`, ya activa en
      producción desde el 30 nov 2026):
  - **Respaldo y ensayo nuevos antes de publicar.** Los del 30 nov (13:42) son de antes de este cambio y
    ya no reflejan producción. Antes de hacer el respaldo, pedir permiso. Al restaurarlo para el ensayo,
    Vault no debe tener `google_calendar_sync_function_url` ni `google_calendar_sync_cron_secret`
    (revisar solo los nombres): con ellos, la copia llamaría a la función real.
  - **No volver a aplicar `20270106130000`**: producción ya la tiene y conserva su número. El dry run debe
    mostrar solo las 3 migraciones de `20270108135900` a `20270108136100` (las 119 anteriores, hasta
    `20270108135800`, se aplicaron el 22 dic 2026). Si muestra otra cosa, detenerse. Producción ya tiene las de SPConnect con `20270107120000` a `20270107120300`: por eso
    las de esta rama se renumeraron el 14 dic 2026. Las 8 del trabajo de Leon del 9 al 14 dic
    (`20261210120000` a `20261214170000` en su rama) son aquí `20270108134900` a `20270108135600`.
  - Las 118 no escriben en las tablas que activan la sincronización. En el ensayo, la cuenta de
    `private.google_calendar_sync_requests` debe ser la misma antes y después de aplicarlas.
  - **No publicar `google-calendar-sync` en esta release.** Si hiciera falta, usar la versión de `b1147ac`
    o una posterior que conserve este comportamiento, siempre con `verify_jwt = false`. Con `true`, se
    rechazan las llamadas automáticas de la base.
  - **No usar comandos que publiquen todas las funciones a la vez.** `supabase functions deploy` y
    `npm run fn:deploy` sin nombres las publican todas: escribir siempre el nombre de cada función.
    Nunca usar `--prune`: borra de Supabase las funciones que no estén en la carpeta.
  - **Después de la release**, comprobar que `google-calendar-sync` siga con `verify_jwt = false` (en la
    lista de Edge Functions de Supabase) y, en el SQL Editor de producción:

    ```sql
    -- 9 filas, todas con tgenabled = 'O'
    select tgrelid::regclass as tabla, tgname, tgenabled from pg_trigger
    where tgname like '%google\_sync%' and not tgisinternal order by 1, 2;
    -- 1 fila, '*/5 * * * *' y active = true
    select jobname, schedule, active from cron.job where jobname = 'google-calendar-sync-pending';
    -- 0. Si alguien acaba de cambiar el calendario, esperar unos minutos y repetir
    select count(*) as pendientes from private.google_calendar_sync_requests;
    ```

  - Para terminar, editar un evento real y ver que llegue a Google. **Pedir permiso antes.**
- [ ] **Usuarios reales** con rol `ADMIN` o `CUSTOMER_SERVICE`. Anelda sigue en `SCHEDULING`: un ADMIN
      le marca **Customer Service** en "Also works as" (Users → Edit user), junto a Extra / Change Orders.
      El resto de `SCHEDULING` no entra al módulo (decidido el 30 nov 2026). El interruptor
      "Customer Service access" se quitó de Users el 14 dic 2026: la columna `customer_service_access`
      sigue en la base, pero guardar un usuario la deja apagada.
- [ ] **Customer Service empieza vacío** (decidido el 30 nov 2026): no se pasan solicitudes, visitas,
      técnicos, fotos ni PDFs del proyecto de Leon. Las migraciones solo crean configuración, días
      festivos, registros internos y los espacios de archivos.
  - Antes de publicar, confirmar con Leon si hay solicitudes o visitas reales abiertas. Si las hay,
    acordar cómo pasarlas (por ejemplo, registrarlas a mano) para no perder ninguna.
  - Al conectar el buzón, importar solo los correos nuevos para no duplicar las que se registren a mano.
- [ ] **Técnicos registrados por un `ADMIN`** en People → Service technicians antes de empezar: es el
      único rol que puede agregarlos o editarlos (decidido el 30 nov 2026).
- [ ] **Las tareas automáticas quedan activas** (decidido el 30 nov 2026): ninguna migración las apaga.
      Las migraciones activan cinco; `customer-service-email-minute`, que lee Outlook, queda **pausada**
      hasta que el buzón esté revisado. pg_cron llama a las cinco con un pase de un solo uso, válido por
      3 minutos, y con la dirección de `private.customer_service_scheduler` (plan v2 paso 1.5, 30 nov
      2026). No necesitan el buzón para arrancar. En orden:
  1. Con el respaldo y el ensayo nuevos listos, revisar el dry run y aplicar las migraciones. Mientras no haya dirección, cada tarea solo deja una advertencia y no llama
     a ninguna función. El pase viene en la migración `20270108132400`.
  2. Desplegar las Edge Functions **después** de las migraciones: las cinco exigen el pase y sin él
     responden 401. Son **19**, siempre por nombre: 18 nuevas y `users-admin`. No incluir
     `google-calendar-sync` ni `hyphen-messages` (su página está oculta). Cada una toma su `verify_jwt`
     de `config.toml`. Desde `apps/backend`:

     ```bash
     npx supabase functions deploy \
       customer-service-appointment-transitions customer-service-appointments \
       customer-service-email-photos customer-service-email-reconcile \
       customer-service-email-retry customer-service-email-sync \
       customer-service-email-worker customer-service-file-cleanup \
       customer-service-import-source \
       customer-service-proposal-reminders customer-service-proposal-response \
       customer-service-proposals customer-service-resend-reminder \
       customer-service-source-pdf customer-service-travel-check \
       customer-service-travel-estimates customer-service-visit-reminders \
       extract-customer-service-pdf users-admin \
       --use-api --project-ref <ref>
     ```

  3. Revisar los secretos. `npx supabase secrets list --project-ref <ref>` muestra los nombres, no los
     valores:
     - `MS365_TENANT_ID`, `MS365_CLIENT_ID` y `MS365_CLIENT_SECRET`: correos y fotos. **Ya existen en
       producción desde el 1 dic 2026**: los usan los correos de Packages y de Calendar, que salen de
       buzones de la empresa. Customer Service usará la misma aplicación de Microsoft: antes de encender
       sus correos o Outlook, confirmar que tenga permiso para los buzones que use Customer Service. Deben estar **antes**
       de poner `CUSTOMER_SERVICE_TEST_RECIPIENT` o `LIVE`: un error de acceso o de Microsoft
       ocupado se intenta hasta 3 veces, cada 15 minutos y en el horario de correos. Otros errores no se
       reintentan. Si falla del todo, no se repite solo: hay que usar "Resend" en Customer Service. El
       recordatorio de visita deja de intentarse a las 6:00 PM (migración `20270108132600`).
     - `CUSTOMER_SERVICE_PROPOSAL_LINK_SECRET` (32 bytes o más) y `CUSTOMER_SERVICE_PUBLIC_APP_URL`:
       botones de las propuestas y de sus recordatorios.
     - `GOOGLE_MAPS_API_KEY`: tiempos de viaje de Google (solo usa Routes API).
     - `MISTRAL_API_KEY` (**ya existe en producción**): lectura con IA de los PDFs y de los correos de Outlook.
     - Los cuatro `CUSTOMER_SERVICE_EMAIL_…` son solo para Outlook: ver "La lectura de Outlook".
     - Sin `CUSTOMER_SERVICE_TEST_RECIPIENT` y sin `LIVE`, los recordatorios esperan y no sale ningún
       correo.
  4. Guardar la dirección en el SQL Editor de **producción**. Desde aquí las tareas llaman a sus
     funciones. Confirmar que `<ref>` es el proyecto de producción:

     ```sql
     insert into private.customer_service_scheduler (project_url)
     values ('https://<ref>.supabase.co')
     on conflict (singleton) do update set project_url = excluded.project_url, updated_at = clock_timestamp();
     ```

  5. Comprobar la dirección, que las cinco tareas están activas y que `customer-service-email-minute` está
     en `false`:

     ```sql
     select project_url from private.customer_service_scheduler;
     select jobname, schedule, active from cron.job
     where jobname like 'customer-service-%' order by jobname;
     ```

     `succeeded` en `cron.job_run_details` **no** prueba que la función corrió: también sale sin dirección
     y cuando la función responde 401. Lo que cuenta es `service_automation_runs` (punto "Las tareas
     automáticas corren"). Una llamada rechazada no se registra ahí.
  6. Publicar el frontend al final.

  Para correr una tarea a mano, se llama igual que el cron. **Hace el trabajo real:** esta manda los
  recordatorios que ya toquen, según el modo de envío:

  ```sql
  select private.call_customer_service_scheduled_task('VISIT_REMINDERS', 'customer-service-visit-reminders', 60000);
  ```
- [ ] **La lectura de Outlook, como paso aparte.** Solo `customer-service-email-minute` usa la conexión
      del buzón y la dirección de `private.customer_service_email_automation`. Las otras cinco tareas no
      usan esa dirección.
  - Confirmar antes el buzón y la carpeta: `configure_customer_service_email_automation` no permite
    cambiar la conexión por otra después. `BASELINE_ONLY` es para no importar los correos que ya están en
    la carpeta. La conexión se crea apagada, y el `false` deja pausada la lectura:

    ```sql
    select valtrim.register_customer_service_email_connection(
      '<id del tenant de Microsoft>', '<id de objeto del buzón>', '<id de la carpeta>', 'BASELINE_ONLY'
    ) ->> 'id' as connection_id;

    -- Con el connection_id de la consulta anterior:
    select valtrim.configure_customer_service_email_automation(
      '<connection_id>', false, 'https://<ref>.supabase.co'
    );
    ```

  - Además de los `MS365_…` y `MISTRAL_API_KEY`, necesita estos secretos. Crear dos valores **nuevos**
    y distintos, de 32 a 512 caracteres y sin espacios. Cada valor se guarda **igual** en los dos lugares:

    | Secreto de las Edge Functions | Nombre en Vault |
    |---|---|
    | `CUSTOMER_SERVICE_EMAIL_SYNC_SECRET` | `customer_service_email_sync_secret` |
    | `CUSTOMER_SERVICE_EMAIL_WORKER_SECRET` | `customer_service_email_worker_secret` |

  - `CUSTOMER_SERVICE_EMAIL_SYNC_ENABLED` y `CUSTOMER_SERVICE_EMAIL_WORKER_ENABLED` solo encienden sus
    funciones con el valor exacto `true`. Ponerlos solo cuando se acuerde empezar con Outlook, con el buzón
    y la carpeta confirmados y la importación del proyecto de Leon pausada. `…_SYNC_ENABLED` va **antes** de
    inicializar la conexión: `customer-service-email-sync` la inicializa y, sin `true`, responde
    `SYNC_DISABLED`. `…_WORKER_ENABLED` hace falta para procesar los correos.
  - Encender la tarea automática es lo último: pide la conexión activa e inicializada, y los dos secretos
    en Vault. Nada de esto se ha probado en producción: acordar con Leon los pasos exactos para activar e
    inicializar la conexión.
  - **No usar en producción** `scripts/enable-…` ni `scripts/pause-customer-service-email-automation.sql`:
    traen la conexión y la dirección del proyecto de Leon (`lovqyhwwsettprenfrrq`). Con esa dirección, la
    lectura de Outlook de producción llamaría a su proyecto.
- [ ] **Las tareas automáticas corren** (monitoreo, 30 nov 2026). Cada función de cron registra su
      última corrida buena o su último error en `valtrim.service_automation_runs`. Customer Service
      muestra a los ADMIN un indicador rojo junto al título ("1 issue" o más) si una pasa su margen sin
      correr bien: 10 min
      Working/Completed, 30 min fotos, 45 min recordatorios y 26 h tráfico.
  - Un día después de desplegar, las cinco filas deben tener `last_success_at` reciente y el indicador
    debe decir "Connect Outlook" en verde (antes del 15 dic 2026, "All systems OK"). Tráfico corre una vez al día, a las 00:00 UTC.

```sql
select job, last_success_at, last_result, last_failure_at, last_error
from valtrim.service_automation_runs
order by job;
```
- [ ] **Prueba de punta a punta en modo de prueba**, en el proyecto de producción: invitación, página
      del cliente, confirmación, recordatorios y avisos, todo llegando al buzón de prueba.
- [ ] **Revisar lo que está pendiente de enviar.** Al activar LIVE, las propuestas enviadas reciben su
      recordatorio de 24 h y las visitas confirmadas su recordatorio del día anterior, ahora con el
      cliente real. Esta consulta las lista:

```sql
select 'proposal' as kind, 'CS-' || (p.request_id + 1000) as folio, p.status::text as status,
  p.sent_at as at
from valtrim.service_proposals p
where p.status = 'SENT'
union all
select 'visit', 'CS-' || (a.request_id + 1000), a.state::text, a.window_starts_at
from valtrim.service_appointments a
where a.is_current and a.state = 'SCHEDULED' and a.window_starts_at > now()
order by kind, at;
```

  Cada fila debe ser un cliente real que de verdad espera esa visita o esa respuesta.
  - Las visitas de prueba se cancelan con "Cancel visit"; conviene desmarcar el correo al cliente.
  - Las propuestas de prueba se cancelan con "Cancel proposal" **antes** del paso 2, mientras ese botón
    todavía existe.

## Pasos

En este orden: primero la dirección y al final el envío real, para que ningún cliente reciba botones
que apunten a `localhost`.

1. **La dirección de la app.**

   ```powershell
   npx supabase secrets set CUSTOMER_SERVICE_PUBLIC_APP_URL=https://<dominio> --project-ref <ref>
   ```

   - En Supabase → Authentication → URL Configuration, el mismo dominio en *Site URL* y en
     *Redirect URLs*.
   - Comprobar que `https://<dominio>/customer-service/respond` abre **sin iniciar sesión**.
2. **Quitar el botón "Cancel proposal".** Solo en producción, en el SQL Editor (no como migración, porque
   apagaría también el modo de prueba de desarrollo):

   ```sql
   update valtrim.service_scheduling_settings set test_mode = false where id = 1;
   ```

3. **Activar el envío real.** Al borrar el desvío, el siguiente correo ya va al cliente:

   ```powershell
   npx supabase secrets set CUSTOMER_SERVICE_CUSTOMER_EMAILS=LIVE --project-ref <ref>
   ```

   ```powershell
   npx supabase secrets unset CUSTOMER_SERVICE_TEST_RECIPIENT --project-ref <ref>
   ```

   Los secretos se leen en cada llamada, así que no hace falta volver a desplegar las funciones.
   Si los pasos 1 o 2 quedaron mal, los candados detienen el envío. Por ejemplo, el aviso de "Send to
   customer" dirá "Customer emails are blocked: …".

## Comprobar

- [ ] Mandar una propuesta a una request cuyo "cliente" sea un correo interno (por ejemplo, el de
      Anelda). Debe llegar **sin** `[TEST for …]` en el asunto, y su botón debe abrir el dominio de
      producción.
- [ ] En la app, el aviso después de enviar ya no dice "(test inbox)".
- [ ] En Proposal Workspace ya no aparece "Cancel proposal". "Move visit" y "Cancel visit" siguen en el
      Calendar: son de uso normal.
- [ ] Una hora después, con un usuario ADMIN, el indicador de Customer Service (junto al título) dice
      "Connect Outlook" en verde: sin tareas atrasadas, problemas de Outlook ni correos automáticos
      fallidos. Si hay correos fallidos, en su panel "Open" abre la request. "Resend" vuelve a enviar los
      recordatorios y avisos después de corregir la causa; si no se puede, avisar por teléfono. Necesita la
      función `customer-service-resend-reminder`. `CUSTOMER_SERVICE` y Anelda solo ven el indicador cuando
      falló algún correo.

## Si hay que volver al modo de prueba

```powershell
npx supabase secrets set CUSTOMER_SERVICE_TEST_RECIPIENT=<buzón de prueba> --project-ref <ref>
```

Desde la siguiente llamada, todo correo vuelve a llegar a ese buzón. Para que regrese el botón "Cancel
proposal", se pone `test_mode = true` con el mismo `update` del paso 2.
