import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { RelayDevicesService } from './relay-devices.service';

/** Feature flag: with RelayDevicesEnabled off every /relay endpoint is a 404. */
@Injectable()
export class RelayFeatureGuard implements CanActivate {
  constructor(private readonly relay: RelayDevicesService) {}

  async canActivate(): Promise<boolean> {
    if (!(await this.relay.isEnabled())) {
      throw new NotFoundException();
    }
    return true;
  }
}
