import { setTimeout as sleep } from "node:timers/promises";
import type { Prisma } from "src/generated/prisma/client";
import type { PrismaService } from "src/prisma/prisma.service";

/** Resolves once another database session waits on a lock held by `tx` */
export async function waitForQueryBlockedBy(
  prisma: PrismaService,
  tx: Prisma.TransactionClient,
): Promise<void> {
  const [{ pid }] = await tx.$queryRaw<
    { pid: number }[]
  >`SELECT pg_backend_pid() AS pid`;

  for (let attempt = 0; attempt < 200; attempt++) {
    const [{ blocked }] = await prisma.$queryRaw<{ blocked: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
      ) AS blocked`;
    if (blocked) {
      return;
    }
    await sleep(10);
  }
  throw new Error("No query is waiting for the transaction");
}
