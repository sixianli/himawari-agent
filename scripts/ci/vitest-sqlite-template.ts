import { migratedDatabaseTemplate } from "../../packages/persistence-sqlite/test/support/migrated-database.ts";

export default async function setup(): Promise<void> {
  await migratedDatabaseTemplate();
}
