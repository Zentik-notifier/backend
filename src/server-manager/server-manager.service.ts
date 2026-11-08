import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import { ServerSettingsService } from './server-settings.service';
import { ServerSettingType } from '../entities/server-setting.entity';
import { restartApplication } from 'src/main';

const execAsync = promisify(exec);

export interface BackupConfig {
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  storagePath: string;
  maxToKeep: number;
  compressBackup: boolean;
}

export interface BackupResult {
  success: boolean;
  filename?: string;
  size?: string;
  error?: string;
  timestamp: Date;
}

@Injectable()
export class ServerManagerService implements OnModuleInit {
  private readonly logger = new Logger(ServerManagerService.name);
  private config: BackupConfig;

  constructor(
    private configService: ConfigService,
    private serverSettingsService: ServerSettingsService,
    private schedulerRegistry: SchedulerRegistry,
  ) {
    // Config will be initialized in onModuleInit
    this.config = {
      host: this.configService.get<string>('DB_HOST', 'localhost'),
      port: this.configService.get<number>('DB_PORT', 5432),
      database: this.configService.get<string>('DB_NAME', 'zentik'),
      username: this.configService.get<string>('DB_USERNAME', 'zentik_user'),
      password: this.configService.get<string>(
        'DB_PASSWORD',
        'zentik_password',
      ),
      storagePath: '/var/backups/zentik', // Will be updated in onModuleInit
      maxToKeep: 10, // Will be updated in onModuleInit
      compressBackup: true,
    };
  }

  async onModuleInit() {
    // Load backup configuration from ServerSettings
    const storagePath =
      (
        await this.serverSettingsService.getSettingByType(
          ServerSettingType.BackupStoragePath,
        )
      )?.valueText ||
      this.configService.get<string>('BACKUP_STORAGE_PATH') ||
      '/var/backups/zentik';
    const maxToKeep =
      (
        await this.serverSettingsService.getSettingByType(
          ServerSettingType.BackupMaxToKeep,
        )
      )?.valueNumber ||
      this.configService.get<number>('BACKUP_MAX_TO_KEEP') ||
      10;

    // Update config with ServerSettings values
    this.config.storagePath = storagePath;
    this.config.maxToKeep = maxToKeep;

    // Ensure backup directory exists with updated path
    this.ensureBackupDirectory();

    const backupEnabled =
      (
        await this.serverSettingsService.getSettingByType(
          ServerSettingType.BackupEnabled,
        )
      )?.valueBool ?? false;

    if (!backupEnabled) {
      this.logger.log('Database backup disabled');
      return;
    }

    // Execute backup on startup if configured
    const executeOnStartSetting =
      await this.serverSettingsService.getSettingByType(
        ServerSettingType.BackupExecuteOnStart,
      );
    const executeOnStart =
      executeOnStartSetting?.valueBool ??
      (this.configService.get<string>('BACKUP_EXECUTE_ON_START') === 'true' ||
        true);
    if (executeOnStart) {
      this.logger.log('Executing initial database backup on startup...');
      this.handleBackup().catch((error) => {
        this.logger.error(`Initial backup failed: ${error.message}`);
      });
    }

    // Single backup cron job
    const cronExpr =
      (
        await this.serverSettingsService.getSettingByType(
          ServerSettingType.BackupCronJob,
        )
      )?.valueText || '0 */12 * * *';
    const backupJob = new CronJob(cronExpr, () => this.handleBackup());
    this.schedulerRegistry.addCronJob('databaseBackup', backupJob);
    backupJob.start();
    this.logger.log(
      `Database backup cron scheduled with expression: ${cronExpr}`,
    );
  }

  /**
   * Cron job that runs database backup
   */
  async handleBackup(): Promise<void> {
    this.logger.log('Starting scheduled database backup');
    const result = await this.createBackup();

    if (result.success) {
      this.logger.log(
        `Database backup completed successfully: ${result.filename} (${result.size})`,
      );
    } else {
      this.logger.error(`Database backup failed: ${result.error}`);
    }
  }

