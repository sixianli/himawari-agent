import {
  OwnerTimeZoneBook,
  type OwnerTimeZoneReader,
  type OwnerTimeZoneScope,
} from "@himawari-agent/application";

export function unreportedTimeZone(scope: OwnerTimeZoneScope): Promise<OwnerTimeZoneReader> {
  return OwnerTimeZoneBook.open({
    store: {
      changes: async () => [],
      report: async () => ({ change: null, previous: null }),
    },
    scope,
  });
}
