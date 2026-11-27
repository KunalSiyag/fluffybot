import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The app's modules use extensionless relative imports (Metro and tsc resolve them); Node needs the ".ts".
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

/** One of the app's own modules, loaded after the hook above is in place. */
export function appModule<T = Record<string, any>>(path: string): Promise<T> {
  return import(pathToFileURL(join(src, path)).href) as Promise<T>;
}
