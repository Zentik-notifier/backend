import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Permission, ResourceType } from 'src/auth/dto/auth.dto';
import { Repository } from 'typeorm';
import { Bucket } from '../entities/bucket.entity';
import { UserBucket } from '../entities/user-bucket.entity';
import { User } from '../entities/user.entity';
import { EntityPermissionService } from '../entity-permission/entity-permission.service';
import { EventTrackingService } from '../events/event-tracking.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { UrlBuilderService } from '../common/services/url-builder.service';
import { BucketsService } from './buckets.service';
import { CreateBucketDto, UpdateBucketDto } from './dto';
import { UserRole } from '../users/users.types';
import { ExternalNotifySystem } from '../entities/external-notify-system.entity';
import { ExternalNotifyCredentialsStore } from '../external-notify-system/external-notify-credentials.store';

describe('BucketsService', () => {
  let service: BucketsService;
  let bucketsRepository: Repository<Bucket>;
  let userBucketRepository: Repository<UserBucket>;
  let userRepository: Repository<User>;
  let entityPermissionService: EntityPermissionService;
  let attachmentsService: AttachmentsService;
  let urlBuilderService: UrlBuilderService;

  const mockUser = {
    id: 'user-1',
    email: 'test@example.com',
    username: 'testuser',
  };

  const mockBucket: Partial<Bucket> = {
    id: 'bucket-1',
    name: 'Test Bucket',
    icon: 'bucket-icon.png',
    isProtected: false,
    isPublic: false,
    user: mockUser as any,
    createdAt: new Date(),
    updatedAt: new Date(),
    messages: [],
  };

  const mockCreateBucketDto: CreateBucketDto = {
    name: 'Test Bucket',
    icon: 'bucket-icon.png',
  };

  const mockCreateBucketDtoWithEmoji: CreateBucketDto = {
    name: 'Emoji Bucket',
    icon: '🚀',
  };

  const mockCreateBucketDtoWithDataUrl: CreateBucketDto = {
    name: 'Data URL Bucket',
    icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  };

  const mockUpdateBucketDto: UpdateBucketDto = {
    name: 'Updated Bucket',
    icon: 'updated-icon.png',
    description: 'Updated Description',
    color: '#FF0000',
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BucketsService,
        {
          provide: getRepositoryToken(Bucket),
          useValue: {
            create: jest.fn().mockReturnValue(mockBucket),
            save: jest.fn().mockResolvedValue(mockBucket),
            update: jest.fn().mockResolvedValue({ affected: 1 }),
            find: jest.fn().mockResolvedValue([mockBucket]),
            findOne: jest.fn().mockResolvedValue(mockBucket),
            remove: jest.fn().mockResolvedValue(undefined),
            createQueryBuilder: jest.fn(() => ({
              leftJoinAndSelect: jest.fn().mockReturnThis(),
              innerJoin: jest.fn().mockReturnThis(),
              where: jest.fn().mockReturnThis(),
              orderBy: jest.fn().mockReturnThis(),
              getMany: jest.fn().mockResolvedValue([]),
              getCount: jest.fn().mockResolvedValue(0),
              getOne: jest.fn().mockResolvedValue(null),
            })),
          },
        },
        {
          provide: getRepositoryToken(UserBucket),
          useValue: {
            findOne: jest.fn().mockResolvedValue(null),
            find: jest.fn().mockResolvedValue([]),
            create: jest.fn().mockImplementation((d) => d),
            save: jest.fn().mockImplementation((d) => ({ id: 'ub-1', ...d })),
            remove: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: getRepositoryToken(User),
          useValue: {
            findOne: jest.fn().mockResolvedValue({
              id: 'user-1',
              role: UserRole.USER,
            }),
          },
        },
        {
          provide: getRepositoryToken(ExternalNotifySystem),
          useValue: {
            findOne: jest.fn().mockResolvedValue(null),
            find: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: EntityPermissionService,
          useValue: {
            hasPermissions: jest.fn().mockResolvedValue(true),
            checkPermission: jest.fn().mockResolvedValue(true),
            getResourcePermissions: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: EventTrackingService,
          useValue: {
            trackBucketSharing: jest.fn().mockResolvedValue(undefined),
            trackBucketUnsharing: jest.fn().mockResolvedValue(undefined),
            trackBucketCreation: jest.fn().mockResolvedValue(undefined),
            trackBucketDeletion: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: AttachmentsService,
          useValue: {
            isAttachmentsEnabled: jest.fn().mockResolvedValue(true),
            generateAndSaveBucketIcon: jest.fn().mockResolvedValue({
              id: 'attachment-1',
              filename: 'bucket-icon.png',
              filepath: '/path/to/icon.png',
              size: 1024,
            }),
          },
        },
        {
          provide: UrlBuilderService,
          useValue: {
            buildAttachmentUrl: jest
              .fn()
              .mockReturnValue('/api/v1/attachments/public/attachment-1.png'),
          },
        },
        {
          provide: EventEmitter2,
          useValue: { emit: jest.fn() },
        },
        {
          provide: ExternalNotifyCredentialsStore,
          useValue: {
            get: jest.fn().mockResolvedValue(null),
            set: jest.fn().mockResolvedValue(undefined),
            delete: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get<BucketsService>(BucketsService);
    bucketsRepository = module.get<Repository<Bucket>>(
      getRepositoryToken(Bucket),
    );
    userBucketRepository = module.get<Repository<UserBucket>>(
      getRepositoryToken(UserBucket),
    );
    userRepository = module.get<Repository<User>>(getRepositoryToken(User));
    entityPermissionService = module.get<EntityPermissionService>(
      EntityPermissionService,
    );
    attachmentsService = module.get<AttachmentsService>(AttachmentsService);
    urlBuilderService = module.get<UrlBuilderService>(UrlBuilderService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('should create a bucket successfully', async () => {
      const result = await service.create('user-1', mockCreateBucketDto);

      expect(bucketsRepository.create).toHaveBeenCalledWith({
        ...mockCreateBucketDto,
        user: { id: 'user-1' },
      });
      expect(bucketsRepository.save).toHaveBeenCalled();
      expect(attachmentsService.generateAndSaveBucketIcon).toHaveBeenCalled();
      expect(bucketsRepository.update).toHaveBeenCalledWith(
        expect.any(String),
        {
          iconAttachmentUuid: 'attachment-1',
          iconUrl: expect.stringContaining('/api/v1/attachments/'),
        },
      );
      expect(result).toBeDefined();
    });

    it('should create a bucket with emoji icon successfully', async () => {
      const result = await service.create(
        'user-1',
        mockCreateBucketDtoWithEmoji,
      );

      expect(bucketsRepository.create).toHaveBeenCalledWith({
        ...mockCreateBucketDtoWithEmoji,
        user: { id: 'user-1' },
      });
      expect(bucketsRepository.save).toHaveBeenCalled();
      expect(attachmentsService.generateAndSaveBucketIcon).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it('should create a bucket with data URL icon successfully', async () => {
      const result = await service.create(
        'user-1',
        mockCreateBucketDtoWithDataUrl,
      );

      expect(bucketsRepository.create).toHaveBeenCalledWith({
        ...mockCreateBucketDtoWithDataUrl,
        user: { id: 'user-1' },
      });
      expect(bucketsRepository.save).toHaveBeenCalled();
      expect(attachmentsService.generateAndSaveBucketIcon).toHaveBeenCalled();
      expect(result).toBeDefined();
    });
  });

  describe('findAll', () => {
    it('should return owned buckets for user', async () => {
      const result = await service.findAll('user-1');

      expect(bucketsRepository.find).toHaveBeenCalledWith({
        where: { user: { id: 'user-1' } },
        relations: ['user', 'userBuckets', 'externalNotifySystem'],
        order: { createdAt: 'DESC' },
      });
      expect(result).toBeTruthy();
    });

    it('should include shared buckets through entity permissions', async () => {
      const mockSharedBucket = {
        ...mockBucket,
        id: 'bucket-2',
        user: { ...mockUser, id: 'user-2' } as any,
      };
      const mockQueryBuilder = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        innerJoin: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([mockSharedBucket]),
      };

      jest
        .spyOn(bucketsRepository, 'createQueryBuilder')
        .mockReturnValue(mockQueryBuilder as any);

      const result = await service.findAll('user-1');

      expect(bucketsRepository.createQueryBuilder).toHaveBeenCalledWith(
        'bucket',
      );
      expect(result).toEqual([mockBucket, mockSharedBucket]);
    });
  });

  describe('findOwnedOrShared', () => {
    it('returns owned buckets without touching public or admin ones', async () => {
      (bucketsRepository.find as jest.Mock).mockResolvedValueOnce([mockBucket]);

      const result = await service.findOwnedOrShared('user-1');

      expect(result).toEqual([mockBucket]);
      expect(bucketsRepository.find).toHaveBeenCalledTimes(1);
      expect(bucketsRepository.find).not.toHaveBeenCalledWith(
        expect.objectContaining({ where: { isPublic: true } }),
      );
    });

    it('falls back to entity permissions when the user owns nothing', async () => {
      (bucketsRepository.find as jest.Mock).mockResolvedValueOnce([]);
      const shared = { ...mockBucket, id: 'bucket-2' };
      const qb = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        innerJoin: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([shared]),
      };
      jest
        .spyOn(bucketsRepository, 'createQueryBuilder')
        .mockReturnValue(qb as any);

      expect(await service.findOwnedOrShared('user-1')).toEqual([shared]);
      expect(qb.innerJoin).toHaveBeenCalledWith(
        'entity_permissions',
        'ep',
        expect.any(String),
        expect.objectContaining({ userId: 'user-1' }),
      );
    });
  });

  describe('findOne', () => {
    it('should return bucket when user owns it', async () => {
      const result = await service.findOne('bucket-1', 'user-1');

      expect(bucketsRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'bucket-1' },
        relations: [
          'messages',
          'messages.bucket',
          'user',
          'externalNotifySystem',
        ],
      });
      expect(result).toEqual(mockBucket);
    });

    it('should return bucket when user has read permissions', async () => {
      const mockSharedBucket = {
        ...mockBucket,
        user: { ...mockUser, id: 'user-2' } as any,
      };
      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(mockSharedBucket as any);

      const result = await service.findOne('bucket-1', 'user-1');

      expect(entityPermissionService.hasPermissions).toHaveBeenCalledWith(
        'user-1',
        ResourceType.BUCKET,
        'bucket-1',
        [Permission.READ],
      );
      expect(result).toEqual(mockSharedBucket);
    });

    it('should throw NotFoundException when bucket not found', async () => {
      jest.spyOn(bucketsRepository, 'findOne').mockResolvedValue(null);

      await expect(service.findOne('nonexistent', 'user-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw ForbiddenException when user has no access', async () => {
      const mockSharedBucket = {
        ...mockBucket,
        user: { ...mockUser, id: 'user-2' } as any,
      };
      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(mockSharedBucket as any);
      jest
        .spyOn(entityPermissionService, 'hasPermissions')
        .mockResolvedValue(false);

      await expect(service.findOne('bucket-1', 'user-1')).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('update', () => {
    it('should update bucket when user owns it', async () => {
      const result = await service.update(
        'bucket-1',
        'user-1',
        mockUpdateBucketDto,
      );

      expect(bucketsRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'bucket-1' },
        relations: ['user'],
      });
      expect(bucketsRepository.update).toHaveBeenCalled();
      // Icon generation triggered if name, color, or icon changed
      expect(attachmentsService.generateAndSaveBucketIcon).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it('should not regenerate icon if no relevant fields changed', async () => {
      // Reset mocks
      jest.clearAllMocks();

      // Mock bucket with same values as update DTO
      const unchangedBucket = {
        ...mockBucket,
        name: 'Unchanged Bucket',
        color: '#00FF00',
        icon: 'same-icon.png',
      };

      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(unchangedBucket as any);

      // Update with same values (no changes to name, color, or icon)
      const sameValuesDto: UpdateBucketDto = {
        description: 'Only description changed',
      };

      await service.update('bucket-1', 'user-1', sameValuesDto);

      // Icon should NOT be regenerated since name/color/icon didn't change
      expect(
        attachmentsService.generateAndSaveBucketIcon,
      ).not.toHaveBeenCalled();
      expect(bucketsRepository.update).toHaveBeenCalled();
    });

    it('should regenerate icon when name changes', async () => {
      jest.clearAllMocks();

      const bucketWithDifferentName = {
        ...mockBucket,
        name: 'Old Name',
      };

      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(bucketWithDifferentName as any);

      const updateWithNewName: UpdateBucketDto = {
        name: 'New Name',
      };

      await service.update('bucket-1', 'user-1', updateWithNewName);

      expect(attachmentsService.generateAndSaveBucketIcon).toHaveBeenCalled();
    });

    it('should regenerate icon when color changes', async () => {
      jest.clearAllMocks();

      const bucketWithDifferentColor = {
        ...mockBucket,
        color: '#FF0000',
      };

      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(bucketWithDifferentColor as any);

      const updateWithNewColor: UpdateBucketDto = {
        color: '#00FF00',
      };

      await service.update('bucket-1', 'user-1', updateWithNewColor);

      expect(attachmentsService.generateAndSaveBucketIcon).toHaveBeenCalled();
    });

    it('should regenerate icon when icon URL changes', async () => {
      jest.clearAllMocks();

      const bucketWithDifferentIcon = {
        ...mockBucket,
        icon: 'old-icon.png',
      };

      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(bucketWithDifferentIcon as any);

      const updateWithNewIcon: UpdateBucketDto = {
        icon: 'new-icon.png',
      };

      await service.update('bucket-1', 'user-1', updateWithNewIcon);

      expect(attachmentsService.generateAndSaveBucketIcon).toHaveBeenCalled();
    });

    it('should handle generateIconWithInitials parameter correctly', async () => {
      jest.clearAllMocks();

      const updateWithGenerateIconWithInitials: UpdateBucketDto = {
        name: 'New Name',
        generateIconWithInitials: false,
      };

      await service.update(
        'bucket-1',
        'user-1',
        updateWithGenerateIconWithInitials,
      );

      // Verify icon generation was called with the correct generateIconWithInitials parameter
      expect(attachmentsService.generateAndSaveBucketIcon).toHaveBeenCalledWith(
        'user-1',
        expect.any(String),
        'New Name',
        expect.any(String),
        expect.anything(),
        false, // generateIconWithInitials should be false
      );
    });

    it('should update bucket when user has admin permissions', async () => {
      jest.clearAllMocks();

      const mockSharedBucket = {
        ...mockBucket,
        user: { ...mockUser, id: 'user-2' } as any,
      };
      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValueOnce(mockSharedBucket as any) // First call in update method
        .mockResolvedValueOnce({
          // Second call after update
          ...mockSharedBucket,
          ...mockUpdateBucketDto,
          iconAttachmentUuid: 'attachment-1',
          iconUrl: '/api/v1/attachments/public/attachment-1.png',
        } as any);

      const result = await service.update(
        'bucket-1',
        'user-1',
        mockUpdateBucketDto,
      );

      expect(entityPermissionService.hasPermissions).toHaveBeenCalledWith(
        'user-1',
        ResourceType.BUCKET,
        'bucket-1',
        [Permission.ADMIN],
      );
      expect(result).toMatchObject({
        id: 'bucket-1',
        name: 'Updated Bucket',
        user: { id: 'user-2' },
      });
    });

    it('should throw NotFoundException when bucket not found', async () => {
      jest.spyOn(bucketsRepository, 'findOne').mockResolvedValue(null);

      await expect(
        service.update('nonexistent', 'user-1', mockUpdateBucketDto),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException when user has no access', async () => {
      const mockSharedBucket = {
        ...mockBucket,
        user: { ...mockUser, id: 'user-2' } as any,
      };
      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(mockSharedBucket as any);
      jest
        .spyOn(entityPermissionService, 'hasPermissions')
        .mockResolvedValue(false);

      await expect(
        service.update('bucket-1', 'user-1', mockUpdateBucketDto),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException when updating protected bucket without owner permissions', async () => {
      const protectedBucket = { ...mockBucket, isProtected: true };
      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(protectedBucket as Bucket);

      await expect(
        service.update('bucket-1', 'user-2', mockUpdateBucketDto),
      ).rejects.toThrow(ForbiddenException);
      expect(bucketsRepository.save).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('should remove bucket when user owns it', async () => {
      await service.remove('bucket-1', 'user-1');

      expect(bucketsRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'bucket-1' },
        relations: ['user', 'externalNotifySystem'],
      });
      expect(bucketsRepository.remove).toHaveBeenCalledWith(mockBucket);
    });

    it('should remove bucket when user has delete permissions', async () => {
      const mockSharedBucket = {
        ...mockBucket,
        user: { ...mockUser, id: 'user-2' } as any,
      };
      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(mockSharedBucket as any);

      await service.remove('bucket-1', 'user-1');

      expect(entityPermissionService.hasPermissions).toHaveBeenCalledWith(
        'user-1',
        ResourceType.BUCKET,
        'bucket-1',
        [Permission.DELETE],
      );
      expect(bucketsRepository.remove).toHaveBeenCalledWith(mockSharedBucket);
    });

    it('should throw NotFoundException when bucket not found', async () => {
      jest.spyOn(bucketsRepository, 'findOne').mockResolvedValue(null);

      await expect(service.remove('nonexistent', 'user-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw ForbiddenException when user has no access', async () => {
      const mockSharedBucket = {
        ...mockBucket,
        user: { ...mockUser, id: 'user-2' } as any,
      };
      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(mockSharedBucket as any);
      jest
        .spyOn(entityPermissionService, 'hasPermissions')
        .mockResolvedValue(false);

      await expect(service.remove('bucket-1', 'user-1')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('should throw ForbiddenException if bucket is protected', async () => {
      const protectedBucket = { ...mockBucket, isProtected: true };
      jest
        .spyOn(bucketsRepository, 'findOne')
        .mockResolvedValue(protectedBucket as Bucket);

      await expect(service.remove('bucket-1', 'user-1')).rejects.toThrow(
        ForbiddenException,
      );
      expect(bucketsRepository.remove).not.toHaveBeenCalled();
    });
  });

  describe('getNotificationsCount', () => {
    it('should return notification count for bucket', async () => {
      const mockQueryBuilder = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getCount: jest.fn().mockResolvedValue(5),
      };

      jest
        .spyOn(bucketsRepository, 'createQueryBuilder')
        .mockReturnValue(mockQueryBuilder as any);

      const result = await service.getNotificationsCount('bucket-1', 'user-1');

      expect(bucketsRepository.createQueryBuilder).toHaveBeenCalledWith(
        'bucket',
      );
      expect(mockQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
        'bucket.messages',
        'message',
      );
      expect(mockQueryBuilder.where).toHaveBeenCalledWith(
        'bucket.id = :bucketId',
        { bucketId: 'bucket-1' },
      );
      expect(mockQueryBuilder.getCount).toHaveBeenCalled();
      expect(result).toBe(5);
    });

    it('should handle bucket not found', async () => {
      jest
        .spyOn(service, 'findOne')
        .mockRejectedValue(new NotFoundException('Bucket not found'));

      await expect(
        service.getNotificationsCount('nonexistent', 'user-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should handle forbidden access', async () => {
      jest
        .spyOn(service, 'findOne')
        .mockRejectedValue(
          new ForbiddenException('You do not have access to this bucket'),
        );

      await expect(
        service.getNotificationsCount('bucket-1', 'user-2'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('setBucketSnoozeMinutes', () => {
    it('should set bucket snooze for specified minutes from now', async () => {
      const mockUserBucket = {
        id: 'ub-1',
        bucketId: 'bucket-1',
        userId: 'user-1',
        snoozeUntil: null,
      } as any;

      jest
        .spyOn(service, 'findOrCreateUserBucket')
        .mockResolvedValue(mockUserBucket);
      jest
        .spyOn(userBucketRepository, 'save')
        .mockResolvedValue(mockUserBucket);

      const result = await service.setBucketSnoozeMinutes(
        'bucket-1',
        'user-1',
        60,
      );

      expect(service.findOrCreateUserBucket).toHaveBeenCalledWith(
        'bucket-1',
        'user-1',
      );
      expect(userBucketRepository.save).toHaveBeenCalledWith(mockUserBucket);
      expect(result).toBe(mockUserBucket);

      // Check that snoozeUntil was set to approximately 60 minutes from now
      const expectedTime = new Date();
      expectedTime.setMinutes(expectedTime.getMinutes() + 60);
      const timeDiff = Math.abs(
        mockUserBucket.snoozeUntil.getTime() - expectedTime.getTime(),
      );
      expect(timeDiff).toBeLessThan(5000); // Within 5 seconds tolerance
    });
  });

  describe('calculateBucketPermissions', () => {
    const mockOwner = {
      id: 'owner-id',
      email: 'owner@test.com',
      role: UserRole.USER,
    };

    const mockAdmin = {
      id: 'admin-id',
      email: 'admin@test.com',
      role: UserRole.ADMIN,
    };

    const mockRegularUser = {
      id: 'user-id',
      email: 'user@test.com',
      role: UserRole.USER,
    };

    const mockBucketForPermissions: Partial<Bucket> = {
      id: 'bucket-1',
      name: 'Test Bucket',
      user: mockOwner as any,
      isAdmin: false,
      isPublic: false,
    };

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('should grant all permissions to bucket owner', async () => {
      jest.spyOn(userRepository, 'findOne').mockResolvedValue(mockOwner as any);
      jest
        .spyOn(entityPermissionService, 'getResourcePermissions')
        .mockResolvedValue([]);

      const permissions = await service.calculateBucketPermissions(
        mockBucketForPermissions as Bucket,
        'owner-id',
      );

      expect(permissions).toEqual({
        canWrite: true,
        canDelete: true,
        canAdmin: true,
        canRead: true,
        isOwner: true,
        isSharedWithMe: false,
        sharedCount: 0,
      });
    });

    it('should grant all permissions to admin for admin bucket', async () => {
      const adminBucket = {
        ...mockBucketForPermissions,
        isAdmin: true,
      };

      jest.spyOn(userRepository, 'findOne').mockResolvedValue(mockAdmin as any);
      jest
        .spyOn(entityPermissionService, 'getResourcePermissions')
        .mockResolvedValue([]);

      const permissions = await service.calculateBucketPermissions(
        adminBucket as Bucket,
        'admin-id',
      );

      expect(permissions).toEqual({
        canWrite: true,
        canDelete: false,
        canAdmin: false,
        canRead: true,
        isOwner: false,
        isSharedWithMe: false,
        sharedCount: 0,
      });
    });

    it('should grant read permission for public bucket', async () => {
      const publicBucket = {
        ...mockBucketForPermissions,
        isPublic: true,
      };

      jest
        .spyOn(userRepository, 'findOne')
        .mockResolvedValue(mockRegularUser as any);
      jest
        .spyOn(entityPermissionService, 'getResourcePermissions')
        .mockResolvedValue([]);

      const permissions = await service.calculateBucketPermissions(
        publicBucket as Bucket,
        'user-id',
      );

      expect(permissions).toEqual({
        canWrite: false,
        canDelete: false,
        canAdmin: false,
        canRead: true,
        isOwner: false,
        isSharedWithMe: false,
        sharedCount: 0,
      });
    });

    it('should grant permissions based on explicit entity permissions', async () => {
      jest
        .spyOn(userRepository, 'findOne')
        .mockResolvedValue(mockRegularUser as any);
      jest
        .spyOn(entityPermissionService, 'getResourcePermissions')
        .mockResolvedValue([
          {
            id: 'perm-1',
            permissions: [Permission.WRITE, Permission.READ],
            user: mockRegularUser as any,
          } as any,
        ]);

      const permissions = await service.calculateBucketPermissions(
        mockBucketForPermissions as Bucket,
        'user-id',
      );

      expect(permissions).toEqual({
        canWrite: true,
        canDelete: false,
        canAdmin: false,
        canRead: true,
        isOwner: false,
        isSharedWithMe: true,
        sharedCount: 1,
      });
    });

    it('should grant all permissions with ADMIN permission', async () => {
      jest
        .spyOn(userRepository, 'findOne')
        .mockResolvedValue(mockRegularUser as any);
      jest
        .spyOn(entityPermissionService, 'getResourcePermissions')
        .mockResolvedValue([
          {
            id: 'perm-1',
            permissions: [Permission.ADMIN],
            user: mockRegularUser as any,
          } as any,
        ]);

      const permissions = await service.calculateBucketPermissions(
        mockBucketForPermissions as Bucket,
        'user-id',
      );

      expect(permissions).toEqual({
        canWrite: true,
        canDelete: true,
        canAdmin: true,
        canRead: true,
        isOwner: false,
        isSharedWithMe: true,
        sharedCount: 1,
      });
    });

    it('should deny all permissions for user without access', async () => {
      jest
        .spyOn(userRepository, 'findOne')
        .mockResolvedValue(mockRegularUser as any);
      jest
        .spyOn(entityPermissionService, 'getResourcePermissions')
        .mockResolvedValue([]);

      const permissions = await service.calculateBucketPermissions(
        mockBucketForPermissions as Bucket,
        'user-id',
      );

      expect(permissions).toEqual({
        canWrite: false,
        canDelete: false,
        canAdmin: false,
        canRead: false,
        isOwner: false,
        isSharedWithMe: false,
        sharedCount: 0,
      });
    });

    it('should calculate sharedCount correctly', async () => {
      jest.spyOn(userRepository, 'findOne').mockResolvedValue(mockOwner as any);
      jest
        .spyOn(entityPermissionService, 'getResourcePermissions')
        .mockResolvedValue([
          { id: 'perm-1', permissions: [Permission.READ] } as any,
          { id: 'perm-2', permissions: [Permission.WRITE] } as any,
          { id: 'perm-3', permissions: [Permission.ADMIN] } as any,
        ]);

      const permissions = await service.calculateBucketPermissions(
        mockBucketForPermissions as Bucket,
        'owner-id',
      );

      expect(permissions.sharedCount).toBe(3);
    });
  });
});
