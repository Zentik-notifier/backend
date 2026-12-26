import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { getMetadataArgsStorage } from 'typeorm';
import { Message } from '../../entities/message.entity';
import { CreateMessageWithAttachmentDto } from './create-message-with-attachment.dto';
import { CreateMessageDto } from './create-message.dto';

const bodyErrors = async (
  dto: typeof CreateMessageDto,
  body: string,
): Promise<string[]> => {
  const errors = await validate(
    plainToInstance(dto, {
      title: 't',
      body,
      bucketId: 'b',
      deliveryType: 'NORMAL',
    }),
  );
  return errors
    .filter((e) => e.property === 'body')
    .flatMap((e) => Object.keys(e.constraints ?? {}));
};

describe.each([
  ['CreateMessageDto', CreateMessageDto],
  ['CreateMessageWithAttachmentDto', CreateMessageWithAttachmentDto],
])('%s body length', (_name, dto) => {
  it.each(['a', '日', '😀'])('accepts 4000 times %s', async (char) => {
    await expect(bodyErrors(dto, char.repeat(4000))).resolves.toEqual([]);
  });

  it('refuses 4001 characters', async () => {
    await expect(bodyErrors(dto, 'a'.repeat(4001))).resolves.toEqual([
      'maxLength',
    ]);
  });
});

describe('Message.body column', () => {
  it('has no length limit', () => {
    const column = getMetadataArgsStorage().columns.find(
      (c) => c.target === Message && c.propertyName === 'body',
    );
    expect(column).toBeDefined();
    expect(column?.options.length).toBeUndefined();
  });
});