  /**
   * Create a database backup
   */
  private async createBackup(): Promise<BackupResult> {
    const timestamp = new Date();
    const timestampStr = timestamp
      .toISOString()
      .replace(/[:.]/g, '-')
      .slice(0, -5);
    const baseFilename = `zentik_backup_${timestampStr}`;
    const sqlFilename = `${baseFilename}.sql`;
    const finalFilename = `${sqlFilename}.gz`;
    const backupPath = path.join(this.config.storagePath, sqlFilename);

    try {
      // Set PGPASSWORD environment variable for non-interactive backup
      const env = {
        ...process.env,
        PGPASSWORD: this.config.password,
      };

      // Build pg_dump command with output file
      const pgDumpCommand = [
        'pg_dump',
        `-h ${this.config.host}`,
        `-p ${this.config.port}`,
        `-U ${this.config.username}`,
        `-d ${this.config.database}`,
        '--verbose',
        '--no-password',
        '--format=plain',
        '--no-owner',
        '--no-privileges',
        '--clean',
        '--if-exists',
        `-f "${backupPath}"`,
      ].join(' ');

      this.logger.debug(`Executing backup command: ${pgDumpCommand}`);

      // Execute backup
      const { stderr } = await execAsync(pgDumpCommand, {
        env,
        cwd: this.config.storagePath,
      });

      if (stderr && !stderr.includes('pg_dump: ')) {
        throw new Error(`pg_dump error: ${stderr}`);
      }

      // Verify backup file was created
      if (!fs.existsSync(backupPath)) {
        throw new Error('Backup file was not created');
      }

      // Always compress backup
      this.logger.debug('Compressing backup...');
      const compressCommand = `gzip "${backupPath}"`;
      try {
        const { stderr: compressStderr } = await execAsync(compressCommand);
        if (
          compressStderr &&
          !compressStderr.trim() &&
          !compressStderr.includes('gzip:')
        ) {
          this.logger.warn(`gzip warning: ${compressStderr}`);
        }
      } catch (compressError: any) {
        // If compression fails, throw error - backup must be compressed
        this.logger.error(
          `Failed to compress backup: ${compressError.message}`,
        );
        // Clean up uncompressed file if compression failed
        if (fs.existsSync(backupPath)) {
          try {
            fs.unlinkSync(backupPath);
            this.logger.debug(
              'Removed uncompressed backup file after compression failure',
            );
          } catch (unlinkError) {
            this.logger.warn(
              `Failed to remove uncompressed backup: ${unlinkError.message}`,
            );
          }
        }
        throw new Error(
          `Backup compression failed: ${compressError.message}. Make sure 'gzip' is installed and the backup directory is writable.`,
        );
      }

      // Verify compressed file was created
      const finalBackupPath = `${backupPath}.gz`;
      if (!fs.existsSync(finalBackupPath)) {
        throw new Error(
          'Compressed backup file was not created after gzip command',
        );
      }

      // Verify the original uncompressed file was removed (gzip should delete it)
      if (fs.existsSync(backupPath)) {
        this.logger.warn(
          'Original uncompressed backup file still exists after compression',
        );
        // Remove it manually to avoid leaving uncompressed files
        try {
          fs.unlinkSync(backupPath);
          this.logger.debug('Removed leftover uncompressed backup file');
        } catch (unlinkError) {
          this.logger.warn(
            `Failed to remove leftover uncompressed backup: ${unlinkError.message}`,
          );
        }
      }

      // Get final backup path and size
      const stats = fs.statSync(finalBackupPath);
      const size = this.formatBytes(stats.size);

      this.logger.log(
        `Backup created successfully: ${finalFilename} (${size})`,
      );

      // Clean up old backups
      await this.cleanupOldBackups();

      return {
        success: true,
        filename: finalFilename,
        size,
        timestamp,
      };
    } catch (error) {
      this.logger.error(`Backup failed: ${error.message}`);
      return {
        success: false,
        error: error.message,
        timestamp,
      };
    }
  }

