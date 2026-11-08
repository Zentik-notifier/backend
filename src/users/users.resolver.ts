import {
  BadRequestException,
  Injectable,
  Logger,
  UseGuards,
} from '@nestjs/common';
import { Args, Mutation, Query, Resolver, Subscription } from '@nestjs/graphql';
import { AuthService } from '../auth/auth.service';
import { ChangePasswordDto, UpdateProfileDto } from '../auth/dto';
import { AdminOnlyGuard } from '../auth/guards/admin-only.guard';
import { JwtOrAccessTokenGuard } from '../auth/guards/jwt-or-access-token.guard';
import { UserDevice } from '../entities/user-device.entity';
import { User } from '../entities/user.entity';
import {
  RegisterDeviceDto,
  UpdateDeviceTokenDto,
  UpdateUserDeviceDto,
  UpdateUserRoleInput,
  AdminCreateUserInput,
} from './dto';
import { UsersService } from './users.service';
import { UserSetting } from '../entities/user-setting.entity';
import { UpsertUserSettingInput } from './dto';
import { CurrentUser } from '../graphql/decorators/current-user.decorator';
import { DeviceToken } from '../graphql/decorators/device-token.decorator';
import { GraphQLSubscriptionService } from '../graphql/services/graphql-subscription.service';

@Resolver(() => User)
@UseGuards(JwtOrAccessTokenGuard)
@Injectable()
export class UsersResolver {
  private readonly logger = new Logger(UsersResolver.name);

  constructor(
    private usersService: UsersService,
    private authService: AuthService,
    private subscriptionService: GraphQLSubscriptionService,
  ) {}

  @Query(() => User)
  async me(@CurrentUser('id') userId: string): Promise<Omit<User, 'password'>> {
    return this.usersService.findOne(userId);
  }

  @Query(() => [User])
  @UseGuards(JwtOrAccessTokenGuard, AdminOnlyGuard)
  async users(): Promise<User[]> {
    return this.usersService.findAll();
  }

  @Query(() => User)
  @UseGuards(JwtOrAccessTokenGuard, AdminOnlyGuard)
  async user(@Args('id') id: string): Promise<Omit<User, 'password'>> {
    return this.usersService.findOne(id);
  }

  @Mutation(() => User)
  async updateProfile(
    @CurrentUser('id') userId: string,
    @Args('input') input: UpdateProfileDto,
  ): Promise<Omit<User, 'password'>> {
    const updatedUser = await this.authService.updateProfile(userId, input);

    // Publish the user profile updated event
    await this.subscriptionService.publishUserProfileUpdated(
      updatedUser,
      userId,
    );

    return updatedUser;
  }

  @Mutation(() => Boolean)
  async changePassword(
    @CurrentUser('id') userId: string,
    @Args('input') input: ChangePasswordDto,
  ): Promise<boolean> {
    await this.authService.changePassword(userId, {
      currentPassword: input.currentPassword,
      newPassword: input.newPassword,
    });

    // Publish password changed event
    await this.subscriptionService.publishUserPasswordChanged(userId);

    return true;
  }

  @Mutation(() => Boolean)
  async setPassword(
    @CurrentUser('id') userId: string,
    @Args('input') input: ChangePasswordDto,
  ): Promise<boolean> {
    await this.authService.setPassword(userId, {
      newPassword: input.newPassword,
    });

    // Publish password changed event
    await this.subscriptionService.publishUserPasswordChanged(userId);

    return true;
  }

  @Query(() => [UserDevice])
  async userDevices(@CurrentUser('id') userId: string): Promise<UserDevice[]> {
    return this.usersService.getUserDevices(userId);
  }

  @Query(() => UserDevice, { nullable: true })
  async userDevice(
    @CurrentUser('id') userId: string,
    @DeviceToken() deviceToken: string,
  ): Promise<UserDevice | null> {
    return this.usersService.findDeviceByUserToken(userId, deviceToken);
  }

  @Query(() => [UserSetting])
  async userSettings(
    @CurrentUser('id') userId: string,
    @Args('deviceId', { nullable: true }) deviceId?: string,
  ): Promise<UserSetting[]> {
    return this.usersService.getUserSettings(userId, deviceId);
  }

