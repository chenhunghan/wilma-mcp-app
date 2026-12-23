import { execFileSync } from "node:child_process";

/** The command people run, built once for the tests that start it */
export default () => void execFileSync(process.execPath, ["scripts/build-local.mjs"], { stdio: "inherit" });