  /**
   * Clean up old backup files keeping only the most recent ones
   */
  private async cleanupOldBackups(): Promise<void> {
    try {
      const files = fs.readdirSync(this.config.storagePath);
      const backupFiles: Array<{
        filename: string;
        path: string;
        mtime: Date;
      }> = [];

      // Collect all backup files with their metadata
      // Only include compressed .sql.gz files (ignore uncompressed .sql files)
      for (const file of files) {
        if (file.startsWith('zentik_backup_') && file.endsWith('.sql.gz')) {
          const filePath = path.join(this.config.storagePath, file);
          const stats = fs.statSync(filePath);

          backupFiles.push({
            filename: file,
            path: filePath,
            mtime: stats.mtime,
          });
        } else if (
          file.startsWith('zentik_backup_') &&
          file.endsWith('.sql') &&
          !file.endsWith('.sql.gz')
        ) {
          // Remove any leftover uncompressed .sql files (should not exist)
          const filePath = path.join(this.config.storagePath, file);
          this.logger.warn(
            `Found uncompressed backup file during cleanup, removing: ${file}`,
          );
          try {
            fs.unlinkSync(filePath);
            this.logger.debug(`Removed uncompressed backup: ${file}`);
          } catch (unlinkError) {
            this.logger.error(
              `Failed to remove uncompressed backup ${file}: ${unlinkError.message}`,
            );
          }
        }
      }

      // Sort by modification time (newest first)
      backupFiles.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());

      // Delete files beyond maxToKeep
      if (backupFiles.length > this.config.maxToKeep) {
        const filesToDelete = backupFiles.slice(this.config.maxToKeep);
        let deletedCount = 0;

        for (const file of filesToDelete) {
          fs.unlinkSync(file.path);
          deletedCount++;
          this.logger.debug(`Deleted old backup: ${file.filename}`);
        }

        if (deletedCount > 0) {
          this.logger.log(
            `Cleaned up ${deletedCount} old backup files (keeping ${this.config.maxToKeep} most recent)`,
          );
        }
      }
    } catch (error) {
      this.logger.error(`Failed to cleanup old backups: ${error.message}`);
    }
  }

  /**
   * Ensure backup directory exists
   */
  private ensureBackupDirectory(): void {
    try {
      if (!fs.existsSync(this.config.storagePath)) {
        fs.mkdirSync(this.config.storagePath, { recursive: true });
        this.logger.log(`Created backup directory: ${this.config.storagePath}`);
      }
    } catch (error) {
      this.logger.error(`Failed to create backup directory: ${error.message}`);
    }
  }

  /**
   * Format bytes to human readable format
   */
  private formatBytes(bytes: number): string {
    if (bytes === 0) return '0 Bytes';

    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));

    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  /**
   * List all backup files in the storage directory
   */
  async listBackups(): Promise<
    Array<{
      filename: string;
      path: string;
      size: string;
      sizeBytes: number;
      createdAt: Date;
    }>
  > {
    try {
      const files = fs.readdirSync(this.config.storagePath);
      const backupFiles: Array<{
        filename: string;
        path: string;
        size: string;
        sizeBytes: number;
        createdAt: Date;
      }> = [];

      // Only list compressed backup files (.sql.gz)
      for (const file of files) {
        if (file.startsWith('zentik_backup_') && file.endsWith('.sql.gz')) {
          const filePath = path.join(this.config.storagePath, file);
          const stats = fs.statSync(filePath);

          backupFiles.push({
            filename: file,
            path: filePath,
            size: this.formatBytes(stats.size),
            sizeBytes: stats.size,
            createdAt: stats.mtime,
          });
        } else if (
          file.startsWith('zentik_backup_') &&
          file.endsWith('.sql') &&
          !file.endsWith('.sql.gz')
        ) {
          // Remove any leftover uncompressed .sql files (should not exist)
          const filePath = path.join(this.config.storagePath, file);
          this.logger.warn(
            `Found uncompressed backup file during listing, removing: ${file}`,
          );
          try {
            fs.unlinkSync(filePath);
            this.logger.debug(`Removed uncompressed backup: ${file}`);
          } catch (unlinkError) {
            this.logger.error(
              `Failed to remove uncompressed backup ${file}: ${unlinkError.message}`,
            );
          }
        }
      }

      // Sort by creation date (newest first)
      backupFiles.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

      return backupFiles;
    } catch (error) {
      this.logger.error(`Failed to list backups: ${error.message}`);
      throw new Error(`Failed to list backups: ${error.message}`);
    }
  }

  /**
   * Delete a specific backup file
   */
  async deleteBackup(filename: string): Promise<boolean> {
    try {
      // Security check: ensure filename is a valid backup file
      if (
        !filename.startsWith('zentik_backup_') ||
        (!filename.endsWith('.sql') && !filename.endsWith('.sql.gz'))
      ) {
        throw new Error('Invalid backup filename');
      }

      const filePath = path.join(this.config.storagePath, filename);

      // Check if file exists
      if (!fs.existsSync(filePath)) {
        throw new Error('Backup file not found');
      }

      // Delete the file
      fs.unlinkSync(filePath);
      this.logger.log(`Deleted backup file: ${filename}`);

      return true;
    } catch (error) {
      this.logger.error(`Failed to delete backup: ${error.message}`);
      throw new Error(`Failed to delete backup: ${error.message}`);
    }
  }

  /**
   * Get backup file path for download
   */
  async getBackupFilePath(filename: string): Promise<string> {
    try {
      // Security check: ensure filename is a valid backup file
      if (
        !filename.startsWith('zentik_backup_') ||
        (!filename.endsWith('.sql') && !filename.endsWith('.sql.gz'))
      ) {
        throw new Error('Invalid backup filename');
      }

      const filePath = path.join(this.config.storagePath, filename);

      // Check if file exists
      if (!fs.existsSync(filePath)) {
        throw new Error('Backup file not found');
      }

      return filePath;
    } catch (error) {
      this.logger.error(`Failed to get backup file: ${error.message}`);
      throw new Error(`Failed to get backup file: ${error.message}`);
    }
  }

  /**
   * Manually trigger a database backup
   */
  async triggerBackup(): Promise<BackupResult> {
    this.logger.log('Manually triggered database backup');
    return await this.createBackup();
  }

  /**
   * Restart the server
   */
  async restartServer(): Promise<{ success: boolean; message: string }> {
    this.logger.warn('Server restart requested');

    try {
      // Schedule the restart after a short delay to allow the response to be sent
      setTimeout(async () => {
        this.logger.warn('Restarting server now...');
        try {
          await restartApplication();
        } catch (error) {
          this.logger.error(`Failed to restart application: ${error.message}`);
          // Fallback to process exit if restart fails
          process.exit(0);
        }
      }, 1000);

      return {
        success: true,
        message:
          'Server restart initiated. The server will restart in 1 second and reload all settings.',
      };
    } catch (error) {
      this.logger.error(`Failed to restart server: ${error.message}`);
      return {
        success: false,
        message: `Failed to restart server: ${error.message}`,
      };
    }
  }
}
