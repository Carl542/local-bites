import { handle } from "../_shared/gateway.mjs";
Deno.serve((req) => handle("refund", req));
