import assert from "node:assert/strict";
import { fallbackSummary } from "./src/fallback.js";
import { splitIntoChunks, normalizeText } from "./src/summarizer.js";

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const squash = s => s.replace(/\s+/g, " ").trim();

test("fallback keeps key facts such as dates", () => {
  const input = `
Project Orion will launch on October 18. The support team must complete training by October 12.
The customer requested SSO and audit logs. The security review is still pending.
The project budget is $42,000. The team agreed to hold a final review on October 15.
`;
  const output = fallbackSummary(input, 4);
  assert.ok(output && output.includes("October"));
});

// Regression: ticket-style text (line breaks, few full stops) used to come back unchanged.
test("fallback never echoes a line-separated ticket", () => {
  const ticket = `Ticket #48213 - Domain transfer stuck
Customer: Hi team, my domain transfer has been pending for 6 days
Agent: Checked EPP code, it is valid
Customer: Registrar says it was never initiated
Agent: Raised with the registry, waiting for response
Customer: Please escalate, this is urgent, site is down
Agent: Escalated to L2, ETA 24 hours`;
  const output = fallbackSummary(ticket, 8);
  assert.notEqual(squash(output), squash(ticket));
  assert.ok(output.length < ticket.length);
});

// Regression: text with fewer sentences than the limit used to be returned whole.
test("fallback compresses short prose that is under the sentence limit", () => {
  const prose = "The customer reported that the transfer failed on Monday. Our team verified the EPP code and it was valid. The registry has been contacted for a response. The customer asked for an urgent escalation. The case was escalated to level two support. An update is expected within twenty four hours. The customer was informed of the timeline.";
  const output = fallbackSummary(prose, 8);
  assert.ok(output.length < prose.length);
});

test("chunks stay within the size limit and lose no lines", () => {
  const lines = Array.from({ length: 500 }, (_, i) => `Update ${i}: invoice ${1000 + i} is pending approval.`);
  const chunks = splitIntoChunks(lines.join("\n"), 5000);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(c => c.length <= 5000));
  assert.equal(chunks.join("\n").split("\n").length, lines.length);
});

test("a single oversized line is hard-split", () => {
  const chunks = splitIntoChunks("x".repeat(25000), 10000);
  assert.deepEqual(chunks.map(c => c.length), [10000, 10000, 5000]);
});

test("quoted reply lines are stripped from email threads", () => {
  const out = normalizeText("Thanks, I will check.\n> On Monday you wrote:\n> please check the invoice\nRegards");
  assert.ok(!out.includes(">"));
  assert.ok(out.includes("Thanks, I will check."));
  assert.ok(out.includes("Regards"));
});

console.log(`${passed} tests passed.`);
