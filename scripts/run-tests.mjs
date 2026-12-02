import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function collectTests(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTests(full, out);
    } else if (entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out.sort();
}

const files = collectTests("tests");
if (files.length === 0) {
  console.log("No tests/**/*.test.ts found.");
  process.exit(0);
}

execFileSync(process.execPath, ["--import", "tsx", "--test", ...files], {
  stdio: "inherit",
});
