import "dotenv/config";
import { closeSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import { databaseFilePath } from "../src/lib/config";

// Prisma's Windows schema engine may fail to initialize a missing absolute-path
// SQLite file. SQLite accepts a zero-byte file and initializes it on migration.
// Exclusive creation never truncates an existing database.
const file = databaseFilePath();
mkdirSync(path.dirname(file), { recursive: true });
try {
  closeSync(openSync(file, "wx"));
  console.log("Created local SQLite database file.");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  console.log("Using existing local SQLite database file.");
}
