import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { ParticipantLogoutRequestDto } from "./dto/participant-logout-request.dto";

describe("ParticipantsAuth logout (unit)", () => {
  describe("ParticipantLogoutRequestDto", () => {
    it("accepts a non-empty string refresh_token", async () => {
      const dto = plainToInstance(ParticipantLogoutRequestDto, {
        refresh_token: "a3f1b2c4",
      });

      const errors = await validate(dto);

      expect(errors).toHaveLength(0);
    });

    it.each([undefined, "", 123, null])(
      "rejects invalid refresh_token value: %p",
      async (value) => {
        const dto = plainToInstance(ParticipantLogoutRequestDto, {
          refresh_token: value,
        });

        const errors = await validate(dto);

        expect(errors.length).toBeGreaterThan(0);
      },
    );
  });
});
