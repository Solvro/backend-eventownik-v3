import type { Response } from "express";

import { NotFoundException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";

import { PublicEventsController } from "./events-public.controller";
import { EventsService } from "./events.service";

const createResponse = () => ({ set: jest.fn(), redirect: jest.fn() });

describe("PublicEventsController", () => {
  const eventUuid = "123e4567-e89b-12d3-a456-426614174000";
  const eventsService = { getPhotoDownloadUrl: jest.fn() };
  let controller: PublicEventsController;

  beforeEach(async () => {
    jest.resetAllMocks();
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }])],
      controllers: [PublicEventsController],
      providers: [{ provide: EventsService, useValue: eventsService }],
    }).compile();
    controller = module.get(PublicEventsController);
  });

  describe("redirectToPhoto", () => {
    it("redirects to the signed url with a cache lifetime shorter than its expiry", async () => {
      eventsService.getPhotoDownloadUrl.mockResolvedValue(
        "https://s3.test/events/photo.jpg?signed=1",
      );
      const response = createResponse();

      await controller.redirectToPhoto(
        eventUuid,
        "photo.jpg",
        response as unknown as Response,
      );

      expect(eventsService.getPhotoDownloadUrl).toHaveBeenCalledWith(
        eventUuid,
        "photo.jpg",
      );
      expect(response.set).toHaveBeenCalledWith(
        "Cache-Control",
        "public, max-age=3000",
      );
      expect(response.redirect).toHaveBeenCalledWith(
        "https://s3.test/events/photo.jpg?signed=1",
      );
    });

    it("does not redirect when the photo is not found", async () => {
      eventsService.getPhotoDownloadUrl.mockRejectedValue(
        new NotFoundException(),
      );
      const response = createResponse();

      await expect(
        controller.redirectToPhoto(
          eventUuid,
          "gone.jpg",
          response as unknown as Response,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(response.redirect).not.toHaveBeenCalled();
    });
  });
});
