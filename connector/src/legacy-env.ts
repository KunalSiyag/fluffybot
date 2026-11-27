// Every program's first import: a module may read a setting while it loads.
import { renameLegacyEnv } from "./brand.generated.ts";

renameLegacyEnv(process.env);
