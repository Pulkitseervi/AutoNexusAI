import dotenv from "dotenv";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDirectory = fileURLToPath(new URL("../../../", import.meta.url));
dotenv.config({ path: resolve(rootDirectory, ".env.local") });
dotenv.config({ path: resolve(rootDirectory, ".env") });

const { default: app } = await import("./app.js");
const port = Number(process.env.PORT || 3001);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port number.");
}

app.listen(port, "127.0.0.1", () => {
  console.info(`AutoNexus API listening on http://127.0.0.1:${port}`);
});
