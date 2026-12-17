export interface OwnerTimeZoneScope {
  readonly ownerId: string;
  readonly agentId: string;
}

export interface OwnerTimeZoneChange {
  readonly sequence: number;
  readonly timeZone: string;
  readonly effectiveFrom: string;
  readonly deviceId: string | null;
  readonly recordedAt: string;
}

export interface DeviceTimeZoneReport extends OwnerTimeZoneScope {
  readonly deviceId: string;
  readonly timeZone: string;
  readonly usedAt: string;
  readonly reportedAt: string;
}

export interface OwnerTimeZoneReportResult {
  readonly change: OwnerTimeZoneChange | null;
  readonly previous: OwnerTimeZoneChange | null;
}

export interface OwnerTimeZoneStorePort {
  changes(scope: OwnerTimeZoneScope): Promise<readonly OwnerTimeZoneChange[]>;
  seed(
    input: OwnerTimeZoneScope & { readonly timeZone: string; readonly recordedAt: string },
  ): Promise<OwnerTimeZoneChange | null>;
  report(input: DeviceTimeZoneReport): Promise<OwnerTimeZoneReportResult>;
}

export interface OwnerTimeZoneReader {
  current(): string;
  at(instant: string | number): string;
  known(): boolean;
}
