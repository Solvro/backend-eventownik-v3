import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { FormSubmitionDto } from "./form-submition.dto";

describe("FormSubmitionDto", () => {
  const validPayload = {
    attributes: [],
    "cf-turnstile-response": "token",
  };

  it("accepts a payload with a turnstile token", async () => {
    const errors = await validate(
      plainToInstance(FormSubmitionDto, validPayload),
    );

    expect(errors).toHaveLength(0);
  });

  it("rejects a payload without a turnstile token", async () => {
    const errors = await validate(
      plainToInstance(FormSubmitionDto, { attributes: [] }),
    );

    expect(errors.map((error) => error.property)).toContain(
      "cf-turnstile-response",
    );
  });

  it("accepts a payload with consent fields and a turnstile token", async () => {
    const errors = await validate(
      plainToInstance(FormSubmitionDto, {
        ...validPayload,
        gdprConsent: true,
        termsAccepted: true,
      }),
    );

    expect(errors).toHaveLength(0);
  });

  it("rejects a non-boolean gdprConsent", async () => {
    const errors = await validate(
      plainToInstance(FormSubmitionDto, {
        ...validPayload,
        gdprConsent: "yes",
      }),
    );

    expect(errors.map((error) => error.property)).toContain("gdprConsent");
  });

  it("accepts a non-UUID editToken", async () => {
    const errors = await validate(
      plainToInstance(FormSubmitionDto, {
        ...validPayload,
        editToken: "a".repeat(64),
      }),
    );

    expect(errors).toHaveLength(0);
  });

  it("treats an empty editToken string as omitted", async () => {
    const instance = plainToInstance(FormSubmitionDto, {
      ...validPayload,
      editToken: "",
    });
    const errors = await validate(instance);

    expect(errors).toHaveLength(0);
    expect(instance.editToken).toBeUndefined();
  });
});
