import { logger } from "@/extension/util/logger";

/** Let `work` finish unobserved. Nobody waits for it, so a failure is only logged. */
export function detach(work: Thenable<unknown> | undefined, what: string) {
  void Promise.resolve(work).catch((error: unknown) => {
    logger.debug(`${what} failed`, error);
  });
}
