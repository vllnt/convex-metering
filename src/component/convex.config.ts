import { defineComponent } from "convex/server";

/**
 * The metering component definition. Mount it in the host's `convex/convex.config.ts` with
 * `app.use(metering)`, or `app.use(metering, { name })` for a named mount.
 */
const component = defineComponent("metering");

// Nest official child components here: import the child's `convex.config` default
// export and pass it to `component.use(child)`.

export default component;
