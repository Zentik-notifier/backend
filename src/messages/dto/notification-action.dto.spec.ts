import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { NotificationActionDto } from './create-message.dto';
import { NotificationActionType } from '../../notifications/notifications.types';

describe('NotificationActionDto authenticationRequired', () => {
  const build = (extra: Record<string, unknown>) =>
    plainToInstance(NotificationActionDto, {
      type: NotificationActionType.BACKGROUND_CALL,
      value: 'POST https://example.com',
      ...extra,
    });

  it('accepts a boolean and keeps it', async () => {
    const dto = build({ authenticationRequired: true });
    expect(await validate(dto, { whitelist: true })).toHaveLength(0);
    expect(dto.authenticationRequired).toBe(true);
  });

  it('is optional', async () => {
    expect(await validate(build({}), { whitelist: true })).toHaveLength(0);
  });

  it('rejects a non-boolean', async () => {
    const errors = await validate(build({ authenticationRequired: 'yes' }), {
      whitelist: true,
    });
    expect(errors.map((e) => e.property)).toContain('authenticationRequired');
  });
});
