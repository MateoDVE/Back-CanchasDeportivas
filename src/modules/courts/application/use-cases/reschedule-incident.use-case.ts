import { Injectable } from '@nestjs/common';
import { RescheduleReservationUseCase } from '../../../reservations/application/use-cases/reschedule-reservation.use-case';

export interface RescheduleIncidentInput {
  oldReservationId: string;
  newCourtId?: number;
  newDate: string;
  newStartTime: string;
  newEndTime: string;
  secretaryId: string;
}

export interface RescheduleIncidentOutputDto {
  originalReservationId: string;
  newReservationId: string;
  courtId: number;
  date: string;
  startTime: string;
  endTime: string;
  status: string;
  parentReservationId: string;
  message: string;
}

@Injectable()
export class RescheduleIncidentUseCase {
  constructor(private readonly reschedule: RescheduleReservationUseCase) {}

  async execute(
    input: RescheduleIncidentInput,
  ): Promise<RescheduleIncidentOutputDto> {
    const reservation = await this.reschedule.execute(
      {
        reservationId: input.oldReservationId,
        newCourtId: input.newCourtId,
        newDate: input.newDate,
        newStartTime: input.newStartTime,
        newEndTime: input.newEndTime,
        handledBy: input.secretaryId,
        reason: 'Incidente de cancha',
      },
      'incident',
    );
    return {
      originalReservationId: input.oldReservationId,
      newReservationId: reservation.id,
      courtId: reservation.courtId,
      date: reservation.reservationDate,
      startTime: reservation.startTime,
      endTime: reservation.endTime,
      status: reservation.status,
      parentReservationId: input.oldReservationId,
      message:
        'Reprogramación por incidente realizada con éxito conservando el anticipo.',
    };
  }
}
