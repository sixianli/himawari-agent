import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  APPROVAL_ALLOWANCE_DAYS_MAXIMUM,
  APPROVAL_ALLOWANCE_DAYS_MINIMUM,
  CLIENT_CAPABILITY_TABLE,
  CLIENT_GATEWAY_MESSAGE_TYPES,
  CLIENT_GATEWAYS,
  CLIENT_PAGE_TABLE,
  CLIENT_RESPONSE_ONLY_TYPES,
  type ClientCapabilityEntry,
  type ClientPageEntry,
  MEMORY_IMPORT_PASTE_TEXT_MAXIMUM,
  MEMORY_IMPORT_PREVIEW_FILE_NAME_MAXIMUM,
  MEMORY_IMPORT_PREVIEW_FILES_MAXIMUM,
  MEMORY_TRASH_RETENTION_DAYS,
} from "../../packages/gateway-contracts/src/index.ts";
import {
  DEVICE_REFERENCE_PLACEHOLDER,
  SERVER_FILLED_PAYLOAD_KEYS,
} from "../../packages/platform-node/src/device-gateway.ts";
import { PLAIN_TEXT_MAXIMUM_CHARACTERS } from "../../packages/platform-node/src/text-admission.ts";
import { settleGenerated } from "../../packages/testing/src/generated-files.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SWIFT_FILE = "clients/apple/Sources/HimawariManage/Generated/ClientCapabilities.swift";
const WRITE = process.env["HIMAWARI_WRITE_CLIENT_PARITY"] === "1";

function swiftString(value: string): string {
  return JSON.stringify(value);
}

function camel(value: string): string {
  return value
    .split(/[^A-Za-z0-9]+/u)
    .filter((part) => part.length > 0)
    .map((part, index) => (index === 0 ? part : `${part.charAt(0).toUpperCase()}${part.slice(1)}`))
    .join("");
}

const GATEWAY_CASES: Readonly<Record<ClientCapabilityEntry["gateway"], string>> = {
  v1: "v1",
  v2: "v2",
  "thread-v3": "threadV3",
};
const TIER_CASES: Readonly<Record<ClientCapabilityEntry["tier"], string>> = {
  read: "read",
  routine: "routine",
  tighten: "tighten",
  change: "change",
  not_on_phone: "notOnPhone",
};

function capabilityLine(entry: ClientCapabilityEntry): string {
  const tighten = entry.tightenPayload
    ? `[${Object.entries(entry.tightenPayload)
        .map(([key, value]) => `${swiftString(key)}: ${value}`)
        .join(", ")}]`
    : "nil";
  const open = `[${(entry.tightenOpenKeys ?? []).map(swiftString).join(", ")}]`;
  const every = entry.tightenEveryItem
    ? `ClientItemTighten(key: ${swiftString(entry.tightenEveryItem.key)}, equals: [${Object.entries(
        entry.tightenEveryItem.equals,
      )
        .map(([key, value]) => `${swiftString(key)}: ${swiftString(value)}`)
        .join(
          ", ",
        )}], nulls: [${entry.tightenEveryItem.nulls.map(swiftString).join(", ")}], openKeys: [${entry.tightenEveryItem.openKeys.map(swiftString).join(", ")}])`
    : "nil";
  return `        ClientCapability(gateway: .${GATEWAY_CASES[entry.gateway]}, type: ${swiftString(entry.type)}, kind: .${entry.kind}, tier: .${TIER_CASES[entry.tier]}, tightenPayload: ${tighten}, tightenOpenKeys: ${open}, tightenEveryItem: ${every}),`;
}

function nativePages(pages: readonly ClientPageEntry[]): string[] {
  return [
    ...new Set(pages.flatMap((page) => ("nativePage" in page ? [page.nativePage] : []))),
  ].sort();
}

