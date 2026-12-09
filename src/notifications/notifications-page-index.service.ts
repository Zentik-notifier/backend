import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ensureNotificationsPageIndex } from './notifications-page-index';

/**
 * Keeps the keyset-page expression index present. It is not in entity
 * metadata (TypeORM cannot declare expression indexes), so a database run with
 * DB_SYNCHRONIZE=true may drop it, and an interrupted CONCURRENTLY build can
 * leave it INVALID. Fire-and-forget: startup never waits for the build.
 */
@Injectable()
export class NotificationsPageIndexService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsPageIndexService.name);

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit(): void {
    if (this.dataSource.options.type !== 'postgres') {
      return;
    }
    void this.ensure();
  }

  async ensure(): Promise<void> {
    try {
      const outcome = await ensureNotificationsPageIndex(this.dataSource);
      this.logger.log(`notifications page index: ${outcome}`);
    } catch (error: any) {
      this.logger.error(
        `notifications page index ensure failed: ${error?.message}`,
      );
    }
  }
}
