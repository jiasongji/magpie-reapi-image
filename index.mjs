// Magpie / OpenCode v1 provider plugin entrypoint.
// NOTE: Export ONLY the single plugin function (named + default pointing to the
// same function) so Magpie's plugin host does not invoke helper functions as plugins.

import { createReapiImagePlugin } from "./src/plugin.mjs"

export const ReapiImagePlugin = createReapiImagePlugin()

export default ReapiImagePlugin
