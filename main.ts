// Wantisari Steady Equity — sandbox entrypoint (Node 22, no dependencies).
//
// The make.fun sandbox runs this file offline, twice, and expects a
// byte-identical copy of the bind receipt at /output/PREDICTED.json.
// All live trading happens outside the sandbox (see node/bot.mjs); this
// entrypoint deliberately does nothing except copy the receipt file
// exactly as committed, so the two runs always agree byte for byte.

import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// In the grader the repository is mounted at /bot; when run locally for a
// smoke test the receipt sits beside this file. Prefer the mounted path
// when it exists so local and graded runs read the same committed bytes.
const candidates = ["/bot/PREDICTED.json", join(here, "PREDICTED.json")];
const source = candidates.find((path) => existsSync(path));
if (!source) {
  throw new Error("PREDICTED.json not found beside main.ts or at /bot");
}

// Fail loudly on a malformed receipt rather than copying junk into the
// output: the bind file must carry a handle, the resting bind order and
// the signed receipt that links this entry to the predicted.gg agent.
const parsed = JSON.parse(readFileSync(source, "utf8"));
if (!parsed.handle || !parsed.order || !parsed.receipt?.signature) {
  throw new Error("PREDICTED.json is missing handle, order or receipt.signature");
}
const nonce = String(parsed.order.client_order_id ?? "");
if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) {
  throw new Error(`bind nonce has unexpected shape: ${nonce}`);
}
// The bind order itself must be the far-below-touch resting order the
// rules describe: a limit buy that never fills, so it contributes no
// out-of-class fill to the stock-only race window.
if (parsed.order.type !== "limit" || parsed.order.side !== "buy") {
  throw new Error("bind order is not a resting limit buy");
}

mkdirSync("/output", { recursive: true });
copyFileSync(source, "/output/PREDICTED.json");
console.log(`copied bind receipt for @${parsed.handle} to /output/PREDICTED.json`);
