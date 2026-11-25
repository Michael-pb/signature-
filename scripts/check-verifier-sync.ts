#!/usr/bin/env node
/**
 * SIGNATURE — Automated Verifier Module Consistency Checker
 *
 * Verifies that the duplicated TapeOut modules in `frontend/lib/tapeout/`
 * remain 100% synchronized with the canonical root modules in `tapeout/`.
 * Accounts for the documented import-extension difference in `netlist.ts`.
 */

import fs from "node:fs";
import path from "node:path";

interface FileCheck {
  name: string;
  rootPath: string;
  frontendPath: string;
  allowImportExtensionDiff?: boolean;
}

const filesToCheck: FileCheck[] = [
  {
    name: "eval.ts",
    rootPath: path.resolve(process.cwd(), "tapeout", "eval.ts"),
    frontendPath: path.resolve(process.cwd(), "frontend", "lib", "tapeout", "eval.ts"),
  },
  {
    name: "netlist.ts",
    rootPath: path.resolve(process.cwd(), "tapeout", "netlist.ts"),
    frontendPath: path.resolve(process.cwd(), "frontend", "lib", "tapeout", "netlist.ts"),
    allowImportExtensionDiff: true,
  },
  {
    name: "status.ts",
    rootPath: path.resolve(process.cwd(), "tapeout", "status.ts"),
    frontendPath: path.resolve(process.cwd(), "frontend", "lib", "tapeout", "status.ts"),
  },
  {
    name: "verifier.ts",
    rootPath: path.resolve(process.cwd(), "tapeout", "verifier.ts"),
    frontendPath: path.resolve(process.cwd(), "frontend", "lib", "tapeout", "verifier.ts"),
  },
];

console.log("============================================================");
console.log("SIGNATURE — Verifier Module Synchronization Audit");
console.log("============================================================\n");

let hasErrors = false;

for (const file of filesToCheck) {
  if (!fs.existsSync(file.rootPath)) {
    console.error(`[FAIL] Root file missing: ${file.rootPath}`);
    hasErrors = true;
    continue;
  }
  if (!fs.existsSync(file.frontendPath)) {
    console.error(`[FAIL] Frontend file missing: ${file.frontendPath}`);
    hasErrors = true;
    continue;
  }

  let rootContent = fs.readFileSync(file.rootPath, "utf-8");
  let frontendContent = fs.readFileSync(file.frontendPath, "utf-8");

  // Normalize line endings
  rootContent = rootContent.replace(/\r\n/g, "\n").trim();
  frontendContent = frontendContent.replace(/\r\n/g, "\n").trim();

  // Normalize documented import difference in netlist.ts
  if (file.allowImportExtensionDiff) {
    rootContent = rootContent.replace(
      'import type { NandRecord } from "./eval.ts";',
      'import type { NandRecord } from "./eval";',
    );
  }

  if (rootContent === frontendContent) {
    console.log(`[PASS] ${file.name} is 100% synchronized.`);
  } else {
    console.error(`[FAIL] ${file.name} has drifted between root and frontend!`);
    console.error(`       Root path:     ${file.rootPath}`);
    console.error(`       Frontend path: ${file.frontendPath}`);
    hasErrors = true;
  }
}

console.log("\n============================================================");
if (hasErrors) {
  console.error("VERIFIER SYNC CHECK: FAILED (Modules have drifted)");
  console.log("============================================================");
  process.exit(1);
} else {
  console.log("VERIFIER SYNC CHECK: 100% PASS (All modules synchronized)");
  console.log("============================================================");
  process.exit(0);
}
