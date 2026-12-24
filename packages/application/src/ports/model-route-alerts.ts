export interface ModelRouteScope {
  readonly ownerId: string;
  readonly agentId: string;
}

export interface ModelRouteOutage {
  readonly since: string;
  readonly lastAt: string;
  readonly httpStatus: number | null;
  readonly quotaExceeded: boolean;
}

export interface ModelRouteReading {
  readonly lastSuccessAt: string | null;
  readonly outage: ModelRouteOutage | null;
}

export interface ModelRouteAlert {
  readonly state: "down" | "up";
  readonly since: string;
  readonly httpStatus: number | null;
  readonly notifiedAt: string;
}

export interface ModelRouteAlertPort {
  read(scope: ModelRouteScope): Promise<ModelRouteReading>;
  alert(scope: ModelRouteScope): Promise<ModelRouteAlert | null>;
  recordAlert(input: ModelRouteScope & ModelRouteAlert): Promise<ModelRouteAlert>;
}
