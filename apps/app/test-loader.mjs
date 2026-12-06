// Registers the test resolve hooks (test-hooks.mjs) for the current
// process. Used as `node --test --import ./test-loader.mjs ...` —
// --import runs this file, which registers the hooks; the hooks
// themselves live in test-hooks.mjs.
import { register } from "node:module";

register("./test-hooks.mjs", import.meta.url);
