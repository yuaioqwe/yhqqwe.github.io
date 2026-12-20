import { evaluateRelease } from "./release-status.js";

const status = await evaluateRelease();
console.log(JSON.stringify(status, null, 2));
if (status.stage === "NOT_READY") process.exitCode = 2;
