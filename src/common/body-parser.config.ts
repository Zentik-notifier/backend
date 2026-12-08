import type { INestApplication } from '@nestjs/common';
import * as bodyParser from 'body-parser';
import type { IncomingMessage } from 'http';

export const RELAY_RAW_BODY_PATH = '/relay/';

type RawBodyRequest = IncomingMessage & { rawBody?: Buffer };

/**
 * Registers the app's JSON/urlencoded parsers (limits unchanged). For the
 * relay routes only, the JSON parser also keeps the raw bytes on
 * `req.rawBody`: App Attest assertions sign the SHA-256 of the exact body.
 * (`NestFactory.create({ rawBody: true })` is a no-op once a parser is
 * registered with `app.use`, so the capture lives here.)
 */
export function configureBodyParsers(
  app: INestApplication,
  limit: string = process.env.BODY_PARSER_LIMIT ?? '10mb',
): void {
  app.use(
    bodyParser.json({
      limit,
      verify: (req: RawBodyRequest, _res, buf: Buffer) => {
        if (req.url?.includes(RELAY_RAW_BODY_PATH)) {
          req.rawBody = Buffer.from(buf);
        }
      },
    }),
  );
  app.use(bodyParser.urlencoded({ extended: true, limit }));
}
