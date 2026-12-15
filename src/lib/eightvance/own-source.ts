/**
 * Allowed own-source values. 8vance source identifiers are usually slugs
 * (`instituut_voor_twijfelachtig_advies`), but /company/{id}/sources/ can return
 * display names with spaces/capitals; those must be storable too (ALS-227).
 */
export const OWN_SOURCE_RE = /^[\p{L}\p{N}_][\p{L}\p{N}_ .\-]{0,199}$/u;
