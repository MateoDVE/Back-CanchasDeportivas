import {
  ICourtIncidentRepository,
  COURT_INCIDENT_REPOSITORY,
} from '../../../courts/domain/repositories/court-incident.repository.interface';
import { overlapsIncident } from '../../../courts/domain/entities/incident-overlap';
import {
  IScheduleRepository,
  SCHEDULE_REPOSITORY,
} from '../../../schedules/domain/repositories/schedule.repository.interface';
import { Injectable, Inject } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  IReservationRepository,
  RESERVATION_REPOSITORY,
} from '../../domain/repositories/reservation.repository.interface';
import {
  ICourtRepository,
  COURT_REPOSITORY,
} from '../../../courts/domain/repositories/court.repository.interface';
import {
  ValidationException,
  EntityNotFoundException,
  CourtSlotOccupiedException,
} from '../../../../common/domain/exceptions/domain.exception';
import { TimeSlot } from '../../domain/value-objects/time-slot.vo';
import { Reservation } from '../../domain/entities/reservation.entity';

export interface RescheduleReservationInput {
  reservationId: string;
  newDate: string; // YYYY-MM-DD
  newStartTime: string; // HH:mm
  newEndTime: string; // HH:mm
  newCourtId?: number;
  reason?: string;
  handledBy: string;
}

/**
 * @reference HU-SEC-20 Gestionar reprogramación
 * @reference HU-SEC-23 Gestionar reprogramación por incidente
 */
@Injectable()
export class RescheduleReservationUseCase {
  constructor(
    @Inject(RESERVATION_REPOSITORY)
    private readonly reservationRepository: IReservationRepository,
    @Inject(COURT_REPOSITORY)
    private readonly courtRepository: ICourtRepository,
    @Inject(COURT_INCIDENT_REPOSITORY)
    private readonly incidents: ICourtIncidentRepository,
    @Inject(SCHEDULE_REPOSITORY)
    private readonly schedules: IScheduleRepository,
  ) {}

  async execute(
    input: RescheduleReservationInput,
    mode: 'regular' | 'incident' = 'regular',
  ): Promise<Reservation> {
    const oldReservation = await this.reservationRepository.findById(
      input.reservationId,
    );
    if (!oldReservation) {
      throw new EntityNotFoundException(
        `Reserva ${input.reservationId} no encontrada.`,
      );
    }

    if (oldReservation.parentReservationId) {
      throw new ValidationException('Esta reserva ya fue reprogramada. Solo se permite una reprogramación.');
    }

    if (
      oldReservation.status !== 'CONFIRMED' ||
      oldReservation.isEntryAuthorized
    ) {
      throw new ValidationException(
        'Solo se pueden reprogramar reservas confirmadas sin ingreso autorizado.',
      );
    }
    const targetCourtId = input.newCourtId ?? oldReservation.courtId;
    const court = await this.courtRepository.findById(targetCourtId);
    if (!court || !court.isActive) {
      throw new EntityNotFoundException(
        `La cancha ${targetCourtId} no está disponible.`,
      );
    }

    const timeSlot = new TimeSlot(input.newStartTime, input.newEndTime);

    const originalSlot = new TimeSlot(oldReservation.startTime.slice(0, 5), oldReservation.endTime.slice(0, 5));
    if (timeSlot.durationHours !== originalSlot.durationHours) {
      throw new ValidationException('La reprogramación debe conservar la duración original.');
    }

    const date = new Date(`${input.newDate}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(input.newDate) ||
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== input.newDate
    ) {
      throw new ValidationException('La nueva fecha no es válida.');
    }
    if (
      new Date(`${input.newDate}T${timeSlot.startTime}:00-04:00`).getTime() <=
      Date.now()
    ) {
      throw new ValidationException(
        'El nuevo horario debe ser futuro (hora de Bolivia).',
      );
    }
    if (
      targetCourtId === oldReservation.courtId &&
      input.newDate === oldReservation.reservationDate &&
      timeSlot.startTime === oldReservation.startTime.slice(0, 5) &&
      timeSlot.endTime === oldReservation.endTime.slice(0, 5)
    ) {
      throw new ValidationException(
        'Selecciona una fecha, horario o cancha diferente.',
      );
    }
    if (
      mode === 'incident' &&
      !overlapsIncident(
        await this.incidents.findByCourt(oldReservation.courtId),
        oldReservation.reservationDate,
        oldReservation.startTime,
        oldReservation.endTime,
      )
    ) {
      throw new ValidationException(
        'La reserva original no está afectada por un incidente registrado.',
      );
    }
    if (
      overlapsIncident(
        await this.incidents.findByCourt(targetCourtId),
        input.newDate,
        timeSlot.startTime,
        timeSlot.endTime,
      )
    ) {
      throw new CourtSlotOccupiedException(
        'El nuevo horario coincide con un mantenimiento o incidente.',
      );
    }
    const day = date.getUTCDay() || 7;
    let schedule =
      (await this.schedules.findByCourtAndDate(targetCourtId, input.newDate)) ??
      (await this.schedules.findByCourtAndDay(targetCourtId, day));
    if (!schedule && day === 7)
      schedule = await this.schedules.findByCourtAndDay(targetCourtId, 0);
    if (
      !schedule ||
      timeSlot.startTime < schedule.openTime.slice(0, 5) ||
      timeSlot.endTime > schedule.closeTime.slice(0, 5)
    ) {
      throw new ValidationException(
        'El nuevo horario está fuera del horario de atención de la cancha.',
      );
    }

    // Verificar colisión en el nuevo horario
    const conflicts = await this.reservationRepository.findConflicting(
      targetCourtId,
      input.newDate,
      timeSlot.startTime,
      timeSlot.endTime,
      oldReservation.id,
    );
    if (conflicts.length > 0) {
      throw new CourtSlotOccupiedException(
        `El nuevo horario ${timeSlot.startTime}-${timeSlot.endTime} del ${input.newDate} ya está ocupado.`,
      );
    }

    // La sustitución y la imputación de movimientos se confirman en una transacción.
    const pricePerHour =
      mode === 'incident' ? oldReservation.pricePerHour : court.pricePerHour;
    const totalPrice = Number(
      (timeSlot.durationHours * pricePerHour).toFixed(2),
    );
    const newReservation = new Reservation(
      crypto.randomUUID(),
      oldReservation.clientId,
      targetCourtId,
      input.newDate,
      timeSlot.startTime,
      timeSlot.endTime,
      pricePerHour,
      totalPrice,
      Number((totalPrice * 0.25).toFixed(2)), // Requerido distinto del dinero efectivamente transferido
      'CONFIRMED',
      null,
      input.handledBy,
      oldReservation.id, // Vincula la reserva padre
      null,
      new Date(),
      false,
      false,
      oldReservation.origin,
    );

    await this.reservationRepository.reschedule(
      newReservation,
      input.handledBy,
      input.reason,
    );
    // Leer los pagos realmente transferidos y el saldo confirmado por persistencia.
    return (
      (await this.reservationRepository.findById(newReservation.id)) ??
      newReservation
    );
  }
}
