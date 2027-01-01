export const PRODUCTION_HTTP_COMPOSITION_ERROR_CODES = Object.freeze({
  CONFIGURATION_INCOMPLETE: "PRODUCTION_HTTP_CONFIGURATION_INCOMPLETE",
  AUTHORITY_INVALID: "PRODUCTION_HTTP_AUTHORITY_INVALID",
  SECRET_REFERENCE_INVALID: "PRODUCTION_HTTP_SECRET_REFERENCE_INVALID",
  SECRET_MATERIAL_INVALID: "PRODUCTION_HTTP_SECRET_MATERIAL_INVALID",
  SESSION_INVALID: "PRODUCTION_HTTP_SESSION_INVALID",
} as const);

export type ProductionHttpCompositionErrorCode =
  (typeof PRODUCTION_HTTP_COMPOSITION_ERROR_CODES)[keyof typeof PRODUCTION_HTTP_COMPOSITION_ERROR_CODES];

export class ProductionHttpCompositionError extends Error {
  readonly code: ProductionHttpCompositionErrorCode;

  constructor(code: ProductionHttpCompositionErrorCode) {
    super(code);
    this.name = "ProductionHttpCompositionError";
    this.code = code;
  }
}

export function compositionError(code: ProductionHttpCompositionErrorCode): never {
  throw new ProductionHttpCompositionError(code);
}
