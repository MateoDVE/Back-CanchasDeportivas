import { RescheduleReservationUseCase } from './reschedule-reservation.use-case';
import { RescheduleIncidentUseCase } from '../../../courts/application/use-cases/reschedule-incident.use-case';
import { GetRescheduleInfoUseCase } from './get-reschedule-info.use-case';
import {
  Reservation,
  ReservationStatus,
} from '../../domain/entities/reservation.entity';
import { Payment } from '../../../payments/domain/entities/payment.entity';
import { CourtIncident } from '../../../courts/domain/entities/court-incident.entity';
import { InMemoryReservationRepository } from '../../infrastructure/repositories/in-memory-reservation.repository';
import { InMemoryPaymentRepository } from '../../../payments/infrastructure/repositories/in-memory-payment.repository';

describe('Reprogramación de reservas', () => {
  let payments: InMemoryPaymentRepository;
  let reservations: InMemoryReservationRepository;
  let useCase: RescheduleReservationUseCase;
  let blocks: CourtIncident[];
  const schedules = {
    findByCourtAndDate: jest.fn(),
    findByCourtAndDay: jest.fn(),
  };
  const booking = (
    id = 'original',
    status: ReservationStatus = 'CONFIRMED',
    start = '10:00',
    end = '11:00',
  ) =>
    new Reservation(
      id,
      'client',
      1,
      '2030-01-07',
      start,
      end,
      100,
      100,
      25,
      status,
      null,
      'staff',
      null,
      null,
      new Date(),
      false,
      false,
      'WHATSAPP',
    );
  const input = {
    reservationId: 'original',
    newDate: '2030-01-07',
    newStartTime: '12:00',
    newEndTime: '13:00',
    handledBy: 'staff',
  };
  beforeEach(async () => {
    jest.useFakeTimers().setSystemTime(new Date('2030-01-07T13:00:00Z'));
    payments = new InMemoryPaymentRepository();
    reservations = new InMemoryReservationRepository(payments);
    blocks = [];
    schedules.findByCourtAndDate.mockReset().mockResolvedValue(null);
    schedules.findByCourtAndDay
      .mockReset()
      .mockResolvedValue({ openTime: '08:00:00', closeTime: '22:00:00' });
    useCase = new RescheduleReservationUseCase(
      reservations,
      { findById: async () => ({ isActive: true, pricePerHour: 150 }) } as any,
      {
        findByCourt: async (id: number) =>
          blocks.filter((b) => b.courtId === id),
      } as any,
      schedules as any,
    );
    await reservations.save(booking());
  });
  afterEach(() => jest.useRealTimers());

  it('transfiere pagos reales, conserva origen y libera el turno anterior', async () => {
    await payments.save(
      new Payment(
        0,
        'original',
        25,
        'ANTICIPO',
        'QR',
        null,
        'VALIDATED',
        'staff',
      ),
    );
    const result = await useCase.execute(input);
    expect(result).toMatchObject({
      totalPrice: 150,
      advanceRequired: 37.5,
      pendingBalance: 125,
      origin: 'WHATSAPP',
      parentReservationId: 'original',
    });
    expect((await reservations.findById('original'))!.status).toBe(
      'REPROGRAMMED',
    );
    expect(
      (await payments.findByReservationId(result.id))[0].originalReservationId,
    ).toBe('original');
    expect(
      await reservations.findConflicting(1, input.newDate, '10:00', '11:00'),
    ).toEqual([]);
    await expect(useCase.execute(input)).rejects.toThrow('confirmadas');
  });

  it('rechaza reprogramar la sucesora tanto normal como por incidente', async () => {
    const successor = await useCase.execute(input);
    for (const mode of ['regular', 'incident'] as const) {
      await expect(useCase.execute({ ...input, reservationId: successor.id, newStartTime: '14:00', newEndTime: '15:00' }, mode)).rejects.toThrow('Solo se permite una');
    }
    expect((await new GetRescheduleInfoUseCase(reservations).execute(successor.id)).canBeRescheduled).toBe(false);
    expect((await reservations.findById(successor.id))!.status).toBe('CONFIRMED');
  });

  it.each([
    'TEMPORAL',
    'PENDING_VALIDATION',
    'CANCELLED',
    'REPROGRAMMED',
    'EXPIRED',
    'NO_SHOW',
    'COMPLETED',
  ] as ReservationStatus[])(
    'rechaza estado %s y lo comunica al cliente',
    async (status) => {
      await reservations.update(booking('original', status));
      await expect(useCase.execute(input)).rejects.toThrow('confirmadas');
      expect(
        (await new GetRescheduleInfoUseCase(reservations).execute('original'))
          .canBeRescheduled,
      ).toBe(false);
    },
  );
  it.each(['12:30', '13:30'])('rechaza una duración distinta si termina a las %s', async newEndTime => {
    for (const mode of ['regular', 'incident'] as const) {
      await expect(useCase.execute({ ...input, newEndTime }, mode)).rejects.toThrow('duración original');
    }
    expect((await reservations.findById('original'))!.status).toBe('CONFIRMED');
  });

  it('rechaza una reserva con ingreso autorizado', async () => {
    (await reservations.findById('original'))!.isEntryAuthorized = true;
    await expect(useCase.execute(input)).rejects.toThrow('ingreso');
  });
  it.each(['2030-02-30', 'invalid', '2029-01-01'])(
    'rechaza fecha inválida o pasada %s',
    async (newDate) => {
      await expect(useCase.execute({ ...input, newDate })).rejects.toThrow();
      expect((await reservations.findById('original'))!.status).toBe(
        'CONFIRMED',
      );
    },
  );
  it('valida el instante de inicio en Bolivia', async () => {
    await expect(
      useCase.execute({ ...input, newStartTime: '09:00', newEndTime: '10:00' }),
    ).rejects.toThrow('futuro');
  });
  it('rechaza un cambio sin diferencias', async () => {
    await expect(
      useCase.execute({ ...input, newStartTime: '10:00', newEndTime: '11:00' }),
    ).rejects.toThrow('diferente');
  });
  it('permite superposición parcial con la propia reserva', async () => {
    await expect(
      useCase.execute({ ...input, newStartTime: '10:30', newEndTime: '11:30' }),
    ).resolves.toBeDefined();
  });
  it('rechaza conflictos con terceros sin alterar la reserva original', async () => {
    await reservations.save(booking('occupied', 'CONFIRMED', '12:00', '13:00'));
    await expect(useCase.execute(input)).rejects.toThrow('ocupado');
    expect((await reservations.findById('original'))!.status).toBe('CONFIRMED');
  });
  it('respeta el horario específico por encima del semanal', async () => {
    schedules.findByCourtAndDate.mockResolvedValue({
      openTime: '14:00',
      closeTime: '20:00',
    });
    await expect(useCase.execute(input)).rejects.toThrow('atención');
    expect(schedules.findByCourtAndDay).not.toHaveBeenCalled();
  });
  it('rechaza días sin horario', async () => {
    schedules.findByCourtAndDay.mockResolvedValue(null);
    await expect(useCase.execute(input)).rejects.toThrow('atención');
  });
  it('rechaza el destino bloqueado por mantenimiento', async () => {
    blocks.push(
      new CourtIncident(
        1,
        1,
        new Date('2030-01-07T12:00:00-04:00'),
        new Date('2030-01-07T13:00:00-04:00'),
        'Mantenimiento',
      ),
    );
    await expect(useCase.execute(input)).rejects.toThrow('incidente');
  });
  it('exige incidente original y conserva tarifa pactada al trasladar de cancha', async () => {
    const incident = new RescheduleIncidentUseCase(useCase);
    const request = {
      oldReservationId: 'original',
      newCourtId: 2,
      newDate: input.newDate,
      newStartTime: '10:00',
      newEndTime: '11:00',
      secretaryId: 'staff',
    };
    await expect(incident.execute(request)).rejects.toThrow(
      'incidente registrado',
    );
    blocks.push(
      new CourtIncident(
        1,
        1,
        new Date('2030-01-07T10:00:00-04:00'),
        new Date('2030-01-07T11:00:00-04:00'),
        'Lluvia',
      ),
    );
    const result = await incident.execute(request);
    expect(await reservations.findById(result.newReservationId)).toMatchObject({
      courtId: 2,
      pricePerHour: 100,
      totalPrice: 100,
    });
  });
  it.each(['PENDING', 'VALIDATED'] as const)(
    'no mueve pagos %s cuando requieren resolución previa',
    async (status) => {
      await payments.save(
        new Payment(
          0,
          'original',
          200,
          'ANTICIPO',
          'QR',
          null,
          status,
          'staff',
        ),
      );
      await expect(useCase.execute(input)).rejects.toThrow();
      expect((await reservations.findById('original'))!.status).toBe(
        'CONFIRMED',
      );
      expect(await payments.findByReservationId('original')).toHaveLength(1);
    },
  );
});
