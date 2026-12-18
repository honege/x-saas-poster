import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
import { prisma } from "../src/lib/prisma";

async function check() {
  const user = await prisma.user.findFirst();
  const acc = await prisma.xAccount.findFirst();
  const jobs = await prisma.postJob.count();
  const stocks = await prisma.normalPostStock.count();
  const logs = await prisma.postLog.count();

  console.log("=================================================");
  console.log("Prisma Connected to Local Isolated DB (port 5434):");
  console.log("User:", user?.email, `(Name: ${user?.name}, Tier: ${user?.subscriptionTier})`);
  console.log("XAccount:", acc?.handle, `(ID: ${acc?.id})`);
  console.log("Counts -> PostJobs:", jobs, "| Stocks:", stocks, "| Logs:", logs);
  console.log("=================================================");
}

check()
  .catch((e) => console.error("Prisma error:", e))
  .finally(() => prisma.$disconnect());
