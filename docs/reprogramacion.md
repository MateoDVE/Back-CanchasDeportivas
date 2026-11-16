# Reprogramación de reservas

Los endpoints normal y por incidente comparten las validaciones de `RescheduleReservationUseCase`.

- Solo se reprograma una reserva CONFIRMED sin ingreso autorizado. Las pendientes de validación deben resolverse primero; las completadas, canceladas, expiradas, ausentes y ya sustituidas no son elegibles.
- Debe cambiar al menos la cancha, fecha o franja. El destino debe ser una fecha real y un inicio futuro en hora de Bolivia; las horas cumplen bloques de media hora.
- La cancha debe estar activa, tener horario de atención y admitir todo el intervalo. El horario específico prevalece sobre el semanal.
- Se rechazan incidentes y reservas que se superpongan al destino. La propia reserva original se excluye del conflicto para permitir desplazamientos parciales.
- Por incidente, debe existir un incidente registrado que afecte al turno original. Se conserva su tarifa por hora. En cambios normales se aplica la tarifa vigente de la cancha de destino.
- El total depende de la duración nueva. El anticipo requerido es el 25% del nuevo total; no equivale a dinero recibido.
- La transacción existente exige resolver pagos pendientes y devolver cualquier excedente antes del traslado. Marca la original REPROGRAMMED, crea la sucesora y transfiere pagos validados y devoluciones, conservando su procedencia. Un error revierte la operación.
- La sucesora conserva cliente y canal de origen; registra al operador y su vínculo con la original. La respuesta consulta el saldo efectivamente persistido.

Se permite una sola reprogramación: una sucesora con parentReservationId no puede reprogramarse otra vez, tampoco por incidente. No se introduce un plazo adicional de anticipación.

## Selección y confirmaciones

El tablero informa si cada reserva puede reprogramarse. La consulta de disponibilidad para secretaría excluye únicamente la reserva original y mantiene los bloqueos de terceros e incidentes. La interfaz permite seleccionar inicio y fin entre bloques consecutivos de 30 minutos, muestra confirmación previa y un modal de éxito o error. Ante rechazo conserva la selección; durante el envío evita duplicados.

## Verificación local

`npm test -- --runInBand` y `npm run test:database`. La prueba SQL usa PGlite, sin modificar producción. No hay cambios de esquema para esta corrección.
