import { expect, it, vi } from "vitest";
import { TOOLS } from "../src/tools/index.js";
import { isMutatingTool, requiredToolScope } from "../src/tool-context.js";
import { callTool, modernRequest, rpc } from "./helpers.js";

it("publishes purchase-specific tools with write authorization and confirmation fields", async () => {
  const { body } = await rpc(modernRequest("tools/list"));
  const discovered = body.result?.tools as Array<{ name: string }>;
  for (const name of [
    "create_checkout",
    "create_course_checkout",
    "create_live_checkout",
    "create_sepay_checkout",
    "create_studio_checkout",
  ]) {
    expect(discovered.some((tool) => tool.name === name)).toBe(true);
    expect(requiredToolScope(name)).toBe("mcp:write");
    expect(isMutatingTool(name)).toBe(true);
    expect(TOOLS.find((tool) => tool.name === name)?.inputSchema.properties.quote_id).toBeDefined();
    expect((await callTool(name, {})).isError).toBe(true);
  }
});

it("relays a buyer quote and returns only a web handoff for bank instructions", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ code: "quote_confirmation_required", quote: { id: "q" } }, { status: 409 }))
    .mockResolvedValueOnce(
      Response.json({ amountVnd: 1234, orderCode: "NLBTEST", bankAccount: "private", qrUrl: "private", status: "pending" }),
    );
  const context = {
    oauth: { subject: "buyer", scopes: ["mcp:write"] },
    fetch: send,
    env: { NLB_API_URL: "https://staging.nextlevelbuilder.io" },
  };
  const tool = TOOLS.find((t) => t.name === "create_sepay_checkout")!;
  const input = { sku: "vip_annual", referral_code: "test" };
  expect(await tool.handler(input, context)).toMatchObject({ quote: { id: "q" } });
  expect(await tool.handler({ ...input, quote_id: "q" }, context)).toEqual({
    amountVnd: 1234,
    checkoutUrl: "https://staging.nextlevelbuilder.io/checkout/bank-transfer?order=NLBTEST",
    status: "pending",
  });
  expect(JSON.parse(send.mock.calls[1][1].body)).toEqual({ sku: "vip_annual", referralCode: "test", quoteId: "q" });
});
