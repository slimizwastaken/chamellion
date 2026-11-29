import { createServer } from "node:http";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { createGateway } from "./gateway/index.js";
import { createApp } from "./app.js";
import { seedPacks, seedReferenceVerdicts } from "./admin.js";

const config = loadConfig();
const db = openDb(config.databasePath);
const gateway = createGateway(config);

const seeded = seedPacks(db, config);
if (seeded.errors.length) {
  console.error("[seed] some seed packs failed validation", JSON.stringify(seeded.errors));
}
seedReferenceVerdicts(db, config);

const app = createApp({ db, config, gateway });
const server = createServer((req, res) => {
  app.handle(req, res);
});

server.listen(config.port, config.host, () => {
  console.error(
    `chamelion listening on http://${config.host}:${config.port} (model mode: ${gateway.mode})`,
  );
});

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } catch {
      // ignore
    }
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
