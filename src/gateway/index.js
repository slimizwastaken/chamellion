import { createMockGateway } from "./mock.js";
import { createLiveGateway } from "./live.js";

export function createGateway(config, logger = console) {
  if (config.modelMode === "live") return createLiveGateway(config, logger);
  return createMockGateway(config);
}
