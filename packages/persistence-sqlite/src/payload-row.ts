import type { PayloadRecord } from "@himawari-agent/application";

export function payloadOf(row: Readonly<Record<string, unknown>>): PayloadRecord | null {
  if (
    row["storage_kind"] !== "sqlite_blob" ||
    row["ciphertext"] === null ||
    row["lifecycle_state"] === "deletion_pending" ||
    row["lifecycle_state"] === "deleted_verified"
  )
    return null;
  return {
    ref: String(row["ref"]),
    dataClassification: row["classification"] as PayloadRecord["dataClassification"],
    contentType: String(row["content_type"] ?? "application/octet-stream"),
    ciphertext: new Uint8Array(row["ciphertext"] as Uint8Array),
    encryption: row["encryption_metadata_json"]
      ? (JSON.parse(String(row["encryption_metadata_json"])) as PayloadRecord["encryption"])
      : {
          algorithm: String(row["encryption_algorithm"] ?? "unknown"),
          keyRef: String(row["key_ref"] ?? "unknown"),
        },
    storage: { kind: "inline" },
    contentDigest: String(row["content_digest"]),
    createdAt: String(row["created_at"]),
  } as PayloadRecord;
}
