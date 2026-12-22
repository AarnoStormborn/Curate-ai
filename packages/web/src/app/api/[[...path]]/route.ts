import { getCloudflareContext } from "@opennextjs/cloudflare";
import { app } from "../../../server/app.js";

export const dynamic = "force-dynamic";

const handle = (req: Request) => app.fetch(req, getCloudflareContext().env as never);

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
