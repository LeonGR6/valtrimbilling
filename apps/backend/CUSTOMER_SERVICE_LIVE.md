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

## Antes de empezar

- [x] **Bloque Reschedule terminado** (27 nov 2026): "Move visit" y "Cancel visit" funcionan también en
      LIVE.
- [ ] **El buzón de Anelda conectado** para leer las requests nuevas. Si las requests van a seguir
      llegando a otro buzón, ese.
- [ ] **Sin datos de prueba en producción.** Estas migraciones solo cargan o borran filas de la base de
      desarrollo, con ids y nombres de allá. En producción se marcan como aplicadas **antes** del
      `db push`, sin correrlas: si se corren, detienen el push o cargan datos de prueba.
  - Customer Service: `20261020210000`, `20261106150000`, `20261109150000`, `20261110160000`,
    `20261112140000`.
  - Builders y Jobs con supervisores y facturación TEST: `20261106151000`, `20261106152000`,
    `20261109120500`. Se marcan si tu base ya tiene su catálogo real de Builders y Jobs; las tres se
    detienen si ya existen esos Builders o cualquier Job.

  ```powershell
  npx supabase migration repair --status applied <versión>
  ```

- [ ] **`20261105220000` no se marca: se corre, revisando antes.** Borra los técnicos de prueba 4 y 5
      ("tecnico 1" y "tecnico 2") y además cambia el esquema de técnicos. `20261130150000` necesita ese
      esquema, así que marcarla sin correrla rompe el push más adelante. Antes del push, en tu base:

  ```sql
  select p.id, p.name,
    array(select r.role::text from valtrim.person_roles r where r.person_id = p.id) as roles
  from valtrim.people p
  where p.id in (4, 5);
  ```

  - **Sin filas:** se corre normal y no borra nada.
  - **"tecnico 1" y "tecnico 2", solo con el rol `SERVICE_TECHNICIAN` y sin Jobs, actividades ni
    visitas:** se corre normal y los borra. Sigue así solo si en tu base también son de prueba.
  - **Cualquier otro caso** (otros nombres, otros roles o con referencias): el push se detiene en esta
    migración con "Test technician identity changed" o "Test technicians have other roles or
    references". Las anteriores ya quedaron aplicadas. Desde `apps/backend`, se aplica solo su parte de
    esquema (todo lo que va después del bloque `$cleanup$`), se marca y se sigue con el push:

  ```powershell
  $file = Resolve-Path supabase/migrations/20261105220000_customer_service_technician_cleanup.sql
  $sql = [IO.File]::ReadAllText($file)
  $marker = '$cleanup$;'
  $schema = "begin;`n" + $sql.Substring($sql.IndexOf($marker) + $marker.Length)
  [IO.File]::WriteAllText("$env:TEMP\technician-cleanup-schema.sql", $schema)
  npx supabase db query --linked --file "$env:TEMP\technician-cleanup-schema.sql"
  npx supabase migration repair --status applied 20261105220000
  npx supabase db push --include-all
  ```
- [ ] **Usuarios reales** (Anelda y quien programe) con rol `ADMIN` o `SCHEDULING`.
- [ ] **Las tareas automáticas saben a qué proyecto llamar** (plan v2 paso 1.5, 30 nov 2026). pg_cron
      llama a las cinco tareas con un pase de un solo uso y la dirección de
      `private.customer_service_scheduler`. La migración `20261130170000` la copia de la configuración de
      la importación de correo si ya existía. Si no existía, o el proyecto cambió, en el SQL Editor:

```sql
insert into private.customer_service_scheduler (project_url)
values ('https://<ref>.supabase.co')
on conflict (singleton) do update set project_url = excluded.project_url, updated_at = clock_timestamp();
```

  Despliega las cinco funciones después de aplicar esa migración: exigen el pase, y sin él responden 401.
  Para correr una tarea a mano (por ejemplo, en una prueba), se llama igual que el cron:
  `select private.call_customer_service_scheduled_task('VISIT_REMINDERS', 'customer-service-visit-reminders', 60000);`
- [ ] **Las tareas automáticas corren** (monitoreo, 30 nov 2026). Cada función de cron registra su
      última corrida buena o su último error en `valtrim.service_automation_runs`. Customer Service
      muestra en el encabezado un indicador rojo ("1 issue") si una pasa su margen sin correr bien: 10 min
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
- [ ] Una hora después, el indicador de Customer Service (junto al título) dice "Connect Outlook" en verde: sin
      tareas atrasadas ni correos automáticos fallidos. Si cuenta correos fallidos, en su panel cada uno
      tiene "Open" para ver la request y avisarle al cliente por teléfono.

## Si hay que volver al modo de prueba

```powershell
npx supabase secrets set CUSTOMER_SERVICE_TEST_RECIPIENT=<buzón de prueba> --project-ref <ref>
```

Desde la siguiente llamada, todo correo vuelve a llegar a ese buzón. Para que regrese el botón "Cancel
proposal", se pone `test_mode = true` con el mismo `update` del paso 2.
