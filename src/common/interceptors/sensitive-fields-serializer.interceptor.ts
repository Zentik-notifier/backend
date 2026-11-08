import {
  CallHandler,
  ClassSerializerInterceptor,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Observable } from 'rxjs';

/**
 * Applies class-transformer serialization (@Exclude on User secrets) to REST
 * responses only. GraphQL output is shaped by the schema (@Field), so it is
 * passed through untouched.
 */
@Injectable()
export class SensitiveFieldsSerializerInterceptor extends ClassSerializerInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    return super.intercept(context, next);
  }
}
