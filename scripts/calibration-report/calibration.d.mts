import type { CalibrationDatabase } from "@himawari-agent/calibration";
export * from "@himawari-agent/calibration";
export function findScopes(database: CalibrationDatabase): { ownerId: string; agentId: string }[];
