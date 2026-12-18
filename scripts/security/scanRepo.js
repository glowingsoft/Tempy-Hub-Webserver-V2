#!/usr/bin/env node
/**
 * Lightweight repo scan for obvious malware / secret-exfil patterns.
 * Usage:
 *   node scripts/security/scanRepo.js --all
 *   node scripts/security/scanRepo.js path/to/file.js
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "uploads",
  "logs",
  "dist",
  "coverage",
  ".next",
  "secretAssets",
]);

const SKIP_FILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml"]);

const TEXT_EXT = new Set([
  ".js",
  ".cjs",
  ".mjs",
  ".ts",
  ".jsx",
  ".tsx",
  ".json",
  ".yml",
  ".yaml",
  ".sh",
  ".bash",
  ".ps1",
  ".env",
  ".html",
  ".php",
  ".py",
]);

const RULES = [
  {
    id: "eval-obfuscation",
    re: /\beval\s*\(\s*(?:atob|Buffer\.from|String\.fromCharCode)/,
    message: "eval combined with decode/obfuscation",
  },
  {
    id: "function-constructor-payload",
    re: /\bFunction\s*\(\s*['"`]return\s/,
    message: "Function constructor used as obfuscated eval",
  },
  {
    id: "reverse-shell",
    re: /\/dev\/tcp\/|bash\s+-i\s+>&\s*\/dev\/tcp/,
    message: "reverse-shell pattern",
  },
  {
    id: "pipe-to-shell",
    re: /curl\s+[^|\n]{0,200}\|\s*(?:ba)?sh\b|wget\s+[^|\n]{0,200}\|\s*(?:ba)?sh\b/,
    message: "remote script piped to a shell",
  },
  {
    id: "crypto-miner",
    re: /\b(xmrig|stratum\+tcp|coinhive|cryptonight)\b/i,
    message: "crypto miner indicator",
  },
  {
    id: "env-exfil",
    re: /process\.env[\s\S]{0,80}(webhook|discord\.com\/api\/webhooks|pastebin)/i,
    message: "possible env exfiltration",
  },
];

function isTextFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (TEXT_EXT.has(ext)) return true;
  const base = path.basename(filePath);
  return base.startsWith(".env");
}

function walk(dir, files) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".") && entry.name !== ".github" && entry.name !== ".env") {
      if (entry.isDirectory() && entry.name !== ".github") continue;
    }
    if (SKIP_DIRS.has(entry.name) || SKIP_FILES.has(entry.name)) continue;

    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, files);
    } else if (entry.isFile() && isTextFile(full)) {
      files.push(full);
    }
  }
}

function collectTargets(args) {
  const all = args.includes("--all") || args.length === 0;
  if (all) {
    const files = [];
    walk(ROOT, files);
    return files;
  }
  return args
    .filter((a) => !a.startsWith("-"))
    .map((a) => path.resolve(ROOT, a))
    .filter((p) => fs.existsSync(p) && fs.statSync(p).isFile());
}

function scanFile(filePath) {
  const rel = path.relative(ROOT, filePath).replace(/\\/g, "/");
  if (rel === "scripts/security/scanRepo.js") return [];

  let content;
  try {
    content = fs.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }

  const hits = [];
  const lines = content.split(/\r?\n/);
  for (const rule of RULES) {
    lines.forEach((line, i) => {
      if (rule.re.test(line)) {
        hits.push({
          file: rel,
          line: i + 1,
          rule: rule.id,
          message: rule.message,
        });
      }
    });
  }
  return hits;
}

function main() {
  const args = process.argv.slice(2);
  const files = collectTargets(args);
  const findings = files.flatMap(scanFile);

  if (findings.length === 0) {
    console.log(`Scan clean (${files.length} files).`);
    process.exit(0);
  }

  console.error(`Found ${findings.length} issue(s):`);
  for (const hit of findings) {
    console.error(`  [${hit.rule}] ${hit.file}:${hit.line} — ${hit.message}`);
  }
  process.exit(1);
}

main();
