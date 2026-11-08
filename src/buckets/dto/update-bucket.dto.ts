import { Field, InputType } from '@nestjs/graphql';
import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, Matches } from 'class-validator';

@InputType()
export class UpdateBucketDto {
  @Field({ nullable: true })
  @ApiProperty({ required: false, description: 'The name of the bucket' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @Field(() => String, { nullable: true })
  @ApiProperty({ required: false, description: 'Icon for the bucket' })
  @IsOptional()
  @IsString()
  icon?: string | null;

  @Field({ nullable: true })
  @ApiProperty({ required: false, description: 'Description of the bucket' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  description?: string;

  @Field({ nullable: true })
  @ApiProperty({
    required: false,
    description: 'Hex color code for the bucket (e.g., #FF5733)',
    pattern: '^#[0-9A-Fa-f]{6}$',
    example: '#0a7ea4',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Matches(/^#[0-9A-Fa-f]{6}$/, {
    message: 'Color must be a valid hex color code (e.g., #FF5733)',
  })
  color?: string;

  @Field({ nullable: true })
  @ApiProperty({
    required: false,
    description: 'Whether the bucket is protected from deletion',
    default: false,
  })
  @IsOptional()
  isProtected?: boolean;

  @Field({ nullable: true })
  @ApiProperty({
    required: false,
    description: 'Whether the bucket is publicly accessible',
    default: false,
  })
  @IsOptional()
  isPublic?: boolean;

  @Field({ nullable: true })
  @ApiProperty({
    required: false,
    description: 'Whether to generate bucket icon with initials',
    default: true,
  })
  @IsOptional()
  generateIconWithInitials?: boolean;

  @Field({ nullable: true })
  @ApiProperty({
    required: false,
    description: 'Preset ID to assign to the bucket',
  })
  @IsOptional()
  @IsString()
  preset?: string;

  @Field(() => String, { nullable: true })
  @ApiProperty({
    required: false,
    description:
      'External notify system ID to link (e.g. NTFY server). Requires permission on the system.',
  })
  @IsOptional()
  @IsString()
  externalNotifySystemId?: string | null;

  @Field(() => String, { nullable: true })
  @ApiProperty({
    required: false,
    description:
      'Topic/channel on the linked external system (e.g. NTFY topic). Used with externalNotifySystemId.',
  })
  @IsOptional()
  @IsString()
  externalSystemChannel?: string | null;

  @Field(() => String, { nullable: true })
  @ApiProperty({
    required: false,
    description:
      'Gotify application token for this bucket (systemId+channel). Used when linking to Gotify.',
  })
  @IsOptional()
  @IsString()
  externalSystemAuthToken?: string | null;
}
