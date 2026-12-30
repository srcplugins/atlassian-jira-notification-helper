import { forgeContract } from './forge-contract.mjs';

/**
 * The shared double, with the app's own requests (`asApp`) answered from the same queue and
 * recorded as the app's. Only the chosen person's account and groups are read as the app.
 */
export function sdkWithApp(...responses) {
  const sdk = forgeContract(...responses);
  // The shared double types asApp as throwing; this one answers.
  /** @type {any} */ (sdk.api).asApp = () => ({
    requestJira: async (path, options) => {
      // The double records the call before it awaits, so this call is the one at `index`,
      // whatever runs alongside it.
      const index = sdk.calls.length;
      const pending = sdk.api.asUser().requestJira(path, options);
      sdk.calls[index].actor = 'asApp';
      return pending;
    },
  });
  return sdk;
}
