import { plainToInstance } from "class-transformer";
import type { ClassConstructor } from "class-transformer";
import { FormSubmitionDto } from "src/forms/dto/form-submition.dto";
import { ParticipantCreateDto } from "src/participants/dto/participant-create.dto";
import { ParticipantUpdateDto } from "src/participants/dto/participant-update.dto";

describe("NormalizedEmail", () => {
  // Typed explicitly: the inferred union makes plainToInstance compile or not
  // depending on the order in which TypeScript loads the files.
  it.each<[string, ClassConstructor<{ email?: string }>]>([
    ["participant create", ParticipantCreateDto],
    ["participant update", ParticipantUpdateDto],
    ["form submission", FormSubmitionDto],
  ])("normalizes the email of a %s", (_name, dto) => {
    const instance = plainToInstance(dto, { email: "  Foo.Bar@X.COM " });

    expect(instance.email).toBe("foo.bar@x.com");
  });

  it("keeps an empty form submission email undefined", () => {
    const instance = plainToInstance(FormSubmitionDto, { email: "" });

    expect(instance.email).toBeUndefined();
  });
});
