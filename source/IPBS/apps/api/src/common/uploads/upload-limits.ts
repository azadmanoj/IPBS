/**
 * Server-side ceiling for any single upload. This is an abuse/DoS guard applied before the request body is buffered,
 * not a business rule: the effective limit is `platform.upload_max_mb` (configurable, never above this ceiling).
 * Kept dependency-free so the configuration catalog can reference it without import cycles.
 */
export const UPLOAD_HARD_CEILING_MB = 10;
export const UPLOAD_HARD_CEILING_BYTES = UPLOAD_HARD_CEILING_MB * 1024 * 1024;
