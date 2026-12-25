import path from "node:path";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function databaseFilePath(): string {
  const configured = process.env.DATABASE_URL;
  if (!configured) return path.resolve(process.cwd(), "storage", "cineforge.db");
  if (!configured.startsWith("file:")) throw new Error("DATABASE_URL must reference a local SQLite file.");
  // Relative Prisma SQLite URLs are relative to prisma/schema.prisma.
  if (configured.startsWith("file://")) return fileURLToPath(configured);
  const location = configured.slice(5);
  if (!location || location.includes("?") || location === ":memory:") {
    throw new Error("Use a persistent SQLite file path without query parameters for DATABASE_URL.");
  }
  return path.resolve(process.cwd(), "prisma", location);
}

export function databaseUrl(): string {
  const file = databaseFilePath();
  mkdirSync(path.dirname(file), { recursive: true });
  return `file:${file.replaceAll("\\", "/")}`;
}