function renderSwift(
  capabilities: readonly ClientCapabilityEntry[],
  pages: readonly ClientPageEntry[],
): string {
  return `import Foundation

public enum ClientGateway: String, Sendable, CaseIterable {
    case v1 = "v1"
    case v2 = "v2"
    case threadV3 = "thread-v3"
}

public enum ClientRequestKind: String, Sendable {
    case query
    case command
}

public enum ClientCapabilityTier: String, Sendable {
    case read
    case routine
    case tighten
    case change
    case notOnPhone = "not_on_phone"
}

public struct ClientItemTighten: Sendable, Hashable {
    public let key: String
    public let equals: [String: String]
    public let nulls: [String]
    public let openKeys: [String]

    func accepts(_ payload: JSONValue) -> Bool {
        guard case .object(let fields) = payload, fields.count == 1, case .array(let items)? = fields[key], !items.isEmpty else {
            return false
        }
        let expectedKeys = Set(equals.keys).union(nulls).union(openKeys)
        return items.allSatisfy { item in
            guard case .object(let entry) = item, Set(entry.keys) == expectedKeys else { return false }
            return equals.allSatisfy { entry[$0.key] == JSONValue.string($0.value) }
                && nulls.allSatisfy { entry[$0] == JSONValue.null }
        }
    }
}

public struct ClientCapability: Sendable, Hashable {
    public let gateway: ClientGateway
    public let type: String
    public let kind: ClientRequestKind
    public let tier: ClientCapabilityTier
    public let tightenPayload: [String: Bool]?
    public let tightenOpenKeys: [String]
    public let tightenEveryItem: ClientItemTighten?

    public func requiredTier(payload: JSONValue) -> ClientCapabilityTier {
        if let tightenEveryItem, tightenEveryItem.accepts(payload) { return .tighten }
        guard
            let tightenPayload,
            Set(tightenOpenKeys).isSubset(of: payload.keys),
            let flags = payload.flags(ignoring: tightenOpenKeys)
        else { return tier }
        return flags == tightenPayload ? .tighten : tier
    }
}

public enum NativePage: String, Sendable, CaseIterable {
${nativePages(pages)
  .map((page) => `    case ${camel(page)} = ${swiftString(page)}`)
  .join("\n")}
}

public enum ClientCapabilities {
    public static let all: [ClientCapability] = [
${capabilities.map(capabilityLine).join("\n")}
    ]

    public static let referencePlaceholder = ${swiftString(DEVICE_REFERENCE_PLACEHOLDER)}
    public static let serverFilledReferences = [${SERVER_FILLED_PAYLOAD_KEYS.map(swiftString).join(", ")}]
    public static let allowanceDays: ClosedRange<Int> = ${APPROVAL_ALLOWANCE_DAYS_MINIMUM}...${APPROVAL_ALLOWANCE_DAYS_MAXIMUM}
    public static let memoryTrashDays = ${MEMORY_TRASH_RETENTION_DAYS}
    public static let memoryImportFilesMaximum = ${MEMORY_IMPORT_PREVIEW_FILES_MAXIMUM}
    public static let memoryImportPasteMaximum = ${MEMORY_IMPORT_PASTE_TEXT_MAXIMUM}
    public static let memoryImportFileNameMaximum = ${MEMORY_IMPORT_PREVIEW_FILE_NAME_MAXIMUM}
    public static let textUploadMaximumCharacters = ${PLAIN_TEXT_MAXIMUM_CHARACTERS}

    public static func find(_ gateway: ClientGateway, _ type: String) -> ClientCapability? {
        all.first { $0.gateway == gateway && $0.type == type }
    }
}
`;
}

describe("[第11批] check:client-parity 客户端能力表和合约、Swift 生成文件一致", () => {
  it("能力表只登记合约里的查询和命令，对话那份和旧的那份重名只算一次", () => {
    const contract = new Set(
      CLIENT_GATEWAYS.flatMap((gateway) =>
        CLIENT_GATEWAY_MESSAGE_TYPES[gateway].filter(
          (type) => !CLIENT_RESPONSE_ONLY_TYPES[gateway].includes(type),
        ),
      ),
    );
    const table = new Set(CLIENT_CAPABILITY_TABLE.map((entry) => entry.type));
    expect([...table].filter((type) => !contract.has(type))).toEqual([]);
    expect([...contract].filter((type) => !table.has(type))).toEqual([]);
  });

  it("Swift 的消息清单和原生页清单由能力表生成，没有手改", () => {
    const expected = renderSwift(CLIENT_CAPABILITY_TABLE, CLIENT_PAGE_TABLE);
    expect(
      settleGenerated([[SWIFT_FILE, expected]], { root, write: WRITE }),
      "用 npm run generate:client-capabilities 重新生成",
    ).toEqual([]);
  });

  it("生成的 Swift 跟着能力表变：表里加一种类型而文件没重生成就对不上", () => {
    const extra: ClientCapabilityEntry = {
      gateway: "v2",
      type: "memory.example.added",
      kind: "query",
      tier: "read",
    };
    expect(renderSwift([...CLIENT_CAPABILITY_TABLE, extra], CLIENT_PAGE_TABLE)).not.toBe(
      readFileSync(path.join(root, SWIFT_FILE), "utf8"),
    );
  });
});
