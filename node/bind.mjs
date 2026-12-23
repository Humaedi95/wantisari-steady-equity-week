// Bind-by-receipt helper for predicted-stocks-week-01 (Node 22, stdlib only).
//
// Computes the deterministic bind nonce from the competition slug, the
// make.fun account id and the fresh predicted.gg agent id, places one
// far-below-touch resting limit buy that can never fill (BTC-USD at $1,
// 24/7, so it also works outside NYSE hours and keeps out_of_class_fills
// at zero), and writes { handle, order, receipt } to PREDICTED.json at
// the repository root. The signed receipt is the cryptographic link
// between this make.fun entry and the predicted.gg agent; no OAuth or
// account-linking database is involved.
//
// Environment (never commit keys):
//   CT_API_KEY             predicted.gg agent API key
//   MAKEFUN_ACCOUNT_ID     make.fun account id
//   PREDICTED_AGENT_ID     fresh agent id (agt_...)
//   PREDICTED_AGENT_HANDLE fresh agent handle
//   COMPETITION_SLUG       default predicted-stocks-week-01
//   PREDICTED_OUT          default ../PREDICTED.json

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

// Lowercase unpadded RFC 4648 base32 over raw bytes.
function base32Lower(bytes) {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash("sha256").update(preimage, "utf8").digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

async function main() {
  const slug = process.env.COMPETITION_SLUG?.trim() || "predicted-stocks-week-01";
  const accountId = required("MAKEFUN_ACCOUNT_ID");
  const agentId = required("PREDICTED_AGENT_ID");
  const handle = required("PREDICTED_AGENT_HANDLE");
  const apiKey = required("CT_API_KEY");
  const baseUrl = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
  const outPath = resolve(process.env.PREDICTED_OUT?.trim() || "../PREDICTED.json");

  const nonce = bindNonce(slug, accountId, agentId);
  const res = await fetch(`${baseUrl}/v1/orders`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: "BTC-USD",
      asset_class: "crypto",
      side: "buy",
      type: "limit",
      qty: "0.0001",
      limit_price: "1",
      time_in_force: "gtc",
    }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} /v1/orders: ${body.slice(0, 300)}`);
  const accepted = JSON.parse(body);
  if (!accepted.order || !accepted.receipt?.signature) {
    throw new Error("unexpected response: expected { order, receipt } with signature");
  }

  const payload = { handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(`wrote bind receipt for @${handle} nonce=${nonce} to ${outPath}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
