import type { TestingModule } from "@nestjs/testing";
import { Test } from "@nestjs/testing";

import { ParticipantsService } from "./participants.service";
import { PublicParticipantsController } from "./public-participants.controller";

describe("PublicParticipantsController", () => {
  let controller: PublicParticipantsController;

  const mockParticipantsService = {
    findOnePublic: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PublicParticipantsController],
      providers: [
        {
          provide: ParticipantsService,
          useValue: mockParticipantsService,
        },
      ],
    }).compile();

    controller = module.get<PublicParticipantsController>(
      PublicParticipantsController,
    );
    jest.clearAllMocks();
  });

  it("should be defined", () => {
    expect(controller).toBeDefined();
  });

  describe("findOne", () => {
    it("should return the public participant with listed attributes", async () => {
      const eventSlug = "event-123";
      const editToken = "a".repeat(64);
      const attributes = ["attr-1", "attr-2"];

      const expectedResult = { uuid: "part-123" };
      mockParticipantsService.findOnePublic.mockResolvedValue(expectedResult);

      const result = await controller.findOne(eventSlug, editToken, attributes);

      expect(result).toBe(expectedResult);
      expect(mockParticipantsService.findOnePublic).toHaveBeenCalledWith(
        eventSlug,
        editToken,
        attributes,
      );
    });

    it("should pass empty array if no attributes query parameter is provided", async () => {
      const eventSlug = "event-123";
      const editToken = "a".repeat(64);

      mockParticipantsService.findOnePublic.mockResolvedValue({});

      await controller.findOne(eventSlug, editToken);

      expect(mockParticipantsService.findOnePublic).toHaveBeenCalledWith(
        eventSlug,
        editToken,
        [],
      );
    });
  });
});
