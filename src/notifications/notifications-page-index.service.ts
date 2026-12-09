import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ensureNotificationsPageIndex } from './notifications-page-index';

/**
 * The SOLE builder of the keyset-page expression index, in every mode. The
 * migration cannot build it (migrations run in one transaction, where
 * CONCURRENTLY is impossible). It also repairs the cases where the index goes
 * missing: DB_SYNCHRONIZE=true drops it (not in entity metadata), and an
 * interrupted CONCURRENTLY build leaves it INVALID. Runs after migrations;
 * fire-and-forget, startup never waits for the build.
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