  @Mutation(() => UserSetting)
  async upsertUserSetting(
    @CurrentUser('id') userId: string,
    @Args('input') input: UpsertUserSettingInput,
  ): Promise<UserSetting> {
    return this.usersService.upsertUserSetting(
      userId,
      input.configType,
      { valueText: input.valueText, valueBool: input.valueBool },
      input.deviceId,
    );
  }

  @Mutation(() => UserDevice)
  async registerDevice(
    @CurrentUser('id') userId: string,
    @Args('input') input: RegisterDeviceDto,
  ): Promise<UserDevice> {
    return this.usersService.registerDevice(userId, input);
  }

  @Mutation(() => Boolean)
  async removeDevice(
    @CurrentUser('id') userId: string,
    @Args('deviceId') deviceId: string,
  ): Promise<boolean> {
    await this.usersService.removeDevice(userId, deviceId);
    return true;
  }

  @Mutation(() => Boolean)
  async removeDeviceByToken(
    @CurrentUser('id') userId: string,
    @Args('deviceToken') deviceToken: string,
  ): Promise<boolean> {
    await this.usersService.removeDeviceByToken(userId, deviceToken);
    return true;
  }

  @Mutation(() => UserDevice)
  async updateDeviceToken(
    @CurrentUser('id') userId: string,
    @Args('input') input: UpdateDeviceTokenDto,
  ): Promise<UserDevice> {
    return this.usersService.updateDeviceToken(userId, input);
  }

  @Mutation(() => Boolean)
  async deleteAccount(@CurrentUser('id') userId: string): Promise<boolean> {
    await this.usersService.deleteAccount(userId);
    return true;
  }

  @Mutation(() => User)
  @UseGuards(JwtOrAccessTokenGuard, AdminOnlyGuard)
  async updateUserRole(
    @Args('input') input: UpdateUserRoleInput,
  ): Promise<User> {
    return this.usersService.updateUserRole(input.userId, input.role);
  }

  @Mutation(() => UserDevice)
  async updateUserDevice(
    @CurrentUser('id') userId: string,
    @Args('input') input: UpdateUserDeviceDto,
  ): Promise<UserDevice> {
    return this.usersService.updateUserDevice(userId, input);
  }

  @Mutation(() => User)
  @UseGuards(JwtOrAccessTokenGuard, AdminOnlyGuard)
  async adminCreateUser(
    @Args('input') input: AdminCreateUserInput,
  ): Promise<User> {
    // Reuse authService.register for validation and creation
    // Skip email confirmation by default (true), but allow admin to override
    const skipEmailConfirmation = input.skipEmailConfirmation ?? true;
    const res = await this.authService.register(
      {
        email: input.email,
        username: input.username,
        password: input.password,
      },
      {},
      { skipEmailConfirmation },
    );
    if (!res?.user) {
      throw new BadRequestException('Failed to create user');
    }
    return res.user as any;
  }

  @Mutation(() => Boolean)
  @UseGuards(JwtOrAccessTokenGuard, AdminOnlyGuard)
  async adminDeleteUser(@Args('userId') userId: string): Promise<boolean> {
    await this.usersService.deleteAccount(userId);
    return true;
  }

  @Subscription(() => User, {
    filter: (payload, variables, context) => {
      // Only send to the user whose profile was updated
      return payload.userId === context.req.user.id;
    },
  })
  userProfileUpdated() {
    return this.subscriptionService.userProfileUpdated();
  }

  @Subscription(() => Boolean, {
    filter: (payload, variables, context) => {
      // Only send to the user whose password was changed
      return payload.userId === context.req.user.id;
    },
  })
  userPasswordChanged() {
    return this.subscriptionService.userPasswordChanged();
  }

  @Query(() => [String], { nullable: true })
  @UseGuards(AdminOnlyGuard)
  async myAdminSubscription(
    @CurrentUser('id') userId: string,
  ): Promise<string[] | null> {
    return this.usersService.getMyAdminSubscription(userId);
  }

  @Mutation(() => [String])
  @UseGuards(AdminOnlyGuard)
  async upsertMyAdminSubscription(
    @CurrentUser('id') userId: string,
    @Args({ name: 'eventTypes', type: () => [String] }) eventTypes: string[],
  ): Promise<string[]> {
    return this.usersService.upsertMyAdminSubscription(
      userId,
      eventTypes as any,
    );
  }
}
