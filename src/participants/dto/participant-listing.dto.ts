import { IsOptional, IsString, MaxLength } from "class-validator";
import { PageOptionsDto } from "src/common/dto/page-options.dto";

import { ApiPropertyOptional } from "@nestjs/swagger";

export class ParticipantListingDto extends PageOptionsDto {
  @ApiPropertyOptional({
    description:
      "Comma separated attribute UUIDs to force include in the response",
    example: "uuid-1,uuid-2",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  readonly bonusAttributes?: string;

  @ApiPropertyOptional({
    description:
      "Case-insensitive email fragment. Also matches text attribute values (case-sensitive) and exact number values",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  readonly search?: string;

  // Since nestjs handles object query params slightly differently,
  // we can expect it to be parsed if it's encoded or we treat it as an object
  @ApiPropertyOptional({
    description:
      "JSON string or object of filters for attributes. Format: { 'attributeUuid': value | value[] }. Values within one attribute are OR-ed, attributes are AND-ed. null or \"\" matches participants with an empty or missing value",
    example:
      '{"550e8400-e29b-41d4-a716-446655440000": ["Some Value", null], "6ba7b810-9dad-11d1-80b4-00c04fd430c8": false}',
  })
  @IsOptional()
  readonly filters?: unknown;
}
