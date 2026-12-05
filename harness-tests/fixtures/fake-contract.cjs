// Stand-in for `vitest run [-t pattern]` in the harness self-tests. Applies -t
// the way vitest does (describe and test names joined by a space), writes the
// names that ran to ran.txt, and fails if any of them contains FAILME.
const fs = require("fs");
const list = JSON.parse(fs.readFileSync("harness-tests/fixtures/contract-list.json", "utf8"));
const i = process.argv.indexOf("-t");
const re = i >= 0 ? new RegExp(process.argv[i + 1]) : null;
const ran = list.map((t) => t.name).filter((n) => !re || re.test(n.split(" > ").join(" ")));
fs.writeFileSync("ran.txt", ran.join("\n") + (ran.length ? "\n" : ""));
process.exit(ran.some((n) => n.includes("FAILME")) ? 1 : 0);
