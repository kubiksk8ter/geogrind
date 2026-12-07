import "server-only";
import type { AppEnv } from "../config/env";
import { sharedClientKeyring } from "../privacy/shared";
import { createScopedStateDatabase } from "../state/createStateDatabase";
import { systemClock } from "../state/types";
import { sharedAiFigures } from "./ai/aiFigures";
import { sharedCommandWindow } from "./app/commandWindow";
import { sharedNominatimStatus } from "./app/serviceStatus";
import type { MetricsServices } from "./metricsHandler";

export function createMetricsServices(env: AppEnv): MetricsServices {
  const keyring = sharedClientKeyring();
  return {
    database: createScopedStateDatabase(env, keyring, systemClock),
    validKeyId: () => keyring.validKeyId(),
    figures: sharedAiFigures(),
    commandWindow: sharedCommandWindow(),
    nominatim: sharedNominatimStatus(),
    clock: systemClock,
  };
}
