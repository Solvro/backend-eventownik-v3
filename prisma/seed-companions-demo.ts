/**
 * Demo data for the companions feature, a ball with a participants limit and tables (blocks):
 * 1. A participant registers together with their companions (no table yet).
 * 2. They pay on site, and the organizer ticks "Opłacone" in the participants table.
 * 3. That sends the participant (never the companions) an email with a link to "Wybór stołu".
 * 4. On that form the participant picks a table for themselves and each of their companions.
 *
 * Re-runnable: the demo event is recreated on every run, other data is left untouched.
 * Run with `npm run seed:demo-companions` (needs the admin from `npm run seed:dev`).
 */
import { PrismaPg } from "@prisma/adapter-pg";
import "dotenv/config";

import {
  AttributeType,
  EmailTrigger,
  EventLinkType,
  PermissionType,
  PrismaClient,
} from "../src/generated/prisma/client";

const DEMO_SLUG = "bal-solvro";
const ORGANIZER_EMAIL = "admin@example.com";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

function tag(dataId: string, label: string) {
  // Same markup as the dashboard editor saves, which reads the tag text from data-label
  return `<span data-type="mention" data-id="${dataId}" data-label="${label}" data-mention-suggestion-char="/">${label}</span>`;
}

async function main() {
  const organizer = await prisma.admin.findUnique({
    where: { email: ORGANIZER_EMAIL },
  });
  if (organizer === null) {
    throw new Error(
      `Organizer ${ORGANIZER_EMAIL} not found, run npm run seed:dev first`,
    );
  }

  await prisma.event.deleteMany({ where: { slug: DEMO_SLUG } });

  const startDate = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);
  const event = await prisma.event.create({
    data: {
      name: "Bal Solvro 2027",
      description:
        "<p>Bal karnawałowy Koła Naukowego Solvro. Zarejestruj siebie i swoje osoby towarzyszące, opłać udział, a dostaniesz maila z linkiem do wyboru stołu dla całej grupy.</p>",
      startDate,
      endDate: new Date(startDate.getTime() + 1000 * 60 * 60 * 8),
      organizerUuid: organizer.uuid,
      organizerName: "KN Solvro",
      participantsLimit: 12,
      location: "Wrocław, Hala Stulecia",
      contactEmail: "bal@example.com",
      primaryColor: "#7c3aed",
      slug: DEMO_SLUG,
      isPublic: true,
      isVerified: true,
      adminPermissions: {
        create: {
          adminUuid: organizer.uuid,
          permission: PermissionType.MANAGE_ALL,
        },
      },
      links: {
        create: {
          type: EventLinkType.policy,
          url: "https://example.com/bal-solvro/regulamin",
          label: "Regulamin",
        },
      },
    },
  });

  const nameAttribute = await prisma.attribute.create({
    data: {
      eventUuid: event.uuid,
      name: "Imię i nazwisko",
      type: AttributeType.text,
      order: 1,
    },
  });
  const phoneAttribute = await prisma.attribute.create({
    data: {
      eventUuid: event.uuid,
      name: "Telefon",
      type: AttributeType.tel,
      order: 2,
      showInList: false,
    },
  });
  const dietAttribute = await prisma.attribute.create({
    data: {
      eventUuid: event.uuid,
      name: "Dieta",
      type: AttributeType.select,
      config: { options: ["Standardowa", "Wegetariańska", "Wegańska"] },
      order: 3,
    },
  });
  const tableAttribute = await prisma.attribute.create({
    data: {
      eventUuid: event.uuid,
      name: "Stół",
      type: AttributeType.block,
      order: 4,
    },
  });

  const paidAttribute = await prisma.attribute.create({
    data: {
      eventUuid: event.uuid,
      name: "Opłacone",
      type: AttributeType.checkbox,
      order: 5,
    },
  });

  const hall = await prisma.block.create({
    data: {
      name: "Sala balowa",
      attributeUuid: tableAttribute.uuid,
      isRootBlock: true,
    },
  });
  await prisma.block.createMany({
    data: [
      { name: "Stół 1", capacity: 4, order: 1 },
      { name: "Stół 2", capacity: 4, order: 2 },
      { name: "Stół 3 (VIP)", capacity: 2, order: 3 },
    ].map((table) => ({
      ...table,
      attributeUuid: tableAttribute.uuid,
      parentUuid: hall.uuid,
    })),
  });

  const form = await prisma.form.create({
    data: {
      name: "Rejestracja",
      eventUuid: event.uuid,
      isOpen: true,
      allowCompanions: true,
      maxCompanions: 3,
      formDefinitions: {
        create: [
          { attributeUuid: nameAttribute.uuid, isRequired: true, order: 1 },
          { attributeUuid: phoneAttribute.uuid, isRequired: false, order: 2 },
          { attributeUuid: dietAttribute.uuid, isRequired: true, order: 3 },
        ],
      },
    },
  });
  const tableForm = await prisma.form.create({
    data: {
      name: "Wybór stołu",
      description:
        "<p>Wybierz stół dla siebie i dla każdej ze swoich osób towarzyszących.</p>",
      eventUuid: event.uuid,
      isOpen: true,
      formDefinitions: {
        create: [
          { attributeUuid: tableAttribute.uuid, isRequired: true, order: 1 },
        ],
      },
    },
  });
  await prisma.event.update({
    where: { uuid: event.uuid },
    data: { registerFormUuid: form.uuid },
  });

  await prisma.emailTemplate.create({
    data: {
      eventUuid: event.uuid,
      name: "Potwierdzenie rejestracji",
      trigger: EmailTrigger.PARTICIPANT_REGISTERED,
      content: `<p>Cześć ${tag(`/participant_${nameAttribute.uuid}`, "Imię i nazwisko")}!</p><p>Twoja rejestracja na ${tag("/event_name", "Nazwa wydarzenia")} przebiegła pomyślnie. Opłać udział (swój i swoich osób towarzyszących) u organizatorów. Gdy oznaczymy wpłatę, dostaniesz maila z linkiem do wyboru stołu dla całej grupy.</p>`,
    },
  });
  await prisma.emailTemplate.create({
    data: {
      eventUuid: event.uuid,
      name: "Opłacone: wybierz stół",
      trigger: EmailTrigger.ATTRIBUTE_CHANGED,
      triggerConfig: { attributeUuid: paidAttribute.uuid, expectedValue: true },
      content: `<p>Cześć ${tag(`/participant_${nameAttribute.uuid}`, "Imię i nazwisko")}!</p><p>Dziękujemy, Twoja wpłata za ${tag("/event_name", "Nazwa wydarzenia")} została zaksięgowana. Wybierz teraz stół dla siebie i swoich osób towarzyszących: ${tag(`/form_${tableForm.uuid}`, "Wybór stołu")}</p>`,
    },
  });

  console.warn(
    `Demo event ready: ${process.env.FRONTEND_URL ?? "http://localhost:3001"}/${DEMO_SLUG}/register`,
  );
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
