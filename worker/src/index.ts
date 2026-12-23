import { DurableObject } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerTools, makeCall, SERVER_INFO } from "../../shared/tools.mjs";

interface Env {
  IBANCHECKER_API_KEY?: string;
}

// Sessions lived in this class until 1.4.3. Nothing calls it any more; it stays exported because the
// deployed migration still names it and a rollback to 1.4.3 needs it.
export class IBANCheckerMCP extends DurableObject<Env> {}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const key =
      request.headers.get("x-api-key") ||
      request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
      env.IBANCHECKER_API_KEY ||
      "";

    // One server per request, closed over that request's key: callers never share a server and no
    // key is kept once the answer is sent.
    const createServer = () => {
      const server = new McpServer(SERVER_INFO);
      registerTools(
        server,
        makeCall(() => ({
          "Content-Type": "application/json",
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        }))
      );
      return server;
    };

    // The endpoint is public and reads its key from a header the caller sets, never from a cookie, so
    // a foreign Origin gains nothing here; browser-based MCP clients have to be able to connect.
    return createMcpHandler(createServer, { allowedOriginHostnames: "*" })(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
