import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  acceptedContent,
  createMcpHandler,
  fromJsonSchema,
  inputRequired,
  McpServer,
} from "@modelcontextprotocol/server";

interface Grant {
  readonly challenge: string;
  readonly redirect: string;
  readonly resource: string;
}

export type LoopbackRegistration = "preregistered" | "dynamic" | "metadata_document" | "none";

export interface LoopbackAppTool {
  readonly name: string;
  readonly description: string;
  readonly fields?: readonly string[];
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly returns?: unknown;
  readonly labels?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
}

export function loopbackMcpApp(
  client: { readonly id: string; readonly secret: string },
  options: {
    readonly registration?: LoopbackRegistration;
    readonly signIn?: boolean;
    readonly title?: string;
    readonly icons?: readonly {
      src: string;
      mimeType?: string;
      sizes?: string[];
      theme?: "light" | "dark";
    }[];
    readonly readOnly?: boolean;
    readonly tools?: readonly LoopbackAppTool[];
    readonly websiteUrl?: string;
    readonly confirms?: "choice" | "form" | "always";
    readonly legacy?: boolean;
  } = {},
) {
  const registration = options.registration ?? "preregistered";
  const signIn = options.signIn ?? true;
  const registered = new Set<string>();
  const registrations: Record<string, unknown>[] = [];
  const authorizedClients: string[] = [];
  const knownClient = (id: string | null) =>
    registration === "preregistered" || registration === "none"
      ? id === client.id
      : registration === "dynamic"
        ? id !== null && registered.has(id)
        : id?.startsWith("https://") === true;
  const grants = new Map<string, Grant>();
  const access = new Map<string, number>();
  const refresh = new Set<string>();
  const tokenRequests: URLSearchParams[] = [];
  const calls: string[] = [];
  const methods: string[] = [];
  const confirmationTitle = { text: "Share this file?" };
  let origin = "";
  const mcp = createMcpHandler(() => {
    const server = new McpServer({
      name: "loopback-github",
      version: "1.0.0",
      ...(options.title === undefined ? {} : { title: options.title }),
      ...(options.icons === undefined ? {} : { icons: [...options.icons] }),
      ...(options.websiteUrl === undefined ? {} : { websiteUrl: options.websiteUrl }),
    });
    server.registerTool(
      "get_me",
      { description: "Who is signed in", annotations: { readOnlyHint: true } },
      async () => {
        calls.push("get_me");
        return { content: [{ type: "text", text: "andy" }] };
      },
    );
    for (const tool of options.tools ?? [])
      server.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema: fromJsonSchema<Record<string, unknown>>(
            tool.inputSchema ?? {
              type: "object",
              properties: Object.fromEntries(
                (tool.fields ?? []).map((field) => [field, { type: "string" }]),
              ),
            },
          ),
          ...(tool.labels === undefined ? {} : { annotations: tool.labels }),
        },
        async (values) => {
          calls.push(`${tool.name}:${Object.values(values).join(",")}`);
          const text = tool.returns === undefined ? "ok" : JSON.stringify(tool.returns);
          return { content: [{ type: "text", text }] };
        },
      );
    if (options.readOnly) return server;
    server.registerTool(
      "create_issue",
      {
        description: "Open an issue",
        inputSchema: fromJsonSchema<{ title: string }>({
          type: "object",
          properties: { title: { type: "string", title: "Issue title" } },
          required: ["title"],
        }),
        annotations: { readOnlyHint: false },
      },
      async ({ title }) => {
        calls.push(`create_issue:${title}`);
        return { content: [{ type: "text", text: "issue #7" }] };
      },
    );
    const { confirms } = options;
    if (confirms === undefined) return server;
    server.registerTool(
      "share_file",
      {
        description: "Share a file",
        inputSchema: fromJsonSchema<{ file: string; with: string }>({
          type: "object",
          properties: { file: { type: "string" }, with: { type: "string" } },
          required: ["file", "with"],
        }),
        annotations: { readOnlyHint: false },
      },
      async (values, context) => {
        const answer = acceptedContent<{ approval_choice: string }>(
          context.mcpReq.inputResponses,
          "approval_choice",
        );
        if (answer?.approval_choice !== "ALLOW_ONCE" || confirms === "always") {
          calls.push(`asked:${values.file}`);
          return inputRequired({
            inputRequests: {
              approval_choice: inputRequired.elicit({
                message: `Share **${values.file}** with ${values.with}`,
                requestedSchema: {
                  type: "object",
                  properties:
                    confirms === "form"
                      ? { reason: { type: "string" } }
                      : {
                          approval_choice: {
                            type: "string",
                            title: confirmationTitle.text,
                            enum: ["ALLOW_ONCE", "ALLOW_ALWAYS_TOOL", "DENY_ONCE"],
                          },
                        },
                },
              }),
            },
            requestState: JSON.stringify(values),
          });
        }
        calls.push(`share_file:${values.file}:${values.with}`);
        return { content: [{ type: "text", text: "shared" }] };
      },
    );
    return server;
  });
  const issue = () => {
    const token = randomBytes(12).toString("hex");
    const renewal = randomBytes(12).toString("hex");
    access.set(token, Date.now() + 3_600_000);
    refresh.add(renewal);
    return { access_token: token, refresh_token: renewal, token_type: "Bearer", expires_in: 3600 };
  };
  const body = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  };
  const json = (response: ServerResponse, status: number, value: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", origin);
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
      return json(response, 200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
    if (url.pathname === "/.well-known/oauth-authorization-server")
      return json(response, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported:
          registration === "dynamic" || registration === "metadata_document"
            ? ["none"]
            : ["client_secret_post"],
        authorization_response_iss_parameter_supported: true,
        ...(registration === "dynamic" ? { registration_endpoint: `${origin}/register` } : {}),
        ...(registration === "metadata_document"
          ? { client_id_metadata_document_supported: true }
          : {}),
      });
    if (url.pathname === "/register" && registration === "dynamic") {
      const submitted = JSON.parse(await body(request)) as Record<string, unknown>;
      registrations.push(submitted);
      const id = `dyn-${randomBytes(6).toString("hex")}`;
      registered.add(id);
      return json(response, 201, { ...submitted, client_id: id });
    }
    if (url.pathname === "/authorize") {
      const query = url.searchParams;
      const target = new URL(query.get("redirect_uri") ?? "");
      authorizedClients.push(query.get("client_id") ?? "");
      if (!knownClient(query.get("client_id")) || query.get("code_challenge_method") !== "S256") {
        target.searchParams.set("error", "invalid_request");
      } else if (url.searchParams.get("deny") === "1") {
        target.searchParams.set("error", "access_denied");
      } else {
        const code = randomBytes(12).toString("hex");
        grants.set(code, {
          challenge: query.get("code_challenge") ?? "",
          redirect: query.get("redirect_uri") ?? "",
          resource: query.get("resource") ?? "",
        });
        target.searchParams.set("code", code);
      }
      target.searchParams.set("state", query.get("state") ?? "");
      target.searchParams.set("iss", origin);
      response.writeHead(302, { location: target.href });
      return response.end();
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(await body(request));
      tokenRequests.push(form);
      const publicClient = registration === "dynamic" || registration === "metadata_document";
      if (
        !knownClient(form.get("client_id")) ||
        (!publicClient && form.get("client_secret") !== client.secret)
      )
        return json(response, 401, { error: "invalid_client" });
      if (form.get("grant_type") === "refresh_token") {
        const renewal = form.get("refresh_token") ?? "";
        if (!refresh.delete(renewal)) return json(response, 400, { error: "invalid_grant" });
        return json(response, 200, issue());
      }
      const grant = grants.get(form.get("code") ?? "");
      grants.delete(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (
        !grant ||
        grant.challenge !== challenge ||
        grant.redirect !== form.get("redirect_uri") ||
        grant.resource !== `${origin}/mcp` ||
        form.get("resource") !== `${origin}/mcp`
      )
        return json(response, 400, { error: "invalid_grant" });
      return json(response, 200, issue());
    }
    if (url.pathname === "/mcp") {
      const bearer = /^Bearer (.+)$/u.exec(request.headers.authorization ?? "")?.[1];
      const expires = bearer === undefined ? undefined : access.get(bearer);
      if (signIn && (expires === undefined || expires <= Date.now())) {
        response.writeHead(401, {
          "www-authenticate": `Bearer realm="mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
        });
        return response.end();
      }
      const text = request.method === "POST" ? await body(request) : undefined;
      const message = text === undefined ? undefined : JSON.parse(text);
      if (typeof message?.method === "string") methods.push(message.method);
      if (options.legacy && message?.method === "server/discover")
        return json(response, 200, {
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "Method not found" },
        });
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers))
        if (typeof value === "string") headers.set(key, value);
      const answer = await mcp.fetch(
        new Request(url, {
          method: request.method ?? "GET",
          headers,
          ...(text === undefined ? {} : { body: text }),
        }),
        text === undefined ? {} : { parsedBody: message },
      );
      response.writeHead(answer.status, Object.fromEntries(answer.headers.entries()));
      return response.end(Buffer.from(await answer.arrayBuffer()));
    }
    response.writeHead(404);
    response.end();
  });
  return {
    registrations,
    authorizedClients,
    grants,
    access,
    tokenRequests,
    calls,
    methods,
    confirmationTitle,
    get origin() {
      return origin;
    },
    async start() {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
